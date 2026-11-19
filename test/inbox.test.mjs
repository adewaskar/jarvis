import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { checkDraft, confirmSent, draftMessage, openDraft } from '../bridge/outreach.mjs'
import {
  flagForOwner,
  followUpsDue,
  isClearOptOut,
  lastRead,
  listFlags,
  recordIncoming,
  resolveFlag,
  setStatus,
} from '../bridge/inbox.mjs'
import { MEMORY_PROJECT_WRITES, MEMORY_READS } from '../bridge/policy.mjs'

const FIRST =
  'Selamat siang, Ibu Sari. Perkenalkan, saya Budi, pembuat website. Saya lihat Warung Sari Rasa punya banyak ' +
  'ulasan bagus di Google Maps, terutama nasi gorengnya. Karena belum ada website, saya buatkan contoh website ' +
  'untuk Ibu, gratis. Dengan website, pelanggan baru lebih mudah menemukan menu dan lokasi Ibu. Bagaimana menurut ' +
  'Ibu? Kalau tidak berminat, cukup balas TIDAK dan saya tidak akan menghubungi lagi. Terima kasih.'

/** A lead that has been sent its first message on 18 Nov at 10:00. */
const contacted = () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-inbox-')))
  saveLead(db, {
    name: 'Warung Sari Rasa',
    maps_url: 'https://maps.app.goo.gl/w1',
    benefit: 'Customers ask for the menu in reviews; a menu page answers them.',
    evidence: 'Three reviews ask for the menu online.',
    website_status: 'none',
    phone: '0812-3456-7890',
    language: 'id',
  })
  const now = new Date(2026, 10, 18, 10, 0)
  const d = draftMessage(db, { lead_id: 1, kind: 'first', text: FIRST, english_text: 'Good afternoon… reply TIDAK if not interested.' })
  openDraft(db, d.id, { now })
  confirmSent(db, d.id, { now })
  return db
}

const reply = (db, original, english, at = '2026-11-18 11:00') =>
  recordIncoming(db, { lead_id: 1, original_text: original, english_text: english, received_at: at }, new Date(2026, 10, 18, 23, 0))

test('a reply is recorded, moves contacted to replied, and cancels the follow-up', () => {
  const db = contacted()
  assert.equal(followUpsDue(db, '2026-11-21').length, 1)
  const r = reply(db, 'Wah bagus sekali, terima kasih!', 'Wow, very nice, thank you!')
  assert.deepEqual(r, { recorded: true, name: 'Warung Sari Rasa', flags: [] })
  assert.deepEqual(pipelineSummary(db).byStatus, { replied: 1 })
  assert.equal(followUpsDue(db, '2026-11-21').length, 0)
  assert.equal(lastRead(db, 1), '2026-11-18 11:00')
})

test('only new messages count: repeats and older messages are ignored (INB-1)', () => {
  const db = contacted()
  reply(db, 'Halo', 'Hello', '2026-11-18 11:00')
  assert.equal(reply(db, 'Halo', 'Hello', '2026-11-18 11:00').duplicate, true)
  // Read out of order: still recorded (it might be a STOP), marker stays put.
  assert.equal(reply(db, 'Pesan lama', 'Old message', '2026-11-18 09:00').recorded, true)
  assert.equal(reply(db, 'Pesan baru', 'New message', '2026-11-18 12:00').recorded, true)
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'in'").get().c, 3)
  assert.equal(lastRead(db, 1), '2026-11-18 12:00')
})

test('a clear STOP marks do not contact at once (INB-7); ordinary "tidak" does not', () => {
  for (const [original, english] of [
    ['TIDAK', 'NO'],
    ['stop', 'stop'],
    ['لا', 'No'],
    ['Maaf, saya tidak tertarik', 'Sorry, I am not interested'],
  ]) {
    const db = contacted()
    assert.equal(reply(db, original, english).optedOut, true, original)
    assert.equal(db.prepare('SELECT do_not_contact FROM businesses').get().do_not_contact, 1)
  }
  assert.equal(isClearOptOut('Tidak ada menu online, kenapa?', 'There is no online menu, why?'), false)
  assert.equal(isClearOptOut('لا بأس، أرسل التفاصيل', "That's fine, send the details"), false)
})

