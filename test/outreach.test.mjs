import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { markDoNotContact, saveLead } from '../bridge/leads.mjs'
import {
  OUTREACH_SCHEMA,
  chatNumber,
  checkDraft,
  confirmSent,
  discardDraft,
  draftMessage,
  firstMessagesToday,
  listDrafts,
  openDraft,
} from '../bridge/outreach.mjs'

const setup = () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-out-')))
  db.exec(OUTREACH_SCHEMA)
  return db
}

let n = 0
const addLead = (db, over = {}) => {
  n += 1
  const r = saveLead(db, {
    name: `Warung ${n}`,
    maps_url: `https://maps.app.goo.gl/w${n}`,
    benefit: 'Customers ask for the menu in reviews; a menu page answers them.',
    evidence: 'Three reviews ask for the menu online.',
    phone: `0812-0000-${String(1000 + n)}`,
    language: 'id',
    ...over,
  })
  assert.equal(r.saved, true, r.reason)
  return r.id
}

// 62 words, polite, with a way to say no.
const ID_TEXT =
  'Selamat siang, Ibu Sari. Perkenalkan, saya Budi, pembuat website. Saya lihat Warung Sari Rasa punya banyak ' +
  'ulasan bagus di Google Maps, terutama nasi gorengnya. Karena belum ada website, saya buatkan contoh website ' +
  'untuk Ibu, gratis. Dengan website, pelanggan baru lebih mudah menemukan menu dan lokasi Ibu. Bagaimana menurut ' +
  'Ibu? Kalau tidak berminat, cukup balas TIDAK dan saya tidak akan menghubungi lagi. Terima kasih.'
const EN_TEXT = 'Good afternoon, Mrs. Sari. ... If you are not interested, just reply TIDAK. Thank you.'

const draft = (db, id, over = {}) =>
  draftMessage(db, { lead_id: id, kind: 'first', text: ID_TEXT, english_text: EN_TEXT, ...over })

test('phone numbers: Indonesian local numbers get 62, others need a country code', () => {
  assert.deepEqual(chatNumber('0812-3456-7890', 'id'), { digits: '6281234567890' })
  assert.deepEqual(chatNumber('+62 812 3456 7890', 'id'), { digits: '6281234567890' })
  assert.deepEqual(chatNumber('+962 7 9123 4567', 'ar'), { digits: '96279123456' + '7' })
  assert.deepEqual(chatNumber('00962791234567', 'ar'), { digits: '962791234567' })
  assert.match(chatNumber('079 123 4567', 'ar').problem, /country code/)
  assert.match(chatNumber('', 'id').problem, /no phone/)
  assert.match(chatNumber('0812', 'id').problem, /complete/)
})

test('a good first message is drafted', () => {
  const db = setup()
  const id = addLead(db)
  const r = draft(db, id)
  assert.equal(r.drafted, true, r.reason)
  assert.match(r.warnings.join(' '), /no published demo link/)
  assert.equal(listDrafts(db).length, 1)
})

test('drafts are checked: translation, placeholders, pressure, opt-out, length, language', () => {
  const db = setup()
  const id = addLead(db)
  const refused = (over, pattern) => {
    const r = draft(db, id, over)
    assert.equal(r.drafted, false, `should refuse ${JSON.stringify(over).slice(0, 60)}`)
    assert.match(r.reason, pattern)
  }
  refused({ english_text: '' }, /English translation/)
  refused({ text: ID_TEXT.replace('Budi', '[Nama]') }, /placeholder/)
  refused({ text: ID_TEXT + ' Promo hari ini saja!' }, /pressure/)
  refused({ text: ID_TEXT.replace(/Kalau tidak berminat.*lagi\./, '') }, /how to say no/)
  refused({ text: 'Halo Ibu, mau website? Balas tidak kalau tidak.' }, /too short/)
  refused({ text: `${ID_TEXT} `.repeat(3) }, /keep it under 90/)
  refused({ text: 'مرحبا '.repeat(40) + ' لا' }, /Arabic script/)
})

test('Arabic first messages need Arabic text and an Arabic way to say no', () => {
  const ar = (body) =>
    checkDraft({ text: body, english_text: 'x, reply TIDAK or no', kind: 'first', language: 'ar', demoUrl: null })
  const base = 'السلام عليكم ورحمة الله، '.repeat(8)
  assert.equal(ar(`${base} إذا لم تكن مهتمًا، أرسل لا فقط.`).problem, null)
  assert.match(ar(base).problem, /say no/)
  assert.match(ar('Hello '.repeat(40) + ' stop').problem, /not Arabic|Arabic/)
})

test('a published demo link must be in the first message', () => {
  const db = setup()
  const id = addLead(db)
  db.prepare("INSERT INTO demos (business_id, public_url) VALUES (?, 'https://warung-1.netlify.app')").run(id)
  assert.match(draft(db, id).reason, /include the demo link/)
  const ok = draft(db, id, { text: ID_TEXT.replace('gratis.', 'gratis: https://warung-1.netlify.app') })
  assert.equal(ok.drafted, true, ok.reason)
  assert.deepEqual(ok.warnings, [])
})

