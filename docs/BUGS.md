# JARVIS Phase 0 — Bug Log

Tracked during the Phase 0 bug sweep on branch `stark/phase-0` (Windows, Node 26).
Every fixed bug was reproduced first; items that did not reproduce were left
unchanged and marked `unconfirmed`.

---

## Confirmed & Fixed

### 1. Local Windows image paths rejected by frontend routing and `/file`
- **Status:** Fixed (`6086dcd`) · Tested in `test/windows-paths.test.mjs`
- **Steps to reproduce:**
  1. Pass `C:\Users\vijay\shot.png`, `C:/Users/vijay/shot.png`, or
     `file:///C:/Users/vijay/shot.png` to `sanitisePanelHtml`, `Blades.tsx`
     `viaBridge`, or `Orbits.tsx` `resolveSrc`.
  2. Request `/file?path=%2FC%3A%2FUsers%2Fvijay%2Fshot.png` (the form produced
     after stripping `file://` from `file:///C:/...`) on Windows.
- **Cause:** `DISK_PATH` in `src/ui/sanitise.ts`, `src/ui/Blades.tsx`, and
  `src/scene/Orbits.tsx` only matched POSIX roots (`/Users/...`, `/tmp/...`),
  `ALLOWED_URI_REGEXP` in `sanitise.ts` stripped bare drive-letter `src` values,
  and `/file` on Windows passed `/C:/...` directly to `realpath()`.
- **Fix:** Added a shared pure helper `src/lib/mediaPath.ts` (`localDiskPath`,
  `bridgeFileUrl`, `PANEL_ALLOWED_URI_REGEXP`) used by all three components, and
  normalised leading `/C:/` paths on Windows in `bridge/server.mjs` `/file`
  without widening `FILE_ROOTS`.

### 2. Unhandled `WebSocketServer` `'error'` crash on occupied port (`EADDRINUSE`)
- **Status:** Fixed (`bbaaf87`) · Tested in `test/bridge-shutdown.test.mjs`
- **Steps to reproduce:**
  1. Hold port `8787` (or any `JARVIS_BRIDGE_PORT`) with another listener.
  2. Run `node bridge/server.mjs`.
  3. Observe Node crashing with `Error: listen EADDRINUSE` /
     `Emitted 'error' event on WebSocketServer instance` instead of printing the
     plain `[jarvis] port ... is already in use` message.
- **Cause:** `new WebSocketServer({ server })` registers a `server.on('error')`
  listener that forwards errors to `wss` before `bridge/server.mjs` attached its
  own `server.on('error')` handler, and `wss` had no `'error'` listener.
- **Fix:** Attached `server.on('error')` before constructing `WebSocketServer`
  and added a `wss.on('error')` handler in `bridge/server.mjs`.

### 3. Pending bridge capture timers leaked on client disconnect & missing shutdown handler
- **Status:** Fixed (`eb32df7`) · Tested in `test/bridge-shutdown.test.mjs`
- **Steps to reproduce:**
  1. Trigger a `capture` request (`look` / `watch`, timeout up to 45 s).
  2. Close the browser WebSocket before a `reply` arrives.
  3. Observe `waiting` timers staying alive and promises remaining unsettled
     until the 20–45 s timeout expires. Also note `bridge/server.mjs` had no
     `SIGINT`/`SIGTERM` handler to close open sessions and the HTTP server.
- **Cause:** `waiting` in `bridge/server.mjs` did not store `reject` and
  `socket.on('close')` never cleared or rejected pending entries.
- **Fix:** Extracted `bridge/pending.mjs` (`createPendingRequests`), aborted and
  cleared all pending timers in `socket.on('close')`, and added graceful
  `SIGINT`/`SIGTERM` shutdown in `bridge/server.mjs`.

### 4. Browser WebSocket reconnect stops after the first failed retry (500 ms)
- **Status:** Fixed (`2bcf43b`) · Tested in `test/bridge-reconnect.test.mjs`
- **Steps to reproduce:**
  1. Connect the face to the bridge.
  2. Stop the bridge for ~1 second (longer than the first 500 ms retry) and
     restart it on the same port.
  3. Observe the client stays disconnected (`states: ['open', 'lost']`) and
     never fires retries 2–6 of `RECONNECT_DELAYS`.
- **Cause:** `scheduleReconnect()` ran `void connect().catch(() => {})` and
  relied on `ws.onclose` to schedule the next attempt — but a failed dial never
  sets `socket = ws`, so `if (socket === ws)` in `ws.onclose` was false and no
  further retry was scheduled.
- **Fix:** Chained `scheduleReconnect()` in the `.catch()` of the reconnect
  dial, cleared `reconnectTimer` on `ws.onopen`, and added `disconnect()` for
  clean teardown.

### 5. Browser voice path leaks held utterance fragments across stand-down
- **Status:** Fixed (`bdc270e`) · Tested in `test/voice.test.mjs`
- **Steps to reproduce:**
  1. Using browser `SpeechRecognition` (no ElevenLabs key), say an incomplete
     phrase ending on a continuation word (e.g. `"what is the weather in"`).
  2. Stand JARVIS down (Escape or idle timeout → `mode === 'wake'`), then wake
     him again within `CONTINUE_MS` (1.6 s) and say `"open my calendar."`.
  3. Observe `onUtterance` receives `"what is the weather in open my calendar."`.
- **Cause:** Unlike `startElevenVoice`, `startBrowserVoice` never cancelled
  `assemble` when `mode` returned to `'wake'` or `'deaf'`.
