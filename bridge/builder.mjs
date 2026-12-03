import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stamp } from './clock.mjs'
import { leadDetails, whatsappProblem } from './leads.mjs'
import { downloadPhotos } from './photos.mjs'
import { isolate, localCategory, localCity, localFeature, localHours } from './localize.mjs'

/**
 * Demo websites, generated from a lead's saved details (SRS 4.3).
 *
 * Static only (BLD-10): HTML and CSS, no database, no backend, no script, so a
 * demo opens from disk and hosts anywhere for free.
 *
 * Honest by construction (BLD-8, SRS 1.4): every fact on the page comes from
 * the lead record, which came from the business's own Google Maps listing:
 * its photos (credited), the favourites its menu marks popular or reviewers
 * praise (never with prices), its amenities, true highlights from reviews,
 * its weekly hours. Nothing is invented: no dishes, prices, testimonials or
 * history. Every page carries a banner saying it is a demo prepared for the
 * business, so nobody mistakes it for an official site before they agree.
 *
 * Design: the place itself comes first. The business's own photo fills the
 * opening screen with its name set large over it, because recognising your own
 * café is what makes an owner stop scrolling. Colour comes from the kind of
 * business (food: pandan and palm sugar; shops: batik indigo and saffron;
 * services: slate teal), type is Plus Jakarta Sans (Cairo for Arabic).
 */

// ---------------------------------------------------------------------------
// Kinds of business and their look
// ---------------------------------------------------------------------------

