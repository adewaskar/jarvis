// One test per finding of the second code review (Outreach and Inbox).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { chatNumber, checkDraft, confirmSent, discardDraft, draftMessage, firstMessagesToday, openDraft } from '../bridge/outreach.mjs'
import { isClearOptOut, listFlags, mayBeOptOut, recordIncoming } from '../bridge/inbox.mjs'

const FIRST =
  'Selamat siang, Ibu Sari. Perkenalkan, saya Budi, pembuat website. Saya lihat warung Ibu punya banyak ulasan ' +
  'bagus di Google Maps, terutama nasi gorengnya. Karena belum ada website, saya buatkan contoh website untuk Ibu, ' +
  'gratis. Dengan website, pelanggan baru lebih mudah menemukan menu dan lokasi Ibu. Bagaimana menurut Ibu? Kalau ' +
  'tidak berminat, cukup balas TIDAK dan saya tidak akan menghubungi lagi. Terima kasih.'
const SHORT = 'Selamat pagi Ibu, terima kasih atas balasannya. Pemilik akan segera menghubungi Ibu.'

let n = 0
const setup = () => openDatabase(mkdtempSync(join(tmpdir(), 'lead-fix2-')))
const add = (db) => {
  n += 1
  return saveLead(db, {
    name: `Toko ${n}`,
    maps_url: `https://maps.app.goo.gl/t${n}`,
    benefit: 'Customers ask for the opening hours in reviews; a page answers them.',
    evidence: 'Two reviews say it was closed when they came.',
    website_status: 'none',
    phone: `0813-1111-${1000 + n}`,
    language: 'id',
  }).id
}
const day = (d, h = 10) => new Date(2026, 10, d, h, 0)

test('1. no cold messages under another kind: reply and follow_up need a real conversation', () => {
  const db = setup()
  const id = add(db)
  assert.match(draftMessage(db, { lead_id: id, kind: 'reply', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }).reason, /not been contacted/)
  assert.match(draftMessage(db, { lead_id: id, kind: 'follow_up', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }).reason, /not been contacted/)

  const first = draftMessage(db, { lead_id: id, kind: 'first', text: FIRST, english_text: 'x, reply TIDAK, STOP or no' }, day(18))
  openDraft(db, first.id, { now: day(18) })
  confirmSent(db, first.id, { now: day(18) })
  // Contacted, but they have not written: nothing to reply to.
  assert.match(draftMessage(db, { lead_id: id, kind: 'reply', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }, day(18)).reason, /not written anything to reply to/)
  // The follow-up is not due until three days later, and then only once.
  assert.match(draftMessage(db, { lead_id: id, kind: 'follow_up', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }, day(19)).reason, /no follow-up is due/)
  const f = draftMessage(db, { lead_id: id, kind: 'follow_up', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }, day(21))
  assert.equal(f.drafted, true, f.reason)
  assert.match(draftMessage(db, { lead_id: id, kind: 'follow_up', text: SHORT, english_text: 'x, reply TIDAK, STOP or no' }, day(22)).reason, /only one/)
})

test('2. discarding an opened first message does not hand its place in the daily limit back', () => {
  const db = setup()
  const now = day(18)
  const ids = [1, 2].map(() => draftMessage(db, { lead_id: add(db), kind: 'first', text: FIRST, english_text: 'x, reply TIDAK, STOP or no' }, now).id)
  openDraft(db, ids[0], { now, dailyLimit: 1 })
  discardDraft(db, ids[0])
  assert.equal(firstMessagesToday(db, now), 1)
  assert.match(openDraft(db, ids[1], { now, dailyLimit: 1 }).reason, /limit of 1/)
})

