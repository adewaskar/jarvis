// Step 2: AI Studio, Lovable and Bolt as demo builders, with the fallback chain.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { markDoNotContact, saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import {
  DEFAULT_BUILDER_ORDER,
  builderStatus,
  markOutOfQuota,
  nextBuilder,
  normalOrder,
  projectName,
  switchMessage,
} from '../bridge/builders.mjs'
import { builderOutOfQuota, checkBuiltDemo, demoReadiness, finishDemo, startDemo } from '../bridge/demostart.mjs'
import { builderBrief } from '../bridge/sitebrief.mjs'
import { DEFAULT_ACT_SITES, NAVIGATE_SITES, labelProblem, demoLinkProblem } from '../bridge/browser-scope.mjs'
import { checkSettings, DEFAULT_SETTINGS } from '../bridge/settings.mjs'
import { decideTool } from '../bridge/policy.mjs'

const at = (s) => new Date(s)
const NOW = at('2026-12-03T10:00:00')
const PHOTO = 'https://lh3.googleusercontent.com/gps-cs-s/ANWiy9Sa-mm5cziFgAn_nPus'

// ---- nextBuilder ---------------------------------------------------------------

test('the first builder in the order is picked, and exhausted ones are skipped', () => {
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, [], NOW), 'aistudio')
  const out = [{ builder: 'aistudio', resets_at: '2026-12-04 10:00' }]
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, out, NOW), 'lovable')
  out.push({ builder: 'lovable', resets_at: '2026-12-03 18:00' })
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, out, NOW), 'bolt')
  out.push({ builder: 'bolt', resets_at: '2026-12-04 00:00' })
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, out, NOW), 'own')
  // The owner's own order is followed.
  assert.equal(nextBuilder(['bolt', 'lovable', 'aistudio', 'own'], [], NOW), 'bolt')
})

test('a builder is back once its reset time has passed', () => {
  const out = [{ builder: 'aistudio', resets_at: '2026-12-03 18:00' }]
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, out, at('2026-12-03T17:59:00')), 'lovable')
  assert.equal(nextBuilder(DEFAULT_BUILDER_ORDER, out, at('2026-12-03T18:00:00')), 'aistudio')
})

test('our own builder is always available and always last, and cannot be removed', () => {
  assert.deepEqual(normalOrder(['own', 'bolt', 'wix', 'bolt', 'lovable']), ['bolt', 'lovable', 'own'])
  assert.deepEqual(normalOrder([]), ['own'])
  assert.equal(nextBuilder(['own'], [{ builder: 'own', resets_at: '2099-01-01 00:00' }], NOW), 'own')
  assert.deepEqual(checkSettings(DEFAULT_SETTINGS, { builderOrder: ['bolt'] }).settings.builderOrder, ['bolt', 'own'])
  assert.match(checkSettings(DEFAULT_SETTINGS, { builderOrder: ['wix'] }).problem, /no demo builder called wix/)
})

// ---- The switch message ---------------------------------------------------------

test('the switch is one plain sentence with when the builder is back', () => {
  assert.equal(switchMessage('lovable', 'bolt', '2026-12-04 09:00', NOW), 'Lovable is out of credits until tomorrow 09:00, switching to Bolt.')
  assert.equal(switchMessage('aistudio', 'lovable', '2026-12-03 18:30', NOW), 'Google AI Studio is out of quota until 18:30, switching to Lovable.')
  assert.equal(switchMessage('bolt', 'own', '2026-12-06 08:00', NOW), 'Bolt is out of tokens until 2026-12-06 08:00, switching to our own builder.')
})

// ---- One lead, one builder ------------------------------------------------------

