/**
 * The demo builders and the fallback chain between them.
 *
 * A demo is made in the first builder in the owner's order that still has
 * quota: Google AI Studio, then Lovable, then Bolt, then our own builder
 * (build_demo), which never runs out and is always last. When a builder runs
 * out, the Site Maker stops there, it is marked here with when it should be
 * back, and the SAME lead starts again, fresh, in the next builder. One demo
 * is never continued across two builders: the half-built project is left
 * alone and noted on the lead.
 *
 * Nothing is ever published from a builder. Its live preview is for the owner
 * and for screenshots; if a client says yes, the owner exports the code and
 * hosts it.
 *
 * What each builder looks like (from looking at all three, read only,
 * on 2026-12-03): every one submits with a button ("Send" in AI Studio, "Send
 * message" in Lovable and Bolt), none shows its preview's text to the page
 * reader (the honesty check reads the generated code instead), and none shows
 * a usable quota counter: running out is told in the builder's own reply,
 * which is why the Site Maker reports it and the reset is a best guess.
 */
import { stamp } from './clock.mjs'

export const BUILDERS = Object.freeze({
  aistudio: { name: 'Google AI Studio', host: 'aistudio.google.com', start: 'https://aistudio.google.com/apps', runsOut: 'quota' },
  lovable: { name: 'Lovable', host: 'lovable.dev', start: 'https://lovable.dev/dashboard', runsOut: 'credits' },
  bolt: { name: 'Bolt', host: 'bolt.new', start: 'https://bolt.new/', runsOut: 'tokens' },
  own: { name: 'our own builder', host: null, start: null, runsOut: null },
})

export const DEFAULT_BUILDER_ORDER = Object.freeze(['aistudio', 'lovable', 'bolt', 'own'])

export const BUILDER_QUOTA_SCHEMA = `
CREATE TABLE IF NOT EXISTS builder_quota (
  builder TEXT PRIMARY KEY,
  exhausted_at TEXT NOT NULL,
  resets_at TEXT NOT NULL,
  note TEXT
);
`

/**
 * A usable order: only known builders, each once, and "own" always last
 * (it cannot be removed: it is what makes a demo always possible).
 */
export function normalOrder(order) {
  const seen = []
  for (const b of Array.isArray(order) ? order : []) {
    const key = String(b ?? '').trim().toLowerCase()
    if (BUILDERS[key] && key !== 'own' && !seen.includes(key)) seen.push(key)
  }
  return [...seen, 'own']
}

/** "YYYY-MM-DD HH:MM" (local, as stamp() writes) to a time in ms, or NaN. */
const timeOf = (s) => (s ? new Date(String(s).replace(' ', 'T')).getTime() : NaN)

/**
 * The first builder in `order` that is available at `now`. A builder is out
 * while its quota row says it resets later than now. "own" is always
 * available, so there is always an answer.
 *
 * @param {string[]} order
 * @param {Record<string, {resets_at: string}>|Array<{builder: string, resets_at: string}>} quota
 */
export function nextBuilder(order, quota, now = new Date()) {
  const rows = Array.isArray(quota) ? Object.fromEntries(quota.map((q) => [q.builder, q])) : (quota ?? {})
  for (const b of normalOrder(order)) {
    if (b === 'own') return 'own'
    const resets = timeOf(rows[b]?.resets_at)
    if (!(resets > now.getTime())) return b
  }
  return 'own'
}

/**
 * When a builder that ran out is expected back. A time the builder showed
 * wins; otherwise a best guess. None of the three shows its reset time
 * before it runs out (Lovable once said "about eleven hours"), so the guess
 * is the next day, and the Site Maker passes a real time when it sees one.
 */
export function guessReset(builder, now = new Date(), shown = null) {
  const t = timeOf(shown)
  if (t > now.getTime()) return stamp(new Date(t))
  return stamp(new Date(now.getTime() + 24 * 60 * 60 * 1000))
}

export function quotaRows(db) {
  return db.prepare('SELECT builder, exhausted_at, resets_at, note FROM builder_quota').all()
}

/** Marks a builder out of quota until `resetsAt` (or the best guess). */
export function markOutOfQuota(db, builder, { resetsAt = null, note = null } = {}, now = new Date()) {
  if (!BUILDERS[builder] || builder === 'own') throw new Error(`${builder} is not a builder that runs out`)
  const resets = guessReset(builder, now, resetsAt)
  db.prepare(
    `INSERT INTO builder_quota (builder, exhausted_at, resets_at, note) VALUES (?, ?, ?, ?)
     ON CONFLICT(builder) DO UPDATE SET exhausted_at = excluded.exhausted_at, resets_at = excluded.resets_at, note = excluded.note`,
  ).run(builder, stamp(now), resets, note ? String(note).slice(0, 300) : null)
  return resets
}

/** When, in plain words: "14:30", "tomorrow 09:00" or "2026-12-05 09:00". */
export function whenText(resetsAt, now = new Date()) {
  const t = timeOf(resetsAt)
  if (!Number.isFinite(t)) return 'later'
  const at = stamp(new Date(t))
  const today = stamp(now).slice(0, 10)
  const tomorrow = stamp(new Date(now.getTime() + 24 * 60 * 60 * 1000)).slice(0, 10)
  if (at.slice(0, 10) === today) return at.slice(11)
  if (at.slice(0, 10) === tomorrow) return `tomorrow ${at.slice(11)}`
  return at
}

/** The one plain sentence the owner hears: "Lovable is out of credits until tomorrow 09:00, switching to Bolt." */
export function switchMessage(from, to, resetsAt, now = new Date()) {
  const a = BUILDERS[from]
  const b = BUILDERS[to]
  return `${a?.name ?? from} is out of ${a?.runsOut ?? 'quota'} until ${whenText(resetsAt, now)}, switching to ${b?.name ?? to}.`
}

/** Each builder in order, available or out until when: for the Settings screen. */
export function builderStatus(db, order, now = new Date()) {
  const rows = Object.fromEntries(quotaRows(db).map((r) => [r.builder, r]))
  return normalOrder(order).map((b) => {
    const resets = timeOf(rows[b]?.resets_at)
    const out = b !== 'own' && resets > now.getTime()
    return {
      builder: b,
      name: BUILDERS[b].name,
      available: !out,
      until: out ? rows[b].resets_at : null,
      untilText: out ? whenText(rows[b].resets_at, now) : null,
      note: out ? rows[b].note : null,
    }
  })
}

/** "<lead id> <business name> demo": the project's name inside every builder. */
export function projectName(lead) {
  const name = String(lead?.name ?? '')
    .replace(/[\r\n\t"<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${lead?.id} ${name} demo`
}
