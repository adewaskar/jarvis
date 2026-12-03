/**
 * The owner's approval screen: everything waiting for the owner, and the
 * three things the owner can do to a draft from it. These run only from a
 * button the owner presses in JARVIS's face (over the socket, which accepts
 * only JARVIS's own local pages), never from an agent.
 *
 * Nothing here sends a message. "Open in WhatsApp" opens the chat with the
 * text filled in, and the owner presses Send in WhatsApp; "I sent it" only
 * records that they did.
 */
import { confirmSent, discardDraft, firstMessagesToday, listDrafts, openDraft } from './outreach.mjs'
import { listFlags } from './inbox.mjs'
import { dailyPlan } from './daily.mjs'
import { publishPlan } from './publish.mjs'
import { dailyFirstMessageLimit } from './settings.mjs'
import { BUILDERS } from './builders.mjs'
import { demoLinkProblem } from './browser-scope.mjs'

const parse = (text, fallback) => {
  try {
    return JSON.parse(text) ?? fallback
  } catch {
    return fallback
  }
}

/**
 * The built demos, newest first, one per lead: the phone screenshots, the
 * builder and project, the last honesty and static check, and the lead's open
 * flags. "Open project" goes to the builder project (never a preview link
 * with a key), or to our own builder's local preview.
 */
export function builtDemos(db, flags = listFlags(db), { limit = 20 } = {}) {
  const rows = db
    .prepare(
      `SELECT d.id, d.business_id, d.template, d.local_path, d.project_name, d.state, d.built_at, d.screens, d.checks, b.name
         FROM demos d JOIN businesses b ON b.id = d.business_id
        WHERE (d.state = 'built' OR d.screens IS NOT NULL) AND b.do_not_contact = 0
        ORDER BY d.id DESC`,
    )
    .all()
  const seen = new Set()
  const out = []
  for (const r of rows) {
    if (seen.has(r.business_id)) continue
    seen.add(r.business_id)
    const site = BUILDERS[r.template]
    const own = !site || r.template === 'own'
    const folder = String(r.local_path ?? '').replace(/\\/g, '/').match(/demos\/([^/]+)/)?.[1] ?? null
    const projectUrl = own ? (folder ? `/demo/${encodeURIComponent(folder)}/index.html` : null) : r.local_path && !demoLinkProblem(r.local_path) ? r.local_path : null
    out.push({
      id: r.id,
      leadId: r.business_id,
      name: r.name,
      builder: own ? 'Our own builder' : site.name,
      projectName: r.project_name ?? null,
      projectUrl,
      projectIsLocal: own,
      builtAt: r.built_at,
      screens: parse(r.screens, []).filter((p) => /^demos\/[\w./-]+\.png$/.test(p) && !p.includes('..')).map((p) => `/demo/${p.slice('demos/'.length).split('/').map(encodeURIComponent).join('/')}`),
      checks: parse(r.checks, null),
      flags: flags.filter((f) => f.lead_id === r.business_id).map((f) => ({ id: f.id, kind: f.kind, request: f.request })),
    })
    if (out.length >= limit) break
  }
  return out
}

/** What the approval screen shows. */
export function approvalsState(db, projectDir, { now = new Date(), dailyLimit = dailyFirstMessageLimit() } = {}) {
  const drafts = listDrafts(db).map((d) => ({
    id: d.id,
    leadId: d.lead_id,
    name: d.name,
    kind: d.kind,
    status: d.status,
    language: d.language,
    text: d.text,
    english: d.english_text,
  }))
  const publish = dailyPlan(db, { now, dailyLimit }).approvals.publish.map((lead) => {
    const plan = publishPlan(db, projectDir, lead.id)
    const folder = plan.ready ? plan.folder.replace(/^demos\//, '') : null
    return plan.ready
      ? { id: lead.id, name: lead.name, ready: true, site: plan.site, command: plan.command, preview: `/demo/${encodeURIComponent(folder)}/index.html` }
      : { id: lead.id, name: lead.name, ready: false, reason: plan.reason }
  })
  const open = listFlags(db)
  const flags = open.map((f) => ({ id: f.id, leadId: f.lead_id, name: f.name, kind: f.kind, request: f.request }))
  return { drafts, demos: builtDemos(db, open), publish, flags, firstLeftToday: Math.max(0, dailyLimit - firstMessagesToday(db, now)) }
}

/**
 * One button press on a draft.
 *   open     → { ok, url }: the WhatsApp chat with the text filled in (the daily
 *              limit and do-not-contact are checked here, as for the agents)
 *   sent     → { ok }: the owner says they pressed Send
 *   discard  → { ok }
 */
export function approvalAction(db, { op, id }, { now = new Date(), dailyLimit = dailyFirstMessageLimit() } = {}) {
  const draftId = Number(id)
  if (!Number.isInteger(draftId) || draftId <= 0) return { ok: false, reason: 'no draft with that id' }
  if (op === 'open') {
    const r = openDraft(db, draftId, { now, dailyLimit })
    if (!r.opened) return { ok: false, reason: r.reason }
    // Only ever a WhatsApp Web chat link: the face opens nothing else.
    if (!/^https:\/\/web\.whatsapp\.com\/send\?phone=\d+&text=/.test(r.url)) return { ok: false, reason: 'unexpected link' }
    return { ok: true, url: r.url, notes: r.notes ?? [] }
  }
  if (op === 'sent') {
    const r = confirmSent(db, draftId, { now })
    return r.recorded ? { ok: true } : { ok: false, reason: r.reason }
  }
  if (op === 'discard') {
    const r = discardDraft(db, draftId)
    return r.discarded ? { ok: true } : { ok: false, reason: r.reason ?? 'that draft cannot be discarded' }
  }
  return { ok: false, reason: 'unknown action' }
}
