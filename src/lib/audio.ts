/**
 * A single shared microphone stream plus an analyser, so the reactor can pulse
 * with the user's voice. Opening the mic more than once causes Chrome to drop
 * the earlier stream, so everything that needs audio goes through here.
 */

let stream: MediaStream | null = null
let ctx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let buf: Uint8Array | null = null

const MIC_KEY = 'necmi.mic'

/** The microphone chosen in settings, or '' for the system default. */
export function micId(): string {
  return localStorage.getItem(MIC_KEY) ?? ''
}

/** Store the choice and let go of the current microphone. */
export function setMicId(id: string): void {
  if (id) localStorage.setItem(MIC_KEY, id)
  else localStorage.removeItem(MIC_KEY)
  resetMic()
}

/** Forget the open stream so the next getMic() opens a fresh one. */
export function resetMic(): void {
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  analyser = null
  buf = null
  void ctx?.close().catch(() => {})
  ctx = null
}

export async function getMic(): Promise<MediaStream> {
  if (stream) return stream
  const audio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  }
  const id = micId()
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: id ? { ...audio, deviceId: { exact: id } } : audio,
    })
  } catch (err) {
    // The chosen microphone has been unplugged: use the default instead.
    const name = (err as DOMException)?.name
    if (!id || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) throw err
    stream = await navigator.mediaDevices.getUserMedia({ audio })
  }
  return stream
}

export async function startAnalyser(): Promise<void> {
  if (analyser) return
  const s = await getMic()
  ctx = new AudioContext()
  const src = ctx.createMediaStreamSource(s)
  analyser = ctx.createAnalyser()
  analyser.fftSize = 512
  analyser.smoothingTimeConstant = 0.75
  src.connect(analyser)
  buf = new Uint8Array(analyser.frequencyBinCount)
}

/** 0..1 loudness. Returns 0 before the analyser is up. */
export function micLevel(): number {
  if (!analyser || !buf) return 0
  analyser.getByteFrequencyData(buf as Uint8Array<ArrayBuffer>)
  let sum = 0
  // Skip the lowest bins — they're mostly rumble and mains hum.
  for (let i = 4; i < buf.length; i++) sum += buf[i]
  const avg = sum / (buf.length - 4) / 255
  // Voice sits low in this range; stretch it so the visuals actually move.
  return Math.min(1, avg * 3.2)
}

/** Analyser fed from an <audio> element, so the orb reacts while JARVIS talks. */
export function attachOutputAnalyser(el: HTMLAudioElement): () => number {
  const c = new AudioContext()
  const src = c.createMediaElementSource(el)
  const a = c.createAnalyser()
  a.fftSize = 512
  a.smoothingTimeConstant = 0.7
  src.connect(a)
  a.connect(c.destination)
  const b = new Uint8Array(a.frequencyBinCount)
  return () => {
    a.getByteFrequencyData(b as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (let i = 2; i < b.length; i++) sum += b[i]
    return Math.min(1, sum / (b.length - 2) / 255 * 3)
  }
}
