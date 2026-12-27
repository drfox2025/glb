/**
 * blender-copilot.mjs — Reactive Warm 3D Blender Co-Pilot Sidecar Orchestrator.
 *
 * Keeps a persistent headless Blender 5.x (`scripts/blender-copilot-sidecar.py --daemon`)
 * warm alongside the agent and automatically cross-verifies every exported `.glb` and
 * 1920x1440 4-view blueprint contact sheet through Stage-3 Rust `mcp-media-glb.exe`
 * (<10 ms binary glTF 2.0 watertight half-edge manifold audit + WIC 4K image forensics).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  runRustInspectArtifact,
  runRustImageForensics,
  shutdownRustMediaGlbDaemon
} from './rust-media-glb.mjs';

const __copilotDir = path.dirname(fileURLToPath(import.meta.url));
const IPC_PREFIX = '<<<COPILOT_JSON:';
const IPC_SUFFIX = '>>>';

let cachedBlenderBin = null;
let blenderCoPilotDaemon = null;

export function resolveBlenderExecutable() {
  if (process.env.BLENDER_BIN && fs.existsSync(process.env.BLENDER_BIN)) {
    return process.env.BLENDER_BIN;
  }
  if (cachedBlenderBin && fs.existsSync(cachedBlenderBin)) return cachedBlenderBin;

  const candidates = [
    'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 5.1\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 5.0\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.4\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      cachedBlenderBin = c;
      return c;
    }
  }
  return '';
}

export function resolveCoPilotSidecarScript() {
  const bases = [
    path.resolve(__copilotDir, '..', '..'),
    path.resolve(__copilotDir),
    process.cwd()
  ];
  for (const b of bases) {
    const cand = path.join(b, 'scripts', 'blender-copilot-sidecar.py');
    if (fs.existsSync(cand)) return cand;
  }
  return '';
}

function setDaemonRefState(daemon, active) {
  if (!daemon?.proc) return;
  try {
    if (active) {
      daemon.proc.ref?.();
      daemon.proc.stdout?.ref?.();
    } else {
      daemon.proc.unref?.();
      daemon.proc.stdin?.unref?.();
      daemon.proc.stdout?.unref?.();
    }
  } catch {}
}

export function assertLocalBlenderCoPilotAllowed(hostname = os.hostname(), env = process.env) {
  const guardedHosts = String(env?.MCP_THERMAL_GUARD_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const hostUpper = String(hostname || '').trim().toUpperCase();
  const isGuarded =
    ['1', 'true', 'yes'].includes(String(env?.MCP_THERMAL_GUARD_LOCAL_BLENDER || '').trim().toLowerCase()) ||
    (hostUpper && guardedHosts.includes(hostUpper));
  if (
    isGuarded &&
    !['1', 'true', 'yes'].includes(String(env?.MCP_ALLOW_LOCAL_BLENDER || '').trim().toLowerCase())
  ) {
    throw new Error(
      'Local Blender Co-Pilot daemon is blocked on this thermal-guarded host (CPU 100C shutdown guard). Route 3D Co-Pilot workloads to a dedicated GPU peer node, or set MCP_ALLOW_LOCAL_BLENDER=1 to override.'
    );
  }
}

function ensureBlenderCoPilotDaemon({ factoryStartup = true } = {}) {
  assertLocalBlenderCoPilotAllowed();
  const blenderBin = resolveBlenderExecutable();
  const scriptPath = resolveCoPilotSidecarScript();
  if (!blenderBin || !scriptPath) return null;

  if (blenderCoPilotDaemon && blenderCoPilotDaemon.proc && !blenderCoPilotDaemon.dead) {
    return blenderCoPilotDaemon;
  }

  const args = ['--background'];
  if (factoryStartup) args.push('--factory-startup');
  args.push('--python', scriptPath, '--', '--daemon');

  let proc;
  try {
    proc = spawn(blenderBin, args, {
      cwd: path.dirname(path.dirname(scriptPath)),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    });
  } catch {
    return null;
  }

  const state = {
    proc,
    dead: false,
    nextId: 1,
    tail: '',
    decoder: new StringDecoder('utf8'),
    pending: new Map()
  };

  const failAll = (reason) => {
    if (state.dead) return;
    state.dead = true;
    if (blenderCoPilotDaemon === state) blenderCoPilotDaemon = null;
    for (const [, waiter] of state.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
    state.pending.clear();
  };

  proc.on('error', (err) => failAll(err?.message || 'blender-copilot spawn error'));
  proc.on('close', (code) => failAll(`blender-copilot exited (${code})`));
  proc.stdout.on('data', (chunk) => {
    const piece = state.decoder.write(chunk);
    if (!piece) return;
    const block = state.tail ? state.tail + piece : piece;
    let start = 0;
    let nl;
    while ((nl = block.indexOf('\n', start)) !== -1) {
      let end = nl;
      if (end > start && block.charCodeAt(end - 1) === 13) end--;
      if (end > start) {
        const line = block.slice(start, end);
        const pIdx = line.indexOf(IPC_PREFIX);
        if (pIdx !== -1) {
          const sIdx = line.lastIndexOf(IPC_SUFFIX);
          if (sIdx > pIdx + IPC_PREFIX.length) {
            const jsonSlice = line.slice(pIdx + IPC_PREFIX.length, sIdx);
            let msg = null;
            try {
              msg = JSON.parse(jsonSlice);
            } catch {}
            if (msg) {
              const waiter = state.pending.get(msg.id);
              if (waiter) {
                state.pending.delete(msg.id);
                clearTimeout(waiter.timer);
                if (state.pending.size === 0) setDaemonRefState(state, false);
                waiter.resolve(msg);
              }
            }
          }
        }
      }
      start = nl + 1;
    }
    state.tail = start < block.length ? block.slice(start) : '';
  });

  setDaemonRefState(state, false);
  blenderCoPilotDaemon = state;
  return state;
}

export function callBlenderCoPilotDaemon(payload, { timeoutMs = 45000, factoryStartup = true } = {}) {
  let daemon;
  try {
    daemon = ensureBlenderCoPilotDaemon({ factoryStartup });
  } catch (err) {
    return Promise.reject(err);
  }
  if (!daemon) {
    return Promise.reject(new Error('Blender executable or blender-copilot-sidecar.py not available on this host'));
  }
  return new Promise((resolve, reject) => {
    const id = daemon.nextId++;
    const timer = setTimeout(() => {
      daemon.pending.delete(id);
      if (daemon.pending.size === 0) setDaemonRefState(daemon, false);
      try { daemon.proc.kill(); } catch {}
      daemon.dead = true;
      if (blenderCoPilotDaemon === daemon) blenderCoPilotDaemon = null;
      reject(new Error('blender-copilot sidecar request timed out'));
    }, timeoutMs);
    timer.unref?.();
    daemon.pending.set(id, { resolve, reject, timer });
    setDaemonRefState(daemon, true);
    try {
      daemon.proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    } catch (err) {
      daemon.pending.delete(id);
      clearTimeout(timer);
      if (daemon.pending.size === 0) setDaemonRefState(daemon, false);
      reject(err);
    }
  });
}

export async function prewarmBlenderCoPilotDaemon({ factoryStartup = true, timeoutMs = 20000 } = {}) {
  if (!resolveBlenderExecutable() || !resolveCoPilotSidecarScript()) return null;
  const res = await callBlenderCoPilotDaemon({ op: 'ping' }, { timeoutMs, factoryStartup });
  const { id: _ignored, ...clean } = res || {};
  return clean;
}

export async function resetBlenderCoPilotScene({ timeoutMs = 15000 } = {}) {
  return callBlenderCoPilotDaemon({ op: 'reset_scene' }, { timeoutMs });
}

export async function shutdownBlenderCoPilotDaemon({ includeRustDaemon = false } = {}) {
  const d = blenderCoPilotDaemon;
  blenderCoPilotDaemon = null;
  if (d && !d.dead) {
    d.dead = true;
    try { d.proc.stdin.end(); } catch {}
    try { d.proc.kill(); } catch {}
  }
  if (includeRustDaemon) {
    await shutdownRustMediaGlbDaemon();
  }
}

export async function runBlenderWatchOnce({
  targetPath,
  outDir,
  factoryStartup = true,
  timeoutMs = 45000
} = {}) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const exts = new Set(['.blend', '.glb', '.gltf', '.obj']);
  const stat = fs.statSync(resolvedTarget);
  const candidates = stat.isFile()
    ? [resolvedTarget]
    : fs
        .readdirSync(resolvedTarget)
        .map((name) => path.join(resolvedTarget, name))
        .filter((full) => fs.statSync(full).isFile() && exts.has(path.extname(full).toLowerCase()))
        .sort();

  const events = [];
  for (const filePath of candidates) {
    const stem = path.basename(filePath, path.extname(filePath));
    const sheetPath = path.join(resolvedOutDir, `${stem}_copilot_4view.png`);
    const reportPath = path.join(resolvedOutDir, `${stem}.copilot.json`);
    const res = await runBlenderCoPilotStep({
      inputPath: filePath,
      contactSheetPath: sheetPath,
      factoryStartup,
      timeoutMs
    });
    fs.writeFileSync(reportPath, JSON.stringify(res, null, 2), 'utf8');
    events.push({
      watchedFile: filePath,
      score: res?.audit?.score ?? 0,
      passed: Boolean(res?.audit?.passed),
      reportPath,
      sheetPath,
      rustWatertight: res?.rustGlbAudit?.watertightVerifiedByRust ?? null
    });
  }
  return { exitCode: 0, events };
}

/**
 * Executes a reactive 3D modelling step (or scene audit) inside the warm Blender Co-Pilot
 * sidecar and cross-verifies any exported `.glb` and 4-view blueprint PNG via Rust `mcp-media-glb.exe`.
 */
