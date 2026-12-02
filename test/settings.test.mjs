import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  actSitesNow,
  agentsNow,
  checkSettings,
  currentSettings,
  dailyFirstMessageLimit,
  DEFAULT_SETTINGS,
  newLeadsPerDay,
  sitePattern,
  updateSettings,
  useSettingsFile,
} from '../bridge/settings.mjs'
import { clearRefusals, onRefusal, recentRefusals, reportRefusal } from '../bridge/refusals.mjs'

const NAMES = ['lead-finder', 'builder', 'outreach']
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'lead-settings-')), 'data', 'settings.json')

test('the project rules\' limits cannot be loosened from the screen', () => {
  assert.match(checkSettings(DEFAULT_SETTINGS, { dailyFirstMessages: 16 }).problem, /0 to 15/)
  assert.match(checkSettings(DEFAULT_SETTINGS, { dailyFirstMessages: 2.5 }).problem, /whole number/)
  assert.equal(checkSettings(DEFAULT_SETTINGS, { dailyFirstMessages: 5 }).settings.dailyFirstMessages, 5)
  assert.match(checkSettings(DEFAULT_SETTINGS, { newLeadsPerDay: -1 }).problem, /0 to 15/)
})

test('WhatsApp and payment pages can never be added to the clicking sites', () => {
  for (const s of ['web.whatsapp.com', '*.whatsapp.com', 'wa.me', 'www.paypal.com', 'checkout.stripe.com', 'pay.google.com']) {
    assert.match(sitePattern(s).problem, /never allowed/, s)
  }
  assert.equal(sitePattern('https://Lovable.dev/projects/x').site, 'lovable.dev')
  assert.equal(sitePattern('*.lovable.app').site, '*.lovable.app')
  assert.match(sitePattern('not a site').problem, /not a site name/)
  assert.match(checkSettings(DEFAULT_SETTINGS, { actSites: ['lovable.dev', 'web.whatsapp.com'] }).problem, /never allowed/)
})

test('models and helpers are checked against what exists', () => {
  assert.match(checkSettings(DEFAULT_SETTINGS, { mainModel: 'gpt-5' }).problem, /main model must be one of/)
  assert.match(checkSettings(DEFAULT_SETTINGS, { helperModels: { 'lead-finder': 'huge' } }, NAMES).problem, /must be one of sonnet, haiku, opus/)
  assert.match(checkSettings(DEFAULT_SETTINGS, { helpersOff: ['robot'] }, NAMES).problem, /no helper called robot/)
  const ok = checkSettings(DEFAULT_SETTINGS, { helperModels: { builder: 'haiku' }, helpersOff: ['outreach'] }, NAMES).settings
  const agents = agentsNow.call(null, { builder: { model: 'sonnet' }, outreach: { model: 'sonnet' }, 'lead-finder': { model: 'sonnet' } })
  // Without a settings file, agentsNow changes nothing.
  assert.equal(agents.builder.model, 'sonnet')
  assert.deepEqual(ok.helpersOff, ['outreach'])
})

test('saved settings apply to the limits, models, helpers and sites, and survive a restart', () => {
  const file = fileIn()
  useSettingsFile(file)
  assert.equal(dailyFirstMessageLimit(), 15)
  const r = updateSettings(
    { dailyFirstMessages: 3, newLeadsPerDay: 2, mainModel: 'claude-opus-5', helperModels: { builder: 'sonnet' }, helpersOff: ['outreach'], actSites: ['lovable.dev'] },
    NAMES,
  )
  assert.equal(r.saved, true)
  assert.ok(existsSync(file))
  assert.equal(dailyFirstMessageLimit(), 3)
  assert.equal(newLeadsPerDay(), 2)
  assert.deepEqual(actSitesNow(['x.com']), ['lovable.dev'])
  const agents = agentsNow({ builder: { model: 'haiku' }, outreach: { model: 'sonnet' }, 'lead-finder': { model: 'sonnet' } })
  assert.deepEqual(Object.keys(agents), ['builder', 'lead-finder'])
  assert.equal(agents.builder.model, 'sonnet')
  // A refused change leaves the saved settings as they were.
  assert.equal(updateSettings({ dailyFirstMessages: 99 }, NAMES).saved, false)
  assert.equal(dailyFirstMessageLimit(), 3)
  // Read again from the file, as after a restart.
  useSettingsFile(file)
  assert.equal(currentSettings().mainModel, 'claude-opus-5')
  // A hand-edited file cannot get past the checks either.
  writeFileSync(file, JSON.stringify({ dailyFirstMessages: 40, actSites: ['web.whatsapp.com'] }))
  useSettingsFile(file)
  assert.equal(dailyFirstMessageLimit(), 15)
  assert.equal(currentSettings().actSites, null)
  useSettingsFile(null)
})

test('refusals are collected for the screen, newest first', () => {
  clearRefusals()
  const seen = []
  const stop = onRefusal((r) => seen.push(r.what))
  reportRefusal({ source: 'browser', what: 'Not done: that button is a billing control.', url: 'https://lovable.dev/projects/1' })
  reportRefusal({ source: 'helper', what: 'Blocked: not one of the builder helper\'s tools', tool: 'mcp__jarvis_chrome__chrome_click', agent: 'builder' })
  stop()
  reportRefusal({ source: 'web', what: 'a web page tried to reach the bridge', url: 'https://evil.example' })
  assert.deepEqual(seen, ['that button is a billing control', "not one of the builder helper's tools"])
  const list = recentRefusals()
  assert.equal(list[0].where, 'evil.example')
  assert.equal(list[2].where, 'lovable.dev')
  assert.equal(list.length, 3)
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /reportRefusal\(\{\s*source: input\.tool_name === NAVIGATE_TOOL \? 'browser' : 'policy',\s*what: reason/)
  assert.match(readFileSync(new URL('../bridge/chrome.mjs', import.meta.url), 'utf8'), /reportRefusal\(\{ source: 'browser', what: why, url \}\)/)
})
