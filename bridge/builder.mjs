import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stamp } from './clock.mjs'

/**
 * Demo websites, generated from a lead's saved details (SRS 4.3).
 *
 * Static only (BLD-10): plain HTML and CSS, no database, no backend, no build
 * step, so a demo opens from disk and hosts anywhere for free.
 *
 * Honest by construction (BLD-8, SRS 1.4): every fact on the page comes from
 * the lead record. Where a business has no saved menu or product list, the
 * page says the full list is coming and points to WhatsApp, instead of
 * inventing dishes or prices. No testimonials, no stock "happy customers", no
 * made-up history. Every page also carries a banner saying it is a demo
 * prepared for the business, so nobody mistakes it for an official site
 * before the owner of the business agrees.
 */

// ---------------------------------------------------------------------------
// Kinds of business and their look
// ---------------------------------------------------------------------------

const KINDS = {
  food: {
    match: /caf[eé]|coffee|kopi|warung|resto|restaurant|rumah makan|makan|bakery|roti|kue|food|bakso|sate|mie|noodle|kitchen|dapur|juice|jus|tea|teh|مطعم|مقهى|كافيه|مخبز|حلويات/i,
    colors: { brand: '#b4532a', brandDark: '#7c3417', tint: '#fbf1ea', accent: '#e8a33d' },
    listPage: 'menu',
  },
  retail: {
    match: /toko|shop|store|boutique|butik|market|mart|grosir|fashion|clothing|pakaian|batik|florist|bunga|furniture|mebel|electronic|elektronik|book|buku|متجر|محل|بوتيك|سوق/i,
    colors: { brand: '#0f6b66', brandDark: '#0a4744', tint: '#eaf5f4', accent: '#f0b429' },
    listPage: 'products',
  },
  services: {
    match: /./,
    colors: { brand: '#3b4cc0', brandDark: '#26318a', tint: '#eef0fb', accent: '#f59f0b' },
    listPage: 'services',
  },
}

export function kindOf(category = '', name = '') {
  const text = `${category} ${name}`
  for (const [kind, spec] of Object.entries(KINDS)) if (spec.match.test(text)) return kind
  return 'services'
}

// ---------------------------------------------------------------------------
// Words, in the client's language
// ---------------------------------------------------------------------------

