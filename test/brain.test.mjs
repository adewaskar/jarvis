import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROFILE, brainDir, brainPrompt, ensureBrain } from '../bridge/brain.mjs'

const dir = mkdtempSync(join(tmpdir(), 'jarvis-brain-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('JARVIS_BRAIN decides where the brain lives', () => {
  assert.equal(brainDir({ JARVIS_BRAIN: dir }), dir)
})

test('ensureBrain seeds a profile but never overwrites one', () => {
  ensureBrain(dir)
  assert.match(readFileSync(join(dir, PROFILE), 'utf8'), /^# Profile/)
  writeFileSync(join(dir, PROFILE), '# Profile\n\n- Likes green.\n')
  ensureBrain(dir)
  assert.match(readFileSync(join(dir, PROFILE), 'utf8'), /Likes green/)
})

test('the prompt carries the current profile and matches the write mode', () => {
  writeFileSync(join(dir, PROFILE), '# Profile\n\n- Works in Leeds.\n')
  const rw = brainPrompt(dir, { allowWrites: true })
  assert.match(rw, /Works in Leeds/)
  assert.match(rw, /Save what is worth keeping/)
  const ro = brainPrompt(dir, { allowWrites: false })
  assert.match(ro, /read-only/)
  assert.doesNotMatch(ro, /Save what is worth keeping/)
})

test('an oversized profile is cut rather than dropped', () => {
  writeFileSync(join(dir, PROFILE), '# Profile\n\n' + 'x'.repeat(20000))
  const p = brainPrompt(dir)
  assert.match(p, /\[profile truncated\]/)
  assert.ok(p.length < 12000)
})

test('an unusable memory folder is reported, not thrown', () => {
  const base = mkdtempSync(join(tmpdir(), 'jarvis-brain-'))
  // A file where the folder should be: mkdir fails the way a locked or
  // offline Documents folder does, and the bridge must still start.
  const blocker = join(base, 'not-a-folder')
  writeFileSync(blocker, '')
  const dir = join(blocker, 'Jarvis Brain')
  const state = ensureBrain(dir)
  assert.equal(state.writable, false)
  assert.equal(state.readable, false)
  assert.ok(state.error)
  const prompt = brainPrompt(dir, { allowWrites: true, available: state.readable })
  assert.match(prompt, /could not be opened/)
  assert.doesNotMatch(prompt, /Save what is worth keeping/)
  rmSync(base, { recursive: true, force: true })
})
