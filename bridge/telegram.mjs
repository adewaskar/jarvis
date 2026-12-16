/**
 * JARVIS on Telegram.
 *
 * Two directions, one chat — yours:
 *
 *   - You write to your bot from anywhere and JARVIS answers there, with his
 *     tools and his memory, in a session of his own.
 *   - JARVIS writes to you when something warrants it: a long task done or
 *     failed, something urgent, or (if you switch it on) now and then just
 *     because, through the send_telegram tool.
 *
 * Long polling, not a webhook: the bridge asks Telegram for new messages, so
 * nothing on this machine has to be reachable from the internet. The bot token
 * stays in the environment (TELEGRAM_BOT_TOKEN), never in the repository, and
 * is never logged.
 *
 * Only one chat is ever served. Until there is one, the bridge prints a pairing
 * code; the first chat to send `/start <code>` becomes the owner, and is saved
 * in ~/.jarvis/telegram.json. Every other chat is ignored. JARVIS cannot write
 * to anyone else — the tool takes no recipient.
 */

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import WebSocket from 'ws'
import { randomInt } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { describeTime } from './reminders.mjs'

const API = 'https://api.telegram.org'
/** Telegram's own limit is 4096 characters a message. */
const CHUNK = 4000
/** Longest a question from the phone may take before it is given up. */
const ASK_TIMEOUT_MS = 15 * 60_000

/** Settings, from the environment and the saved pairing. */
export function telegramConfig(env = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN || env.JARVIS_TELEGRAM_TOKEN || ''
  const stateFile = env.JARVIS_TELEGRAM_STATE || join(homedir(), '.jarvis', 'telegram.json')
  let saved = {}
  try {
    saved = JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch {
    /* not paired yet */
  }
  const [quietFrom, quietTo] = (env.JARVIS_TELEGRAM_QUIET || '22-8')
    .split('-')
    .map((n) => Number(n))
  return {
    enabled: Boolean(token) && env.JARVIS_TELEGRAM !== '0',
    token,
    stateFile,
    chatId: env.JARVIS_TELEGRAM_CHAT_ID || saved.chatId || null,
    maxPerDay: Number(env.JARVIS_TELEGRAM_MAX_PER_DAY) || 20,
    checkinHours: Number(env.JARVIS_TELEGRAM_CHECKIN_HOURS) || 0,
    // Only the tests point this elsewhere.
    api: env.JARVIS_TELEGRAM_API || API,
    quiet: { from: quietFrom, to: quietTo },
  }
}

/** Whether `date` falls in the quiet hours, which may run past midnight. */
export function isQuiet(quiet, date = new Date()) {
  const { from, to } = quiet
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false
  const h = date.getHours()
  return from < to ? h >= from && h < to : h >= from || h < to
}

/** Cut a long answer into messages Telegram accepts, at line breaks when it can. */
export function chunks(text, size = CHUNK) {
  const out = []
  let rest = String(text)
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size)
    if (cut < size / 2) cut = size
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  if (rest.trim()) out.push(rest)
  return out
}

/** A fixed-size counter per calendar day: the most JARVIS may send unprompted. */
export function dailyLimit(max, now = () => new Date()) {
  let day = ''
  let used = 0
  return {
    /** Reserve `n` messages at once — all of them or none. */
    take(n = 1) {
      const today = now().toDateString()
      if (today !== day) {
        day = today
        used = 0
      }
      if (used + n > max) return false
      used += n
      return true
    },
    left: () => (now().toDateString() === day ? Math.max(0, max - used) : max),
  }
}

/**
 * Start polling. `bridge` is how to reach this bridge's own WebSocket as a
 * trusted internal client: `{ url, header, token }`.
 */
