import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenOk, cookieValue, filterClientFrame, filterServerFrame, createRateLimiter, startPhone, MAX_MESSAGE } from '../bridge/phone.mjs'

const T = 'a'.repeat(64)

test('tokenOk rejects missing/wrong, accepts exact', () => {
  assert.equal(tokenOk(undefined, T), false)
  assert.equal(tokenOk(null, T), false)
  assert.equal(tokenOk('', T), false)
  assert.equal(tokenOk('b'.repeat(64), T), false)
  assert.equal(tokenOk('a', T), false)
  assert.equal(tokenOk(T, ''), false)
  assert.equal(tokenOk(T, T), true)
})

test('cookieValue parses', () => {
  assert.equal(cookieValue('x=1; jphone=abc; y=2'), 'abc')
  assert.equal(cookieValue('x=1'), null)
  assert.equal(cookieValue(undefined), null)
})

test('client frame whitelist', () => {
  const ask = JSON.parse(filterClientFrame(JSON.stringify({ type: 'ask', id: 'p1', text: 'selam', evil: 1 })))
  assert.deepEqual(ask, { type: 'ask', id: 'p1', text: 'selam' })
  assert.equal(filterClientFrame('{"type":"interrupt"}'), '{"type":"interrupt"}')
  assert.equal(filterClientFrame('{"type":"reply","id":"1"}'), null)
  assert.equal(filterClientFrame('{"type":"ask","text":"  "}'), null)
  assert.equal(filterClientFrame('{"type":"ask"}'), null)
  assert.equal(filterClientFrame('nope'), null)
  assert.equal(filterClientFrame(JSON.stringify({ type: 'ask', text: 'x'.repeat(MAX_MESSAGE) })), null)
})

test('server frame whitelist', () => {
  for (const t of ['text', 'tool', 'done', 'error', 'nudge']) assert.ok(filterServerFrame(JSON.stringify({ type: t })))
  for (const t of ['panel', 'blade', 'ui', 'capture', 'ready']) assert.equal(filterServerFrame(JSON.stringify({ type: t })), null)
  assert.equal(filterServerFrame('garbage'), null)
})

test('rate limit 1/s', () => {
  let now = 1000
  const r = createRateLimiter(1000, () => now)
  assert.equal(r.allow(), true)
  now += 500
  assert.equal(r.allow(), false)
  now += 500
  assert.equal(r.allow(), true)
})

test('startPhone off by default', () => {
  delete process.env.JARVIS_PHONE
  assert.equal(startPhone({}), null)
})
