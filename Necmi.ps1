# Necmi desktop launcher. Started hidden by Necmi.vbs (the desktop shortcut).
# Starts the server, opens an Edge app window, and stops the server it started
# once that window is closed. ASCII only: Windows PowerShell reads BOM-less files as ANSI.
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$url = 'http://localhost:5173'
$edgeProfile = Join-Path $env:USERPROFILE '.jarvis\edge-profile'
$log = Join-Path $env:TEMP 'necmi-server.log'

# No MCP servers: the configured filesystem/git servers would expose every file on this PC.
$env:JARVIS_MCP_SERVERS = 'none'
# Keep Necmi out of the logged-in Chrome.
$env:JARVIS_DISABLE = 'browser'
# Desk actions (open/close apps, media, files, WhatsApp). Phone access stays off unless JARVIS_PHONE=1.
$env:JARVIS_DESK_ACTIONS = '1'
foreach ($name in 'JARVIS_ALLOW_WRITES', 'JARVIS_FILE_ROOTS', 'PORT') {
  Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}

function Test-Url([string]$address) {
  try {
    (Invoke-WebRequest -Uri $address -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200
  } catch { $false }
}
function Test-Ready { (Test-Url 'http://127.0.0.1:8787/health') -and (Test-Url $url) }
function Show-Problem([string]$text) {
  [void](New-Object -ComObject WScript.Shell).Popup($text, 0, 'Necmi', 48)
}

$edge = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { Show-Problem 'Microsoft Edge bulunamadi.'; exit 1 }

$server = $null
try {
  if (-not (Test-Ready)) {
    $server = Start-Process node -ArgumentList 'scripts/start.mjs' -WorkingDirectory $dir `
      -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    $deadline = (Get-Date).AddSeconds(60)
    while (-not (Test-Ready)) {
      if ($server.HasExited -or (Get-Date) -gt $deadline) {
        Show-Problem "Necmi sunucusu baslatilamadi. Kayit: $log.err"
        exit 1
      }
      Start-Sleep -Milliseconds 500
    }
  }

  $window = Start-Process $edge -PassThru -ArgumentList @(
    "--app=$url", "--user-data-dir=`"$edgeProfile`"", '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800')

  # Edge can stay resident after its window closes, so watch the window, not only the process.
  $seen = $false
  $gone = 0
  while (-not $window.HasExited) {
    $window.Refresh()
    if ($window.MainWindowHandle -ne 0) { $seen = $true; $gone = 0 }
    elseif ($seen) { $gone++ }
    if ($gone -ge 5) { break }
    Start-Sleep -Seconds 1
  }
  if (-not $window.HasExited) { & taskkill.exe /PID $window.Id /T /F *> $null }
} finally {
  if ($server -and -not $server.HasExited) { & taskkill.exe /PID $server.Id /T /F *> $null }
}
