/**
 * time-machine.mjs — 4-Layer Multi-Conversation Workspace Rollback & Time-Machine Engine (GLB v0.0.2)
 *
 * Layer 1: Isolated Shadow Git Vault (<ws>/.agents/undo.git with per-call ephemeral GIT_INDEX_FILE)
 *          + Same-Volume Content-Addressable Store (<ws>/.agents/cas/<aa>/<sha256>, hardlink/copy, zero C: tmpdir).
 * Layer 2: Soft-Trash Quarantine (<ws>/.agents/trash/<ts>-<turnId>/ + 14-day TTL) & SQLite WAL-safe pre-exec backups.
 * Layer 3: Transaction-ID tagged multi-node rollback ledger (<ws>/.agents/undo-ledger.jsonl).
 * Layer 4: Out-of-band Conversation-Safe 1-Click Undo (rolls back ONLY files touched by target conversation/turn,
 *          detecting post-turn concurrent edits by other conversations/accounts on shared folders, plus Redo-safe
 *          pre-undo capture and [WORKSPACE ROLLED BACK BY USER] agent injection notices).
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';

const SKIP_SCAN_DIRS = new Set([
  '.git', 'node_modules', '.agents', '.bridge', '.sessions', '.worktrees', 'worktrees',
  'ComputerMCP-Portable', '__pycache__', '.pytest_cache', 'Transfers', 'logs',
  'qwen_studio_outputs', 'gemini_cloud_images', 'dist', 'target'
]);

const SQLITE_RE = /\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm|journal))?$/i;
const MAX_CAS_FILE_BYTES = 256 * 1024 * 1024; // 256 MiB same-drive hardlink/copy ceiling
const HARDLINK_THRESHOLD_BYTES = 2 * 1024 * 1024; // >=2 MiB immutable CAS copy/link optimization
const DEFAULT_TRASH_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

// Fast in-process stat->sha256 memo cache: absPath -> { mtimeMs, size, sha256 }
const statHashMemo = new Map();
// Cached resolved workspace roots: root -> { real, at }
const rootRealpathMemo = new Map();
const ROOT_REALPATH_TTL_MS = 30_000;
// mtime+size validated ledger cache: resolvedRoot -> { mtimeMs, size, records, baselineActors }
const ledgerCache = new Map();
// Deduplicates concurrent initial baseline scans for the same (root, actor)
const baselineInFlight = new Map();
const ASYNC_MANIFEST_HASH_CAP_BYTES = 16 * 1024 * 1024;
const ASYNC_BASELINE_CAS_CAP_BYTES = 4 * 1024 * 1024;
let shadowGitQueue = Promise.resolve();

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function fastStatFingerprint(st) {
  return `stat:${st.size}:${Math.trunc(st.mtimeMs)}`;
}

function populateLedgerCache(resolvedRoot, st, records) {
  const baselineActors = new Set();
  for (const r of records) {
    if (r?.pinned && r.actor) baselineActors.add(r.actor);
  }
  ledgerCache.set(resolvedRoot, { mtimeMs: st.mtimeMs, size: st.size, records, baselineActors });
  return records;
}

async function resolveCachedRootRealpath(root) {
  const key = path.resolve(root);
  const hit = rootRealpathMemo.get(key);
  if (hit && (Date.now() - hit.at) < ROOT_REALPATH_TTL_MS) return hit.real;
  const real = await fsp.realpath(root);
  rootRealpathMemo.set(key, { real, at: Date.now() });
  return real;
}

async function pathExistsAsync(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

function normalizeRel(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function isProtectedInternalRel(rel) {
  const clean = normalizeRel(rel);
  if (!clean || clean.includes('\0') || clean.includes(':') || path.isAbsolute(clean) || clean.split('/').includes('..')) return true;
  const first = clean.split('/')[0].toLowerCase();
  return first === '.git' || first === '.agents' || first === '.bridge' || first === '.sessions';
}

/**
 * Resolves a workspace-relative path while enforcing that NO existing ancestor directory
 * or target file is a symlink/junction escaping the real workspace root.
 */
export function resolveJailedTimeMachinePathSync(root, relPath) {
  const clean = normalizeRel(relPath);
  if (isProtectedInternalRel(clean)) {
    throw new Error(`Protected or unsafe Time-Machine path denied: ${relPath}`);
  }
  const realRoot = fs.realpathSync(root);
  const segments = clean.split('/').filter(Boolean);
  let cur = realRoot;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    if (fs.existsSync(cur)) {
      const lst = fs.lstatSync(cur);
      if (lst.isSymbolicLink()) {
        throw new Error(`Symlink/junction denied in Time-Machine path: ${clean}`);
      }
      if (i < segments.length - 1 && !lst.isDirectory()) {
        throw new Error(`Non-directory ancestor in Time-Machine path: ${clean}`);
      }
    }
  }
  const relFromRoot = path.relative(realRoot, cur);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`Path escapes workspace root in Time-Machine: ${clean}`);
  }
  return cur;
}

export async function resolveJailedTimeMachinePathAsync(root, relPath) {
  const clean = normalizeRel(relPath);
  if (isProtectedInternalRel(clean)) {
    throw new Error(`Protected or unsafe Time-Machine path denied: ${relPath}`);
  }
  const realRoot = await resolveCachedRootRealpath(root);
  const segments = clean.split('/').filter(Boolean);
  let cur = realRoot;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    let lst = null;
    try {
      lst = await fsp.lstat(cur);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`Symlink/junction denied in Time-Machine path: ${clean}`);
    }
    if (i < segments.length - 1 && !lst.isDirectory()) {
      throw new Error(`Non-directory ancestor in Time-Machine path: ${clean}`);
    }
  }
  const relFromRoot = path.relative(realRoot, cur);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`Path escapes workspace root in Time-Machine: ${clean}`);
  }
  return cur;
}

