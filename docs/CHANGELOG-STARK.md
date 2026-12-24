# JARVIS — Stark Upgrade Changelog

## Phase 0 — Bug sweep (`stark/phase-0`)

### What changed
- **Bridge CLI test harness (`scripts/ask.mjs`):** Connects to the local bridge
  WebSocket the same way `src/lib/bridge.ts` does, prints every incoming frame
  and the final answer, replies safely to `capture` frames, and supports
  `--followup` and `--interrupt-after` for testing multi-turn and barge-in flows.
  Example in PowerShell:
  `node scripts/ask.mjs "What time is it?"`
- **Windows local image paths (`src/lib/mediaPath.ts`, `sanitise.ts`,
  `Blades.tsx`, `Orbits.tsx`, `bridge/server.mjs`):** Local Windows paths
  (`C:\...`, `C:/...`, `file:///C:/...`) now route through `/file?path=...` on
  panels, blades, and orbits without widening `FILE_ROOTS`.
- **Bridge startup & disconnect hygiene (`bridge/server.mjs`,
  `bridge/pending.mjs`):** Fixed `WebSocketServer` throwing an unhandled
  `'error'` stack trace on `EADDRINUSE` instead of printing the plain
  `[jarvis] port ... is already in use` line; cleared/rejected pending capture
  timers on socket close; added `SIGINT`/`SIGTERM` clean shutdown.
- **WebSocket auto-reconnect (`src/lib/bridge.ts`):** Fixed reconnect backoff
  stopping after the first failed 500 ms retry; the client now walks the full
  backoff schedule and reconnects cleanly when the bridge restarts.
- **Voice held-fragment cleanup & self-hearing tests (`src/lib/voice.ts`,
  `test/voice.test.mjs`):** Browser speech recognition now discards held
  incomplete fragments when standing down to `wake`/`deaf`, while keeping
  `isBargeIn`, `BARGE_IN`, and `isEcho` behaviour unchanged and covered by tests.
- **Long-session resource leaks (`src/lib/tts.ts`, `src/ui/Blades.tsx`,
  `src/ui/GestureGuide.tsx`, `src/ui/Suggestions.tsx`, `src/App.tsx`):**
  Disconnected per-sentence Web Audio nodes in `tts.ts`, cleared native TTS
  `keepalive`/`rAF` on `cancel()` even if Chromium swallows `onend`/`onerror`,
  cleaned up blade `window` pointer listeners on unmount, stopped idle timers in
  `GestureGuide` and `Suggestions`, and guarded async `App` boot on unmount.
- **Bug log:** Documented all confirmed fixes, unconfirmed suspects, and items
  deferred to Phase 1 in `docs/BUGS.md`.

### Three voice commands to try
1. *"Hey Jarvis, what's the weather in Dublin today?"* — then while he answers,
   say *"Jarvis"* or *"stop"* to verify barge-in and self-hearing protection.
2. *"Hey Jarvis, search the web for the latest Irish Rail news and put it on a
   blade."* — drag/resize the blade and press **X** to close it.
3. Stop `npm run bridge` for 2–3 seconds and restart it while the HUD is open,
   then say *"Hey Jarvis, are you back online?"* to verify automatic reconnect.

### Known limits
- Live microphone/speaker acoustics, 30-minute Chrome Task Manager memory
  soak, interactive PowerShell Ctrl-C, and a live Claude turn through the bridge
  require manual verification on the laptop (not exercised in headless automation).
- Idle-but-visible 3D rendering cost is intentionally left for Phase 1
  (low-power mode).
