/**
 * The daily run: one command ("JARVIS, start the day") that does the day's
 * repetitive work in order and ends with one list for the owner to approve.
 *
 * This file only reads the saved state and says what to do; JARVIS hands each
 * step to its helper agent. Nothing here sends, publishes or spends anything:
 * those stay in the owner's approval list at the end.
 */
import { stamp } from './clock.mjs'
import { leadDetails, listLeads } from './leads.mjs'
import { firstMessagesToday, listDrafts } from './outreach.mjs'
import { followUpsDue, listFlags } from './inbox.mjs'
import { helperAverages, money, usageOn } from './usage.mjs'
import { dailyFirstMessageLimit, newLeadsPerDay } from './settings.mjs'

/** New leads looked for in one day at most: each costs a Maps visit and usage. */
export const MAX_NEW_LEADS_PER_DAY = 5

const BEFORE_CONTACT = new Set(['new_lead', 'demo_built'])

/**
 * Where every lead stands and what today's run should do.
 *
 * @returns {{
 *   date: string, firstSentToday: number, firstLeftToday: number,
 *   steps: Array<{ agent: string, task: string, leads?: Array<{ id: number, name: string }>, count?: number, search?: string }>,
 *   approvals: { drafts: object[], publish: Array<{ id: number, name: string }>, flags: object[] },
 *   skipped: Array<{ id: number, name: string, why: string }>,
 * }}
 */
