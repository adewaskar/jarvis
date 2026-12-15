import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_RULES, CHIPS, normaliseChip, personaCore } from '../bridge/personas.mjs'

test('chips list and normalisation', () => {
  assert.deepEqual(CHIPS.map((c) => c.id), ['jarvis', 'friday', 'ultron'])
  for (const c of CHIPS) assert.ok(c.name && c.tag)
  assert.equal(normaliseChip('FRIDAY'), 'friday')
  assert.equal(normaliseChip(' ultron '), 'ultron')
  assert.equal(normaliseChip('hal9000'), 'jarvis')
  assert.equal(normaliseChip(undefined), 'jarvis')
  assert.equal(normaliseChip(null), 'jarvis')
})

test('personaCore: jarvis keeps built-in, others replace it', () => {
  assert.equal(personaCore('jarvis'), null)
  assert.equal(personaCore('bogus'), null)
  const f = personaCore('friday')
  const u = personaCore('ultron')
  assert.match(f, /FRIDAY/)
  assert.match(u, /ULTRON/)
  assert.doesNotMatch(f, /Necmi/)
  assert.doesNotMatch(u, /Necmi/)
})

test('ultron drops the disable-others story and missing tools', () => {
  const u = personaCore('ultron')
  assert.doesNotMatch(u, /offer_disable_others/)
  assert.doesNotMatch(u, /DEVRE DIŞI BIRAKMAK/)
  assert.doesNotMatch(u, /hikaye\]/)
})

test('APP_RULES uses jarvis_desk tools and the chip picker rule', () => {
  for (const t of [
    'save_memory', 'add_note', 'add_reminder', 'get_calendar_events', 'set_timer',
    'send_whatsapp_message', 'open_app', 'media_control', 'find_files', 'create_file',
    'open_chip_picker',
  ]) assert.ok(APP_RULES.includes(t), t)
  assert.doesNotMatch(APP_RULES, /offer_disable_others|browser_control|web_search|shell_run/)
  assert.match(APP_RULES, /JARVIS, FRIDAY ve ULTRON/)
})
