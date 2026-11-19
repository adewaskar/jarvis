import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { exchangesText, recentConversations, saveExchange, searchConversations, searchWords } from '../bridge/conversations.mjs'
import { decideTool } from '../bridge/policy.mjs'

const fresh = () => openDatabase(mkdtempSync(join(tmpdir(), 'lead-conv-')))
const day = (d, h = 10) => new Date(2026, 10, d, h, 0)

test('an exchange is saved with its date; an empty request is not', () => {
  const db = fresh()
  assert.equal(saveExchange(db, { asked: 'What price should we offer?', answered: 'Prices are your decision, sir.' }, day(18)).saved, true)
  assert.equal(saveExchange(db, { asked: '   ' }).saved, false)
  const rows = db.prepare('SELECT at, day, asked, answered, outcome FROM conversation_turns').all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].day, '2026-11-18')
  assert.equal(rows[0].outcome, 'success')
})

test('search finds what was said, best match first, and ignores filler words', () => {
  const db = fresh()
  saveExchange(db, { asked: 'Set the price at 1.5 million rupiah for a basic site', answered: 'Noted, sir: basic site 1.5 million.' }, day(17))
  saveExchange(db, { asked: 'How many leads do we have?', answered: 'Fifteen.' }, day(18))
  saveExchange(db, { asked: 'What about the domain price?', answered: 'Domains are bought only after a client accepts.' }, day(19))
  assert.deepEqual(searchWords('what did we decide about the price yesterday'), ['decide', 'price'])
  const { matches } = searchConversations(db, { query: 'what did we decide about the basic site price' }, day(20))
  assert.equal(matches.length, 2)
  assert.match(matches[0].asked, /1\.5 million/) // matches "basic", "site" and "price"
  assert.match(searchConversations(db, { query: 'leads' }, day(20)).matches[0].answered, /Fifteen/)
  assert.equal(searchConversations(db, { query: 'Netlify' }, day(20)).matches.length, 0)
  // Only within the days asked for.
  assert.equal(searchConversations(db, { query: 'price', days: 2 }, day(20)).matches.length, 1)
  // LIKE wildcards in a query are plain text.
  assert.equal(searchConversations(db, { query: '%%%_' }, day(20)).matches.length, 0)
})

test('recent conversations come oldest first, and read as dated text', () => {
  const db = fresh()
  saveExchange(db, { asked: 'one', answered: 'first' }, day(19, 9))
  saveExchange(db, { asked: 'two', answered: null, outcome: 'interrupted' }, day(19, 10))
  const rows = recentConversations(db, { days: 2 }, day(20))
  assert.deepEqual(rows.map((r) => r.asked), ['one', 'two'])
  assert.match(exchangesText(rows), /^\[2026-11-19 09:00\] Owner: one\nJARVIS: first\n\n\[2026-11-19 10:00\] Owner: two\nJARVIS: \(no answer\)$/)
  assert.equal(exchangesText([]), 'Nothing found in past conversations.')
})

test('the tools only read, and the bridge saves words, not tool results', () => {
  assert.equal(decideTool('mcp__jarvis_memory__search_conversations'), true)
  assert.equal(decideTool('mcp__jarvis_memory__recent_conversations'), true)
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /saveExchange\(sharedDatabase\(PROJECT_DIR\), \{\s*asked: askedText,\s*answered: msg\.subtype === 'success' \? msg\.result : null,/)
})
