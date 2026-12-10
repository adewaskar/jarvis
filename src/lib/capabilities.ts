import { BACKEND, BRIDGE_HTTP_URL, env } from '../config'

/**
 * What speech engines are actually available, decided once at boot.
 *
 * The whole point is that the app runs for anyone. A student who has done
 * nothing but install Claude Code and log in gets the browser's own speech
 * recognition and voice — no keys, no accounts, it just works. A student who
 * also has an ElevenLabs key (in their Claude Code config or a .env) gets Scribe
 * transcription and the ElevenLabs voice instead, automatically, with no flag to
 * set. This module is how the rest of the app learns which of those two worlds
 * it is in, so voice.ts and tts.ts never have to guess.
 *
 * The premium paths both live behind the bridge — it holds the key and makes
 * the calls, so the browser never sees a secret. In direct mode (no bridge)
 * only a key baked into the bundle could reach ElevenLabs for speech, and that
 * is not a path worth encouraging, so direct mode is treated as browser-only.
 */

export type Capabilities = {
  /** ElevenLabs speech-to-text (Scribe) is reachable via the bridge. */
  stt: boolean
  /** ElevenLabs text-to-speech is reachable via the bridge. */
  tts: boolean
  /** Which recogniser sits behind `stt`. */
  engine?: 'whisper' | 'elevenlabs' | null
}

/** Browser-only until the probe says otherwise. Safe default: the app works. */
let current: Capabilities = { stt: false, tts: false }
let probed = false

/** The last known capabilities. Read synchronously by the voice and speech
 *  layers; accurate once `probeCapabilities` has resolved during boot. */
export function caps(): Capabilities {
  return current
}

export function capabilitiesProbed(): boolean {
  return probed
}

/**
 * Ask the bridge what it can do, once. Called during the boot sequence, before
 * the voice loop starts, so the first "Hey Jarvis" already uses the right
 * engine. Never throws: a failed probe simply leaves the browser fallback in
 * place, which is the correct behaviour when the bridge is unreachable.
 */
let recheck = 0

export async function probeCapabilities(): Promise<Capabilities> {
  if (BACKEND !== 'bridge') {
    // No bridge to ask. Direct mode has no server-side speech, so browser only.
    current = { stt: false, tts: false }
    probed = true
    return current
  }
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/health`, {
      signal: AbortSignal.timeout(3000),
    })
    if (res.ok) {
      const h = (await res.json()) as { stt?: boolean; tts?: boolean; engine?: Capabilities['engine']; starting?: boolean }
      current = { stt: Boolean(h.stt), tts: Boolean(h.tts), engine: h.engine ?? null }
      // Whisper takes a moment to load. Move over to it once it has.
      if (h.starting) {
        clearTimeout(recheck)
        recheck = window.setTimeout(() => {
          const before = current.engine
          void probeCapabilities().then((c) => {
            if (c.engine !== before) window.dispatchEvent(new Event('necmi:mic'))
          })
        }, 3000)
      }
    }
  } catch {
    // Bridge down or slow — stay on the browser engines rather than blocking
    // boot on a health check that is only an optimisation.
  }
  probed = true
  return current
}

const STT_KEY = 'necmi.stt'

/** The user would rather use the browser's recogniser. */
export function prefersBrowserStt(): boolean {
  return localStorage.getItem(STT_KEY) === 'browser'
}

export function setPrefersBrowserStt(on: boolean): void {
  if (on) localStorage.setItem(STT_KEY, 'browser')
  else localStorage.removeItem(STT_KEY)
}

/** Whether speech goes through the bridge rather than the browser. */
export const usesBridgeStt = () => current.stt && !prefersBrowserStt()

/** Who is listening, in the user's words. */
export function listenerLabel(): string {
  if (!usesBridgeStt()) return 'Tarayıcı'
  return current.engine === 'whisper' ? 'Whisper (yerel)' : 'ElevenLabs'
}

/** A short human label for the HUD: what voice stack is actually in play. */
export function engineLabel(): string {
  const c = current
  if (c.stt && c.tts) return 'ElevenLabs'
  if (c.tts) return 'ElevenLabs voice'
  // env.elevenKey is only meaningful in direct mode; harmless to mention.
  if (env.elevenKey && BACKEND !== 'bridge') return 'ElevenLabs (direct)'
  return 'browser speech'
}
