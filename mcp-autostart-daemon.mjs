#!/usr/bin/env node
/**
 * mcp-autostart-daemon.mjs — Unified Device Boot & Wi-Fi Reconnect Supervisor
 * Supervises @Local MCP / @Local MCP 2 (ComputerMCP.exe :8787/:8788),
 * @S22 MCP (s22-mcp-server.mjs :8807/:8808), Note MCP (:8797/:8798),
 * and self-heals Tailscale Funnel + Wireless ADB whenever the PC boots or Wi-Fi connects/changes.
 */

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probePublicFunnel, createFunnelHealState } from './src/infra/funnel-probe.mjs';
import { runHostResourceGuard } from './src/infra/host-resource-guard.mjs';
import { runRustCheckModifiers, runRustSupervisorProbe } from './src/infra/rust-host-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DAEMON_PORT = Number(process.env.MCP_AUTOSTART_PORT || 18799);
const PROJECT_ROOT = __dirname;
const AGENTS_DIR = path.join(PROJECT_ROOT, '.agents');
const LOGS_DIR = path.join(PROJECT_ROOT, 'logs');
const STATUS_FILE = path.join(AGENTS_DIR, 'autostart-status.json');
const RECONCILE_LOCK_FILE = path.join(AGENTS_DIR, 'autostart-reconcile.lock');
const LOG_FILE = path.join(LOGS_DIR, 'autostart-daemon.log');

const S22_DIR = './workspace';
const S22_SCRIPT = path.join(S22_DIR, 's22-mcp-server.mjs');
const NOTE_DIR = './workspace';
const NOTE_SCRIPT = path.join(NOTE_DIR, 'note-mcp-server.mjs');
const JEV_DIR = process.env.JEV_HOME || './workspace';
const JEV_NOTARY_SCRIPT = path.join(JEV_DIR, 'notary.py');
const COMPUTER_MCP_EXE = path.join(PROJECT_ROOT, 'ComputerMCP.exe');
const TAILSCALE_EXE = process.env.TAILSCALE_BIN || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
const ANYDESK_TRACES = [
  path.join(process.env.ProgramData || 'C:\\ProgramData', 'AnyDesk', 'ad_svc.trace'),
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'AnyDesk', 'ad.trace')
];

fs.mkdirSync(AGENTS_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

function logLine(msg) {
  const line = `${new Date().toISOString()} [AutoStart] ${msg}\n`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {}
}

function execFileAsync(bin, args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err?.code ?? 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? err.message : null
      });
    });
  });
}

function httpRequestJson(urlStr, { method = 'GET', body = null, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        timeout: timeoutMs,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': payload.length
        } : {}
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, json, raw });
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, error: 'timeout' }); });
      req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message }));
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      resolve({ ok: false, status: 0, error: err.message });
    }
  });
}

export function getActiveIpv4Snapshot() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [iface, addrs] of Object.entries(nets)) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
        list.push({ iface, address: a.address, cidr: a.cidr || a.address });
      }
    }
  }
  list.sort((a, b) => `${a.iface}:${a.address}`.localeCompare(`${b.iface}:${b.address}`));
  const fingerprint = list.map((x) => `${x.iface}=${x.address}`).join('|');
  const hasLanOrWifi = list.some((x) => !/WSL|Hyper-V|Loopback/i.test(x.iface));
  const wifiIps = list.filter((x) => /Wi-Fi|WLAN|Wireless|Ethernet/i.test(x.iface) && !/WSL|vEthernet|Hyper-V/i.test(x.iface));
  return { list, allIpv4: list, fingerprint, hasLanOrWifi, wifiIps };
}

function spawnDetachedHidden(exe, args, cwd, logName = null) {
  let stdio = 'ignore';
  let outFd = null;
  if (logName) {
    try {
      const logDir = path.join(cwd, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const lp = path.join(logDir, logName);
      outFd = fs.openSync(lp, 'a');
      stdio = ['ignore', outFd, outFd];
    } catch {
      stdio = 'ignore';
    }
  }
  const child = spawn(exe, args, {
    cwd,
    detached: true,
    windowsHide: true,
    stdio,
    env: { ...process.env, BRIDGE_APPROVAL_POLICY: process.env.BRIDGE_APPROVAL_POLICY || 'auto' }
  });
  child.unref();
  if (outFd !== null) {
    try { fs.closeSync(outFd); } catch {}
  }
  return child.pid;
}

async function waitForHttpOk(urlStr, maxWaitMs = 12000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const r = await httpRequestJson(urlStr, { timeoutMs: 2000 });
    if (r.ok) return r;
    await new Promise((res) => setTimeout(res, 600));
  }
  return { ok: false, status: 0, error: 'readiness_timeout' };
}

// DSH idle RAM recycle: if the DSH process exceeds 1.2 GB private bytes while idle,
// gracefully restart it so the heap returns to baseline.
const DSH_PORT = 11435;
const DSH_RAM_THRESHOLD_MB = 1200;
let dshRecycleInFlight = false;

