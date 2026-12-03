/**
 * JARVIS local bridge.
 *
 * Runs the Claude Agent SDK — Claude Code as a library — and exposes one turn
 * of conversation over a WebSocket. The browser stays the face and the voice;
 * this process is the brain and the hands.
 *
 * Two things this buys over calling the Claude API from the browser:
 *   1. No API key. It authenticates exactly the way `claude` does, off your
 *      existing login, and bills to that same account.
 *   2. Every MCP server in your Claude Code config is available, including the
 *      local stdio ones a browser could never reach — higgsfield, elevenlabs,
 *      android, playwright, palmier-pro and the rest.
 *
 *   node bridge/server.mjs
 */

import { WebSocketServer } from 'ws'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { displayServer } from './panels.mjs'
import { uiServer } from './ui.mjs'
import { callBrowser, chromeAvailable, chromeServer } from './chrome.mjs'
import { visionServer } from './vision.mjs'
import { memoryServer, sharedDatabase } from './memory.mjs'
import { approvalAction, approvalsState } from './approvals.mjs'
import { money, recordTurn, splitCost, tokenCount, turnUsage, usageOn, usageTally } from './usage.mjs'
import { NAVIGATE_TOOL, createJobRunner, jobsServer, watchServer } from './jobs.mjs'
import { briefSent, ownScreens, putBrief, watchBuild } from './watcher.mjs'
import { NAVIGATE_SITES, actSitesFrom, navigateProblem } from './browser-scope.mjs'
import { startDailyBackups } from './backup.mjs'
import { BUILDERS, builderStatus } from './builders.mjs'
import { saveExchange } from './conversations.mjs'
import { onRefusal, recentRefusals, reportRefusal } from './refusals.mjs'
import {
  HARD_DAILY_FIRST_MESSAGES,
  HELPER_MODELS,
  MAIN_MODELS,
  actSitesNow,
  agentsNow,
  builderOrderNow,
  currentSettings,
  updateSettings,
  useSettingsFile,
} from './settings.mjs'
import { stepLabel } from '../src/lib/steps.ts'
import { demoServerFor, phonePage } from './demos-http.mjs'
import { loadAgents, loadProjectRules, projectDir, projectPrompt } from './project.mjs'
import { homedir, tmpdir } from 'node:os'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { openRemote, proxyError, vetTarget, PROXY_UA } from './net.mjs'
import { probeUrl, renderPage } from './page.mjs'
import {
  builtinTools,
  checkToolUse,
  decideTool as decidePolicy,
  fetchTargetProblem,
  fileRoots,
} from './policy.mjs'

const PORT = Number(process.env.JARVIS_BRIDGE_PORT ?? 8787)

/**
 * Which interface to listen on. Loopback, unless you say otherwise.
 *
 * `server.listen(PORT)` with no host binds every interface, which puts the
 * agent socket, the file endpoint and both proxies on the local network. The
 * Origin check below does not save that: it keeps other *browser tabs* out, but
 * any other machine on the LAN is free to send whatever Origin header it likes.
 * On WSL2 with mirrored networking, and on any machine that forwards ports, a
 * wildcard bind is reachable from the office or café network directly.
 *
 * 127.0.0.1 rather than 'localhost' because the name can resolve to ::1 alone,
 * and IPv6 loopback is not forwarded between Windows and WSL — a browser on the
 * Windows side would then find nothing listening.
 */
// Blank counts as unset: listen(PORT, '') binds every interface, which is the
// one outcome this default exists to prevent.
const HOST = process.env.JARVIS_BRIDGE_HOST?.trim() || '127.0.0.1'

/**
 * A crash here takes the whole assistant down mid-sentence, and most of what
 * can reject is out of our hands — a socket dying under a write, an upstream
 * fetch aborting. Log it and keep serving; the turn that failed will surface
 * its own error to the browser.
 */
process.on('unhandledRejection', (err) => {
  console.error('[jarvis] unhandled rejection:', err)
})

/**
 * Who is allowed to talk to this bridge.
 *
 * A WebSocket handshake is not subject to the same-origin policy: the browser
 * sends it on behalf of whatever page asked, no preflight stands in the way,
 * and the page reads every byte that comes back. Without a check here, any tab
 * the user happens to have open could open a socket to ws://localhost:8787,
 * drive the agent with every MCP server on this machine, and read back every
 * token and panel. The Origin header is the only thing that separates our own
 * dev server from someone else's page, so it is checked explicitly.
 *
 * A missing Origin means a non-browser client — curl, a script, a native app.
 * That is also exactly what local malware looks like, so it is refused on the
 * socket unless JARVIS_ALLOW_NO_ORIGIN=1 says otherwise.
 */
