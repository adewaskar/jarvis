import type { AskHandlers } from './anthropic'
import type { Blade, Panel } from '../store'
import { BRIDGE_WS_URL } from '../config'
import { stepLabel } from './steps'

/**
 * Client for the local bridge (see bridge/server.mjs).
 *
 * Same `ask()` shape as the browser-direct path, so App.tsx doesn't care which
 * brain is behind it. The difference is what's reachable: this one runs on your
 * machine, so every MCP server in your Claude Code config is in play.
 *
 * The socket is the session. The bridge holds one Claude Agent SDK query per
 * connection and the whole conversation lives inside it, so a dropped socket
 * silently wipes JARVIS's memory of the exchange while the transcript on screen
 * still shows it. That is why the reconnect below is loud rather than
 * invisible: `watchConnection` exists so the HUD can say so.
 */

/** Anything the bridge sends. Deliberately loose — a frame from a future
 *  bridge build should be ignored, not crash the turn. */
type Frame = {
  type?: string
  delta?: string
  name?: string
  /** On a tool frame: the helper agent that made the call, if any. */
  agent?: string
  text?: string
  message?: string
  panel?: Panel
  blade?: Blade
  op?: string
  args?: unknown
  id?: string
  ask?: string
  reason?: string
  mode?: string
  seconds?: number
  when?: string
  servers?: Array<string | { name?: string }>
}

/** Every question gets an id so its answer can be told from anyone else's. */
let askSeq = 0

let socket: WebSocket | null = null
let connecting: Promise<WebSocket> | null = null

/** Server names reported by the bridge, for the HUD readout. */
let servers: string[] = []
export const bridgeServers = () => servers

/** The list arrives twice — once from config, once with live status — so the
 *  HUD subscribes rather than reading it a single time at boot. */
let onServers: ((s: string[]) => void) | null = null
export function watchServers(fn: (s: string[]) => void) {
  onServers = fn
}

/** Panels arrive out of band — they're pushed while a turn is in flight,
 *  not returned by it. */
let onPanel: ((panel: Panel) => void) | null = null
export function watchPanels(fn: (panel: Panel) => void) {
  onPanel = fn
}

/**
 * The one request the bridge makes of us rather than the other way round.
 *
 * Everything else on this socket is pushed at the browser and needs no answer.
 * A camera frame has to travel back, so this handler is registered by the app
 * and its result is returned against the request's id.
 */
export type CaptureRequest = {
  /** 'look' for a single frame, 'watch' for a grid over time. */
  mode: 'look' | 'watch'
  reason: string
  seconds: number
  /** 'now' records forward; 'past' reads the rolling buffer. */
  when: 'now' | 'past'
}
export type CaptureResult = { data?: string; mimeType?: string; error?: string }

let onCapture: ((req: CaptureRequest) => Promise<CaptureResult>) | null = null
export function watchCapture(fn: (req: CaptureRequest) => Promise<CaptureResult>) {
  onCapture = fn
}

/** Blades arrive the same way panels do — pushed mid-turn, so the article is
 *  already open as he starts the sentence about it. */
let onBlade: ((blade: Blade) => void) | null = null
export function watchBlades(fn: (blade: Blade) => void) {
  onBlade = fn
}

/** Commands that redress the interface — theme, reactor, orbits, effects. Same
 *  out-of-band route as panels: JARVIS issues them while he is still mid-answer
 *  so the change is on screen as he says it, which means they cannot ride back
 *  on the turn's result. The op/args pair stays untyped here on purpose — this
 *  module is a transport, and the store is where the shape is decided. */
let onUi: ((op: string, args: any) => void) | null = null
export function watchUi(fn: (op: string, args: any) => void) {
  onUi = fn
}

/**
 * Connection state, for the UI.
 *
 *   'open'        — first connection of the page.
 *   'lost'        — the socket died. The agent session died with it, so
 *                   everything said so far is gone as far as JARVIS knows.
 *   'reconnected' — we're back, on a fresh session with no memory of the above.
 */
// ---- The owner's approval screen ------------------------------------------

export type ApprovalDraft = {
  id: number
  leadId: number
  name: string
  kind: 'first' | 'reply' | 'follow_up'
  status: 'pending' | 'opened'
  language: string | null
  text: string
  english: string
}
export type ApprovalPublish =
  | { id: number; name: string; ready: true; site: string; command: string; preview: string }
  | { id: number; name: string; ready: false; reason: string }
