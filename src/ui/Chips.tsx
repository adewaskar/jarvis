import { useEffect } from 'react'
import { useStore } from '../store'
import { getChip, setChip, type ChipId } from '../lib/brain'

const CHIPS: { id: ChipId; name: string; tag: string }[] = [
  { id: 'jarvis', name: 'NECMİ', tag: 'Sakin, nazik, işini bilen uşak' },
  { id: 'friday', name: 'FRIDAY', tag: 'Sıcak, hızlı, hafif muzip' },
  { id: 'ultron', name: 'ULTRON', tag: 'Soğuk, keskin, kendinden emin' },
]

/** AI MODELLERİ — the chip picker. Only the user switches chips. */
export function Chips() {
  const open = useStore((s) => s.chipsOpen)
  const close = useStore((s) => s.closeChips)
  const current = useStore((s) => s.chip) || getChip()

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  if (!open) return null

  return (
    <div className="chips-overlay" onClick={close}>
      <div className="chips-box" onClick={(e) => e.stopPropagation()}>
        <div className="chips-head">
          <span className="chips-title">AI MODELLERİ</span>
          <button className="chips-x" onClick={close} aria-label="Kapat">
            ×
          </button>
        </div>
        <div className="chips-grid">
          {CHIPS.map((c) => (
            <button
              key={c.id}
              className={`chip-card${c.id === current ? ' on' : ''}`}
              onClick={() => {
                if (c.id !== current) setChip(c.id)
                close()
              }}
            >
              <span className="chip-name">{c.name}</span>
              <span className="chip-tag">{c.tag}</span>
              <span className="chip-state">{c.id === current ? 'TAKILI' : 'TAK'}</span>
            </button>
          ))}
        </div>
        <div className="chips-note">Çip değişince konuşma bağlamı sıfırlanır.</div>
      </div>
    </div>
  )
}