// Per-workspace in-process mutex preventing concurrent undo-ledger.jsonl clobber
const ledgerLocks = new Map();
async function withLedgerLock(root, fn) {
  const key = path.resolve(root);
  const prev = ledgerLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  ledgerLocks.set(key, prev.catch(() => {}).then(() => gate));
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (ledgerLocks.get(key) === gate) ledgerLocks.delete(key);
  }
}

export function computeFileSha256Sync(absPath, st = null) {
  const stat = st || fs.statSync(absPath);
  const cached = statHashMemo.get(absPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.sha256;
  }
  const hash = createHash('sha256');
  const fd = fs.openSync(absPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  const digest = hash.digest('hex');
  if (statHashMemo.size > 50000) statHashMemo.clear();
  statHashMemo.set(absPath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256: digest });
  return digest;
}

export async function computeFileSha256Async(absPath, st = null) {
  const stat = st || await fsp.stat(absPath);
  const cached = statHashMemo.get(absPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.sha256;
  }
  const digest = await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const rs = fs.createReadStream(absPath, { highWaterMark: 65536 });
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
  if (statHashMemo.size > 50000) statHashMemo.clear();
  statHashMemo.set(absPath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256: digest });
  return digest;
}

export function casBlobPath(root, sha256) {
  return path.join(root, '.agents', 'cas', sha256.slice(0, 2), sha256);
}

