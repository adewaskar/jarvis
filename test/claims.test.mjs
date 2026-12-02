import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { unbackedClaims } from '../bridge/claims.mjs'
import { praiseIn } from '../bridge/praise.mjs'

const setup = () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-claims-')))
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: 'https://maps.app.goo.gl/claims', website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id',
    phone: '+62 812 3456 7890', rating: 4.6, review_count: 312, hours: 'Setiap hari 08.00–22.00',
    address: 'Jl. Melati No. 12, Jakarta',
  })
  saveLeadDetails(db, id, { favourites: ['Kopi Susu Aren'], highlights: ['Tempat nyaman, disebut dalam 25 ulasan'] })
  return { db, lead: db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) }
}

test('the real facts pass', () => {
  const { lead } = setup()
  const page = 'Kopi Senja ★ 4.6 dari 312 ulasan Google. Kopi Susu Aren. Tempat nyaman, disebut dalam 25 ulasan. ' +
    'Jl. Melati No. 12, Jakarta. +62 812 3456 7890. Setiap hari 08.00–22.00. Langkah 1 2 3. © 2026 Kopi Senja'
  assert.deepEqual(unbackedClaims(page, lead), [])
})

test('invented praise, years, prices, counts and testimonials are caught', () => {
  const { lead } = setup()
  const page = 'Kopi terbaik di Jakarta sejak 2010. Es kopi Rp 25.000. Lebih dari 5000 pelanggan puas. ' +
    'Testimoni: “Kopinya enak sekali, pasti balik lagi!” The best coffee.'
  const kinds = unbackedClaims(page, lead).map((c) => c.kind)
  for (const k of ['praise', 'year', 'price', 'number', 'testimonial', 'quote']) assert.ok(kinds.includes(k), k)
})

test('praise is a whole word, and Arabic praise is caught', () => {
  assert.equal(praiseIn('our bestseller list'), null)
  assert.equal(praiseIn('أفضل قهوة في الرياض'), 'أفضل')
})

test('a saved highlight may praise only when it says reviews say so', () => {
  const { db, lead } = setup()
  assert.match(saveLeadDetails(db, lead.id, { highlights: ['Biji kopi berkualitas'] }).reason, /who says so/)
  assert.equal(saveLeadDetails(db, lead.id, { highlights: ['Biji kopi berkualitas, disebut dalam 9 ulasan'] }).saved, true)
})

// Restored: these guard fixes made earlier and were dropped when this file
// was rewritten.
test('our own builder output is checked and comes out clean', async () => {
  const { buildDemo } = await import('../bridge/builder.mjs')
  const { htmlText } = await import('../bridge/claims.mjs')
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'lead-claims-build-'))
  const db = openDatabase(dir)
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: 'https://maps.app.goo.gl/claims-build', website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id', phone: '+62 812 3456 7890',
  })
  saveLeadDetails(db, id, { favourites: ['Kopi Susu Aren'] })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const r = await buildDemo(db, dir, id, { download: async () => [] })
  assert.equal(r.built, true)
  const text = readdirSync(r.folder).filter((f) => f.endsWith('.html')).map((f) => htmlText(readFileSync(join(r.folder, f), 'utf8'))).join('\n')
  assert.deepEqual(unbackedClaims(text, lead), [])
})

test('check_demo_text is a read-only tool', async () => {
  const { decideTool } = await import('../bridge/policy.mjs')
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

test('a web address is a name, not a number or a claim', () => {
  const { lead } = setup()
  assert.deepEqual(unbackedClaims('Lihat contohnya: https://kopi-senja-3-demo-24657.netlify.app atau kopi-2025.netlify.app/menu', lead), [])
  assert.ok(unbackedClaims('Lebih dari 24657 pelanggan', lead).length > 0)
})