export async function runBlenderCoPilotStep({
  code = '',
  inputPath = '',
  autoHeal = false,
  snapToGround = false,
  rollbackOnException = true,
  rollbackOnCriticalDefect = false,
  exportGlbPath = '',
  contactSheetPath = '',
  factoryStartup = true,
  timeoutMs = 60000
} = {}) {
  const op = code ? 'exec_step' : 'audit';
  const sidecarRes = await callBlenderCoPilotDaemon(
    {
      op,
      code: String(code || ''),
      inputPath: inputPath ? path.resolve(inputPath) : '',
      autoHeal: Boolean(autoHeal),
      snapToGround: Boolean(snapToGround),
      rollbackOnException: Boolean(rollbackOnException),
      rollbackOnCriticalDefect: Boolean(rollbackOnCriticalDefect),
      exportGlbPath: exportGlbPath ? path.resolve(exportGlbPath) : '',
      contactSheetPath: contactSheetPath ? path.resolve(contactSheetPath) : ''
    },
    { timeoutMs, factoryStartup }
  );

  let rustGlbAudit = null;
  if (sidecarRes?.exportedGlb?.ok && sidecarRes.exportedGlb.path) {
    rustGlbAudit = await runRustInspectArtifact(sidecarRes.exportedGlb.path, 'glb', 16);
  }

  let contactSheetForensics = null;
  if (sidecarRes?.contactSheet?.ok && sidecarRes.contactSheet.path) {
    contactSheetForensics = await runRustImageForensics(sidecarRes.contactSheet.path, 'design');
  }

  const rustTopology = rustGlbAudit?.checks?.glb?.topology ?? null;
  const manifoldConcordant = rustTopology
    ? Boolean(
        rustTopology.openBoundaryEdges === 0 &&
        rustTopology.nonManifoldEdges === 0 &&
        rustTopology.isWatertightManifold === true
      )
    : null;

  const { id: _ignoredId, ...cleanSidecar } = sidecarRes || {};
  return {
    ...cleanSidecar,
    rustGlbAudit: rustGlbAudit
      ? {
          ok: Boolean(rustGlbAudit.ok),
          topology: rustTopology,
          watertightVerifiedByRust: manifoldConcordant
        }
      : null,
    contactSheetForensics: contactSheetForensics
      ? {
          ok: Boolean(contactSheetForensics.ok),
          width: contactSheetForensics.width ?? contactSheetForensics.metrics?.width ?? null,
          height: contactSheetForensics.height ?? contactSheetForensics.metrics?.height ?? null,
          lumaMean: contactSheetForensics.lumaMean ?? contactSheetForensics.metrics?.lumaMean ?? null,
          lumaStd: contactSheetForensics.lumaStd ?? contactSheetForensics.metrics?.lumaStd ?? null,
          dynamicRange: contactSheetForensics.dynamicRange ?? contactSheetForensics.metrics?.dynamicRange ?? null
        }
      : null
  };
}

