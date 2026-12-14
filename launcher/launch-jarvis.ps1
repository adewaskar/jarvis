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

function Test-Listening([int]$port) {
  [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

function Start-Part([string]$title, [string]$script) {
  Start-Process cmd.exe -ArgumentList '/k', "title $title && npm.cmd run $script" `
    -WorkingDirectory $root -WindowStyle Minimized
}

$bridgeUp = Test-Listening 8787
$faceUp = Test-Listening 5173

if (-not $bridgeUp -and -not $faceUp) {
  # npm start runs both halves and copies the hand-tracking files if needed.
  $start = if ($ReadOnly) { 'npm.cmd start -- --read-only' } else { 'npm.cmd start' }
  Start-Process cmd.exe -ArgumentList '/k', "title JARVIS server && $start" `
    -WorkingDirectory $root -WindowStyle Minimized
} else {
  # The same write mode as npm start above: plain `npm run bridge` is
  # read-only, which would quietly stop him acting and remembering.
  if (-not $bridgeUp) { Start-Part 'JARVIS bridge' $(if ($ReadOnly) { 'bridge' } else { 'bridge:writes' }) }
  if (-not $faceUp) { Start-Part 'JARVIS interface' 'dev' }
}

# Wait up to 60 seconds for both to be ready.
$deadline = (Get-Date).AddSeconds(60)
while (-not ((Test-Listening 8787) -and (Test-Listening 5173)) -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
}

$url = 'http://localhost:5173'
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
