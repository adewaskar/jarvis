import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { addLog, captureFaceLogs, clearLogs, getLogs, subscribeLogs } from '../lib/logs'
import { useStore } from '../store'

/**
 * The live log. Press A to show it.
 *
 * When the interface shows an error, the reason is almost always written down
 * somewhere — in the bridge's log, or in this page's console — and neither is
 * on screen. This puts both on screen, as they happen, in the same register as
 * the diagnostics panel (D), on the opposite side so the two can be open
 * together.
 */

captureFaceLogs()

/**
 * What the interface itself is doing, in the same log as the bridge: every
 * error it puts on screen, each change of phase, and the microphone going on
 * or off. Subscribed here, once, rather than threaded through App.
 */
const faceLine = (level: 'log' | 'warn' | 'error', text: string) =>
  addLog({ time: new Date().toTimeString().slice(0, 8), level, source: 'face', text })

useStore.subscribe((s, prev) => {
  if (s.error && s.error !== prev.error) faceLine('error', `on screen: ${s.error}`)
  if (s.phase !== prev.phase) faceLine('log', `${prev.phase} → ${s.phase}`)
  if (s.micMuted !== prev.micMuted) faceLine('log', s.micMuted ? 'microphone muted' : 'microphone on')
})

export function LogPanel() {
  const [open, setOpen] = useState(false)
  const lines = useSyncExternalStore(subscribeLogs, getLogs)
  const body = useRef<HTMLDivElement>(null)
  // Follow new lines only while scrolled to the bottom, so reading an older
  // line is not yanked away by the next one.
  const follow = useRef(true)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'a') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const el = body.current
    if (open && el && follow.current) el.scrollTop = el.scrollHeight
  }, [open, lines])

  if (!open) return null

  const errors = lines.filter((l) => l.level === 'error').length
  const warnings = lines.filter((l) => l.level === 'warn').length

  return (
    <div className="diag logpanel" aria-live="polite">
      <div className="diag-head logpanel-head">
        <span>LIVE LOG · A to close</span>
        <button type="button" className="logpanel-clear" onClick={clearLogs}>
          CLEAR
        </button>
      </div>
      <div className="diag-verdict">
        <span className={errors ? 'diag-bad' : 'diag-ok'}>
          ● {errors} {errors === 1 ? 'error' : 'errors'}
        </span>
        <span className={warnings ? 'logpanel-warn' : 'diag-ok'}>
          ● {warnings} {warnings === 1 ? 'warning' : 'warnings'}
        </span>
      </div>
      <div
        className="logpanel-body"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
      >
        {lines.length === 0 && <div className="diag-k">— nothing logged yet</div>}
        {lines.map((l, i) => (
          <div key={i} className={`logpanel-line logpanel-${l.level}`}>
            <span className="diag-k">{l.time}</span>
            <span className="logpanel-src">{l.source === 'bridge' ? 'BRAIN' : 'FACE'}</span>
            <span className="logpanel-text">{l.text.replace(/^\[jarvis\] /, '')}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
