/**
 * The build watcher (Step 3): after the Site Maker has sent the brief, this
 * watches the builder tab in plain code — no model, so it costs nothing to run
 * — and tells the owner when the demo is ready, or why it stopped.
 *
 * While the builder works, the watcher only reads: the page text, and a fixed
 * read-only script that sizes up the preview frame. No click, no typing.
 *
 * Finished means all three: the builder's own "working" signs are gone, the
 * preview has loaded, and nothing changed across two checks in a row (after
 * the builder was seen working at least once, so an old preview is never
 * mistaken for the new one). Then, and only then, it reads the Code view, runs
 * the honesty and static checks, takes the phone screenshots, records the
 * demo, and says one sentence to the owner.
 *
 * It stops and tells the owner instead when the builder shows an error, asks
 * a question, runs out of quota (recorded with builder_out_of_quota, as the
 * Site Maker does), the tab is closed, or it takes over 12 minutes. It never
 * fixes anything, never publishes, and never starts a build again.
 */
import { BUILDERS, projectName } from './builders.mjs'
import { builderBrief } from './sitebrief.mjs'
import { textOf, demoLinkProblem } from './browser-scope.mjs'
import { readCodeView, rememberCodeRead } from './codeview.mjs'
import { builderOutOfQuota, checkBuiltDemo, finishDemo } from './demostart.mjs'
import { PHONE_HEIGHT, PHONE_UNDO_SCRIPT, PHONE_WIDTH, SHOTS, pngFromReply, phoneViewScript, saveScreens, scriptReply, leadFolderName } from './screens.mjs'

export const WATCH_LIMIT_MS = 12 * 60_000

/**
 * The fixed script that puts the whole brief into the builder's prompt box at
 * once, as a paste, and never sends it: typing it sent Lovable only the first
 * paragraph, because a line break is Return there. Uses the focused text box,
 * or the only one on the page; refuses a box that already has text. Returns
 * "JARVIS<<{ok, chars, want}>>JARVIS" or a problem.
 */
export function putBriefScript(brief) {
  return `await (async (text) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const out = (o) => 'JARVIS<<' + JSON.stringify(o) + '>>JARVIS'
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 40 && r.height > 15 }
  const editable = (e) => e && (e.tagName === 'TEXTAREA' || e.isContentEditable)
  let box = editable(document.activeElement) ? document.activeElement : null
  if (box && box.isContentEditable) box = box.closest('[contenteditable]:not([contenteditable="false"])') || box
  if (!box) {
    const all = [...document.querySelectorAll('textarea, [contenteditable]:not([contenteditable="false"])')].filter(visible)
    if (all.length !== 1) return out({ problem: all.length ? 'there is more than one text box: click the prompt box first' : 'there is no prompt box on this page' })
    box = all[0]
  }
  const current = () => (box.tagName === 'TEXTAREA' ? box.value : box.innerText) || ''
  if (current().trim()) return out({ problem: 'the prompt box already has text in it: nothing was added' })
  box.focus()
  if (box.tagName === 'TEXTAREA') {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    set.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    await wait(400)
    if (!current().trim()) document.execCommand('insertText', false, text)
  }
  await wait(600)
  const flat = (s) => s.replace(/\\s+/g, ' ').trim()
  const got = flat(current())
  const want = flat(text)
  const whole = got.includes(want.slice(0, 80)) && got.includes(want.slice(-80))
  return out({ ok: whole, chars: got.length, want: want.length })
})(${JSON.stringify(String(brief))})`
}
/** Between checks: 20 to 30 seconds. */
export const checkGap = (random = Math.random) => 20_000 + Math.floor(random() * 10_000)

/**
 * The builders' own signs, from Phase A and the first live runs. "Working"
 * signs are looked for only near the end of the page text; the rest only in
 * what came after the brief, so the brief's own words never count.
 */
