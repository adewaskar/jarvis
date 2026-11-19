import { stamp } from './clock.mjs'
import { praiseIn } from './praise.mjs'

/** A highlight that says it comes from reviews. */
const REVIEW_BACKED = /\d+\s*(ulasan|reviews?|مراجع|تقييم)|disebut|menurut (ulasan|pengunjung)|reviewers?|pengulas|according to reviews|يذكر|حسب (المراجعات|التقييمات)/i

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

// ---------------------------------------------------------------------------
// WhatsApp reach: offers go out on WhatsApp only, so a business whose only
// number is a landline cannot be offered anything, and no work is done for it.
// ---------------------------------------------------------------------------

/** Country code → the first digit(s) of a mobile number there. */
const MOBILE_START = {
  62: /^8/, // Indonesia
  966: /^5/, // Saudi Arabia
  971: /^5/, // UAE
  20: /^1/, // Egypt
  962: /^7/, // Jordan
  965: /^[569]/, // Kuwait
  974: /^[3567]/, // Qatar
  968: /^[79]/, // Oman
  973: /^3/, // Bahrain
}

/**
 * 'mobile', 'landline', 'none' (no number) or 'unknown' (a country or format
 * this does not know: then nothing is blocked, the owner judges).
 */
export function phoneKind(phone, language = null) {
  const raw = String(phone ?? '').trim()
  let digits = raw.replace(/\D/g, '')
  if (!digits) return 'none'
  if (!raw.startsWith('+') && digits.startsWith('0')) {
    // A local number. Only Indonesian local numbers are read: 08… is mobile,
    // 021… and other area codes are landlines.
    if (language && language !== 'id') return 'unknown'
    digits = `62${digits.slice(1)}`
  }
  for (const code of Object.keys(MOBILE_START).sort((a, b) => b.length - a.length)) {
    if (digits.startsWith(code)) return MOBILE_START[code].test(digits.slice(code.length)) ? 'mobile' : 'landline'
  }
  return 'unknown'
}

