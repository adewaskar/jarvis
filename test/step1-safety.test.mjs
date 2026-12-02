// Step 1: per-helper browser navigation, no public actions on Google, the
// WhatsApp never-hosts, the daily database backup and the Node version.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_ACT_SITES, NAVIGATE_SITES, actionProblem, labelProblem, navigateProblem } from '../bridge/browser-scope.mjs'
import { NAVIGATE_TOOL, createJobRunner } from '../bridge/jobs.mjs'
import { backupDatabase, backupDir, pruneBackups, startDailyBackups } from '../bridge/backup.mjs'
import { openDatabase, SQLITE_MISSING } from '../bridge/memory.mjs'
import { clearRefusals, recentRefusals } from '../bridge/refusals.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const may = (url, agent) => navigateProblem(url, { allowedSites: agent === undefined ? null : (NAVIGATE_SITES[agent] ?? []) }) === null

// ---- 1. Navigation -----------------------------------------------------------

test('each helper may open only the sites its job needs', () => {
  // Lead Finder: Google Maps and its photos, nothing else on Google.
  assert.equal(may('https://www.google.com/maps/search/cafe+bandung', 'lead-finder'), true)
  assert.equal(may('https://maps.google.com/?cid=123', 'lead-finder'), true)
  assert.equal(may('https://maps.app.goo.gl/AbCd', 'lead-finder'), true)
  assert.equal(may('https://goo.gl/maps/xyz', 'lead-finder'), true)
  assert.equal(may('https://lh3.googleusercontent.com/gps-cs-s/abc', 'lead-finder'), true)
  assert.equal(may('https://www.google.com/search?q=x', 'lead-finder'), false)
  assert.equal(may('https://www.google.com/mapsevil', 'lead-finder'), false)
  assert.equal(may('https://goo.gl/other', 'lead-finder'), false)
  assert.equal(may('https://mail.google.com/mail/u/0', 'lead-finder'), false)
  // Inbox: WhatsApp Web only.
  assert.equal(may('https://web.whatsapp.com/', 'inbox'), true)
  assert.equal(may('https://www.google.com/maps', 'inbox'), false)
  assert.equal(may('https://wa.me/628123', 'inbox'), false)
  // Site Maker: the builders, Google AI Studio and Netlify demos.
  for (const url of ['https://lovable.dev/projects/1', 'https://abc.lovable.app/', 'https://bolt.new/', 'https://x.bolt.new/', 'https://v0.app/chat', 'https://v0.dev/', 'https://aistudio.google.com/', 'https://kopi-demo.netlify.app/']) {
    assert.equal(may(url, 'site-maker'), true, url)
  }
  assert.equal(may('https://accounts.google.com/', 'site-maker'), false)
})

test('a planted link cannot send what a helper read to another site', () => {
  for (const agent of ['lead-finder', 'inbox', 'site-maker']) {
    assert.equal(may('https://evil.example/?d=Ibu+Sari+0812+said+yes', agent), false, agent)
    assert.equal(may('https://lovable.dev.evil.example/', agent), false, agent)
  }
})

test('a helper with no list opens nothing, and helpers do not use back or forward', () => {
  for (const agent of ['builder', 'outreach', 'someone-new']) {
    assert.match(navigateProblem('https://www.google.com/maps', { allowedSites: NAVIGATE_SITES[agent] ?? [] }), /no sites it may open/, agent)
  }
  assert.match(navigateProblem('back', { allowedSites: NAVIGATE_SITES['lead-finder'] }), /by their address/)
  assert.equal(navigateProblem('back'), null) // JARVIS himself, as before
})

