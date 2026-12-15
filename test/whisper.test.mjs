import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NECMI_WHISPER_DIR = mkdtempSync(join(tmpdir(), 'necmi-w-'))
const { clean, startWhisper, whisperReady } = await import('../bridge/whisper.mjs')

test('what Whisper imagines in silence is dropped, real speech is kept', () => {
  for (const t of ['[Müzik]', ' (Alkış) ', 'Altyazı M.K.', 'İzlediğiniz için teşekkür ederim.', '...', '♪♪']) {
    assert.equal(clean(t), '', t)
  }
  assert.equal(clean(' Hey Necmi, saat kaç? '), 'Hey Necmi, saat kaç?')
  assert.equal(clean('Altı yazı tura at'), 'Altı yazı tura at')
})

test('without the program the bridge carries on without it', async () => {
  assert.equal(await startWhisper(), false)
  assert.equal(whisperReady(), false)
})
