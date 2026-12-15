import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { sendFrame, watchFolderNote, watchGeminiNote, watchNecmi, isConnected, type NecmiState } from '../lib/bridge'
import { listenerLabel, caps, prefersBrowserStt, setPrefersBrowserStt, usesBridgeStt } from '../lib/capabilities'
import { micId, micLevel, setMicId, startAnalyser } from '../lib/audio'
import {
  candidateVoices,
  createSpeaker,
  currentVoiceName,
  setSpeechRate,
  setVoiceByName,
  speechRate,
} from '../lib/tts'

/**
 * The settings panel: the gear, or Ctrl + comma.
 *
 * Voice and microphone choices belong to this browser, so they live in
 * localStorage. The name, the location and the memories belong to the
 * assistant, so they live with the bridge and arrive over the socket.
 */

export const VERSION = '1.0'
/** App listens for this and reopens the microphone and the voice loop. */
export const MIC_EVENT = 'necmi:mic'

const TABS = ['GENEL', 'SES', 'HAFIZA', 'HAKKINDA'] as const
type Tab = (typeof TABS)[number]


export function Settings() {
  const phase = useStore((s) => s.phase)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('GENEL')
  const [state, setState] = useState<NecmiState | null>(null)

  useEffect(() => watchNecmi(setState), [])
  useEffect(() => {
    if (open) sendFrame({ type: 'necmi_get' })
  }, [open])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const onOpen = (e: Event) => {
      const wanted = (e as CustomEvent<Tab>).detail
      if (TABS.includes(wanted)) setTab(wanted)
      setOpen(true)
    }
    window.addEventListener('necmi:settings', onOpen)
    return () => window.removeEventListener('necmi:settings', onOpen)
  }, [])

  if (phase === 'offline' || phase === 'boot') return null

  return (
    <>
      <button className="gear-btn" onClick={() => setOpen((o) => !o)} title="Ayarlar (Ctrl + ,)">
        ⚙ AYARLAR
      </button>
      {open && (
        <div className="set-overlay" onClick={() => setOpen(false)}>
          <div
            className="set-box"
            role="dialog"
            aria-label="Ayarlar"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false)
              // Ctrl+, still has to reach the window; everything else is ours,
              // or Space on a button would also wake the assistant.
              if (!e.ctrlKey) e.stopPropagation()
            }}
          >
            <div className="set-head">
              <nav className="set-tabs">
                {TABS.map((t) => (
                  <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>
                    {t}
                  </button>
                ))}
              </nav>
              <button className="set-x" onClick={() => setOpen(false)} aria-label="Kapat">
                ×
              </button>
            </div>
            {tab === 'GENEL' && !state && <p className="set-note">Ayarlar yükleniyor…</p>}
            {tab === 'GENEL' && state && (
              <>
                <General {...state.settings} />
                <Folder folder={state.settings.folder} />
                <Gemini {...state.gemini} />
              </>
            )}
            {tab === 'SES' && <Audio />}
            {tab === 'HAFIZA' && state && <Memory state={state} />}
            {tab === 'HAKKINDA' && <About />}
          </div>
        </div>
      )}
    </>
  )
}

function Folder({ folder }: { folder: string }) {
  const [path, setPath] = useState(folder)
  const [note, setNote] = useState('')
  useEffect(() => watchFolderNote(setNote), [])
  return (
    <form
      className="set-body set-section"
      onSubmit={(e) => {
        e.preventDefault()
        if (!sendFrame({ type: 'necmi_folder', folder: path.trim() })) setNote('Köprü bağlantısı yok.')
      }}
    >
      <label>
        NECMİ’NİN OKUYABİLECEĞİ KLASÖR
        <input value={path} maxLength={260} placeholder="boş: hiçbir klasör" onChange={(e) => setPath(e.target.value)} />
      </label>
      <p className="set-note">
        Necmi bu klasörü yalnızca okur. Hakediş klasörünü değil, ayrı bir kopya klasör seçin. Metin ve PDF okuyabilir.
      </p>
      <button type="submit">KLASÖRÜ KAYDET</button>
      {note && <p className="set-note">{note}</p>}
    </form>
  )
}

function General({ userName, location }: NecmiState['settings']) {
  const [name, setName] = useState(userName)
  const [place, setPlace] = useState(location)
  const [saved, setSaved] = useState('')
  return (
    <form
      className="set-body"
      onSubmit={(e) => {
        e.preventDefault()
        setSaved(
          sendFrame({ type: 'necmi_settings', userName: name.trim(), location: place.trim() })
            ? 'Kaydedildi. İsim ve konum bir sonraki açılışta sohbete yansır.'
            : 'Kaydedilemedi: köprü bağlantısı yok.',
        )
      }}
    >
      <label>
        ASİSTANIN ADI
        <input value="Necmi" disabled />
      </label>
      <label>
        SİZİN ADINIZ
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        KONUM (hava durumu için şehir ya da semt)
        <input value={place} maxLength={80} placeholder="örneğin Kadıköy" onChange={(e) => setPlace(e.target.value)} />
      </label>
      <button type="submit">KAYDET</button>
      {saved && <p className="set-note">{saved}</p>}
    </form>
  )
}

