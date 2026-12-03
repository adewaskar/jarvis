import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { sceneFor, siteBrief } from '../bridge/sitebrief.mjs'

let n = 0
const lead = (over) => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-3d-')))
  n += 1
  saveLead(db, {
    name: 'Kopi Pagi Contoh',
    maps_url: `https://maps.app.goo.gl/x${n}`,
    benefit: 'Reviews describe live music and a prayer room that are not mentioned anywhere online.',
    evidence: 'Eight reviews mention live music.',
    website_status: 'none',
    category: 'Cafe',
    language: 'id',
    ...over,
  })
  return db.prepare('SELECT * FROM businesses').get()
}

test('a coffee place gets the bean-to-cup 3D page, in its own language', () => {
  const brief = siteBrief(lead())
  assert.match(brief, /with two pages/)
  assert.match(brief, /SECOND PAGE[\s\S]*\/dari-biji-ke-cangkir/)
  assert.match(brief, /"Dari biji kopi ke cangkir Anda"/)
  assert.match(brief, /"Biji kopi", "Digiling", "Diseduh", "Siap dinikmati"/)
  assert.match(brief, /espresso pouring/)
})

test('the 3D page claims nothing about the business and stays light on phones', () => {
  const brief = siteBrief(lead())
  assert.match(brief, /do not claim anything about how THIS business works/)
  assert.match(brief, /load the 3D code only on this page, never on the home page/)
  assert.match(brief, /pixel ratio at most 1\.5/)
  assert.match(brief, /prefers-reduced-motion is set, show a still image/)
})

test('previews are labelled as previews', () => {
  const brief = siteBrief(lead())
  assert.match(brief, /Google search result mock-up[\s\S]*"Contoh tampilan di Google"/)
  // The QR is a marked drawing, never made from an address (the demo's is a preview's).
  assert.match(brief, /example QR placeholder: a plain drawn square[\s\S]*"Contoh QR"[\s\S]*"Contoh: QR untuk meja Anda/)
  assert.match(brief, /do NOT generate a QR code[\s\S]*do NOT read or show the page's address/)
  assert.doesNotMatch(brief, /generated from the page's own address/)
})

test('the scene follows the kind of business', () => {
  assert.equal(sceneFor({ category: 'Coffee roastery', name: 'Kopi Sore Contoh' }).path.en, '/bean-to-cup')
  assert.equal(sceneFor({ category: 'Warung makan', name: 'Warung Sari' }).path.en, '/from-the-kitchen')
  assert.equal(sceneFor({ category: 'Toko bunga', name: 'Toko Melati' }).path.en, '/showcase')
  assert.equal(sceneFor({ category: 'Laundry service', name: 'Budi Laundry' }), null)
  const plain = siteBrief(lead({ name: 'Budi Laundry', category: 'Laundry service', maps_url: 'https://maps.app.goo.gl/l' }))
  assert.doesNotMatch(plain, /SECOND PAGE/)
  assert.doesNotMatch(plain, /two pages/)
})

test('Arabic and English briefs use their own captions', () => {
  assert.match(siteBrief(lead({ language: 'ar', maps_url: 'https://maps.app.goo.gl/ar' })), /"من حبة القهوة إلى فنجانك"/)
  assert.match(siteBrief(lead({ language: 'en', maps_url: 'https://maps.app.goo.gl/en' })), /"From the bean to your cup"/)
})

test('the upgrade message keeps the content and adds only the design', async () => {
  const { siteUpgrade } = await import('../bridge/sitebrief.mjs')
  const msg = siteUpgrade(lead({ maps_url: 'https://maps.app.goo.gl/up' }))
  assert.match(msg, /^Update this website's design/)
  assert.match(msg, /Do not change, add or remove any facts/)
  assert.match(msg, /no backend or Supabase/)
  assert.match(msg, /SECOND PAGE[\s\S]*Dari biji kopi ke cangkir Anda/)
  assert.match(msg, /Contoh tampilan di Google/)
  // No facts are re-sent, so none can be changed through the upgrade.
  assert.doesNotMatch(msg, /BEGIN FACTS|Business name:/)
})

test('motion is asked for as web animation, never as video', () => {
  const brief = siteBrief(lead({ maps_url: 'https://maps.app.goo.gl/motion' }))
  assert.match(brief, /never a video: no video files, video backgrounds or GIFs/)
  assert.match(brief, /a small lift and shadow on hover/)
  assert.doesNotMatch(brief, /cinematic/)
})

test('every builder brief has the example QR in the lead\'s language, and our own demos show no address', async () => {
  const { builderBrief } = await import('../bridge/sitebrief.mjs')
  const { renderDemo } = await import('../bridge/builder.mjs')
  const { addressSignals } = await import('../bridge/codeview.mjs')
  for (const builder of ['aistudio', 'lovable', 'bolt']) {
    const b = builderBrief({ ...lead(), benefit: 'x' }, builder).brief
    assert.match(b, /"Contoh QR"/, builder)
    assert.doesNotMatch(b, /generated from the page's own address/, builder)
  }
  assert.match(builderBrief({ ...lead({ language: 'ar' }), benefit: 'x' }, 'aistudio').brief, /"مثال QR"/)
  assert.match(builderBrief({ ...lead({ language: 'en' }), benefit: 'x' }, 'lovable').brief, /"Example QR"/)
  const html = renderDemo(lead())
  const pages = typeof html === 'string' ? [html] : Object.values(html.files ?? html)
  for (const page of pages) assert.deepEqual(addressSignals('index.html', String(page)), [])
})
