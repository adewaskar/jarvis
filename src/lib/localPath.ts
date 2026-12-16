import { BRIDGE_HTTP_URL } from '../config'

/**
 * Local files on screen: one rule for the panels, the blades and the orbits.
 *
 * A page served over http cannot load `file:///…`, and everything interesting
 * lands on disk as an absolute path, so those go through the bridge's `/file`
 * endpoint. Three copies of this used to drift apart; they also decoded a bare
 * path as if it were a URL, so `report%20final.png` — a real filename — became
 * "report final.png", and a `file://` URL's `%23` stayed encoded.
 */

/**
 * Paths that are genuinely on this machine's disk, as opposed to app-relative
 * URLs that happen to start with a slash (`/vite.svg`).
 */
export const DISK_PATH =
  /^\/(Users|home|root|Volumes|Applications|System|Library|private|tmp|var|opt|mnt|media|srv|data)\//

/** A bare Windows drive path: `C:\…` or `C:/…`. */
export const DRIVE_PATH = /^[A-Za-z]:[\\/]/

/**
 * The filesystem path `src` names, or null when it is not a local file.
 *
 * A `file://` URL is a URL: its path is percent-decoded, once. A bare path is
 * a path: taken literally, percent signs and all.
 */
export function localPath(src: string): string | null {
  const raw = String(src ?? '').trim()
  if (/^file:\/\//i.test(raw)) {
    // file:///C:/x, file:///home/x, or file://localhost/home/x.
    let path = raw.replace(/^file:\/\/(?:localhost)?/i, '')
    try {
      path = decodeURIComponent(path)
    } catch {
      return null // malformed escapes: not a path anyone meant
    }
    if (/^\/[A-Za-z]:[\\/]/.test(path)) return path.slice(1)
    return path.startsWith('/') ? path : null
  }
  if (DRIVE_PATH.test(raw)) return raw
  if (DISK_PATH.test(raw)) return raw
  return null
}

/** The bridge URL that serves a local image. */
export const fileUrl = (path: string) =>
  `${BRIDGE_HTTP_URL}/file?path=${encodeURIComponent(path)}`