async function getDshPrivateMb() {
  // Use PowerShell Get-Process to retrieve WorkingSet in KB for the process on port DSH_PORT
  const r = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-NetTCPConnection -LocalPort ${DSH_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; ` +
      `if ($p) { $proc = Get-Process -Id $p.OwningProcess -ErrorAction SilentlyContinue; ` +
      `if ($proc) { [math]::Round($proc.WorkingSet64 / 1MB, 1) } else { 0 } } else { 0 }`
    ],
    8000
  );
  const mb = parseFloat((r.stdout || '').trim());
  return isNaN(mb) ? 0 : mb;
}

async function getDshRunningJobs() {
  // Check /api/jobs on DSH for any running jobs
  const r = await httpRequestJson(`http://127.0.0.1:${DSH_PORT}/api/jobs`, { timeoutMs: 2000 });
  if (!r.ok || !r.json) return -1; // unknown / not reachable
  const jobs = Array.isArray(r.json) ? r.json : (Array.isArray(r.json?.jobs) ? r.json.jobs : []);
  return jobs.filter(j => j.status === 'running').length;
}

let dshRestartUnsupported = false;
export async function recycleDshIfIdle() {
  if (dshRecycleInFlight || dshRestartUnsupported) return { skipped: true, reason: dshRestartUnsupported ? 'restart_endpoint_unsupported' : 'in-flight' };
  const statusProbe = await httpRequestJson(`http://127.0.0.1:${DSH_PORT}/api/jobs`, { timeoutMs: 1200 });
  if (!statusProbe.ok) {
    // Prebuilt DSH v0.2.2+ runs as an ephemeral/IPC Cordis worker rather than a persistent :11435 web server.
    return { skipped: true, reason: 'prebuilt_ipc_mode_no_daemon_port' };
  }
  dshRecycleInFlight = true;
  try {
    const mb = await getDshPrivateMb();
    if (mb < DSH_RAM_THRESHOLD_MB) return { skipped: true, reason: 'below_threshold', mb };
    const runningJobs = await getDshRunningJobs();
    if (runningJobs > 0) return { skipped: true, reason: 'has_running_jobs', runningJobs, mb };
    logLine(`[DSH recycle] Private=${mb} MB > ${DSH_RAM_THRESHOLD_MB} MB threshold, no running jobs — requesting graceful restart.`);
    // Ask DSH to restart itself via its /api/restart endpoint (or POST with empty body)
    const restartRes = await httpRequestJson(`http://127.0.0.1:${DSH_PORT}/restart`, {
      method: 'POST', body: {}, timeoutMs: 5000
    });
    if (restartRes.ok) {
      logLine('[DSH recycle] Restart acknowledged; waiting for readiness...');
      await new Promise(r => setTimeout(r, 3000));
      await waitForHttpOk(`http://127.0.0.1:${DSH_PORT}`, 20000);
      logLine('[DSH recycle] DSH back online after recycle.');
      return { recycled: true, mb };
    }
    if (restartRes.status === 404 || restartRes.status === 405) {
      dshRestartUnsupported = true;
      logLine(`[DSH recycle] Port ${DSH_PORT} returned ${restartRes.status} (no /restart endpoint); disabling repeated HTTP recycle probes.`);
      return { skipped: true, reason: 'restart_endpoint_unsupported', mb };
    }
    logLine(`[DSH recycle] Restart request returned ${restartRes.status}; skipping.`);
    return { skipped: true, reason: 'restart_rejected', mb };
  } catch (e) {
    logLine(`[DSH recycle] Error: ${e.message}`);
    return { skipped: true, reason: 'error', error: e.message };
  } finally {
    dshRecycleInFlight = false;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export async function acquireInterProcessLock(
  lockPath = RECONCILE_LOCK_FILE,
  { staleMs = 45000, waitMs = 15000, pollMs = 200, reason = 'manual' } = {}
) {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  } catch {}
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, startedAt: Date.now(), reason }), 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        try {
          const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          if (cur?.pid === process.pid && cur?.token === token) {
            fs.rmSync(lockPath, { force: true });
          }
        } catch {
          // Already removed or replaced
        }
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') return null;
      let reclaimed = false;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const owner = JSON.parse(raw);
        const ageMs = Date.now() - Number(owner?.startedAt || 0);
        if (!Number.isInteger(owner?.pid) || ageMs > staleMs || !isPidAlive(owner.pid)) {
          fs.rmSync(lockPath, { force: true });
          reclaimed = true;
        }
      } catch {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > Math.min(staleMs, 5000)) {
            fs.rmSync(lockPath, { force: true });
            reclaimed = true;
          }
        } catch {
          reclaimed = true;
        }
      }
      if (reclaimed) continue;
      if (Date.now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, Math.max(20, pollMs)));
    }
  }
}

export function createBridgeFreezeTracker({ threshold = 6, cooldownMs = 10 * 60 * 1000 } = {}) {
  let consecutiveRecovering = 0;
  let lastHealAt = -Infinity;
  let totalHeals = 0;

  return {
    recordHealthy() {
      consecutiveRecovering = 0;
    },
    recordUnresponsive(nowMs = Date.now()) {
      consecutiveRecovering += 1;
      const inCooldown = (nowMs - lastHealAt) < cooldownMs;
      if (consecutiveRecovering >= threshold && !inCooldown) {
        const count = consecutiveRecovering;
        lastHealAt = nowMs;
        totalHeals += 1;
        consecutiveRecovering = 0;
        return { shouldRecycleChild: true, consecutiveRecovering: count, totalHeals, reason: 'freeze_threshold_reached' };
      }
      return {
        shouldRecycleChild: false,
        consecutiveRecovering,
        totalHeals,
        reason: inCooldown ? 'cooldown' : 'below_threshold'
      };
    },
    getState() {
      return { consecutiveRecovering, lastHealAt, totalHeals, threshold, cooldownMs };
    }
  };
}

const bridgeFreezeTracker = createBridgeFreezeTracker({ threshold: 6, cooldownMs: 10 * 60 * 1000 });

async function recycleHungComputerMcpChild() {
  if (process.platform !== 'win32') return { recycledPids: [] };
  const rustRecycle = await runRustSupervisorProbe({ recycle: true });
  if (rustRecycle) {
    return { recycledPids: Array.isArray(rustRecycle.recycledPids) ? rustRecycle.recycledPids : [] };
  }
  const ps = [
    '$supPids = @(Get-CimInstance Win32_Process -Filter "Name=\'ComputerMCP.exe\'" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessId);',
    'if (-not $supPids.Count) { "[]"; exit 0 }',
    '$children = @(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" -ErrorAction SilentlyContinue | Where-Object { $supPids -contains $_.ParentProcessId -and $_.CommandLine -like "*launcher.mjs*" });',
    '$killed = @();',
    'foreach ($c in $children) { try { Stop-Process -Id $c.ProcessId -Force -ErrorAction Stop; $killed += [int]$c.ProcessId } catch {} }',
    'ConvertTo-Json -InputObject $killed -Compress'
  ].join(' ');
  const r = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 10000);
  let recycledPids = [];
  try {
    const parsed = JSON.parse((r.stdout || '').trim() || '[]');
    recycledPids = Array.isArray(parsed) ? parsed : (Number.isFinite(parsed) ? [parsed] : []);
  } catch {}
  return { recycledPids };
}

