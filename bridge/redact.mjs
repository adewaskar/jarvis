/**
 * Secrets out of log lines.
 *
 * The bridge logs what JARVIS does — the command he runs, the page he opens,
 * what came back — to the terminal and to the page's live log. A command can
 * carry a credential (`curl -H "Authorization: Bearer …"`, `?api_key=…`, a
 * token in an environment variable), and printing it would put that credential
 * on screen and in the backlog. Every log line passes through here first.
 *
 * Deliberately pattern-based and greedy: a log line that loses a harmless word
 * to [redacted] costs nothing, a leaked key costs a rotation.
 */

const HIDDEN = '[redacted]'

/** Well-known key formats, recognisable on their own. */
const KEY_SHAPES = [
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, // Anthropic, OpenAI
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  // Telegram bot token, bare or inside a Bot API URL (`/bot<token>/getMe`),
  // where no word boundary separates it from "bot".
  /(?<!\d)\d{6,12}:AA[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
]

/**
 * `Authorization: Bearer x`, `x-api-key: x`, and the same headers serialised as
 * JSON (`"Authorization":"Basic x"`), so a header logged from a fetch options
 * object is hidden as surely as one on a curl command line.
 */
const AUTH_HEADER =
  /\b(authorization|proxy-authorization|x-api-key|xi-api-key|api-key)(["']?\s*[:=]\s*["']?)(?:(bearer|basic|token)\s+)?([^\s"',;]+)/gi

/**
 * `Cookie: a=1; b=2`. Every pair is a credential and none of them is named
 * like one, so the whole value goes, up to the end of the line or the closing
 * quote — not just the first pair.
 */
const COOKIE_HEADER = /\b(cookie|set-cookie)(["']?\s*[:=]\s*)(["']?)([^\n"']*)/gi

/**
 * `password=x`, `API_KEY: x`, `"token": "x"`, `SECRET="two words"`.
 * A quoted value is taken through its closing quote, spaces and all; any
 * non-empty value counts, since the name alone says it is a secret.
 */
const NAMED_SECRET =
  /\b([A-Za-z0-9_-]*(?:passw(?:or)?d|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_-]*)(["']?\s*[:=]\s*)((?:(?:bearer|basic|token)\s+)?(?:"[^"\n]*"?|'[^'\n]*'?|[^\s"',;&]+))/gi

/** `--password x`, `-p:x` style flags on a command line. */
const SECRET_FLAG =
  /(\s--?[A-Za-z-]*(?:password|passwd|token|secret|api-?key|access-key)[A-Za-z-]*)(\s+|=)("[^"]*"|'[^']*'|\S+)/gi

/** `https://user:password@host`. */
const URL_LOGIN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi

/** Redact anything in `text` that looks like a credential. */
export function redact(text) {
  if (typeof text !== 'string' || !text) return text
  let out = text
  for (const shape of KEY_SHAPES) out = out.replace(shape, HIDDEN)
  out = out.replace(AUTH_HEADER, (_, name, sep, scheme) =>
    `${name}${sep}${scheme ? `${scheme} ` : ''}${HIDDEN}`,
  )
  out = out.replace(COOKIE_HEADER, (whole, name, sep, quote, value) =>
    value.trim() ? `${name}${sep}${quote}${HIDDEN}` : whole,
  )
  out = out.replace(URL_LOGIN, (_, scheme, user) => `${scheme}${user}:${HIDDEN}@`)
  out = out.replace(NAMED_SECRET, (whole, name, sep, value) => {
    // A scheme word ("Bearer") is consumed with its credential, never left as
    // the whole match with the credential after it untouched.
    const scheme = value.match(/^(?:bearer|basic|token)\s+/i)?.[0] ?? ''
    const rest = value.slice(scheme.length)
    const quote = /^["']/.test(rest) ? rest[0] : ''
    // A quoted value may have lost its closing quote to a cut; it is still a
    // secret, through to wherever the text now ends.
    const closed = quote && rest.length > 1 && rest.endsWith(quote)
    const inner = quote ? rest.slice(1, closed ? -1 : undefined) : rest
    // Only the exact marker counts as done: "[redacted]tail" still has a tail.
    if (!inner || inner === HIDDEN) return whole
    return `${name}${sep}${scheme}${quote}${HIDDEN}${closed ? quote : ''}`
  })
  out = out.replace(SECRET_FLAG, (_, flag, sep) => `${flag}${sep}${HIDDEN}`)
  return out
}