export function storeFileInCasSync(root, absSrc, existingSha = '', stat = null) {
  const st = stat || fs.statSync(absSrc);
  if (!st.isFile() || st.size > MAX_CAS_FILE_BYTES) return null;
  const sha = existingSha || computeFileSha256Sync(absSrc, st);
  const dest = casBlobPath(root, sha);
  if (fs.existsSync(dest)) return { sha256: sha, size: st.size, casPath: dest };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now().toString(36)}.tmp`;
  // Copy into isolated CAS blob on same drive (avoid 0o444 on Windows so fs.rm recursive cleanup never hits EPERM)
  fs.copyFileSync(absSrc, tmp);
  try {
    fs.renameSync(tmp, dest);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
  return { sha256: sha, size: st.size, casPath: dest };
}

export async function storeFileInCasAsync(root, absSrc, existingSha = '', stat = null) {
  const st = stat || await fsp.stat(absSrc);
  if (!st.isFile() || st.size > MAX_CAS_FILE_BYTES) return null;
  const sha = existingSha || await computeFileSha256Async(absSrc, st);
  const dest = casBlobPath(root, sha);
  if (await pathExistsAsync(dest)) return { sha256: sha, size: st.size, casPath: dest };
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await fsp.copyFile(absSrc, tmp);
  try {
    await fsp.rename(tmp, dest);
  } catch {
    try { await fsp.rm(tmp, { force: true }); } catch {}
  }
  return { sha256: sha, size: st.size, casPath: dest };
}

export function restoreFileFromCasSync(root, sha256, absDest) {
  const src = casBlobPath(root, sha256);
  if (!fs.existsSync(src)) {
    throw new Error(`CAS blob missing for digest ${sha256.slice(0, 12)}`);
  }
  fs.mkdirSync(path.dirname(absDest), { recursive: true });
  const st = fs.statSync(src);
  const tmp = `${absDest}.tm-${process.pid}-${Date.now().toString(36)}.tmp`;
  if (st.size >= HARDLINK_THRESHOLD_BYTES) {
    // Same-drive fast copy (keeps writable mode on restored workspace file)
    fs.copyFileSync(src, tmp);
  } else {
    fs.copyFileSync(src, tmp);
  }
  try { fs.chmodSync(tmp, 0o666); } catch {}
  fs.renameSync(tmp, absDest);
  const newSt = fs.statSync(absDest);
  statHashMemo.set(absDest, { mtimeMs: newSt.mtimeMs, size: newSt.size, sha256 });
}

export function scanWorkspaceManifestSync(root, { storeInCas = false, sqliteOnlyCas = false, maxFiles = 2000, maxScanMs = 450 } = {}) {
  const manifest = Object.create(null);
  let count = 0;
  let truncated = false;
  const startedMs = Date.now();
  const walk = (relDir = '') => {
    if (count >= maxFiles || (Date.now() - startedMs) > maxScanMs) {
      truncated = true;
      return;
    }
    const absDir = relDir ? path.join(root, relDir) : root;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= maxFiles || (Date.now() - startedMs) > maxScanMs) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.name === '.git') continue;
      const abs = path.join(root, rel);
      if (entry.isDirectory()) {
        // Skip nested git internals while still protecting normal workspace subfolders
        if (entry.name === '.git') continue;
        walk(rel);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(abs);
          if (st.size > MAX_CAS_FILE_BYTES) continue;
          const sha256 = computeFileSha256Sync(abs, st);
          if (storeInCas || (sqliteOnlyCas && SQLITE_RE.test(entry.name))) {
            storeFileInCasSync(root, abs, sha256, st);
          }
          manifest[rel] = { exists: true, sha256, size: st.size, mtimeMs: st.mtimeMs };
          count++;
        } catch {}
      }
    }
  };
  walk('');
  Object.defineProperty(manifest, '_truncated', { value: truncated, enumerable: false });
  return manifest;
}

export async function scanWorkspaceManifestAsync(
  root,
  {
    storeInCas = false,
    sqliteOnlyCas = false,
    maxFiles = 2000,
    maxScanMs = 450,
    yieldEvery = 16,
    maxSingleFileHashBytes = ASYNC_MANIFEST_HASH_CAP_BYTES,
    maxCasCopyBytes = ASYNC_BASELINE_CAS_CAP_BYTES
  } = {}
) {
  const manifest = Object.create(null);
  let count = 0;
  let truncated = false;
  let opsSinceYield = 0;
  let lastYieldAt = Date.now();
  const startedMs = Date.now();

  const maybeYield = async () => {
    opsSinceYield++;
    const nowMs = Date.now();
    if (opsSinceYield >= yieldEvery || (nowMs - lastYieldAt) >= 12) {
      opsSinceYield = 0;
      await yieldToEventLoop();
      lastYieldAt = Date.now();
    }
  };

  const walk = async (relDir = '') => {
    if (count >= maxFiles || (Date.now() - startedMs) > maxScanMs) {
      truncated = true;
      return;
    }
    const absDir = relDir ? path.join(root, relDir) : root;
    let entries;
    try {
      entries = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= maxFiles || (Date.now() - startedMs) > maxScanMs) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.name === '.git') continue;
      const abs = path.join(root, rel);
      if (entry.isDirectory()) {
        if (entry.name === '.git') continue;
        await walk(rel);
      } else if (entry.isFile()) {
        try {
          const st = await fsp.stat(abs);
          if (st.size > MAX_CAS_FILE_BYTES) continue;
          const isSqlite = SQLITE_RE.test(entry.name);
          const useFastFp = !isSqlite && st.size > maxSingleFileHashBytes;
          const sha256 = useFastFp ? fastStatFingerprint(st) : await computeFileSha256Async(abs, st);
          if (!useFastFp && ((storeInCas && st.size <= maxCasCopyBytes) || (sqliteOnlyCas && isSqlite))) {
            await storeFileInCasAsync(root, abs, sha256, st);
          }
          manifest[rel] = { exists: true, sha256, size: st.size, mtimeMs: st.mtimeMs };
          count++;
        } catch {}
        await maybeYield();
      }
    }
  };

  await walk('');
  Object.defineProperty(manifest, '_truncated', { value: truncated, enumerable: false });
  return manifest;
}

function execGitVaultAsync(root, args, extraEnv = {}, timeoutMs = 12000) {
  const envGit = process.env.GIT_BIN ? [process.env.GIT_BIN] : [];
  const gitBins = process.platform === 'win32'
    ? [...envGit, 'git', path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe')]
    : [...envGit, 'git'];
  const bin = gitBins.find((b) => b === 'git' || fs.existsSync(b)) || 'git';
  return new Promise((resolve) => {
    execFile(
      bin,
      ['-c', 'safe.directory=*', ...args],
      {
        cwd: root,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || '').trim()
        });
      }
    );
  });
}

/**
 * Commits touched paths into <root>/.agents/undo.git using an isolated per-call GIT_INDEX_FILE
 * so concurrent conversations/accounts NEVER contend on index.lock and NEVER touch <root>/.git.
 */
export async function commitShadowGitVault(root, touchedPaths, message) {
  if (!Array.isArray(touchedPaths) || touchedPaths.length === 0) return null;
  const gitDir = path.join(root, '.agents', 'undo.git');
  try {
    if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
      fs.mkdirSync(gitDir, { recursive: true });
      const initRes = await execGitVaultAsync(root, ['init', '--bare', gitDir]);
      if (!initRes.ok) return null;
    }
    const idxFile = path.join(gitDir, `idx-${randomUUID()}`);
    const gitEnv = { GIT_DIR: gitDir, GIT_WORK_TREE: root, GIT_INDEX_FILE: idxFile };
    try {
      await execGitVaultAsync(root, ['read-tree', 'HEAD'], gitEnv);
      const existing = [];
      const removed = [];
      for (const rel of touchedPaths) {
        const clean = normalizeRel(rel);
        if (isProtectedInternalRel(clean)) continue;
        if (fs.existsSync(path.join(root, clean))) existing.push(clean);
        else removed.push(clean);
      }
      if (existing.length) {
        await execGitVaultAsync(root, ['add', '-f', '--', ...existing], gitEnv);
      }
      if (removed.length) {
        await execGitVaultAsync(root, ['rm', '--cached', '--ignore-unmatch', '--', ...removed], gitEnv);
      }
      const treeRes = await execGitVaultAsync(root, ['write-tree'], gitEnv);
      if (!treeRes.ok || !treeRes.stdout) return null;
      const headRes = await execGitVaultAsync(root, ['rev-parse', '--verify', 'HEAD'], gitEnv);
      const commitArgs = ['commit-tree', treeRes.stdout, ...(headRes.ok && headRes.stdout ? ['-p', headRes.stdout] : []), '-m', message];
      const commitRes = await execGitVaultAsync(root, commitArgs, {
        ...gitEnv,
        GIT_AUTHOR_NAME: 'GLB TimeMachine',
        GIT_AUTHOR_EMAIL: 'timemachine@glb.local',
        GIT_COMMITTER_NAME: 'GLB TimeMachine',
        GIT_COMMITTER_EMAIL: 'timemachine@glb.local'
      });
      if (!commitRes.ok || !commitRes.stdout) return null;
      await execGitVaultAsync(root, ['update-ref', 'HEAD', commitRes.stdout], gitEnv);
      return commitRes.stdout.slice(0, 12);
    } finally {
      try { fs.rmSync(idxFile, { force: true }); } catch {}
    }
  } catch {
    return null;
  }
}

export function softTrashFilesSync(root, relPaths, meta = {}) {
  const valid = (relPaths || []).map(normalizeRel).filter((r) => r && !isProtectedInternalRel(r));
  if (!valid.length) return null;
  const trashId = `${Date.now()}-${(meta.turnId || randomUUID()).slice(0, 8)}`;
  const trashDir = path.join(root, '.agents', 'trash', trashId);
  const movedFiles = [];
  for (const rel of valid) {
    let abs;
    try {
      abs = resolveJailedTimeMachinePathSync(root, rel);
    } catch {
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const cas = storeFileInCasSync(root, abs, '', st);
      const dst = path.join(trashDir, 'files', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
      fs.rmSync(abs, { force: true });
      movedFiles.push({ path: rel, size: st.size, sha256: cas?.sha256 || '' });
    } catch {}
  }
  if (!movedFiles.length) return null;
  const nowMs = Date.now();
  const manifest = {
    trashId,
    turnId: meta.turnId || '',
    conversationId: meta.conversationId || '',
    account: meta.account || '',
    actor: meta.actor || 'system',
    reason: meta.reason || 'soft_trash',
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + DEFAULT_TRASH_TTL_MS).toISOString(),
    files: movedFiles
  };
  fs.mkdirSync(trashDir, { recursive: true });
  fs.writeFileSync(path.join(trashDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  pruneExpiredTrashSync(root);
  return manifest;
}

export function pruneExpiredTrashSync(root, ttlMs = DEFAULT_TRASH_TTL_MS) {
  const base = path.join(root, '.agents', 'trash');
  if (!fs.existsSync(base)) return 0;
  let pruned = 0;
  const nowMs = Date.now();
  for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(base, ent.name);
    try {
      const mfPath = path.join(dir, 'manifest.json');
      let expMs = 0;
      if (fs.existsSync(mfPath)) {
        const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
        expMs = Date.parse(mf.expiresAt || '') || ((Date.parse(mf.createdAt || '') || 0) + ttlMs);
      } else {
        expMs = fs.statSync(dir).mtimeMs + ttlMs;
      }
      if (expMs > 0 && nowMs > expMs) {
        fs.rmSync(dir, { recursive: true, force: true });
        pruned++;
      }
    } catch {}
  }
  return pruned;
}

export function listTrashSync(root) {
  const base = path.join(root, '.agents', 'trash');
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    try {
      const mf = JSON.parse(fs.readFileSync(path.join(base, ent.name, 'manifest.json'), 'utf8'));
      out.push(mf);
    } catch {}
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function restoreTrashSync(root, trashId, { paths: filterPaths = null } = {}) {
  if (!trashId || !/^[a-zA-Z0-9_-]{3,96}$/.test(trashId)) throw new Error('Invalid trashId');
  const dir = path.join(root, '.agents', 'trash', trashId);
  const mfPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mfPath)) throw new Error(`Trash entry not found: ${trashId}`);
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  const allow = Array.isArray(filterPaths) && filterPaths.length ? new Set(filterPaths.map(normalizeRel)) : null;
  const restored = [];
  for (const f of mf.files || []) {
    const rel = normalizeRel(f.path);
    if (allow && !allow.has(rel)) continue;
    if (isProtectedInternalRel(rel)) continue;
    const dst = resolveJailedTimeMachinePathSync(root, rel);
    const trashFile = path.join(dir, 'files', rel);
    if (fs.existsSync(trashFile)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(trashFile, dst);
      restored.push(rel);
    } else if (f.sha256) {
      restoreFileFromCasSync(root, f.sha256, dst);
      restored.push(rel);
    }
  }
  return { ok: true, trashId, restored };
}

function ledgerFilePath(root) {
  return path.join(root, '.agents', 'undo-ledger.jsonl');
}

export function readTurnLedgerSync(root) {
  const fp = ledgerFilePath(root);
  const key = path.resolve(root);
  let st;
  try {
    st = fs.statSync(fp);
  } catch {
    ledgerCache.delete(key);
    return [];
  }
  const hit = ledgerCache.get(key);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.records;
  }
  const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean);
  const records = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && parsed.turnId) records.push(parsed);
    } catch {}
  }
  return populateLedgerCache(key, st, records);
}

export async function readTurnLedgerAsync(root) {
  const fp = ledgerFilePath(root);
  const key = path.resolve(root);
  let st;
  try {
    st = await fsp.stat(fp);
  } catch {
    ledgerCache.delete(key);
    return [];
  }
  const hit = ledgerCache.get(key);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.records;
  }
  const raw = await fsp.readFile(fp, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const records = [];
  const yieldInChunks = lines.length > 400;
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && parsed.turnId) records.push(parsed);
    } catch {}
    if (yieldInChunks && (i + 1) % 200 === 0) {
      await yieldToEventLoop();
    }
  }
  return populateLedgerCache(key, st, records);
}

function appendTurnLedgerSync(root, record) {
  const fp = ledgerFilePath(root);
  const key = path.resolve(root);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.appendFileSync(fp, JSON.stringify(record) + '\n', 'utf8');
  const cached = ledgerCache.get(key);
  if (cached) {
    cached.records.push(record);
    if (record?.pinned && record.actor) cached.baselineActors.add(record.actor);
    try {
      const st = fs.statSync(fp);
      cached.mtimeMs = st.mtimeMs;
      cached.size = st.size;
    } catch {
      ledgerCache.delete(key);
    }
  }
}

async function appendTurnLedgerAsync(root, record) {
  const fp = ledgerFilePath(root);
  const key = path.resolve(root);
  await fsp.mkdir(path.dirname(fp), { recursive: true });
  await fsp.appendFile(fp, JSON.stringify(record) + '\n', 'utf8');
  const cached = ledgerCache.get(key);
  if (cached) {
    cached.records.push(record);
    if (record?.pinned && record.actor) cached.baselineActors.add(record.actor);
    try {
      const st = await fsp.stat(fp);
      cached.mtimeMs = st.mtimeMs;
      cached.size = st.size;
    } catch {
      ledgerCache.delete(key);
    }
  }
}

function rewriteTurnLedgerSync(root, records) {
  const fp = ledgerFilePath(root);
  const key = path.resolve(root);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''), 'utf8');
  fs.renameSync(tmp, fp);
  try {
    const st = fs.statSync(fp);
    populateLedgerCache(key, st, [...records]);
  } catch {
    ledgerCache.delete(key);
  }
}

/**
 * Begins an audited turn before mutating files or running dsh_exec/subagent_exec.
 * Captures pre-state hashes + stores targeted files & SQLite DBs in same-drive CAS.
 */
export function beginTimeMachineTurn(root, {
  tool = 'batch_action',
  conversationId = '',
  account = '',
  sessionId = '',
  transactionId = '',
  knownTargetPaths = [],
  fullScan = false
} = {}) {
  const turnId = `tm-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const txId = transactionId || `tx-${randomUUID().slice(0, 10)}`;
  const actor = `${account ? `acc:${account}|` : ''}conv:${conversationId || sessionId || 'default'}`;

  // Ensure a pinned session baseline exists for this (account, conversationId) pair
  const existing = readTurnLedgerSync(root);
  const hasBaseline = existing.some((r) => r.pinned && r.actor === actor);
  if (!hasBaseline) {
    const baselineManifest = scanWorkspaceManifestSync(root, { storeInCas: true });
    appendTurnLedgerSync(root, {
      turnId: `base-${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`,
      transactionId: txId,
      timestamp: new Date().toISOString(),
      conversationId: conversationId || '',
      account: account || '',
      sessionId: sessionId || '',
      actor,
      tool: 'session_baseline',
      kind: 'baseline',
      pinned: true,
      summary: `Pinned baseline for ${actor}`,
      touchedFiles: Object.keys(baselineManifest),
      preState: baselineManifest,
      postState: baselineManifest
    });
  }

  let preManifest = null;
  if (fullScan) {
    preManifest = scanWorkspaceManifestSync(root, {
      storeInCas: false,
      sqliteOnlyCas: true
    });
  }

  const preState = Object.create(null);
  for (const rawRel of knownTargetPaths) {
    const rel = normalizeRel(rawRel);
    if (!rel || isProtectedInternalRel(rel)) continue;
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      try {
        const st = fs.statSync(abs);
        if (st.isFile() && st.size <= MAX_CAS_FILE_BYTES) {
          const cas = storeFileInCasSync(root, abs, '', st);
          if (cas) preState[rel] = { exists: true, sha256: cas.sha256, size: st.size };
        }
      } catch {}
    } else {
      preState[rel] = { exists: false, sha256: '', size: 0 };
    }
  }

  if (preManifest) {
    for (const [rel, info] of Object.entries(preManifest)) {
      if (!preState[rel]) {
        preState[rel] = { exists: true, sha256: info.sha256, size: info.size };
      }
    }
  }

  return {
    root,
    turnId,
    transactionId: txId,
    tool,
    conversationId: conversationId || '',
    account: account || '',
    sessionId: sessionId || '',
    actor,
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    fullScan: Boolean(fullScan),
    preScanTruncated: Boolean(preManifest && preManifest._truncated),
    preState
  };
}

