/**
 * Gemini, as an optional second voice.
 *
 * Everything sent here leaves the machine for Google, so the only thing that is
 * sent is what the user said to Gemini, plus the last few Gemini turns. The bridge
 * routes to it directly; Claude has no tool that reaches it, which means no
 * file, memory, reminder or tool result can end up in a Gemini request.
 *
 * The key is encrypted with the Windows account (DPAPI) before it is stored,
 * and is never logged or sent to the page.
 */

import { load, nowLine, ps, save } from './necmi.mjs'

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models/'
export const DEFAULT_MODEL = 'gemini-3.8-flash'
const FALLBACK_MODEL = 'gemini-3.5-flash-lite'

export const NO_KEY = 'Gemini anahtarı yok. Ayarlar, GENEL bölümünden ekleyin.'
const BAD_KEY = 'Gemini anahtarı geçersiz. Ayarlar, GENEL bölümünden yenileyin.'
const NO_QUOTA = 'Gemini kotası doldu.'
const NO_ANSWER = 'Gemini yanıt vermedi.'

// ---------------------------------------------------------------- routing

// Speech recognition does not know the name, so its usual guesses count too.
const TO_GEMINI =
  /(?<!\p{L})(?:gemini|cemini|jemini|geminay|ceminay)['’]?\s?(?:ye|ya|den|dan)?\s+sor(?:ar\s+mısın|sana|un|ver)?(?!\p{L})[\s:,.]*/iu
const TO_CLAUDE = /^(?:hey\s+)?(?:necmi[\s,]*)?(?:claude|klod|kolod)['’]?\s?(?:a|e|ya)?\s+sor(?!\p{L})[\s:,.]*/iu

/** Things only Claude's tools can do; these stay local even in Gemini mode. */
const NEEDS_TOOLS =
  /(?<!\p{L})(hatırla|unut|hafıza|whatsapp|vatsap|mesaj|youtube|spotify|aç$|çal$|kapat|göster|ekran|kamera|tema|beceri|ajan|hakediş|ihale|mevzuat|pil|batarya|bilgisayar|ipconfig|hava|dolar|euro|kur)/iu

/**
 * Where a question goes: { gemini: true, text } or { gemini: false, text }.
 * Being named always wins; otherwise the saved preference decides.
 */
export function route(said, mode) {
  if (TO_GEMINI.test(said)) return { gemini: true, text: said.replace(TO_GEMINI, ' ').replace(/^(hey\s+)?necmi[\s,]+/iu, '').trim() }
  if (TO_CLAUDE.test(said)) return { gemini: false, text: said.replace(TO_CLAUDE, '') }
  if (mode !== 'gemini' || said.startsWith('(')) return { gemini: false, text: said }
  const t = said.toLocaleLowerCase('tr').replace(/[.!?\s]+$/, '')
  // A bare yes or no may be answering something Claude asked.
  if (/^(evet|hayır|olur|tamam|gönder\p{L}*)(?!\p{L})/u.test(t) || NEEDS_TOOLS.test(t)) return { gemini: false, text: said }
  return { gemini: true, text: said }
}

export const geminiMode = () => load('settings', {}).model ?? 'claude'

// ---------------------------------------------------------------- the key

let cached = null

async function apiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim()
  const stored = load('secrets', {}).gemini
  if (!stored) return null
  if (cached?.stored === stored) return cached.key
  const { out } = await ps(
    '$s = ConvertTo-SecureString $env:NECMI_S; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))',
    { NECMI_S: stored },
  )
  if (!out) return null
  cached = { stored, key: out }
  return out
}

async function storeKey(key) {
  if (!key) {
    const { gemini: _gone, ...rest } = load('secrets', {})
    save('secrets', rest)
    cached = null
    return 'Anahtar silindi.'
  }
  if (!/^[\w.-]{20,300}$/.test(key)) return 'Bu bir anahtara benzemiyor.'
  const { out } = await ps('ConvertTo-SecureString $env:NECMI_S -AsPlainText -Force | ConvertFrom-SecureString', {
    NECMI_S: key,
  })
  if (!/^[0-9a-f]+$/i.test(out)) return 'Anahtar kaydedilemedi.'
  save('secrets', { ...load('secrets', {}), gemini: out })
  cached = { stored: out, key }
  return 'Anahtar kaydedildi.'
}

// ---------------------------------------------------------------- asking

/** What to tell the user about a failed request. */
export function failure(status, body) {
  if (status === 401 || status === 403 || /api key|unauthenticated/i.test(body)) return BAD_KEY
  if (status === 429 || /quota|resource_exhausted/i.test(body)) return NO_QUOTA
  return NO_ANSWER
}

const unknownModel = (status, body) =>
  (status === 404 || status === 400) && /model/i.test(body) && !/api key/i.test(body)

/**
 * One question. Throws an Error whose message is ready to be spoken.
 * `history` is the Gemini-only conversation so far: [{ role, content }].
 */
export async function askGemini(question, history = [], { signal, fetchFn = fetch, key } = {}) {
  const token = key ?? (await apiKey())
  if (!token) throw new Error(NO_KEY)
  const wanted = load('settings', {}).geminiModel || DEFAULT_MODEL

  const attempt = (model) =>
    fetchFn(`${BASE}${model}:generateContent`, {
      method: 'POST',
      signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
      headers: { 'x-goog-api-key': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: `Adın Necmi, Türkçe ve kısa konuş, "efendim" de. Yanıtın sesli okunacak: en çok üç cümle, liste ve bağlantı yok. Şu an: ${nowLine()}.`,
            },
          ],
        },
        contents: [...history, { role: 'user', content: question }].map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig: { thinkingConfig: { thinkingLevel: 'low' } },
      }),
    })

  let res
  let body
  try {
    res = await attempt(wanted)
    body = await res.text()
    if (!res.ok && wanted !== FALLBACK_MODEL && unknownModel(res.status, body)) {
      res = await attempt(FALLBACK_MODEL)
      body = await res.text()
    }
  } catch {
    throw new Error(NO_ANSWER)
  }
  if (!res.ok) {
    console.error(`[necmi] gemini: HTTP ${res.status}`)
    throw new Error(failure(res.status, body))
  }
  const text = answerText(body)
  if (!text) throw new Error(NO_ANSWER)
  return text
}

