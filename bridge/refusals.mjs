/**
 * Everything a safety check refused, in one place, so the owner sees it on
 * screen as it happens instead of only in the bridge's log: a click on a
 * billing button, a page outside the allowed sites, a tool outside a helper's
 * list, a web page trying to reach the bridge.
 *
 * Kept in memory only (the last 50): it is a live view, and the log still
 * has the full record.
 */

const MAX = 50
const recent = []
const listeners = new Set()
let nextId = 1

/** Host of a URL, or the text itself when it is not one. */
const where = (url) => {
  try {
    return new URL(url).hostname
  } catch {
    return url ? String(url).slice(0, 80) : null
  }
}

/**
 * Report one refusal.
 * @param {{ source: 'browser'|'policy'|'helper'|'web', what: string, tool?: string, url?: string, agent?: string }} r
 */
export function reportRefusal({ source, what, tool, url, agent }) {
  const item = {
    id: nextId++,
    at: new Date().toISOString(),
    source,
    // "Blocked: ..." / "Not done: ..." prefixes say nothing the screen does not.
    what: String(what ?? '').replace(/^(Blocked|Not done):\s*/i, '').replace(/\.$/, '').slice(0, 240),
    tool: tool ?? null,
    where: url ? where(url) : null,
    agent: agent ?? null,
  }
  recent.push(item)
  if (recent.length > MAX) recent.shift()
  for (const fn of listeners) {
    try {
      fn(item)
    } catch {
      /* a listener's failure is not the refusal's */
    }
  }
  return item
}

/** The latest refusals, newest first. */
export const recentRefusals = (limit = 20) => recent.slice(-limit).reverse()

/** Called for every refusal from now on; returns a function that stops it. */
export function onRefusal(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** For tests. */
export function clearRefusals() {
  recent.length = 0
}
