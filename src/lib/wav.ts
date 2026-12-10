/** Any recording the browser can decode, as the 16 kHz mono WAV Whisper wants. */
export async function toWav(blob: Blob): Promise<Blob> {
  const RATE = 16_000
  // Decoding in an OfflineAudioContext resamples to its rate and, unlike a
  // live context, does not count against the browser's limit.
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer())
  const mix = new OfflineAudioContext(1, Math.max(1, decoded.length), RATE)
  const src = mix.createBufferSource()
  src.buffer = decoded
  src.connect(mix.destination)
  src.start()
  const pcm = (await mix.startRendering()).getChannelData(0)

  const view = new DataView(new ArrayBuffer(44 + pcm.length * 2))
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + pcm.length * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true)
  }
  return new Blob([view.buffer], { type: 'audio/wav' })
}
