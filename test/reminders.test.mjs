import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nextDue, resolveWhen, startReminders } from '../bridge/reminders.mjs'

// Monday 14 December 2026, 22:50 local time.
const MON = new Date(2026, 11, 14, 22, 50)

test('reads minutes, a clock time and a full local time', () => {
  assert.equal(resolveWhen({ in_minutes: 20 }, MON).getTime(), MON.getTime() + 20 * 60_000)
  // 23:30 is still today; 09:00 has passed, so tomorrow.
  assert.deepEqual(resolveWhen({ at: '23:30' }, MON), new Date(2026, 11, 14, 23, 30))
  assert.deepEqual(resolveWhen({ at: '9:00' }, MON), new Date(2026, 11, 15, 9, 0))
  assert.deepEqual(resolveWhen({ at: '9u15' }, MON), new Date(2026, 11, 15, 9, 15))
  assert.deepEqual(resolveWhen({ at: '2026-12-24 18:00' }, MON), new Date(2026, 11, 24, 18, 0))
  assert.throws(() => resolveWhen({ at: 'straks' }, MON))
  assert.throws(() => resolveWhen({}, MON))
})

test('repeats skip to the next day, weekday or week', () => {
  const fri = new Date(2026, 11, 18, 8, 0)
  assert.deepEqual(nextDue(fri, 'daily', fri), new Date(2026, 11, 19, 8, 0))
  assert.deepEqual(nextDue(fri, 'weekdays', fri), new Date(2026, 11, 21, 8, 0))
  assert.deepEqual(nextDue(fri, 'weekly', fri), new Date(2026, 11, 25, 8, 0))
  assert.equal(nextDue(fri, 'none', fri), null)
  // Down for three days: the next one is in the future, not three in a row.
  assert.deepEqual(nextDue(fri, 'daily', new Date(2026, 11, 21, 12, 0)), new Date(2026, 11, 22, 8, 0))
})

test('fires when due, keeps repeats, survives a restart and marks late ones', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-rem-'))
  const file = join(dir, 'reminders.json')
  let clock = MON
  const sent = []
  const quiet = { log() {}, warn() {} }
  const start = () =>
    startReminders({ file, deliver: async (text) => sent.push(text), log: quiet, now: () => clock })
  let r = start()
  t.after(() => {
    r.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  r.add({ text: 'Garage bellen', at: '23:00' })
  r.add({ text: 'Pillen', at: '08:00', repeat: 'daily' })
  assert.throws(() => r.add({ text: 'Te laat', at: '2026-12-01 10:00' }), /past/)
  assert.equal(r.list().length, 2)

  clock = new Date(2026, 11, 14, 23, 0, 30)
  await r.tick()
  assert.deepEqual(sent, ['⏰ Garage bellen'])
  assert.equal(r.list().length, 1)

  // The bridge is down overnight and starts again at 10:00: delivered late,
  // and the daily one moves on to tomorrow.
  r.stop()
  clock = new Date(2026, 11, 15, 10, 0)
  r = start()
  await r.tick()
  assert.match(sent[1], /^⏰ Pillen \(te laat: gepland voor/)
  assert.deepEqual(new Date(r.list()[0].due), new Date(2026, 11, 16, 8, 0))

  assert.equal(r.cancel(r.list()[0].id), true)
  assert.equal(r.list().length, 0)
})

test('a reminder that cannot be delivered is kept for the next try', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-rem-'))
  let clock = MON
  let up = false
  const sent = []
  const r = startReminders({
    file: join(dir, 'r.json'),
    deliver: async (text) => {
      if (!up) throw new Error('offline')
      sent.push(text)
    },
    log: { log() {}, warn() {} },
    now: () => clock,
  })
  t.after(() => {
    r.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  r.add({ text: 'Water geven', in_minutes: 1 })
  clock = new Date(MON.getTime() + 2 * 60_000)
  await r.tick()
  assert.equal(sent.length, 0)
  assert.equal(r.list().length, 1)
  up = true
  await r.tick()
  assert.deepEqual(sent, ['⏰ Water geven'])
})

test('rejects times and dates that Date would roll over', () => {
  const now = new Date(2027, 0, 10, 8, 0)
  assert.throws(() => resolveWhen({ at: '09:75' }, now))
  assert.throws(() => resolveWhen({ at: '24:00' }, now))
  assert.throws(() => resolveWhen({ at: '2027-02-30 09:00' }, now))
  assert.throws(() => resolveWhen({ at: '2027-02-10 25:00' }, now))
  assert.equal(resolveWhen({ at: '2027-02-28 09:30' }, now).getDate(), 28)
  assert.equal(resolveWhen({ at: '09:30' }, now).getHours(), 9)
})
