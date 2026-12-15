import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { sendFrame } from '../lib/bridge'

/** The sheets behind the home screen's icons. Each either shows something or
 *  composes a sentence, which goes to Necmi as though it had been typed. */

export type Lists = {
  skills: { name: string; description: string; limited: boolean }[]
  agents: { name: string; description: string }[]
  facts: { id: string; text: string }[]
  reminders: { id: string; text: string; due: string | null }[]
  geminiKey: boolean
}

type Props = { lists: Lists | null; ask: (text: string) => void; openSettings: (tab: 'GENEL' | 'SES') => void }

type System = {
  cpu: number
  ram: number
  ramText: string
  disk: number | null
  diskText: string
  battery: number | null
  charging: boolean
  hours: number
}

/** Answers from the bridge, by kind. */
export function useHomeFrame(kind: string, fn: (data: never) => void) {
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ kind?: string; data?: unknown }>).detail
      if (d.kind === kind) fn(d.data as never)
    }
    window.addEventListener('necmi:home', on)
    return () => window.removeEventListener('necmi:home', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])
}

const submit = (fn: () => void) => (e: FormEvent) => {
  e.preventDefault()
  fn()
}

const fold = (s: string) => s.toLocaleLowerCase('tr')

/** One line of text and a button. */
function AskLine({ hint, button, onAsk }: { hint: string; button: string; onAsk: (text: string) => void }) {
  const [text, setText] = useState('')
  return (
    <form className="home-line" onSubmit={submit(() => text.trim() && (onAsk(text.trim()), setText('')))}>
      <input value={text} maxLength={500} placeholder={hint} aria-label={hint} onChange={(e) => setText(e.target.value)} autoFocus />
      <button type="submit">{button}</button>
    </form>
  )
}

/** A searchable list, with one button a row. */
function Picker<T extends { name: string; description?: string }>({
  items,
  hint,
  button,
  onPick,
  badge,
}: {
  items: T[] | null
  hint: string
  button: string
  onPick: (item: T) => void
  badge?: (item: T) => ReactNode
}) {
  const [query, setQuery] = useState('')
  if (!items) return <p className="home-note">Yükleniyor…</p>
  const q = fold(query.trim())
  const hits = items.filter((x) => fold(`${x.name} ${x.description ?? ''}`).includes(q))
  return (
    <>
      <input value={query} placeholder={hint} aria-label={hint} onChange={(e) => setQuery(e.target.value)} autoFocus />
      <p className="home-note">{hits.length} kayıt</p>
      <ul className="home-list">
        {hits.map((x) => (
          <li key={x.name}>
            <div>
              <b>{x.name}</b>
              {badge?.(x)}
              {x.description && <small>{x.description}</small>}
            </div>
            <button onClick={() => onPick(x)}>{button}</button>
          </li>
        ))}
      </ul>
    </>
  )
}

function Reminders({ lists }: Props) {
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const [problem, setProblem] = useState('')
  useHomeFrame('error', (d: string) => setProblem(d))
  return (
    <>
      <form
        className="home-line"
        onSubmit={submit(() => {
          if (text.trim().length < 2) return
          setProblem('')
          if (!sendFrame({ type: 'home_remind', text: text.trim(), due })) return setProblem('Köprü bağlantısı yok.')
          setText('')
          setDue('')
        })}
      >
        <input value={text} maxLength={300} placeholder="Neyi hatırlatayım?" onChange={(e) => setText(e.target.value)} autoFocus />
        <input type="datetime-local" value={due} aria-label="Tarih ve saat" onChange={(e) => setDue(e.target.value)} />
        <button type="submit">EKLE</button>
      </form>
      {problem && <p className="home-note">{problem}</p>}
      <ul className="home-list">
        {lists?.reminders.map((r) => (
          <li key={r.id}>
            <div>
              <b>{r.text}</b>
              {r.due && (
                <small>
                  {new Date(r.due).toLocaleString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
                </small>
              )}
            </div>
            <button onClick={() => sendFrame({ type: 'home_done', id: r.id })}>TAMAM</button>
          </li>
        ))}
      </ul>
      {lists && !lists.reminders.length && <p className="home-note">Bekleyen hatırlatma yok.</p>}
    </>
  )
}

function Notes({ lists, ask }: Props) {
  return (
    <>
      <AskLine hint="Necmi neyi hatırlasın?" button="HATIRLA" onAsk={(t) => ask(`Bunu hatırla: ${t}`)} />
      <ul className="home-list">
        {lists?.facts.map((f) => (
          <li key={f.id}>
            <div>{f.text}</div>
            <button
              onClick={() => {
                sendFrame({ type: 'necmi_forget', kind: 'fact', id: f.id })
                sendFrame({ type: 'home_get' })
              }}
            >
              SİL
            </button>
          </li>
        ))}
      </ul>
      {lists && !lists.facts.length && <p className="home-note">Kayıtlı not yok.</p>}
    </>
  )
}

const KEYS = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '%', '0', ',', '=']

