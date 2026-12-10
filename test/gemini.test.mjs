import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'necmi-gemini-'))
process.env.NECMI_DIR = dir
delete process.env.GEMINI_API_KEY
const g = await import('../bridge/gemini.mjs')
const { necmiState, save } = await import('../bridge/necmi.mjs')

const reply = (status, body) => ({ ok: status < 400, status, text: async () => body })
const good = (text) => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'düşünce', thought: true }, { text }] } }] })

test('naming Gemini routes to it and is stripped from the question', () => {
  for (const [said, text] of [
    ["Gemini'ye sor: merhaba", 'merhaba'],
    ['Gemini’ye sor merhaba', 'merhaba'],
    ["Necmi, Gemini'ye sor merhaba", 'merhaba'],
    ['gemini ye sor merhaba', 'merhaba'],
    ["en yüksek dağ hangisi gemini'ye sor", 'en yüksek dağ hangisi'],
  ]) {
    assert.deepEqual(g.route(said, 'claude'), { gemini: true, text }, said)
  }
  for (const said of ['merhaba', 'Gemini nedir', "Gemini'ye soru sorulur mu"]) assert.equal(g.route(said, 'claude').gemini, false, said)
})

test('Gemini mode keeps commands, consent and system notes with Claude', () => {
  assert.equal(g.route('en yüksek dağ hangisi', 'gemini').gemini, true)
  for (const said of ['evet', 'Evet, gönder', 'hayır', 'bunu hatırla: x', 'Ayşe’ye mesaj yaz', 'not defterini aç', '(Sistem notu: x)']) {
    assert.equal(g.route(said, 'gemini').gemini, false, said)
  }
  assert.deepEqual(g.route("Claude'a sor merhaba", 'gemini'), { gemini: false, text: 'merhaba' })
})

test('no key is said plainly and nothing is sent', async () => {
  await assert.rejects(g.askGemini('x', [], { fetchFn: () => assert.fail('sent') }), { message: g.NO_KEY })
  assert.equal(necmiState().gemini.hasKey, false)
})

test('only the words, the history and the persona are sent, nothing else', async () => {
  save('memory', [{ id: '1', text: 'GİZLİ KAYIT' }])
  let sent
  const text = await g.askGemini('soru', [{ role: 'user', content: 'önceki' }], {
    key: 'k',
    fetchFn: async (_u, o) => ((sent = o.body), reply(200, good('yanıt'))),
  })
  assert.equal(text, 'yanıt')
  const b = JSON.parse(sent)
  assert.equal(b.tools, undefined)
  assert.equal(b.contents.length, 2)
  assert.ok(!sent.includes('GİZLİ'))
})

test('unknown model falls back once; failures become sentences', async () => {
  const models = []
  await g.askGemini('x', [], {
    key: 'k',
    fetchFn: async (u) => {
      models.push(/models\/(.*):/.exec(u)[1])
      return models.length === 1 ? reply(404, 'model not found') : reply(200, good('tamam'))
    },
  })
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite'])
  const fails = (status, body, re) => assert.rejects(g.askGemini('x', [], { key: 'k', fetchFn: async () => reply(status, body) }), re)
  await fails(400, 'API key not valid', /anahtarı geçersiz/)
  await fails(429, '', /kotası/)
  await fails(500, '', /yanıt vermedi/)
})

test('a saved key is encrypted on disk and never shown', { skip: process.platform !== 'win32' }, async () => {
  const key = 'test-key-not-real-000000000000'
  await new Promise((r) => g.handleGeminiFrame({ type: 'gemini_key', key }, () => {}, r))
  assert.ok(!readFileSync(join(dir, 'necmi-secrets.json'), 'utf8').includes(key))
  assert.equal(necmiState().gemini.hasKey, true)
  assert.ok(!JSON.stringify(necmiState()).includes(key))
  let auth
  await g.askGemini('x', [], { fetchFn: async (_u, o) => ((auth = o.headers['x-goog-api-key']), reply(200, good('y'))) })
  assert.equal(auth, key)
})
