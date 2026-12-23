# JARVIS — "Stark upgrade" task brief for the coding agent

Read this whole file before you change anything. Work one phase at a time, and
show Vijay your plan for a phase before you edit code for it.

## Who this is for

- **Owner:** Vijay. Windows laptop, PowerShell 5.1, Node 26, Chrome.
- **Repo:** `C:\Users\vijay\Source\jarvis`, branch `my-jarvis`.
  Fork: `vijaykumar-06/jarvis` (remote `origin`). Original: `adewaskar/jarvis` (remote `upstream`).
- **The laptop is short on memory and CPU.** Performance is a feature, not an afterthought.
- **Goal:** make JARVIS behave more like Tony Stark's — a dry, British, proactive
  assistant that briefs him, watches things for him, warns him, and runs
  "protocols" on command — without giving up the safety model this app has.

## How the app works (read the code before changing it)

`npm start` (`scripts/start.mjs`) runs two processes:

- **The brain — `bridge/server.mjs`.** Node, Claude Agent SDK, WebSocket on
  `127.0.0.1:8787`. The persona is the `PROMPT_CORE` text. Tools are in-process
  MCP servers: `bridge/ui.mjs`, `panels.mjs`, `chrome.mjs`, `vision.mjs`,
  registered near the `jarvis_ui` entry in `server.mjs`. Every tool call passes
  through `decideTool` in `bridge/policy.mjs`: **read-only by default**;
  `npm run bridge:writes` / `--writes` unlocks shell and file actions.
- **The face — Vite + React + three.js on `http://localhost:5173`.**
  `src/App.tsx` (app state and phases), `src/lib/voice.ts` (wake word,
  interruptions), `src/lib/tts.ts` (speech out), `src/lib/fillers.ts` (canned
  lines), `src/lib/bridge.ts` (the WebSocket client — the frame shapes live
  here), `src/ui/*` (HUD, panels, diagnostics), `src/scene/*` (3D reactor),
  `src/lib/hands.ts` (hand gestures), `src/lib/clap.ts` (clap to start).
- **Config:** browser settings are `VITE_*` in `src/config.ts`; bridge settings
  are `JARVIS_*` env vars. Both are documented in `.env.example` and `README.md`.
- **His name:** `USER_NAME` (`JARVIS_USER_NAME` / `VITE_USER_NAME`, default
  `Vijay`). JARVIS never says "sir".

## Ground rules

1. **Branches:** one branch per phase, made from `my-jarvis`: `stark/phase-0`,
   `stark/phase-1`, … Small commits with clear messages. Never push to `main`
   or `upstream`. Never force-push. Merging into `my-jarvis` is Vijay's call.
2. **Checks after every change — all must pass:**
   `npm test`, `npx tsc -b`, `npm run lint`, `npx vite build`.
   New bridge logic gets tests in `test/*.test.mjs` (`node:test`, no new test framework).
3. **Keep the safety model.**
   - Tools that only read are named `get_…`, `list_…`, `search_…` or `read_…`.
   - Anything that acts outside the HUD (opens a page or app, writes a file, runs
     a command, sends anything) goes through the **spoken-confirmation gate**
     from Phase 4 and is listed explicitly in `policy.mjs`.
   - Do not widen `FILE_ROOTS`, do not listen on anything but `127.0.0.1`, do not
     loosen the origin/host checks, do not make writes the default.
4. **Secrets** live only in `.env.local` (already gitignored). Never commit keys,
   tokens or personal data. Read `git diff` before every commit.
5. **Windows first.** Use `path.join`, no bash-only scripts, and give any
   commands for Vijay in PowerShell syntax.
6. **Do not undo these deliberate fixes** (commits `b4aaa4e` and `7a20386`):
   the `USER_NAME` setting; effort default `medium`; the Windows `~/.claude.json`
   project-key lookup; TTS stream error handling in `/tts`; the echo and
   interruption handling in `voice.ts` (`isBargeIn`, `BARGE_IN`) that stops
   JARVIS hearing himself through laptop speakers.
7. **Light dependencies.** Prefer Node and browser built-ins. Every new feature
   can be switched off with an env flag or `JARVIS_DISABLE`.
8. **Stop and ask Vijay before:** deleting files, changing the safety gate's
   defaults, adding anything that costs money, or touching any of his accounts.
9. **End of each phase:** add an entry to `docs/CHANGELOG-STARK.md` — what
   changed, three voice commands to try it, known limits — and update
   `README.md` and `.env.example` for any new setting.

---

## Phase 0 — Bug sweep (do this first)

**First build a test harness:** `scripts/ask.mjs "your question"` — connects to
the bridge WebSocket the way `src/lib/bridge.ts` does, sends one turn, prints
every frame and the final text. Microphones can't be driven in automation, so
this is how you test the brain in every later phase.

Then:

- Start the app, open `http://localhost:5173`, click INITIALISE. Watch the
  browser console and the bridge log. Press **D** for the diagnostics panel.
- Exercise: boot → wake → question → follow-up → interrupt with "Jarvis" or
  "stop" → panel open/close → long answer → web search → stop the bridge and
  restart it (does the face reconnect cleanly?) → Ctrl+C on Windows (are any
  `node` processes left holding ports 8787 or 5173?).
- Hunt for: unhandled promise rejections; timers and listeners not cleaned up
  when components unmount; WebSocket reconnect loops; memory that keeps growing
  over 30 minutes (Chrome Task Manager); the 3D render loop running while the
  tab is hidden.
