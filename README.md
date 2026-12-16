# J.A.R.V.I.S.

A browser voice assistant with an Iron Man holographic interface. Say
**"Hey Jarvis"**, he wakes, listens, and does real things through your tools —
searches the web, generates images, drives your phone, reads your mail. The face
is a web page (React + Vite + Three.js + custom GLSL). The brain is Claude Code,
run headless as a library.

**The only subscription you need is Claude Code.** No API keys, no OpenAI
account, no cloud bill — the brain runs on your existing Claude Code login, and
the heavy work (the model itself) runs on Anthropic's servers, so even a low-end
laptop only has to draw the interface. **ElevenLabs is an optional add-on** that
gives JARVIS a much better voice and sharper hearing; without it he speaks and
listens through the browser's own speech, and everything still works.

He also **remembers**: a folder of Markdown notes (an Obsidian vault) outlives
every conversation, so what you tell him today he still knows next week.

---

## Requirements

**In one line:** a Claude Code subscription, plus two free things every computer
can have — Node.js and Chrome. That's the whole list.

- **Claude Code, installed and logged in** — this is the only account you need.
  Install it with the official method — `npm install -g @anthropic-ai/claude-code`,
  or the platform installer at <https://docs.claude.com/en/docs/claude-code> —
  then run `claude` once and complete login. The bridge reuses that login. **No
  API key**, and usage is billed to your existing Claude account.
- **Node.js 20 or newer** — free, one installer from <https://nodejs.org>. This
  is a Node web app, so it is the one unavoidable tool.
- **Google Chrome or Microsoft Edge**, in a **real browser window** — not an
  embedded preview pane. Preview panes (including the one inside editors and
  Claude Code) block microphone access, so the page loads and looks right but
  never hears you. JARVIS also needs WebGL, which these browsers provide.
- **Optional: an ElevenLabs API key** — a good add-on, not a requirement. It
  gives a better voice and sharper transcription; the free tier is plenty for a
  demo. Without it, everything runs on the browser's own speech.

Run `npm run setup` after cloning and it checks all of this for you, in plain
language.

---

## Quick start

First, install, then start it:

```bash
npm install
npm start          # runs the brain and the face together
```