/** The spoken part of a generateContent reply. */
export function answerText(body) {
  try {
    return JSON.parse(body)
      .candidates[0].content.parts.filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim()
  } catch {
    return ''
  }
}

/** The Gemini half of one connection. */
export function geminiSession() {
  let history = []
  let abort = null
  return {
    busy: () => abort !== null,
    cancel() {
      abort?.abort()
      abort = null
    },
    /** Answers through `send`, whose frames are already tagged with the question. */
    async answer(question, send) {
      const mine = (abort = new AbortController())
      send({ type: 'source', source: 'gemini' })
      try {
        if (!question) throw new Error('Gemini için soru anlaşılmadı.')
        const text = await askGemini(question, history, { signal: mine.signal })
        if (mine.signal.aborted) return
        history = [...history, { role: 'user', content: question }, { role: 'assistant', content: text }].slice(-6)
        send({ type: 'text', delta: text })
        send({ type: 'done', text })
      } catch (err) {
        if (!mine.signal.aborted) send({ type: 'error', message: err.message })
      } finally {
        if (abort === mine) abort = null
      }
    },
  }
}

// ---------------------------------------------------------------- settings

/** Settings frames that concern Gemini. Returns true when the frame was ours. */
export function handleGeminiFrame(msg, send, sendState) {
  const note = (text) => send({ type: 'gemini', text })
  if (msg.type === 'gemini_settings') {
    const s = load('settings', {})
    const model = String(msg.geminiModel ?? '').trim()
    if (model && !/^gemini-[\w.-]{1,40}$/.test(model)) {
      note('Model adı geçersiz.')
      return true
    }
    save('settings', { ...s, model: msg.model === 'gemini' ? 'gemini' : 'claude', geminiModel: model })
    sendState()
    return true
  }
  if (msg.type === 'gemini_key') {
    void storeKey(String(msg.key ?? '').trim())
      .catch(() => 'Anahtar kaydedilemedi.')
      .then((text) => {
        note(text)
        sendState()
      })
    return true
  }
  if (msg.type === 'gemini_test') {
    void askGemini('Tek kelimeyle merhaba de.').then(
      (text) => note(`Gemini çalışıyor: “${text}”`),
      (err) => note(err.message),
    )
    return true
  }
  return false
}