function Calculator() {
  const [text, setText] = useState('')
  const [result, setResult] = useState('')
  useHomeFrame('calc', (d: { text?: string; error?: string }) => setResult(d.text ?? d.error ?? ''))
  const solve = () => {
    if (text.trim() && !sendFrame({ type: 'home_calc', text })) setResult('Köprü bağlantısı yok.')
  }
  const press = (k: string) => {
    if (k === '=') solve()
    else if (k === 'C') {
      setText('')
      setResult('')
    } else setText((t) => t + k)
  }
  return (
    <form className="home-calc" onSubmit={submit(solve)}>
      <input value={text} maxLength={200} placeholder="1.000.000 × 20%" aria-label="İşlem" onChange={(e) => setText(e.target.value)} autoFocus />
      <output>{result || '0'}</output>
      <div className="home-keys">
        {KEYS.map((k) => (
          <button key={k} type="button" className={/[÷×−+=]/.test(k) ? 'op' : ''} onClick={() => press(k)}>
            {k}
          </button>
        ))}
      </div>
    </form>
  )
}

function Hakedis({ ask }: Props) {
  const [amount, setAmount] = useState('')
  const [years, setYears] = useState('tek yıllık')
  const [extra, setExtra] = useState('')
  return (
    <form
      className="home-form"
      onSubmit={submit(() => {
        if (!/\d/.test(amount)) return
        ask(
          `hakedis-ihale-turkiye becerisini kullanarak hakediş hesabı yap. KDV hariç tutar: ${amount.trim()} TL. İş: ${years}.` +
            (extra.trim() ? ` Ek bilgi: ${extra.trim()}.` : '') +
            ' Kesintileri, KDV tevkifatını ve ödenecek tutarı tablo olarak ekrana koy.',
        )
      })}
    >
      <label>
        KDV hariç hakediş tutarı (TL)
        <input value={amount} inputMode="decimal" maxLength={30} placeholder="1.000.000,00" onChange={(e) => setAmount(e.target.value)} autoFocus />
      </label>
      <label>
        İşin süresi
        <select value={years} onChange={(e) => setYears(e.target.value)}>
          <option value="tek yıllık">Aynı yıl içinde bitiyor</option>
          <option value="yıllara sari">Yıllara sari</option>
        </select>
      </label>
      <label>
        Ek bilgi (isteğe bağlı)
        <input value={extra} maxLength={300} placeholder="örneğin avans kesintisi yüzde 10" onChange={(e) => setExtra(e.target.value)} />
      </label>
      <button type="submit">HESAPLA</button>
      <p className="home-note">Sonuç ön hesaptır; imzadan önce güncel mevzuatla karşılaştırın.</p>
    </form>
  )
}

const LAWS = [
  { name: '4734 · Kamu İhale Kanunu', skill: 'kamu-ihale-kanunu-4734' },
  { name: '4735 · Sözleşmeler Kanunu ve yapım yönetmeliği', skill: 'yapim-ihale-mevzuati-4735-ve-uygulama-yonetmeligi' },
  { name: 'Yapım İşleri Genel Şartnamesi', skill: 'yapim-isleri-genel-sartnamesi' },
]

function Law({ ask }: Props) {
  const [law, setLaw] = useState(LAWS[0].skill)
  return (
    <>
      <div className="home-choices">
        {LAWS.map((l) => (
          <button key={l.skill} className={l.skill === law ? 'on' : ''} onClick={() => setLaw(l.skill)}>
            {l.name}
          </button>
        ))}
      </div>
      <AskLine hint="Sorunuz" button="SOR" onAsk={(t) => ask(`${law} becerisini kullanarak yanıtla: ${t}`)} />
    </>
  )
}