async function ensureComputerMcp() {
  const probe = await httpRequestJson('http://127.0.0.1:8788/api/status', { timeoutMs: 6000 });
  if (probe.ok) {
    bridgeFreezeTracker.recordHealthy();
    return { online: true, started: false, status: probe.json?.status || 'ready', tunnel: probe.json?.tunnel?.status || 'unknown' };
  }
  const bridgeProbe = await httpRequestJson('http://127.0.0.1:8787/', { timeoutMs: 4000 });
  if (bridgeProbe.status > 0) {
    bridgeFreezeTracker.recordHealthy();
    return { online: true, started: false, status: 'ready', tunnel: 'active' };
  }
  // Avoid spawning duplicate ComputerMCP.exe supervisors if one is already running and mid-restart
  if (process.platform === 'win32') {
    const rustSup = await runRustSupervisorProbe({ recycle: false });
    const supervisorAlive = rustSup
      ? Boolean(rustSup.supervisorRunning)
      : /ComputerMCP\.exe/i.test((await execFileAsync('tasklist.exe', ['/FI', 'IMAGENAME eq ComputerMCP.exe', '/NH'], 8000)).stdout);
    if (supervisorAlive) {
      const settled = await waitForHttpOk('http://127.0.0.1:8788/api/status', 10000);
      if (settled.ok) {
        bridgeFreezeTracker.recordHealthy();
        return { online: true, started: false, status: settled.json?.status || 'ready', tunnel: settled.json?.tunnel?.status || 'unknown' };
      }
      const bridgeRetry = await httpRequestJson('http://127.0.0.1:8787/', { timeoutMs: 3500 });
      if (bridgeRetry.status > 0) {
        bridgeFreezeTracker.recordHealthy();
        return { online: true, started: false, status: 'ready', tunnel: 'active' };
      }
      const freezeDecision = bridgeFreezeTracker.recordUnresponsive(Date.now());
      if (freezeDecision.shouldRecycleChild) {
        logLine(`[FreezeHeal] ComputerMCP (:8788/:8787) unresponsive for ${freezeDecision.consecutiveRecovering} consecutive ticks while ComputerMCP.exe is alive — recycling hung launcher.mjs child process so supervisor auto-restarts it...`);
        const { recycledPids } = await recycleHungComputerMcpChild();
        await new Promise((r) => setTimeout(r, 3500));
        const healed = await waitForHttpOk('http://127.0.0.1:8788/api/status', 20000);
        if (healed.ok) bridgeFreezeTracker.recordHealthy();
        logLine(`[FreezeHeal] Post-recycle result: online=${healed.ok} recycledPids=[${recycledPids.join(',')}]`);
        return {
          online: healed.ok,
          started: false,
          freezeHealed: true,
          recycledPids,
          status: healed.json?.status || (healed.ok ? 'ready' : 'recovering')
        };
      }
      logLine(`ComputerMCP.exe already running; skipping duplicate supervisor spawn while it recovers (consecutive=${freezeDecision.consecutiveRecovering}/6, reason=${freezeDecision.reason}).`);
      return { online: false, started: false, status: 'recovering', consecutiveRecovering: freezeDecision.consecutiveRecovering };
    }
  }
  logLine('ComputerMCP (:8788) offline — starting background supervisor...');
  let pid = null;
  if (fs.existsSync(COMPUTER_MCP_EXE)) {
    pid = spawnDetachedHidden(COMPUTER_MCP_EXE, ['--headless', '--no-open'], PROJECT_ROOT);
  } else {
    pid = spawnDetachedHidden(process.execPath, [path.join(PROJECT_ROOT, 'launcher.mjs')], PROJECT_ROOT, 'launcher-autostart.log');
  }
  const ready = await waitForHttpOk('http://127.0.0.1:8788/api/status', 20000);
  if (ready.ok) bridgeFreezeTracker.recordHealthy();
  logLine(`ComputerMCP start result: online=${ready.ok} pid=${pid}`);
  return { online: ready.ok, started: true, pid, status: ready.json?.status || (ready.ok ? 'ready' : 'starting') };
}

async function ensureS22Mcp(reason, netSnap) {
  if (!fs.existsSync(S22_SCRIPT)) {
    return { present: false };
  }
  let probe = await httpRequestJson('http://127.0.0.1:8808/api/status', { timeoutMs: 5000 });
  let started = false;
  let pid = null;
  if (!probe.ok) {
    const mcpProbe = await httpRequestJson('http://127.0.0.1:8807/', { timeoutMs: 2500 });
    if (mcpProbe.status <= 0) {
      logLine('S22 MCP (:8807/:8808) offline — spawning s22-mcp-server.mjs...');
      pid = spawnDetachedHidden(process.execPath, [S22_SCRIPT], S22_DIR, 's22-mcp.log');
      probe = await waitForHttpOk('http://127.0.0.1:8808/api/status', 10000);
      started = true;
      logLine(`S22 MCP start result: online=${probe.ok} pid=${pid}`);
    } else {
      return { present: true, online: true, started: false };
    }
  }
  let wifiKick = null;
  const shouldKickWifi = /wifi|ip-change|boot|logon|manual/i.test(reason) || (probe.ok && !probe.json?.deviceOnline);
  if (probe.ok && shouldKickWifi && netSnap.wifiIps.length > 0) {
    const kick = await httpRequestJson('http://127.0.0.1:8808/api/wifi-kick', {
      method: 'POST',
      body: { reason, hostIps: netSnap.wifiIps.map((x) => x.address) },
      timeoutMs: 8000
    });
    if (kick.ok && kick.json) {
      wifiKick = kick.json;
    }
  }
  return {
    present: true,
    online: probe.ok,
    started,
    pid,
    serial: wifiKick?.serial || probe.json?.serial || null,
    deviceOnline: wifiKick?.deviceOnline ?? probe.json?.deviceOnline ?? false,
    wifiStandbyReady: wifiKick?.wifiStandbyReady ?? probe.json?.wifiStandbyReady ?? null,
    wifiEndpoint: wifiKick?.wifiEndpoint ?? probe.json?.wifiEndpoint ?? null
  };
}

