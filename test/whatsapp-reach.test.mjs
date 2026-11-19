import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { listLeads, phoneKind, saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { draftMessage } from '../bridge/outreach.mjs'

test('Indonesian and Gulf numbers are read as mobile or landline', () => {
  assert.equal(phoneKind('+62 857-0000-1234'), 'mobile')
  assert.equal(phoneKind('0812 3456 789', 'id'), 'mobile')
  assert.equal(phoneKind('+62 21 600000001'), 'landline')
  assert.equal(phoneKind('(021) 6915555', 'id'), 'landline')
  assert.equal(phoneKind('+966 50 123 4567'), 'mobile')
  assert.equal(phoneKind('+966 11 456 7890'), 'landline')
  assert.equal(phoneKind('+971 4 123 4567'), 'landline')
  assert.equal(phoneKind(''), 'none')
  // A country or format it does not know blocks nothing.
  assert.equal(phoneKind('+44 20 7946 0000'), 'unknown')
  assert.equal(phoneKind('050 123 4567', 'ar'), 'unknown')
})

const fresh = () => openDatabase(mkdtempSync(join(tmpdir(), 'lead-wa-')))
const base = {
  maps_url: 'https://maps.app.goo.gl/wa',
  website_status: 'none',
  benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
  evidence: 'Six reviews ask for the menu.',
  category: 'Cafe',
  language: 'id',
}

test('a landline lead is kept, listed last, and no work is done for it', async () => {
  const db = fresh()
  const land = saveLead(db, { ...base, name: 'Cafe Telepon Rumah', phone: '+62 21 600000001' })
  assert.equal(land.saved, true)
  assert.equal(land.no_whatsapp, true)
  const mob = saveLead(db, { ...base, name: 'Cafe HP', phone: '+62 812 1111 2222', maps_url: 'https://maps.app.goo.gl/wa2', review_count: 1 })
  const list = listLeads(db)
  assert.deepEqual(list.map((l) => [l.id, l.whatsapp]), [[mob.id, 'yes'], [land.id, 'no']])

  assert.match(saveLeadDetails(db, land.id, { favourites: ['Es Kopi'] }).reason, /landline/)
  assert.match((await buildDemo(db, mkdtempSync(join(tmpdir(), 'wa-proj-')), land.id)).reason, /landline/)
  const text =
    'Selamat siang Bapak/Ibu, kami membuat contoh website untuk kafe Anda dengan menu dan peta lokasi. ' +
    'Silakan dilihat. Jika tidak tertarik, cukup balas TIDAK dan kami tidak akan menghubungi lagi.'
  assert.match(draftMessage(db, { lead_id: land.id, text, english_text: 'Good afternoon…' }).reason, /landline/)
})

test('a lead with no number is skipped the same way', () => {
  const db = fresh()
  const r = saveLead(db, { ...base, name: 'Cafe Tanpa Nomor' })
  assert.equal(r.no_whatsapp, true)
  assert.match(saveLeadDetails(db, r.id, { favourites: ['Es Kopi'] }).reason, /no phone number/)
})
