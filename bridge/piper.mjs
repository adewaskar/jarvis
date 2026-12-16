/**
 * Piper: a local, free text-to-speech voice.
 *
 * ElevenLabs sounds best but costs credit, and when the credit runs out JARVIS
 * falls back to whatever voice the browser has. Piper runs on this machine
 * (https://github.com/OHF-Voice/piper1-gpl): neural voices of about 60 MB, fast
 * enough on a CPU, with no account and no key. Among them is a Flemish one,
 * nl_BE-nathalie-medium.
 *
 * Piper is Python, so the bridge starts a small server (piper_server.py, next
 * to this file) as a child process, bound to 127.0.0.1, with one voice per
 * language loaded once. Each sentence is one request and comes back as a WAV.
 *
 * Entirely optional. Nothing here runs unless the Python environment and at
 * least one voice are present; see the README for the three commands that set
 * them up. Without them /tts behaves exactly as before.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'piper_server.py')

/** Where Piper lives and which voice speaks which language. */
export function piperConfig(env = process.env) {
  const dir = env.JARVIS_PIPER_DIR || join(homedir(), '.jarvis', 'piper')
  const python =
    env.JARVIS_PIPER_PYTHON ||
    (process.platform === 'win32'
      ? join(dir, 'venv', 'Scripts', 'python.exe')
      : join(dir, 'venv', 'bin', 'python'))
  const voiceDir = join(dir, 'voices')
  const voice = (name) => {
    const model = name.endsWith('.onnx') ? name : join(voiceDir, `${name}.onnx`)
    return existsSync(model) && existsSync(`${model}.json`) ? model : null
  }
  const voices = Object.fromEntries(
    Object.entries({
      nl: env.JARVIS_PIPER_VOICE_NL || 'nl_BE-nathalie-medium',
      en: env.JARVIS_PIPER_VOICE_EN || 'en_GB-jenny_dioco-medium',
    })
      .map(([lang, name]) => [lang, voice(name)])
      .filter(([, model]) => model),
  )
  const off = env.JARVIS_TTS === 'elevenlabs' || env.JARVIS_TTS === 'browser'
  return {
    dir,
    python,
    voices,
    usable: !off && existsSync(python) && Object.keys(voices).length > 0,
  }
}

/** A free loopback port, so two bridges (or a stale child) never collide. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/**
 * Start the Piper child and return a handle. `ready()` is true once it answers;
 * `speak()` returns WAV bytes or throws. A child that dies is restarted on the
 * next request, at most once a minute, so a crash costs one sentence in the
 * browser voice rather than the rest of the session.
 */
export function startPiper(cfg, log = console) {
  let child = null
  let port = 0
  let up = false
  let starting = null
  let lastStart = 0
  let stopping = false

  const launch = async () => {
    lastStart = Date.now()
    port = await freePort()
    const args = [SCRIPT, '--port', String(port)]
    for (const [lang, model] of Object.entries(cfg.voices)) args.push('--voice', `${lang}=${model}`)
    // stdin stays open and unused: the child exits when it closes, which is
    // how it follows the bridge down however the bridge was stopped.
    child = spawn(cfg.python, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const mine = child
    const relay = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) log.log(`[piper] ${line.trim()}`)
      }
    }
    child.stdout.on('data', relay)
    child.stderr.on('data', relay)
    child.on('exit', (code) => {
      if (child !== mine) return
      up = false
      child = null
      if (!stopping) log.warn(`[jarvis] Piper stopped (exit ${code}) — the browser voice covers until it restarts`)
    })
    child.on('error', (err) => {
      if (child !== mine) return
      up = false
      child = null
      log.warn(`[jarvis] Piper could not start: ${err.message}`)
    })
    // Loading two voices takes a few seconds on a cold disk.
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && child === mine) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })
        if (res.ok) {
          up = true
          return true
        }
      } catch {
        /* not listening yet */
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    if (child === mine) {
      log.warn('[jarvis] Piper did not come up within a minute — stopping it')
      mine.kill()
    }
    return false
  }

  const ensure = () => {
    if (up) return Promise.resolve(true)
    if (starting) return starting
    if (lastStart && Date.now() - lastStart < 60_000) return Promise.resolve(false)
    starting = launch().finally(() => {
      starting = null
    })
    return starting
  }

  return {
    /** Starts it if needed; resolves to whether it is answering. */
    ready: ensure,
    /** Whether it answered last time — cheap, for /health. */
    up: () => up,
    languages: () => Object.keys(cfg.voices),
    /** WAV bytes for `text` in `lang` ('nl' or 'en'; the other if missing). */
    async speak(text, lang) {
      if (!(await ensure())) throw new Error('piper is not running')
      const res = await fetch(`http://127.0.0.1:${port}/speak`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, lang }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw new Error(`piper ${res.status}: ${await res.text()}`)
      return Buffer.from(await res.arrayBuffer())
    },
    stop() {
      stopping = true
      child?.kill()
    },
  }
}
