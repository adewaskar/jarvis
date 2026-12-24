import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createPendingRequests } from '../bridge/pending.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))

test('occupied port prints plain [jarvis] message with no unhandled error stack trace', async () => {
  const blocker = createServer()
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  const { port } = blocker.address()

  try {
    const child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, JARVIS_BRIDGE_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    child.stdout.on('data', (d) => (log += d))
    child.stderr.on('data', (d) => (log += d))
    const code = await new Promise((resolve) => child.on('exit', resolve))

    assert.equal(code, 1)
    assert.match(log, /\[jarvis\] port \d+ on 127\.0\.0\.1 is already in use/)
    assert.doesNotMatch(log, /Unhandled 'error' event/)
  } finally {
    blocker.close()
  }
})

test('pending capture requests reject and clear timers immediately on disconnect', async () => {
  const sent = []
  let open = true
  const pending = createPendingRequests(
    (msg) => sent.push(msg),
    () => open,
  )

  const p = pending.ask('capture', { mode: 'watch' }, 45_000)
  assert.equal(pending.size(), 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].type, 'capture')

  const t0 = Date.now()
  open = false
  pending.abortAll('the interface disconnected')
  await assert.rejects(p, /disconnected/)
  assert.equal(pending.size(), 0)
  assert.ok(Date.now() - t0 < 500, 'should reject immediately rather than wait for 45s timeout')
})

test('pending capture requests resolve cleanly when reply arrives', async () => {
  const sent = []
  const pending = createPendingRequests(
    (msg) => sent.push(msg),
    () => true,
  )

  const p = pending.ask('capture', { mode: 'look' }, 5_000)
  assert.equal(pending.resolve(sent[0].id, { type: 'reply', id: sent[0].id, data: 'abc' }), true)
  const reply = await p
  assert.equal(reply.data, 'abc')
  assert.equal(pending.size(), 0)
})
