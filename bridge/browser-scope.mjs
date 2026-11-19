/**
 * Where JARVIS may click and type in the owner's Chrome.
 *
 * The bridge's original rule was all or nothing: no acting tools at all, or
 * (with writes) clicking anywhere, in a browser signed in to mail and banking.
 * The Lead Agents owner needs JARVIS to work inside site builders (Lovable and
 * similar) and to search Google, and nothing else. So acting is scoped to a
 * list of sites, and two kinds of page are refused whatever the setting:
 *
 *   WhatsApp  — the owner presses Send on every client message (CLAUDE.md 2),
 *               and in a chat a click or an Enter can send.
 *   Payments  — billing, upgrade, checkout and subscription pages, and payment
 *               providers, so a credit or plan is never bought by an agent.
 */

/**
 * The default list. An entry matches that exact host and its "www."; a
 * leading "*." also matches every subdomain. google.com is exact on purpose:
 * accounts.google.com and pay.google.com are not search.
 */
export const DEFAULT_ACT_SITES = [
  'lovable.dev',
  '*.lovable.app',
  'bolt.new',
  '*.bolt.new',
  'v0.app',
  'v0.dev',
  'google.com',
]

/** Never clicked or typed in, whatever the list or the write setting says. */
const NEVER_HOSTS = [/(^|\.)whatsapp\.com$/i, /(^|\.)paypal\.com$/i, /(^|\.)stripe\.com$/i, /^pay\.google\.com$/i, /^payments\.google\.com$/i]

/**
 * Words that mean selling, anywhere in the address: path, query or fragment
 * (a billing dialog can live at ?view=billing or #upgrade without a new path).
 */
