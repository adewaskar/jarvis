import type { Job } from './bridge'

/**
 * What JARVIS says out loud when a background job ends, or null for nothing.
 * A build watcher brings its own sentence (watcher.mjs); a watcher stopped by
 * the owner says nothing, since the owner already knows.
 */
export function jobAnnouncement(job: Pick<Job, 'kind' | 'title' | 'status' | 'speak'>): string | null {
  if (job.kind === 'watch') {
    if (job.status === 'cancelled') return null
    if (job.speak) return job.speak
    return job.status === 'failed' ? `Watching "${job.title}" stopped, sir. Ask me for the report.` : `"${job.title}" has finished, sir.`
  }
  const what = job.kind === 'daily' ? 'The daily run' : `The job "${job.title}"`
  if (job.status === 'done') return `${what} has finished, sir. Ask me how it went.`
  if (job.status === 'failed') return `${what} did not finish, sir. Ask me for the report.`
  if (job.status === 'cancelled') return `${what} was cancelled, sir.`
  return null
}
