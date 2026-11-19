/**
 * The usage meter: what each request cost, which helper agent spent it, and
 * today's total, kept on this laptop.
 *
 * Two sources, because each answers a different question:
 * - The SDK's result message has exact totals per model and a cost estimate,
 *   but they ADD UP over the whole session (measured: a second question in the
 *   same session reported the first one's tokens again). So a request's own
 *   usage is the difference from the previous result.
 * - Every assistant message carries its own token counts and, through
 *   parent_tool_use_id, says which helper agent produced it. Those split a
 *   request's cost between JARVIS and its helpers.
 *
 * Costs are the SDK's API-price estimate. On a Claude subscription nothing is
 * billed per request, but the estimate is still the best measure of how much
 * of the usage limit a request took.
 */
import { stamp } from './clock.mjs'

export const USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_turns (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  prompt TEXT,
  outcome TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  by_agent TEXT,
  by_model TEXT
);
CREATE INDEX IF NOT EXISTS usage_turns_day ON usage_turns(day);
`

const ZERO = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })

const fromModelUsage = (u) => ({
  input: u?.inputTokens ?? 0,
  output: u?.outputTokens ?? 0,
  cacheRead: u?.cacheReadInputTokens ?? 0,
  cacheWrite: u?.cacheCreationInputTokens ?? 0,
  cost: u?.costUSD ?? 0,
})

const minus = (a, b) => ({
  input: Math.max(0, a.input - b.input),
  output: Math.max(0, a.output - b.output),
  cacheRead: Math.max(0, a.cacheRead - b.cacheRead),
  cacheWrite: Math.max(0, a.cacheWrite - b.cacheWrite),
  cost: Math.max(0, a.cost - b.cost),
})

/** Everything a request read and wrote, in tokens. */
export const tokensOf = (u) => u.input + u.output + u.cacheRead + u.cacheWrite

/**
 * This request's own usage per model: the result's running totals minus the
 * previous result's. A total that went DOWN means a new session began, so the
 * totals are this request's alone.
 *
 * @returns {{ byModel: Record<string, ReturnType<typeof ZERO>>, totals: object }}
 *   `totals` is what to pass as `previous` next time.
 */
export function turnUsage(previous, result) {
  const now = Object.fromEntries(Object.entries(result?.modelUsage ?? {}).map(([m, u]) => [m, fromModelUsage(u)]))
  const prevCost = Object.values(previous ?? {}).reduce((s, u) => s + u.cost, 0)
  const nowCost = Object.values(now).reduce((s, u) => s + u.cost, 0)
  const fresh = !previous || nowCost < prevCost
  const byModel = {}
  for (const [model, u] of Object.entries(now)) {
    const d = fresh ? u : minus(u, previous[model] ?? ZERO())
    if (tokensOf(d) > 0 || d.cost > 0) byModel[model] = d
  }
  return { byModel, totals: now }
}

/**
 * Collects the token counts of one request's assistant messages, by who sent
 * them ("jarvis" or a helper's name). One API response can arrive as several
 * messages with the same id and the same usage, so each id counts once.
 */
export function usageTally() {
  const seen = new Set()
  const byAgent = new Map()
  return {
    add(message, agent) {
      const id = message?.id
      const u = message?.usage
      if (!u || (id && seen.has(id))) return
      if (id) seen.add(id)
      const who = agent || 'jarvis'
      const row = byAgent.get(who) ?? { ...ZERO(), model: message.model ?? null }
      row.input += u.input_tokens ?? 0
      row.output += u.output_tokens ?? 0
      row.cacheRead += u.cache_read_input_tokens ?? 0
      row.cacheWrite += u.cache_creation_input_tokens ?? 0
      if (message.model) row.model = message.model
      byAgent.set(who, row)
    },
    get size() {
      return byAgent.size
    },
    rows: () => [...byAgent.entries()].map(([agent, u]) => ({ agent, ...u })),
  }
}

// Relative price of each kind of token within one model (input = 1). Only
// used to share one model's exact cost between the agents that used it.
const WEIGHT = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.6 }
const weighted = (u) => u.input * WEIGHT.input + u.output * WEIGHT.output + u.cacheRead * WEIGHT.cacheRead + u.cacheWrite * WEIGHT.cacheWrite

/**
 * Each agent's share of the request's exact per-model cost, in proportion to
 * its weighted tokens on that model. Agents whose model is not known share
 * whatever cost is left.
 */
export function splitCost(byModel, agentRows) {
  const out = agentRows.map((r) => ({ agent: r.agent, model: r.model, tokens: tokensOf(r), cost: 0 }))
  const byModelAgents = new Map()
  agentRows.forEach((r, i) => {
    const key = Object.keys(byModel).find((m) => r.model && (m === r.model || m.startsWith(r.model) || r.model.startsWith(m))) ?? null
    if (!byModelAgents.has(key)) byModelAgents.set(key, [])
    byModelAgents.get(key).push(i)
  })
  let assigned = 0
  for (const [model, idx] of byModelAgents) {
    if (model === null) continue
    const total = idx.reduce((s, i) => s + weighted(agentRows[i]), 0)
    for (const i of idx) {
      out[i].cost = total ? (byModel[model].cost * weighted(agentRows[i])) / total : 0
      assigned += out[i].cost
    }
  }
  const all = Object.values(byModel).reduce((s, u) => s + u.cost, 0)
  const leftover = Math.max(0, all - assigned)
  const unknown = byModelAgents.get(null) ?? []
  if (leftover > 0 && unknown.length) {
    const total = unknown.reduce((s, i) => s + weighted(agentRows[i]), 0) || unknown.length
    for (const i of unknown) out[i].cost = (leftover * (weighted(agentRows[i]) || 1)) / total
  }
  return out.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
}

/** Saves one request's usage and returns what the face shows. */
export function recordTurn(db, { prompt, outcome, byModel, agents }, now = new Date()) {
  const sum = Object.values(byModel).reduce(
    (s, u) => ({ input: s.input + u.input, output: s.output + u.output, cacheRead: s.cacheRead + u.cacheRead, cacheWrite: s.cacheWrite + u.cacheWrite, cost: s.cost + u.cost }),
    ZERO(),
  )
  const at = stamp(now)
  db.prepare(
    `INSERT INTO usage_turns (at, day, prompt, outcome, cost_usd, input, output, cache_read, cache_write, by_agent, by_model)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    at,
    at.slice(0, 10),
    prompt ? String(prompt).slice(0, 120) : null,
    outcome ?? null,
    sum.cost,
    sum.input,
    sum.output,
    sum.cacheRead,
    sum.cacheWrite,
    JSON.stringify(agents),
    JSON.stringify(byModel),
  )
  return { cost: sum.cost, tokens: tokensOf(sum), agents }
}

