import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_ACT_SITES, actSitesFrom, actionProblem, demoLinkProblem, tabUrl } from '../bridge/browser-scope.mjs'
import { openDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { recordDemoLink, siteBrief } from '../bridge/sitebrief.mjs'
import { decideTool } from '../bridge/policy.mjs'
import { loadAgents, DEFAULT_PROJECT_DIR } from '../bridge/project.mjs'

const sites = { actSites: DEFAULT_ACT_SITES }
const may = (url, opts = sites) => actionProblem(url, opts) === null

test('actions are allowed on the site builders, and no longer on Google by default', () => {
  assert.equal(may('https://lovable.dev/projects/abc'), true)
  assert.equal(may('https://lovable.dev/'), true)
  assert.equal(may('https://preview-123.lovable.app/'), true)
  assert.equal(may('https://bolt.new/~/project'), true)
  assert.equal(may('https://v0.app/chat/x'), true)
  // On Google a click can be public in the owner's name (a review, a rating),
  // and the Lead Finder only reads: Google is off the default list.
  assert.equal(may('https://www.google.com/search?q=cafe+jakarta'), false)
  assert.equal(may('https://www.google.com/maps/place/x'), false)
})

test('everything else is refused: mail, sign-in, other sites, look-alike hosts', () => {
  for (const url of [
    'https://mail.google.com/mail/u/0',
    'https://accounts.google.com/signin',
    'https://github.com/settings',
    'https://evil-lovable.dev/',
    'https://lovable.dev.evil.com/',
    'https://www.bca.co.id/',
    'file:///C:/Users/x',
    'not a url',
  ]) {
    assert.equal(may(url), false, url)
  }
})

test('WhatsApp and payment pages are refused even with full writes', () => {
  const full = { allowWrites: true, actSites: [] }
  assert.match(actionProblem('https://web.whatsapp.com/', full), /owner reads and sends/)
  assert.match(actionProblem('https://lovable.dev/settings/billing', sites), /billing/)
  assert.match(actionProblem('https://lovable.dev/pricing', sites), /billing/)
  assert.match(actionProblem('https://lovable.dev/upgrade?plan=pro', sites), /billing/)
  assert.match(actionProblem('https://checkout.stripe.com/c/pay/x', full), /payment/)
  assert.match(actionProblem('https://www.paypal.com/checkoutnow', full), /payment/)
  // Full writes lift the site list, nothing else.
  assert.equal(may('https://github.com/settings', full), true)
})

test('the site list comes from the environment: unset = default, none = off', () => {
  assert.deepEqual(actSitesFrom(undefined), DEFAULT_ACT_SITES)
  assert.deepEqual(actSitesFrom('none'), [])
  assert.deepEqual(actSitesFrom(''), [])
  assert.deepEqual(actSitesFrom(' Bolt.new , *.lovable.app '), ['bolt.new', '*.lovable.app'])
})

test('the tab address is read from the extension reply', () => {
  const reply = { result: { content: [{ type: 'text', text: JSON.stringify({ availableTabs: [{ tabId: 5, url: 'https://lovable.dev/' }, { tabId: 7, url: 'https://web.whatsapp.com/' }] }) }] } }
  assert.equal(tabUrl(reply, 7), 'https://web.whatsapp.com/')
  assert.equal(tabUrl(reply, 9), null)
  assert.equal(tabUrl(null, 5), null)
})

const lead = (db) => {
  saveLead(db, {
    name: 'Kopi Pagi Contoh',
    maps_url: 'https://maps.app.goo.gl/jch',
    benefit: 'Reviews describe live music and a prayer room that are not mentioned anywhere online.',
    evidence: 'Eight reviews mention live music.',
    website_status: 'none',
    category: 'Cafe',
    city: 'Jakarta',
    phone: '+62 857-0000-1234',
    language: 'id',
    rating: 4.5,
    review_count: 763,
    hours: 'Open · Closes 12 AM',
  })
  saveLeadDetails(db, 1, {
    photos: ['https://lh3.googleusercontent.com/gps-cs-s/AAA', 'https://lh3.googleusercontent.com/gps-cs-s/BBB'],
    favourites: ['Avocado Latte'],
    features: ['Musala'],
    highlights: ['Live music yang sering disebut pengunjung'],
  })
  return db.prepare('SELECT * FROM businesses WHERE id = 1').get()
}

test('the site brief carries only real facts and the honesty rules', () => {
  const brief = siteBrief(lead(openDatabase(mkdtempSync(join(tmpdir(), 'lead-brief-')))))
  assert.match(brief, /Do NOT add Supabase, a database/)
  assert.match(brief, /no testimonials or reviews, no quotes, no prices/)
  assert.match(brief, /Ini adalah contoh website yang disiapkan untuk Kopi Pagi Contoh/)
  assert.match(brief, /All visible text in Indonesian/)
  assert.match(brief, /https:\/\/wa\.me\/6285700001234/)
  assert.match(brief, /Avocado Latte/)
  assert.match(brief, /gps-cs-s\/AAA=w1800-h1100-k-no/)
  assert.match(brief, /prefers-reduced-motion/)
  assert.match(brief, /3D/)
  // The right-now status is not a fact.
  assert.doesNotMatch(brief, /Closes 12 AM/)
})

test('demo links: builder or free-host addresses only; public only when said', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-link-')))
  lead(db)
  assert.match(recordDemoLink(db, { lead_id: 1, url: 'http://x.lovable.app', builder: 'lovable', public: true }).reason, /https/)
  assert.match(recordDemoLink(db, { lead_id: 1, url: 'https://evil.com/x', builder: 'lovable', public: true }).reason, /must be on/)
  assert.equal(demoLinkProblem('https://jch-demo.lovable.app/'), null)
  assert.equal(recordDemoLink(db, { lead_id: 1, url: 'https://lovable.dev/projects/abc', builder: 'lovable', public: false }).recorded, true)
  assert.deepEqual(pipelineSummary(db).byStatus, { demo_built: 1 })
  assert.equal(db.prepare('SELECT public_url FROM demos').get().public_url, null)
  recordDemoLink(db, { lead_id: 1, url: 'https://jch-demo.lovable.app/', builder: 'lovable', public: true })
  assert.equal(db.prepare('SELECT public_url FROM demos WHERE public_url IS NOT NULL').get().public_url, 'https://jch-demo.lovable.app/')
})

test('the site-maker agent never gets WhatsApp-only or publishing tools, and tools are permitted', () => {
  const { agents } = loadAgents(DEFAULT_PROJECT_DIR)
  const tools = agents['site-maker'].tools
  assert.ok(tools.includes('mcp__jarvis_chrome__chrome_click'))
  for (const t of tools) assert.doesNotMatch(t, /draft_message|open_draft|confirm_sent|Bash|Write|Edit/)
  assert.equal(decideTool('mcp__jarvis_memory__site_brief'), true)
  assert.equal(decideTool('mcp__jarvis_memory__record_demo_link'), true)
  // Every click, type, key and form fill goes through the site check.
  const source = readFileSync(new URL('../bridge/chrome.mjs', import.meta.url), 'utf8')
  for (const name of ['chrome_click', 'chrome_type', 'chrome_key', 'chrome_form_input']) {
    const start = source.indexOf(`'${name}'`)
    const block = source.slice(start, source.indexOf('tool(', start))
    assert.match(block, /guarded\(/, `${name} is not guarded`)
  }
})
