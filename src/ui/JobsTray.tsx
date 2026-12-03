import { useEffect, useState } from 'react'
import { watchJobs, type Job } from '../lib/bridge'

const AGENTS: Record<string, string> = {
  'lead-finder': 'Lead Finder',
  builder: 'Builder',
  'site-maker': 'Site Maker',
  outreach: 'Outreach',
  inbox: 'Inbox',
}

const minutesSince = (stamp: string | null) => {
  if (!stamp) return 0
  // The bridge writes local "YYYY-MM-DD HH:MM".
  const t = new Date(stamp.replace(' ', 'T')).getTime()
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 60000)) : 0
}

const ENDED: Record<string, string> = {
  done: 'finished',
  failed: 'did not finish',
  cancelled: 'cancelled',
  interrupted: 'stopped when JARVIS restarted',
}

/**
 * Background jobs, under the usage meter: what is running and its current
 * step, what is waiting, and what finished in the last half hour. A job keeps
 * running when this screen closes; reopening it shows the job again.
 */
export function JobsTray() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [, tick] = useState(0)

  useEffect(() => watchJobs((list) => setJobs(list)), [])
  // Minutes on the clock move even when no job does.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  const shown = jobs.filter(
    (j) => j.status === 'running' || j.status === 'queued' || (j.finishedAt && minutesSince(j.finishedAt) <= 30),
  )
  if (!shown.length) return null

  return (
    <ul className="jobs-tray" aria-label="Background jobs">
      {shown.slice(0, 4).map((j) => {
        const who = j.kind === 'daily' ? 'Daily run' : j.title || AGENTS[j.agent ?? ''] || 'Job'
        let line: string
        // A finished build watcher shows what it found, the same words it says.
        if (j.kind === 'watch' && j.speak && j.status !== 'running' && j.status !== 'queued') line = j.speak
        else if (j.status === 'running') line = `${j.step ?? 'starting'} · ${minutesSince(j.startedAt)} min`
        else if (j.status === 'queued') line = 'waiting for the job before it'
        else line = `${ENDED[j.status] ?? j.status}${j.cost ? ` · $${j.cost.toFixed(2)}` : ''} · ask "how did it go"`
        return (
          <li key={j.id} className={`job job-${j.status}`}>
            <span className="job-title">{who}</span>
            <span className="job-line">{line}</span>
          </li>
        )
      })}
    </ul>
  )
}
