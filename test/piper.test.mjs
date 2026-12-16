import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { piperConfig } from '../bridge/piper.mjs'

const dir = mkdtempSync(join(tmpdir(), 'jarvis-piper-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const python = join(dir, 'python.exe')
const voices = join(dir, 'voices')
mkdirSync(voices)
const addVoice = (name, withConfig = true) => {
  writeFileSync(join(voices, `${name}.onnx`), '')
  if (withConfig) writeFileSync(join(voices, `${name}.onnx.json`), '{}')
}

test('not usable without its Python environment or a voice', () => {
  assert.equal(piperConfig({ JARVIS_PIPER_DIR: dir, JARVIS_PIPER_PYTHON: python }).usable, false)
  writeFileSync(python, '')
  assert.equal(piperConfig({ JARVIS_PIPER_DIR: dir, JARVIS_PIPER_PYTHON: python }).usable, false)
})

test('a voice counts only with its .onnx.json beside it', () => {
  addVoice('nl_BE-nathalie-medium', false)
  assert.deepEqual(piperConfig({ JARVIS_PIPER_DIR: dir, JARVIS_PIPER_PYTHON: python }).voices, {})
  addVoice('nl_BE-nathalie-medium')
  const cfg = piperConfig({ JARVIS_PIPER_DIR: dir, JARVIS_PIPER_PYTHON: python })
  assert.equal(cfg.usable, true)
  assert.deepEqual(Object.keys(cfg.voices), ['nl'])
})

test('each language takes the voice it is configured with', () => {
  addVoice('en_US-amy-medium')
  const cfg = piperConfig({
    JARVIS_PIPER_DIR: dir,
    JARVIS_PIPER_PYTHON: python,
    JARVIS_PIPER_VOICE_EN: 'en_US-amy-medium',
  })
  assert.match(cfg.voices.en, /en_US-amy-medium\.onnx$/)
  assert.match(cfg.voices.nl, /nl_BE-nathalie-medium\.onnx$/)
})

test('JARVIS_TTS=elevenlabs or browser turns it off', () => {
  for (const choice of ['elevenlabs', 'browser']) {
    const env = { JARVIS_PIPER_DIR: dir, JARVIS_PIPER_PYTHON: python, JARVIS_TTS: choice }
    assert.equal(piperConfig(env).usable, false)
  }
})
