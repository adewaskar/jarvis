/**
 * The owner's settings, changed from the settings screen: daily limits, which
 * model JARVIS and each helper use, which helpers are on, and the sites where
 * JARVIS may click and type.
 *
 * Saved in the project's data/settings.json (on this laptop, out of git).
 * Every value is checked here, and the hard rules cannot be loosened from the
 * screen: at most 15 first messages a day (CLAUDE.md), and WhatsApp and
 * payment pages are refused by the browser guard whatever the site list says.
 *
 * Limits apply at once (read on every use); models, helpers and sites apply
 * when a job or a conversation starts (a page reload starts a new one).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_ACT_SITES, normalHost } from './browser-scope.mjs'
import { BUILDERS, DEFAULT_BUILDER_ORDER, normalOrder } from './builders.mjs'

/** CLAUDE.md section 2: at most 15 first messages a day. */
export const HARD_DAILY_FIRST_MESSAGES = 15

export const MAIN_MODELS = ['claude-sonnet-5-5', 'claude-opus-5', 'claude-haiku-5-5']
export const HELPER_MODELS = ['sonnet', 'haiku', 'opus']

export const DEFAULT_SETTINGS = Object.freeze({
  dailyFirstMessages: HARD_DAILY_FIRST_MESSAGES,
  newLeadsPerDay: 5,
  mainModel: null, // null: the bridge's default (JARVIS_MODEL or Sonnet 5.5)
  helperModels: {}, // agent → model; missing: the agent file's own model
  helpersOff: [],
  actSites: null, // null: DEFAULT_ACT_SITES (or JARVIS_BROWSER_ACT_SITES)
  builderOrder: null, // null: DEFAULT_BUILDER_ORDER (AI Studio, Lovable, Bolt, own)
})

let file = null
let cache = null

/** Which file holds the settings; called once by the bridge at start. */
export function useSettingsFile(path) {
  file = path
  cache = null
}

const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/
const NEVER = /(^|\.)(whatsapp\.(com|net)|wa\.me|paypal\.com|stripe\.com|pay\.google\.com|payments\.google\.com)$/

/** One site pattern, cleaned, or a reason it cannot be allowed. */
export function sitePattern(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const host = s.startsWith('*.') ? `*.${normalHost(s.slice(2))}` : normalHost(s)
  if (!SITE.test(host)) return { problem: `"${raw}" is not a site name like lovable.dev or *.lovable.app` }
  if (NEVER.test(host.replace(/^\*\./, ''))) return { problem: `${host} is never allowed: WhatsApp and payment pages are the owner's alone` }
  return { site: host }
}

/**
 * The settings with `patch` applied, or the first reason it cannot be.
 * @param {string[]} agentNames  the helpers that exist
 */
