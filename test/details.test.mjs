import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { leadDetails, saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { buildDemo, renderDemo } from '../bridge/builder.mjs'
import { downloadPhotos, sized } from '../bridge/photos.mjs'
import { PAGE_PHOTOS_SCRIPT } from '../bridge/chrome.mjs'
import { decideTool } from '../bridge/policy.mjs'

const PHOTO = 'https://lh3.googleusercontent.com/gps-cs-s/ANWiy9Sa-mm5cziFgAn_nPus'
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-details-'))
  const db = openDatabase(dir)
  saveLead(db, {
    name: 'Kopi Pagi Contoh',
    maps_url: 'https://maps.app.goo.gl/jch',
    benefit: 'Reviews describe live music and a prayer room that are not mentioned anywhere online.',
    evidence: 'Eight reviews mention live music; one describes the prayer room.',
    website_status: 'none',
    category: 'Cafe',
    city: 'Jakarta',
    phone: '+62 857-0000-1234',
    language: 'id',
    rating: 4.5,
    review_count: 763,
    hours: 'Open · Closes 12 AM',
  })
  return { dir, db }
}

const details = {
  photos: [`${PHOTO}1=w646-h298-k-no`, `${PHOTO}2`, `${PHOTO}3`, `${PHOTO}4`, `${PHOTO}5`],
  favourites: ['Hot Cappuccino', 'Avocado Latte', 'Avocado Latte'],
  features: ['Makan di tempat', 'Musala'],
  highlights: ['Live music yang sering disebut pengunjung'],
  hours: 'Setiap hari 06.00–24.00',
}

test('details are saved cleaned: size suffix dropped, duplicates removed, hours replaced', () => {
  const { db } = setup()
  const r = saveLeadDetails(db, 1, details)
  assert.equal(r.saved, true, r.reason)
  const lead = db.prepare('SELECT * FROM businesses WHERE id = 1').get()
  const d = leadDetails(lead)
  assert.equal(d.photos[0], `${PHOTO}1`)
  assert.deepEqual(d.favourites, ['Hot Cappuccino', 'Avocado Latte'])
  assert.equal(lead.hours, 'Setiap hari 06.00–24.00')
})

test('only Google Maps place photos are accepted', () => {
  const { db } = setup()
  for (const bad of ['https://example.com/a.jpg', 'http://lh3.googleusercontent.com/gps-cs-s/x', 'https://lh3.googleusercontent.com/a/avatar', 'https://lh3.googleusercontent.com.evil.com/gps-cs-s/x']) {
    assert.equal(saveLeadDetails(db, 1, { photos: [bad] }).saved, false, bad)
  }
  assert.equal(saveLeadDetails(db, 1, {}).saved, false)
  db.prepare('UPDATE businesses SET do_not_contact = 1').run()
  assert.match(saveLeadDetails(db, 1, details).reason, /do not contact/)
})

test('long items are dropped, lists are capped', () => {
  const { db } = setup()
  saveLeadDetails(db, 1, {
    favourites: [...Array(12).keys()].map((i) => `Item ${i}`).concat(['x'.repeat(80)]),
    highlights: ['a'.repeat(200), 'Short and true'],
  })
  const d = leadDetails(db.prepare('SELECT * FROM businesses WHERE id = 1').get())
  assert.equal(d.favourites.length, 8)
  assert.deepEqual(d.highlights, ['Short and true'])
})

test('the rich demo shows the photo hero, favourites, gallery with credit and facilities', () => {
  const { db } = setup()
  saveLeadDetails(db, 1, details)
  const lead = db.prepare('SELECT * FROM businesses WHERE id = 1').get()
  const files = ['photo-1.jpg', 'photo-2.jpg', 'photo-3.jpg', 'photo-4.jpg', 'photo-5.jpg']
  const home = renderDemo(lead, { photoFiles: files }).files['index.html']
  assert.match(home, /<img class="bg" src="img\/photo-1\.jpg"/)
  assert.match(home, /Favorit pelanggan[\s\S]*Hot Cappuccino[\s\S]*Avocado Latte/)
  assert.match(home, /Kenapa orang datang[\s\S]*Live music yang sering disebut pengunjung/)
  assert.match(home, /class="gallery"[\s\S]*Foto dari Google Maps/)
  assert.match(home, /Fasilitas[\s\S]*Musala/)
  assert.match(home, /Setiap hari 06\.00–24\.00/)
  // Still honest: no prices, no testimonials, the demo banner on top.
  assert.doesNotMatch(home.replace(/<style[\s\S]*?<\/style>/, ''), /Rp\s?\d|testimoni/i)
  assert.match(home, /Ini adalah contoh website/)
})

