import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Downloads a lead's Google Maps listing photos into its demo folder, so the
 * demo shows them without depending on Google's links staying valid.
 *
 * Only Google's place-photo host is ever fetched (the address was checked
 * when it was saved, and again here), so this cannot be pointed at the LAN or
 * any other site. Each photo is size-capped and must really be an image.
 */

const PLACE_PHOTO = /^https:\/\/lh\d\.googleusercontent\.com\/(gps-cs-s|p|gps-proxy)\/[A-Za-z0-9_\-/]+$/
const MAX_BYTES = 6 * 1024 * 1024
const TIMEOUT_MS = 15_000
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** Google serves any size: ask for one big enough for a full-width hero. */
export const sized = (url, first) => `${url}=${first ? 'w1800-h1100' : 'w1000-h800'}-k-no`

/**
 * @returns {Promise<string[]>} file names saved in `folder/img`, in order;
 *   photos that fail are skipped, never fatal.
 */
export async function downloadPhotos(urls, folder, { fetchImpl = fetch, max = 9 } = {}) {
  const saved = []
  const dir = join(folder, 'img')
  for (const [i, url] of urls.slice(0, max).entries()) {
    if (!PLACE_PHOTO.test(url)) continue
    try {
      const res = await fetchImpl(sized(url, i === 0), {
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'image/webp,image/jpeg,image/png' },
      })
      const type = String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (!res.ok || !EXT[type]) continue
      const body = Buffer.from(await res.arrayBuffer())
      if (!body.length || body.length > MAX_BYTES) continue
      mkdirSync(dir, { recursive: true })
      const name = `photo-${saved.length + 1}.${EXT[type]}`
      writeFileSync(join(dir, name), body)
      saved.push(name)
    } catch {
      // A photo that will not load is left out; the demo still builds.
    }
  }
  return saved
}
