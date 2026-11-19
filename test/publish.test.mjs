import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead } from '../bridge/leads.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { deployedUrl, publishPlan, siteNameFor } from '../bridge/publish.mjs'
import { recordDemoLink } from '../bridge/sitebrief.mjs'
import { decideTool } from '../bridge/policy.mjs'

let n = 0
const setup = async ({ phone = '+62 812 3456 7890', build = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-pub-'))
  const db = openDatabase(dir)
  n += 1
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: `https://maps.app.goo.gl/p${n}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id', phone,
  })
  const r = build ? await buildDemo(db, dir, id, { download: async () => [] }) : null
  return { dir, db, id, folder: r?.folder }
}

test('a clean demo gets the exact, pinned Netlify command and nothing is published', async () => {
  const { dir, db, id } = await setup()
  const p = publishPlan(db, dir, id)
  assert.equal(p.ready, true)
  assert.match(p.site, /^kopi-senja-\d+-demo-[0-9a-f]{5}$/)
  assert.equal(p.command, `npx --yes netlify-cli@27.20.0 deploy --dir "demos/${p.folder.split('/')[1]}" --prod --no-build --site-name ${p.site} --json`)
  assert.equal(p.redeploy, false)
})

test('nothing is ready without a demo, a WhatsApp number, or a clean claims check', async () => {
  const none = await setup({ build: false })
  assert.match(publishPlan(none.db, none.dir, none.id).reason, /no demo built/)
  const land = await setup({ phone: '+62 21 6915555', build: false })
  assert.match(publishPlan(land.db, land.dir, land.id).reason, /landline/)
  const dirty = await setup()
  appendFileSync(join(dirty.folder, 'index.html'), '<p>Kopi terbaik di Bandung sejak 2009</p>')
  assert.match(publishPlan(dirty.db, dirty.dir, dirty.id).reason, /claims check is not clean/)
})

test('the published address is recorded, and the next publish updates the same site', async () => {
  const { dir, db, id } = await setup()
  const first = publishPlan(db, dir, id)
  assert.equal(recordDemoLink(db, { lead_id: id, url: `https://${first.site}.netlify.app`, builder: 'static', public: true }).recorded, true)
  const again = publishPlan(db, dir, id)
  assert.equal(again.redeploy, true)
  assert.match(again.command, new RegExp(`--site ${first.site} --json$`))
  // Only a public Netlify address, and never an "editor link" for our builder.
  assert.equal(recordDemoLink(db, { lead_id: id, url: 'https://kopi.vercel.app', builder: 'static', public: true }).recorded, false)
  assert.equal(recordDemoLink(db, { lead_id: id, url: 'https://x.netlify.app', builder: 'static', public: false }).recorded, false)
})

test('a static public link needs a demo built here first', async () => {
  const { db, id } = await setup({ build: false })
  const r = recordDemoLink(db, { lead_id: id, url: 'https://kopi-senja.netlify.app', builder: 'static', public: true })
  assert.equal(r.recorded, false)
  assert.match(r.reason, /build the demo/)
})

test('the address is read from the CLI output, and only a netlify.app one', () => {
  assert.equal(deployedUrl('{"site_name":"x","url":"https://kopi-senja-demo-1a2b3.netlify.app","deploy_url":"https://abc--kopi.netlify.app"}'), 'https://kopi-senja-demo-1a2b3.netlify.app')
  assert.equal(deployedUrl('Deployed to https://kopi-senja.netlify.app done'), 'https://kopi-senja.netlify.app')
  assert.equal(deployedUrl('{"url":"https://evil.com"}'), null)
  assert.equal(deployedUrl('https://kopi.netlify.app.evil.com'), null)
})

test('site names are safe and stable', () => {
  assert.equal(siteNameFor('COFFEE TO BREW / CTB', 'u'), siteNameFor('COFFEE TO BREW / CTB', 'u'))
  assert.match(siteNameFor('COFFEE TO BREW / CTB', 'u'), /^coffee-to-brew-ctb-demo-[0-9a-f]{5}$/)
  assert.equal(decideTool('mcp__jarvis_memory__publish_plan'), true)
})

test('the lead list shows the public demo link, so Outreach can find it', async () => {
  const { listLeads } = await import('../bridge/leads.mjs')
  const { db, id } = await setup()
  assert.equal(listLeads(db).find((l) => l.id === id).demo_url, null)
  recordDemoLink(db, { lead_id: id, url: 'https://kopi-senja-demo.netlify.app', builder: 'static', public: true })
  assert.equal(listLeads(db).find((l) => l.id === id).demo_url, 'https://kopi-senja-demo.netlify.app')
})
