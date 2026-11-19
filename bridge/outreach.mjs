import { stamp } from './clock.mjs'
import { whatsappProblem } from './leads.mjs'
import { dailyFirstMessageLimit } from './settings.mjs'
import { greetingFor, lateNote, localTime, zoneFor } from './sendtime.mjs'

/**
 * Outreach: first messages and replies, from draft to sent (SRS 4.4).
 *
 * The owner approves by sending. A draft is never sent by an agent: it is
 * opened in WhatsApp Web with the text already typed (a web.whatsapp.com/send
 * link), and the owner reads it, edits it if they like, and presses Send
 * themselves. That one press is the approval (OUT-2, NFR-1), so the bridge
 * needs no write access to WhatsApp at all.
 *
 * Everything that can be checked in code is checked here, before a draft is
 * saved or opened: do-not-contact (OUT-5), the daily limit (OUT-4), a way to
 * say no (OUT-3), honest wording (OUT-8), length (OUT-9), no leftover
 * placeholders, and the English translation the owner reads (OUT-2).
 */

export const OUTREACH_SCHEMA = `
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('first', 'reply', 'follow_up')),
  language TEXT,
  text TEXT NOT NULL,
  english_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'opened', 'sent', 'discarded')),
  opened_at TEXT,
  sent_at TEXT
);
`

export const DEFAULT_DAILY_LIMIT = 15

/**
 * How a client can say no, per language (OUT-3). Required in a first message,
 * as an actual instruction ("reply STOP"), not just the word somewhere: "Anda
 * tidak punya website" contains "tidak" and tells nobody how to opt out.
 */
const OPT_OUT = {
  id: /\bbalas\s+(dengan\s+)?["'“]?(TIDAK|STOP)\b/i,
  // \b does not see Arabic letters as word characters, so the word after the
  // instruction is matched up to a space, punctuation or the end instead.
  // The formal plural ("تردوا", "ردّوا") is how a polite message to a business
  // is usually written, so it counts as much as the singular.
  ar: /(تردّوا|تردوا|ردّوا|ردوا|أرسلوا|ارسلوا|اكتبوا|الرد|تردي|ترد|ردّ|رد|أرسل|ارسل|اكتب)\s+(بكلمة\s+|كلمة\s+)?["«“]?(لا|توقف|STOP)(?=[\s.,،!؟"»”]|$)/i,
  en: /\breply\s+(with\s+)?["'“]?(STOP|NO)\b/i,
}

/** How each opt-out word may appear in the owner's English translation. */
const OPT_OUT_IN_ENGLISH = {
  TIDAK: ['TIDAK'],
  STOP: ['STOP'],
  NO: ['NO'],
  لا: ['no', 'لا'],
  توقف: ['stop', 'توقف'],
}

/**
 * Pressure and fake urgency (OUT-8), in the three languages. Arabic "أسرع"
 * alone also means "quickest" ("the quickest way to reach us"), so only the
 * urgent phrases are listed.
 */
const PRESSURE =
  /(today only|last chance|limited time|act now|hurry|only \d+ (left|spots)|hari ini saja|kesempatan terakhir|waktu terbatas|segera sebelum|buruan|فرصة أخيرة|اليوم فقط|لفترة محدودة|أسرع قبل|سارع)/i

/** Template leftovers: [Name], {name}, <name>, TODO. */
const PLACEHOLDER = /\[[^\]]*\]|\{[^}]*\}|<[^>]+>|\bTODO\b|\bXXX\b/

const ARABIC = /[؀-ۿ]/

/** Amounts of money. Prices are the owner's decision (CLAUDE.md 4), never an agent's. */
// Digits in Latin, Arabic-Indic (٠-٩) and Persian (۰-۹) forms: "٥٠٠ ريال" is a price too.
const D = '[0-9٠-٩۰-۹]'
const PRICE_AMOUNT = new RegExp(
  `(\\bRp\\.?\\s?${D}|\\bIDR\\s?${D}|\\$\\s?${D}|${D}\\s?(USD|IDR)\\b|${D}+([.,]${D}+)*\\s?(rb|ribu|juta|jt|k)\\b|€\\s?${D}|${D}\\s?(ريال|دينار|درهم|جنيه|دولار))`,
  'i',
)

const wordCount = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length

