/**
 * Split Telegram text without dropping content or breaking UTF-16 surrogate pairs.
 * Telegram accepts messages up to 4096 characters; leave headroom for API limits.
 */
export function splitTelegramMessage(value, maxUnits = 4000) {
  const text = String(value ?? '')
  if (!Number.isInteger(maxUnits) || maxUnits < 2) {
    throw new RangeError('maxUnits must be an integer of at least 2')
  }

  const chunks = []
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(offset + maxUnits, text.length)

    // Do not split a supplementary Unicode character between its surrogates.
    if (
      end < text.length &&
      end > offset &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff &&
      text.charCodeAt(end) >= 0xdc00 &&
      text.charCodeAt(end) <= 0xdfff
    ) {
      end--
    }

    // Prefer a nearby word or line boundary without exceeding the limit.
    if (end < text.length) {
      const window = text.slice(offset, end)
      const boundary = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '))
      if (boundary >= Math.floor(maxUnits * 0.6)) end = offset + boundary + 1
    }

    chunks.push(text.slice(offset, end))
    offset = end
  }

  return chunks.length ? chunks : ['']
}
