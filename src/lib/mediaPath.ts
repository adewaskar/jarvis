/**
 * Local disk path detection and `/file` URL rewriting, shared by panels,
 * blades, and orbiting images.
 *
 * Kept pure (no DOM or Vite env imports) so it can be unit-tested directly
 * under `node --test` and reused across React and Three.js modules alike.
 */

/**
 * POSIX paths that are genuinely on this machine's disk, as opposed to
 * app-relative URLs like `/vite.svg` or `/audio/ambient.mp3`.
 */
const POSIX_DISK_PATH =
  /^\/(Users|home|root|Volumes|Applications|System|Library|private|tmp|var|opt|mnt|media|srv|data)\//

/** Windows drive-letter absolute paths (`C:\...` or `C:/...`). */
const WINDOWS_DISK_PATH = /^[a-zA-Z]:[\\/]/

/**
 * Regex matching URIs permitted inside sanitised panel/blade HTML attributes.
 * Includes single-letter Windows drive paths (`C:\...`, `C:/...`) so DOMPurify
 * does not strip local Windows screenshot paths before `rewriteMedia` rewrites
 * them to `${BRIDGE_HTTP_URL}/file?path=...`.
 */
export const PANEL_ALLOWED_URI_REGEXP =
  /^(?:data:(?:image|video|audio)\/|file:\/\/|https?:\/\/|\/|[a-z]:[\\/])/i

/**
 * Return the normalised local filesystem path when `raw` points to a file on
 * disk (POSIX root path, Windows drive path, or `file://` URL for either), or
 * `null` for web URLs, data URIs, and app-relative assets.
 */
export function localDiskPath(raw: string): string | null {
  const src = String(raw ?? '').trim()
  if (!src) return null

  let candidate = src
  if (/^file:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^file:\/\//i, '')
    // URL form for Windows drives carries a leading slash: file:///C:/... -> /C:/...
    if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) {
      candidate = candidate.slice(1)
    }
    try {
      candidate = decodeURIComponent(candidate)
    } catch {
      /* malformed percent-encoding — leave as-is */
    }
  } else if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) {
    candidate = candidate.slice(1)
  }

  if (WINDOWS_DISK_PATH.test(candidate) || POSIX_DISK_PATH.test(candidate)) {
    return candidate
  }
  return null
}

/** Rewrite a local disk path to the bridge's `/file` endpoint, or return null. */
export function bridgeFileUrl(raw: string, bridgeHttpUrl: string): string | null {
  const path = localDiskPath(raw)
  if (!path) return null
  return `${bridgeHttpUrl}/file?path=${encodeURIComponent(path)}`
}
