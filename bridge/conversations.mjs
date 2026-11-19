/**
 * Memory of past conversations: what the owner asked and what JARVIS
 * answered, so "what did we decide yesterday about prices?" has an answer.
 *
 * Kept in the project's local database beside the leads (CLAUDE.md: all data
 * stays on this laptop). Only the two texts are kept, never tool results:
 * a page JARVIS read or a WhatsApp chat it opened is not copied here.
 */
import { stamp } from './clock.mjs'

export const CONVERSATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS conversation_turns (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  asked TEXT NOT NULL,
  answered TEXT,
  outcome TEXT
);
CREATE INDEX IF NOT EXISTS conversation_turns_day ON conversation_turns(day);
`

const MAX_TEXT = 4000

/** Saves one exchange. A request with no words (a bare wake) is not kept. */
export function saveExchange(db, { asked, answered, outcome = 'success' }, now = new Date()) {
  const q = String(asked ?? '').trim()
  if (!q) return { saved: false }
  const at = stamp(now)
  db.prepare('INSERT INTO conversation_turns (at, day, asked, answered, outcome) VALUES (?, ?, ?, ?, ?)').run(
    at,
    at.slice(0, 10),
    q.slice(0, MAX_TEXT),
    answered ? String(answered).trim().slice(0, MAX_TEXT) : null,
    outcome,
  )
  return { saved: true }
}

const STOP_WORDS = new Set(
  'the a an and or but of to in on at for with about what when where which who how did do does we you i me my our is was were be it this that there they them yesterday today last week said say tell'.split(' '),
)

/** The words a search looks for: three letters or more, not filler. */
export const searchWords = (query) =>
  [...new Set(String(query ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !STOP_WORDS.has(w)).slice(0, 8)

const sinceDay = (days, now) => stamp(new Date(now.getTime() - Math.max(1, days) * 86_400_000)).slice(0, 10)

/**
 * Past exchanges that mention the query's words, best matches first (the
 * most words matched, then the newest), within the last `days`.
 */
export function searchConversations(db, { query, days = 90, limit = 8 } = {}, now = new Date()) {
  const words = searchWords(query)
  if (!words.length) return { words, matches: [] }
  const like = words.map(() => "(lower(asked) LIKE ? ESCAPE '\\' OR lower(COALESCE(answered, '')) LIKE ? ESCAPE '\\')")
  const esc = (w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const rows = db
    .prepare(`SELECT id, at, asked, answered FROM conversation_turns WHERE day >= ? AND (${like.join(' OR ')}) ORDER BY id DESC LIMIT 300`)
    .all(sinceDay(days, now), ...words.flatMap((w) => [esc(w), esc(w)]))
  const scored = rows.map((r) => {
    const text = `${r.asked} ${r.answered ?? ''}`.toLowerCase()
    return { ...r, score: words.filter((w) => text.includes(w)).length }
  })
  scored.sort((a, b) => b.score - a.score || b.id - a.id)
  return { words, matches: scored.slice(0, Math.min(20, Math.max(1, limit))) }
}

/** The most recent exchanges, oldest first, within the last `days`. */
export function recentConversations(db, { days = 2, limit = 12 } = {}, now = new Date()) {
  return db
    .prepare('SELECT id, at, asked, answered FROM conversation_turns WHERE day >= ? ORDER BY id DESC LIMIT ?')
    .all(sinceDay(days, now), Math.min(40, Math.max(1, limit)))
    .reverse()
}

/** Exchanges as short text for JARVIS. */
export function exchangesText(rows) {
  if (!rows.length) return 'Nothing found in past conversations.'
  const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? '(no answer)')
  return rows.map((r) => `[${r.at}] Owner: ${cut(r.asked, 400)}\nJARVIS: ${cut(r.answered, 600)}`).join('\n\n')
}
