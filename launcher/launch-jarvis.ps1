# Starts JARVIS (bridge + interface) if it isn't running yet, then opens it in
# its own Chrome window. Used by the JARVIS desktop shortcut.
#
# JARVIS may act (shell, files, browser, memory) as with npm start; pass
# -ReadOnly to start him without that.
param([switch]$ReadOnly)

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Pick up the ElevenLabs key saved for this Windows user, even if the process
# that launched us has an older environment.
$key = [Environment]::GetEnvironmentVariable('ELEVENLABS_API_KEY', 'User')
if ($key) { $env:ELEVENLABS_API_KEY = $key }

# The ports npm start will use: PORT for the interface (vite.config.ts) and
# JARVIS_BRIDGE_PORT for the bridge, from this process or the user's settings.
function Get-Setting([string]$name) {
  $value = [Environment]::GetEnvironmentVariable($name, 'Process')
  if (-not $value) { $value = [Environment]::GetEnvironmentVariable($name, 'User') }
  $value
}
$bridgePort = if (Get-Setting 'JARVIS_BRIDGE_PORT') { [int](Get-Setting 'JARVIS_BRIDGE_PORT') } else { 8787 }
$facePort = if (Get-Setting 'PORT') { [int](Get-Setting 'PORT') } else { 5173 }
$bridgeHost = if ((Get-Setting 'JARVIS_BRIDGE_HOST') -eq '::1') { '[::1]' } else { '127.0.0.1' }
# Children started below inherit these, so they listen where we look. PORT
# only when it is configured: npm start reads its presence as a non-default
# face port and narrows the bridge's allowed origins to it.
$env:JARVIS_BRIDGE_PORT = "$bridgePort"
if (Get-Setting 'PORT') { $env:PORT = "$facePort" }

function Test-Listening([int]$port) {
  [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

# A port in use is not proof JARVIS is on it. These ask the service itself.
function Get-BridgeHealth {
  try {
    Invoke-RestMethod -Uri "http://${bridgeHost}:$bridgePort/health" -TimeoutSec 2 -ErrorAction Stop
  } catch { $null }
}

function Test-Face {
  try {
    $page = Invoke-WebRequest -Uri "http://localhost:$facePort" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    $page.Content -match 'J\.A\.R\.V\.I\.S\.'
  } catch { $false }
}

function Stop-WithError([string]$message) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($message, 'JARVIS', 'OK', 'Error')
  exit 1
}

function Start-Part([string]$title, [string]$script) {
  Start-Process cmd.exe -ArgumentList '/k', "title $title && npm.cmd run $script" `
    -WorkingDirectory $root -WindowStyle Minimized
}

$health = Get-BridgeHealth
$bridgeUp = [bool]$health
$faceUp = Test-Face

# Something else holding a JARVIS port would make the readiness wait below
# succeed for the wrong reason; say so instead of opening a page that cannot work.
if (-not $bridgeUp -and (Test-Listening $bridgePort)) {
  Stop-WithError "Port $bridgePort is in use by another program, so the JARVIS bridge cannot start. Close it and try again."
}
if (-not $faceUp -and (Test-Listening $facePort)) {
  Stop-WithError "Port $facePort is in use by another program, so the JARVIS interface cannot start. Close it and try again."
}

# A bridge already running in the other mode would quietly ignore -ReadOnly,
# or quietly stop him acting. Do not reuse it; ask for a restart instead.
if ($bridgeUp -and $null -ne $health.writes -and [bool]$health.writes -eq [bool]$ReadOnly) {
  $running = if ($health.writes) { 'with writes on' } else { 'read-only' }
  $asked = if ($ReadOnly) { 'read-only' } else { 'with writes on' }
  Stop-WithError "JARVIS is already running $running, but this shortcut starts him $asked. Close the JARVIS server window and try again."
}

# Set either way, so an inherited JARVIS_ALLOW_WRITES cannot override -ReadOnly.
$env:JARVIS_ALLOW_WRITES = if ($ReadOnly) { '0' } else { '1' }

if (-not $bridgeUp -and -not $faceUp) {
  # npm start runs both halves and copies the hand-tracking files if needed.
  $start = if ($ReadOnly) { 'npm.cmd start -- --read-only' } else { 'npm.cmd start' }
  Start-Process cmd.exe -ArgumentList '/k', "title JARVIS server && $start" `
    -WorkingDirectory $root -WindowStyle Minimized
} else {
  # The same write mode as npm start above: plain `npm run bridge` is
  # read-only, which would quietly stop him acting and remembering.
  if (-not $bridgeUp) { Start-Part 'JARVIS bridge' $(if ($ReadOnly) { 'bridge' } else { 'bridge:writes' }) }
  if (-not $faceUp) {
    # The same hand-tracking files npm start prepares.
    & node scripts/start.mjs --prepare | Out-Null
    Start-Part 'JARVIS interface' 'dev'
  }
}

# Wait up to 60 seconds for both to be ready.
$deadline = (Get-Date).AddSeconds(60)
while (-not ((Get-BridgeHealth) -and (Test-Face)) -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
}
if (-not (Get-BridgeHealth)) {
  Stop-WithError 'The JARVIS bridge did not start within a minute. Check the JARVIS server window for the error.'
}
if (-not (Test-Face)) {
  Stop-WithError 'The JARVIS interface did not start within a minute. Check the JARVIS server window for the error.'
}

$url = "http://localhost:$facePort"
$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($chrome) {
  # --app opens a clean window without tabs or address bar.
  Start-Process $chrome -ArgumentList "--app=$url"
} else {
  Start-Process $url
}
