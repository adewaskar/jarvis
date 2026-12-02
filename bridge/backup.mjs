/**
 * A daily copy of the leads database (data/leads.db), so a broken laptop, a
 * damaged file or a bad change never takes all the leads, messages, memory
 * and settings with it.
 *
 * - Made with SQLite's own VACUUM INTO, which writes a complete, consistent
 *   copy even while JARVIS is using the database (copying the file directly
 *   could catch it mid-write).
 * - Written under a temporary name and renamed when finished, so a file
 *   called leads-YYYY-MM-DD.db is never half-written.
 * - One a day, kept for 14 days. Only files named like a backup, inside
 *   data/backups/, are ever deleted.
 * - Never stops the bridge: a failed backup is reported in one line.
 *
 * data/ is in .gitignore, so backups stay on this laptop and out of git.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { stamp } from './clock.mjs'

export const KEEP_BACKUPS = 14
const BACKUP_NAME = /^leads-\d{4}-\d{2}-\d{2}\.db$/
const DAY_MS = 24 * 60 * 60 * 1000

/** data/backups inside the project. */
export const backupDir = (projectDir) => join(projectDir, 'data', 'backups')

/**
 * Today's backup, unless there already is one. Returns what happened:
 * { made: path } or { skipped: reason }, plus the old backups deleted.
 */
export function backupDatabase(db, projectDir, { now = new Date(), keep = KEEP_BACKUPS } = {}) {
  const dir = backupDir(projectDir)
  mkdirSync(dir, { recursive: true })
  const name = `leads-${stamp(now).slice(0, 10)}.db`
  const target = join(dir, name)
  let result
  if (existsSync(target)) {
    result = { skipped: `today's backup ${name} already exists` }
  } else {
    const temp = `${target}.tmp`
    rmSync(temp, { force: true }) // a leftover from a backup that crashed
    // A path inside an SQL string: single quotes are doubled.
    db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`)
    renameSync(temp, target)
    result = { made: target }
  }
  return { ...result, deleted: pruneBackups(projectDir, { keep }) }
}

/**
 * Deletes all but the newest `keep` backups. Only names like
 * leads-2026-12-03.db directly inside data/backups/ are considered, so no
 * other file, here or anywhere else, is ever touched.
 */
export function pruneBackups(projectDir, { keep = KEEP_BACKUPS } = {}) {
  const dir = resolve(backupDir(projectDir))
  if (!existsSync(dir)) return []
  const backups = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && BACKUP_NAME.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse() // newest first: the names sort by date
  const deleted = []
  for (const name of backups.slice(Math.max(0, keep))) {
    const path = resolve(dir, name)
    if (!path.startsWith(dir + sep)) continue
    rmSync(path)
    deleted.push(name)
  }
  return deleted
}

/**
 * Backs up now and then once a day while the bridge runs. Returns a function
 * that stops the daily timer.
 */
export function startDailyBackups(projectDir, { database, log = console.log, warn = console.warn, every = DAY_MS } = {}) {
  const run = () => {
    try {
      const r = backupDatabase(database(), projectDir)
      const removed = r.deleted.length ? `; removed ${r.deleted.length} older` : ''
      if (r.made) log(`[jarvis] backup: saved ${r.made}${removed}`)
      else log(`[jarvis] backup: ${r.skipped}${removed}`)
    } catch (err) {
      warn(`[jarvis] backup FAILED (the bridge keeps running): ${err?.message ?? err}`)
    }
  }
  run()
  const timer = setInterval(run, every)
  // The timer alone never keeps the process alive.
  timer.unref?.()
  return () => clearInterval(timer)
}
