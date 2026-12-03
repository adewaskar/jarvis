import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  loadAgents,
  loadProjectRules,
  parseFrontmatter,
  projectDir,
  projectPrompt,
  DEFAULT_PROJECT_DIR,
} from '../bridge/project.mjs'

const fresh = () => mkdtempSync(join(tmpdir(), 'lead-agents-'))

test('project rules come from CLAUDE.md, and are absent without it', () => {
  const dir = fresh()
  assert.equal(loadProjectRules(dir), null)
  writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n\nNever lie.\n')
  assert.equal(loadProjectRules(dir), '# Rules\n\nNever lie.')
})

test('an oversized CLAUDE.md is refused rather than sent every turn', () => {
  const dir = fresh()
  writeFileSync(join(dir, 'CLAUDE.md'), 'x'.repeat(40 * 1024))
  assert.equal(loadProjectRules(dir), null)
})

test('the rules section says it overrides the persona', () => {
  assert.equal(projectPrompt(null), '')
  const section = projectPrompt('Never lie.')
  assert.match(section, /take precedence over\s+everything above/)
  assert.match(section, /Never lie\./)
})

test('frontmatter is split from the body, with Windows line endings too', () => {
  const { meta, body } = parseFrontmatter('---\r\nname: lead-finder\r\ndescription: "Finds shops"\r\n---\r\nDo the job.')
  assert.deepEqual(meta, { name: 'lead-finder', description: 'Finds shops' })
  assert.equal(body, 'Do the job.')
  assert.deepEqual(parseFrontmatter('no frontmatter').meta, {})
})

test('agent files become SDK agent definitions', () => {
  const dir = fresh()
  const folder = join(dir, '.claude', 'agents')
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'lead-finder.md'),
    '---\nname: lead-finder\ndescription: Finds shops without a website\ntools: Read, mcp__jarvis_chrome__chrome_navigate\nmodel: sonnet\n---\nSearch Google Maps.\n',
  )
  writeFileSync(join(folder, 'inbox.md'), '---\ndescription: Reads replies\n---\nTranslate them.\n')
  writeFileSync(join(folder, 'broken.md'), '---\nname: broken\n---\n\n')
  writeFileSync(join(folder, 'Bad Name.md'), '---\ndescription: x\n---\nbody\n')
  writeFileSync(join(folder, 'notes.txt'), 'ignored')

  const { agents, skipped } = loadAgents(dir)
  assert.deepEqual(Object.keys(agents).sort(), ['inbox', 'lead-finder'])
  assert.deepEqual(agents['lead-finder'], {
    description: 'Finds shops without a website',
    prompt: 'Search Google Maps.',
    tools: ['Read', 'mcp__jarvis_chrome__chrome_navigate'],
    model: 'sonnet',
  })
  // No tools line: the agent inherits the parent's tools, which the policy gates.
  assert.equal(agents.inbox.tools, undefined)
  assert.equal(skipped.length, 2)
})

test("the project's own agent files load, and every tool they name exists", () => {
  const { agents, skipped } = loadAgents(DEFAULT_PROJECT_DIR)
  assert.deepEqual(skipped, [])
  assert.ok(agents['lead-finder'], 'lead-finder agent is missing')

  // Tool names as the SDK presents them: mcp__<server>__<tool>.
  const source = (file) => readFileSync(join(DEFAULT_PROJECT_DIR, 'bridge', file), 'utf8')
  const declared = (file, server) =>
    [...source(file).matchAll(/tool\(\s*'([a-z_]+)'/g)].map((m) => `mcp__${server}__${m[1]}`)
  const known = new Set([
    ...declared('chrome.mjs', 'jarvis_chrome'),
    ...declared('memory.mjs', 'jarvis_memory'),
    // The build watcher hand-over and the brief tools (jobs.mjs watchServer).
    ...declared('jobs.mjs', 'jarvis_watch').filter((t) => /__(watch_build|put_brief|brief_sent)$/.test(t)),
    'Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch',
  ])
  for (const [name, agent] of Object.entries(agents)) {
    for (const t of agent.tools ?? []) assert.ok(known.has(t), `${name} names an unknown tool: ${t}`)
  }
})

test('the Lead Finder can only read pages and save leads, never act', () => {
  const { agents } = loadAgents(DEFAULT_PROJECT_DIR)
  const tools = agents['lead-finder'].tools
  for (const t of tools) {
    assert.doesNotMatch(t, /click|type|key|form_input|close_tab|new_tab|Bash|Write|Edit/, t)
  }
})

test('a project without an agents folder has no agents', () => {
  assert.deepEqual(loadAgents(fresh()), { agents: {}, skipped: [] })
})

test('the project folder defaults to the repository and can be overridden', () => {
  assert.equal(projectDir({}), DEFAULT_PROJECT_DIR)
  assert.equal(projectDir({ JARVIS_PROJECT_DIR: '  ' }), DEFAULT_PROJECT_DIR)
  const other = fresh()
  assert.equal(projectDir({ JARVIS_PROJECT_DIR: other }), other)
})