export const BLENDER_COPILOT_ACTIONS = Object.freeze([
  'step',
  'audit',
  'ping',
  'reset_scene',
  'watch_once',
  'shutdown'
]);

const BLENDER_COPILOT_ALLOWED_KEYS = new Set([
  'action',
  'code',
  'inputPath',
  'autoHeal',
  'snapToGround',
  'rollbackOnException',
  'rollbackOnCriticalDefect',
  'exportGlbPath',
  'contactSheetPath',
  'outDir',
  'factoryStartup',
  'timeoutMs'
]);

export async function validateBlenderCoPilotBatchConfig(
  rawCfg,
  { callRoot, jailedPath, hostname = os.hostname(), env = process.env } = {}
) {
  if (!rawCfg || typeof rawCfg !== 'object' || Array.isArray(rawCfg)) {
    throw new Error('Invalid blender_copilot payload');
  }
  for (const key of Object.keys(rawCfg)) {
    if (!BLENDER_COPILOT_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unsupported blender_copilot property: ${key}`);
    }
  }
  const hasCode = typeof rawCfg.code === 'string' && rawCfg.code.trim().length > 0;
  const action = rawCfg.action ?? (hasCode ? 'step' : 'audit');
  if (!BLENDER_COPILOT_ACTIONS.includes(action)) {
    throw new Error(`Invalid blender_copilot action: ${String(action)}`);
  }
  for (const strKey of ['code', 'inputPath', 'exportGlbPath', 'contactSheetPath', 'outDir']) {
    if (rawCfg[strKey] !== undefined && (typeof rawCfg[strKey] !== 'string' || rawCfg[strKey].includes('\0'))) {
      throw new Error(`Invalid blender_copilot ${strKey}`);
    }
  }
  if (rawCfg.code !== undefined && Buffer.byteLength(rawCfg.code, 'utf8') > 262144) {
    throw new Error('blender_copilot code exceeds 256 KiB limit');
  }
  for (const boolKey of [
    'autoHeal',
    'snapToGround',
    'rollbackOnException',
    'rollbackOnCriticalDefect',
    'factoryStartup'
  ]) {
    if (rawCfg[boolKey] !== undefined && typeof rawCfg[boolKey] !== 'boolean') {
      throw new Error(`Invalid blender_copilot ${boolKey} (boolean expected)`);
    }
  }
  if (
    rawCfg.timeoutMs !== undefined &&
    (!Number.isSafeInteger(rawCfg.timeoutMs) || rawCfg.timeoutMs < 500 || rawCfg.timeoutMs > 120000)
  ) {
    throw new Error('Invalid blender_copilot timeoutMs (500..120000)');
  }
  if (action === 'step' && !hasCode) {
    throw new Error('blender_copilot action="step" requires non-empty code');
  }
  if (action === 'watch_once' && !(typeof rawCfg.inputPath === 'string' && rawCfg.inputPath.trim())) {
    throw new Error('blender_copilot action="watch_once" requires inputPath');
  }
  if (action !== 'shutdown') {
    assertLocalBlenderCoPilotAllowed(hostname, env);
  }

  const jailedInputPath = rawCfg.inputPath?.trim() ? await jailedPath(callRoot, rawCfg.inputPath.trim()) : '';
  const jailedExportGlbPath = rawCfg.exportGlbPath?.trim()
    ? await jailedPath(callRoot, rawCfg.exportGlbPath.trim(), true)
    : '';
  const jailedContactSheetPath = rawCfg.contactSheetPath?.trim()
    ? await jailedPath(callRoot, rawCfg.contactSheetPath.trim(), true)
    : '';
  const rawOutDir = rawCfg.outDir?.trim() || (action === 'watch_once' ? 'renders/copilot_watch' : '');
  const jailedOutDir = rawOutDir ? await jailedPath(callRoot, rawOutDir, true) : '';

  return {
    action,
    code: hasCode ? rawCfg.code : '',
    jailedInputPath,
    jailedExportGlbPath,
    jailedContactSheetPath,
    jailedOutDir,
    autoHeal: Boolean(rawCfg.autoHeal),
    snapToGround: Boolean(rawCfg.snapToGround),
    rollbackOnException: rawCfg.rollbackOnException ?? true,
    rollbackOnCriticalDefect: Boolean(rawCfg.rollbackOnCriticalDefect),
    factoryStartup: rawCfg.factoryStartup ?? true,
    timeoutMs: rawCfg.timeoutMs ?? 60000
  };
}

export async function dispatchBlenderCoPilotBatch(
  validated,
  { callRoot, workspaceName = 'mcp', recordRecentMedia = null, isSensitiveInternalMediaPath = null } = {}
) {
  const generatedMediaPaths = [];
  const registerArtifact = async (absPath, mimeType, mediaKind) => {
    if (!absPath || !callRoot) return null;
    const rel = path.relative(callRoot, absPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (typeof isSensitiveInternalMediaPath === 'function' && isSensitiveInternalMediaPath(rel)) return null;
    let st;
    try {
      st = await fs.promises.stat(absPath);
    } catch {
      return null;
    }
    if (!st.isFile() || st.size <= 0) return null;
    generatedMediaPaths.push(rel);
    if (typeof recordRecentMedia === 'function') {
      try {
        const dataBuf = st.size <= 4 * 1024 * 1024 ? await fs.promises.readFile(absPath) : null;
        await recordRecentMedia({
          path: rel,
          filename: absPath,
          workspace: workspaceName,
          mimeType,
          size: st.size,
          dataBuf,
          tool: 'blender_copilot'
        });
      } catch {}
    }
    return {
      relPath: rel,
      scopedMedia: `[LOCAL_MEDIA:${mediaKind}|${rel}?ws=${encodeURIComponent(workspaceName)}]`
    };
  };

  const { action, factoryStartup, timeoutMs } = validated;

  if (action === 'ping') {
    const info = await prewarmBlenderCoPilotDaemon({ factoryStartup, timeoutMs });
    if (!info) {
      return { ok: false, action: 'ping', error: 'Blender executable or blender-copilot-sidecar.py not available' };
    }
    return { ...info, action: 'ping', generatedMediaPaths };
  }

  if (action === 'reset_scene') {
    const res = await resetBlenderCoPilotScene({ timeoutMs });
    const { id: _id, ...clean } = res || {};
    return { ...clean, action: 'reset_scene', generatedMediaPaths };
  }

  if (action === 'shutdown') {
    await shutdownBlenderCoPilotDaemon({ includeRustDaemon: false });
    return { ok: true, action: 'shutdown', generatedMediaPaths };
  }

  if (action === 'watch_once') {
    const watchOut = await runBlenderWatchOnce({
      targetPath: validated.jailedInputPath,
      outDir: validated.jailedOutDir,
      factoryStartup,
      timeoutMs
    });
    for (const ev of watchOut.events) {
      const reg = await registerArtifact(ev.sheetPath, 'image/png', 'image');
      if (reg) {
        ev.relSheetPath = reg.relPath;
        ev.scopedMedia = reg.scopedMedia;
      }
    }
    return {
      ok: watchOut.exitCode === 0,
      action: 'watch_once',
      ...watchOut,
      generatedMediaPaths
    };
  }

  const stepRes = await runBlenderCoPilotStep({
    code: action === 'step' ? validated.code : '',
    inputPath: validated.jailedInputPath,
    autoHeal: validated.autoHeal,
    snapToGround: validated.snapToGround,
    rollbackOnException: validated.rollbackOnException,
    rollbackOnCriticalDefect: validated.rollbackOnCriticalDefect,
    exportGlbPath: validated.jailedExportGlbPath,
    contactSheetPath: validated.jailedContactSheetPath,
    factoryStartup,
    timeoutMs
  });

  if (stepRes?.contactSheet?.ok && stepRes.contactSheet.path) {
    const regImg = await registerArtifact(stepRes.contactSheet.path, 'image/png', 'image');
    if (regImg) {
      stepRes.contactSheet.relPath = regImg.relPath;
      stepRes.contactSheet.scopedMedia = regImg.scopedMedia;
    }
  }
  if (stepRes?.exportedGlb?.ok && stepRes.exportedGlb.path) {
    const regGlb = await registerArtifact(stepRes.exportedGlb.path, 'model/gltf-binary', 'model');
    if (regGlb) {
      stepRes.exportedGlb.relPath = regGlb.relPath;
      stepRes.exportedGlb.scopedMedia = regGlb.scopedMedia;
    }
  }

  return {
    action,
    ...stepRes,
    generatedMediaPaths
  };
}
