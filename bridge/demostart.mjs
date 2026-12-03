/**
 * Starting a demo in a site builder, and what happens around it: the checks
 * before anything starts, picking the builder (builders.mjs), running out of
 * quota part-way, finishing, and the honesty check on what the builder made.
 *
 * One lead, one builder at a time. A lead with a demo still being built is
 * not started again anywhere; a builder that runs out leaves its project
 * half-built and noted, and the lead starts fresh in the next builder.
 */
import { stamp } from './clock.mjs'
import { leadDetails, whatsappProblem } from './leads.mjs'
import { buildDemo } from './builder.mjs'
import { BUILDERS, builderStatus, markOutOfQuota, nextBuilder, projectName, quotaRows, switchMessage } from './builders.mjs'
import { builderBrief } from './sitebrief.mjs'
import { demoLinkProblem } from './browser-scope.mjs'
import { claimsReport } from './claims.mjs'
import { flagForOwner } from './inbox.mjs'

/** At least this many listing photos: a demo without the place's own photos is not worth showing. */
export const MIN_PHOTOS = 3

/**
 * What stops this lead getting a demo, exactly, or null. Missing pieces are
 * listed together, so one Maps visit can fill them all.
 */
export function demoReadiness(lead) {
  if (!lead) return 'there is no lead with that id'
  if (lead.do_not_contact) return `${lead.name} is marked do not contact: no demo`
  const reach = whatsappProblem(lead)
  if (reach) return reach
  const d = leadDetails(lead)
  const missing = []
  if (d.photos.length < MIN_PHOTOS) missing.push(`photos (${d.photos.length} saved, at least ${MIN_PHOTOS} needed)`)
  if (!lead.address && !lead.hours) missing.push('the address or the opening hours')
  if (!d.favourites.length && !d.features.length && !d.highlights.length) missing.push('favourites, facilities or review highlights (at least one)')
  return missing.length ? `${lead.name} is missing ${missing.join('; ')}. The Lead Finder can collect them from its Maps page.` : null
}

const leadById = (db, id) => db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id))

/** The demo of this lead that a builder is still working on, if any. */
const startedDemo = (db, leadId) =>
  db.prepare("SELECT * FROM demos WHERE business_id = ? AND state = 'started' ORDER BY id DESC LIMIT 1").get(leadId)

/**
 * Starts a demo for a lead in the first available builder.
 *
 * @returns {Promise<
 *   | { started: false, reason: string }
 *   | { started: true, builder: 'own', built: object }
 *   | { started: true, builder: string, builderName: string, projectName: string, startUrl: string, brief: string }>}
 */
export async function startDemo(db, projectDir, leadId, { order, now = new Date(), build = buildDemo } = {}) {
  const lead = leadById(db, leadId)
  const problem = demoReadiness(lead)
  if (problem) return { started: false, reason: problem }
  const busy = startedDemo(db, lead.id)
  if (busy) {
    return {
      started: false,
      reason: `${lead.name}'s demo is already being built in ${BUILDERS[busy.template]?.name ?? busy.template}; finish it there or mark that builder out of quota, never start a second one`,
    }
  }
  const builder = nextBuilder(order, quotaRows(db), now)
  if (builder === 'own') {
    const built = await build(db, projectDir, lead.id, { now })
    if (!built.built) return { started: false, reason: built.reason }
    return { started: true, builder: 'own', built }
  }
  const { brief, projectName: name } = builderBrief(lead, builder)
  db.prepare("INSERT INTO demos (business_id, template, project_name, state, built_at) VALUES (?, ?, ?, 'started', ?)").run(
    lead.id,
    builder,
    name,
    stamp(now),
  )
  return { started: true, builder, builderName: BUILDERS[builder].name, projectName: name, startUrl: BUILDERS[builder].start, brief }
}

/** The brief for a lead in a builder, without starting anything (the Site Maker reads it). */
export function briefFor(db, leadId, builder) {
  const lead = leadById(db, leadId)
  const problem = demoReadiness(lead)
  if (problem) return { ok: false, reason: problem }
  if (!BUILDERS[builder] || builder === 'own') return { ok: false, reason: `${builder} is not a site builder` }
  const { brief, projectName: name } = builderBrief(lead, builder)
  return { ok: true, brief, projectName: name, startUrl: BUILDERS[builder].start, builderName: BUILDERS[builder].name }
}