/** Why no work is done for this lead because WhatsApp cannot reach it, or null. */
export function whatsappProblem(lead) {
  const kind = phoneKind(lead?.phone, lead?.language)
  if (kind === 'landline') {
    return `${lead.name}'s number (${lead.phone}) is a landline, which WhatsApp cannot reach; it is skipped unless the owner finds a mobile number`
  }
  if (kind === 'none') return `${lead.name} has no phone number saved, so WhatsApp cannot reach it; it is skipped unless the owner finds one`
  return null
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
  // Saved, so it is never searched and judged again, but no work follows.
  const reach = whatsappProblem({ name, phone: lead.phone, language })
  return reach ? { saved: true, id, no_whatsapp: true, note: `${reach}. Do not collect details for it.` } : { saved: true, id }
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
              COALESCE(s.status, 'new_lead') AS status, s.changed_at,
              (SELECT public_url FROM demos WHERE business_id = b.id AND public_url IS NOT NULL
                ORDER BY id DESC LIMIT 1) AS demo_url
         FROM businesses b
         LEFT JOIN statuses s ON s.id = (
           SELECT id FROM statuses WHERE business_id = b.id
            ORDER BY id DESC LIMIT 1)
        ORDER BY CASE b.website_status WHEN 'none' THEN 0 WHEN 'social_only' THEN 1 ELSE 2 END,
                 COALESCE(b.review_count, 0) DESC, COALESCE(b.rating, 0) DESC, b.id`,
    )
    .all()
  const cityKey = normalise(city)
  return rows
    .filter((r) => (status ? r.status === status : !r.do_not_contact))
    .filter((r) => !cityKey || normalise(r.city) === cityKey)
    .map((r) => ({ ...r, whatsapp: whatsappProblem(r) ? 'no' : 'yes' }))
    // Leads WhatsApp cannot reach go last: they are kept, not worked on.
    .sort((a, b) => (a.whatsapp === 'no') - (b.whatsapp === 'no'))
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

// ---------------------------------------------------------------------------
// Details for the demo: photos, favourites, features, highlights
// ---------------------------------------------------------------------------

/** Google's place-photo addresses, the only photos a demo may use. */
const PLACE_PHOTO = /^https:\/\/lh\d\.googleusercontent\.com\/(gps-cs-s|p|gps-proxy)\/[A-Za-z0-9_\-/]+$/

/**
 * On an Arabic site, a note in brackets written in Latin letters ("(quiet,
 * calm location repeatedly praised)") is the agent's translation for the
 * owner, not text for the client's page, so it is dropped.
 */
const arabicOnly = (items, language) => {
  const list = Array.isArray(items) ? items : items ? [items] : []
  if (language !== 'ar') return list
  return list.map((s) => String(s).replace(/\s*\(([^)]*)\)/g, (all, inner) => (/[A-Za-z]/.test(inner) && !/[؀-ۿ]/.test(inner) ? '' : all)))
}

/** Short lines only: a favourite is a dish or a drink, not a paragraph. */
const cleanList = (items, { max, maxChars }) =>
  [...new Set((Array.isArray(items) ? items : items ? [items] : []).map((s) => String(s).replace(/\s+/g, ' ').trim()))]
    .filter((s) => s && s.length <= maxChars)
    .slice(0, max)

/**
 * Saves what the demo shows beyond the basics, all of it seen on the
 * business's own Maps listing (SRS 1.4: nothing invented):
 *   photos      listing photo addresses (size suffix removed), up to 12
 *   favourites  dishes or drinks the menu marks popular or reviewers praise, up to 8
 *   features    amenities from the listing or reviews (dine-in, prayer room…), up to 10
 *   highlights  short true facts from reviews, in the client's language, up to 4
 *   hours       the weekly schedule, replacing a "right now" status saved earlier
 * Replaces the details saved before, so a second visit can correct the first.
 */
export function saveLeadDetails(db, leadId, input) {
  const lead = db.prepare('SELECT id, name, phone, language, do_not_contact FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { saved: false, reason: 'no lead with that id' }
  if (lead.do_not_contact) return { saved: false, reason: `${lead.name} is marked do not contact` }
  const reach = whatsappProblem(lead)
  if (reach) return { saved: false, reason: reach }

  const photos = cleanList(input?.photos, { max: 12, maxChars: 600 }).map((u) => u.replace(/=[^/]*$/, ''))
  const rejected = photos.filter((u) => !PLACE_PHOTO.test(u))
  if (rejected.length) {
    return { saved: false, reason: 'photos must be Google Maps place photos (lh3.googleusercontent.com/gps-cs-s/…), from chrome_page_photos' }
  }
  const details = {
    photos,
    // A favourite is shown as a name, so a note in brackets ("(marked Popular
    // on the menu)") is research, not something for the client's site.
    favourites: cleanList(
      (Array.isArray(input?.favourites) ? input.favourites : input?.favourites ? [input.favourites] : []).map((s) =>
        String(s).replace(/\s*\([^)]*\)\s*/g, ' '),
      ),
      { max: 8, maxChars: 40 },
    ),
    features: cleanList(arabicOnly(input?.features, lead.language), { max: 10, maxChars: 40 }),
    highlights: cleanList(arabicOnly(input?.highlights, lead.language), { max: 4, maxChars: 120 }),
  }
  // Praise is a fact only as "reviewers say so": a highlight with a praise
  // word must say who says it ("disebut dalam 12 ulasan"), or it is left out.
  const unbacked = details.highlights.filter((h) => praiseIn(h) && !REVIEW_BACKED.test(h))
  if (unbacked.length) {
    return {
      saved: false,
      reason:
        `these highlights praise the business without saying who says so: ${unbacked.map((h) => `"${h}"`).join(', ')}. ` +
        'Say how many reviews say it (for example "disebut dalam 12 ulasan"), or leave them out',
    }
  }
  if (!details.photos.length && !details.favourites.length && !details.features.length && !details.highlights.length) {
    return { saved: false, reason: 'nothing to save: give photos, favourites, features or highlights' }
  }
  db.prepare('UPDATE businesses SET details = ? WHERE id = ?').run(JSON.stringify(details), lead.id)
  const hours = String(input?.hours ?? '').trim()
  if (hours) db.prepare('UPDATE businesses SET hours = ? WHERE id = ?').run(hours.slice(0, 300), lead.id)
  return {
    saved: true,
    name: lead.name,
    counts: Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v.length])),
  }
}

/** The saved details, always with every list present. */
export function leadDetails(lead) {
  let parsed = {}
  try {
    parsed = JSON.parse(lead?.details ?? '{}') ?? {}
  } catch {
    parsed = {}
  }
  const list = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [])
  return {
    photos: list(parsed.photos),
    favourites: list(parsed.favourites),
    features: list(parsed.features),
    highlights: list(parsed.highlights),
  }
}
