/**
 * Plain words for what JARVIS is doing right now, for the tool badge.
 *
 * A long job (a Lovable build, a Maps search) runs for minutes inside a
 * helper agent, and "jarvis_chrome · chrome wait" says nothing to the owner.
 * This turns each tool into a short step, with the helper's name in front.
 */

const AGENTS: Record<string, string> = {
  'lead-finder': 'Lead Finder',
  builder: 'Builder',
  'site-maker': 'Site Maker',
  outreach: 'Outreach',
  inbox: 'Inbox',
}

const STEPS: Record<string, string> = {
  // The browser
  chrome_status: 'checking the browser',
  chrome_tabs: 'looking at the open tabs',
  chrome_new_tab: 'opening its own tab',
  chrome_navigate: 'opening a page',
  chrome_read_page: 'reading the page',
  chrome_page_text: 'reading the page',
  chrome_find: 'looking for something on the page',
  chrome_scroll: 'scrolling',
  chrome_screenshot: 'looking at the page',
  chrome_page_photos: 'collecting the listing photos',
  chrome_code_text: 'reading the demo\'s words from the builder',
  chrome_click: 'clicking',
  chrome_type: 'typing',
  chrome_key: 'pressing a key',
  chrome_form_input: 'filling a field',
  chrome_wait: 'waiting for the page to finish',
  chrome_close_tab: 'closing its tab',
  chrome_console: 'reading the page console',
  chrome_network: 'reading the page requests',
  // Memory and the business tools
  read_progress: 'reading the work log',
  log_progress: 'updating the work log',
  check_pipeline: 'checking the pipeline',
  list_leads: 'reading the leads',
  save_lead: 'saving a lead',
  save_lead_details: 'saving photos and details',
  site_brief: 'preparing the site brief',
  site_upgrade_brief: 'preparing the upgrade message',
  record_demo_link: 'recording the demo link',
  check_demo_text: 'checking for made-up claims',
  publish_plan: 'checking the demo before publishing',
  daily_plan: "planning today's work",
  start_demo: 'choosing a site builder for the demo',
  builder_brief: "preparing the builder's brief",
  builder_out_of_quota: 'switching to the next site builder',
  finish_demo: 'recording where the demo is',
  check_built_demo: 'checking the demo for made-up claims',
  search_conversations: 'searching past conversations',
  recent_conversations: 'reading recent conversations',
  // Background jobs
  start_job: 'starting a background job',
  list_jobs: 'checking the jobs',
  job_report: 'reading a job report',
  cancel_job: 'stopping a job',
  build_demo: 'building a demo',
  draft_message: 'writing a draft message',
  list_drafts: 'reading the drafts',
  open_draft: 'opening a draft in WhatsApp',
  confirm_sent: 'recording a sent message',
  discard_draft: 'discarding a draft',
  record_reply: 'saving a client reply',
  set_status: 'updating a client status',
  flag_for_owner: 'flagging something for you',
  list_flags: 'reading the flags',
  resolve_flag: 'closing a flag',
  list_follow_ups: 'checking follow-ups',
  mark_do_not_contact: 'marking do not contact',
}

/** The badge text for one tool call, or null to keep the default. */
export function stepLabel(raw: string, agent?: string | null): string | null {
  const who = agent ? AGENTS[agent] ?? agent : null
  if (raw === 'Agent' || raw === 'Task') return who ? `${who}: starting` : 'Handing to a helper agent'
  const m = /^mcp__[^_].*?__(.+)$/.exec(raw)
  const step = m ? STEPS[m[1]] : undefined
  if (!step) return null
  return who ? `${who}: ${step}` : step.charAt(0).toUpperCase() + step.slice(1)
}
