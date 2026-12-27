import os from 'node:os';
import {
  prewarmRustHostGuardDaemon,
  shutdownRustHostGuardDaemon,
  runRustHostSnapshot,
  runRustHostApply
} from './rust-host-guard.mjs';

export { prewarmRustHostGuardDaemon, shutdownRustHostGuardDaemon };

/**
 * Computes target logical CPU affinity for background Laya ONNX server (:11435)
 * so background code evaluations never starve interactive UI or primary cores.
 * - <= 2 logical CPUs: all available
 * - 3..4 logical CPUs: upper 2 logical CPUs (1 physical core)
 * - 5..16 logical CPUs (e.g. 8-thread laptop CPU): upper half / max 4 logical CPUs (2 physical cores)
 * - > 16 logical CPUs (e.g. 88-thread dual-socket workstation): upper 8 logical CPUs (4 physical cores)
 */
export function computeLayaCpuAffinity(logicalCpuCount = os.cpus().length) {
  const total = Math.max(1, Math.floor(Number(logicalCpuCount) || 1));
  if (total <= 2) {
    return Array.from({ length: total }, (_, i) => i);
  }
  const keepCount = total <= 4 ? 2 : total <= 16 ? Math.max(4, total - 2) : 8;
  const start = Math.max(0, total - keepCount);
  return Array.from({ length: total - start }, (_, i) => start + i);
}

/**
 * Extracts canonical Antigravity MCP sidecar slot name from process cwd/cmdline.
 * Returns null for UI windows, renderers, language_server, or general shells.
 */