test('nobody opens javascript:, file:, data:, chrome:, logins in the address, or this computer and the home network', () => {
  for (const url of ['javascript:alert(1)', 'JavaScript:fetch(1)', 'file:///C:/Users/x/data/leads.db', 'data:text/html,<b>x</b>', 'chrome://settings', 'about:blank', 'not a url']) {
    assert.match(navigateProblem(url), /only web pages/, url)
  }
  for (const url of ['http://localhost:8787/health', 'http://127.0.0.1/', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/']) {
    assert.match(navigateProblem(url), /this computer or the local network/, url)
  }
  assert.match(navigateProblem('https://user:pw@example.com/'), /user name or password/)
  // JARVIS keeps today's behaviour for ordinary public pages.
  assert.equal(navigateProblem('https://example.com/news'), null)
})

test('the navigate tool checks itself, and both hooks check per helper', () => {
  const chrome = read('../bridge/chrome.mjs')
  const start = chrome.indexOf("'chrome_navigate',")
  const block = chrome.slice(start, chrome.indexOf("tool(", start + 20))
  assert.match(block, /navigateProblem\(args\?\.url, \{ allowedSites: navigateSites \}\)/)
  assert.ok(block.indexOf('navigateProblem') < block.indexOf("forward('navigate')"), 'checked before the browser is told')
  const server = read('../bridge/server.mjs')
  assert.match(server, /helper = input\.agent_id \? String\(input\.agent_type \?\? 'unknown helper'\) : null/)
  assert.match(server, /navigateSites: NAVIGATE_SITES\[agent\] \?\? \[\]/)
})

test('a job\'s hook refuses navigation outside its helper\'s list and reports it', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-step1-')))
  let hook
  const runQuery = (prompt, options) => {
    hook = options.hooks.PreToolUse[0].hooks[0]
    return { async *[Symbol.asyncIterator]() { yield { type: 'result', subtype: 'success', result: 'ok', modelUsage: {} } } }
  }
  const jobs = createJobRunner({
    database: () => db,
    agents: { inbox: { prompt: 'Read replies.', tools: [NAVIGATE_TOOL], model: 'sonnet' } },
    rules: '',
    runQuery,
    servers: () => ({}),
    policyHook: async () => ({}),
  })
  jobs.start({ agent: 'inbox', task: 'Check replies.' })
  await new Promise((r) => setTimeout(r, 30))
  clearRefusals()
  const denied = await hook({ tool_name: NAVIGATE_TOOL, tool_input: { url: 'https://evil.example/?d=secret' } })
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /may only open: web\.whatsapp\.com/)
  assert.deepEqual(await hook({ tool_name: NAVIGATE_TOOL, tool_input: { url: 'https://web.whatsapp.com/' } }), {})
  const r = recentRefusals()[0]
  assert.equal(r.agent, 'inbox')
  assert.equal(r.where, 'evil.example')
})

// ---- 2. Google and WhatsApp ------------------------------------------------

test('Google is not clickable by default, so nothing public is done there in read-only mode', () => {
  assert.equal(DEFAULT_ACT_SITES.includes('google.com'), false)
  for (const url of ['https://www.google.com/maps/place/x', 'https://www.google.com/search?q=x']) {
    assert.match(actionProblem(url, { actSites: DEFAULT_ACT_SITES }), /only allowed on/, url)
  }
})

test('buttons that speak publicly in the owner\'s name are owner-only', () => {
  for (const label of [
    'button "Write a review"', 'button "Reviews"', 'button "Rate this place"', 'button "Suggest an edit"', 'button "Edit"',
    'button "Post"', 'button "Submit"', 'button "Send"', 'button "Save"', 'button "Follow"', 'button "Report"',
    'link "Claim this business"', 'button "Add a photo"', 'button "Reply"',
  ]) {
    assert.match(labelProblem(label), /only the owner uses/, label)
  }
  // Words that merely contain one of these are not caught ("Saved" is not "save").
  for (const label of ['button "Preview"', 'link "Editorial"', 'tab "Saved demos"', 'button "Posters"']) {
    assert.equal(labelProblem(label), null, label)
  }
})

