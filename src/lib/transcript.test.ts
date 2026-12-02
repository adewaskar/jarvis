/**
 * The transcript cases that have each been a real failure at some point: a
 * normaliser that threw away every non-Latin script, a re-emitted transcript
 * that doubled its opening words, and the same re-emission arriving with
 * punctuation, or in a script without word spaces.
 *
 *   npm test
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mergeTranscript, norm } from './transcript'

describe('norm', () => {
  test('keeps Latin and digits, drops punctuation', () => {
    assert.equal(norm("What's the time, 7pm?"), "what's the time 7pm")
  })
  test('keeps other scripts', () => {
    assert.equal(norm('Какая сегодня погода'), 'какая сегодня погода')
  })
  test('keeps combining marks, so words that differ only by a vowel sign stay different', () => {
    assert.notEqual(norm('दिन अच्छा'), norm('दान अच्छा'))
    assert.equal(norm('caf\u0065\u0301'), 'cafe\u0301')
  })
})

describe('mergeTranscript', () => {
  test('a longer re-emission replaces what is held', () => {
    assert.equal(
      mergeTranscript("what's the weather", "what's the weather in London tomorrow"),
      "what's the weather in London tomorrow",
    )
  })
  test('the same text again is a no-op', () => {
    assert.equal(mergeTranscript('open the mail', 'open the mail'), 'open the mail')
  })
  test('a partial overlap is stitched at the seam', () => {
    assert.equal(mergeTranscript('what is the weather', 'weather in London'), 'what is the weather in London')
  })
  test('but a shared short word is not an overlap', () => {
    // Fewer than four letters in common is more often a coincidence than a
    // re-emission: "the" at the end of one and the start of the next is two
    // different "the"s.
    assert.equal(mergeTranscript('what is the', 'the weather in London'), 'what is the the weather in London')
  })
  test('a genuine continuation is appended', () => {
    assert.equal(mergeTranscript('open the mail', 'and the calendar'), 'open the mail and the calendar')
  })
  test('a re-emission is recognised across terminal punctuation', () => {
    // Transcribers punctuate every final result, so the first half almost
    // always ends in a full stop or a question mark.
    assert.equal(mergeTranscript('What time is it?', 'What time is it in Tokyo?'), 'What time is it in Tokyo?')
    assert.equal(mergeTranscript('Какая погода.', 'Какая погода в Ереване?'), 'Какая погода в Ереване?')
  })
  test('an overlap is matched without regard to case or punctuation', () => {
    assert.equal(mergeTranscript('Open the door.', 'the door, please'), 'Open the door please')
  })
  test('a re-emission in a script without word spaces', () => {
    assert.equal(mergeTranscript('你好', '你好世界'), '你好世界')
    assert.equal(mergeTranscript('今日は', '今日は晴れです'), '今日は晴れです')
  })
  test('a shorter re-emission that is already the tail of what is held is kept', () => {
    assert.equal(mergeTranscript('turn on the lights', 'the lights'), 'turn on the lights')
    assert.equal(mergeTranscript('你好世界', '世界'), '你好世界')
  })
})
