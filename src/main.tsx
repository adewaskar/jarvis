import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

/**
 * @react-three/fiber (9.x, including the latest stable) still creates a
 * THREE.Clock, which three now deprecates in favour of THREE.Timer. It is a
 * library-internal notice we cannot act on, and it landed in the log panel on
 * every load. Drop exactly that one message; remove this once fiber 10 ships.
 */
const warn = console.warn.bind(console)
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === 'string' && args[0].startsWith('THREE.Clock: This module has been deprecated')) return
  warn(...args)
}

// Deliberately no StrictMode: its double-invoked effects would open the
// microphone and arm the wake-word engine twice, and the second subscription
// steals the audio stream from the first.
createRoot(document.getElementById('root')!).render(<App />)
