import { stamp } from './clock.mjs'

/**
 * Leads: saving what the Lead Finder found, listing them, and marking anyone
 * who must never be contacted.
 *
 * The honesty rule (SRS 1.4, LF-8, LF-9) is enforced here in code, not only in
 * the agent's instructions: a lead without a specific, evidenced benefit is not
 * saved, whatever the model says. An agent can be talked out of a rule; a
 * CHECK in the function that writes the row cannot.
 */

export const WEBSITE_STATUSES = ['none', 'social_only', 'has_website']
export const LANGUAGES = ['id', 'ar', 'en']

/**
 * Sentences that sound like a benefit and say nothing about this business.
 * Matched after normalising, as the whole sentence: "A website helps them get
 * more customers" is refused; "Reviews ask for the menu; a menu page answers
 * them" is not.
 */
const GENERIC = [
  /^(a |the )?(business|shop|they|it) (needs?|would benefit from|should have) a website\.?$/,
  /^(a )?website (will|would|can|could)? ?(help|helps) (them|the business|it)( grow| a lot| get more customers| succeed)?\.?$/,
  /^(get|getting|attract|attracting) more (customers|clients|sales|visitors)\.?$/,
  /^(more|better) (online )?(presence|visibility|exposure|customers|sales)\.?$/,
  /^(every|all) (business|businesses) (needs?|should have) a website\.?$/,
  /^(no website|has no website|they have no website)\.?$/,
]

const normalise = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

const words = (s) => normalise(s).split(' ').filter(Boolean)

/** Why this benefit sentence is not good enough, or null when it is. */
export function benefitProblem(benefit, evidence) {
  const b = normalise(benefit)
  if (!b) return 'a lead needs a benefit sentence: how a website would help this business'
  if (words(b).length < 6) return 'the benefit sentence is too short to be specific (six words at least)'
  if (GENERIC.some((re) => re.test(b))) {
    return 'the benefit sentence is generic; say what was seen for this business and how a website answers it'
  }
  const e = normalise(evidence)
  if (!e) return 'a lead needs evidence: what was actually seen on Google Maps that shows the benefit'
  if (words(e).length < 3) return 'the evidence is too short; quote or describe what was seen'
  return null
}

/** Digits only, so "+62 812-3456" and "0812 3456" can be compared. */
const phoneKey = (phone) => {
  const digits = String(phone ?? '').replace(/\D/g, '')
  // Indonesian numbers: 0812… and +62812… are the same line.
  return digits.startsWith('62') ? digits.slice(2) : digits.replace(/^0/, '')
}

const asNumber = (v) => {
  if (v === undefined || v === null || v === '') return null
  const n = Number(String(v).replace(/[^\d.]/g, ''))
  return Number.isFinite(n) ? n : null
}

/**
 * One Maps link per place, whatever form it was copied in: the place id
 * (0x…:0x…) when the link carries one, else the link without its query,
 * fragment, "@lat,lng,zoom" view part and trailing slash, lower-cased.
 */
