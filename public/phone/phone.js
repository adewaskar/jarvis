'use strict'
const $ = (id) => document.getElementById(id)
const subs = $('subs'), stateEl = $('state'), linkEl = $('link'), micBtn = $('mic')
let ws = null, seq = 0, current = null, spokenUpTo = 0, buf = ''
const synth = window.speechSynthesis

function setState(s, label) { document.body.dataset.state = s; stateEl.textContent = label }
function setLink(kind, text) { linkEl.dataset.kind = kind; $('link-text').textContent = text }
function addLine(text, cls) {
  const p = document.createElement('p'); p.textContent = text; if (cls) p.className = cls
  subs.appendChild(p); subs.scrollTop = subs.scrollHeight; return p
}

function connect() {
  setLink('wait', 'BAĞLANIYOR')
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws')
  ws.onopen = () => { setLink('ok', 'BAĞLI'); setState('idle', 'HAZIR') }
  ws.onclose = () => { setLink('bad', 'KOPTU'); setState('connecting', 'YENİDEN BAĞLANIYOR'); setTimeout(connect, 2000) }
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data) } catch { return }
    if (m.type === 'text' && typeof m.delta === 'string') {
      if (!current) current = addLine('')
      buf += m.delta; current.textContent = buf
      subs.scrollTop = subs.scrollHeight
      setState('speaking', 'KONUŞUYOR'); speakReady(false)
    } else if (m.type === 'tool') setState('thinking', 'ÇALIŞIYOR')
    else if (m.type === 'done') { speakReady(true); current = null; buf = ''; spokenUpTo = 0; setState('idle', 'HAZIR') }
    else if (m.type === 'error') { addLine(m.message || 'Hata', 'me'); current = null; buf = ''; spokenUpTo = 0; setState('idle', 'HAZIR') }
    else if (m.type === 'nudge' && m.text) addLine(m.text)
  }
}

// Speak complete sentences as they stream in.
function speakReady(flush) {
  if (!synth) return
  const rest = buf.slice(spokenUpTo)
  const re = /[^.!?\n]+[.!?\n]+/g
  let m, end = 0
  while ((m = re.exec(rest))) { say(m[0]); end = re.lastIndex }
  spokenUpTo += end
  if (flush) { const tail = buf.slice(spokenUpTo).trim(); if (tail) say(tail); spokenUpTo = buf.length }
}
function say(t) {
  t = t.trim(); if (!t) return
  const u = new SpeechSynthesisUtterance(t); u.lang = 'tr-TR'; synth.speak(u)
}

function ask(text) {
  text = text.trim()
  if (!text || !ws || ws.readyState !== 1) return
  if (synth) synth.cancel()
  current = null; buf = ''; spokenUpTo = 0
  addLine(text, 'me'); setState('thinking', 'DÜŞÜNÜYOR')
  ws.send(JSON.stringify({ type: 'ask', id: 'p' + ++seq, text }))
}
function interrupt() {
  if (synth) synth.cancel()
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'interrupt' }))
  setState('idle', 'HAZIR')
}

$('form').onsubmit = (e) => { e.preventDefault(); const t = $('text'); ask(t.value); t.value = '' }
$('stop').onclick = interrupt

// Push-to-talk. Needs a secure context in most mobile browsers.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition
if (!SR || !window.isSecureContext) {
  micBtn.disabled = true
  micBtn.textContent = SR ? 'MİKROFON İÇİN HTTPS GEREK' : 'MİKROFON DESTEKLENMİYOR'
} else {
  let rec = null, heard = ''
  const start = (e) => {
    e.preventDefault(); if (rec) return
    if (synth) synth.cancel()
    rec = new SR(); rec.lang = 'tr-TR'; rec.interimResults = true; rec.continuous = false; heard = ''
    rec.onresult = (ev) => { heard = Array.from(ev.results).map((r) => r[0].transcript).join(' ') }
    rec.onerror = () => {}
    rec.onend = () => { rec = null; micBtn.classList.remove('on'); if (heard) ask(heard) }
    micBtn.classList.add('on'); setState('listening', 'DİNLİYOR')
    try { rec.start() } catch { rec = null }
  }
  const stop = () => { if (rec) rec.stop() }
  micBtn.addEventListener('pointerdown', start)
  micBtn.addEventListener('pointerup', stop)
  micBtn.addEventListener('pointercancel', stop)
}

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {})
connect()
