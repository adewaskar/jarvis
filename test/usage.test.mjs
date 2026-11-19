import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { helperAverages, money, recordTurn, splitCost, tokenCount, turnUsage, usageOn, usageTally } from '../bridge/usage.mjs'

const result = (models) => ({
  modelUsage: Object.fromEntries(
    Object.entries(models).map(([m, [i, o, cr, cw, cost]]) => [m, { inputTokens: i, outputTokens: o, cacheReadInputTokens: cr, cacheCreationInputTokens: cw, costUSD: cost }]),
  ),
})

test('a request\'s own usage is the difference from the session\'s running totals', () => {
  // Measured on the SDK: the second result repeats the first one's numbers plus its own.
  const first = turnUsage(null, result({ haiku: [2, 3, 23093, 3394, 0.0009] }))
  assert.equal(first.byModel.haiku.cost, 0.0009)
  const second = turnUsage(first.totals, result({ haiku: [4, 83, 23093, 31754, 0.0066] }))
  assert.deepEqual({ ...second.byModel.haiku, cost: Number(second.byModel.haiku.cost.toFixed(4)) }, { input: 2, output: 80, cacheRead: 0, cacheWrite: 28360, cost: 0.0057 })
  // A new model in the same session counts in full; a total that went down is a new session.
  const third = turnUsage(second.totals, result({ haiku: [4, 83, 23093, 31754, 0.0066], sonnet: [10, 20, 0, 1000, 0.01] }))
  assert.deepEqual(Object.keys(third.byModel), ['sonnet'])
  const fresh = turnUsage(third.totals, result({ haiku: [1, 1, 0, 0, 0.0001] }))
  assert.equal(fresh.byModel.haiku.cost, 0.0001)
})

test('each assistant message counts once, by the agent that sent it', () => {
  const t = usageTally()
  const msg = (id, model, i, o) => ({ id, model, usage: { input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
  t.add(msg('a', 'opus', 10, 5))
  t.add(msg('a', 'opus', 10, 5)) // the same response split into two messages
  t.add(msg('b', 'sonnet', 100, 50), 'lead-finder')
  t.add(undefined)
  assert.deepEqual(t.rows().map((r) => [r.agent, r.input, r.output, r.model]), [['jarvis', 10, 5, 'opus'], ['lead-finder', 100, 50, 'sonnet']])
})

test('the exact per-model cost is shared between agents by their tokens', () => {
  const agents = splitCost(
    { 'claude-opus-5': { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.1 }, 'claude-sonnet-5-5': { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: 0.02 } },
    [
      { agent: 'jarvis', model: 'claude-opus-5', input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
      { agent: 'lead-finder', model: 'claude-sonnet-5-5', input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
    ],
  )
  assert.deepEqual(agents.map((a) => [a.agent, Number(a.cost.toFixed(3))]), [['jarvis', 0.1], ['lead-finder', 0.02]])
})

test('requests are saved per day, and helpers get an average cost per run', () => {
  const db = openDatabase(mkdtempSync(join(tmpdir(), 'lead-usage-')))
  const byModel = { m: { input: 1000, output: 100, cacheRead: 5000, cacheWrite: 0, cost: 0.2 } }
  const now = new Date(2026, 10, 20, 10, 0)
  recordTurn(db, { prompt: 'start the day', outcome: 'success', byModel, agents: [{ agent: 'jarvis', cost: 0.05, tokens: 100 }, { agent: 'lead-finder', cost: 0.15, tokens: 6000 }] }, now)
  recordTurn(db, { prompt: 'find leads', outcome: 'success', byModel, agents: [{ agent: 'lead-finder', cost: 0.25, tokens: 8000 }] }, now)
  const today = usageOn(db, '2026-11-20')
  assert.equal(today.turns, 2)
  assert.equal(Number(today.cost.toFixed(2)), 0.4)
  assert.equal(today.tokens, 12200)
  const avg = helperAverages(db, { now })
  assert.equal(avg['lead-finder'].runs, 2)
  assert.equal(Number(avg['lead-finder'].cost.toFixed(2)), 0.2)
  assert.equal(avg.jarvis, undefined)
})

test('numbers read well, and the bridge records usage on every result', () => {
  assert.equal(money(0.004), '<$0.01')
  assert.equal(money(1.234), '$1.23')
  assert.equal(tokenCount(96_400), '96k')
  assert.equal(tokenCount(1_250_000), '1.3M')
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /case 'result': \{\s*\/\/ Spent whether[^\n]*\n\s*const usage = settleUsage\(msg\)/)
  assert.match(server, /tally\.add\(msg\.message, agentOf\(msg\.parent_tool_use_id\)\)/)
})