export async function beginTimeMachineTurnAsync(root, {
  tool = 'batch_action',
  conversationId = '',
  account = '',
  sessionId = '',
  transactionId = '',
  knownTargetPaths = [],
  fullScan = false
} = {}) {
  const turnId = `tm-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const txId = transactionId || `tx-${randomUUID().slice(0, 10)}`;
  const actor = `${account ? `acc:${account}|` : ''}conv:${conversationId || sessionId || 'default'}`;
  const resolvedKey = path.resolve(root);

  await readTurnLedgerAsync(root);
  const hasBaseline = Boolean(ledgerCache.get(resolvedKey)?.baselineActors.has(actor));
  if (!hasBaseline) {
    const inflightKey = `${resolvedKey}::${actor}`;
    let p = baselineInFlight.get(inflightKey);
    if (!p) {
      p = (async () => {
        await readTurnLedgerAsync(root);
        if (ledgerCache.get(resolvedKey)?.baselineActors.has(actor)) return;
        const baselineManifest = await scanWorkspaceManifestAsync(root, { storeInCas: true });
        await withLedgerLock(root, async () => {
          await readTurnLedgerAsync(root);
          if (ledgerCache.get(resolvedKey)?.baselineActors.has(actor)) return;
          await appendTurnLedgerAsync(root, {
            turnId: `base-${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`,
            transactionId: txId,
            timestamp: new Date().toISOString(),
            conversationId: conversationId || '',
            account: account || '',
            sessionId: sessionId || '',
            actor,
            tool: 'session_baseline',
            kind: 'baseline',
            pinned: true,
            summary: `Pinned baseline for ${actor}`,
            touchedFiles: Object.keys(baselineManifest),
            preState: baselineManifest,
            postState: baselineManifest
          });
        });
      })().finally(() => {
        baselineInFlight.delete(inflightKey);
      });
      baselineInFlight.set(inflightKey, p);
    }
    await p;
  }

  let preManifest = null;
  if (fullScan) {
    preManifest = await scanWorkspaceManifestAsync(root, {
      storeInCas: false,
      sqliteOnlyCas: true
    });
  }

  const preState = Object.create(null);
  let targetOps = 0;
  for (const rawRel of knownTargetPaths) {
    const rel = normalizeRel(rawRel);
    if (!rel || isProtectedInternalRel(rel)) continue;
    let abs;
    try {
      abs = await resolveJailedTimeMachinePathAsync(root, rel);
    } catch {
      continue;
    }
    try {
      const st = await fsp.stat(abs);
      if (st.isFile() && st.size <= MAX_CAS_FILE_BYTES) {
        const cas = await storeFileInCasAsync(root, abs, '', st);
        if (cas) preState[rel] = { exists: true, sha256: cas.sha256, size: st.size };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        preState[rel] = { exists: false, sha256: '', size: 0 };
      }
    }
    if (++targetOps % 16 === 0) await yieldToEventLoop();
  }

  if (preManifest) {
    for (const [rel, info] of Object.entries(preManifest)) {
      if (!preState[rel]) {
        preState[rel] = { exists: true, sha256: info.sha256, size: info.size };
      }
    }
  }

  return {
    root,
    turnId,
    transactionId: txId,
    tool,
    conversationId: conversationId || '',
    account: account || '',
    sessionId: sessionId || '',
    actor,
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    fullScan: Boolean(fullScan),
    preScanTruncated: Boolean(preManifest && preManifest._truncated),
    preState
  };
}

/**
 * Commits a completed turn, diffing post-state for touched files (and full workspace when dsh_exec ran),
 * storing pre & post blobs in same-drive CAS, and committing to .agents/undo.git.
 */
export async function finalizeTimeMachineTurn(ctx, { extraTouchedPaths = [], summary = '' } = {}) {
  if (!ctx || !ctx.root) return null;
  const { root } = ctx;
  const postState = Object.create(null);
  const touchedSet = new Set();

  if (ctx.fullScan) {
    const postManifest = await scanWorkspaceManifestAsync(root, { storeInCas: false });
    const postTruncated = Boolean(postManifest._truncated);
    const allPaths = new Set([...Object.keys(ctx.preState), ...Object.keys(postManifest)]);
    const guardStarted = Date.now();
    const MAX_GUARD_MS = 1500;
    let guardOps = 0;
    for (const rel of allPaths) {
      if (isProtectedInternalRel(rel)) continue;
      let pre = ctx.preState[rel];
      let post = postManifest[rel];
      // Guard 1: If postManifest truncated early, do NOT falsely treat an unscanned preState file as deleted!
      if (!post && postTruncated) {
        if (Date.now() - guardStarted > MAX_GUARD_MS) {
          continue;
        }
        try {
          const abs = await resolveJailedTimeMachinePathAsync(root, rel);
          const st = await fsp.stat(abs);
          if (st.isFile() && st.size <= MAX_CAS_FILE_BYTES) {
            const useFastFp = st.size > ASYNC_MANIFEST_HASH_CAP_BYTES && String(pre?.sha256 || '').startsWith('stat:');
            const sha256 = useFastFp ? fastStatFingerprint(st) : await computeFileSha256Async(abs, st);
            post = { exists: true, sha256, size: st.size };
          }
        } catch {}
        if (++guardOps % 16 === 0) await yieldToEventLoop();
      }
      // Guard 2: If preManifest truncated early, do NOT falsely treat an old untouched file as newly created!
      if (!pre && ctx.preScanTruncated && post) {
        const turnStart = Number(ctx.startedAtMs) || 0;
        const fileMtime = Number(post.mtimeMs) || 0;
        if (turnStart > 0 && fileMtime > 0 && fileMtime < (turnStart - 50)) {
          continue;
        }
      }
      pre = pre || { exists: false, sha256: '', size: 0 };
      post = post || { exists: false, sha256: '', size: 0 };
      if (pre.exists !== post.exists || pre.sha256 !== post.sha256) {
        touchedSet.add(rel);
      }
    }
  }

  let checkOps = 0;
  for (const rawRel of [...Object.keys(ctx.preState), ...extraTouchedPaths]) {
    if (!ctx.fullScan || extraTouchedPaths.includes(rawRel)) {
      const rel = normalizeRel(rawRel);
      if (!rel || isProtectedInternalRel(rel)) continue;
      let abs;
      try {
        abs = await resolveJailedTimeMachinePathAsync(root, rel);
      } catch {
        continue;
      }
      const pre = ctx.preState[rel] || { exists: false, sha256: '', size: 0 };
      let cur = { exists: false, sha256: '', size: 0 };
      try {
        const st = await fsp.stat(abs);
        if (st.isFile() && st.size <= MAX_CAS_FILE_BYTES) {
          cur = { exists: true, sha256: await computeFileSha256Async(abs, st), size: st.size };
        }
      } catch {}
      if (pre.exists !== cur.exists || pre.sha256 !== cur.sha256) {
        touchedSet.add(rel);
      }
      if (++checkOps % 16 === 0) await yieldToEventLoop();
    }
  }

  if (touchedSet.size === 0) return null;

  const touchedFiles = [...touchedSet].sort();
  const compactPre = Object.create(null);
  let casOps = 0;
  for (const rel of touchedFiles) {
    compactPre[rel] = ctx.preState[rel] || { exists: false, sha256: '', size: 0 };
    let abs;
    try {
      abs = await resolveJailedTimeMachinePathAsync(root, rel);
    } catch {
      continue;
    }
    try {
      const st = await fsp.stat(abs);
      if (st.isFile() && st.size <= MAX_CAS_FILE_BYTES) {
        const cas = await storeFileInCasAsync(root, abs, '', st);
        postState[rel] = { exists: true, sha256: cas?.sha256 || '', size: st.size };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        postState[rel] = { exists: false, sha256: '', size: 0 };
      }
    }
    if (++casOps % 16 === 0) await yieldToEventLoop();
  }

  const cleanSummary = summary || `${ctx.tool} (${touchedFiles.slice(0, 4).join(', ')}${touchedFiles.length > 4 ? ` +${touchedFiles.length - 4}` : ''})`;
  // Skip background git.exe spawn during ephemeral unit tests unless explicitly testing shadow git, preventing Windows EBUSY on temp dir teardown
  let gitCommit = null;
  const skipBgGit = Boolean(process.env.NODE_TEST_CONTEXT && process.env.GLB_TEST_SHADOW_GIT !== '1');
  if (!skipBgGit) {
    if (process.env.GLB_SYNC_SHADOW_GIT === '1') {
      gitCommit = await commitShadowGitVault(root, touchedFiles, `[${ctx.turnId}] ${ctx.actor}: ${cleanSummary}`);
    } else {
      shadowGitQueue = shadowGitQueue
        .catch(() => {})
        .then(() => commitShadowGitVault(root, touchedFiles, `[${ctx.turnId}] ${ctx.actor}: ${cleanSummary}`))
        .catch(() => null);
      gitCommit = 'queued';
    }
  }

  const record = {
    turnId: ctx.turnId,
    transactionId: ctx.transactionId,
    timestamp: new Date().toISOString(),
    conversationId: ctx.conversationId,
    account: ctx.account,
    sessionId: ctx.sessionId,
    actor: ctx.actor,
    tool: ctx.tool,
    kind: 'mutation',
    pinned: false,
    summary: cleanSummary,
    touchedFiles,
    preState: compactPre,
    postState,
    gitCommit,
    undoneAt: null
  };
  let finalRecord = null;
  await withLedgerLock(root, async () => {
    // If fullScan ran concurrently with another conversation, exclude files already recorded with identical post-sha by a peer turn since ctx.startedAt
    let effectiveTouched = touchedFiles;
    if (ctx.fullScan) {
      const recentLedger = await readTurnLedgerAsync(root);
      const peerClaimed = new Set();
      for (const r of recentLedger) {
        if (r.kind === 'mutation' && !r.undoneAt && r.actor !== ctx.actor && r.timestamp >= ctx.startedAt) {
          for (const pRel of (r.touchedFiles || [])) {
            if (r.postState?.[pRel]?.sha256 && r.postState[pRel].sha256 === postState[pRel]?.sha256) {
              peerClaimed.add(pRel);
            }
          }
        }
      }
      if (peerClaimed.size > 0) {
        effectiveTouched = touchedFiles.filter((f) => !peerClaimed.has(f));
        for (const pRel of peerClaimed) {
          delete compactPre[pRel];
          delete postState[pRel];
        }
      }
    }
    if (!effectiveTouched.length) return;
    finalRecord = {
      ...record,
      touchedFiles: effectiveTouched
    };
    await appendTurnLedgerAsync(root, finalRecord);
  });
  return finalRecord;
}

export function getWorkspaceTimeline(root, { conversationId = '', account = '', limit = 50 } = {}) {
  const all = readTurnLedgerSync(root);
  const filtered = all.filter((r) => {
    if (conversationId && r.conversationId !== conversationId) return false;
    if (account && r.account && r.account !== account) return false;
    return true;
  });
  const recent = filtered.slice(-Math.max(1, Math.min(500, Number(limit) || 50))).reverse();
  return {
    ok: true,
    totalTurns: all.length,
    activeConversations: [...new Set(all.map((r) => r.conversationId).filter(Boolean))],
    turns: recent.map(({ preState, postState, ...meta }) => ({
      ...meta,
      canUndo: !meta.undoneAt && meta.kind !== 'baseline'
    })),
    trashCount: listTrashSync(root).length
  };
}

/**
 * Multi-Conversation / Multi-Account Safe Rollback (Layer 4).
 * - mode === 'conversation_safe' (default): Reverts ONLY files touched by the target turn/conversation.
 *   Detects if a DIFFERENT conversation/account edited any of those same files after the target turn,
 *   protecting concurrent teammates/tabs on the shared folder unless force === true!
 * - mode === 'full_workspace': Full time-travel to a baseline/turn snapshot (soft-trashing newer untracked files).
 */
export async function undoWorkspaceTurn(root, opts = {}) {
  return withLedgerLock(root, () => undoWorkspaceTurnLocked(root, opts));
}

async function undoWorkspaceTurnLocked(root, {
  turnId = '',
  transactionId = '',
  conversationId = '',
  account = '',
  mode = 'conversation_safe',
  paths: filterPaths = null,
  force = false,
  onRollbackNotice = null
} = {}) {
  const records = readTurnLedgerSync(root);
  if (!records.length) {
    return { ok: false, error: 'No Time-Machine turns recorded for this workspace yet.' };
  }

  let targetIdx = -1;
  if (turnId) {
    targetIdx = records.findIndex((r) => r.turnId === turnId);
  } else if (transactionId) {
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].transactionId === transactionId && !records[i].undoneAt) { targetIdx = i; break; }
    }
  } else {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.undoneAt || r.kind === 'baseline') continue;
      if (conversationId && r.conversationId !== conversationId) continue;
      if (account && r.account && r.account !== account) continue;
      targetIdx = i;
      break;
    }
  }

  if (targetIdx < 0) {
    return { ok: false, error: turnId ? `Turn not found: ${turnId}` : 'No undoable turn found matching conversation/workspace.' };
  }

  const target = records[targetIdx];
  const allowSet = Array.isArray(filterPaths) && filterPaths.length ? new Set(filterPaths.map(normalizeRel)) : null;

  if (mode === 'full_workspace') {
    const desiredState = target.kind === 'baseline' ? target.preState : target.preState;
    const currentManifest = scanWorkspaceManifestSync(root, { storeInCas: true });
    const preUndoState = Object.create(null);
    const postUndoState = Object.create(null);
    const restored = [];
    const trashed = [];

    if (target.kind === 'baseline') {
      const toTrash = Object.keys(currentManifest).filter((rel) => !desiredState[rel] && (!allowSet || allowSet.has(rel)));
      if (toTrash.length) {
        const tm = softTrashFilesSync(root, toTrash, { turnId: target.turnId, conversationId, account, reason: 'full_workspace_undo' });
        if (tm) trashed.push(...tm.files.map((f) => f.path));
        for (const rel of toTrash) {
          preUndoState[rel] = currentManifest[rel];
          postUndoState[rel] = { exists: false, sha256: '', size: 0 };
        }
      }
    }
    for (const [rel, want] of Object.entries(desiredState || {})) {
      if (allowSet && !allowSet.has(rel)) continue;
      if (isProtectedInternalRel(rel)) continue;
      const cur = currentManifest[rel] || { exists: false, sha256: '', size: 0 };
      if (cur.exists === want.exists && cur.sha256 === want.sha256) continue;
      preUndoState[rel] = cur;
      const abs = resolveJailedTimeMachinePathSync(root, rel);
      if (want.exists && want.sha256) {
        restoreFileFromCasSync(root, want.sha256, abs);
        postUndoState[rel] = want;
        restored.push(rel);
      } else if (fs.existsSync(abs)) {
        softTrashFilesSync(root, [rel], { turnId: target.turnId, conversationId, account, reason: 'full_workspace_undo' });
        postUndoState[rel] = { exists: false, sha256: '', size: 0 };
        trashed.push(rel);
      }
    }
    const undoTurnId = `undo-${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`;
    records[targetIdx].undoneAt = new Date().toISOString();
    records[targetIdx].undoneByTurnId = undoTurnId;
    const undoRecord = {
      turnId: undoTurnId,
      transactionId: `tx-${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      conversationId: conversationId || target.conversationId || '',
      account: account || target.account || '',
      sessionId: '',
      actor: 'user-undo',
      tool: 'undo_full_workspace',
      kind: 'undo',
      pinned: false,
      summary: `Full workspace undo to ${target.turnId}`,
      touchedFiles: [...new Set([...restored, ...trashed])],
      preState: preUndoState,
      postState: postUndoState,
      undoneAt: null
    };
    records.push(undoRecord);
    rewriteTurnLedgerSync(root, records);
    await commitShadowGitVault(root, undoRecord.touchedFiles, `[${undoTurnId}] Full workspace rollback to ${target.turnId}`);
    if (typeof onRollbackNotice === 'function') {
      onRollbackNotice({ turnId: target.turnId, undoTurnId, conversationId: target.conversationId, files: undoRecord.touchedFiles, mode });
    }
    return { ok: true, mode, undoneTurnId: target.turnId, undoTurnId, transactionId: target.transactionId, restored, trashed };
  }

  // Default: mode === 'conversation_safe' (protects concurrent conversations/accounts sharing the folder!)
  const candidateFiles = (target.touchedFiles || []).filter((rel) => !allowSet || allowSet.has(normalizeRel(rel)));
  const conflicts = [];

  for (const rel of candidateFiles) {
    const expectedPost = target.postState?.[rel] || { exists: false, sha256: '' };
    const abs = path.join(root, rel);
    let liveExists = false;
    let liveSha = '';
    if (fs.existsSync(abs)) {
      try {
        const st = fs.statSync(abs);
        if (st.isFile()) {
          liveExists = true;
          liveSha = computeFileSha256Sync(abs, st);
        }
      } catch {}
    }
    const postMatches = (liveExists === Boolean(expectedPost.exists)) && (!liveExists || liveSha === expectedPost.sha256);
    if (!postMatches && !force) {
      // Check which later turn modified this exact file
      let laterPeer = null;
      for (let j = targetIdx + 1; j < records.length; j++) {
        const later = records[j];
        if (!later.undoneAt && Array.isArray(later.touchedFiles) && later.touchedFiles.includes(rel)) {
          if (later.actor !== target.actor) {
            laterPeer = later;
          }
        }
      }
      conflicts.push({
        path: rel,
        expectedPostSha: expectedPost.sha256 || null,
        liveSha: liveSha || null,
        modifiedByPeerActor: laterPeer?.actor || 'external_or_later_turn',
        laterTurnId: laterPeer?.turnId || null
      });
    }
  }

  if (conflicts.length > 0 && !force) {
    return {
      ok: false,
      conflict: true,
      mode: 'conversation_safe',
      targetTurnId: target.turnId,
      conflicts,
      error: `Concurrent edit conflict on ${conflicts.map((c) => c.path).join(', ')}: modified after ${target.turnId} by ${conflicts[0].modifiedByPeerActor}. Pass force: true to overwrite, or pass non-conflicting paths.`
    };
  }

  const restored = [];
  const trashed = [];
  const preUndoState = Object.create(null);
  const postUndoState = Object.create(null);

  for (const rel of candidateFiles) {
    if (isProtectedInternalRel(rel)) continue;
    const wantPre = target.preState?.[rel] || { exists: false, sha256: '', size: 0 };
    const abs = resolveJailedTimeMachinePathSync(root, rel);
    if (fs.existsSync(abs)) {
      try {
        const st = fs.statSync(abs);
        if (st.isFile()) {
          const cas = storeFileInCasSync(root, abs, '', st);
          preUndoState[rel] = { exists: true, sha256: cas?.sha256 || '', size: st.size };
        }
      } catch {}
    } else {
      preUndoState[rel] = { exists: false, sha256: '', size: 0 };
    }

    if (wantPre.exists && wantPre.sha256) {
      const casFile = casBlobPath(root, wantPre.sha256);
      if (!fs.existsSync(casFile)) {
        return { ok: false, error: `Cannot restore ${rel}: pre-turn CAS blob ${wantPre.sha256.slice(0, 12)} missing.` };
      }
      restoreFileFromCasSync(root, wantPre.sha256, abs);
      postUndoState[rel] = wantPre;
      restored.push(rel);
    } else if (fs.existsSync(abs)) {
      softTrashFilesSync(root, [rel], {
        turnId: target.turnId,
        conversationId: conversationId || target.conversationId,
        account: account || target.account,
        actor: 'user-undo',
        reason: `undo_created_file_${target.turnId}`
      });
      postUndoState[rel] = { exists: false, sha256: '', size: 0 };
      trashed.push(rel);
    }
  }

  const undoTurnId = `undo-${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`;
  records[targetIdx].undoneAt = new Date().toISOString();
  records[targetIdx].undoneByTurnId = undoTurnId;
  const touchedAll = [...new Set([...restored, ...trashed])];
  const undoRecord = {
    turnId: undoTurnId,
    transactionId: `tx-${randomUUID().slice(0, 10)}`,
    timestamp: new Date().toISOString(),
    conversationId: conversationId || target.conversationId || '',
    account: account || target.account || '',
    sessionId: '',
    actor: `undo:${target.actor}`,
    tool: 'undo_conversation_safe',
    kind: 'undo',
    pinned: false,
    summary: `Rolled back ${target.turnId} (${touchedAll.join(', ')})`,
    touchedFiles: touchedAll,
    preState: preUndoState,
    postState: postUndoState,
    undoneAt: null
  };
  records.push(undoRecord);
  rewriteTurnLedgerSync(root, records);
  await commitShadowGitVault(root, touchedAll, `[${undoTurnId}] Conversation-safe rollback of ${target.turnId}`);

  if (typeof onRollbackNotice === 'function') {
    onRollbackNotice({
      turnId: target.turnId,
      undoTurnId,
      conversationId: conversationId || target.conversationId || '',
      account: account || target.account || '',
      files: touchedAll,
      mode: 'conversation_safe'
    });
  }

  return {
    ok: true,
    mode: 'conversation_safe',
    undoneTurnId: target.turnId,
    undoTurnId,
    transactionId: target.transactionId,
    conversationId: target.conversationId,
    restored,
    trashed
  };
}
