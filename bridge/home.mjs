/**
 * What the home screen asks the bridge for directly: lists, the calculator and
 * the state of this computer. Nothing here acts on anything outside Necmi's
 * own reminders; everything else the icons do goes to Necmi as typed words,
 * through the same rules as speech.
 */

import { statfs } from 'node:fs/promises'
import os from 'node:os'
import { calculate } from './calc.mjs'
import { load, ps, save, startMenu } from './necmi.mjs'

/**
 * A sum as a Turkish keypad writes it. A dot is a thousands separator where it
 * sits like one and a decimal point otherwise.
 */
export function turkishSum(text) {
  return text
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/\d[\d.,]*/g, (n) => {
      const grouped = /^\d{1,3}(\.\d{3})+(?:,\d*)?$/.test(n)
      return (grouped ? n.replace(/\./g, '') : n).replace(',', '.').replace(/\.$/, '')
    })
}

export function solve(text) {
  const [{ value }] = calculate([{ expression: turkishSum(text) }], 6)
  return value.replace(/,(\d*?)0+$/, (_, d) => (d ? `,${d}` : ''))
}

const idle = () =>
  os.cpus().reduce(
    (t, { times }) => ({ idle: t.idle + times.idle, all: t.all + Object.values(times).reduce((a, b) => a + b, 0) }),
    { idle: 0, all: 0 },
  )

async function system() {
  const before = idle()
  const [battery, disk] = await Promise.all([
    ps('$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining) $($b.BatteryStatus)" }'),
    statfs(os.homedir()).catch(() => null),
  ])
  const after = idle()
  const span = after.all - before.all
  const [charge, status] = battery.out.split(' ')
  return {
    cpu: span > 0 ? Math.round(100 * (1 - (after.idle - before.idle) / span)) : 0,
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    ramText: `${(os.freemem() / 2 ** 30).toFixed(1)} / ${(os.totalmem() / 2 ** 30).toFixed(1)} GB boş`.replaceAll('.', ','),
    disk: disk ? Math.round(100 * (1 - disk.bavail / disk.blocks)) : null,
    diskText: disk ? `${Math.round((disk.bavail * disk.bsize) / 2 ** 30)} GB boş` : '',
    battery: /^\d+$/.test(charge) ? Number(charge) : null,
    charging: status === '2',
    hours: Math.floor(os.uptime() / 3600),
  }
}

let apps = null
async function appNames() {
  if (!apps || Date.now() - apps.at > 600_000) {
    const names = (await startMenu()).map((a) => a.Name).filter((n) => n && !/uninstall|kaldır|readme|beni oku/i.test(n))
    apps = { at: Date.now(), names: [...new Set(names)].sort((a, b) => a.localeCompare(b, 'tr')) }
  }
  return apps.names
}

const DUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

function lists({ skills, agents }) {
  return {
    skills: skills.map(({ name, description, limited }) => ({ name, description, limited })),
    agents: Object.entries(agents).map(([name, a]) => ({ name, description: a.description })),
    facts: load('memory', []).map(({ id, text }) => ({ id, text })),
    reminders: load('reminders', [])
      .filter((r) => !r.done)
      .map(({ id, text, due }) => ({ id, text, due }))
      .sort((a, b) => String(a.due ?? '9').localeCompare(String(b.due ?? '9'))),
    geminiKey: Boolean(process.env.GEMINI_API_KEY || load('secrets', {}).gemini),
  }
}

/** True if the frame was the home screen's. */
export function handleHomeFrame(msg, send, have) {
  const reply = (kind, data) => send({ type: 'home', kind, data })
  const slow = (kind, work) =>
    void work().then(
      (data) => reply(kind, data),
      () => reply('error', 'Bilgi alınamadı.'),
    )
  switch (msg.type) {
    case 'home_get':
      break
    case 'home_calc':
      try {
        reply('calc', { text: solve(String(msg.text ?? '').slice(0, 200)) })
      } catch (err) {
        reply('calc', { error: err.message })
      }
      return true
    case 'home_system':
      slow('system', system)
      return true
    case 'home_apps':
      slow('apps', appNames)
      return true
    case 'home_remind': {
      const text = String(msg.text ?? '').trim().slice(0, 300)
      const due = msg.due ? String(msg.due) : null
      if (text.length < 2 || (due && (!DUE.test(due) || Number.isNaN(Date.parse(due))))) {
        reply('error', 'Hatırlatma metnini ve saatini kontrol edin.')
        return true
      }
      const id = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      save('reminders', [...load('reminders', []), { id, text, due, done: false, notified: false }])
      break
    }
    case 'home_done':
      save('reminders', load('reminders', []).map((r) => (r.id === msg.id ? { ...r, done: true } : r)))
      break
    default:
      return false
  }
  reply('lists', lists(have))
  return true
}
