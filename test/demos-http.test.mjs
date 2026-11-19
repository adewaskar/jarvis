import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEMO_CSP, demoServerFor } from '../bridge/demos-http.mjs'

const project = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-http-'))
  mkdirSync(join(dir, 'demos', 'kopi-1'), { recursive: true })
  writeFileSync(join(dir, 'demos', 'kopi-1', 'index.html'), '<h1>Kopi</h1>')
  writeFileSync(join(dir, 'demos', 'kopi-1', 'evil.js'), 'alert(1)')
  writeFileSync(join(dir, 'demos', 'kopi-1', 'x.svg'), '<svg onload="alert(1)"/>')
  writeFileSync(join(dir, 'secret.txt'), 'nope')
  writeFileSync(join(dir, 'CLAUDE.md'), 'rules')
  return dir
}

test('a demo page is served with a no-script policy', async () => {
  const serve = demoServerFor(project())
  const r = await serve('/demo/kopi-1/index.html')
  assert.equal(r.status, 200)
  assert.equal(String(r.body), '<h1>Kopi</h1>')
  assert.equal(r.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(r.headers['content-security-policy'], DEMO_CSP)
  assert.doesNotMatch(DEMO_CSP, /script-src/)
  assert.match(DEMO_CSP, /default-src 'none'/)
})

test('a folder redirects to its slash, and a slash serves index.html', async () => {
  const serve = demoServerFor(project())
  const r = await serve('/demo/kopi-1')
  assert.equal(r.status, 301)
  assert.equal(r.headers.location, '/demo/kopi-1/')
  assert.equal((await serve('/demo/kopi-1/')).status, 200)
})

test('nothing outside demos/ and no script-carrying files are served', async () => {
  const serve = demoServerFor(project())
  for (const path of [
    '/demo/../secret.txt',
    '/demo/%2e%2e/secret.txt',
    '/demo/kopi-1/../../CLAUDE.md',
    '/demo/..%5cCLAUDE.md',
    '/demo/',
    '/demo/missing/index.html',
  ]) {
    assert.notEqual((await serve(path)).status, 200, path)
  }
  assert.equal((await serve('/demo/kopi-1/evil.js')).status, 415)
  assert.equal((await serve('/demo/kopi-1/x.svg')).status, 415)
})

test('a project with no demos folder yet answers 404, not a crash', async () => {
  const serve = demoServerFor(mkdtempSync(join(tmpdir(), 'lead-empty-')))
  assert.equal((await serve('/demo/a/index.html')).status, 404)
})
