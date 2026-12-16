/**
 * Reminders at a time: "remind me at nine to call the garage", "every weekday
 * at eight", "in twenty minutes".
 *
 * Kept in ~/.jarvis/reminders.json so they survive a restart, and checked every
 * fifteen seconds rather than each holding its own timer — a sleeping laptop
 * delays timers unpredictably, and setTimeout cannot wait longer than 24 days.
 * One that came due while the bridge was not running is still delivered when
 * it starts, marked late.
 *
 * Delivery is whatever `deliver(text)` does; the bridge sends it to Telegram.
 */

import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const TICK_MS = 15_000
const MAX_PENDING = 100
const REPEATS = ['none', 'daily', 'weekdays', 'weekly']

export function remindersFile(env = process.env) {
  return env.JARVIS_REMINDERS || join(homedir(), '.jarvis', 'reminders.json')
}

/**
 * When a reminder is due, as a Date. Accepts minutes from now, or a local time:
 * "2026-12-15 09:00", "2026-12-15T09:00", or just "09:00" — the next time the
 * clock reads that, today or tomorrow. A time with an explicit offset is
 * honoured as given.
 */
export function resolveWhen({ in_minutes, at }, now = new Date()) {
  if (in_minutes != null) {
    const m = Number(in_minutes)
    if (!Number.isFinite(m) || m <= 0) throw new Error('in_minutes must be a positive number')
    return new Date(now.getTime() + m * 60_000)
  }
  const raw = String(at ?? '').trim()
  if (!raw) throw new Error('give either in_minutes or at')
  // Date quietly rolls 09:75 over to 10:15 and 30 February into March, so
  // every component is checked rather than trusted to what Date makes of it.
  const clock = raw.match(/^(\d{1,2})[:.hu](\d{2})$/i)
  if (clock) {
    const [h, mi] = [Number(clock[1]), Number(clock[2])]
    if (h > 23 || mi > 59) throw new Error(`"${raw}" is not a time of day`)
    const d = new Date(now)
    d.setHours(h, mi, 0, 0)
    if (d <= now) d.setDate(d.getDate() + 1)
    return d
  }
  const local = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (local) {
    const [, y, mo, d, h, mi, s = 0] = local.map((v) => (v === undefined ? undefined : Number(v)))
    const date = new Date(y, mo - 1, d, h, mi, s)
    if (
      h > 23 || mi > 59 || s > 59 ||
      date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d
    ) {
      throw new Error(`"${raw}" is not a real date and time`)
    }
    return date
  }
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) throw new Error(`cannot read the time "${raw}"`)
  return parsed
}

/** The next time a repeating reminder fires after `from`. */
export function nextDue(due, repeat, from = new Date()) {
  const next = new Date(due)
  if (repeat === 'none') return null
  do {
    next.setDate(next.getDate() + (repeat === 'weekly' ? 7 : 1))
    if (repeat === 'weekdays') {
      while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1)
    }
  } while (next <= from)
  return next
}

/** "ma 15 dec 09:00" — how a time is shown back to the user and the model. */
export function describeTime(date) {
  return new Date(date).toLocaleString('nl-BE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function startReminders({ file, deliver, log = console, now = () => new Date() }) {
  let items = []
  try {
    items = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(items)) items = []
  } catch {
    /* none yet */
  }

  /** Throws when the file cannot be written: a change the user is told about
   *  must be one that survives a restart. */
  const save = () => {
    mkdirSync(dirname(file), { recursive: true })
    // Written aside and renamed, so a crash mid-write cannot lose them all.
    writeFileSync(`${file}.tmp`, JSON.stringify(items, null, 2), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }

  /** Apply a change only if it can be saved; otherwise leave things as they were. */
  const commit = (next) => {
    const before = items
    items = next
    try {
      save()
    } catch (err) {
      items = before
      throw new Error(`could not save reminders: ${err.message}`)
    }
  }

  let firing = false
  const tick = async () => {
    if (firing) return
    firing = true
    try {
      const t = now()
      for (const r of items.filter((r) => new Date(r.due) <= t)) {
        // Cancelled while an earlier one was being sent: do not send it.
        if (!items.includes(r)) continue
        const lateMin = Math.round((t - new Date(r.due)) / 60_000)
        const late = lateMin >= 5 ? ` (te laat: gepland voor ${describeTime(r.due)})` : ''
        try {
          await deliver(`⏰ ${r.text}${late}`)
          log.log(`[jarvis] reminder sent${late ? ' late' : ''}`)
        } catch (err) {
          // Not delivered: try again next tick rather than lose it.
          log.warn(`[jarvis] reminder not delivered yet: ${err.message}`)
          continue
        }
        const next = nextDue(r.due, r.repeat, t)
        if (next) r.due = next.toISOString()
        else items = items.filter((x) => x !== r)
      }
      // A failed save here is not the user's change failing: what was sent is
      // sent. Say so, and the next tick tries to save again.
      try {
        save()
      } catch (err) {
        log.warn(`[jarvis] could not save reminders: ${err.message}`)
      }
    } finally {
      firing = false
    }
  }
  const timer = setInterval(() => void tick(), TICK_MS)
  void tick()

  return {
    add({ text, in_minutes, at, repeat = 'none' }) {
      const body = String(text ?? '').trim().slice(0, 1000)
      if (!body) throw new Error('a reminder needs text')
      if (!REPEATS.includes(repeat)) throw new Error(`repeat must be one of ${REPEATS.join(', ')}`)
      if (items.length >= MAX_PENDING) throw new Error(`there are already ${MAX_PENDING} reminders`)
      const due = resolveWhen({ in_minutes, at }, now())
      if (due <= now()) throw new Error(`${describeTime(due)} is already past`)
      // "Every weekday at eight", asked on a Saturday, starts on Monday.
      if (repeat === 'weekdays') {
        while (due.getDay() === 0 || due.getDay() === 6) due.setDate(due.getDate() + 1)
      }
      const r = { id: randomBytes(3).toString('hex'), text: body, due: due.toISOString(), repeat }
      commit([...items, r].sort((a, b) => new Date(a.due) - new Date(b.due)))
      return r
    },
    // Soonest first, by the current due time — a repeating one moves on.
    list: () => items.map((r) => ({ ...r })).sort((a, b) => new Date(a.due) - new Date(b.due)),
    cancel(id) {
      const next = items.filter((r) => r.id !== id)
      if (next.length === items.length) return false
      commit(next)
      return true
    },
    tick,
    stop: () => clearInterval(timer),
  }
}