export const SIGNS = Object.freeze({
  working: /\b(Generating|Thinking|Working on it|Building|Running for \d|Writing code|Applying changes|Planning|Analy[sz]ing|Loading preview|Starting preview|Installing)\b/,
  quota: /out of (credits|tokens|quota)|ran out of credits|no credits left|quota (exceeded|reached|limit)|rate limit|resource[_ ]exhausted|daily (token )?limit|token limit|limit reached|upgrade (to|your plan) to continue|\b429\b/i,
  error: /something went wrong|an error (occurred|has occurred)|failed to (generate|build|compile|start|load|run)|build failed|internal (server )?error|unexpected error|please try again/i,
  question: /\?\s*$|would you like|do you want|should i\b|shall i\b|let me know (if|which|whether)|can you (confirm|clarify|tell me)|please (confirm|clarify|choose|provide)/i,
  // A builder's own question form, waiting for an answer (Lovable, first live run 2026-12-03).
  waiting: /\b\d+ questions? waiting\b|\bYour answer(?:…|\.\.\.)/i,
  // A builder saying its reply is complete (Lovable).
  replied: /\bResponse ready\b/,
})

/**
 * The chat part of a builder page: Lovable's text after its chat (the
 * notification offer, the prompt box, rotating tips such as "Add payments to
 * your app") changes on every look, so it is cut off before comparing.
 */
export function chatPart(pageText) {
  const text = String(pageText ?? '')
  const cuts = [/\nGet notified when Lovable finishes\b/, /\nAsk Lovable(?:\.\.\.|…)/].map((re) => text.search(re)).filter((i) => i >= 0)
  return cuts.length ? text.slice(0, Math.min(...cuts)) : text
}