const PAYMENT_WORDS =
  /(^|[/?#&=._-])(billing|pricing|checkout|upgrade|subscribe|subscription|subscriptions|payment|payments|plans?|purchase|buy|credits|topup|top-up)([/?#&=._-]|$)/i

/** Reads JARVIS_BROWSER_ACT_SITES: unset = the default list, "none" or "" = off. */
export function actSitesFrom(value) {
  if (value === undefined) return [...DEFAULT_ACT_SITES]
  const v = String(value).trim()
  if (!v || v.toLowerCase() === 'none') return []
  return v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

/** Lower-case, without a trailing dot: "web.whatsapp.com." is web.whatsapp.com. */
export const normalHost = (host) => String(host ?? '').toLowerCase().replace(/\.+$/, '')

function hostMatches(host, entry) {
  const h = normalHost(host).replace(/^www\./, '')
  if (entry.startsWith('*.')) {
    const base = entry.slice(2)
    return h === base || h.endsWith(`.${base}`)
  }
  return h === entry.replace(/^www\./, '')
}

/**
 * Why an action may not happen on the page at `url`, or null when it may.
 * `allowWrites` (the old full switch) lifts the site list, never the two
 * permanent refusals.
 */
export function actionProblem(url, { allowWrites = false, actSites = [] } = {}) {
  let page
  try {
    page = new URL(String(url ?? ''))
  } catch {
    return 'the page address could not be read, so nothing is clicked or typed'
  }
  if (!/^https?:$/.test(page.protocol)) return 'clicking and typing only happen on web pages'
  const host = normalHost(page.hostname)
  if (NEVER_HOSTS.some((re) => re.test(host))) {
    return host.includes('whatsapp')
      ? 'JARVIS never clicks or types in WhatsApp: the owner reads and sends every message'
      : 'JARVIS never acts on payment sites'
  }
  if (PAYMENT_WORDS.test(`${page.pathname}${page.search}${page.hash}`)) {
    return 'this is a billing, upgrade or checkout page: only the owner acts here'
  }
  if (allowWrites) return null
  if (!actSites.some((entry) => hostMatches(host, entry))) {
    return `clicking and typing are only allowed on: ${actSites.join(', ') || 'no sites'}`
  }
  return null
}

/** The URL of a tab, from a tabs_context reply; null when it is not listed. */
export function tabUrl(reply, tabId) {
  const blocks = reply?.result?.content
  if (!Array.isArray(blocks)) return null
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    try {
      const parsed = JSON.parse(block.text)
      const tab = (parsed?.availableTabs ?? []).find((t) => Number(t.tabId) === Number(tabId))
      if (tab?.url) return tab.url
    } catch {
      /* the prose blocks: not needed, the JSON one carries the url */
    }
  }
  return null
}

/** Demo links a builder agent may record: the builders' own hosts and free hosts. */
const DEMO_HOSTS = ['*.lovable.app', 'lovable.dev', '*.bolt.new', 'bolt.new', '*.vercel.app', 'v0.app', 'v0.dev', '*.netlify.app', '*.github.io']

export function demoLinkProblem(url) {
  let u
  try {
    u = new URL(String(url ?? ''))
  } catch {
    return 'that is not a web address'
  }
  if (u.protocol !== 'https:') return 'a demo link must start with https://'
  if (!DEMO_HOSTS.some((entry) => hostMatches(u.hostname, entry))) {
    return `a demo link must be on ${DEMO_HOSTS.join(', ')}`
  }
  return null
}

// ---------------------------------------------------------------------------
// What is clicked and typed
// ---------------------------------------------------------------------------

/**
 * Controls only the owner presses: spending, publishing, signing in and
 * connecting integrations. Read from the element's own label (its accessible
 * name), because a builder's upgrade dialog or an embedded checkout does not
 * change the page address.
 */
const OWNER_ONLY_LABEL =
  /\b(upgrade|buy|purchase|subscribe|subscription|pay|payment|checkout|billing|credits?|top[ -]?up|pricing|publish|deploy|go live|share|invite|sign ?in|log ?in|sign ?up|register|connect|supabase|github|delete|remove project|transfer)\b/i

export function labelProblem(label) {
  const m = OWNER_ONLY_LABEL.exec(String(label ?? ''))
  return m ? `"${m[0]}" is a control only the owner uses (spending, publishing, signing in or integrations)` : null
}

/** A run of 13 to 19 digits, with spaces or dashes between them. */
const DIGIT_RUN = /(\+?)((?:\d[ -]?){12,18}\d)/g

/** The checksum every payment card number passes (Luhn). */
function luhn(digits) {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

/**
 * Card numbers are never typed by an agent. A run of 13 to 19 digits that
 * passes the card checksum is refused; a number written with a leading "+"
 * is a phone number and is let through.
 */
export function typedProblem(text) {
  for (const m of String(text ?? '').matchAll(DIGIT_RUN)) {
    if (m[1] === '+') continue
    const digits = m[2].replace(/\D/g, '')
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'card or account numbers are never typed by an agent'
  }
  return null
}

/** A Google Maps place page: the only page chrome_page_photos reads. */
export function isMapsPlace(url) {
  try {
    const u = new URL(String(url ?? ''))
    const host = normalHost(u.hostname).replace(/^www\./, '')
    // google.com, google.co.id, google.com.sa, google.de: nothing after the
    // country part, so google.com.evil.com is not Google.
    const google = /^google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host)
    return u.protocol === 'https:' && google && u.pathname.startsWith('/maps/place/')
  } catch {
    return false
  }
}

/** All the text in an extension reply. */
export function textOf(reply) {
  const blocks = reply?.result?.content
  return Array.isArray(blocks) ? blocks.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : ''
}

/** The id of the tab a tabs_create reply opened, or null. */
export function newTabId(reply) {
  const text = textOf(reply)
  try {
    const parsed = JSON.parse(text.split('\n')[0])
    if (typeof parsed?.tabId === 'number') return parsed.tabId
  } catch {
    /* prose: read below */
  }
  const m = /tab(?:\s*id|Id)?["\s:]+(\d{3,})/i.exec(text)
  return m ? Number(m[1]) : null
}