test('without photos or details the demo still works, with no empty sections', () => {
  const { db } = setup()
  const home = renderDemo(db.prepare('SELECT * FROM businesses WHERE id = 1').get()).files['index.html']
  assert.match(home, /<body class="plain">/)
  assert.doesNotMatch(home, /class="gallery"|Kenapa orang datang|Fasilitas</)
  // The right-now status saved with the lead is still never shown.
  assert.doesNotMatch(home, /Closes 12 AM/)
})

test('buildDemo downloads the photos into the demo folder', async () => {
  const { dir, db } = setup()
  saveLeadDetails(db, 1, details)
  const fetched = []
  const fakeFetch = async (url) => {
    fetched.push(url)
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
  }
  const r = await buildDemo(db, dir, 1, { download: (urls, folder) => downloadPhotos(urls, folder, { fetchImpl: fakeFetch }) })
  assert.equal(r.photos, 5)
  assert.ok(existsSync(join(r.folder, 'img', 'photo-1.jpg')))
  assert.match(fetched[0], /=w1800-h1100-k-no$/)
  assert.match(readFileSync(join(r.folder, 'index.html'), 'utf8'), /img\/photo-1\.jpg/)
})

test('photo download is safe: only Google photo hosts, only real images, failures skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-photos-'))
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    if (url.includes('html')) return new Response('<script>', { headers: { 'content-type': 'text/html' } })
    if (url.includes('boom')) throw new Error('network down')
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
  }
  const saved = await downloadPhotos(
    ['http://127.0.0.1/gps-cs-s/x', `${PHOTO}html`, `${PHOTO}boom`, `${PHOTO}ok`],
    dir,
    { fetchImpl },
  )
  assert.deepEqual(saved, ['photo-1.png'])
  assert.equal(calls.some((u) => u.includes('127.0.0.1')), false)
  assert.equal(sized(`${PHOTO}x`, false), `${PHOTO}x=w1000-h800-k-no`)
})

test('the page-photos script is fixed and read-only, and the tools are permitted', () => {
  assert.match(PAGE_PHOTOS_SCRIPT, /querySelectorAll\('img'\)/)
  assert.doesNotMatch(PAGE_PHOTOS_SCRIPT, /\.click\(|fetch\(|innerHTML\s*=|location\s*=|\.submit\(/)
  assert.equal(decideTool('mcp__jarvis_chrome__chrome_page_photos'), true)
  assert.equal(decideTool('mcp__jarvis_memory__save_lead_details'), true)
})

test('a note in brackets is dropped from a favourite', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-fav-')))
  saveLead(db, {
    name: 'Warung Kopi Fav', maps_url: 'https://maps.app.goo.gl/fav1', website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id', phone: '+62 812 3333 4444',
  })
  const id = db.prepare('SELECT id FROM businesses').get().id
  saveLeadDetails(db, id, { favourites: ['Kopi Susu Aren (ditandai Popular di menu)', 'Es Kopi'] })
  const saved = JSON.parse(db.prepare('SELECT details FROM businesses').get().details)
  assert.deepEqual(saved.favourites, ['Kopi Susu Aren', 'Es Kopi'])
})

test('an English note in brackets is dropped from an Arabic highlight, an Indonesian one is kept', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-ar-')))
  const base = {
    website_status: 'none', category: 'Cafe',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.',
  }
  const ar = saveLead(db, { ...base, name: 'IK', maps_url: 'https://maps.app.goo.gl/ar1', language: 'ar', phone: '+966 55 000 1234' }).id
  saveLeadDetails(db, ar, { highlights: ['الموقع الهادئ يذكره عدة زوار (quiet, calm location repeatedly praised)'] })
  assert.deepEqual(JSON.parse(db.prepare('SELECT details FROM businesses WHERE id = ?').get(ar).details).highlights, ['الموقع الهادئ يذكره عدة زوار'])
  const id = saveLead(db, { ...base, name: 'Kopi', maps_url: 'https://maps.app.goo.gl/id1', language: 'id', phone: '+62 812 1111 0000' }).id
  saveLeadDetails(db, id, { highlights: ['Suasana nyaman (disebut dalam 25 ulasan)'] })
  assert.deepEqual(JSON.parse(db.prepare('SELECT details FROM businesses WHERE id = ?').get(id).details).highlights, ['Suasana nyaman (disebut dalam 25 ulasan)'])
})
