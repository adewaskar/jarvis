// Step 3: the build watcher, phone screenshots, and the approval screen's demos.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { startDemo } from '../bridge/demostart.mjs'
import { forgetCodeReads } from '../bridge/codeview.mjs'
import { builderBrief } from '../bridge/sitebrief.mjs'
import { renderDemo } from '../bridge/builder.mjs'
import { JOBS_SCHEMA, createJobRunner, migrateJobs } from '../bridge/jobs.mjs'
import { builtDemos } from '../bridge/approvals.mjs'
import { phonePage } from '../bridge/demos-http.mjs'
import { jobAnnouncement, runningAnnouncement } from '../src/lib/announce.ts'
import {
  PHONE_UNDO_SCRIPT,
  decodePng,
  encodePng,
  labelFor,
  labelPng,
  leadFolderName,
  phoneViewScript,
  scriptReply,
} from '../bridge/screens.mjs'
import { MIN_WINDOW_HEIGHT, TALL_WAIT_MS, TOO_SMALL, WINDOW_HEIGHT_SCRIPT, waitForTallWindow } from '../bridge/watcher.mjs'
import { briefArrival, briefSent, chatPart, putBrief, putBriefScript } from '../bridge/watcher.mjs'
import { PREVIEW_SCROLL, PREVIEW_STATE_SCRIPT, WATCH_LIMIT_MS, afterBrief, checkGap, judge, ownScreens, projectAddress, readyLine, tabInfo, titleName, watchBuild } from '../bridge/watcher.mjs'

const NOW = new Date('2026-12-03T10:00:00')

// ---- Pictures ---------------------------------------------------------------------

const solid = (width, height, [r, g, b]) => {
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) rgba.set([r, g, b, 255], i * 4)
  return { width, height, rgba }
}
const pixel = (img, x, y) => [...img.rgba.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)]

test('PNGs are read and written with zlib only, filters included', async () => {
  const img = solid(40, 30, [10, 120, 200])
  const back = decodePng(encodePng(img))
  assert.equal(back.width, 40)
  assert.equal(back.height, 30)
  assert.ok(back.rgba.equals(img.rgba))
  // An RGB PNG whose rows use the Sub, Up, Average and Paeth filters, as Chrome writes them.
  const { deflateSync, crc32 } = await import('node:zlib')
  const w = 3
  const rows = [
    [1, 10, 20, 30, 5, 5, 5, 5, 5, 5], // Sub: (10,20,30) (15,25,35) (20,30,40)
    [2, 1, 1, 1, 1, 1, 1, 1, 1, 1], // Up: +1 on the row above
    [3, 0, 0, 0, 0, 0, 0, 0, 0, 0], // Average
    [4, 0, 0, 0, 0, 0, 0, 0, 0, 0], // Paeth
  ]
  const raw = Buffer.from(rows.flat())
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.from([0, 0, 0, w, 0, 0, 0, 4, 8, 2, 0, 0, 0])
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  const d = decodePng(png)
  assert.deepEqual(pixel(d, 2, 0), [20, 30, 40, 255])
  assert.deepEqual(pixel(d, 0, 1), [11, 21, 31, 255])
  assert.deepEqual(pixel(d, 0, 2), [5, 10, 15, 255]) // average of 0 (left) and the row above, halved
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/)
})

test('every saved picture carries a demo label drawn into its top-right corner', () => {
  const img = solid(488, 600, [250, 250, 250])
  const out = decodePng(labelPng(encodePng(img), 'CONTOH / DEMO'))
  // The corner is darkened by the label box; the rest of the picture is untouched.
  const corner = out.rgba.subarray(0, out.width * 40 * 4)
  let dark = 0
  let white = 0
  for (let i = 0; i < corner.length; i += 4) {
    if (corner[i] < 60) dark++
    if (corner[i] === 255 && corner[i + 1] === 255) white++
  }
  assert.ok(dark > 500, 'the dark box is there')
  assert.ok(white > 50, 'the white letters are there')
  assert.deepEqual(pixel(out, 10, 300), [250, 250, 250, 255])
  assert.deepEqual(pixel(out, 300, 590), [250, 250, 250, 255])
  assert.equal(labelFor('id'), 'CONTOH / DEMO')
  assert.equal(labelFor('ar'), 'DEMO')
  assert.equal(labelFor('en'), 'DEMO')
})