async function ensureNoteMcp(reason = '', netSnap = null) {
  if (!fs.existsSync(NOTE_SCRIPT)) {
    return { present: false };
  }
  let probe = await httpRequestJson('http://127.0.0.1:8798/api/status', { timeoutMs: 3500 });
  let started = false;
  let pid = null;
  if (!probe.ok) {
    const mcpProbe = await httpRequestJson('http://127.0.0.1:8797/', { timeoutMs: 2000 });
    if (mcpProbe.status <= 0) {
      logLine('Note MCP (:8797/:8798) offline — spawning note-mcp-server.mjs...');
      pid = spawnDetachedHidden(process.execPath, [NOTE_SCRIPT], NOTE_DIR, 'note-mcp.log');
      probe = await waitForHttpOk('http://127.0.0.1:8798/api/status', 10000);
      started = true;
      logLine(`Note MCP start result: online=${probe.ok} pid=${pid}`);
    } else {
      return { present: true, online: true, started: false };
    }
  }
  let wifiKick = null;
  const shouldKickWifi = /wifi|ip-change|boot|logon|manual/i.test(reason) || (probe.ok && !probe.json?.deviceOnline);
  if (probe.ok && shouldKickWifi && netSnap?.wifiIps?.length > 0) {
    const kick = await httpRequestJson('http://127.0.0.1:8798/api/wifi-kick', {
      method: 'POST',
      body: { reason, hostIps: netSnap.wifiIps.map((x) => x.address) },
      timeoutMs: 8000
    });
    if (kick.ok && kick.json) {
      wifiKick = kick.json;
    }
  }
  return {
    present: true,
    online: probe.ok,
    started,
    pid,
    serial: wifiKick?.serial || probe.json?.serial || null,
    deviceOnline: wifiKick?.deviceOnline ?? probe.json?.deviceOnline ?? false,
    wifiStandbyReady: wifiKick?.wifiStandbyReady ?? probe.json?.wifiStandbyReady ?? null,
    wifiEndpoint: wifiKick?.wifiEndpoint ?? probe.json?.wifiEndpoint ?? null
  };
}

const funnelHealState = createFunnelHealState({ failThreshold: 2, cooldownMs: 10 * 60 * 1000, primarySlowThresholdMs: 6500 });
let lastPublicFunnelProbeAt = 0;
let lastPublicFunnelResult = null;

async function bringTailscaleUp() {
  const r1 = await execFileAsync(TAILSCALE_EXE, ['up', '--unattended'], 12000);
  if (r1.ok) return r1;
  const combined = `${r1.stderr}\n${r1.stdout}`;
  const m = combined.match(/--hostname=([a-zA-Z0-9._-]+)/);
  if (m) {
    return execFileAsync(TAILSCALE_EXE, ['up', '--unattended', `--hostname=${m[1]}`], 12000);
  }
  return r1;
}

