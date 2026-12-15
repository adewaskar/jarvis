import { useEffect, useRef, useState, type PointerEvent as Press, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store'
import { sendFrame } from '../lib/bridge'
import { DOCK, loadOrder, pages, saveOrder, swap } from '../lib/homeLayout'
import { PANELS, useHomeFrame, type Lists } from './HomePanels'
import './home.css'

/**
 * The home screen: H, or the button beside the settings gear.
 *
 * Icons on swipeable pages over a dock. Tapping one either opens a sheet or
 * says something to Necmi. Holding one lets them all be rearranged.
 */

type App = { name: string; tile: [string, string]; glyph: ReactNode; say?: string; settings?: 'GENEL' | 'SES' }

/** Our own line drawings, on a 24-unit grid. */
const APPS: Record<string, App> = {
  hava: {
    name: 'Hava',
    tile: ['#2aa8ff', '#0b5bd6'],
    say: 'Bugün hava nasıl?',
    glyph: <><circle cx="9" cy="8.5" r="3.2" /><path d="M9 2.6v1.4M3.1 8.5h1.4M4.8 4.3l1 1M13.2 4.3l-1 1" /><path d="M8 19.5h9.2a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9-.4A3.6 3.6 0 0 0 8 19.5z" /></>,
  },
  hatirlatici: {
    name: 'Hatırlatıcılar',
    tile: ['#ffb03a', '#e06a00'],
    glyph: <><circle cx="12" cy="13" r="7.5" /><path d="M12 8.8V13l2.8 2M4.2 5.6 7 3.4M19.8 5.6 17 3.4" /></>,
  },
  hakedis: {
    name: 'Hakediş',
    tile: ['#19c79a', '#047857'],
    glyph: <><path d="M6 3h8.5L18.5 7v14H6z" /><path d="M14 3v4.5h4.5M9 11.5h6M9 14.5h6M9 17.5h3.5" /></>,
  },
  ayarlar: {
    name: 'Ayarlar',
    tile: ['#8593a3', '#3f4a57'],
    settings: 'GENEL',
    glyph: <><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="13" cy="17" r="2" /></>,
  },
  doviz: {
    name: 'Döviz',
    tile: ['#35c46a', '#0a7a3c'],
    say: 'Dolar ve euro ne kadar?',
    glyph: <><path d="M9 4v15.5c5 0 8-2.6 8-7" /><path d="M6 11.5l8-3.7M6 15l8-3.7" /></>,
  },
  haberler: {
    name: 'Haberler',
    tile: ['#ff5f6d', '#c2183c'],
    say: 'Bugünün önemli haberlerini özetle.',
    glyph: <><path d="M4 5h13v14H6a2 2 0 0 1-2-2z" /><path d="M17 9h3v8a2 2 0 0 1-2 2M7 8.5h7M7 12h3M7 15.5h3M12.5 12H14v3.5h-1.5z" /></>,
  },
  notlar: {
    name: 'Notlar',
    tile: ['#ffd54a', '#c98a00'],
    glyph: <><path d="M5 4h14v11l-5 5H5z" /><path d="M14 20v-5h5M8 8.5h8M8 12h5" /></>,
  },
  hesap: {
    name: 'Hesap',
    tile: ['#ff9a4a', '#b8480a'],
    glyph: <><rect x="5" y="3" width="14" height="18" rx="2.5" /><path d="M8 7h8M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01" /></>,
  },
  mevzuat: {
    name: 'Mevzuat',
    tile: ['#b07cff', '#5b21b6'],
    glyph: <><path d="M12 4v16M8 20h8M5 7h14" /><path d="M5 7l-2.5 6h5zM19 7l-2.5 6h5z" /></>,
  },
  youtube: {
    name: 'YouTube',
    tile: ['#ff4d4d', '#a30d0d'],
    glyph: <><rect x="3" y="5.5" width="18" height="13" rx="3.5" /><path d="M10.5 9.5v5l4-2.5z" /></>,
  },
  uygulamalar: {
    name: 'Uygulamalar',
    tile: ['#36d1dc', '#0c6e8a'],
    glyph: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><path d="M16.75 13.5V20M13.5 16.75H20" /></>,
  },
  sistem: {
    name: 'Sistem',
    tile: ['#4f7dff', '#1e2f9e'],
    glyph: <><rect x="7" y="7" width="10" height="10" rx="1.5" /><path d="M10 10h4v4h-4zM9.5 4v3M14.5 4v3M9.5 17v3M14.5 17v3M4 9.5h3M4 14.5h3M17 9.5h3M17 14.5h3" /></>,
  },
  beceriler: {
    name: 'Beceriler',
    tile: ['#00d5c8', '#00706e'],
    glyph: <path d="M13 3 5.5 13.5H11L10 21l8.5-11H13z" />,
  },
  ajanlar: {
    name: 'Ajanlar',
    tile: ['#7a8cff', '#3a2fb0'],
    glyph: <><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0M15.5 6a2.7 2.7 0 0 1 0 5.2M17 14.2a5 5 0 0 1 3.5 4.8" /></>,
  },
  gemini: {
    name: 'Gemini',
    tile: ['#6aa6ff', '#7b3fe4'],
    glyph: <path d="M12 3c.8 5.2 3.8 8.2 9 9-5.2.8-8.2 3.8-9 9-.8-5.2-3.8-8.2-9-9 5.2-.8 8.2-3.8 9-9z" />,
  },
  sestesti: {
    name: 'Ses Testi',
    tile: ['#ff7ac0', '#a81b6a'],
    settings: 'SES',
    glyph: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6" /></>,
  },
}
const IDS = Object.keys(APPS)
const HOLD_MS = 500

export function Home({ onSubmit }: { onSubmit: (text: string) => void }) {
  const phase = useStore((s) => s.phase)
  const still = useReducedMotion()
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const [panel, setPanel] = useState<string | null>(null)
  const [edit, setEdit] = useState(false)
  const [order, setOrder] = useState(() => loadOrder(IDS))
  const [slide, setSlide] = useState(0)
  const [held, setHeld] = useState<{ id: string; x: number; y: number } | null>(null)
  const [lists, setLists] = useState<Lists | null>(null)
  const [now, setNow] = useState(new Date())
  const root = useRef<HTMLDivElement>(null)
  const release = useRef<(() => void) | null>(null)
  /** The press just ended was a swipe or a hold, so its click means nothing. */
  const moved = useRef(false)
  const wheeled = useRef(0)

  useHomeFrame('lists', setLists as (d: never) => void)

  const grid = pages(order)
  const go = (by: number) => setPage((p) => Math.max(0, Math.min(grid.length - 1, p + by)))
  const close = () => {
    release.current?.()
    setOpen(false)
    setPanel(null)
    setEdit(false)
  }
  const ask = (text: string) => {
    close()
    onSubmit(text)
  }
  const openSettings = (tab: 'GENEL' | 'SES') => {
    close()
    window.dispatchEvent(new CustomEvent('necmi:settings', { detail: tab }))
  }

  const tap = (id: string) => {
    if (edit || moved.current) return
    const app = APPS[id]
    if (app.say) ask(app.say)
    else if (app.settings) openSettings(app.settings)
    else setPanel(id)
  }

  useEffect(() => saveOrder(order), [order])
  useEffect(() => () => release.current?.(), [])

  useEffect(() => {
    if (!open) return
    sendFrame({ type: 'home_get' })
    root.current?.focus()
    setNow(new Date())
    const id = setInterval(() => setNow(new Date()), 5000)
    return () => clearInterval(id)
  }, [open])

  useEffect(() => {
    if (phase === 'offline' || phase === 'boot') return
    // In the capture phase: while this is open, Escape closes it rather than
    // standing Necmi down, and typing into a sheet triggers no shortcuts.
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
      const ours = root.current?.contains(el) ?? false
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (!ours && (typing || el.closest('[role="dialog"], .chips-overlay'))) return
      if (e.key.toLowerCase() === 'h' && !typing && !e.repeat) {
        if (open) close()
        else setOpen(true)
      } else if (!open) return
      else if (e.key === 'Escape') {
        if (panel) setPanel(null)
        else if (edit) setEdit(false)
        else close()
      } else if (e.key === 'ArrowRight' && !typing && !panel) go(1)
      else if (e.key === 'ArrowLeft' && !typing && !panel) go(-1)
      else if (!ours || el === root.current) return
      else {
        // Keep it from the app's shortcuts, but let the control have it.
        e.stopImmediatePropagation()
        return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, panel, edit, phase, order])

  /** One press: a tap, a swipe between pages, or a hold that picks an icon up. */
  const press = (e: Press, id?: string) => {
    if (e.button !== 0 || panel) return
    e.stopPropagation()
    release.current?.()
    const from = { x: e.clientX, y: e.clientY }
    let carrying = false
    let flip: ReturnType<typeof setTimeout> | undefined
    moved.current = false

    const lift = () => {
      if (!id) return
      carrying = true
      moved.current = true
      setEdit(true)
      setHeld({ id, ...from })
    }
    const hold = id && !edit ? setTimeout(lift, HOLD_MS) : undefined

    const move = (m: globalThis.PointerEvent) => {
      const dx = m.clientX - from.x
      if (carrying && id) {
        setHeld({ id, x: m.clientX, y: m.clientY })
        const side = m.clientX < 60 ? -1 : m.clientX > window.innerWidth - 60 ? 1 : 0
        if (side && !flip) {
          flip = setTimeout(() => {
            flip = undefined
            go(side)
          }, 600)
        } else if (!side) {
          clearTimeout(flip)
          flip = undefined
        }
        return
      }
      if (!moved.current && Math.hypot(dx, m.clientY - from.y) <= 8) return
      moved.current = true
      clearTimeout(hold)
      if (edit && id) lift()
      else setSlide(dx)
    }
    const stop = () => {
      clearTimeout(hold)
      clearTimeout(flip)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      release.current = null
      setSlide(0)
      setHeld(null)
    }
    const up = (u: globalThis.PointerEvent) => {
      const dx = u.clientX - from.x
      if (carrying && id) {
        const over = document.elementFromPoint(u.clientX, u.clientY)?.closest<HTMLElement>('[data-app]')?.dataset.app
        if (over && over !== id) setOrder((o) => swap(o, id, over))
      } else if (moved.current && Math.abs(dx) > 60) go(dx < 0 ? 1 : -1)
      stop()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    release.current = stop
  }

  if (phase === 'offline' || phase === 'boot') return null

  const icon = (id: string) => {
    const app = APPS[id]
    return (
      <button
        key={id}
        data-app={id}
        className={`home-app${held?.id === id ? ' lifted' : ''}`}
        onPointerDown={(e) => press(e, id)}
        onClick={() => tap(id)}
      >
        <Tile app={app} />
        <span>{app.name}</span>
      </button>
    )
  }

  return (
    <>
      <button className="gear-btn home-btn" onClick={() => setOpen(true)} title="Ana ekran (H)">
        ▦ ANA EKRAN
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={root}
            className={`home${edit ? ' editing' : ''}`}
            tabIndex={-1}
            aria-label="Ana ekran"
            initial={still ? { opacity: 0 } : { opacity: 0, scale: 1.12 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={still ? { opacity: 0 } : { opacity: 0, scale: 1.08 }}
            transition={{ duration: still ? 0 : 0.24, ease: 'easeOut' }}
            onPointerDown={(e) => press(e)}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button, .home-panel') || moved.current || panel) return
              if (edit) setEdit(false)
              else close()
            }}
            onWheel={(e) => {
              const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
              if (panel || Math.abs(by) < 12 || Date.now() - wheeled.current < 450) return
              wheeled.current = Date.now()
              go(by > 0 ? 1 : -1)
            }}
          >
            <div className="home-top">
              <div className="home-clock">{now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</div>
              <div className="home-date">{now.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
              <button className="home-close" onClick={() => (edit ? setEdit(false) : close())}>
                {edit ? 'BİTTİ' : 'KAPAT'}
              </button>
            </div>

            <div className="home-view">
              <div
                className={`home-track${slide ? ' dragging' : ''}`}
                style={{ transform: `translateX(calc(${-page * 100}% + ${slide}px))` }}
              >
                {grid.map((ids, i) => (
                  <div className="home-page" key={i} inert={i !== page}>
                    {ids.map(icon)}
                  </div>
                ))}
              </div>
            </div>

            <div className="home-dots">
              {grid.map((_, i) => (
                <button key={i} className={i === page ? 'on' : ''} aria-label={`${i + 1}. sayfa`} onClick={() => setPage(i)} />
              ))}
            </div>
            <div className="home-dock">{order.slice(0, DOCK).map(icon)}</div>

            {held && (
              <div className="home-ghost" style={{ left: held.x, top: held.y }}>
                <Tile app={APPS[held.id]} />
              </div>
            )}

            <AnimatePresence>
              {panel && (
                <motion.div
                  className="home-veil"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: still ? 0 : 0.15 }}
                  onClick={(e) => e.target === e.currentTarget && setPanel(null)}
                >
                  <motion.section
                    className="home-panel"
                    initial={still ? false : { scale: 0.85, y: 20 }}
                    animate={{ scale: 1, y: 0 }}
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  >
                    <header>
                      <Tile app={APPS[panel]} />
                      <h2>{APPS[panel].name}</h2>
                      <button onClick={() => setPanel(null)} aria-label="Kapat">
                        ×
                      </button>
                    </header>
                    {PANELS[panel]({ lists, ask, openSettings })}
                  </motion.section>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

function Tile({ app }: { app: App }) {
  return (
    <span className="home-tile" style={{ background: `linear-gradient(160deg, ${app.tile[0]}, ${app.tile[1]})` }}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {app.glyph}
      </svg>
    </span>
  )
}
