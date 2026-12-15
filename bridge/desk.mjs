import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  copyFileSync,
  unlinkSync,
} from 'node:fs'
import { readdir, stat, realpath, open, statfs, writeFile, mkdir } from 'node:fs/promises'
import { homedir, totalmem, freemem, cpus } from 'node:os'
import { join, basename, resolve, sep, extname } from 'node:path'
import { vetTarget } from './net.mjs'

/**
 * `jarvis_desk` — the desk of the assistant: memory, notes, reminders, calendar,
 * timers, files, maps, the screen, and (only when actions are allowed) the
 * machine itself. Ported from the desktop JARVIS app.
 *
 * Everything user-supplied reaches PowerShell through environment variables,
 * never through a command string. Everything persisted is small JSON written
 * atomically, and a corrupt file reads as empty instead of crashing a turn.
 */

// ---------------------------------------------------------------- loose schema

const looseStr = (note) => z.string().optional().catch(undefined).describe(note)
const looseNum = (note) =>
  z.union([z.number(), z.string()]).optional().catch(undefined).describe(note)
const looseBool = (note) =>
  z.union([z.boolean(), z.string(), z.number()]).optional().catch(undefined).describe(note)

const ok = (text) => ({ content: [{ type: 'text', text }] })
const refuse = (text) => ({ isError: true, content: [{ type: 'text', text }] })

export function num(value, lo = -Infinity, hi = Infinity) {
  if (value === undefined || value === null || value === '') return undefined
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'))
  if (!Number.isFinite(n)) return undefined
  return Math.min(hi, Math.max(lo, n))
}

export function bool(value) {
  if (value === undefined || value === null) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  return !['false', '0', 'no', 'hayir', 'hayır', 'off', ''].includes(String(value).trim().toLowerCase())
}

const text = (v) => String(v ?? '').trim()

/** Case-insensitive, Turkish-aware key for matching titles. */
export const norm = (s) => String(s ?? '').toLocaleLowerCase('tr-TR').trim()

// ---------------------------------------------------------------- persistence

export function deskDir() {
  return process.env.JARVIS_DESK_DIR || join(homedir(), '.jarvis', 'desk')
}

export function readJson(name, fallback) {
  const file = join(deskDir(), name)
  try {
    const raw = readFileSync(file, 'utf8')
    const data = JSON.parse(raw)
    return data ?? fallback
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      // Keep the broken file for inspection instead of silently overwriting it.
      try {
        copyFileSync(file, `${file}.corrupt`)
      } catch {}
    }
    return fallback
  }
}

export function writeJson(name, data) {
  const dir = deskDir()
  try {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, name)
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

const readList = (name) => {
  const v = readJson(name, [])
  return Array.isArray(v) ? v : []
}

let idSeq = 0
const newId = () => `${Date.now().toString(36)}${(idSeq++).toString(36)}`

// ----------------------------------------------------------------------- dates

/** ISO-ish string -> Date in LOCAL time. Date-only strings are local midnight. */
export function parseLocal(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  const s = text(value)
  if (!s) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

const fmt = (d) =>
  new Date(d).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Calendar query -> window. today | tomorrow | week | next | ISO date.
 * Returns { type:'next' } or { type:'range', from, to, label } or null.
 */
export function calendarWindow(query, now = new Date()) {
  const q = norm(query) || 'today'
  const day0 = startOfDay(now)
  if (['today', 'bugün', 'bugun'].includes(q)) {
    return { type: 'range', from: day0, to: addDays(day0, 1), label: 'bugün' }
  }
  if (['tomorrow', 'yarın', 'yarin'].includes(q)) {
    return { type: 'range', from: addDays(day0, 1), to: addDays(day0, 2), label: 'yarın' }
  }
  if (['week', 'hafta', 'this week', 'bu hafta'].includes(q)) {
    return { type: 'range', from: now, to: addDays(day0, 7), label: 'önümüzdeki 7 gün' }
  }
  if (['next', 'sonraki', 'upcoming'].includes(q)) return { type: 'next' }
  const d = parseLocal(query)
  if (d) {
    const from = startOfDay(d)
    return { type: 'range', from, to: addDays(from, 1), label: from.toLocaleDateString('tr-TR') }
  }
  return null
}

export function eventsInWindow(events, win) {
  return events
    .map((e) => ({ ...e, _s: parseLocal(e.start) }))
    .filter((e) => e._s)
    .sort((a, b) => a._s - b._s)
    .filter((e) => (win.type === 'next' ? true : e._s >= win.from && e._s < win.to))
}

/** What the scheduler should fire right now. Pure. */
export function collectDue({ reminders = [], events = [], timers = [], firedEvents = [] }, now = new Date()) {
  const t = now.getTime()
  const fired = new Set(firedEvents)
  return {
    reminders: reminders.filter((r) => {
      const d = parseLocal(r.due)
      return d && !r.done && !r.fired && d.getTime() <= t
    }),
    events: events.filter((e) => {
      const s = parseLocal(e.start)
      if (!s || fired.has(e.id)) return false
      const diff = s.getTime() - t
      return diff <= 10 * 60_000 && diff >= -60_000
    }),
    timers: timers.filter((x) => !x.fired && Number(x.endsAt) <= t),
  }
}

// ----------------------------------------------------------------- files: safety

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Safe single-segment filename with the right extension. Never empty. */
export function sanitizeFilename(name, format = 'txt') {
  const fmtExt = ['txt', 'md', 'csv', 'html', 'json'].includes(format) ? format : 'txt'
  let base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  base = base
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
  if (base.toLowerCase().endsWith(`.${fmtExt}`)) base = base.slice(0, -(fmtExt.length + 1))
  base = base.slice(0, 80).replace(/[. ]+$/, '')
  if (!base) base = 'dosya'
  if (WIN_RESERVED.test(base)) base = `_${base}`
  return `${base}.${fmtExt}`
}

/** `exists` is injected so this stays testable without a disk. */
export function uniqueName(filename, exists) {
  if (!exists(filename)) return filename
  const ext = extname(filename)
  const stem = filename.slice(0, filename.length - ext.length)
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!exists(candidate)) return candidate
  }
  return `${stem}-${Date.now().toString(36)}${ext}`
}