- **Fix:** Cancelled `assemble` in `startBrowserVoice` on `'wake'`/`'deaf'`
  results and guarded `assemble`'s `emit` callback against firing after stand-down.
  (`isBargeIn`, `BARGE_IN`, and `isEcho` behaviour was left completely unchanged
  and covered with regression tests in `test/voice.test.mjs`.)

### 6. TTS leaks Web Audio nodes per cloud sentence and native `keepalive` timer on dropped `cancel()`
- **Status:** Fixed (`8bef482`) · Tested in `test/tts.test.mjs`
- **Steps to reproduce:**
  1. Speak 3 sentences through the cloud/blob audio path (`playUrl`). Observe
     6 nodes (`MediaElementAudioSourceNode` + `AnalyserNode` per sentence)
     remain connected to the singleton `outCtx`.
  2. Start a native `speechSynthesis` utterance and call `speaker.cancel()` on
     a browser where `speechSynthesis.cancel()` drops `onend`/`onerror`. Observe
     the 5 s `keepalive` interval (`pause()`/`resume()`) and `rAF` loop stay
     running.
- **Cause:** `playUrl()` never disconnected its Web Audio nodes in `finish()`,
  and `cancel()` did not invoke the active utterance/audio `finish()` directly.
- **Fix:** Disconnected `sourceNode` and `analyserNode` in `playUrl`'s
  `finish()` and invoked `finishNative?.()` / `finishAudio?.()` inside
  `speaker.cancel()`.

### 7. Blade drag/resize leaks `window` pointer listeners if unmounted mid-grab
- **Status:** Fixed (`d79ee09`)
- **Steps to reproduce:**
  1. Start dragging a blade header or resizing from its grip (`grab()`).
  2. Unmount the blade before `pointerup` (e.g. press `X` or start a new turn
     that calls `clearBlades()`).
  3. Observe `pointermove`, `pointerup`, and `pointercancel` remain attached to
     `window`.
- **Cause:** `Card` in `src/ui/Blades.tsx` registered window listeners inside
  `grab()` without tracking cleanup on component unmount.
- **Fix:** Stored the active cleanup callback in `stopGrab` ref and invoked it
  on unmount and before starting any new grab.

### 8. Idle timers keep firing in `GestureGuide` and `Suggestions`
- **Status:** Fixed (`88f6279`)
- **Steps to reproduce:**
  1. Enable hand gestures (`G`) and pinch once: `GestureGuide` hides after
     1.4 s, but its 250 ms `setInterval` continues firing until hands are
     disabled; toggling `G` off and back on within 1.4 s lets the stale
     `setTimeout` immediately hide the re-opened guide.
  2. Complete one conversation turn: `Suggestions` returns `null`, but its
     4.2 s `setInterval` continues updating state forever.
- **Cause:** Neither component cleared its timer once its condition became false
  or stored the dismiss `setTimeout` id for cleanup.
- **Fix:** Cleared `GestureGuide`'s interval on first pinch and cleared both
  interval and dismiss timeout in effect cleanup; gated `Suggestions`'s interval
  on `phase === 'dormant' && turns.length === 0`.

### 9. Async `ignite()` in `App.tsx` can finish after unmount and music is not stopped
- **Status:** Fixed (`a3c98d6`)
- **Steps to reproduce:**
  1. Click INITIALISE and unmount `App` (e.g. Vite HMR reload) during the 9.2 s
     boot sequence.
  2. Observe `ignite()` resumes after the timeout and starts an untracked voice
     loop, and `music` audio elements keep playing.
- **Cause:** No `unmounted` ref guard after awaits in `ignite()` and no
  `music.stopAll()` in the unmount cleanup.
- **Fix:** Added an `unmounted` ref checked across `ignite()`'s async stages
  (stopping `startedVoice` if unmount raced `startVoice()`) and called
  `music.stopAll()` on unmount.

---

## Unconfirmed (Repro attempted; no code changed)

### A. Streaming media proxy `req.on('close')` premature abort on Node 26
- **Status:** Unconfirmed (not reproducible on Node 26.13.0)
- **Check performed:** Simulated `proxyRemote`'s async `openRemote` + `req.on('close')`
  handling on Node 26.13.0 for both completed GET streams and mid-stream client
  aborts.
- **Result:** On a GET request whose `req` stream is not consumed, `req.on('close')`
  did **not** fire until after `res.end()` (`writableEnded === true`), and it
  **did** fire promptly (`writableEnded === false`) when the client aborted mid-stream.
  No code change made.

### B. Windows orphan child processes left by `scripts/start.mjs`
- **Status:** Unconfirmed in automated spawn/kill repros (interactive Ctrl-C in
  PowerShell not directly testable in automation)
- **Check performed:**
  1. Spawned `scripts/start.mjs` with `JARVIS_BRIDGE_PORT=18789` and
     `PORT=15179`, verified both ports listening, killed `start.mjs`, and probed
     both ports after 800 ms — both were closed.
  2. Spawned a grandchild TCP server under a child process and sent
     `child.kill('SIGTERM')` on Windows Node 26.13.0 — grandchild PID exited
     automatically.
  3. Triggered `start.mjs` sibling shutdown via `EADDRINUSE` on the bridge —
     Vite exited cleanly and port `15181` was freed.
- **Result:** No orphaned `node` processes reproduced. Interactive PowerShell
  Ctrl-C should still be sanity-checked manually.

---

## Deferred to Phase 1

- **Idle / hidden-tab 3D rendering (`Scene.tsx`, `App.tsx`, `Pointer.tsx`):**
  Chrome already throttles/pauses `requestAnimationFrame` in hidden tabs; the
  real CPU/battery win is capping frame rate, trimming particles/post-processing,
  and pausing the render loop after idle while visible — scheduled for Phase 1.
