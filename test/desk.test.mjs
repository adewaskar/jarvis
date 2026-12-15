import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.JARVIS_DESK_DIR = mkdtempSync(join(tmpdir(), 'desk-'))
const d = await import('../bridge/desk.mjs')

const now = new Date(2026, 11, 10, 14, 0, 0) // 10 Dec 2026 14:00 local

test('calendarWindow parses queries', () => {
  const t = d.calendarWindow('today', now)
  assert.equal(t.from.getDate(), 10)
  assert.equal(t.to.getDate(), 11)
  assert.equal(d.calendarWindow('tomorrow', now).from.getDate(), 11)
  const w = d.calendarWindow('week', now)
  assert.equal(w.to.getDate(), 17)
  assert.equal(d.calendarWindow('next', now).type, 'next')
  const iso = d.calendarWindow('2026-12-24', now)
  assert.equal(iso.from.getDate(), 24)
  assert.equal(iso.from.getHours(), 0)
  assert.equal(d.calendarWindow('blah', now), null)
})

test('eventsInWindow filters and sorts', () => {
  const ev = [
    { id: 'b', title: 'B', start: new Date(2026, 11, 10, 18).toISOString() },
    { id: 'a', title: 'A', start: new Date(2026, 11, 10, 9).toISOString() },
    { id: 'c', title: 'C', start: new Date(2026, 11, 11, 9).toISOString() },
  ]
  const r = d.eventsInWindow(ev, d.calendarWindow('today', now))
  assert.deepEqual(r.map((e) => e.id), ['a', 'b'])
})

test('collectDue: reminders, events, timers', () => {
  const iso = (m) => new Date(now.getTime() + m * 60000).toISOString()
  const due = d.collectDue(
    {
      reminders: [
        { id: '1', title: 'x', due: iso(-1) },
        { id: '2', title: 'y', due: iso(5) },
        { id: '3', title: 'z', due: iso(-1), done: true },
        { id: '4', title: 'w', due: iso(-1), fired: true },
      ],
      events: [
        { id: 'e1', title: 'soon', start: iso(8) },
        { id: 'e2', title: 'far', start: iso(30) },
        { id: 'e3', title: 'fired', start: iso(2) },
      ],
      timers: [{ id: 't1', endsAt: now.getTime() - 1 }, { id: 't2', endsAt: now.getTime() + 9999 }],
      firedEvents: ['e3'],
    },
    now,
  )
  assert.deepEqual(due.reminders.map((r) => r.id), ['1'])
  assert.deepEqual(due.events.map((e) => e.id), ['e1'])
  assert.deepEqual(due.timers.map((t) => t.id), ['t1'])
})

test('parseLocal: date-only is local midnight', () => {
  const x = d.parseLocal('2026-12-24')
  assert.equal(x.getDate(), 24)
  assert.equal(x.getHours(), 0)
  assert.equal(d.parseLocal('nonsense'), null)
})

test('sanitizeFilename', () => {
  assert.equal(d.sanitizeFilename('../../evil', 'txt'), 'evil.txt')
  assert.equal(d.sanitizeFilename('a:b*c?.txt', 'txt'), 'abc.txt')
  assert.equal(d.sanitizeFilename('CON', 'md'), '_CON.md')
  assert.equal(d.sanitizeFilename('', 'json'), 'dosya.json')
  assert.equal(d.sanitizeFilename('rapor.md', 'md'), 'rapor.md')
  assert.equal(d.sanitizeFilename('x.exe', 'txt'), 'x.exe.txt')
  assert.equal(d.sanitizeFilename('...', 'txt'), 'dosya.txt')
  assert.equal(d.sanitizeFilename('C:\\Windows\\a.bat', 'txt'), 'a.bat.txt')
})

test('uniqueName never collides', () => {
  const taken = new Set(['a.txt', 'a (2).txt'])
  assert.equal(d.uniqueName('a.txt', (n) => taken.has(n)), 'a (3).txt')
  assert.equal(d.uniqueName('b.txt', (n) => taken.has(n)), 'b.txt')
})

test('secret deny-list', () => {
  for (const n of ['.env', '.env.local', 'server.pem', 'id_rsa', 'my.key', '.ssh', 'passwords.txt', 'api_key.json'])
    assert.ok(d.isSecretName(n), n)
  for (const n of ['rapor.docx', 'tatil.jpg', 'keyboard.txt'])
    assert.ok(!d.isSecretName(n), n)
  assert.ok(d.isSecretPath('C:\\Users\\x\\.ssh\\config'))
})

test('pathInsideRoots', () => {
  const roots = ['C:\\Users\\x\\Documents']
  assert.ok(d.pathInsideRoots('C:\\Users\\x\\Documents\\a.txt', roots))
  assert.ok(!d.pathInsideRoots('C:\\Users\\x\\Documents2\\a.txt', roots))
  assert.ok(!d.pathInsideRoots('C:\\Users\\x\\Documents\\..\\secret.txt', roots))
})

test('close/open app guards', () => {
  assert.ok(d.closeRefusal('explorer'))
  assert.ok(d.closeRefusal('Node.exe'))
  assert.ok(d.closeRefusal('a\\b'))
  assert.equal(d.closeRefusal('spotify'), null)
  assert.ok(d.openAppNameOk('notepad'))
  assert.ok(!d.openAppNameOk('C:\\x.exe'))
  assert.ok(!d.openAppNameOk('..\\x'))
})

test('media sequence and phone digits', () => {
  assert.deepEqual(d.mediaSequence('volume_set', '40'), [[0xae, 50], [0xaf, 20]])
  assert.equal(d.mediaSequence('volume_set', 'abc'), null)
  assert.equal(d.mediaSequence('bogus'), null)
  assert.equal(d.phoneDigits('+90 (532) 123 45 67'), '905321234567')
  assert.equal(d.phoneDigits('0532 123 45 67'), '905321234567')
  assert.equal(d.phoneDigits('12'), null)
})

test('whenRange and extensionsForKind', () => {
  assert.equal(d.whenRange('yesterday', now).from.getDate(), 9)
  assert.equal(d.whenRange('', now), null)
  assert.ok(d.extensionsForKind('resim').includes('png'))
  assert.deepEqual(d.extensionsForKind('.pdf'), ['pdf'])
})

test('store survives corrupt file and memory round-trips', () => {
  writeFileSync(join(process.env.JARVIS_DESK_DIR, 'memory.json'), '{not json')
  assert.deepEqual(d.deskMemory(), [])
  assert.ok(d.writeJson('memory.json', ['adı Mustafa']))
  assert.deepEqual(d.deskMemory(), ['adı Mustafa'])
})

test('server builds with and without actions', () => {
  const a = d.deskServer({ emitBlade() {}, actions: false })
  const b = d.deskServer({ emitBlade() {}, actions: true })
  assert.equal(a.name, 'jarvis_desk')
  assert.equal(b.name, 'jarvis_desk')
})
