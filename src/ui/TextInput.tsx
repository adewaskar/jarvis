import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { useStore, accentFor } from '../store'

export function TextInput({ onSubmit }: { onSubmit: (text: string) => void }) {
  const phase = useStore((s) => s.phase)
  const ui = useStore((s) => s.ui)
  const [text, setText] = useState('')

  const disabled = phase === 'offline' || phase === 'boot'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t || disabled) return
    setText('')
    onSubmit(t)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') e.currentTarget.blur()
  }

  return (
    <form className="textbox" style={{ ['--accent' as string]: accentFor(phase, ui) }} onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={disabled ? 'powering up…' : 'or type a message…'}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        aria-label="Message JARVIS"
      />
      <button type="submit" disabled={disabled || !text.trim()}>SEND</button>
    </form>
  )
}
