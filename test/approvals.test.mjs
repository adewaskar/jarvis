import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { markDoNotContact, saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { buildDemo } from '../bridge/builder.mjs'
import { recordDemoLink } from '../bridge/sitebrief.mjs'
import { draftMessage } from '../bridge/outreach.mjs'
import { approvalAction, approvalsState } from '../bridge/approvals.mjs'

const TEXT = (link) =>
  'Selamat siang Bapak/Ibu, kami melihat banyak ulasan menanyakan menu kafe Anda, jadi kami membuat contoh ' +
  `website dengan menu, jam buka dan peta: ${link} Silakan dilihat. Jika tidak tertarik, cukup balas TIDAK.`

let n = 0
const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-appr-'))
  const db = openDatabase(dir)
  n += 1
  const id = saveLead(db, {
    name: `Kopi ${n}`, maps_url: `https://maps.app.goo.gl/a${n}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.',
    evidence: 'Six reviews ask for the menu.', category: 'Cafe', language: 'id', phone: '0812 3456 7890',
  }).id
  saveLeadDetails(db, id, { favourites: ['Es Kopi'] })
  await buildDemo(db, dir, id, { download: async () => [] })
  return { dir, db, id }
}

test('the screen lists drafts with their English, and demos ready to publish with the command', async () => {
  const { dir, db, id } = await setup()
  const state = approvalsState(db, dir)
  assert.equal(state.drafts.length, 0)
  assert.equal(state.publish.length, 1)
  assert.equal(state.publish[0].ready, true)
  assert.match(state.publish[0].command, /^npx --yes netlify-cli@27\.20\.0 deploy /)
  assert.match(state.publish[0].preview, /^\/demo\/kopi-\d+-\d+\/index\.html$/)

  recordDemoLink(db, { lead_id: id, url: 'https://kopi-demo.netlify.app', builder: 'static', public: true })
  const d = draftMessage(db, { lead_id: id, text: TEXT('https://kopi-demo.netlify.app'), english_text: 'Good afternoon… just reply TIDAK.' })
  assert.equal(d.drafted, true, d.reason)
  const after = approvalsState(db, dir)
  assert.equal(after.drafts.length, 1)
  assert.equal(after.drafts[0].english, 'Good afternoon… just reply TIDAK.')
  assert.equal(after.publish.length, 0)
  assert.equal(after.firstLeftToday, 15)
})

test('open gives only a WhatsApp chat link; sent needs it opened first; discard works', async () => {
  const { db, id } = await setup()
  recordDemoLink(db, { lead_id: id, url: 'https://kopi-demo.netlify.app', builder: 'static', public: true })
  const { id: draftId } = draftMessage(db, { lead_id: id, text: TEXT('https://kopi-demo.netlify.app'), english_text: 'Good afternoon… just reply TIDAK.' })

  assert.equal(approvalAction(db, { op: 'sent', id: draftId }).ok, false)
  const opened = approvalAction(db, { op: 'open', id: draftId })
  assert.equal(opened.ok, true)
  assert.match(opened.url, /^https:\/\/web\.whatsapp\.com\/send\?phone=6281234567890&text=/)
  assert.equal(approvalAction(db, { op: 'sent', id: draftId }).ok, true)
  assert.equal(db.prepare("SELECT status FROM statuses WHERE business_id = ? ORDER BY id DESC LIMIT 1").get(id).status, 'contacted')
  // A sent draft cannot be opened, sent or discarded again.
  assert.equal(approvalAction(db, { op: 'open', id: draftId }).ok, false)
  assert.equal(approvalAction(db, { op: 'discard', id: draftId }).ok, false)
})

test('the daily limit and do-not-contact hold for the screen too', async () => {
  const { db, id } = await setup()
  recordDemoLink(db, { lead_id: id, url: 'https://kopi-demo.netlify.app', builder: 'static', public: true })
  const { id: draftId } = draftMessage(db, { lead_id: id, text: TEXT('https://kopi-demo.netlify.app'), english_text: 'Good afternoon… just reply TIDAK.' })
  assert.match(approvalAction(db, { op: 'open', id: draftId }, { dailyLimit: 0 }).reason, /limit/)
  markDoNotContact(db, id, 'said no')
  assert.match(approvalAction(db, { op: 'open', id: draftId }).reason, /do not contact/)
  assert.equal(approvalAction(db, { op: 'nope', id: draftId }).ok, false)
  assert.equal(approvalAction(db, { op: 'open', id: 'x' }).ok, false)
})

test('the bridge runs approvals only from the socket, and the face opens only WhatsApp links', () => {
  const server = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /msg\.type === 'approvals' \|\| msg\.type === 'approval'/)
  // No HTTP route for it: a web page cannot press these buttons.
  assert.doesNotMatch(server, /req\.url[^\n]*approval/)
  const approvals = readFileSync(new URL('../bridge/approvals.mjs', import.meta.url), 'utf8')
  assert.match(approvals, /https:\\\/\\\/web\\\.whatsapp\\\.com\\\/send/)
})