export type DemoCheck = {
  at: string
  source: string
  clean: boolean
  claims: { kind: string; text: string }[]
  static: boolean
  notStatic: string | null
  previewAddress?: string | null
  unusedServer: string | null
}
export type ApprovalDemo = {
  id: number
  leadId: number
  name: string
  builder: string
  projectName: string | null
  projectUrl: string | null
  projectIsLocal: boolean
  builtAt: string | null
  screens: string[]
  checks: DemoCheck | null
  flags: { id: number; kind: string; request: string }[]
}
export type ApprovalFlag = { id: number; leadId: number; name: string; kind: string; request: string }
export type ApprovalsState = {
  drafts: ApprovalDraft[]
  demos?: ApprovalDemo[]
  publish: ApprovalPublish[]
  flags: ApprovalFlag[]
  firstLeftToday: number
}
export type ApprovalsReply = {
  state: ApprovalsState | null
  result: { ok: boolean; url?: string; reason?: string; notes?: string[] } | null
}

const approvalWaiters = new Map<string, (reply: ApprovalsReply) => void>()

/**
 * Ask the bridge for what is waiting for the owner, or press one of the
 * screen's buttons on a draft ('open' | 'sent' | 'discard').
 */
export async function approvals(action?: { op: 'open' | 'sent' | 'discard'; id: number }): Promise<ApprovalsReply> {
  const ws = await connect()
  const rid = `a${Date.now()}${Math.random().toString(36).slice(2, 8)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      approvalWaiters.delete(rid)
      reject(new Error('The bridge did not answer.'))
    }, 10_000)
    approvalWaiters.set(rid, (reply) => {
      clearTimeout(timer)
      resolve(reply)
    })
    ws.send(JSON.stringify(action ? { type: 'approval', rid, ...action } : { type: 'approvals', rid }))
  })
}

// ---- The usage meter --------------------------------------------------------

export type UsageAgent = { agent: string; model: string | null; tokens: number; cost: number }
export type UsageToday = { day: string; turns: number; cost: number; tokens: number }
export type UsageUpdate = {
  turn?: { cost: number; tokens: number; agents: UsageAgent[] }
  today?: UsageToday | null
}

let onUsage: ((u: UsageUpdate) => void) | null = null
/** What the last request used, and today's total (bridge/usage.mjs). */
export function watchUsage(fn: (u: UsageUpdate) => void) {
  onUsage = fn
}

// ---- Settings and safety refusals (bridge/settings.mjs, refusals.mjs) -------

export type Refusal = {
  id: number
  at: string
  source: 'browser' | 'policy' | 'helper' | 'web'
  what: string
  tool: string | null
  where: string | null
  agent: string | null
}
export type Settings = {
  dailyFirstMessages: number
  newLeadsPerDay: number
  mainModel: string | null
  helperModels: Record<string, string>
  helpersOff: string[]
  actSites: string[] | null
  builderOrder?: string[] | null
}
/** One demo builder in the owner's order (bridge/builders.mjs). */
export type BuilderState = {
  builder: string
  name: string
  available: boolean
  until: string | null
  untilText: string | null
  note: string | null
}
export type SettingsReply = {
  settings: Settings
  result: { saved: boolean; reason: string | null } | null
  options: {
    defaultMainModel: string
    mainModels: string[]
    helperModels: string[]
    helpers: Record<string, { model: string; description: string }>
    defaultActSites: string[]
    hardDailyFirstMessages: number
    builderNames?: Record<string, string>
  }
  builders?: BuilderState[]
  refusals: Refusal[]
}

const settingsWaiters = new Map<string, (r: SettingsReply) => void>()
/** Read the settings, or save a change to them. */
export async function settingsCall(set?: Partial<Settings>): Promise<SettingsReply> {
  const ws = await connect()
  const rid = `s${Date.now()}${Math.random().toString(36).slice(2, 8)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      settingsWaiters.delete(rid)
      reject(new Error('The bridge did not answer.'))
    }, 10_000)
    settingsWaiters.set(rid, (r) => {
      clearTimeout(timer)
      resolve(r)
    })
    ws.send(JSON.stringify({ type: 'settings', rid, ...(set ? { set } : {}) }))
  })
}

const refusalListeners = new Set<(r: Refusal) => void>()
/** Each safety refusal, as it happens. */
export function watchRefusals(fn: (r: Refusal) => void): () => void {
  refusalListeners.add(fn)
  return () => refusalListeners.delete(fn)
}

// ---- Background jobs (bridge/jobs.mjs) --------------------------------------

export type Job = {
  id: number
  kind: 'helper' | 'daily' | 'watch'
  agent: string | null
  title: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  step: string | null
  steps: number
  cost: number
  report: string | null
  /** For a build watcher: the one sentence to say when it ends. */
  speak?: string | null
}

