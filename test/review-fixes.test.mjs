// One test per finding of the code review of the first Lead Agents build,
// so none of them can come back unnoticed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, sharedDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { canonicalMapsUrl, markDoNotContact, saveLead } from '../bridge/leads.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { checkToolUse, decideTool, fileRoots, MEMORY_PROJECT_WRITES, MEMORY_READS } from '../bridge/policy.mjs'

const fresh = () => mkdtempSync(join(tmpdir(), 'lead-fix-'))
const lead = (over = {}) => ({
  name: 'Warung Sari Rasa',
  maps_url: 'https://www.google.com/maps/place/Warung+Sari+Rasa/@-6.9,107.6,17z/data=!3m1!4b1!4m6!3m5!1s0x2e68e7:0x401e8f1fc28c!8m2',
  benefit: 'Customers ask for the menu in reviews; a menu page answers them.',
  evidence: 'Three reviews ask for the menu online.',
  website_status: 'none',
  city: 'Bandung',
  ...over,
})

test('1. the memory server refuses a missing or misspelled website status (no permissive default)', async () => {
  // The schema itself lives in memory.mjs; the tool must reject, not coerce.
  const source = (await import('node:fs')).readFileSync(new URL('../bridge/memory.mjs', import.meta.url), 'utf8')
  const block = source.slice(source.indexOf('website_status: z'), source.indexOf('category: z'))
  assert.doesNotMatch(block, /\.catch\(/)
  assert.doesNotMatch(block, /\.optional\(/)
})

test('2. memory tools are permitted one by one; unknown ones are withheld', () => {
  for (const t of MEMORY_READS) assert.equal(decideTool(`mcp__jarvis_memory__${t}`), true, t)
  for (const t of MEMORY_PROJECT_WRITES) {
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`), true, t)
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`, false, { projectWrites: false }), false, t)
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`, true, { projectWrites: false }), true, t)
  }
  assert.equal(decideTool('mcp__jarvis_memory__drop_everything'), false)
  for (const t of MEMORY_READS) assert.equal(MEMORY_PROJECT_WRITES.has(t), false, `${t} listed twice`)
})

test("3. file tools cannot rewrite JARVIS's own code, rules or agents, only output folders", () => {
  const dir = fresh()
  for (const sub of ['bridge', 'demos', '.claude/agents', 'clients']) mkdirSync(join(dir, sub), { recursive: true })
  const ctx = {
    allowWrites: true,
    cwd: dir,
    roots: fileRoots({ workspace: dir }),
    project: { dir, writable: ['demos', 'clients', 'notes'] },
  }
  const can = (tool, path) => checkToolUse(tool, { file_path: join(dir, path) }, ctx).allow
  assert.equal(can('Write', 'bridge/policy.mjs'), false)
  assert.equal(can('Edit', 'CLAUDE.md'), false)
  assert.equal(can('Write', '.claude/agents/lead-finder.md'), false)
  assert.equal(can('Write', 'demos/x/index.html'), true)
  assert.equal(can('Write', 'clients/warung.md'), true)
  // Reading the rules is fine.
  assert.equal(can('Read', 'CLAUDE.md'), true)
  // Escaping with .. is judged on the resolved path.
  assert.equal(can('Write', 'demos/../bridge/server.mjs'), false)
})

test('4. one database handle per project, with a busy timeout', () => {
  const dir = fresh()
  const a = sharedDatabase(dir)
  assert.equal(sharedDatabase(dir), a)
  assert.equal(a.prepare('PRAGMA busy_timeout').get().timeout, 5000)
})

test('5. two leads with the same name get separate demo folders', async () => {
  const dir = fresh()
  const db = openDatabase(dir)
  saveLead(db, lead({ maps_url: 'https://maps.app.goo.gl/a', city: 'Bandung', phone: '+62 812 1000 0001' }))
  saveLead(db, lead({ maps_url: 'https://maps.app.goo.gl/b', city: 'Jakarta', phone: '+62 812 1000 0002' }))
  const one = await buildDemo(db, dir, 1)
  const two = await buildDemo(db, dir, 2)
  assert.notEqual(one.folder, two.folder)
  assert.match(one.folder, /warung-sari-rasa-1$/)
  assert.match(two.folder, /warung-sari-rasa-2$/)
})

test('6. rebuilding a demo never moves a lead back to demo built', async () => {
  const dir = fresh()
  const db = openDatabase(dir)
  saveLead(db, lead())
  await buildDemo(db, dir, 1)
  db.prepare("INSERT INTO statuses (business_id, status, changed_at) VALUES (1, 'contacted', '2999-01-01 00:00')").run()
  await buildDemo(db, dir, 1)
  assert.deepEqual(pipelineSummary(db).byStatus, { contacted: 1 })
})

test('7. Maps links in different forms are one place, and do-not-contact stays out', () => {
  const full = lead().maps_url
  assert.equal(canonicalMapsUrl(full), 'place:0x2e68e7:0x401e8f1fc28c')
  assert.equal(canonicalMapsUrl(`${full}?entry=ttu&g_ep=abc`), 'place:0x2e68e7:0x401e8f1fc28c')
  assert.equal(
    canonicalMapsUrl('https://www.google.com/maps/place/Kopi+Senja/@-6.9,107.6,15z?entry=ttu'),
    canonicalMapsUrl('https://google.com/maps/place/Kopi+Senja/'),
  )

  const db = openDatabase(fresh())
  saveLead(db, lead())
  markDoNotContact(db, 1, 'said no')
  // Same place, link copied with tracking parameters and no phone.
  assert.match(saveLead(db, lead({ maps_url: `${full}&utm_source=x` })).reason, /do not contact/)
  // A short link we cannot resolve, but same name in the same city.
  assert.match(saveLead(db, lead({ maps_url: 'https://maps.app.goo.gl/zzz' })).reason, /do not contact/)
  // Same name in another city is a different business.
  assert.equal(saveLead(db, lead({ maps_url: 'https://maps.app.goo.gl/yyy', city: 'Surabaya' })).saved, true)
})
