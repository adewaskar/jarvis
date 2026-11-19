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
  const flags = listFlags(db).map((f) => ({ id: f.id, leadId: f.lead_id, name: f.name, kind: f.kind, request: f.request }))
  return { drafts, publish, flags, firstLeftToday: Math.max(0, dailyLimit - firstMessagesToday(db, now)) }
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