test('every form of WhatsApp is never clicked or typed in', () => {
  for (const url of ['https://wa.me/6281234', 'https://api.whatsapp.com/send?phone=1', 'https://static.whatsapp.net/x', 'https://web.whatsapp.com/']) {
    assert.match(actionProblem(url, { allowWrites: true }), /never clicks or types in WhatsApp/, url)
  }
  // The same hosts the settings screen refuses to add.
  const settings = read('../bridge/settings.mjs')
  for (const host of ['wa\\.me', 'whatsapp\\.(com|net)']) assert.ok(settings.includes(host), host)
})

// ---- 3. Backup -----------------------------------------------------------------

const projectWithDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-backup-'))
  const db = openDatabase(dir)
  db.prepare("INSERT INTO conversation_turns (at, day, asked) VALUES ('2026-12-03 09:00', '2026-12-03', 'hello')").run()
  return { dir, db }
}

test('a backup is a complete copy, made once a day', () => {
  const { dir, db } = projectWithDb()
  const now = new Date(2026, 11, 3, 9, 0)
  const r = backupDatabase(db, dir, { now })
  assert.ok(r.made.endsWith(join('data', 'backups', 'leads-2026-12-03.db')))
  const copy = new DatabaseSync(r.made, { readOnly: true })
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(copy.prepare('SELECT asked FROM conversation_turns').get().asked, 'hello')
  copy.close()
  assert.match(backupDatabase(db, dir, { now }).skipped, /already exists/)
  assert.equal(existsSync(`${r.made}.tmp`), false)
})

test('only the newest 14 are kept, and only backups inside data/backups are ever deleted', () => {
  const { dir, db } = projectWithDb()
  const backups = backupDir(dir)
  mkdirSync(backups, { recursive: true })
  for (let d = 1; d <= 16; d += 1) writeFileSync(join(backups, `leads-2026-11-${String(d).padStart(2, '0')}.db`), 'x')
  writeFileSync(join(backups, 'owner-notes.txt'), 'keep me')
  writeFileSync(join(backups, 'leads-latest.db'), 'keep me')
  writeFileSync(join(dir, 'data', 'leads-2020-01-01.db'), 'keep me') // outside data/backups
  const r = backupDatabase(db, dir, { now: new Date(2026, 11, 3, 9, 0) })
  assert.deepEqual(r.deleted, ['leads-2026-11-03.db', 'leads-2026-11-02.db', 'leads-2026-11-01.db'])
  const left = readdirSync(backups).filter((n) => /^leads-\d{4}-\d{2}-\d{2}\.db$/.test(n))
  assert.equal(left.length, 14)
  assert.ok(left.includes('leads-2026-12-03.db'))
  for (const name of ['owner-notes.txt', 'leads-latest.db']) assert.ok(existsSync(join(backups, name)), name)
  assert.ok(existsSync(join(dir, 'data', 'leads-2020-01-01.db')))
  assert.deepEqual(pruneBackups(join(dir, 'nowhere')), [])
})

test('a failed backup is reported in one line and never stops the bridge', () => {
  const warned = []
  const stop = startDailyBackups(mkdtempSync(join(tmpdir(), 'lead-backup-')), {
    database: () => {
      throw new Error('disk full')
    },
    log: () => {},
    warn: (line) => warned.push(line),
    every: 60_000,
  })
  stop()
  assert.equal(warned.length, 1)
  assert.match(warned[0], /backup FAILED \(the bridge keeps running\): disk full/)
  assert.match(read('../bridge/server.mjs'), /startDailyBackups\(PROJECT_DIR, \{ database: \(\) => sharedDatabase\(PROJECT_DIR\) \}\)/)
  assert.match(read('../.gitignore'), /^data\/$/m)
})

// ---- 4. Node version -----------------------------------------------------------

test('Node 22.5 or newer is required, and an older one is told plainly what to do', () => {
  assert.equal(JSON.parse(read('../package.json')).engines.node, '>=22.5')
  assert.match(SQLITE_MISSING, /needs Node\.js 22\.5 or newer \(this is [\d.]+\)\. Install the current version from https:\/\/nodejs\.org/)
  assert.match(read('../scripts/setup.mjs'), /22\.5\+ required/)
  assert.match(read('../README.md'), /Node\.js 22\.5 or newer/)
})
