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

export function addLog(line: LogLine): void {
  lines = [...lines.slice(-(KEEP - 1)), line]
  notify()
}

/** The bridge's backlog on connect. Replaces its earlier lines, keeps ours. */
export function setBridgeBacklog(backlog: Omit<LogLine, 'source'>[]): void {
  const face = lines.filter((l) => l.source === 'face')
  const bridge = backlog.map((l) => ({ ...l, source: 'bridge' as const }))
  lines = [...bridge, ...face].sort((a, b) => a.time.localeCompare(b.time)).slice(-KEEP)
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

const now = () => new Date().toTimeString().slice(0, 8)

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
      addLog({ time: now(), level, source: 'face', text: text(args) })
    }
  }
  window.addEventListener('error', (e) => {
    addLog({ time: now(), level: 'error', source: 'face', text: e.message })
  })
  window.addEventListener('unhandledrejection', (e) => {
    addLog({ time: now(), level: 'error', source: 'face', text: text([e.reason]) })
  })
}