export function extractSidecarSlotKey(proc) {
  const cmd = String(proc?.cmdline || '').replace(/\\/g, '/');
  const cwd = String(proc?.cwd || '').replace(/\\/g, '/');
  if (/--type=(renderer|gpu-process|utility|crashpad-handler)/i.test(cmd)) {
    return null;
  }
  const combined = `${cmd} ${cwd}`;
  const sidecarMatch = combined.match(/(?:^|[\s/"'])sidecars\/([a-z0-9_-]+)/i);
  if (sidecarMatch) {
    return sidecarMatch[1].toLowerCase();
  }
  const launchMatch = cmd.match(/launch\.mjs\s+([a-z0-9_-]+)/i);
  if (launchMatch) {
    return launchMatch[1].toLowerCase();
  }
  return null;
}

function collectDescendants(rootPid, childrenByPpid) {
  const out = [];
  const queue = [rootPid];
  const seen = new Set([rootPid]);
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const child of childrenByPpid.get(cur) || []) {
      if (!seen.has(child.pid)) {
        seen.add(child.pid);
        out.push(child);
        queue.push(child.pid);
      }
    }
  }
  return out;
}

/**
 * Pure planner that inspects a host process table and returns safe throttling &
 * ghost-sidecar reaping actions with zero risk to active desktop apps.
 */
export function planHostResourceActions({
  logicalCpus = os.cpus().length,
  processes = [],
  idleLayaRssThresholdMb = 2200,
  sidecarReloadGraceSec = 180
} = {}) {
  const affinity = computeLayaCpuAffinity(logicalCpus);
  const byPid = new Map();
  const childrenByPpid = new Map();

  for (const p of processes) {
    if (!p || !Number.isFinite(p.pid)) continue;
    byPid.set(p.pid, p);
    const list = childrenByPpid.get(p.ppid) || [];
    list.push(p);
    childrenByPpid.set(p.ppid, list);
  }

  const layaTargets = [];
  const languageServerBoostPids = [];
  const reapMap = new Map();

  for (const p of processes) {
    const nm = String(p?.name || '').toLowerCase();
    const cmd = String(p?.cmdline || '');
    const cwd = String(p?.cwd || '');

    if ((nm === 'node.exe' || nm === 'node') && /laya-agent/i.test(`${cwd} ${cmd}`) && /server\.mjs/i.test(cmd)) {
      layaTargets.push({
        pid: p.pid,
        affinity,
        belowNormal: true,
        trimWorkingSet: Number(p.cpuPct || 0) < 1.5 && Number(p.rssMb || 0) > idleLayaRssThresholdMb
      });
    }

    if (nm === 'language_server.exe' || nm === 'language_server') {
      languageServerBoostPids.push(p.pid);
      const directChildren = childrenByPpid.get(p.pid) || [];
      const sidecars = [];
      for (const child of directChildren) {
        const slot = extractSidecarSlotKey(child);
        if (slot) {
          sidecars.push({ proc: child, slot, ctime: Number(child.createTimeSec || 0) });
        }
      }
      if (sidecars.length > 1) {
        const newestOverall = Math.max(...sidecars.map((s) => s.ctime));
        const newestBySlot = new Map();
        for (const s of sidecars) {
          const prev = newestBySlot.get(s.slot);
          if (prev === undefined || s.ctime > prev) {
            newestBySlot.set(s.slot, s.ctime);
          }
        }
        for (const s of sidecars) {
          const slotNewest = newestBySlot.get(s.slot) ?? s.ctime;
          const isSameSlotSuperseded = slotNewest - s.ctime >= 15;
          const isLegacyAgyWrapper =
            /agy-node\.cmd/i.test(String(s.proc.cmdline || '')) &&
            newestOverall - s.ctime >= sidecarReloadGraceSec;
          if (isSameSlotSuperseded || isLegacyAgyWrapper) {
            for (const d of collectDescendants(s.proc.pid, childrenByPpid)) {
              reapMap.set(d.pid, { pid: d.pid, name: d.name, reason: `superseded_sidecar:${s.slot}` });
            }
            reapMap.set(s.proc.pid, { pid: s.proc.pid, name: s.proc.name, reason: `superseded_sidecar:${s.slot}` });
          }
        }
      }
    }

    if (nm === 'codex.exe' || nm === 'codex') {
      const collabByCwd = new Map();
      for (const child of childrenByPpid.get(p.pid) || []) {
        const cnm = String(child.name || '').toLowerCase();
        if ((cnm === 'node.exe' || cnm === 'node') && /codex-collab-mcp\.mjs/i.test(String(child.cmdline || ''))) {
          const key = String(child.cwd || '').toLowerCase();
          const arr = collabByCwd.get(key) || [];
          arr.push(child);
          collabByCwd.set(key, arr);
        }
      }
      for (const [cwdKey, arr] of collabByCwd.entries()) {
        if (arr.length <= 1) continue;
        arr.sort((a, b) => Number(b.createTimeSec || 0) - Number(a.createTimeSec || 0));
        const newestCtime = Number(arr[0].createTimeSec || 0);
        for (const dup of arr.slice(1)) {
          if (newestCtime - Number(dup.createTimeSec || 0) >= 15) {
            reapMap.set(dup.pid, { pid: dup.pid, name: dup.name, reason: `duplicate_codex_collab:${cwdKey}` });
          }
        }
      }
    }
  }

  return {
    layaTargets,
    languageServerBoostPids,
    reapTargets: [...reapMap.values()]
  };
}

const SNAPSHOT_PY = `
import json, os, time, psutil
me, pp = os.getpid(), os.getppid()
interesting = {'node.exe','node','antigravity.exe','cmd.exe','language_server.exe','language_server','codex.exe','codex'}
cands = []
for p in psutil.process_iter(['pid','ppid','name','create_time']):
    try:
        if p.pid in (0, me, pp): continue
        nm = (p.info.get('name') or '').lower()
        if nm in interesting:
            p.cpu_percent(None)
            cands.append(p)
    except Exception: pass
time.sleep(0.2)
out = []
for p in cands:
    try:
        mi = p.memory_info()
        try: cwd = p.cwd()
        except Exception: cwd = ''
        try: cmd = ' '.join(p.cmdline())[:320]
        except Exception: cmd = ''
        out.append({
            'pid': p.pid,
            'ppid': p.info.get('ppid') or p.ppid(),
            'name': p.info.get('name') or p.name(),
            'createTimeSec': float(p.info.get('create_time') or 0),
            'rssMb': round((mi.rss if mi else 0)/1048576, 1),
            'cpuPct': round(p.cpu_percent(None), 1),
            'cwd': cwd,
            'cmdline': cmd
        })
    except Exception: pass
print(json.dumps({'logicalCpus': psutil.cpu_count(logical=True) or 4, 'processes': out}))
`.trim();

const APPLY_PY = `
import ctypes, json, sys, psutil
plan = json.loads(sys.argv[1])
throttled, boosted, reaped = [], [], []
trimmed_mb = 0.0
for t in plan.get('layaTargets', []):
    try:
        p = psutil.Process(int(t['pid']))
        if t.get('belowNormal') and hasattr(psutil, 'BELOW_NORMAL_PRIORITY_CLASS'):
            p.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
        if t.get('affinity'):
            p.cpu_affinity([int(x) for x in t['affinity']])
        throttled.append({'pid': p.pid, 'affinity': p.cpu_affinity()})
        if t.get('trimWorkingSet') and sys.platform == 'win32':
            b = p.memory_info().rss / 1048576
            h = ctypes.windll.kernel32.OpenProcess(0x0500, False, p.pid)
            if h:
                ctypes.windll.psapi.EmptyWorkingSet(h)
                ctypes.windll.kernel32.CloseHandle(h)
                a = p.memory_info().rss / 1048576
                if b > a: trimmed_mb += round(b - a, 1)
    except Exception: pass
for pid in plan.get('languageServerBoostPids', []):
    try:
        p = psutil.Process(int(pid))
        if hasattr(psutil, 'ABOVE_NORMAL_PRIORITY_CLASS'):
            p.nice(psutil.ABOVE_NORMAL_PRIORITY_CLASS)
            boosted.append(p.pid)
    except Exception: pass
for r in plan.get('reapTargets', []):
    try:
        p = psutil.Process(int(r['pid']))
        p.terminate()
        reaped.append({'pid': p.pid, 'reason': r.get('reason', '')})
    except Exception: pass
print(json.dumps({'throttledLaya': throttled, 'boostedLanguageServers': boosted, 'reaped': reaped, 'trimmedMb': round(trimmed_mb, 1)}))
`.trim();

export async function runHostResourceGuard({
  reason = 'periodic',
  detectHostPython = null,
  execFileAsync = null,
  probeRunner = null,
  snapshotProvider = null,
  logLine = null
} = {}) {
  try {
    let snap = null;
    let pyBin = null;
    if (typeof snapshotProvider === 'function') {
      snap = await snapshotProvider();
    } else {
      snap = await runRustHostSnapshot();
      if (!snap) {
        if (typeof detectHostPython === 'function' && typeof execFileAsync === 'function') {
          pyBin = await detectHostPython();
          const sRes = await execFileAsync(pyBin, ['-P', '-c', SNAPSHOT_PY], 15000);
          if (!sRes.ok) {
            return { ok: false, reason, error: sRes.error || sRes.stderr?.trim() || 'snapshot_failed' };
          }
          snap = JSON.parse(sRes.stdout.trim() || '{}');
        } else {
          return { ok: false, reason, error: 'missing_runner' };
        }
      }
    }

    const plan = planHostResourceActions(snap);
    if (typeof probeRunner === 'function') {
      const applied = await probeRunner({ plan, reason });
      return { ok: true, reason, ...applied };
    }

    if (plan.layaTargets.length === 0 && plan.languageServerBoostPids.length === 0 && plan.reapTargets.length === 0) {
      return { ok: true, reason, throttledLaya: [], boostedLanguageServers: [], reaped: [], trimmedMb: 0 };
    }

    let applied = await runRustHostApply(plan);
    if (!applied) {
      if (!pyBin && typeof detectHostPython === 'function') {
        pyBin = await detectHostPython();
      }
      if (!pyBin || typeof execFileAsync !== 'function') {
        return { ok: false, reason, error: 'missing_apply_runner' };
      }
      const aRes = await execFileAsync(pyBin, ['-P', '-c', APPLY_PY, JSON.stringify(plan)], 15000);
      if (!aRes.ok) {
        return { ok: false, reason, error: aRes.error || aRes.stderr?.trim() || 'apply_failed' };
      }
      applied = JSON.parse(aRes.stdout.trim() || '{}');
    }
    if (typeof logLine === 'function' && ((applied.reaped?.length || 0) > 0 || (applied.trimmedMb || 0) > 50)) {
      logLine(`[ResourceGuard] reaped=${applied.reaped?.length || 0} trimmedMb=${applied.trimmedMb || 0} laya=${JSON.stringify(applied.throttledLaya || [])}`);
    }
    return { ok: true, reason, ...applied };
  } catch (err) {
    return { ok: false, reason, error: err.message };
  }
}
