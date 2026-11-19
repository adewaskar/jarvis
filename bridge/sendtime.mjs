/**
 * The right greeting for when the message is actually sent.
 *
 * CLAUDE.md asks for time-of-day greetings ("Selamat pagi"), but a draft is
 * written hours before the owner opens it. So the greeting is set when the
 * draft is opened in WhatsApp, for the time where the CLIENT is (from the
 * phone's country code), and the English is changed to match. Only the
 * greeting phrase itself is ever changed.
 */

/** Country code → the client's time zone (Indonesia: Western Indonesia Time, where most leads are). */
const ZONES = [
  ['966', 'Asia/Riyadh', 'Riyadh'],
  ['971', 'Asia/Dubai', 'Dubai'],
  ['974', 'Asia/Qatar', 'Doha'],
  ['965', 'Asia/Kuwait', 'Kuwait'],
  ['973', 'Asia/Bahrain', 'Bahrain'],
  ['968', 'Asia/Muscat', 'Muscat'],
  ['962', 'Asia/Amman', 'Amman'],
  ['62', 'Asia/Jakarta', 'Jakarta'],
  ['20', 'Africa/Cairo', 'Cairo'],
]

/** The client's time zone from WhatsApp digits (country code first), or null. */
export function zoneFor(digits) {
  const d = String(digits ?? '')
  const hit = ZONES.find(([code]) => d.startsWith(code))
  return hit ? { zone: hit[1], place: hit[2] } : null
}

/** The hour and minute (0–23, 0–59) in a time zone. */
export function localTime(zone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return { hour: get('hour'), minute: get('minute') }
}

const ID_GREETINGS = [
  // [from hour, Indonesian, English]
  [4, 'Selamat pagi', 'Good morning'],
  [11, 'Selamat siang', 'Good afternoon'],
  [15, 'Selamat sore', 'Good afternoon'],
  [18, 'Selamat malam', 'Good evening'],
]

const idGreetingAt = (hour) => {
  let pick = ID_GREETINGS[ID_GREETINGS.length - 1] // before 04:00 is still evening
  for (const g of ID_GREETINGS) if (hour >= g[0]) pick = g
  return pick
}

const ID_ANY = /\bSelamat\s+(pagi|siang|sore|malam)\b/i
const EN_ANY = /\bGood\s+(morning|afternoon|evening)\b/i
const AR_ANY = /(صباح الخير|مساء الخير)/
const AR_EN_ANY = /\bGood\s+(morning|afternoon|evening)\b/i

/**
 * The text and English with the greeting set for `hour`, and whether it changed.
 * A message with no time-of-day greeting is left exactly as it is.
 */
export function greetingFor(text, english, language, hour) {
  if (language === 'id' && ID_ANY.test(text)) {
    const [, id, en] = idGreetingAt(hour)
    const nextText = text.replace(ID_ANY, (m) => (m[0] === 's' ? id.toLowerCase() : id))
    const nextEnglish = EN_ANY.test(english) ? english.replace(EN_ANY, en) : english
    return { text: nextText, english: nextEnglish, changed: nextText !== text }
  }
  if (language === 'ar' && AR_ANY.test(text)) {
    const morning = hour >= 4 && hour < 12
    const nextText = text.replace(AR_ANY, morning ? 'صباح الخير' : 'مساء الخير')
    const nextEnglish = AR_EN_ANY.test(english) ? english.replace(AR_EN_ANY, morning ? 'Good morning' : 'Good evening') : english
    return { text: nextText, english: nextEnglish, changed: nextText !== text }
  }
  return { text, english, changed: false }
}

/** A note when it is late where the client is: the owner decides, nothing is blocked. */
export function lateNote({ hour, minute }, place) {
  if (hour >= 8 && hour < 21) return null
  const at = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return `It is ${at} in ${place}; a business is more likely to read and welcome a message between 08:00 and 21:00.`
}