const jobListeners = new Set<(jobs: Job[], changed: Job | null) => void>()
let knownJobs: Job[] = []
/** The latest jobs, newest first, and which one just changed (null for a full list). */
export function watchJobs(fn: (jobs: Job[], changed: Job | null) => void): () => void {
  jobListeners.add(fn)
  fn(knownJobs, null)
  return () => jobListeners.delete(fn)
}
function takeJobs(list: Job[] | null, changed: Job | null) {
  if (list) knownJobs = list
  if (changed) knownJobs = [changed, ...knownJobs.filter((j) => j.id !== changed.id)].sort((a, b) => b.id - a.id).slice(0, 10)
  for (const fn of jobListeners) fn(knownJobs, changed)
}

export type ConnectionState = 'open' | 'lost' | 'reconnected'
let onConnection: ((state: ConnectionState) => void) | null = null
export function watchConnection(fn: (state: ConnectionState) => void) {
  onConnection = fn
}

export function isConnected(): boolean {
  return socket?.readyState === WebSocket.OPEN
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Resolved by the socket-level dispatcher on the first `ready` of the current
 *  connection. Re-armed per connection so a reconnect re-announces. */
let firstReady = deferred()

let everConnected = false

/** Backoff for the automatic re-dial. It gives up after the last delay rather
 *  than retrying forever — a bridge that has been down for half a minute is
 *  usually one you stopped on purpose, and the next ask() re-dials anyway. */
const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000, 8000]
let attempt = 0
let reconnectTimer = 0

function scheduleReconnect() {
  if (attempt >= RECONNECT_DELAYS.length) return
  const delay = RECONNECT_DELAYS[attempt]
  attempt += 1
  clearTimeout(reconnectTimer)
  reconnectTimer = window.setTimeout(() => {
    void connect().catch(() => {})
  }, delay)
}

/**
 * One message listener per socket, owning everything that isn't part of a
 * turn. It used to live inside warmBridge, bound to that one socket: after any
 * reconnect the SYSTEM rail froze for the life of the page, and every extra
 * warmBridge() call leaked another listener onto the same socket.
 */
function dispatch(ws: WebSocket) {
  ws.addEventListener('message', (e: MessageEvent) => {
    let msg: Frame
    try {
      msg = JSON.parse(e.data as string)
    } catch {
      return
    }

    if (msg.type === 'ready') {
      // The bridge announces immediately on connect from Claude Code's config,
      // then again with live status once the agent initialises. Keep listening
      // so the later, more accurate list wins.
      servers = (msg.servers ?? [])
        .map((s) => (typeof s === 'string' ? s : (s.name ?? '')))
        .filter(Boolean)
      onServers?.(servers)
      const today = (msg as { usageToday?: UsageToday | null }).usageToday
      if (today) onUsage?.({ today })
      firstReady.resolve()
    } else if (msg.type === 'settings') {
      const rid = (msg as { rid?: string }).rid
      const done = rid ? settingsWaiters.get(rid) : undefined
      if (rid && done) {
        settingsWaiters.delete(rid)
        done(msg as unknown as SettingsReply)
      }
    } else if (msg.type === 'refusal') {
      const r = (msg as { refusal?: Refusal }).refusal
      if (r) for (const fn of refusalListeners) fn(r)
    } else if (msg.type === 'jobs') {
      takeJobs(((msg as { jobs?: Job[] }).jobs ?? []) as Job[], null)
    } else if (msg.type === 'job') {
      const job = (msg as { job?: Job }).job
      if (job) takeJobs(null, job)
    } else if (msg.type === 'usage') {
      // A failed or interrupted request: no 'done', but tokens were used.
      const u = (msg as { usage?: UsageUpdate }).usage
      if (u) onUsage?.(u)
    } else if (msg.type === 'panel' && msg.panel) {
      onPanel?.(msg.panel)
    } else if (msg.type === 'blade' && msg.blade) {
      onBlade?.(msg.blade)
    } else if (msg.type === 'capture' && msg.id) {
      const id = msg.id
      const reply = (payload: Record<string, unknown>) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reply', id, ...payload }))
        }
      }
      if (!onCapture) {
        reply({ error: 'The interface has no camera handler.' })
      } else {
        // Always answers, even on failure: the bridge is holding a turn open
        // waiting for this, and a rejection that never arrives is a turn that
        // hangs until the idle timer notices.
        onCapture({
          mode: msg.mode === 'watch' ? 'watch' : 'look',
          reason: msg.reason ?? '',
          seconds: Math.max(2, Math.min(15, Number(msg.seconds) || 6)),
          when: msg.when === 'past' ? 'past' : 'now',
        })
          .then(reply)
          .catch((err) => reply({ error: String(err?.message ?? err) }))
      }
    } else if (msg.type === 'approvals') {
      const rid = (msg as { rid?: string }).rid
      const done = rid ? approvalWaiters.get(rid) : undefined
      if (rid && done) {
        approvalWaiters.delete(rid)
        done(msg as unknown as ApprovalsReply)
      }
    } else if (msg.type === 'ui' && msg.op) {
      // A `ui` frame with no args is normal — reset and clear take none — so an
      // absent args object is an empty one, not a reason to drop the command.
      onUi?.(msg.op, (msg.args ?? {}) as Record<string, unknown>)
    }
  })
}

