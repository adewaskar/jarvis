/**
 * CLI test harness for the JARVIS local bridge.
 *
 * Connects to the bridge WebSocket the same way src/lib/bridge.ts does, sends
 * one turn (plus an optional follow-up or interrupt), prints every incoming
 * frame, and prints the final answer text.
 *
 * Usage (PowerShell):
 *   node scripts/ask.mjs "What time is it?"
 *   node scripts/ask.mjs --followup "And in Tokyo?" "What time is it in Dublin?"
 *   node scripts/ask.mjs --interrupt-after 1500 --followup "Say BRAVO." "Count to fifty."
 *   node scripts/ask.mjs --url ws://127.0.0.1:8787 --timeout 60000 "Hello"
 */

import process from 'node:process'
import { resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const DEFAULT_PORT = process.env.JARVIS_BRIDGE_PORT || '8787'
const DEFAULT_URL = process.env.VITE_BRIDGE_URL || `ws://127.0.0.1:${DEFAULT_PORT}`
const DEFAULT_ORIGIN = 'http://localhost:5173'
const DEFAULT_TIMEOUT_MS = 120_000
const CONNECT_TIMEOUT_MS = 6_000

export function parseArgs(argv) {
  let url = DEFAULT_URL
  let origin = DEFAULT_ORIGIN
  let timeoutMs = DEFAULT_TIMEOUT_MS
  let followup = ''
  let interruptAfterMs = 0
  let json = false
  const words = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--url' && argv[i + 1]) {
      url = argv[++i]
    } else if (arg === '--origin' && argv[i + 1]) {
      origin = argv[++i]
    } else if (arg === '--timeout' && argv[i + 1]) {
      timeoutMs = Number(argv[++i])
    } else if (arg === '--followup' && argv[i + 1]) {
      followup = argv[++i]
    } else if (arg === '--interrupt-after' && argv[i + 1]) {
      interruptAfterMs = Number(argv[++i])
    } else if (arg === '--json') {
      json = true
    } else if (arg === '--help' || arg === '-h') {
      return { help: true }
    } else {
      words.push(arg)
    }
  }

  return {
    help: false,
    url,
    origin,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
    followup: followup.trim(),
    interruptAfterMs:
      Number.isFinite(interruptAfterMs) && interruptAfterMs > 0 ? interruptAfterMs : 0,
    json,
    prompt: words.join(' ').trim(),
  }
}

export function formatFrame(msg, rawJson = false) {
  if (rawJson) return JSON.stringify(msg)
  const tag = msg.ask ? `[${msg.type} ${msg.ask}]` : `[${msg.type ?? 'unknown'}]`
  switch (msg.type) {
    case 'ready': {
      const names = (msg.servers ?? [])
        .map((s) => (typeof s === 'string' ? s : (s?.name ?? '')))
        .filter(Boolean)
      return `${tag} servers=${names.join(', ') || 'none'}`
    }
    case 'text':
      return `${tag} ${JSON.stringify(msg.delta ?? '')}`
    case 'tool':
      return `${tag} ${msg.name ?? ''}`
    case 'panel':
      return `${tag} title=${JSON.stringify(msg.panel?.title ?? '')}`
    case 'blade':
      return `${tag} kind=${msg.blade?.kind ?? ''} title=${JSON.stringify(msg.blade?.title ?? '')}`
    case 'ui':
      return `${tag} op=${msg.op ?? ''} args=${JSON.stringify(msg.args ?? {})}`
    case 'capture':
      return `${tag} id=${msg.id ?? ''} mode=${msg.mode ?? 'look'} reason=${JSON.stringify(msg.reason ?? '')}`
    case 'done':
      return `${tag} costUsd=${msg.costUsd ?? 'n/a'} text=${JSON.stringify(msg.text ?? '')}`
    case 'error':
      return `${tag} ${msg.message ?? 'unknown error'}`
    default:
      return `${tag} ${JSON.stringify(msg)}`
  }
}