test('the phone view is a fixed script that only restyles our tab and puts every style back', () => {
  const a = phoneViewScript()
  assert.equal(a, phoneViewScript(), 'fixed: nothing from outside gets in')
  assert.match(a, /^await \(async \(\) =>/)
  assert.match(a, /width:390px/)
  assert.match(a, /window\.__jarvisPhone = saved/)
  assert.match(PHONE_UNDO_SCRIPT, /for \(const \[e, style\] of window\.__jarvisPhone/)
  for (const s of [a, PHONE_UNDO_SCRIPT, PREVIEW_STATE_SCRIPT]) {
    assert.doesNotMatch(s, /\.click\(|dispatchEvent|fetch\(|XMLHttpRequest|localStorage|\.value\s*=|location\s*=|window\.open|\.src\s*=/)
  }
  // The preview's address (with its key) stays in the page: only the area to capture comes back.
  assert.doesNotMatch(a, /\.src\b/)
  assert.deepEqual(PREVIEW_SCROLL, { 1: -60, 2: 5, 3: 60 })
  assert.deepEqual(scriptReply('x JARVIS<<{"w":390}>>JARVIS y'), { w: 390 })
  assert.deepEqual(scriptReply('JARVIS<<!no preview>>JARVIS'), { problem: 'no preview' })
})

test('our own demos name their menu and contact sections, for the phone page', () => {
  const lead = { id: 3, name: 'Kopi Senja', language: 'id', category: 'Cafe', phone: '+62 812 3456 7890', address: 'Jl. Melati 12', hours: 'Setiap hari', details: JSON.stringify({ favourites: ['Es Kopi Susu'] }) }
  const html = Object.values(renderDemo(lead, { photoFiles: [] }).files).join('\n')
  assert.match(html, /id="menu"/)
  assert.match(html, /id="contact"/)
})

test('our own demo is shown at phone width by a page with no script, at the section asked for', () => {
  const p = phonePage('/demo-phone/kopi-senja-3/?s=menu')
  assert.equal(p.status, 200)
  assert.match(p.body, /<iframe src="\/demo\/kopi-senja-3\/index.html#menu"/)
  assert.match(p.body, /width:390px/)
  assert.doesNotMatch(p.body, /<script/i)
  assert.match(p.headers['content-security-policy'], /default-src 'none'/)
  assert.doesNotMatch(p.headers['content-security-policy'], /script-src/)
  assert.equal(phonePage('/demo-phone/../secret/').status, 404)
  assert.equal(phonePage('/demo-phone/kopi/?s=a"><script>').status, 404)
})

// ---- Judging one check ----------------------------------------------------------------

test('a build is finished only when the working signs are gone, the preview is there and nothing changed twice', () => {
  const brief = 'Build a website.\nNever add a quota counter or anything that could fail to build in the preview.\nName this project exactly: "7 Andarena Cafe demo".'
  let state = { lastText: null, same: 0, seenWork: false }
  const step = (pageText, preview = true, busy = false) => {
    const j = judge({ pageText, brief, preview, busy }, state)
    state = j.state
    return j.verdict
  }
  // An old preview, unchanged, before the builder starts: not finished.
  assert.equal(step(`${brief}`), 'working')
  assert.equal(step(`${brief}`), 'working')
  // The builder works (text changes, a working sign), then settles.
  assert.equal(step(`${brief}\nThinking…`), 'working')
  assert.equal(step(`${brief}\nGenerating files`, true, true), 'working')
  assert.equal(step(`${brief}\nRan for 3m. Built.`), 'working')
  assert.equal(step(`${brief}\nRan for 3m. Built.`), 'ready')
  // The brief's own words ("quota", "fail to build") never count.
  assert.equal(afterBrief(`${brief}\nDone.`, brief), '\nDone.')

  const once = (pageText, preview = true) => judge({ pageText, brief, preview, busy: false }, { lastText: 'x', same: 0, seenWork: true }).verdict
  assert.equal(once(`${brief}\nYou have reached your daily limit. Upgrade to continue.`), 'quota')
  assert.equal(once(`${brief}\nYour workspace ran out of credits.`), 'quota')
  assert.equal(once(`${brief}\nSomething went wrong. Please try again.`), 'error')
  const q = { lastText: `${brief}\nWhich colours would you like?`, same: 1, seenWork: true }
  assert.equal(judge({ pageText: q.lastText, brief, preview: false, busy: false }, q).verdict, 'question')
  // With a preview, a closing question is noted but the build still counts as finished.
  const ready = judge({ pageText: q.lastText, brief, preview: true, busy: false }, q)
  assert.equal(ready.verdict, 'ready')
  assert.equal(ready.asked, true)
  const gap = checkGap(() => 0.5)
  assert.ok(gap >= 20_000 && gap <= 30_000)
})

test('tab details, the project address and its name are read without keys', () => {
  const reply = { result: { content: [{ type: 'text', text: JSON.stringify({ availableTabs: [{ tabId: 5, title: '7 Andarena Cafe demo | Google AI Studio', url: 'https://aistudio.google.com/apps/abc?showCode=true' }] }) }] } }
  assert.deepEqual(tabInfo(reply, 5), { url: 'https://aistudio.google.com/apps/abc?showCode=true', title: '7 Andarena Cafe demo | Google AI Studio' })
  assert.equal(tabInfo(reply, 6), null)
  assert.equal(projectAddress('https://aistudio.google.com/apps/abc?showCode=true#x'), 'https://aistudio.google.com/apps/abc')
  assert.equal(projectAddress('https://abc.run.app/?key=secret'), null, 'a preview link is never recorded')
  assert.equal(titleName('7 Andarena Cafe demo | Google AI Studio'), '7 Andarena Cafe demo')
  assert.equal(
    readyLine({ name: 'Andarena Cafe', builderName: 'Google AI Studio', check: { clean: true, static: true, claims: [] }, screens: 3, recorded: true }),
    'The Andarena Cafe demo is ready in Google AI Studio: clean, 3 screenshots on the approval screen.',
  )
  assert.match(readyLine({ name: 'X', builderName: 'Bolt', check: { clean: false, static: false, claims: [{}, {}] }, screens: 0, recorded: false }), /finished but not recorded in Bolt: not static, flagged for you, 2 possible invented claims flagged for you, no screenshots/)
})

// ---- A whole watch, against a fake browser ----------------------------------------------

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-watch-'))
  const db = openDatabase(dir)
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: `https://maps.app.goo.gl/w${Math.random()}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.', evidence: 'Six reviews ask for the menu.',
    category: 'Cafe', language: 'id', phone: '+62 812 3456 7890', address: 'Jl. Melati No. 12, Bandung', hours: 'Setiap hari 08.00–22.00',
    rating: 4.6, review_count: 120,
  })
  saveLeadDetails(db, id, { photos: [1, 2, 3].map((i) => `https://lh3.googleusercontent.com/gps-cs-s/w${i}`), favourites: ['Es Kopi Susu'] })
  return { dir, db, id }
}

const reply = (text) => ({ result: { content: [{ type: 'text', text }] } })
const PNG = encodePng(solid(488, 700, [240, 240, 240]))

/**
 * A browser that plays a build: page texts in turn, then a Code view read.
 * Records every call, so the test can see nothing was clicked or typed.
 */
function fakeBrowser({ tabId, title, url, texts, read, tabGoneAfter = Infinity, preview = true, heights = [800] }) {
  let hi = 0
  const calls = []
  let t = 0
  let contexts = 0
  const browser = async (name, args) => {
    calls.push({ name, args })
    if (name === 'tabs_context_mcp') {
      contexts += 1
      const tabs = contexts > tabGoneAfter ? [] : [{ tabId, title, url }]
      return reply(JSON.stringify({ availableTabs: tabs }))
    }
    if (name === 'get_page_text') return reply(texts[Math.min(t++, texts.length - 1)])
    if (name === 'navigate') return reply('ok')
    if (name === 'computer' && args.action === 'zoom') return { result: { content: [{ type: 'text', text: 'captured' }, { type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }] } }
    if (name === 'computer') return reply('done')
    if (name === 'javascript_tool') {
      const s = args.text
      if (s === PREVIEW_STATE_SCRIPT) return reply(`JARVIS<<${JSON.stringify({ preview, busy: false })}>>JARVIS`)
      if (s === PHONE_UNDO_SCRIPT) return reply('JARVIS<<{}>>JARVIS')
      if (s === WINDOW_HEIGHT_SCRIPT) return reply(`JARVIS<<{"h":${heights[Math.min(hi++, heights.length - 1)]}}>>JARVIS`)
      if (s.includes('jarvisPhone = saved')) return reply('JARVIS<<{"x":0,"y":0,"w":390,"h":700}>>JARVIS')
      if (s.includes('__jarvisCodeRead')) return reply(`JARVIS<<0/1|${JSON.stringify(read)}>>JARVIS`)
      return reply('JARVIS<<{}>>JARVIS')
    }
    throw new Error(`unexpected browser call ${name}`)
  }
  return { browser, calls }
}

const clock = (step = 25_000) => {
  let t = 0
  return { now: () => t, sleep: async (ms) => { t += ms ?? step } }
}

test('a finished build is checked, screenshotted with labels, recorded and announced in one sentence', async () => {
  forgetCodeReads()
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['aistudio'], now: NOW })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'aistudio').brief
  const title = `${id} Kopi Senja demo | Google AI Studio`
  const { browser, calls } = fakeBrowser({
    tabId: 77,
    title,
    url: 'https://aistudio.google.com/apps/abc-123',
    texts: [`${brief}\nThinking…`, `${brief}\nGenerating`, `${brief}\nRan for 2m. Built.`, `${brief}\nRan for 2m. Built.`],
    read: {
      title,
      files: 12,
      server: [{ p: '/package.json', why: ['uses @google/genai'] }],
      read: [{ p: '/src/App.tsx', s: ['Kopi Senja', 'Es Kopi Susu', '4.6 dari 120 ulasan'] }],
    },
  })
  const c = clock()
  const steps = []
  const r = await watchBuild({ db, projectDir: dir, browser, sleep: c.sleep, now: c.now, random: () => 0.5, order: ['aistudio'] }, { leadId: id, builder: 'aistudio', tabId: 77 }, { onStep: (s) => steps.push(s) })
  assert.equal(r.failed, false, r.report)
  assert.equal(r.speak, 'The Kopi Senja demo is ready in Google AI Studio: clean, 3 screenshots on the approval screen.')
  assert.match(r.report, /Static: yes/)
  assert.match(r.report, /Not counted \(template files the app does not use\): \/package\.json/)
  assert.match(r.report, /Screenshots \(top, one screen down, end of the page\)/)
  // Recorded, with the project's address (no ?showCode) and its name, and the checks kept.
  const row = db.prepare("SELECT * FROM demos WHERE business_id = ? AND template = 'aistudio'").get(id)
  assert.equal(row.state, 'built')
  assert.equal(row.local_path, 'https://aistudio.google.com/apps/abc-123')
  assert.equal(row.project_name, `${id} Kopi Senja demo`)
  assert.equal(JSON.parse(row.checks).clean, true)
  const screens = JSON.parse(row.screens)
  assert.deepEqual(screens, [1, 2, 3].map((n) => `demos/${leadFolderName(lead)}/screens/${n}.png`))
  for (const s of screens) {
    const img = decodePng(readFileSync(join(dir, s)))
    assert.ok(pixel(img, img.width - 20, 12)[0] < 100 || pixel(img, img.width - 20, 12)[0] === 255, 'labelled')
  }
  // While watching it only read; afterwards it opened the Code view by address,
  // and never clicked, typed or pressed a key anywhere.
  assert.ok(!calls.some((x) => x.name === 'computer' && ['left_click', 'type', 'key'].includes(x.args.action)))
  assert.deepEqual(calls.filter((x) => x.name === 'navigate').map((x) => x.args.url), ['https://aistudio.google.com/apps/abc-123?showCode=true', 'https://aistudio.google.com/apps/abc-123'])
  assert.ok(steps.some((s) => /still building/.test(s)))
})