function Gemini({ lists, ask, openSettings }: Props) {
  if (!lists) return <p className="home-note">Yükleniyor…</p>
  if (lists.geminiKey) {
    return (
      <>
        <AskLine hint="Gemini’ye sorunuz" button="SOR" onAsk={(t) => ask(`Gemini'ye sor: ${t}`)} />
        <p className="home-note">Yazdığınız soru Google’a gider; hakediş ve ihale bilgisi yazmayın.</p>
      </>
    )
  }
  return (
    <>
      <p className="home-note">
        Gemini anahtarı henüz eklenmemiş. aistudio.google.com adresinde “Get API key” ile anahtar alın, sonra Ayarlar’daki GENEL
        sekmesine yapıştırın.
      </p>
      <button onClick={() => openSettings('GENEL')}>AYARLARI AÇ</button>
    </>
  )
}

function SystemInfo() {
  const [s, setS] = useState<System | null>(null)
  useHomeFrame('system', setS as (d: never) => void)
  useEffect(() => {
    const ask = () => sendFrame({ type: 'home_system' })
    ask()
    const id = setInterval(ask, 5000)
    return () => clearInterval(id)
  }, [])
  if (!s) return <p className="home-note">Ölçülüyor…</p>
  const bar = (name: string, value: number, note: string) => (
    <div className="home-bar" key={name}>
      <span>{name}</span>
      <i>
        <b style={{ width: `${value}%` }} />
      </i>
      <span>%{value}</span>
      <small>{note}</small>
    </div>
  )
  return (
    <>
      {s.battery !== null && bar('Pil', s.battery, s.charging ? 'şarjda' : 'pilde')}
      {bar('İşlemci', s.cpu, '')}
      {bar('Bellek', s.ram, s.ramText)}
      {s.disk !== null && bar('Disk', s.disk, s.diskText)}
      <p className="home-note">Bilgisayar {s.hours} saattir açık.</p>
    </>
  )
}

function Apps({ ask }: Props) {
  const [names, setNames] = useState<string[] | null>(null)
  useHomeFrame('apps', setNames as (d: never) => void)
  useEffect(() => {
    sendFrame({ type: 'home_apps' })
  }, [])
  return <Picker items={names && names.map((name) => ({ name }))} hint="Uygulama ara" button="AÇ" onPick={(a) => ask(`${a.name} uygulamasını aç`)} />
}

function TaskFor({ title, onBack, onAsk }: { title: string; onBack: () => void; onAsk: (t: string) => void }) {
  return (
    <>
      <p className="home-note">
        <b>{title}</b> ne yapsın?
      </p>
      <AskLine hint="Örneğin: şu sözleşme maddesini değerlendir…" button="BAŞLAT" onAsk={onAsk} />
      <button onClick={onBack}>LİSTEYE DÖN</button>
    </>
  )
}

function Skills({ lists, ask }: Props) {
  const [chosen, setChosen] = useState<string | null>(null)
  if (chosen) return <TaskFor title={chosen} onBack={() => setChosen(null)} onAsk={(t) => ask(`${chosen} becerisini kullan: ${t}`)} />
  return (
    <Picker
      items={lists?.skills ?? null}
      hint="Beceri ara"
      button="KULLAN"
      onPick={(s) => setChosen(s.name)}
      badge={(s) => s.limited && <em>sınırlı</em>}
    />
  )
}

function Agents({ lists, ask }: Props) {
  const [chosen, setChosen] = useState<string | null>(null)
  if (chosen) return <TaskFor title={chosen} onBack={() => setChosen(null)} onAsk={(t) => ask(`${chosen} ajanına şunu yaptır: ${t}`)} />
  return <Picker items={lists?.agents ?? null} hint="Ajan ara" button="GÖREV VER" onPick={(a) => setChosen(a.name)} />
}

export const PANELS: Record<string, (p: Props) => ReactNode> = {
  hatirlatici: (p) => <Reminders {...p} />,
  notlar: (p) => <Notes {...p} />,
  hesap: () => <Calculator />,
  hakedis: (p) => <Hakedis {...p} />,
  mevzuat: (p) => <Law {...p} />,
  beceriler: (p) => <Skills {...p} />,
  ajanlar: (p) => <Agents {...p} />,
  gemini: (p) => <Gemini {...p} />,
  sistem: () => <SystemInfo />,
  uygulamalar: (p) => <Apps {...p} />,
  youtube: (p) => <AskLine hint="Ne çalayım?" button="ÇAL" onAsk={(t) => p.ask(`YouTube'da ${t} çal`)} />,
}
