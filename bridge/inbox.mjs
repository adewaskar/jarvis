import { stamp } from './clock.mjs'
import { markDoNotContact } from './leads.mjs'

/**
 * Inbox: client replies, statuses, the owner's decisions and follow-ups
 * (SRS 4.5, 4.6).
 *
 * Reading WhatsApp is the Inbox agent's job (it reads WhatsApp Web through the
 * browser, read-only). This module is what it records into, and the rules
 * that must not depend on a model remembering them are enforced here:
 *
 * - Only new messages count: the chat marker remembers what was read (INB-1).
 * - A clear no or STOP marks the business do-not-contact at once (INB-7).
 * - Anything beyond a static site, and any question about price, is flagged
 *   for the owner and waits (INB-9). Agents never answer those themselves.
 * - A reply cancels the pending follow-up: nobody is chased after answering.
 */

export const INBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS owner_flags (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('beyond_static', 'price', 'question', 'complaint', 'other')),
  request TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution TEXT
);
`

/** Requests the owner decides: databases, logins, ordering, booking, payments (INB-9). */
// Arabic sits outside the \b groups: \b does not treat Arabic letters as word
// characters, so "\bحجز" would never match.
const BEYOND_STATIC =
  /\b(online (order|ordering|shop|store|payment)s?|order(ing)? (system|online)|booking|reservation|appointment system|log ?in|login|account|member(ship)?|database|admin (panel|page)|payment|pay online|checkout|cart|e-?commerce|delivery app|pesan(an)? online|toko online|reservasi|pembayaran|bayar online|keranjang|akun|daftar member)\b|حجز|طلب أونلاين|متجر إلكتروني|الدفع|دفع إلكتروني|تسجيل دخول|قاعدة بيانات/i

/** Price questions: the owner sets prices, never an agent. ("كم" alone is too common to use.) */
const PRICE = /\b(price|prices|pricing|cost|how much|fee|charge|harga|berapa|biaya|tarif|ongkos)\b|سعر|أسعار|تكلفة|بكم|كم السعر|كم يكلف/i

/**
 * A clear no. Kept narrow on purpose: a short reply that is only the opt-out
 * word, or an explicit "not interested" / "stop contacting". "Tidak ada menu"
 * (there is no menu) must not end a conversation.
 */
const SAYS_NO =
  /\b(not interested(?!\s+in\b)|stop (contacting|messaging|sending)|don't contact|do not contact|leave me alone|unsubscribe)\b/i

export function isClearOptOut(original, english) {
  const short = String(original ?? '').trim().replace(/[.!?،؟]+$/g, '')
  if (/^(stop|tidak|tdk|no|nope|لا|توقف|tidak,? terima kasih|no,? thank you|لا،? شكرا)$/i.test(short)) return true
  // The English is the agent's own translation, so it only decides on its own
  // for a short message; a long one that seems to say no goes to the owner
  // (mayBeOptOut), because marking do-not-contact cannot be undone by an agent.
  const words = short.split(/\s+/).filter(Boolean).length
  return words <= 8 && SAYS_NO.test(String(english ?? ''))
}

/** A longer message that may be saying no: the owner decides. */
export const mayBeOptOut = (original, english) => !isClearOptOut(original, english) && SAYS_NO.test(String(english ?? ''))

const currentStatus = (db, id) =>
  db
    .prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY changed_at DESC, id DESC LIMIT 1')
    .get(id)?.status ?? 'new_lead'

/** When the last recorded message from this client arrived, or null. */
export function lastRead(db, leadId) {
  return db.prepare('SELECT last_read_message_at FROM chat_markers WHERE business_id = ?').get(Number(leadId))?.last_read_message_at ?? null
}

/**
 * Records one message from a client, with its translation. Returns what the
 * owner must know: a duplicate, an opt-out, a flag waiting for their decision.
 */
export function recordIncoming(
  db,
  { lead_id: leadId, original_text: original, english_text: english, language, received_at: receivedAt },
  now = new Date(),
) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { recorded: false, reason: 'no lead with that id' }
  const text = String(original ?? '').trim()
  if (!text) return { recorded: false, reason: 'the message is empty' }
  if (!String(english ?? '').trim()) return { recorded: false, reason: 'add the English translation for the owner' }
  const at = String(receivedAt ?? '').trim() || stamp(now)
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) return { recorded: false, reason: 'received_at must look like 2026-11-18 14:05' }
  // A time in the future (a misread clock, or text planted in a chat) would
  // move the read marker ahead of every real message still to come.
  const latest = stamp(new Date(now.getTime() + 5 * 60_000))
  if (at > latest) return { recorded: false, reason: 'received_at is in the future; use the time WhatsApp shows' }

  // Only an exact repeat is skipped. An older message that was simply read
  // out of order is still recorded: it may be the one that says STOP.
  const duplicate = db
    .prepare("SELECT id FROM messages WHERE business_id = ? AND direction = 'in' AND sent_at = ? AND original_text = ?")
    .get(lead.id, at, text)
  if (duplicate) return { recorded: false, duplicate: true, reason: 'this message was already recorded' }

  db.prepare(
    "INSERT INTO messages (business_id, direction, sent_at, original_text, language, english_text, approved_by_owner) VALUES (?, 'in', ?, ?, ?, ?, 0)",
  ).run(lead.id, at, text, language ?? lead.language, String(english).trim())
  // The marker only ever moves forward.
  db.prepare(
    `INSERT INTO chat_markers (business_id, last_read_message_at) VALUES (?, ?)
     ON CONFLICT(business_id) DO UPDATE SET last_read_message_at =
       MAX(COALESCE(last_read_message_at, ''), excluded.last_read_message_at)`,
  ).run(lead.id, at)
  // They answered: no chasing.
  db.prepare('UPDATE follow_ups SET done = 1 WHERE business_id = ? AND done = 0').run(lead.id)

  const result = { recorded: true, name: lead.name, flags: [] }

  if (isClearOptOut(text, english)) {
    markDoNotContact(db, lead.id, `client said: ${text.slice(0, 80)}`, now)
    result.optedOut = true
    return result
  }

  if (currentStatus(db, lead.id) === 'contacted') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'replied', ?, NULL)").run(lead.id, stamp(now))
  }

  if (mayBeOptOut(text, english)) {
    result.flags.push(
      flagForOwner(db, { lead_id: lead.id, kind: 'other', request: `May be saying no (check before any reply): ${english}` }, now).id,
    )
  }

  const both = `${text}\n${english}`
  if (BEYOND_STATIC.test(both)) result.flags.push(flagForOwner(db, { lead_id: lead.id, kind: 'beyond_static', request: english }, now).id)
  if (PRICE.test(both)) result.flags.push(flagForOwner(db, { lead_id: lead.id, kind: 'price', request: english }, now).id)
  return result
}

/** Statuses an agent may set from a conversation. Never backwards, never do-not-contact. */
const FORWARD = ['replied', 'interested', 'negotiating', 'won', 'not_interested']

export function setStatus(db, leadId, status, note, now = new Date()) {
  const lead = db.prepare('SELECT id, name, do_not_contact FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { set: false, reason: 'no lead with that id' }
  if (!FORWARD.includes(status)) return { set: false, reason: `status must be one of: ${FORWARD.join(', ')}` }
  if (lead.do_not_contact) return { set: false, reason: `${lead.name} is marked do not contact` }
  const current = currentStatus(db, lead.id)
  if (['new_lead', 'demo_built'].includes(current)) {
    return { set: false, reason: `${lead.name} has not been contacted yet (status: ${current})` }
  }
  if (status === 'not_interested') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'not_interested', ?, ?)").run(lead.id, stamp(now), note ?? null)
    // CLAUDE.md: anyone who says no is never contacted again.
    db.prepare('UPDATE businesses SET do_not_contact = 1 WHERE id = ?').run(lead.id)
    return { set: true, name: lead.name, doNotContact: true }
  }
  if (FORWARD.indexOf(status) < FORWARD.indexOf(current)) {
    return { set: false, reason: `${lead.name} is already ${current}; statuses do not go backwards` }
  }
  db.prepare('INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, ?, ?, ?)').run(lead.id, status, stamp(now), note ?? null)
  return { set: true, name: lead.name }
}

export function flagForOwner(db, { lead_id: leadId, kind = 'other', request }, now = new Date()) {
  const body = String(request ?? '').trim()
  if (!body) return { flagged: false, reason: 'say what needs the owner' }
  const open = db
    .prepare('SELECT id FROM owner_flags WHERE business_id = ? AND kind = ? AND resolved_at IS NULL')
    .get(Number(leadId), kind)
  if (open) return { flagged: true, id: open.id, existing: true }
  const id = Number(
    db
      .prepare('INSERT INTO owner_flags (business_id, kind, request, created_at) VALUES (?, ?, ?, ?)')
      .run(Number(leadId), kind, body.slice(0, 500), stamp(now)).lastInsertRowid,
  )
  return { flagged: true, id }
}

export function listFlags(db, { all = false } = {}) {
  return db
    .prepare(
      `SELECT f.id, f.kind, f.request, f.created_at, f.resolved_at, f.resolution, b.name, b.id AS lead_id
         FROM owner_flags f JOIN businesses b ON b.id = f.business_id
        WHERE ? OR f.resolved_at IS NULL ORDER BY f.id`,
    )
    .all(all ? 1 : 0)
}

/** The owner's decision on a flag, in their words. */
export function resolveFlag(db, flagId, resolution, now = new Date()) {
  const body = String(resolution ?? '').trim()
  if (!body) return { resolved: false, reason: "record the owner's decision" }
  const r = db
    .prepare('UPDATE owner_flags SET resolved_at = ?, resolution = ? WHERE id = ? AND resolved_at IS NULL')
    .run(stamp(now), body, Number(flagId))
  return r.changes ? { resolved: true } : { resolved: false, reason: 'no open flag with that id' }
}

/** Follow-ups due on or before `today`, with who and why. */
export function followUpsDue(db, today = stamp().slice(0, 10)) {
  return db
    .prepare(
      `SELECT f.id, f.due_date, f.reason, b.name, b.id AS lead_id
         FROM follow_ups f JOIN businesses b ON b.id = f.business_id
        WHERE f.done = 0 AND f.due_date <= ? AND b.do_not_contact = 0
        ORDER BY f.due_date, f.id`,
    )
    .all(today)
}
