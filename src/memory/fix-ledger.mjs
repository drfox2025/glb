/**
 * fix-ledger.mjs — Stage 3: Peer-Replicated SQLite FTS5 Episodic Fix Ledger
 * Zero-dependency in-process Node SQLite FTS5 (node:sqlite DatabaseSync with Python sqlite3 fallback)
 * backed by an append-only deterministic JSONL log for lock-free union-merge replication across peers.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { redactor } from '../security/redact.mjs';

const execFileAsync = promisify(execFile);

const redactLedger = redactor();

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const SEED_FIXES = [
  {
    errorSignature: 'FileNotFoundError WinError 2 adb devices platform-tools',
    rootCause: 'adb.exe is installed under %LOCALAPPDATA%\\Android\\Sdk\\platform-tools\\adb.exe and not always on system PATH.',
    solution: 'Resolve adb via resolveAdbBin() in androidcli.mjs or %LOCALAPPDATA%\\Android\\Sdk\\platform-tools\\adb.exe instead of bare "adb".',
    tags: ['android', 'adb', 'windows', 'path'],
    workspace: 'mcp'
  },
  {
    errorSignature: 'CUDA out of memory VRAM Quadro M1000M ComfyUI Qwen Blender',
    rootCause: 'NODE-PRIMARY has a 2 GB Quadro M1000M GPU, while peer node NODE-PEER-2 has an RTX 4060 Ti (16 GB VRAM) + GTX 1070 (8 GB VRAM) and 88 CPU cores.',
    solution: 'Use mesh_dispatch with prefer:"gpu" (or callPeerMcp to NODE-PEER-2) for >=4 GB VRAM AI/render workloads while keeping ADB/coordinator tasks on NODE-PRIMARY.',
    tags: ['gpu', 'vram', 'mesh', 'peer-node', 'primary-node'],
    workspace: 'mcp'
  },
  {
    errorSignature: 'Primary button low contrast or plain black-and-white #000000 #ffffff UI buttons',
    rootCause: 'Forced plain black-and-white buttons clash with user UI standards and lack intentional brand hierarchy.',
    solution: 'Style primary buttons with high-contrast accessible blue (#1D4ED8, hover #1E40AF) + #FFFFFF text + subtle text-shadow (0 1px 2px rgba(15,23,42,0.45)), or dealt/Chart-locked >=4.5:1 semantic brand tokens; avoid forced plain B/W buttons.',
    applicability: 'when styling primary CTA or action buttons in web, mobile, or desktop UIs',
    tags: ['ui', 'visual-eval', 'contrast', 'buttons'],
    workspace: 'mcp',
    state: 'approved'
  },
  {
    errorSignature: 'Button contrast invariant violated #ffffff #000000 visual-eval',
    rootCause: 'Legacy Computer MCP commercial UI invariant previously forced #ffffff/#000000 button pairs.',
    solution: 'Style interactive <button> elements with background:#ffffff; color:#000000 (or background:#000000; color:#ffffff) and >=44px mobile hit targets.',
    tags: ['ui', 'visual-eval', 'contrast', 'buttons'],
    workspace: 'mcp',
    state: 'superseded',
    supersededBySeedIndex: 2,
    reviewReason: 'Superseded by #1D4ED8 accessible blue primary button UI standard'
  },
  {
    errorSignature: 'Tool description exceeds 1024 characters schema-compat',
    rootCause: 'Cloud Gemini rejects or truncates MCP tool definitions whose description exceeds 1024 chars or contains empty object nodes / additionalProperties.',
    solution: 'Keep every tool description under 1024 chars (including appended suffixes in describeTool) and run node --test schema-compat.test.mjs.',
    tags: ['mcp', 'schema', 'gemini', 'compatibility'],
    workspace: 'mcp'
  },
  {
    errorSignature: 'Skylos module shadowing workspace sys.path telemetry',
    rootCause: 'Running python without -E -P allows workspace files (e.g. types.py, ast.py) to hijack stdlib imports during static analysis.',
    solution: 'Invoke Python forensics and Skylos with python -E -P (or -I) and enable_dependency_hallucinations=False.',
    tags: ['python', 'skylos', 'security', 'sast'],
    workspace: 'mcp'
  },
  {
    errorSignature: 'Galaxy S22 Ultra or Note 10 Lite offline sleeping ADB 5555',
    rootCause: 'Wi-Fi power save or unplugged USB changed endpoint state between <PRIMARY_SERIAL> / <DEVICE_LAN_IP>:5555 and <SECONDARY_SERIAL>.',
    solution: 'Query http://127.0.0.1:8808/api/wifi-kick for S22 MCP or http://127.0.0.1:8798/api/status for Note MCP via mcp-autostart-daemon.',
    tags: ['android', 's22', 'note10', 'wifi-adb'],
    workspace: 'mcp'
  }
];

function computeFixId(errorSignature, solution) {
  const norm = `${String(errorSignature || '').trim().toLowerCase()}||${String(solution || '').trim().toLowerCase()}`;
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

function ledgerPaths(root = defaultRoot) {
  const dir = path.join(root, '.agents');
  fs.mkdirSync(dir, { recursive: true });
  return {
    jsonlPath: path.join(dir, 'fix-ledger.jsonl'),
    sqlitePath: path.join(dir, 'fix-ledger.sqlite')
  };
}

export const VALID_FIX_STATES = new Set(['candidate', 'approved', 'rejected', 'superseded']);

export function loadJsonlEntries(root = defaultRoot) {
  const { jsonlPath } = ledgerPaths(root);
  const map = new Map();
  const blueSeed = SEED_FIXES[2];
  const blueSeedId = computeFixId(blueSeed.errorSignature, blueSeed.solution);
  if (!fs.existsSync(jsonlPath)) {
    const nowIso = new Date().toISOString();
    const lines = [];
    for (const s of SEED_FIXES) {
      const id = computeFixId(s.errorSignature, s.solution);
      const wsName = s.workspace || 'mcp';
      const supTarget = typeof s.supersededBySeedIndex === 'number'
        ? computeFixId(SEED_FIXES[s.supersededBySeedIndex].errorSignature, SEED_FIXES[s.supersededBySeedIndex].solution)
        : '';
      const entry = {
        id,
        errorSignature: s.errorSignature,
        rootCause: s.rootCause,
        solution: s.solution,
        ...(s.applicability ? { applicability: s.applicability } : {}),
        tags: s.tags || [],
        workspace: wsName,
        workspaces: [wsName],
        state: s.state || 'approved',
        ...(supTarget ? { supersededBy: supTarget } : {}),
        ...(s.reviewReason ? { reviewReason: s.reviewReason } : {}),
        occurrences: 1,
        seeded: true,
        createdAt: nowIso
      };
      map.set(id, entry);
      lines.push(JSON.stringify(entry));
    }
    fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');
    return map;
  }
  const raw = fs.readFileSync(jsonlPath, 'utf8');
  let migrated = false;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (obj && obj.id) {
        if (!obj.state) obj.state = 'approved';
        if (obj.seeded && /Button contrast invariant violated #ffffff #000000/i.test(obj.errorSignature) && obj.state !== 'superseded') {
          obj.state = 'superseded';
          obj.supersededBy = blueSeedId;
          obj.reviewReason = 'Superseded by #1D4ED8 accessible blue primary button UI standard';
          migrated = true;
        }
        map.set(obj.id, obj);
      }
    } catch {}
  }
  if (migrated) {
    if (!map.has(blueSeedId)) {
      const nowIso = new Date().toISOString();
      map.set(blueSeedId, {
        id: blueSeedId,
        errorSignature: blueSeed.errorSignature,
        rootCause: blueSeed.rootCause,
        solution: blueSeed.solution,
        applicability: blueSeed.applicability,
        tags: blueSeed.tags,
        workspace: 'mcp',
        workspaces: ['mcp'],
        state: 'approved',
        occurrences: 1,
        seeded: true,
        createdAt: nowIso
      });
    }
    try {
      fs.writeFileSync(jsonlPath, [...map.values()].map((v) => JSON.stringify(v)).join('\n') + '\n', 'utf8');
    } catch {}
  }
  return map;
}

let cachedNodeSqlite = undefined;
async function getNodeSqlite() {
  if (cachedNodeSqlite !== undefined) return cachedNodeSqlite;
  try {
    const mod = await import('node:sqlite');
    cachedNodeSqlite = mod?.DatabaseSync ? mod : null;
  } catch {
    cachedNodeSqlite = null;
  }
  return cachedNodeSqlite;
}

function sanitizeFtsQuery(rawQuery) {
  const tokens = String(rawQuery || '')
    .replace(/[^a-zA-Z0-9_#./:-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 14);
  if (!tokens.length) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

async function syncSqliteFtsIndex(root = defaultRoot, entriesMap = null) {
  const map = entriesMap || loadJsonlEntries(root);
  const { sqlitePath } = ledgerPaths(root);
  const sqliteMod = await getNodeSqlite();
  const rows = [...map.values()].filter((r) => (r.state || 'approved') === 'approved');

  if (sqliteMod) {
    const db = new sqliteMod.DatabaseSync(sqlitePath);
    try {
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS fixes_fts USING fts5(
          id UNINDEXED,
          error_signature,
          root_cause,
          solution,
          tags,
          workspace,
          tokenize='porter unicode61'
        );
      `);
      db.exec('DELETE FROM fixes_fts;');
      const ins = db.prepare('INSERT INTO fixes_fts (id, error_signature, root_cause, solution, tags, workspace) VALUES (?, ?, ?, ?, ?, ?)');
      for (const r of rows) {
        ins.run(r.id, r.errorSignature || '', r.rootCause || '', r.solution || '', (r.tags || []).join(' '), r.workspace || 'mcp');
      }
      return { engine: 'node:sqlite-fts5', count: rows.length };
    } finally {
      db.close();
    }
  }

  const pyBin = ['C:\\Python314\\python.exe', 'C:\\Python312\\python.exe', 'python'].find((p) => p === 'python' || fs.existsSync(p));
  const pyCode = [
    'import json, sqlite3, sys',
    'db_path = sys.argv[1]',
    'rows = json.loads(sys.argv[2])',
    'con = sqlite3.connect(db_path)',
    'con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS fixes_fts USING fts5(id UNINDEXED, error_signature, root_cause, solution, tags, workspace)")',
    'con.execute("DELETE FROM fixes_fts")',
    'con.executemany("INSERT INTO fixes_fts VALUES (?, ?, ?, ?, ?, ?)", [(r["id"], r.get("errorSignature",""), r.get("rootCause",""), r.get("solution",""), " ".join(r.get("tags",[])), r.get("workspace","mcp")) for r in rows])',
    'con.commit(); con.close()'
  ].join('; ');
  await execFileAsync(pyBin, ['-B', '-P', '-c', pyCode, sqlitePath, JSON.stringify(rows)], { windowsHide: true, timeout: 8000 });
  return { engine: 'python:sqlite3-fts5', count: rows.length };
}

export async function recordFix({
  root = defaultRoot,
  errorSignature,
  rootCause = '',
  solution,
  applicability = '',
  tags = [],
  workspace = 'mcp',
  state = 'approved',
  taskSuccess = true,
  provenance = null
} = {}) {
  if (taskSuccess === false) {
    return { ok: false, error: 'taskSuccess precondition failed: failed sessions cannot be promoted into Fix Ledger' };
  }
  const sig = String(redactLedger(String(errorSignature || ''))).trim();
  const sol = String(redactLedger(String(solution || ''))).trim();
  const cause = String(redactLedger(String(rootCause || ''))).trim();
  const app = String(redactLedger(String(applicability || ''))).trim();
  if (!sig || !sol) {
    return { ok: false, error: 'errorSignature and solution are required' };
  }
  const map = loadJsonlEntries(root);
  const id = computeFixId(sig, sol);
  const existed = map.has(id);
  const prev = existed ? map.get(id) : null;
  const wsName = String(workspace || 'mcp');
  const cleanTags = Array.isArray(tags) ? tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 16) : [];
  const mergedTags = [...new Set([...(Array.isArray(prev?.tags) ? prev.tags : []), ...cleanTags])].slice(0, 16);
  const prevWorkspaces = Array.isArray(prev?.workspaces) ? prev.workspaces : (prev?.workspace ? [prev.workspace] : []);
  const mergedWorkspaces = [...new Set([...prevWorkspaces, wsName])].slice(0, 16);
  const reqState = VALID_FIX_STATES.has(state) ? state : 'approved';
  const effectiveState = (prev?.state === 'superseded' || prev?.state === 'rejected')
    ? prev.state
    : (prev?.state === 'approved' && reqState === 'candidate' ? 'approved' : reqState);
  const cleanProv = provenance && typeof provenance === 'object' ? redactLedger(provenance) : (prev?.provenance || null);
  const entry = {
    id,
    errorSignature: sig.slice(0, 600),
    rootCause: (cause || prev?.rootCause || '').slice(0, 800),
    solution: sol.slice(0, 1500),
    ...((app || prev?.applicability) ? { applicability: (app || prev.applicability).slice(0, 400) } : {}),
    tags: mergedTags,
    workspace: wsName,
    workspaces: mergedWorkspaces,
    state: effectiveState,
    ...(prev?.supersededBy ? { supersededBy: prev.supersededBy } : {}),
    ...(prev?.reviewReason ? { reviewReason: prev.reviewReason } : {}),
    ...(cleanProv ? { provenance: cleanProv } : {}),
    occurrences: existed ? (Math.max(1, Number(prev?.occurrences) || 1) + 1) : 1,
    ...(prev?.seeded ? { seeded: true } : {}),
    createdAt: existed ? prev.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  map.set(id, entry);
  const { jsonlPath } = ledgerPaths(root);
  await fsp.writeFile(jsonlPath, [...map.values()].map((v) => JSON.stringify(v)).join('\n') + '\n', 'utf8');
  const idxInfo = await syncSqliteFtsIndex(root, map);
  return { ok: true, id, deduplicated: existed, totalEntries: map.size, engine: idxInfo.engine, entry };
}

export async function reviewFixEntry({
  root = defaultRoot,
  id,
  decision = 'approve',
  replacementId = '',
  solution = '',
  applicability = '',
  reason = '',
  tags = null
} = {}) {
  const map = loadJsonlEntries(root);
  const targetId = String(id || '').trim();
  if (!targetId || !map.has(targetId)) {
    return { ok: false, error: `Fix entry not found: ${targetId}` };
  }
  const cur = { ...map.get(targetId) };
  const normDec = String(decision || '').trim().toLowerCase();
  if (normDec === 'approve') {
    cur.state = 'approved';
    delete cur.supersededBy;
  } else if (normDec === 'reject') {
    cur.state = 'rejected';
    delete cur.supersededBy;
  } else if (normDec === 'supersede') {
    const rep = String(replacementId || '').trim();
    if (!rep || rep === targetId) return { ok: false, error: 'supersede requires a distinct replacementId' };
    if (!map.has(rep)) return { ok: false, error: `replacementId not found in Fix Ledger: ${rep}` };
    const seen = new Set([targetId]);
    let walk = rep;
    while (walk) {
      if (seen.has(walk)) return { ok: false, error: 'supersede cycle detected' };
      seen.add(walk);
      walk = map.get(walk)?.supersededBy || '';
    }
    cur.state = 'superseded';
    cur.supersededBy = rep;
  } else {
    return { ok: false, error: `Invalid review decision: ${decision}` };
  }
  if (solution && String(solution).trim()) cur.solution = String(redactLedger(String(solution))).trim().slice(0, 1500);
  if (applicability && String(applicability).trim()) cur.applicability = String(redactLedger(String(applicability))).trim().slice(0, 400);
  if (Array.isArray(tags)) cur.tags = tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 16);
  if (reason && String(reason).trim()) cur.reviewReason = String(redactLedger(String(reason))).trim().slice(0, 400);
  cur.updatedAt = new Date().toISOString();
  map.set(targetId, cur);
  const { jsonlPath } = ledgerPaths(root);
  await fsp.writeFile(jsonlPath, [...map.values()].map((v) => JSON.stringify(v)).join('\n') + '\n', 'utf8');
  const idxInfo = await syncSqliteFtsIndex(root, map);
  return { ok: true, id: targetId, state: cur.state, engine: idxInfo.engine, entry: cur };
}

export async function searchFixLedger(query, { root = defaultRoot, limit = 5, includeInactive = false } = {}) {
  const map = loadJsonlEntries(root);
  await syncSqliteFtsIndex(root, map);
  const ftsQuery = sanitizeFtsQuery(query);
  if (!ftsQuery) return [];
  const { sqlitePath } = ledgerPaths(root);
  const maxRows = Math.max(1, Math.min(20, Number(limit || 5)));
  const sqliteMod = await getNodeSqlite();

  if (sqliteMod && !includeInactive) {
    const db = new sqliteMod.DatabaseSync(sqlitePath);
    try {
      const stmt = db.prepare(`
        SELECT id, error_signature AS errorSignature, root_cause AS rootCause, solution, tags, workspace, bm25(fixes_fts, 0.0, 3.0, 1.5, 2.0, 2.5, 0.5) AS rank
        FROM fixes_fts
        WHERE fixes_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `);
      return stmt.all(ftsQuery, maxRows).map((r) => {
        const full = map.get(r.id) || {};
        return {
          id: r.id,
          errorSignature: r.errorSignature,
          rootCause: r.rootCause,
          solution: r.solution,
          ...(full.applicability ? { applicability: full.applicability } : {}),
          ...(full.provenance ? { provenance: full.provenance } : {}),
          state: full.state || 'approved',
          tags: String(r.tags || '').split(/\s+/).filter(Boolean),
          workspace: r.workspace,
          score: Number((-Number(r.rank || 0)).toFixed(3))
        };
      });
    } catch {
      // Fall through to lexical scorer if FTS syntax token edge case occurs
    } finally {
      db.close();
    }
  }

  const qTerms = ftsQuery.replace(/"/g, '').toLowerCase().split(/\s+or\s+/);
  return [...map.values()]
    .filter((e) => includeInactive || (e.state || 'approved') === 'approved')
    .map((e) => {
      const hay = `${e.errorSignature} ${e.rootCause} ${e.solution} ${e.applicability || ''} ${(e.tags || []).join(' ')}`.toLowerCase();
      const hits = qTerms.reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0);
      return { ...e, score: hits };
    })
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxRows);
}

const FAILURE_STOPWORDS = new Set([
  'the', 'and', 'for', 'not', 'with', 'from', 'that', 'this', 'into', 'when', 'while',
  'does', 'did', 'has', 'have', 'had', 'are', 'was', 'were', 'been', 'being', 'can', 'cannot',
  'could', 'should', 'would', 'will', 'may', 'might', 'must', 'error', 'errors', 'failed',
  'failure', 'failing', 'exception', 'invalid', 'missing', 'unexpected', 'undefined', 'null',
  'true', 'false', 'defined', 'expected', 'actual', 'got', 'provide', 'export', 'named',
  'requested', 'module', 'modules', 'internal', 'node', 'python', 'test', 'tests', 'suite',
  'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration', 'duration_ms', 'file',
  'files', 'path', 'line', 'column', 'function', 'object', 'string', 'number', 'boolean',
  'array', 'async', 'await', 'return', 'const', 'let', 'var', 'import', 'default', 'workspace',
  'mcp', 'task', 'observed', 'during', 'updated', 'verified', 'via', 'local', 'endpoint',
  'polling', 'worker', 'mjs', 'cjs', 'jsx', 'tsx', 'users', 'administrator', 'appdata', 'temp',
  'throw', 'new', 'syntaxerror', 'referenceerror', 'typeerror', 'assertionerror', 'rangeerror', 'urierror'
]);

function stripRunnerBoilerplate(rawText = '') {
  return String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => (
      l &&
      !/^(?:[ℹ✖✔]\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|failing tests:|test at\s+|'test failed'|at\s+\S|node:internal\/)/i.test(l)
    ))
    .join('\n');
}

function extractFailureClassToken(rawText = '') {
  const m = String(rawText || '').match(
    /\b(SyntaxError|ReferenceError|TypeError|AssertionError|RangeError|URIError|FileNotFoundError|PermissionError|TimeoutError|ImportError|ModuleNotFoundError|ValueError|KeyError|ENOENT|EACCES|EPERM|ECONNREFUSED|EADDRINUSE|ETIMEDOUT|CUDA out of memory|OutOfMemoryError)\b/i
  );
  if (!m) return '';
  const low = m[1].toLowerCase();
  return low.includes('memory') ? 'oom' : low;
}

function extractSpecificErrorTokens(rawText = '') {
  const cleaned = stripRunnerBoilerplate(rawText)
    .replace(/[A-Za-z]:\\[^\s"'):]+/g, ' ')
    .replace(/file:\/\/\/[^\s"'):]+/gi, ' ')
    .toLowerCase();
  const out = new Set();
  for (const tok of cleaned.split(/[^a-z0-9_#-]+/)) {
    if (!tok || tok.length < 3 || FAILURE_STOPWORDS.has(tok)) continue;
    if (/^\d+$/.test(tok) && tok.length < 4) continue;
    out.add(tok);
  }
  return out;
}

export function scoreFailureFixMatch(failureText = '', entry = {}) {
  if (!entry || (entry.state && entry.state !== 'approved')) return 0;
  const failClass = extractFailureClassToken(failureText);
  const sigClass = extractFailureClassToken(entry.errorSignature || '');
  if (failClass && sigClass && failClass !== sigClass) return 0;

  const failTokens = extractSpecificErrorTokens(failureText);
  const sigCoreTokens = extractSpecificErrorTokens(entry.errorSignature || '');
  if (!failTokens.size || !sigCoreTokens.size) return 0;

  const sigAllTokens = extractSpecificErrorTokens(`${entry.errorSignature || ''} ${(entry.tags || []).join(' ')}`);
  const matchedCore = [...sigCoreTokens].filter((t) => failTokens.has(t));
  const matchedAll = [...sigAllTokens].filter((t) => failTokens.has(t));
  const hasSpecificId = matchedCore.some(
    (t) => t.length >= 7 && (/[0-9_#]/.test(t) || !/^(?:timeout|network|process|command|connect|request|handler|service|runtime|version|browser|session)$/.test(t))
  );
  if (matchedCore.length < 2 && !(matchedCore.length === 1 && (sigCoreTokens.size === 1 || hasSpecificId))) {
    return 0;
  }
  const denom = Math.max(1, Math.min(sigCoreTokens.size, failTokens.size, 4));
  const lexicalRatio = Math.min(1, matchedCore.length / denom);
  const classBonus = (failClass && failClass === sigClass) ? 0.28 : (hasSpecificId ? 0.28 : 0.14);
  const tagBonus = Math.min(0.08, Math.max(0, matchedAll.length - matchedCore.length) * 0.04);
  return Number(Math.min(1, lexicalRatio * 0.72 + classBonus + tagBonus).toFixed(3));
}

export async function suggestFixesForFailure({ stderr = '', stdout = '', diagnostics = '', root = defaultRoot, workspace = '', limit = 2, minConfidence = 0.75 } = {}) {
  const combinedRaw = `${stderr}\n${diagnostics}\n${stdout.slice(-600)}`.trim();
  if (!combinedRaw) return [];
  const cleaned = stripRunnerBoilerplate(combinedRaw);
  if (!cleaned) return [];
  const errorLines = cleaned
    .split(/\r?\n/)
    .filter((l) => /error|exception|failed|denied|timeout|winerror|enoent|econnrefused|eaddrinuse|oom|outofmemory|violated|exceeds|mismatch/i.test(l))
    .slice(-4)
    .join(' ');
  const query = (errorLines || cleaned.slice(-300)).slice(0, 420);
  const rawHits = await searchFixLedger(query, { root, limit: Math.max(limit * 4, 10) });
  if (!rawHits.length) return [];
  const wsNorm = String(workspace || '').trim().toLowerCase();
  const vetted = rawHits
    .map((e) => {
      const confidence = scoreFailureFixMatch(errorLines || cleaned, e);
      const ews = String(e.workspace || '').toLowerCase();
      const eList = Array.isArray(e.workspaces) ? e.workspaces.map((w) => String(w).toLowerCase()) : [];
      const sameWs = Boolean(wsNorm && (ews === wsNorm || eList.includes(wsNorm)));
      return { ...e, confidence, _sameWs: sameWs };
    })
    .filter((e) => (e.state || 'approved') === 'approved' && e.confidence >= minConfidence)
    .sort((a, b) => Number(b._sameWs) - Number(a._sameWs) || b.confidence - a.confidence || (b.score || 0) - (a.score || 0))
    .slice(0, limit)
    .map(({ _sameWs, ...rest }) => rest);
  return vetted;
}

export async function getFixLedgerStats({ root = defaultRoot } = {}) {
  const map = loadJsonlEntries(root);
  const idx = await syncSqliteFtsIndex(root, map);
  return {
    ok: true,
    engine: idx.engine,
    totalEntries: map.size,
    recentEntries: [...map.values()].slice(-5).reverse()
  };
}

export async function syncFixLedgerWithPeer({ root = defaultRoot } = {}) {
  const localMap = loadJsonlEntries(root);
  const { callPeerMcp } = await import('../../dibridge.mjs');
  const pullRes = await callPeerMcp('batch_action', {
    workspace: 'mcp',
    reads: { path: '.agents/fix-ledger.jsonl', max_chars: 16000 }
  }, 15000).catch((e) => ({ ok: false, error: e.message }));

  let mergedFromPeer = 0;
  const rawTxt = pullRes?.raw?.result?.content?.[0]?.text || '';
  if (pullRes.ok && rawTxt) {
    try {
      const parsed = JSON.parse(rawTxt.split('\n\n---\nFOLLOW_UP_REQUIRED')[0]);
      const peerContent = parsed?.reads?.files?.[0]?.content || '';
      for (const line of peerContent.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line.trim());
          if (obj?.id) {
            if (!localMap.has(obj.id)) {
              localMap.set(obj.id, obj);
              mergedFromPeer++;
            } else {
              const cur = localMap.get(obj.id);
              const curWs = Array.isArray(cur.workspaces) ? cur.workspaces : [cur.workspace].filter(Boolean);
              const peerWs = Array.isArray(obj.workspaces) ? obj.workspaces : [obj.workspace].filter(Boolean);
              const unionWs = [...new Set([...curWs, ...peerWs])].sort().slice(0, 16);
              const unionTags = [...new Set([...(cur.tags || []), ...(obj.tags || [])])].sort().slice(0, 16);
              const createdIso = [cur.createdAt, obj.createdAt].filter(Boolean).sort()[0] || cur.createdAt || obj.createdAt;
              const updatedIso = [cur.updatedAt, obj.updatedAt, cur.createdAt, obj.createdAt].filter(Boolean).sort().at(-1) || createdIso;
              const stateRank = { candidate: 1, approved: 2, rejected: 3, superseded: 4 };
              const mergedState = (stateRank[obj.state] || 2) >= (stateRank[cur.state] || 2)
                ? (obj.state || 'approved')
                : (cur.state || 'approved');
              localMap.set(obj.id, {
                id: cur.id,
                errorSignature: cur.errorSignature,
                rootCause: cur.rootCause || obj.rootCause || '',
                solution: cur.solution,
                ...((cur.applicability || obj.applicability) ? { applicability: cur.applicability || obj.applicability } : {}),
                tags: unionTags,
                workspace: cur.workspace || obj.workspace || 'mcp',
                workspaces: unionWs,
                state: mergedState,
                ...((cur.supersededBy || obj.supersededBy) ? { supersededBy: cur.supersededBy || obj.supersededBy } : {}),
                ...((cur.reviewReason || obj.reviewReason) ? { reviewReason: cur.reviewReason || obj.reviewReason } : {}),
                ...((cur.provenance || obj.provenance) ? { provenance: cur.provenance || obj.provenance } : {}),
                occurrences: Math.max(Number(cur.occurrences) || 1, Number(obj.occurrences) || 1) + (unionWs.length > Math.max(curWs.length, peerWs.length) ? 1 : 0),
                ...(cur.seeded || obj.seeded ? { seeded: true } : {}),
                createdAt: createdIso,
                updatedAt: updatedIso
              });
            }
          }
        } catch {}
      }
    } catch {}
  }

  const sortedValues = [...localMap.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const serialized = sortedValues.map((v) => JSON.stringify(v)).join('\n') + '\n';
  const { jsonlPath } = ledgerPaths(root);
  fs.writeFileSync(jsonlPath, serialized, 'utf8');
  const idx = await syncSqliteFtsIndex(root, new Map(sortedValues.map((v) => [v.id, v])));

  const pushRes = await callPeerMcp('batch_action', {
    workspace: 'mcp',
    files: [{ path: '.agents/fix-ledger.jsonl', content: serialized, encoding: 'utf8' }],
    syncToPeers: false
  }, 15000).catch((e) => ({ ok: false, error: e.message }));

  return {
    ok: Boolean(pushRes.ok),
    engine: idx.engine,
    totalEntries: localMap.size,
    mergedFromPeer,
    pushedToPeer: Boolean(pushRes.ok)
  };
}

export const INSTINCT_DOMAIN_CATALOG = Object.freeze([
  {
    domain: 'android-adb',
    title: 'Android & Wireless ADB Recovery',
    targetSkill: 'local-workspace',
    pattern: /\b(android|adb|s22|note10|wifi-adb|apk|apksigner|platform-tools)\b/i
  },
  {
    domain: 'gpu-mesh',
    title: 'Dual-PC GPU VRAM & Mesh Routing',
    targetSkill: 'local-workspace',
    pattern: /\b(gpu|vram|cuda|oom|outofmemory|mesh|peer-node|quadro|comfyui|qwen|blender)\b/i
  },
  {
    domain: 'ui-visual-gate',
    title: 'Commercial UI Contrast & Visual Gate',
    targetSkill: 'visual-eval',
    pattern: /\b(ui|visual-eval|contrast|buttons|nanosvg|checkerboard|hit-target)\b|#ffffff|#000000/i
  },
  {
    domain: 'python-isolation',
    title: 'Python Safe-Path & Module Isolation',
    targetSkill: 'ponytail',
    pattern: /\b(python|skylos|sys\.path|pythonpath|pytest|stdlib|shadowing)\b|\s-P\b/i
  },
  {
    domain: 'mcp-schema-compat',
    title: 'Cloud Gemini MCP Schema & Budget Discipline',
    targetSkill: 'local-workspace',
    pattern: /\b(schema|schema-compat|1024|additionalproperties|gemini|compatibility|toolprune)\b/i
  },
  {
    domain: 'jev-verification',
    title: 'Jev Notary Cryptographic Gate',
    targetSkill: 'jev-notary',
    pattern: /\b(jev|notary|ed25519|attestation|jev_gate_unverified)\b/i
  },
  {
    domain: 'process-exec-timeout',
    title: 'Process Execution, Deadlines & Background Jobs',
    targetSkill: 'local-workspace',
    pattern: /\b(timeout|timedout|deadline|background|native_job_status|dsh_exec|enoent|eaddrinuse|spawn|wrong_executable|path_or_enoent|timeout_exceeded|port_in_use|missing_npm_script)\b/i
  },
  {
    domain: 'surgical-code-edit',
    title: 'Surgical Edits, Syntax & Redactor Safety',
    targetSkill: 'ponytail',
    pattern: /\b(syntax_error|assertion_failure|surgical|rollback|redact|old_string|new_string)\b/i
  }
]);

function clampConfidence(val) {
  return Math.max(0.3, Math.min(0.95, Number(Number(val).toFixed(2))));
}

export function classifyInstinctDomain({ tags = [], failureClass = '', text = '' } = {}) {
  const hay = `${(Array.isArray(tags) ? tags : []).join(' ')} ${failureClass || ''} ${text || ''}`.trim();
  for (const spec of INSTINCT_DOMAIN_CATALOG) {
    if (spec.pattern.test(hay)) {
      return { domain: spec.domain, title: spec.title, targetSkill: spec.targetSkill };
    }
  }
  return {
    domain: 'workspace-general',
    title: 'General Workspace Recovery Instincts',
    targetSkill: 'local-workspace'
  };
}

export function extractLedgerInstinctAtoms({ root = defaultRoot, entries = null } = {}) {
  const list = Array.isArray(entries)
    ? entries
    : entries instanceof Map
      ? [...entries.values()]
      : [...loadJsonlEntries(root).values()];

  return list
    .filter((e) => e && e.errorSignature && e.solution && (e.state || 'approved') === 'approved')
    .map((e) => {
      const tags = Array.isArray(e.tags) ? e.tags : [];
      const workspaces = Array.isArray(e.workspaces) && e.workspaces.length
        ? e.workspaces
        : [e.workspace || 'mcp'];
      const occurrences = Math.max(1, Number(e.occurrences) || 1);
      const cls = classifyInstinctDomain({
        tags,
        text: `${e.errorSignature} ${e.rootCause || ''} ${e.solution}`
      });
      const rawConf =
        0.62 +
        0.10 * Math.min(occurrences - 1, 3) +
        (e.rootCause && String(e.rootCause).trim().length > 8 ? 0.06 : 0) +
        (workspaces.length > 1 || tags.length >= 2 ? 0.04 : 0);
      return {
        id: `fix:${e.id}`,
        source: 'fix_ledger',
        domain: cls.domain,
        domainTitle: cls.title,
        targetSkill: cls.targetSkill,
        trigger: String(redactLedger(String(e.errorSignature))).slice(0, 220),
        rootCause: String(redactLedger(String(e.rootCause || ''))).slice(0, 240),
        action: String(redactLedger(String(e.solution))).slice(0, 280),
        occurrences,
        workspaces,
        tags,
        seeded: Boolean(e.seeded),
        confidence: clampConfidence(rawConf),
        updatedAt: Date.parse(e.updatedAt || e.createdAt || '') || 0
      };
    });
}

export async function clusterFixLedgerInstincts({
  root = defaultRoot,
  minConfidence = 0.7,
  minClusterSize = 1
} = {}) {
  const atoms = extractLedgerInstinctAtoms({ root });
  const byDomain = new Map();
  for (const atom of atoms) {
    if (!byDomain.has(atom.domain)) {
      byDomain.set(atom.domain, {
        domain: atom.domain,
        title: atom.domainTitle,
        targetSkill: atom.targetSkill,
        atoms: []
      });
    }
    byDomain.get(atom.domain).atoms.push(atom);
  }
  const clusters = [...byDomain.values()]
    .map((g) => {
      g.atoms.sort((a, b) => b.confidence - a.confidence || b.occurrences - a.occurrences);
      const top = g.atoms.slice(0, 4);
      const meanTop = top.reduce((s, a) => s + a.confidence, 0) / Math.max(1, top.length);
      const confidence = clampConfidence(meanTop + 0.05 * Math.min(g.atoms.length - 1, 3));
      return {
        domain: g.domain,
        title: g.title,
        targetSkill: g.targetSkill,
        atomCount: g.atoms.length,
        confidence,
        eligible: g.atoms.length >= minClusterSize && confidence >= minConfidence,
        atoms: g.atoms
      };
    })
    .filter((c) => c.atomCount >= minClusterSize && c.confidence >= minConfidence)
    .sort((a, b) => b.confidence - a.confidence || b.atomCount - a.atomCount);

  return {
    ok: true,
    action: 'cluster',
    totalAtoms: atoms.length,
    clusterCount: clusters.length,
    clusters
  };
}

export async function dispatchFixLedgerAction(fl = {}, { root = defaultRoot, callRoot = root, workspace = 'mcp', sessionKey = 'default' } = {}) {
  const flAction = fl.action || (fl.solution ? 'record' : fl.query ? 'search' : 'stats');
  if (flAction === 'record') {
    return recordFix({
      root,
      errorSignature: fl.errorSignature || fl.query || '',
      rootCause: fl.rootCause || '',
      solution: fl.solution || '',
      applicability: fl.applicability || '',
      tags: fl.tags || [],
      workspace,
      state: fl.state || 'approved',
      taskSuccess: fl.taskSuccess !== false,
      provenance: fl.harness ? { harness: fl.harness, sessionId: fl.sessionId || sessionKey } : null
    });
  }
  if (flAction === 'review' || flAction === 'supersede') {
    return reviewFixEntry({
      root,
      id: fl.id,
      decision: flAction === 'supersede' ? 'supersede' : (fl.decision || 'approve'),
      replacementId: fl.replacementId || '',
      solution: fl.solution || '',
      applicability: fl.applicability || '',
      reason: fl.reason || '',
      tags: Array.isArray(fl.tags) ? fl.tags : null
    });
  }
  if (flAction === 'candidates') {
    const all = [...loadJsonlEntries(root).values()];
    const stateFilter = fl.state || 'candidate';
    const items = all.filter((e) => (e.state || 'approved') === stateFilter).slice(-(fl.limit || 20));
    return { ok: true, action: 'candidates', state: stateFilter, count: items.length, candidates: items };
  }
  if (flAction === 'handoff_brief') {
    const { writePrivateHandoffBrief } = await import('./memory-provenance.mjs');
    return writePrivateHandoffBrief(callRoot, {
      sourceHarness: fl.harness || 'computer_mcp',
      sessionId: fl.sessionId || sessionKey,
      workspace,
      latestRequest: fl.query || '',
      lastMessage: fl.solution || fl.reason || ''
    });
  }
  if (flAction === 'link_commit') {
    const { linkCommitSessionNote } = await import('./memory-provenance.mjs');
    return linkCommitSessionNote(callRoot, {
      commitSha: fl.commitSha || 'HEAD',
      harness: fl.harness || 'computer_mcp',
      sessionId: fl.sessionId || sessionKey,
      attestationId: fl.attestationId || ''
    });
  }
  if (flAction === 'sync') return syncFixLedgerWithPeer({ root });
  if (flAction === 'cluster') return clusterFixLedgerInstincts({ root, minConfidence: fl.minConfidence, minClusterSize: fl.minClusterSize });
  if (flAction === 'stats') {
    const map = loadJsonlEntries(root);
    const byState = { approved: 0, candidate: 0, superseded: 0, rejected: 0 };
    for (const e of map.values()) byState[e.state || 'approved'] = (byState[e.state || 'approved'] || 0) + 1;
    const base = await getFixLedgerStats({ root });
    return { ...base, byState };
  }
  return { ok: true, action: 'search', results: await searchFixLedger(fl.query || fl.errorSignature || '', { root, limit: fl.limit || 5 }) };
}
