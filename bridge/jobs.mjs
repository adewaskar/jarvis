/**
 * Background jobs: long work (the daily run, a lead search, a Lovable build)
 * that runs in the bridge on its own, not inside the conversation.
 *
 * Why: a conversation belongs to one browser connection, and when the face
 * reloads or the connection drops, the session closes and takes any helper
 * still working with it (the first daily run died that way). A job is owned by
 * the bridge process instead, so it keeps going when the face goes away, and
 * the owner can keep talking while it runs.
 *
 * A job runs ONE helper agent directly: that helper's own prompt, the project
 * rules, only that helper's tools, and the same safety hook as every other
 * tool call. The daily run is a job that runs the day's plan step by step in
 * code, so no model is spent on orchestrating it.
 *
 * Jobs and their reports are kept in the local database, so "how did the job
 * go?" can be answered after a restart. A job that was running when the
 * bridge stopped is marked interrupted, never reported as done.
 */
import { stamp } from './clock.mjs'
import { reportRefusal } from './refusals.mjs'
import { NAVIGATE_SITES, navigateProblem } from './browser-scope.mjs'

/** The browser tool that opens a page (chrome.mjs). */
export const NAVIGATE_TOOL = 'mcp__jarvis_chrome__chrome_navigate'

/**
 * How many steps a helper gets in one job. The Site Maker needs far more than
 * the rest: one build is a dozen waits of half a minute plus reading the
 * builder's code afterwards, and the first live run ran out at 80 just after
 * the builder had finished, before the honesty check.
 */
export const MAX_TURNS = Object.freeze({ 'site-maker': 200, default: 80 })
export const maxTurnsFor = (agent) => MAX_TURNS[agent] ?? MAX_TURNS.default
import { dailyPlan, dailyPlanText } from './daily.mjs'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { money, recordTurn, splitCost, turnUsage, usageTally } from './usage.mjs'

