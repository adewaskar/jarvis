import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { createJobRunner, dailyStepTask, jobLine } from '../bridge/jobs.mjs'
import { decideTool } from '../bridge/policy.mjs'

const AGENTS = {
  'lead-finder': { prompt: 'You find leads.', tools: ['mcp__jarvis_memory__save_lead', 'mcp__jarvis_chrome__chrome_navigate'], model: 'sonnet' },
  builder: { prompt: 'You build demos.', tools: ['mcp__jarvis_memory__build_demo', 'Read'], model: 'haiku' },
}

/** A fake SDK query: a tool call, some text, then a result with usage. */
const fakeRun = ({ report = 'All done.', hold = null, fail = false } = {}) => {
  const calls = []
  const runQuery = (prompt, options) => {
    calls.push({ prompt, options })
    let stop
    const stopped = new Promise((r) => (stop = r))
    return {
      interrupt: async () => stop(),
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'assistant',
          message: { id: `m${calls.length}`, model: options.model, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: 'tool_use', name: options.tools?.[0] ?? 'mcp__jarvis_memory__save_lead' }, { type: 'text', text: report }] },
        }
        if (hold) {
          await Promise.race([hold, stopped])
          yield { type: 'result', subtype: 'error_during_execution', modelUsage: { [options.model]: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 } } }
          return
        }
        yield {
          type: 'result',
          subtype: fail ? 'error_max_turns' : 'success',
          result: report,
          modelUsage: { [options.model]: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.03 } },
        }
      },
    }
  }
  return { runQuery, calls }
}

const settle = () => new Promise((r) => setTimeout(r, 30))

const runner = (db, run, extra = {}) =>
  createJobRunner({
    database: () => db,
    agents: AGENTS,
    rules: '\n\nPROJECT RULES. Never lie.',
    runQuery: run.runQuery,
    servers: (agent, tools) => ({ tools }),
    policyHook: async () => ({}),
    ...extra,
  })

test('a helper job runs that helper alone, with the project rules, and keeps its report and usage', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  const run = fakeRun({ report: 'Saved 2 leads.' })
  const seen = []
  const jobs = runner(db, run, { broadcast: (j) => seen.push(j.status), describe: (raw, agent) => `${agent}: ${raw}` })
  const r = jobs.start({ agent: 'lead-finder', task: 'Find 2 cafes in Bandung.', title: 'Lead search: Bandung' })
  assert.equal(r.started, true)
  await settle()
  const job = jobs.get(r.id)
  assert.equal(job.status, 'done')
  assert.equal(job.report, 'Saved 2 leads.')
  assert.equal(job.steps, 1)
  assert.equal(job.cost, 0.03)
  assert.deepEqual([...new Set(seen)], ['queued', 'running', 'done'])
  const { options, prompt } = run.calls[0]
  assert.equal(prompt, 'Find 2 cafes in Bandung.')
  assert.match(options.systemPrompt, /^You find leads\.[\s\S]*PROJECT RULES\. Never lie\./)
  assert.equal(options.model, 'sonnet')
  assert.deepEqual(options.tools, [])
  assert.deepEqual(options.settingSources, [])
  // The job's usage is in the meter, under the helper's name.
  const usage = db.prepare('SELECT prompt, by_agent FROM usage_turns').get()
  assert.match(usage.prompt, /^\[job \d+\] Lead search: Bandung/)
  assert.equal(JSON.parse(usage.by_agent)[0].agent, 'lead-finder')
})

test('a job can use only its helper\'s own tools, and the bridge\'s safety hook still runs', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  const run = fakeRun()
  const checked = []
  const jobs = runner(db, run, { policyHook: async (input) => (checked.push(input.tool_name), {}) })
  jobs.start({ agent: 'builder', task: 'Build demo 3.' })
  await settle()
  const hook = run.calls[0].options.hooks.PreToolUse[0].hooks[0]
  const denied = await hook({ tool_name: 'mcp__jarvis_chrome__chrome_click' })
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /not one of the builder helper's tools/)
  assert.deepEqual(await hook({ tool_name: 'mcp__jarvis_memory__build_demo' }), {})
  assert.deepEqual(checked, ['mcp__jarvis_memory__build_demo'])
  assert.deepEqual(run.calls[0].options.tools, ['Read'])
  assert.equal((await run.calls[0].options.canUseTool('Bash')).behavior, 'deny')
})

test('one job at a time: the next waits, and a waiting or running job can be cancelled', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  let release
  const hold = new Promise((r) => (release = r))
  const run = fakeRun({ hold })
  const jobs = runner(db, run)
  const a = jobs.start({ agent: 'lead-finder', task: 'Long search.' })
  const b = jobs.start({ agent: 'builder', task: 'Build.' })
  const c = jobs.start({ agent: 'builder', task: 'Build again.' })
  assert.equal(b.queued, true)
  await settle()
  assert.equal(jobs.get(a.id).status, 'running')
  assert.equal(jobs.get(b.id).status, 'queued')
  assert.equal(jobs.cancel(c.id).cancelled, true)
  assert.equal(jobs.get(c.id).status, 'cancelled')
  assert.equal(jobs.cancel(a.id).cancelled, true)
  await settle()
  assert.equal(jobs.get(a.id).status, 'cancelled')
  release()
  await settle()
  // b ran after a stopped (its hold is already released).
  assert.notEqual(jobs.get(b.id).status, 'queued')
  assert.equal(jobs.cancel(a.id).cancelled, false)
})