- **Bugs Vijay has noticed:** _(Vijay: add what you've seen here before starting)_
  - …
- Verify the self-hearing fix still holds (JARVIS must not transcribe his own
  speech as Vijay's next question).

**Deliverable:** `docs/BUGS.md` — each bug with steps to reproduce, cause, and
status. Fix the confirmed ones, one commit each, with a test where the bug is in
logic that can be tested.

## Phase 1 — Low-power mode

- Cap the render rate (e.g. 30 fps), cut particle counts, turn off heavy
  post-processing, and **pause the render loop** when the tab is hidden or after
  60 s idle (resume on wake word or any input).
- Turn on by voice ("JARVIS, low power mode") via the existing `jarvis_ui`
  tools, by `VITE_LOW_POWER=1`, and automatically when
  `navigator.hardwareConcurrency <= 4` or `navigator.deviceMemory <= 8`.
- Measure Chrome's CPU for the tab at idle and while speaking, before and after;
  put the numbers in the changelog.

## Phase 2 — Morning briefing ("Good morning, Vijay")

Add `bridge/home.mjs` (copy the pattern of `bridge/ui.mjs`) with read-only tools:

- `get_time_and_date` — Europe/Dublin.
- `get_weather` — Open-Meteo (free, no key). Location from `JARVIS_HOME_LAT` /
  `JARVIS_HOME_LON`, default Dublin.
- `get_train_times` — Irish Rail realtime API, e.g.
  `http://api.irishrail.ie/realtime/realtime.asmx/getStationDataByCodeXML_WithNumMins?StationCode=…&NumMins=90`.
  Default station: Clondalkin/Fonthill — find its code with `getAllStationsXML`.
  Configurable with `JARVIS_HOME_STATION`. Parse the XML without a heavy
  library. If the API is down or slow, say so in one line; never hang the turn.
- Calendar and mail: **only** through the claude.ai connectors that already work
  with `JARVIS_ACCOUNT_CONNECTORS=1`. Do not build a separate Google sign-in.

Trigger on the first wake of the day or "JARVIS, brief me". Spoken part under
25 seconds; details on a HUD panel. Tone example:
"Good morning, Vijay. Six degrees and drizzle. Your 7:42 from Clondalkin is
running four minutes late, and you have two meetings before lunch."
Register the server next to `jarvis_ui`, add a short briefing section to the
prompt, and test the tools with mocked `fetch`.

## Phase 3 — Proactive alerts (JARVIS speaks first)

- A bridge-side watcher (default every 60 s, configurable) that can push an
  unprompted alert to the face: train delayed more than N minutes during his
  commute window; calendar event in 10 minutes (if connectors are on); laptop
  battery under 15 % (face side, `navigator.getBattery`); Claude login lost.
- Urgent alerts put his name first: "Vijay, your 17:55 is cancelled."
- Rules: never talk over Vijay; queue while he or JARVIS is speaking; quiet
  hours 23:00–07:00 by default (`JARVIS_QUIET_HOURS`); a cap per hour;
  "JARVIS, mute alerts" works. Simple alerts are worded locally — don't spend a
  Claude turn on "your train is late".

## Phase 4 — Protocols, with spoken confirmation

- Protocols live in `~/.jarvis/protocols.json`; ship
  `docs/protocols.example.json`. A protocol is a name plus steps: open an https
  URL in Chrome, open an allowlisted app, show panels, play music, set the HUD
  theme, run a read-only tool, say a line.
- Examples to ship:
  - **Work protocol** — open Azure DevOps and Outlook on the web, blue theme, brief today's calendar.
  - **Focus protocol** — mute alerts for 50 minutes, quiet music, red theme.
  - **Goodnight protocol** — tomorrow's weather and first train, then low-power mode.
- **Confirmation gate** (new tier in `policy.mjs`): steps that act outside the
  HUD run even with writes off, but only after JARVIS says what he'll do —
  "Initiating work protocol: opening three pages. Shall I proceed?" — and hears
  "yes"/"proceed". Anything else, or 15 s of silence, cancels. Arbitrary shell
  commands are never allowed this way; only https URLs and apps named in the
  protocols file. Full tests for the gate.

## Phase 5 — Memory

- "JARVIS, remember that my train is the 7:42" → `~/.jarvis/memory.json`.
  "What do you remember?" and "Forget the train" work.
- Tools: `read_memory`, plus `remember` / `forget` restricted to that one file,
  with a size cap. A short summary is added to the prompt at session start.
- Refuse, out loud, to store passwords, card or bank numbers, or PPS numbers.

## Phase 6 — Stark HUD polish

- Panels behave like holograms: pinch-and-drag to move, two-hand spread to
  resize, flick to dismiss (`hands.ts`, `Blades.tsx`, `Panels.tsx`), with mouse
  and keyboard fallbacks.
- "JARVIS, run diagnostics" → an animated panel with the laptop's CPU, memory,
  battery and network (read-only bridge tool using Node's `os` module; keep it
  cheap).
- Short status lines ("All systems nominal") only after diagnostics or when
  asked. No chatter.
- Everything new respects low-power mode.

## Phase 7 — Workshop assistant

- "JARVIS, status of my projects" → read-only `git status`, branch and last
  commit for each repo in `JARVIS_PROJECT_DIRS`, on a panel.
- "Run the tests for jarvis" → goes through the confirmation gate and only runs
  `npm test` inside an allowlisted repo.

---

## Done means, for every phase

- All four checks pass, new tests included.
- The feature can be switched off.
- README, `.env.example` and `docs/CHANGELOG-STARK.md` updated.
- Three voice commands Vijay can try, listed in the changelog.

## Out of scope

Smart-home control, sending emails or messages, payments or anything to do with
banks, an always-on camera, and exposing JARVIS to the network or a phone.
