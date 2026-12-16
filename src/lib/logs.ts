/**
 * The live log behind the log panel (A).
 *
 * Two sources in one list: the bridge's own log, streamed over the socket, and
 * this page's warnings and errors. An error on screen is usually the last line
 * of a story told in one of the two, and seeing both side by side is what
 * makes it readable.
 *
 * Kept outside the zustand store on purpose: a busy log would otherwise
 * re-render everything that subscribes to the store, many times a second.
 */

export type LogLine = {
  /** Epoch milliseconds: what the list is ordered by, across midnight too. */
  at: number
  /** HH:MM:SS, for display only. */
  time: string
  level: 'log' | 'warn' | 'error'
  /** Where the line came from: the bridge (the brain) or this page (the face). */
  source: 'bridge' | 'face'
  text: string
}

const KEEP = 400
let lines: LogLine[] = []
const listeners = new Set<() => void>()

const notify = () => listeners.forEach((l) => l())

/** Add a line. `at` and `time` default to now; a bridge line brings its own. */
export function addLog(line: Omit<LogLine, 'at' | 'time'> & Partial<LogLine>): void {
  const at = line.at ?? Date.now()
  const full: LogLine = { ...line, at, time: line.time ?? new Date(at).toTimeString().slice(0, 8) }
  // A bridge line can arrive after a newer page line; it goes where its time
  // says, not at the end. Almost always that is the end, so search backwards.
  let i = lines.length
  while (i > 0 && lines[i - 1].at > at) i--
  lines = [...lines.slice(0, i), full, ...lines.slice(i)].slice(-KEEP)
  notify()
}

/**
 * How far the bridge's clock is ahead of this page's, in ms. A remote bridge
 * can disagree by minutes, and ordering raw timestamps from two clocks would
 * sort a new page error behind 400 "future" bridge lines and trim it away.
 * Bridge lines are ordered on this page's clock; `time` still shows theirs.
 */
let skew = 0

type BridgeLine = Omit<LogLine, 'source' | 'at'> & { at?: number }

/** A live line from the bridge, placed on this page's clock. */
export function addBridgeLog(line: BridgeLine): void {
  addLog({ ...line, at: line.at === undefined ? undefined : line.at - skew, source: 'bridge' })
}

/** The bridge's backlog on connect. Replaces its earlier lines, keeps ours. */
export function setBridgeBacklog(backlog: BridgeLine[], bridgeNow?: number): void {
  if (bridgeNow !== undefined) skew = bridgeNow - Date.now()
  const face = lines.filter((l) => l.source === 'face')
  // A bridge from before `at` existed sends lines without it: keep them in
  // their own order, ahead of this page's.
  const bridge: LogLine[] = backlog.map((l, i) => ({
    ...l,
    at: l.at === undefined ? i : l.at - skew,
    source: 'bridge',
  }))
  lines = [...bridge, ...face].sort((a, b) => a.at - b.at).slice(-KEEP)
  notify()
}

export function clearLogs(): void {
  lines = []
  notify()
}

export function getLogs(): LogLine[] {
  return lines
}

export function subscribeLogs(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

const stamp = () => {
  const at = Date.now()
  return { at, time: new Date(at).toTimeString().slice(0, 8) }
}

const text = (args: unknown[]) =>
  args
    .map((a) =>
      typeof a === 'string'
        ? a
        : a instanceof Error
          ? a.message
          : (() => {
              try {
                return JSON.stringify(a)
              } catch {
                return String(a)
              }
            })(),
    )
    .join(' ')

/**
 * This page's own warnings and errors, plus anything thrown and not caught.
 * Plain console.log is left out: it is chatty, and the panel is for when
 * something has gone wrong.
 */
let captured = false
export function captureFaceLogs(): void {
  if (captured || typeof window === 'undefined') return
  captured = true
  for (const level of ['warn', 'error'] as const) {
    const write = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      write(...args)
      addLog({ ...stamp(), level, source: 'face', text: text(args) })
    }
  }
  window.addEventListener('error', (e) => {
    addLog({ ...stamp(), level: 'error', source: 'face', text: e.message })
  })
  window.addEventListener('unhandledrejection', (e) => {
    addLog({ ...stamp(), level: 'error', source: 'face', text: text([e.reason]) })
  })
}
