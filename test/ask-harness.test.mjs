import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { formatFrame, parseArgs, runSession } from '../scripts/ask.mjs'

function startMockBridge(onConnection) {
  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', onConnection)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        url: `ws://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            wss.close(() => server.close(() => done()))
          }),
      })
    })
  })
}

test('parseArgs parses flags and positional prompt', () => {
  const opts = parseArgs([
    '--url',
    'ws://127.0.0.1:9999',
    '--timeout',
    '5000',
    '--followup',
    'Next question',
    '--interrupt-after',
    '300',
    '--json',
    'Hello',
    'JARVIS',
  ])
  assert.equal(opts.url, 'ws://127.0.0.1:9999')
  assert.equal(opts.timeoutMs, 5000)
  assert.equal(opts.followup, 'Next question')
  assert.equal(opts.interruptAfterMs, 300)
  assert.equal(opts.json, true)
  assert.equal(opts.prompt, 'Hello JARVIS')
})

test('runSession sends ask, streams frames, replies to capture, and handles followup', async () => {
  const received = []
  let seenOrigin = ''
  const mock = await startMockBridge((ws, req) => {
    seenOrigin = req.headers.origin ?? ''
    ws.send(JSON.stringify({ type: 'ready', servers: ['exa'] }))
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      received.push(msg)
      if (msg.type === 'ask' && msg.id === 'a1') {
        ws.send(JSON.stringify({ type: 'tool', name: 'WebSearch', ask: 'a1' }))
        ws.send(JSON.stringify({ type: 'capture', id: 'q1', mode: 'look', reason: 'test' }))
        ws.send(JSON.stringify({ type: 'text', delta: 'Six degrees ', ask: 'a1' }))
        ws.send(JSON.stringify({ type: 'text', delta: 'in Dublin.', ask: 'a1' }))
        ws.send(JSON.stringify({ type: 'done', text: 'Six degrees in Dublin.', ask: 'a1' }))
      } else if (msg.type === 'ask' && msg.id === 'a2') {
        // Stray frame from old turn must be ignored for a2's final text
        ws.send(JSON.stringify({ type: 'text', delta: 'STALE ', ask: 'a1' }))
        ws.send(JSON.stringify({ type: 'text', delta: 'Clear tonight.', ask: 'a2' }))
        ws.send(JSON.stringify({ type: 'done', text: 'Clear tonight.', ask: 'a2' }))
      }
    })
  })

  try {
    const seen = []
    const { turns } = await runSession({
      prompt: 'Weather?',
      followup: 'Tonight?',
      url: mock.url,
      timeoutMs: 3000,
      onFrame: (f) => seen.push(formatFrame(f)),
    })

    assert.equal(seenOrigin, 'http://localhost:5173')
    assert.equal(turns.length, 2)
    assert.equal(turns[0].text, 'Six degrees in Dublin.')
    assert.deepEqual(turns[0].tools, ['WebSearch'])
    assert.equal(turns[1].text, 'Clear tonight.')
    assert.ok(received.some((m) => m.type === 'reply' && m.id === 'q1' && m.error))
    assert.ok(seen.some((line) => line.includes('[ready]')))
    assert.ok(seen.some((line) => line.includes('[tool a1]')))
  } finally {
    await mock.close()
  }
})

test('runSession supports interrupt-after and followup without hanging', async () => {
  const received = []
  const mock = await startMockBridge((ws) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      received.push(msg)
      if (msg.type === 'ask' && msg.id === 'a1') {
        ws.send(JSON.stringify({ type: 'text', delta: 'Starting...', ask: 'a1' }))
      } else if (msg.type === 'ask' && msg.id === 'a2') {
        ws.send(JSON.stringify({ type: 'done', text: 'BRAVO', ask: 'a2' }))
      }
    })
  })

  try {
    const { turns } = await runSession({
      prompt: 'Count to fifty',
      interruptAfterMs: 60,
      followup: 'Say BRAVO',
      url: mock.url,
      timeoutMs: 3000,
    })
    assert.equal(turns[0].interrupted, true)
    assert.equal(turns[0].text, 'Starting...')
    assert.equal(turns[1].text, 'BRAVO')
    assert.ok(received.some((m) => m.type === 'interrupt'))
  } finally {
    await mock.close()
  }
})
