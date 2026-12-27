/**
 * rust-media-glb.mjs — Shared Persistent Warm JSONL Daemon Client for crates/mcp-media-glb.
 * Zero relative imports so this module loads identically from src/eval/ and flat Control-Lite installs.
 * Automatically falls back to pure JS / Python when MCP_DISABLE_RUST_MEDIA_GLB=1 or binary is absent.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const __mediaDirname = path.dirname(fileURLToPath(import.meta.url));
let cachedRustMediaGlbBin = null;
let rustMediaGlbDaemon = null;

export function resolveRustMediaGlbBin() {
  if (process.platform !== 'win32' || process.env.MCP_DISABLE_RUST_MEDIA_GLB === '1') return '';
  if (process.env.MCP_MEDIA_GLB_BIN && fs.existsSync(process.env.MCP_MEDIA_GLB_BIN)) {
    return process.env.MCP_MEDIA_GLB_BIN;
  }
  if (cachedRustMediaGlbBin && fs.existsSync(cachedRustMediaGlbBin)) return cachedRustMediaGlbBin;
  const bases = [
    path.resolve(__mediaDirname, '..', '..'),
    path.resolve(__mediaDirname),
    process.cwd()
  ];
  const rels = [
    path.join('dist', 'bin', 'mcp-media-glb.exe'),
    path.join('bin', 'mcp-media-glb.exe'),
    path.join('crates', 'target', 'release', 'mcp-media-glb.exe')
  ];
  for (const b of bases) {
    for (const r of rels) {
      const full = path.join(b, r);
      if (fs.existsSync(full)) {
        cachedRustMediaGlbBin = full;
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

function ensureRustMediaGlbDaemon() {
  const bin = resolveRustMediaGlbBin();
  if (!bin) return null;
  if (rustMediaGlbDaemon && rustMediaGlbDaemon.proc && !rustMediaGlbDaemon.dead) {
    return rustMediaGlbDaemon;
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
    if (rustMediaGlbDaemon === state) rustMediaGlbDaemon = null;
    for (const [, entry] of state.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    state.pending.clear();
  };
  proc.on('error', (err) => failAll(err?.message || 'mcp-media-glb spawn error'));
  proc.on('close', (code) => failAll(`mcp-media-glb exited (${code})`));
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
  rustMediaGlbDaemon = state;
  return state;
}

export function callRustMediaGlbDaemon(payload, timeoutMs = 8000) {
  const daemon = ensureRustMediaGlbDaemon();
  if (!daemon) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = daemon.nextId++;
    const timer = setTimeout(() => {
      daemon.pending.delete(id);
      if (daemon.pending.size === 0) setDaemonRefState(daemon, false);
      try { daemon.proc.kill(); } catch {}
      daemon.dead = true;
      if (rustMediaGlbDaemon === daemon) rustMediaGlbDaemon = null;
      reject(new Error('mcp-media-glb request timed out'));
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

export async function prewarmRustMediaGlbDaemon() {
  if (!resolveRustMediaGlbBin()) return false;
  try {
    const res = await callRustMediaGlbDaemon({ op: 'ping' }, 4000);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function shutdownRustMediaGlbDaemon() {
  const d = rustMediaGlbDaemon;
  rustMediaGlbDaemon = null;
  if (!d || d.dead) return;
  d.dead = true;
  try { d.proc.stdin.end(); } catch {}
  try { d.proc.kill(); } catch {}
}

export async function runRustImageForensics(absPath, category = 'auto', timeoutMs = 8000) {
  if (!resolveRustMediaGlbBin()) return null;
  try {
    const res = await callRustMediaGlbDaemon(
      {
        op: 'forensics',
        path: path.resolve(absPath),
        category: String(category || 'auto')
      },
      timeoutMs
    );
    if (!res || typeof res !== 'object') return null;
    const { id: _ignored, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}

export async function runRustInspectArtifact(absPath, format = '', minBytes = 1, timeoutMs = 8000) {
  if (!resolveRustMediaGlbBin()) return null;
  try {
    const res = await callRustMediaGlbDaemon(
      {
        op: 'inspect',
        path: path.resolve(absPath),
        format: String(format || ''),
        minBytes: Math.max(0, Number(minBytes) || 0)
      },
      timeoutMs
    );
    if (!res || typeof res !== 'object') return null;
    const { id: _ignored, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}