test('the watcher stops and says so when the tab is closed, the build takes over 12 minutes, or the builder shows an error', async () => {
  forgetCodeReads()
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['aistudio'], now: NOW })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'aistudio').brief
  const base = { tabId: 9, title: 'x', url: 'https://aistudio.google.com/apps/q', read: {} }

  const closed = fakeBrowser({ ...base, texts: [`${brief}\nThinking`], tabGoneAfter: 1 })
  const c1 = clock()
  const r1 = await watchBuild({ db, projectDir: dir, browser: closed.browser, sleep: c1.sleep, now: c1.now }, { leadId: id, builder: 'aistudio', tabId: 9 })
  assert.equal(r1.failed, true)
  assert.match(r1.speak, /tab for the Kopi Senja demo was closed/)

  let n = 0
  const slow = fakeBrowser({ ...base, texts: Array.from({ length: 60 }, () => `${brief}\nThinking ${n++}`) })
  const c2 = clock()
  const r2 = await watchBuild({ db, projectDir: dir, browser: slow.browser, sleep: c2.sleep, now: c2.now }, { leadId: id, builder: 'aistudio', tabId: 9 })
  assert.match(r2.speak, /taking over 12 minutes/)
  assert.ok(c2.now() > WATCH_LIMIT_MS)

  const broken = fakeBrowser({ ...base, texts: [`${brief}\nThinking`, `${brief}\nSomething went wrong. Please try again.`] })
  const c3 = clock()
  const r3 = await watchBuild({ db, projectDir: dir, browser: broken.browser, sleep: c3.sleep, now: c3.now }, { leadId: id, builder: 'aistudio', tabId: 9 })
  assert.match(r3.report, /showed an error.*Something went wrong/)
  assert.match(r3.speak, /left it as it is/)
  // Never retried: still the one demo row, still being built, and no navigation.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM demos WHERE business_id = ?').get(id).n, 1)
  assert.ok(!broken.calls.some((x) => x.name === 'navigate' || (x.name === 'computer' && x.args.action !== 'zoom')))
})

