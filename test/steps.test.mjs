import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stepLabel } from '../src/lib/steps.ts'

test('a helper agent\'s tool calls read as plain steps with its name', () => {
  assert.equal(stepLabel('mcp__jarvis_chrome__chrome_wait', 'site-maker'), 'Site Maker: waiting for the page to finish')
  assert.equal(stepLabel('mcp__jarvis_memory__save_lead', 'lead-finder'), 'Lead Finder: saving a lead')
  assert.equal(stepLabel('mcp__jarvis_memory__check_demo_text'), 'Checking for made-up claims')
  assert.equal(stepLabel('Agent'), 'Handing to a helper agent')
  assert.equal(stepLabel('mcp__other__thing'), null)
})

test('every memory and browser tool has a plain step', () => {
  const declared = (file) => [...readFileSync(new URL(`../bridge/${file}`, import.meta.url), 'utf8').matchAll(/tool\(\s*'([a-z_]+)'/g)].map((m) => m[1])
  for (const name of declared('memory.mjs')) assert.ok(stepLabel(`mcp__jarvis_memory__${name}`), name)
  for (const name of declared('chrome.mjs').filter((n) => n.startsWith('chrome_'))) {
    assert.ok(stepLabel(`mcp__jarvis_chrome__${name}`), name)
  }
})

test('the bridge tags a helper agent\'s calls with its name', () => {
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /agentCalls\.set\(block\.id, String\(block\.input\.subagent_type\)\)/)
  assert.match(server, /announceTool\(ev\.content_block\.id, ev\.content_block\.name, agentOf\(msg\.parent_tool_use_id\)\)/)
})