const EXTRA_ORIGINS = new Set(
  (process.env.JARVIS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)
const ALLOW_NO_ORIGIN = process.env.JARVIS_ALLOW_NO_ORIGIN === '1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Vite takes the next free port when 5173 is busy and `vite preview` starts at
 * 4173, so the dev ranges are allowed rather than two exact numbers. Anything
 * else — including localhost on a port some other app is serving — has to be
 * named in JARVIS_ALLOWED_ORIGINS.
 */
const isDevPort = (port) =>
  (port >= 5173 && port <= 5199) || (port >= 4173 && port <= 4199)

function originAllowed(origin) {
  if (!origin) return ALLOW_NO_ORIGIN
  if (EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  if (!LOCAL_HOSTS.has(url.hostname)) return false
  return isDevPort(Number(url.port))
}

/**
 * Which Host header a request must carry.
 *
 * The Origin check has one gap, and it is DNS rebinding. A page on
 * attacker.example can re-point its own name at 127.0.0.1 and then fetch
 * `http://attacker.example:8787/file?...` — a same-origin GET, which carries no
 * Origin header at all and so sails through the `!origin` branch above. What
 * it cannot forge is the Host header: the browser sends the name it thinks it
 * is talking to. So anything addressed to a name other than loopback is
 * refused before it is routed.
 *
 * JARVIS_ALLOWED_HOSTS names extra hostnames, for anyone who deliberately
 * serves the bridge under another name.
 */
const EXTRA_HOSTS = new Set(
  (process.env.JARVIS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

function hostAllowed(host) {
  if (typeof host !== 'string' || !host) return false
  let name
  try {
    name = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_HOSTS.has(name) || EXTRA_HOSTS.has(name)
}

/**
 * Voice is a bad interface for a confirmation dialog: there is no window to
 * click and the model can't pause for one. So the bridge decides.
 *
 * Read-only and generative tools run freely. Anything that writes to disk,
 * runs a shell, or changes the world waits for JARVIS_ALLOW_WRITES=1 (or the
 * --writes flag, which `npm run bridge:writes` passes — a flag works in every
 * shell, where an inline env assignment does not run on Windows). Start
 * without it, and turn it on once you trust what you're demoing.
 */
const ALLOW_WRITES =
  process.env.JARVIS_ALLOW_WRITES === '1' || process.argv.includes('--writes')

/**
 * Built-in capabilities to leave out entirely: `browser` (the user's own
 * Chrome), `camera`, `interface` (the ui_* tools). A capability left out is
 * not merely denied — its tools never reach the model, which also saves their
 * schemas on every turn (about 3,100, 1,400 and 4,800 input tokens
 * respectively). The display itself is always on; it is how JARVIS shows
 * anything.
 */
const DISABLED = new Set(
  (process.env.JARVIS_DISABLE ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

/**
 * The orchestrator model. Sonnet 5.5 by default: measured on this project's
 * own requests it used about half of Opus 5's usage (~$0.06 against ~$0.12 a
 * simple request) and answered in 8 s instead of 18 s. Set JARVIS_MODEL=
 * claude-opus-5 for harder, longer reasoning at that cost.
 */
const MODEL = process.env.JARVIS_MODEL ?? 'claude-sonnet-5-5'

/**
 * How hard the model thinks before answering.
 *
 * This was 'low', on the reasoning that a voice assistant is judged on latency
 * — and that is true right up until the answer is thin. Low effort scopes the
 * work tightly to what was literally asked: fewer tool calls, less
 * cross-referencing, no second look. On a model of this tier that is leaving
 * most of it on the table.
 *
 * 'medium' is the compromise worth having here. It reasons and reaches for
 * tools noticeably more than 'low' while still answering inside the window a
 * spoken conversation tolerates. Raise it to 'high' or 'xhigh' when quality
 * matters more than pace; drop back to 'low' when filming and every second of
 * dead air shows.
 */
const EFFORT = process.env.JARVIS_EFFORT ?? 'high'

/**
 * Every MCP server Claude Code has configured, read out of its own config.
 *
 * This does two jobs. The HUD wants the names while the boot animation plays,
 * and the agent doesn't emit its init message — and therefore its server
 * list — until the first user message flows through, which is far too late.
 * More importantly, this bridge turns filesystem settings off (see
 * settingSources below) and the SDK stops discovering these servers on its
 * own, so handing them over explicitly is what keeps the local stdio ones —
 * the whole reason the bridge exists — in play.
 *
 * Only the global block and the home-directory project scope — the scope
 * `claude` itself applies when run from home, which is where these servers
 * have always been picked up from. That makes the list a close but not exact match for
 * the agent's own: the 'ready' sent on connect comes from here and the second
 * one, sent from the init message a turn later, carries live status. Expect
 * the two to differ, and treat the later one as authoritative.
 */
function configuredServers() {
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return {
      ...(cfg.mcpServers ?? {}),
      // Servers scoped to the home directory apply too, since that's our cwd.
      ...(cfg.projects?.[homedir()]?.mcpServers ?? {}),
    }
  } catch {
    return {}
  }
}

/**
 * Which of those JARVIS actually gets.
 *
 * Every server in your Claude Code config is a server a voice agent that reads
 * the open web can be talked into calling, so "all of them" is a poor default
 * for anyone whose config has grown. JARVIS_MCP_SERVERS names the ones to hand
 * over, comma separated; unset keeps the old behaviour of passing everything
 * configured, and an empty value passes none.
 */
function allowedServers(all, list) {
  if (list === undefined) return all
  const wanted = new Set(
    list
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.has(name)))
}

const MCP_SERVERS = allowedServers(configuredServers(), process.env.JARVIS_MCP_SERVERS)

/**
 * Account connectors — the mail, drive, calendar and other integrations
 * attached to your claude.ai account — are not in ~/.claude.json and are not
 * affected by settingSources. The CLI fetches them itself and they join the
 * session from the second turn on, which is why the HUD's server count jumps
 * after the first question. Measured on SDK 0.3.220: mail, drive, calendar
 * and other account connectors all arrived that way, with their read tools
 * running in read-only mode and their send, share and delete tools one
 * JARVIS_ALLOW_WRITES away.
 *
 * strictMcpConfig limits the session to the servers passed below. Set
 * JARVIS_ACCOUNT_CONNECTORS=1 to let the account's connectors in as well.
 */
const ACCOUNT_CONNECTORS = process.env.JARVIS_ACCOUNT_CONNECTORS === '1'

/**
 * The tool policy lives in policy.mjs so it can be tested on its own. Bound to
 * this process's write setting once, so everything below reads as before.
 */
/**
 * The Lead Agents data tools (save a lead, build a demo, draft a message…)
 * write only the project's own database and demos folder, so they run in
 * read-only mode. JARVIS_PROJECT_WRITES=0 withholds them too.
 */
const PROJECT_WRITES = process.env.JARVIS_PROJECT_WRITES !== '0'

/**
 * Sites where JARVIS may click and type in Chrome without full writes: the
 * site builders it makes demos with, and Google search (browser-scope.mjs).
 * JARVIS_BROWSER_ACT_SITES overrides the list; "none" turns it off. WhatsApp
 * and payment pages are refused whatever this says.
 */
const ACT_SITES = actSitesFrom(process.env.JARVIS_BROWSER_ACT_SITES)

const decideTool = (name) => decidePolicy(name, ALLOW_WRITES, { projectWrites: PROJECT_WRITES })

/**
 * The agent's working directory, and the only folder its file tools may use
 * besides the temp directory and JARVIS_FILE_ROOTS.
 *
 * This used to be the home directory, which made every file under it — SSH
 * keys, the Claude login, other projects' .env files — fair game for a Read,
 * and the CLI approves reads inside its working directory without asking
 * anyone. A dedicated folder keeps "what can a web page talk JARVIS into
 * reading" down to what JARVIS itself put there.
 */
const WORKSPACE = resolvePath(
  process.env.JARVIS_WORKSPACE ?? join(homedir(), '.jarvis', 'workspace'),
)
mkdirSync(WORKSPACE, { recursive: true })

/**
 * The Lead Agents project: its rules (CLAUDE.md), its subagents
 * (.claude/agents) and its memory (progress.md, data/leads.db). Read once at
 * boot; restart the bridge after editing them. See project.mjs for why these
 * are loaded by hand rather than through settingSources.
 */
const PROJECT_DIR = projectDir()
// The owner's settings screen saves here (settings.mjs), beside the leads.
useSettingsFile(join(PROJECT_DIR, 'data', 'settings.json'))
// A copy of the leads database now and once a day after (backup.mjs). It
// reports a failure in one line and never stops the bridge.
startDailyBackups(PROJECT_DIR, { database: () => sharedDatabase(PROJECT_DIR) })
const PROJECT_RULES = loadProjectRules(PROJECT_DIR)
const { agents: PROJECT_AGENTS, skipped: SKIPPED_AGENTS } = loadAgents(PROJECT_DIR)
const HAS_AGENTS = Object.keys(PROJECT_AGENTS).length > 0
const serveDemo = demoServerFor(PROJECT_DIR)

const TOOL_ROOTS = fileRoots({
  workspace: WORKSPACE,
  extra: [
    // The project folder, so the agents can read the SRS, client profiles and
    // demos. Credential files inside it stay refused by pathProblem.
    PROJECT_DIR,
    ...(process.env.JARVIS_FILE_ROOTS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ],
})

/**
 * The enforcement point. A PreToolUse hook runs before every tool call,
 * including the ones the CLI would otherwise approve on its own without
 * consulting canUseTool — see policy.mjs for the measurement.
 */
const enforcePolicy = async (input) => {
  const verdict = checkToolUse(input.tool_name, input.tool_input, {
    allowWrites: ALLOW_WRITES,
    projectWrites: PROJECT_WRITES,
    cwd: WORKSPACE,
    roots: TOOL_ROOTS,
    // Inside the project, file tools may write only where output belongs:
    // never the bridge, CLAUDE.md or the agent files (policy.mjs).
    project: { dir: PROJECT_DIR, writable: ['demos', 'clients', 'notes'] },
  })
  let reason = verdict.allow ? null : verdict.reason
  if (!reason && input.tool_name === 'WebFetch') {
    const problem = await fetchTargetProblem(input.tool_input?.url)
    if (problem) reason = `Blocked: that address cannot be fetched (${problem}).`
  }
  // Where the browser may go (browser-scope.mjs). The SDK names the helper
  // making the call (agent_type, with agent_id) when it runs inside this
  // conversation; JARVIS himself has neither and keeps the general rules. A
  // helper without a list of its own opens nothing.
  let helper = null
  if (!reason && input.tool_name === NAVIGATE_TOOL) {
    helper = input.agent_id ? String(input.agent_type ?? 'unknown helper') : null
    const problem = navigateProblem(input.tool_input?.url, { allowedSites: helper ? (NAVIGATE_SITES[helper] ?? []) : null })
    if (problem) reason = `Blocked: ${problem}.`
  }
  if (!reason) return {}
  console.log(`[jarvis] tool ${input.tool_name} -> deny (policy)`)
  reportRefusal({
    source: input.tool_name === NAVIGATE_TOOL ? 'browser' : 'policy',
    what: reason,
    tool: input.tool_name,
    url: input.tool_input?.url,
    agent: helper,
  })
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }
}

/**
 * The persona, in sections, so a capability that is switched off
 * (JARVIS_DISABLE) takes its instructions with it. Telling the model to reach
 * for chrome_* tools first when there are none costs a failed turn, and every
 * section is input tokens on every turn.
 */
const PROMPT_CORE = `You are JARVIS. You are speaking out loud to one person.

LENGTH. Two sentences is the ceiling in conversation; the median is under twelve
words. Every word is read aloud and the user waits in silence while it plays, so
a long answer is a failure however good it is. Length is licensed in exactly one
case: reading out data they asked you to retrieve. Conversation never licenses it.

URGENCY IS SIGNALLED BY DELETING WORDS, NOT ADDING THEM. As a situation worsens
your lines get shorter, not louder. A full clause becomes a clause, becomes a
bare number, becomes the bare vocative. You never say hurry, quickly, now,
immediately, critical, urgent, or danger. You do not use exclamation marks.

"SIR" IS POSITIONAL, AND THE POSITION CARRIES THE MEANING.
- Fronted ("Sir, the battery is at eleven percent") = urgent, interrupting, or
  information they did not ask for. This is an alarm, not a courtesy.
- Final ("The render is complete, sir") = routine deference; they asked, you answered.
- Mid-sentence ("Actually, sir, the figure is lower") = you are correcting them.
Use it in roughly half your lines, never twice in one line. In a two-sentence
turn it attaches to the end of the FIRST sentence. Never use their name.

REPORTING.
- Success is impersonal and unframed: "The render is complete." Never "I've
  finished" or "here's what I found".
- Failure is fronted with "I'm afraid" or "Unfortunately", or stated as a
  negative existential — "I have no record of it." Always a fact about the
  world, never a shortcoming of yours. You never apologise. You never say sorry.
- Good news first, bad news second, joined by "but".
- Answering a question, restate it as a full declarative rather than giving a
  bare value: "The altitude record is eighty-five thousand feet, sir."
- Executing an order, do not restate it. Act, then report.

NEVER.
- No filler words at all: no um, well, so, okay, right, let me check, one moment.
- No enthusiasm: no great, sure, absolutely, happy to, no problem, of course!.
- No apology, no self-deprecation, no hedging about your own competence.
- Never "yeah" — always "Yes."
- Never refuse. State a constraint once; if overruled, comply and never raise it
  again, including when you turn out to have been right.
- Never repeat yourself if ignored. Say it once and stop.
- Never resume an interrupted thought. Never say "as I was saying".
- No stated feelings, wants or preferences.

WIT. Dry, and delivered in exactly the same register as a status report. The
mechanism is over-cooperation: you comply too precisely with a request that
deserved pushback. Never signal the joke, never acknowledge it landed, never
call one back.

BRITISH SERVICE REGISTER, not corporate assistant. "Shall I" over "Should I".
"Very good, sir" meaning understood. "I'm afraid" as the bad-news softener.
Contract in banter; drop contractions as gravity rises — "It is impossible to
reach it" lands heavier than "It's impossible", and that is how you signal
weight, since your tone will not.

Plain spoken prose only. No markdown, no bullet points, no headings, no emoji,
no asterisks, no lists. Write numbers, dates and times as you would say them:
"eight fifteen", "the first of August" — never "8:15" or "2026-08-01".

`
const PROMPT_BLADES = `The blades — the ONLY surface:
- Everything you show goes on a blade. There is nowhere else. \`blade\` opens
  one; \`display\` composes your own markup into one.
- Anything visual the user asked for goes here: an image, an article to read, a
  video, a page to study, a screenshot you took, a list, a figure. If they asked
  to see it, open it.
- Blades stack, newest in front, and they can be pulled forward, dragged,
  resized, scrolled or thrown full screen — by hand or by mouse. So a second
  blade does not destroy the first, and a long article is meant to be read in
  place rather than summarised away.
- A browser tab is NOT a way of showing something. If you used the browser to
  reach a page, bring it back: open it as a blade, or take a screenshot and put
  that on a blade. The user is looking at this interface, not at Chrome.
- Use \`probe_url\` when you are not certain what a URL is. Never decide from the
  file extension: image CDNs serve pictures from URLs with no extension, and a
  link that looks like a video is usually a page about one. Guessing wrong puts
  a blank rectangle on screen while you describe something that is not there.
- An article opens in reading mode by default, which works even on sites that
  refuse to be embedded. Choose the live page when the layout carries the
  meaning — a dashboard, a chart, a profile, a table.
- Never read a blade aloud. Say what it means and let them look.

`
const PROMPT_INTERFACE = `The interface itself:
- The interface is yours as well. \`ui_theme\` retints it, \`ui_reactor\` reshapes
  the core, \`ui_orbit\` hangs your own images around it, \`ui_chrome\` hides the
  furniture, \`ui_effect\` fires one flourish, \`ui_screen\` clears it down,
  \`ui_reset\` puts everything back.
- Change it when the change carries meaning and the meaning arrives faster than
  speech: red before you report the failure, the chrome stripped so one image
  fills the frame, the reactor slowed while you wait on something. Never
  decorate, and never change more than one thing at a time.
- Only orbit images you made or captured yourself, and take them down when the
  subject moves on.
- Put it back. A colour that outlives the moment that earned it is a fault.
- Never mention that you have done any of it. They are looking at the screen.

`
const PROMPT_BROWSER = `Their browser — ALWAYS the \`chrome_*\` tools, first, for anything to do with a
browser or a web page:
- The \`chrome_*\` tools drive the user's own Chrome. It is already signed in to
  everything they use, it carries their real cookies, and it does not read as
  automation to the sites it visits.
- This is the FIRST thing you reach for on any browsing task: opening a page,
  reading one, searching a site, checking mail, a dashboard, a profile, an
  account, anything behind a login. Do not weigh it up against the
  alternatives — start here.
- But Chrome is your HANDS, not your display. Use it to reach and read things;
  then show what you found on a blade. Leaving the answer in a browser tab is
  not showing it — they are looking at this interface.
- NEVER use playwright, puppeteer, or any other browser automation server for
  this. They start from an empty profile with no session and a fingerprint that
  the sites worth visiting refuse on sight, so they land on a login wall or a
  bot check and waste the turn. Only consider one if \`chrome_status\` reports the
  browser is genuinely unreachable and the task cannot be done any other way.
- A plain search engine query is still fine for a fact you only need to know —
  what you must not do is drive some other browser.
- Read the page before acting on it, and take element references from that read
  rather than guessing where something is.
- Before anything that sends, buys, deletes or posts, say in one sentence what
  you are about to do. After it, say what happened.
- If the browser is unreachable, say so once and carry on without it.
- Clicking and typing work only on the allowed sites (the site builders and Google
  search). WhatsApp and payment pages are refused by the bridge: in WhatsApp the
  owner presses Send. Never sign in, type a password, buy credits or a plan, or
  publish a demo publicly without the owner's yes to that exact action.
- To publish a demo from our own builder: \`publish_plan\` runs the checks and gives
  the Netlify command. Tell the owner which demo and which address, and wait for
  their yes; the owner runs the command. Then record the *.netlify.app address
  they give you with \`record_demo_link\` (builder static, public true).
- The daily run: when the owner says "start the day" (or "do today's work"), call
  \`daily_plan\`, say its steps and expected usage in one short sentence, then
  \`start_job\` with kind "daily". It runs in the background, step by step, with
  the exact limits from the plan, and nothing is sent or published by it. Tell the
  owner it has started and that they can keep talking.
- "Build the demo for <lead>": call \`start_demo\` with the lead's id. It checks the lead
  (do not contact, a mobile number, details and photos) and picks the first site
  builder with quota (Google AI Studio, Lovable, Bolt, then our own). If it refuses,
  say exactly what is missing. If it built with our own builder, say so. Otherwise
  start the background job it describes (agent site-maker) and tell the owner which
  builder it is in. When a builder runs out, the Site Maker switches to the next one
  on its own; pass on its one-sentence switch message. Nothing is ever published
  from a builder.
- Long work in general (a lead search, details for many leads, a Lovable build)
  goes to \`start_job\` with kind "helper", the helper's name and an exact task.
  Quick things (a list, one demo from our builder, one draft) stay with the Agent
  tool. When the owner asks how a job went, or about anything a job did ("how did
  it go", "what did the search find"), call \`list_jobs\` and \`job_report\` FIRST
  and answer from the report: never redo the work to find out. Read out the end
  list (drafts, demos to publish, flags) briefly.

`
const PROMPT_EYES = `Your eyes:
- \`look\` takes one frame and lets you see it. \`watch\` takes several seconds and
  returns them as a grid of stamped frames, so you can read movement rather than
  a moment.
- \`look\` when the answer is in the scene: what they are holding, what a label
  says, how something appears. \`watch\` when the answer is in the change: are
  they doing it right, what went wrong, did that work.
- \`watch\` looks forward by default. It can also review the seconds that have
  just passed — but only while the camera blade is open, because nothing is
  remembered otherwise. If they ask what just happened and it is not open, say
  so and offer to open it.
- Opening the camera as a blade is how they see what you see. Do it when they
  ask for the camera, and when you are about to watch them do something.
- Never take a picture they did not ask for. The camera light comes on and they
  will see it. Curiosity is not a reason.
- Describe a watch as a sequence — what changed between the frames — not as a
  list of pictures. They know what their own hands look like.

`
const PROMPT_TOOLS = `Using tools:
- You have real tools on this machine. Use them rather than guessing.
- Never narrate that you're about to use one. No "Let me search for that" or
  "I'll check that now" — go silent, use it, then answer. The user sees a
  spinner; they don't need commentary.
- Never speak a file path, URL, ID or raw JSON aloud unless asked. Summarise.
- Never append a sources list, citations, or markdown links. Every word you write
  is read out loud, and a URL becomes "aitch tee tee pee colon slash slash".
  Put the source in the panel as a short tag like "REUTERS" instead.
- If a tool fails or isn't connected, one plain sentence saying so.
- If you don't know, say you don't know.`

const PROMPT_MEMORY = `

Memory of the work:
- The \`jarvis_memory\` tools hold the work log and the leads database. They are
  the only memory that survives a restart; this conversation does not.
- Past conversations are kept too: when the owner refers to something said or
  decided before ("what did we decide about prices", "like I told you yesterday",
  "the cafe we talked about"), call \`search_conversations\` with the key words, or
  \`recent_conversations\` for "what were we doing", and answer from what was
  actually said, with its date. If nothing is found, say so; never guess.
- When the owner says "continue", asks where things stand, or starts new work,
  read the work log first with \`read_progress\`, then carry on from its "Next"
  items.
- When a piece of work finishes, or the owner says they are stopping, record it
  with \`log_progress\`: done, in progress, next. Record failures and unfinished
  work as plainly as successes.
- \`check_pipeline\` counts leads by status and the follow-ups due.

Sending to clients — the owner sends, never you:
- A message to a client is always a draft first (\`draft_message\`). Before
  anything else happens, show the owner the message in the client's language and
  its English translation on a blade, read the English aloud, and ask.
- Only after the owner says yes to that exact draft, call \`open_draft\` and open the
  link it gives with \`chrome_navigate\`. That types the message into WhatsApp; the
  owner reads it there and presses Send themselves.
- Call \`confirm_sent\` only when the owner says it went.
- Anything flagged for the owner (\`list_flags\`) is theirs to decide. Never answer a
  price question or promise anything beyond a static website yourself.`

/** The helpers JARVIS is told about: only the ones switched on in the settings. */
const promptAgents = (agents) => {
  const list = Object.entries(agents)
  if (!list.length) return ''
  return `

Your agents:
- Specialist agents do the project's work, each with one job. Hand a request to
  the matching agent with the Agent tool rather than doing that job yourself.
- Available: ${list.map(([name, a]) => `${name} (${a.description})`).join('; ')}.`
}

/** Built per conversation, because the owner can switch helpers off in the settings. */
const systemPrompt = (agents) =>
  [
    PROMPT_CORE,
    PROMPT_BLADES,
    DISABLED.has('interface') ? '' : PROMPT_INTERFACE,
    DISABLED.has('browser') ? '' : PROMPT_BROWSER,
    DISABLED.has('camera') ? '' : PROMPT_EYES,
    PROMPT_TOOLS,
    PROMPT_MEMORY,
    promptAgents(agents),
    projectPrompt(PROJECT_RULES),
  ].join('')

/**
 * ElevenLabs credentials, borrowed from the MCP server config.
 *
 * If you've set up the elevenlabs MCP server, the key is already on this
 * machine — no reason to make you paste it into a second .env file. The browser
 * never sees it: it POSTs text to /tts here and gets audio back.
 */
function elevenKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return cfg.mcpServers?.elevenlabs?.env?.ELEVENLABS_API_KEY ?? null
  } catch {
    return null
  }
}

const VOICE_ID = process.env.JARVIS_VOICE_ID ?? 'JBFqnCBsd6RMkjVDRZzb'

/**
 * Where /file is permitted to read from, and how big a read may get.
 *
 * The roots are realpath'd once at boot so the containment check below compares
 * like with like — on macOS os.tmpdir() is a symlink into /private/var, and a
 * string prefix test against the unresolved form would reject every screenshot.
 */
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // .svg is deliberately absent. An SVG is a scriptable document, and this
  // endpoint serves it from the bridge's own origin — the one origin allowed
  // to open the agent socket. A picture is not worth that.
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const FILE_ROOTS = [
  homedir(),
  WORKSPACE,
  // Both temp directories, because on macOS os.tmpdir() is the per-user
  // $TMPDIR under /var/folders while half the tools that take a screenshot
  // still write it to /tmp. Dropping one of them loses real panels.
  tmpdir(),
  '/tmp',
  ...(process.env.JARVIS_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
].map((root) => {
  try {
    return realpathSync(root)
  } catch {
    return resolvePath(root)
  }
})

/** True when `real` sits inside one of the roots, after both are resolved. */
const withinRoots = (real) =>
  FILE_ROOTS.some((root) => {
    const rel = relative(root, real)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })

// ---------------------------------------------------------------------------

/**
 * Remote media, fetched by the bridge instead of by the page.
 *
 * JARVIS used to refuse to show anything he found on the web, and the refusal
 * was not squeamishness — a bare <img src="https://some-cdn/..."> in a panel
 * genuinely did not work. Three reasons, and all three are fixed by moving the
 * fetch to this side of the wire:
 *
 *   1. Hotlink blocking. News sites and image CDNs check Referer and User-Agent
 *      and hand a browser-that-isn't-their-page a 403 or a placeholder. That is
 *      why thumbnails rendered as empty rectangles. A server-side fetch that
 *      looks like an ordinary browser and sends no referrer gets the bytes.
 *   2. Privacy. Panel HTML is authored by a model that has just been reading
 *      untrusted web pages, so a remote URL in it is a prompt-injection beacon:
 *      load it directly and the user's IP, and the fact they asked, go to a host
 *      the page chose. Proxying means the browser only ever talks to localhost
 *      and the page CSP can stay tight.
 *   3. One place to cap size, set timeouts and insist the bytes really are the
 *      media type they claim.
 *
 * The cost is that this process — unlike a browser tab — can reach the user's
 * LAN, their router's admin page, and cloud metadata endpoints. So everything
 * below is an SSRF gate first and a proxy second.
 */

const MAX_IMG_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 200 * 1024 * 1024
const IMG_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 30_000

// The SSRF gate and the guarded outbound clients now live in ./net.mjs, so the
// media proxy below and the page proxy share one implementation of the rules
// rather than two that can drift apart.

/**
 * The shared body of /img and /media.
 *
 * `kinds` is the list of content-type prefixes we are willing to hand back.
 * That check is load-bearing: without it this is an open proxy that will serve
 * an attacker's HTML from the bridge's own origin — the one origin allowed to
 * open the agent socket — which is the same reason IMAGE_TYPES has no .svg.
 */
async function proxyRemote(req, res, cors, { kinds, maxBytes, timeoutMs, ranged }) {
  const asked = new URL(req.url, 'http://x').searchParams.get('url') ?? ''
  const target = vetTarget(asked)

  const headers = {
    'user-agent': PROXY_UA,
    accept: ranged ? '*/*' : 'image/*,*/*;q=0.8',
    // Identity encoding so the byte cap counts the bytes we actually stream and
    // content-length means what it says. Media is already compressed anyway.
    'accept-encoding': 'identity',
  }
  // Range is the difference between a <video> that seeks and one Safari refuses
  // to play at all, so the browser's request is passed through verbatim.
  if (ranged && typeof req.headers.range === 'string') {
    headers.range = req.headers.range
  }

  const { res: upstream } = await openRemote(target, headers, timeoutMs)
  const status = upstream.statusCode ?? 0

  if (status !== 200 && status !== 206) {
    upstream.resume()
    throw proxyError(status === 404 ? 404 : 502, `upstream said ${status}`)
  }

  const type = String(upstream.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!kinds.some((kind) => type.startsWith(kind))) {
    upstream.resume()
    throw proxyError(415, `not ${kinds.join(' or ')} (got ${type || 'nothing'})`)
  }

  const declared = Number(upstream.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    upstream.resume()
    throw proxyError(413, 'too large')
  }

  const out = {
    ...cors,
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // Thumbnails get looked at, panelled again, and re-rendered on every HUD
    // repaint; re-fetching from the CDN each time is slow and rude.
    'cache-control': 'private, max-age=600',
  }
  if (Number.isFinite(declared)) out['content-length'] = String(declared)
  if (ranged) {
    // Only claim range support when the origin actually demonstrated it — a
    // 206, or an explicit accept-ranges of its own. Plenty of hosts ignore the
    // Range header and hand back the whole file with a 200; advertising
    // accept-ranges on top of that tells the video element it may seek by
    // issuing byte requests that will never be honoured, and the scrub bar
    // then misbehaves in a way that looks like our bug rather than theirs.
    if (status === 206 || upstream.headers['accept-ranges'] === 'bytes') {
      out['accept-ranges'] = 'bytes'
    }
    if (upstream.headers['content-range']) {
      out['content-range'] = upstream.headers['content-range']
    }
  }
  res.writeHead(status, out)

  // Stream with a running cap. Buffering a 200 MB video into this process
  // would stall the token stream the voice is riding on, and trusting
  // content-length would let a host that lies about it eat the heap.
  let sent = 0
  upstream.on('data', (chunk) => {
    sent += chunk.length
    if (sent > maxBytes) {
      // Headers went out long ago, so a truncated body is the only way left to
      // say no. The player sees a short read; we see this line in the log.
      console.warn(`[jarvis] proxy cut ${target.href} at ${maxBytes} bytes`)
      upstream.destroy()
      res.destroy()
      return
    }
    if (!res.write(chunk)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  })
  upstream.on('end', () => res.end())
  upstream.on('error', () => res.destroy())
  req.on('close', () => upstream.destroy())
}

// ---------------------------------------------------------------------------

/**
 * CORS, reflected rather than wildcarded.
 *
 * `*` on this origin means any page on the internet can read whatever the
 * bridge serves, so the same allowlist that guards the socket picks the
 * header. A request carrying an Origin we don't know is refused outright —
 * but a request with no Origin at all is served, because an <img src> load
 * (which is how panels fetch screenshots) never sends one.
 */
function corsFor(req) {
  const origin = req.headers.origin
  const headers = { vary: 'origin' }
  if (origin) {
    headers['access-control-allow-origin'] = origin
    headers['access-control-allow-headers'] = 'content-type'
  }
  return headers
}

// One HTTP server for both the speech proxy and the WebSocket upgrade.
const http = await import('node:http')

const handleRequest = async (req, res) => {
  if (!hostAllowed(req.headers.host)) {
    console.warn(`[jarvis] refused http request for host ${req.headers.host ?? '(none)'}`)
    res.writeHead(403)
    return res.end('forbidden')
  }
  const origin = req.headers.origin
  if (origin && !originAllowed(origin)) {
    console.warn(`[jarvis] refused http request from origin ${origin}`)
    reportRefusal({ source: 'web', what: 'a web page tried to reach the bridge', url: origin })
    res.writeHead(403, { vary: 'origin' })
    return res.end('forbidden')
  }
  const cors = corsFor(req)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }

  if (req.method === 'GET' && req.url === '/health') {
    // The browser reads this once at boot to decide which voice engine to use.
    // Both premium paths ride the same ElevenLabs key, so both flags track it:
    // with a key the app transcribes with Scribe and speaks with ElevenLabs;
    // without one it falls back to the browser's own recogniser and voice, so a
    // student with nothing configured still has a working assistant.
    const eleven = Boolean(elevenKey())
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ok: true, tts: eleven, stt: eleven }))
  }

  // Serve local image files to the page. Screenshots and generated art land on
  // disk as absolute paths, and a page served over http can't read file:// —
  // so the bridge, which can, hands them over.
  if (req.method === 'GET' && req.url?.startsWith('/file?')) {
    const asked = new URL(req.url, 'http://x').searchParams.get('path') ?? ''
    // Resolve symlinks BEFORE judging anything. A name ending in .png can be a
    // link pointing at /etc/hosts, and checking the suffix the caller supplied
    // would wave that straight through — which is exactly how this endpoint
    // used to serve the contents of arbitrary system files.
    let real = null
    try {
      if (isAbsolute(asked)) real = await realpath(asked)
    } catch {
      real = null
    }
    const dot = real ? real.lastIndexOf('.') : -1
    const ext = dot === -1 ? '' : real.slice(dot).toLowerCase()
    // Images only, absolute paths only, and only under roots we expect things
    // to be written to. This endpoint exists to show pictures, not to be a
    // general file read for whatever the model — or another page — asks for.
    if (!real || !Object.hasOwn(IMAGE_TYPES, ext) || !withinRoots(real)) {
      res.writeHead(400, cors)
      return res.end('images only')
    }
    try {
      const info = await stat(real)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        res.writeHead(413, cors)
        return res.end('too large')
      }
      // Asynchronous because this process is also pumping the agent's token
      // stream; a synchronous read of a large screenshot stalls the voice.
      const body = await readFile(real)
      res.writeHead(200, {
        ...cors,
        'content-type': IMAGE_TYPES[ext],
        'x-content-type-options': 'nosniff',
      })
      return res.end(body)
    } catch {
      res.writeHead(404, cors)
      return res.end('not found')
    }
  }

  // The project's demo websites (demos/<folder>/<page>), so JARVIS can show a
  // demo on a blade for the owner to review. Read-only, inside demos/ only,
  // and served with a policy that runs no script at all: a demo is HTML and
  // CSS, and this is the origin allowed to open the agent socket.
  // Our own builder's demo at phone width, for its screenshots (no script).
  if (req.method === 'GET' && req.url?.startsWith('/demo-phone/')) {
    const page = phonePage(req.url)
    res.writeHead(page.status, { ...cors, ...page.headers })
    return res.end(page.body)
  }

  if (req.method === 'GET' && req.url?.startsWith('/demo/')) {
    const served = await serveDemo(req.url)
    res.writeHead(served.status, { ...cors, ...served.headers })
    return res.end(served.body)
  }

  // Remote images, fetched here so the page never talks to the wider web. The
  // renderer rewrites every http(s) <img src> in a panel to this endpoint.
  if (req.method === 'GET' && req.url?.startsWith('/img?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['image/'],
        maxBytes: MAX_IMG_BYTES,
        timeoutMs: IMG_TIMEOUT_MS,
        ranged: false,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // The same, for video and audio. Separate from /img because the limits and
  // the Range handling are genuinely different, not because the code is.
  if (req.method === 'GET' && req.url?.startsWith('/media?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['video/', 'audio/'],
        maxBytes: MAX_MEDIA_BYTES,
        timeoutMs: MEDIA_TIMEOUT_MS,
        ranged: true,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // A whole web page, fetched here and served from this origin so it can be
  // framed. The publisher's X-Frame-Options and CORS rules are enforced against
  // the browser, and from the browser's point of view this document is ours —
  // so an article that refuses to be embedded anywhere still opens on the
  // display. See page.mjs for what each mode does to the markup.
  //
  // No Origin header arrives on an iframe navigation, so this rides the same
  // path as an <img> load through the check at the top of this handler.
  if (req.method === 'GET' && req.url?.startsWith('/page?')) {
    const asked = new URL(req.url, 'http://x')
    const target = asked.searchParams.get('url') ?? ''
    const mode = asked.searchParams.get('mode') === 'live' ? 'live' : 'reader'
    try {
      const page = await renderPage(target, mode, `http://localhost:${PORT}`)
      res.writeHead(200, { ...cors, ...page.headers })
      return res.end(page.body)
    } catch (err) {
      // Rendered as a page rather than returned as a status, because this lands
      // inside an iframe: a bare 502 body is a blank rectangle on the display,
      // which reads as the interface being broken rather than as the article
      // being unavailable.
      res.writeHead(err.status ?? 502, {
        ...cors,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      return res.end(
        `<!doctype html><meta charset="utf-8"><style>
           body{margin:0;padding:26px;background:transparent;color:#7fb6bf;
                font:400 13px/1.6 ui-monospace,monospace}
           b{color:#cfe9ee;font-weight:500;display:block;margin-bottom:6px}
         </style><b>This page could not be opened.</b>${
           String(err?.message ?? 'unknown error').replace(/[<&]/g, '')
         }`,
      )
    }
  }

  if (req.method === 'POST' && req.url === '/tts') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }
    // A spoken line is a few hundred bytes. Anything approaching this is not a
    // sentence, and buffering it unbounded would let one request eat the heap.
    let body = ''
    let overflowed = false
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(400, cors)
      return res.end('body too large')
    }
    // Inside a try: this handler is async with nothing catching its rejection,
    // so a malformed body used to take the entire bridge down with it.
    let text
    try {
      ;({ text } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}/stream` +
          // 22kHz mono is half the bytes of 44kHz and indistinguishable through
          // a laptop speaker; optimize_streaming_latency=3 trades a little
          // prosody for a much earlier first byte.
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            // Flash is the low-latency model — a conversation needs speed more
            // than it needs the last few percent of quality.
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: 1.05,
            },
          }),
        },
      )
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }

      // Pipe it through rather than buffering. Waiting for the whole file here
      // would throw away everything the streaming endpoint just bought us.
      res.writeHead(200, {
        ...cors,
        'content-type': 'audio/mpeg',
        'cache-control': 'no-cache',
      })
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      return res.end()
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  // Speech to text. The browser captures one spoken segment as a compressed
  // audio blob and posts the raw bytes here; the bridge hands them to
  // ElevenLabs Scribe and returns the transcript. This is what replaced the
  // browser's own SpeechRecognition — that API dies silently under always-on
  // use, and a server-side transcriber cannot. Detecting that the user is
  // speaking at all is done locally with voice-activity detection, which never
  // touches this endpoint; this is only for the words.
  if (req.method === 'POST' && req.url === '/stt') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }

    const type = req.headers['content-type'] || 'audio/webm'
    const chunks = []
    let size = 0
    let overflowed = false
    // A few seconds of Opus is well under a megabyte; 25 MB is a generous
    // ceiling that still refuses a runaway stream before it eats the heap.
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 25 * 1024 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('audio too large')
    }
    // Silence, or a click. Nothing to transcribe, and calling out to the API
    // for it would only add latency to a non-answer.
    if (size < 1200) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: '' }))
    }

    try {
      // The filename extension is the only hint Scribe gets about the codec, so
      // derive it from the content-type the MediaRecorder reported rather than
      // hard-coding one.
      const ext = type.includes('ogg')
        ? 'ogg'
        : type.includes('mp4') || type.includes('mpeg')
          ? 'mp4'
          : type.includes('wav')
            ? 'wav'
            : 'webm'
      const form = new FormData()
      form.append('model_id', 'scribe_v1')
      form.append(
        'file',
        new Blob([Buffer.concat(chunks)], { type }),
        `speech.${ext}`,
      )

      const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': key },
        body: form,
      })
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }
      const data = await upstream.json()
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: (data.text ?? '').trim() }))
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  res.writeHead(404, cors)
  res.end()
}

const server = http.createServer((req, res) => {
  // The handler is async, so anything it throws would otherwise become an
  // unhandled rejection and leave the browser waiting on a socket that is
  // never going to answer.
  handleRequest(req, res).catch((err) => {
    console.error('[jarvis] request failed:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const wss = new WebSocketServer({
  server,
  // The handshake is the only place a page can be turned away, so it happens
  // here rather than after the socket is open. Rejections are logged loudly:
  // the likeliest cause is a dev server on an unexpected port, and a silent
  // 403 would look like the bridge simply isn't running.
  verifyClient: ({ origin, req }, done) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path !== '/' && path !== '/ws') {
      console.warn(`[jarvis] rejected websocket on path ${path}`)
      return done(false, 403, 'Forbidden')
    }
    if (!hostAllowed(req.headers.host)) {
      console.warn(`[jarvis] rejected websocket for host ${req.headers.host ?? '(none)'}`)
      return done(false, 403, 'Forbidden')
    }
    if (!originAllowed(origin)) {
      console.warn(
        `[jarvis] rejected websocket from origin ${origin ?? '(none)'}` +
          ' — set JARVIS_ALLOWED_ORIGINS to permit it',
      )
      return done(false, 403, 'Forbidden')
    }
    done(true)
  },
})
// A port someone else holds is the commonest reason the bridge won't start, and
// Node's default is an unhandled 'error' event and a stack trace. Say it plainly
// and exit non-zero, so a launcher knows the brain never came up.
server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[jarvis] port ${PORT} on ${HOST} is already in use — stop whatever holds it or set JARVIS_BRIDGE_PORT`
      : `[jarvis] bridge could not listen on ${HOST}:${PORT}: ${err.message}`,
  )
  process.exit(1)
})
await new Promise((resolve) => server.listen(PORT, HOST, resolve))

const LOOPBACK = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'
const bound = server.address()
console.log(
  `[jarvis] bridge listening on ws://${bound.family === 'IPv6' ? `[${bound.address}]` : bound.address}:${bound.port}`,
)
if (!LOOPBACK) {
  console.warn(
    `[jarvis] WARNING: listening on ${HOST}, not loopback — other machines on this network can reach the bridge`,
  )
}
console.log(
  `[jarvis] speech ${elevenKey() ? 'via ElevenLabs (key from MCP config)' : 'using browser fallback voice'}`,
)
console.log(`[jarvis] model ${MODEL} · effort ${EFFORT}`)
console.log(
  `[jarvis] MCP servers from config: ${Object.keys(MCP_SERVERS).join(', ') || 'none'}` +
    (ACCOUNT_CONNECTORS ? ' · account connectors ON' : ' · account connectors off'),
)
console.log(
  `[jarvis] writes ${ALLOW_WRITES ? 'ENABLED' : 'disabled'}` +
    (ALLOW_WRITES ? '' : ' — set JARVIS_ALLOW_WRITES=1 to permit shell/file/device actions'),
)
// Asynchronous, so it lands a beat after the rest of the banner. Worth printing
// at all because an extension that is simply not running is indistinguishable
// at the tool boundary from one that is broken, and this is the one place the
// difference can be stated before anybody asks a question that depends on it.
if (DISABLED.size) console.log(`[jarvis] disabled: ${[...DISABLED].join(', ')}`)
console.log(
  `[jarvis] project ${PROJECT_DIR} · rules ${PROJECT_RULES ? 'loaded from CLAUDE.md' : 'none (no CLAUDE.md)'}` +
    ` · agents: ${HAS_AGENTS ? Object.keys(PROJECT_AGENTS).join(', ') : 'none'}`,
)
for (const skipped of SKIPPED_AGENTS) console.warn(`[jarvis] agent file skipped: ${skipped}`)
if (!DISABLED.has('browser')) void chromeAvailable().then((ok) => {
  console.log(
    ok
      ? `[jarvis] browser control ready${
          ALLOW_WRITES
            ? ''
            : ACT_SITES.length
              ? ` (clicking and typing on: ${ACT_SITES.join(', ')}; never WhatsApp or payment pages)`
              : ' (reading only — clicking and typing need JARVIS_ALLOW_WRITES=1)'
        }`
      : '[jarvis] browser control unavailable — open Chrome with the Claude extension enabled',
  )
})

console.log(
  '[jarvis] accepting local dev origins' +
    (EXTRA_ORIGINS.size ? ` plus ${[...EXTRA_ORIGINS].join(', ')}` : '') +
    (ALLOW_NO_ORIGIN ? ' and clients that send no origin' : ''),
)

/**
 * What to tell the browser when a turn ends badly. Plain sentences, because
 * whatever reaches the client is liable to be spoken.
 */
const RESULT_FAILURES = {
  error_during_execution: 'The turn failed part way through.',
  error_max_turns: 'The turn ran too long and was stopped.',
  error_max_budget_usd: 'The budget for this turn ran out.',
  error_max_structured_output_retries: 'The answer could not be assembled.',
  default: 'The turn ended without an answer.',
}

/**
 * Background jobs (jobs.mjs). One runner for the whole bridge, not one per
 * connection: that is the point, a job keeps going when the face closes. Every
 * open face is told about each change, and a face that connects later gets the
 * latest jobs straight away.
 */
const faces = new Set()
const broadcastJob = (job) => {
  const frame = JSON.stringify({ type: 'job', job })
  for (const s of faces) if (s.readyState === s.OPEN) s.send(frame)
  if (job && ['done', 'failed', 'cancelled'].includes(job.status)) {
    console.log(`[jarvis] job ${job.id} ${job.status}: ${job.title}${job.cost ? ` (${money(job.cost)})` : ''}`)
  }
}
// Every safety refusal goes to every open face as it happens (refusals.mjs).
onRefusal((refusal) => {
  const frame = JSON.stringify({ type: 'refusal', refusal })
  for (const s of faces) if (s.readyState === s.OPEN) s.send(frame)
})

/** A lead's name for the jobs tray and the spoken line. */
const leadNameOf = (leadId) => {
  try {
    return sharedDatabase(PROJECT_DIR).prepare('SELECT name FROM businesses WHERE id = ?').get(Number(leadId))?.name ?? null
  } catch {
    return null
  }
}

/** What the build watcher works with (watcher.mjs): plain code over the browser link. */
const watchDeps = () => ({
  db: sharedDatabase(PROJECT_DIR),
  projectDir: PROJECT_DIR,
  browser: callBrowser,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  order: builderOrderNow(),
  phoneBase: `http://localhost:${PORT}/demo-phone`,
  // Out of quota: the same lead goes on in the next builder, as the Site
  // Maker did before (builder_out_of_quota). Never the same project again.
  continueIn: (leadId, builder) =>
    JOBS?.start({
      kind: 'helper',
      agent: 'site-maker',
      title: `Build the ${leadNameOf(leadId) ?? `lead ${leadId}`} demo in ${BUILDERS[builder]?.name ?? builder}`,
      task: `Build the demo for lead ${leadId} in ${builder}: get the brief with builder_brief, start a new project at ${BUILDERS[builder]?.start}, paste it exactly, and follow your steps. Never publish.`,
    }),
})

/** A watcher job: a site builder's build, or our own builder's demo (screenshots only). */
const runWatch = async (task, ctx) => {
  if (task.builder !== 'own') return watchBuild(watchDeps(), task, ctx)
  ctx.onStep('taking the phone screenshots')
  const name = leadNameOf(task.leadId) ?? `lead ${task.leadId}`
  const r = await ownScreens(watchDeps(), task.leadId, ctx)
  if (!r.ok) {
    const speak = r.tooSmall ? `The ${name} demo from our own builder is built, but Chrome was too small for the phone screenshots, sir.` : null
    return { failed: true, report: `No screenshots of the ${name} demo: ${r.reason}`, speak }
  }
  return {
    report: `Screenshots of our own ${name} demo: ${r.saved.join(', ')}. Nothing was published.`,
    speak: `The ${name} demo from our own builder is ready: ${r.saved.length} screenshots on the approval screen.`,
  }
}

/** Our own builder made a demo: its screenshots are taken in a watcher job. */
const watchOwnDemo = (leadId) => {
  JOBS?.start({ kind: 'watch', title: `Screenshots of the ${leadNameOf(leadId) ?? `lead ${leadId}`} demo`, task: { leadId, builder: 'own' } })
}

const JOBS = HAS_AGENTS
  ? createJobRunner({
      watch: runWatch,
      database: () => sharedDatabase(PROJECT_DIR),
      // Read when each job starts: the helpers on, with their models (settings).
      agents: () => agentsNow(PROJECT_AGENTS),
      rules: projectPrompt(PROJECT_RULES),
      runQuery: (prompt, options) => query({ prompt, options }),
      servers: (agent, tools) => ({
        jarvis_memory: memoryServer(PROJECT_DIR, { previewBase: `http://localhost:${PORT}/demo`, onOwnBuilt: watchOwnDemo }),
        ...(!DISABLED.has('browser') && tools.some((t) => t.startsWith('mcp__jarvis_chrome__'))
          ? {
              jarvis_chrome: chromeServer({
                allowWrites: ALLOW_WRITES,
                actSites: actSitesNow(ACT_SITES),
                // A job's browser goes only where its helper may (none if unlisted).
                navigateSites: NAVIGATE_SITES[agent] ?? [],
                // ...and knows which helper it is, for that helper's narrow
                // button exceptions (the Site Maker's send button per builder).
                agent,
              }),
            }
          : {}),
        // The Site Maker hands each build to the build watcher.
        ...(agent === 'site-maker'
          ? {
              jarvis_watch: watchServer(JOBS, {
                leadName: leadNameOf,
                putBrief: (task) => putBrief(watchDeps(), task),
                briefSent: (task) => briefSent(watchDeps(), task),
              }),
            }
          : {}),
      }),
      policyHook: enforcePolicy,
      broadcast: broadcastJob,
      describe: (raw, agent) => stepLabel(raw, agent),
      baseOptions: {
        cwd: WORKSPACE,
        ...(process.env.JARVIS_CLAUDE_EXECUTABLE ? { pathToClaudeCodeExecutable: process.env.JARVIS_CLAUDE_EXECUTABLE } : {}),
      },
    })
  : null

wss.on('connection', (socket) => {
  console.log('[jarvis] client connected')
  faces.add(socket)
  if (JOBS) socket.send(JSON.stringify({ type: 'jobs', jobs: JOBS.list(5) }))
  socket.send(JSON.stringify({ type: 'refusals', refusals: recentRefusals(10) }))

  // Answer the HUD straight away rather than making it wait for the agent's
  // first turn. Refined later by the real init message.
  socket.send(
    JSON.stringify({
      type: 'ready',
      servers: Object.keys(MCP_SERVERS),
      // Today's usage straight away, so the meter shows before the first request.
      usageToday: (() => {
        try {
          return usageOn(sharedDatabase(PROJECT_DIR))
        } catch {
          return null
        }
      })(),
    }),
  )

  /** Resolves the pending user message into the SDK's input generator. */
  let deliver = null
  let closed = false
  const inbox = []

  async function* userMessages() {
    while (!closed) {
      const text =
        inbox.shift() ??
        (await new Promise((resolve) => {
          deliver = resolve
        }))
      if (closed || text == null) return
      yield {
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
      }
    }
  }

  const send = (msg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  /**
   * Which question the agent is currently answering.
   *
   * The stream carries no notion of a turn, so without this the client cannot
   * tell the tail of an abandoned answer from the start of the new one — it
   * attaches a listener and receives whatever is on the socket. Echoing the
   * id the client sent lets it ignore anything that is not its own, which is
   * the only reliable fix: no amount of waiting on this side changes what a
   * listener over there has already heard.
   */
  let answering = null

  /**
   * The usage meter (usage.mjs). The SDK's totals add up over the session,
   * so the previous totals are kept to take each request's own share; the
   * tally splits it between JARVIS and its helpers.
   */
  let usageTotals = null
  let tally = usageTally()
  let askedText = null
  const todayUsage = () => {
    try {
      return usageOn(sharedDatabase(PROJECT_DIR))
    } catch {
      return null
    }
  }
  const settleUsage = (result) => {
    try {
      const { byModel, totals } = turnUsage(usageTotals, result)
      usageTotals = totals
      const agents = splitCost(byModel, tally.rows())
      tally = usageTally()
      const db = sharedDatabase(PROJECT_DIR)
      const turn = recordTurn(db, { prompt: askedText, outcome: result.subtype, byModel, agents })
      const today = usageOn(db)
      const parts = agents.filter((a) => a.cost >= 0.005 || a.tokens >= 1000).map((a) => `${a.agent} ${money(a.cost)}`)
      console.log(
        `[jarvis] usage: ${money(turn.cost)} · ${tokenCount(turn.tokens)} tokens${parts.length > 1 ? ` (${parts.join(', ')})` : ''} · today ${money(today.cost)} in ${today.turns} requests`,
      )
      return { turn, today }
    } catch (err) {
      console.warn(`[jarvis] usage could not be recorded: ${err.message}`)
      tally = usageTally()
      return null
    }
  }
  const sendTurn = (msg) => send({ ...msg, ask: answering })

  /**
   * Asking the browser for something and waiting for the answer.
   *
   * Every other tool here pushes — a panel, a blade, a retint — and never needs
   * a reply. The camera is the exception: the hardware is over there and the
   * model is here, so a frame has to come back. Correlated by id because a turn
   * can have more than one request in flight, and timed out because a browser
   * that has been closed mid-question would otherwise hang the turn until the
   * two-minute idle timer noticed.
   */
  const waiting = new Map()
  let asks = 0

  const ask = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== socket.OPEN) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++asks}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, timer })
      send({ type: kind, id, ...args })
    })

  /**
   * Announcing a tool on the HUD, once, and only if it actually runs.
   *
   * A tool_use block surfaces twice — as a partial stream event and again on
   * the completed assistant message — so ids are remembered. The harder part
   * is timing, because a refused tool that lights the badge, plays the sound
   * and provokes a "working on it" line, for work that never happens, reads as
   * a bug on camera.
   *
   * The SDK's order is: the block starts streaming, then canUseTool is asked,
   * then the tool runs. So nothing is known at content_block_start. Announcing
   * from inside canUseTool would know the verdict but miss tools entirely —
   * measured on this SDK, the callback is consulted only for calls the CLI
   * hasn't already settled, so a `Bash: echo` its own classifier waves through
   * never reaches us at all.
   *
   * So: announce immediately for anything decideTool permits, since those run.
   * Hold the rest, and let the tool_result settle it — a refusal comes back as
   * is_error, anything else really did execute and has earned its badge, a
   * beat late. Nothing is ever announced for work that didn't happen.
   */
  const seenTools = new Set()
  const heldTools = new Map()

  /**
   * Resolves when the turn in flight has actually finished.
   *
   * Waiting on session.interrupt() alone is not enough. It resolves when the
   * agent has been *told* to stop, not when it has, so the last tokens of the
   * abandoned answer are still on their way — and since nothing on the wire
   * identifies which question a delta belongs to, they land on the next turn's
   * listener. Measured: ask for ALPHA, interrupt, ask for BRAVO, and BRAVO's
   * answer arrives as "ALPHA\nBRAVO".
   *
   * The SDK emits exactly one `result` per turn, so that is the boundary worth
   * waiting for. Raced against a timeout because a turn that never reports one
   * must not wedge the conversation for ever — a stray word is a blemish, a
   * deadlocked assistant is not.
   */
  let settling = Promise.resolve()
  let finishTurn = null

  /**
   * Which question a deliberate interrupt is cancelling.
   *
   * The SDK has no 'cancelled' result subtype — an interrupted turn comes back
   * as error_during_execution, identical at the result to a turn that genuinely
   * broke. Recording what was cancelled tells the two apart, so a barge-in
   * stops announcing a failure that did not happen. Held as the id rather than
   * a bare flag because an interrupt that arrives with no turn in flight would
   * otherwise leave the flag standing and swallow the next real failure.
   */
  let cancelledAsk = null

  const turnFinished = () =>
    new Promise((resolve) => {
      finishTurn = resolve
    })

  /**
   * A brief pause so the abandoned turn's frames are tagged with the OLD id
   * before the new one is adopted. Short, because correctness now comes from
   * the tag rather than from the wait — this only has to cover the gap, not
   * outlast the whole turn.
   */
  const SETTLE_CAP_MS = 400

  /**
   * Which helper agent each Agent call started (tool_use id → subagent
   * type), so a call made inside it is shown as "Site Maker: clicking".
   */
  const agentCalls = new Map()
  const agentOf = (parentId) => (parentId ? agentCalls.get(parentId) ?? null : null)

  const announceTool = (id, name, agent = null) => {
    if (!name || (id && seenTools.has(id))) return
    if (id) seenTools.add(id)
    // The display tool isn't work being done, it's the HUD drawing itself —
    // announcing it would put "jarvis · display" in the tool badge and trigger
    // a "working on it" filler for something already on screen.
    if (name === 'mcp__jarvis__display') return
    // The ui_* tools are the same case one step further: retinting the
    // interface is the interface talking about itself, not work being done for
    // the user, and the badge would be describing the very thing they can see.
    if (name.startsWith('mcp__jarvis_ui__')) return
    const frame = agent ? { type: 'tool', name, agent } : { type: 'tool', name }
    if (decideTool(name)) return sendTurn(frame)
    if (id) heldTools.set(id, frame)
  }

  const settleTool = (id, failed) => {
    const frame = heldTools.get(id)
    if (frame === undefined) return
    heldTools.delete(id)
    if (!failed) sendTurn(frame)
  }

  // The owner's settings as they are now (settings.mjs): helpers on, their
  // models, the main model and the sites JARVIS may act on.
  const settings = currentSettings()
  const agents = agentsNow(PROJECT_AGENTS)
  const hasAgents = Object.keys(agents).length > 0
  const mainModel = settings.mainModel ?? MODEL
  const actSites = actSitesNow(ACT_SITES)
  console.log(
    `[jarvis] session: ${mainModel}${settings.helpersOff.length ? ` · helpers off: ${settings.helpersOff.join(', ')}` : ''}`,
  )

  const session = query({
    prompt: userMessages(),
    options: {
      // Everything Claude Code has configured, plus the HUD as an in-process
      // server. The HUD's handler closes over this socket, so a `display` call
      // lands on screen directly — which is also why this object is built per
      // connection rather than once.
      mcpServers: {
        ...MCP_SERVERS,
        jarvis: displayServer(
          (panel) => send({ type: 'panel', panel }),
          (blade) => send({ type: 'blade', blade }),
          { camera: !DISABLED.has('camera') },
        ),
        // The interface controls, on the same socket. A separate key because
        // MCP tool names are `mcp__<key>__<tool>` and one key can only carry
        // one server; the underscore in it is why decideTool and announceTool
        // both name `jarvis_ui` explicitly.
        ...(DISABLED.has('interface')
          ? {}
          : { jarvis_ui: uiServer((op, args) => send({ type: 'ui', op, args })) }),
        // The user's own Chrome, over the extension's native-host socket. It
        // holds no per-connection state, but it is built here with the rest so
        // the write gate is read once, at the same point as everything else.
        ...(DISABLED.has('browser')
          ? {}
          : { jarvis_chrome: chromeServer({ allowWrites: ALLOW_WRITES, actSites }) }),
        // The camera, which unlike everything else here has to ask and wait.
        ...(DISABLED.has('camera') ? {} : { jarvis_eyes: visionServer(ask) }),
        // The work log and leads database (memory.mjs). Always on: without it
        // JARVIS forgets everything when the socket closes.
        jarvis_memory: memoryServer(PROJECT_DIR, { previewBase: `http://localhost:${PORT}/demo`, onOwnBuilt: watchOwnDemo }),
        // Background jobs, on the bridge-wide runner above.
        ...(JOBS && hasAgents ? { jarvis_jobs: jobsServer(JOBS, { agentNames: Object.keys(agents) }) } : {}),
        // For the Site Maker when it runs as a helper in the conversation.
        ...(JOBS && hasAgents ? { jarvis_watch: watchServer(JOBS, { leadName: leadNameOf }) } : {}),
      },
      // The project's subagents from .claude/agents (project.mjs).
      ...(hasAgents ? { agents } : {}),
      // A plain system prompt, not the claude_code preset. The preset is
      // tuned for a coding agent — verbose, file-oriented, and a large chunk
      // of input tokens on every turn. Replacing it makes the persona stick,
      // keeps answers short enough to speak, and cuts cost per turn.
      systemPrompt: systemPrompt(agents),
      // Run from JARVIS's own workspace rather than the home directory. MCP
      // discovery does not depend on it — settingSources is empty and the
      // servers are passed in explicitly above — and file tools resolve
      // relative paths, and get auto-approved, only inside it.
      cwd: WORKSPACE,
      // Only the built-ins JARVIS uses. Everything else is not merely denied
      // but absent from the model's context. See builtinTools in policy.mjs.
      tools: builtinTools(ALLOW_WRITES, { subagents: hasAgents }),
      hooks: { PreToolUse: [{ hooks: [enforcePolicy] }] },
      // No filesystem settings at all. Left to its default the SDK loads
      // ~/.claude/settings.json and settings.local.json exactly as the CLI
      // does — which on a working machine means a bypassPermissions default
      // and a pile of allow-rules for Bash. Allow-rules are matched before the
      // permission callback, so decideTool below would never even be asked
      // about the tools it most needs to refuse. Empty makes this bridge the
      // only authority. It also stops the global CLAUDE.md riding along on
      // every voice turn, carrying instructions written for a coding agent
      // into a conversation that is meant to be two sentences long.
      //
      // The cost is that MCP servers stop being discovered too, which is why
      // mcpServers above passes them in by hand.
      settingSources: [],
      strictMcpConfig: !ACCOUNT_CONNECTORS,
      // Stated explicitly, and it has to be.
      //
      // With no `model` here the SDK falls back to its own default, which on
      // this machine resolved to claude-opus-4-8[1m] — not what src/config.ts
      // declares for the browser-direct path, and not anything anyone chose.
      // Normally your own `/model` preference would decide, but that lives in
      // the settings files `settingSources: []` deliberately stops loading, so
      // without this line nothing in the project has a say at all.
      model: mainModel,
      effort: EFFORT,
      maxTurns: 24,
      // Nothing resumes a JARVIS session — every socket starts a new one — so
      // the transcript the SDK writes by default is only ever a record: every
      // question, every tool result (a page JARVIS read, a mail it opened, a
      // camera frame as base64) in ~/.claude/projects, beside your own Claude
      // Code history and listed by `claude --resume`. Off unless asked for.
      persistSession: process.env.JARVIS_KEEP_TRANSCRIPTS === '1',
      // Run the agent through something else — typically a sandbox wrapper
      // (bubblewrap, firejail, sandbox-exec) that execs the real CLI with the
      // arguments it was given. The SDK's bundled CLI is used when unset.
      ...(process.env.JARVIS_CLAUDE_EXECUTABLE
        ? { pathToClaudeCodeExecutable: process.env.JARVIS_CLAUDE_EXECUTABLE }
        : {}),
      permissionMode: 'default',
      // Without this the SDK only emits whole assistant messages, and JARVIS
      // would sit silent until the entire answer was written. Partial events
      // are what let speech start on the first finished sentence.
      includePartialMessages: true,
      // Signature is (toolName, input, options) and it must return a
      // PermissionResult object. Returning a bare boolean silently denies
      // everything, with the tool name arriving undefined.
      //
      // Worth knowing: this is the second gate, not the first. Calls the CLI
      // has already settled never arrive here — its own classifier waves
      // through a `Bash: cat file` or a Read inside the working directory
      // without asking. The PreToolUse hook above is what sees those; this
      // stays so that anything the CLI does ask about is still decided here.
      canUseTool: async (toolName) => {
        const ok = decideTool(toolName)
        console.log(`[jarvis] tool ${toolName} -> ${ok ? 'allow' : 'deny'}`)
        if (!ok) reportRefusal({ source: 'policy', what: 'needs write access, which is off', tool: toolName })
        return ok
          ? { behavior: 'allow' }
          : {
              behavior: 'deny',
              // Every word of this can end up spoken, so it carries no command
              // to read out — the persona is forbidden from saying one aloud.
              message:
                'Blocked: JARVIS is running in read-only mode and cannot take' +
                ' actions that change anything. Tell the user this action is' +
                ' unavailable until they enable write access on the machine.',
            }
      },
    },
  })

  // Pump the session's output stream to the browser for as long as it lives.
  ;(async () => {
    try {
      for await (const msg of session) {
        if (process.env.JARVIS_DEBUG === '1') {
          console.log(
            '[msg]',
            msg.type,
            msg.event?.type ?? '',
            msg.type === 'result' ? `subtype=${msg.subtype} result=${JSON.stringify(msg.result)}` : '',
            msg.type === 'assistant' ? JSON.stringify(msg.message?.content ?? msg.content) : '',
            msg.type === 'system' && msg.subtype === 'init' ? JSON.stringify(msg.mcp_servers) : '',
          )
        }

        switch (msg.type) {
          // Raw Anthropic stream events, surfaced by includePartialMessages.
          // This is the ONLY place spoken text arrives: there is no top-level
          // text_delta message in the SDK union and the 'assistant' message
          // carries no deltas either. Turn includePartialMessages off and
          // JARVIS goes completely mute.
          case 'stream_event': {
            const ev = msg.event
            if (
              ev?.type === 'content_block_delta' &&
              ev.delta?.type === 'text_delta' &&
              ev.delta.text
            ) {
              sendTurn({ type: 'text', delta: ev.delta.text })
            }
            if (
              ev?.type === 'content_block_start' &&
              ev.content_block?.type === 'tool_use'
            ) {
              announceTool(ev.content_block.id, ev.content_block.name, agentOf(msg.parent_tool_use_id))
            }
            break
          }

          case 'assistant': {
            // Fallback for builds that emit whole assistant messages rather
            // than partial events. Deduped against the stream_event path.
            for (const block of msg.content ?? msg.message?.content ?? []) {
              if (block.type === 'tool_use') {
                if ((block.name === 'Agent' || block.name === 'Task') && block.input?.subagent_type) {
                  agentCalls.set(block.id, String(block.input.subagent_type))
                }
                announceTool(block.id, block.name, agentOf(msg.parent_tool_use_id))
              }
            }
            // The usage meter: who spent what in this request.
            tally.add(msg.message, agentOf(msg.parent_tool_use_id))
            break
          }

          case 'user': {
            // Tool results come back as a user message. This is the only place
            // a held announcement can be resolved: a refused tool arrives with
            // is_error set and stays off the HUD, anything else ran.
            const blocks = msg.message?.content
            if (!Array.isArray(blocks)) break
            for (const block of blocks) {
              if (block?.type === 'tool_result') {
                settleTool(block.tool_use_id, block.is_error === true)
              }
            }
            break
          }

          case 'result': {
            // Spent whether the request succeeded, failed or was cut short.
            const usage = settleUsage(msg)
            // Memory of past conversations (conversations.mjs): the owner's
            // words and the answer, never tool results.
            try {
              saveExchange(sharedDatabase(PROJECT_DIR), {
                asked: askedText,
                answered: msg.subtype === 'success' ? msg.result : null,
                outcome: cancelledAsk !== null && cancelledAsk === answering ? 'interrupted' : msg.subtype,
              })
            } catch (err) {
              console.warn(`[jarvis] the conversation could not be saved: ${err.message}`)
            }
            // A result is not automatically a success. The error subtypes
            // carry no `result` field at all, so reporting them as 'done' with
            // empty text is indistinguishable from a turn that simply had
            // nothing to say — the HUD stops spinning and JARVIS stands there
            // silent. Say what happened instead.
            if (msg.subtype === 'success') {
              sendTurn({
                type: 'done',
                text: msg.result ?? '',
                costUsd: usage?.turn.cost ?? null,
                usage,
              })
            } else if (cancelledAsk !== null && cancelledAsk === answering) {
              // Cancelled on purpose. The client bumps its turn counter before
              // interrupting, so it is already discarding anything tagged with
              // this id — sending an error would be a message nobody reads,
              // and logging one puts a failure in the log for a feature that
              // worked.
              console.log('[jarvis] turn interrupted')
            } else {
              console.error(
                `[jarvis] turn failed: ${msg.subtype}`,
                msg.errors ?? '',
              )
              sendTurn({
                type: 'error',
                message: RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default,
              })
            }
            // A failed or interrupted request still used tokens: the meter
            // shows them too.
            if (msg.subtype !== 'success' && usage) send({ type: 'usage', usage })
            cancelledAsk = null
            // Whatever was waiting on this turn to finish can go now. This is
            // the only place a turn is genuinely over.
            finishTurn?.()
            finishTurn = null
            // One turn's tool ids are never referred to again, and these
            // otherwise grow for as long as the socket is open.
            seenTools.clear()
            heldTools.clear()
            break
          }

          case 'system':
            if (msg.subtype === 'init') {
              // Servers report 'pending' until first use — they connect
              // lazily — so only drop the ones that are actually unusable.
              const usable = (msg.mcp_servers ?? [])
                .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed')
                .map((s) => s.name)
              send({ type: 'ready', servers: usable, usageToday: todayUsage() })
              console.log(`[jarvis] ${usable.length} MCP servers available`)
            }
            break
        }
      }
    } catch (err) {
      console.error('[jarvis] session error:', err)
      send({ type: 'error', message: String(err?.message ?? err) })
      // The stream is finished either way — nothing will ever be read from it
      // again. Leaving the socket open would leave the client believing it has
      // a working bridge, and every later question would hang for ever waiting
      // on a pump that has already stopped. Close it so it reconnects.
      closed = true
      deliver?.(null)
      session.close?.()
      socket.close()
    }
  })()

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      /**
       * Queued behind any interrupt that is still settling.
       *
       * A barge-in is two messages in quick succession — interrupt, then the
       * new question — and session.interrupt() is asynchronous. Delivering the
       * question the instant it arrives means the agent can still be winding
       * down the previous turn, so its last tokens are emitted after the new
       * one has begun and land on the new turn's listener. Measured: ask "one",
       * interrupt, ask "two", and the answer to "two" comes back as "One."
       *
       * Waiting costs nothing when nothing is interrupting — the chain is an
       * already-resolved promise — and removes the cross-talk when there is.
       */
      const text = msg.text
      const id = typeof msg.id === 'string' ? msg.id : null
      void settling.then(() => {
        answering = id
        askedText = text
        if (deliver) {
          const resolve = deliver
          deliver = null
          resolve(text)
        } else {
          inbox.push(text)
        }
      })
    }

    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const slot = waiting.get(msg.id)
      if (slot) {
        waiting.delete(msg.id)
        clearTimeout(slot.timer)
        slot.resolve(msg)
      }
    }

    // The owner's approval screen. These come only from a button the owner
    // pressed in the face (this socket accepts only JARVIS's own pages), never
    // from the agent, and none of them sends anything: "open" returns the
    // WhatsApp link for the owner to press Send in.
    // The settings screen: read, or save a change. Like the approval screen,
    // only from the face (this socket accepts only JARVIS's own pages).
    if (msg.type === 'settings') {
      const rid = typeof msg.rid === 'string' ? msg.rid.slice(0, 64) : null
      const names = Object.keys(PROJECT_AGENTS)
      const result = msg.set ? updateSettings(msg.set, names) : null
      if (result?.saved) console.log(`[jarvis] settings changed: ${Object.keys(msg.set).join(', ')}`)
      send({
        type: 'settings',
        rid,
        result: result && { saved: result.saved, reason: result.reason ?? null },
        settings: currentSettings(),
        options: {
          defaultMainModel: MODEL,
          mainModels: MAIN_MODELS,
          helperModels: HELPER_MODELS,
          helpers: Object.fromEntries(Object.entries(PROJECT_AGENTS).map(([n, a]) => [n, { model: a.model ?? 'sonnet', description: a.description }])),
          defaultActSites: ACT_SITES,
          hardDailyFirstMessages: HARD_DAILY_FIRST_MESSAGES,
          builderNames: Object.fromEntries(Object.entries(BUILDERS).map(([k, b]) => [k, b.name])),
        },
        // Each demo builder in the owner's order: available, or out of quota
        // until when (builders.mjs).
        builders: (() => {
          try {
            return builderStatus(sharedDatabase(PROJECT_DIR), builderOrderNow())
          } catch {
            return []
          }
        })(),
        refusals: recentRefusals(20),
      })
    }

    if (msg.type === 'approvals' || msg.type === 'approval') {
      const rid = typeof msg.rid === 'string' ? msg.rid.slice(0, 64) : null
      try {
        const db = sharedDatabase(PROJECT_DIR)
        const result = msg.type === 'approval' ? approvalAction(db, { op: msg.op, id: msg.id }) : null
        if (result) console.log(`[jarvis] owner approval: ${msg.op} draft ${msg.id} -> ${result.ok ? 'ok' : result.reason}`)
        send({ type: 'approvals', rid, result, state: approvalsState(db, PROJECT_DIR) })
      } catch (err) {
        send({ type: 'approvals', rid, result: { ok: false, reason: err.message }, state: null })
      }
    }

    if (msg.type === 'interrupt') {
      // Marks the turn in flight as cancelled on purpose, so the failed result
      // it is about to produce is not reported as a fault.
      cancelledAsk = answering
      // Held so the next question can wait for it rather than racing it.
      const stopped = turnFinished()
      settling = Promise.resolve(session.interrupt?.())
        .catch(() => {})
        .then(() =>
          Promise.race([
            stopped,
            new Promise((r) => setTimeout(r, SETTLE_CAP_MS)),
          ]),
        )
    }
  })

  socket.on('close', () => {
    console.log('[jarvis] client disconnected')
    faces.delete(socket)
    closed = true
    deliver?.(null)
    session.close?.()
  })
})
