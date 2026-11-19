import { useEffect, useState } from 'react'
import { watchUsage, type UsageUpdate } from '../lib/bridge'

const AGENTS: Record<string, string> = {
  jarvis: 'JARVIS',
  'lead-finder': 'Lead Finder',
  builder: 'Builder',
  'site-maker': 'Site Maker',
  outreach: 'Outreach',
  inbox: 'Inbox',
}

const money = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))

/**
 * How much of the Claude usage limit the last request and today have taken,
 * from the bridge's usage meter. The figures are the SDK's API-price estimate:
 * not a bill on a subscription, but the best measure of how much was used.
 */
export function UsageMeter() {
  const [usage, setUsage] = useState<UsageUpdate>({})

  useEffect(() => {
    watchUsage((u) => setUsage((prev) => ({ turn: u.turn ?? prev.turn, today: u.today ?? prev.today })))
  }, [])

  const { turn, today } = usage
  if (!turn && !today) return null

  // The helper that spent the most, when one did most of the work.
  const top = turn?.agents?.find((a) => a.agent !== 'jarvis' && turn.cost > 0 && a.cost / turn.cost >= 0.5)
  const title = turn?.agents?.length
    ? turn.agents.map((a) => `${AGENTS[a.agent] ?? a.agent}: ${money(a.cost)}, ${tokens(a.tokens)} tokens`).join('\n')
    : undefined

  return (
    <div className="usage-meter" title={title} aria-label="Claude usage">
      {turn && (
        <span>
          last {money(turn.cost)}
          {top ? ` · ${AGENTS[top.agent] ?? top.agent}` : ''}
        </span>
      )}
      {today && (
        <span>
          today {money(today.cost)} · {today.turns} {today.turns === 1 ? 'request' : 'requests'}
        </span>
      )}
    </div>
  )
}
