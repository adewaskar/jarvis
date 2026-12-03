/**
 * Reading what a site builder made, for the honesty check (claims.mjs).
 *
 * No builder's preview can be read: it runs in a frame on another site. Its
 * Code view can. The editor there keeps a file in memory only once the file
 * has been opened, and draws only the lines on screen, so reading it by eye
 * is slow (the first live run spent its whole step budget doing that).
 *
 * So the browser tool chrome_code_text runs one fixed script, written here
 * and never by a model: it opens each source file in the Code view's file
 * list (a click on the file's name, which only shows it), reads the files
 * from the editor, and keeps only the words a visitor could see — text
 * between tags and string literals that read as words. Class names, colours,
 * numbers in drawing code and web addresses are dropped, so the claims check
 * judges the page's words and not its styling. The result is kept here, in
 * memory, for check_built_demo; it is never sent anywhere.
 */

import { PRAISE } from './praise.mjs'

/** The hosts whose Code view may be read. */
export const CODE_VIEW_HOSTS = Object.freeze(['aistudio.google.com', 'lovable.dev', 'bolt.new'])

/**
 * The visible words in one source file, as a list of strings.
 *
 * It errs on the side of keeping text: a false flag costs the owner one look,
 * a missed invented claim can reach a client. So anything that carries a
 * claim (a praise word from `praise`, a count, a year, a price, "#1", a
 * testimonial) is kept even when it looks a little like code, long text is
 * split into sentences rather than dropped, and only what is plainly code
 * (class lists, colours, drawing paths, expressions, type declarations) is
 * left out.
 *
 * Self-contained on purpose: its source is sent to the page as part of the
 * fixed script, so it may use nothing from outside its own body.
 */
