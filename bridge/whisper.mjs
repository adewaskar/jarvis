/**
 * Speech recognition on this machine, through whisper.cpp's own server.
 *
 * Optional: if the program and the model are not in ~/.jarvis/whisper, nothing
 * here runs and the browser's recogniser is used instead. The server listens on
 * loopback only, and audio goes no further than it.
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DIR = process.env.NECMI_WHISPER_DIR || join(homedir(), '.jarvis', 'whisper')

let child = null
let port = 0
let ready = false

export const whisperReady = () => ready
export const whisperStarting = () => Boolean(child) && !ready

/** A free loopback port, so this never collides with, or trusts, a stranger. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address()
      s.close(() => resolve(p))
    })
  })

function findFiles() {
  if (!existsSync(DIR)) return null
  const all = readdirSync(DIR, { recursive: true }).map(String)
  const exe = all.find((f) => /(^|[\\/])whisper-server\.exe$/i.test(f))
  const model = all.find((f) => /(^|[\\/])ggml-[\w.-]+\.bin$/i.test(f))
  return exe && model ? { exe: join(DIR, exe), model: join(DIR, model) } : null
}

export async function startWhisper() {
  if (process.env.NECMI_WHISPER === '0' || child) return false
  const files = findFiles()
  if (!files) return false
  port = await freePort()
  child = spawn(
    files.exe,
    ['-m', files.model, '-l', 'tr', '--host', '127.0.0.1', '--port', String(port), '-nt', '--prompt', 'Necmi, merhaba.'],
    { cwd: join(files.exe, '..'), windowsHide: true, stdio: 'ignore' },
  )
  const mine = child
  mine.on('error', (err) => console.error('[necmi] whisper:', err.message))
  mine.on('close', (code) => {
    if (child === mine) child = null
    ready = false
    console.log(`[necmi] whisper stopped (${code})`)
  })
  process.once('exit', () => mine.kill())

  for (let i = 0; i < 120 && child === mine; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })
      // The first run compiles for the graphics card, over a minute's work.
      // Not ready until that is done; the browser listens meanwhile.
      await transcribe(silence(), true)
      ready = child === mine
      if (ready) console.log('[necmi] whisper ready')
      return ready
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  return ready
}

export function stopWhisper() {
  child?.kill()
}

/** One second of silence as a 16 kHz mono WAV. */
function silence() {
  const b = Buffer.alloc(44 + 32_000)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + 32_000, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16_000, 24)
  b.writeUInt32LE(32_000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(32_000, 40)
  return b
}

/**
 * What Whisper writes when it hears nothing: the credits of the subtitles it
 * learned from. Only a whole segment counts, so saying the words still works
 * inside a sentence.
 */
const IMAGINED =
  /^(altyaz[ıiI].*|.*[iİ]zledi[ğg]iniz için teşekkür.*|abone ol.*|teşekkürler\.?|necmi,? merhaba\.?)$/iu

export function clean(text) {
  const t = text
    .replace(/[[(*♪][^\])*♪]*[\])*♪]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return IMAGINED.test(t.replace(/[.!?…]+$/, '')) || !/\p{L}|\d/u.test(t) ? '' : t
}

/** WAV bytes in, words out. */
export async function transcribe(wav, warmup = false) {
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
  form.append('response_format', 'json')
  form.append('language', 'tr')
  form.append('temperature', '0')
  const res = await fetch(`http://127.0.0.1:${port}/inference`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(warmup ? 120_000 : 30_000),
  })
  if (!res.ok) throw new Error(`whisper ${res.status}`)
  const data = await res.json()
  if (data.error) throw new Error(String(data.error))
  return clean(String(data.text ?? ''))
}
