import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, pipelineSummary } from '../bridge/memory.mjs'
import { benefitProblem, listLeads, markDoNotContact, saveLead } from '../bridge/leads.mjs'
import { decideTool } from '../bridge/policy.mjs'

const db = () => openDatabase(mkdtempSync(join(tmpdir(), 'lead-leads-')))

const lead = (over = {}) => ({
  name: 'Warung Sari Rasa',
  maps_url: 'https://www.google.com/maps/place/Warung+Sari+Rasa/@-6.9,107.6',
  benefit: 'Customers ask for the menu in reviews; a menu page answers them before they call.',
  evidence: 'Three recent reviews ask whether there is a menu online.',
  website_status: 'none',
  phone: '+62 812-3456-7890',
  city: 'Bandung',
  rating: 4.6,
  review_count: 212,
  language: 'id',
  source_search: 'warung in Bandung',
  ...over,
})

test('a complete, honest lead is saved as a new lead', () => {
  const d = db()
  const result = saveLead(d, lead())
  assert.deepEqual(result, { saved: true, id: 1 })
  const row = d.prepare('SELECT * FROM businesses WHERE id = 1').get()
  assert.equal(row.website_status, 'none')
  assert.match(row.benefit, /menu page answers them.*Evidence: Three recent reviews/)
  assert.deepEqual(pipelineSummary(d).byStatus, { new_lead: 1 })
})

test('no benefit, a generic benefit or no evidence means no lead (honesty rule)', () => {
  const d = db()
  for (const benefit of [
    '',
    'Needs a website',
    'A website will help them grow',
    'get more customers',
    'Every business needs a website.',
    'more online presence',
  ]) {
    const r = saveLead(d, lead({ benefit }))
    assert.equal(r.saved, false, `should refuse: "${benefit}"`)
  }
  assert.equal(saveLead(d, lead({ evidence: '' })).saved, false)
  assert.equal(saveLead(d, lead({ evidence: 'reviews' })).saved, false)
  assert.equal(pipelineSummary(d).total, 0)
})

test('benefitProblem accepts specific sentences', () => {
  assert.equal(
    benefitProblem('Tourists cannot find opening hours; a site with hours and a map fixes that.', 'Two reviews say it was closed when they came'),
    null,
  )
})

test('a business that already has a website is skipped in version 1', () => {
  const r = saveLead(db(), lead({ website_status: 'has_website' }))
  assert.equal(r.saved, false)
  assert.match(r.reason, /already has a website/)
})

test('a lead needs a real Google Maps link', () => {
  const d = db()
  assert.equal(saveLead(d, lead({ maps_url: '' })).saved, false)
  assert.equal(saveLead(d, lead({ maps_url: 'https://example.com/maps/x' })).saved, false)
  assert.equal(saveLead(d, lead({ maps_url: 'https://maps.app.goo.gl/AbC123' })).saved, true)
})

test('the same business is never saved twice (LF-4)', () => {
  const d = db()
  saveLead(d, lead())
  const again = saveLead(d, lead())
  assert.equal(again.saved, false)
  assert.equal(again.id, 1)
  // Same name and phone written differently, different Maps link: still a duplicate.
  const sameLine = saveLead(d, lead({ maps_url: 'https://maps.app.goo.gl/other', phone: '0812 3456 7890' }))
  assert.equal(sameLine.saved, false)
  // Same phone, different business name: a different business.
  assert.equal(saveLead(d, lead({ name: 'Toko Lain', maps_url: 'https://maps.app.goo.gl/x2' })).saved, true)
})

test('do not contact is permanent: never listed, never saved again', () => {
  const d = db()
  saveLead(d, lead())
  assert.deepEqual(markDoNotContact(d, 1, 'replied STOP'), { marked: true, name: 'Warung Sari Rasa' })
  assert.equal(markDoNotContact(d, 1).already, true)
  assert.equal(markDoNotContact(d, 99).marked, false)

  const again = saveLead(d, lead())
  assert.equal(again.saved, false)
  assert.match(again.reason, /do not contact/)
  assert.deepEqual(listLeads(d), [])
  assert.equal(listLeads(d, { status: 'do_not_contact' }).length, 1)
})

test('leads are ranked: no website first, then most reviews, then rating (LF-5)', () => {
  const d = db()
  saveLead(d, lead({ name: 'Social Few', maps_url: 'https://maps.app.goo.gl/1', phone: '1', website_status: 'social_only', review_count: 900 }))
  saveLead(d, lead({ name: 'None Few', maps_url: 'https://maps.app.goo.gl/2', phone: '2', review_count: 10 }))
  saveLead(d, lead({ name: 'None Many', maps_url: 'https://maps.app.goo.gl/3', phone: '3', review_count: '1,204' }))
  saveLead(d, lead({ name: 'Elsewhere', maps_url: 'https://maps.app.goo.gl/4', phone: '4', city: 'Jakarta' }))
  assert.deepEqual(
    listLeads(d, { city: 'bandung' }).map((r) => r.name),
    ['None Many', 'None Few', 'Social Few'],
  )
  assert.equal(listLeads(d, { limit: 1 }).length, 1)
})

test('a bad language code is refused', () => {
  assert.equal(saveLead(db(), lead({ language: 'fr' })).saved, false)
})

test('the lead tools run in read-only mode', () => {
  for (const t of ['save_lead', 'list_leads', 'mark_do_not_contact']) {
    assert.equal(decideTool(`mcp__jarvis_memory__${t}`), true)
  }
})
