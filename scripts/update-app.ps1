<#
  Build Damonix and reinstall it on this machine.

  Usage (from anywhere):
    powershell -ExecutionPolicy Bypass -File D:\damon-agent\scripts\update-app.ps1
  Options:
    -SkipBuild   reuse the newest installer already in dist\
    -NoLaunch    do not start the app after installing
#>
[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

# Download mirrors (override any broken ELECTRON_MIRROR set in the environment).
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'

# Auto-update feed baked into the build (scripts/check-update-url.js fails the build if unset).
# Default: the damonix-server's own feed (/latest.yml, /win/...). Set DAMON_UPDATE_URL beforehand to override.
if (-not $env:DAMON_UPDATE_URL) { $env:DAMON_UPDATE_URL = 'https://your-server.example.com:4180' }

# --- 1. Build -------------------------------------------------------------
if (-not $SkipBuild) {
  Step 'Building (vite + electron-builder)'
  if (-not (Test-Path (Join-Path $root 'node_modules'))) {
    Write-Host 'node_modules missing, running npm install...'
    npm install
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
  }
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
}

# --- 2. Find installer ----------------------------------------------------
Step 'Locating installer'
$installer = Get-ChildItem (Join-Path $root 'dist') -Recurse -Filter 'Damonix-Setup-*.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw 'No Damonix-Setup-*.exe found in dist\' }
Write-Host "Installer: $($installer.FullName)"

# --- 3. Close running app -------------------------------------------------
Step 'Closing running Damonix'
$procs = Get-Process -Name 'Damonix','Damon Agent' -ErrorAction SilentlyContinue  # 'Damon Agent' = pre-rename builds
if ($procs) {
  $procs | Stop-Process -Force
  $procs | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
  Write-Host "Stopped $($procs.Count) process(es)."
} else {
  Write-Host 'Not running.'
}

# --- 4. Silent install (overwrites previous version) ----------------------
Step 'Installing silently'
$p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -PassThru -Wait
if ($p.ExitCode -ne 0) { throw "Installer exited with code $($p.ExitCode)" }
Write-Host 'Installed.'

# --- 5. Launch ------------------------------------------------------------
if (-not $NoLaunch) {
  Step 'Launching'
  $candidates = @(
    "$env:LOCALAPPDATA\Programs\Damonix\Damonix.exe",
    "$env:LOCALAPPDATA\Programs\Damon Agent\Damonix.exe",
    "$env:ProgramFiles\Damonix\Damonix.exe",
    "${env:ProgramFiles(x86)}\Damonix\Damonix.exe",
    "$env:LOCALAPPDATA\Programs\Damon Agent\Damon Agent.exe"  # pre-rename install dir (upgrade keeps the old folder)
  )
  # Also honour the install location recorded in the registry.
  foreach ($hive in 'HKCU','HKLM') {
    $key = Get-ItemProperty "${hive}:\Software\com.damoncorp.damonagent" -ErrorAction SilentlyContinue
    if ($key -and $key.InstallLocation) { $candidates = @("$($key.InstallLocation)\Damonix.exe", "$($key.InstallLocation)\Damon Agent.exe") + $candidates }
  }
  $exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($exe) {
    Start-Process $exe
    Write-Host "Started: $exe"
  } else {
    Write-Warning 'Installed, but could not find Damonix.exe to launch.'
  }
}

Write-Host "`nDone." -ForegroundColor Green
