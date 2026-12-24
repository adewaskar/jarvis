import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createServer } from 'node:http'
import WebSocket, { WebSocketServer } from 'ws'

let bridgePort = 0

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../config' && context.parentURL?.endsWith('src/lib/bridge.ts')) {
      return { url: 'jarvis-test://bridge-config', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === 'jarvis-test://bridge-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const BRIDGE_WS_URL = 'ws://127.0.0.1:' + globalThis.__jarvisTestBridgePort; export const USER_NAME = 'Vijay';`,
      }
    }
    return next(url, context)
  },
})

function startMock(port = 0) {
  return new Promise((resolve) => {
    const srv = createServer()
    const wss = new WebSocketServer({ server: srv })
    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'ready', servers: ['exa'] }))
    })
    srv.listen(port, '127.0.0.1', () => {
      const p = srv.address().port
      resolve({
        port: p,
        close: () =>
          new Promise((done) => {
            for (const c of wss.clients) c.terminate()
            wss.close(() => srv.close(() => done()))
          }),
      })
    })
  })
}

test('bridge client keeps retrying backoff after first failed reconnect and reconnects when bridge returns', async () => {
  const prevWindow = globalThis.window
  const prevLocation = globalThis.location
  const prevWS = globalThis.WebSocket

  globalThis.window = globalThis
  globalThis.location = { port: '5173' }
  globalThis.WebSocket = WebSocket

  const m1 = await startMock(0)
  bridgePort = m1.port
  globalThis.__jarvisTestBridgePort = bridgePort

  let bridge = null
  let m2 = null
  try {
    bridge = await import('../src/lib/bridge.ts')
    const states = []
    bridge.watchConnection((s) => states.push(s))

    await bridge.warmBridge()
    assert.equal(bridge.isConnected(), true)
    assert.deepEqual(states, ['open'])

    // Keep the bridge down past the first 500ms retry so retry #2 (1000ms) is required.
    await m1.close()
    await new Promise((r) => setTimeout(r, 900))
    assert.equal(bridge.isConnected(), false)

    m2 = await startMock(bridgePort)
    const deadline = Date.now() + 4000
    while (Date.now() < deadline && !bridge.isConnected()) {
      await new Promise((r) => setTimeout(r, 100))
    }

    assert.equal(bridge.isConnected(), true, `expected reconnect; states=${JSON.stringify(states)}`)
    assert.deepEqual(states, ['open', 'lost', 'reconnected'])
  } finally {
    bridge?.disconnect()
    await m2?.close()
    delete globalThis.__jarvisTestBridgePort
    globalThis.window = prevWindow
    globalThis.location = prevLocation
    globalThis.WebSocket = prevWS
  }
})
