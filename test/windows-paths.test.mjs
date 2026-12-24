import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bridgeFileUrl,
  localDiskPath,
  PANEL_ALLOWED_URI_REGEXP,
} from '../src/lib/mediaPath.ts'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))
const BASE = 'http://localhost:8787'

test('localDiskPath accepts Windows and POSIX disk paths and file:// URLs', () => {
  assert.equal(localDiskPath('C:\\Users\\vijay\\shot.png'), 'C:\\Users\\vijay\\shot.png')
  assert.equal(localDiskPath('C:/Users/vijay/shot.png'), 'C:/Users/vijay/shot.png')
  assert.equal(localDiskPath('file:///C:/Users/vijay/shot.png'), 'C:/Users/vijay/shot.png')
  assert.equal(localDiskPath('file://C:/Users/vijay/shot.png'), 'C:/Users/vijay/shot.png')
  assert.equal(
    localDiskPath('file:///C:/Users/vijay/My%20Shots/a.png'),
    'C:/Users/vijay/My Shots/a.png',
  )
  assert.equal(localDiskPath('/C:/Users/vijay/shot.png'), 'C:/Users/vijay/shot.png')
  assert.equal(localDiskPath('/Users/vijay/shot.png'), '/Users/vijay/shot.png')
  assert.equal(localDiskPath('file:///tmp/shot.png'), '/tmp/shot.png')
})

test('localDiskPath leaves app-relative, web, data, and unsafe URIs alone', () => {
  assert.equal(localDiskPath('/vite.svg'), null)
  assert.equal(localDiskPath('/audio/ambient.mp3'), null)
  assert.equal(localDiskPath('https://example.com/a.png'), null)
  assert.equal(localDiskPath('data:image/png;base64,abc'), null)
  assert.equal(localDiskPath('javascript:alert(1)'), null)
  assert.equal(localDiskPath(''), null)
})

test('bridgeFileUrl rewrites Windows paths to /file?path=... and PANEL_ALLOWED_URI_REGEXP permits them', () => {
  assert.equal(
    bridgeFileUrl('C:\\Users\\vijay\\shot.png', BASE),
    `${BASE}/file?path=${encodeURIComponent('C:\\Users\\vijay\\shot.png')}`,
  )
  assert.equal(
    bridgeFileUrl('file:///C:/Users/vijay/shot.png', BASE),
    `${BASE}/file?path=${encodeURIComponent('C:/Users/vijay/shot.png')}`,
  )
  assert.equal(PANEL_ALLOWED_URI_REGEXP.test('C:\\Users\\vijay\\shot.png'), true)
  assert.equal(PANEL_ALLOWED_URI_REGEXP.test('C:/Users/vijay/shot.png'), true)
  assert.equal(PANEL_ALLOWED_URI_REGEXP.test('file:///C:/Users/vijay/shot.png'), true)
  assert.equal(PANEL_ALLOWED_URI_REGEXP.test('javascript:alert(1)'), false)
  assert.equal(PANEL_ALLOWED_URI_REGEXP.test('vbscript:msgbox(1)'), false)
})

let bridge
let tempDir

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'jarvis-file-test-'))
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, JARVIS_BRIDGE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      log += d
      const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
      if (m) resolve(Number(m[1]))
    })
    child.stderr.on('data', (d) => (log += d))
    child.on('exit', (code) => reject(new Error(`bridge exited ${code}: ${log}`)))
    setTimeout(() => reject(new Error(`bridge timeout: ${log}`)), 15_000)
  })
  bridge = { child, port }
})

after(() => {
  bridge?.child.kill()
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

test('bridge /file serves Windows image paths inside allowed roots and blocks non-images', async () => {
  const png = join(tempDir, 'ok.png')
  const svg = join(tempDir, 'nope.svg')
  writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(svg, '<svg/>')

  const variants = [png, png.replace(/\\/g, '/')]
  if (process.platform === 'win32') variants.push('/' + png.replace(/\\/g, '/'))

  for (const p of variants) {
    const res = await fetch(`http://127.0.0.1:${bridge.port}/file?path=${encodeURIComponent(p)}`)
    assert.equal(res.status, 200, `expected 200 for ${p}`)
    assert.equal(res.headers.get('content-type'), 'image/png')
  }

  const badSvg = await fetch(`http://127.0.0.1:${bridge.port}/file?path=${encodeURIComponent(svg)}`)
  assert.equal(badSvg.status, 400)
})