function connect(): Promise<WebSocket> {
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(socket)
  if (connecting) return connecting

  firstReady = deferred()

  connecting = new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(BRIDGE_WS_URL)
    let settled = false

    /**
     * Every terminal path runs through here, and clearing `connecting` is the
     * whole point. The timeout used to reject without clearing it, which
     * bricked the client: the fast path above hands that same dead promise to
     * every later caller, so one slow start cost you a page reload.
     */
    const settle = (err: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      connecting = null
      if (err) reject(err)
      else resolve(ws)
    }

    const timer = setTimeout(() => {
      ws.close()
      settle(new Error('Bridge not responding — is `npm run bridge` running?'))
    }, 6000)

    ws.onopen = () => {
      socket = ws
      attempt = 0
      dispatch(ws)
      settle(null)
      onConnection?.(everConnected ? 'reconnected' : 'open')
      everConnected = true
    }
    ws.onerror = () => {
      /**
       * The browser will not tell us why.
       *
       * A refused handshake and a rejected Origin arrive here identically — no
       * status, no reason, just `error` — and the two have completely different
       * fixes. The old message named only one of them, and confidently: it said
       * to start the bridge. When the real cause was the page being served on a
       * port outside the range the bridge trusts, that advice sent everyone to
       * inspect a process that was running perfectly the whole time.
       *
       * So say both, and put the actual port in front of them, since that is
       * the fact that distinguishes the two cases at a glance.
       */
      settle(
        new Error(
          `Cannot reach the bridge at ${BRIDGE_WS_URL}. Either it is not ` +
            'running (start it with `npm start`), or this page is on a port it ' +
            `refuses — it accepts localhost:5173-5199 and 4173-4199, and this ` +
            `page is on ${location.port || '80'}.`,
        ),
      )
    }
    ws.onclose = () => {
      // A close before open is just a failed dial; after open it's a lost
      // session, and the two want different handling.
      settle(new Error('The bridge closed the connection.'))
      if (socket === ws) {
        socket = null
        onConnection?.('lost')
        scheduleReconnect()
      }
    }
  })

  return connecting
}