/**
 * Digits for WhatsApp, or a reason there are none. Indonesian local numbers
 * (08…) get the 62 country code; for any other language a local number is
 * ambiguous, so it must already carry its country code.
 */
export function chatNumber(phone, language) {
  const raw = String(phone ?? '').trim()
  let digits = raw.replace(/\D/g, '')
  if (!digits) return { problem: 'this business has no phone number saved' }
  if (raw.startsWith('+') || raw.startsWith('00')) {
    digits = digits.replace(/^00/, '')
  } else if (digits.startsWith('0')) {
    if (language && language !== 'id') {
      return { problem: 'the phone number has no country code; save it in international form (+…)' }
    }
    digits = `62${digits.slice(1)}`
  } else if ((!language || language === 'id') && digits.startsWith('8')) {
    // Indonesian mobile saved without its 0 or 62 ("812…").
    digits = `62${digits}`
  }
  if (digits.length < 9 || digits.length > 15) return { problem: 'the phone number does not look complete' }
  return { digits }
}

/** Why this text cannot be a draft, or null; plus softer warnings. */
export function checkDraft({ text, english_text: english, kind, language, demoUrl }) {
  const warnings = []
  const body = String(text ?? '').trim()
  if (!body) return { problem: 'the message is empty' }
  if (!String(english ?? '').trim()) {
    return { problem: 'add the English translation, so the owner knows exactly what will be sent' }
  }
  if (PLACEHOLDER.test(body)) return { problem: 'the message still has a placeholder like [Name]; fill it in or remove it' }
  if (PRESSURE.test(body) || PRESSURE.test(english)) {
    return { problem: 'the message uses pressure or fake urgency; persuade honestly instead' }
  }
  if (PRICE_AMOUNT.test(body) || PRICE_AMOUNT.test(english)) {
    return { problem: "the message mentions a price; prices are the owner's decision, so flag it for the owner instead" }
  }
  const words = wordCount(body)
  if (words > 130) return { problem: `the message is ${words} words; keep it under 90 so it reads well on a phone` }
  if (language === 'ar' && !ARABIC.test(body)) return { problem: 'the client language is Arabic but the message is not' }
  if (language === 'id' && ARABIC.test(body)) return { problem: 'the client language is Indonesian but the message is in Arabic script' }

  if (kind === 'first') {
    if (words < 25) return { problem: `a first message of ${words} words is too short to be personal; aim for 60 to 90` }
    const optOut = OPT_OUT[language] ?? OPT_OUT.en
    const said = optOut.exec(body)
    if (!said) {
      return { problem: 'a first message must tell the client how to say no (for example "reply TIDAK if not interested")' }
    }
    // The owner reads the English, and the client replies with the exact word
    // in the message, so the translation must name that same word: "balas
    // TIDAK" is not "reply STOP".
    const word = said[said.length - 1]
    const shown = OPT_OUT_IN_ENGLISH[word.toUpperCase()] ?? OPT_OUT_IN_ENGLISH[word] ?? [word]
    if (!shown.some((w) => new RegExp(`(^|[^\\p{L}])${w}($|[^\\p{L}])`, 'iu').test(english))) {
      return {
        problem: `the message asks the client to reply "${word}", but the English says something else; the English must say "${shown[0]}" too, so the owner knows the exact word`,
      }
    }
    if (demoUrl && !body.includes(demoUrl)) return { problem: `include the demo link: ${demoUrl}` }
    if (!demoUrl) warnings.push('this lead has no published demo link yet; the message goes without one')
  }
  if (words > 90) warnings.push(`${words} words is on the long side; 60 to 90 reads best`)
  return { problem: null, warnings }
}

const leadById = (db, id) => db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id))

const currentStatus = (db, id) =>
  db
    .prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY id DESC LIMIT 1')
    .get(id)?.status ?? 'new_lead'

const publicDemoUrl = (db, id) =>
  db
    .prepare('SELECT public_url FROM demos WHERE business_id = ? AND public_url IS NOT NULL ORDER BY id DESC LIMIT 1')
    .get(id)?.public_url ?? null

/**
 * First messages opened on the local day of `now` (OUT-4), whatever happened
 * to them after: an opened draft may already have been sent, so discarding it
 * must not hand its place back.
 */