function Gemini({ mode, model, hasKey }: NecmiState['gemini']) {
  const [key, setKey] = useState('')
  const [name, setName] = useState(model)
  const [note, setNote] = useState('')
  useEffect(() => watchGeminiNote(setNote), [])
  const send = (frame: Record<string, unknown>, wait = '') =>
    setNote(sendFrame(frame) ? wait : 'Köprü bağlantısı yok.')
  return (
    <div className="set-body set-section">
      <label>
        MODEL
        <select
          value={mode}
          onChange={(e) => send({ type: 'gemini_settings', model: e.target.value, geminiModel: name.trim() })}
        >
          <option value="claude">Claude</option>
          <option value="gemini">Gemini</option>
        </select>
      </label>
      <p className="set-note">
        Gemini seçiliyken sorularınızın metni Google’a gider ve ücretsiz sürümde ürün geliştirmede kullanılabilir; hakediş ve ihale bilgilerini söylemeyin. Hatırlatma,
        mesaj ve uygulama açma gibi işleri yine Claude yapar. Tek soru için: “Gemini’ye sor …”
      </p>
      <label>
        GEMINI (Google) API ANAHTARI
        <input
          type="password"
          autoComplete="off"
          value={key}
          placeholder={hasKey ? '•••••••• kayıtlı' : 'anahtar yok'}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <label>
        GEMINI MODELİ (boş bırakırsanız varsayılan)
        <input
          value={name}
          maxLength={40}
          placeholder="gemini-3.8-flash"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() !== model && send({ type: 'gemini_settings', model: mode, geminiModel: name.trim() })}
        />
      </label>
      <div className="set-tabs">
        <button
          disabled={!key.trim()}
          onClick={() => {
            send({ type: 'gemini_key', key: key.trim() }, 'Kaydediliyor…')
            setKey('')
          }}
        >
          ANAHTARI KAYDET
        </button>
        <button onClick={() => send({ type: 'gemini_test' }, 'Deneniyor…')}>DENE</button>
        {hasKey && <button onClick={() => send({ type: 'gemini_key', key: '' })}>ANAHTARI SİL</button>}
      </div>
      {note && <p className="set-note">{note}</p>}
    </div>
  )
}

