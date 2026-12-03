/**
 * Phone-size screenshots of a demo, for the approval screen.
 *
 * A builder's preview cannot be opened on its own: its address carries a key
 * (AI Studio's *.run.app link), and that is refused everywhere. So the preview
 * is shown at phone width inside the builder's own page, in our own tab: a
 * fixed script restyles the preview frame to 390 px and hides the rest of the
 * page (every style it touches is put back afterwards). It changes how our tab looks and nothing else: no click, no typing, no
 * change to the project. Phase A found no phone or device view in any of the
 * three builders, so all three use this. Our own builder's demos are shown the
 * same way, in a frame on the bridge's own page.
 *
 * Every saved picture gets a "CONTOH / DEMO" (or "DEMO") label drawn into its
 * pixels here, in code, so a screenshot can never be passed off as a live site.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { slugify } from './builder.mjs'

export const PHONE_WIDTH = 390
export const PHONE_HEIGHT = 844

/** The three pictures: top of the home page, the menu or products, the contact or map. */
export const SHOTS = Object.freeze([
  { n: 1, what: 'top of the home page' },
  { n: 2, what: 'menu or products' },
  { n: 3, what: 'contact or map' },
])

/**
 * The fixed script that shows the preview at phone width, in our tab only.
 * Returns the area to capture, as "JARVIS<<{x,y,w,h}>>JARVIS".
 */
export function phoneViewScript() {
  return `await (async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const frames = [...document.querySelectorAll('iframe')]
    .map((f) => [f, f.getBoundingClientRect()])
    .filter(([f, r]) => f.dataset.jarvisPhone === '1' || (r.width > 150 && r.height > 150))
    .sort((a, b) => (b[0].dataset.jarvisPhone === '1') - (a[0].dataset.jarvisPhone === '1') || b[1].width * b[1].height - a[1].width * a[1].height)
  if (!frames.length) return 'JARVIS<<!There is no preview on this page yet.>>JARVIS'
  const f = frames[0][0]
  if (f.dataset.jarvisPhone !== '1') {
    // Every style touched is kept, to be put back by the undo script. The
    // frame's ancestors lose their transforms (a transformed ancestor would
    // hold a fixed frame inside it), and the rest of the page is hidden.
    const saved = [[f, f.getAttribute('style')], [document.body, document.body.getAttribute('style')]]
    for (let e = f.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      saved.push([e, e.getAttribute('style')])
      for (const p of ['transform', 'filter', 'backdrop-filter', 'perspective', 'contain', 'clip-path', 'will-change']) e.style.setProperty(p, p === 'will-change' ? 'auto' : 'none', 'important')
    }
    window.__jarvisPhone = saved
    f.dataset.jarvisPhone = '1'
    document.body.style.setProperty('visibility', 'hidden', 'important')
  }
  const h = Math.min(${PHONE_HEIGHT}, innerHeight)
  f.style.cssText = 'position:fixed !important;top:0 !important;left:0 !important;width:${PHONE_WIDTH}px !important;height:' + h + 'px !important;max-width:none !important;max-height:none !important;transform:none !important;border:0 !important;margin:0 !important;background:#fff;visibility:visible !important;z-index:2147483647 !important'
  await wait(1500)
  const r = f.getBoundingClientRect()
  if (r.width < 300 || r.height < 300) return 'JARVIS<<!The preview could not be shown at phone width on this page.>>JARVIS'
  return 'JARVIS<<' + JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }) + '>>JARVIS'
})()`
}

/** Puts the builder page back as it was (our tab only). */
export const PHONE_UNDO_SCRIPT = `await (async () => {
  for (const [e, style] of window.__jarvisPhone || []) {
    if (style === null) e.removeAttribute('style')
    else e.setAttribute('style', style)
  }
  window.__jarvisPhone = null
  const f = document.querySelector('iframe[data-jarvis-phone="1"]')
  if (f) delete f.dataset.jarvisPhone
  return 'JARVIS<<{}>>JARVIS'
})()`

