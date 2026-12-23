import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('src/lib/tts.ts')) {
      if (specifier === '../config') return { url: 'jarvis-test://tts-config', shortCircuit: true }
      if (specifier === './kokoro') return { url: 'jarvis-test://tts-kokoro', shortCircuit: true }
      if (specifier === './capabilities') return { url: 'jarvis-test://tts-caps', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === 'jarvis-test://tts-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const env = { elevenKey: '', elevenVoiceId: '' }; export const USE_ELEVENLABS = false; export const BACKEND = 'bridge'; export const TTS_ENGINE = 'system'; export const KOKORO_VOICE = 'bm_george'; export const BRIDGE_HTTP_URL = 'http://localhost:8787'; export const USER_NAME = 'Vijay';`,
      }
    }
    if (url === 'jarvis-test://tts-kokoro') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const isUnavailable = () => true; export const speak = async () => null;`,
      }
    }
    if (url === 'jarvis-test://tts-caps') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const caps = () => ({ stt: false, tts: globalThis.__jarvisTestTtsCloud ?? false });`,
      }
    }
    return next(url, context)
  },
})

function setupTtsGlobals() {
  let connectedNodes = 0
  let revoked = 0
  const timers = new Set()

  class FakeNode {
    connect(dest) {
      connectedNodes++
      return dest
    }
    disconnect() {
      connectedNodes--
    }
  }
  class FakeAudioContext {
    state = 'running'
    destination = {}
    resume() {
      return Promise.resolve()
    }
    createAnalyser() {
      const n = new FakeNode()
      n.frequencyBinCount = 128
      n.getByteFrequencyData = () => {}
      return n
    }
    createMediaElementSource() {
      return new FakeNode()
    }
  }
  class FakeAudio {
    constructor(url) {
      this.url = url
    }
    play() {
      const t = setTimeout(() => {
        timers.delete(t)
        this.onplaying?.()
        const t2 = setTimeout(() => {
          timers.delete(t2)
          this.onended?.()
        }, 10)
        timers.add(t2)
      }, 5)
      timers.add(t)
      return Promise.resolve()
    }
    pause() {
      this.onpause?.()
    }
  }

  const prev = {
    AudioContext: globalThis.AudioContext,
    Audio: globalThis.Audio,
    createObjectURL: globalThis.URL.createObjectURL,
    revokeObjectURL: globalThis.URL.revokeObjectURL,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
    speechSynthesis: globalThis.speechSynthesis,
  }

  globalThis.AudioContext = FakeAudioContext
  globalThis.Audio = FakeAudio
  globalThis.URL.createObjectURL = () => 'blob:test'
  globalThis.URL.revokeObjectURL = () => {
    revoked++
  }
  globalThis.fetch = async () => ({ ok: true, blob: async () => new Blob(['mp3']) })
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  globalThis.requestAnimationFrame = (fn) => {
    const id = setTimeout(() => {
      timers.delete(id)
      fn()
    }, 16)
    timers.add(id)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => {
    timers.delete(id)
    clearTimeout(id)
  }
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  globalThis.speechSynthesis = {
    addEventListener() {},
    getVoices: () => [],
    resume() {},
    pause() {},
    // Simulate Chromium swallowing onerror/onend on cancel()
    cancel() {},
    speak(u) {
      const id = setTimeout(() => {
        timers.delete(id)
        u.onstart?.()
      }, 5)
      timers.add(id)
    },
  }

  return {
    connectedNodes: () => connectedNodes,
    revoked: () => revoked,
    cleanup() {
      for (const id of timers) clearTimeout(id)
      timers.clear()
      delete globalThis.__jarvisTestTtsCloud
      globalThis.AudioContext = prev.AudioContext
      globalThis.Audio = prev.Audio
      globalThis.URL.createObjectURL = prev.createObjectURL
      globalThis.URL.revokeObjectURL = prev.revokeObjectURL
      globalThis.fetch = prev.fetch
      globalThis.localStorage = prev.localStorage
      globalThis.requestAnimationFrame = prev.requestAnimationFrame
      globalThis.cancelAnimationFrame = prev.cancelAnimationFrame
      globalThis.SpeechSynthesisUtterance = prev.SpeechSynthesisUtterance
      globalThis.speechSynthesis = prev.speechSynthesis
    },
  }
}

test('playUrl disconnects Web Audio source and analyser nodes after each sentence', async () => {
  const env = setupTtsGlobals()
  try {
    globalThis.__jarvisTestTtsCloud = true
    const { createSpeaker } = await import('../src/lib/tts.ts')
    const spk = createSpeaker()
    spk.say('First sentence.')
    spk.push('Second sentence. Third sentence. ')
    await spk.end()

    assert.equal(env.connectedNodes(), 0)
    assert.equal(env.revoked(), 3)
  } finally {
    env.cleanup()
  }
})

test('speakNative clears keepalive interval and rAF on cancel even if browser drops onerror/onend', async () => {
  const env = setupTtsGlobals()
  const origSetInterval = globalThis.setInterval
  const origClearInterval = globalThis.clearInterval
  let activeIntervals = 0
  globalThis.setInterval = (...args) => {
    activeIntervals++
    return origSetInterval(...args)
  }
  globalThis.clearInterval = (id) => {
    activeIntervals--
    return origClearInterval(id)
  }

  try {
    globalThis.__jarvisTestTtsCloud = false
    const { createSpeaker } = await import('../src/lib/tts.ts')
    const spk = createSpeaker()
    spk.say('Long sentence interrupted by barge-in.')
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(activeIntervals, 1)

    spk.cancel()
    await spk.end()
    assert.equal(activeIntervals, 0)
  } finally {
    globalThis.setInterval = origSetInterval
    globalThis.clearInterval = origClearInterval
    env.cleanup()
  }
})
