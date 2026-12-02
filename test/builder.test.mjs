import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDemo, esc, kindOf, renderDemo, slugify, weeklyHours, whatsappNumber } from '../bridge/builder.mjs'
import { openDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { decideTool } from '../bridge/policy.mjs'

const warung = {
  id: 1,
  name: 'Warung Sari Rasa',
  category: 'Warung makan',
  city: 'Bandung',
  address: 'Jl. Braga No. 12',
  phone: '0812-3456-7890',
  hours: 'Senin–Sabtu 08.00–21.00',
  rating: 4.6,
  review_count: 212,
  language: 'id',
  maps_url: 'https://maps.app.goo.gl/abc',
}

const visibleText = (html) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')

test('a demo has four linked pages in the lead language', () => {
  const demo = renderDemo(warung)
  assert.equal(demo.kind, 'food')
  assert.equal(demo.slug, 'warung-sari-rasa')
  assert.deepEqual(Object.keys(demo.files), ['index.html', 'menu.html', 'about.html', 'contact.html'])
  for (const html of Object.values(demo.files)) {
    assert.match(html, /<html lang="id" dir="ltr">/)
    for (const page of ['index.html', 'menu.html', 'about.html', 'contact.html']) {
      assert.ok(html.includes(`href="${page}"`), `missing link to ${page}`)
    }
    assert.match(html, /<meta name="viewport"/)
  }
})

test('every page says it is a demo, and it is not indexed by search engines', () => {
  for (const html of Object.values(renderDemo(warung).files)) {
    assert.match(html, /Ini adalah contoh website yang disiapkan untuk Warung Sari Rasa\. Belum website resmi\./)
    assert.match(html, /<meta name="robots" content="noindex">/)
  }
})

test('only real details appear: no invented ratings, menus or testimonials', () => {
  const bare = renderDemo({ id: 7, name: 'Kopi Senja', category: 'Coffee shop', language: 'en' })
  const text = Object.values(bare.files).map(visibleText).join(' ')
  assert.doesNotMatch(text, /★|reviews?\b|testimonial|happy customers|since \d{4}|Rp|\$\d/i)
  assert.doesNotMatch(text, /Opening hours|Address|Phone/)
  // Without a phone there is no WhatsApp or call button to a made-up number.
  assert.doesNotMatch(Object.values(bare.files).join(''), /wa\.me|tel:/)
  // The menu page says the list is coming, rather than listing dishes.
  assert.match(visibleText(bare.files['menu.html']), /full menu with prices will be here/)

  const full = visibleText(renderDemo(warung).files['index.html'])
  assert.match(full, /★ 4\.6 dari 212 ulasan Google/)
  assert.match(full, /Senin–Sabtu 08\.00–21\.00/)
})

test('text from the web is escaped, so a business name cannot inject code', () => {
  const evil = renderDemo({
    id: 9,
    name: 'Toko <script>alert(1)</script>',
    category: '"><img src=x onerror=alert(1)>',
    phone: '0812"><script>',
    language: 'en',
  })
  for (const html of Object.values(evil.files)) {
    assert.doesNotMatch(html, /<script>alert|<img src=x/)
  }
  assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
})

test('Arabic demos are right-to-left', () => {
  const demo = renderDemo({ id: 2, name: 'محل الزهور', category: 'متجر زهور', language: 'ar', phone: '+962 7 9123 4567' })
  assert.equal(demo.kind, 'retail')
  assert.equal(demo.slug, 'lead-2')
  assert.match(demo.files['index.html'], /<html lang="ar" dir="rtl">/)
  assert.ok(demo.files['products.html'])
  assert.match(demo.files['index.html'], /https:\/\/wa\.me\/96279123456/)
})

test("Google's right-now status is never shown as opening hours", () => {
  const html = (hours) => renderDemo({ ...warung, hours }).files['index.html']
  for (const status of ['Open, closes 12 AM', 'Open · Closes 10 PM', 'Closed now', 'Buka · Tutup pukul 22.00', 'Opens 9 AM']) {
    assert.equal(weeklyHours(status), null, status)
    assert.doesNotMatch(html(status), /Jam buka/, status)
  }
  for (const schedule of ['Senin–Sabtu 08.00–21.00', 'Monday–Friday 8 AM–10 PM, Saturday closed', 'Open 24 hours', 'يومياً 9 ص - 11 م']) {
    assert.equal(weeklyHours(schedule), schedule, schedule)
  }
})

test('kinds, WhatsApp numbers and slugs', () => {
  assert.equal(kindOf('Bakery'), 'food')
  assert.equal(kindOf('Toko bunga'), 'retail')
  assert.equal(kindOf('Laundry service'), 'services')
  assert.equal(whatsappNumber('0812-3456-7890'), '6281234567890')
  assert.equal(whatsappNumber('+62 812 3456 7890'), '6281234567890')
  assert.equal(whatsappNumber(''), null)
  assert.equal(whatsappNumber('123'), null)
  assert.equal(slugify('Café Ümit & Co.'), 'cafe-umit-co')
  assert.equal(slugify('مطعم', 4), 'lead-4')
})

test('buildDemo writes the files, records the demo and moves the lead on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-build-'))
  const db = openDatabase(dir)
  saveLead(db, {
    ...warung,
    maps_url: 'https://maps.app.goo.gl/abc',
    benefit: 'Customers ask for the menu in reviews; a menu page answers them.',
    evidence: 'Three reviews ask for the menu online.',
  })
  const r = await buildDemo(db, dir, 1)
  assert.equal(r.built, true)
  assert.ok(existsSync(join(dir, 'demos', 'warung-sari-rasa-1', 'contact.html')))
  assert.match(readFileSync(join(dir, 'demos', 'warung-sari-rasa-1', 'index.html'), 'utf8'), /Warung Sari Rasa/)
  assert.deepEqual(pipelineSummary(db).byStatus, { demo_built: 1 })
  assert.equal(db.prepare('SELECT template FROM demos').get().template, 'food-id')

  assert.equal((await buildDemo(db, dir, 42)).built, false)
  db.prepare('UPDATE businesses SET do_not_contact = 1').run()
  assert.match((await buildDemo(db, dir, 1)).reason, /do not contact/)
})

test('build_demo runs in read-only mode, and nothing in the builder publishes', () => {
  assert.equal(decideTool('mcp__jarvis_memory__build_demo'), true)
  const source = readFileSync(new URL('../bridge/builder.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /fetch\(|netlify|https\.request|child_process/)
})

test('our own demos move in CSS only, and stand still for reduced motion', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../bridge/builder.mjs', import.meta.url), 'utf8')
  const motion = src.slice(src.indexOf('const MOTION'))
  assert.match(motion, /@media \(prefers-reduced-motion:no-preference\)\{[\s\S]*\.hero h1\{animation:rise/)
  assert.match(motion, /@supports \(animation-timeline:view\(\)\)/)
  assert.doesNotMatch(motion, /<script|<video/)
})