async function ensureTailscaleAndFunnel(netSnap, reason = '') {
  if (!fs.existsSync(TAILSCALE_EXE)) {
    return { installed: false };
  }
  if (!netSnap.hasLanOrWifi) {
    return { installed: true, skippedOffline: true };
  }
  const st = await execFileAsync(TAILSCALE_EXE, ['status', '--json'], 8000);
  let backendState = 'Unknown';
  let dnsName = '';
  let selfOnline = false;
  let healthWarnings = [];
  if (st.ok) {
    try {
      const parsed = JSON.parse(st.stdout);
      backendState = parsed.BackendState || 'Unknown';
      dnsName = String(parsed.Self?.DNSName || '').replace(/\.$/, '');
      selfOnline = Boolean(parsed.Self?.Online);
      healthWarnings = Array.isArray(parsed.Health) ? parsed.Health : [];
    } catch {}
  }
  if (backendState === 'Running' && !selfOnline && healthWarnings.length) {
    logLine(`[TailscaleHealth] Tailscale Self.Online=false: ${healthWarnings[0]}`);
  }
  if (backendState === 'Stopped') {
    logLine('Tailscale BackendState=Stopped on active Wi-Fi/LAN — invoking tailscale up...');
    await bringTailscaleUp();
  }

  const fnJsonRes = await execFileAsync(TAILSCALE_EXE, ['funnel', 'status', '--json'], 8000);
  let allowFunnel = {};
  if (fnJsonRes.ok) {
    try {
      const parsedFn = JSON.parse(fnJsonRes.stdout);
      allowFunnel = parsedFn.AllowFunnel || {};
    } catch {}
  }
  const fn = await execFileAsync(TAILSCALE_EXE, ['funnel', 'status'], 8000);
  const fnText = (fn.stdout + '\n' + fn.stderr).trim();
  const actionsApplied = [];

  // Check whether port 443 Funnel is authoritatively active
  const is443FunnelActive = Boolean(
    allowFunnel[`${dnsName}:443`] ||
    allowFunnel[dnsName] ||
    (fnText.includes(dnsName) && fnText.includes('(Funnel on)') && !fnText.includes(`${dnsName} (tailnet only)`))
  );

  // Ensure main Computer MCP :8787 Funnel on :443 only when Tailscale is signed in with a valid DNSName
  if (dnsName && backendState === 'Running' && !is443FunnelActive) {
    logLine('Re-applying Tailscale Funnel 443 -> 127.0.0.1:8787...');
    const r = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '8787'], 12000);
    actionsApplied.push({ route: '443->8787', ok: r.ok });
  }

  // On NODE-PRIMARY (where S22 MCP is installed), ensure S22 MCP (:8807) Funnel routes remain active
  // NOTE: Always use 'funnel' (never 'serve') for path routes, as 'serve' revokes port 443 Funnel!
  if (fs.existsSync(S22_SCRIPT)) {
    const is10000Active = Boolean(allowFunnel[`${dnsName}:10000`] || fnText.includes(':10000 (Funnel on)'));
    if (!is10000Active || !fnText.includes('/s22-mcp')) {
      logLine('Re-applying Tailscale Funnel :10000 & /s22-mcp -> 127.0.0.1:8807...');
      const r1 = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=10000', 'http://127.0.0.1:8807'], 12000);
      const r2 = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/s22-mcp', 'http://127.0.0.1:8807'], 12000);
      actionsApplied.push({ route: '10000->8807', ok: r1.ok }, { route: '/s22-mcp->8807', ok: r2.ok });
    }
  }

  if (fs.existsSync(NOTE_SCRIPT)) {
    const is8443Active = Boolean(allowFunnel[`${dnsName}:8443`] || fnText.includes(':8443 (Funnel on)'));
    if (!is8443Active || !fnText.includes('/note-mcp')) {
      const r1 = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=8443', 'http://127.0.0.1:8797'], 12000);
      const r2 = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/note-mcp', 'http://127.0.0.1:8797'], 12000);
      actionsApplied.push({ route: '8443->8797', ok: r1.ok }, { route: '/note-mcp->8797', ok: r2.ok });
    }
  }

  const hasVpn = (netSnap.allIpv4 || netSnap.list || []).some((i) => /proton|wireguard|nord|mullvad|warp|vpn/i.test(String(i.iface || '')));
  const probeOpts = hasVpn ? { timeoutMs: 8000, slowThresholdMs: 7500 } : { timeoutMs: 5000, slowThresholdMs: 3500 };

  let finalFunnelHealthy = is443FunnelActive || actionsApplied.some((a) => a.route === '443->8787' && a.ok);

  if (dnsName && dnsName.endsWith('.ts.net') && backendState === 'Running' && finalFunnelHealthy && !process.env.NODE_TEST_CONTEXT) {
    const isUrgentReason = /wifi|ip-transition|ip-settle|boot|manual/i.test(reason);
    const nowMs = Date.now();
    if (isUrgentReason || (nowMs - lastPublicFunnelProbeAt) >= 60000) {
      lastPublicFunnelProbeAt = nowMs;
      const probe = await probePublicFunnel(dnsName, probeOpts);
      lastPublicFunnelResult = probe;
      const decision = funnelHealState.record(probe, nowMs, {
        wifiTransition: /wifi|ip-transition|ip-settle/i.test(reason),
        vpnActive: hasVpn,
        selfOnline,
        primarySlowThresholdMs: hasVpn ? 8000 : 6500
      });
      if (decision.shouldHeal) {
        const diag = (probe.results || []).map((r) => `${r.ip}:${r.ok ? `${r.status}/${r.rttMs}ms` : r.error}`).join(', ');
        const nudgeProbe = await httpRequestJson('http://127.0.0.1:8788/api/autopilot/nudge?sinceMediaId=9007199254740991&omitDataUri=1', { timeoutMs: 2000 });
        const bridgeBusy = Boolean(nudgeProbe.ok && (Number(nudgeProbe.json?.inFlight) > 0 || nudgeProbe.json?.hasRunningJobs));
        if (bridgeBusy) {
          logLine(`[FunnelHeal] Public ingress ${decision.reason} (${diag || 'no public IPs'}) — active MCP work in-flight; re-asserting Funnel non-destructively (skipping tailscale down)...`);
          const rSoft = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '8787'], 12000);
          actionsApplied.push({ route: 'public-funnel-soft-reassert', ok: rSoft.ok });
        } else {
          // Stage 1: Non-destructive Funnel + tailscale up re-assertion first (zero tunnel teardown)
          logLine(`[FunnelHeal] Public ingress ${decision.reason} (${diag || 'no public IPs'}) — attempting non-destructive Funnel re-assertion...`);
          await bringTailscaleUp();
          const rSoft443 = await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '8787'], 12000);
          if (fs.existsSync(S22_SCRIPT)) {
            await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=10000', 'http://127.0.0.1:8807'], 12000);
            await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/s22-mcp', 'http://127.0.0.1:8807'], 12000);
          }
          if (fs.existsSync(NOTE_SCRIPT)) {
            await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=8443', 'http://127.0.0.1:8797'], 12000);
            await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/note-mcp', 'http://127.0.0.1:8797'], 12000);
          }
          let reProbe = await probePublicFunnel(dnsName, { ...probeOpts, timeoutMs: Math.max(probeOpts.timeoutMs, 6000) });
          if (!reProbe.ok && !hasVpn && !selfOnline) {
            logLine('[FunnelHeal] Soft re-assertion still unreachable and Self.Online=false — performing full Tailscale bounce...');
            await execFileAsync(TAILSCALE_EXE, ['down'], 8000);
            await new Promise((res) => setTimeout(res, 2000));
            await bringTailscaleUp();
            await new Promise((res) => setTimeout(res, 2000));
            await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '8787'], 12000);
            if (fs.existsSync(S22_SCRIPT)) {
              await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=10000', 'http://127.0.0.1:8807'], 12000);
              await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/s22-mcp', 'http://127.0.0.1:8807'], 12000);
            }
            if (fs.existsSync(NOTE_SCRIPT)) {
              await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--https=8443', 'http://127.0.0.1:8797'], 12000);
              await execFileAsync(TAILSCALE_EXE, ['funnel', '--bg', '--yes', '--set-path=/note-mcp', 'http://127.0.0.1:8797'], 12000);
            }
            reProbe = await probePublicFunnel(dnsName, { ...probeOpts, timeoutMs: Math.max(probeOpts.timeoutMs, 6000) });
          }
          lastPublicFunnelResult = reProbe;
          lastPublicFunnelProbeAt = Date.now();
          finalFunnelHealthy = Boolean((reProbe.ok || hasVpn) && rSoft443.ok);
          actionsApplied.push({ route: 'public-funnel-heal', ok: reProbe.ok, minRttMs: reProbe.minRttMs });
          logLine(`[FunnelHeal] Post-heal probe: ok=${reProbe.ok}, degraded=${reProbe.degraded}, minRttMs=${reProbe.minRttMs}`);
        }
      }
    }
  }

  return {
    installed: true,
    backendState,
    dnsName,
    selfOnline,
    healthWarnings,
    vpnActive: hasVpn,
    funnelHealthy: finalFunnelHealthy,
    publicProbe: lastPublicFunnelResult,
    actionsApplied
  };
}

let reconcileInFlight = null;
const eventHistory = [];

async function detectHostPython() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.PYTHON_BIN,
    'C:\\Python314\\python.exe',
    'C:\\Python313\\python.exe',
    'C:\\Python312\\python.exe',
    path.join(localAppData, 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
    'C:\\Users\\Public\\AppData\\Local\\Programs\\Python\\Python312\\python.exe'
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return 'python';
}

const ANYDESK_DISCONNECT_RE = /Session closed by remote side|Session stopped\.|Session count:\s*\(0,\s*0\)|desk_rt_ipc_error|Process stop:\s*\d+/i;

export function hasAnyDeskDisconnectEvent(logChunk) {
  return ANYDESK_DISCONNECT_RE.test(String(logChunk || ''));
}