test('out of quota is recorded as the Site Maker does, and the same lead goes on in the next builder', async () => {
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['aistudio', 'lovable'], now: NOW })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'aistudio').brief
  const { browser } = fakeBrowser({ tabId: 4, title: 'x', url: 'https://aistudio.google.com/apps/half', texts: [`${brief}\nYou have reached your daily limit.`], read: {} })
  const c = clock()
  const continued = []
  const r = await watchBuild(
    { db, projectDir: dir, browser, sleep: c.sleep, now: c.now, order: ['aistudio', 'lovable'], continueIn: (leadId, b) => continued.push([leadId, b]) },
    { leadId: id, builder: 'aistudio', tabId: 4 },
  )
  assert.equal(r.failed, true)
  assert.match(r.speak, /^Google AI Studio is out of quota until .*, switching to Lovable, sir\.$/)
  assert.deepEqual(continued, [[id, 'lovable']])
  const rows = db.prepare('SELECT template, state, local_path FROM demos WHERE business_id = ? ORDER BY id').all(id).map((x) => ({ ...x }))
  assert.deepEqual(rows, [
    { template: 'aistudio', state: 'abandoned', local_path: 'https://aistudio.google.com/apps/half' },
    { template: 'lovable', state: 'started', local_path: null },
  ])
})

