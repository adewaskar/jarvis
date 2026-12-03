// The honesty check reads what a builder made from its Code view (codeview.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../bridge/memory.mjs'
import { saveLead, saveLeadDetails } from '../bridge/leads.mjs'
import { checkBuiltDemo, finishDemo, startDemo } from '../bridge/demostart.mjs'
import { claimsReport } from '../bridge/claims.mjs'
import { PRAISE } from '../bridge/praise.mjs'
import {
  CODE_VIEW_HOSTS,
  addressSignals,
  backendSignals,
  usedServerParts,
  codeReadText,
  codeViewScript,
  forgetCodeReads,
  lastCodeRead,
  rememberCodeRead,
  unwrapReply,
  visibleStrings,
} from '../bridge/codeview.mjs'

// Shaped like the files AI Studio made for lead 7 (Andarena Cafe).
const HERO = `import { useEffect } from 'react';
import { cafe } from '../../data/cafeFacts';
// A comment with "Best coffee in town" must not count
export function HeroSection() {
  const photo = "https://lh3.googleusercontent.com/gps-cs-s/abc=w800";
  return (
    <section className="relative flex min-h-[80vh] items-end bg-[#1a120b] text-white md:px-12">
      <svg viewBox="0 0 360 260"><path d="M254 148 C294 148, 294 202, 246 206" /></svg>
      <h1 className="text-5xl font-bold">Andarena Cafe</h1>
      <p>مقهى في حي غرناطة، الرياض</p>
      <span>{cafe.rating} · 3,328 تقييم على جوجل</span>
      <a href={'https://wa.me/' + cafe.phone} aria-label="Chat on WhatsApp">تواصل عبر واتساب</a>
    </section>
  );
}`

test('only the words a visitor sees are kept, not classes, comments, addresses or drawing paths', () => {
  const s = visibleStrings('/src/components/home/HeroSection.tsx', HERO)
  assert.ok(s.includes('Andarena Cafe'))
  assert.ok(s.includes('مقهى في حي غرناطة، الرياض'))
  assert.ok(s.includes('· 3,328 تقييم على جوجل'))
  assert.ok(s.includes('Chat on WhatsApp'))
  const all = s.join('\n')
  assert.doesNotMatch(all, /Best coffee/, 'comments are not page text')
  assert.doesNotMatch(all, /min-h|text-5xl|items-end/, 'class names are not page text')
  assert.doesNotMatch(all, /googleusercontent|wa\.me/, 'web addresses are not page text')
  assert.doesNotMatch(all, /M254/, 'SVG paths are not page text')
  assert.doesNotMatch(all, /react|cafeFacts/, 'imports are not page text')
})

test('counted facts kept as data are read, and library and config files are skipped', () => {
  const data = visibleStrings('/src/data/cafeFacts.ts', 'export const cafe = { rating: 4.9, reviewCount: 5000, name: "Andarena Cafe", tagline: "500+ happy guests" }')
  assert.ok(data.includes('reviewCount 5000'))
  assert.ok(data.includes('500+ happy guests'))
  assert.deepEqual(visibleStrings('/node_modules/three/index.d.ts', '"Best in the world"'), [])
  assert.deepEqual(visibleStrings('/vite.config.ts', '"Best in the world"'), [])
  assert.deepEqual(visibleStrings('/src/index.css', '.a { content: "Best" }'), [])
})

