import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NECMI_DIR = mkdtempSync(join(tmpdir(), 'necmi-home-'))
const { handleHomeFrame, solve } = await import('../bridge/home.mjs')
const { arrange, pages, swap } = await import('../src/lib/homeLayout.ts')
const { route } = await import('../bridge/gemini.mjs')

test('the calculator reads and writes Turkish numbers', () => {
  assert.equal(solve('1.000.000 × 20%'), '200.000')
  assert.equal(solve('1.234,5 + 0,5'), '1.235')
  assert.equal(solve('1,5 × 2'), '3')
  assert.equal(solve('10 ÷ 4 − 1'), '1,5')
  assert.equal(solve('2.5 + 1'), '3,5')
  assert.throws(() => solve('5 ÷ 0'))
})

test('a saved icon order survives icons coming and going', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f']
  assert.deepEqual(arrange(['f', 'old', 'a', 'a'], ids), ['f', 'a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(arrange({ x: 1 }, ids), ids)
  assert.deepEqual(swap(ids, 'a', 'f'), ['f', 'b', 'c', 'd', 'e', 'a'])
  assert.deepEqual(pages(ids), [['e', 'f']])
})

test('reminders can be added and finished, and bad ones are refused', () => {
  const sent = []
  const go = (msg) => handleHomeFrame(msg, (f) => sent.push(f), { skills: [], agents: {} })
  go({ type: 'home_remind', text: 'fırını kapat', due: '2030-01-02T10:00' })
  const [r] = sent.at(-1).data.reminders
  assert.equal(r.text, 'fırını kapat')
  go({ type: 'home_remind', text: 'x y', due: 'yarın' })
  assert.equal(sent.at(-1).kind, 'error')
  go({ type: 'home_done', id: r.id })
  assert.deepEqual(sent.at(-1).data.reminders, [])
  assert.equal(go({ type: 'ask', text: 'x' }), false)
})

test('work the icons send to skills and agents never goes to Gemini', () => {
  for (const t of ['hakedis-ihale-turkiye becerisini kullanarak hesap yap', 'arastirma ajanına şunu yaptır: x', 'Hakediş hesabı yap', 'ihale süresi nedir']) {
    assert.equal(route(t, 'gemini').gemini, false, t)
  }
})