export const JOBS_SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('helper', 'daily', 'watch')),
  agent TEXT,
  title TEXT NOT NULL,
  task TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled', 'interrupted')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  step TEXT,
  steps INTEGER NOT NULL DEFAULT 0,
  report TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  speak TEXT
);
`

/**
 * Databases made before build watchers (Step 3): their jobs table allows only
 * 'helper' and 'daily' and has no line to say out loud. SQLite cannot change a
 * CHECK, so the table is copied into the new shape once, rows kept.
 */
export function migrateJobs(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get()?.sql ?? ''
  if (sql.includes("'watch'")) return
  db.exec('BEGIN')
  try {
    db.exec('ALTER TABLE jobs RENAME TO jobs_before_watch')
    db.exec(JOBS_SCHEMA)
    db.exec(`INSERT INTO jobs (id, kind, agent, title, task, status, created_at, started_at, finished_at, step, steps, report, cost_usd)
      SELECT id, kind, agent, title, task, status, created_at, started_at, finished_at, step, steps, report, cost_usd FROM jobs_before_watch`)
    db.exec('DROP TABLE jobs_before_watch')
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

const FINISHED = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const MAX_REPORT = 6000

/** A job row as the face and the tools see it. */
export const jobView = (row) =>
  row && {
    id: row.id,
    kind: row.kind,
    agent: row.agent,
    title: row.title,
    status: row.status,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    step: row.step,
    steps: row.steps,
    cost: row.cost_usd,
    report: row.report,
    speak: row.speak ?? null,
  }

/** The task text for one step of the daily plan, with its exact limits. */
export function dailyStepTask(step) {
  const parts = [step.task]
  if (step.leads?.length) parts.push(`Only these leads: ${step.leads.map((l) => `${l.name} (id ${l.id})`).join(', ')}.`)
  if (step.count) parts.push(`Save at most ${step.count} new ${step.count === 1 ? 'lead' : 'leads'}, then stop.`)
  if (step.search) parts.push(`Search the same area as last time: "${step.search}".`)
  parts.push('Nothing is sent, published or bought. Report in a few sentences what you did and anything you could not do.')
  return parts.join(' ')
}

/**
 * @param {object} deps
 * @param {() => import('node:sqlite').DatabaseSync} deps.database
 * @param {Record<string, {prompt: string, tools?: string[], model?: string, description?: string}>} deps.agents
 * @param {string} deps.rules  the project rules prompt (projectPrompt(CLAUDE.md))
 * @param {(prompt: string, options: object) => AsyncIterable<any> & {interrupt?: () => Promise<void>}} deps.runQuery
 * @param {(agent: string, tools: string[]) => object} deps.servers  the MCP servers for a job
 * @param {(input: object) => Promise<object>} deps.policyHook  the bridge's PreToolUse safety hook
 * @param {(job: object) => void} [deps.broadcast]  tells every open face about a change
 * @param {(raw: string, agent: string) => string|null} [deps.describe]  a tool call in plain words
 * @param {object} [deps.baseOptions]  extra query options (cwd, executable)
 * @param {(task: object, ctx: {onStep: (text: string) => void, say: (text: string) => void, cancelled: () => boolean}) => Promise<{report: string, speak?: string, failed?: boolean, cost?: number}>} [deps.watch]
 *   a build watcher (watcher.mjs): plain code, no model
 */
export function createJobRunner({ database, agents, rules, runQuery, servers, policyHook, broadcast = () => {}, describe = () => null, baseOptions = {}, watch = null }) {
  const db = () => database()
  // The helpers as they are now: a function when the owner's settings decide them.
  const agentsOf = () => (typeof agents === 'function' ? agents() : agents)
  const queue = []
  let running = null // { id, stop: () => void, cancelled: boolean }

  // A bridge that stopped mid-job cannot say how it ended.
  db().prepare("UPDATE jobs SET status = 'interrupted', finished_at = ?, step = 'stopped when JARVIS was restarted' WHERE status IN ('queued', 'running')").run(stamp())

  const get = (id) => db().prepare('SELECT * FROM jobs WHERE id = ?').get(Number(id))
  const update = (id, fields) => {
    const keys = Object.keys(fields)
    db().prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id)
    broadcast(jobView(get(id)))
  }

  /** One helper's run for a job: returns { report, cost }. */
  const runHelper = async (job, agentName, task, onStep) => {
    const def = agentsOf()[agentName]
    if (!def) throw new Error(`the ${agentName} helper is switched off in the settings`)
    const allowed = new Set(def.tools ?? [])
    const builtins = [...allowed].filter((t) => !t.startsWith('mcp__'))
    // The same safety hook as everywhere, plus: only this helper's own tools,
    // and only the sites this helper may open (browser-scope.mjs). A job runs
    // the helper as the main thread, so the bridge's hook cannot tell which
    // helper it is: the job, which knows, checks navigation itself.
    const deny = (reason) => ({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Blocked: ${reason}.` },
    })
    const hook = async (input) => {
      if (!allowed.has(input.tool_name)) {
        reportRefusal({ source: 'helper', what: `not one of the ${agentName} helper's tools`, tool: input.tool_name, agent: agentName })
        return deny(`${input.tool_name} is not one of the ${agentName} helper's tools`)
      }
      if (input.tool_name === NAVIGATE_TOOL) {
        const problem = navigateProblem(input.tool_input?.url, { allowedSites: NAVIGATE_SITES[agentName] ?? [] })
        if (problem) {
          reportRefusal({ source: 'browser', what: problem, tool: input.tool_name, url: input.tool_input?.url, agent: agentName })
          return deny(problem)
        }
      }
      return policyHook(input)
    }
    const tally = usageTally()
    let report = ''
    let result = null
    const q = runQuery(task, {
      ...baseOptions,
      systemPrompt: `${def.prompt}${rules}`,
      model: def.model ?? 'sonnet',
      mcpServers: servers(agentName, [...allowed]),
      tools: builtins,
      hooks: { PreToolUse: [{ hooks: [hook] }] },
      canUseTool: async (name) => (allowed.has(name) ? { behavior: 'allow' } : { behavior: 'deny', message: `Not one of the ${agentName} helper's tools.` }),
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      permissionMode: 'default',
      maxTurns: maxTurnsFor(agentName),
    })
    running.stop = () => q.interrupt?.()
    // The SDK can end a run by throwing (measured on the first live Site
    // Maker job: "Reached maximum number of turns (80)") instead of yielding
    // a result. The tokens counted so far are still recorded, then the error
    // goes on: a job that used the owner's quota never shows as free.
    let thrown = null
    try {
      for await (const msg of q) {
        if (msg.type === 'assistant') {
          tally.add(msg.message, agentName)
          for (const block of msg.message?.content ?? []) {
            if (block.type === 'tool_use') onStep(describe(block.name, agentName) ?? block.name)
            if (block.type === 'text' && block.text?.trim()) report = block.text.trim()
          }
        }
        if (msg.type === 'result') {
          result = msg
          if (msg.subtype === 'success' && msg.result) report = String(msg.result).trim()
        }
      }
    } catch (err) {
      thrown = err
    }
    const { byModel } = turnUsage(null, result ?? {})
    const split = splitCost(byModel, tally.rows())
    const outcome = result?.subtype ?? (thrown ? 'error' : 'stopped')
    const used = recordTurn(db(), { prompt: `[job ${job.id}] ${job.title}`, outcome, byModel, agents: split })
    if (thrown) throw Object.assign(new Error(String(thrown?.message ?? thrown)), { cost: used.cost, tokens: used.tokens, report })
    if (result && result.subtype !== 'success') throw Object.assign(new Error(`the ${agentName} helper stopped (${result.subtype})`), { cost: used.cost, report })
    return { report, cost: used.cost, tokens: used.tokens }
  }

  const run = async (id) => {
    const job = get(id)
    running = { id, stop: () => {}, cancelled: false }
    update(id, { status: 'running', started_at: stamp(), step: 'starting' })
    let steps = 0
    let cost = 0
    const onStep = (text) => {
      steps += 1
      update(id, { step: String(text).slice(0, 120), steps })
    }
    try {
      if (job.kind === 'watch') {
        // A build watcher: plain code, so it costs no model use. What it
        // found is said out loud by the face (speak) and kept as the report.
        if (!watch) throw new Error('build watching is not available in this bridge')
        // say: a line for the owner while it runs (the face speaks it once, when idle).
        const say = (text) => update(id, { speak: String(text).slice(0, 300) })
        const r = await watch(JSON.parse(job.task), { onStep, say, cancelled: () => running.cancelled })
        cost += r.cost ?? 0
        update(id, {
          status: running.cancelled ? 'cancelled' : r.failed ? 'failed' : 'done',
          finished_at: stamp(),
          report: String(r.report ?? '').slice(0, MAX_REPORT) || 'The watcher finished without a report.',
          speak: r.speak ? String(r.speak).slice(0, 300) : null,
          cost_usd: cost,
          step: running.cancelled ? 'cancelled' : 'finished',
        })
      } else if (job.kind === 'helper') {
        const r = await runHelper(job, job.agent, job.task, onStep)
        cost += r.cost
        update(id, { status: running.cancelled ? 'cancelled' : 'done', finished_at: stamp(), report: r.report.slice(0, MAX_REPORT) || 'The helper finished without a report.', cost_usd: cost, step: 'finished' })
      } else {
        // The daily run, step by step, in code.
        const plan = dailyPlan(db())
        const parts = []
        for (const [i, step] of plan.steps.entries()) {
          if (running.cancelled) break
          update(id, { step: `step ${i + 1} of ${plan.steps.length}: ${step.agent}` })
          try {
            const r = await runHelper(job, step.agent, dailyStepTask(step), (text) => onStep(`step ${i + 1}/${plan.steps.length} · ${text}`))
            cost += r.cost
            parts.push(`Step ${i + 1} (${step.agent}): ${r.report || 'finished without a report.'}`)
          } catch (err) {
            cost += err.cost ?? 0
            parts.push(`Step ${i + 1} (${step.agent}) did not finish: ${err.message}.${err.report ? ` Last report: ${err.report}` : ''}`)
          }
          update(id, { cost_usd: cost })
        }
        if (!plan.steps.length) parts.push('There was no work to do today.')
        // What waits for the owner now, from the state after the run.
        const after = dailyPlanText(dailyPlan(db()))
        const owner = after.slice(after.indexOf('For the owner at the end'))
        const report = `${parts.join('\n')}\n\n${owner}\nThe run used about ${money(cost)}.`
        update(id, { status: running.cancelled ? 'cancelled' : 'done', finished_at: stamp(), report: report.slice(0, MAX_REPORT), cost_usd: cost, step: 'finished' })
      }
    } catch (err) {
      cost += err.cost ?? 0
      update(id, {
        status: running.cancelled ? 'cancelled' : 'failed',
        finished_at: stamp(),
        report: `${running.cancelled ? 'Cancelled by the owner.' : `Did not finish: ${err.message}.`}${err.report ? ` Last report: ${err.report}` : ''}`.slice(0, MAX_REPORT),
        cost_usd: cost,
        step: running.cancelled ? 'cancelled' : 'failed',
      })
    } finally {
      running = null
      const next = queue.shift()
      if (next !== undefined) void run(next)
    }
  }

  return {
    /**
     * Queue a job. One runs at a time: there is one browser, and two helpers
     * driving it at once would act in each other's tabs.
     */
    start({ kind = 'helper', agent, title, task }) {
      if (kind === 'helper' && !agentsOf()[agent]) return { started: false, reason: `there is no helper called ${agent}, or it is switched off in the settings` }
      if (kind === 'helper' && !String(task ?? '').trim()) return { started: false, reason: 'say what the helper should do' }
      if (kind === 'watch' && !watch) return { started: false, reason: 'build watching is not available in this bridge' }
      if (kind === 'watch' && (typeof task !== 'object' || !task)) return { started: false, reason: 'say which build to watch' }
      const label = String(title ?? '').trim() || (kind === 'daily' ? 'Daily run' : kind === 'watch' ? 'Watching a build' : `${agent}: ${String(task).slice(0, 60)}`)
      const taskText = kind === 'watch' ? JSON.stringify(task) : String(task ?? 'the daily plan')
      const r = db()
        .prepare("INSERT INTO jobs (kind, agent, title, task, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)")
        .run(kind, kind === 'helper' ? agent : null, label.slice(0, 120), taskText, stamp())
      const id = Number(r.lastInsertRowid)
      broadcast(jobView(get(id)))
      const ahead = (running ? 1 : 0) + queue.length
      if (running) queue.push(id)
      else void run(id)
      return { started: true, id, title: label, queued: ahead > 0, ahead }
    },
    cancel(id) {
      const job = get(id)
      if (!job) return { cancelled: false, reason: 'no job with that id' }
      if (FINISHED.has(job.status)) return { cancelled: false, reason: `that job is already ${job.status}` }
      const waiting = queue.indexOf(job.id)
      if (waiting >= 0) {
        queue.splice(waiting, 1)
        update(job.id, { status: 'cancelled', finished_at: stamp(), step: 'cancelled before it started' })
        return { cancelled: true }
      }
      if (running?.id === job.id) {
        running.cancelled = true
        running.stop()
        return { cancelled: true }
      }
      return { cancelled: false, reason: 'that job is not running here' }
    },
    get: (id) => jobView(get(id)),
    /** The latest jobs, newest first. */
    list: (limit = 10) => db().prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT ?').all(limit).map(jobView),
    get busy() {
      return running !== null
    },
  }
}

