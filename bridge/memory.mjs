import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { stamp } from './clock.mjs'
import { USAGE_SCHEMA } from './usage.mjs'
import { JOBS_SCHEMA, migrateJobs } from './jobs.mjs'
import { BUILDER_QUOTA_SCHEMA } from './builders.mjs'
import { briefFor, builderOutOfQuota, checkBuiltDemo, finishDemo, startDemo } from './demostart.mjs'
import { builderOrderNow } from './settings.mjs'
import { CONVERSATIONS_SCHEMA, exchangesText, recentConversations, searchConversations } from './conversations.mjs'
import { listLeads, markDoNotContact, saveLead, saveLeadDetails, whatsappProblem } from './leads.mjs'
import { buildDemo } from './builder.mjs'
import { claimsReport, htmlText } from './claims.mjs'
import { publishPlan } from './publish.mjs'
import { dailyPlan, dailyPlanText } from './daily.mjs'
import { recordDemoLink, siteBrief, siteUpgrade } from './sitebrief.mjs'
import {
  OUTREACH_SCHEMA,
  confirmSent,
  discardDraft,
  draftMessage,
  listDrafts,
  openDraft,
} from './outreach.mjs'
import {
  INBOX_SCHEMA,
  flagForOwner,
  followUpsDue,
  listFlags,
  recordIncoming,
  resolveFlag,
  setStatus,
} from './inbox.mjs'

/**
 * JARVIS's memory of the work: what was done, what is in progress, what is
 * next (progress.md), and the leads database (data/leads.db).
 *
 * Both live in the project folder on this laptop and nowhere else (SRS NFR-4).
 * The tools here are narrow on purpose: they can append to the work log and
 * read the database, and nothing more. That is why the policy lets them run in
 * read-only mode, where the general Write and Bash tools stay withheld.
 *
 * SRS: MEM-1 (database), MEM-3 (work log), MEM-4 (resume on "continue").
 */

// node:sqlite ships with Node 22.5+. Loaded lazily so an older Node still
// starts the bridge; the database tools then say plainly what is missing, and
// one line at start says what to do about it.
export const SQLITE_MISSING =
  `[jarvis] The leads database needs Node.js 22.5 or newer (this is ${process.versions.node}). ` +
  'Install the current version from https://nodejs.org and start JARVIS again.'
let sqlite = null
try {
  sqlite = await import('node:sqlite')
} catch {
  sqlite = null
  console.warn(SQLITE_MISSING)
}

export const PROGRESS_FILE = 'progress.md'
export const DATABASE_FILE = join('data', 'leads.db')

const PROGRESS_HEADER = `# Work log

Newest entries at the bottom. JARVIS appends here at the end of each session
and reads the latest entries when asked to continue.
`

export { stamp }

const bullets = (items) =>
  items.length ? items.map((item) => `- ${item.replace(/\s+/g, ' ').trim()}`).join('\n') : '- (none)'

/** Appends one dated entry to the work log, creating the file if needed. */
export function appendProgress(dir, { done = [], inProgress = [], next = [] }, now = new Date()) {
  const path = join(dir, PROGRESS_FILE)
  if (!existsSync(path)) appendFileSync(path, PROGRESS_HEADER, 'utf8')
  const entry =
    `\n## ${stamp(now)}\n\n` +
    `**Done**\n${bullets(done)}\n\n` +
    `**In progress**\n${bullets(inProgress)}\n\n` +
    `**Next**\n${bullets(next)}\n`
  appendFileSync(path, entry, 'utf8')
  return entry
}