test('our own builder\'s demo gets the same three labelled screenshots from the local phone page', async () => {
  const { dir, db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  db.prepare("INSERT INTO demos (business_id, template, local_path, built_at) VALUES (?, 'cafe-id', ?, '2026-12-03 10:00')").run(id, join(dir, 'demos', leadFolderName(lead)))
  const calls = []
  const browser = async (name, args) => {
    calls.push({ name, args })
    if (name === 'tabs_create_mcp') return reply('{"tabId": 123456}')
    if (name === 'computer' && args.action === 'screenshot') return reply('Successfully captured screenshot (1280x800, jpeg)')
    if (name === 'computer' && args.action === 'zoom') return { result: { content: [{ type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }] } }
    return reply('ok')
  }
  const r = await ownScreens({ db, projectDir: dir, browser, sleep: async () => {}, phoneBase: 'http://localhost:8787/demo-phone' }, id)
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.saved.length, 3)
  for (const s of r.saved) assert.ok(existsSync(join(dir, s)))
  assert.deepEqual(calls.filter((c) => c.name === 'navigate').map((c) => c.args.url), [
    `http://localhost:8787/demo-phone/${leadFolderName(lead)}/`,
    `http://localhost:8787/demo-phone/${leadFolderName(lead)}/?s=menu`,
    `http://localhost:8787/demo-phone/${leadFolderName(lead)}/?s=contact`,
  ])
  assert.deepEqual(calls.find((c) => c.args?.action === 'zoom').args.region, [0, 0, 390, 800])
  assert.ok(calls.filter((c) => c.args?.action === 'hover').every((c) => c.args.coordinate[0] > 390), 'the mouse arrow is moved off the page first')
  assert.ok(calls.some((c) => c.name === 'tabs_close_mcp'), 'its own tab is closed again')
  assert.deepEqual(readdirSync(join(dir, 'demos', leadFolderName(lead), 'screens')).sort(), ['1.png', '2.png', '3.png'])
})

// ---- Jobs, the approval screen, the spoken line ----------------------------------------------

test('an older jobs table is moved to the new shape with its rows, and a watcher job records its line and no cost', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-jobs-'))
  const old = new DatabaseSync(join(dir, 'old.db'))
  old.exec(JOBS_SCHEMA.replace(", 'watch'", '').replace(',\n  speak TEXT', ''))
  old.prepare("INSERT INTO jobs (kind, title, task, status, created_at) VALUES ('daily', 'Daily run', 'plan', 'done', '2026-12-01 09:00')").run()
  migrateJobs(old)
  migrateJobs(old)
  assert.equal(old.prepare('SELECT title FROM jobs').get().title, 'Daily run')
  assert.match(old.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs'").get().sql, /'watch'/)

  const db = openDatabase(dir)
  const seen = []
  const runner = createJobRunner({
    database: () => db,
    agents: {},
    rules: '',
    runQuery: () => {
      throw new Error('no model for a watcher')
    },
    servers: () => ({}),
    policyHook: async () => ({}),
    broadcast: (j) => seen.push(j),
    watch: async (task, { onStep }) => {
      onStep('check 1: still building')
      return { report: `watched lead ${task.leadId}`, speak: 'The Kopi demo is ready.' }
    },
  })
  assert.equal(runner.start({ kind: 'watch', task: 'lead 3' }).started, false, 'a watcher needs its build')
  const r = runner.start({ kind: 'watch', title: 'Watching the Kopi build', task: { leadId: 3, builder: 'aistudio', tabId: 5 } })
  assert.equal(r.started, true)
  await new Promise((res) => setTimeout(res, 50))
  const job = runner.get(r.id)
  assert.equal(job.status, 'done')
  assert.equal(job.kind, 'watch')
  assert.equal(job.speak, 'The Kopi demo is ready.')
  assert.equal(job.cost, 0)
  assert.equal(job.steps, 1)
  assert.equal(jobAnnouncement(job), 'The Kopi demo is ready.')
  assert.equal(jobAnnouncement({ ...job, status: 'cancelled' }), null)
  assert.equal(jobAnnouncement({ kind: 'daily', title: 'Daily run', status: 'done', speak: null }), 'The daily run has finished, sir. Ask me how it went.')
  // A line asked while running is said; a finished job's line goes through jobAnnouncement.
  assert.equal(runningAnnouncement({ kind: 'watch', status: 'running', speak: TOO_SMALL }), TOO_SMALL)
  assert.equal(runningAnnouncement({ kind: 'watch', status: 'done', speak: 'x' }), null)
  assert.equal(runningAnnouncement({ kind: 'helper', status: 'running', speak: 'x' }), null)
})