/** One job in a sentence, for JARVIS. */
export function jobLine(job) {
  if (!job) return 'No such job.'
  const cost = job.cost ? `, about ${money(job.cost)}` : ''
  if (job.status === 'running') return `Job ${job.id} "${job.title}" is running: ${job.step ?? 'starting'} (${job.steps} steps so far${cost}).`
  if (job.status === 'queued') return `Job ${job.id} "${job.title}" is waiting for the job before it.`
  return `Job ${job.id} "${job.title}" ${job.status}${cost}.`
}


/**
 * JARVIS's job tools. start_job and cancel_job change nothing by themselves:
 * the helper a job runs has its own tools, each behind the same checks as in
 * a conversation.
 */
export function jobsServer(runner, { agentNames }) {
  const text = (t) => ({ content: [{ type: 'text', text: t }] })
  return createSdkMcpServer({
    name: 'jarvis_jobs',
    version: '1.0.0',
    tools: [
      tool(
        'start_job',
        'Start long work in the background, so the owner can keep talking while it runs and it ' +
          'keeps going if the screen closes: kind "daily" runs today\'s plan step by step (the daily ' +
          'run); kind "helper" runs one helper agent on a task (a lead search, collecting details for ' +
          'many leads, a Lovable build). Answer the owner straight away that it has started. Use the ' +
          'Agent tool instead for anything quick.',
        {
          kind: z.enum(['daily', 'helper']),
          agent: z.string().optional().describe(`For kind helper: one of ${agentNames.join(', ')}.`),
          task: z.string().optional().describe('For kind helper: exactly what the helper should do, with ids, counts and limits.'),
          title: z.string().optional().describe('A short name the owner will recognise, e.g. "Lead search: cafes in Bandung".'),
        },
        async ({ kind, agent, task, title }) => {
          const r = runner.start({ kind, agent, task, title })
          if (!r.started) return text(`Not started: ${r.reason}.`)
          return text(
            `Started job ${r.id} "${r.title}"${r.queued ? `; it waits for ${r.ahead} job${r.ahead === 1 ? '' : 's'} before it` : ''}. ` +
              'It runs in the background and shows on screen; nothing is sent or published by it.',
          )
        },
      ),
      tool('list_jobs', 'The latest background jobs and where each stands. Changes nothing.', {}, async () => {
        const jobs = runner.list(8)
        return text(jobs.length ? jobs.map(jobLine).join('\n') : 'No jobs yet.')
      }),
      tool(
        'job_report',
        "A finished job's report (what the helper did, what waits for the owner), or a running job's progress. Changes nothing.",
        { id: z.union([z.number(), z.string()]) },
        async ({ id }) => {
          const job = runner.get(id)
          if (!job) return text('No job with that id.')
          return text(`${jobLine(job)}${job.report ? `\n\n${job.report}` : ''}`)
        },
      ),
      tool('cancel_job', 'Stop a running or waiting job when the owner asks.', { id: z.union([z.number(), z.string()]) }, async ({ id }) => {
        const r = runner.cancel(id)
        return text(r.cancelled ? `Job ${id} is being stopped.` : `Not cancelled: ${r.reason}.`)
      }),
    ],
  })
}