const SECRET_NAME = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|pfx|p12|ppk|kdbx|keystore|jks|gpg|asc)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(ssh|aws|gnupg|azure|kube|docker)$/i,
  /^\.(npmrc|netrc|pgpass|git-credentials)$/i,
  /(^|[^a-z])(password|passwd|secret|credential|token|apikey|api[-_ ]key)s?([^a-z]|$)/i,
]

export function isSecretName(name) {
  const n = basename(String(name ?? ''))
  return SECRET_NAME.some((re) => re.test(n))
}

/** True when any segment of the path looks like a secret. */
export function isSecretPath(p) {
  return String(p ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
    .some((seg) => isSecretName(seg))
}

const lc = (p) => resolve(p).toLowerCase()

export function pathInsideRoots(target, roots) {
  const t = lc(target)
  return roots.some((r) => {
    const root = lc(r)
    return t === root || t.startsWith(root.endsWith(sep) ? root : root + sep)
  })
}

const KIND_EXT = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'svg'],
  document: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt'],
  spreadsheet: ['xls', 'xlsx', 'csv', 'ods'],
  presentation: ['ppt', 'pptx', 'odp'],
  video: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv'],
  audio: ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz'],
}
const KIND_ALIAS = {
  resim: 'image', foto: 'image', fotoğraf: 'image', photo: 'image', picture: 'image', images: 'image',
  belge: 'document', doküman: 'document', documents: 'document', doc: 'document',
  tablo: 'spreadsheet', excel: 'spreadsheet',
  sunum: 'presentation', powerpoint: 'presentation',
  film: 'video', videos: 'video',
  müzik: 'audio', muzik: 'audio', ses: 'audio', music: 'audio', song: 'audio',
  arşiv: 'archive', arsiv: 'archive', zip: 'archive',
}

export function extensionsForKind(kind) {
  const k = norm(kind).replace(/^\./, '')
  if (!k) return null
  const key = KIND_ALIAS[k] ?? k
  if (KIND_EXT[key]) return KIND_EXT[key]
  if (/^[a-z0-9]{1,6}$/.test(k)) return [k]
  return null
}

export function whenRange(when, now = new Date()) {
  const w = norm(when)
  if (!w) return null
  const day0 = startOfDay(now)
  if (['today', 'bugün', 'bugun'].includes(w)) return { from: day0, to: addDays(day0, 1) }
  if (['yesterday', 'dün', 'dun'].includes(w)) return { from: addDays(day0, -1), to: day0 }
  if (['week', 'hafta', 'this week', 'bu hafta'].includes(w)) return { from: addDays(day0, -7), to: addDays(day0, 1) }
  if (['month', 'ay', 'bu ay'].includes(w)) return { from: addDays(day0, -30), to: addDays(day0, 1) }
  const d = parseLocal(when)
  if (d) return { from: startOfDay(d), to: addDays(startOfDay(d), 1) }
  return null
}

// ------------------------------------------------------------------ PowerShell

function run(file, args, { env = {}, timeout = 15000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((done) => {
    try {
      execFile(
        file,
        args,
        { timeout, windowsHide: true, maxBuffer, env: { ...process.env, ...env }, encoding: 'utf8' },
        (error, stdout, stderr) =>
          done({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error }),
      )
    } catch (error) {
      done({ ok: false, stdout: '', stderr: String(error), error })
    }
  })
}

/** Script goes in as -EncodedCommand; user values go in as JD_* env vars. */
export function ps(script, env = {}, timeout = 15000) {
  const full =
    "$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';" +
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\n' +
    script
  return run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(full, 'utf16le').toString('base64'),
    ],
    { env, timeout },
  )
}

// ------------------------------------------------------------- known folders

const FOLDER_KEYS = ['desktop', 'documents', 'downloads', 'pictures', 'videos', 'music']
let foldersPromise = null

async function knownFolders() {
  if (!foldersPromise) {
    foldersPromise = (async () => {
      const home = homedir()
      const out = {
        desktop: join(home, 'Desktop'),
        documents: join(home, 'Documents'),
        downloads: join(home, 'Downloads'),
        pictures: join(home, 'Pictures'),
        videos: join(home, 'Videos'),
        music: join(home, 'Music'),
      }
      const r = await ps(
        "foreach($n in 'Desktop','MyDocuments','MyPictures','MyVideos','MyMusic'){[Environment]::GetFolderPath($n)}",
        {},
        10000,
      )
      if (r.ok) {
        const lines = r.stdout.split(/\r?\n/).map((l) => l.trim())
        const map = ['desktop', 'documents', 'pictures', 'videos', 'music']
        map.forEach((k, i) => {
          if (lines[i] && existsSync(lines[i])) out[k] = lines[i]
        })
      } else {
        const od = process.env.OneDrive
        if (od) {
          for (const [k, name] of [['desktop', 'Desktop'], ['documents', 'Documents'], ['pictures', 'Pictures']]) {
            if (existsSync(join(od, name))) out[k] = join(od, name)
          }
        }
      }
      return out
    })()
  }
  return foldersPromise
}

async function folderRoots() {
  const f = await knownFolders()
  return FOLDER_KEYS.map((k) => f[k]).filter(Boolean)
}

const SKIP_DIRS = new Set(['node_modules', '.git', '$recycle.bin', 'appdata'])

async function walk(root, visit, { maxDepth = 4, maxEntries = 20000 } = {}) {
  let seen = 0
  const stack = [[root, 0]]
  while (stack.length && seen < maxEntries) {
    const [dir, depth] = stack.pop()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (++seen > maxEntries) break
      if (e.name.startsWith('.') || isSecretName(e.name)) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIRS.has(e.name.toLowerCase())) stack.push([full, depth + 1])
      } else if (e.isFile()) {
        await visit(full, e.name)
      }
    }
  }
}

// ------------------------------------------------------------------- app logic

const NEVER_CLOSE = new Set([
  'explorer', 'winlogon', 'csrss', 'svchost', 'lsass', 'services', 'wininit', 'system',
  'msedge', 'node', 'powershell', 'pwsh', 'cmd', 'conhost', 'claude',
])

export function closeRefusal(name) {
  const n = norm(name).replace(/\.exe$/, '')
  if (!n || !/^[\w .-]+$/.test(n)) return 'geçersiz uygulama adı'
  if (NEVER_CLOSE.has(n)) return `"${n}" korumalı bir süreç, kapatmıyorum`
  return null
}