const KINDS = {
  food: {
    match: /caf[eé]|coffee|kopi|warung|resto|restaurant|rumah makan|makan|bakery|roti|kue|food|bakso|sate|mie|noodle|kitchen|dapur|juice|jus|tea|teh|roaster|مطعم|مقهى|كافيه|مخبز|حلويات/i,
    colors: { brand: '#2F6B4F', deep: '#1E4434', warm: '#6B3E26', tint: '#EEF4F0', ink: '#1C1A17' },
    listPage: 'menu',
  },
  retail: {
    match: /toko|shop|store|boutique|butik|market|mart|grosir|fashion|clothing|pakaian|batik|florist|bunga|furniture|mebel|electronic|elektronik|book|buku|متجر|محل|بوتيك|سوق/i,
    colors: { brand: '#23395D', deep: '#17263F', warm: '#B8860B', tint: '#EDF0F6', ink: '#171A21' },
    listPage: 'products',
  },
  services: {
    match: /./,
    colors: { brand: '#1F5F6B', deep: '#143F47', warm: '#B4532A', tint: '#EAF2F3', ink: '#172025' },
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
    directions: 'Petunjuk arah',
    rating: (r, n) => (n ? `${r} dari ${n} ulasan Google` : `${r} di Google`),
    ratingLabel: 'Penilaian',
    hours: 'Jam buka',
    address: 'Alamat',
    phone: 'Telepon',
    why: 'Kenapa orang datang',
    favourites: { menu: 'Favorit pelanggan', products: 'Paling dicari', services: 'Yang sering dicari' },
    listSoon: {
      menu: 'Daftar menu lengkap dengan harga akan ada di sini. Untuk sekarang, tanyakan menu hari ini lewat WhatsApp.',
      products: 'Katalog lengkap dengan harga akan ada di sini. Untuk sekarang, tanyakan stok lewat WhatsApp.',
      services: 'Daftar layanan lengkap akan ada di sini. Untuk sekarang, ceritakan kebutuhan Anda lewat WhatsApp.',
    },
    gallery: 'Suasana',
    credit: 'Foto dari Google Maps',
    features: 'Fasilitas',
    visit: 'Datang ke sini',
    cta: (name) => `Ada pertanyaan untuk ${name}?`,
    ctaLine: 'Balasan tercepat lewat WhatsApp.',
    aboutLine: (category, city) => [category, city ? `di ${city}` : ''].filter(Boolean).join(' '),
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
    directions: 'الاتجاهات',
    rating: (r, n) => (n ? `${r} من ${n} تقييم على جوجل` : `${r} على جوجل`),
    ratingLabel: 'التقييم',
    hours: 'ساعات العمل',
    address: 'العنوان',
    phone: 'الهاتف',
    why: 'لماذا يأتي الناس',
    favourites: { menu: 'المفضلة لدى الزبائن', products: 'الأكثر طلبًا', services: 'الأكثر طلبًا' },
    listSoon: {
      menu: 'القائمة الكاملة بالأسعار ستكون هنا. حاليًا، اسألنا عن قائمة اليوم عبر واتساب.',
      products: 'الكتالوج الكامل بالأسعار سيكون هنا. حاليًا، اسألنا عن المتوفر عبر واتساب.',
      services: 'قائمة الخدمات الكاملة ستكون هنا. حاليًا، أخبرنا بما تحتاجه عبر واتساب.',
    },
    gallery: 'الأجواء',
    credit: 'الصور من خرائط جوجل',
    features: 'المرافق',
    visit: 'زورونا',
    cta: (name) => `لديك سؤال لـ ${name}؟`,
    ctaLine: 'أسرع رد عبر واتساب.',
    aboutLine: (category, city) => [category, city ? `في ${city}` : ''].filter(Boolean).join(' '),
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
    rating: (r, n) => (n ? `${r} from ${n} Google reviews` : `${r} on Google`),
    ratingLabel: 'Rating',
    hours: 'Opening hours',
    address: 'Address',
    phone: 'Phone',
    why: 'Why people come',
    favourites: { menu: 'Customer favourites', products: 'Most asked for', services: 'Most asked for' },
    listSoon: {
      menu: "The full menu with prices will be here. For now, ask for today's menu on WhatsApp.",
      products: 'The full catalogue with prices will be here. For now, ask about stock on WhatsApp.',
      services: 'The full list of services will be here. For now, tell us what you need on WhatsApp.',
    },
    gallery: 'The place',
    credit: 'Photos from Google Maps',
    features: 'Facilities',
    visit: 'Visit us',
    cta: (name) => `A question for ${name}?`,
    ctaLine: 'The quickest answer is on WhatsApp.',
    aboutLine: (category, city) => [category, city ? `in ${city}` : ''].filter(Boolean).join(' '),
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

/** Day names in English, Indonesian and Arabic: a real schedule names days. */
const DAY_NAME =
  /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\b(senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|setiap hari|daily|every day|24 hours|24 jam)\b|الاثنين|الإثنين|الثلاثاء|الأربعاء|الخميس|الجمعة|السبت|الأحد|يوميا|يومياً/i

/** Google's "right now" status, which is not a schedule and is wrong tomorrow. */
const STATUS_NOW = /\b(open now|closed now|opens|closes|closing soon|opening soon|buka sekarang|tutup sekarang|segera tutup|segera buka|buka ·|tutup ·)\b|^(open|closed|buka|tutup)\b/i

/**
 * The opening hours worth showing: a weekly schedule, or nothing. A status like
 * "Open, closes 12 AM" is left out rather than shown, because on a demo it
 * would be untrue most of the time (CLAUDE.md 1: never mislead).
 */
export function weeklyHours(hours) {
  const s = String(hours ?? '').trim()
  if (!s) return null
  if (STATUS_NOW.test(s) && !DAY_NAME.test(s)) return null
  return s
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

function css(c, dir) {
  const end = dir === 'rtl' ? 'left' : 'right'
  return `:root{--brand:${c.brand};--deep:${c.deep};--warm:${c.warm};--tint:${c.tint};--ink:${c.ink};--muted:#5b6159;--line:#e3e6e1;--paper:#ffffff}
*{box-sizing:border-box}html{scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
body{margin:0;font-family:${dir === 'rtl' ? "'Cairo'," : ''}'Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);background:var(--paper);line-height:1.6;font-size:17px}
img{max-width:100%;display:block}
a{color:var(--brand)}
a:focus-visible,.btn:focus-visible{outline:3px solid var(--warm);outline-offset:3px}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}
.demo{background:var(--ink);color:#fff;text-align:center;font-size:13px;padding:8px 16px}
header{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.95);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.bar{max-width:1120px;margin:0 auto;padding:10px 20px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:17px;color:var(--ink);text-decoration:none;letter-spacing:-.01em}
.mark{width:38px;height:38px;border-radius:50%;background:var(--brand);color:#fff;display:grid;place-items:center;font-weight:800;font-size:14px}
nav{display:flex;gap:2px;flex-wrap:wrap;margin-${dir === 'rtl' ? 'right' : 'left'}:auto}
nav a{padding:8px 12px;border-radius:8px;text-decoration:none;color:var(--muted);font-weight:600;font-size:15px}
nav a[aria-current]{color:var(--brand);box-shadow:inset 0 -2px 0 var(--brand);border-radius:0}
.hero{position:relative;min-height:min(78vh,720px);display:flex;align-items:flex-end;color:#fff;background:var(--deep)}
.hero img.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.05) 30%,rgba(0,0,0,.72))}
.hero .wrap{position:relative;z-index:1;width:100%;padding-top:96px;padding-bottom:56px}
.hero h1{font-size:clamp(44px,9vw,104px);line-height:.95;letter-spacing:-.035em;font-weight:800;margin:0 0 16px;max-width:12ch}
.hero p{font-size:clamp(17px,2.2vw,21px);margin:0 0 28px;opacity:.92;max-width:40ch}
.plain .hero{min-height:auto;background:var(--brand)}
.plain .hero::after{display:none}
.actions{display:flex;gap:12px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:14px 22px;border-radius:12px;font-weight:700;text-decoration:none;font-size:16px;border:2px solid transparent}
.btn.wa{background:#1f9d55;color:#fff}.btn.wa:hover{background:#17803f}
.btn.ghost{border-color:currentColor;color:inherit;background:transparent}
.facts{border-bottom:1px solid var(--line)}
.facts .wrap{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0}
.fact{padding:22px 0;border-${dir === 'rtl' ? 'left' : 'right'}:1px solid var(--line);padding-${end}:20px}
.fact:last-child{border:0}
.fact small{display:block;color:var(--muted);font-size:14px}
.fact strong{display:block;font-size:17px;font-weight:700;white-space:pre-line}
section.block{padding:72px 0}
h2{font-size:clamp(28px,4.4vw,44px);line-height:1.1;letter-spacing:-.02em;margin:0 0 24px;font-weight:800}
.why{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:48px;align-items:center}
.why ul{list-style:none;margin:0;padding:0}
.why li{font-size:clamp(20px,2.4vw,26px);line-height:1.3;font-weight:600;padding:18px 0;border-top:1px solid var(--line)}
.why li:first-child{border-top:0;padding-top:0}
.why img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:4px}
.fav{background:var(--tint)}
.fav ul{list-style:none;margin:0 0 28px;padding:0;display:flex;flex-wrap:wrap;gap:10px 14px}
.fav li{font-size:clamp(22px,3.2vw,34px);font-weight:700;letter-spacing:-.01em;color:var(--deep)}
.fav li:not(:last-child)::after{content:"/";margin-inline-start:14px;color:var(--warm);font-weight:400}
.fav p{max-width:60ch;color:var(--muted);margin:0 0 20px}
.gallery{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:200px;gap:8px}
.gallery img{width:100%;height:100%;object-fit:cover}
.gallery img:first-child{grid-column:span 2;grid-row:span 2}
.credit{font-size:13px;color:var(--muted);margin-top:10px}
.features{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:10px}
.features li{border:1.5px solid var(--brand);color:var(--deep);border-radius:999px;padding:8px 16px;font-weight:600;font-size:15px}
.visit{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:40px;align-items:start}
.visit dl{margin:0}
.visit dt{color:var(--muted);font-size:14px;margin-top:18px}
.visit dt:first-child{margin-top:0}
.visit dd{margin:2px 0 0;font-weight:600;white-space:pre-line}
.map{width:100%;height:380px;border:0;background:var(--tint)}
.cta{background:var(--deep);color:#fff;padding:64px 0}
.cta h2{margin-bottom:8px}.cta p{margin:0 0 24px;opacity:.85}
.soon{max-width:60ch}
footer{padding:28px 20px;color:var(--muted);font-size:14px;text-align:center}
body{padding-bottom:80px}
.float{position:fixed;bottom:18px;${end}:18px;background:#1f9d55;color:#fff;border-radius:999px;padding:14px 18px;font-weight:700;text-decoration:none;box-shadow:0 6px 20px rgba(0,0,0,.2);z-index:9}
@media (max-width:760px){
.bar{gap:6px}nav{margin:0;width:100%;overflow-x:auto;flex-wrap:nowrap}
.why,.visit{grid-template-columns:minmax(0,1fr);gap:28px}
.why img{aspect-ratio:16/10}
.gallery{grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:150px}
section.block{padding:48px 0}
.fact{border:0;border-bottom:1px solid var(--line)}
.btn{flex:1 1 100%}
}
${MOTION}`
}

/**
 * Web motion, in CSS only (the demo pages run no scripts): one orchestrated
 * entrance on the hero, sections that settle in as they scroll into view,
 * and responses to the visitor's pointer. Nothing moves for visitors who
 * ask for reduced motion, and without scroll-timeline support every section
 * is simply shown.
 */
const MOTION = `.hero{overflow:hidden}
.btn{transition:transform .25s cubic-bezier(.2,.7,.2,1),box-shadow .25s,background-color .25s}
.btn:hover{transform:translateY(-2px);box-shadow:0 10px 24px rgba(0,0,0,.18)}
.btn:active{transform:translateY(0)}
nav a{transition:color .2s,box-shadow .2s}nav a:hover{color:var(--brand)}
.gallery img,.why img{transition:filter .5s,transform .6s cubic-bezier(.2,.7,.2,1)}
.gallery img:hover{filter:brightness(1.06) saturate(1.08)}
.features li{transition:background-color .25s,color .25s}
.features li:hover{background:var(--brand);color:#fff}
@media (prefers-reduced-motion:no-preference){
@keyframes settle{from{transform:scale(1.12)}to{transform:scale(1)}}
@keyframes rise{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}
@keyframes lift{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
@keyframes ring{0%{box-shadow:0 6px 20px rgba(0,0,0,.2),0 0 0 0 rgba(31,157,85,.55)}100%{box-shadow:0 6px 20px rgba(0,0,0,.2),0 0 0 18px rgba(31,157,85,0)}}
.hero img.bg{animation:settle 2.4s cubic-bezier(.16,.8,.24,1) both}
.hero h1{animation:rise .9s .25s cubic-bezier(.2,.7,.2,1) both}
.hero p{animation:rise .9s .45s cubic-bezier(.2,.7,.2,1) both}
.hero .actions{animation:rise .9s .65s cubic-bezier(.2,.7,.2,1) both}
.float{animation:lift .6s 1.4s cubic-bezier(.2,.7,.2,1) both,ring 1.6s 2.2s ease-out 1}
@supports (animation-timeline:view()){
section.block h2,.why li,.fav li,.gallery img,.features li,.visit>*,.cta .wrap,.fact{animation:lift linear both;animation-timeline:view();animation-range:entry 0% entry 55%}
.why img{animation:settle linear both;animation-timeline:view();animation-range:entry 0% cover 50%}
}
}`

const FONTS =
  '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">'

// ---------------------------------------------------------------------------
// The demo
// ---------------------------------------------------------------------------

/**
 * Builds the demo's pages in memory. Pure: no disk, no network.
 * `photoFiles` are file names already saved in the demo's img/ folder.
 * Returns { slug, kind, language, files: { 'index.html': '…', … } }.
 */
export function renderDemo(lead, { photoFiles = [] } = {}) {
  const name = String(lead?.name ?? '').trim()
  if (!name) throw new Error('a demo needs the business name')
  const language = WORDS[lead.language] ? lead.language : 'en'
  const t = WORDS[language]
  const kind = kindOf(lead.category, name)
  const { colors, listPage } = KINDS[kind]
  const slug = slugify(name, lead.id)
  const details = leadDetails(lead)
  const photos = photoFiles.map((f) => `img/${f}`)
  const wa = whatsappNumber(lead.phone)
  const waLink = wa ? `https://wa.me/${wa}` : null
  const mapsQuery = encodeURIComponent([name, lead.address, lead.city].filter(Boolean).join(', '))
  const directions = lead.maps_url || `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`
  const rating = Number(lead.rating) > 0 ? t.rating(Number(lead.rating).toFixed(1), Number(lead.review_count) || 0) : null
  // Maps often gives hours, amenities, category and city in English; the
  // known ones are shown in the client's language (localize.mjs).
  const hours = localHours(weeklyHours(lead.hours), language)
  const city = localCity(lead.city, language)
  // In Arabic, a Latin-script name is isolated so the sentence around it
  // keeps its punctuation in place.
  const inText = language === 'ar' ? isolate(name) : name
  const subline = t.aboutLine(localCategory(lead.category, language), city)

  const pages = [
    ['index.html', t.home],
    [`${listPage}.html`, t[listPage]],
    ['about.html', t.about],
    ['contact.html', t.contact],
  ]

  const orderButton = waLink
    ? `<a class="btn wa" href="${esc(waLink)}" target="_blank" rel="noopener">${esc(t.order[kind])}</a>`
    : ''
  const callButton = lead.phone
    ? `<a class="btn ghost" href="tel:${esc(String(lead.phone).replace(/[^\d+]/g, ''))}">${esc(t.call)}</a>`
    : ''
  const directionsButton = `<a class="btn ghost" href="${esc(directions)}" target="_blank" rel="noopener">${esc(t.directions)}</a>`

  // ---- sections, each only when there is something real to show ----------
  const hero = `<div class="hero">${
    photos[0] ? `<img class="bg" src="${esc(photos[0])}" alt="${esc(name)}">` : ''
  }<div class="wrap">
<h1>${esc(name)}</h1>
${subline ? `<p>${esc(subline)}</p>` : ''}
<div class="actions">${orderButton}${directionsButton}</div>
</div></div>`

  const factItems = [
    rating ? [t.ratingLabel, `★ ${rating}`] : null,
    hours ? [t.hours, hours] : null,
    city ? [t.address, city] : null,
  ].filter(Boolean)
  const facts = factItems.length
    ? `<div class="facts"><div class="wrap">${factItems
        .map(([label, value]) => `<div class="fact"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`)
        .join('')}</div></div>`
    : ''

  const why = details.highlights.length
    ? `<section class="block"><div class="wrap why"><div><h2>${esc(t.why)}</h2><ul>${details.highlights
        .map((h) => `<li>${esc(h)}</li>`)
        .join('')}</ul></div>${photos[1] ? `<img src="${esc(photos[1])}" alt="" loading="lazy">` : ''}</div></section>`
    : ''

  const favourites = `<section class="block fav" id="menu"><div class="wrap"><h2>${esc(t.favourites[listPage])}</h2>${
    details.favourites.length ? `<ul>${details.favourites.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''
  }<p class="soon">${esc(t.listSoon[listPage])}</p><div class="actions">${orderButton}</div></div></section>`

  const galleryPhotos = photos.slice(2).length >= 3 ? photos.slice(2) : photos.slice(1)
  const gallery =
    galleryPhotos.length >= 3
      ? `<section class="block"><div class="wrap"><h2>${esc(t.gallery)}</h2><div class="gallery">${galleryPhotos
          .slice(0, 5)
          .map((p) => `<img src="${esc(p)}" alt="" loading="lazy">`)
          .join('')}</div><p class="credit">${esc(t.credit)}</p></div></section>`
      : ''

  const features = details.features.length
    ? `<section class="block"><div class="wrap"><h2>${esc(t.features)}</h2><ul class="features">${details.features
        .map((f) => `<li>${esc(localFeature(f, language))}</li>`)
        .join('')}</ul></div></section>`
    : ''

  const visitList = [
    hours ? [t.hours, hours] : null,
    lead.address ? [t.address, lead.address] : null,
    lead.phone ? [t.phone, lead.phone] : null,
  ].filter(Boolean)
  const visit = `<section class="block" id="contact"><div class="wrap"><h2>${esc(t.visit)}</h2><div class="visit"><dl>${visitList
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd${k === t.phone ? ' dir="ltr"' : ''}>${esc(v)}</dd>`)
    .join('')}<dd style="margin-top:20px"><div class="actions">${callButton}${directionsButton}</div></dd></dl>
<iframe class="map" title="${esc(t.directions)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"
 src="https://www.google.com/maps?q=${mapsQuery}&amp;output=embed"></iframe></div></div></section>`

  const cta = waLink
    ? `<section class="cta"><div class="wrap"><h2>${esc(t.cta(inText))}</h2><p>${esc(t.ctaLine)}</p><div class="actions">${orderButton}</div></div></section>`
    : ''

  const shell = (file, title, body) => `<!doctype html>
<html lang="${language}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(name)}</title>
<meta name="description" content="${esc([name, subline].filter(Boolean).join(', '))}">
<meta name="robots" content="noindex">
${FONTS}
<style>${css(colors, t.dir)}</style>
</head>
<body${photos[0] ? '' : ' class="plain"'}>
<div class="demo" role="note">${esc(t.demo(inText))}</div>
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

  const files = {
    'index.html': shell('index.html', t.home, [hero, facts, why, favourites, gallery, features, visit, cta].join('\n')),
    [`${listPage}.html`]: shell(`${listPage}.html`, t[listPage], [favourites, gallery, cta].join('\n')),
    'about.html': shell('about.html', t.about, [why || hero, features, gallery, visit].join('\n')),
    'contact.html': shell('contact.html', t.contact, [visit, cta].join('\n')),
  }
  return { slug, kind, language, files }
}

/**
 * Writes a lead's demo to <projectDir>/demos/<slug>-<id>/, with its listing
 * photos downloaded into img/, and records it: a row in `demos`, and the
 * status `demo_built` for a new lead. Not published anywhere; the owner
 * reviews it first (BLD-5).
 */
export async function buildDemo(db, projectDir, leadId, { now = new Date(), download = downloadPhotos } = {}) {
  const lead = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(leadId))
  if (!lead) return { built: false, reason: 'no lead with that id' }
  if (lead.do_not_contact) return { built: false, reason: `${lead.name} is marked do not contact` }
  const reach = whatsappProblem(lead)
  if (reach) return { built: false, reason: reach }
  const slug = slugify(lead.name, lead.id)
  // The id keeps two businesses with the same name (a chain, or the same
  // name in two cities) from sharing, and overwriting, one folder.
  const folderName = slug === `lead-${lead.id}` ? slug : `${slug}-${lead.id}`
  const folder = join(projectDir, 'demos', folderName)
  mkdirSync(folder, { recursive: true })
  const photoFiles = await download(leadDetails(lead).photos, folder)
  const demo = renderDemo(lead, { photoFiles })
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
    db.prepare('SELECT status FROM statuses WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(lead.id)?.status ??
    'new_lead'
  if (current === 'new_lead') {
    db.prepare("INSERT INTO statuses (business_id, status, changed_at, note) VALUES (?, 'demo_built', ?, ?)").run(
      lead.id,
      at,
      `demo at demos/${folderName}`,
    )
  }
  return {
    built: true,
    name: lead.name,
    folder,
    pages: Object.keys(demo.files),
    kind: demo.kind,
    language: demo.language,
    photos: photoFiles.length,
  }
}