/** The JSON between the markers of a script's reply, { problem } for "!why", or null. */
export function scriptReply(text) {
  const m = String(text ?? '').match(/JARVIS<<([\s\S]*?)>>JARVIS/)
  if (!m) return null
  if (m[1].startsWith('!')) return { problem: m[1].slice(1) }
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

// ---- PNG, read and written with zlib only --------------------------------------

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * The PNG in a browser reply (the extension's region capture), or null. The
 * image block comes as { data, mimeType } or { source: { data, media_type } };
 * only bytes that really are a PNG are taken.
 */
export function pngFromReply(reply) {
  for (const b of reply?.result?.content ?? reply?.content ?? []) {
    if (b?.type !== 'image') continue
    const data = b.data ?? b.source?.data
    if (typeof data !== 'string') continue
    const buf = Buffer.from(data, 'base64')
    if (buf.subarray(0, 8).equals(SIGNATURE)) return buf
  }
  return null
}

/** { width, height, rgba } from an 8-bit, non-interlaced RGB or RGBA PNG. */
export function decodePng(buf) {
  const b = Buffer.from(buf)
  if (!b.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  let pos = 8
  let width = 0
  let height = 0
  let channels = 0
  const idat = []
  while (pos < b.length) {
    const len = b.readUInt32BE(pos)
    const type = b.toString('latin1', pos + 4, pos + 8)
    const data = b.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      const depth = data[8]
      const color = data[9]
      if (depth !== 8 || data[12] !== 0 || (color !== 2 && color !== 6)) throw new Error('only 8-bit RGB or RGBA PNGs without interlacing are read')
      channels = color === 6 ? 4 : 3
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0
      const up = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      let add = 0
      if (filter === 1) add = a
      else if (filter === 2) add = up
      else if (filter === 3) add = (a + up) >> 1
      else if (filter === 4) {
        const p = a + up - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - c)
        add = pa <= pb && pa <= pc ? a : pb <= pc ? up : c
      }
      line[i] = (line[i] + add) & 0xff
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      out[o] = line[x * channels]
      out[o + 1] = line[x * channels + 1]
      out[o + 2] = line[x * channels + 2]
      out[o + 3] = channels === 4 ? line[x * channels + 3] : 255
    }
    prev = line
  }
  return { width, height, rgba: out }
}

const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([len, body, crc])
}

/** An RGBA PNG. */
export function encodePng({ width, height, rgba }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ---- The label ---------------------------------------------------------------------

// 5×7 capitals, enough for the labels below.
const FONT = {
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}

/** The label for a lead's language: Indonesian "CONTOH / DEMO", otherwise "DEMO". */
export const labelFor = (language) => (String(language ?? '').toLowerCase() === 'id' ? 'CONTOH / DEMO' : 'DEMO')

/**
 * The same picture with the label drawn in its top-right corner: white
 * capitals on a dark box. Returns a PNG.
 */
export function labelPng(png, text) {
  const img = decodePng(png)
  const { width, height, rgba } = img
  const chars = [...String(text).toUpperCase()].filter((c) => FONT[c])
  const scale = Math.max(2, Math.round(width / 160))
  const pad = 2 * scale
  const boxW = chars.length * 6 * scale - scale + 2 * pad
  const boxH = 7 * scale + 2 * pad
  const left = Math.max(0, width - boxW - pad)
  const top = Math.min(pad, Math.max(0, height - boxH))
  const put = (x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const o = (y * width + x) * 4
    rgba[o] = Math.round(rgba[o] * (1 - a) + r * a)
    rgba[o + 1] = Math.round(rgba[o + 1] * (1 - a) + g * a)
    rgba[o + 2] = Math.round(rgba[o + 2] * (1 - a) + b * a)
    rgba[o + 3] = 255
  }
  for (let y = 0; y < boxH; y++) for (let x = 0; x < boxW; x++) put(left + x, top + y, 17, 17, 17, 0.82)
  chars.forEach((c, i) => {
    FONT[c].forEach((row, ry) => {
      for (let rx = 0; rx < 5; rx++) {
        if (row[rx] !== '1') continue
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) put(left + pad + (i * 6 + rx) * scale + dx, top + pad + ry * scale + dy, 255, 255, 255, 1)
        }
      }
    })
  })
  return encodePng(img)
}

// ---- Saving --------------------------------------------------------------------------

/** demos/<slug>-<id>, the same folder our own builder uses for the lead. */
export function leadFolderName(lead) {
  const slug = slugify(lead.name, lead.id)
  return slug === `lead-${lead.id}` ? slug : `${slug}-${lead.id}`
}

/**
 * Labels and saves the pictures as demos/<lead-folder>/screens/1.png, 2.png,
 * 3.png and records them on the demo row. `pngs` is a list of PNG buffers in
 * SHOTS order. Returns the saved paths, relative to the project.
 */
export function saveScreens(db, projectDir, lead, demoId, pngs) {
  const folder = join('demos', leadFolderName(lead), 'screens')
  mkdirSync(join(projectDir, folder), { recursive: true })
  const label = labelFor(lead.language)
  const saved = pngs.map((png, i) => {
    const rel = `${folder.replace(/\\/g, '/')}/${i + 1}.png`
    writeFileSync(join(projectDir, rel), labelPng(png, label))
    return rel
  })
  db.prepare('UPDATE demos SET screens = ? WHERE id = ?').run(JSON.stringify(saved), demoId)
  return saved
}