export function startTelegram(cfg, bridge, log = console) {
  let owner = cfg.chatId ? String(cfg.chatId) : null
  const pairingCode = owner ? null : String(randomInt(100000, 1000000))
  const limit = dailyLimit(cfg.maxPerDay)
  let offset = 0
  let stopped = false
  const warnedChats = new Set()

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  /** One Bot API call. The URL holds the token, so it is never logged. */
  const api = async (method, body, timeoutMs = 15_000) => {
    const res = await fetch(`${cfg.api ?? API}/bot${cfg.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const data = await res.json().catch(() => ({}))
    if (!data.ok) {
      const err = new Error(`telegram ${method}: ${res.status} ${data.description ?? ''}`.trim())
      err.status = res.status
      throw err
    }
    return data.result
  }

  const say = async (chatId, text, { silent = false } = {}) => {
    for (const part of chunks(text)) {
      await api('sendMessage', {
        chat_id: chatId,
        text: part,
        disable_notification: silent,
        link_preview_options: { is_disabled: true },
      })
    }
  }

  const savePairing = (chatId) => {
    try {
      mkdirSync(dirname(cfg.stateFile), { recursive: true })
      writeFileSync(cfg.stateFile, JSON.stringify({ chatId }, null, 2), { mode: 0o600 })
    } catch (err) {
      log.warn(`[jarvis] Telegram: could not save the pairing (${err.message}) — it lasts until restart`)
    }
  }

  /* ---------------------------------------------------------------------- */
  /* A session of his own, over the bridge's socket                          */
  /* ---------------------------------------------------------------------- */

  let socket = null
  let opening = null
  const waiting = new Map()
  let askSeq = 0

  const connect = () => {
    if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(socket)
    if (opening) return opening
    opening = new Promise((resolve, reject) => {
      const ws = new WebSocket(bridge.url, { headers: { [bridge.header]: bridge.token } })
      ws.once('open', () => {
        socket = ws
        resolve(ws)
      })
      ws.once('error', reject)
      ws.on('message', (raw) => {
        let msg
        try {
          msg = JSON.parse(String(raw))
        } catch {
          return
        }
        const turn = msg.ask && waiting.get(msg.ask)
        if (!turn) return
        if (msg.type === 'text') turn.text += msg.delta ?? ''
        else if (msg.type === 'done') turn.finish(msg.text ?? turn.text)
        else if (msg.type === 'error') turn.fail(new Error(msg.message ?? 'the bridge reported an error'))
      })
      ws.on('close', () => {
        if (socket === ws) socket = null
        for (const turn of waiting.values()) turn.fail(new Error('the session closed'))
      })
    }).finally(() => {
      opening = null
    })
    return opening
  }

  /** Ask JARVIS, as the user would, and wait for the whole answer. */
  const ask = async (text) => {
    const ws = await connect()
    const id = `tg-${Date.now()}-${++askSeq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        turn.fail(new Error('no answer within 15 minutes'))
        // The bridge may still be working on it. Retire this session rather
        // than send the next question down the same socket, where the late
        // answer to this one would arrive labelled as the next one's.
        if (socket === ws) socket = null
        ws.close()
      }, ASK_TIMEOUT_MS)
      const done = () => {
        clearTimeout(timer)
        waiting.delete(id)
      }
      const turn = {
        text: '',
        finish: (t) => {
          done()
          resolve(t)
        },
        fail: (e) => {
          done()
          reject(e)
        },
      }
      waiting.set(id, turn)
      ws.send(JSON.stringify({ type: 'ask', id, text }))
    })
  }

  /** Questions are answered one at a time, in order. */
  let queue = Promise.resolve()
  let busy = false
  const enqueue = (job) => {
    queue = queue.then(async () => {
      busy = true
      try {
        await job()
      } finally {
        busy = false
      }
    })
    return queue
  }

  const answer = (chatId, text) =>
    enqueue(async () => {
      // "typing…" for as long as he is working, so a slow tool does not look
      // like silence.
      const typing = () => api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {})
      void typing()
      const ticker = setInterval(typing, 4500)
      try {
        const reply = await ask(`[Telegram] ${text}`)
        await say(chatId, reply?.trim() || '(geen antwoord)')
      } catch (err) {
        await say(chatId, `⚠️ ${err.message}`).catch(() => {})
      } finally {
        clearInterval(ticker)
      }
    })

  /* ---------------------------------------------------------------------- */
  /* Incoming                                                               */
  /* ---------------------------------------------------------------------- */

  const handle = async (message) => {
    if (!message?.chat) return
    const chatId = String(message.chat.id)
    const text = (message.text ?? '').trim()

    if (!owner) {
      if (pairingCode && (text === `/start ${pairingCode}` || text === pairingCode)) {
        owner = chatId
        savePairing(chatId)
        log.log('[jarvis] Telegram: paired with your chat')
        await say(chatId, 'Gekoppeld. Ik ben hier bereikbaar, meneer.')
      } else if (!warnedChats.has(chatId)) {
        warnedChats.add(chatId)
        log.warn('[jarvis] Telegram: a message from an unpaired chat was ignored')
      }
      return
    }
    if (chatId !== owner) {
      if (!warnedChats.has(chatId)) {
        warnedChats.add(chatId)
        log.warn('[jarvis] Telegram: a message from another chat was ignored')
      }
      return
    }

    if (!text) {
      await say(chatId, 'Ik lees voorlopig alleen tekst — spraak, foto’s en bestanden nog niet.')
      return
    }
    if (text === '/start') {
      await say(chatId, 'Ik luister. Stuur gewoon een bericht.')
      return
    }
    if (text === '/nieuw' || text === '/new') {
      socket?.close()
      await say(chatId, 'Nieuw gesprek. Wat ik in mijn geheugen bewaarde, weet ik nog.')
      return
    }
    void answer(chatId, text)
  }

  const poll = async () => {
    let backoff = 2000
    while (!stopped) {
      try {
        const updates = await api(
          'getUpdates',
          { offset, timeout: 50, allowed_updates: ['message'] },
          65_000,
        )
        backoff = 2000
        for (const u of updates) {
          offset = u.update_id + 1
          await handle(u.message).catch((err) =>
            log.warn(`[jarvis] Telegram: could not handle a message (${err.message})`),
          )
        }
      } catch (err) {
        if (stopped) return
        if (err.status === 401 || err.status === 404) {
          log.warn('[jarvis] Telegram: the bot token was refused — check TELEGRAM_BOT_TOKEN. Telegram is off.')
          return
        }
        if (err.status === 409) {
          log.warn('[jarvis] Telegram: another program is reading this bot (a second bridge, or a webhook) — retrying in 30s')
          await sleep(30_000)
          continue
        }
        log.warn(`[jarvis] Telegram: ${err.message} — retrying in ${backoff / 1000}s`)
        await sleep(backoff)
        backoff = Math.min(backoff * 2, 60_000)
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Outgoing: the send_telegram tool, and the optional check-in             */
  /* ---------------------------------------------------------------------- */

  /** Send something to the user unprompted. Rate-limited; returns what happened. */
  const notify = async (text, { urgent = false } = {}) => {
    if (!owner) return 'Telegram is not paired yet; nothing was sent.'
    const body = String(text ?? '').trim()
    if (!body) return 'Nothing to send.'
    const message = urgent ? `🚨 ${body}` : body
    // A long text goes out as several messages, and each one counts.
    const parts = chunks(message).length
    if (!limit.take(parts)) {
      return parts > 1
        ? `Not sent: this is ${parts} messages and only ${limit.left()} of today's ${cfg.maxPerDay} are left.`
        : `Not sent: the daily limit of ${cfg.maxPerDay} messages is reached.`
    }
    // Outside the quiet hours, and always when urgent, it rings; otherwise it
    // arrives silently and waits for the morning.
    const silent = !urgent && isQuiet(cfg.quiet)
    await say(owner, message, { silent })
    log.log(`[jarvis] Telegram: sent a message${urgent ? ' (urgent)' : ''}${silent ? ' (silent, quiet hours)' : ''}`)
    return `Sent${silent ? ' silently (quiet hours)' : ''}. ${limit.left()} left today.`
  }

  /**
   * A reminder the user asked for. Not counted against the daily limit and
   * never silent: being woken by the reminder you set is the point of it.
   */
  const remind = async (text) => {
    if (!owner) throw new Error('Telegram is not paired')
    await say(owner, text)
  }

  const reply = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) })

  /** The tools JARVIS uses. Built per session, like the other in-process servers. */
  const toolServer = (reminders) =>
    createSdkMcpServer({
      name: 'jarvis_telegram',
      version: '1.0.0',
      tools: [
        ...(reminders ? reminderTools(reminders, reply) : []),
        tool(
          'send_telegram',
          "Send a message to the user's phone over Telegram. Only ever reaches the user. Use it when something they would want to know now happens — a long task finished or failed, something urgent, a reminder they asked for — or when asked to message them. Not for ordinary answers. Limited per day.",
          {
            text: z.string().describe('The message, plain text. Short.'),
            urgent: z.boolean().optional().describe('True only when it cannot wait: rings even in quiet hours.'),
          },
          async ({ text, urgent }) => {
            try {
              return { content: [{ type: 'text', text: await notify(text, { urgent }) }] }
            } catch (err) {
              return { content: [{ type: 'text', text: `Not sent: ${err.message}` }], isError: true }
            }
          },
        ),
      ],
    })

  /**
   * Now and then, his own moment to say something — the "when he is bored"
   * message. Off unless JARVIS_TELEGRAM_CHECKIN_HOURS is set; never in the
   * quiet hours; never while he is answering you; skipped when he has nothing
   * worth sending.
   */
  let checkinTimer = null
  const scheduleCheckin = () => {
    if (!cfg.checkinHours || stopped) return
    const base = cfg.checkinHours * 3_600_000
    const delay = base * (0.5 + Math.random())
    checkinTimer = setTimeout(checkin, delay)
  }
  const checkin = () =>
    enqueue(async () => {
      try {
        if (!owner || isQuiet(cfg.quiet)) return
        const reply = (
          await ask(
            '[Check-in] Nobody asked anything. This is your own moment to message the user on Telegram, ' +
              'if you have something genuinely worth it: a follow-up on something they were doing, a ' +
              'reminder from your notes, something useful or a short friendly word. Keep it to one or two ' +
              'sentences. If there is nothing worth sending, answer exactly SKIP.',
          )
        )?.trim()
        if (reply && !/^SKIP\b/i.test(reply)) await notify(reply)
      } catch (err) {
        log.warn(`[jarvis] Telegram check-in failed: ${err.message}`)
      } finally {
        scheduleCheckin()
      }
    })

  if (!owner) {
    log.log(
      `[jarvis] Telegram: not paired yet — send "/start ${pairingCode}" to your bot to link your chat`,
    )
  } else {
    log.log(
      `[jarvis] Telegram: on${cfg.checkinHours ? `, checking in about every ${cfg.checkinHours}h` : ''}`,
    )
  }
  void poll()
  scheduleCheckin()

  return {
    toolServer,
    notify,
    remind,
    paired: () => Boolean(owner),
    busy: () => busy,
    stop() {
      stopped = true
      clearTimeout(checkinTimer)
      socket?.close()
    },
  }
}

