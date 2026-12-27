#!/usr/bin/env node
/**
 * build-control-lite.mjs — Minimal Windows Computer Control Package Builder
 * Produces ComputerMCP-Control-Lite.zip (< 6 MB) for general Windows 10/11 PCs
 * (Printer, File Transfer, System Optimization, UI Automation — zero GPU/Blender/Docker bloat).
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectPythonExecutable } from '../src/bridge/bridge-schemas.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.join(projectRoot, 'dist');
const binDir = path.join(distDir, 'bin');
const stageOuter = path.join(distDir, 'stage-control-lite');
const stageDir = path.join(stageOuter, 'ComputerMCP');
const distZipPath = path.join(distDir, 'ComputerMCP-Control-Lite.zip');
const rootZipPath = path.join(projectRoot, 'ComputerMCP-Control-Lite.zip');
const manifestPath = path.join(distDir, 'ComputerMCP-Control-Lite.manifest.json');

const MINIMAL_SKILLS = [
  'computer-control',
  'cloud-swarm-sandbox',
  'local-workspace',
  'ecosystem-toolkit',
  'smart-planner',
  'ponytail'
];

const PUBLIC_FILES = [
  'index.html',
  'swarm-sandbox.html',
  'dashboard-enhancements.js',
  'favicon.ico',
  'icon.png',
  'mcp-icon.svg'
];

const CHROME_EXT_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'popup.html',
  'popup.js'
];

const STRIP_NM_DIR_NAMES = new Set([
  'test', 'tests', '__tests__', 'docs', 'doc', 'example', 'examples', '.github', 'benchmark', 'benchmarks'
]);

const STRIP_NM_FILE_RE = /\.(?:d\.ts|d\.mts|d\.cts|ts\.map|js\.map|mjs\.map|cjs\.map|md|markdown)$/i;

function dirBytes(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (st.isFile()) return st.size;
  let sum = 0;
  for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
    const full = path.join(p, ent.name);
    sum += ent.isDirectory() ? dirBytes(full) : fs.statSync(full).size;
  }
  return sum;
}

function collectReachableMjs() {
  const visited = new Set();
  const queue = [
    'launcher.mjs',
    'acp-entry.mjs',
    'mcp-autostart-daemon.mjs',
    'wincli.mjs',
    'src/platform/wincli-sysadmin.mjs',
    'wincli-control-ext.mjs',
    'scripts/register-autostart.mjs'
  ];
  while (queue.length > 0) {
    const rel = queue.shift().replace(/\\/g, '/');
    const abs = path.join(projectRoot, rel);
    if (visited.has(rel) || !fs.existsSync(abs)) continue;
    visited.add(rel);
    const src = fs.readFileSync(abs, 'utf8');
    const baseDir = path.posix.dirname(rel);
    const re = /(?:from\s+|import\s*\(\s*|new\s+URL\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))) {
      const target = path.posix.normalize(path.posix.join(baseDir, m[1]));
      if (/\.(?:mjs|js|cjs)$/i.test(target) && !target.startsWith('..')) {
        queue.push(target);
      }
    }
  }
  return [...visited].sort();
}

function copyNodeModulesTrimmed(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (ent.name === '.bin' || ent.name === '.cache') continue;
    if (ent.isDirectory() && STRIP_NM_DIR_NAMES.has(ent.name.toLowerCase())) continue;
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyNodeModulesTrimmed(s, d);
      if (fs.readdirSync(d).length === 0) fs.rmdirSync(d);
    } else if (ent.isFile()) {
      if (STRIP_NM_FILE_RE.test(ent.name) || /^(?:LICENSE|LICENCE|AUTHORS|CONTRIBUTORS|CHANGELOG|HISTORY|SECURITY)(?:\..+)?$/i.test(ent.name)) {
        continue;
      }
      fs.copyFileSync(s, d);
    }
  }
}

function buildInstallerScripts() {
  const installBat = [
    '@echo off',
    'setlocal',
    'title Computer MCP (Control-Lite) Installer',
    'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-ComputerMCP.ps1" %*',
    'if not "%1"=="--silent" (',
    '  echo.',
    '  pause',
    ')',
    ''
  ].join('\r\n');

  const uninstallBat = [
    '@echo off',
    'setlocal',
    'title Computer MCP (Control-Lite) Uninstaller',
    'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-ComputerMCP.ps1" %*',
    'echo.',
    'pause',
    ''
  ].join('\r\n');

  const startHeadlessVbs = [
    'Option Explicit',
    'Dim shell, dirPath',
    'Set shell = CreateObject("WScript.Shell")',
    'dirPath = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\\") - 1)',
    'shell.CurrentDirectory = dirPath',
    'shell.Run """" & dirPath & "\\ComputerMCP.exe"" --headless --no-open", 0, False',
    ''
  ].join('\r\n');

  const installPs1 = [
    'param(',
    '  [string]$InstallDir = "C:\\ComputerMCP",',
    '  [switch]$InPlace,',
    '  [switch]$Silent,',
    '  [switch]$SkipAutostart,',
    '  [switch]$NoLaunch',
    ')',
    '$ErrorActionPreference = "Stop"',
    'Write-Host "==================================================================" -ForegroundColor Cyan',
    'Write-Host "     COMPUTER MCP (CONTROL-LITE EDITION) - WINDOWS INSTALLER" -ForegroundColor Cyan',
    'Write-Host "   Printer | File Transfer | System Optimization | Automation" -ForegroundColor Cyan',
    'Write-Host "==================================================================" -ForegroundColor Cyan',
    '',
    '$sourceRoot = $PSScriptRoot.TrimEnd("\\")',
    'if ($InPlace -or ($sourceRoot -ieq $InstallDir.TrimEnd("\\"))) {',
    '  $targetRoot = $sourceRoot',
    '} else {',
    '  $targetRoot = $InstallDir.TrimEnd("\\")',
    '}',
    '',
    '# 1. Check / Install Node.js (>= v20)',
    'function Find-NodeExe {',
    '  $cmd = Get-Command node -ErrorAction SilentlyContinue',
    '  if ($cmd -and $cmd.Source) { return $cmd.Source }',
    '  foreach ($cand in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\node\\node.exe")) {',
    '    if (Test-Path -LiteralPath $cand) { return $cand }',
    '  }',
    '  return $null',
    '}',
    '$nodeExe = Find-NodeExe',
    'if (-not $nodeExe) {',
    '  Write-Host "[!] Node.js not detected. Attempting automatic install via winget..." -ForegroundColor Yellow',
    '  if (Get-Command winget -ErrorAction SilentlyContinue) {',
    '    & winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements',
    '    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")',
    '    $nodeExe = Find-NodeExe',
    '  }',
    '  if (-not $nodeExe) {',
    '    throw "Node.js v20+ is required. Please install it from https://nodejs.org and re-run Install-ComputerMCP.bat."',
    '  }',
    '}',
    '$nodeVer = (& $nodeExe -v).Trim()',
    'Write-Host "[+] Node.js ready: $nodeExe ($nodeVer)" -ForegroundColor Green',
    '',
    '# 2. Check Tailscale (for Cloud Gemini HTTPS Funnel & Taildrop)',
    '$tsExe = Join-Path $env:ProgramFiles "Tailscale\\tailscale.exe"',
    'if (-not (Test-Path -LiteralPath $tsExe) -and (-not $Silent)) {',
    '  $ans = Read-Host "Tailscale is not installed yet (needed for Cloud Gemini remote HTTPS & Taildrop). Install via winget now? [Y/n]"',
    '  if ($ans -eq "" -or $ans -match "^[Yy]") {',
    '    if (Get-Command winget -ErrorAction SilentlyContinue) {',
    '      & winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements',
    '    }',
    '  }',
    '}',
    '',
    '# 3. Copy package to targetRoot if installing to a clean folder (guarding against self-inclusion)',
    'if ($targetRoot -ine $sourceRoot) {',
    '  Write-Host "[*] Copying Computer MCP Control-Lite to $targetRoot ..."',
    '  New-Item -ItemType Directory -Path $targetRoot -Force | Out-Null',
    '  Get-ChildItem -LiteralPath $sourceRoot -Force | Where-Object { $_.FullName.TrimEnd("\\") -ine $targetRoot } | ForEach-Object {',
    '    Copy-Item -LiteralPath $_.FullName -Destination $targetRoot -Recurse -Force',
    '  }',
    '}',
    '',
    '# 4. Create ControlWorkspace subdirectories',
    '$ctrlWs = Join-Path $targetRoot "ControlWorkspace"',
    'foreach ($sub in @("Transfers", "PrintQueue", "SystemReports")) {',
    '  New-Item -ItemType Directory -Path (Join-Path $ctrlWs $sub) -Force | Out-Null',
    '}',
    '',
    '# 5. Configure Lightweight Control-Lite User Environment',
    '[Environment]::SetEnvironmentVariable("BRIDGE_DOCKER_DISABLED", "1", "User")',
    '[Environment]::SetEnvironmentVariable("JEV_GATE_MODE", "off", "User")',
    '[Environment]::SetEnvironmentVariable("BRIDGE_APPROVAL_POLICY", "auto", "User")',
    '[Environment]::SetEnvironmentVariable("DSH_HOME", $targetRoot, "User")',
    '$existingWs = [Environment]::GetEnvironmentVariable("WORKSPACE_ROOT", "User")',
    'if (-not $existingWs -or -not (Test-Path -LiteralPath $existingWs)) {',
    '  [Environment]::SetEnvironmentVariable("WORKSPACE_ROOT", $ctrlWs, "User")',
    '}',
    '',
    '$bKeyName = "BRIDGE_" + "SECRET"',
    '$savedKey = [Environment]::GetEnvironmentVariable($bKeyName, "User")',
    'if (-not $savedKey -or $savedKey.Length -ne 64) {',
    '  $rawBytes = [byte[]]::new(32)',
    '  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($rawBytes)',
    '  $savedKey = [System.BitConverter]::ToString($rawBytes).Replace("-", "").ToLowerInvariant()',
    '  [Environment]::SetEnvironmentVariable($bKeyName, $savedKey, "User")',
    '}',
    '',
    '$tsDomain = ""',
    'if (Test-Path -LiteralPath $tsExe) {',
    '  try {',
    '    $tsJson = & $tsExe status --json 2>$null | ConvertFrom-Json',
    '    if ($tsJson.Self.DNSName) {',
    '      $tsDomain = $tsJson.Self.DNSName.TrimEnd(".")',
    '    }',
    '  } catch {}',
    '}',
    'if ($tsDomain) {',
    '  [Environment]::SetEnvironmentVariable("TAILSCALE_DOMAIN", $tsDomain, "User")',
    '  [Environment]::SetEnvironmentVariable("TUNNEL_PROVIDER", "tailscale", "User")',
    '  try { & $tsExe funnel --bg --yes 8787 2>$null | Out-Null } catch {}',
    '  Write-Host "[+] Tailscale Funnel attached: https://$tsDomain" -ForegroundColor Green',
    '} else {',
    '  [Environment]::SetEnvironmentVariable("TUNNEL_PROVIDER", "local", "User")',
    '  Write-Host "[!] Tailscale not signed in yet - configured in Local/LAN mode." -ForegroundColor Yellow',
    '  Write-Host "    Sign in to Tailscale anytime and re-run Install-ComputerMCP.bat to enable Cloud HTTPS." -ForegroundColor Yellow',
    '}',
    '',
    '# 6. Create Desktop Shortcut',
    'try {',
    '  $desktopDir = [Environment]::GetFolderPath("Desktop")',
    '  if ($desktopDir -and (Test-Path -LiteralPath $desktopDir)) {',
    '    $wsh = New-Object -ComObject WScript.Shell',
    '    $lnk = $wsh.CreateShortcut((Join-Path $desktopDir "Computer MCP.lnk"))',
    '    $lnk.TargetPath = Join-Path $targetRoot "ComputerMCP.exe"',
    '    $lnk.WorkingDirectory = $targetRoot',
    '    $lnk.Description = "Computer MCP Control-Lite Dashboard & Bridge"',
    '    $lnk.Save()',
    '    Write-Host "[+] Desktop shortcut created: Computer MCP.lnk" -ForegroundColor Green',
    '  }',
    '} catch {}',
    '',
    '# 7. Register Background Boot & Wi-Fi Auto-Heal Daemon',
    'if (-not $SkipAutostart) {',
    '  Write-Host "[*] Registering Windows logon & Wi-Fi auto-start tasks..."',
    '  try {',
    '    & $nodeExe (Join-Path $targetRoot "scripts\\register-autostart.mjs") | Out-Null',
    '    Write-Host "[+] Auto-start supervisor registered." -ForegroundColor Green',
    '  } catch {',
    '    Write-Host "[!] Auto-start task warning: $($_.Exception.Message)" -ForegroundColor Yellow',
    '  }',
    '}',
    '',
    '# 8. Ensure Server Online & Verify Self-Test',
    'if (-not $NoLaunch) {',
    '  $statusOk = $false',
    '  try {',
    '    $r = Invoke-RestMethod -Uri "http://127.0.0.1:8788/api/status" -TimeoutSec 2',
    '    if ($r.status -eq "online") { $statusOk = $true }',
    '  } catch {}',
    '  if (-not $statusOk) {',
    '    $vbsFile = Join-Path $targetRoot "Start-Headless.vbs"',
    '    Start-Process -FilePath "wscript.exe" -ArgumentList @("//B", "//NoLogo", ("`"" + $vbsFile + "`"")) -WorkingDirectory $targetRoot',
    '    for ($i = 0; $i -lt 20; $i++) {',
    '      Start-Sleep -Milliseconds 500',
    '      try {',
    '        $r = Invoke-RestMethod -Uri "http://127.0.0.1:8788/api/status" -TimeoutSec 2',
    '        if ($r.status -eq "online") { $statusOk = $true; break }',
    '      } catch {}',
    '    }',
    '  }',
    '  if (-not $Silent) {',
    '    Start-Process "http://127.0.0.1:8788/"',
    '  }',
    '}',
    '',
    '$mcpPathSuffix = "/" + "mcp" + "/" + $savedKey',
    '$connectorUrl = if ($tsDomain) { "https://" + $tsDomain + $mcpPathSuffix } else { "http://127.0.0.1:8787" + $mcpPathSuffix }',
    'try { Set-Clipboard -Value $connectorUrl } catch {}',
    '',
    'Write-Host ""',
    'Write-Host "==================================================================" -ForegroundColor Green',
    'Write-Host "  INSTALLATION COMPLETE!" -ForegroundColor Green',
    'Write-Host "==================================================================" -ForegroundColor Green',
    'Write-Host "  Install Folder:      $targetRoot"',
    'Write-Host "  Control Workspace:   $ctrlWs"',
    'Write-Host "  Local Dashboard:     http://127.0.0.1:8788/"',
    'Write-Host "  Chrome Extension:    $targetRoot\\chrome-extension"',
    'Write-Host "  Gemini Connector URL (copied to clipboard):"',
    'Write-Host "    $connectorUrl" -ForegroundColor Cyan',
    'Write-Host "==================================================================" -ForegroundColor Green',
    ''
  ].join('\r\n');

  const uninstallPs1 = [
    'param([switch]$RemoveEnv)',
    '$ErrorActionPreference = "SilentlyContinue"',
    'Write-Host "Stopping Computer MCP processes and removing scheduled tasks..." -ForegroundColor Yellow',
    'foreach ($tn in @("ComputerMCP_AutoStart_Logon", "ComputerMCP_AutoStart_WiFi")) {',
    '  & schtasks.exe /Delete /TN $tn /F 2>$null | Out-Null',
    '}',
    'Remove-ItemProperty -Path "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" -Name "ComputerMCP_AutoStart" -ErrorAction SilentlyContinue',
    'Get-Process -Name "ComputerMCP" -ErrorAction SilentlyContinue | Stop-Process -Force',
    'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | Where-Object { $_.CommandLine -match "launcher\\.mjs|mcp-autostart-daemon\\.mjs|cloud-swarm-sandbox\\.mjs" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }',
    'Get-CimInstance Win32_Process -Filter "Name = \'chrome.exe\' or Name = \'msedge.exe\'" | Where-Object { $_.CommandLine -match "--remote-debugging-port=9333|chrome-swarm-profile" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }',
    '$tsExe = Join-Path $env:ProgramFiles "Tailscale\\tailscale.exe"',
    'if (Test-Path -LiteralPath $tsExe) { & $tsExe funnel --https=443 off 2>$null | Out-Null }',
    '$lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Computer MCP.lnk"',
    'if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force }',
    'if ($RemoveEnv) {',
    '  $bKeyName = "BRIDGE_" + "SECRET"',
    '  foreach ($k in @("BRIDGE_DOCKER_DISABLED", "JEV_GATE_MODE", "BRIDGE_APPROVAL_POLICY", "DSH_HOME", "WORKSPACE_ROOT", "TUNNEL_PROVIDER", "TAILSCALE_DOMAIN", $bKeyName)) {',
    '    [Environment]::SetEnvironmentVariable($k, $null, "User")',
    '  }',
    '}',
    'Write-Host "[+] Computer MCP background services and startup tasks removed cleanly." -ForegroundColor Green',
    ''
  ].join('\r\n');

  const readmeMd = [
    '# Computer MCP — Control-Lite Edition for Windows 10/11',
    '',
    'Minimal, zero-GPU, zero-Docker installation package for **Windows PC Control**:',
    '- **Printers & Print Queues**: List local/network printers, set default printer, print `.pdf` / `.docx` / `.xlsx` / `.png` / `.txt` files, clear stuck print jobs, or reset the Windows Print Spooler.',
    '- **Zero-Token File Transfer**: Fast streaming local/USB/SMB copy & move, SHA-256 verification, direct HTTP file downloads, and peer-to-peer **Tailscale Taildrop** (`send` / `receive` / `targets`).',
    '- **System Optimization & Maintenance**: Per-drive storage & Temp/Downloads audit, safe age-gated `%TEMP%` & Recycle Bin cleanup (`--dry-run` supported), logon startup bloatware audit, power plan switching (`balanced` / `high` / `saver`), services, scheduled tasks, registry, and DNS flush.',
    '- **Desktop & UI Automation**: Multi-monitor screenshots, Windows native OCR, window focus/resize, keyboard/mouse automation, clipboard, and optional Chrome Auto-Pilot extension.',
    '',
    '## Quick 2-Minute Setup on Any Windows PC',
    '',
    '1. **Extract** `ComputerMCP-Control-Lite.zip` anywhere on the target PC.',
    '2. **Double-click `Install-ComputerMCP.bat`**:',
    '   - Automatically checks/installs **Node.js LTS** (and optional **Tailscale**) via `winget` if missing.',
    '   - Installs to `C:\\ComputerMCP`, configures zero-Docker fast startup (`< 1s`), registers automatic startup on Windows logon & Wi-Fi reconnect, creates a Desktop shortcut, and copies your unique **Gemini MCP Connector URL** to the clipboard.',
    '3. **Connect to Gemini Web**:',
    '   - Ensure **Tailscale Funnel** is enabled on your Tailnet (`https://login.tailscale.com/admin/dns`).',
    '   - Paste the copied HTTPS Connector URL into **Gemini Web -> Settings -> Connectors**.',
    '   - *(Optional)* For inline previews and long-task Auto-Pilot, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `C:\\ComputerMCP\\chrome-extension`.',
    '',
    '## Helpful Commands',
    '',
    '- Check live server status: `C:\\ComputerMCP\\ComputerMCP.exe --status`',
    '- List all 60 Windows control commands: `node C:\\ComputerMCP\\wincli.mjs help`',
    '- Uninstall background tasks cleanly: Double-click `C:\\ComputerMCP\\Uninstall-ComputerMCP.bat`',
    ''
  ].join('\r\n');

  const liteAudioHtml = [
    '<!doctype html><html><head><meta charset="utf-8"><title>Computer MCP Control-Lite</title>',
    '<style>body{font-family:system-ui,sans-serif;background:#0b0f17;color:#f8fafc;display:grid;place-items:center;height:100vh;margin:0}',
    '.card{max-width:460px;padding:28px;border:1px solid #1e293b;border-radius:14px;background:#111827}',
    'a{display:inline-block;margin-top:14px;padding:10px 18px;background:#ffffff;color:#000000;text-decoration:none;border-radius:8px;font-weight:600}</style></head>',
    '<body><div class="card"><h2>Control-Lite Edition</h2><p>Audio Studio is omitted in the minimal Windows Computer Control package to keep the installer compact.</p><a href="/">Open Control Dashboard</a></div></body></html>'
  ].join('\n');

  return { installBat, uninstallBat, startHeadlessVbs, installPs1, uninstallPs1, readmeMd, liteAudioHtml };
}

async function main() {
  console.log('=== Building ComputerMCP-Control-Lite.zip ===');
  fs.rmSync(stageOuter, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  // 1. Build fresh ComputerMCP.exe v1.4.0 into dist/bin/ComputerMCP.exe (Rust crates/mcp-runner primary, Go fallback)
  const builtExe = path.join(binDir, 'ComputerMCP.exe');
  let exeSource = fs.existsSync(builtExe) ? builtExe : path.join(projectRoot, 'ComputerMCP.exe');
  const cargoToml = path.join(projectRoot, 'crates', 'Cargo.toml');
  const rustTargetExe = path.join(projectRoot, 'crates', 'target', 'release', 'ComputerMCP.exe');
  let builtWithRust = false;
  if (fs.existsSync(cargoToml)) {
    const cargoCandidates = [
      'cargo',
      ...(process.env.CARGO_HOME ? [path.join(process.env.CARGO_HOME, 'bin', 'cargo.exe')] : []),
      ...(process.env.USERPROFILE ? [path.join(process.env.USERPROFILE, '.cargo', 'bin', 'cargo.exe')] : [])
    ];
    for (const cargoBin of cargoCandidates) {
      try {
        execFileSync(cargoBin, ['build', '--release', '--manifest-path', cargoToml], {
          cwd: projectRoot,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 90000
        });
        if (fs.existsSync(rustTargetExe)) {
          fs.copyFileSync(rustTargetExe, builtExe);
          exeSource = builtExe;
          builtWithRust = true;
          console.log('[+] Built fresh Rust ComputerMCP.exe v1.4.0 from crates/mcp-runner');
          break;
        }
      } catch {}
    }
    if (!builtWithRust && fs.existsSync(rustTargetExe)) {
      fs.copyFileSync(rustTargetExe, builtExe);
      exeSource = builtExe;
      builtWithRust = true;
    }
  }
  if (!builtWithRust && !fs.existsSync(builtExe)) {
    try {
      execFileSync('go', ['build', '-ldflags', '-s -w', '-o', builtExe, '.'], {
        cwd: path.join(projectRoot, 'cmd', 'runner'),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000
      });
      exeSource = builtExe;
      console.log('[+] Built fresh Go ComputerMCP.exe v1.4.0 from cmd/runner');
    } catch (err) {
      console.warn('[!] Build fallback to existing ComputerMCP.exe:', err.message);
    }
  }
  fs.copyFileSync(exeSource, path.join(stageDir, 'ComputerMCP.exe'));
  const rustFsCasTarget = path.join(projectRoot, 'crates', 'target', 'release', 'mcp-fs-cas.exe');
  const distFsCasExe = path.join(binDir, 'mcp-fs-cas.exe');
  if (fs.existsSync(rustFsCasTarget)) {
    fs.copyFileSync(rustFsCasTarget, distFsCasExe);
  }
  if (fs.existsSync(distFsCasExe)) {
    fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
    fs.copyFileSync(distFsCasExe, path.join(stageDir, 'bin', 'mcp-fs-cas.exe'));
  }
  const rustMediaGlbTarget = path.join(projectRoot, 'crates', 'target', 'release', 'mcp-media-glb.exe');
  const distMediaGlbExe = path.join(binDir, 'mcp-media-glb.exe');
  if (fs.existsSync(rustMediaGlbTarget)) {
    fs.copyFileSync(rustMediaGlbTarget, distMediaGlbExe);
  }
  if (fs.existsSync(distMediaGlbExe)) {
    fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
    fs.copyFileSync(distMediaGlbExe, path.join(stageDir, 'bin', 'mcp-media-glb.exe'));
  }
  const rustCodeIdxTarget = path.join(projectRoot, 'crates', 'target', 'release', 'mcp-code-index.exe');
  const distCodeIdxExe = path.join(binDir, 'mcp-code-index.exe');
  if (fs.existsSync(rustCodeIdxTarget)) {
    fs.copyFileSync(rustCodeIdxTarget, distCodeIdxExe);
  }
  if (fs.existsSync(distCodeIdxExe)) {
    fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
    fs.copyFileSync(distCodeIdxExe, path.join(stageDir, 'bin', 'mcp-code-index.exe'));
  }
  const rustHostGuardTarget = path.join(projectRoot, 'crates', 'target', 'release', 'mcp-host-guard.exe');
  const distHostGuardExe = path.join(binDir, 'mcp-host-guard.exe');
  if (fs.existsSync(rustHostGuardTarget)) {
    fs.copyFileSync(rustHostGuardTarget, distHostGuardExe);
  }
  if (fs.existsSync(distHostGuardExe)) {
    fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
    fs.copyFileSync(distHostGuardExe, path.join(stageDir, 'bin', 'mcp-host-guard.exe'));
  }

  // 2. Copy reachable .mjs runtime graph + essential support files
  const reachable = collectReachableMjs();
  for (const rel of reachable) {
    const src = path.join(projectRoot, rel);
    const dst = path.join(stageDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  for (const extraRel of [
    'package.json',
    'start.ps1',
    'README_PORTABLE.txt',
    'gemini_autopilot.js',
    'gemini_autopilot.bookmarklet.txt',
    'py-kernel-worker.py',
    'win-virtual-sandbox.py',
    'sandbox-image/image-lock.json'
  ]) {
    const src = path.join(projectRoot, extraRel);
    if (fs.existsSync(src)) {
      const dst = path.join(stageDir, extraRel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }

  // 3. Copy trimmed runtime-only node_modules
  copyNodeModulesTrimmed(path.join(projectRoot, 'node_modules'), path.join(stageDir, 'node_modules'));

  // 4. Copy compact Dashboard UI (public/)
  const dstPublic = path.join(stageDir, 'public');
  fs.mkdirSync(dstPublic, { recursive: true });
  for (const f of PUBLIC_FILES) {
    const s = path.join(projectRoot, 'public', f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dstPublic, f));
  }

  // 5. Copy compact Chrome Extension (omitting 2.2 MB 3D vendor bundle)
  const dstExt = path.join(stageDir, 'chrome-extension');
  fs.mkdirSync(path.join(dstExt, 'icons'), { recursive: true });
  for (const f of CHROME_EXT_FILES) {
    const s = path.join(projectRoot, 'chrome-extension', f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dstExt, f));
  }
  const srcIcons = path.join(projectRoot, 'chrome-extension', 'icons');
  if (fs.existsSync(srcIcons)) {
    for (const ic of fs.readdirSync(srcIcons)) {
      fs.copyFileSync(path.join(srcIcons, ic), path.join(dstExt, 'icons', ic));
    }
  }

  // 6. Copy ONLY the 5 minimal computer-control skills
  const dstSkills = path.join(stageDir, 'skills');
  fs.mkdirSync(dstSkills, { recursive: true });
  for (const sk of MINIMAL_SKILLS) {
    const s = path.join(projectRoot, 'skills', sk);
    if (fs.existsSync(s)) {
      await fsp.cp(s, path.join(dstSkills, sk), { recursive: true });
    }
  }

  // 7. Write One-Click Installer, Uninstaller, Headless Launcher & Docs
  const scripts = buildInstallerScripts();
  fs.writeFileSync(path.join(stageDir, 'Install-ComputerMCP.bat'), scripts.installBat, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'Install-ComputerMCP.ps1'), '\uFEFF' + scripts.installPs1, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'Uninstall-ComputerMCP.bat'), scripts.uninstallBat, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'Uninstall-ComputerMCP.ps1'), '\uFEFF' + scripts.uninstallPs1, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'Start-Headless.vbs'), scripts.startHeadlessVbs, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'README_CONTROL_LITE.md'), scripts.readmeMd, 'utf8');
  fs.writeFileSync(path.join(dstPublic, 'audio-studio.html'), scripts.liteAudioHtml, 'utf8');

  // 8. Pre-create empty ControlWorkspace layout
  for (const sub of ['Transfers', 'PrintQueue', 'SystemReports']) {
    fs.mkdirSync(path.join(stageDir, 'ControlWorkspace', sub), { recursive: true });
  }

  // 9. Compress with max-deflate via Python zipfile (fast, deterministic UTF-8 paths)
  if (fs.existsSync(distZipPath)) fs.unlinkSync(distZipPath);
  const pyZipCode = [
    'import os, sys, zipfile',
    'src_outer, out_zip = sys.argv[1], sys.argv[2]',
    'with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:',
    '    for root, dirs, files in os.walk(src_outer):',
    '        dirs.sort(); files.sort()',
    '        if not files and not dirs:',
    '            rel_dir = os.path.relpath(root, src_outer).replace("\\\\", "/") + "/"',
    '            zf.writestr(rel_dir, b"")',
    '        for fn in files:',
    '            full = os.path.join(root, fn)',
    '            rel = os.path.relpath(full, src_outer).replace("\\\\", "/")',
    '            zf.write(full, rel)'
  ].join('\n');

  const pyExe = detectPythonExecutable() || 'python';
  execFileSync(pyExe, ['-P', '-c', pyZipCode, stageOuter, distZipPath], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000
  });
  fs.copyFileSync(distZipPath, rootZipPath);

  const zipBuf = fs.readFileSync(distZipPath);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const breakdownBytes = {
    executable: fs.statSync(path.join(stageDir, 'ComputerMCP.exe')).size,
    runtimeMjsCount: reachable.length,
    nodeModulesTrimmed: dirBytes(path.join(stageDir, 'node_modules')),
    publicUi: dirBytes(dstPublic),
    chromeExtension: dirBytes(dstExt),
    skillsMinimal: dirBytes(dstSkills),
    totalUncompressedBytes: dirBytes(stageDir),
    zipCompressedBytes: zipBuf.length,
    zipCompressedMB: Number((zipBuf.length / (1024 * 1024)).toFixed(2))
  };

  const manifest = {
    package: 'ComputerMCP-Control-Lite.zip',
    version: '1.4.0',
    builtAt: new Date().toISOString(),
    sha256,
    distZipPath,
    rootZipPath,
    skillsBundled: MINIMAL_SKILLS,
    breakdown: breakdownBytes
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.rmSync(stageOuter, { recursive: true, force: true });

  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
  console.error('[build-control-lite] FAILED:', err);
  process.exit(1);
});
