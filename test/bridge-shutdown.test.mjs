import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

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
