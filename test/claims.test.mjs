import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { claimsReport, htmlText, unbackedClaims } from '../bridge/claims.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { decideTool } from '../bridge/policy.mjs'
import { praiseIn } from '../bridge/praise.mjs'

let n = 0
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-claims-'))
  const db = openDatabase(dir)
  n += 1
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: `https://maps.app.goo.gl/c${n}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id',
    phone: '+62 812 3456 7890', rating: 4.7, review_count: 312, address: 'Jl. Melati No. 45, Bandung',
    hours: 'Setiap hari 08.00–22.00',
  })
  saveLeadDetails(db, id, { favourites: ['Es Kopi Susu'], highlights: ['Staf ramah, disebut dalam 18 ulasan'] })
  return { dir, db, lead: db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) }
}

test('the usual inventions are caught', () => {
  const { lead } = setup()
  const page = 'Kopi Senja — kopi terbaik di Bandung sejak 2015. Lebih dari 5000 pelanggan puas! ' +
    'Testimoni: "Tempatnya luar biasa dan kopinya enak sekali" Es Kopi Susu Rp 25.000'
  const kinds = unbackedClaims(page, lead).map((c) => c.kind)
  for (const k of ['praise', 'year', 'number', 'testimonial', 'quote', 'price']) assert.ok(kinds.includes(k), k)
})

test('the real facts pass: rating, reviews, phone, address, hours, captions, copyright', () => {
  const { lead } = setup()
  const page = 'Kopi Senja ★ 4.7 dari 312 ulasan Google. Jl. Melati No. 45, Bandung. +62 812-3456-7890. ' +
    'Setiap hari 08.00–22.00. Staf ramah, disebut dalam 18 ulasan. Es Kopi Susu. 3D. Langkah 1 2 3 4. ' +
    'Dari biji kopi ke cangkir Anda. Contoh tampilan di Google. © 2026 Kopi Senja'
  assert.deepEqual(unbackedClaims(page, lead), [])
  assert.equal(claimsReport(page, lead).clean, true)
})

test('praise in a saved highlight needs review backing', () => {
  const { db, lead } = setup()
  const bad = saveLeadDetails(db, lead.id, { highlights: ['Biji kopi lokal dan impor berkualitas'] })
  assert.equal(bad.saved, false)
  assert.match(bad.reason, /who says so/)
  assert.equal(saveLeadDetails(db, lead.id, { highlights: ['Kopi berkualitas, disebut dalam 9 ulasan'] }).saved, true)
  assert.equal(praiseIn('bestseller'), null)
  assert.equal(praiseIn('the best latte'), 'best')
})

test('our own builder output is checked and comes out clean', async () => {
  const { dir, db, lead } = setup()
  const r = await buildDemo(db, dir, lead.id, { download: async () => [] })
  assert.equal(r.built, true)
  const { readdirSync, readFileSync } = await import('node:fs')
  const folder = r.folder
  const text = readdirSync(folder).filter((f) => f.endsWith('.html')).map((f) => htmlText(readFileSync(join(folder, f), 'utf8'))).join('\n')
  assert.deepEqual(unbackedClaims(text, lead), [])
})

test('check_demo_text is a read-only tool', () => {
  assert.equal(decideTool('mcp__jarvis_memory__check_demo_text'), true)
})

test('the phone number written the local way is not a claim', () => {
  const { lead } = setup()
  assert.deepEqual(unbackedClaims('Hubungi 0812-3456-7890 atau 0812 3456 7890', lead), [])
  assert.equal(unbackedClaims('Hubungi 0813-9999-0000', lead).length > 0, true)
})

test('Arabic words with ر and س are not prices; real riyal amounts are', () => {
  const { lead } = setup()
  assert.deepEqual(unbackedClaims('هذا مثال لموقع، وليس الموقع الرسمي بعد. درس مدرسة', lead), [])
  for (const page of ['القهوة 18 ر.س', 'السعر ١٨ ريال', 'SAR 18', 'ر.س 18']) {
    assert.ok(unbackedClaims(page, lead).some((c) => c.kind === 'price'), page)
  }
})