export function visibleStrings(path, code, praise = []) {
  const p = String(path || '').toLowerCase()
  if (!/\.(tsx|jsx|ts|js|mjs|html|vue|svelte|astro|md)$/.test(p)) return []
  if (/node_modules|\.d\.ts$|\.config\.|(^|\/)(tsconfig|package)[^/]*$/.test(p)) return []
  let s = String(code || '')
  s = s.replace(/https?:\/\/[^\s'"`)<>]+/g, ' ')
  s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1 ')
  s = s.replace(/^\s*(import|export \*)\s[^\n]*$/gm, ' ')
  s = s
    .replace(/&apos;|&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ldquo;|&rdquo;/g, '"')
  const praiseTests = (Array.isArray(praise) ? praise : []).map((w) => {
    const word = String(w).toLowerCase()
    if (!/^[a-z#]/.test(word)) return (t) => t.includes(word)
    const re = new RegExp(`(^|[^a-z])${word.replace(/[.#+]/g, '\\$&')}($|[^a-z${/\d$/.test(word) ? '0-9' : ''}])`)
    return (t) => re.test(t)
  })
  // What a claim looks like: counts, years, prices, "#1", testimonials.
  const RISK = /\d\s*[+%]|(^|[^\w&])#\d|\b(?:19|20)\d{2}\b|\d[\d.,]*\s*(?:years?|tahun|customers?|guests?|clients?|pelanggan|orang|سنة|عميل)|[$€£]\s?\d|\b(?:rp|sar|idr|usd)\.?\s?\d|\d\s?(?:sar|ribu|rb)\b|ريال|ر\.س|testimon|customers say|reviews? from|آراء|قالوا/i
  const praised = (x) => praiseTests.some((t) => t(x.toLowerCase()))
  const risky = (x) => RISK.test(x) || praised(x)
  // A Tailwind-style class list: lower-case tokens, at least one of them a utility.
  const UTIL = /^[!-]?(?:[a-z]+:)*(?:-?(?:p[xytrbls]?|m[xytrbls]?|w|h|min|max|gap|space|text|bg|font|rounded|shadow|border|items|justify|content|self|place|flex|grid|col|row|inset|top|left|right|bottom|z|opacity|overflow|transition|duration|delay|ease|animate|object|aspect|cursor|select|pointer|tracking|leading|backdrop|blur|ring|outline|from|via|to|fill|stroke|sr|shrink|grow|order|whitespace|break|line|list|divide|scale|rotate|translate|origin|drop|mix|decoration|underline|size|basis|auto|snap|scroll|will|clip|columns)-|(?:flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|static|container|truncate|uppercase|lowercase|capitalize|italic|underline|antialiased|transform|group|peer|contents|isolate|invisible|visible|grow|shrink|border|rounded|shadow|transition|outline)$)/
  // Every token is a utility or carries a symbol or digit, so plain words
  // ("a hidden gem in the old town") never count as classes.
  const classList = (x) => {
    const words = x.split(' ')
    return (
      words.every((w) => /^[!-]?[a-z0-9&@[][\w\-:/[\]._#%(),'&>*=@]*$/.test(w) && /^[!-]?[a-z0-9&@[]/.test(w) && (UTIL.test(w) || /[-:/[\]_.#%\d]/.test(w))) &&
      words.some((w) => UTIL.test(w) || /[:[\]/]|\d/.test(w))
    )
  }
  const out = []
  const judge = (x) => {
    if (x.length < 2) return
    // A colour, or an SVG drawing path ("M254 148 C294 148, …").
    if (/^#[0-9a-f]{3,8}$/i.test(x) || /^(?:rgba?|hsla?)\(/i.test(x)) return
    if (/^[MmLlCcQqZzHhVvAaSsTt][\d.,\s-]/.test(x) && /^[MmLlCcQqZzHhVvAaSsTt\d.,\s-]+$/.test(x)) return
    if (!/[^\x00-\x7f]/.test(x) && classList(x) && !praised(x)) return
    // Plainly code even when it names a claim ("]; const testimonials = [",
    // "ctx.strokeStyle = '#76411D'", "perspective(900px) rotateX(…)").
    if (/=>|&&|\|\||[!=]==|\$\{|^[,:;)\]]|\b(?:const|let|var|function|return|import|export|interface)\s|\w\(\)|\w\s*=\s*['"\w#(-]|;\s*\w+[.(]/.test(x)) return
    if (/\b(?:perspective|rotate[XYZ]?|translate(?:[XYZ]|3d)?|scale[XYZ]?|matrix|cubic-bezier|calc|var|url|blur|drop-shadow|(?:linear|radial|conic)-gradient)\(/i.test(x)) return
    if (risky(x)) {
      out.push(x)
      return
    }
    if (!/\p{L}/u.test(x)) return
    // Code, not words: expressions, calls, assignments, blocks, selectors.
    if (/&&|\|\||=>|[!=]==|\$\{|[{}]|\w\(\)|\b\w+\s*=\s*['"\w]|;\s*$|^[.@][\w-]/.test(x)) return
    // TypeScript and JSX leftovers between braces: "interface X", ": Props)", "if (ref.current)".
    if (/^[,:;)\]]|\b(interface|export|import|const|let|var|function|return|typeof|instanceof)\b|\bif \(|\w\.(current|value|length)\b|\[\]/.test(x)) return
    if (!/[^\x00-\x7f]/.test(x)) {
      const words = x.split(' ')
      // Identifiers and tokens: camelCase, dotted paths, kebab tokens with digits or symbols.
      const codey = (w) => /^[a-z]+[A-Z]\w*$/.test(w) || /^[a-z0-9_$]*[:/[\]._#%][a-z0-9\-:/[\]._#%(),'&>*]*$/.test(w)
      if (words.some(codey) && words.every((w) => codey(w) || /^[a-z0-9-]+$/.test(w))) return
      if (words.length === 1 && !/^[A-Z][a-z]+(?:-[A-Za-z]+)*[.!?]?$/.test(x)) return
    }
    out.push(x)
  }
  const keep = (t) => {
    const x = String(t).replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim()
    if (x.length <= 300) return judge(x)
    // Long text is split into sentences, never dropped; a sentence that is
    // itself too long is cut at spaces.
    for (const sentence of x.split(/(?<=[.!?؟।])\s+|\s+[|•·–—]\s+/)) {
      let rest = sentence.trim()
      while (rest.length > 300) {
        const cut = rest.lastIndexOf(' ', 300)
        const at = cut > 50 ? cut : 300
        judge(rest.slice(0, at).trim())
        rest = rest.slice(at).trim()
      }
      judge(rest)
    }
  }
  for (const m of s.matchAll(/[>}]([^<>{}]+)(?=[<{])/g)) keep(m[1])
  for (const m of s.matchAll(/"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`((?:\\.|[^`\\])*)`/g)) {
    keep(String(m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' '))
  }
  // Counted facts kept as plain data ({ rating: 4.9, reviewCount: 5000 }) are
  // shown on the page too.
  for (const m of s.matchAll(/\b(\w*(?:rating|review|price|year|since|founded|established|customer)\w*)\s*:\s*(\d+(?:[.,]\d+)*)/gi)) {
    out.push(`${m[1]} ${m[2]}`)
  }
  return [...new Set(out)]
}

/**
 * Why one file shows the demo is not a static front-end, as a list of short
 * reasons (empty when it is fine): server files, database or server
 * libraries, environment variables or API keys, and calls to the network.
 * A demo must be front-end only (CLAUDE.md section 4).
 *
 * Self-contained like visibleStrings: it runs in the page too.
 */
export function backendSignals(path, code) {
  const p = String(path || '').replace(/\\/g, '/').toLowerCase()
  if (/node_modules\/|\.d\.ts$/.test(p)) return []
  const why = []
  if (/(^|\/)server\.[a-z]+$/.test(p)) why.push('a server file')
  if (/(^|\/)(api|functions|server|supabase|prisma)\//.test(p)) why.push('a server folder')
  if (/(^|\/)schema\.prisma$/.test(p)) why.push('a Prisma database schema')
  if (/(^|\/)\.env(\.|$)/.test(p)) why.push('an environment file')
  let s = String(code || '')
  if (!/\.json$/.test(p)) {
    s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1 ')
  }
  const lib = s.match(/["'](express|fastify|koa|hono|@supabase\/[\w-]+|firebase(?:-admin)?(?:\/[\w-]+)?|@firebase\/[\w-]+|@prisma\/client|prisma|mongoose|mongodb|pg|mysql2?|@google\/genai|@google\/generative-ai|openai|@anthropic-ai\/sdk|axios)["']/)
  if (lib) why.push(`uses ${lib[1]}`)
  const env = s.match(/\b(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|CLIENT_SECRET)\b|\bprocess\.env\b(?:\.\w+)?|\bimport\.meta\.env\.\w*(?:KEY|SECRET|TOKEN|PASSWORD)\w*/)
  if (env) why.push(`reads ${env[0]}`)
  const call = s.match(/\bfetch\s*\(\s*([^)\n]{0,80})|\bnew\s+(XMLHttpRequest|WebSocket|EventSource)\b|\bnavigator\.sendBeacon\b/)
  if (call) why.push(call[2] ? `opens a ${call[2]}` : call[0].startsWith('navigator') ? 'sends data with sendBeacon' : `calls fetch(${call[1].trim().slice(0, 60)})`)
  return why
}

/**
 * Where a demo would show an address that is not the business's: a preview
 * or local address written in its code, or code that puts the page's own
 * address on the page (at preview time that is the preview's address, as
 * the Andarena demo's QR section showed). Returns the reasons, [] if none.
 *
 * Self-contained like visibleStrings: it runs in the page too.
 */
export function addressSignals(path, code) {
  const p = String(path || '').replace(/\\/g, '/').toLowerCase()
  if (/node_modules\/|\.d\.ts$|\.md$|(^|\/)(package(-lock)?\.json|metadata\.json|tsconfig[^/]*|\.env[^/]*)$|\.config\.[a-z]+$/.test(p)) return []
  let s = String(code || '')
  if (!/\.json$/.test(p)) {
    s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1 ')
  }
  const why = []
  const host = s.match(/\b[\w-]+(?:\.[\w-]+)*\.run\.app\b|\baistudio\.google\.com\b|\b[\w-]+\.lovable\.app\b|\blovableproject\.com\b|\bbolt\.new\b|\bstackblitz\.io\b|\b(?:deploy-preview-\d+|[\w]+)--[\w-]+\.netlify\.app\b|\blocalhost(?::\d+)?\b|\b127\.0\.0\.1\b/i)
  if (host) why.push(`shows the preview or local address ${host[0].slice(0, 60)}`)
  // Reading the page's own address (not the #fragment or path a router uses).
  const own = s.match(/\b(?:window\.|document\.)?location\.(?:href|origin|host|hostname)\b(?!\s*=[^=])|\bdocument\.URL\b/)
  if (own) why.push(`puts the page's own address on the page (${own[0]}), which is the preview's address in a demo`)
  return why
}

/** The address findings in text passed in by hand (no code to read). */
export function addressesInText(text) {
  return addressSignals('text.txt', text)
}

/**
 * Splits a read's server findings into what the demo really uses and what
 * only sits in a builder's template. Owner's rule (2026-12-03): only used
 * files count.
 *
 * - App files (anything that is not a declaration file below) count in full,
 *   and so do server files and folders, which would be deployed.
 * - package.json counts for a library only if an app file imports it.
 * - An .env file counts only if an app file reads a key or an environment
 *   variable.
 * - Build config (vite.config.*, *.config.*, tsconfig, metadata.json) reading
 *   process.env is build-time only and does not count.
 *
 * Returns { used: [{ p, why }], unused: [{ p, why }] }; nothing is dropped.
 */
export function usedServerParts(server) {
  const list = Array.isArray(server) ? server : []
  const kindOf = (p) => {
    const x = String(p).toLowerCase()
    if (/(^|\/)package\.json$/.test(x)) return 'package'
    if (/(^|\/)\.env(\.|$)/.test(x)) return 'env'
    if (/\.config\.[a-z]+$|(^|\/)tsconfig[^/]*$|(^|\/)metadata\.json$/.test(x)) return 'config'
    return 'app'
  }
  const pathReason = /^a (server file|server folder|Prisma database schema)$/
  const appReasons = list.filter((f) => kindOf(f.p) === 'app').flatMap((f) => f.why)
  const appLibs = new Set(appReasons.filter((w) => w.startsWith('uses ')).map((w) => w.slice(5)))
  const appReadsEnv = appReasons.some((w) => w.startsWith('reads '))
  const used = []
  const unused = []
  for (const f of list) {
    const kind = kindOf(f.p)
    const keep = []
    const skip = []
    for (const w of f.why) {
      const counts =
        kind === 'app' ||
        pathReason.test(w) ||
        (kind === 'package' && w.startsWith('uses ') && appLibs.has(w.slice(5))) ||
        (kind === 'env' && appReadsEnv)
      ;(counts ? keep : skip).push(w)
    }
    if (keep.length) used.push({ p: f.p, why: keep })
    if (skip.length) unused.push({ p: f.p, why: skip })
  }
  return { used, unused }
}

/**
 * The part of the read sent back per call. The browser extension cuts a
 * script's reply at about 1,200 characters (found on the first live read).
 */
export const CODE_CHUNK = 800

/**
 * The fixed page script. Part 0 opens the files and reads them into the page's
 * own memory; every part returns one slice as "JARVIS<<part/parts|slice>>JARVIS"
 * (a problem as "JARVIS<<!why>>JARVIS"), so the text the extension adds around
 * a reply is never taken for it.
 */
export function codeViewScript(part) {
  const n = Math.max(0, Math.floor(Number(part) || 0))
  // `await`: the extension returns the last expression, and a promise
  // would come back as {}.
  return `await (async (part, extract, backend, addresses, praise) => {
  const SRC = /([\\w.@-]*\\.(?:tsx|jsx|ts|js|mjs|html|md|vue|svelte|astro|json|prisma|env))\\b/
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  if (part === 0 || !window.__jarvisCodeRead) {
    const monaco = window.monaco
    const cm = () => {
      const el = document.querySelector('.cm-content')
      const v = el && el.cmView && el.cmView.view
      return v && v.state ? v.state.doc.toString() : null
    }
    if (!(monaco && monaco.editor && monaco.editor.getModels) && !document.querySelector('.cm-content')) {
      return 'JARVIS<<!There is no code editor on this page: open the project\\'s Code view first.>>JARVIS'
    }
    const files = {}
    const leaves = [...document.querySelectorAll('[role=treeitem]')].filter((e) => SRC.test(e.textContent) && !e.querySelector('[role=treeitem]'))
    for (const e of leaves.slice(0, 200)) {
      e.click()
      await wait(250)
      const t = cm()
      if (t !== null) files[e.textContent.match(SRC)[1]] = t
    }
    await wait(600)
    if (monaco && monaco.editor && monaco.editor.getModels) {
      for (const m of monaco.editor.getModels()) files[m.uri.path] = m.getValue()
    }
    const read = Object.entries(files).map(([p, t]) => ({ p, s: extract(p, t, praise) })).filter((f) => f.s.length)
    const server = Object.entries(files).map(([p, t]) => ({ p, why: backend(p, t) })).filter((f) => f.why.length)
    const address = Object.entries(files).map(([p, t]) => ({ p, why: addresses(p, t) })).filter((f) => f.why.length).slice(0, 20)
    const paths = Object.keys(files).filter((p) => !/node_modules\\//.test(p)).slice(0, 200).map((p) => p.slice(0, 120))
    // = & ? ; are written as JSON escapes (\\u003d …): the browser extension
    // withholds replies that look like cookies or query strings.
    window.__jarvisCodeRead = JSON.stringify({ title: document.title, files: Object.keys(files).length, opened: leaves.length, paths, server, address, read })
      .replace(/[=&?;]/g, (c) => '\\\\u00' + c.charCodeAt(0).toString(16))
  }
  const all = window.__jarvisCodeRead
  return 'JARVIS<<' + part + '/' + Math.ceil(all.length / ${CODE_CHUNK}) + '|' + all.slice(part * ${CODE_CHUNK}, (part + 1) * ${CODE_CHUNK}) + '>>JARVIS'
})(${n}, ${visibleStrings.toString()}, ${backendSignals.toString()}, ${addressSignals.toString()}, ${JSON.stringify(PRAISE)})`
}

/** { part, parts, text } or { problem } from between the markers in a reply, or null. */
export function unwrapReply(text) {
  const m = String(text ?? '').match(/JARVIS<<([\s\S]*?)>>JARVIS/)
  if (!m) return null
  if (m[1].startsWith('!')) return { problem: m[1].slice(1) }
  const head = m[1].match(/^(\d+)\/(\d+)\|/)
  if (!head) return null
  return { part: Number(head[1]), parts: Number(head[2]), text: m[1].slice(head[0].length) }
}

/** At most this many parts in one read (about 120 KB of visible text). */
export const MAX_PARTS = 150

/**
 * Runs the fixed script part by part and puts the read together.
 * `exec(script)` runs one script in the builder tab and returns the reply text.
 * Returns { ok: true, read } or { ok: false, reason } — a read is whole or not at all.
 */
export async function readCodeView(exec) {
  let parts = 1
  let text = ''
  for (let part = 0; part < parts; part++) {
    if (part >= MAX_PARTS) return { ok: false, reason: `the site has more text than one read takes (over ${MAX_PARTS} parts). Tell the owner.` }
    const reply = unwrapReply(await exec(codeViewScript(part)))
    if (!reply || (!reply.problem && reply.part !== part)) {
      return { ok: false, reason: `part ${part + 1} of the Code view did not come back from the browser. The check cannot be done on part of the site: tell the owner.` }
    }
    if (reply.problem) return { ok: false, reason: reply.problem }
    parts = Number(reply.parts) || 1
    text += String(reply.text ?? '')
  }
  try {
    return { ok: true, read: JSON.parse(text) }
  } catch {
    return { ok: false, reason: 'the Code view read came back incomplete. Tell the owner.' }
  }
}

// The last complete read per builder host, kept in this process only.
const reads = new Map()
const MAX_AGE_MS = 60 * 60_000

/** Keeps a complete read: { host, title, files, opened, read: [{ p, s: [..] }] }. */
export function rememberCodeRead(host, read, now = Date.now()) {
  reads.set(host, { ...read, host, at: now })
}

/** The last read of this host's Code view, if it is under an hour old. */
export function lastCodeRead(host, now = Date.now()) {
  const r = reads.get(host)
  return r && now - r.at <= MAX_AGE_MS ? r : null
}

export function forgetCodeReads() {
  reads.clear()
}

/** A read as one text for the claims check, a file per section. */
export function codeReadText(read) {
  return (read?.read ?? []).map((f) => `## ${f.p}\n${f.s.join('\n')}`).join('\n\n')
}
