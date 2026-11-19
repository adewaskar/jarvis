import { test } from 'node:test'
import assert from 'node:assert/strict'
import { greetingFor, lateNote, localTime, zoneFor } from '../bridge/sendtime.mjs'
import { checkDraft } from '../bridge/outreach.mjs'

test('the client\'s time zone comes from the phone\'s country code', () => {
  assert.equal(zoneFor('6283100000000').zone, 'Asia/Jakarta')
  assert.equal(zoneFor('966500000000').zone, 'Asia/Riyadh')
  assert.equal(zoneFor('441234'), null)
  // 02:36 in Jakarta is 19:36 UTC the day before.
  assert.deepEqual(localTime('Asia/Jakarta', new Date('2026-11-19T19:36:00Z')), { hour: 2, minute: 36 })
})

test('the greeting is set for the hour, in both languages, and nothing else changes', () => {
  const text = 'Selamat siang, Bapak/Ibu. Saya membuat contoh website. Jika tidak tertarik, cukup balas TIDAK.'
  const english = 'Good afternoon, Sir/Madam. I made a sample website. If you are not interested, just reply TIDAK.'
  const night = greetingFor(text, english, 'id', 2)
  assert.equal(night.changed, true)
  assert.equal(night.text, text.replace('Selamat siang', 'Selamat malam'))
  assert.equal(night.english, english.replace('Good afternoon', 'Good evening'))
  assert.equal(greetingFor(text, english, 'id', 8).text.startsWith('Selamat pagi'), true)
  assert.equal(greetingFor(text, english, 'id', 12).changed, false)
  assert.equal(greetingFor(text, english, 'id', 16).text.startsWith('Selamat sore'), true)
  const ar = greetingFor('السلام عليكم، مساء الخير.', 'Peace be upon you, good evening.', 'ar', 9)
  assert.equal(ar.text, 'السلام عليكم، صباح الخير.')
  assert.equal(ar.english, 'Peace be upon you, Good morning.')
  // No time-of-day greeting: untouched.
  assert.equal(greetingFor('السلام عليكم ورحمة الله', 'Peace be upon you', 'ar', 9).changed, false)
  assert.match(lateNote({ hour: 2, minute: 36 }, 'Jakarta'), /02:36 in Jakarta/)
  assert.equal(lateNote({ hour: 10, minute: 0 }, 'Jakarta'), null)
})

test('the English must name the same opt-out word the client is asked to reply with', () => {
  const body =
    'Selamat siang Bapak/Ibu, saya melihat banyak ulasan menanyakan menu kafe Anda, jadi saya membuat contoh website ' +
    'dengan menu, jam buka dan peta untuk Anda lihat. Kalau tidak berminat, cukup balas TIDAK dan saya tidak akan menghubungi lagi.'
  const wrong = checkDraft({ text: body, english_text: 'Good afternoon … just reply STOP and I will not message again.', kind: 'first', language: 'id' })
  assert.match(wrong.problem, /reply "TIDAK"/)
  const right = checkDraft({ text: body, english_text: 'Good afternoon … just reply TIDAK and I will not message again.', kind: 'first', language: 'id' })
  assert.equal(right.problem, null)
})
