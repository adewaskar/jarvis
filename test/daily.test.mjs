import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { recordDemoLink } from '../bridge/sitebrief.mjs'
import { dailyPlan, dailyPlanText, MAX_NEW_LEADS_PER_DAY } from '../bridge/daily.mjs'
import { decideTool } from '../bridge/policy.mjs'

let n = 0
const add = (db, over = {}) => {
  n += 1
  return saveLead(db, {
    name: `Kopi ${n}`, maps_url: `https://maps.app.goo.gl/d${n}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id',
    phone: `+62 812 0000 ${String(1000 + n)}`, source_search: 'cafes in Bandung', ...over,
  }).id
}

test('each lead gets the next step it needs, in order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-daily-'))
  const db = openDatabase(dir)
  const bare = add(db)
  const detailed = add(db)
  saveLeadDetails(db, detailed, { favourites: ['Es Kopi'] })
  const built = add(db)
  saveLeadDetails(db, built, { favourites: ['Es Kopi'] })
  await buildDemo(db, dir, built, { download: async () => [] })
  const published = add(db)
  saveLeadDetails(db, published, { favourites: ['Es Kopi'] })
  await buildDemo(db, dir, published, { download: async () => [] })
  recordDemoLink(db, { lead_id: published, url: 'https://kopi-demo.netlify.app', builder: 'static', public: true })
  const landline = add(db, { phone: '+62 21 6915555' })

  const plan = dailyPlan(db)
  const step = (agent, task) => plan.steps.find((s) => s.agent === agent && s.task.startsWith(task))
  assert.deepEqual(step('lead-finder', 'Collect').leads.map((l) => l.id), [bare])
  assert.deepEqual(step('builder', 'Build').leads.map((l) => l.id), [detailed])
  assert.deepEqual(step('outreach', 'Write the first').leads.map((l) => l.id), [published])
  assert.deepEqual(plan.approvals.publish.map((l) => l.id), [built])
  assert.deepEqual(plan.skipped.map((s) => s.id), [landline])
  // Nobody contacted yet: no inbox step. Five leads were found today, which
  // is the cap, so no search either.
  assert.equal(plan.steps.some((s) => s.agent === 'inbox'), false)
  assert.equal(step('lead-finder', 'Find'), undefined)
  // The order: details, build, then drafts.
  const order = plan.steps.map((s) => s.agent)
  assert.deepEqual(order, ['lead-finder', 'builder', 'outreach'])
})

test('no new leads are looked for when the day is already full', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-daily-')))
  for (let i = 0; i < 15; i += 1) add(db)
  const plan = dailyPlan(db)
  assert.equal(plan.steps.some((s) => s.task.startsWith('Find')), false)
})

test('the daily limit caps the first messages planned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-daily-'))
  const db = openDatabase(dir)
  for (let i = 0; i < 3; i += 1) {
    const id = add(db)
    saveLeadDetails(db, id, { favourites: ['Es Kopi'] })
    await buildDemo(db, dir, id, { download: async () => [] })
    recordDemoLink(db, { lead_id: id, url: `https://kopi-${i}.netlify.app`, builder: 'static', public: true })
  }
  const plan = dailyPlan(db, { dailyLimit: 2 })
  assert.equal(plan.firstLeftToday, 2)
  assert.equal(plan.steps.find((s) => s.task.startsWith('Write the first')).leads.length, 2)
})

test('contacted leads bring the inbox step, and daily_plan only reads', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-daily-')))
  const id = add(db)
  db.prepare("INSERT INTO statuses (business_id, status, changed_at) VALUES (?, 'contacted', '2026-11-19 09:00')").run(id)
  assert.equal(dailyPlan(db).steps[0].agent, 'inbox')
  assert.equal(decideTool('mcp__jarvis_memory__daily_plan'), true)
})

test('leads found earlier today count toward the daily cap of new leads', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-daily-')))
  add(db)
  add(db)
  const plan = dailyPlan(db)
  const find = plan.steps.find((s) => s.task.startsWith('Find'))
  assert.equal(find.count, MAX_NEW_LEADS_PER_DAY - 2)
  assert.match(dailyPlanText(plan), /Last search used: "cafes in Bandung"/)
})
