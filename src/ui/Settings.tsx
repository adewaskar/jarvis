import { useCallback, useEffect, useState } from 'react'
import { settingsCall, watchRefusals, type Settings as SettingsT, type SettingsReply } from '../lib/bridge'

const HELPER_NAMES: Record<string, string> = {
  'lead-finder': 'Lead Finder',
  builder: 'Builder',
  'site-maker': 'Site Maker',
  outreach: 'Outreach',
  inbox: 'Inbox',
}

const time = (iso: string) => {
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
}

/**
 * The owner's settings: daily limits, models, which helpers are on, the sites
 * JARVIS may click and type on, and the latest safety refusals. Every change
 * is checked by the bridge (the project rules' limits cannot be loosened) and
 * applies at once (limits) or from the next job or conversation (the rest).
 */
export function Settings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [reply, setReply] = useState<SettingsReply | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [newSite, setNewSite] = useState('')

  const load = useCallback(async () => {
    try {
      setReply(await settingsCall())
      setError('')
    } catch (err) {
      setError(String((err as Error).message ?? err))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
    const stop = watchRefusals(() => void load())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      stop()
      window.removeEventListener('keydown', onKey)
    }
  }, [open, load, onClose])

  if (!open) return null

  /** Saves one change; false when the bridge refused it. */
  const save = async (set: Partial<SettingsT>, label: string): Promise<boolean> => {
    try {
      const r = await settingsCall(set)
      setReply(r)
      if (r.result && !r.result.saved) {
        setError(r.result.reason ?? 'That could not be saved.')
        setSaved('')
        return false
      }
      setError('')
      // Limits are read on every use; models, helpers and sites when a
      // conversation or a job starts.
      const now = 'dailyFirstMessages' in set || 'newLeadsPerDay' in set
      setSaved(
        now
          ? `${label} saved. It applies straight away.`
          : `${label} saved. It applies to new jobs now, and to the conversation after you reload the page.`,
      )
      return true
    } catch (err) {
      setError(String((err as Error).message ?? err))
      return false
    }
  }

  /** A number box: saved on leaving it, and put back to the saved value if refused. */
  const saveNumber = (input: HTMLInputElement, key: 'dailyFirstMessages' | 'newLeadsPerDay', was: number, label: string) => {
    const n = Number(input.value)
    if (n === was) return
    void save({ [key]: n }, label).then((ok) => {
      if (!ok) input.value = String(was)
    })
  }

  const s = reply?.settings
  const o = reply?.options
  const sites = s ? (s.actSites ?? o?.defaultActSites ?? []) : []

  return (
    <div className="approvals" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="approvals-sheet settings-sheet">
        <header>
          <h2 id="settings-title">Settings</h2>
          <button className="approvals-close" onClick={onClose}>
            Close
          </button>
        </header>
        {error && <p className="approvals-error" role="alert">{error}</p>}
        {saved && !error && <p className="approvals-note" role="status">{saved}</p>}
        {!s || !o ? (
          <p className="approvals-empty">Loading…</p>
        ) : (
          <>
            <section>
              <h3>Daily limits</h3>
              <label className="setting">
                <span>First messages a day</span>
                <input
                  type="number"
                  min={0}
                  max={o.hardDailyFirstMessages}
                  defaultValue={s.dailyFirstMessages}
                  key={`dfm${s.dailyFirstMessages}`}
                  onBlur={(e) => saveNumber(e.currentTarget, 'dailyFirstMessages', s.dailyFirstMessages, 'First messages a day')}
                />
                <small>At most {o.hardDailyFirstMessages}, from the project rules.</small>
              </label>
              <label className="setting">
                <span>New leads a day</span>
                <input
                  type="number"
                  min={0}
                  max={15}
                  defaultValue={s.newLeadsPerDay}
                  key={`nl${s.newLeadsPerDay}`}
                  onBlur={(e) => saveNumber(e.currentTarget, 'newLeadsPerDay', s.newLeadsPerDay, 'New leads a day')}
                />
                <small>How many the daily run looks for. Each one costs a Maps search and usage.</small>
              </label>
            </section>

            <section>
              <h3>Main model</h3>
              <label className="setting">
                <span>JARVIS</span>
                <select
                  value={s.mainModel ?? ''}
                  onChange={(e) => void save({ mainModel: e.target.value || null }, 'Main model')}
                >
                  <option value="">Default ({o.defaultMainModel})</option>
                  {o.mainModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <small>Sonnet 5.5 used about half of Opus 5's usage here. A new model starts with the next conversation: reload the page.</small>
              </label>
            </section>

            <section>
              <h3>Helpers</h3>
              {Object.entries(o.helpers).map(([name, h]) => {
                const on = !s.helpersOff.includes(name)
                return (
                  <div className="setting helper" key={name}>
                    <label className="helper-on">
                      <input
                        type="checkbox"
                        aria-label={`${HELPER_NAMES[name] ?? name} on`}
                        checked={on}
                        onChange={() =>
                          void save(
                            { helpersOff: on ? [...s.helpersOff, name] : s.helpersOff.filter((x) => x !== name) },
                            `${HELPER_NAMES[name] ?? name} ${on ? 'off' : 'on'}`,
                          )
                        }
                      />
                      <span>{HELPER_NAMES[name] ?? name}</span>
                    </label>
                    <select
                      aria-label={`${HELPER_NAMES[name] ?? name} model`}
                      value={s.helperModels[name] ?? ''}
                      disabled={!on}
                      onChange={(e) => void save({ helperModels: { [name]: e.target.value || null } as Record<string, string> }, `${HELPER_NAMES[name] ?? name} model`)}
                    >
                      <option value="">Default ({h.model})</option>
                      {o.helperModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </section>

            {reply.builders && reply.builders.length > 0 && (
              <section>
                <h3>Demo builders, first choice first</h3>
                <ol className="builders">
                  {reply.builders.map((b, i) => {
                    const order = reply.builders!.map((x) => x.builder)
                    const own = b.builder === 'own'
                    // "own" (our builder) is always last: it never runs out.
                    const move = (to: number) => {
                      const next = order.filter((x) => x !== b.builder)
                      next.splice(to, 0, b.builder)
                      void save({ builderOrder: next }, 'Builder order')
                    }
                    return (
                      <li key={b.builder}>
                        <span className="builder-name">{b.name}</span>
                        <span className={b.available ? 'builder-ok' : 'builder-out'}>
                          {b.available ? 'available' : `out of quota until ${b.untilText ?? b.until}`}
                        </span>
                        {!own && (
                          <span className="builder-move">
                            <button className="quiet" disabled={i === 0} onClick={() => move(i - 1)} aria-label={`Move ${b.name} up`}>
                              Up
                            </button>
                            <button
                              className="quiet"
                              disabled={i >= order.length - 2}
                              onClick={() => move(i + 1)}
                              aria-label={`Move ${b.name} down`}
                            >
                              Down
                            </button>
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ol>
                <p className="approvals-note">
                  A demo starts in the first available builder. If one runs out part-way, the same lead starts fresh in the next one; our own builder is always last. Nothing is ever published from a builder.
                </p>
              </section>
            )}

            <section>
              <h3>Sites JARVIS may click and type on</h3>
              <ul className="sites">
                {sites.map((site) => (
                  <li key={site}>
                    <code>{site}</code>
                    <button className="quiet" onClick={() => void save({ actSites: sites.filter((x) => x !== site) }, `${site} removed`)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="site-add"
                onSubmit={(e) => {
                  e.preventDefault()
                  const site = newSite.trim()
                  if (!site) return
                  setNewSite('')
                  void save({ actSites: [...sites, site] }, `${site} added`)
                }}
              >
                <input aria-label="Add a site" placeholder="Add a site, e.g. bolt.new" value={newSite} onChange={(e) => setNewSite(e.target.value)} />
                <button type="submit" disabled={!newSite.trim()}>
                  Add
                </button>
                {s.actSites && (
                  <button type="button" className="quiet" onClick={() => void save({ actSites: null }, 'Sites reset')}>
                    Reset to the default list
                  </button>
                )}
              </form>
              <p className="approvals-note">WhatsApp and payment pages are refused whatever this list says. Every click is still checked against owner-only buttons (billing, publish, sign-in).</p>
            </section>

            <section>
              <h3>Recently blocked ({reply.refusals.length})</h3>
              {reply.refusals.length === 0 ? (
                <p className="approvals-note">Nothing has been blocked since JARVIS started.</p>
              ) : (
                <ul className="refusal-list">
                  {reply.refusals.map((r) => (
                    <li key={r.id}>
                      <span className="refusal-time">{time(r.at)}</span>
                      <span>
                        {r.what}
                        {r.where ? ` (on ${r.where})` : ''}
                        {r.tool ? <small> {r.tool.replace(/^mcp__[^_]+?__/, '').replace(/^jarvis_\w+?__/, '')}</small> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
