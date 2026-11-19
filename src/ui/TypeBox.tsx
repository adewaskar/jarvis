import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

/**
 * A typed way to talk to JARVIS, beside the voice: for a noisy room, a call,
 * or anything hard to say (a phone number, a Netlify address, a client's
 * Arabic reply). Enter sends; "/" from anywhere puts the cursor here.
 */
export function TypeBox({
  onSend,
  onApprovals,
  onSettings,
}: {
  onSend: (text: string) => void
  onApprovals?: () => void
  onSettings?: () => void
}) {
  const phase = useStore((s) => s.phase)
  const [text, setText] = useState('')
  const box = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        box.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Before power-on there is nobody to talk to.
  if (phase === 'offline' || phase === 'boot') return null

  const send = () => {
    const said = text.trim()
    if (!said) return
    setText('')
    onSend(said)
  }

  return (
    <form
      className="typebox"
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <input
        ref={box}
        value={text}
        dir="auto"
        aria-label="Type to JARVIS"
        placeholder="Type to JARVIS  ( / )"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setText('')
            box.current?.blur()
          }
        }}
      />
      <button type="submit" disabled={!text.trim()}>
        Send
      </button>
      {onApprovals && (
        <button type="button" className="approvals-open" onClick={onApprovals}>
          Approvals
        </button>
      )}
      {onSettings && (
        <button type="button" className="approvals-open" onClick={onSettings} aria-label="Settings">
          Settings
        </button>
      )}
    </form>
  )
}