test('do not contact and already-contacted leads get no first message', () => {
  const db = setup()
  const a = addLead(db)
  markDoNotContact(db, a, 'STOP')
  assert.match(draft(db, a).reason, /do not contact/)

  const b = addLead(db)
  assert.equal(draft(db, b).drafted, true)
  assert.match(draft(db, b).reason, /already waiting/)
})

test('open → owner presses Send → confirm: records the message, contacted, one follow-up', () => {
  const db = setup()
  const id = addLead(db)
  const d = draft(db, id)
  // Cannot confirm before it was opened in WhatsApp.
  assert.equal(confirmSent(db, d.id).recorded, false)

  // 10:00 in Jakarta: the draft's "Selamat siang" becomes "Selamat pagi",
  // in the English too, and the saved draft is what goes.
  const now = new Date('2026-11-18T03:00:00Z')
  const o = openDraft(db, d.id, { now })
  assert.equal(o.opened, true)
  assert.match(o.url, /^https:\/\/web\.whatsapp\.com\/send\?phone=628120000\d{4}&text=Selamat%20pagi/)
  assert.match(o.english, /^Good morning/)
  assert.deepEqual(o.notes, ['The greeting was set for the time in Jakarta.'])
  assert.equal(firstMessagesToday(db, now), 1)

  assert.deepEqual(confirmSent(db, d.id, { now }), { recorded: true })
  assert.equal(confirmSent(db, d.id, { now }).recorded, false)
  assert.deepEqual(pipelineSummary(db, '2026-11-21').byStatus, { contacted: 1 })
  assert.equal(pipelineSummary(db, '2026-11-20').followUpsDue, 0)
  assert.equal(pipelineSummary(db, '2026-11-21').followUpsDue, 1)
  const msg = db.prepare('SELECT * FROM messages').get()
  assert.equal(msg.direction, 'out')
  assert.equal(msg.approved_by_owner, 1)

  // After the follow-up is sent, no further follow-up is booked.
  const later = new Date(2026, 10, 21, 10, 0)
  const f = draftMessage(db, { lead_id: id, kind: 'follow_up', text: 'Selamat pagi Ibu, sekadar mengingatkan contoh website kemarin.', english_text: 'Good morning, just a reminder.' }, later)
  assert.equal(f.drafted, true, f.reason)
  openDraft(db, f.id, { now: later })
  confirmSent(db, f.id, { now: later })
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM follow_ups WHERE done = 0').get().c, 0)
})

test('the daily limit stops new first messages, and STOP after drafting blocks opening', () => {
  const db = setup()
  const now = new Date(2026, 10, 18, 9, 0)
  const drafts = [1, 2, 3].map(() => draft(db, addLead(db)).id)
  assert.equal(openDraft(db, drafts[0], { now, dailyLimit: 2 }).opened, true)
  assert.equal(openDraft(db, drafts[1], { now, dailyLimit: 2 }).opened, true)
  assert.match(openDraft(db, drafts[2], { now, dailyLimit: 2 }).reason, /limit of 2/)
  // Re-opening one already opened today does not count again.
  assert.equal(openDraft(db, drafts[0], { now, dailyLimit: 2 }).opened, true)
  // Next day it opens.
  assert.equal(openDraft(db, drafts[2], { now: new Date(2026, 10, 19, 9, 0), dailyLimit: 2 }).opened, true)

  const late = addLead(db)
  const d = draft(db, late)
  markDoNotContact(db, late, 'said no on another channel')
  assert.match(openDraft(db, d.id, { now }).reason, /do not contact/)
})

test('a discarded draft cannot be opened', () => {
  const db = setup()
  const d = draft(db, addLead(db))
  assert.deepEqual(discardDraft(db, d.id), { discarded: true })
  assert.match(openDraft(db, d.id).reason, /discarded/)
  assert.equal(listDrafts(db).length, 0)
  assert.equal(listDrafts(db, { status: 'discarded' }).length, 1)
})

test('the formal Arabic plural counts as a way to say no', async () => {
  const { checkDraft } = await import('../bridge/outreach.mjs')
  const body = (end) =>
    'السلام عليكم ورحمة الله، لاحظنا أن كثيرًا من تقييمات المقهى تسأل عن القائمة، فأعددنا لكم موقعًا تجريبيًا ' +
    `فيه القائمة وساعات العمل والخريطة. تفضلوا بالاطلاع عليه. ${end}`
  for (const end of ['وإن لم يكن يهمكم، يكفي أن تردوا بكلمة لا.', 'إن لم يهمكم الأمر ردّوا بكلمة "لا".', 'يكفي الرد بكلمة لا.']) {
    assert.equal(checkDraft({ text: body(end), english_text: 'x, reply TIDAK or no', kind: 'first', language: 'ar' }).problem, null, end)
  }
  assert.notEqual(checkDraft({ text: body('شكرًا لكم.'), english_text: 'x, reply TIDAK or no', kind: 'first', language: 'ar' }).problem, null)
})