test('the watcher can tell the owner something while it runs', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(JOBS_SCHEMA)
  const seen = []
  const runner = createJobRunner({
    database: () => db,
    agents: {},
    rules: '',
    runQuery: () => {
      throw new Error('no model for a watcher')
    },
    servers: () => ({}),
    policyHook: async () => ({}),
    broadcast: (j) => seen.push(j),
    watch: async (task, { say }) => {
      say(TOO_SMALL)
      await new Promise((res) => setTimeout(res, 20))
      return { report: 'done', speak: 'The Kopi demo is ready.' }
    },
  })
  const r = runner.start({ kind: 'watch', title: 'Watching', task: { leadId: 3, builder: 'aistudio', tabId: 5 } })
  await new Promise((res) => setTimeout(res, 80))
  assert.ok(seen.some((j) => j.id === r.id && j.status === 'running' && j.speak === TOO_SMALL), 'the running job carried the line')
  assert.equal(runner.get(r.id).speak, 'The Kopi demo is ready.')
})

test('a build finished in a short window is checked and recorded, but no short pictures are saved', async () => {
  forgetCodeReads()
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['aistudio'], now: NOW })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'aistudio').brief
  const title = `${id} Kopi Senja demo | Google AI Studio`
  const { browser, calls } = fakeBrowser({
    tabId: 77,
    title,
    url: 'https://aistudio.google.com/apps/abc-123',
    texts: [`${brief}\nThinking…`, `${brief}\nRan for 2m. Built.`, `${brief}\nRan for 2m. Built.`],
    read: { title, files: 12, server: [], read: [{ p: '/src/App.tsx', s: ['Kopi Senja'] }] },
    heights: [454],
  })
  const c = clock()
  const said = []
  const r = await watchBuild({ db, projectDir: dir, browser, sleep: c.sleep, now: c.now, random: () => 0.5, order: ['aistudio'] }, { leadId: id, builder: 'aistudio', tabId: 77 }, { say: (s) => said.push(s) })
  assert.equal(r.failed, false, r.report)
  assert.deepEqual(said, [TOO_SMALL])
  assert.match(r.report, /Screenshots stopped: Chrome's window was 454 px tall, under the 780 px/)
  assert.equal(r.speak, 'The Kopi Senja demo is ready in Google AI Studio: clean, no screenshots. Chrome was too small for the screenshots, sir.')
  assert.equal(db.prepare("SELECT screens FROM demos WHERE business_id = ? AND template = 'aistudio'").get(id).screens, null)
  assert.ok(!calls.some((x) => x.name === 'computer' && x.args.action === 'zoom'), 'no picture was taken')
  assert.ok(!calls.some((x) => x.name === 'javascript_tool' && x.args.text.includes('jarvisPhone = saved')), 'the preview was not restyled')
})

