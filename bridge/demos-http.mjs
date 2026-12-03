import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'

/**
 * Serving the project's demo websites from the bridge: GET /demo/<folder>/<page>.
 *
 * The bridge's origin is the one allowed to open the agent socket, so what is
 * served here must not be able to run anything: every response carries a
 * Content-Security-Policy with no script source at all (the demos are HTML and
 * CSS only), the blade frames it sandboxed without same-origin, and only files
 * inside demos/ with a few harmless types are served. Paths are resolved with
 * realpath before they are judged, so neither ".." nor a link can step outside.
 */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  // No .svg and no .js: both can carry script.
}

export const DEMO_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: https:",
  'frame-src https://www.google.com https://maps.google.com',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const MAX_BYTES = 10 * 1024 * 1024

const fail = (status, text) => ({
  status,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' },
  body: text,
})

export function demoServerFor(projectDir) {
  const root = join(projectDir, 'demos')

  return async function serveDemo(rawUrl) {
    let path
    try {
      path = decodeURIComponent(new URL(rawUrl, 'http://x').pathname.slice('/demo/'.length))
    } catch {
      return fail(400, 'bad path')
    }
    if (!path || path.includes('\0')) return fail(404, 'not found')
    if (path.endsWith('/')) path += 'index.html'

    let realRoot
    let real
    try {
      realRoot = await realpath(root)
      real = await realpath(join(root, path))
    } catch {
      return fail(404, 'not found')
    }
    const rel = relative(realRoot, real)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return fail(404, 'not found')

    try {
      const info = await stat(real)
      // A folder without its slash: redirect, so the pages' relative links
      // (menu.html, about.html) resolve inside the folder.
      if (info.isDirectory()) {
        return { status: 301, headers: { location: `/demo/${encodeURI(path)}/` }, body: '' }
      }
      const type = TYPES[extname(real).toLowerCase()]
      if (!type) return fail(415, 'not a demo file')
      if (info.size > MAX_BYTES) return fail(413, 'too large')
      return {
        status: 200,
        headers: {
          'content-type': type,
          'content-security-policy': DEMO_CSP,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        },
        body: await readFile(real),
      }
    } catch {
      return fail(404, 'not found')
    }
  }
}

/**
 * Our own builder's demo at phone width, for the screenshots (watcher.mjs):
 * GET /demo-phone/<folder>/?s=<section> is a page with the demo in a 390 px
 * frame, moved to that section by its #fragment. No script, like the demos.
 */
export function phonePage(rawUrl) {
  let url
  try {
    url = new URL(rawUrl, 'http://x')
  } catch {
    return fail(400, 'bad path')
  }
  const folder = decodeURIComponent(url.pathname.slice('/demo-phone/'.length)).replace(/\/+$/, '')
  const section = url.searchParams.get('s') ?? ''
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(folder) || !/^[\w-]{0,40}$/.test(section)) return fail(404, 'not found')
  const src = `/demo/${folder}/index.html${section ? `#${section}` : ''}`
  return {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'",
      'x-content-type-options': 'nosniff',
    },
    body: `<!doctype html><html><head><meta charset="utf-8"><title>Phone view</title><style>html,body{margin:0;background:#202124}iframe{display:block;width:390px;height:min(844px,100vh);border:0;background:#fff}</style></head><body><iframe src="${src}" title="Demo at phone width"></iframe></body></html>`,
  }
}