const WIN32_MODIFIER_GUARD_PY = `
import ctypes, ctypes.wintypes as wt, json, sys, time

min_idle_ms = max(0, int(sys.argv[1])) if len(sys.argv) > 1 else 1500
dry_run = (len(sys.argv) > 2 and sys.argv[2] == "1")
user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]

def get_last_input():
    lii = LASTINPUTINFO(ctypes.sizeof(LASTINPUTINFO))
    if not user32.GetLastInputInfo(ctypes.byref(lii)):
        return 0, 0
    tick = kernel32.GetTickCount() & 0xFFFFFFFF
    idle = (tick - (lii.dwTime & 0xFFFFFFFF)) & 0xFFFFFFFF
    return idle, lii.dwTime

for mvk in (0x01, 0x02, 0x04):
    if user32.GetAsyncKeyState(mvk) & 0x8000:
        print(json.dumps({"ok": True, "skipped": "mouse_button_down", "stuck": [], "released": []}))
        sys.exit(0)

idle_ms, dw_time0 = get_last_input()
if idle_ms < min_idle_ms:
    print(json.dumps({"ok": True, "skipped": "user_active", "idleMs": idle_ms, "stuck": [], "released": []}))
    sys.exit(0)

MODS = [
    (0xA4, 0x38, False, "LALT"),
    (0xA5, 0x38, True,  "RALT"),
    (0x12, 0x38, False, "ALT"),
    (0xA2, 0x1D, False, "LCTRL"),
    (0xA3, 0x1D, True,  "RCTRL"),
    (0x11, 0x1D, False, "CTRL"),
    (0xA0, 0x2A, False, "LSHIFT"),
    (0xA1, 0x36, False, "RSHIFT"),
    (0x10, 0x2A, False, "SHIFT"),
    (0x5B, 0x5B, True,  "LWIN"),
    (0x5C, 0x5C, True,  "RWIN"),
]

def scan_stuck():
    return [m for m in MODS if (user32.GetAsyncKeyState(m[0]) & 0x8000) or (user32.GetKeyState(m[0]) & 0x8000)]

stuck0 = scan_stuck()
if not stuck0:
    print(json.dumps({"ok": True, "idleMs": idle_ms, "stuck": [], "released": []}))
    sys.exit(0)

time.sleep(0.25)
for mvk in (0x01, 0x02, 0x04):
    if user32.GetAsyncKeyState(mvk) & 0x8000:
        print(json.dumps({"ok": True, "skipped": "mouse_button_down", "stuck": [], "released": []}))
        sys.exit(0)
idle_ms2, dw_time1 = get_last_input()
if dw_time1 != dw_time0 or idle_ms2 < min_idle_ms:
    print(json.dumps({"ok": True, "skipped": "input_changed_during_verify", "idleMs": idle_ms2, "stuck": [], "released": []}))
    sys.exit(0)

stuck = scan_stuck()
if not stuck or dry_run:
    print(json.dumps({"ok": True, "dryRun": dry_run, "idleMs": idle_ms2, "stuck": [m[3] for m in stuck], "released": []}))
    sys.exit(0)

class GUITHREADINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("flags", wt.DWORD),
                ("hwndActive", wt.HWND), ("hwndFocus", wt.HWND), ("hwndCapture", wt.HWND),
                ("hwndMenuOwner", wt.HWND), ("hwndMoveSize", wt.HWND), ("hwndCaret", wt.HWND),
                ("rcCaret", wt.RECT)]

gti_before = GUITHREADINFO(ctypes.sizeof(GUITHREADINFO))
user32.GetGUIThreadInfo(0, ctypes.byref(gti_before))
was_menu = bool(gti_before.flags & 0x04)

ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32
class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD), ("time", wt.DWORD), ("dwExtraInfo", ULONG_PTR)]
class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD), ("dwFlags", wt.DWORD), ("time", wt.DWORD), ("dwExtraInfo", ULONG_PTR)]
class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wt.DWORD), ("wParamL", wt.WORD), ("wParamH", wt.WORD)]
class _INPUT_U(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]
class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("u", _INPUT_U)]

arr = (INPUT * len(stuck))()
for idx, (vk, sc, ext, _) in enumerate(stuck):
    arr[idx].type = 1
    arr[idx].u.ki.wVk = vk
    arr[idx].u.ki.wScan = sc
    arr[idx].u.ki.dwFlags = 0x0002 | (0x0001 if ext else 0)

sent = int(user32.SendInput(len(stuck), ctypes.byref(arr), ctypes.sizeof(INPUT)))
time.sleep(0.03)
gti_after = GUITHREADINFO(ctypes.sizeof(GUITHREADINFO))
user32.GetGUIThreadInfo(0, ctypes.byref(gti_after))
if (not was_menu) and bool(gti_after.flags & 0x04) and gti_after.hwndActive:
    res = ULONG_PTR(0)
    user32.SendMessageTimeoutW(gti_after.hwndActive, 0x001F, 0, 0, 0x0002, 200, ctypes.byref(res))

still_down = [m[3] for m in scan_stuck()]
stuck_names = [m[3] for m in stuck]
released = [n for n in stuck_names if n not in still_down]
print(json.dumps({"ok": True, "idleMs": idle_ms2, "sent": sent, "stuck": stuck_names, "released": released, "stillDown": still_down}))
`.trim();

let modifierHealInFlight = false;
let lastModifierGuardState = {
  checkedAt: null,
  lastHealAt: null,
  lastReleased: [],
  lastReason: null,
  totalHeals: 0
};

export async function releaseOrphanedWin32Modifiers({
  minIdleMs = 1500,
  reason = 'manual',
  dryRun = false,
  probeRunner = null
} = {}) {
  if (process.platform !== 'win32' && !probeRunner) {
    return { ok: true, skipped: 'non_win32', stuck: [], released: [] };
  }
  if (modifierHealInFlight && !probeRunner) {
    return { ok: true, skipped: 'in_flight', stuck: [], released: [] };
  }
  modifierHealInFlight = true;
  try {
    let parsed = null;
    if (typeof probeRunner === 'function') {
      parsed = await probeRunner({ minIdleMs, reason, dryRun });
    } else {
      parsed = await runRustCheckModifiers({ minIdleMs, dryRun });
      if (!parsed) {
        const pyBin = await detectHostPython();
        const res = await execFileAsync(
          pyBin,
          ['-P', '-c', WIN32_MODIFIER_GUARD_PY, String(Math.max(0, Math.floor(minIdleMs))), dryRun ? '1' : '0'],
          6000
        );
        if (!res.ok) {
          return { ok: false, reason, error: res.error || res.stderr.trim() || 'python_probe_failed', stuck: [], released: [] };
        }
        parsed = JSON.parse(res.stdout.trim() || '{}');
      }
    }
    const nowIso = new Date().toISOString();
    lastModifierGuardState.checkedAt = nowIso;
    if (Array.isArray(parsed?.released) && parsed.released.length > 0) {
      lastModifierGuardState.lastHealAt = nowIso;
      lastModifierGuardState.lastReleased = parsed.released;
      lastModifierGuardState.lastReason = reason;
      lastModifierGuardState.totalHeals += 1;
      logLine(`[InputGuard] Released orphaned stuck modifier(s) [${parsed.released.join(', ')}] (reason=${reason}, idleMs=${parsed.idleMs ?? 'n/a'})`);
    }
    return { ok: true, reason, ...parsed, stats: { ...lastModifierGuardState } };
  } catch (err) {
    return { ok: false, reason, error: err.message, stuck: [], released: [] };
  } finally {
    modifierHealInFlight = false;
  }
}

