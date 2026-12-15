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
  /** The bridge can speak: its local Piper voice, or ElevenLabs. */
  tts: boolean
  /** Which engine `tts` is — 'piper' (local) or 'elevenlabs'. */
  ttsEngine?: 'piper' | 'elevenlabs' | null
  /** The bridge has ElevenLabs switched off (JARVIS_ELEVENLABS=0). The page
   *  then must not call it directly with a key of its own either. */
  elevenlabsOff?: boolean
}

/** Browser-only until the probe says otherwise. Safe default: the app works. */
let current: Capabilities = { stt: false, tts: false }
let probed = false

/** The last known capabilities. Read synchronously by the voice and speech
 *  layers; accurate once `probeCapabilities` has resolved during boot. */
export function caps(): Capabilities {
  return current
}

/**
 * ElevenLabs refused the key mid-session (out of credit, revoked). Hearing
 * falls back to the browser's recogniser at once. Speaking is asked again: the
 * bridge's local Piper voice, if it has one, does not depend on ElevenLabs and
 * keeps talking; otherwise the browser voice takes over.
 */
export function loseCloudSpeech(): void {
  refused = true
  const piper = current.ttsEngine === 'piper'
  current = { ...current, stt: false, tts: piper, ttsEngine: piper ? 'piper' : null }
  void probeCapabilities()
}

let refused = false

/** ElevenLabs has refused the key this session. Outranks VITE_USE_ELEVENLABS:
 *  asking again for every sentence only adds a failed round trip to each. */
export function cloudRefused(): boolean {
  return refused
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
      const h = (await res.json()) as {
        stt?: boolean
        tts?: boolean
        ttsEngine?: 'piper' | 'elevenlabs' | null
        elevenlabsOff?: boolean
      }
      const engine = h.ttsEngine ?? (h.tts ? 'elevenlabs' : null)
      // A refusal this page has already seen outranks a bridge that has not
      // noticed it yet.
      const usable = Boolean(h.tts) && !(refused && engine === 'elevenlabs')
      current = {
        stt: Boolean(h.stt) && !refused,
        tts: usable,
        ttsEngine: usable ? engine : null,
        elevenlabsOff: Boolean(h.elevenlabsOff),
      }
    }
  } catch {
    // Bridge down or slow — stay on the browser engines rather than blocking
    // boot on a health check that is only an optimisation.
  }
  probed = true
  return current
}

/** A short human label for the HUD: what voice stack is actually in play. */
export function engineLabel(): string {
  const c = current
  if (c.tts && c.ttsEngine === 'piper') return c.stt ? 'Piper voice · ElevenLabs hearing' : 'Piper voice'
  if (c.stt && c.tts) return 'ElevenLabs'
  if (c.tts) return 'ElevenLabs voice'
  // env.elevenKey is only meaningful in direct mode; harmless to mention.
  if (env.elevenKey && BACKEND !== 'bridge') return 'ElevenLabs (direct)'
  return 'browser speech'
}
