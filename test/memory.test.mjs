import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendProgress,
  openDatabase,
  pipelineSummary,
  readProgress,
  stamp,
  DATABASE_FILE,
  PROGRESS_FILE,
} from '../bridge/memory.mjs'
import { decideTool } from '../bridge/policy.mjs'

const fresh = () => mkdtempSync(join(tmpdir(), 'lead-memory-'))

test('the work log starts empty and keeps dated entries in order', () => {
  const dir = fresh()
  assert.equal(readProgress(dir), null)

  appendProgress(dir, { done: ['Cloned Jarvis'], next: ['Lead Finder'] }, new Date(2026, 10, 18, 9, 5))
  appendProgress(dir, { inProgress: ['Builder'] }, new Date(2026, 10, 19, 14, 30))

  const file = readFileSync(join(dir, PROGRESS_FILE), 'utf8')
  assert.match(file, /^# Work log/)
  assert.match(file, /## 2026-11-18 09:05[\s\S]*- Cloned Jarvis[\s\S]*- Lead Finder/)

  const latest = readProgress(dir, 1)
  assert.match(latest, /^## 2026-11-19 14:30/)
  assert.doesNotMatch(latest, /Cloned Jarvis/)
  assert.match(latest, /\*\*Done\*\*\n- \(none\)/)
  assert.match(readProgress(dir, 5), /Cloned Jarvis[\s\S]*Builder/)
})

test('a log item cannot break the entry layout with newlines', () => {
  const dir = fresh()
  appendProgress(dir, { done: ['line one\n## fake heading'] })
  assert.equal(readProgress(dir, 5).match(/^## /gm).length, 1)
})

test('stamp uses the local clock', () => {
  assert.equal(stamp(new Date(2026, 0, 2, 3, 4)), '2026-01-02 03:04')
})

test('the database is created with the SRS tables and counts the pipeline', () => {
  const dir = fresh()
  const db = openDatabase(dir)
  assert.ok(existsSync(join(dir, DATABASE_FILE)))

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name)
  assert.deepEqual(tables, [
    'builder_quota', 'businesses', 'chat_markers', 'conversation_turns', 'demos', 'drafts', 'follow_ups', 'jobs', 'messages', 'owner_flags', 'statuses', 'usage_turns',
  ])
  assert.deepEqual(pipelineSummary(db, '2026-11-18'), { total: 0, byStatus: {}, followUpsDue: 0 })

  const add = db.prepare(
    "INSERT INTO businesses (name, maps_url, website_status, benefit, found_at) VALUES (?, ?, 'none', ?, '2026-11-18')",
  )
  const a = add.run('Warung Sari', 'https://maps/a', 'Customers ask for the menu').lastInsertRowid
  const b = add.run('Kopi Senja', 'https://maps/b', 'No way to see opening hours').lastInsertRowid
  add.run('Toko Melati', 'https://maps/c', 'Tourists cannot find it')
  const status = db.prepare('INSERT INTO statuses (business_id, status, changed_at) VALUES (?, ?, ?)')
  status.run(a, 'demo_built', '2026-11-18 09:00')
  status.run(a, 'contacted', '2026-11-18 10:00')
  status.run(b, 'do_not_contact', '2026-11-18 11:00')
  db.prepare("INSERT INTO follow_ups (business_id, due_date) VALUES (?, '2026-11-17'), (?, '2026-11-30')").run(a, b)

  assert.deepEqual(pipelineSummary(db, '2026-11-18'), {
    total: 3,
    byStatus: { contacted: 1, do_not_contact: 1, new_lead: 1 },
    followUpsDue: 1,
  })
})

test('the database refuses a duplicate Maps listing and an unknown status', () => {
  const db = openDatabase(fresh())
  const add = db.prepare("INSERT INTO businesses (name, maps_url, found_at) VALUES ('X', 'https://maps/x', 'now')")
  add.run()
  assert.throws(() => add.run(), /UNIQUE/)
  assert.throws(
    () => db.prepare("INSERT INTO statuses (business_id, status, changed_at) VALUES (1, 'spammed', 'now')").run(),
    /CHECK/,
  )
})

test('opening the database twice keeps its data', () => {
  const dir = fresh()
  openDatabase(dir).prepare("INSERT INTO businesses (name, found_at) VALUES ('Y', 'now')").run()
  assert.equal(pipelineSummary(openDatabase(dir)).total, 1)
})

test('the memory tools run in read-only mode', () => {
  assert.equal(decideTool('mcp__jarvis_memory__read_progress'), true)
  assert.equal(decideTool('mcp__jarvis_memory__log_progress'), true)
  assert.equal(decideTool('mcp__jarvis_memory__check_pipeline'), true)
})