/** A brief or page line without list numbers, bullets and markdown, as builders show it. */
const plainLine = (s) => String(s).replace(/^\s*(?:\d+[a-z]?\.|[-*•>]|#+)\s+/gm, '').replace(/[*`#>]/g, '').replace(/\s+/g, ' ').trim()

/**
 * Did the whole brief reach the builder's chat? Compares the brief's lines
 * (not the photo and link addresses, which builders show differently) with the
 * page. 'whole': at least 90% are there (AI Studio showed 44 of 45 on the
 * lead 6 run); 'cut': the first line is there but not the rest (Lovable showed
 * 1 of 45: the first line break had sent it); 'unknown': the brief is not on
 * the page at all. Returns { verdict, found, total }.
 */
export function briefArrival(pageText, brief) {
  const lines = String(brief ?? '').split('\n').map(plainLine).filter((l) => l.length >= 20 && !/https?:\/\//.test(l))
  const page = String(pageText ?? '').split('\n').map(plainLine).join(' ')
  const found = lines.filter((l) => page.includes(l)).length
  if (!lines.length || !page.includes(lines[0])) return { verdict: 'unknown', found, total: lines.length }
  return { verdict: found >= Math.ceil(lines.length * 0.9) ? 'whole' : 'cut', found, total: lines.length }
}

/** The page text after the brief (the builder's own words), or the last part of the page. */
export function afterBrief(pageText, brief) {
  const text = String(pageText ?? '')
  const lines = String(brief ?? '').split('\n').map((l) => l.trim()).filter((l) => l.length >= 20)
  for (const line of lines.reverse()) {
    const at = text.lastIndexOf(line)
    if (at >= 0) return text.slice(at + line.length)
  }
  return text.slice(-1500)
}

/** The read-only script that sizes up the preview frame (no address is returned). */
export const PREVIEW_STATE_SCRIPT = `await (async () => {
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const frames = [...document.querySelectorAll('iframe')].map((f) => f.getBoundingClientRect()).filter((r) => r.width > 150 && r.height > 150)
  const busy = [...document.querySelectorAll('[aria-busy="true"],[role=progressbar]')].some(visible)
  return 'JARVIS<<' + JSON.stringify({ preview: frames.length > 0, busy }) + '>>JARVIS'
})()`

/**
 * One check, judged: 'quota' | 'error' | 'ready' | 'question' | 'working'.
 * `state` carries what earlier checks saw: { lastText, same, seenWork }.
 */
export function judge({ pageText, brief, preview, busy }, state) {
  const chat = chatPart(pageText)
  const own = afterBrief(chat, brief)
  const end = own.slice(-600)
  const same = state.lastText !== null && state.lastText === chat
  // "Loading preview" stays up when nothing was built: once the builder says
  // its reply is ready, it no longer counts as working.
  const sign = end.match(SIGNS.working)?.[0]
  const working = busy || Boolean(sign && !(sign === 'Loading preview' && SIGNS.replied.test(own)))
  const next = { lastText: chat, same: same ? state.same + 1 : 0, seenWork: state.seenWork || working || (state.lastText !== null && !same) }
  if (SIGNS.quota.test(own)) return { verdict: 'quota', words: own.match(SIGNS.quota)[0], state: next }
  if (SIGNS.waiting.test(own)) {
    // The builder's own question form: it is waiting, whatever else shows.
    const q = own.split('\n').map((l) => l.trim()).filter((l) => /\?$/.test(l)).pop()
    return { verdict: 'question', words: (q ?? own.match(SIGNS.waiting)[0]).slice(-200), state: next }
  }
  if (!working && SIGNS.error.test(own)) return { verdict: 'error', words: own.match(SIGNS.error)[0], state: next }
  if (!working && preview && next.same >= 1 && next.seenWork) return { verdict: 'ready', state: next, asked: SIGNS.question.test(end.slice(-400)) }
  if (!working && !preview && next.same >= 2 && next.seenWork && SIGNS.question.test(end.slice(-400))) {
    return { verdict: 'question', words: end.trim().slice(-200), state: next }
  }
  return { verdict: 'working', state: next }
}

/** { url, title } of a tab from a tabs_context reply, or null when it is gone. */
export function tabInfo(reply, tabId) {
  for (const block of reply?.result?.content ?? []) {
    if (block?.type !== 'text') continue
    try {
      const tab = (JSON.parse(block.text)?.availableTabs ?? []).find((t) => Number(t.tabId) === Number(tabId))
      if (tab) return { url: tab.url ?? null, title: tab.title ?? '' }
    } catch {
      /* prose */
    }
  }
  return null
}

/** The project's own address, without its query (?showCode=…) or fragment. */
export function projectAddress(url) {
  try {
    const u = new URL(url)
    const clean = `${u.origin}${u.pathname}`
    return demoLinkProblem(clean) ? null : clean
  } catch {
    return null
  }
}

/** The project's name as the builder shows it in the tab title. */
export const titleName = (title) => String(title ?? '').replace(/\s*[|–—-]\s*(Google AI Studio|Lovable|Bolt)\s*$/i, '').trim()

/** Opening and leaving the Code view in each builder. */
const CODE_TOGGLE = (label) => `await (async () => {
  const want = ${JSON.stringify(label)}
  const el = [...document.querySelectorAll('button,[role=tab],[role=radio],a')].find((e) => (e.getAttribute('aria-label') || e.textContent || '').trim() === want)
  if (!el) return 'JARVIS<<!There is no "' + want + '" toggle on this page.>>JARVIS'
  el.click()
  await new Promise((r) => setTimeout(r, 4000))
  return 'JARVIS<<{}>>JARVIS'
})()`
export const CODE_VIEW = Object.freeze({
  aistudio: { open: { url: (u) => `${u}?showCode=true` }, close: { url: (u) => u } },
  lovable: { open: { script: CODE_TOGGLE('Code') }, close: { script: CODE_TOGGLE('Preview') } },
  bolt: { open: { script: CODE_TOGGLE('Code') }, close: { script: CODE_TOGGLE('Preview') } },
})

/**
 * The phone screenshots in one tab that shows a builder's preview, at
 * approximate places (see PREVIEW_SCROLL). Returns { pngs, how, problem }.
 */
export async function phoneShots({ browser, sleep }, tabId) {
  const run = async (script) => scriptReply(textOf(await browser('javascript_tool', { tabId, action: 'javascript_exec', text: script })))
  const pngs = []
  const how = []
  try {
    const area = await run(phoneViewScript())
    if (!area || area.problem) return { pngs, how, problem: area?.problem ?? 'the phone view did not come back from the browser' }
    const middle = [area.x + Math.round(area.w / 2), area.y + Math.round(area.h / 2)]
    for (const shot of SHOTS) {
      // A builder's preview is another site: neither its sections nor its
      // address can be reached from the builder page (tried live on AI
      // Studio), so the preview is scrolled like a visitor would: picture 2 one
      // phone screen down, picture 3 at the end of the page.
      const ticks = PREVIEW_SCROLL[shot.n]
      if (ticks) await browser('computer', { tabId, action: 'scroll', coordinate: middle, scroll_direction: ticks < 0 ? 'up' : 'down', scroll_amount: Math.min(10, Math.abs(ticks)) })
      for (let left = Math.abs(ticks) - 10; left > 0; left -= 10) {
        await browser('computer', { tabId, action: 'scroll', coordinate: middle, scroll_direction: ticks < 0 ? 'up' : 'down', scroll_amount: Math.min(10, left) })
      }
      // The mouse arrow moves off the preview, so it is not in the picture.
      await browser('computer', { tabId, action: 'hover', coordinate: [area.x + area.w + 40, area.y + 10] })
      await sleep(1500)
      how.push(PREVIEW_PLACE[shot.n])
      const reply = await browser('computer', { tabId, action: 'zoom', region: [area.x, area.y, area.x + area.w, area.y + area.h] })
      const png = pngFromReply(reply)
      if (!png) return { pngs, how, problem: `picture ${shot.n} did not come back from the browser` }
      pngs.push(png)
    }
  } finally {
    await run(PHONE_UNDO_SCRIPT).catch(() => null)
  }
  return { pngs, how, problem: null }
}

/** Wheel ticks before each picture (up first, to start from the top), and what each shows. */
export const PREVIEW_SCROLL = Object.freeze({ 1: -60, 2: 5, 3: 60 })
const PREVIEW_PLACE = { 1: 'top', 2: 'one screen down', 3: 'end of the page' }

/** Phone screenshots need a window at least this tall (CSS px), else none are saved. */
export const MIN_WINDOW_HEIGHT = 780
/** How long the watcher waits for the owner to make Chrome taller. */
export const TALL_WAIT_MS = 2 * 60 * 1000
export const TOO_SMALL = 'Chrome is too small for phone screenshots — maximize it.'
/** Read-only: the tab's window height. */
export const WINDOW_HEIGHT_SCRIPT = 'await Promise.resolve("JARVIS<<" + JSON.stringify({ h: innerHeight }) + ">>JARVIS")'

/** The tab's height: from the page, or from a screenshot's size where the page runs no script. */
export async function windowHeight(browser, tabId) {
  try {
    const r = scriptReply(textOf(await browser('javascript_tool', { tabId, action: 'javascript_exec', text: WINDOW_HEIGHT_SCRIPT })))
    if (r && Number(r.h) > 0) return Number(r.h)
  } catch {
    // The page may refuse scripts (our own phone page does): use the screenshot.
  }
  const size = textOf(await browser('computer', { tabId, action: 'screenshot' })).match(/\((\d+)x(\d+)/)
  return size ? Number(size[2]) : 0
}

/**
 * Before any picture: is Chrome tall enough? If not, the owner is told
 * (TOO_SMALL, on the jobs tray and out loud) and the window is checked again
 * every 15 seconds for up to 2 minutes. Never resizes anything itself.
 * Returns { ok, h }.
 */
export async function waitForTallWindow({ browser, sleep, now = () => Date.now() }, tabId, { onStep = () => {}, say = () => {}, cancelled = () => false } = {}) {
  let h = await windowHeight(browser, tabId)
  if (h >= MIN_WINDOW_HEIGHT) return { ok: true, h }
  onStep(`${TOO_SMALL} (${h} px tall, needs ${MIN_WINDOW_HEIGHT})`)
  say(TOO_SMALL)
  const started = now()
  while (now() - started < TALL_WAIT_MS && !cancelled()) {
    await sleep(15000)
    h = await windowHeight(browser, tabId)
    if (h >= MIN_WINDOW_HEIGHT) return { ok: true, h }
  }
  return { ok: false, h }
}

const tooSmallProblem = (h) =>
  `Chrome's window was ${h} px tall, under the ${MIN_WINDOW_HEIGHT} px phone screenshots need, and was not made taller within 2 minutes, so no pictures were saved.`

/** Is this tab on the builder's own site? Returns its info, or a reason. */
async function builderTab(browser, builder, tabId) {
  const b = BUILDERS[builder]
  if (!b?.host) return { problem: 'that is not a site builder' }
  const tab = tabInfo(await browser('tabs_context_mcp', {}), tabId)
  if (!tab) return { problem: 'that tab is not open' }
  let host = null
  try {
    host = new URL(tab.url).hostname
  } catch {
    host = null
  }
  if (host !== b.host) return { problem: `that tab is not on ${b.name} (${b.host})` }
  return { tab, b }
}

/**
 * put_brief: the lead's brief, from code, into the builder's prompt box, unsent.
 * Returns { ok, message }.
 */
export async function putBrief({ db, browser }, { leadId, builder, tabId }) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { ok: false, message: 'There is no lead with that id.' }
  const where = await builderTab(browser, builder, tabId)
  if (where.problem) return { ok: false, message: `Nothing was put in: ${where.problem}.` }
  const { brief } = builderBrief(lead, builder)
  const r = scriptReply(textOf(await browser('javascript_tool', { tabId: Number(tabId), action: 'javascript_exec', text: putBriefScript(brief) })))
  if (!r) return { ok: false, message: 'The browser did not answer, so it is not known whether the brief is in the box. Look with a screenshot before anything else.' }
  if (r.problem) return { ok: false, message: `Nothing was put in: ${r.problem}.` }
  if (!r.ok) return { ok: false, message: `The brief did not go into the box whole (${r.chars} of ${r.want} characters). Do not send it: stop and tell the owner.` }
  return { ok: true, message: `The whole brief (${r.want} characters) is in the ${where.b.name} prompt box, not sent yet. Send it now (Return, or the send button).` }
}

/**
 * brief_sent: after sending, did the whole brief reach the builder's chat,
 * and what is the project called there? Returns { ok, message }.
 */
export async function briefSent({ db, browser }, { leadId, builder, tabId }) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { ok: false, message: 'There is no lead with that id.' }
  const where = await builderTab(browser, builder, tabId)
  if (where.problem) return { ok: false, message: `Not checked: ${where.problem}.` }
  const { brief, projectName: wanted } = builderBrief(lead, builder)
  const a = briefArrival(chatPart(textOf(await browser('get_page_text', { tabId: Number(tabId) }))), brief)
  const shown = titleName(where.tab.title)
  const name = shown ? `The tab is titled "${where.tab.title}".` : 'The tab title does not show the project name yet.'
  if (a.verdict === 'whole') return { ok: true, message: `The whole brief reached ${where.b.name} (${a.found} of ${a.total} lines found in its chat). ${name} Now call watch_build.` }
  if (a.verdict === 'cut') {
    return { ok: false, message: `The brief did NOT arrive whole in ${where.b.name}: only ${a.found} of ${a.total} lines are in its chat, so it was probably sent early. Do not resend or answer anything, do not call watch_build: stop and tell the owner exactly this. ${name}` }
  }
  return { ok: false, message: `The brief is not in ${where.b.name}'s chat yet (it may still be loading). Wait 10 seconds and call brief_sent once more; if it is still not there, stop and tell the owner. ${name} The project should be named "${wanted}".` }
}

/** The one sentence the owner hears. */
export function readyLine({ name, builderName, check, screens, recorded }) {
  const parts = []
  if (!check) parts.push('not checked')
  else {
    if (!check.static) parts.push('not static, flagged for you')
    parts.push(check.clean ? 'clean' : `${check.claims.length} possible invented ${check.claims.length === 1 ? 'claim' : 'claims'} flagged for you`)
  }
  const shots = screens ? `${screens} screenshot${screens === 1 ? '' : 's'} on the approval screen` : 'no screenshots'
  return `The ${name} demo is ${recorded ? 'ready' : 'finished but not recorded'} in ${builderName}: ${parts.join(', ')}, ${shots}.`
}

/**
 * Watches one build. deps: { db, projectDir, browser(name, args), sleep(ms),
 * now(), random(), order, continueIn(leadId, builder) }.
 * Returns { report, speak, failed }.
 */
export async function watchBuild(deps, { leadId, builder, tabId }, { onStep = () => {}, say = () => {}, cancelled = () => false } = {}) {
  const { db, browser, sleep, now = () => Date.now(), random = Math.random } = deps
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  const b = BUILDERS[builder]
  if (!lead || !b || builder === 'own') return { failed: true, report: 'There was no such lead or site builder to watch.', speak: null }
  const name = projectName(lead).replace(/^\d+\s+/, '').replace(/\s+demo$/i, '')
  const brief = builderBrief(lead, builder).brief
  const stop = (report, speak) => ({ failed: true, report, speak })
  const started = now()
  let state = { lastText: null, same: 0, seenWork: false }
  let checks = 0
  let outcome = null
  let cut = 0
  let arrival = null
  for (;;) {
    if (cancelled()) return { failed: false, report: 'Stopped by the owner.', speak: null }
    if (now() - started > WATCH_LIMIT_MS) {
      return stop(`The ${b.name} build of ${lead.name} took over 12 minutes, so the watcher stopped. The tab is left open as it is.`, `The ${name} build in ${b.name} is taking over 12 minutes, sir. I have stopped watching it; it needs your look.`)
    }
    const tab = tabInfo(await browser('tabs_context_mcp', {}), tabId)
    if (!tab) return stop(`The ${b.name} tab for ${lead.name} was closed, so the build could not be watched.`, `The ${b.name} tab for the ${name} demo was closed, sir, so I stopped watching it.`)
    const pageText = textOf(await browser('get_page_text', { tabId }))
    const frame = scriptReply(textOf(await browser('javascript_tool', { tabId, action: 'javascript_exec', text: PREVIEW_STATE_SCRIPT }))) ?? {}
    checks += 1
    if (!arrival || arrival.verdict !== 'whole') {
      arrival = briefArrival(chatPart(pageText), brief)
      cut = arrival.verdict === 'cut' ? cut + 1 : 0
    }
    const j = judge({ pageText, brief, preview: Boolean(frame.preview), busy: Boolean(frame.busy) }, state)
    state = j.state
    // A cut brief: stop when seen twice, or at once if the builder already
    // answered it (the cut, not its question, is what the owner needs to know).
    if (cut >= 2 || (cut >= 1 && j.verdict !== 'working')) {
      const asked = j.verdict === 'question' ? ` ${b.name} then asked: "${j.words}".` : ''
      return stop(
        `The brief did not arrive whole in ${b.name} for ${lead.name}: only ${arrival.found} of ${arrival.total} lines are in its chat, so it was probably sent early.${asked} Nothing was answered or resent; the tab is left as it is.`,
        `The brief for the ${name} demo did not arrive whole in ${b.name}, sir, so it cannot build it properly. I have left it as it is for you.`,
      )
    }
    onStep(`check ${checks}: ${j.verdict === 'working' ? (state.seenWork ? 'still building' : 'waiting for the builder to start') : j.verdict}`)
    if (j.verdict !== 'working') {
      outcome = { ...j, tab }
      break
    }
    await sleep(checkGap(random))
  }
  const minutes = Math.max(1, Math.round((now() - started) / 60_000))

  if (outcome.verdict === 'quota') {
    const r = await builderOutOfQuota(deps.db, deps.projectDir, { lead_id: lead.id, builder, note: outcome.words, project_url: projectAddress(outcome.tab.url) }, { order: deps.order })
    if (!r.ok) return stop(`${b.name} ran out (${outcome.words}), but switching failed: ${r.reason}.`, `${b.name} ran out while building the ${name} demo, sir, and switching failed. It needs your look.`)
    if (r.next?.started && r.next.builder !== 'own') deps.continueIn?.(lead.id, r.next.builder)
    return stop(`${r.message} (${b.name} said: "${outcome.words}".)`, `${r.message.replace(/\.$/, '')}, sir.`)
  }
  if (outcome.verdict === 'error') {
    return stop(`${b.name} showed an error while building ${lead.name}: "${outcome.words}". Nothing was retried or changed.`, `${b.name} showed an error on the ${name} demo, sir. I have left it as it is for you.`)
  }
  if (outcome.verdict === 'question') {
    return stop(`${b.name} stopped to ask something while building ${lead.name}: "${outcome.words}". Nothing was answered.`, `${b.name} is asking a question about the ${name} demo, sir. It is waiting for you.`)
  }

  // Ready: the checks, the screenshots, the record.
  onStep('reading the code for the checks')
  const address = projectAddress(outcome.tab.url)
  const lines = [`${b.name} finished ${lead.name} after about ${minutes} min (${checks} checks).`]
  if (outcome.asked) lines.push('Its last reply ends with a question or suggestion; nothing was answered.')
  let check = null
  if (!address) lines.push('The project address could not be read, so the code was not checked.')
  else {
    const view = CODE_VIEW[builder]
    if (view.open.url) await browser('navigate', { tabId, url: view.open.url(address) })
    else await browser('javascript_tool', { tabId, action: 'javascript_exec', text: view.open.script })
    await sleep(8000)
    const got = await readCodeView(async (script) => textOf(await browser('javascript_tool', { tabId, action: 'javascript_exec', text: script })))
    if (!got.ok) lines.push(`The Code view could not be read: ${got.reason}`)
    else {
      rememberCodeRead(b.host, got.read)
      const r = checkBuiltDemo(deps.db, { lead_id: lead.id, builder })
      if (!r.ok) lines.push(`Not checked: ${r.reason}`)
      else {
        check = r
        lines.push(r.static ? 'Static: yes.' : `NOT STATIC (flag ${r.staticFlagId}): ${r.notStatic}`)
        lines.push(r.clean ? 'Claims check: clean.' : `Claims flagged (flag ${r.flagId}): ${r.summary}`)
        if (r.unusedServer) lines.push(`Not counted (template files the app does not use): ${r.unusedServer}`)
      }
    }
    if (view.close.url) await browser('navigate', { tabId, url: view.close.url(address) })
    else await browser('javascript_tool', { tabId, action: 'javascript_exec', text: view.close.script })
    await sleep(10000)
  }

  let recorded = false
  if (address) {
    const fin = finishDemo(deps.db, { lead_id: lead.id, builder, project_url: address, project_name: titleName(outcome.tab.title) || null })
    // An upgrade of a demo that was already recorded has no row being built.
    const already = !fin.ok && deps.db.prepare("SELECT id FROM demos WHERE business_id = ? AND template = ? AND state = 'built'").get(lead.id, builder) && !/not a static/.test(fin.reason)
    recorded = fin.ok || Boolean(already)
    lines.push(fin.ok ? `Recorded as built: ${address}` : already ? `Already recorded as built: ${address}` : `Not recorded as built: ${fin.reason}`)
  }

  let screens = 0
  const tall = await waitForTallWindow(deps, tabId, { onStep, say, cancelled })
  let shots = { pngs: [], how: [], problem: tooSmallProblem(tall.h) }
  if (tall.ok) {
    onStep('taking the phone screenshots')
    shots = await phoneShots(deps, tabId)
  }
  const row = deps.db.prepare("SELECT id FROM demos WHERE business_id = ? AND template = ? AND state IN ('started', 'built') ORDER BY id DESC LIMIT 1").get(lead.id, builder)
  if (shots.pngs.length && row) {
    const saved = saveScreens(deps.db, deps.projectDir, lead, row.id, shots.pngs)
    screens = saved.length
    lines.push(`Screenshots (${shots.how.join(', ')}): ${saved.join(', ')}.`)
  }
  if (shots.problem) lines.push(`Screenshots stopped: ${shots.problem}`)
  lines.push('Nothing was published, sent or changed in the project.')
  const ready = readyLine({ name, builderName: b.name, check, screens, recorded })
  return { failed: false, report: lines.join('\n'), speak: tall.ok ? ready : `${ready} Chrome was too small for the screenshots, sir.` }
}

/**
 * Our own builder's demo, at phone width from the bridge's local preview:
 * one tab of our own, three pictures, closed again.
 * deps: { db, projectDir, browser, sleep, phoneBase } where phoneBase is
 * http://localhost:<port>/demo-phone.
 */
export async function ownScreens(deps, leadId, ctx = {}) {
  const { db, browser, sleep } = deps
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  const row = lead && db.prepare("SELECT id FROM demos WHERE business_id = ? AND (template IS NULL OR template NOT IN ('aistudio', 'lovable', 'bolt')) ORDER BY id DESC LIMIT 1").get(lead.id)
  if (!row) return { ok: false, reason: 'there is no demo of our own builder for that lead' }
  const created = await browser('tabs_create_mcp', {})
  const tabId = Number(textOf(created).match(/tab(?:\s*id|Id)?["\s:]+(\d{3,})/i)?.[1])
  if (!tabId) return { ok: false, reason: 'no browser tab could be opened' }
  const pngs = []
  try {
    for (const shot of SHOTS) {
      const section = shot.n === 1 ? '' : shot.n === 2 ? 'menu' : 'contact'
      await browser('navigate', { tabId, url: `${deps.phoneBase}/${encodeURIComponent(leadFolderName(lead))}/${section ? `?s=${section}` : ''}` })
      await sleep(2500)
      // The page runs no script (demos-http.mjs), so the window's height is
      // read from a screenshot's reply ("captured screenshot (739x454, …)").
      if (shot.n === 1) {
        const tall = await waitForTallWindow(deps, tabId, ctx)
        if (!tall.ok) return { ok: false, tooSmall: true, reason: tooSmallProblem(tall.h) }
      }
      const size = textOf(await browser('computer', { tabId, action: 'screenshot' })).match(/\((\d+)x(\d+)/)
      const h = Math.min(PHONE_HEIGHT, size ? Number(size[2]) : 600)
      await browser('computer', { tabId, action: 'hover', coordinate: [PHONE_WIDTH + 40, 10] })
      const reply = await browser('computer', { tabId, action: 'zoom', region: [0, 0, PHONE_WIDTH, h] })
      const png = pngFromReply(reply)
      if (!png) return { ok: false, reason: `picture ${shot.n} did not come back from the browser` }
      pngs.push(png)
    }
  } finally {
    await browser('tabs_close_mcp', { tabId }).catch(() => null)
  }
  return { ok: true, saved: saveScreens(db, deps.projectDir, lead, row.id, pngs) }
}
