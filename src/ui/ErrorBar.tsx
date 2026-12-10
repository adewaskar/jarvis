import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { isConnected, warmBridge } from '../lib/bridge'

/**
 * The bar across the top: what is wrong, in a few words, for as long as it is
 * wrong. Lasting problems clear when they are fixed; one-off errors time out.
 * Microphone recovery lives in App, which owns the voice loop.
 */

type Kind = 'geminiKey' | 'geminiQuota' | 'geminiFail' | 'bridge' | 'mic' | 'auth' | 'quota' | 'other'

const TITLE: Record<Kind, string> = {
  geminiKey: 'GEMINI ANAHTARI YOK',
  geminiQuota: 'GEMINI KOTA DOLDU',
  geminiFail: 'GEMINI YANIT VERMEDİ',
  bridge: 'KÖPRÜ BAĞLANTISI YOK',
  mic: 'MİKROFON BULUNAMADI',
  auth: 'CLAUDE OTURUMU YOK',
  quota: 'KOTA DOLDU',
  other: 'HATA',
}

function kindOf(error: string): Kind {
  if (error.startsWith('Claude oturumu')) return 'auth'
  if (error.startsWith('Claude kotası')) return 'quota'
  if (error.startsWith('Gemini anahtarı')) return 'geminiKey'
  if (error.startsWith('Gemini kotası')) return 'geminiQuota'
  if (error.startsWith('Gemini')) return 'geminiFail'
  if (error.startsWith('Mikrofon')) return 'mic'
  if (/sunucu|bağlantı/i.test(error) && !isConnected()) return 'bridge'
  return 'other'
}

export function ErrorBar() {
  const error = useStore((s) => s.error)
  const phase = useStore((s) => s.phase)
  const [online, setOnline] = useState(navigator.onLine)

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])

  const kind = error ? kindOf(error) : null
  const started = phase !== 'offline'
  const answering = phase === 'speaking'

  useEffect(() => {
    if (!error || !kind) return
    // Only if it is still the same error; a newer one has its own clock.
    const clear = () => {
      if (useStore.getState().error === error) useStore.getState().setError(null)
    }
    if (kind === 'bridge') {
      const id = setInterval(() => {
        if (isConnected()) clear()
        else void warmBridge().then(clear, () => {})
      }, 3000)
      return () => clearInterval(id)
    }
    if ((kind === 'other' || kind.startsWith('gemini')) && started) {
      const id = setTimeout(clear, 10_000)
      return () => clearTimeout(id)
    }
    // An answer arriving is proof that both the login and the quota are fine.
    if ((kind === 'auth' || kind === 'quota') && answering) clear()
  }, [error, kind, started, answering])

  if (!online) {
    return (
      <div className="err-bar" role="alert">
        <b>İNTERNET YOK</b> Bağlantı gelince kendiliğinden düzelir.
      </div>
    )
  }
  if (!error || !kind) return null
  return (
    <div className="err-bar" role="alert">
      <b>{/izni verilmedi/.test(error) && kind === 'mic' ? 'MİKROFON İZNİ YOK' : TITLE[kind]}</b> {error}
    </div>
  )
}