/** Open the socket early so the first "Hey Jarvis" isn't waiting on a handshake. */
export async function warmBridge(): Promise<void> {
  await connect()
  // Don't block startup if the bridge never announces — the dispatcher fills
  // the rail in whenever the list does turn up.
  await Promise.race([
    firstReady.promise,
    new Promise<void>((resolve) => setTimeout(resolve, 2500)),
  ])
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

/**
 * No frame of any kind for two minutes means the turn is never coming back.
 * Generous on purpose: a long agent run can sit silent through a slow tool,
 * and cutting a real answer off is worse than waiting. What this catches is
 * the case that used to hang forever — the bridge alive but the turn lost.
 */
const IDLE_TIMEOUT_MS = 120_000

/** The turn in flight, so a barge-in can settle it locally. */
let pending: { finish: (fallback?: string) => void } | null = null

export async function ask(
  prompt: string,
  handlers: AskHandlers,
): Promise<{ text: string; tools: string[] }> {
  /**
   * A new question supersedes the one in flight.
   *
   * Two concurrent turns genuinely would corrupt each other — both listeners
   * see every delta, and the first 'done' resolves both with the other's text —
   * but refusing the new one was the wrong way to prevent that. It surfaced as
   * "JARVIS is already answering", which is a sentence about this module's
   * bookkeeping rather than about anything the user did, and it contradicts the
   * premise the whole app is built on: say something and it becomes the turn.
   *
   * It fired far more than it looked like it should, because the only thing
   * that cleared the slot was a barge-in — and a barge-in only fires in guard
   * mode. A transcript can arrive well after the speech that produced it: the
   * segment queue means several can be waiting, and their onsets happened while
   * the machine was still listening, when nothing interrupts. So the second
   * utterance of a normal sentence could land on a turn that was already
   * running and simply be refused.
   *
   * Cancelling settles the old promise synchronously, so by the time the code
   * below claims the slot there is nothing left to collide with. The abandoned
   * turn's caller sees its own `stale()` check and stands down quietly.
   */
  if (pending) cancel()

  // Claim the slot in this same tick. connect() below awaits, and two calls
  // made before it settles would otherwise both sail past the check above.
  let cancelledWhileDialling = false
  pending = {
    finish: () => {
      cancelledWhileDialling = true
    },
  }

  let ws: WebSocket
  try {
    ws = await connect()
  } catch (err) {
    pending = null
    throw err
  }

  // Barged in on before the socket was even up. Nothing was ever asked.
  if (cancelledWhileDialling) {
    pending = null
    return { text: '', tools: [] }
  }

  const id = `a${++askSeq}`
  const tools: string[] = []
  let text = ''

  return new Promise((resolve, reject) => {
    let done = false
    let timer = 0

    const cleanup = () => {
      done = true
      pending = null
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      ws.removeEventListener('close', onClose)
      ws.removeEventListener('error', onError)
    }

    const finish = (fallback = '') => {
      if (done) return
      cleanup()
      // Prefer the streamed text; fall back to the final result if this build
      // didn't emit deltas.
      resolve({ text: (text || fallback).trim(), tools })
    }

    const fail = (err: Error) => {
      if (done) return
      cleanup()
      reject(err)
    }

    const arm = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        fail(new Error('The bridge went quiet — that turn was lost, sir.'))
      }, IDLE_TIMEOUT_MS)
    }

    const onMessage = (e: MessageEvent) => {
      // Any frame at all is proof of life, including ones this turn ignores.
      arm()

      let msg: Frame
      try {
        msg = JSON.parse(e.data as string)
      } catch {
        // A frame we can't read is not a reason to abandon the turn. It used
        // to be: the parse threw inside the listener, nothing settled the
        // promise, and App's `busy` flag stayed true for the life of the page.
        return
      }

      /**
       * Somebody else's answer.
       *
       * A superseded turn keeps streaming for a moment after it is abandoned,
       * and this listener is attached to the socket rather than to a turn — so
       * without this check the tail of the old answer is read as the beginning
       * of the new one. Measured before it existed: ask for ALPHA, barge in,
       * ask for BRAVO, and BRAVO's answer came back as "ALPHA".
       */
      if (msg.ask && msg.ask !== id) return

      try {
        switch (msg.type) {
          case 'text':
            text += msg.delta ?? ''
            handlers.onText(msg.delta ?? '')
            break

          case 'tool':
            if (!msg.name) break
            tools.push(msg.name)
            handlers.onTool(stepLabel(msg.name, msg.agent) ?? prettyToolName(msg.name), prettyToolName(msg.name))
            break

          case 'done': {
            const u = (msg as { usage?: UsageUpdate }).usage
            if (u) onUsage?.(u)
            finish(msg.text ?? '')
            break
          }

          case 'error':
            fail(new Error(msg.message ?? 'The bridge reported an error.'))
            break
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)))
      }
    }

    const onClose = () => {
      fail(new Error('The bridge disconnected mid-answer — that session is gone.'))
    }
    const onError = () => {
      fail(new Error('The connection to the bridge failed.'))
    }

    pending = { finish }
    ws.addEventListener('message', onMessage)
    ws.addEventListener('close', onClose)
    ws.addEventListener('error', onError)
    arm()

    try {
      ws.send(JSON.stringify({ type: 'ask', text: prompt, id }))
    } catch (err) {
      // The socket can go into CLOSING between connect() resolving and here.
      fail(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Cut JARVIS off mid-answer.
 *
 * Tells the bridge to stop, then settles the in-flight turn here rather than
 * waiting for a 'done' that a barge-in may never produce. Whatever he had
 * already said is returned, so the caller's await always comes back and the
 * transcript keeps the half-sentence the user actually heard.
 */
export function cancel(): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'interrupt' }))
  }
  pending?.finish()
}

/** The older name for `cancel()`. */
export function interrupt(): void {
  cancel()
}

/** `mcp__higgsfield__generate_image` -> `higgsfield · generate image` */
function prettyToolName(raw: string): string {
  if (!raw.startsWith('mcp__')) return raw
  const [, server, ...rest] = raw.split('__')
  return `${server} · ${rest.join(' ').replace(/_/g, ' ')}`
}