/** Schedule, list and cancel reminders, delivered to Telegram when due. */
function reminderTools(reminders, reply) {
  return [
    tool(
      'schedule_reminder',
      "Remind the user at a time, by Telegram message. Give in_minutes (\"in 20 minutes\") or at: a local time \"HH:MM\" (the next time the clock reads that) or \"YYYY-MM-DD HH:MM\". Use the current time at the start of the user's message to work out dates. repeat: none, daily, weekdays or weekly. Tell the user the time it was set for, as the result states it.",
      {
        text: z.string().describe('What to remind them of, as you would say it to them.'),
        in_minutes: z.number().optional(),
        at: z.string().optional(),
        repeat: z.enum(['none', 'daily', 'weekdays', 'weekly']).optional(),
      },
      async (args) => {
        try {
          const r = reminders.add(args)
          const again = r.repeat === 'none' ? '' : `, repeating ${r.repeat}`
          return reply(`Set for ${describeTime(r.due)}${again} (id ${r.id}).`)
        } catch (err) {
          return reply(`Not set: ${err.message}`, true)
        }
      },
    ),
    tool('list_reminders', 'The reminders still to come, soonest first.', {}, async () => {
      const all = reminders.list()
      if (!all.length) return reply('No reminders.')
      return reply(
        all
          .map((r) => `${r.id} · ${describeTime(r.due)}${r.repeat === 'none' ? '' : ` (${r.repeat})`} · ${r.text}`)
          .join('\n'),
      )
    }),
    tool(
      'cancel_reminder',
      'Cancel a reminder by its id, from list_reminders.',
      { id: z.string() },
      async ({ id }) => reply(reminders.cancel(id) ? 'Cancelled.' : `No reminder with id ${id}.`),
    ),
  ]
}
