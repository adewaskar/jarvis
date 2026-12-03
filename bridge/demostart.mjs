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
import { addressesInText, codeReadText, lastCodeRead, usedServerParts } from './codeview.mjs'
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
  const blocked = openNotStatic(db, lead.id)
  if (blocked) {
    return { ok: false, reason: `the demo is not a static front-end (flag ${blocked.id} is open for the owner), so it is not recorded as built: leave it and tell the owner` }
  }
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
  let source = 'the text passed in'
  let server = []
  let unused = []
  let address = []
  if (String(text ?? '').trim()) {
    const why = addressesInText(text)
    if (why.length) address = [{ p: 'the text passed in', why }]
  } else {
    // The Code view read (chrome_code_text), and only of this lead's project:
    // the builder's page title carries the project name we gave it.
    const read = lastCodeRead(BUILDERS[builder]?.host, now.getTime())
    if (!read) return { ok: false, reason: `there is no recent read of the ${BUILDERS[builder]?.name ?? builder} Code view: call chrome_code_text on the project first` }
    const expected = projectName(lead)
    if (!String(read.title ?? '').toLowerCase().includes(expected.toLowerCase())) {
      return { ok: false, reason: `the last Code view read was of "${read.title}", not of "${expected}"` }
    }
    text = codeReadText(read)
    const parts = usedServerParts(read.server)
    server = parts.used
    unused = parts.unused
    address = Array.isArray(read.address) ? read.address : []
    if (!text.trim() && !server.length) return { ok: false, reason: 'the Code view read found no visible text, so nothing could be checked: tell the owner' }
    source = `${read.files} files from the Code view`
  }
  const where = BUILDERS[builder]?.name ?? builder
  const notes = []
  let staticFlagId = null
  let notStatic = null
  if (server.length) {
    // Not a static front-end: refused, and the owner is told. Nothing is
    // removed or fixed here; the owner decides.
    notStatic = server.map((f) => `${f.p}: ${f.why.join(', ')}`).join('; ')
    staticFlagId = ownerFlag(db, lead.id, `${NOT_STATIC} the ${where} demo has server or network parts, so it is not a static front-end: ${notStatic}`, now)
    notes.push(`${NOT_STATIC} ${notStatic}`)
  }
  let previewAddress = null
  let addressFlagId = null
  if (address.length) {
    // Shown to the owner, never fixed here: a preview address must not reach a client.
    previewAddress = address.map((f) => `${f.p}: ${f.why.join(', ')}`).join('; ')
    addressFlagId = ownerFlag(db, lead.id, `${PREVIEW_ADDRESS} the ${where} demo shows a preview address: ${previewAddress}`, now)
    notes.push(`${PREVIEW_ADDRESS} ${previewAddress}`)
  }
  const report = claimsReport(text, lead)
  let flagId = null
  if (!report.clean) {
    flagId = ownerFlag(db, lead.id, `Possible invented content in the ${where} demo: ${report.summary}`, now)
    notes.push(`Claims check: ${report.claims.map((c) => `${c.kind} "${c.text}"`).join('; ')}`)
  }
  // The last check, kept for the approval screen.
  db.prepare("UPDATE demos SET checks = ? WHERE business_id = ? AND template = ? AND state IN ('started', 'built')").run(
    JSON.stringify({
      at: stamp(now),
      source,
      clean: report.clean,
      claims: report.claims,
      static: !notStatic,
      notStatic,
      previewAddress,
      unusedServer: unused.length ? unused.map((f) => `${f.p}: ${f.why.join(', ')}`).join('; ') : null,
    }),
    lead.id,
    builder,
  )
  if (notes.length) {
    db.prepare("UPDATE demos SET note = ? WHERE business_id = ? AND template = ? AND state IN ('started', 'built')").run(notes.join(' | ').slice(0, 1000), lead.id, builder)
  } else {
    // A clean check clears only what an earlier check wrote, never other notes.
    db.prepare(
      "UPDATE demos SET note = NULL WHERE business_id = ? AND template = ? AND state IN ('started', 'built') AND (note LIKE 'Not static:%' OR note LIKE 'Claims check:%' OR note LIKE 'Preview address:%')",
    ).run(lead.id, builder)
  }
  return {
    ok: true,
    clean: report.clean,
    claims: report.claims,
    summary: report.summary,
    flagId,
    static: !notStatic,
    notStatic,
    staticFlagId,
    previewAddress,
    addressFlagId,
    // Template files the app does not use: not counted, but still reported.
    unusedServer: unused.length ? unused.map((f) => `${f.p}: ${f.why.join(', ')}`).join('; ') : null,
    source,
  }
}

/** How a preview-address flag starts. */
const PREVIEW_ADDRESS = 'Preview address:'

/** How a "not static" flag starts, so finish_demo can see it is still open. */
const NOT_STATIC = 'Not static:'

/**
 * A flag for the owner that is never merged into an older open one, so a
 * second finding is never hidden behind the first. The same open text is not
 * added twice.
 */
function ownerFlag(db, leadId, request, now) {
  const body = String(request).slice(0, 500)
  const same = db.prepare("SELECT id FROM owner_flags WHERE business_id = ? AND kind = 'other' AND request = ? AND resolved_at IS NULL").get(leadId, body)
  if (same) return same.id
  const open = db.prepare("SELECT id FROM owner_flags WHERE business_id = ? AND kind = 'other' AND resolved_at IS NULL").get(leadId)
  if (!open) return flagForOwner(db, { lead_id: leadId, kind: 'other', request: body }, now).id
  return Number(
    db.prepare("INSERT INTO owner_flags (business_id, kind, request, created_at) VALUES (?, 'other', ?, ?)").run(leadId, body, stamp(now)).lastInsertRowid,
  )
}

/** The open "not static" flag on this lead, if any. */
function openNotStatic(db, leadId) {
  return db.prepare("SELECT id, request FROM owner_flags WHERE business_id = ? AND request LIKE ? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1").get(leadId, `${NOT_STATIC}%`)
}

export { builderStatus, projectName }
