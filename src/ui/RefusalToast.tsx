import { useEffect, useState } from 'react'
import { watchRefusals, type Refusal } from '../lib/bridge'

const SOURCE: Record<Refusal['source'], string> = {
  browser: 'Browser',
  policy: 'Safety check',
  helper: 'Helper',
  web: 'Web',
}

/**
 * A short notice whenever a safety check refuses something: what was
 * refused, and where. It goes after eight seconds; the settings screen keeps
 * the latest ones.
 */
export function RefusalToast() {
  const [shown, setShown] = useState<Refusal[]>([])

  useEffect(
    () =>
      watchRefusals((r) => {
        setShown((list) => [...list.filter((x) => x.what !== r.what || x.where !== r.where), r].slice(-3))
        setTimeout(() => setShown((list) => list.filter((x) => x.id !== r.id)), 8000)
      }),
    [],
  )

  if (!shown.length) return null
  return (
    <div className="refusals-toast" role="status" aria-live="polite">
      {shown.map((r) => (
        <p key={r.id}>
          <strong>Blocked</strong> · {SOURCE[r.source]}
          {r.agent ? ` (${r.agent})` : ''}: {r.what}
          {r.where ? ` (on ${r.where})` : ''}
        </p>
      ))}
    </div>
  )
}