function Audio() {
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [mic, setMic] = useState(micId())
  const [voice, setVoice] = useState(currentVoiceName())
  const [rate, setRate] = useState(speechRate())
  const [testing, setTesting] = useState(false)
  const [byBrowser, setByBrowser] = useState(prefersBrowserStt())

  useEffect(() => {
    const list = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((d) => setMics(d.filter((x) => x.kind === 'audioinput' && x.deviceId !== 'default' && x.deviceId !== 'communications')))
        .catch(() => setMics([]))
    list()
    navigator.mediaDevices?.addEventListener('devicechange', list)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', list)
  }, [])

  const sample = () => {
    const s = createSpeaker()
    s.say('Ben Necmi. Sesim böyle geliyor efendim.')
    void s.end()
  }

  return (
    <div className="set-body">
      <label>
        MİKROFON
        <select
          value={mic}
          onChange={(e) => {
            setMic(e.target.value)
            setMicId(e.target.value)
            window.dispatchEvent(new Event(MIC_EVENT))
          }}
        >
          <option value="">Windows varsayılanı</option>
          {mics.map((m) => (
            <option key={m.deviceId} value={m.deviceId}>
              {m.label || 'Mikrofon'}
            </option>
          ))}
        </select>
      </label>
      {!usesBridgeStt() && (
        <p className="set-note">
          Seçim ses göstergesi içindir. Tarayıcının konuşma tanıması her zaman Windows’un varsayılan mikrofonunu dinler.
        </p>
      )}
      <label>
        SES TANIMA
        <select
          value={byBrowser ? 'browser' : 'whisper'}
          onChange={(e) => {
            const on = e.target.value === 'browser'
            setPrefersBrowserStt(on)
            setByBrowser(on)
            window.dispatchEvent(new Event(MIC_EVENT))
          }}
        >
          <option value="whisper">Whisper (tamamen yerel)</option>
          <option value="browser">Tarayıcı</option>
        </select>
      </label>
      <p className="set-note">
        Şu an dinleyen: {listenerLabel()}.
        {usesBridgeStt() && caps().engine === 'whisper'
          ? ' Sesiniz bilgisayardan çıkmaz.'
          : ' Sesiniz tanınmak üzere internete gönderilir.'}
      </p>
      <button onClick={() => setTesting((t) => !t)}>{testing ? 'TESTİ BİTİR' : 'MİKROFONU DENE'}</button>
      {testing && <MicTest />}
      <label>
        SES
        <select
          value={voice}
          onChange={(e) => {
            setVoiceByName(e.target.value)
            setVoice(e.target.value)
            useStore.getState().setVoice(e.target.value)
            sample()
          }}
        >
          {candidateVoices().map((v) => (
            <option key={v.name} value={v.name}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        KONUŞMA HIZI · {rate.toFixed(2)}
        <input
          type="range"
          min="0.7"
          max="1.4"
          step="0.02"
          value={rate}
          onChange={(e) => {
            const r = Number(e.target.value)
            setRate(r)
            setSpeechRate(r)
          }}
        />
      </label>
      <button onClick={sample}>DİNLE</button>
    </div>
  )
}

/** Live level, plus whatever the running recogniser has made of the words. */
function MicTest() {
  const [level, setLevel] = useState(0)
  const [heard, setHeard] = useState('')
  const [problem, setProblem] = useState('')

  useEffect(() => {
    const from = Date.now()
    startAnalyser().catch(() => setProblem('Mikrofon açılamadı. Takılı ve izinli olduğunu kontrol edin.'))
    const id = setInterval(() => {
      setLevel(micLevel())
      const v = (window as unknown as { __voice?: { heard: string; heardAt: number } }).__voice
      if (v && v.heardAt > from) setHeard(v.heard)
    }, 80)
    return () => clearInterval(id)
  }, [])

  return (
    <div className="set-test">
      <div className="set-meter">
        <div style={{ width: `${Math.round(level * 100)}%` }} />
      </div>
      <p className="set-note">{problem || (heard ? `Duyduğum: “${heard}”` : 'Bir cümle söyleyin…')}</p>
    </div>
  )
}

function Memory({ state }: { state: NecmiState }) {
  const row = (kind: 'fact' | 'contact', id: string, text: string) => (
    <li key={id}>
      <span>{text}</span>
      <button onClick={() => sendFrame({ type: 'necmi_forget', kind, id })}>SİL</button>
    </li>
  )
  return (
    <div className="set-body">
      <div className="set-title">HATIRLADIKLARIM</div>
      {state.facts.length ? (
        <ul className="set-list">{state.facts.map((f) => row('fact', f.id, f.text))}</ul>
      ) : (
        <p className="set-note">Henüz bir şey yok. “Bunu hatırla” deyin.</p>
      )}
      <div className="set-title">KİŞİLER</div>
      {state.contacts.length ? (
        <ul className="set-list">{state.contacts.map((c) => row('contact', c.id, `${c.name} · ${c.phone}`))}</ul>
      ) : (
        <p className="set-note">Kayıtlı kişi yok.</p>
      )}
    </div>
  )
}

function About() {
  const [note, setNote] = useState('')
  const copy = () => {
    const w = window as unknown as Record<string, Record<string, unknown> | undefined>
    // Engine state only. What was said is nobody's business but the user's.
    const pick = (o: Record<string, unknown> | undefined, keys: string[]) =>
      Object.fromEntries(keys.map((k) => [k, o?.[k]]))
    const s = useStore.getState()
    const report = {
      surum: VERSION,
      sesTanima: listenerLabel(),
      kopru: isConnected(),
      internet: navigator.onLine,
      durum: s.phase,
      hata: s.error,
      kulak: pick(w.__voice, ['engine', 'running', 'sessions', 'lastError', 'wakes', 'accepted', 'restarts']),
      agiz: pick(w.__tts, ['engine', 'voice', 'spoken', 'started', 'failures', 'lastError']),
      tarayici: navigator.userAgent,
    }
    navigator.clipboard
      .writeText(JSON.stringify(report, null, 2))
      .then(() => setNote('Teşhis bilgisi panoya kopyalandı.'))
      .catch(() => setNote('Kopyalanamadı.'))
  }
  return (
    <div className="set-body">
      <div className="set-title">NECMİ {VERSION}</div>
      <p className="set-note">Türkçe sesli asistan.</p>
      <p className="set-note">Boşluk: konuş · Esc: sustur · F11: tam ekran · Ctrl + virgül: ayarlar · D: tanılama</p>
      <button onClick={copy}>TEŞHİS BİLGİSİNİ KOPYALA</button>
      {note && <p className="set-note">{note}</p>}
    </div>
  )
}