export function checkSettings(current, patch, agentNames = []) {
  const next = { ...current, helperModels: { ...current.helperModels }, helpersOff: [...current.helpersOff] }
  if ('dailyFirstMessages' in patch) {
    const n = Number(patch.dailyFirstMessages)
    if (!Number.isInteger(n) || n < 0 || n > HARD_DAILY_FIRST_MESSAGES) {
      return { problem: `first messages a day must be a whole number from 0 to ${HARD_DAILY_FIRST_MESSAGES} (the project rules' limit)` }
    }
    next.dailyFirstMessages = n
  }
  if ('newLeadsPerDay' in patch) {
    const n = Number(patch.newLeadsPerDay)
    if (!Number.isInteger(n) || n < 0 || n > 15) return { problem: 'new leads a day must be a whole number from 0 to 15' }
    next.newLeadsPerDay = n
  }
  if ('mainModel' in patch) {
    if (patch.mainModel !== null && !MAIN_MODELS.includes(patch.mainModel)) return { problem: `the main model must be one of ${MAIN_MODELS.join(', ')}` }
    next.mainModel = patch.mainModel
  }
  if ('helperModels' in patch) {
    for (const [agent, model] of Object.entries(patch.helperModels ?? {})) {
      if (!agentNames.includes(agent)) return { problem: `there is no helper called ${agent}` }
      if (model === null) delete next.helperModels[agent]
      else if (!HELPER_MODELS.includes(model)) return { problem: `a helper's model must be one of ${HELPER_MODELS.join(', ')}` }
      else next.helperModels[agent] = model
    }
  }
  if ('helpersOff' in patch) {
    const off = [...new Set(patch.helpersOff ?? [])]
    const unknown = off.find((a) => !agentNames.includes(a))
    if (unknown) return { problem: `there is no helper called ${unknown}` }
    next.helpersOff = off
  }
  if ('actSites' in patch) {
    if (patch.actSites === null) next.actSites = null
    else {
      const sites = []
      for (const raw of patch.actSites ?? []) {
        const r = sitePattern(raw)
        if (r.problem) return { problem: r.problem }
        if (!sites.includes(r.site)) sites.push(r.site)
      }
      next.actSites = sites
    }
  }
  if ('builderOrder' in patch) {
    // The demo builders, first choice first. Only known builders; "own" (our
    // build_demo) is always put last and cannot be removed, so a demo can
    // always be made (builders.mjs).
    if (patch.builderOrder === null) next.builderOrder = null
    else {
      const unknown = (patch.builderOrder ?? []).find((b) => !BUILDERS[String(b ?? '').toLowerCase()])
      if (unknown !== undefined) return { problem: `there is no demo builder called ${unknown}` }
      next.builderOrder = normalOrder(patch.builderOrder)
    }
  }
  return { settings: next }
}

/** The saved settings over the defaults. A broken file is ignored, not fatal. */
export function currentSettings() {
  if (cache) return cache
  let saved = {}
  try {
    if (file && existsSync(file)) saved = JSON.parse(readFileSync(file, 'utf8')) ?? {}
  } catch {
    saved = {}
  }
  // Re-check what was read: a hand-edited file gets no further than the screen.
  const r = checkSettings({ ...DEFAULT_SETTINGS }, saved, Object.keys(saved.helperModels ?? {}).concat(saved.helpersOff ?? []))
  cache = Object.freeze(r.settings ?? { ...DEFAULT_SETTINGS })
  return cache
}

/** Saves a change from the settings screen. */
export function updateSettings(patch, agentNames) {
  const r = checkSettings(currentSettings(), patch ?? {}, agentNames)
  if (r.problem) return { saved: false, reason: r.problem }
  if (!file) return { saved: false, reason: 'the settings file is not set' }
  mkdirSync(dirname(file), { recursive: true })
  // Written to a side file first, so a crash never leaves half a file.
  writeFileSync(`${file}.tmp`, `${JSON.stringify(r.settings, null, 2)}\n`, 'utf8')
  renameSync(`${file}.tmp`, file)
  cache = Object.freeze(r.settings)
  return { saved: true, settings: cache }
}

/** Today's first-message limit: the setting, never above the project rules' 15. */
export const dailyFirstMessageLimit = () => Math.min(HARD_DAILY_FIRST_MESSAGES, currentSettings().dailyFirstMessages)
export const newLeadsPerDay = () => currentSettings().newLeadsPerDay

/** The sites JARVIS may act on now. */
export const actSitesNow = (fallback = DEFAULT_ACT_SITES) => currentSettings().actSites ?? fallback

/** The demo builders to try, first choice first, always ending with "own". */
export const builderOrderNow = () => normalOrder(currentSettings().builderOrder ?? DEFAULT_BUILDER_ORDER)

/** The project's helpers with the owner's model choices, without the ones switched off. */
export function agentsNow(agents) {
  const s = currentSettings()
  return Object.fromEntries(
    Object.entries(agents)
      .filter(([name]) => !s.helpersOff.includes(name))
      .map(([name, def]) => [name, s.helperModels[name] ? { ...def, model: s.helperModels[name] } : def]),
  )
}