test('requests beyond a static site and price questions wait for the owner (INB-9)', () => {
  const db = contacted()
  const r = reply(db, 'Bisa tambah pesan online dan berapa harganya?', 'Can you add online ordering, and how much is it?')
  assert.equal(r.flags.length, 2)
  const kinds = listFlags(db).map((f) => f.kind).sort()
  assert.deepEqual(kinds, ['beyond_static', 'price'])
  // Asking again does not pile up duplicate flags.
  reply(db, 'Berapa harganya?', 'How much is it?', '2026-11-18 12:00')
  assert.equal(listFlags(db).length, 2)

  const ar = contacted()
  ar.prepare("UPDATE businesses SET language = 'ar'").run()
  assert.equal(reply(ar, 'هل يمكن إضافة حجز طاولات؟ وما السعر؟', 'Can you add table booking? And what is the price?').flags.length, 2)

  assert.deepEqual(resolveFlag(db, listFlags(db)[0].id, 'Owner: no online ordering for now'), { resolved: true })
  assert.equal(listFlags(db).length, 1)
  assert.equal(listFlags(db, { all: true }).length, 2)
  assert.equal(resolveFlag(db, 99, 'x').resolved, false)
  assert.equal(flagForOwner(db, { lead_id: 1, kind: 'question', request: '' }).flagged, false)
})

test('statuses only move forward; not interested means do not contact', () => {
  const db = contacted()
  // After the 10:00 first message, a minute apart each, so the order is certain.
  const at = (m) => new Date(2026, 10, 18, 12, m)
  assert.equal(setStatus(db, 1, 'interested', null, at(1)).set, true)
  assert.match(setStatus(db, 1, 'replied', null, at(2)).reason, /backwards/)
  assert.match(setStatus(db, 1, 'contacted', null, at(3)).reason, /must be one of/)
  assert.equal(setStatus(db, 1, 'negotiating', null, at(4)).set, true)
  assert.deepEqual(setStatus(db, 1, 'not_interested', null, at(5)), { set: true, name: 'Warung Sari Rasa', doNotContact: true })
  assert.match(setStatus(db, 1, 'won', null, at(6)).reason, /do not contact/)
})

test('a lead that was never contacted cannot be marked interested', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-inbox-')))
  saveLead(db, {
    name: 'Kopi Senja',
    maps_url: 'https://maps.app.goo.gl/k1',
    benefit: 'Visitors cannot find the opening hours anywhere online.',
    evidence: 'Two reviews say it was closed when they came.',
    website_status: 'none',
  })
  assert.match(setStatus(db, 1, 'interested').reason, /not been contacted/)
})

test('a reply draft may not name a price', () => {
  const check = (text) => checkDraft({ text, english_text: text, kind: 'reply', language: 'id' }).problem
  assert.match(check('Harganya Rp 1.500.000 untuk website lengkap.'), /price/)
  assert.match(check('Cuma 500rb saja, Bu.'), /price/)
  assert.match(check('Only $99 for everything.'), /price/)
  assert.equal(check('Terima kasih Bu, pemilik akan segera menghubungi Ibu soal itu.'), null)
})

test('every jarvis_memory tool is named in the policy, so none slips through unclassified', () => {
  const source = readFileSync(new URL('../bridge/memory.mjs', import.meta.url), 'utf8')
  const tools = [...source.matchAll(/tool\(\s*'([a-z_]+)'/g)].map((m) => m[1])
  assert.ok(tools.length >= 18, `found only ${tools.length} tools`)
  for (const t of tools) {
    assert.ok(MEMORY_READS.has(t) || MEMORY_PROJECT_WRITES.has(t), `${t} is not classified in policy.mjs`)
  }
})