/**
 * A builder ran out part-way. Marks it out until its reset, leaves the
 * half-built project alone and notes it on the lead, then starts the SAME
 * lead fresh in the next available builder (our own builder at the end).
 */
export async function builderOutOfQuota(
  db,
  projectDir,
  { lead_id: leadId, builder, resets_at: resetsAt = null, note = null, project_url: projectUrl = null },
  { order, now = new Date(), build = buildDemo } = {},
) {
  if (!BUILDERS[builder] || builder === 'own') return { ok: false, reason: `${builder} is not a site builder` }
  const lead = leadById(db, leadId)
  if (!lead) return { ok: false, reason: 'there is no lead with that id' }
  const resets = markOutOfQuota(db, builder, { resetsAt, note }, now)
  // The half-built project stays where it is, noted, and is never resumed in
  // another builder. A link carrying a token is not saved.
  const url = projectUrl && !demoLinkProblem(projectUrl) ? projectUrl : null
  db.prepare(
    "UPDATE demos SET state = 'abandoned', local_path = COALESCE(?, local_path), note = ? WHERE business_id = ? AND template = ? AND state = 'started'",
  ).run(url, `Left half-built in ${BUILDERS[builder].name}: out of ${BUILDERS[builder].runsOut} (${stamp(now)}). Not continued in any other builder.`, lead.id, builder)
  const next = await startDemo(db, projectDir, lead.id, { order, now, build })
  const message = switchMessage(builder, next.started ? next.builder : 'own', resets, now)
  return { ok: true, message, resetsAt: resets, next }
}

/** The builder finished: records where the project is, so the owner can export it later. */
export function finishDemo(db, { lead_id: leadId, builder, project_url: projectUrl, project_name: name = null }, now = new Date()) {
  const lead = leadById(db, leadId)
  if (!lead) return { ok: false, reason: 'there is no lead with that id' }
  const row = db.prepare("SELECT id, project_name FROM demos WHERE business_id = ? AND template = ? AND state = 'started' ORDER BY id DESC LIMIT 1").get(lead.id, builder)
  if (!row) return { ok: false, reason: `${lead.name} has no demo being built in ${BUILDERS[builder]?.name ?? builder}` }
  const problem = demoLinkProblem(projectUrl)
  if (problem) return { ok: false, reason: problem }
  const at = stamp(now)
  db.prepare("UPDATE demos SET state = 'built', local_path = ?, project_name = COALESCE(?, project_name), built_at = ? WHERE id = ?").run(
    projectUrl,
    name ? String(name).slice(0, 120) : null,
    at,
    row.id,
  )
  const current = db.prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(lead.id)?.status ?? 'new_lead'
  if (current === 'new_lead') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'demo_built', ?, ?)").run(lead.id, at, `${builder} demo`)
  }
  return { ok: true, name: lead.name, projectName: name ?? row.project_name }
}

/**
 * The honesty check on what a builder made (its code, since no builder's
 * preview text can be read). Anything unbacked goes to the owner as a flag,
 * and is noted on the demo: nothing is hidden or quietly fixed.
 */
export function checkBuiltDemo(db, { lead_id: leadId, builder, text }, now = new Date()) {
  const lead = leadById(db, leadId)
  if (!lead) return { ok: false, reason: 'there is no lead with that id' }
  const report = claimsReport(text, lead)
  if (report.clean) return { ok: true, clean: true, summary: report.summary }
  const where = BUILDERS[builder]?.name ?? builder
  const flag = flagForOwner(db, { lead_id: lead.id, kind: 'other', request: `Possible invented content in the ${where} demo: ${report.summary}` }, now)
  db.prepare("UPDATE demos SET note = ? WHERE business_id = ? AND template = ? AND state IN ('started', 'built')").run(
    `Claims check: ${report.claims.map((c) => `${c.kind} "${c.text}"`).join('; ')}`.slice(0, 500),
    lead.id,
    builder,
  )
  return { ok: true, clean: false, summary: report.summary, flagId: flag.id }
}

export { builderStatus, projectName }
