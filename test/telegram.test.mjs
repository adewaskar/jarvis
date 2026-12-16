import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { chunks, dailyLimit, isQuiet, startTelegram, telegramConfig } from '../bridge/telegram.mjs'

const quiet = (h) => new Date(2026, 0, 1, h)

test('quiet hours run past midnight', () => {
  const q = { from: 22, to: 8 }
  assert.equal(isQuiet(q, quiet(23)), true)
  assert.equal(isQuiet(q, quiet(3)), true)
  assert.equal(isQuiet(q, quiet(8)), false)
  assert.equal(isQuiet(q, quiet(14)), false)
  assert.equal(isQuiet({ from: 13, to: 14 }, quiet(13)), true)
})

test('long answers are cut into messages Telegram accepts', () => {
  const parts = chunks('a'.repeat(9000))
  assert.equal(parts.length, 3)
  assert.ok(parts.every((p) => p.length <= 4000))
  assert.deepEqual(chunks('kort'), ['kort'])
})

test('the daily limit resets with the date', () => {
  let day = new Date(2026, 0, 1)
  const limit = dailyLimit(2, () => day)
  assert.equal(limit.take(), true)
  assert.equal(limit.take(), true)
  assert.equal(limit.take(), false)
  day = new Date(2026, 0, 2)
  assert.equal(limit.take(), true)
})

test('off without a token', () => {
  assert.equal(telegramConfig({}).enabled, false)
  assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: 'x', JARVIS_TELEGRAM: '0' }).enabled, false)
})

/**
 * A fake Telegram and a fake bridge: pairing, a stranger, a question, and an
 * unprompted message, end to end without the network.
 */
test('pairs one chat, ignores others, answers and notifies', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-tg-'))
  const inbox = [] // updates waiting for getUpdates
  const sent = [] // what the bot sent
  let updateId = 0
  const tg = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const data = JSON.parse(body || '{}')
    const method = req.url.split('/').pop()
    const reply = (result) => res.end(JSON.stringify({ ok: true, result }))
    if (method === 'getUpdates') {
      const batch = inbox.splice(0).filter((u) => u.update_id >= (data.offset ?? 0))
      if (batch.length) return reply(batch)
      return setTimeout(() => reply(inbox.splice(0)), 50)
    }
    if (method === 'sendMessage') sent.push(data)
    reply(true)
  })
  await new Promise((r) => tg.listen(0, '127.0.0.1', r))

  const asked = []
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((r) => wss.once('listening', r))
  wss.on('connection', (ws, req) => {
    assert.equal(req.headers['x-test'], 'secret')
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      asked.push(m.text)
      ws.send(JSON.stringify({ type: 'text', delta: 'Veertien ', ask: m.id }))
      ws.send(JSON.stringify({ type: 'done', text: 'Veertien graden.', ask: m.id }))
    })
  })

  const logs = []
  const log = { log: (l) => logs.push(l), warn: (l) => logs.push(l) }
  const cfg = {
    ...telegramConfig({
      TELEGRAM_BOT_TOKEN: '1:test',
      JARVIS_TELEGRAM_STATE: join(dir, 'telegram.json'),
      JARVIS_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}`,
      JARVIS_TELEGRAM_MAX_PER_DAY: '1',
      JARVIS_TELEGRAM_QUIET: '0-0',
    }),
  }
  const bot = startTelegram(
    cfg,
    { url: `ws://127.0.0.1:${wss.address().port}/`, header: 'x-test', token: 'secret' },
    log,
  )
  t.after(() => {
    bot.stop()
    wss.close()
    tg.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const code = logs.join('\n').match(/\/start (\d{6})/)?.[1]
  assert.ok(code, 'a pairing code is printed')
  const until = async (ok) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 30))
    assert.ok(ok())
  }
  const say = (chat, text) => inbox.push({ update_id: ++updateId, message: { chat: { id: chat }, text } })

  say(111, '/start 000000') // wrong code
  say(222, `/start ${code}`)
  await until(() => bot.paired())
  assert.equal(JSON.parse(readFileSync(join(dir, 'telegram.json'), 'utf8')).chatId, '222')
  assert.ok(sent.every((m) => String(m.chat_id) === '222'), 'nothing went to the stranger')

  say(111, 'hoe warm is het?') // stranger, after pairing
  say(222, 'hoe warm is het?')
  await until(() => sent.some((m) => m.text === 'Veertien graden.'))
  assert.deepEqual(asked, ['[Telegram] hoe warm is het?'])

  assert.match(await bot.notify('De taak is klaar.'), /^Sent/)
  assert.match(await bot.notify('Nog een.'), /daily limit/)
  assert.ok(sent.some((m) => m.text === 'De taak is klaar.' && m.chat_id === '222'))
  assert.ok(sent.every((m) => String(m.chat_id) === '222'))
})

test('the daily limit reserves every chunk of a long message, or none', () => {
  const limit = dailyLimit(3, () => new Date(2027, 0, 1))
  assert.equal(limit.take(2), true)
  assert.equal(limit.take(2), false)
  assert.equal(limit.left(), 1)
  assert.equal(limit.take(1), true)
})