/**
 * The Site Maker's hand-over: once it has sent the brief, the build is
 * watched by a watcher job (plain code, no model) instead of the Site Maker
 * waiting and spending steps. The watcher only reads the tab until the build
 * is finished; see watcher.mjs.
 */
export function watchServer(runner, { leadName = () => null, putBrief = null, briefSent = null } = {}) {
  const text = (t) => ({ content: [{ type: 'text', text: t }] })
  return createSdkMcpServer({
    name: 'jarvis_watch',
    version: '1.0.0',
    tools: [
      tool(
        'watch_build',
        'Hand the build over to the build watcher right after the brief is sent: it watches the ' +
          'builder tab without touching it, runs the honesty and static checks and takes the phone ' +
          'screenshots when the builder has finished, and tells the owner. Then end your job with a ' +
          'short report; do not wait for the build yourself.',
        {
          lead_id: z.union([z.number(), z.string()]),
          builder: z.enum(['aistudio', 'lovable', 'bolt']),
          tab_id: z.union([z.number(), z.string()]).describe('The builder tab you opened and sent the brief in.'),
        },
        async ({ lead_id: leadId, builder, tab_id: tabId }) => {
          const lead = Number(leadId)
          const tab = Number(tabId)
          if (!Number.isInteger(lead) || !Number.isInteger(tab)) return text('Not started: give the lead id and the tab id as numbers.')
          const name = leadName(lead) ?? `lead ${lead}`
          const r = runner.start({ kind: 'watch', title: `Watching the ${name} build`, task: { leadId: lead, builder, tabId: tab } })
          if (!r.started) return text(`Not started: ${r.reason}.`)
          return text(`The build watcher (job ${r.id}) takes it from here${r.queued ? ' once this job ends' : ''}. Leave the tab open, report briefly and end.`)
        },
      ),
      // For the Site Maker only: the brief goes in by code, whole and unsent,
      // and what arrived is checked before the watcher takes over.
      ...(putBrief
        ? [
            tool(
              'put_brief',
              "Put the lead's whole brief into the builder's prompt box at once (from code, exactly as " +
                'builder_brief gives it), without sending it. Click the prompt box first. Never type the brief.',
              {
                lead_id: z.union([z.number(), z.string()]),
                builder: z.enum(['aistudio', 'lovable', 'bolt']),
                tab_id: z.union([z.number(), z.string()]),
              },
              async ({ lead_id: leadId, builder, tab_id: tabId }) => text((await putBrief({ leadId, builder, tabId })).message),
            ),
          ]
        : []),
      ...(briefSent
        ? [
            tool(
              'brief_sent',
              'After sending: checks that the whole brief reached the builder\'s chat and shows the ' +
                "tab's title. Report what it says; never claim the brief arrived unless it says so.",
              {
                lead_id: z.union([z.number(), z.string()]),
                builder: z.enum(['aistudio', 'lovable', 'bolt']),
                tab_id: z.union([z.number(), z.string()]),
              },
              async ({ lead_id: leadId, builder, tab_id: tabId }) => text((await briefSent({ leadId, builder, tabId })).message),
            ),
          ]
        : []),
    ],
  })
}