export function openAppNameOk(name) {
  const n = text(name)
  return /^[\w .-]+$/.test(n) && !n.includes('..') && !/[\\/:]/.test(n)
}

const MEDIA_KEYS = {
  play_pause: 0xb3,
  next: 0xb0,
  prev: 0xb1,
  volume_up: 0xaf,
  volume_down: 0xae,
  mute: 0xad,
}

export function mediaSequence(action, level) {
  if (action === 'volume_set') {
    const l = num(level, 0, 100)
    if (l === undefined) return null
    // Each volume key press is worth 2 percent.
    return [[MEDIA_KEYS.volume_down, 50], [MEDIA_KEYS.volume_up, Math.round(l / 2)]].filter(([, n]) => n > 0)
  }
  const vk = MEDIA_KEYS[action]
  return vk ? [[vk, 1]] : null
}

export function phoneDigits(raw) {
  let d = String(raw ?? '').replace(/[^\d]/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  else if (d.length === 11 && d.startsWith('0')) d = `90${d.slice(1)}`
  else if (d.length === 10 && d.startsWith('5')) d = `90${d}`
  return d.length >= 8 && d.length <= 15 ? d : null
}

const startProcess = (target) =>
  ps('Start-Process -FilePath $env:JD_TARGET', { JD_TARGET: target }, 15000)

async function startMenuLink(name) {
  const roots = [
    join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ]
  const want = norm(name)
  let best = null
  for (const root of roots) {
    await walk(root, (full, file) => {
      if (!file.toLowerCase().endsWith('.lnk')) return
      const stem = norm(file.slice(0, -4))
      if (stem.includes('uninstall') || stem.includes('kaldır')) return
      const score = stem === want ? 3 : stem.startsWith(want) ? 2 : stem.includes(want) ? 1 : 0
      if (score && (!best || score > best.score || (score === best.score && full.length < best.full.length))) {
        best = { full, score }
      }
    }, { maxDepth: 3, maxEntries: 8000 })
  }
  return best?.full ?? null
}

// ----------------------------------------------------------------- stopwatch

let stopwatchState = { startedAt: null, accumulated: 0 }
const swElapsed = () =>
  stopwatchState.accumulated + (stopwatchState.startedAt ? Date.now() - stopwatchState.startedAt : 0)

export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const parts = []
  if (h) parts.push(`${h} saat`)
  if (m) parts.push(`${m} dakika`)
  if (sec || !parts.length) parts.push(`${sec} saniye`)
  return parts.join(' ')
}

// ---------------------------------------------------------------------- memory

/** Saved user facts, for injection into the prompt. */
export function deskMemory() {
  const v = readJson('memory.json', [])
  return (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim())
}

// -------------------------------------------------------------------- scheduler

const STATE = 'state.json'
const readState = () => {
  const s = readJson(STATE, {})
  return {
    timers: Array.isArray(s?.timers) ? s.timers : [],
    firedEvents: Array.isArray(s?.firedEvents) ? s.firedEvents : [],
  }
}
const writeState = (s) => writeJson(STATE, { ...s, firedEvents: s.firedEvents.slice(-300) })

export function startScheduler(nudge) {
  const startedAt = Date.now()
  const nudgesOn = process.env.JARVIS_NUDGES !== '0'
  let waterN = 0
  let breakN = 0
  let busy = false

  const send = (msg) => {
    try {
      nudge(msg)
    } catch {}
  }

  const tickOnce = () => {
    if (busy) return
    busy = true
    try {
      const now = new Date()
      const state = readState()
      const reminders = readList('reminders.json')
      const events = readList('calendar.json')
      const due = collectDue({ reminders, events, timers: state.timers, firedEvents: state.firedEvents }, now)

      if (due.reminders.length) {
        for (const r of due.reminders) {
          const hit = reminders.find((x) => x.id === r.id)
          if (hit) hit.fired = true
        }
        writeJson('reminders.json', reminders)
        for (const r of due.reminders) {
          send(`[Sistem notu] Hatırlatıcı zamanı geldi: "${r.title}". Kullanıcıya kısaca hatırlat.`)
        }
      }
      if (due.events.length) {
        for (const e of due.events) state.firedEvents.push(e.id)
        for (const e of due.events) {
          const mins = Math.max(0, Math.round((parseLocal(e.start).getTime() - now.getTime()) / 60000))
          send(
            mins <= 0
              ? `[Sistem notu] Takvim etkinliği başlıyor: "${e.title}". Kullanıcıya bildir.`
              : `[Sistem notu] Takvim etkinliği ${mins} dakika sonra başlıyor: "${e.title}". Kullanıcıya bildir.`,
          )
        }
      }
      if (due.timers.length) {
        for (const t of due.timers) {
          const hit = state.timers.find((x) => x.id === t.id)
          if (hit) hit.fired = true
        }
        for (const t of due.timers) {
          send(`[Sistem notu] Zamanlayıcı bitti${t.label ? `: "${t.label}"` : ''}. Kullanıcıya haber ver.`)
        }
      }
      if (due.events.length || due.timers.length) {
        state.timers = state.timers.filter((t) => !t.fired)
        writeState(state)
      }

      if (nudgesOn) {
        const up = (Date.now() - startedAt) / 60_000
        if (Math.floor(up / 60) > waterN) {
          waterN = Math.floor(up / 60)
          send('[Sistem notu] Bir saat oldu. Kullanıcıya kısaca su içmesini hatırlat.')
        }
        if (Math.floor(up / 90) > breakN) {
          breakN = Math.floor(up / 90)
          send('[Sistem notu] Doksan dakikadır çalışıyor. Kullanıcıya kısa bir mola önermeyi unutma.')
        }
      }
    } catch {
      // A bad file or a failing nudge must never kill the scheduler.
    } finally {
      busy = false
    }
  }

  const timer = setInterval(tickOnce, 15_000)
  timer.unref?.()
  return () => clearInterval(timer)
}

// ------------------------------------------------------------------ the server

let bladeSeq = 0
const mapBlade = (title, url) => ({
  id: `d${Date.now().toString(36)}-${(bladeSeq++).toString(36)}`,
  title,
  kind: 'embed',
  url,
  mode: 'reader',
  size: 'wide',
  hold: 'turn',
})

