import test from 'node:test'
import assert from 'node:assert/strict'
import { splitTelegramMessage } from './telegram-messages.mjs'

test('keeps short messages intact', () => {
  assert.deepEqual(splitTelegramMessage('hello'), ['hello'])
})

test('splits long messages within the configured UTF-16 limit', () => {
  const text = 'word '.repeat(20)
  const chunks = splitTelegramMessage(text, 12)
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.every((chunk) => chunk.length <= 12))
})

test('does not split surrogate pairs', () => {
  const text = 'ab😀cd'
  const chunks = splitTelegramMessage(text, 3)
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.every((chunk) => chunk.length <= 3))
  assert.ok(chunks.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk)))
})

test('returns one empty chunk for an empty message', () => {
  assert.deepEqual(splitTelegramMessage(''), [''])
})
