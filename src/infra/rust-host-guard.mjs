/**
 * rust-host-guard.mjs — Shared Persistent Warm JSONL Daemon Client for crates/mcp-host-guard.
 * Zero relative imports so this module loads identically from src/infra/ and flat Control-Lite installs.
 * Automatically falls back to Python / PowerShell / tasklist when MCP_DISABLE_RUST_HOST_GUARD=1 or binary is absent.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const __hostGuardDir = path.dirname(fileURLToPath(import.meta.url));
let cachedRustHostGuardBin = null;
let rustHostGuardDaemon = null;

export function resolveRustHostGuardBin() {
  if (process.platform !== 'win32' || process.env.MCP_DISABLE_RUST_HOST_GUARD === '1') return '';
  if (process.env.MCP_HOST_GUARD_BIN && fs.existsSync(process.env.MCP_HOST_GUARD_BIN)) {
    return process.env.MCP_HOST_GUARD_BIN;
  }
  if (cachedRustHostGuardBin && fs.existsSync(cachedRustHostGuardBin)) return cachedRustHostGuardBin;
  const bases = [
    path.resolve(__hostGuardDir, '..', '..'),
    path.resolve(__hostGuardDir),
    process.cwd()
  ];
  const rels = [
    path.join('dist', 'bin', 'mcp-host-guard.exe'),
    path.join('bin', 'mcp-host-guard.exe'),
    path.join('crates', 'target', 'release', 'mcp-host-guard.exe')
  ];
  for (const b of bases) {
    for (const r of rels) {
      const full = path.join(b, r);
      if (fs.existsSync(full)) {
        cachedRustHostGuardBin = full;
        return full;
      }
    }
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

function ensureRustHostGuardDaemon() {
  const bin = resolveRustHostGuardBin();
  if (!bin) return null;
  if (rustHostGuardDaemon && rustHostGuardDaemon.proc && !rustHostGuardDaemon.dead) {
    return rustHostGuardDaemon;
  }
  let proc;
  try {
    proc = spawn(bin, ['--daemon'], {
      cwd: path.dirname(bin),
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
    if (rustHostGuardDaemon === state) rustHostGuardDaemon = null;
    for (const [, entry] of state.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    state.pending.clear();
  };
  proc.on('error', (err) => failAll(err?.message || 'mcp-host-guard spawn error'));
  proc.on('close', (code) => failAll(`mcp-host-guard exited (${code})`));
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
        let msg = null;
        try {
          msg = JSON.parse(line);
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
      start = nl + 1;
    }
    state.tail = start < block.length ? block.slice(start) : '';
  });
  setDaemonRefState(state, false);
  rustHostGuardDaemon = state;
  return state;
}

export function callRustHostGuardDaemon(payload, timeoutMs = 6000) {
  const daemon = ensureRustHostGuardDaemon();
  if (!daemon) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = daemon.nextId++;
    const timer = setTimeout(() => {
      daemon.pending.delete(id);
      if (daemon.pending.size === 0) setDaemonRefState(daemon, false);
      try { daemon.proc.kill(); } catch {}
      daemon.dead = true;
      if (rustHostGuardDaemon === daemon) rustHostGuardDaemon = null;
      reject(new Error('mcp-host-guard request timed out'));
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

export async function prewarmRustHostGuardDaemon() {
  if (!resolveRustHostGuardBin()) return false;
  try {
    const res = await callRustHostGuardDaemon({ op: 'ping' }, 4000);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function shutdownRustHostGuardDaemon() {
  const d = rustHostGuardDaemon;
  rustHostGuardDaemon = null;
  if (!d || d.dead) return;
  d.dead = true;
  try { d.proc.stdin.end(); } catch {}
  try { d.proc.kill(); } catch {}
}

export async function runRustHostSnapshot(timeoutMs = 5000) {
  if (!resolveRustHostGuardBin()) return null;
  try {
    const res = await callRustHostGuardDaemon({ op: 'snapshot', callerPid: process.pid }, timeoutMs);
    if (!res?.ok || !Array.isArray(res.processes)) return null;
    const { id: _ignoredId, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}

export async function runRustHostApply(plan, timeoutMs = 5000) {
  if (!resolveRustHostGuardBin() || !plan || typeof plan !== 'object') return null;
  try {
    const res = await callRustHostGuardDaemon({ op: 'apply', plan, callerPid: process.pid }, timeoutMs);
    if (!res?.ok) return null;
    const { id: _ignoredId, ok: _ignoredOk, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}

export async function runRustCheckModifiers({ minIdleMs = 1500, dryRun = false } = {}, timeoutMs = 5000) {
  if (!resolveRustHostGuardBin()) return null;
  try {
    const res = await callRustHostGuardDaemon(
      {
        op: 'check_modifiers',
        minIdleMs: Math.max(0, Math.floor(Number(minIdleMs) || 0)),
        dryRun: Boolean(dryRun)
      },
      timeoutMs
    );
    if (!res?.ok) return null;
    const { id: _ignoredId, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}

export async function runRustSupervisorProbe({ recycle = false } = {}, timeoutMs = 5000) {
  if (!resolveRustHostGuardBin()) return null;
  try {
    const res = await callRustHostGuardDaemon(
      { op: recycle ? 'recycle_hung_launcher' : 'supervisor_probe' },
      timeoutMs
    );
    if (!res?.ok) return null;
    const { id: _ignoredId, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}