test('a failed helper is reported as failed, never as done', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  const jobs = runner(db, fakeRun({ fail: true, report: 'Got halfway.' }))
  const r = jobs.start({ agent: 'lead-finder', task: 'Search.' })
  await settle()
  const job = jobs.get(r.id)
  assert.equal(job.status, 'failed')
  assert.match(job.report, /Did not finish: the lead-finder helper stopped \(error_max_turns\)\. Last report: Got halfway\./)
})

test('a job that was running when JARVIS stopped is marked interrupted, not done', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  db.prepare("INSERT INTO jobs (kind, agent, title, task, status, created_at) VALUES ('helper', 'builder', 'old', 'x', 'running', '2026-11-20 09:00')").run()
  const jobs = runner(db, fakeRun())
  assert.equal(jobs.list()[0].status, 'interrupted')
  assert.match(jobLine(jobs.list()[0]), /interrupted/)
})

test('the daily run is a job that runs the plan\'s steps in code, with their exact limits', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  saveLead(db, {
    name: 'Kopi Senja', maps_url: 'https://maps.app.goo.gl/j1', website_status: 'none', phone: '+62 812 0000 3333',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.', evidence: 'Six reviews ask for the menu.',
    category: 'Cafe', language: 'id', source_search: 'cafes in Bandung',
  })
  const run = fakeRun({ report: 'Collected details.' })
  const jobs = runner(db, run)
  const r = jobs.start({ kind: 'daily' })
  await settle()
  await settle()
  const job = jobs.get(r.id)
  assert.equal(job.status, 'done')
  // One lead was found today (the cap is 5), so: 4 new leads, then details for Kopi Senja.
  assert.match(run.calls[0].prompt, /Save at most 4 new leads, then stop\./)
  assert.match(run.calls[0].prompt, /"cafes in Bandung"/)
  assert.match(run.calls[1].prompt, /Only these leads: Kopi Senja \(id 1\)\./)
  assert.match(job.report, /^Step 1 \(lead-finder\): Collected details\./)
  assert.match(job.report, /For the owner at the end/)
  assert.match(dailyStepTask({ task: 'Build.', leads: [{ id: 2, name: 'A' }] }), /Nothing is sent, published or bought\./)
})

test('job tools are allowed, the bridge runs one runner for every connection', () => {
  for (const t of ['start_job', 'list_jobs', 'job_report', 'cancel_job']) assert.equal(decideTool(`mcp__jarvis_jobs__${t}`), true, t)
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.indexOf('const JOBS = HAS_AGENTS') < server.indexOf("wss.on('connection'"), 'one runner, created before any connection')
  assert.match(server, /policyHook: enforcePolicy/)
})

test('a job that the SDK ends by throwing still records the tokens it used, and reports the failure', async () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  const runQuery = (prompt, options) => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'assistant', message: { id: 'm1', model: options.model, usage: { input_tokens: 5000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: 'text', text: 'Built; now reading the code.' }] } }
      throw new Error('Claude Code returned an error result: Reached maximum number of turns (80)')
    },
  })
  const jobs = createJobRunner({ database: () => db, agents: AGENTS, rules: '', runQuery, servers: () => ({}), policyHook: async () => ({}) })
  const r = jobs.start({ agent: 'lead-finder', task: 'Search.' })
  await settle()
  const job = jobs.get(r.id)
  assert.equal(job.status, 'failed')
  assert.match(job.report, /Reached maximum number of turns \(80\)\. Last report: Built; now reading the code\./)
  const usage = db.prepare('SELECT outcome, input, output, by_agent FROM usage_turns').get()
  assert.equal(usage.outcome, 'error')
  assert.equal(JSON.parse(usage.by_agent)[0].tokens, 5300)
})

test('the Site Maker gets more steps per job than the other helpers', async () => {
  const { maxTurnsFor } = await import('../bridge/jobs.mjs')
  assert.equal(maxTurnsFor('site-maker'), 200)
  assert.equal(maxTurnsFor('lead-finder'), 80)
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-jobs-')))
  const run = fakeRun()
  const jobs = createJobRunner({ database: () => db, agents: { 'site-maker': { prompt: 'x', tools: [], model: 'sonnet' } }, rules: '', runQuery: run.runQuery, servers: () => ({}), policyHook: async () => ({}) })
  jobs.start({ agent: 'site-maker', task: 'Build.' })
  await settle()
  assert.equal(run.calls[0].options.maxTurns, 200)
})