export function firstMessagesToday(db, now = new Date()) {
  const day = stamp(now).slice(0, 10)
  return db
    .prepare("SELECT COUNT(*) AS n FROM drafts WHERE kind = 'first' AND opened_at IS NOT NULL AND substr(opened_at, 1, 10) = ?")
    .get(day).n
}

const CONTACTED_OR_LATER = ['contacted', 'replied', 'interested', 'negotiating', 'won']

/**
 * Why a reply or follow-up is not allowed for this lead, or null. Without
 * this, a "reply" to a business that was never contacted would be a cold
 * message that skips the first-message rules: the daily limit and the way
 * to say no.
 */
function kindProblem(db, lead, kind, now) {
  const status = currentStatus(db, lead.id)
  if (kind === 'first') {
    if (!['new_lead', 'demo_built'].includes(status)) {
      return `${lead.name} has already been contacted (status: ${status}); this would not be a first message`
    }
    const pending = db
      .prepare("SELECT id FROM drafts WHERE business_id = ? AND kind = 'first' AND status IN ('pending', 'opened')")
      .get(lead.id)
    return pending ? `a first message for ${lead.name} is already waiting (draft ${pending.id})` : null
  }
  if (!CONTACTED_OR_LATER.includes(status)) {
    return `${lead.name} has not been contacted yet (status: ${status}); start with a first message`
  }
  if (kind === 'reply') {
    const heard = db.prepare("SELECT 1 FROM messages WHERE business_id = ? AND direction = 'in' LIMIT 1").get(lead.id)
    return heard ? null : `${lead.name} has not written anything to reply to`
  }
  // follow_up: only the one booked, only once it is due, only once.
  const earlier = db
    .prepare("SELECT id FROM drafts WHERE business_id = ? AND kind = 'follow_up' AND status IN ('pending', 'opened', 'sent')")
    .get(lead.id)
  if (earlier) return `${lead.name} already has a follow-up (draft ${earlier.id}); only one is sent`
  const due = db
    .prepare('SELECT 1 FROM follow_ups WHERE business_id = ? AND done = 0 AND due_date <= ? LIMIT 1')
    .get(lead.id, stamp(now).slice(0, 10))
  return due ? null : `no follow-up is due for ${lead.name}`
}

