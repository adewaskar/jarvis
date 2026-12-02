/**
 * The automatic check for made-up claims (CLAUDE.md section 1: never lie).
 *
 * A demo may say only what the business's public listing says. This reads a
 * demo's visible text and lists every claim of a risky kind (praise, years,
 * prices, quotes, testimonials, numbers) that the saved facts do not back.
 * It cannot prove a page honest; it catches the usual inventions so the
 * owner sees them before a client does.
 */
import { siteBrief } from './sitebrief.mjs'
import { PRAISE, praiseTest } from './praise.mjs'

/** Words that introduce a testimonial or a customer quote. */
const TESTIMONIAL = /testimon|kata (mereka|pelanggan)|what (our )?customers say|reviews? from|ulasan pelanggan kami|آراء العملاء|قالوا عنا/i

// A price is an amount next to a currency: "Rp 25.000", "25 ribu", "SAR 18",
// "18 ر.س", "١٨ ريال". The riyal sign needs its dot and a number beside it,
// or the letters ر and س inside ordinary words ("الرسمي") would count.
const PRICE = /(?:\bRp\.?\s?\d|\bIDR\s?\d|\$\s?\d|\bSAR\s?\d|\d\s?SAR\b|\d\s?(?:ribu|rb|k)\b|[\d٠-٩]\s?(?:ر\.س|ريال)|(?:ر\.س\.?|ريال)\s?[\d٠-٩])/i
const YEAR = /\b(?:sejak|since|est\.?|didirikan|berdiri|منذ|تأسس)?\s*((?:19|20)\d{2})\b/gi
const NUMBER = /\d[\d.,]*\s*(?:\+|%|tahun|years?|pelanggan|customers?|cups?|cangkir|orang|سنة|عميل)?/gi
const QUOTE = /[“"«]([^”"»]{12,200})[”"»]/g

const fold = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')

const digitsOnly = (s) => String(s).replace(/[^\d]/g, '')

/**
 * Everything a demo is allowed to say for this lead: the facts block of its
 * code-written brief and every fixed caption the brief asks for (the banner,
 * the 3D page steps, the preview labels).
 */
export function allowedText(lead) {
  const brief = siteBrief(lead)
  const start = brief.indexOf('BEGIN FACTS')
  const facts = start >= 0 ? brief.slice(start) : ''
  const captions = [...brief.matchAll(/"([^"\n]{2,160})"/g)].map((m) => m[1])
  return fold([facts, ...captions, lead?.name, lead?.phone, lead?.address, lead?.hours].join('\n'))
}

/**
 * The claims in `pageText` that the facts do not back, as
 * [{ kind, text }], empty when nothing was found.
 */
export function unbackedClaims(pageText, lead) {
  // A copyright line ("© 2026") is the page's own year, not a claim, and a
  // web address ("…-demo-24657.netlify.app") is a name, not a number.
  const page = fold(pageText)
    .replace(/(?:©|\(c\)|copyright|hak cipta)\s*(?:19|20)\d{2}/g, ' ')
    .replace(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/g, ' ')
  const allowed = allowedText(lead)
  const allowedDigits = new Set((allowed.match(/\d[\d.,]*/g) ?? []).map(digitsOnly))
  // The phone number and the address number come in many spellings.
  for (const n of [lead?.phone, lead?.address]) for (const d of String(n ?? '').match(/\d+/g) ?? []) allowedDigits.add(d)
  const phone = digitsOnly(lead?.phone ?? '')
  allowedDigits.add(phone)
  // The local spelling (+62 812… written 0812…) is the same number.
  for (const code of ['62', '966', '971', '20', '962', '965', '974', '968', '973']) {
    if (phone.startsWith(code)) {
      const local = `0${phone.slice(code.length)}`
      allowedDigits.add(local)
      for (const d of String(lead.phone).replace(/^\+?\s*\d+/, '0').match(/\d+/g) ?? []) allowedDigits.add(d)
      break
    }
  }
  const found = []
  const add = (kind, text) => {
    const t = String(text).trim()
    if (t && !found.some((f) => f.kind === kind && f.text === t)) found.push({ kind, text: t })
  }

  for (const word of PRAISE) {
    const has = praiseTest(word)
    if (has(page) && !has(allowed)) add('praise', word)
  }
  if (TESTIMONIAL.test(page) && !TESTIMONIAL.test(allowed)) add('testimonial', page.match(TESTIMONIAL)[0])
  if (PRICE.test(page)) add('price', page.match(PRICE)[0])
  for (const m of page.matchAll(YEAR)) {
    if (!allowedDigits.has(m[1])) add('year', m[0])
  }
  for (const m of page.matchAll(QUOTE)) {
    if (!allowed.includes(m[1].trim())) add('quote', m[1])
  }
  for (const m of page.matchAll(NUMBER)) {
    const raw = m[0].trim()
    const d = digitsOnly(raw)
    const counted = /[+%]|[a-zا-ي]/.test(raw.replace(/^[\d.,\s]+/, ''))
    // Small bare numbers are layout (steps, "3D", "24/7"); a count, a
    // percentage or anything from 100 up is a claim.
    if (!counted && Number(d) < 100) continue
    if (/^(?:19|20)\d{2}$/.test(d)) continue // years are judged above
    if (allowedDigits.has(d) || [...allowedDigits].some((a) => a.length >= 6 && a.includes(d))) continue
    add('number', raw)
  }
  return found
}

/** A short report for the agent and the owner. */
export function claimsReport(pageText, lead) {
  const claims = unbackedClaims(pageText, lead)
  if (!claims.length) return { clean: true, claims, summary: 'No unbacked claims found.' }
  return {
    clean: false,
    claims,
    summary:
      'These are on the page but not in the saved facts. Remove each one, or report it to the owner: ' +
      claims.map((c) => `${c.kind}: "${c.text}"`).join('; '),
  }
}

/** The visible text of a built demo's pages (tags, styles and entities removed). */
export function htmlText(html) {
  return String(html ?? '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&[a-z#0-9]+;/gi, ' ')
}