export function dailyPlan(db, { now = new Date(), dailyLimit = dailyFirstMessageLimit() } = {}) {
  const date = stamp(now).slice(0, 10)
  const sent = firstMessagesToday(db, now)
  const left = Math.max(0, dailyLimit - sent)
  const leads = listLeads(db, { limit: 100 })
  const drafts = listDrafts(db)
  const hasFirstDraft = new Set(
    db.prepare("SELECT DISTINCT business_id FROM drafts WHERE kind = 'first' AND status != 'discarded'").all().map((r) => r.business_id),
  )
  const demoRows = db.prepare('SELECT business_id, local_path, public_url FROM demos').all()
  const localDemo = new Set(demoRows.filter((d) => d.local_path && !/^https:\/\//.test(d.local_path)).map((d) => d.business_id))
  const builderProject = new Set(demoRows.filter((d) => d.local_path && /^https:\/\//.test(d.local_path)).map((d) => d.business_id))
  const publicDemo = new Set(demoRows.filter((d) => d.public_url).map((d) => d.business_id))

  const needDetails = []
  const needDemo = []
  const needPublish = []
  const needDraft = []
  const skipped = []
  for (const lead of leads) {
    const who = { id: lead.id, name: lead.name }
    if (lead.whatsapp === 'no') {
      skipped.push({ ...who, why: 'no WhatsApp number (landline or none)' })
      continue
    }
    if (!BEFORE_CONTACT.has(lead.status)) continue // contacted or further: the inbox and follow-ups handle it
    if (hasFirstDraft.has(lead.id)) continue // already waiting for the owner
    const row = db.prepare('SELECT details FROM businesses WHERE id = ?').get(lead.id)
    const d = leadDetails(row)
    const hasDetails = d.photos.length + d.favourites.length + d.features.length + d.highlights.length > 0
    if (publicDemo.has(lead.id)) needDraft.push(who)
    else if (localDemo.has(lead.id) || builderProject.has(lead.id)) needPublish.push(who)
    else if (hasDetails) needDemo.push(who)
    else needDetails.push(who)
  }

  // Look for new leads only when today's messages would otherwise run short.
  const inFunnel = needDetails.length + needDemo.length + needPublish.length + needDraft.length
  // The daily cap counts leads already found today, so a second run the same
  // day does not search again from zero.
  const foundToday = db.prepare('SELECT COUNT(*) AS n FROM businesses WHERE found_at LIKE ?').get(`${date}%`).n
  const findCount = Math.max(0, Math.min(newLeadsPerDay() - foundToday, left - inFunnel))
  const lastSearch = db.prepare('SELECT source_search FROM businesses WHERE source_search IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.source_search ?? null

  const contacted = leads.some((l) => !BEFORE_CONTACT.has(l.status))
  const due = followUpsDue(db, date)
  const steps = []
  if (contacted) steps.push({ agent: 'inbox', task: 'Read new WhatsApp replies, translate them, record them and draft answers for the owner.' })
  if (due.length) {
    steps.push({ agent: 'outreach', task: 'Write the one follow-up message for each lead that is due.', leads: due.map((f) => ({ id: f.lead_id, name: f.name })) })
  }
  if (findCount > 0) {
    steps.push({
      agent: 'lead-finder',
      task: `Find up to ${findCount} new leads that a website would clearly help, with their photos and details.`,
      count: findCount,
      search: lastSearch ?? undefined,
    })
  }
  if (needDetails.length) steps.push({ agent: 'lead-finder', task: 'Collect photos and details for these saved leads from their Maps pages.', leads: needDetails })
  if (needDemo.length) steps.push({ agent: 'builder', task: 'Build the demo for each of these leads.', leads: needDemo })
  if (needDraft.length && left > 0) {
    steps.push({ agent: 'outreach', task: `Write the first message for these leads (at most ${left} today).`, leads: needDraft.slice(0, left) })
  }

  // About how much of the usage limit the run will take, from what each
  // helper has cost on average in past requests (usage.mjs).
  const averages = helperAverages(db, { now })
  const estimate = steps.reduce((s, step) => s + (averages[step.agent]?.cost ?? 0), 0)
  const known = steps.filter((step) => averages[step.agent]).length

  return {
    date,
    firstSentToday: sent,
    firstLeftToday: left,
    usage: { today: usageOn(db, date), estimate, estimated: known, of: steps.length, averages },
    steps,
    approvals: { drafts, publish: needPublish, flags: listFlags(db) },
    skipped,
  }
}

const names = (list) => list.map((l) => `${l.name} (id ${l.id})`).join(', ')

/** The plan as text for JARVIS. */
export function dailyPlanText(plan) {
  const lines = [`Daily run for ${plan.date}. First messages: ${plan.firstSentToday} sent today, ${plan.firstLeftToday} left of the daily limit.`]
  if (!plan.steps.length) lines.push('No work steps today.')
  plan.steps.forEach((s, i) => {
    let line = `Step ${i + 1}, ${s.agent}: ${s.task}`
    if (s.leads) line += ` Leads: ${names(s.leads)}.`
    if (s.search) line += ` Last search used: "${s.search}" (use the owner's area if they named one).`
    lines.push(line)
  })
  const u = plan.usage
  if (u && plan.steps.length) {
    const per = plan.steps
      .filter((s, i, all) => u.averages[s.agent] && all.findIndex((t) => t.agent === s.agent) === i)
      .map((s) => `${s.agent} about ${money(u.averages[s.agent].cost)} per run`)
    lines.push(
      u.estimated
        ? `Expected usage, from past runs: about ${money(u.estimate)} for ${u.estimated} of the ${u.of} steps (${per.join(', ')}). Used so far today: ${money(u.today.cost)} in ${u.today.turns} requests.`
        : `No past runs to estimate usage from yet. Used so far today: ${money(u.today.cost)} in ${u.today.turns} requests.`,
    )
  }
  const a = plan.approvals
  lines.push(
    'For the owner at the end (never done by an agent):',
    `- Drafts waiting for approval: ${a.drafts.length ? a.drafts.map((d) => `${d.name} (draft ${d.id}, ${d.kind})`).join(', ') : 'none'}.`,
    `- Demos ready to publish, each needing the owner's yes: ${a.publish.length ? names(a.publish) : 'none'}.`,
    `- Open flags: ${a.flags.length ? a.flags.map((f) => `${f.name}: ${f.request}`).join('; ') : 'none'}.`,
  )
  if (plan.skipped.length) lines.push(`Skipped: ${plan.skipped.map((s) => `${s.name} (${s.why})`).join(', ')}.`)
  return lines.join('\n')
}