/** The latest `count` entries of the work log, oldest first, or null. */
export function readProgress(dir, count = 3) {
  const path = join(dir, PROGRESS_FILE)
  if (!existsSync(path)) return null
  const entries = readFileSync(path, 'utf8').split(/\n(?=## )/).slice(1)
  if (!entries.length) return null
  return entries.slice(-Math.max(1, count)).join('\n').trim()
}

/**
 * The tables from SRS section 6.1, plus the two fields the honesty rule needs:
 * `benefit` (LF-9, why a website helps this business) and `do_not_contact`.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  phone TEXT,
  address TEXT,
  city TEXT,
  rating REAL,
  review_count INTEGER,
  hours TEXT,
  maps_url TEXT UNIQUE,
  website_status TEXT CHECK (website_status IN ('none', 'social_only', 'has_website')),
  benefit TEXT,
  language TEXT,
  do_not_contact INTEGER NOT NULL DEFAULT 0,
  found_at TEXT NOT NULL,
  source_search TEXT
);
CREATE TABLE IF NOT EXISTS statuses (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('new_lead', 'demo_built', 'contacted', 'replied',
    'interested', 'negotiating', 'won', 'not_interested', 'do_not_contact')),
  changed_at TEXT NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS demos (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  template TEXT,
  local_path TEXT,
  public_url TEXT,
  built_at TEXT,
  approved_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sent_at TEXT NOT NULL,
  original_text TEXT NOT NULL,
  language TEXT,
  english_text TEXT,
  approved_by_owner INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chat_markers (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  last_read_message_at TEXT
);
CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  reason TEXT,
  done INTEGER NOT NULL DEFAULT 0
);
`

/** Opens (and if needed creates) the leads database. Throws if SQLite is missing. */
export function openDatabase(dir) {
  if (!sqlite) throw new Error('this Node.js has no built-in SQLite; Node 22.5 or newer is needed')
  const path = join(dir, DATABASE_FILE)
  mkdirSync(dirname(path), { recursive: true })
  const db = new sqlite.DatabaseSync(path)
  // Wait for a lock rather than failing at once, should two handles meet.
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  // Added after the first leads were saved: photos, favourites, features and
  // highlights for the demo, as JSON (leads.mjs saveLeadDetails).
  const columns = db.prepare('PRAGMA table_info(businesses)').all().map((c) => c.name)
  if (!columns.includes('details')) db.exec('ALTER TABLE businesses ADD COLUMN details TEXT')
  db.exec(OUTREACH_SCHEMA)
  db.exec(INBOX_SCHEMA)
  db.exec(USAGE_SCHEMA)
  db.exec(JOBS_SCHEMA)
  // Demo builders (builders.mjs): which builder made each demo, its project
  // name inside that builder (where to export from if the client says yes),
  // and whether it was started, finished or left half-built.
  db.exec(BUILDER_QUOTA_SCHEMA)
  const demoColumns = db.prepare('PRAGMA table_info(demos)').all().map((c) => c.name)
  if (!demoColumns.includes('project_name')) db.exec('ALTER TABLE demos ADD COLUMN project_name TEXT')
  if (!demoColumns.includes('state')) db.exec('ALTER TABLE demos ADD COLUMN state TEXT')
  if (!demoColumns.includes('note')) db.exec('ALTER TABLE demos ADD COLUMN note TEXT')
  // Step 3: the phone screenshots (JSON list of paths) and the last honesty
  // and static check (JSON), for the approval screen.
  if (!demoColumns.includes('screens')) db.exec('ALTER TABLE demos ADD COLUMN screens TEXT')
  if (!demoColumns.includes('checks')) db.exec('ALTER TABLE demos ADD COLUMN checks TEXT')
  migrateJobs(db)
  db.exec(CONVERSATIONS_SCHEMA)
  return db
}

/**
 * One handle per project folder for the whole bridge process. The MCP server
 * is rebuilt for every browser connection, and a handle per connection would
 * leak one on each reconnect (and keep the file locked on Windows).
 */
const handles = new Map()
export function sharedDatabase(dir) {
  if (!handles.has(dir)) handles.set(dir, openDatabase(dir))
  return handles.get(dir)
}

/** Leads per current status, plus follow-ups due today or earlier. */
export function pipelineSummary(db, today = stamp().slice(0, 10)) {
  const byStatus = db
    .prepare(
      `SELECT COALESCE(s.status, 'new_lead') AS status, COUNT(*) AS count
         FROM businesses b
         LEFT JOIN statuses s ON s.id = (
           SELECT id FROM statuses WHERE business_id = b.id
            ORDER BY id DESC LIMIT 1)
        GROUP BY 1 ORDER BY 1`,
    )
    .all()
  const due = db
    .prepare('SELECT COUNT(*) AS count FROM follow_ups WHERE done = 0 AND due_date <= ?')
    .get(today).count
  const total = byStatus.reduce((sum, row) => sum + row.count, 0)
  return { total, byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.count])), followUpsDue: due }
}

const text = (s) => ({ content: [{ type: 'text', text: s }] })

const lines = (note) =>
  z
    .union([z.array(z.string()), z.string()])
    .optional()
    .catch(undefined)
    .transform((v) => (v == null ? [] : Array.isArray(v) ? v : [v]))
    .describe(note)

/** The in-process MCP server: `jarvis_memory`. */
/**
 * @param {string} dir  the project folder
 * @param {{previewBase?: string|null, onOwnBuilt?: (leadId: number) => void}} [options]
 *   onOwnBuilt: our own builder made a demo (the phone screenshots are taken then, watcher.mjs)
 */