function openSocket(url, origin, onMessage) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } })
    let settled = false
    const settle = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(ws)
    }
    const timer = setTimeout(() => {
      ws.terminate()
      settle(new Error(`Bridge at ${url} did not respond within ${CONNECT_TIMEOUT_MS}ms`))
    }, CONNECT_TIMEOUT_MS)

    // Attach before 'open' so the immediate `ready` frame sent on connection
    // is never missed between open and the caller's await resuming.
    ws.on('message', onMessage)
    ws.once('open', () => settle(null))
    ws.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    ws.once('close', (code, reason) => {
      settle(
        new Error(
          `Bridge closed before open (code ${code}${reason?.length ? `: ${reason.toString()}` : ''})`,
        ),
      )
    })
  })
}

/**
 * Run one turn (or two when `followup` is supplied) against a live bridge.
 */
export async function runSession({
  prompt,
  url = DEFAULT_URL,
  origin = DEFAULT_ORIGIN,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  followup = '',
  interruptAfterMs = 0,
  onFrame = () => {},
}) {
  const frames = []
  let askSeq = 0
  let activeTurn = null
  let ws = null

  const onSocketMessage = (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }
    frames.push(msg)
    onFrame(msg)
    if (msg.type === 'capture' && msg.id && ws?.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'reply',
          id: msg.id,
          error: 'The CLI test harness has no camera.',
        }),
      )
    }
    activeTurn?.(msg)
  }

  ws = await openSocket(url, origin, onSocketMessage)

  const runTurn = (text, interruptMs = 0) =>
    new Promise((resolve, reject) => {
      const id = `a${++askSeq}`
      let streamed = ''
      const tools = []
      let settled = false
      let idleTimer = null
      let interruptTimer = null

      const cleanup = () => {
        settled = true
        activeTurn = null
        if (idleTimer) clearTimeout(idleTimer)
        if (interruptTimer) clearTimeout(interruptTimer)
        ws.off('close', onClose)
        ws.off('error', onError)
      }

      const arm = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          if (settled) return
          cleanup()
          reject(new Error(`Idle timeout after ${timeoutMs}ms waiting on turn ${id}`))
        }, timeoutMs)
      }

      activeTurn = (msg) => {
        arm()
        if (msg.ask && msg.ask !== id) return

        if (msg.type === 'text') {
          streamed += msg.delta ?? ''
        } else if (msg.type === 'tool' && msg.name) {
          tools.push(msg.name)
        } else if (msg.type === 'done') {
          cleanup()
          resolve({ id, text: (streamed || msg.text || '').trim(), tools, interrupted: false })
        } else if (msg.type === 'error') {
          cleanup()
          reject(new Error(msg.message ?? 'The bridge reported an error.'))
        }
      }

      const onClose = () => {
        if (settled) return
        cleanup()
        reject(new Error('The bridge disconnected mid-answer.'))
      }
      const onError = (err) => {
        if (settled) return
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }

      ws.on('close', onClose)
      ws.on('error', onError)
      arm()

      if (interruptMs > 0) {
        interruptTimer = setTimeout(() => {
          if (settled) return
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'interrupt' }))
          }
          cleanup()
          resolve({ id, text: streamed.trim(), tools, interrupted: true })
        }, interruptMs)
      }

      ws.send(JSON.stringify({ type: 'ask', text, id }))
    })

  try {
    const turns = []
    turns.push(await runTurn(prompt, interruptAfterMs))
    if (followup) {
      turns.push(await runTurn(followup, 0))
    }
    return { turns, frames }
  } finally {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close()
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help || !opts.prompt) {
    console.log(
      'Usage: node scripts/ask.mjs [--url ws://...] [--origin http://...] [--timeout ms] [--followup "..."] [--interrupt-after ms] [--json] "your question"',
    )
    process.exit(opts.help ? 0 : 1)
  }

  try {
    const { turns } = await runSession({
      ...opts,
      onFrame: (msg) => console.log(formatFrame(msg, opts.json)),
    })
    for (const t of turns) {
      const label = t.interrupted ? `FINAL (${t.id}, interrupted)` : `FINAL (${t.id})`
      console.log(`\n--- ${label} ---\n${t.text}`)
    }
  } catch (err) {
    console.error(`[ask] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

const isEntry =
  process.argv[1] && resolvePath(process.argv[1]) === resolvePath(fileURLToPath(import.meta.url))
if (isEntry) {
  void main()
}
