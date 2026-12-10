import { useState } from 'react'
import { useStore } from '../store'

/** Typing instead of talking. */
export function CommandBar({ onSubmit }: { onSubmit: (text: string) => void }) {
  const phase = useStore((s) => s.phase)
  const [text, setText] = useState('')
  if (phase === 'offline' || phase === 'boot') return null
  return (
    <form
      className="cmd-bar"
      onSubmit={(e) => {
        e.preventDefault()
        const said = text.trim()
        if (!said) return
        setText('')
        onSubmit(said)
      }}
    >
      <input
        value={text}
        maxLength={2000}
        placeholder="Necmi’ye yazın…"
        aria-label="Necmi’ye yazın"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.blur()
        }}
      />
    </form>
  )
}