Then open the URL it prints (http://localhost:5173) in **Chrome**, click **INITIALISE**, and say **“Hey Jarvis”**.

`npm start` lets JARVIS take real actions (shell, file edits, clicking in your
browser) by default; `npm start -- --read-only` starts him without them. See
[Enabling actions](#enabling-actions).

**On Windows** there is a launcher in `launcher/`: `launch-jarvis.ps1` starts
whichever half is not already running, waits for both, and opens the interface
in its own Chrome app window, with writes on like `npm start` (`-ReadOnly` to
start without). Point a desktop shortcut at it, with `launcher/jarvis.ico` as
the icon.

Prefer two terminals? Run them separately instead:

```bash
npm install
```

Terminal 1 — the brain:

```bash
npm run bridge
```

Terminal 2 — the face:

```bash
npm run dev
```

Then open the app in a **real Chrome or Edge window**:

```bash
open http://localhost:5173
```

Click **INITIALISE**, allow the microphone when asked, and say **"Hey Jarvis"**.

> It has to be a real browser window. Embedded preview panes block the
> microphone, so JARVIS will look perfectly alive and simply never respond.

---

## How it works

JARVIS is two processes. The browser is the face and the voice; the bridge is
the brain and the hands.

```
  ┌─ browser (the face) ───────────────┐        ┌─ bridge (the brain) ─────────────┐
  │  "Hey Jarvis" wake word            │        │  Node · bridge/server.mjs        │
  │  local VAD  →  speech to text      │   ws   │  Claude Agent SDK                │
  │  reactor UI (Three.js + GLSL)      │◄─────► │   = Claude Code, headless        │
  │  text to speech                    │  8787  │  spawns your MCP servers         │
  │  heads-up display                  │        │  permission gate (decideTool)    │
  └────────────────────────────────────┘        └──────────────────────────────────┘
```

Everything you see and hear happens in the browser. The bridge is a single Node
process (`bridge/server.mjs`) that runs the **Claude Agent SDK**
(`@anthropic-ai/claude-agent-sdk`) — this spawns the real `claude` CLI as a child
process, so **the brain literally is Claude Code, headless.** They talk over a
WebSocket (plus a few HTTP endpoints) on `ws://localhost:8787`.

**Why a bridge at all?** A browser tab cannot spawn the local stdio MCP servers —
`higgsfield`, `elevenlabs`, `android`, `playwright`, `exa`, `serper`, and the
rest. The bridge can. And because it is the Agent SDK, it authenticates off your
existing Claude Code login: no API key, billed to that same Claude account.

**The model.** `claude-opus-5-5` at effort `high` by default. Override with the
`JARVIS_MODEL` and `JARVIS_EFFORT` environment variables. On startup the bridge
prints its choice, e.g. `[jarvis] model claude-opus-5-5 · effort high`. The
model needs a recent Claude Code CLI; the Agent SDK pinned in `package.json`
(0.3.346 or newer) bundles one.

**Staying responsive.** A question whose model request hangs would otherwise
leave every later question queued behind it for ever. The bridge watches each
turn: no sign of progress for 100 seconds (10 minutes while a tool is running)
and the session is replaced. The page shows the bridge's error and plays the
error sound; it does not speak, so ask again. After 15 minutes
of quiet (`JARVIS_IDLE_RESET_MIN`) the next question also starts a fresh
session; the conversation is forgotten, the [memory](#permanent-memory) is not.
One question may take up to 80 model calls (`JARVIS_MAX_TURNS`) — browser tasks
spend one per click, read and screenshot.

### The voice pipeline

The loop is designed so that nothing silently dies and barge-in feels natural.

- **Detection is local.** An energy-based voice-activity detector
  (`src/lib/vad.ts`) decides when you are speaking. It is instant, cannot quietly
  fail, and is what makes **barge-in** work — speak while JARVIS is talking and he
  stops.
- **Transcription has two tiers, chosen automatically at boot.** The browser asks
  the bridge `/health` and picks the best available:
  - **ElevenLabs key present** → ElevenLabs Scribe, via the bridge `/stt` endpoint.
  - **Nothing configured** → the browser's own `SpeechRecognition` (Chrome/Edge),
    guarded by a heartbeat so it recovers when Chrome throttles it.
- **Speaking** uses the [local Piper voice](#a-local-voice-piper) when it is
  installed, the **ElevenLabs voice when a key is present**, and the
  browser's `speechSynthesis` otherwise. If a cloud call fails it falls back to
  the browser voice, and if the OS voice itself is broken it latches over to the
  cloud voice.
- **When ElevenLabs refuses the key** — out of credit reports as `401 Invalid API
  key` — the page switches live to the browser recogniser instead of going
  deaf. Speech stays on the local Piper voice when it is installed, and falls
  back to the browser voice when it is not. `/health` stops offering ElevenLabs
  until the bridge restarts.
- **Language.** JARVIS answers in the language you speak to him (Flemish when
  it is Dutch). The browser recogniser listens in the browser's language
  (`VITE_SPEECH_LANG` to override), and the browser voice picks a female voice
  per sentence: a Dutch one for Dutch sentences, an English one otherwise.
- **Hearing himself.** The browser recogniser hears the speakers with nothing
  cancelling them, so while he speaks (and for a moment after) only an override
  word gets through: *stop*, *wait*, *Jarvis*, *wacht*, *genoeg*, *stil*. Space
  always interrupts him.

So it works with no keys and auto-upgrades when a key appears — there is no flag
to set. Capability detection lives in `src/lib/capabilities.ts`, which probes the
bridge's `GET /health` (returning `{ ok, tts, stt }`, both tracking the
ElevenLabs key) once at boot and picks the engines.

---

## Permanent memory

Every session starts empty, and sessions are replaced often. What should outlive
them lives in a folder of Markdown notes, laid out as an **Obsidian vault**:
`Jarvis Brain` in your Documents folder (the OneDrive one if Windows moved
Documents there), or wherever `JARVIS_BRAIN` points.

- `Profile.md` holds what matters most about you and is read at the start of
  **every** session — its first 8,000 characters, so keep it short; anything
  past that is not known unless he opens the file.
- Other notes cover one subject each — a person, a project, a recurring task —
  linked with `[[Note name]]`. JARVIS searches them when a question might touch
  something he was told before.
- With writes on he saves what is worth keeping without being asked, and
  anything you ask him to remember. He is told never to save passwords, codes
  or keys, but that is an instruction, not a check on what the notes contain —
  so do not give him credentials to remember.

If the folder cannot be created or written (an offline OneDrive, a read-only
Documents), the bridge says so at startup and runs without saving rather than
refusing to start.

Obsidian is not needed; it is a pleasant way to read and correct what he knows.
Open the folder with **Open folder as vault**. Edits you make there are known
from his next session.

---

## What JARVIS can do

Beyond answering, JARVIS reaches every MCP server in your Claude Code
configuration, and can drive his own interface.

### Your tools

Every server in your `~/.claude.json` is handed to the SDK explicitly, or only the
ones you name in `JARVIS_MCP_SERVERS`. Depending on what you have installed, that
is roughly:

- **Web & search** — `exa`, `serper`, `serpapi`
- **Images & video** — `higgsfield`, `openrouter-image`, `palmier-pro`
- **Voice** — `elevenlabs`
- **Your phone** — `android`
- **The browser** — `playwright`

A few things you can say:

- *"What's happening in AI this week?"*
- *"Generate an image of the Mark VII suit."*
- *"Take a screenshot of my phone."*
- *"Open my GitHub notifications."*

> **Note on account connectors.** Servers you added through your **claude.ai
> account** (mail, drive, calendar and other account connectors) are not in `~/.claude.json`,
> but the CLI fetches them on its own and they join the session from the second
> turn. The bridge keeps them out by default; set `JARVIS_ACCOUNT_CONNECTORS=1`
> to let them in, and `JARVIS_MCP_SERVERS` to choose which `~/.claude.json`
> servers JARVIS gets.

### JARVIS controls the interface

He drives the UI through MCP tools the bridge exposes:

- `ui_theme` — accent, background, per-phase colours
- `ui_reactor` — colour, scale, intensity, spin, and style (`ring` | `sphere` | `wire`), visibility
- `ui_orbit` — put images in orbit around the reactor
- `ui_chrome` — show or hide rails, transcript, badges
- `ui_effect` — `glitch` | `pulse` | `scan` | `shake` | `flash`
- `ui_screen` — clear
- `ui_reset` — back to defaults

So *"make it red, hide the systems list, put that render in orbit"* is a spoken
command. These changes last until the page is reloaded.

The reactor itself is drawn as the Mark I palladium arc reactor — a white-hot
core, ten copper coils turning inside a bolted housing — at half scale by
default.

### JARVIS on Telegram

Write to JARVIS from anywhere, and let him write to you. The bridge polls
Telegram itself, so nothing on your machine is opened to the internet.

1. In Telegram, talk to **@BotFather**, send `/newbot`, and copy the token it
   gives you.
2. Give it to the bridge as `TELEGRAM_BOT_TOKEN` — an environment variable, not
   a file in this repository. On Windows, for good, and for the terminal you
   are in — the first line alone only reaches terminals opened after it:
   ```powershell
   [Environment]::SetEnvironmentVariable('TELEGRAM_BOT_TOKEN','<token>','User')
   $env:TELEGRAM_BOT_TOKEN = '<token>'
   ```
3. Restart the bridge. It prints a pairing code (also in the live log, **A**):
   send `/start <code>` to your bot. That chat is now the only one he answers,
   saved in `~/.jarvis/telegram.json`; every other chat is ignored.

Then:

- **You write, he answers** — with his tools and memory, in a session of his
  own. `/nieuw` starts a fresh conversation. Text only for now.
- **He writes to you** with the `send_telegram` tool when something warrants it:
  a long task done or failed, something urgent, a reminder you asked for. It
  can reach only your chat. Every `send_telegram` message counts towards
  `JARVIS_TELEGRAM_MAX_PER_DAY` (20 a day) — the ones he decides to send, the
  ones you ask for and the check-ins alike, and a long one split into several
  Telegram messages counts each of them. His answers to what you write and
  your reminders do not count, so they keep arriving after the limit. Outside urgent messages it arrives silently in the quiet hours
  (`JARVIS_TELEGRAM_QUIET`, default `22-8`).
- **Reminders at a time** — *"remind me at nine to call the garage"*, *"every
  weekday at eight"*, *"in twenty minutes"*. They arrive as Telegram messages,
  ring even in the quiet hours, and are kept in `~/.jarvis/reminders.json`, so a
  restart loses none; one that fell due while the bridge was off arrives when
  it starts, marked late. Ask him to list or cancel them. Every question now
  carries the local date and time, which is how he knows what "tomorrow" is.
- **Now and then, unprompted**, if you set `JARVIS_TELEGRAM_CHECKIN_HOURS`:
  roughly that often, outside the quiet hours, he is offered the chance to
  message you and stays silent when he has nothing worth saying. Each check-in
  is a model call.

> With writes on, your Telegram account can now drive this computer. Turn on
> Telegram's two-step verification.

### JARVIS can change his own code

Set `JARVIS_FILE_ROOTS` to this repository's folder and start with writes on,
and the system prompt tells him where his source is: the interface in `src/`,
the bridge in `bridge/`. Interface changes appear on their own; bridge changes
need a restart, which he says rather than does. He is told never to touch
`.env` files or keys. Review what he changes with `git diff` — he can edit the
tool policy too.

### The heads-up display

JARVIS authors panels with a `display` tool against a fixed `.hud-*` design
system. The browser sanitises the markup (DOMPurify, a class allowlist and a
strict CSP) before rendering. Rich media works — images, `<video>`, and
YouTube/Vimeo embeds. Remote images and video are fetched **server-side** through
the bridge (`/img` and `/media`, both SSRF-guarded), so hotlink-blocked news
thumbnails still appear and the page never beacons your IP to a host the model
chose.

---

## Controls

| Key / phrase | Does |
|---|---|
| **"Hey Jarvis"** | Wake him |
| **Space** | Talk without the wake word |
| Just speak | Interrupt him mid-sentence (barge-in). With the browser recogniser, say *stop*, *wait* or *Jarvis* |
| **F** | Mute / unmute the microphone (nothing listens, not even for the wake word) |
| **V** | Cycle the browser voice |
| **Escape** | Stand down |
| **A** | Live log: everything JARVIS does |
| **D** | Live diagnostics panel |
| **T** | One-line audio self-test |

### The live log (A)

Everything JARVIS does, as it happens: each question, every tool call with the
argument that says what it is doing (the command, the page, the file, the
search), each result as ✓ or ✗, and each answer with its time and cost — next to
the page's own errors, phase changes and mute state. It opens with the bridge's
last 200 lines, so the story behind an error on screen is already there. Every
bridge log line in the terminal carries a timestamp too. What you said is in
this log. It stays on the bridge machine by default, and reaches another
machine only when you open the bridge to it: a non-loopback `JARVIS_BRIDGE_HOST`
together with that machine's origin in `JARVIS_ALLOWED_ORIGINS`.

---

## The boot sequence

Power-up plays a four-beat Iron Man start-up (`src/ui/Boot.tsx`): an
"INITIATING SYSTEM" status bar with a segmented progress bar and boot log; then
concentric reticle rings resolving into "J.A.R.V.I.S"; then a suit schematic;
then the triangular arc reactor lighting up — with a start-up sound under it
(`public/audio/boot-music.mp3`).

---

## Configuration

Everything is optional in bridge mode. Frontend settings live in `.env.local`
(copy `.env.example`); bridge settings are environment variables.

### Bridge

| Variable | Default | Effect |
|---|---|---|
| `JARVIS_BRIDGE_PORT` | `8787` | Port for the WebSocket + HTTP endpoints |
| `JARVIS_BRIDGE_HOST` | `127.0.0.1` | Interface to listen on. Any other address puts the agent on your network |
| `JARVIS_ALLOWED_HOSTS` | none | Extra hostnames the bridge answers to; a request for any other name gets a 403 |
| `JARVIS_MODEL` | `claude-opus-5-5` | Model to run |
| `JARVIS_EFFORT` | `high` | Reasoning effort |
| `JARVIS_ALLOW_WRITES` | off | `1` allows effectful tools (see below). `npm start` sets it unless `--read-only` |
| `JARVIS_BRAIN` | `Documents/Jarvis Brain` | The permanent-memory folder (an Obsidian vault) |
| `JARVIS_IDLE_RESET_MIN` | `15` | Minutes of quiet after which the next question starts a fresh session; `0` never |
| `JARVIS_MAX_TURNS` | `80` | Most model calls one question may take before it is stopped as "ran too long" |
| `JARVIS_MCP_SERVERS` | all configured | Comma-separated `~/.claude.json` servers to pass on; empty passes none |
| `JARVIS_ACCOUNT_CONNECTORS` | off | `1` lets your claude.ai account's connectors join the session |
| `JARVIS_DISABLE` | none | Comma-separated capabilities to leave out: `browser`, `camera`, `interface` |
| `JARVIS_ALLOWED_ORIGINS` | local dev | Extra WebSocket origins to accept |
| `JARVIS_ALLOW_NO_ORIGIN` | off | Accept connections with no `Origin` header |
| `JARVIS_WORKSPACE` | `~/.jarvis/workspace` | The agent's working directory; file tools are confined to it and the temp directory |
| `JARVIS_FILE_ROOTS` | none | Extra folders the file tools and the `/file` endpoint may use. Include this repository to let JARVIS edit his own code |
| `JARVIS_KEEP_TRANSCRIPTS` | off | `1` keeps the SDK's session transcripts in `~/.claude/projects` |
| `JARVIS_CLAUDE_EXECUTABLE` | bundled CLI | Run the agent through this executable instead, e.g. a sandbox wrapper that execs the real CLI |
| `JARVIS_CHROME_PIPE` | none | WSL only: the Windows pipe name the browser relay connects to |
| `JARVIS_DEBUG` | off | `1` logs every raw agent message to the bridge terminal, on top of the live log |
| `JARVIS_VOICE_ID` | none | ElevenLabs voice id |
| `ELEVENLABS_API_KEY` | none | Optional; enables the ElevenLabs voice + Scribe |
| `TELEGRAM_BOT_TOKEN` | none | Your bot's token from @BotFather; turns [Telegram](#jarvis-on-telegram) on |
| `JARVIS_TELEGRAM_CHAT_ID` | paired chat | Fix the one chat he answers, instead of pairing |
| `JARVIS_TELEGRAM_MAX_PER_DAY` | `20` | Most `send_telegram` messages (and check-ins) per day; answers and reminders are not counted |
| `JARVIS_TELEGRAM_QUIET` | `22-8` | Hours (from-to) when non-urgent messages arrive silently and check-ins wait |
| `JARVIS_TELEGRAM_CHECKIN_HOURS` | off | Roughly how often he may message you of his own accord |
| `JARVIS_REMINDERS` | `~/.jarvis/reminders.json` | Where reminders are kept |
| `JARVIS_ELEVENLABS` | on | `0` ignores the key for voice and hearing and leaves out the `elevenlabs` tool server, e.g. when the credit has run out |
| `JARVIS_TTS` | automatic | `elevenlabs` or `browser` to keep the local Piper voice out |
| `JARVIS_PIPER_DIR` | `~/.jarvis/piper` | Where Piper's `venv/` and `voices/` are |
| `JARVIS_PIPER_PYTHON` | `venv` in that folder | The Python that has `piper-tts` installed |
| `JARVIS_PIPER_VOICE_NL` / `_EN` | `nl_BE-nathalie-medium` / `en_GB-jenny_dioco-medium` | Voice per language: a name in `voices/`, or a path to an `.onnx` |

### Frontend (`.env.local`)

| Variable | Effect |
|---|---|
| `VITE_BACKEND` | `bridge` (default) or `direct` |
| `VITE_BRIDGE_URL` | Where to reach the bridge |
| `VITE_TTS_ENGINE` | `system` or `kokoro` |
| `VITE_SPEECH_LANG` | Language of the browser recogniser, e.g. `nl-BE` (default: the browser's) |
| `VITE_KOKORO_VOICE` | Voice for the Kokoro engine |
| `VITE_USE_ELEVENLABS` | Force the ElevenLabs voice on |
| `VITE_ANTHROPIC_API_KEY` | Direct mode only |

### Adding an ElevenLabs key

You do not have to touch a flag. Either:

- Set `ELEVENLABS_API_KEY` on the bridge before starting it, **or**
- Add the key to your `elevenlabs` MCP server's env in `~/.claude.json` — the
  bridge reads it from there too.

Either way, `/health` starts reporting the capability, the browser picks it up on
the next boot, and both the voice and transcription upgrade automatically.

### A local voice: Piper

[Piper](https://github.com/OHF-Voice/piper1-gpl) is a free neural voice that
runs on your own machine: no account, no credit, no key, and fast enough on a
laptop CPU. When it is installed the bridge speaks with it **before**
ElevenLabs, choosing the voice per sentence by language — by default the
Flemish `nl_BE-nathalie-medium` for Dutch and `en_GB-jenny_dioco-medium` for
English. Hearing is unchanged: ElevenLabs Scribe when it works, otherwise the
browser's recogniser.

It needs Python 3.9–3.13 (onnxruntime has no wheels for newer versions yet).
With [uv](https://docs.astral.sh/uv/), which fetches a suitable Python itself:

```bash
uv venv --python 3.12 ~/.jarvis/piper/venv
uv pip install --python ~/.jarvis/piper/venv piper-tts
~/.jarvis/piper/venv/bin/python -m piper.download_voices \
  nl_BE-nathalie-medium en_GB-jenny_dioco-medium --data-dir ~/.jarvis/piper/voices
```

In PowerShell on Windows the Python is `venv\Scripts\python.exe`, and a line
continues with a backtick rather than a backslash:

```powershell
uv venv --python 3.12 "$HOME/.jarvis/piper/venv"
uv pip install --python "$HOME/.jarvis/piper/venv" piper-tts
& "$HOME/.jarvis/piper/venv/Scripts/python.exe" -m piper.download_voices `
  nl_BE-nathalie-medium en_GB-jenny_dioco-medium --data-dir "$HOME/.jarvis/piper/voices"
```

`$HOME` rather than `~`: Windows PowerShell passes a `~` to a program
literally, and the voices would land in a folder named `~` instead.

Restart the bridge; it
prints `local voice (Piper) ready: nl, en`. The voice server is a short script
(`bridge/piper_server.py`) the bridge starts and stops itself, on 127.0.0.1
only. A language with no voice installed is spoken by ElevenLabs or the
browser, never read in another language's accent. Check each voice's licence
on its [model card](https://huggingface.co/rhasspy/piper-voices) before you
ship it with anything.

---

## Enabling actions

The bridge on its own (`npm run bridge`) starts **read-only**; `npm start`
starts with writes on. Read-only, search, generation and lookups run freely;
anything effectful — send, tap, delete, install, pay — is denied. Voice is a poor
interface for a confirmation dialog, so the decision is made ahead of time, in
`decideTool()` in `bridge/policy.mjs`. The bridge sets
`settingSources: []`, which makes its own gate the only authority — filesystem
settings and any global `bypassPermissions` cannot override it.

A `PreToolUse` hook applies that policy to every call, including the reads the
Claude Code CLI would otherwise approve by itself. In read-only mode the agent
has no shell, and its file tools reach only its workspace (`~/.jarvis/workspace`),
the temp directory and any folders in `JARVIS_FILE_ROOTS`. Paths that hold
credentials, such as `~/.ssh`, `~/.claude` and `.env` files, stay refused even
inside those folders.

To allow effectful tools (phone, browser driving, sending), run the bridge this
way instead:

```bash
npm run bridge:writes
```

The script passes `--writes` to the bridge, so it works in Windows `cmd` and
PowerShell too. `npm start` turns writes on by default; use
`npm start -- --read-only` to start without them. Writes add `Bash`,
`Write`, `Edit` and `NotebookEdit` to the agent's tools. The file tools stay
inside the same folders; the shell can reach anything your user account can.

> Read `decideTool()` before you do. *"Hey Jarvis, clean up my downloads folder"*
> means something rather different with writes enabled.

---

## Troubleshooting

**Something went wrong.** Press **A**. The red lines just before the error
usually say what it was.

**He stops answering, or says the request stalled.** The stall watchdog replaced
a hung session; ask again. **"The turn ran too long"** means one question used
all of `JARVIS_MAX_TURNS`.

**He hears me but never answers, and the log shows `speech-to-text failed: 401`.**
ElevenLabs refused the key, usually because the credit has run out. The page
switches to the browser engines on its own; reload if it has not.

**He answers himself, or hears me twice.** Both happened with the browser
recogniser and are fixed; a headset avoids the first entirely.

**I can't hear him, or he can't hear me.** Press **D** for the diagnostics panel
— it states plainly whether he is hearing you and whether he is producing sound.
Press **T** for a one-line audio self-test.

**No voice at all.** You must be in **Chrome or Edge**, in a **real browser
window** (not an embedded preview), and you must have **allowed the microphone**.

**Bridge not reachable.** Check that `npm run bridge` is still running in its
terminal, and that nothing else is holding port `8787`. If the port is taken,
the bridge says so in one line at startup and exits. It listens on `127.0.0.1`
only. Reaching it from another machine takes `JARVIS_BRIDGE_HOST` and
`JARVIS_ALLOWED_HOSTS`, and your own authentication in front of it first.

**Browser control on Windows.** The bridge finds the Claude extension's named
pipe, `\\.\pipe\claude-mcp-browser-bridge-<user>`, by itself. If the boot log
says the extension is not running, open Chrome with the extension signed in.
Each browser request looks for the pipe again, so the bridge does not need a
restart.

**Running the bridge in WSL, with Chrome on Windows.** Browser control works:
the Windows native host exposes a named pipe rather than a Unix socket, and the
bridge reaches it through a short PowerShell relay (WSL interop must be on,
which it is by default). Open the app at `http://127.0.0.1:5173` if
`localhost` is slow to load — Windows tries IPv6 loopback first, and WSL does
not forward it.

---

## Tests

`npm test` runs the bridge's tests with Node's built-in runner. They cover the
network binding, the tool policy, the MCP server allowlist, the permanent memory
(`test/brain.test.mjs`), the log redaction (`test/redact.test.mjs`), the
Piper voice selection (`test/piper.test.mjs`), Telegram against a fake Bot API
(`test/telegram.test.mjs`), reminders (`test/reminders.test.mjs`) and the
WSL browser relay, which runs only under WSL. The network and allowlist tests start the
bridge on a random loopback port, and none of the tests opens an agent session.

---

## Security

The bridge's defences live in `bridge/server.mjs` and `bridge/policy.mjs`:

- It listens on `127.0.0.1` and answers only requests addressed to `localhost`,
  `127.0.0.1` or `[::1]`, which blocks DNS rebinding.
- The WebSocket accepts only local dev origins (add more with
  `JARVIS_ALLOWED_ORIGINS`).
- `/file`, `/img` and `/media` validate the scheme, confine to allowed roots,
  resolve the real path, and refuse private and loopback addresses (SSRF guard).
- The tool gate (`decideTool`) is default-deny for effectful MCP tools.
- A `PreToolUse` hook enforces the tool policy on every call. File tools stay
  inside the workspace, the temp directory and `JARVIS_FILE_ROOTS`, and
  `WebFetch` cannot reach loopback, LAN or cloud metadata addresses.
- claude.ai account connectors stay out of the session unless
  `JARVIS_ACCOUNT_CONNECTORS=1`, and `JARVIS_MCP_SERVERS` narrows which
  `~/.claude.json` servers the agent gets.
- Session transcripts are written to `~/.claude/projects` only when
  `JARVIS_KEEP_TRANSCRIPTS=1`.
- `JARVIS_DISABLE` removes browser control, the camera or the interface tools
  entirely, and `JARVIS_CLAUDE_EXECUTABLE` can run the agent inside a sandbox
  wrapper.
- A strict CSP in `index.html`; model-authored panel HTML is sanitised.
- Every `.env` file is git-ignored except `.env.example`, so keys cannot be
  committed by accident.
- The live log streams only to the WebSocket's allowed origins. It contains what
  you said and what JARVIS did, and stays on the bridge machine by default. It
  reaches another machine only when you open the bridge to it: a non-loopback
  `JARVIS_BRIDGE_HOST` together with that machine's origin in
  `JARVIS_ALLOWED_ORIGINS`. Credentials in a
  logged line — bearer tokens, API keys, passwords, logins in URLs — are
  replaced with `[redacted]` before it reaches the terminal or the page
  (`bridge/redact.mjs`).
- Telegram answers one paired chat only, the `send_telegram` tool takes no
  recipient, and in-process clients join the socket with a per-start secret
  rather than an Origin a browser could fake.
- `npm start -- --read-only` stays read-only even when the shell already
  exports `JARVIS_ALLOW_WRITES=1`.

---

## Credits & licence

MIT.

The boot sound and any tracks in `public/audio/` ship with the project for the
demo. If you go on to monetise something built on this, clearing the rights to
that audio is your responsibility.