test('a window under 780 px tall gets no short pictures: the owner is asked to maximize, for up to 2 minutes', async () => {
  assert.equal(MIN_WINDOW_HEIGHT, 780)
  assert.equal(TALL_WAIT_MS, 120_000)
  assert.doesNotMatch(WINDOW_HEIGHT_SCRIPT, /\.click\(|dispatchEvent|resize|location/)
  // Made taller after the first warning: pictures go ahead.
  const grew = fakeBrowser({ tabId: 1, heights: [454, 454, 800] })
  const said = []
  const steps = []
  const c = clock()
  const ok = await waitForTallWindow({ browser: grew.browser, sleep: c.sleep, now: c.now }, 1, { onStep: (s) => steps.push(s), say: (s) => said.push(s) })
  assert.deepEqual(ok, { ok: true, h: 800 })
  assert.deepEqual(said, [TOO_SMALL], 'told once, not every check')
  assert.match(steps[0], /maximize it.*454 px tall, needs 780/)
  assert.ok(!grew.calls.some((x) => x.name === 'computer' && x.args.action !== 'screenshot'), 'nothing is clicked or resized')
  // Never made taller: stops after 2 minutes.
  const small = fakeBrowser({ tabId: 1, heights: [454] })
  const c2 = clock()
  const no = await waitForTallWindow({ browser: small.browser, sleep: c2.sleep, now: c2.now }, 1)
  assert.deepEqual(no, { ok: false, h: 454 })
  assert.equal(c2.now(), TALL_WAIT_MS)
  // A page that runs no script: the height comes from a screenshot.
  const shot = { calls: [] }
  const plain = async (name, args) => {
    shot.calls.push({ name, args })
    if (name === 'javascript_tool') throw new Error('refused by the page')
    return reply('Successfully captured screenshot (1280x790, jpeg)')
  }
  assert.deepEqual(await waitForTallWindow({ browser: plain, sleep: async () => {} }, 1), { ok: true, h: 790 })
})

test('the approval screen lists each built demo with its screenshots, builder, project, checks and open flags', async () => {
  const { dir, db, id } = setup()
  await startDemo(db, dir, id, { order: ['aistudio'], now: NOW })
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const folder = leadFolderName(lead)
  db.prepare("UPDATE demos SET state = 'built', local_path = 'https://aistudio.google.com/apps/abc', project_name = ?, screens = ?, checks = ? WHERE business_id = ?").run(
    `${id} Kopi Senja demo`,
    JSON.stringify([1, 2, 3].map((n) => `demos/${folder}/screens/${n}.png`).concat(['demos/../secret.png'])),
    JSON.stringify({ clean: false, claims: [{ kind: 'year', text: 'sejak 2015' }], static: true, notStatic: null, unusedServer: null }),
    id,
  )
  db.prepare("INSERT INTO owner_flags (business_id, kind, request, created_at) VALUES (?, 'other', 'Possible invented content: sejak 2015', '2026-12-03 10:00')").run(id)
  const [d] = builtDemos(db)
  assert.equal(d.name, 'Kopi Senja')
  assert.equal(d.builder, 'Google AI Studio')
  assert.equal(d.projectName, `${id} Kopi Senja demo`)
  assert.equal(d.projectUrl, 'https://aistudio.google.com/apps/abc')
  assert.deepEqual(d.screens, [1, 2, 3].map((n) => `/demo/${folder}/screens/${n}.png`), 'only files inside the lead\'s folder')
  assert.equal(d.checks.claims[0].text, 'sejak 2015')
  assert.match(d.flags[0].request, /sejak 2015/)
  // A preview link with a key is never offered.
  db.prepare("UPDATE demos SET local_path = 'https://x.run.app/?key=abc' WHERE business_id = ?").run(id)
  assert.equal(builtDemos(db)[0].projectUrl, null)
  // And the screen itself has no send button for demos.
  const ui = readFileSync(new URL('../src/ui/Approvals.tsx', import.meta.url), 'utf8')
  const card = ui.slice(ui.indexOf('function DemoCard'))
  assert.doesNotMatch(card, /<button|WhatsApp|publish\(/i)
  assert.match(card, /Open project/)
})

// The lead 6 run (2026-12-03): Lovable got only the brief's first paragraph and asked a question.
const lovablePage = (brief, tip) => `Title: Lovable
---
Local Business Showcase
Response ready

${brief.split('\n')[0]}

Today at 10:13 PM
Asked which real local business to build the demo for

I'll hold off on building until you tell me which real local business this is for.

Today at 10:13 PM
Which real local business is this for, and where is it located?
2
2 questions waiting
Your answer…

Skip
Submit
Get notified when Lovable finishes

Turn on notifications
Not now
Ask Lovable...

Build
Loading preview
${tip}
Chat
Publish`
// As AI Studio shows a sent brief: markdown, so list numbers and bullets are gone.
const markdownPage = (brief) => 'Gemini\n' + brief.split('\n').map((l) => l.replace(/^\s*(?:\d+[a-z]?\.|-)\s+/, '')).join('\n\n') + '\nRunning for 12s'

test('a brief that did not arrive whole is told apart from one shown as markdown', () => {
  const { db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'lovable').brief
  assert.equal(briefArrival(markdownPage(brief), brief).verdict, 'whole')
  const cut = briefArrival(chatPart(lovablePage(brief, 'Add payments to your app')), brief)
  assert.equal(cut.verdict, 'cut')
  assert.equal(cut.found, 1)
  assert.ok(cut.total > 20)
  assert.equal(briefArrival('Lovable dashboard', brief).verdict, 'unknown')
})

test("Lovable's question form is a question, and its rotating tips and stuck preview are not work", () => {
  const { db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'lovable').brief
  const a = lovablePage(brief, 'Explore ideas in Chat')
  const b = lovablePage(brief, 'Add payments to your app')
  assert.equal(chatPart(a), chatPart(b), 'only the chat is compared')
  const j = judge({ pageText: a, brief, preview: false, busy: false }, { lastText: null, same: 0, seenWork: false })
  assert.equal(j.verdict, 'question')
  assert.equal(j.words, 'Which real local business is this for, and where is it located?')
  // "Loading preview" after "Response ready" is not work; without it, it is.
  const stuck = `${brief}\nResponse ready\nAll done.\nLoading preview`
  const s1 = judge({ pageText: stuck, brief, preview: true, busy: false }, { lastText: stuck, same: 1, seenWork: true })
  assert.equal(s1.verdict, 'ready')
  const loading = `${brief}\nWriting the pages.\nLoading preview`
  assert.equal(judge({ pageText: loading, brief, preview: true, busy: false }, { lastText: loading, same: 1, seenWork: true }).verdict, 'working')
})

test('the watcher stops and says so when the brief did not arrive whole, and answers nothing', async () => {
  forgetCodeReads()
  const { dir, db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'lovable').brief
  const page = lovablePage(brief, 'Add payments to your app')
  const { browser, calls } = fakeBrowser({ tabId: 51, title: 'Lovable', url: 'https://lovable.dev/projects/p1', texts: [page], preview: false })
  const c = clock()
  const r = await watchBuild({ db, projectDir: dir, browser, sleep: c.sleep, now: c.now, random: () => 0.5, order: ['lovable'] }, { leadId: id, builder: 'lovable', tabId: 51 })
  assert.equal(r.failed, true)
  assert.match(r.report, /did not arrive whole in Lovable.*only 1 of \d+ lines.*Lovable then asked: "Which real local business is this for/)
  assert.match(r.speak, /did not arrive whole in Lovable, sir/)
  assert.ok(!calls.some((x) => x.name === 'navigate' || (x.name === 'computer' && ['left_click', 'type', 'key'].includes(x.args.action))), 'nothing touched')
})

test('put_brief puts the whole brief in from code, unsent, only on the builder\'s own site', async () => {
  const { db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const brief = builderBrief(lead, 'lovable').brief
  const script = putBriefScript(brief)
  assert.match(script, /^await \(async \(text\) =>/)
  assert.ok(script.endsWith(`})(${JSON.stringify(brief)})`), 'the brief from code, exactly')
  const code = script.slice(0, script.lastIndexOf('})('))
  // AI Studio's box is contenteditable="plaintext-only" (live, 2026-12-03); Lovable's and Bolt's "true".
  assert.ok(code.includes(`[contenteditable]:not([contenteditable="false"])`))
  assert.doesNotMatch(code, /KeyboardEvent|keydown|Enter|\.click\(|submit|requestSubmit|fetch\(|location/, 'never sends anything')
  const make = (url, answer) => {
    const calls = []
    const browser = async (name, args) => {
      calls.push({ name, args })
      if (name === 'tabs_context_mcp') return reply(JSON.stringify({ availableTabs: [{ tabId: 51, title: 'Lovable', url }] }))
      if (name === 'javascript_tool') return reply(`JARVIS<<${JSON.stringify(answer)}>>JARVIS`)
      if (name === 'get_page_text') return reply(answer.page)
      throw new Error(`unexpected ${name}`)
    }
    return { browser, calls }
  }
  const good = make('https://lovable.dev/projects/p1', { ok: true, chars: 5000, want: 5000 })
  const r = await putBrief({ db, browser: good.browser }, { leadId: id, builder: 'lovable', tabId: 51 })
  assert.equal(r.ok, true, r.message)
  assert.match(r.message, /whole brief .* not sent yet/)
  assert.equal(good.calls.find((c) => c.name === 'javascript_tool').args.text, script)
  const elsewhere = make('https://evil.example/lovable.dev', { ok: true })
  const w = await putBrief({ db, browser: elsewhere.browser }, { leadId: id, builder: 'lovable', tabId: 51 })
  assert.equal(w.ok, false)
  assert.match(w.message, /not on Lovable/)
  assert.ok(!elsewhere.calls.some((c) => c.name === 'javascript_tool'), 'nothing run on another site')
  const partial = make('https://lovable.dev/projects/p1', { ok: false, chars: 120, want: 5000 })
  assert.match((await putBrief({ db, browser: partial.browser }, { leadId: id, builder: 'lovable', tabId: 51 })).message, /did not go into the box whole.*Do not send it/)
  const full = make('https://lovable.dev/projects/p1', { problem: 'the prompt box already has text in it: nothing was added' })
  assert.match((await putBrief({ db, browser: full.browser }, { leadId: id, builder: 'lovable', tabId: 51 })).message, /Nothing was put in: the prompt box already has text/)
})

test('brief_sent says plainly whether the whole brief arrived', async () => {
  const { db, id } = setup()
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
  const ask = async (builder, url, title, page) => {
    const browser = async (name) => {
      if (name === 'tabs_context_mcp') return reply(JSON.stringify({ availableTabs: [{ tabId: 9, title, url }] }))
      if (name === 'get_page_text') return reply(page)
      throw new Error(`unexpected ${name}`)
    }
    return briefSent({ db, browser }, { leadId: id, builder, tabId: 9 })
  }
  const ai = builderBrief(lead, 'aistudio')
  const whole = await ask('aistudio', 'https://aistudio.google.com/apps/x', `${ai.projectName} | Google AI Studio`, markdownPage(ai.brief))
  assert.equal(whole.ok, true)
  assert.match(whole.message, /whole brief reached Google AI Studio.*Now call watch_build/)
  const lv = builderBrief(lead, 'lovable').brief
  const cut = await ask('lovable', 'https://lovable.dev/projects/p1', 'Lovable', lovablePage(lv, 'tip'))
  assert.equal(cut.ok, false)
  assert.match(cut.message, /did NOT arrive whole in Lovable: only 1 of \d+ lines.*do not call watch_build/)
  const none = await ask('lovable', 'https://lovable.dev/projects/p1', 'Lovable', 'Loading…')
  assert.match(none.message, /not in Lovable's chat yet/)
})