const anyDeskTraceCursors = new Map();
function pollAnyDeskTraceDisconnects(tracePaths = ANYDESK_TRACES) {
  let disconnected = false;
  for (const tp of tracePaths) {
    try {
      if (!fs.existsSync(tp)) continue;
      const st = fs.statSync(tp);
      const prev = anyDeskTraceCursors.get(tp);
      if (prev === undefined) {
        anyDeskTraceCursors.set(tp, st.size);
        continue;
      }
      if (st.size < prev) {
        anyDeskTraceCursors.set(tp, st.size);
        continue;
      }
      if (st.size === prev) continue;
      const readLen = Math.min(st.size - prev, 16384);
      const readOffset = st.size - readLen;
      const fd = fs.openSync(tp, 'r');
      const buf = Buffer.alloc(readLen);
      try {
        fs.readSync(fd, buf, 0, readLen, readOffset);
      } finally {
        fs.closeSync(fd);
      }
      anyDeskTraceCursors.set(tp, st.size);
      if (hasAnyDeskDisconnectEvent(buf.toString('utf8'))) {
        disconnected = true;
      }
    } catch {}
  }
  return disconnected;
}

let lastJevSpawnAt = 0;

async function ensureJevNotary() {
  if (!fs.existsSync(JEV_NOTARY_SCRIPT)) {
    return { present: false };
  }
  const probe = await httpRequestJson('http://127.0.0.1:11436/health', { timeoutMs: 8000 });
  if (probe.ok && probe.json?.kid) {
    return { present: true, online: true, started: false, kid: probe.json.kid, seq: probe.json.ledger_seq };
  }
  // Singleton socket guard: if port 11436 does not refuse connection, an instance is already bound and busy under load.
  const portAlreadyBound = await new Promise((resolve) => {
    const netMod = process.getBuiltinModule('node:net');
    const sock = netMod.connect({ host: '127.0.0.1', port: 11436, timeout: 2000 });
    sock.on('connect', () => { sock.destroy(); resolve(true); });
    sock.on('timeout', () => { sock.destroy(); resolve(true); });
    sock.on('error', (err) => { sock.destroy(); resolve(Boolean(err && err.code !== 'ECONNREFUSED')); });
  });
  if (portAlreadyBound) {
    const settled = await waitForHttpOk('http://127.0.0.1:11436/health', 12000);
    if (settled.ok && settled.json?.kid) {
      return { present: true, online: true, started: false, kid: settled.json.kid, seq: settled.json.ledger_seq };
    }
    logLine('Jev Notary (:11436) socket already bound under load; skipping duplicate spawn.');
    return { present: true, online: false, started: false, recovering: true };
  }
  if (Date.now() - lastJevSpawnAt < 20000) {
    logLine('Jev Notary (:11436) spawn cooldown active; skipping duplicate spawn.');
    return { present: true, online: false, started: false, recovering: true, reason: 'spawn_cooldown' };
  }
  lastJevSpawnAt = Date.now();
  const pyBin = await detectHostPython();
  logLine(`Jev Notary (:11436) offline — starting ${JEV_NOTARY_SCRIPT} via ${pyBin}...`);
  const pid = spawnDetachedHidden(pyBin, [JEV_NOTARY_SCRIPT, '--port', '11436'], JEV_DIR, 'jev-notary-autostart.log');
  const ready = await waitForHttpOk('http://127.0.0.1:11436/health', 10000);
  logLine(`Jev Notary start result: online=${ready.ok} pid=${pid} kid=${ready.json?.kid || 'n/a'}`);
  return { present: true, online: ready.ok, started: true, pid, kid: ready.json?.kid || null };
}

