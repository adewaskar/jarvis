import { useCallback, useEffect, useState } from 'react'
import { BRIDGE_HTTP_URL } from '../config'
import { approvals, type ApprovalDemo, type ApprovalDraft, type ApprovalsState } from '../lib/bridge'

const KIND: Record<ApprovalDraft['kind'], string> = {
  first: 'First message',
  reply: 'Reply',
  follow_up: 'Follow-up',
}

/**
 * Everything waiting for the owner, in one place: each draft in the client's
 * language beside its English, each built demo with its phone screenshots and
 * check results, the demos that need a yes to publish, and the flags. Nothing here sends: "Open in WhatsApp" opens the chat with the text
 * filled in, and the owner presses Send there.
 */
export function Approvals({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [state, setState] = useState<ApprovalsState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [copied, setCopied] = useState<number | null>(null)
  // Notes from the last button (the greeting was set for the client's time;
  // it is late where the client is).
  const [notes, setNotes] = useState<string[]>([])

  const load = useCallback(async () => {
    try {
      const reply = await approvals()
      setState(reply.state)
      setError('')
    } catch (err) {
      setError(String((err as Error).message ?? err))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, load, onClose])

  if (!open) return null

  const act = async (op: 'open' | 'sent' | 'discard', id: number) => {
    setBusy(id)
    setConfirming(null)
    try {
      const reply = await approvals({ op, id })
      if (reply.state) setState(reply.state)
      if (!reply.result?.ok) setError(reply.result?.reason ?? 'That did not work.')
      else {
        setError('')
        setNotes(reply.result.notes ?? [])
        if (op === 'open' && reply.result.url) window.open(reply.result.url, '_blank', 'noopener,noreferrer')
      }
    } catch (err) {
      setError(String((err as Error).message ?? err))
    } finally {
      setBusy(null)
    }
  }

  const copy = async (id: number, command: string) => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(id)
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000)
    } catch {
      setError('Copying is blocked here; select the command and copy it by hand.')
    }
  }

  const drafts = state?.drafts ?? []
  const publish = state?.publish ?? []
  const flags = state?.flags ?? []
  const demos = state?.demos ?? []
  const nothing = state && !drafts.length && !demos.length && !publish.length && !flags.length

  return (
    <div className="approvals" role="dialog" aria-modal="true" aria-labelledby="approvals-title">
      <div className="approvals-sheet">
        <header>
          <h2 id="approvals-title">Waiting for you</h2>
          {state && <span className="approvals-left">{state.firstLeftToday} first messages left today</span>}
          <button className="approvals-close" onClick={onClose} aria-label="Close">
            Close
          </button>
        </header>

        {error && <p className="approvals-error" role="alert">{error}</p>}
        {notes.map((n) => (
          <p key={n} className="approvals-note" role="status">{n}</p>
        ))}
        {!state && !error && <p className="approvals-empty">Loading…</p>}
        {nothing && <p className="approvals-empty">Nothing is waiting. Say or type "start the day" to do today's work.</p>}

        {drafts.length > 0 && (
          <section>
            <h3>Messages ({drafts.length})</h3>
            {drafts.map((d) => (
              <article key={d.id} className="approval">
                <div className="approval-head">
                  <strong>{d.name}</strong>
                  <span>{KIND[d.kind]}{d.status === 'opened' ? ' · opened in WhatsApp' : ''}</span>
                </div>
                <div className="approval-texts">
                  <p dir="auto" lang={d.language ?? undefined}>{d.text}</p>
                  <p lang="en"><small>English</small>{d.english}</p>
                </div>
                <div className="approval-actions">
                  <button disabled={busy === d.id} onClick={() => void act('open', d.id)}>
                    {d.status === 'opened' ? 'Open in WhatsApp again' : 'Open in WhatsApp'}
                  </button>
                  {d.status === 'opened' && (
                    <button disabled={busy === d.id} onClick={() => void act('sent', d.id)}>
                      I sent it
                    </button>
                  )}
                  {confirming === d.id ? (
                    <span className="approval-confirm">
                      Discard this draft?
                      <button onClick={() => void act('discard', d.id)}>Discard</button>
                      <button onClick={() => setConfirming(null)}>Keep</button>
                    </span>
                  ) : (
                    <button className="quiet" disabled={busy === d.id} onClick={() => setConfirming(d.id)}>
                      Discard
                    </button>
                  )}
                </div>
              </article>
            ))}
            <p className="approvals-note">Opening a message fills it in WhatsApp; you press Send there. Then press "I sent it" here.</p>
          </section>
        )}

        {demos.length > 0 && (
          <section>
            <h3>Built demos ({demos.length})</h3>
            {demos.map((d) => (
              <DemoCard key={d.id} demo={d} />
            ))}
            <p className="approvals-note">Screenshots are labelled as a demo. Nothing here sends or publishes anything.</p>
          </section>
        )}

        {publish.length > 0 && (
          <section>
            <h3>Demos to publish ({publish.length})</h3>
            {publish.map((p) => (
              <article key={p.id} className="approval">
                <div className="approval-head">
                  <strong>{p.name}</strong>
                  <span>{p.ready ? `${p.site}.netlify.app` : 'not ready'}</span>
                </div>
                {p.ready ? (
                  <>
                    <div className="approval-actions">
                      <a href={`${BRIDGE_HTTP_URL}${p.preview}`} target="_blank" rel="noopener noreferrer">
                        Preview
                      </a>
                      <button onClick={() => void copy(p.id, p.command)}>{copied === p.id ? 'Copied' : 'Copy publish command'}</button>
                    </div>
                    <code className="approval-command">{p.command}</code>
                  </>
                ) : (
                  <p className="approvals-note">{p.reason}</p>
                )}
              </article>
            ))}
            <p className="approvals-note">
              To publish, run the command in the project folder. Then tell JARVIS the address it prints.
            </p>
          </section>
        )}

        {flags.length > 0 && (
          <section>
            <h3>Needs your decision ({flags.length})</h3>
            {flags.map((f) => (
              <article key={f.id} className="approval">
                <div className="approval-head">
                  <strong>{f.name}</strong>
                  <span>{f.kind}</span>
                </div>
                <p>{f.request}</p>
              </article>
            ))}
          </section>
        )}
      </div>
    </div>
  )
}