export function canonicalMapsUrl(url) {
  const s = String(url ?? '').trim()
  const placeId = /!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(s) ?? /[?&]ftid=(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(s)
  if (placeId) return `place:${placeId[1].toLowerCase()}`
  return s
    .replace(/[?#].*$/, '')
    .replace(/\/@[^/]*/, '')
    .replace(/\/data=.*$/, '')
    .replace(/\/+$/, '')
    .replace(/^https:\/\/www\./i, 'https://')
    .toLowerCase()
}

/**
 * The same business, already saved: by Maps link (in any form), by name +
 * phone, or by name + city. Do-not-contact rows are the reason this is
 * careful: a business that said no must never come back under another link.
 */
function findExisting(db, lead) {
  const canon = canonicalMapsUrl(lead.maps_url)
  const name = normalise(lead.name)
  const key = phoneKey(lead.phone)
  const city = normalise(lead.city)
  return (
    db
      .prepare('SELECT id, name, phone, city, maps_url, do_not_contact FROM businesses')
      .all()
      .find(
        (row) =>
          (canon && canonicalMapsUrl(row.maps_url) === canon) ||
          (key && phoneKey(row.phone) === key && normalise(row.name) === name) ||
          (city && normalise(row.city) === city && normalise(row.name) === name),
      ) ?? null
  )
}

/**
 * Saves one lead, or says why not. Never throws for a bad lead: the reason
 * goes back to the agent so it can fix the lead or skip the business.
 *
 * @returns {{ saved: true, id: number } | { saved: false, reason: string, id?: number }}
 */
export function saveLead(db, lead, now = new Date()) {
  const name = String(lead?.name ?? '').trim()
  if (!name) return { saved: false, reason: 'a lead needs the business name' }
  const mapsUrl = String(lead.maps_url ?? '').trim()
  if (!/^https:\/\/(www\.)?google\.[a-z.]+\/maps\/|^https:\/\/maps\.app\.goo\.gl\//i.test(mapsUrl)) {
    return { saved: false, reason: 'a lead needs its Google Maps link, so it can be checked and never saved twice' }
  }
  const websiteStatus = lead.website_status ?? 'none'
  if (!WEBSITE_STATUSES.includes(websiteStatus)) {
    return { saved: false, reason: `website status must be one of: ${WEBSITE_STATUSES.join(', ')}` }
  }
  // Version 1 offers websites to businesses without one (SRS 2.1). A business
  // with its own site is the owner's call, not the agent's.
  if (websiteStatus === 'has_website') {
    return { saved: false, reason: 'this business already has a website; version 1 skips it unless the owner says otherwise' }
  }
  const problem = benefitProblem(lead.benefit, lead.evidence)
  if (problem) return { saved: false, reason: problem }
  const language = lead.language ? String(lead.language).toLowerCase() : null
  if (language && !LANGUAGES.includes(language)) {
    return { saved: false, reason: `language must be one of: ${LANGUAGES.join(', ')}` }
  }

  const existing = findExisting(db, { ...lead, maps_url: mapsUrl })
  if (existing) {
    return {
      saved: false,
      id: existing.id,
      reason: existing.do_not_contact
        ? `${existing.name} is marked do not contact and is never saved again`
        : `${existing.name} is already saved`,
    }
  }

  const at = stamp(now)
  const id = Number(
    db
      .prepare(
        `INSERT INTO businesses (name, category, phone, address, city, rating, review_count, hours,
           maps_url, website_status, benefit, language, found_at, source_search)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        name,
        lead.category ?? null,
        lead.phone ?? null,
        lead.address ?? null,
        lead.city ?? null,
        asNumber(lead.rating),
        asNumber(lead.review_count),
        lead.hours ?? null,
        mapsUrl,
        websiteStatus,
        `${String(lead.benefit).trim()} (Evidence: ${String(lead.evidence).trim()})`,
        language,
        at,
        lead.source_search ?? null,
      ).lastInsertRowid,
  )
  db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'new_lead', ?, ?)").run(
    id,
    at,
    lead.source_search ? `found by search: ${lead.source_search}` : null,
  )
  return { saved: true, id }
}

/**
 * Leads with their current status, best opportunities first (LF-5): no
 * website before social-media-only, then most reviews, then highest rating.
 * Do-not-contact businesses are left out unless asked for by that status.
 */
export function listLeads(db, { status, city, limit = 20 } = {}) {
  const rows = db
    .prepare(
      `SELECT b.id, b.name, b.category, b.city, b.phone, b.rating, b.review_count,
              b.website_status, b.benefit, b.language, b.maps_url, b.do_not_contact,
              COALESCE(s.status, 'new_lead') AS status, s.changed_at
         FROM businesses b
         LEFT JOIN statuses s ON s.id = (
           SELECT id FROM statuses WHERE business_id = b.id
            ORDER BY changed_at DESC, id DESC LIMIT 1)
        ORDER BY CASE b.website_status WHEN 'none' THEN 0 WHEN 'social_only' THEN 1 ELSE 2 END,
                 COALESCE(b.review_count, 0) DESC, COALESCE(b.rating, 0) DESC, b.id`,
    )
    .all()
  const cityKey = normalise(city)
  return rows
    .filter((r) => (status ? r.status === status : !r.do_not_contact))
    .filter((r) => !cityKey || normalise(r.city) === cityKey)
    .slice(0, Math.min(100, Math.max(1, Number(limit) || 20)))
}

/**
 * Marks a business do-not-contact (INB-7, OUT-5). Permanent from the agents'
 * side: nothing here unmarks it, and saveLead refuses it from then on.
 */
export function markDoNotContact(db, id, note, now = new Date()) {
  const row = db.prepare('SELECT id, name, do_not_contact FROM businesses WHERE id = ?').get(Number(id))
  if (!row) return { marked: false, reason: 'no business with that id' }
  if (row.do_not_contact) return { marked: true, name: row.name, already: true }
  db.prepare('UPDATE businesses SET do_not_contact = 1 WHERE id = ?').run(row.id)
  db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'do_not_contact', ?, ?)").run(
    row.id,
    stamp(now),
    note ?? null,
  )
  return { marked: true, name: row.name }
}
