import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Lead Agents project, as JARVIS sees it.
 *
 * The bridge runs with `settingSources: []` on purpose (see server.mjs), which
 * also means the SDK never reads the project's CLAUDE.md or .claude/agents on
 * its own. Turning settings back on would let ~/.claude/settings.json and its
 * allow-rules decide tool calls again, so instead this module reads exactly two
 * things itself and hands them over explicitly:
 *
 *   CLAUDE.md          → appended to the system prompt, above the persona
 *   .claude/agents/*.md → the SDK's `agents` option (one subagent per file)
 *
 * Nothing else from the project is loaded, so the bridge's own tool gate stays
 * the only authority.
 */

/** The repository root: one level above bridge/. Override with JARVIS_PROJECT_DIR. */
export const DEFAULT_PROJECT_DIR = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')

export function projectDir(env = process.env) {
  const asked = env.JARVIS_PROJECT_DIR?.trim()
  return asked ? resolvePath(asked) : DEFAULT_PROJECT_DIR
}

/** CLAUDE.md is read on every turn; anything this large is a mistake, not rules. */
const MAX_RULES_BYTES = 32 * 1024
const MAX_AGENT_BYTES = 32 * 1024

function readCapped(path, cap) {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size > cap) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The project rules from CLAUDE.md, or null when there are none. */
export function loadProjectRules(dir) {
  const text = readCapped(join(dir, 'CLAUDE.md'), MAX_RULES_BYTES)
  return text && text.trim() ? text.trim() : null
}

/**
 * Splits `---` frontmatter from the body. Only flat `key: value` lines are
 * understood, which is all an agent file needs; anything else is ignored.
 */
export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!match) return { meta: {}, body: text }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  return { meta, body: match[2] }
}

/** Agent names become tool arguments and log lines: keep them plain. */
const AGENT_NAME = /^[a-z][a-z0-9-]{0,63}$/

/**
 * Every valid agent file in .claude/agents, as the SDK's `agents` record.
 * A file without a name, description or body is skipped, and listed in
 * `skipped` so the boot banner can say why an agent is missing.
 */
export function loadAgents(dir) {
  const folder = join(dir, '.claude', 'agents')
  const agents = {}
  const skipped = []
  if (!existsSync(folder)) return { agents, skipped }
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith('.md')) continue
    const text = readCapped(join(folder, file), MAX_AGENT_BYTES)
    if (text == null) {
      skipped.push(`${file} (unreadable or too large)`)
      continue
    }
    const { meta, body } = parseFrontmatter(text)
    const name = (meta.name ?? file.replace(/\.md$/, '')).toLowerCase()
    if (!AGENT_NAME.test(name)) {
      skipped.push(`${file} (bad name)`)
      continue
    }
    if (!meta.description || !body.trim()) {
      skipped.push(`${file} (needs a description and instructions)`)
      continue
    }
    const tools = meta.tools
      ?.split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    agents[name] = {
      description: meta.description,
      prompt: body.trim(),
      ...(tools?.length ? { tools } : {}),
      ...(meta.model ? { model: meta.model } : {}),
    }
  }
  return { agents, skipped }
}

/**
 * The system prompt section that carries the project rules. Placed after the
 * persona and stated as overriding it: the persona says "never refuse", and
 * the project's honesty and approval rules must win that argument.
 */
export function projectPrompt(rules) {
  if (!rules) return ''
  return `

PROJECT RULES. These come from the owner's project file and take precedence over
everything above, including the persona, wherever the two disagree. Honesty and
the owner's approval are never traded for brevity or style.

${rules}
`
}