test('3. the way to say no must be an instruction, not just the word', () => {
  const first = (text, language = 'id') => checkDraft({ text, english_text: 'x, reply TIDAK, STOP or no', kind: 'first', language }).problem
  const pad = ' Saya buatkan contoh website untuk usaha Ibu dan Bapak di kota ini.'.repeat(3)
  assert.match(first(`Anda tidak punya website.${pad}`), /how to say no/)
  assert.equal(first(`Halo Ibu.${pad} Kalau tidak berminat, cukup balas TIDAK.`), null)
  const en = ' We made a sample website for your shop in this city for you.'.repeat(3)
  assert.match(first(`Your one-stop shop deserves a site.${en}`, 'en'), /how to say no/)
  assert.equal(first(`Hello.${en} If not interested, just reply STOP.`, 'en'), null)
})

test('4. Arabic "أسرع" as "quickest" is not pressure', () => {
  const ar = 'السلام عليكم ورحمة الله وبركاته، '.repeat(4)
  assert.equal(checkDraft({ text: `${ar} أسرع طريقة للتواصل معنا هي واتساب.`, english_text: 'x, reply TIDAK, STOP or no', kind: 'reply', language: 'ar' }).problem, null)
  assert.match(checkDraft({ text: `${ar} سارع بالحجز`, english_text: 'x, reply TIDAK, STOP or no', kind: 'reply', language: 'ar' }).problem, /pressure/)
})

test('5. prices in Arabic-Indic digits are caught', () => {
  const p = (text) => checkDraft({ text, english_text: 'x, reply TIDAK, STOP or no', kind: 'reply', language: 'ar' }).problem
  assert.match(p('السعر ٥٠٠ ريال فقط'), /price/)
  assert.match(p('التكلفة ۳۰۰ دينار'), /price/)
})

test('6. "not interested in X" in a long message is flagged for the owner, not a permanent no', () => {
  assert.equal(isClearOptOut('Kami tidak tertarik pesan online, cukup halaman menu saja ya', 'Not interested in online ordering, just a menu page please'), false)
  assert.equal(mayBeOptOut('Terima kasih banyak tapi untuk sekarang kami belum perlu website, mungkin nanti saja ya Pak', 'Thank you very much, but we are not interested right now, maybe later'), true)

  const db = setup()
  const id = add(db)
  const d = draftMessage(db, { lead_id: id, kind: 'first', text: FIRST, english_text: 'x, reply TIDAK, STOP or no' }, day(18))
  openDraft(db, d.id, { now: day(18) })
  confirmSent(db, d.id, { now: day(18) })
  const r = recordIncoming(
    db,
    {
      lead_id: id,
      original_text: 'Terima kasih banyak tapi untuk sekarang kami belum perlu website, mungkin nanti saja ya Pak',
      english_text: 'Thank you very much, but we are not interested right now, maybe later',
      received_at: '2026-11-18 11:00',
    },
    day(18, 12),
  )
  assert.equal(r.optedOut, undefined)
  assert.equal(db.prepare('SELECT do_not_contact FROM businesses WHERE id = ?').get(id).do_not_contact, 0)
  assert.match(listFlags(db)[0].request, /May be saying no/)
})

test('7. a future time is refused, and an older STOP read out of order still counts', () => {
  const db = setup()
  const id = add(db)
  const d = draftMessage(db, { lead_id: id, kind: 'first', text: FIRST, english_text: 'x, reply TIDAK, STOP or no' }, day(18))
  openDraft(db, d.id, { now: day(18) })
  confirmSent(db, d.id, { now: day(18) })
  const rec = (text, english, at) =>
    recordIncoming(db, { lead_id: id, original_text: text, english_text: english, received_at: at }, day(18, 12))

  assert.match(rec('Halo', 'Hello', '2099-01-01 00:00').reason, /future/)
  assert.equal(rec('Ok, saya lihat dulu', 'Ok, I will have a look', '2026-11-18 11:30').recorded, true)
  // Read later, but written earlier: the STOP must still be recorded and obeyed.
  assert.equal(rec('STOP', 'STOP', '2026-11-18 11:00').optedOut, true)
})

test('8. Indonesian mobile numbers saved without 0 or 62 get the country code', () => {
  assert.deepEqual(chatNumber('812-3456-7890', 'id'), { digits: '6281234567890' })
  assert.deepEqual(chatNumber('812 3456 7890'), { digits: '6281234567890' })
})