test('the page script is fixed: only the part number changes, and replies are taken only between markers', () => {
  const a = codeViewScript(0)
  const b = codeViewScript(3)
  assert.match(a, /^await \(async \(part, extract, backend, addresses, praise\)/)
  assert.equal(a.replace(/\}\)\(0, function/, '})(N, function'), b.replace(/\}\)\(3, function/, '})(N, function'))
  assert.equal(codeViewScript('x; alert(1)'), codeViewScript(0), 'nothing but a number gets in')
  // It only opens files from the file list and reads the editors: no typing, no buttons.
  // (The detectors passed in after it name fetch and XMLHttpRequest only to look for them.)
  const outer = a.slice(0, a.indexOf('})(0, function visibleStrings'))
  assert.ok(outer.length > 500)
  assert.doesNotMatch(outer, /fetch\(|XMLHttpRequest|localStorage|\.value\s*=|dispatchEvent|querySelector\('button/)
  assert.doesNotMatch(a, /localStorage|\.value\s*=|dispatchEvent|\.click\(\)[\s\S]*\.click\(\)|querySelector\('button/)
  assert.deepEqual(unwrapReply('JARVIS<<0/2|{"title":"a|b"}>>JARVIS\n\nTab Context: {"x":1}'), { part: 0, parts: 2, text: '{"title":"a|b"}' })
  assert.deepEqual(unwrapReply('JARVIS<<!open the Code view first>>JARVIS'), { problem: 'open the Code view first' })
  assert.equal(unwrapReply('JARVIS<<0/2|abc[TRUNCATED]'), null, 'a cut-off reply is not taken')
  assert.equal(unwrapReply('{"parts":2}'), null)
  assert.deepEqual(CODE_VIEW_HOSTS, ['aistudio.google.com', 'lovable.dev', 'bolt.new'])
})

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-codeview-'))
  const db = openDatabase(dir)
  const { id } = saveLead(db, {
    name: 'Kopi Senja', maps_url: `https://maps.app.goo.gl/c${Math.random()}`, website_status: 'none',
    benefit: 'Reviews ask for the menu again and again and a menu page answers them.', evidence: 'Six reviews ask for the menu.',
    category: 'Cafe', language: 'id', phone: '+62 812 3456 7890', address: 'Jl. Melati No. 12, Bandung', hours: 'Setiap hari 08.00–22.00',
    rating: 4.6, review_count: 120,
  })
  saveLeadDetails(db, id, { photos: [1, 2, 3].map((i) => `https://lh3.googleusercontent.com/gps-cs-s/p${i}`), favourites: ['Es Kopi Susu'] })
  return { db, id, dir }
}

test('check_built_demo checks the Code view read of this lead\'s project, and flags what is invented', () => {
  forgetCodeReads()
  const { db, id } = setup()
  const now = new Date()
  assert.match(checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now).reason, /no recent read of the Google AI Studio Code view/)

  rememberCodeRead('aistudio.google.com', { title: 'Another project | Google AI Studio', files: 3, read: [{ p: '/src/App.tsx', s: ['Kopi Senja'] }] }, now.getTime())
  assert.match(checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now).reason, /was of "Another project/)

  rememberCodeRead('aistudio.google.com', {
    title: `${id} Kopi Senja demo | Google AI Studio`,
    files: 30,
    read: [{ p: '/src/App.tsx', s: ['Kopi Senja', '4.6 dari 120 ulasan', 'Es Kopi Susu'] }],
  }, now.getTime())
  const clean = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(clean.clean, true)
  assert.equal(clean.source, '30 files from the Code view')

  rememberCodeRead('aistudio.google.com', {
    title: `${id} Kopi Senja demo | Google AI Studio`,
    files: 30,
    read: [{ p: '/src/data/facts.ts', s: ['Kopi Senja', 'reviewCount 5000', 'Kopi terbaik sejak 2015'] }],
  }, now.getTime())
  const dirty = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(dirty.clean, false)
  assert.match(dirty.summary, /5000/)
  assert.match(dirty.summary, /2015/)
  assert.ok(dirty.flagId)
  // A read of another builder's site is not used.
  assert.match(checkBuiltDemo(db, { lead_id: id, builder: 'bolt' }, now).reason, /no recent read of the Bolt Code view/)
})

test('a read older than an hour is not used', () => {
  forgetCodeReads()
  rememberCodeRead('bolt.new', { title: 'x', files: 1, read: [] }, 0)
  assert.equal(lastCodeRead('bolt.new', 60 * 60_000 + 1), null)
  assert.ok(lastCodeRead('bolt.new', 60 * 60_000))
  assert.equal(codeReadText({ read: [{ p: '/a.tsx', s: ['One', 'Two'] }] }), '## /a.tsx\nOne\nTwo')
})

test('the Code view reader is the Site Maker\'s alone, on builder sites, in tabs it opened', () => {
  const chrome = readFileSync(new URL('../bridge/chrome.mjs', import.meta.url), 'utf8')
  const block = chrome.slice(chrome.indexOf("'chrome_code_text'") - 400, chrome.indexOf("return createSdkMcpServer"))
  assert.match(block, /if \(allowWrites \|\| agent === 'site-maker'\)/)
  assert.match(block, /openedTabs\.has/)
  assert.match(block, /CODE_VIEW_HOSTS\.includes/)
  const maker = readFileSync(new URL('../.claude/agents/site-maker.md', import.meta.url), 'utf8')
  assert.match(maker, /mcp__jarvis_chrome__chrome_code_text/)
  for (const other of ['lead-finder', 'inbox', 'outreach', 'builder']) {
    const md = readFileSync(new URL(`../.claude/agents/${other}.md`, import.meta.url), 'utf8')
    assert.doesNotMatch(md, /chrome_code_text/, other)
  }
})

// ---- Keeping every visible claim --------------------------------------------------

// A realistic generated About page full of invented claims, as a builder writes it.
const INVENTED = `import React from 'react';
import { Star, Award } from 'lucide-react';

const stats = [
  { value: '500+', label: 'happy customers' },
  { value: '12', label: 'signature drinks' },
];

const testimonials = [
  { name: 'Sarah M.', text: '“The best flat white I have ever had, and the staff remember my order every time.”' },
];

export default function About() {
  return (
    <main className="min-h-screen bg-[#faf7f2] text-stone-900">
      <section id="about" className="mx-auto max-w-3xl px-6 py-24">
        <span className="inline-flex items-center gap-2 rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold">#1 coffee in Riyadh</span>
        <h2 className="mt-4 text-4xl font-bold tracking-tight">Award-winning specialty coffee</h2>
        <p className="mt-6 text-lg leading-8">
          Founded in 2010 by two friends who fell in love with coffee on a trip to Ethiopia, Andarena has
          grown from a small corner kiosk into a neighbourhood favourite. Every bean we serve is roasted in
          small batches, and every cup is brewed by baristas trained to the highest standards. Today we are
          proud to be known as the best in Riyadh, and we still greet every guest the way we did on our very
          first morning: with a smile, a warm cup and a seat by the window.
        </p>
        <p className="mt-4 text-stone-600">Open daily (8am-10pm); free wifi and plenty of parking.</p>
        <p className="text-sm uppercase tracking-widest">500+ happy customers every week</p>
        <div className="mt-10 grid grid-cols-2 gap-6 text-center">
          {stats.map((s) => (
            <div key={s.label}><p className="text-3xl font-bold">{s.value}</p><p className="text-sm">{s.label}</p></div>
          ))}
        </div>
        <p className="mt-8 text-2xl font-semibold">Signature latte <span className="text-amber-700">SAR 24</span></p>
      </section>
      <section className="bg-stone-100 py-20">
        <h3 className="text-center text-3xl">What our customers say</h3>
        {testimonials.map((t) => (
          <blockquote key={t.name} className="mx-auto mt-8 max-w-xl italic">
            <p>{t.text}</p>
            <footer className="mt-2 not-italic">— {t.name}</footer>
          </blockquote>
        ))}
      </section>
    </main>
  );
}`

// Ordinary code with nothing a visitor reads.
const PLAIN = `import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import clsx from 'clsx';
import './index.css';

const COLORS = { primary: '#1a120b', accent: 'rgba(212, 163, 115, 0.8)', muted: '#f5efe6' };
const base = 'flex items-center justify-between gap-4 px-6 py-3 md:px-12';
// Seen in lead 7's project: upper-case colours in classes, CSS transforms, drawing code in a string.
const dark = 'mt-6 rounded-2xl bg-[#181615] text-[#F8F7F4] hover:text-[#785223] w-[156px] sm:w-[172px] [&>svg]:w-full';
const tilt = \`perspective(900px) rotateX(\${rx}deg) rotateY(\${ry}deg)\`;
const draw = \`lctx.strokeStyle = '#76411D'; gctx.fillRect(0, 0, 256, 256); gctx.arc(128, 128, 110, 0, Math.PI * 2); gctx.stroke();\`;

export function Shell({ open }: { open: boolean }) {
  const [hover, setHover] = useState<boolean>(false);
  useEffect(() => { document.body.style.overflow = open ? 'hidden' : 'auto'; }, [open]);
  return (
    <div className={clsx(base, open && 'bg-black/50 backdrop-blur-sm', 'w-[156px] translate-x-[-50%] lg:w-[50%]')} style={{ color: COLORS.primary }}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="M4 6h16M4 12h16M4 18h16" />
        <path d="M254 148 C294 148, 294 202, 246 206" />
      </svg>
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: 'easeOut' }} className="absolute inset-0 rounded-2xl shadow-lg" />
    </div>
  );
}`

const riyadhLead = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-codeview-'))
  const db = openDatabase(dir)
  const { id } = saveLead(db, {
    name: 'Andarena Cafe', maps_url: `https://maps.app.goo.gl/r${Math.random()}`, website_status: 'none',
    benefit: 'Reviews ask for the menu and a menu page answers them.', evidence: 'Reviews ask for the menu.',
    category: 'Cafe', language: 'ar', phone: '+966 55 123 4567', address: 'Al Gharnatah, Riyadh', hours: 'Daily 07:00–01:00',
    rating: 4.5, review_count: 3328,
  })
  saveLeadDetails(db, id, { photos: [1, 2, 3].map((i) => `https://lh3.googleusercontent.com/gps-cs-s/r${i}`), favourites: ['Spanish latte'] })
  return db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
}

test('every invented claim on a generated page comes out of the reader, long paragraphs included', () => {
  const s = visibleStrings('/src/components/About.tsx', INVENTED, PRAISE)
  const all = s.join('\n')
  for (const claim of [
    '#1 coffee in Riyadh',
    'Award-winning specialty coffee',
    'Founded in 2010',
    'known as the best in Riyadh',
    'Open daily (8am-10pm); free wifi and plenty of parking.',
    '500+ happy customers every week',
    '500+',
    'SAR 24',
    'What our customers say',
    '“The best flat white I have ever had',
  ]) {
    assert.ok(all.includes(claim), `kept: ${claim}`)
  }
  // The long paragraph is split into sentences, not dropped.
  assert.ok(s.some((x) => x.startsWith('Founded in 2010') && x.length <= 300))

  const claims = claimsReport(all, riyadhLead()).claims
  const has = (kind, re) => claims.some((c) => c.kind === kind && re.test(c.text))
  assert.ok(has('year', /2010/), 'Founded in 2010')
  assert.ok(has('praise', /^best$/), 'best in Riyadh')
  assert.ok(has('praise', /^#1$/), '#1')
  assert.ok(has('praise', /^award/), 'Award-winning')
  assert.ok(has('number', /^500\+/), '500+ happy customers')
  assert.ok(has('price', /sar ?2/i), 'the price')
  assert.ok(has('testimonial', /customers say/), 'the testimonial heading')
  assert.ok(has('quote', /best flat white/), 'the made-up quote')
  // A colour such as #181615 is not "#1".
  assert.deepEqual(claimsReport('Colour #181615, nomor 10', riyadhLead()).claims.filter((c) => c.kind === 'praise'), [])
})

test('ordinary code stays out: class lists, colours, drawing paths, imports and expressions', () => {
  assert.deepEqual(visibleStrings('/src/components/Shell.tsx', PLAIN, PRAISE), [])
  // Plain words that happen to be utility names are still words.
  const s = visibleStrings('/src/A.tsx', '<p>a hidden gem in the old town</p><p>fresh bread from our ovens</p>', PRAISE)
  assert.deepEqual(s, ['a hidden gem in the old town', 'fresh bread from our ovens'])
})

// ---- Static only ---------------------------------------------------------------------

test('server files, keys, environment variables and network calls are found', () => {
  assert.deepEqual(backendSignals('/src/components/Shell.tsx', PLAIN), [])
  assert.deepEqual(backendSignals('/src/components/About.tsx', INVENTED), [])
  assert.match(backendSignals('/server.ts', 'app.listen(3000)').join(), /a server file/)
  assert.match(backendSignals('/api/menu.ts', 'export default () => 1').join(), /a server folder/)
  assert.match(backendSignals('/netlify/functions/order.js', '').join(), /a server folder/)
  assert.match(backendSignals('/prisma/schema.prisma', 'model User {}').join(), /server folder|Prisma/)
  assert.match(backendSignals('/src/db.ts', "import express from 'express'").join(), /uses express/)
  assert.match(backendSignals('/src/db.ts', "import { createClient } from '@supabase/supabase-js'").join(), /uses @supabase\/supabase-js/)
  assert.match(backendSignals('/src/fb.ts', "import { initializeApp } from 'firebase/app'").join(), /uses firebase\/app/)
  assert.match(backendSignals('/src/ai.ts', 'const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })').join(), /reads (GEMINI_API_KEY|process\.env)/)
  assert.match(backendSignals('/src/map.ts', 'const k = import.meta.env.VITE_MAPS_KEY').join(), /reads import\.meta\.env\.VITE_MAPS_KEY/)
  assert.match(backendSignals('/src/menu.ts', "const r = await fetch('https://api.example.com/menu')").join(), /calls fetch\('https:\/\/api\.example\.com\/menu'\)/)
  assert.match(backendSignals('/package.json', '{"dependencies":{"express":"^4"}}').join(), /uses express/)
  // A comment about fetch is not a call.
  assert.deepEqual(backendSignals('/src/a.ts', '// never fetch() here\nexport const a = 1'), [])
})

test('a demo with server parts is refused as not static, flagged to the owner, and finish_demo refuses it', async () => {
  forgetCodeReads()
  const { db, id, dir } = setup()
  const now = new Date('2026-12-03T10:00:00')
  const started = await startDemo(db, dir, id, { order: ['aistudio'], now })
  assert.equal(started.started, true, String(started.reason))
  rememberCodeRead('aistudio.google.com', {
    title: `${id} Kopi Senja demo | Google AI Studio`,
    files: 5,
    server: [{ p: '/src/services/gemini.ts', why: ['uses @google/genai', 'reads process.env.GEMINI_API_KEY'] }],
    read: [{ p: '/src/App.tsx', s: ['Kopi Senja', 'Kopi terbaik sejak 2015'] }],
  }, now.getTime())
  const r = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(r.ok, true)
  assert.equal(r.static, false)
  assert.match(r.notStatic, /gemini\.ts: uses @google\/genai, reads process\.env\.GEMINI_API_KEY/)
  // Both findings reach the owner as separate flags: neither hides the other.
  assert.ok(r.staticFlagId && r.flagId && r.staticFlagId !== r.flagId)
  const flags = db.prepare('SELECT request FROM owner_flags WHERE business_id = ? AND resolved_at IS NULL').all(id).map((f) => f.request)
  assert.ok(flags.some((f) => /^Not static:.*GEMINI_API_KEY/.test(f)))
  assert.ok(flags.some((f) => /2015/.test(f)))
  const fin = finishDemo(db, { lead_id: id, builder: 'aistudio', project_url: 'https://aistudio.google.com/apps/abc', project_name: `${id} Kopi Senja demo` }, now)
  assert.equal(fin.ok, false)
  assert.match(fin.reason, /not a static front-end/)
  assert.equal(db.prepare('SELECT state FROM demos WHERE business_id = ?').get(id).state, 'started')
})

test('only server parts the app uses count: template files alone do not make a demo "not static"', async () => {
  // Exactly what lead 7's AI Studio project had: template files only.
  const template = [
    { p: '/.env.example', why: ['an environment file', 'reads GEMINI_API_KEY'] },
    { p: '/package.json', why: ['uses @google/genai'] },
    { p: '/vite.config.ts', why: ['reads process.env.DISABLE_HMR'] },
  ]
  const a = usedServerParts(template)
  assert.deepEqual(a.used, [])
  assert.equal(a.unused.length, 3, 'nothing is dropped from the report')
  // Once an app file imports the library and reads the key, all of it counts (not the build config).
  const b = usedServerParts([...template, { p: '/src/services/gemini.ts', why: ['uses @google/genai', 'reads process.env.GEMINI_API_KEY'] }])
  assert.deepEqual(b.used.map((f) => f.p), ['/.env.example', '/package.json', '/src/services/gemini.ts'])
  assert.deepEqual(b.unused.map((f) => f.p), ['/vite.config.ts'])
  // A server file or folder always counts, used or not.
  assert.deepEqual(usedServerParts([{ p: '/api/menu.ts', why: ['a server folder'] }]).used.length, 1)

  forgetCodeReads()
  const { db, id, dir } = setup()
  const now = new Date('2026-12-03T10:00:00')
  await startDemo(db, dir, id, { order: ['aistudio'], now })
  rememberCodeRead('aistudio.google.com', { title: `${id} Kopi Senja demo | Google AI Studio`, files: 27, server: template, read: [{ p: '/src/App.tsx', s: ['Kopi Senja'] }] }, now.getTime())
  const r = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(r.static, true)
  assert.equal(r.staticFlagId, null)
  assert.match(r.unusedServer, /\.env\.example.*package\.json.*vite\.config\.ts/)
  assert.equal(finishDemo(db, { lead_id: id, builder: 'aistudio', project_url: 'https://aistudio.google.com/apps/abc', project_name: `${id} Kopi Senja demo` }, now).ok, true)
})

test('preview and local addresses, and code that shows the page\'s own address, are found', () => {
  // The Andarena demo's QR section: the page's own address, which in a demo is the preview's.
  assert.match(addressSignals('/src/components/QrSection.tsx', 'const url = window.location.href\nreturn <p>{url}</p>').join(), /own address on the page \(window\.location\.href\)/)
  assert.match(addressSignals('/src/App.tsx', '<p>{document.URL}</p>').join(), /document\.URL/)
  for (const host of ['ais-dev-7o4eml.run.app', 'aistudio.google.com', 'kopi.lovable.app', 'bolt.new', 'deploy-preview-12--kopi.netlify.app', 'localhost:5173', '127.0.0.1']) {
    assert.match(addressSignals('/src/App.tsx', `<a href="https://${host}/x">site</a>`).join(), /preview or local address/, host)
  }
  // Not an address on the page: routing, navigation, comments, config, other sites.
  assert.deepEqual(addressSignals('/src/App.tsx', 'if (location.hash) go(location.pathname)'), [])
  assert.deepEqual(addressSignals('/src/App.tsx', 'window.location.href = "#menu"'), [])
  assert.deepEqual(addressSignals('/src/App.tsx', '// served on localhost:3000 while building\nconst a = 1'), [])
  assert.deepEqual(addressSignals('/vite.config.ts', 'server: { host: "localhost" }'), [])
  assert.deepEqual(addressSignals('/node_modules/x/index.js', 'location.href'), [])
  assert.deepEqual(addressSignals('/src/App.tsx', '<a href="https://wa.me/628123">WhatsApp</a> <iframe src="https://www.google.com/maps?q=Kopi"></iframe>'), [])
  // It runs in the page as part of the reader.
  assert.match(codeViewScript(0), /addresses\(p, t\)/)
})

test('a demo that shows a preview address is flagged to the owner, never fixed', () => {
  forgetCodeReads()
  const { db, id } = setup()
  const now = new Date()
  rememberCodeRead('aistudio.google.com', {
    title: `${id} Kopi Senja demo | Google AI Studio`,
    files: 30,
    read: [{ p: '/src/App.tsx', s: ['Kopi Senja', 'Es Kopi Susu'] }],
    address: [{ p: '/src/components/QrSection.tsx', why: ["puts the page's own address on the page (window.location.href), which is the preview's address in a demo"] }],
  }, now.getTime())
  const r = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(r.clean, true, 'the claims check is separate')
  assert.ok(r.addressFlagId)
  assert.match(r.previewAddress, /QrSection\.tsx/)
  const flag = db.prepare('SELECT request FROM owner_flags WHERE id = ?').get(r.addressFlagId)
  assert.match(flag.request, /^Preview address: the Google AI Studio demo shows a preview address: \/src\/components\/QrSection\.tsx/)
  // Text passed in by hand is checked too.
  const typed = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio', text: 'Kopi Senja. Scan: https://ais-dev-1.run.app' }, now)
  assert.match(typed.previewAddress, /ais-dev-1\.run\.app/)
  // A clean read flags nothing new.
  rememberCodeRead('aistudio.google.com', { title: `${id} Kopi Senja demo | Google AI Studio`, files: 30, read: [{ p: '/src/App.tsx', s: ['Kopi Senja'] }], address: [] }, now.getTime())
  const ok = checkBuiltDemo(db, { lead_id: id, builder: 'aistudio' }, now)
  assert.equal(ok.previewAddress, null)
  assert.equal(ok.addressFlagId, null)
})
