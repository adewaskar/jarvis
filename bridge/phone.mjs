/**
 * Phone access to Necmi over the LAN. OFF unless JARVIS_PHONE=1.
 *
 * A small HTTP(S) server serves public/phone/ to a phone that carries the
 * pairing token, and /ws proxies a whitelisted subset of the bridge protocol
 * to the local bridge. Nothing here widens what the bridge itself exposes:
 * no panels, blades, ui or capture frames reach the phone, and the phone can
 * only send `ask` and `interrupt`.
 *
 * Env: JARVIS_PHONE=1, JARVIS_PHONE_PORT (8788),
 *      JARVIS_PHONE_TLS_CERT / JARVIS_PHONE_TLS_KEY (PEM paths, optional).
 */
import http from 'node:http'
import https from 'node:https'
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'

export const MAX_MESSAGE = 16 * 1024
export const MIN_ASK_INTERVAL_MS = 1000
export const COOKIE = 'jphone'
const CLIENT_TYPES = new Set(['ask', 'interrupt'])
const SERVER_TYPES = new Set(['text', 'tool', 'done', 'error', 'nudge'])
const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'phone')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
}

/** Constant-time compare. Hashing first equalises lengths. */
export function tokenOk(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false
  const a = createHash('sha256').update(provided).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function cookieValue(header, name = COOKIE) {
  if (typeof header !== 'string') return null
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return null
}

/** Phone -> bridge. Returns the string to forward, or null to drop. */
export function filterClientFrame(raw) {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return null
  if (raw.length > MAX_MESSAGE) return null
  let m
  try {
    m = JSON.parse(raw.toString())
  } catch {
    return null
  }
  if (!m || typeof m !== 'object' || !CLIENT_TYPES.has(m.type)) return null
  if (m.type === 'interrupt') return JSON.stringify({ type: 'interrupt' })
  if (typeof m.text !== 'string' || !m.text.trim()) return null
  const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : undefined
  return JSON.stringify({ type: 'ask', text: m.text, id })
}

/** Bridge -> phone. Returns the string to forward, or null to drop. */
export function filterServerFrame(raw) {
  let m
  try {
    m = JSON.parse(raw.toString())
  } catch {
    return null
  }
  if (!m || typeof m !== 'object' || !SERVER_TYPES.has(m.type)) return null
  return JSON.stringify(m)
}

/** allow() is true at most once per minMs. Clock is injectable for tests. */
export function createRateLimiter(minMs = MIN_ASK_INTERVAL_MS, now = Date.now) {
  let last = -Infinity
  return {
    allow() {
      const t = now()
      if (t - last < minMs) return false
      last = t
      return true
    },
  }
}

function loadToken() {
  const file = join(homedir(), '.jarvis', 'phone-token')
  try {
    const t = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(t)) return t
  } catch {}
  const t = randomBytes(32).toString('hex')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, t + '\n', { mode: 0o600 })
  return t
}

function lanIp() {
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === 'IPv4' && !i.internal) return i.address
    }
  }
  return 'localhost'
}

let current = null
export const pairingUrl = () => current

function deny(res) {
  res.writeHead(403, { 'content-type': 'text/plain' })
  res.end('forbidden')
}

export function startPhone({ bridgeUrl = 'ws://127.0.0.1:8787', log = console.log } = {}) {
  if (process.env.JARVIS_PHONE !== '1') return null
  const token = loadToken()
  const port = Number(process.env.JARVIS_PHONE_PORT ?? 8788)
  const certPath = process.env.JARVIS_PHONE_TLS_CERT
  const keyPath = process.env.JARVIS_PHONE_TLS_KEY
  const tls = Boolean(certPath && keyPath)
  const secureFlag = tls ? '; Secure' : ''

  const authed = (req) => tokenOk(cookieValue(req.headers.cookie), token)

  const handler = (req, res) => {
    let url
    try {
      url = new URL(req.url, 'http://x')
    } catch {
      return deny(res)
    }
    const t = url.searchParams.get('t')
    if (t !== null) {
      if (!tokenOk(t, token)) return deny(res)
      res.writeHead(302, {
        'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secureFlag}`,
        location: '/',
        'cache-control': 'no-store',
      })
      return res.end()
    }
    if (!authed(req) || (req.method !== 'GET' && req.method !== 'HEAD')) return deny(res)
    let rel = decodeURIComponent(url.pathname)
    if (rel === '/') rel = '/index.html'
    const file = normalize(join(WEB_ROOT, rel))
    const ext = file.slice(file.lastIndexOf('.'))
    if (!file.startsWith(WEB_ROOT + sep) || !MIME[ext] || !existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      return res.end('not found')
    }
    res.writeHead(200, {
      'content-type': MIME[ext],
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file))
  }

  const server = tls
    ? https.createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, handler)
    : http.createServer(handler)

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE })

  server.on('upgrade', (req, socket, head) => {
    let ok = authed(req) && req.url === '/ws'
    // Same-origin only: Origin host must equal Host.
    try {
      if (ok && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) ok = false
    } catch {
      ok = false
    }
    if (!ok) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return socket.destroy()
    }
    wss.handleUpgrade(req, socket, head, (ws) => proxy(ws))
  })

  function proxy(phone) {
    const limiter = createRateLimiter()
    const up = new WebSocket(bridgeUrl, { headers: { Origin: 'http://localhost:5173' } })
    const queue = []
    up.on('open', () => {
      for (const f of queue.splice(0)) up.send(f)
    })
    up.on('message', (data) => {
      const out = filterServerFrame(data)
      if (out && phone.readyState === WebSocket.OPEN) phone.send(out)
    })
    up.on('close', () => phone.close())
    up.on('error', (e) => {
      log(`[phone] bridge: ${e.message}`)
      phone.close()
    })
    phone.on('message', (data, isBinary) => {
      if (isBinary) return
      const out = filterClientFrame(data)
      if (!out) return
      if (JSON.parse(out).type === 'ask' && !limiter.allow()) {
        phone.send(JSON.stringify({ type: 'error', message: 'Çok hızlı, bir saniye bekle.' }))
        return
      }
      if (up.readyState === WebSocket.OPEN) up.send(out)
      else if (up.readyState === WebSocket.CONNECTING) queue.push(out)
    })
    phone.on('close', () => up.close())
    phone.on('error', () => up.close())
  }

  server.on('error', (e) => log(`[phone] server: ${e.message}`))
  server.listen(port, '0.0.0.0', () => {
    current = `${tls ? 'https' : 'http'}://${lanIp()}:${port}/?t=${token}`
    log(`[phone] pairing URL: ${current}`)
    if (!tls) log('[phone] plain http: phone mic (speech recognition) usually needs HTTPS; typed input works. Set JARVIS_PHONE_TLS_CERT/KEY for https.')
  })
  return { server, close: () => server.close() }
}