/** One built demo: its three phone screenshots, where it is, and what the checks found. */
function DemoCard({ demo: d }: { demo: ApprovalDemo }) {
  const c = d.checks
  const link = d.projectUrl ? (d.projectIsLocal ? `${BRIDGE_HTTP_URL}${d.projectUrl}` : d.projectUrl) : null
  return (
    <article className="approval demo-card">
      <div className="approval-head">
        <strong>{d.name}</strong>
        <span>
          {d.builder}
          {d.projectName ? ` · ${d.projectName}` : ''}
        </span>
      </div>
      {d.screens.length > 0 ? (
        <div className="demo-screens">
          {d.screens.map((src, i) => (
            <img key={src} src={`${BRIDGE_HTTP_URL}${src}`} alt={`${d.name} demo at phone size, picture ${i + 1}`} loading="lazy" />
          ))}
        </div>
      ) : (
        <p className="approvals-note">No screenshots yet.</p>
      )}
      <ul className="demo-checks">
        {!c && <li>Not checked yet.</li>}
        {c && <li className={c.clean ? 'ok' : 'warn'}>{c.clean ? 'Claims check: clean' : `Claims check: ${c.claims.map((x) => `${x.kind} "${x.text}"`).join('; ')}`}</li>}
        {c && <li className={c.static ? 'ok' : 'warn'}>{c.static ? 'Static: yes' : `Not static: ${c.notStatic}`}</li>}
        {c && <li className={c.previewAddress ? 'warn' : 'ok'}>{c.previewAddress ? `Shows a preview address: ${c.previewAddress}` : 'Preview addresses: none'}</li>}
        {c?.unusedServer && <li>Template files not counted: {c.unusedServer}</li>}
        {d.flags.map((f) => (
          <li key={f.id} className="warn">
            Open flag: {f.request}
          </li>
        ))}
      </ul>
      {link && (
        <div className="approval-actions">
          <a href={link} target="_blank" rel="noopener noreferrer">
            Open project
          </a>
        </div>
      )}
    </article>
  )
}