const WORDS = {
  id: {
    dir: 'ltr',
    home: 'Beranda',
    menu: 'Menu',
    products: 'Produk',
    services: 'Layanan',
    about: 'Tentang',
    contact: 'Kontak',
    order: { food: 'Pesan lewat WhatsApp', retail: 'Tanya stok lewat WhatsApp', services: 'Hubungi lewat WhatsApp' },
    call: 'Telepon',
    directions: 'Lihat lokasi',
    rating: (r, n) => (n ? `${r} ★ dari ${n} ulasan Google` : `${r} ★ di Google`),
    hours: 'Jam buka',
    address: 'Alamat',
    phone: 'Telepon',
    listTitle: { menu: 'Menu kami', products: 'Produk kami', services: 'Layanan kami' },
    listSoon: {
      menu: 'Daftar menu lengkap segera hadir di sini. Tanyakan menu hari ini lewat WhatsApp.',
      products: 'Katalog produk lengkap segera hadir di sini. Tanyakan stok dan harga lewat WhatsApp.',
      services: 'Daftar layanan lengkap segera hadir di sini. Ceritakan kebutuhan Anda lewat WhatsApp.',
    },
    aboutTitle: (name) => `Tentang ${name}`,
    aboutLine: (name, category, city) =>
      [name, category ? `— ${category}` : '', city ? `di ${city}` : ''].filter(Boolean).join(' ') + '.',
    visit: 'Kunjungi kami',
    contactTitle: 'Hubungi kami',
    contactLine: 'Cara tercepat menghubungi kami adalah lewat WhatsApp.',
    demo: (name) => `Ini adalah contoh website yang disiapkan untuk ${name}. Belum website resmi.`,
    made: 'Contoh website',
  },
  ar: {
    dir: 'rtl',
    home: 'الرئيسية',
    menu: 'القائمة',
    products: 'المنتجات',
    services: 'الخدمات',
    about: 'من نحن',
    contact: 'تواصل معنا',
    order: { food: 'اطلب عبر واتساب', retail: 'اسأل عن المنتجات عبر واتساب', services: 'تواصل عبر واتساب' },
    call: 'اتصل بنا',
    directions: 'عرض الموقع',
    rating: (r, n) => (n ? `${r} ★ من ${n} تقييم على جوجل` : `${r} ★ على جوجل`),
    hours: 'ساعات العمل',
    address: 'العنوان',
    phone: 'الهاتف',
    listTitle: { menu: 'قائمتنا', products: 'منتجاتنا', services: 'خدماتنا' },
    listSoon: {
      menu: 'القائمة الكاملة ستكون هنا قريبًا. اسألنا عن قائمة اليوم عبر واتساب.',
      products: 'كتالوج المنتجات الكامل سيكون هنا قريبًا. اسألنا عن المتوفر والأسعار عبر واتساب.',
      services: 'قائمة الخدمات الكاملة ستكون هنا قريبًا. أخبرنا بما تحتاجه عبر واتساب.',
    },
    aboutTitle: (name) => `عن ${name}`,
    aboutLine: (name, category, city) =>
      [name, category ? `— ${category}` : '', city ? `في ${city}` : ''].filter(Boolean).join(' ') + '.',
    visit: 'زورونا',
    contactTitle: 'تواصل معنا',
    contactLine: 'أسرع طريقة للتواصل معنا هي واتساب.',
    demo: (name) => `هذا موقع تجريبي تم إعداده لـ ${name}، وليس الموقع الرسمي بعد.`,
    made: 'موقع تجريبي',
  },
  en: {
    dir: 'ltr',
    home: 'Home',
    menu: 'Menu',
    products: 'Products',
    services: 'Services',
    about: 'About',
    contact: 'Contact',
    order: { food: 'Order on WhatsApp', retail: 'Ask on WhatsApp', services: 'Message us on WhatsApp' },
    call: 'Call',
    directions: 'Get directions',
    rating: (r, n) => (n ? `${r} ★ from ${n} Google reviews` : `${r} ★ on Google`),
    hours: 'Opening hours',
    address: 'Address',
    phone: 'Phone',
    listTitle: { menu: 'Our menu', products: 'Our products', services: 'Our services' },
    listSoon: {
      menu: "The full menu is coming here soon. Ask for today's menu on WhatsApp.",
      products: 'The full catalogue is coming here soon. Ask about stock and prices on WhatsApp.',
      services: 'The full list of services is coming here soon. Tell us what you need on WhatsApp.',
    },
    aboutTitle: (name) => `About ${name}`,
    aboutLine: (name, category, city) =>
      [name, category ? `— ${category}` : '', city ? `in ${city}` : ''].filter(Boolean).join(' ') + '.',
    visit: 'Visit us',
    contactTitle: 'Contact us',
    contactLine: 'The quickest way to reach us is WhatsApp.',
    demo: (name) => `This is a demo website prepared for ${name}. It is not the official website yet.`,
    made: 'Demo website',
  },
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every value from a lead is untrusted text from a web page: escape it all. */
export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Digits for wa.me: Indonesian 08… becomes 628…; null when there is no number. */
export function whatsappNumber(phone) {
  let digits = String(phone ?? '').replace(/\D/g, '')
  if (!digits) return null
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`
  return digits.length >= 8 ? digits : null
}

/** A folder and URL-friendly name: warung-sari-rasa; falls back for non-Latin names. */
export function slugify(name, id) {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return slug.length >= 3 ? slug : `lead-${id ?? 'demo'}`
}

const initials = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase()

// ---------------------------------------------------------------------------
// Page parts
// ---------------------------------------------------------------------------

function css(colors, dir) {
  const start = dir === 'rtl' ? 'right' : 'left'
  return `:root{--brand:${colors.brand};--brand-dark:${colors.brandDark};--tint:${colors.tint};--accent:${colors.accent};--ink:#1d1d1f;--muted:#5f6368;--line:#e6e6e6;--bg:#ffffff}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;font-family:${dir === 'rtl' ? "'Cairo'," : ''}'Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);background:var(--bg);line-height:1.6;font-size:16px}
a{color:var(--brand)}img{max-width:100%}
.demo{background:#1d1d1f;color:#fff;text-align:center;font-size:13px;padding:8px 16px}
header{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.96);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.bar{max-width:1080px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:18px;color:var(--ink);text-decoration:none}
.mark{width:40px;height:40px;border-radius:12px;background:var(--brand);color:#fff;display:grid;place-items:center;font-weight:800}
nav{display:flex;gap:4px;flex-wrap:wrap;margin-${start === 'left' ? 'left' : 'right'}:auto}
nav a{padding:8px 12px;border-radius:999px;text-decoration:none;color:var(--muted);font-weight:600;font-size:15px}
nav a[aria-current]{background:var(--tint);color:var(--brand-dark)}
.hero{background:linear-gradient(160deg,var(--tint),#fff 70%);padding:64px 16px 56px}
.wrap{max-width:1080px;margin:0 auto;padding:0 16px}
.hero .wrap{padding:0}
h1{font-size:clamp(32px,6vw,54px);line-height:1.1;margin:0 0 12px;letter-spacing:-.02em}
h2{font-size:clamp(24px,4vw,34px);margin:0 0 12px;letter-spacing:-.01em}
.lead{font-size:18px;color:var(--muted);max-width:620px;margin:0 0 24px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 28px}
.chip{background:#fff;border:1px solid var(--line);border-radius:999px;padding:6px 14px;font-size:14px;font-weight:600}
.chip.star{border-color:var(--accent)}
.actions{display:flex;gap:12px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;gap:8px;padding:14px 22px;border-radius:14px;font-weight:700;text-decoration:none;font-size:16px;border:2px solid transparent}
.btn.wa{background:#1f9d55;color:#fff}.btn.wa:hover{background:#17803f}
.btn.ghost{border-color:var(--brand);color:var(--brand);background:#fff}
section{padding:56px 0}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
.card{border:1px solid var(--line);border-radius:18px;padding:22px;background:#fff}
.card h3{margin:0 0 6px;font-size:15px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.card p{margin:0;font-size:17px;font-weight:600;white-space:pre-line}
.soon{background:var(--tint);border-radius:18px;padding:28px;font-size:17px}
.map{width:100%;height:340px;border:0;border-radius:18px;background:var(--tint)}
footer{border-top:1px solid var(--line);padding:28px 16px;color:var(--muted);font-size:14px;text-align:center}
.float{position:fixed;bottom:18px;${start === 'left' ? 'right' : 'left'}:18px;background:#1f9d55;color:#fff;border-radius:999px;padding:14px 18px;font-weight:700;text-decoration:none;box-shadow:0 8px 24px rgba(0,0,0,.18);z-index:9}
@media (max-width:600px){.bar{gap:8px}nav{margin:0;width:100%;overflow-x:auto;flex-wrap:nowrap}.hero{padding:40px 16px}section{padding:36px 0}.btn{width:100%;justify-content:center}}`
}

const FONTS =
  '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">'

// ---------------------------------------------------------------------------
// The demo
// ---------------------------------------------------------------------------

/**
 * Builds the demo's pages in memory. Pure: no disk, so it can be tested and
 * previewed. Returns { slug, kind, language, files: { 'index.html': '…', … } }.
 */
export function renderDemo(lead) {
  const name = String(lead?.name ?? '').trim()
  if (!name) throw new Error('a demo needs the business name')
  const language = WORDS[lead.language] ? lead.language : 'en'
  const t = WORDS[language]
  const kind = kindOf(lead.category, name)
  const { colors, listPage } = KINDS[kind]
  const slug = slugify(name, lead.id)
  const wa = whatsappNumber(lead.phone)
  const waLink = wa ? `https://wa.me/${wa}` : null
  const mapsQuery = encodeURIComponent([name, lead.address, lead.city].filter(Boolean).join(', '))
  const directions = lead.maps_url || `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`
  const rating = Number(lead.rating) > 0 ? t.rating(Number(lead.rating).toFixed(1), Number(lead.review_count) || 0) : null

  const pages = [
    ['index.html', t.home],
    [`${listPage}.html`, t[listPage]],
    ['about.html', t.about],
    ['contact.html', t.contact],
  ]

  const orderButton = waLink
    ? `<a class="btn wa" href="${esc(waLink)}" target="_blank" rel="noopener">${esc(t.order[kind])}</a>`
    : ''
  const callButton = lead.phone ? `<a class="btn ghost" href="tel:${esc(String(lead.phone).replace(/[^\d+]/g, ''))}">${esc(t.call)}</a>` : ''
  const directionsButton = `<a class="btn ghost" href="${esc(directions)}" target="_blank" rel="noopener">${esc(t.directions)}</a>`

  const infoCards = [
    lead.hours ? `<div class="card"><h3>${esc(t.hours)}</h3><p>${esc(lead.hours)}</p></div>` : '',
    lead.address ? `<div class="card"><h3>${esc(t.address)}</h3><p>${esc(lead.address)}</p></div>` : '',
    lead.phone ? `<div class="card"><h3>${esc(t.phone)}</h3><p dir="ltr">${esc(lead.phone)}</p></div>` : '',
  ].join('')

  const shell = (file, title, body) => `<!doctype html>
<html lang="${language}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(name)}</title>
<meta name="description" content="${esc(t.aboutLine(name, lead.category, lead.city))}">
<meta name="robots" content="noindex">
${FONTS}
<style>${css(colors, t.dir)}</style>
</head>
<body>
<div class="demo" role="note">${esc(t.demo(name))}</div>
<header><div class="bar">
<a class="logo" href="index.html"><span class="mark" aria-hidden="true">${esc(initials(name))}</span>${esc(name)}</a>
<nav aria-label="${esc(name)}">${pages
    .map(([f, label]) => `<a href="${f}"${f === file ? ' aria-current="page"' : ''}>${esc(label)}</a>`)
    .join('')}</nav>
</div></header>
<main>
${body}
</main>
<footer>© ${new Date().getFullYear()} ${esc(name)} · ${esc(t.made)}</footer>
${waLink ? `<a class="float" href="${esc(waLink)}" target="_blank" rel="noopener" aria-label="WhatsApp">WhatsApp</a>` : ''}
</body>
</html>
`

  // Under the name: what it is and where, without repeating the name.
  const heroLine = t.aboutLine('', lead.category, lead.city).replace(/^[\s—]+/, '').replace(/^\.$/, '')

  const files = {}

  files['index.html'] = shell(
    'index.html',
    t.home,
    `<div class="hero"><div class="wrap">
<h1>${esc(name)}</h1>
${heroLine ? `<p class="lead">${esc(heroLine)}</p>` : ''}
<div class="chips">${rating ? `<span class="chip star">${esc(rating)}</span>` : ''}${
      lead.city ? `<span class="chip">${esc(lead.city)}</span>` : ''
    }${lead.category ? `<span class="chip">${esc(lead.category)}</span>` : ''}</div>
<div class="actions">${orderButton}${directionsButton}</div>
</div></div>
${infoCards ? `<section><div class="wrap"><div class="grid">${infoCards}</div></div></section>` : ''}`,
  )

  files[`${listPage}.html`] = shell(
    `${listPage}.html`,
    t[listPage],
    `<section><div class="wrap">
<h2>${esc(t.listTitle[listPage])}</h2>
<div class="soon"><p>${esc(t.listSoon[listPage])}</p><div class="actions">${orderButton}</div></div>
</div></section>`,
  )

  files['about.html'] = shell(
    'about.html',
    t.about,
    `<section><div class="wrap">
<h2>${esc(t.aboutTitle(name))}</h2>
<p class="lead">${esc(t.aboutLine(name, lead.category, lead.city))}</p>
${rating ? `<div class="chips"><span class="chip star">${esc(rating)}</span></div>` : ''}
${infoCards ? `<div class="grid">${infoCards}</div>` : ''}
</div></section>`,
  )

  files['contact.html'] = shell(
    'contact.html',
    t.contact,
    `<section><div class="wrap">
<h2>${esc(t.contactTitle)}</h2>
${waLink ? `<p class="lead">${esc(t.contactLine)}</p>` : ''}
<div class="actions">${orderButton}${callButton}${directionsButton}</div>
</div></section>
<section><div class="wrap">
<h2>${esc(t.visit)}</h2>
${infoCards ? `<div class="grid" style="margin-bottom:16px">${infoCards}</div>` : ''}
<iframe class="map" title="${esc(t.directions)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"
 src="https://www.google.com/maps?q=${mapsQuery}&amp;output=embed"></iframe>
</div></section>`,
  )

  return { slug, kind, language, files }
}

/**
 * Writes a lead's demo to <projectDir>/demos/<slug>/ and records it: a row in
 * `demos` and the status `demo_built`. Not published anywhere; the owner
 * reviews it first (BLD-5).
 */
export function buildDemo(db, projectDir, leadId, now = new Date()) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { built: false, reason: 'no lead with that id' }
  if (lead.do_not_contact) return { built: false, reason: `${lead.name} is marked do not contact` }
  const demo = renderDemo(lead)
  // The id keeps two businesses with the same name (a chain, or the same
  // name in two cities) from sharing, and overwriting, one folder.
  const folderName = demo.slug === `lead-${lead.id}` ? demo.slug : `${demo.slug}-${lead.id}`
  const folder = join(projectDir, 'demos', folderName)
  mkdirSync(folder, { recursive: true })
  for (const [file, html] of Object.entries(demo.files)) writeFileSync(join(folder, file), html, 'utf8')
  const at = stamp(now)
  db.prepare('INSERT INTO demos (business_id, template, local_path, built_at) VALUES (?, ?, ?, ?)').run(
    lead.id,
    `${demo.kind}-${demo.language}`,
    folder,
    at,
  )
  // A rebuild for a lead already contacted (or further) keeps its status:
  // statuses never move backwards.
  const current =
    db
      .prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY changed_at DESC, id DESC LIMIT 1')
      .get(lead.id)?.status ?? 'new_lead'
  if (current === 'new_lead') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'demo_built', ?, ?)").run(
      lead.id,
      at,
      `demo at demos/${folderName}`,
    )
  }
  return { built: true, name: lead.name, folder, pages: Object.keys(demo.files), kind: demo.kind, language: demo.language }
}
