# Gemini Local Bridge (GLB v0.0.2) — Zero-Prerequisite Windows 1-Liner Bootstrap
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.ps1 | iex"

$ErrorActionPreference = 'Stop'
$RepoUrl = if ($env:GLB_REPO_URL) { $env:GLB_REPO_URL } else { 'https://github.com/drfox2025/glb.git' }
$InstallDir = if ($env:GLB_INSTALL_DIR) { $env:GLB_INSTALL_DIR } else { Join-Path $HOME 'GeminiLocalBridge' }

Write-Host "[GLB v0.0.2] Bootstrapping Gemini Local Bridge into $InstallDir ..." -ForegroundColor Cyan

function Test-CommandExists($Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Refresh-SessionPath {
  $MachinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $UserPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$MachinePath;$UserPath"
}

if (-not (Test-CommandExists 'git')) {
  if (Test-CommandExists 'winget') {
    Write-Host "[GLB] Installing Git via winget..." -ForegroundColor Yellow
    winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
    Refresh-SessionPath
  } else {
    throw "Git is required. Install Git from https://git-scm.com/download/win and re-run."
  }
}

if (-not (Test-CommandExists 'node')) {
  if (Test-CommandExists 'winget') {
    Write-Host "[GLB] Installing Node.js LTS via winget..." -ForegroundColor Yellow
    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
    Refresh-SessionPath
  } else {
    throw "Node.js >= 20 is required. Install Node.js LTS from https://nodejs.org and re-run."
  }
}

if (-not (Test-CommandExists 'cloudflared') -and -not (Test-CommandExists 'tailscale') -and (Test-CommandExists 'winget')) {
  Write-Host "[GLB] Installing Cloudflare Quick-Tunnel (cloudflared) for instant zero-account HTTPS..." -ForegroundColor Yellow
  winget install --id Cloudflare.cloudflared -e --source winget --accept-package-agreements --accept-source-agreements
  Refresh-SessionPath
}

if (Test-Path (Join-Path $InstallDir '.git')) {
  Write-Host "[GLB] Updating existing GLB installation..." -ForegroundColor Cyan
  git -c safe.directory=* -C $InstallDir checkout -- chrome-extension/manifest.json chrome-extension/manifest.firefox.json 2>$null
  git -c safe.directory=* -C $InstallDir pull --ff-only
} else {
  Write-Host "[GLB] Cloning GLB repository..." -ForegroundColor Cyan
  git clone --depth 1 $RepoUrl $InstallDir
}

Push-Location $InstallDir
try {
  npm install --omit=dev --no-audit --no-fund
  $ExtJson = node scripts/build-extension.mjs --ensure-key | ConvertFrom-Json
  if ($ExtJson.extensionId) {
    Write-Host "[GLB] Deterministic Chromium Extension ID: $($ExtJson.extensionId)" -ForegroundColor Green
    Write-Host "[GLB] Unpacked Chrome Extension ready at: $(Join-Path $InstallDir 'chrome-extension')" -ForegroundColor Green
    Write-Host "[GLB] Firefox MV3 Manifest ready at:      $($ExtJson.firefoxManifestPath)" -ForegroundColor Green
  }
  node launcher.mjs --setup-ides | Out-Null
  if ($env:GLB_NO_START -ne '1') {
    Write-Host "[GLB] Launching Gemini Local Bridge + HQ Dashboard (:8788)..." -ForegroundColor Cyan
    node launcher.mjs --open
  }
} finally {
  Pop-Location
}