export function memoryServer(dir, { previewBase = null, onOwnBuilt = () => {} } = {}) {
  const database = () => sharedDatabase(dir)

  return createSdkMcpServer({
    name: 'jarvis_memory',
    version: '1.0.0',
    instructions:
      'The work log and the leads database for the Lead Agents project. Read the ' +
      'latest work log before resuming work, and log progress at the end of a session.',
    alwaysLoad: true,
    tools: [
      tool(
        'read_progress',
        'Read the latest entries of the work log (progress.md): what was done, what is ' +
          'in progress and what is next. Use it whenever the owner says "continue", asks ' +
          'where things stand, or at the start of any new piece of work.',
        {
          entries: z
            .union([z.number(), z.string()])
            .optional()
            .catch(undefined)
            .describe('How many recent entries to read. Default 3.'),
        },
        async ({ entries }) => {
          const count = Math.min(20, Math.max(1, Number(entries) || 3))
          return text(readProgress(dir, count) ?? 'The work log is empty.')
        },
      ),
      tool(
        'log_progress',
        'Append one dated entry to the work log. Call it at the end of a session or ' +
          'after finishing a piece of work. Be specific and truthful: record failures ' +
          'and anything left unfinished, never claim work that did not happen.',
        {
          done: lines('What was completed.'),
          in_progress: lines('What was started and not finished.'),
          next: lines('What should happen next.'),
        },
        async ({ done, in_progress: inProgress, next }) => {
          if (!done.length && !inProgress.length && !next.length) {
            return text('Nothing to log: give at least one item.')
          }
          appendProgress(dir, { done, inProgress, next })
          return text('Logged.')
        },
      ),
      tool(
        'check_pipeline',
        'Count the leads in the database by status (new lead, demo built, contacted, ' +
          'replied, interested, negotiating, won, not interested, do not contact) and ' +
          'the follow-ups that are due.',
        {},
        async () => {
          try {
            const summary = pipelineSummary(database())
            return text(JSON.stringify(summary))
          } catch (err) {
            return text(`The leads database could not be opened: ${err.message}`)
          }
        },
      ),
      tool(
        'save_lead',
        'Save one business found on Google Maps as a lead. Only for a business a website ' +
          'would clearly help (the honesty rule). Requires the Maps link, a specific benefit ' +
          'sentence for THIS business, and the evidence seen on Maps that supports it. ' +
          'Refuses duplicates, do-not-contact businesses, businesses that already have a ' +
          'website, and generic benefits; when refused, read the reason and fix the lead or skip it.',
        {
          name: z.string().describe('Business name exactly as on Google Maps.'),
          maps_url: z.string().describe('The Google Maps link of this business.'),
          benefit: z
            .string()
            .describe('One specific, true sentence: how a website would help THIS business.'),
          evidence: z
            .string()
            .describe('What was actually seen on Maps that shows it, e.g. "3 reviews ask for the menu".'),
          // Required and strict: a missing or misspelled value must be refused,
          // never quietly read as "none" (which would let a business that
          // already has a website through).
          website_status: z
            .enum(['none', 'social_only', 'has_website'])
            .describe('none, social_only (only Instagram/Facebook/etc.) or has_website.'),
          category: z.string().optional().catch(undefined),
          phone: z.string().optional().catch(undefined),
          address: z.string().optional().catch(undefined),
          city: z.string().optional().catch(undefined),
          rating: z.union([z.number(), z.string()]).optional().catch(undefined),
          review_count: z.union([z.number(), z.string()]).optional().catch(undefined),
          hours: z.string().optional().catch(undefined),
          language: z
            .string()
            .optional()
            .catch(undefined)
            .describe('Client language: id (Indonesian), ar (Arabic) or en.'),
          source_search: z.string().optional().catch(undefined).describe('The search that found it.'),
        },
        async (lead) => {
          try {
            const result = saveLead(database(), lead)
            return text(result.saved ? `Saved as lead ${result.id}.` : `Not saved: ${result.reason}.`)
          } catch (err) {
            return text(`The lead could not be saved: ${err.message}`)
          }
        },
      ),
      tool(
        'list_leads',
        'List saved leads with their status, best opportunities first (no website, many ' +
          'reviews). Do-not-contact businesses are left out unless that status is asked for.',
        {
          status: z
            .enum(['new_lead', 'demo_built', 'contacted', 'replied', 'interested', 'negotiating',
              'won', 'not_interested', 'do_not_contact'])
            .optional(),
          city: z.string().optional().catch(undefined),
          limit: z.union([z.number(), z.string()]).optional().catch(undefined),
        },
        async (filters) => {
          try {
            const rows = listLeads(database(), filters)
            return text(rows.length ? JSON.stringify(rows) : 'No leads match.')
          } catch (err) {
            return text(`The leads could not be listed: ${err.message}`)
          }
        },
      ),
      tool(
        'save_lead_details',
        "Save what the demo shows beyond the basics, all of it seen on the business's own Google " +
          'Maps listing: photos (from chrome_page_photos), favourites (dishes or drinks the menu ' +
          'marks popular or reviewers praise, no prices), features (amenities such as dine-in, ' +
          'takeaway, prayer room, parking), highlights (short true facts from reviews, in the ' +
          "client's language) and the weekly opening hours. Never invent any of it. A second call " +
          'replaces the first.',
        {
          lead_id: z.union([z.number(), z.string()]),
          photos: z.array(z.string()).optional().describe('Addresses returned by chrome_page_photos.'),
          favourites: z.array(z.string()).optional().describe('Up to 8, each a dish/drink/product name.'),
          features: z.array(z.string()).optional().describe("Up to 10 amenities, in the client's language."),
          highlights: z
            .array(z.string())
            .optional()
            .describe("Up to 4 short true facts from reviews, in the client's language."),
          hours: z.string().optional().describe('The weekly schedule, e.g. "Setiap hari 06.00–24.00".'),
        },
        async ({ lead_id: leadId, ...input }) => {
          try {
            const r = saveLeadDetails(database(), leadId, input)
            if (!r.saved) return text(`Not saved: ${r.reason}.`)
            const counts = Object.entries(r.counts).map(([k, n]) => `${n} ${k}`).join(', ')
            return text(`Saved for ${r.name}: ${counts}.`)
          } catch (err) {
            return text(`The details could not be saved: ${err.message}`)
          }
        },
      ),
      tool(
        'site_brief',
        'Get the exact instructions to paste into a site builder (Lovable, Bolt, v0) to make ' +
          "this lead's demo: written from its real record only, forbidding invented content " +
          'and any backend, with the demo banner and a request for motion and 3D. Paste it as ' +
          'it is; never write your own instructions for the builder.',
        { lead_id: z.union([z.number(), z.string()]) },
        async ({ lead_id: leadId }) => {
          try {
            const lead = database().prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
            if (!lead) return text('No lead with that id.')
            if (lead.do_not_contact) return text(`${lead.name} is marked do not contact: no demo.`)
            if (whatsappProblem(lead)) return text(`${whatsappProblem(lead)}: no demo.`)
            return text(siteBrief(lead))
          } catch (err) {
            return text(`The brief could not be made: ${err.message}`)
          }
        },
      ),
      tool(
        'site_upgrade_brief',
        "Get the exact follow-up message that brings a lead's existing site-builder project up " +
          'to the current design (motion, Google preview, table QR code, the 3D page) without ' +
          'changing its content, and the project link it was saved under. Paste the message as ' +
          'it is, in that project, never in a new one.',
        { lead_id: z.union([z.number(), z.string()]) },
        async ({ lead_id: leadId }) => {
          try {
            const db = database()
            const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
            if (!lead) return text('No lead with that id.')
            if (lead.do_not_contact) return text(`${lead.name} is marked do not contact: no demo.`)
            const project = db
              .prepare("SELECT template, local_path FROM demos WHERE business_id = ? AND local_path LIKE 'https://%' ORDER BY id DESC LIMIT 1")
              .get(lead.id)
            if (!project) return text(`${lead.name} has no site-builder project yet: make one with site_brief first.`)
            return text(`Project (${project.template}): ${project.local_path}\n\nMessage to paste:\n${siteUpgrade(lead)}`)
          } catch (err) {
            return text(`The upgrade could not be prepared: ${err.message}`)
          }
        },
      ),
      tool(
        'record_demo_link',
        'Record the link of a demo made in a site builder. public=true only for a link anyone ' +
          'can open (a published *.lovable.app address, for example), which happens only after ' +
          'the owner said yes to publishing; the builder\'s own editor link is public=false. ' +
          'For a demo from our own builder that the owner published on Netlify, use builder ' +
          '"static" and public=true with its *.netlify.app address.',
        {
          lead_id: z.union([z.number(), z.string()]),
          url: z.string(),
          builder: z.enum(['lovable', 'bolt', 'v0', 'other', 'static']),
          public: z.boolean(),
        },
        async (args) => {
          try {
            const r = recordDemoLink(database(), args)
            if (!r.recorded) return text(`Not recorded: ${r.reason}.`)
            return text(`Recorded the ${r.public ? 'public' : 'editor'} demo link for ${r.name}.`)
          } catch (err) {
            return text(`The link could not be recorded: ${err.message}`)
          }
        },
      ),
      // ---- Demo builders: AI Studio, Lovable, Bolt, then our own (demostart.mjs)
      tool(
        'start_demo',
        'Start the demo for a lead in the first site builder that still has quota (the owner\'s ' +
          'order: Google AI Studio, Lovable, Bolt, then our own builder). Refuses a lead that is ' +
          'do not contact, has no mobile number, or is missing details or photos, and says exactly ' +
          'what is missing. With our own builder the demo is built at once; with a site builder it ' +
          'gives the builder, the project name and where to start, and then the Site Maker builds it ' +
          'as a background job (start_job with agent site-maker).',
        { lead_id: z.union([z.number(), z.string()]) },
        async ({ lead_id: leadId }) => {
          try {
            const r = await startDemo(database(), dir, leadId, { order: builderOrderNow() })
            if (!r.started) return text(`Not started: ${r.reason}`)
            if (r.builder === 'own') {
              onOwnBuilt(Number(leadId))
              return text(`Built with our own builder (no site builder had quota): ${r.built.pages.join(', ')} in ${r.built.folder}. Not published.`)
            }
            return text(
              `Starting in ${r.builderName}. Project name: "${r.projectName}". Now start a background job: start_job with kind ` +
                `"helper", agent "site-maker", and the task "Build the demo for lead ${leadId} in ${r.builder}: get the brief with ` +
                `builder_brief, start a new project at ${r.startUrl}, paste it exactly, and follow your steps. Never publish."`,
            )
          } catch (err) {
            return text(`The demo could not be started: ${err.message}`)
          }
        },
      ),
      tool(
        'builder_brief',
        'The exact brief to paste into a site builder (aistudio, lovable or bolt) for a lead, with ' +
          'the project name and where to start. Paste it as it is. Changes nothing.',
        { lead_id: z.union([z.number(), z.string()]), builder: z.enum(['aistudio', 'lovable', 'bolt']) },
        async ({ lead_id: leadId, builder }) => {
          try {
            const r = briefFor(database(), leadId, builder)
            if (!r.ok) return text(`No brief: ${r.reason}`)
            return text(`Builder: ${r.builderName}\nStart at: ${r.startUrl}\nProject name: "${r.projectName}"\n\nBRIEF (paste exactly):\n${r.brief}`)
          } catch (err) {
            return text(`The brief could not be made: ${err.message}`)
          }
        },
      ),
      tool(
        'builder_out_of_quota',
        'The builder said it is out of quota, credits, tokens or a rate limit. Records it (with the ' +
          'reset time if the builder showed one), leaves the half-built project as it is and notes it ' +
          'on the lead, and starts the SAME lead fresh in the next available builder. Returns the one ' +
          'sentence to tell the owner. Never continue the same project in another builder.',
        {
          lead_id: z.union([z.number(), z.string()]),
          builder: z.enum(['aistudio', 'lovable', 'bolt']),
          message_seen: z.string().describe('The builder\'s own words about the limit, exactly as shown.'),
          resets_at: z.string().optional().describe('"YYYY-MM-DD HH:MM" if the builder said when it resets.'),
          project_url: z.string().optional().describe('The half-built project\'s address from the address bar (no tokens).'),
        },
        async ({ lead_id: leadId, builder, message_seen: seen, resets_at: resetsAt, project_url: projectUrl }) => {
          try {
            const r = await builderOutOfQuota(
              database(),
              dir,
              { lead_id: leadId, builder, resets_at: resetsAt ?? null, note: seen, project_url: projectUrl ?? null },
              { order: builderOrderNow() },
            )
            if (!r.ok) return text(`Not recorded: ${r.reason}`)
            const n = r.next
            if (n.started && n.builder === 'own') onOwnBuilt(Number(leadId))
            const nextStep = !n.started
              ? `The lead could not be started again: ${n.reason}`
              : n.builder === 'own'
                ? `Our own builder made it instead: ${n.built.pages.join(', ')} in ${n.built.folder}.`
                : `Now build it fresh in ${n.builderName}: builder_brief for ${n.builder}, a NEW project at ${n.startUrl}, project name "${n.projectName}".`
            return text(`Tell the owner: "${r.message}"\n${nextStep}`)
          } catch (err) {
            return text(`The quota could not be recorded: ${err.message}`)
          }
        },
      ),
      tool(
        'finish_demo',
        'The builder has finished the demo: record the project address (from the address bar, never ' +
          'a preview link with a token) and its name inside the builder, so the owner can export it if ' +
          'the client says yes. Nothing is published.',
        {
          lead_id: z.union([z.number(), z.string()]),
          builder: z.enum(['aistudio', 'lovable', 'bolt']),
          project_url: z.string(),
          project_name: z.string().optional(),
        },
        async (args) => {
          try {
            const r = finishDemo(database(), args)
            return text(r.ok ? `Recorded: ${r.name}'s demo is in ${args.builder} as "${r.projectName}".` : `Not recorded: ${r.reason}`)
          } catch (err) {
            return text(`The demo could not be recorded: ${err.message}`)
          }
        },
      ),
      tool(
        'check_built_demo',
        'The honesty check on a builder\'s demo. Call chrome_code_text on the project\'s Code view ' +
          'first, then call this without text: it checks that read (no builder\'s preview text can be ' +
          'read). Anything unbacked (praise, years, prices, quotes, numbers) is flagged to the owner ' +
          'and noted on the demo. A demo with server files, API keys, environment variables or ' +
          'network calls is refused as not static and flagged; finish_demo then refuses it too.',
        {
          lead_id: z.union([z.number(), z.string()]),
          builder: z.enum(['aistudio', 'lovable', 'bolt']),
          text: z.string().optional().describe('Leave out: the Code view read from chrome_code_text is used.'),
        },
        async ({ lead_id: leadId, builder, text: code }) => {
          try {
            const r = checkBuiltDemo(database(), { lead_id: leadId, builder, text: code })
            if (!r.ok) return text(`Not checked: ${r.reason}`)
            const parts = []
            if (!r.static) {
              parts.push(
                `NOT STATIC, refused (flag ${r.staticFlagId} for the owner): ${r.notStatic}. Do not call finish_demo ` +
                  'and do not ask the builder to change it: stop and report this to the owner.',
              )
            }
            parts.push(r.clean ? `Claims check on ${r.source}: clean.` : `Checked ${r.source}. Flagged to the owner (flag ${r.flagId}): ${r.summary}`)
            if (r.unusedServer) parts.push(`Not counted (template files the app does not use; mention them in your report): ${r.unusedServer}`)
            return text(parts.join('\n'))
          } catch (err) {
            return text(`The demo could not be checked: ${err.message}`)
          }
        },
      ),
      // ---- Memory of past conversations (conversations.mjs) ------------------
      tool(
        'search_conversations',
        'Search what the owner said and JARVIS answered in past conversations, by words ' +
          '("prices", "Wisesa", "domain"). Use it whenever the owner refers to something ' +
          'said or decided before, instead of guessing. Changes nothing.',
        {
          query: z.string().describe('The words to look for.'),
          days: z.union([z.number(), z.string()]).optional().describe('How far back, in days (default 90).'),
        },
        async ({ query, days }) => {
          try {
            const { words, matches } = searchConversations(database(), { query, days: Number(days) || 90 })
            if (!words.length) return text('Give one or more words to search for.')
            return text(matches.length ? exchangesText(matches) : `Nothing in past conversations mentions: ${words.join(', ')}.`)
          } catch (err) {
            return text(`Past conversations could not be searched: ${err.message}`)
          }
        },
      ),
      tool(
        'recent_conversations',
        'The latest exchanges with the owner, oldest first ("what were we talking about ' +
          'yesterday?"). Changes nothing.',
        { days: z.union([z.number(), z.string()]).optional().describe('How far back, in days (default 2).') },
        async ({ days }) => {
          try {
            return text(exchangesText(recentConversations(database(), { days: Number(days) || 2 })))
          } catch (err) {
            return text(`Past conversations could not be read: ${err.message}`)
          }
        },
      ),
      tool(
        'daily_plan',
        'Start of the daily run ("start the day"): where every lead stands, today\'s first-message ' +
          'allowance, and the steps to do in order, each with its helper agent and leads, plus ' +
          'what waits for the owner at the end. Changes nothing.',
        {},
        async () => {
          try {
            return text(dailyPlanText(dailyPlan(database())))
          } catch (err) {
            return text(`The daily plan could not be made: ${err.message}`)
          }
        },
      ),
      tool(
        'publish_plan',
        'Before a demo from our own builder goes public: run every check (not do not contact, ' +
          'a WhatsApp number, the claims check clean) and get the exact Netlify command. ' +
          'Publishes nothing. Show the owner the command and ask for a yes to that exact ' +
          'publish; the owner runs it, then record the *.netlify.app address it prints with ' +
          'record_demo_link (builder static, public true).',
        { lead_id: z.union([z.number(), z.string()]) },
        async ({ lead_id: leadId }) => {
          try {
            const p = publishPlan(database(), dir, leadId)
            if (!p.ready) return text(`Not ready to publish: ${p.reason}.`)
            return text(
              `${p.name} is ready to publish from ${p.folder} to the free Netlify project "${p.site}"` +
                (p.redeploy ? ' (an update of the address already recorded)' : ' (a new public address)') +
                '. Checks passed: not do not contact, WhatsApp number, claims check clean. ' +
                'Only after the owner says yes, the owner runs this in the project folder (the first ' +
                `time, Netlify asks them to sign in in their own browser): ${p.command}`,
            )
          } catch (err) {
            return text(`The publish check failed: ${err.message}`)
          }
        },
      ),
      tool(
        'check_demo_text',
        'Check the visible text of a demo page (for example the site builder preview, read with ' +
          'chrome_page_text) for claims the saved facts do not back: praise, years, prices, ' +
          'quotes, testimonials and numbers. Use it on every page of a demo before reporting it. ' +
          'Changes nothing.',
        {
          lead_id: z.union([z.number(), z.string()]),
          page_text: z.string().describe('The page text, as chrome_page_text returned it.'),
        },
        async ({ lead_id: leadId, page_text: pageText }) => {
          try {
            const lead = database().prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
            if (!lead) return text('No lead with that id.')
            return text(claimsReport(pageText, lead).summary)
          } catch (err) {
            return text(`The page could not be checked: ${err.message}`)
          }
        },
      ),
      tool(
        'build_demo',
        'Build the demo website for one saved lead, from its real details only, into the ' +
          "project's demos folder (static pages: home, menu/products/services, about, contact; " +
          "in the lead's language). Nothing is published: the owner reviews it first. Records " +
          'the demo and sets the lead to demo built.',
        { id: z.union([z.number(), z.string()]).describe('The lead id.') },
        async ({ id }) => {
          try {
            const r = await buildDemo(database(), dir, id)
            if (!r.built) return text(`Not built: ${r.reason}.`)
            onOwnBuilt(Number(id))
            const folder = r.folder
            const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))
            const pageText = pages.map((f) => htmlText(readFileSync(join(folder, f), 'utf8'))).join('\n')
            const lead = database().prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id))
            const claims = claimsReport(pageText, lead)
            const preview = previewBase ? `${previewBase}/${encodeURIComponent(basename(r.folder))}/index.html` : null
            return text(
              `Built the ${r.kind} demo for ${r.name} in ${r.language} with ${r.photos} listing photos: ${r.pages.join(', ')} in ${r.folder}. ` +
                'Not published. The owner should review it before anything else happens.' +
                (claims.clean ? ' Claims check: clean.' : ` Claims check found something to tell the owner: ${claims.summary}`) +
                (preview
                  ? ` To show it, open a blade with kind "article", mode "live" and url ${preview} ` +
                    '(never the folder path: the display opens web addresses only).'
                  : ''),
            )
          } catch (err) {
            return text(`The demo could not be built: ${err.message}`)
          }
        },
      ),
      // ---- Outreach (SRS 4.4) ------------------------------------------------
      tool(
        'draft_message',
        'Save a WhatsApp message to a lead as a draft, after it passes the checks: the ' +
          "client's language, an English translation for the owner, a way to say no in a " +
          'first message, no pressure or fake urgency, no leftover placeholders, the demo ' +
          'link when one is published, and not to anyone marked do not contact. When ' +
          'refused, fix exactly what the reason says. Drafting sends nothing.',
        {
          lead_id: z.union([z.number(), z.string()]),
          kind: z.enum(['first', 'reply', 'follow_up']).describe('first message, a reply, or the one follow-up.'),
          text: z.string().describe("The message exactly as it would be sent, in the client's language."),
          english_text: z.string().describe('Its faithful English translation, for the owner.'),
        },
        async (args) => {
          try {
            const r = draftMessage(database(), args)
            if (!r.drafted) return text(`Not drafted: ${r.reason}.`)
            return text(
              `Draft ${r.id} saved for ${r.name}.` +
                (r.warnings?.length ? ` Note: ${r.warnings.join('; ')}.` : '') +
                ' Show the owner the message and its English translation before opening it.',
            )
          } catch (err) {
            return text(`The draft could not be saved: ${err.message}`)
          }
        },
      ),
      tool(
        'list_drafts',
        'List drafts waiting for the owner (pending or opened), or those with a given status.',
        { status: z.enum(['pending', 'opened', 'sent', 'discarded']).optional() },
        async ({ status }) => {
          try {
            const rows = listDrafts(database(), { status })
            return text(rows.length ? JSON.stringify(rows) : 'No drafts.')
          } catch (err) {
            return text(`The drafts could not be listed: ${err.message}`)
          }
        },
      ),
      tool(
        'open_draft',
        'Only after the owner has read the draft and its translation and said to go ahead: ' +
          'get the WhatsApp Web link that opens the chat with the message already typed. ' +
          'Then open that link with chrome_navigate. This does NOT send: the owner reads it ' +
          'in WhatsApp and presses Send themselves. Refused when today\'s limit is reached or ' +
          'the business is marked do not contact.',
        { id: z.union([z.number(), z.string()]).describe('The draft id.') },
        async ({ id }) => {
          try {
            const r = openDraft(database(), id)
            if (!r.opened) return text(`Not opened: ${r.reason}.`)
            return text(
              `Open this in Chrome with chrome_navigate: ${r.url}\nThe message is typed in the chat for ` +
                `${r.name}; the owner presses Send. After they confirm it went, call confirm_sent.`,
            )
          } catch (err) {
            return text(`The draft could not be opened: ${err.message}`)
          }
        },
      ),
      tool(
        'confirm_sent',
        'Record that the owner pressed Send in WhatsApp. Only when the owner says it was ' +
          'sent, never on your own. Moves a first message\'s lead to contacted and books one ' +
          'follow-up three days later.',
        { id: z.union([z.number(), z.string()]).describe('The draft id.') },
        async ({ id }) => {
          try {
            const r = confirmSent(database(), id)
            return text(r.recorded ? 'Recorded as sent.' : `Not recorded: ${r.reason}.`)
          } catch (err) {
            return text(`It could not be recorded: ${err.message}`)
          }
        },
      ),
      tool(
        'discard_draft',
        'Throw away a draft the owner does not want.',
        { id: z.union([z.number(), z.string()]).describe('The draft id.') },
        async ({ id }) => {
          try {
            return text(discardDraft(database(), id).discarded ? 'Discarded.' : 'No open draft with that id.')
          } catch (err) {
            return text(`The draft could not be discarded: ${err.message}`)
          }
        },
      ),

      // ---- Inbox (SRS 4.5, 4.6) ------------------------------------------------
      tool(
        'record_reply',
        'Record one new message from a client, with a faithful English translation. ' +
          'Clear opt-outs (STOP, TIDAK, لا, "not interested") mark the business do not ' +
          'contact automatically. Requests beyond a static site, and price questions, are ' +
          'flagged for the owner: never answer those yourself. Older or repeated messages are ignored.',
        {
          lead_id: z.union([z.number(), z.string()]),
          original_text: z.string().describe('The message exactly as the client wrote it.'),
          english_text: z.string().describe('Its faithful English translation.'),
          language: z.enum(['id', 'ar', 'en']).optional(),
          received_at: z
            .string()
            .optional()
            .describe('When it arrived, as "2026-11-18 14:05" (the time shown in WhatsApp). Default: now.'),
        },
        async (args) => {
          try {
            const r = recordIncoming(database(), args)
            if (!r.recorded) return text(`Not recorded: ${r.reason}.`)
            if (r.optedOut) return text(`Recorded. ${r.name} said no: they are now marked do not contact. Tell the owner.`)
            return text(
              `Recorded for ${r.name}.` +
                (r.flags.length
                  ? ` It needs the owner's decision (flag ${r.flags.join(', ')}): tell the owner and do not promise, refuse or price anything.`
                  : ''),
            )
          } catch (err) {
            return text(`The message could not be recorded: ${err.message}`)
          }
        },
      ),
      tool(
        'set_status',
        "Move a contacted lead forward from what the conversation shows: replied, " +
          'interested, negotiating, won, or not_interested (which also marks it do not contact). ' +
          'Statuses never go backwards.',
        {
          lead_id: z.union([z.number(), z.string()]),
          status: z.enum(['replied', 'interested', 'negotiating', 'won', 'not_interested']),
          note: z.string().optional().describe('Why, in a few words.'),
        },
        async ({ lead_id: leadId, status, note }) => {
          try {
            const r = setStatus(database(), leadId, status, note)
            if (!r.set) return text(`Not changed: ${r.reason}.`)
            return text(`${r.name} is now ${status}${r.doNotContact ? ' and marked do not contact' : ''}.`)
          } catch (err) {
            return text(`The status could not be changed: ${err.message}`)
          }
        },
      ),
      tool(
        'flag_for_owner',
        "Flag something only the owner can decide: a request beyond a static site " +
          '(beyond_static), a price question (price), a question you cannot answer truthfully ' +
          '(question), a complaint, or other.',
        {
          lead_id: z.union([z.number(), z.string()]),
          kind: z.enum(['beyond_static', 'price', 'question', 'complaint', 'other']),
          request: z.string().describe('What the client asked, in English.'),
        },
        async (args) => {
          try {
            const r = flagForOwner(database(), args)
            return text(r.flagged ? `Flag ${r.id} is waiting for the owner.` : `Not flagged: ${r.reason}.`)
          } catch (err) {
            return text(`It could not be flagged: ${err.message}`)
          }
        },
      ),
      tool(
        'list_flags',
        "List what is waiting for the owner's decision (or every flag, with all).",
        { all: z.boolean().optional() },
        async ({ all }) => {
          try {
            const rows = listFlags(database(), { all })
            return text(rows.length ? JSON.stringify(rows) : 'Nothing is waiting for the owner.')
          } catch (err) {
            return text(`The flags could not be listed: ${err.message}`)
          }
        },
      ),
      tool(
        'resolve_flag',
        "Record the owner's decision on a flag, in their words. Only when the owner has decided.",
        {
          id: z.union([z.number(), z.string()]),
          resolution: z.string().describe("The owner's decision."),
        },
        async ({ id, resolution }) => {
          try {
            const r = resolveFlag(database(), id, resolution)
            return text(r.resolved ? 'Recorded.' : `Not recorded: ${r.reason}.`)
          } catch (err) {
            return text(`It could not be recorded: ${err.message}`)
          }
        },
      ),
      tool(
        'list_follow_ups',
        'List follow-ups that are due: clients who have not replied to a first message for three days.',
        {},
        async () => {
          try {
            const rows = followUpsDue(database())
            return text(rows.length ? JSON.stringify(rows) : 'No follow-ups are due.')
          } catch (err) {
            return text(`The follow-ups could not be listed: ${err.message}`)
          }
        },
      ),

      tool(
        'mark_do_not_contact',
        'Mark a business as do-not-contact, for good: when they say no or STOP, or the ' +
          'owner says so. It is never contacted or saved again. Tell the owner afterwards.',
        {
          id: z.union([z.number(), z.string()]).describe('The lead id.'),
          note: z.string().optional().catch(undefined).describe('Why, in a few words.'),
        },
        async ({ id, note }) => {
          try {
            const result = markDoNotContact(database(), id, note)
            if (!result.marked) return text(`Not marked: ${result.reason}.`)
            return text(`${result.name} is marked do not contact${result.already ? ' (it already was)' : ''}.`)
          } catch (err) {
            return text(`The business could not be marked: ${err.message}`)
          }
        },
      ),
    ],
  })
}