/** Today's requests, tokens and cost. */
export function usageOn(db, day = stamp().slice(0, 10)) {
  const r = db
    .prepare('SELECT COUNT(*) AS turns, COALESCE(SUM(cost_usd), 0) AS cost, COALESCE(SUM(input + output + cache_read + cache_write), 0) AS tokens FROM usage_turns WHERE day = ?')
    .get(day)
  return { day, turns: r.turns, cost: r.cost, tokens: r.tokens }
}

/**
 * What one run of each helper has cost on average, from past requests: the
 * basis for "about how much will this take" before a big job.
 */
export function helperAverages(db, { lastDays = 30, now = new Date() } = {}) {
  const since = stamp(new Date(now.getTime() - lastDays * 86_400_000)).slice(0, 10)
  const runs = new Map()
  for (const row of db.prepare('SELECT by_agent FROM usage_turns WHERE day >= ? AND by_agent IS NOT NULL').all(since)) {
    let agents = []
    try {
      agents = JSON.parse(row.by_agent) ?? []
    } catch {
      agents = []
    }
    for (const a of agents) {
      if (!a?.agent || a.agent === 'jarvis') continue
      const r = runs.get(a.agent) ?? { runs: 0, cost: 0, tokens: 0 }
      r.runs += 1
      r.cost += a.cost ?? 0
      r.tokens += a.tokens ?? 0
      runs.set(a.agent, r)
    }
  }
  return Object.fromEntries([...runs].map(([agent, r]) => [agent, { runs: r.runs, cost: r.cost / r.runs, tokens: Math.round(r.tokens / r.runs) }]))
}

/** "$0.42" / "<$0.01", and "1.2M" / "85k" tokens, for speech and the screen. */
export const money = (usd) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)
export const tokenCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))