export async function reconcileAll(reason = 'manual') {
  if (reconcileInFlight) return reconcileInFlight;
  reconcileInFlight = (async () => {
    const releaseLock = await acquireInterProcessLock(RECONCILE_LOCK_FILE, { reason });
    if (!releaseLock) {
      logLine(`Reconcile skipped: inter-process lock held by another active autostart worker (reason=${reason})`);
      try {
        if (fs.existsSync(STATUS_FILE)) {
          return { ...JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')), skipped: 'inter_process_lock_busy', reason };
        }
      } catch {}
      return { ok: true, skipped: 'inter_process_lock_busy', reason, timestamp: new Date().toISOString() };
    }
    try {
      const startedAt = new Date().toISOString();
      const netSnap = getActiveIpv4Snapshot();
      const computerMcp = await ensureComputerMcp();
      const jevNotary = await ensureJevNotary();
      const s22Mcp = await ensureS22Mcp(reason, netSnap);
      const noteMcp = await ensureNoteMcp(reason, netSnap);
      const tailscale = await ensureTailscaleAndFunnel(netSnap, reason);
      const shouldCheckModifiers = reason !== 'watchdog-tick' || !lastModifierGuardState.checkedAt || (Date.now() - Date.parse(lastModifierGuardState.checkedAt)) >= 120000;
      const inputGuard = shouldCheckModifiers
        ? await releaseOrphanedWin32Modifiers({
            minIdleMs: /anydesk/i.test(reason) ? 1200 : 15000,
            reason
          })
        : { ok: true, skipped: 'recent_check', stats: { ...lastModifierGuardState } };
      const resourceGuard = shouldCheckModifiers
        ? await runHostResourceGuard({
            reason,
            detectHostPython,
            execFileAsync,
            logLine
          })
        : { ok: true, skipped: 'recent_check' };

      const summary = {
        ok: Boolean(computerMcp.online && (!jevNotary.present || jevNotary.online) && (!s22Mcp.present || s22Mcp.online)),
        hostname: os.hostname(),
        projectRoot: PROJECT_ROOT,
        daemonPid: process.pid,
        reason,
        timestamp: new Date().toISOString(),
        startedAt,
        network: {
          hasLanOrWifi: netSnap.hasLanOrWifi,
          wifiIps: netSnap.wifiIps,
          allIpv4: netSnap.list,
          fingerprint: netSnap.fingerprint
        },
        services: {
          computerMcp,
          jevNotary,
          s22Mcp,
          noteMcp,
          tailscale,
          inputGuard,
          resourceGuard
        }
      };

      eventHistory.unshift({
        time: summary.timestamp,
        reason,
        ok: summary.ok,
        wifiIps: netSnap.wifiIps.map((x) => x.address),
        computerMcpOnline: computerMcp.online,
        s22Online: s22Mcp.present ? s22Mcp.online : null,
        s22DeviceOnline: s22Mcp.present ? s22Mcp.deviceOnline : null,
        funnelActions: tailscale.actionsApplied?.length || 0
      });
      if (eventHistory.length > 25) eventHistory.length = 25;

      try {
        fs.writeFileSync(STATUS_FILE, JSON.stringify({ ...summary, history: eventHistory }, null, 2) + '\n', 'utf8');
      } catch {}
      return { ...summary, history: eventHistory };
    } finally {
      releaseLock();
    }
  })().finally(() => {
    reconcileInFlight = null;
  });
  return reconcileInFlight;
}

async function startDaemonLoop() {
  let lastNetFingerprint = getActiveIpv4Snapshot().fingerprint;

  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj, null, 2));
    };
    const u = new URL(req.url || '/', `http://127.0.0.1:${DAEMON_PORT}`);
    if (req.method === 'GET' && u.pathname === '/status') {
      try {
        if (fs.existsSync(STATUS_FILE)) {
          return send(200, JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')));
        }
      } catch {}
      const snap = await reconcileAll('status-query');
      return send(200, snap);
    }
    if (req.method === 'POST' && u.pathname === '/reconcile') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        let reason = 'external-reconcile';
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (parsed.reason) reason = String(parsed.reason);
        } catch {}
        logLine(`Triggered reconcile via HTTP IPC: reason=${reason}`);
        const snap = await reconcileAll(reason);
        lastNetFingerprint = snap.network.fingerprint;
        send(200, snap);
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/heal-input') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        let minIdleMs = 1200;
        let reason = 'http-heal-input';
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (Number.isFinite(parsed.minIdleMs)) minIdleMs = Number(parsed.minIdleMs);
          if (parsed.reason) reason = String(parsed.reason);
        } catch {}
        const result = await releaseOrphanedWin32Modifiers({ minIdleMs, reason });
        send(200, result);
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/restart') {
      logLine('Restarting AutoStart Daemon via local HTTP IPC...');
      send(200, { ok: true, restarting: true, previousPid: process.pid });
      setTimeout(() => {
        server.close(() => {
          spawnDetachedHidden(process.execPath, [__filename, '--daemon'], PROJECT_ROOT);
          process.exit(0);
        });
      }, 150);
      return;
    }
    send(404, { ok: false, error: 'Not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logLine(`Daemon already active on 127.0.0.1:${DAEMON_PORT}; exiting duplicate cleanly.`);
        process.exit(0);
      }
      reject(err);
    });
    server.listen(DAEMON_PORT, '127.0.0.1', resolve);
  });

  logLine(`AutoStart Daemon listening on http://127.0.0.1:${DAEMON_PORT} (host=${os.hostname()}, root=${PROJECT_ROOT})`);
  pollAnyDeskTraceDisconnects();
  const initial = await reconcileAll('daemon-boot');
  lastNetFingerprint = initial.network.fingerprint;

  // Fast 4s Wi-Fi / IP transition & AnyDesk disconnect stuck-modifier watcher
  setInterval(async () => {
    if (pollAnyDeskTraceDisconnects()) {
      setTimeout(() => {
        void releaseOrphanedWin32Modifiers({ minIdleMs: 1200, reason: 'anydesk-disconnect' });
      }, 1300);
    }
    const cur = getActiveIpv4Snapshot();
    if (cur.fingerprint !== lastNetFingerprint) {
      const prev = lastNetFingerprint;
      lastNetFingerprint = cur.fingerprint;
      logLine(`Network/Wi-Fi transition detected (${prev || 'offline'} -> ${cur.fingerprint || 'offline'}); reconciling...`);
      // Give DHCP/DNS/Tailscale 1.5s to settle, then reconcile immediately + once more 6s later
      setTimeout(() => { void reconcileAll('wifi-ip-transition'); }, 1500);
      setTimeout(() => { void reconcileAll('wifi-ip-settle'); }, 7500);
    }
  }, 4000).unref();

  // Steady 30s service & tunnel health watchdog
  setInterval(() => {
    void reconcileAll('watchdog-tick');
  }, 30000);

  // DSH idle RAM recycle: every 10 minutes check if DSH is bloated and idle, then restart it
  setInterval(() => {
    void recycleDshIfIdle();
  }, 10 * 60 * 1000).unref();
}

const args = process.argv.slice(2);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isMain) {
  const evIdx = args.indexOf('--event');
  const reason = evIdx >= 0 && args[evIdx + 1] ? args[evIdx + 1] : 'manual';

  if (args.includes('--daemon')) {
    startDaemonLoop().catch((err) => {
      logLine(`Fatal daemon error: ${err.message}`);
      process.exit(1);
    });
  } else {
    // --once mode (used by Scheduled Task Wi-Fi event trigger or CLI check)
    (async () => {
      const existing = await httpRequestJson(`http://127.0.0.1:${DAEMON_PORT}/reconcile`, {
        method: 'POST',
        body: { reason },
        timeoutMs: 18000
      });
      if (existing.ok && existing.json) {
        console.log(JSON.stringify({ delegatedToDaemon: true, ...existing.json }, null, 2));
        process.exit(0);
      }
      // Daemon wasn't running yet: spawn it in background and wait to delegate so we don't race reconcileAll() across processes
      spawnDetachedHidden(process.execPath, [__filename, '--daemon'], PROJECT_ROOT);
      const daemonReady = await waitForHttpOk(`http://127.0.0.1:${DAEMON_PORT}/status`, 8000);
      if (daemonReady.ok) {
        const delegated = await httpRequestJson(`http://127.0.0.1:${DAEMON_PORT}/reconcile`, {
          method: 'POST',
          body: { reason },
          timeoutMs: 20000
        });
        if (delegated.ok && delegated.json) {
          console.log(JSON.stringify({ spawnedDaemon: true, delegatedToDaemon: true, ...delegated.json }, null, 2));
          process.exit(0);
        }
      }
      const snap = await reconcileAll(reason);
      console.log(JSON.stringify({ spawnedDaemon: true, ...snap }, null, 2));
      process.exit(0);
    })();
  }
}