const findByIdOrTitle = (list, key, field = 'title') => {
  const k = norm(key)
  if (!k) return -1
  let i = list.findIndex((x) => x.id === key)
  if (i < 0) i = list.findIndex((x) => norm(x[field]) === k)
  if (i < 0) i = list.findIndex((x) => norm(x[field]).includes(k))
  return i
}

export function deskServer({ emitBlade = () => {}, emitUi = () => {}, actions = false } = {}) {
  const tools = []

  tools.push(
    tool(
      'open_chip_picker',
      'AI MODELLERİ (çip seçim) ekranını açar. Çipi yalnızca kullanıcı değiştirir; sen değiştiremezsin.',
      {},
      async () => {
        emitUi('chips', {})
        return ok('Çip ekranı açıldı, seçim kullanıcıda.')
      },
    ),
  )

  // ---- memory
  tools.push(
    tool(
      'save_memory',
      'Kullanıcı hakkında kalıcı bir bilgiyi (tercih, isim, alışkanlık) kaydeder. Sonraki konuşmalarda hatırlanır. Kısa ve tek bir olgu yaz.',
      { fact: looseStr('Kaydedilecek bilgi, tek cümle.') },
      async (a) => {
        const fact = text(a.fact).slice(0, 300)
        if (!fact) return refuse('Kaydedilmedi: bilgi boş.')
        const list = deskMemory()
        if (list.some((f) => norm(f) === norm(fact))) return ok('Bu bilgi zaten kayıtlı.')
        list.push(fact)
        return writeJson('memory.json', list.slice(-200)) ? ok('Kaydettim.') : refuse('Kaydedemedim, dosya yazılamadı.')
      },
    ),
    tool(
      'delete_memory',
      'Kayıtlı bir kullanıcı bilgisini siler. Bilginin bir parçasını yazmak yeterli.',
      { fact: looseStr('Silinecek bilgi ya da bir parçası.') },
      async (a) => {
        const key = norm(a.fact)
        if (!key) return refuse('Silinmedi: neyin silineceği belli değil.')
        const list = deskMemory()
        const keep = list.filter((f) => !norm(f).includes(key))
        if (keep.length === list.length) return ok('Eşleşen bir kayıt bulamadım.')
        writeJson('memory.json', keep)
        return ok(`${list.length - keep.length} kayıt silindi.`)
      },
    ),
  )

  // ---- notes
  tools.push(
    tool(
      'add_note',
      'Kullanıcı için kısa bir not kaydeder.',
      { text: looseStr('Not metni.'), title: looseStr('İsteğe bağlı başlık.') },
      async (a) => {
        const body = text(a.text).slice(0, 4000)
        if (!body) return refuse('Not eklenmedi: metin boş.')
        const notes = readList('notes.json')
        notes.push({ id: newId(), title: text(a.title).slice(0, 100) || undefined, text: body, at: new Date().toISOString() })
        return writeJson('notes.json', notes.slice(-500)) ? ok('Notu kaydettim.') : refuse('Not yazılamadı.')
      },
    ),
    tool(
      'get_notes',
      'Kayıtlı notları listeler, en yeniler önce.',
      { limit: looseNum('En fazla kaç not, varsayılan 10.') },
      async (a) => {
        const limit = num(a.limit, 1, 50) ?? 10
        const notes = readList('notes.json').slice(-limit).reverse()
        if (!notes.length) return ok('Kayıtlı not yok.')
        return ok(notes.map((n) => `- ${n.title ? `${n.title}: ` : ''}${n.text} (${fmt(n.at)})`).join('\n'))
      },
    ),
  )

  // ---- reminders
  tools.push(
    tool(
      'add_reminder',
      'Belirli bir zamana hatırlatıcı kurar. due_iso yerel saatle ISO biçiminde olmalı, örn. 2026-12-10T18:30.',
      { title: looseStr('Ne hatırlatılacak.'), due_iso: looseStr('Zaman, ISO biçimi.') },
      async (a) => {
        const title = text(a.title).slice(0, 200)
        const due = parseLocal(a.due_iso)
        if (!title) return refuse('Kurulmadı: hatırlatıcı metni boş.')
        if (!due) return refuse('Kurulmadı: zamanı anlayamadım, ISO biçiminde ver (2026-12-10T18:30).')
        const list = readList('reminders.json')
        list.push({ id: newId(), title, due: due.toISOString(), done: false, fired: false })
        return writeJson('reminders.json', list) ? ok(`Hatırlatıcı kuruldu: "${title}", ${fmt(due)}.`) : refuse('Yazılamadı.')
      },
    ),
    tool(
      'get_reminders',
      'Bekleyen hatırlatıcıları listeler.',
      { include_done: looseBool('Tamamlananlar da gelsin mi.') },
      async (a) => {
        const all = readList('reminders.json')
        const list = (bool(a.include_done) ? all : all.filter((r) => !r.done))
          .map((r) => ({ ...r, _d: parseLocal(r.due) }))
          .filter((r) => r._d)
          .sort((x, y) => x._d - y._d)
        if (!list.length) return ok('Bekleyen hatırlatıcı yok.')
        return ok(list.map((r) => `- ${r.title}, ${fmt(r._d)}${r.done ? ' (tamamlandı)' : ''}`).join('\n'))
      },
    ),
    tool(
      'delete_reminder',
      'Bir hatırlatıcıyı siler. Başlığın bir parçası yeterli.',
      { title: looseStr('Hatırlatıcı başlığı.') },
      async (a) => {
        const list = readList('reminders.json')
        const i = findByIdOrTitle(list, text(a.title))
        if (i < 0) return ok('Eşleşen hatırlatıcı bulamadım.')
        const [gone] = list.splice(i, 1)
        writeJson('reminders.json', list)
        return ok(`Sildim: "${gone.title}".`)
      },
    ),
    tool(
      'complete_reminder',
      'Bir hatırlatıcıyı tamamlandı olarak işaretler.',
      { title: looseStr('Hatırlatıcı başlığı.') },
      async (a) => {
        const list = readList('reminders.json')
        const i = findByIdOrTitle(list, text(a.title))
        if (i < 0) return ok('Eşleşen hatırlatıcı bulamadım.')
        list[i].done = true
        writeJson('reminders.json', list)
        return ok(`Tamamlandı olarak işaretledim: "${list[i].title}".`)
      },
    ),
  )

  // ---- calendar
  tools.push(
    tool(
      'get_calendar_events',
      'Takvim etkinliklerini getirir. query: today, tomorrow, week, next veya bir ISO tarihi (2026-12-24).',
      { query: looseStr('today | tomorrow | week | next | ISO tarih') },
      async (a) => {
        const win = calendarWindow(a.query, new Date())
        if (!win) return refuse('Sorguyu anlayamadım. today, tomorrow, week, next ya da ISO tarih ver.')
        const events = readList('calendar.json')
        if (win.type === 'next') {
          const now = Date.now()
          const next = eventsInWindow(events, win).find((e) => e._s.getTime() >= now)
          return ok(next ? `Sıradaki etkinlik: ${next.title}, ${fmt(next._s)}.` : 'Yaklaşan etkinlik yok.')
        }
        const list = eventsInWindow(events, win)
        if (!list.length) return ok(`${win.label} için etkinlik yok.`)
        return ok(`${win.label}:\n` + list.map((e) => `- ${e.title}, ${fmt(e._s)}${e.end ? ` - ${fmt(e.end)}` : ''}`).join('\n'))
      },
    ),
    tool(
      'add_calendar_event',
      'Takvime etkinlik ekler. Zamanlar yerel saatle ISO biçiminde.',
      { title: looseStr('Etkinlik adı.'), start_iso: looseStr('Başlangıç.'), end_iso: looseStr('Bitiş, isteğe bağlı.') },
      async (a) => {
        const title = text(a.title).slice(0, 200)
        const start = parseLocal(a.start_iso)
        const end = a.end_iso ? parseLocal(a.end_iso) : null
        if (!title) return refuse('Eklenmedi: etkinlik adı boş.')
        if (!start) return refuse('Eklenmedi: başlangıç zamanını anlayamadım.')
        const list = readList('calendar.json')
        list.push({ id: newId(), title, start: start.toISOString(), end: end ? end.toISOString() : undefined })
        return writeJson('calendar.json', list) ? ok(`Takvime ekledim: "${title}", ${fmt(start)}.`) : refuse('Yazılamadı.')
      },
    ),
    tool(
      'delete_calendar_event',
      'Takvimden etkinlik siler. Aynı adlı birden çok etkinlik varsa date ver.',
      { title: looseStr('Etkinlik adı.'), date: looseStr('İsteğe bağlı ISO tarih.') },
      async (a) => {
        const key = norm(a.title)
        if (!key) return refuse('Silinmedi: etkinlik adı boş.')
        const day = a.date ? parseLocal(a.date) : null
        const list = readList('calendar.json')
        const hits = list.filter((e) => {
          if (!norm(e.title).includes(key)) return false
          if (!day) return true
          const s = parseLocal(e.start)
          return s && startOfDay(s).getTime() === startOfDay(day).getTime()
        })
        if (!hits.length) return ok('Eşleşen etkinlik bulamadım.')
        if (hits.length > 1) {
          return refuse(
            'Birden çok eşleşme var, tarih ver: ' + hits.map((e) => `${e.title} (${fmt(e.start)})`).join('; '),
          )
        }
        writeJson('calendar.json', list.filter((e) => e.id !== hits[0].id))
        return ok(`Sildim: "${hits[0].title}".`)
      },
    ),
  )

  // ---- timers + stopwatch
  tools.push(
    tool(
      'set_timer',
      'Geri sayım zamanlayıcısı kurar. Bitince sistem notu gelir.',
      { minutes: looseNum('Dakika, ondalık olabilir.'), label: looseStr('İsteğe bağlı ad.') },
      async (a) => {
        const m = num(a.minutes, 0.1, 24 * 60)
        if (m === undefined) return refuse('Kurulmadı: dakika sayısını anlayamadım.')
        const state = readState()
        const t = { id: newId(), label: text(a.label).slice(0, 80), endsAt: Date.now() + Math.round(m * 60_000), fired: false }
        state.timers.push(t)
        writeState(state)
        return ok(`Zamanlayıcı kuruldu: ${fmtDuration(m * 60_000)}${t.label ? `, "${t.label}"` : ''}.`)
      },
    ),
    tool(
      'cancel_timer',
      'Zamanlayıcıyı iptal eder. Ad verilmezse hepsi iptal olur.',
      { label: looseStr('İsteğe bağlı ad.') },
      async (a) => {
        const state = readState()
        const key = norm(a.label)
        const keep = state.timers.filter((t) => key && !norm(t.label).includes(key))
        const n = state.timers.length - keep.length
        if (!n) return ok('İptal edilecek zamanlayıcı yok.')
        state.timers = keep
        writeState(state)
        return ok(`${n} zamanlayıcı iptal edildi.`)
      },
    ),
    tool('timer_status', 'Çalışan zamanlayıcıları ve kalan süreyi söyler.', {}, async () => {
      const list = readState().timers.filter((t) => !t.fired)
      if (!list.length) return ok('Çalışan zamanlayıcı yok.')
      return ok(list.map((t) => `- ${t.label || 'zamanlayıcı'}: ${fmtDuration(t.endsAt - Date.now())} kaldı`).join('\n'))
    }),
    tool(
      'stopwatch',
      'Kronometre. action: start, stop, reset, status.',
      { action: z.enum(['start', 'stop', 'reset', 'status']).catch('status').describe('start | stop | reset | status') },
      async (a) => {
        const act = a.action ?? 'status'
        if (act === 'start') {
          if (!stopwatchState.startedAt) stopwatchState.startedAt = Date.now()
          return ok('Kronometre çalışıyor.')
        }
        if (act === 'stop') {
          stopwatchState = { startedAt: null, accumulated: swElapsed() }
          return ok(`Kronometre durdu: ${fmtDuration(stopwatchState.accumulated)}.`)
        }
        if (act === 'reset') {
          stopwatchState = { startedAt: null, accumulated: 0 }
          return ok('Kronometre sıfırlandı.')
        }
        return ok(`Kronometre ${stopwatchState.startedAt ? 'çalışıyor' : 'duruyor'}: ${fmtDuration(swElapsed())}.`)
      },
    ),
  )

  // ---- system info
  tools.push(
    tool(
      'sys_info',
      'Sistem bilgisi: battery, time, cpu, memory, disk.',
      { kind: z.enum(['battery', 'time', 'cpu', 'memory', 'disk']).catch('time').describe('battery | time | cpu | memory | disk') },
      async (a) => {
        const kind = a.kind ?? 'time'
        if (kind === 'time') {
          return ok(new Date().toLocaleString('tr-TR', { dateStyle: 'full', timeStyle: 'short' }))
        }
        if (kind === 'memory') {
          const total = totalmem()
          const used = total - freemem()
          return ok(`Bellek: ${(used / 2 ** 30).toFixed(1)} GB kullanımda, toplam ${(total / 2 ** 30).toFixed(1)} GB (%${Math.round((used / total) * 100)}).`)
        }
        if (kind === 'cpu') {
          const snap = () => cpus().map((c) => ({ idle: c.times.idle, total: Object.values(c.times).reduce((x, y) => x + y, 0) }))
          const a1 = snap()
          await new Promise((r) => setTimeout(r, 500))
          const a2 = snap()
          let idle = 0
          let total = 0
          a2.forEach((c, i) => {
            idle += c.idle - a1[i].idle
            total += c.total - a1[i].total
          })
          const pct = total ? Math.round((1 - idle / total) * 100) : 0
          return ok(`İşlemci yükü yaklaşık %${pct}, ${a2.length} çekirdek.`)
        }
        if (kind === 'disk') {
          try {
            const s = await statfs(process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\')
            const total = s.blocks * s.bsize
            const free = s.bavail * s.bsize
            return ok(`Disk: ${(free / 2 ** 30).toFixed(0)} GB boş, toplam ${(total / 2 ** 30).toFixed(0)} GB.`)
          } catch {
            return refuse('Disk bilgisini okuyamadım.')
          }
        }
        const r = await ps(
          '$b=Get-CimInstance Win32_Battery|Select-Object -First 1; if($b){"$($b.EstimatedChargeRemaining)|$($b.BatteryStatus)"}else{"none"}',
          {},
          10000,
        )
        if (!r.ok) return refuse('Pil bilgisini okuyamadım.')
        const out = r.stdout.trim()
        if (out === 'none' || !out) return ok('Pil bulunamadı, masaüstü bilgisayar olabilir.')
        const [pct, status] = out.split('|')
        const charging = ['2', '6', '7', '8', '9'].includes(status)
        return ok(`Pil %${pct}${charging ? ', şarj oluyor' : ', şarjda değil'}.`)
      },
    ),
  )

  // ---- weather
  tools.push(
    tool(
      'get_weather',
      'Bir yer için güncel hava durumu ve bugünün tahmini.',
      { location: looseStr('Şehir ya da yer adı.') },
      async (a) => {
        const loc = text(a.location).slice(0, 80)
        if (!loc) return refuse('Yer adı verilmedi.')
        try {
          const res = await fetch(`https://wttr.in/${encodeURIComponent(loc)}?format=j1`, {
            signal: AbortSignal.timeout(8000),
            headers: { 'User-Agent': 'curl/8.0', 'Accept-Language': 'tr' },
          })
          if (!res.ok) return refuse(`Hava durumu servisi ${res.status} döndü.`)
          const j = await res.json()
          const c = j?.current_condition?.[0]
          const d = j?.weather?.[0]
          if (!c) return refuse('Hava durumu verisi okunamadı.')
          const desc = c.lang_tr?.[0]?.value ?? c.weatherDesc?.[0]?.value ?? ''
          return ok(
            `${loc}: ${c.temp_C}°C, hissedilen ${c.FeelsLikeC}°C, ${desc}. Nem %${c.humidity}, rüzgar ${c.windspeedKmph} km/s.` +
              (d ? ` Bugün en düşük ${d.mintempC}°C, en yüksek ${d.maxtempC}°C.` : ''),
          )
        } catch {
          return refuse('Hava durumuna ulaşamadım (zaman aşımı ya da bağlantı hatası).')
        }
      },
    ),
  )

  // ---- files
  tools.push(
    tool(
      'find_files',
      'Bilinen klasörlerde (desktop, documents, downloads, pictures, videos, music) dosya arar.',
      {
        folder: z.enum(FOLDER_KEYS).catch('documents').describe('desktop | documents | downloads | pictures | videos | music'),
        kind: looseStr('Tür: image, document, spreadsheet, video, audio, archive ya da uzantı (pdf).'),
        name: looseStr('Dosya adında geçen kelime.'),
        when: looseStr('today | yesterday | week | month | ISO tarih'),
        limit: looseNum('En fazla sonuç, varsayılan 15.'),
      },
      async (a) => {
        const folders = await knownFolders()
        const root = folders[a.folder ?? 'documents']
        if (!root || !existsSync(root)) return refuse('Klasör bulunamadı.')
        const exts = a.kind ? extensionsForKind(a.kind) : null
        if (a.kind && !exts) return refuse('Dosya türünü anlayamadım.')
        const range = a.when ? whenRange(a.when) : null
        const nameKey = norm(a.name)
        const limit = num(a.limit, 1, 50) ?? 15
        const found = []
        await walk(root, async (full, file) => {
          if (nameKey && !norm(file).includes(nameKey)) return
          if (exts && !exts.includes(extname(file).slice(1).toLowerCase())) return
          let st
          try {
            st = await stat(full)
          } catch {
            return
          }
          if (range && !(st.mtime >= range.from && st.mtime < range.to)) return
          found.push({ full, mtime: st.mtime, size: st.size })
        })
        if (!found.length) return ok('Eşleşen dosya bulamadım.')
        found.sort((x, y) => y.mtime - x.mtime)
        return ok(
          found
            .slice(0, limit)
            .map((f) => `- ${f.full} (${Math.max(1, Math.round(f.size / 1024))} KB, ${fmt(f.mtime)})`)
            .join('\n'),
        )
      },
    ),
    tool(
      'read_file',
      'Bilinen klasörlerdeki küçük (en çok 200 KB) bir metin dosyasını okur.',
      { path: looseStr('Dosyanın tam yolu.') },
      async (a) => {
        const p = text(a.path)
        if (!p) return refuse('Yol verilmedi.')
        try {
          const real = await realpath(resolve(p))
          const roots = await Promise.all((await folderRoots()).map((r) => realpath(r).catch(() => r)))
          if (!pathInsideRoots(real, roots)) return refuse('Bu dosya izin verilen klasörlerin dışında.')
          if (isSecretPath(real)) return refuse('Bu dosya gizli bilgi içerebilir, okumuyorum.')
          const st = await stat(real)
          if (!st.isFile()) return refuse('Bu bir dosya değil.')
          if (st.size > 200 * 1024) return refuse('Dosya 200 KB sınırından büyük.')
          const fh = await open(real, 'r')
          let buf
          try {
            buf = Buffer.alloc(st.size)
            await fh.read(buf, 0, st.size, 0)
          } finally {
            await fh.close()
          }
          if (buf.includes(0)) return refuse('Bu bir metin dosyası değil.')
          return ok(buf.toString('utf8'))
        } catch {
          return refuse('Dosya okunamadı.')
        }
      },
    ),
  )

  // ---- maps
  tools.push(
    tool(
      'show_on_map',
      'Haritada bir yeri gösterir.',
      { query: looseStr('Yer ya da adres.') },
      async (a) => {
        const q = text(a.query).slice(0, 200)
        if (!q) return refuse('Yer verilmedi.')
        emitBlade(mapBlade(q, `https://maps.google.com/maps?q=${encodeURIComponent(q)}&output=embed`))
        return ok(`Haritada gösteriyorum: ${q}.`)
      },
    ),
    tool(
      'get_directions',
      'Haritada yol tarifi gösterir.',
      { destination: looseStr('Varış noktası.'), origin: looseStr('Başlangıç, boşsa haritanın varsayılanı.') },
      async (a) => {
        const dest = text(a.destination).slice(0, 200)
        const origin = text(a.origin).slice(0, 200)
        if (!dest) return refuse('Varış noktası verilmedi.')
        const url =
          'https://maps.google.com/maps?' +
          (origin ? `saddr=${encodeURIComponent(origin)}&` : '') +
          `daddr=${encodeURIComponent(dest)}&output=embed`
        emitBlade(mapBlade(`Yol tarifi: ${dest}`, url))
        return ok(`${dest} için yol tarifini gösteriyorum.`)
      },
    ),
  )

  // ---- screen
  tools.push(
    tool(
      'analyze_screen',
      'Ana ekranın görüntüsünü alır ve sana gösterir. Kullanıcı ekranında ne olduğunu sorduğunda kullan.',
      {},
      async () => {
        const script = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class JdDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][JdDpi]::SetProcessDPIAware()
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
$g.Dispose()
$max=1568
if($bmp.Width -gt $max){
  $h=[int]($bmp.Height*$max/$bmp.Width)
  $s=New-Object System.Drawing.Bitmap $max,$h
  $g2=[System.Drawing.Graphics]::FromImage($s)
  $g2.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($bmp,0,0,$max,$h)
  $g2.Dispose(); $bmp.Dispose(); $bmp=$s
}
$ms=New-Object System.IO.MemoryStream
$bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png)
[Convert]::ToBase64String($ms.ToArray())`
        const r = await ps(script, {}, 25000)
        const data = r.stdout.trim()
        if (!r.ok || !data) return refuse('Ekran görüntüsü alınamadı.')
        return { content: [{ type: 'image', data, mimeType: 'image/png' }] }
      },
    ),
  )

  if (actions) {
    tools.push(
      tool(
        'open_app',
        'Bir uygulamayı açar (Başlat menüsü kısayollarından ya da basit program adından).',
        { name: looseStr('Uygulama adı, örn. Spotify, Notepad.') },
        async (a) => {
          const name = text(a.name)
          if (!name) return refuse('Uygulama adı verilmedi.')
          const lnk = await startMenuLink(name)
          if (lnk) {
            const r = await startProcess(lnk)
            return r.ok ? ok(`${name} açıldı.`) : refuse(`${name} açılamadı.`)
          }
          if (!openAppNameOk(name)) return refuse('Başlat menüsünde bulamadım, adı da güvenli değil.')
          const r = await startProcess(name)
          return r.ok ? ok(`${name} açıldı.`) : refuse(`${name} adlı bir uygulama bulamadım.`)
        },
      ),
      tool(
        'close_app',
        'Çalışan bir uygulamayı süreç adıyla kapatır. Sistem süreçleri korunur.',
        { name: looseStr('Süreç adı, örn. spotify.'), force: looseBool('Zorla kapat.') },
        async (a) => {
          const name = text(a.name).replace(/\.exe$/i, '')
          const why = closeRefusal(name)
          if (why) return refuse(`Kapatılmadı: ${why}.`)
          const script = bool(a.force)
            ? 'Stop-Process -Name $env:JD_NAME -Force'
            : '$p=@(Get-Process -Name $env:JD_NAME); foreach($x in $p){[void]$x.CloseMainWindow()}'
          const r = await ps(script, { JD_NAME: name }, 15000)
          return r.ok ? ok(`${name} kapatma isteği gönderildi.`) : refuse(`${name} çalışmıyor ya da kapatılamadı.`)
        },
      ),
      tool(
        'media_control',
        'Medya ve ses tuşları: play_pause, next, prev, volume_up, volume_down, mute, volume_set (level 0-100).',
        {
          action: z
            .enum(['play_pause', 'next', 'prev', 'volume_up', 'volume_down', 'mute', 'volume_set'])
            .catch('play_pause')
            .describe('Hangi tuş.'),
          level: looseNum('volume_set için 0-100.'),
        },
        async (a) => {
          const seq = mediaSequence(a.action ?? 'play_pause', a.level)
          if (!seq) return refuse('Geçersiz medya komutu ya da seviye.')
          const script = `
Add-Type -Namespace JdW -Name Key -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte b, byte s, int f, int e);'
foreach($p in $env:JD_SEQ.Split(',')){
  $vk,$n=$p.Split(':')
  for($i=0;$i -lt [int]$n;$i++){
    [JdW.Key]::keybd_event([byte][int]$vk,0,1,0)
    [JdW.Key]::keybd_event([byte][int]$vk,0,3,0)
    Start-Sleep -Milliseconds 12
  }
}`
          const r = await ps(script, { JD_SEQ: seq.map(([v, n]) => `${v}:${n}`).join(',') }, 15000)
          return r.ok ? ok('Tamam.') : refuse('Medya tuşu gönderilemedi.')
        },
      ),
      tool(
        'play_media',
        'YouTube ya da Spotify üzerinde arama açar.',
        {
          query: looseStr('Aranacak şarkı, sanatçı ya da video.'),
          provider: z.enum(['youtube', 'spotify']).catch('youtube').describe('youtube | spotify'),
        },
        async (a) => {
          const q = text(a.query).slice(0, 200)
          if (!q) return refuse('Arama metni boş.')
          const spotify = a.provider === 'spotify'
          const target = spotify
            ? `spotify:search:${encodeURIComponent(q)}`
            : `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
          const r = await startProcess(target)
          return r.ok
            ? ok(`${spotify ? 'Spotify' : 'YouTube'} üzerinde aranıyor: ${q}. Otomatik oynatmayı doğrulayamadım.`)
            : refuse(spotify ? 'Spotify açılamadı, kurulu olmayabilir.' : 'Tarayıcı açılamadı.')
        },
      ),
      tool(
        'open_url',
        'Bir http/https adresini varsayılan tarayıcıda açar.',
        { url: looseStr('Tam adres.') },
        async (a) => {
          let url
          try {
            url = vetTarget(text(a.url))
          } catch (e) {
            return refuse(`Açılmadı: ${e?.message ?? 'geçersiz adres'}.`)
          }
          const r = await startProcess(url.href)
          return r.ok ? ok(`Açtım: ${url.href}`) : refuse('Tarayıcı açılamadı.')
        },
      ),
      tool(
        'create_file',
        'Belgelerim/Necmi klasöründe yeni dosya oluşturur. Var olan dosyanın üzerine asla yazmaz.',
        {
          name: looseStr('Dosya adı.'),
          content: looseStr('İçerik.'),
          format: z.enum(['txt', 'md', 'csv', 'html', 'json']).catch('txt').describe('txt | md | csv | html | json'),
        },
        async (a) => {
          const content = String(a.content ?? '')
          if (!content) return refuse('Oluşturulmadı: içerik boş.')
          if (content.length > 1_000_000) return refuse('Oluşturulmadı: içerik çok büyük.')
          const dir = join(homedir(), 'Documents', 'Necmi')
          try {
            await mkdir(dir, { recursive: true })
            let file = uniqueName(sanitizeFilename(a.name, a.format ?? 'txt'), (n) => existsSync(join(dir, n)))
            for (let i = 0; i < 5; i++) {
              try {
                await writeFile(join(dir, file), content, { encoding: 'utf8', flag: 'wx' })
                return ok(`Dosyayı oluşturdum: ${join(dir, file)}`)
              } catch (e) {
                if (e?.code !== 'EEXIST') throw e
                file = uniqueName(file, (n) => existsSync(join(dir, n)))
              }
            }
            return refuse('Benzersiz bir ad bulamadım.')
          } catch {
            return refuse('Dosya yazılamadı.')
          }
        },
      ),
      tool(
        'send_whatsapp_message',
        'WhatsApp mesajı hazırlar. Alıcı rehberde yoksa phone_number ver, numara kaydedilir. send_now ile Enter da basılır ama gönderimi doğrulayamaz.',
        {
          recipient_name: looseStr('Alıcı adı.'),
          message: looseStr('Mesaj.'),
          phone_number: looseStr('İsteğe bağlı numara, ülke koduyla.'),
          send_now: looseBool('Mesajı otomatik göndermeyi dene.'),
        },
        async (a) => {
          const name = text(a.recipient_name).slice(0, 80)
          const message = text(a.message).slice(0, 2000)
          if (!name || !message) return refuse('Alıcı adı ve mesaj gerekli.')
          const contactsRaw = readJson('contacts.json', {})
          const contacts = contactsRaw && typeof contactsRaw === 'object' && !Array.isArray(contactsRaw) ? contactsRaw : {}
          let digits = a.phone_number ? phoneDigits(a.phone_number) : null
          if (a.phone_number && !digits) return refuse('Numara geçersiz görünüyor.')
          if (digits) {
            contacts[norm(name)] = digits
            writeJson('contacts.json', contacts)
          } else {
            const hit = contacts[norm(name)] ?? Object.entries(contacts).find(([k]) => k.includes(norm(name)))?.[1]
            digits = phoneDigits(hit)
          }
          if (!digits) return refuse(`${name} için kayıtlı numara yok. phone_number ile numarayı ver.`)

          const enc = encodeURIComponent(message)
          let r = await startProcess(`whatsapp://send?phone=${digits}&text=${enc}`)
          if (!r.ok) r = await startProcess(`https://wa.me/${digits}?text=${enc}`)
          if (!r.ok) return refuse('WhatsApp açılamadı.')

          if (!bool(a.send_now)) {
            return ok(`${name} için WhatsApp sohbeti mesaj hazır şekilde açıldı. Göndermek için kullanıcının Enter'a basması gerekir.`)
          }
          await new Promise((res) => setTimeout(res, 6000))
          const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace JdW -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);'
$p=Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match 'WhatsApp' } | Select-Object -First 1
if(-not $p){ 'NOWINDOW'; exit 0 }
[void][JdW.Win]::ShowWindow($p.MainWindowHandle,9)
[void][JdW.Win]::SetForegroundWindow($p.MainWindowHandle)
Start-Sleep -Milliseconds 700
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
'KEY'`
          const k = await ps(script, {}, 20000)
          if (k.ok && k.stdout.includes('KEY')) {
            return ok(`${name} için Enter tuşunu gönderdim ama mesajın gönderildiğini doğrulayamadım.`)
          }
          return ok(`${name} için sohbet açıldı ama WhatsApp penceresini bulamadım, Enter basılmadı; gönderildiğini doğrulayamadım.`)
        },
      ),
    )
  }

  return createSdkMcpServer({
    name: 'jarvis_desk',
    version: '1.0.0',
    instructions:
      'Necmi\'s desk: kalıcı hafıza, notlar, hatırlatıcılar, takvim, zamanlayıcılar, hava durumu, ' +
      'dosya arama, harita ve ekran görüntüsü' +
      (actions ? ', ayrıca uygulama/medya/WhatsApp kontrolü' : '') +
      '. Sonuçları kısa ve sade Türkçe ile aktar.',
    alwaysLoad: true,
    tools,
  })
}
