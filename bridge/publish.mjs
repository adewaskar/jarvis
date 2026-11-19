/**
 * Publishing our own demos on a free host (Netlify), only after the owner's yes.
 *
 * Nothing here publishes. `publishPlan` runs every check a public demo must
 * pass and gives the exact command; the owner runs it (or says yes to the
 * agent running it), Netlify prints the public address, and that address is
 * recorded with record_demo_link (builder "static", public true).
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { whatsappProblem } from './leads.mjs'
import { claimsReport, htmlText } from './claims.mjs'

/** The Netlify CLI version the command pins, so it never changes under us. */
export const NETLIFY_CLI = 'netlify-cli@27.20.0'

/**
 * A Netlify project name for this demo: the demo folder's name plus a short
 * stable tag (Netlify names are shared by everyone, so a bare business name
 * is often taken). Lowercase letters, digits and dashes, at most 63.
 */
export function siteNameFor(folderName, mapsUrl) {
  const tag = createHash('sha256').update(String(mapsUrl ?? folderName)).digest('hex').slice(0, 5)
  const base = String(folderName)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50)
  return `${base}-demo-${tag}`.replace(/-+/g, '-')
}

/**
 * Whether this lead's demo may go public, and how.
 *
 * @returns {{ ready: false, reason: string } |
 *           { ready: true, name: string, folder: string, site: string, command: string, redeploy: boolean }}
 */
export function publishPlan(db, projectDir, leadId) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { ready: false, reason: 'no lead with that id' }
  if (lead.do_not_contact) return { ready: false, reason: `${lead.name} is marked do not contact` }
  const reach = whatsappProblem(lead)
  if (reach) return { ready: false, reason: reach }

  const demo = db
    .prepare("SELECT local_path FROM demos WHERE business_id = ? AND local_path IS NOT NULL AND local_path NOT LIKE 'https://%' ORDER BY id DESC LIMIT 1")
    .get(lead.id)
  if (!demo) return { ready: false, reason: `${lead.name} has no demo built by our builder yet: build it first` }

  // Only a folder inside the project's demos/ is ever published.
  const demosRoot = resolve(projectDir, 'demos')
  const folder = resolve(projectDir, demo.local_path)
  let real
  try {
    real = realpathSync(folder)
  } catch {
    return { ready: false, reason: `the demo folder ${demo.local_path} is missing: build the demo again` }
  }
  const rel = relative(realpathSync(demosRoot), real)
  if (!rel || rel.startsWith('..') || rel.includes(sep)) {
    return { ready: false, reason: 'only a demo folder directly inside demos/ is published' }
  }
  const pages = readdirSync(real).filter((f) => f.endsWith('.html'))
  if (!pages.includes('index.html')) return { ready: false, reason: 'the demo has no home page: build it again' }

  // The honesty check runs again right before anything goes public.
  const claims = claimsReport(pages.map((f) => htmlText(readFileSync(join(real, f), 'utf8'))).join('\n'), lead)
  if (!claims.clean) return { ready: false, reason: `the claims check is not clean, so it is not published. ${claims.summary}` }

  const previous = db
    .prepare("SELECT public_url FROM demos WHERE business_id = ? AND template = 'static' AND public_url IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(lead.id)
  const site = previous ? new URL(previous.public_url).hostname.replace(/\.netlify\.app$/, '') : siteNameFor(basename(real), lead.maps_url)
  const target = previous ? `--site ${site}` : `--site-name ${site}`
  const command = `npx --yes ${NETLIFY_CLI} deploy --dir "demos/${basename(real)}" --prod --no-build ${target} --json`
  return { ready: true, name: lead.name, folder: `demos/${basename(real)}`, site, command, redeploy: Boolean(previous) }
}

/** The public address in the Netlify CLI's --json output, or null. */
export function deployedUrl(output) {
  const text = String(output ?? '')
  try {
    const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
    const url = parsed.url ?? parsed.deploy_url ?? null
    if (url && /^https:\/\/[a-z0-9-]+\.netlify\.app\/?$/i.test(url)) return url.replace(/\/$/, '')
  } catch {
    /* not JSON: read below */
  }
  const m = /https:\/\/[a-z0-9-]+\.netlify\.app(?![\w.-])/i.exec(text)
  return m ? m[0] : null
}
