import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('src/lib/voice.ts')) {
      if (specifier === '../config') return { url: 'jarvis-test://voice-config', shortCircuit: true }
      if (specifier === './audio') return { url: 'jarvis-test://voice-audio', shortCircuit: true }
      if (specifier === './tts') return { url: 'jarvis-test://voice-tts', shortCircuit: true }
      if (specifier === './vad') return { url: 'jarvis-test://voice-vad', shortCircuit: true }
      if (specifier === './capabilities') return { url: 'jarvis-test://voice-caps', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === 'jarvis-test://voice-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const BARGE_IN = 'word'; export const BRIDGE_HTTP_URL = 'http://localhost:8787';`,
      }
    }
    if (url === 'jarvis-test://voice-audio') {
      return { format: 'module', shortCircuit: true, source: `export const getMic = async () => ({});` }
    }
    if (url === 'jarvis-test://voice-tts') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const speakingNow = () => globalThis.__jarvisTestSpoken ?? ''; export const speakingSince = () => globalThis.__jarvisTestSpeakingSince ?? 0;`,
      }
    }
    if (url === 'jarvis-test://voice-vad') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const startVad = async () => { throw new Error('unused'); };`,
      }
    }
    if (url === 'jarvis-test://voice-caps') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const caps = () => ({ stt: false, tts: false });`,
      }
    }
    return next(url, context)
  },
})

function setupBrowserVoice() {
  let fakeRec = null
  class FakeSpeechRecognition {
    constructor() {
      fakeRec = this
    }
    start() {
      this.onstart?.()
    }
    abort() {
      this.onend?.()
    }
  }
  const prevWindow = globalThis.window
  globalThis.window = { SpeechRecognition: FakeSpeechRecognition }
  globalThis.__jarvisTestSpoken = ''
  globalThis.__jarvisTestSpeakingSince = 0

  const pushResult = (transcript, isFinal = true) => {
    fakeRec.onresult({
      resultIndex: 0,
      results: [{ isFinal, 0: { transcript } }],
    })
  }

  return {
    pushResult,
    cleanup() {
      delete globalThis.__jarvisTestSpoken
      delete globalThis.__jarvisTestSpeakingSince
      globalThis.window = prevWindow
    },
  }
}

test('browser voice discards held fragments when standing down to wake before next turn', async () => {
  const env = setupBrowserVoice()
  let voice = null
  try {
    const { startVoice } = await import('../src/lib/voice.ts')
    let mode = 'command'
    const utterances = []
    const wakes = []

    voice = await startVoice({
      mode: () => mode,
      onWake: (trailing) => {
        wakes.push(trailing)
        mode = 'command'
      },
      onSpeechStart: () => {},
      onPartial: () => {},
      onUtterance: (text) => utterances.push(text),
      onError: (e) => assert.fail(`unexpected voice error: ${e}`),
    })

    // Incomplete phrase ending on a continuation word ("in") is held by assemble.
    env.pushResult('what is the weather in')
    await new Promise((r) => setTimeout(r, 1000))
    assert.equal(globalThis.window.__voice.holding, 'what is the weather in')

    // Stand down (Escape / idle timeout), then wake again and ask a new question.
    mode = 'wake'
    env.pushResult('hey jarvis')
    assert.equal(wakes.length, 1)
    assert.equal(globalThis.window.__voice.holding, '')

    env.pushResult('open my calendar.')
    await new Promise((r) => setTimeout(r, 1000))
    assert.deepEqual(utterances, ['open my calendar.'])
  } finally {
    voice?.stop()
    env.cleanup()
  }
})

test('self-hearing guard blocks speaker playback in guard mode and allows deliberate barge-in', async () => {
  const env = setupBrowserVoice()
  let voice = null
  try {
    const { startVoice } = await import('../src/lib/voice.ts')
    let mode = 'guard'
    let interruptions = 0
    const utterances = []

    voice = await startVoice({
      mode: () => mode,
      onWake: () => {},
      onSpeechStart: () => {
        interruptions++
        mode = 'command'
      },
      onPartial: () => {},
      onUtterance: (text) => utterances.push(text),
      onError: (e) => assert.fail(`unexpected voice error: ${e}`),
    })

    // JARVIS is speaking through laptop speakers (past SELF_GUARD_MS).
    globalThis.__jarvisTestSpoken = 'Searching for the latest train times.'
    globalThis.__jarvisTestSpeakingSince = Date.now() - 1000

    // Mangled speaker bleed must NOT interrupt him or leak into the next turn.
    env.pushResult('searching golden golden')
    assert.equal(interruptions, 0)

    // Saying a word he is currently speaking himself ("stop") must NOT self-interrupt.
    globalThis.__jarvisTestSpoken = 'Please stop the process first.'
    env.pushResult('stop')
    assert.equal(interruptions, 0)

    // Deliberate barge-in word he is NOT saying cuts him off cleanly.
    globalThis.__jarvisTestSpoken = 'The weather in Dublin is six degrees and drizzle.'
    env.pushResult('stop')
    assert.equal(interruptions, 1)
    assert.equal(mode, 'command')

    // Echo of his own speech in command mode is still suppressed by isEcho.
    env.pushResult('weather in Dublin six degrees drizzle')
    // 900ms silence endpoint + 250ms SETTLE_MS for "stop" (no punctuation)
    await new Promise((r) => setTimeout(r, 1300))
    assert.deepEqual(utterances, ['stop'])
  } finally {
    voice?.stop()
    env.cleanup()
  }
})
