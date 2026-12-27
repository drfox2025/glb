/**
 * rust-code-index.mjs — Shared Persistent Warm JSONL Daemon Client for crates/mcp-code-index.
 * Zero relative imports so this module loads identically from src/ide/ and flat Control-Lite installs.
 * Automatically falls back to pure JS when MCP_DISABLE_RUST_CODE_INDEX=1 or binary is absent.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const __codeIdxDirname = path.dirname(fileURLToPath(import.meta.url));
let cachedRustCodeIndexBin = null;
let rustCodeIndexDaemon = null;

export function resolveRustCodeIndexBin() {
  if (process.platform !== 'win32' || process.env.MCP_DISABLE_RUST_CODE_INDEX === '1') return '';
  if (process.env.MCP_CODE_INDEX_BIN && fs.existsSync(process.env.MCP_CODE_INDEX_BIN)) {
    return process.env.MCP_CODE_INDEX_BIN;
  }
  if (cachedRustCodeIndexBin && fs.existsSync(cachedRustCodeIndexBin)) return cachedRustCodeIndexBin;
  const bases = [
    path.resolve(__codeIdxDirname, '..', '..'),
    path.resolve(__codeIdxDirname),
    process.cwd()
  ];
  const rels = [
    path.join('dist', 'bin', 'mcp-code-index.exe'),
    path.join('bin', 'mcp-code-index.exe'),
    path.join('crates', 'target', 'release', 'mcp-code-index.exe')
  ];
  for (const b of bases) {
    for (const r of rels) {
      const full = path.join(b, r);
      if (fs.existsSync(full)) {
        cachedRustCodeIndexBin = full;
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

function ensureRustCodeIndexDaemon() {
  const bin = resolveRustCodeIndexBin();
  if (!bin) return null;
  if (rustCodeIndexDaemon && rustCodeIndexDaemon.proc && !rustCodeIndexDaemon.dead) {
    return rustCodeIndexDaemon;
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
    if (rustCodeIndexDaemon === state) rustCodeIndexDaemon = null;
    for (const [, entry] of state.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    state.pending.clear();
  };
  proc.on('error', (err) => failAll(err?.message || 'mcp-code-index spawn error'));
  proc.on('close', (code) => failAll(`mcp-code-index exited (${code})`));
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
  rustCodeIndexDaemon = state;
  return state;
}

export function callRustCodeIndexDaemon(payload, timeoutMs = 8000) {
  const daemon = ensureRustCodeIndexDaemon();
  if (!daemon) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = daemon.nextId++;
    const timer = setTimeout(() => {
      daemon.pending.delete(id);
      if (daemon.pending.size === 0) setDaemonRefState(daemon, false);
      try { daemon.proc.kill(); } catch {}
      daemon.dead = true;
      if (rustCodeIndexDaemon === daemon) rustCodeIndexDaemon = null;
      reject(new Error('mcp-code-index request timed out'));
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

export async function prewarmRustCodeIndexDaemon() {
  if (!resolveRustCodeIndexBin()) return false;
  try {
    const res = await callRustCodeIndexDaemon({ op: 'ping' }, 4000);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function resetRustCodeIndexDaemon() {
  if (!resolveRustCodeIndexBin()) return false;
  try {
    const res = await callRustCodeIndexDaemon({ op: 'reset' }, 4000);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function shutdownRustCodeIndexDaemon() {
  const d = rustCodeIndexDaemon;
  rustCodeIndexDaemon = null;
  if (!d || d.dead) return;
  d.dead = true;
  try { d.proc.stdin.end(); } catch {}
  try { d.proc.kill(); } catch {}
}

export async function probeLocalLoopbackHttpUrlViaRust(rawUrl, timeoutMs = 1500) {
  if (!resolveRustCodeIndexBin() || typeof rawUrl !== 'string' || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    return null;
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  try {
    const res = await callRustCodeIndexDaemon({ op: 'check_port', port }, timeoutMs);
    if (res?.ok && typeof res.listening === 'boolean') return res.listening;
    return null;
  } catch {
    return null;
  }
}

export async function runRustCodeSearch(root, query, limit = 5, timeoutMs = 8000) {
  if (!resolveRustCodeIndexBin() || !root || !query) return null;
  try {
    const res = await callRustCodeIndexDaemon(
      {
        op: 'search',
        root: path.resolve(root),
        query: String(query),
        limit: Math.min(50, Math.max(1, Number(limit) || 5))
      },
      timeoutMs
    );
    if (res?.ok && Array.isArray(res.passages)) return res.passages;
    return null;
  } catch {
    return null;
  }
}

export async function runRustReadSymbol(root, symbol, relPath = '', contextLines = 2, timeoutMs = 8000) {
  if (!resolveRustCodeIndexBin() || !root || !symbol) return null;
  try {
    const payload = {
      op: 'read_symbol',
      root: path.resolve(root),
      symbol: String(symbol),
      contextLines: Math.max(0, Math.min(50, Number(contextLines) || 0))
    };
    if (relPath) payload.path = String(relPath).replace(/\\/g, '/');
    const res = await callRustCodeIndexDaemon(payload, timeoutMs);
    if (!res?.ok || typeof res.found !== 'boolean') return null;
    const { id: _ignoredId, ok: _ignoredOk, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}

export async function runRustFileOutline(absPath, displayPath = '', timeoutMs = 8000) {
  if (!resolveRustCodeIndexBin() || !absPath) return null;
  try {
    const res = await callRustCodeIndexDaemon(
      {
        op: 'outline',
        path: path.resolve(absPath),
        displayPath: String(displayPath || '')
      },
      timeoutMs
    );
    if (!res?.ok) return null;
    if (typeof res.outline === 'string' || res.outline === null) {
      return { handled: true, outline: res.outline };
    }
    return null;
  } catch {
    return null;
  }
}

export async function runRustRepoMap(root, limit = 15, timeoutMs = 8000) {
  if (!resolveRustCodeIndexBin() || !root) return null;
  try {
    const res = await callRustCodeIndexDaemon(
      {
        op: 'repo_map',
        root: path.resolve(root),
        limit: Math.min(50, Math.max(1, Number(limit) || 15))
      },
      timeoutMs
    );
    if (!res?.ok || res.mode !== 'repo_map' || !Array.isArray(res.rankedFiles)) return null;
    const { id: _ignoredId, ok: _ignoredOk, ...clean } = res;
    return clean;
  } catch {
    return null;
  }
}