/** Saves a draft after every check, or says why not. */
export function draftMessage(db, { lead_id: leadId, kind = 'first', text, english_text: english }, now = new Date()) {
  if (!['first', 'reply', 'follow_up'].includes(kind)) return { drafted: false, reason: 'kind must be first, reply or follow_up' }
  const lead = leadById(db, leadId)
  if (!lead) return { drafted: false, reason: 'no lead with that id' }
  if (lead.do_not_contact) return { drafted: false, reason: `${lead.name} is marked do not contact` }
  const reach = whatsappProblem(lead)
  if (reach) return { drafted: false, reason: reach }
  const number = chatNumber(lead.phone, lead.language)
  if (number.problem) return { drafted: false, reason: number.problem }
  const wrongKind = kindProblem(db, lead, kind, now)
  if (wrongKind) return { drafted: false, reason: wrongKind }
  const check = checkDraft({ text, english_text: english, kind, language: lead.language, demoUrl: publicDemoUrl(db, lead.id) })
  if (check.problem) return { drafted: false, reason: check.problem }
  const id = Number(
    db
      .prepare('INSERT INTO drafts (business_id, kind, language, text, english_text, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(lead.id, kind, lead.language, String(text).trim(), String(english).trim(), stamp(now)).lastInsertRowid,
  )
  return { drafted: true, id, name: lead.name, warnings: check.warnings }
}

/**
 * The WhatsApp Web link that opens the chat with the draft typed in. Checked
 * again here, because time passes between drafting and opening: the client may
 * have said STOP, or today's limit may have been reached.
 */
export function openDraft(db, draftId, { now = new Date(), dailyLimit = dailyFirstMessageLimit() } = {}) {
  const draft = db.prepare('SELECT * FROM drafts WHERE id = ?').get(Number(draftId))
  if (!draft) return { opened: false, reason: 'no draft with that id' }
  if (draft.status === 'sent' || draft.status === 'discarded') {
    return { opened: false, reason: `that draft is already ${draft.status}` }
  }
  const lead = leadById(db, draft.business_id)
  if (lead.do_not_contact) return { opened: false, reason: `${lead.name} is marked do not contact` }
  if (draft.kind === 'first' && draft.status === 'pending' && firstMessagesToday(db, now) >= dailyLimit) {
    return { opened: false, reason: `today's limit of ${dailyLimit} first messages is reached; continue tomorrow` }
  }
  const number = chatNumber(lead.phone, lead.language)
  if (number.problem) return { opened: false, reason: number.problem }
  // The greeting is set for the client's time now, not when it was written,
  // and the saved draft is updated so what is recorded as sent is what goes.
  const where = zoneFor(number.digits)
  const local = where ? localTime(where.zone, now) : null
  const greeted = local ? greetingFor(draft.text, draft.english_text, draft.language, local.hour) : { changed: false }
  if (greeted.changed) {
    db.prepare('UPDATE drafts SET text = ?, english_text = ? WHERE id = ?').run(greeted.text, greeted.english, draft.id)
    draft.text = greeted.text
    draft.english_text = greeted.english
  }
  const notes = []
  if (greeted.changed) notes.push(`The greeting was set for the time in ${where.place}.`)
  const late = local ? lateNote(local, where.place) : null
  if (late) notes.push(late)
  if (draft.status === 'pending') {
    db.prepare("UPDATE drafts SET status = 'opened', opened_at = ? WHERE id = ?").run(stamp(now), draft.id)
  }
  const url = `https://web.whatsapp.com/send?phone=${number.digits}&text=${encodeURIComponent(draft.text)}`
  return { opened: true, url, name: lead.name, text: draft.text, english: draft.english_text, notes }
}

const addDays = (now, days) => {
  const d = new Date(now)
  d.setDate(d.getDate() + days)
  return stamp(d).slice(0, 10)
}

/**
 * The owner says they pressed Send. Records the message (OUT-6), moves a
 * first message's lead to contacted, and books a follow-up (MEM-5).
 */
export function confirmSent(db, draftId, { now = new Date(), followUpDays = 3 } = {}) {
  const draft = db.prepare('SELECT * FROM drafts WHERE id = ?').get(Number(draftId))
  if (!draft) return { recorded: false, reason: 'no draft with that id' }
  if (draft.status !== 'opened') {
    return { recorded: false, reason: `that draft is ${draft.status}; only a draft opened in WhatsApp can be marked sent` }
  }
  const at = stamp(now)
  db.prepare("UPDATE drafts SET status = 'sent', sent_at = ? WHERE id = ?").run(at, draft.id)
  db.prepare(
    "INSERT INTO messages (business_id, direction, sent_at, original_text, language, english_text, approved_by_owner) VALUES (?, 'out', ?, ?, ?, ?, 1)",
  ).run(draft.business_id, at, draft.text, draft.language, draft.english_text)
  if (draft.kind === 'first') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'contacted', ?, 'first message sent')").run(
      draft.business_id,
      at,
    )
  }
  if (draft.kind === 'first' || draft.kind === 'follow_up') {
    db.prepare('UPDATE follow_ups SET done = 1 WHERE business_id = ? AND done = 0').run(draft.business_id)
    // One polite follow-up only: after a follow-up is sent, none is booked.
    if (draft.kind === 'first') {
      db.prepare("INSERT INTO follow_ups (business_id, due_date, reason) VALUES (?, ?, 'no reply to the first message')").run(
        draft.business_id,
        addDays(now, followUpDays),
      )
    }
  }
  return { recorded: true }
}

export function discardDraft(db, draftId) {
  const r = db
    .prepare("UPDATE drafts SET status = 'discarded' WHERE id = ? AND status IN ('pending', 'opened')")
    .run(Number(draftId))
  return { discarded: r.changes > 0 }
}

export function listDrafts(db, { status } = {}) {
  return db
    .prepare(
      `SELECT d.id, d.kind, d.status, d.language, d.text, d.english_text, d.created_at, b.name, b.id AS lead_id
         FROM drafts d JOIN businesses b ON b.id = d.business_id
        WHERE (? IS NULL AND d.status IN ('pending', 'opened')) OR d.status = ?
        ORDER BY d.id`,
    )
    .all(status ?? null, status ?? null)
}