const setup = ({ photos = 5, phone = '+62 812 3456 7890', details = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-builders-'))
  const db = openDatabase(dir)
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: `https://maps.app.goo.gl/b${Math.random()}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.', evidence: 'Six reviews ask for the menu.',
    category: 'Cafe', language: 'id', phone, address: 'Jl. Melati No. 12, Bandung', hours: 'Setiap hari 08.00–22.00',
    rating: 4.6, review_count: 120,
  })
  if (photos || details) {
    saveLeadDetails(db, id, {
      photos: Array.from({ length: photos }, (_, i) => `${PHOTO}${i}`),
      ...(details ? { favourites: ['Es Kopi Susu'], highlights: ['Tempat nyaman, disebut dalam 25 ulasan'] } : {}),
    })
  }
  return { dir, db, id }
}
const fakeOwn = async () => ({ built: true, pages: ['index.html'], folder: 'demos/kopi' })

test('a lead is started in one builder, and is never started a second time anywhere', async () => {
  const { dir, db, id } = setup()
  const first = await startDemo(db, dir, id, { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn })
  assert.equal(first.builder, 'aistudio')
  assert.equal(first.projectName, `${id} Kopi Senja demo`)
  assert.equal(first.startUrl, 'https://aistudio.google.com/apps')
  const again = await startDemo(db, dir, id, { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn })
  assert.equal(again.started, false)
  assert.match(again.reason, /already being built in Google AI Studio.*never start a second one/)
})

test('running out leaves the half-built project noted, and starts the same lead fresh in the next builder', async () => {
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn })
  const r = await builderOutOfQuota(
    db,
    dir,
    { lead_id: id, builder: 'aistudio', note: 'You have reached your rate limit', project_url: 'https://aistudio.google.com/apps/abc' },
    { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn },
  )
  assert.equal(r.message, 'Google AI Studio is out of quota until tomorrow 10:00, switching to Lovable.')
  assert.equal(r.next.builder, 'lovable')
  const demos = db.prepare('SELECT template, state, local_path, note FROM demos WHERE business_id = ? ORDER BY id').all(id)
  assert.deepEqual(demos.map((d) => [d.template, d.state]), [['aistudio', 'abandoned'], ['lovable', 'started']])
  assert.equal(demos[0].local_path, 'https://aistudio.google.com/apps/abc')
  assert.match(demos[0].note, /Left half-built in Google AI Studio.*Not continued in any other builder/)
  // The new builder gets a full, fresh brief: never an "update" of the other one.
  const brief = builderBrief(db.prepare('SELECT * FROM businesses WHERE id = ?').get(id), 'lovable').brief
  assert.match(brief, /^Build a modern website/)
  assert.doesNotMatch(brief, /Update this website/)
})

test('when every site builder is out, our own builder makes the demo', async () => {
  const { dir, db, id } = setup()
  for (const b of ['aistudio', 'lovable']) markOutOfQuota(db, b, {}, NOW)
  await startDemo(db, dir, id, { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn })
  const r = await builderOutOfQuota(db, dir, { lead_id: id, builder: 'bolt', note: 'Daily token limit reached' }, { order: DEFAULT_BUILDER_ORDER, now: NOW, build: fakeOwn })
  assert.equal(r.next.builder, 'own')
  assert.match(r.message, /^Bolt is out of tokens until tomorrow 10:00, switching to our own builder\.$/)
  const status = builderStatus(db, DEFAULT_BUILDER_ORDER, NOW)
  assert.deepEqual(status.map((s) => [s.builder, s.available]), [['aistudio', false], ['lovable', false], ['bolt', false], ['own', true]])
  assert.equal(status[0].untilText, 'tomorrow 10:00')
})

test('a finished demo records the builder, the project name and the address, never a token link', async () => {
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['lovable'], now: NOW, build: fakeOwn })
  const bad = finishDemo(db, { lead_id: id, builder: 'lovable', project_url: 'https://id-preview--x.lovable.app/?__lovable_token=eyJ' })
  assert.match(bad.reason, /access token/)
  const ok = finishDemo(db, { lead_id: id, builder: 'lovable', project_url: 'https://lovable.dev/projects/abc', project_name: `${id} Kopi Senja demo` }, NOW)
  assert.equal(ok.ok, true)
  const row = db.prepare('SELECT template, project_name, local_path, state FROM demos WHERE business_id = ?').get(id)
  assert.deepEqual({ ...row }, { template: 'lovable', project_name: `${id} Kopi Senja demo`, local_path: 'https://lovable.dev/projects/abc', state: 'built' })
  assert.equal(db.prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(id).status, 'demo_built')
})

// ---- start_demo refusals --------------------------------------------------------

test('start_demo refuses do-not-contact, no mobile, and missing details or photos, saying what is missing', async () => {
  const dnc = setup()
  markDoNotContact(dnc.db, dnc.id, 'said no')
  assert.match((await startDemo(dnc.db, dnc.dir, dnc.id, { order: DEFAULT_BUILDER_ORDER })).reason, /do not contact/)
  const landline = setup({ phone: '+62 21 6915555' })
  assert.match((await startDemo(landline.db, landline.dir, landline.id, { order: DEFAULT_BUILDER_ORDER })).reason, /landline/)
  const few = setup({ photos: 1, details: false })
  const r = await startDemo(few.db, few.dir, few.id, { order: DEFAULT_BUILDER_ORDER })
  assert.match(r.reason, /missing photos \(1 saved, at least 3 needed\); favourites, facilities or review highlights/)
  assert.equal(demoReadiness(null), 'there is no lead with that id')
})

// ---- The briefs -----------------------------------------------------------------

test('each builder\'s brief has its own "no backend" rules, the demo label, the project name, and nothing invented', () => {
  const { db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const rules = {
    aistudio: [/Static front end only/, /no Gemini or any other API calls inside the site/, /no Google Drive, Sheets, Gmail/, /no forms that submit anywhere/],
    lovable: [/Do NOT add Supabase, connect GitHub, add a backend/, /login or accounts/],
    bolt: [/Static front end only, no backend/, /do not use the Database tab, Bolt Cloud, Supabase or GitHub/, /no Pexels, Unsplash/],
  }
  for (const [builder, checks] of Object.entries(rules)) {
    const { brief, projectName: name } = builderBrief(lead, builder)
    for (const re of checks) assert.match(brief, re, `${builder}: ${re}`)
    assert.match(brief, /"Contoh \/ Demo"/, builder)
    assert.match(brief, new RegExp(`Name this project exactly: "${id} Kopi Senja demo"`), builder)
    assert.match(brief, /Mobile first/, builder)
    assert.match(brief, /Do not invent anything: no testimonials or reviews, no quotes, no prices/, builder)
    assert.match(brief, /Do not use any other photos or stock images/, builder)
    assert.match(brief, /button linking to https:\/\/wa\.me\/6281234567890/, builder)
    assert.match(brief, /A Google Maps embed for/, builder)
    assert.equal(name, `${id} Kopi Senja demo`)
  }
  assert.match(builderBrief({ ...lead, language: 'ar' }, 'bolt').brief, /"نموذج \/ Demo"/)
  assert.throws(() => builderBrief(lead, 'wix'), /no brief for the builder wix/)
  assert.equal(projectName({ id: 7, name: 'Kopi "Senja"\n<b>' }), '7 Kopi Senja b demo')
})

// ---- The honesty check -----------------------------------------------------------

test('an unbacked claim in a builder\'s code goes to the owner as a flag, and is noted on the demo', async () => {
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['bolt'], now: NOW, build: fakeOwn })
  const clean = checkBuiltDemo(db, { lead_id: id, builder: 'bolt', text: 'Kopi Senja ★ 4.6 dari 120 ulasan. Es Kopi Susu.' })
  assert.equal(clean.clean, true)
  const dirty = checkBuiltDemo(db, { lead_id: id, builder: 'bolt', text: 'Kopi terbaik di Bandung sejak 2015. Es Kopi Susu Rp 25.000' })
  assert.equal(dirty.clean, false)
  const flag = db.prepare('SELECT kind, request FROM owner_flags WHERE id = ?').get(dirty.flagId)
  assert.match(flag.request, /Possible invented content in the Bolt demo/)
  assert.match(db.prepare("SELECT note FROM demos WHERE business_id = ? AND template = 'bolt'").get(id).note, /^Claims check: /)
})

// ---- Browser rules ---------------------------------------------------------------

test('the Site Maker may act on all three builders and open them', () => {
  for (const site of ['lovable.dev', '*.lovable.app', 'bolt.new', '*.bolt.new', 'aistudio.google.com']) assert.ok(DEFAULT_ACT_SITES.includes(site), site)
  for (const site of ['aistudio.google.com', 'lovable.dev', 'bolt.new']) assert.ok(NAVIGATE_SITES['site-maker'].includes(site), site)
})

test('the send-button exception works only on its own builder\'s site, only for the Site Maker, and only for that exact label', () => {
  const may = (label, host, agent) => labelProblem(label, { host, agent }) === null
  assert.equal(may('button "Send" [ref_13]', 'aistudio.google.com', 'site-maker'), true)
  assert.equal(may('button "Send message" [ref_20]', 'bolt.new', 'site-maker'), true)
  assert.equal(may('button "Send message" [ref_20]', 'www.bolt.new', 'site-maker'), true)
  // Not for anyone else, not on another site, not for a near-miss label or role.
  assert.equal(may('button "Send" [ref_13]', 'aistudio.google.com', null), false)
  assert.equal(may('button "Send" [ref_13]', 'aistudio.google.com', 'inbox'), false)
  assert.equal(may('button "Send" [ref_13]', 'bolt.new', 'site-maker'), false)
  assert.equal(may('button "Send message" [ref_37]', 'lovable.dev', 'site-maker'), false)
  assert.equal(may('button "Send message" [ref_1]', 'web.whatsapp.com', 'site-maker'), false)
  assert.equal(may('button "Send and publish"', 'aistudio.google.com', 'site-maker'), false)
  assert.equal(may('link "Send"', 'aistudio.google.com', 'site-maker'), false)
  // The owner's buttons stay the owner's, in every builder.
  for (const [label, host] of [
    ['button "Publish"', 'aistudio.google.com'], ['button "Share"', 'aistudio.google.com'], ['button "Get API key"', 'aistudio.google.com'],
    ['button "Remix"', 'aistudio.google.com'], ['button "Copy app"', 'aistudio.google.com'], ['button "Upgrade"', 'lovable.dev'],
    ['button "Database"', 'bolt.new'], ['button "Connect Google Drive"', 'aistudio.google.com'], ['button "GitHub status"', 'bolt.new'],
  ]) {
    assert.equal(may(label, host, 'site-maker'), false, label)
  }
})

test('the button exception reaches only a job\'s browser, which knows its helper', () => {
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /navigateSites: NAVIGATE_SITES\[agent\] \?\? \[\],[\s\S]{0,200}agent,/)
  const chrome = readFileSync(new URL('../bridge/chrome.mjs', import.meta.url), 'utf8')
  assert.match(chrome, /labelProblem\(label, \{ host, agent \}\)/)
  assert.match(chrome, /export function chromeServer\(\{ allowWrites, actSites = \[\], navigateSites = null, agent = null \}\)/)
})

test('AI Studio project addresses are accepted, token links never', () => {
  assert.equal(demoLinkProblem('https://aistudio.google.com/apps/773eca84'), null)
  assert.match(demoLinkProblem('https://id-preview--x.lovable.app/?__lovable_token=eyJ&__lovable_receipt=x'), /access token/)
})

test('the new tools are classified: the brief only reads, the rest write the project\'s own data', () => {
  assert.equal(decideTool('mcp__jarvis_memory__builder_brief'), true)
  for (const t of ['start_demo', 'builder_out_of_quota', 'finish_demo', 'check_built_demo']) {
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`, false, { projectWrites: true }), true, t)
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`, false, { projectWrites: false }), false, t)
  }
  const agent = readFileSync(new URL('../.claude/agents/site-maker.md', import.meta.url), 'utf8')
  for (const t of ['builder_brief', 'builder_out_of_quota', 'finish_demo', 'check_built_demo']) assert.ok(agent.includes(`mcp__jarvis_memory__${t}`), t)
  assert.match(agent, /One lead, one builder/)
  assert.match(agent, /Never publish, deploy, share/)
})
