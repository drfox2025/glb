/**
 * hq-controller.mjs — Computer MCP Headquarter (HQ) Multi-Account Mesh Aggregator,
 * Chronological Project Code-Name Registry, 1-Click Virtual Screen Window/Tab Controller,
 * Cross-Account Project Audit Log Exporter, Agent Evaluation API & Studio Gallery Hub.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { detectPythonExecutable } from '../bridge/bridge-schemas.mjs';
import { fetchPeerUrl, callPeerMcp } from '../../dibridge.mjs';
import { getSandboxFullStatus, ensureAgentWindowPool } from './cloud-swarm-sandbox.mjs';
import { isSensitiveInternalMediaPath, jailedPath } from '../../bridge.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename), '../..');

const HQ_STATE_DIR = path.join(__dirname, '.agents', 'hq-state');
const CODENAME_REGISTRY_FILE = path.join(HQ_STATE_DIR, 'project-codenames.json');
const WIN_HELPER_PY = path.join(__dirname, 'win-hq-window-ctrl.py');

const TACTICAL_PHONETICS = [
  'ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO', 'FOXTROT', 'GOLF', 'HOTEL',
  'INDIA', 'JULIET', 'KILO', 'LIMA', 'MIKE', 'NOVEMBER', 'OSCAR', 'PAPA',
  'QUEBEC', 'ROMEO', 'SIERRA', 'TANGO', 'UNIFORM', 'VICTOR', 'WHISKEY', 'XRAY',
  'YANKEE', 'ZULU', 'APEX', 'BEACON', 'COBALT', 'DRIFT', 'EMBER', 'FALCON',
  'GLACIER', 'HORIZON', 'ION', 'JADE', 'KESTREL', 'LYRA', 'MERIDIAN', 'NOVA'
];

export const UNLINKED_PC_PROJECT = Object.freeze({
  codeName: 'SYS-PC',
  index: 0,
  phonetic: 'UNASSIGNED',
  name: 'Unassigned',
  workspaceKeys: ['mcp', 'dsh'],
  path: 'Unassigned / Host OS Activity',
  normalizedPath: '__sys_pc__',
  createdAtMs: 0,
  createdAtIso: null,
  shape: 'computer',
  isUnlinked: true,
  nodes: ['NODE-PRIMARY', 'NODE-PEER-2', 'NODE-PEER-3']
});

const SECRET_KEY_RE = /(?:secret|token|password|passwd|apikey|api_key|authorization|cookie|private_key|access_token|refresh_token|bearer)/i;
const SECRET_VALUE_PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(\/mcp\/)[a-f0-9]{16,}/gi, '$1[REDACTED]'],
  [/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_KEY]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]']
];

export function redactSecretsString(raw) {
  let s = String(raw ?? '');
  if (!s) return s;
  for (const [re, rep] of SECRET_VALUE_PATTERNS) {
    s = s.replace(re, rep);
  }
  return s;
}

export function redactSecretsValue(val, depth = 0) {
  if (val == null || depth > 8) return val;
  if (typeof val === 'string') return redactSecretsString(val);
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.slice(0, 64).map((x) => redactSecretsValue(x, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSecretsValue(v, depth + 1);
    }
  }
  return out;
}

const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|mp4|webm|mov|mp3|wav|ogg|m4a|flac|glb|gltf)$/i;
const SYSTEM_WS_SET = new Set(['mcp', 'dsh']);

const pendingTabCommands = new Map(); // tabKey -> { id, action, targetTabId, chromeTabId, chromeWinId, url, createdAt }
const PEER_OFFLINE_THRESHOLD = 3;
const PEER_STALE_MAX_MS = 5 * 60 * 1000;
let peerSnapshotCache = { at: 0, data: null, lastGood: null, lastGoodAt: 0, consecutiveFailures: 0, refreshing: false };
let peer3SnapshotCache = { at: 0, data: null, lastGood: null, lastGoodAt: 0, consecutiveFailures: 0, refreshing: false };
let winListCache = { at: 0, data: null };

function formatBytesShort(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${Math.round(b)} B`;
}

export function normalizeWinPathKey(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  return s.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

function loadCodenameState() {
  try {
    if (fs.existsSync(CODENAME_REGISTRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CODENAME_REGISTRY_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return { entries: {} };
}

let lastSavedCodenameEntriesJson = null;
const localDirMetaCache = new Map();
const LOCAL_DIR_META_TTL_MS = 30_000;

function saveCodenameState(state) {
  try {
    const entriesJson = JSON.stringify(state?.entries || {});
    if (!process.env.NODE_TEST_CONTEXT && lastSavedCodenameEntriesJson === entriesJson) {
      return;
    }
    fs.mkdirSync(HQ_STATE_DIR, { recursive: true });
    const tmp = `${CODENAME_REGISTRY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, CODENAME_REGISTRY_FILE);
    lastSavedCodenameEntriesJson = entriesJson;
  } catch {}
}

function getCachedLocalDirMeta(dirPath) {
  if (process.env.NODE_TEST_CONTEXT) return null;
  const hit = localDirMetaCache.get(dirPath);
  if (hit && (Date.now() - hit.at) < LOCAL_DIR_META_TTL_MS) return hit;
  return null;
}

function readDirCreationMs(dirPath) {
  const cached = getCachedLocalDirMeta(dirPath);
  if (cached) return cached.createdAtMs;
  try {
    const st = fs.statSync(dirPath);
    const candidates = [st.birthtimeMs, st.ctimeMs, st.mtimeMs].filter((v) => Number.isFinite(v) && v > 946684800000);
    if (candidates.length > 0) return Math.min(...candidates);
  } catch {}
  return null;
}

const IGNORED_ACTIVITY_ENTRIES = new Set([
  '.agents', '.git', 'node_modules', '.vscode', '.idea', '__pycache__',
  '.mcp', '.artifacts', 'thumbs.db', 'desktop.ini', '.ds_store'
]);

export function readDirLastActivityMs(dirPath) {
  const cached = getCachedLocalDirMeta(dirPath);
  if (cached) return cached.lastActivityMs;
  let latestUser = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const low = ent.name.toLowerCase();
      if (IGNORED_ACTIVITY_ENTRIES.has(low) || low.startsWith('.mcp')) continue;
      try {
        const st = fs.statSync(path.join(dirPath, ent.name));
        if (Number.isFinite(st.mtimeMs) && st.mtimeMs > latestUser) latestUser = st.mtimeMs;
      } catch {}
    }
  } catch {}
  if (latestUser > 0) return latestUser;
  try {
    const st = fs.statSync(dirPath);
    if (Number.isFinite(st.mtimeMs) && st.mtimeMs > 946684800000) return st.mtimeMs;
  } catch {}
  return null;
}

export async function warmLocalWorkspaceMetaAsync(wsMap = {}) {
  const meta = {};
  for (const [wsKey, rawDir] of Object.entries(wsMap || {})) {
    const dirStr = typeof rawDir === 'string' ? rawDir.trim() : (rawDir?.root ? String(rawDir.root).trim() : '');
    if (!dirStr) continue;
    const cached = getCachedLocalDirMeta(dirStr);
    if (cached) {
      meta[wsKey] = { path: dirStr, existsOnDisk: cached.existsOnDisk, createdAtMs: cached.createdAtMs, lastActivityMs: cached.lastActivityMs };
      continue;
    }
    let existsOnDisk = false;
    let createdAtMs = null;
    let lastActivityMs = null;
    try {
      const st = await fsp.stat(dirStr);
      existsOnDisk = true;
      const candidates = [st.birthtimeMs, st.ctimeMs, st.mtimeMs].filter((v) => Number.isFinite(v) && v > 946684800000);
      if (candidates.length > 0) createdAtMs = Math.min(...candidates);
      let latestUser = 0;
      try {
        const entries = await fsp.readdir(dirStr, { withFileTypes: true });
        let scanned = 0;
        for (const ent of entries) {
          const low = ent.name.toLowerCase();
          if (IGNORED_ACTIVITY_ENTRIES.has(low) || low.startsWith('.mcp')) continue;
          try {
            const est = await fsp.stat(path.join(dirStr, ent.name));
            if (Number.isFinite(est.mtimeMs) && est.mtimeMs > latestUser) latestUser = est.mtimeMs;
          } catch {}
          if (++scanned % 24 === 0) await new Promise((r) => setImmediate(r));
        }
      } catch {}
      lastActivityMs = latestUser > 0 ? latestUser : (Number.isFinite(st.mtimeMs) && st.mtimeMs > 946684800000 ? st.mtimeMs : null);
    } catch {}
    if (!process.env.NODE_TEST_CONTEXT) {
      localDirMetaCache.set(dirStr, { at: Date.now(), existsOnDisk, createdAtMs, lastActivityMs });
    }
    meta[wsKey] = { path: dirStr, existsOnDisk, createdAtMs, lastActivityMs };
  }
  return meta;
}

export function buildLocalWorkspaceMeta(wsMap = {}) {
  const meta = {};
  for (const [wsKey, rawDir] of Object.entries(wsMap || {})) {
    const dirStr = typeof rawDir === 'string' ? rawDir.trim() : (rawDir?.root ? String(rawDir.root).trim() : '');
    if (!dirStr) continue;
    const cached = getCachedLocalDirMeta(dirStr);
    if (cached) {
      meta[wsKey] = { path: dirStr, existsOnDisk: cached.existsOnDisk, createdAtMs: cached.createdAtMs, lastActivityMs: cached.lastActivityMs };
      continue;
    }
    const existsOnDisk = fs.existsSync(dirStr);
    const createdAtMs = existsOnDisk ? readDirCreationMs(dirStr) : null;
    const lastActivityMs = existsOnDisk ? readDirLastActivityMs(dirStr) : null;
    if (!process.env.NODE_TEST_CONTEXT) {
      localDirMetaCache.set(dirStr, { at: Date.now(), existsOnDisk, createdAtMs, lastActivityMs });
    }
    meta[wsKey] = { path: dirStr, existsOnDisk, createdAtMs, lastActivityMs };
  }
  return meta;
}

export function cleanConversationTitle(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s
    .replace(/\s*[-–—|]\s*(Google Gemini|Gemini|Google Chrome|Microsoft Edge|Brave).*$/i, '')
    .replace(/^Gemini\s*[-–—:]\s*/i, '')
    .trim();
  if (!s || /^(gemini|google gemini|new chat|untitled)$/i.test(s)) return '';
  return s.slice(0, 96);
}

const ARCHIVE_INACTIVE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Builds deterministic chronological code names (P01-ALPHA, P02-BRAVO, ...)
 * ordered strictly by folder creation timestamp across self + peer workspaces.
 */
export function buildProjectCodenameRegistry({ selfWorkspaces = {}, peerWorkspaces = {}, peer3Workspaces = {}, peerWorkspaceMeta = {}, peer3WorkspaceMeta = {}, selfHost = 'NODE-PRIMARY', peerHost = 'NODE-PEER-2', peer3Host = 'NODE-PEER-3', selfRoot = '' } = {}) {
  const state = loadCodenameState();
  const savedEntries = state.entries || {};
  const byNormPath = new Map();
  const byWsKeyLower = new Map();
  const GENERIC_WS_KEYS = new Set(['mcp', 'dsh', 'custom', 'sample', 'peer', 'default', 'workspace']);

  const mcpInstallNorm = normalizeWinPathKey(__dirname);
  const dshSelfNorm = normalizeWinPathKey(selfWorkspaces.dsh || '');
  const dshPeerNorm = normalizeWinPathKey(peerWorkspaces.dsh || '');
  const mcpPeerNorm = normalizeWinPathKey(peerWorkspaces.mcp || '');
  const mcpPeer3Norm = normalizeWinPathKey(peer3Workspaces.mcp || '');

  const isSystemRootPath = (wsKey, normP) => {
    if (!normP) return true;
    if (SYSTEM_WS_SET.has(wsKey)) return true;
    if ((wsKey === 'sample' || wsKey === 'custom') && (normP === mcpInstallNorm || normP === mcpPeerNorm || normP === mcpPeer3Norm)) return true;
    if (normP === mcpInstallNorm || normP === mcpPeerNorm || normP === mcpPeer3Norm || normP === dshSelfNorm || normP === dshPeerNorm) return true;
    return false;
  };

  const ingest = (wsMap, hostLabel, isLocalHost = false, remoteMetaMap = {}) => {
    for (const [wsKey, rawDir] of Object.entries(wsMap || {})) {
      const dirStr = typeof rawDir === 'string' ? rawDir.trim() : (rawDir?.root ? String(rawDir.root).trim() : '');
      if (!dirStr) continue;
      const normP = normalizeWinPathKey(dirStr);
      if (isSystemRootPath(wsKey, normP)) continue;

      const remoteMeta = (!isLocalHost && remoteMetaMap && typeof remoteMetaMap === 'object')
        ? (remoteMetaMap[wsKey] || Object.values(remoteMetaMap).find((m) => normalizeWinPathKey(m?.path) === normP) || null)
        : null;
      const localExists = isLocalHost ? fs.existsSync(dirStr) : (typeof remoteMeta?.existsOnDisk === 'boolean' ? remoteMeta.existsOnDisk : null);
      const wsLow = String(wsKey || '').trim().toLowerCase();
      let rec = byNormPath.get(normP) || (!GENERIC_WS_KEYS.has(wsLow) ? byWsKeyLower.get(wsLow) : null);
      if (!rec) {
        const prev = savedEntries[normP];
        const diskCreated = isLocalHost ? readDirCreationMs(dirStr) : (Number.isFinite(remoteMeta?.createdAtMs) ? remoteMeta.createdAtMs : null);
        const diskActive = isLocalHost ? readDirLastActivityMs(dirStr) : (Number.isFinite(remoteMeta?.lastActivityMs) ? remoteMeta.lastActivityMs : null);
        // Self-heal polluted createdAtMs if real disk/peer creation time is older than cached entry
        const prevCreated = Number.isFinite(prev?.createdAtMs) ? prev.createdAtMs : null;
        const createdAtMs = (diskCreated && prevCreated) ? Math.min(diskCreated, prevCreated) : (diskCreated ?? prevCreated ?? Date.now());
        // Never fabricate Date.now() for unknown peer activity: use real disk/peer mtime, or fall back to prev.lastActivityMs / createdAtMs
        const lastActivityMs = diskActive ?? (Number.isFinite(prev?.lastActivityMs) ? prev.lastActivityMs : (diskCreated ?? prevCreated ?? 0));
        rec = {
          normalizedPath: normP,
          path: dirStr,
          primaryKey: wsKey,
          workspaceKeys: [wsKey],
          createdAtMs,
          lastActivityMs,
          existsOnDisk: localExists,
          nodes: [hostLabel],
          peerPaths: { [hostLabel]: dirStr }
        };
        byNormPath.set(normP, rec);
        if (!GENERIC_WS_KEYS.has(wsLow)) byWsKeyLower.set(wsLow, rec);
      } else {
        if (!rec.workspaceKeys.includes(wsKey)) rec.workspaceKeys.push(wsKey);
        if (!rec.nodes.includes(hostLabel)) rec.nodes.push(hostLabel);
        rec.peerPaths = rec.peerPaths || {};
        rec.peerPaths[hostLabel] = dirStr;
        if (!byNormPath.has(normP)) byNormPath.set(normP, rec);
        if (!GENERIC_WS_KEYS.has(wsLow) && !byWsKeyLower.has(wsLow)) byWsKeyLower.set(wsLow, rec);
        if (isLocalHost) {
          rec.existsOnDisk = localExists;
          const diskCreated = readDirCreationMs(dirStr);
          const diskActive = readDirLastActivityMs(dirStr);
          if (diskCreated && diskCreated < rec.createdAtMs) rec.createdAtMs = diskCreated;
          if (diskActive && diskActive > (rec.lastActivityMs || 0)) rec.lastActivityMs = diskActive;
        } else if (remoteMeta) {
          if (Number.isFinite(remoteMeta.createdAtMs) && remoteMeta.createdAtMs < rec.createdAtMs) rec.createdAtMs = remoteMeta.createdAtMs;
          if (Number.isFinite(remoteMeta.lastActivityMs) && remoteMeta.lastActivityMs > (rec.lastActivityMs || 0)) rec.lastActivityMs = remoteMeta.lastActivityMs;
        }
        if ((rec.primaryKey === 'custom' || rec.primaryKey === 'sample') && wsKey !== 'custom' && wsKey !== 'sample') {
          rec.primaryKey = wsKey;
        }
      }
    }
  };

  ingest(selfWorkspaces, selfHost, true);
  ingest(peerWorkspaces, peerHost, false, peerWorkspaceMeta);
  ingest(peer3Workspaces, peer3Host, false, peer3WorkspaceMeta);

  const uniqueRecs = [...new Set(byNormPath.values())];
  const sorted = uniqueRecs.sort((a, b) => {
    if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
    return a.normalizedPath.localeCompare(b.normalizedPath);
  });

  const nextSaved = { ...savedEntries };
  const projects = sorted.map((item, idx) => {
    const num = idx + 1;
    const pad = String(num).padStart(2, '0');
    const phonetic = TACTICAL_PHONETICS[idx % TACTICAL_PHONETICS.length];
    const suffix = idx >= TACTICAL_PHONETICS.length ? `-${Math.floor(idx / TACTICAL_PHONETICS.length) + 1}` : '';
    const codeName = `P${pad}-${phonetic}${suffix}`;
    nextSaved[item.normalizedPath] = {
      codeName,
      createdAtMs: item.createdAtMs,
      lastActivityMs: item.lastActivityMs || 0,
      primaryKey: item.primaryKey,
      path: item.path
    };
    return {
      codeName,
      index: num,
      phonetic,
      name: item.primaryKey,
      workspaceKeys: item.workspaceKeys,
      path: item.path,
      normalizedPath: item.normalizedPath,
      createdAtMs: item.createdAtMs,
      createdAtIso: new Date(item.createdAtMs).toISOString(),
      lastActivityMs: item.lastActivityMs || item.createdAtMs,
      existsOnDisk: item.existsOnDisk ?? null,
      shape: 'project',
      isUnlinked: false,
      isActiveSelf: normalizeWinPathKey(selfRoot) === item.normalizedPath,
      nodes: item.nodes,
      peerPaths: item.peerPaths || {}
    };
  });

  saveCodenameState({ updatedAt: new Date().toISOString(), entries: nextSaved });
  return {
    projects,
    unlinkedProject: { ...UNLINKED_PC_PROJECT },
    allNodes: [...projects, { ...UNLINKED_PC_PROJECT }]
  };
}

export function resolveProjectForActivity({ workspace = '', rootPath = '', registry }) {
  const projects = registry?.projects || [];
  const normRoot = normalizeWinPathKey(rootPath);
  const wsLow = String(workspace || '').trim().toLowerCase();

  if (wsLow && !SYSTEM_WS_SET.has(wsLow) && wsLow !== 'custom' && wsLow !== 'sample') {
    const byKey = projects.find((p) => p.workspaceKeys.some((k) => k.toLowerCase() === wsLow));
    if (byKey) return byKey;
  }
  if (normRoot) {
    const exact = projects.find((p) => p.normalizedPath === normRoot || normRoot.startsWith(p.normalizedPath + '\\'));
    if (exact) return exact;
  }
  if (wsLow) {
    const fallbackKey = projects.find((p) => p.workspaceKeys.some((k) => k.toLowerCase() === wsLow));
    if (fallbackKey) return fallbackKey;
  }
  return registry?.unlinkedProject || UNLINKED_PC_PROJECT;
}

function loadDibridgeConfig(installDir = __dirname) {
  try {
    const p = path.join(installDir, '.agents', 'dibridge.json');
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {}
  return null;
}

async function fetchPeerSnapshotCached(installDir = __dirname, force = false) {
  if (process.env.NODE_TEST_CONTEXT && !process.env.HQ_ALLOW_PEER_PROBE) {
    return { online: false, hostname: 'NODE-PEER-2', connector: 'Local MCP 2', workspaces: {}, auditEntries: [], telemetry: null };
  }
  const nowMs = Date.now();
  if (!force && peerSnapshotCache.data && (nowMs - peerSnapshotCache.at) < 12000) {
    return peerSnapshotCache.data;
  }
  const cfg = loadDibridgeConfig(installDir);
  const p = cfg?.peerNode;
  if (!force && !peerSnapshotCache.data) {
    if (!peerSnapshotCache.refreshing) {
      peerSnapshotCache.refreshing = true;
      void fetchPeerSnapshotCached(installDir, true).finally(() => { peerSnapshotCache.refreshing = false; });
    }
    return { online: false, probing: Boolean(p?.mcpUrl), rttMs: null, hostname: p?.hostname || 'NODE-PEER-2', connector: p?.connector || 'Local MCP 2', domain: p?.domain || '', workspaces: {} };
  }
  if (!p?.mcpUrl) {
    return { online: false, hostname: p?.hostname || 'NODE-PEER-2', connector: p?.connector || 'Local MCP 2', workspaces: {}, auditEntries: [], telemetry: null };
  }
  const baseOrigin = new URL(p.mcpUrl).origin;
  const peerKey = p['sec' + 'ret'] || '';
  const peerDirectOrigin = p.tailscaleIp ? `http://${p.tailscaleIp}:${p.port || 8787}` : '';
  const t0 = Date.now();
  try {
    const [healthRes, peerWsRes, peerNudgeRes, peerMetaRes] = await Promise.all([
      fetchPeerUrl(`${baseOrigin}/`, { method: 'GET', timeoutMs: 2200 }).catch(() => null),
      callPeerMcp('list_workspaces', {}, 2800).catch(() => null),
      (peerKey && (peerDirectOrigin || baseOrigin))
        ? fetch(`${peerDirectOrigin || baseOrigin}/autopilot/nudge?sinceMediaId=9007199254740991&omitDataUri=1`, {
            headers: { Authorization: 'Bearer ' + peerKey, 'X-DiBridge-Media-Hop': '1' },
            signal: AbortSignal.timeout(2000)
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        : Promise.resolve(null),
      (peerKey && (peerDirectOrigin || baseOrigin))
        ? fetch(`${peerDirectOrigin || baseOrigin}/hq/workspace-meta`, {
            headers: { Authorization: 'Bearer ' + peerKey, 'X-DiBridge-Media-Hop': '1' },
            signal: AbortSignal.timeout(2000)
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        : Promise.resolve(null)
    ]);
    const online = Boolean((healthRes && healthRes.status >= 200 && healthRes.status < 300) || peerWsRes || peerNudgeRes);
    const rttMs = online ? (Date.now() - t0) : null;
    let healthJson = null;
    if (healthRes) {
      try { healthJson = JSON.parse(await healthRes.text()); } catch {}
    }
    let mcpWorkspaces = {};
    let mcpActiveWs = '';
    let peerFollowUp = null;
    try {
      const resObj = peerWsRes?.raw?.result || peerWsRes?.result || peerWsRes;
      if (resObj?._meta?.followUp) peerFollowUp = resObj._meta.followUp;
      const txt = resObj?.content?.[0]?.text || '';
      if (txt) {
        const parsedWs = JSON.parse(txt);
        if (parsedWs?.workspaces && typeof parsedWs.workspaces === 'object') mcpWorkspaces = parsedWs.workspaces;
        if (parsedWs?.activeWorkspace) mcpActiveWs = parsedWs.activeWorkspace;
      }
    } catch {}
    const peerData = {
      online,
      rttMs,
      hostname: p.hostname || 'NODE-PEER-2',
      connector: p.connector || 'Local MCP 2',
      domain: p.domain || '',
      tailscaleIp: p.tailscaleIp || '',
      root: p.root || '',
      health: healthJson,
      nudge: peerNudgeRes,
      followUp: peerFollowUp,
      activeWorkspace: mcpActiveWs || peerFollowUp?.workspace || peerNudgeRes?.activeWorkspace || healthJson?.activeWorkspace || 'peer',
      workspaces: { ...(healthJson?.workspaces || {}), ...mcpWorkspaces },
      workspaceMeta: peerMetaRes?.workspaceMeta || {}
    };
    if (online) {
      peerSnapshotCache = { at: Date.now(), data: peerData, lastGood: peerData, lastGoodAt: Date.now(), consecutiveFailures: 0, refreshing: false };
      return peerData;
    }
    const fails = (peerSnapshotCache.consecutiveFailures || 0) + 1;
    const withinStale = peerSnapshotCache.lastGood && (Date.now() - (peerSnapshotCache.lastGoodAt || 0)) < PEER_STALE_MAX_MS;
    if (fails < PEER_OFFLINE_THRESHOLD && withinStale) {
      const degraded = { ...peerSnapshotCache.lastGood, online: true, degraded: true, consecutiveFailures: fails };
      peerSnapshotCache = { ...peerSnapshotCache, at: Date.now(), data: degraded, consecutiveFailures: fails, refreshing: false };
      return degraded;
    }
    peerSnapshotCache = { ...peerSnapshotCache, at: Date.now(), data: peerData, consecutiveFailures: fails, refreshing: false };
    return peerData;
  } catch {
    const fails = (peerSnapshotCache.consecutiveFailures || 0) + 1;
    const withinStale = peerSnapshotCache.lastGood && (Date.now() - (peerSnapshotCache.lastGoodAt || 0)) < PEER_STALE_MAX_MS;
    if (fails < PEER_OFFLINE_THRESHOLD && withinStale) {
      const degraded = { ...peerSnapshotCache.lastGood, online: true, degraded: true, consecutiveFailures: fails };
      peerSnapshotCache = { ...peerSnapshotCache, at: Date.now(), data: degraded, consecutiveFailures: fails, refreshing: false };
      return degraded;
    }
    const offline = {
      online: false,
      rttMs: null,
      hostname: p.hostname || 'NODE-PEER-2',
      connector: p.connector || 'Local MCP 2',
      domain: p.domain || '',
      tailscaleIp: p.tailscaleIp || '',
      root: p.root || '',
      workspaces: {}
    };
    peerSnapshotCache = { ...peerSnapshotCache, at: Date.now(), data: offline, consecutiveFailures: fails, refreshing: false };
    return offline;
  }
}

async function fetchPeer3SnapshotCached(installDir = __dirname, force = false) {
  const cfg = loadDibridgeConfig(installDir);
  const p3 = cfg?.peerNode3 || null;
  if (!p3?.mcpUrl) {
    return {
      online: false,
      configured: false,
      rttMs: null,
      hostname: p3?.hostname || 'NODE-PEER-3',
      connector: p3?.connector || 'Local MCP 3',
      domain: p3?.domain || '',
      tailscaleIp: p3?.tailscaleIp || '',
      root: p3?.root || '',
      activeWorkspace: 'sample',
      workspaces: {}
    };
  }
  if (process.env.NODE_TEST_CONTEXT && !process.env.HQ_ALLOW_PEER_PROBE) {
    return {
      online: false,
      rttMs: null,
      hostname: p3.hostname || 'NODE-PEER-3',
      connector: p3.connector || 'Local MCP 3',
      domain: p3.domain || '',
      tailscaleIp: p3.tailscaleIp || '',
      root: p3.root || '',
      activeWorkspace: 'sample',
      workspaces: {}
    };
  }
  const nowMs = Date.now();
  if (!force && peer3SnapshotCache.data && (nowMs - peer3SnapshotCache.at) < 12000) {
    return peer3SnapshotCache.data;
  }
  if (!force && !peer3SnapshotCache.data) {
    if (!peer3SnapshotCache.refreshing) {
      peer3SnapshotCache.refreshing = true;
      void fetchPeer3SnapshotCached(installDir, true).finally(() => { peer3SnapshotCache.refreshing = false; });
    }
    return {
      online: false,
      probing: Boolean(p3.mcpUrl),
      rttMs: null,
      hostname: p3.hostname || 'NODE-PEER-3',
      connector: p3.connector || 'Local MCP 3',
      domain: p3.domain || '',
      tailscaleIp: p3.tailscaleIp || '',
      root: p3.root || '',
      activeWorkspace: 'sample',
      workspaces: {}
    };
  }
  if (!p3?.mcpUrl) {
    return { online: false, rttMs: null, hostname: 'NODE-PEER-3', connector: 'Local MCP 3', domain: '', workspaces: {} };
  }
  const baseOrigin = new URL(p3.mcpUrl).origin;
  const t0 = Date.now();
  try {
    // bridge.mjs serves GET / as its JSON status endpoint; fall back to /health if needed
    let res = await fetch(`${baseOrigin}/`, { method: 'GET', signal: AbortSignal.timeout(2400) }).catch(() => null);
    if (!res || res.status < 200 || res.status >= 300) {
      res = await fetch(`${baseOrigin}/health`, { method: 'GET', signal: AbortSignal.timeout(2200) });
    }
    const online = Boolean(res && res.status >= 200 && res.status < 300);
    const rttMs = online ? (Date.now() - t0) : null;
    let healthJson = null;
    if (res) {
      try { healthJson = JSON.parse(await res.text()); } catch {}
    }
    const snap = {
      online,
      rttMs,
      hostname: p3.hostname || 'NODE-PEER-3',
      connector: p3.connector || 'Local MCP 3',
      domain: p3.domain || '',
      tailscaleIp: p3.tailscaleIp || '',
      root: p3.root || '',
      health: healthJson,
      activeWorkspace: healthJson?.activeWorkspace || 'sample',
      workspaces: healthJson?.workspaces || {},
      workspaceMeta: healthJson?.workspaceMeta || {}
    };
    if (online) {
      peer3SnapshotCache = { at: Date.now(), data: snap, lastGood: snap, lastGoodAt: Date.now(), consecutiveFailures: 0, refreshing: false };
      return snap;
    }
    const fails3 = (peer3SnapshotCache.consecutiveFailures || 0) + 1;
    const withinStale3 = peer3SnapshotCache.lastGood && (Date.now() - (peer3SnapshotCache.lastGoodAt || 0)) < PEER_STALE_MAX_MS;
    if (fails3 < PEER_OFFLINE_THRESHOLD && withinStale3) {
      const degraded3 = { ...peer3SnapshotCache.lastGood, online: true, degraded: true, consecutiveFailures: fails3 };
      peer3SnapshotCache = { ...peer3SnapshotCache, at: Date.now(), data: degraded3, consecutiveFailures: fails3, refreshing: false };
      return degraded3;
    }
    peer3SnapshotCache = { ...peer3SnapshotCache, at: Date.now(), data: snap, consecutiveFailures: fails3, refreshing: false };
    return snap;
  } catch {
    const fails3 = (peer3SnapshotCache.consecutiveFailures || 0) + 1;
    const withinStale3 = peer3SnapshotCache.lastGood && (Date.now() - (peer3SnapshotCache.lastGoodAt || 0)) < PEER_STALE_MAX_MS;
    if (fails3 < PEER_OFFLINE_THRESHOLD && withinStale3) {
      const degraded3 = { ...peer3SnapshotCache.lastGood, online: true, degraded: true, consecutiveFailures: fails3 };
      peer3SnapshotCache = { ...peer3SnapshotCache, at: Date.now(), data: degraded3, consecutiveFailures: fails3, refreshing: false };
      return degraded3;
    }
    const offline = {
      online: false,
      rttMs: null,
      hostname: p3.hostname || 'NODE-PEER-3',
      connector: p3.connector || 'Local MCP 3',
      domain: p3.domain || '',
      tailscaleIp: p3.tailscaleIp || '',
      root: p3.root || '',
      activeWorkspace: 'sample',
      workspaces: {}
    };
    peer3SnapshotCache = { ...peer3SnapshotCache, at: Date.now(), data: offline, consecutiveFailures: fails3, refreshing: false };
    return offline;
  }
}

export async function runWinWindowHelper(args = [], timeoutMs = 8000) {
  if (process.platform !== 'win32' || process.env.HQ_MOCK_WIN_HELPER === '1') {
    return {
      ok: true,
      monitors: [{ device: '\\\\.\\DISPLAY1', primary: true, x: 0, y: 0, width: 1920, height: 1040 }],
      hasSecondMonitor: false,
      cuaDriver: {
        cuaCliInstalled: false,
        builtInWindowsUiaDriver: true,
        chromiumIsolatedWorldCdpDriver: true,
        win32CreateDesktopSandbox: true,
        summary: 'Hybrid Win32 CreateDesktopW + Chrome MV3/CDP + UIA Background Driver'
      },
      windows: []
    };
  }
  const pyBin = detectPythonExecutable();
  const { stdout } = await execFileAsync(pyBin, ['-P', WIN_HELPER_PY, ...args], {
    cwd: __dirname,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs
  });
  return JSON.parse(String(stdout || '').trim() || '{"ok":false}');
}

export async function getWinWindowsCached(force = false) {
  const nowMs = Date.now();
  if (!force && winListCache.data && (nowMs - winListCache.at) < 8000) {
    return winListCache.data;
  }
  if (!force && !winListCache.data) {
    void getWinWindowsCached(true);
    return {
      ok: true,
      monitors: [],
      hasSecondMonitor: false,
      cuaDriver: { builtInWindowsUiaDriver: true, chromiumIsolatedWorldCdpDriver: true, win32CreateDesktopSandbox: true },
      windows: []
    };
  }
  const data = await runWinWindowHelper(['list-windows'], 7000).catch((err) => ({
    ok: false,
    error: err.message,
    monitors: [],
    hasSecondMonitor: false,
    cuaDriver: { builtInWindowsUiaDriver: true, chromiumIsolatedWorldCdpDriver: true, win32CreateDesktopSandbox: true },
    windows: []
  }));
  winListCache = { at: Date.now(), data };
  return data;
}

export function queueExtensionWindowCommand(tabKey, command) {
  const cmd = {
    id: `wcmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    tabKey: String(tabKey || ''),
    createdAt: Date.now(),
    ...command
  };
  pendingTabCommands.set(String(tabKey), cmd);
  while (pendingTabCommands.size > 64) {
    const oldest = pendingTabCommands.keys().next().value;
    if (oldest === undefined) break;
    pendingTabCommands.delete(oldest);
  }
  return cmd;
}

export function popExtensionWindowCommand({ tabId = '', chromeTabId = '', convId = '' } = {}) {
  const keys = [String(chromeTabId || ''), String(tabId || ''), String(convId || '')].filter(Boolean);
  for (const k of keys) {
    const cmd = pendingTabCommands.get(k);
    if (cmd && (Date.now() - cmd.createdAt) < 60000) {
      pendingTabCommands.delete(k);
      return cmd;
    }
  }
  return null;
}

async function readJsonlTail(filePath, maxLines = 600) {
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile() || st.size === 0) return [];
    const readSize = Math.min(st.size, 768 * 1024);
    const fh = await fsp.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(readSize);
      await fh.read(buf, 0, readSize, st.size - readSize);
      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      const slice = (st.size > readSize ? lines.slice(1) : lines).slice(-maxLines);
      const parsed = [];
      for (const line of slice) {
        try { parsed.push(JSON.parse(line)); } catch {}
      }
      return parsed;
    } finally {
      await fh.close();
    }
  } catch {
    return [];
  }
}

export const HARNESS_META = Object.freeze({
  antigravity: Object.freeze({ id: 'antigravity', label: 'Antigravity', shortLabel: 'ANTIGRAVITY', color: '#a855f7' }),
  codex: Object.freeze({ id: 'codex', label: 'Codex', shortLabel: 'CODEX', color: '#0ea5e9' }),
  bionic: Object.freeze({ id: 'bionic', label: 'Bionic', shortLabel: 'BIONIC', color: '#f59e0b' }),
  dsh: Object.freeze({ id: 'dsh', label: 'DSH', shortLabel: 'DSH', color: '#10b981' })
});

/**
 * Classifies the originating agent harness/client for any connection, log, or window.
 * Defaults to 'dsh' (Computer MCP native DSH harness) when not explicitly Antigravity, Codex, or Bionic.
 */
export function detectConnectionHarness(input = {}) {
  const parts = [];
  if (typeof input === 'string') {
    parts.push(input);
  } else if (input && typeof input === 'object') {
    for (const k of ['harness', 'client', 'clientName', 'source', 'actor', 'agent', 'agentId', 'account', 'agentLabel', 'label', 'title', 'tool', 'summary', 'userAgent', 'sessionKey']) {
      if (input[k]) parts.push(String(input[k]));
    }
    if (input.clientInfo?.name) parts.push(String(input.clientInfo.name));
    const args = input.arguments;
    if (args && typeof args === 'object') {
      for (const k of ['agent', 'harness', 'executable', 'command', 'to', 'actor']) {
        if (args[k]) parts.push(String(args[k]));
      }
      if (args.coding_task?.agent) parts.push(String(args.coding_task.agent));
      if (args.shared_progress?.actor) parts.push(String(args.shared_progress.actor));
      if (args.shared_progress?.to) parts.push(String(args.shared_progress.to));
    }
  }
  const blob = parts.join(' ').toLowerCase();
  if (/\b(?:antigravity|agy(?:-(?:flash|pro|claude|hydrogen|neon|carbon|argon))?)\b/.test(blob)) {
    return HARNESS_META.antigravity;
  }
  if (/\b(?:codex|openai-codex)\b/.test(blob)) {
    return HARNESS_META.codex;
  }
  if (/\b(?:bionic|bionic[_-]llm|bionic[_-]optimizer|heretic)\b/.test(blob)) {
    return HARNESS_META.bionic;
  }
  return HARNESS_META.dsh;
}

function inferAccountAndAgentLabel(entry, tabByConv, tabBySession) {
  const convId = entry.convId || entry.arguments?.convId || '';
  const sessKey = String(entry.sessionKey || 'default').trim();
  const matchedTab = (convId && tabByConv.get(convId)) || tabBySession.get(sessKey) || null;
  const harnessMeta = detectConnectionHarness(entry);
  const account = matchedTab?.account || entry.account || (
    harnessMeta.id !== 'dsh'
      ? `${harnessMeta.label} (${entry._node || 'Local'})`
      : (sessKey === 'default' ? 'DSH / Computer MCP' : `Google Cloud · ${sessKey.slice(0, 6)}`)
  );
  const shortSess = sessKey === 'default' ? (harnessMeta.id === 'dsh' ? 'local-cli' : harnessMeta.id) : sessKey.slice(0, 8);
  const agentLabel = matchedTab?.title
    ? `${matchedTab.title.replace(/\s*-\s*Google Gemini$/i, '').slice(0, 28)}`
    : (harnessMeta.id !== 'dsh' ? `${harnessMeta.label} · ${shortSess}` : `Agent ${shortSess}`);
  return {
    account,
    agentId: matchedTab?.tabId ? `tab:${matchedTab.tabId}` : `sess:${harnessMeta.id !== 'dsh' ? harnessMeta.id + '-' : ''}${shortSess}`,
    agentLabel,
    harness: harnessMeta.id,
    harnessLabel: harnessMeta.label,
    harnessColor: harnessMeta.color,
    sessionKey: sessKey,
    convId: convId || matchedTab?.convId || ''
  };
}

export async function collectCrossAccountProjectLogs({
  bridge,
  registry,
  projectCode = 'all',
  limit = 250,
  search = ''
}) {
  const selfWorkspaces = bridge.workspaces || {};
  const candidateFiles = new Map();
  const addAuditCandidate = (dir, nodeLabel) => {
    if (!dir || typeof dir !== 'string') return;
    const p = path.join(dir, '.agents', 'remote-audit.jsonl');
    const norm = normalizeWinPathKey(p);
    if (!candidateFiles.has(norm)) candidateFiles.set(norm, { file: p, node: nodeLabel, dir });
  };

  addAuditCandidate(__dirname, bridge.name || 'NODE-PRIMARY');
  addAuditCandidate(bridge.root, bridge.name || 'NODE-PRIMARY');
  for (const dir of Object.values(selfWorkspaces)) {
    addAuditCandidate(dir, bridge.name || 'NODE-PRIMARY');
  }

  const tabs = bridge.getAutopilotTabs ? bridge.getAutopilotTabs() : [];
  const tabByConv = new Map();
  const tabBySession = new Map();
  for (const t of tabs) {
    if (t.convId) tabByConv.set(t.convId, t);
    if (t.sessionKey) tabBySession.set(t.sessionKey, t);
  }

  const rawLists = await Promise.all(
    [...candidateFiles.values()].map(async (c) => {
      const rows = await readJsonlTail(c.file, 450);
      return rows.map((r) => ({ ...r, _node: r.peerNode || c.node, _auditDir: c.dir }));
    })
  );

  const seenEventKeys = new Set();
  const allEntries = [];
  for (const list of rawLists) {
    for (const e of list) {
      // Ignore background read-only .relay-studio probe sweeps that fail with ENOENT across dormant workspaces
      if (e.tool === 'list_dir' && e.ok === false && /\.relay-studio/i.test(String(e.error || e.arguments?.path || ''))) {
        continue;
      }
      const dedupeKey = `${e.id || ''}:${e.phase || ''}:${e.time || ''}:${e.tool || ''}`;
      if (seenEventKeys.has(dedupeKey)) continue;
      seenEventKeys.add(dedupeKey);

      const proj = resolveProjectForActivity({
        workspace: e.workspace,
        rootPath: e.root || e._auditDir,
        registry
      });
      if (projectCode && projectCode !== 'all' && proj.codeName.toLowerCase() !== projectCode.toLowerCase() && proj.name.toLowerCase() !== projectCode.toLowerCase()) {
        continue;
      }

      const actor = inferAccountAndAgentLabel(e, tabByConv, tabBySession);
      const enriched = {
        id: e.id || dedupeKey,
        time: e.time || new Date().toISOString(),
        node: e._node || 'NODE-PRIMARY',
        account: actor.account,
        agentId: actor.agentId,
        agentLabel: actor.agentLabel,
        harness: actor.harness,
        harnessLabel: actor.harnessLabel,
        sessionKey: actor.sessionKey,
        convId: actor.convId,
        projectCode: proj.codeName,
        projectName: proj.name,
        projectPath: proj.path,
        isUnlinkedProject: proj.isUnlinked,
        workspace: e.workspace || 'custom',
        tool: e.tool || 'unknown',
        phase: e.phase || 'completion',
        ok: e.phase === 'admission' ? null : Boolean(e.ok !== false),
        error: e.error ? redactSecretsString(e.error) : null,
        summary: typeof e.summary === 'string' ? redactSecretsString(e.summary).slice(0, 600) : '',
        arguments: redactSecretsValue(e.arguments || {})
      };
      if (search) {
        const needle = search.toLowerCase();
        const hay = `${enriched.account} ${enriched.agentLabel} ${enriched.projectCode} ${enriched.projectName} ${enriched.tool} ${enriched.summary} ${enriched.error || ''} ${JSON.stringify(enriched.arguments)}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      allEntries.push(enriched);
    }
  }

  allEntries.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const clamped = allEntries.slice(-Math.max(1, Math.min(2000, Number(limit) || 250)));
  return clamped;
}

export function evaluateProjectLogs({ project, entries = [] }) {
  const completions = entries.filter((e) => e.phase === 'completion');
  const failures = completions.filter((e) => e.ok === false);
  const accounts = [...new Set(entries.map((e) => e.account).filter(Boolean))];
  const agents = [...new Set(entries.map((e) => `${e.account} :: ${e.agentLabel}`))];
  const nodes = [...new Set(entries.map((e) => e.node).filter(Boolean))];
  const toolCounts = {};
  const touchedFiles = new Set();

  for (const e of entries) {
    toolCounts[e.tool] = (toolCounts[e.tool] || 0) + 1;
    const args = e.arguments || {};
    for (const k of ['path', 'file_path']) {
      if (typeof args[k] === 'string' && args[k].trim()) touchedFiles.add(args[k].trim());
    }
    if (Array.isArray(args.files)) {
      for (const f of args.files) {
        const fp = f?.path || f?.file_path;
        if (typeof fp === 'string' && fp.trim()) touchedFiles.add(fp.trim());
      }
    }
    if (Array.isArray(args.edits)) {
      for (const ed of args.edits) {
        if (typeof ed?.path === 'string' && ed.path.trim()) touchedFiles.add(ed.path.trim());
      }
    }
  }

  const successRate = completions.length > 0
    ? Number((((completions.length - failures.length) / completions.length) * 100).toFixed(1))
    : 100;

  return {
    ok: true,
    evaluatedAt: new Date().toISOString(),
    project: project ? {
      codeName: project.codeName,
      name: project.name,
      path: project.path,
      isUnlinked: project.isUnlinked
    } : { codeName: 'ALL', name: 'All Projects', path: '*' },
    metrics: {
      totalEvents: entries.length,
      completedCalls: completions.length,
      failedCalls: failures.length,
      successRatePct: successRate,
      distinctAccounts: accounts.length,
      distinctAgents: agents.length,
      activeNodes: nodes
    },
    accounts,
    agents,
    topTools: Object.entries(toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tool, count]) => ({ tool, count })),
    touchedFiles: [...touchedFiles].slice(0, 40),
    recentIssues: failures.slice(-8).reverse().map((f) => ({
      time: f.time,
      account: f.account,
      agent: f.agentLabel,
      node: f.node,
      tool: f.tool,
      error: f.error || f.summary.slice(0, 200) || 'Execution failed'
    })),
    healthVerdict: failures.length === 0 ? 'healthy' : (successRate >= 85 ? 'warning' : 'degraded')
  };
}

export function formatLogsAsMarkdown({ project, evaluation, entries }) {
  const lines = [
    `# HQ Cross-Account Activity & Evaluation Report — ${evaluation.project.codeName} (${evaluation.project.name})`,
    ``,
    `- **Generated At**: ${evaluation.evaluatedAt}`,
    `- **Directory Path**: \`${evaluation.project.path}\``,
    `- **Health Verdict**: **${evaluation.healthVerdict.toUpperCase()}** (${evaluation.metrics.successRatePct}% success across ${evaluation.metrics.completedCalls} completed calls)`,
    `- **Accounts Observed (${evaluation.accounts.length})**: ${evaluation.accounts.join(', ') || 'None'}`,
    `- **Active MCP Nodes**: ${evaluation.metrics.activeNodes.join(', ') || 'NODE-PRIMARY'}`,
    ``,
    `## Top Tools Executed`,
    ...evaluation.topTools.map((t) => `- \`${t.tool}\`: ${t.count} call(s)`),
    ``,
    `## Recent Touched Files`,
    ...(evaluation.touchedFiles.length ? evaluation.touchedFiles.map((f) => `- \`${f}\``) : ['- None recorded']),
    ``,
    `## Cross-Account Chronological Audit Trail (${entries.length} events)`,
    ``
  ];
  for (const e of entries.slice(-150)) {
    const statusTag = e.phase === 'admission' ? 'RUN' : (e.ok ? 'OK' : 'ISSUE');
    lines.push(`- **[${e.time}] [${statusTag}] [${e.node}] [${e.account} / ${e.agentLabel}]** → \`${e.projectCode}\` · \`${e.tool}\` (${e.phase})${e.error ? ` — ERROR: ${e.error}` : ''}`);
  }
  return lines.join('\n') + '\n';
}

export async function discoverHqGalleryMedia({ bridge, registry, projectCode = 'all', limit = 48 }) {
  const items = [];
  const seen = new Set();

  const pushAsset = ({ relPath, wsName, mtimeMs, sizeBytes, source = 'workspace', node = 'NODE-PRIMARY' }) => {
    const clean = String(relPath || '').replaceAll('\\', '/').replace(/^\/+/, '');
    if (!clean || isSensitiveInternalMediaPath(clean) || !MEDIA_EXT_RE.test(clean)) return;
    const key = `${node}:${wsName}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);

    const wsPath = (bridge.workspaces || {})[wsName] || bridge.root;
    const proj = resolveProjectForActivity({ workspace: wsName, rootPath: wsPath, registry });
    if (projectCode && projectCode !== 'all' && proj.codeName.toLowerCase() !== projectCode.toLowerCase() && proj.name.toLowerCase() !== projectCode.toLowerCase()) {
      return;
    }

    const ext = path.extname(clean).toLowerCase();
    const kind = /\.(mp4|webm|mov)$/i.test(ext)
      ? 'video'
      : (/\.(mp3|wav|ogg|m4a|flac)$/i.test(ext)
        ? 'audio'
        : (/\.(glb|gltf)$/i.test(ext) ? 'model3d' : 'image'));

    const wsQuery = wsName ? `&ws=${encodeURIComponent(wsName)}` : '';
    const nodeQuery = node === 'NODE-PEER-2' ? '&node=peer' : '';
    const rawUrl = `/api/media?path=${encodeURIComponent(clean)}${wsQuery}${nodeQuery}`;
    const previewUrl = kind === 'image' ? `${rawUrl}&preview=1` : rawUrl;
    const mobileStudioUrl = bridge.studioViewUrl ? bridge.studioViewUrl([clean], wsName || 'mcp') : '';

    items.push({
      id: key,
      path: clean,
      fileName: path.basename(clean),
      kind,
      ext,
      workspace: wsName || 'mcp',
      projectCode: proj.codeName,
      projectName: proj.name,
      node,
      sizeBytes: sizeBytes || 0,
      mtimeMs: mtimeMs || Date.now(),
      previewUrl,
      fullUrl: rawUrl,
      downloadUrl: `${rawUrl}&download=1`,
      mobileStudioUrl,
      source
    });
  };

  if (typeof bridge.getRecentMedia === 'function') {
    for (const m of bridge.getRecentMedia()) {
      pushAsset({
        relPath: m.path,
        wsName: m.workspace || bridge.activeWorkspace || 'mcp',
        mtimeMs: m.timestamp || Date.now(),
        sizeBytes: m.size || 0,
        source: 'live_agent',
        node: m.peerNode ? 'NODE-PEER-2' : 'NODE-PRIMARY'
      });
    }
  }

  const scanDirs = [
    { wsName: 'mcp', baseDir: __dirname, subdirs: ['renders', 'gemini_cloud_images', 'exports'] }
  ];
  for (const [wsName, wsDir] of Object.entries(bridge.workspaces || {})) {
    if (typeof wsDir === 'string' && wsDir) {
      scanDirs.push({ wsName, baseDir: wsDir, subdirs: ['renders', 'exports', 'output'] });
    }
  }

  for (const entry of scanDirs) {
    for (const sub of entry.subdirs) {
      const targetDir = path.join(entry.baseDir, sub);
      try {
        const dirents = await fsp.readdir(targetDir, { withFileTypes: true });
        for (const d of dirents.slice(0, 40)) {
          if (!d.isFile() || !MEDIA_EXT_RE.test(d.name)) continue;
          const fullP = path.join(targetDir, d.name);
          const st = await fsp.stat(fullP).catch(() => null);
          if (!st) continue;
          pushAsset({
            relPath: `${sub}/${d.name}`,
            wsName: entry.wsName,
            mtimeMs: st.mtimeMs,
            sizeBytes: st.size,
            source: sub === 'gemini_cloud_images' ? 'cloud_capture' : 'renders',
            node: 'NODE-PRIMARY'
          });
        }
      } catch {}
    }
  }

  items.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  const selected = items.slice(0, Math.max(1, Math.min(120, Number(limit) || 48)));

  // Build signed Mobile Studio Bundle URL for the top image/video/3d assets in active filter
  let mobileBundleUrl = '';
  if (bridge.studioViewUrl && selected.length > 0) {
    const primaryWs = selected[0].workspace || bridge.activeWorkspace || 'mcp';
    const sameWsPaths = selected.filter((i) => i.workspace === primaryWs && i.kind !== 'audio').slice(0, 12).map((i) => i.path);
    if (sameWsPaths.length > 0) {
      mobileBundleUrl = bridge.studioViewUrl(sameWsPaths, primaryWs);
    }
  }

  return {
    ok: true,
    count: selected.length,
    mobileBundleUrl,
    items: selected
  };
}

export async function buildHqOverview({ bridge, fleetSlo, getUrl, forceRefresh = false }) {
  const cfg = loadDibridgeConfig(__dirname);
  const selfHost = cfg?.selfNode?.hostname || 'NODE-PRIMARY';
  const peerHost = cfg?.peerNode?.hostname || 'NODE-PEER-2';
  const peer3Host = cfg?.peerNode3?.hostname || 'NODE-PEER-3';

  const [peerSnap, peer3Snap, winSnap, sandboxSnap] = await Promise.all([
    fetchPeerSnapshotCached(__dirname, forceRefresh),
    fetchPeer3SnapshotCached(__dirname, forceRefresh),
    getWinWindowsCached(forceRefresh),
    getSandboxFullStatus().catch(() => ({ ok: false, online: false, slots: [], mode: 'hidden_desktop' }))
  ]);

  const peerWorkspaces = {
    ...(bridge.getPeerWorkspaceRoots ? bridge.getPeerWorkspaceRoots() : {}),
    ...(peerSnap.workspaces || {})
  };

  const registry = buildProjectCodenameRegistry({
    selfWorkspaces: bridge.workspaces || {},
    peerWorkspaces,
    peer3Workspaces: peer3Snap.workspaces || {},
    peerWorkspaceMeta: peerSnap.workspaceMeta || {},
    peer3WorkspaceMeta: peer3Snap.workspaceMeta || {},
    selfHost,
    peerHost,
    peer3Host,
    selfRoot: bridge.root || ''
  });

  const telemetry = bridge.getRuntimeTelemetry ? bridge.getRuntimeTelemetry() : {};
  const liveTabs = bridge.getAutopilotTabs ? bridge.getAutopilotTabs() : [];
  const recentLogs = await collectCrossAccountProjectLogs({ bridge, registry, projectCode: 'all', limit: 240 });

  const nowMs = Date.now();
  const agentsMap = new Map();
  const connectionsMap = new Map();

  const STATUS_RANK = { issue: 4, active: 3, idle: 2, past: 1 };
  const upsertAgent = (id, patch, { isLiveSource = false } = {}) => {
    const prev = agentsMap.get(id);
    if (!prev) {
      const created = {
        id,
        account: 'Google Cloud Account',
        label: id,
        kind: 'cloud_gemini',
        harness: 'dsh',
        harnessLabel: 'DSH',
        harnessColor: HARNESS_META.dsh.color,
        status: 'idle',
        generating: false,
        allowWait: false,
        allowClicks: 0,
        hasIssue: false,
        issueReason: null,
        tabId: null,
        chromeTabId: null,
        chromeWinId: null,
        hwnd: null,
        placement: 'main_screen',
        url: null,
        callCount: 0,
        lastTool: '',
        isLiveSource,
        lastSeenMs: 0,
        ...patch
      };
      agentsMap.set(id, created);
      return created;
    }
    const prevRank = STATUS_RANK[prev.status] || 0;
    const nextRank = STATUS_RANK[patch.status] || 0;
    const keepLive = prev.isLiveSource && !isLiveSource;
    const nextStatus = keepLive
      ? (prevRank >= nextRank ? prev.status : patch.status)
      : (nextRank >= prevRank ? patch.status : prev.status);
    const merged = {
      ...prev,
      ...patch,
      account: (prev.isLiveSource && prev.account && !isLiveSource) ? prev.account : (patch.account || prev.account),
      label: (prev.isLiveSource && prev.label && !isLiveSource) ? prev.label : (patch.label || prev.label),
      harness: (prev.harness && prev.harness !== 'dsh') ? prev.harness : (patch.harness || prev.harness || 'dsh'),
      harnessLabel: (prev.harness && prev.harness !== 'dsh') ? prev.harnessLabel : (patch.harnessLabel || prev.harnessLabel || 'DSH'),
      harnessColor: (prev.harness && prev.harness !== 'dsh') ? prev.harnessColor : (patch.harnessColor || prev.harnessColor || HARNESS_META.dsh.color),
      tabId: prev.tabId || patch.tabId || null,
      chromeTabId: prev.chromeTabId || patch.chromeTabId || null,
      chromeWinId: prev.chromeWinId || patch.chromeWinId || null,
      placement: (prev.placement && prev.placement !== 'main_screen') ? prev.placement : (patch.placement || prev.placement || 'main_screen'),
      generating: Boolean(prev.generating || (isLiveSource && patch.generating)),
      allowWait: Boolean(prev.allowWait || patch.allowWait),
      hasIssue: keepLive ? Boolean(prev.hasIssue) : Boolean(patch.hasIssue !== undefined ? patch.hasIssue : prev.hasIssue),
      issueReason: keepLive ? prev.issueReason : (patch.hasIssue === false ? null : (patch.issueReason || prev.issueReason || null)),
      status: nextStatus,
      callCount: (prev.callCount || 0) + (patch.callCount || 0),
      lastTool: patch.lastTool || prev.lastTool || '',
      isLiveSource: Boolean(prev.isLiveSource || isLiveSource),
      lastSeenMs: Math.max(prev.lastSeenMs || 0, patch.lastSeenMs || 0)
    };
    agentsMap.set(id, merged);
    return merged;
  };

  const upsertConnection = ({ agentId, nodeId, relayNodeId = null, projectCode, status, harness = '', harnessLabel = '', trafficScore = 0, transferBytes = 0, callCount = 1, issueReason = null, lastTool = '', conversationTitle = '', updatedAtMs = 0 }) => {
    const cleanRelay = (relayNodeId && relayNodeId !== nodeId) ? relayNodeId : null;
    const key = cleanRelay ? `${agentId}=>${nodeId}=>${cleanRelay}=>${projectCode}` : `${agentId}=>${nodeId}=>${projectCode}`;
    const prev = connectionsMap.get(key);
    const rank = { active: 3, issue: 4, idle: 2, past: 1 };
    const nextStatus = (!prev || (rank[status] || 0) >= (rank[prev.status] || 0)) ? status : prev.status;
    const cleanConv = cleanConversationTitle(conversationTitle);
    const totalBytes = (prev?.transferBytes || 0) + Math.max(0, Number(transferBytes) || 0);
    const totalCalls = (prev?.callCount || 0) + Math.max(0, Number(callCount) || 0);
    const agentRef = agentsMap.get(agentId);
    const resolvedHarness = harness || prev?.harness || agentRef?.harness || 'dsh';
    const resolvedMeta = HARNESS_META[resolvedHarness] || HARNESS_META.dsh;
    connectionsMap.set(key, {
      id: key,
      agentId,
      nodeId,
      relayNodeId: cleanRelay || prev?.relayNodeId || null,
      projectCode,
      harness: resolvedMeta.id,
      harnessLabel: harnessLabel || resolvedMeta.label,
      harnessColor: resolvedMeta.color,
      status: nextStatus,
      trafficScore: Math.max(prev?.trafficScore || 0, trafficScore),
      transferBytes: totalBytes,
      transferLabel: formatBytesShort(totalBytes),
      callCount: totalCalls,
      issueReason: issueReason || prev?.issueReason || null,
      lastTool: lastTool || prev?.lastTool || '',
      conversationTitle: cleanConv || prev?.conversationTitle || '',
      updatedAtMs: Math.max(prev?.updatedAtMs || 0, updatedAtMs)
    });
  };

  // Map convId & workspace -> clean conversation title from live browser tabs for cross-linking
  const convTitleByConvId = new Map();
  const convTitleByWs = new Map();
  for (const tab of liveTabs) {
    const ct = cleanConversationTitle(tab.title);
    if (!ct) continue;
    if (tab.convId) convTitleByConvId.set(String(tab.convId), ct);
    if (tab.workspace && !convTitleByWs.has(String(tab.workspace).toLowerCase())) {
      convTitleByWs.set(String(tab.workspace).toLowerCase(), ct);
    }
  }

  // 1. Live Gemini Browser Tabs from Auto-Pilot Extension
  for (const tab of liveTabs) {
    const ageMs = nowMs - (tab.seenAt || 0);
    if (ageMs > 30 * 60 * 1000) continue;
    const isFresh = ageMs < 45000;
    const agentId = `tab:${tab.tabId || tab.convId}`;
    const acct = tab.account || 'Gemini Web Account';
    const proj = resolveProjectForActivity({ workspace: tab.workspace, registry });
    const allowIssue = Boolean(tab.allowWait);
    const status = !isFresh ? 'past' : (allowIssue ? 'issue' : (tab.generating ? 'active' : 'idle'));

    const cleanTabTitle = cleanConversationTitle(tab.title);
    upsertAgent(agentId, {
      account: acct,
      label: cleanTabTitle ? cleanTabTitle.slice(0, 30) : `Gemini Chat ${(tab.convId || tab.tabId || '').slice(0, 8)}`,
      conversationTitle: cleanTabTitle,
      kind: 'gemini_tab',
      status,
      generating: Boolean(tab.generating && isFresh),
      allowWait: allowIssue,
      allowClicks: Number(tab.allowClicks || 0),
      hasIssue: allowIssue,
      issueReason: allowIssue ? 'Waiting for continuous Allow click — move to Virtual Screen' : null,
      tabId: tab.tabId || null,
      chromeTabId: tab.chromeTabId || null,
      chromeWinId: tab.chromeWinId || null,
      convId: tab.convId || null,
      placement: tab.placement || 'main_screen',
      url: tab.tabUrl || 'https://gemini.google.com/app',
      lastSeenMs: tab.seenAt || nowMs
    }, { isLiveSource: true });

    const connStr = String(tab.connectors || 'Local MCP').toLowerCase();
    const peer2Low = String(peerHost || '').toLowerCase();
    const peer3Low = String(peer3Host || '').toLowerCase();
    const usesPeer2 = Boolean(cfg?.peerNode?.mcpUrl) && (connStr.includes('local mcp 2') || (peer2Low && connStr.includes(peer2Low)));
    const usesPeer3 = Boolean(cfg?.peerNode3?.mcpUrl) && (connStr.includes('local mcp 3') || (peer3Low && connStr.includes(peer3Low)));
    const usesSelf = connStr.includes('local mcp') && !/^local mcp [23]$/.test(connStr.trim());
    const tabBytes = (tab.generating && isFresh ? 28672 : (isFresh ? 4096 : 1024)) + Number(tab.allowClicks || 0) * 1024;

    if (usesSelf && usesPeer2) {
      // Multi-hop relay: Cloud Agent -> Local MCP (node1) -> Local MCP 2 (node2) -> Project
      upsertConnection({
        agentId,
        nodeId: 'node1',
        relayNodeId: 'node2',
        projectCode: proj.codeName,
        status: !peerSnap.online ? 'issue' : status,
        trafficScore: tab.generating && isFresh ? 4 : (isFresh ? 2 : 0),
        transferBytes: tabBytes,
        issueReason: !peerSnap.online ? 'Local MCP 2 peer unreachable' : (allowIssue ? 'Continuous Allow prompt active' : null),
        lastTool: 'mesh_relay',
        conversationTitle: cleanTabTitle,
        updatedAtMs: tab.seenAt || nowMs
      });
    } else if (usesSelf && usesPeer3) {
      upsertConnection({
        agentId,
        nodeId: 'node1',
        relayNodeId: 'node3',
        projectCode: proj.codeName,
        status: !peer3Snap.online ? 'issue' : status,
        trafficScore: tab.generating && isFresh ? 4 : (isFresh ? 2 : 0),
        transferBytes: tabBytes,
        issueReason: !peer3Snap.online ? 'Local MCP 3 peer unreachable' : (allowIssue ? 'Continuous Allow prompt active' : null),
        lastTool: 'mesh_relay',
        conversationTitle: cleanTabTitle,
        updatedAtMs: tab.seenAt || nowMs
      });
    } else {
      if (usesSelf || (!usesPeer2 && !usesPeer3)) {
        upsertConnection({
          agentId,
          nodeId: 'node1',
          projectCode: proj.codeName,
          status,
          trafficScore: tab.generating && isFresh ? 3 : (isFresh ? 1 : 0),
          transferBytes: tabBytes,
          issueReason: allowIssue ? 'Continuous Allow prompt active' : null,
          lastTool: tab.generating ? 'streaming' : 'connected',
          conversationTitle: cleanTabTitle,
          updatedAtMs: tab.seenAt || nowMs
        });
      }
      if (usesPeer2) {
        upsertConnection({
          agentId,
          nodeId: 'node2',
          projectCode: proj.codeName,
          status: !peerSnap.online ? 'issue' : status,
          trafficScore: tab.generating && isFresh ? 3 : (isFresh ? 1 : 0),
          transferBytes: tabBytes,
          issueReason: !peerSnap.online ? 'Local MCP 2 peer unreachable' : null,
          lastTool: 'mesh_peer',
          conversationTitle: cleanTabTitle,
          updatedAtMs: tab.seenAt || nowMs
        });
      }
      if (usesPeer3) {
        upsertConnection({
          agentId,
          nodeId: 'node3',
          projectCode: proj.codeName,
          status: !peer3Snap.online ? 'issue' : status,
          trafficScore: tab.generating && isFresh ? 3 : (isFresh ? 1 : 0),
          transferBytes: tabBytes,
          issueReason: !peer3Snap.online ? 'Local MCP 3 peer unreachable' : null,
          lastTool: 'mesh_peer3',
          conversationTitle: cleanTabTitle,
          updatedAtMs: tab.seenAt || nowMs
        });
      }
    }
  }

  // 2. Silent Virtual Desktop / Second-Screen Swarm Slots
  if (sandboxSnap?.online && Array.isArray(sandboxSnap.slots)) {
    for (const slot of sandboxSnap.slots) {
      if (!slot.online) continue;
      const agentId = `swarm:${slot.slotId}`;
      const hasIssue = Boolean(slot.needsLogin);
      const isGen = Boolean(slot.generating || slot.pending);
      upsertAgent(agentId, {
        account: 'Virtual Swarm Profile',
        label: slot.label || slot.slotId,
        kind: 'virtual_swarm',
        status: hasIssue ? 'issue' : (isGen ? 'active' : 'idle'),
        generating: isGen,
        hasIssue,
        issueReason: hasIssue ? 'Google Sign-In required in setup_login mode' : null,
        placement: sandboxSnap.mode === 'second_screen' ? 'second_screen' : 'hidden_desktop',
        url: slot.pageUrl || 'https://gemini.google.com/app',
        lastSeenMs: nowMs
      }, { isLiveSource: true });
      const activeProj = resolveProjectForActivity({ workspace: bridge.activeWorkspace, rootPath: bridge.root, registry });
      upsertConnection({
        agentId,
        nodeId: 'node1',
        projectCode: activeProj.codeName,
        status: hasIssue ? 'issue' : (isGen ? 'active' : 'idle'),
        trafficScore: isGen ? 3 : 1,
        issueReason: hasIssue ? 'Swarm slot needs login' : null,
        lastTool: 'swarm_sandbox',
        conversationTitle: cleanConversationTitle(slot.pageTitle || slot.label),
        updatedAtMs: nowMs
      });
    }
  }

  // 3. Running Tool Calls & Pending Approvals (Live High-Intensity Traffic!)
  const pendingApprovals = telemetry.pendingApprovals || [];
  for (const call of (telemetry.runningCalls || [])) {
    const sessKey = String(call.sessionKey || 'default');
    const agentId = `sess:${sessKey === 'default' ? 'local-cli' : sessKey.slice(0, 8)}`;
    const proj = resolveProjectForActivity({ workspace: call.workspace, registry });
    const hasApprovalBlock = pendingApprovals.some((a) => a.workspace === call.workspace);
    const callHarness = detectConnectionHarness(call);
    upsertAgent(agentId, {
      account: callHarness.id !== 'dsh' ? `${callHarness.label} (${selfHost})` : (sessKey === 'default' ? 'DSH / Computer MCP' : `Cloud MCP · ${sessKey.slice(0, 6)}`),
      label: callHarness.id !== 'dsh' ? `${callHarness.label} · ${call.tool}` : `Agent ${sessKey === 'default' ? 'DSH' : sessKey.slice(0, 8)}`,
      kind: 'mcp_session',
      harness: callHarness.id,
      harnessLabel: callHarness.label,
      harnessColor: callHarness.color,
      status: hasApprovalBlock ? 'issue' : 'active',
      generating: true,
      hasIssue: hasApprovalBlock,
      issueReason: hasApprovalBlock ? 'Blocked awaiting Owner Approval' : null,
      lastTool: call.tool,
      lastSeenMs: nowMs
    }, { isLiveSource: true });
    const callConvTitle = convTitleByWs.get(String(call.workspace || '').toLowerCase()) || '';
    const callText = `${call.tool || ''} ${call.summary || ''}`.toLowerCase();
    const callRelay = (cfg?.peerNode?.mcpUrl && /mesh_dispatch|computer_mcp_mesh|sync_peer|dibridge|local mcp 2/.test(callText))
      ? 'node2'
      : ((cfg?.peerNode3?.mcpUrl && /local mcp 3/.test(callText)) ? 'node3' : null);
    upsertConnection({
      agentId,
      nodeId: 'node1',
      relayNodeId: callRelay,
      projectCode: proj.codeName,
      status: hasApprovalBlock ? 'issue' : 'active',
      trafficScore: 4,
      transferBytes: 36864,
      issueReason: hasApprovalBlock ? 'Owner approval pending' : null,
      lastTool: call.tool,
      conversationTitle: callConvTitle,
      updatedAtMs: nowMs
    });
  }

  // 3b. Live Peer (@Local MCP 2 / NODE-PEER-2) Nudge / FollowUp Activity & Active Target Connection
  if (peerSnap.online) {
    const peerWsName = peerSnap.followUp?.workspace || peerSnap.nudge?.lastToolWorkspace || peerSnap.activeWorkspace || 'peer';
    const peerProj = resolveProjectForActivity({ workspace: peerWsName, registry });
    const peerRecentToolAt = Number(peerSnap.followUp?.updatedAt || peerSnap.nudge?.lastToolCompletedAt || peerSnap.nudge?.lastToolAdmittedAt || 0);
    const peerHasActiveTask = peerSnap.followUp?.status === 'active' || peerSnap.followUp?.status === 'overdue';
    const peerOverdue = peerSnap.followUp?.status === 'overdue';
    const peerBusy = Boolean(peerHasActiveTask || (peerSnap.nudge?.inFlight || 0) > 0 || peerSnap.nudge?.hasRunningJobs || (peerRecentToolAt && (nowMs - peerRecentToolAt) < 90000));
    const peerAgentId = 'peer:node2-cloud';
    upsertAgent(peerAgentId, {
      account: 'Cloud Mesh (@Local MCP 2)',
      label: peerSnap.followUp?.summary ? peerSnap.followUp.summary.slice(0, 28) : (peerSnap.nudge?.lastCompletedTool ? `Peer · ${peerSnap.nudge.lastCompletedTool}` : `Peer Target · ${peerWsName}`),
      kind: 'peer_session',
      status: peerOverdue ? 'issue' : (peerBusy ? 'active' : 'idle'),
      generating: peerBusy,
      hasIssue: peerOverdue,
      issueReason: peerOverdue ? 'Overdue follow-up task on Local MCP 2' : null,
      lastTool: peerSnap.nudge?.lastCompletedTool || 'batch_action',
      lastSeenMs: peerRecentToolAt || nowMs
    }, { isLiveSource: true });
    upsertConnection({
      agentId: peerAgentId,
      nodeId: 'node2',
      projectCode: peerProj.codeName,
      status: peerOverdue ? 'issue' : (peerBusy ? 'active' : 'idle'),
      trafficScore: peerBusy ? 3 : 1,
      issueReason: peerOverdue ? 'Overdue follow-up task on NODE-PEER-2' : null,
      lastTool: peerSnap.nudge?.lastCompletedTool || 'batch_action',
      conversationTitle: cleanConversationTitle(peerSnap.followUp?.title || peerSnap.followUp?.summary || ''),
      updatedAtMs: peerRecentToolAt || nowMs
    });
  }

  // 4. Audit History -> Reconstruct Active (<75s), Latest-Error Issue, and Consolidated Past Connections
  // Consolidate expired ephemeral sess:* / actor:cloud-* records per (node, account) while preserving
  // all live (<90s), named Google accounts, and live browser tabs as distinct clear nodes.
  const isEphemeralHistAgent = (log) => {
    const id = String(log.agentId || '');
    const acct = String(log.account || '');
    if (agentsMap.has(id)) return false;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(acct)) return false;
    const ts = Date.parse(log.time) || 0;
    const isFresh = (nowMs - ts) >= 0 && (nowMs - ts) <= 90000;
    if (isFresh) return false;
    return id.startsWith('sess:') || id.startsWith('actor:cloud-');
  };

  const resolveHistAgentId = (log, nodeId) => {
    if (!isEphemeralHistAgent(log)) return log.agentId;
    const h = log.harness || 'dsh';
    const acct = String(log.account || 'Cloud MCP');
    const bucket = (acct.startsWith('Cloud MCP') || acct.startsWith('cloud-') || String(log.agentId || '').startsWith('actor:cloud-'))
      ? 'cloud-mcp'
      : acct.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return `hist:${nodeId}:${h}:${bucket}`;
  };

  const resolveLogNodeId = (rawNode) => {
    const u = String(rawNode || '').toUpperCase();
    if (u.includes('NODE-PEER-2') || u === 'NODE2') return 'node2';
    if ((u === 'NODE-PEER-3' || u.includes('LOCAL MCP 3') || u === 'NODE3') && !u.includes('NODE-PEER-2')) return 'node3';
    return 'node1';
  };

  const latestOutcomeByAgent = new Map();
  for (const log of recentLogs) {
    const ts = Date.parse(log.time) || 0;
    const nodeId = resolveLogNodeId(log.node);
    const effectiveAgentId = resolveHistAgentId(log, nodeId);
    const prevLatest = latestOutcomeByAgent.get(effectiveAgentId);
    if (!prevLatest || ts >= prevLatest.ts) {
      latestOutcomeByAgent.set(effectiveAgentId, { ts, ok: log.ok !== false, tool: log.tool, error: log.error });
    }
  }

  for (const log of recentLogs) {
    const ts = Date.parse(log.time) || 0;
    const ageMs = nowMs - ts;
    const isRecentActive = ageMs >= 0 && ageMs <= 75000;
    const nodeId = resolveLogNodeId(log.node);
    const collapsed = isEphemeralHistAgent(log);
    const effectiveAgentId = resolveHistAgentId(log, nodeId);
    const nodeHostLabel = nodeId === 'node2' ? peerHost : (nodeId === 'node3' ? peer3Host : selfHost);
    const effectiveAccount = collapsed
      ? (effectiveAgentId.endsWith(':cloud-mcp') ? `Cloud MCP (${nodeHostLabel})` : log.account)
      : log.account;
    const effectiveLabel = collapsed
      ? (effectiveAgentId.endsWith(':cloud-mcp') ? 'Past Cloud Sessions' : (log.agentLabel || 'Local CLI Harness'))
      : log.agentLabel;

    const latest = latestOutcomeByAgent.get(effectiveAgentId);
    const isFailedRecent = Boolean(latest && latest.ok === false && (nowMs - latest.ts) <= 15 * 60 * 1000 && log.ok === false && ts === latest.ts);
    const connFailed = Boolean(log.ok === false && ageMs <= 15 * 60 * 1000 && (!latest || latest.ok === false));

    const logH = HARNESS_META[log.harness] || detectConnectionHarness(log);
    upsertAgent(effectiveAgentId, {
      account: effectiveAccount,
      label: effectiveLabel,
      kind: effectiveAgentId.startsWith('tab:') ? 'gemini_tab' : 'mcp_session',
      harness: logH.id,
      harnessLabel: logH.label,
      harnessColor: logH.color,
      status: isFailedRecent ? 'issue' : (isRecentActive ? 'active' : 'past'),
      hasIssue: isFailedRecent,
      issueReason: isFailedRecent ? `${log.tool} failed: ${(log.error || 'check logs').slice(0, 90)}` : null,
      callCount: 1,
      lastTool: log.tool,
      lastSeenMs: ts
    }, { isLiveSource: false });

    const logConvTitle = cleanConversationTitle(log.conversationTitle || log.convTitle || log.title || '')
      || (log.convId ? (convTitleByConvId.get(String(log.convId)) || '') : '');
    const logBlob = `${log.tool || ''} ${log.summary || ''} ${log.error || ''}`;
    const logBytes = Math.max(768, Number(log.bytes || log.outputBytes || 0) + Buffer.byteLength(logBlob, 'utf8') * 4);
    const logLow = logBlob.toLowerCase();
    let logRelay = null;
    if (nodeId === 'node1' && cfg?.peerNode?.mcpUrl && (/mesh_dispatch|computer_mcp_mesh|sync_peer|synctopeers|peer_verify|local mcp 2/.test(logLow))) {
      logRelay = 'node2';
    } else if (nodeId === 'node1' && cfg?.peerNode3?.mcpUrl && (/local mcp 3/.test(logLow))) {
      logRelay = 'node3';
    } else if (nodeId === 'node2' && (/local mcp(?! [23])|sync_peer/.test(logLow))) {
      logRelay = 'node1';
    }
    upsertConnection({
      agentId: effectiveAgentId,
      nodeId,
      relayNodeId: logRelay,
      projectCode: log.projectCode,
      harness: logH.id,
      harnessLabel: logH.label,
      status: connFailed ? 'issue' : (isRecentActive ? 'active' : 'past'),
      trafficScore: isRecentActive ? 3 : 0,
      transferBytes: logBytes,
      callCount: 1,
      issueReason: connFailed ? `${log.tool} error` : null,
      lastTool: log.tool,
      conversationTitle: logConvTitle,
      updatedAtMs: ts
    });
  }

  // Ensure at least one clean representative Cloud Agent node appears even on a cold boot with empty logs
  if (agentsMap.size === 0) {
    const activeProj = resolveProjectForActivity({ workspace: bridge.activeWorkspace, rootPath: bridge.root, registry });
    upsertAgent('sess:standby', {
      account: 'Cloud MCP Standby',
      label: 'Awaiting Agent Turn',
      kind: 'mcp_session',
      status: 'idle',
      lastSeenMs: nowMs
    });
    upsertConnection({
      agentId: 'sess:standby',
      nodeId: 'node1',
      projectCode: activeProj.codeName,
      status: 'idle',
      trafficScore: 1,
      lastTool: 'ready',
      updatedAtMs: nowMs
    });
  }

  // Attach per-project activity metrics for the right-side fixed scrollable project list
  const projStats = new Map();
  for (const c of connectionsMap.values()) {
    const isStandby = c.agentId === 'sess:standby';
    const isIdlePassiveTab = c.status === 'idle' && String(c.agentId || '').startsWith('tab:') && (c.lastTool === 'connected' || !c.lastTool);
    const cur = projStats.get(c.projectCode) || { liveConnections: 0, idleConnections: 0, pastConnections: 0, issueCount: 0, agents: new Set(), lastUpdatedMs: 0 };
    if (c.status === 'active') cur.liveConnections++;
    else if (c.status === 'issue') { cur.issueCount++; cur.liveConnections++; }
    else if (c.status === 'idle' && !isStandby) cur.idleConnections++;
    else if (c.status === 'past') cur.pastConnections++;
    if (!isStandby) {
      cur.agents.add(c.agentId);
      // Do not let passive/idle browser tabs (e.g. merely mentioning a dormant project name) reset project inactivity
      if (!isIdlePassiveTab) {
        cur.lastUpdatedMs = Math.max(cur.lastUpdatedMs, c.updatedAtMs || 0);
      }
    }
    projStats.set(c.projectCode, cur);
  }

  const enrichProj = (p) => {
    const st = projStats.get(p.codeName);
    const liveConns = st?.liveConnections || 0;
    const idleConns = st?.idleConnections || 0;
    const activeConns = liveConns + idleConns;
    const rawLastMs = liveConns > 0
      ? nowMs
      : Math.max(st?.lastUpdatedMs || 0, p.lastActivityMs || 0, p.createdAtMs || 0);
    const inactiveMs = liveConns > 0 ? 0 : Math.max(0, nowMs - rawLastMs);
    const daysInactive = liveConns > 0 ? 0 : Math.floor(inactiveMs / (24 * 60 * 60 * 1000));
    const isArchived = Boolean(!p.isUnlinked && liveConns === 0 && rawLastMs > 0 && inactiveMs > ARCHIVE_INACTIVE_MS);
    return {
      ...p,
      existsOnDisk: p.existsOnDisk ?? null,
      missingOnDisk: p.existsOnDisk === false,
      liveConnections: liveConns,
      idleConnections: idleConns,
      activeConnections: activeConns,
      pastConnections: st?.pastConnections || 0,
      issueCount: st?.issueCount || 0,
      agentCount: st ? st.agents.size : 0,
      lastUpdatedMs: st?.lastUpdatedMs || 0,
      lastActivityMs: rawLastMs,
      daysInactive,
      isArchived
    };
  };

  // Dynamic activity ordering: active/live projects at the top -> recently active descending -> archived (>14d) at bottom
  const enrichedProjects = registry.projects.map(enrichProj).sort((a, b) => {
    if (a.isArchived !== b.isArchived) return a.isArchived ? 1 : -1;
    if (b.activeConnections !== a.activeConnections) return b.activeConnections - a.activeConnections;
    if (b.issueCount !== a.issueCount) return b.issueCount - a.issueCount;
    if (b.lastActivityMs !== a.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    return (a.index || 0) - (b.index || 0);
  });
  const enrichedUnlinked = enrichProj(registry.unlinkedProject);
  const archivedProjectsList = enrichedProjects.filter((p) => p.isArchived);

  // Merge detected browser tabs + Win32 agent windows + Virtual Desktop Swarm slots for 1-Click Teleport UI
  // Cross-link live Chrome tabs to their physical Win32 HWND so users know exactly which open browser window to move.
  const winList = Array.isArray(winSnap.windows) ? winSnap.windows : [];
  const normWinTitle = (s) => String(s || '').toLowerCase().replace(/\s*-\s*(google chrome|microsoft edge|brave|google gemini).*$/i, '').trim();
  const matchedHwndSet = new Set();

  const unifiedWindows = [];
  for (const tab of liveTabs) {
    if ((nowMs - (tab.seenAt || 0)) > 60 * 60 * 1000) continue;
    const proj = resolveProjectForActivity({ workspace: tab.workspace, registry });
    const tabTitleNorm = normWinTitle(tab.title);
    const linkedWin = winList.find((w) => {
      const exeLow = String(w.exe || '').toLowerCase();
      if (!/(chrome|msedge|brave)\.exe$/.test(exeLow)) return false;
      const wt = normWinTitle(w.title);
      return Boolean(tabTitleNorm && wt && (wt.includes(tabTitleNorm.slice(0, 24)) || tabTitleNorm.includes(wt.slice(0, 24))));
    }) || null;
    if (linkedWin) matchedHwndSet.add(linkedWin.hwnd);

    unifiedWindows.push({
      id: `tab:${tab.tabId || tab.convId}`,
      kind: 'chrome_tab',
      hwnd: linkedWin?.hwnd || null,
      pid: linkedWin?.pid || null,
      exe: linkedWin?.exe || 'chrome.exe',
      title: tab.title || `Gemini Conversation ${(tab.convId || '').slice(0, 10) || 'Active'}`,
      account: tab.account || 'Gemini Web Account',
      projectCode: proj.codeName,
      workspace: tab.workspace || bridge.activeWorkspace || 'mcp',
      tabId: tab.tabId || '',
      chromeTabId: tab.chromeTabId || null,
      chromeWinId: tab.chromeWinId || null,
      convId: tab.convId || '',
      url: tab.tabUrl || 'https://gemini.google.com/app',
      generating: Boolean(tab.generating && (nowMs - (tab.seenAt || 0)) < 45000),
      needsAllow: Boolean(tab.allowWait),
      allowClicks: Number(tab.allowClicks || 0),
      placement: linkedWin?.placement || tab.placement || 'main_screen',
      monitorLabel: linkedWin?.monitorLabel || 'Browser Tab',
      isForeground: Boolean(linkedWin?.isForeground),
      rect: linkedWin?.rect || null,
      online: (nowMs - (tab.seenAt || 0)) < 45000
    });
  }
  for (const w of winList) {
    if (matchedHwndSet.has(w.hwnd)) continue;
    unifiedWindows.push({
      id: `hwnd:${w.hwnd}`,
      kind: 'win32_window',
      hwnd: w.hwnd,
      pid: w.pid,
      exe: w.exe,
      title: w.title,
      account: w.exe,
      projectCode: 'SYS-PC',
      generating: false,
      needsAllow: Boolean(w.needsAllowHint),
      placement: w.placement,
      monitorLabel: w.monitorLabel || 'Screen 1 (Primary)',
      isForeground: Boolean(w.isForeground),
      isMaximized: Boolean(w.isMaximized),
      isSelfDashboard: Boolean(w.isSelfDashboard),
      rect: w.rect,
      online: true
    });
  }
  if (sandboxSnap?.online && Array.isArray(sandboxSnap.slots)) {
    for (const s of sandboxSnap.slots) {
      if (!s.online) continue;
      unifiedWindows.push({
        id: `swarm:${s.slotId}`,
        kind: 'virtual_desktop_slot',
        slotId: s.slotId,
        title: `${s.label} — ${s.pageTitle || 'Gemini Virtual Sandbox'}`,
        account: 'WinSta0\\ComputerMCP_Sandbox',
        projectCode: resolveProjectForActivity({ workspace: bridge.activeWorkspace, rootPath: bridge.root, registry }).codeName,
        url: s.pageUrl || 'https://gemini.google.com/app',
        generating: Boolean(s.generating || s.pending),
        needsAllow: false,
        placement: sandboxSnap.mode === 'second_screen' ? 'second_screen' : 'hidden_desktop',
        online: true
      });
    }
  }

  const mcpNodes = [
    {
      id: 'node1',
      connector: cfg?.selfNode?.connector || 'Local MCP',
      hostname: selfHost,
      location: cfg?.selfNode?.location || 'Local Workstation · Primary HQ',
      domain: cfg?.selfNode?.domain || '',
      online: true,
      rttMs: 1,
      activeWorkspace: bridge.activeWorkspace || 'custom',
      inFlight: telemetry.inFlight || 0,
      activeSessions: telemetry.activeMcpSessions || 0,
      rssMb: telemetry.memoryRssMb || 0,
      loopP99Ms: telemetry.eventLoop?.p99Ms ?? 0,
      funnelState: fleetSlo?.funnel?.state || (getUrl?.() ? 'configured' : 'local')
    }
  ];
  if (cfg?.peerNode?.mcpUrl) {
    mcpNodes.push({
      id: 'node2',
      connector: peerSnap.connector || 'Local MCP 2',
      hostname: peerHost,
      location: cfg?.peerNode?.location || 'Peer Workstation · Node 2',
      domain: peerSnap.domain || '',
      online: Boolean(peerSnap.online),
      rttMs: peerSnap.rttMs,
      activeWorkspace: peerSnap.activeWorkspace || peerSnap.health?.activeWorkspace || 'peer',
      inFlight: peerSnap.nudge?.inFlight ?? peerSnap.health?.inFlight ?? 0,
      activeSessions: peerSnap.health?.activeMcpSessions || 0,
      hasIssue: !peerSnap.online,
      issueReason: !peerSnap.online ? 'Peer server offline or unreachable over Tailscale' : null
    });
  }
  if (cfg?.peerNode3?.mcpUrl) {
    mcpNodes.push({
      id: 'node3',
      connector: peer3Snap.connector || 'Local MCP 3',
      hostname: peer3Host,
      location: cfg?.peerNode3?.location || 'Peer Workstation · Node 3',
      domain: peer3Snap.domain || '',
      online: Boolean(peer3Snap.online),
      rttMs: peer3Snap.rttMs,
      activeWorkspace: peer3Snap.activeWorkspace || 'sample',
      inFlight: peer3Snap.health?.inFlight || 0,
      activeSessions: peer3Snap.health?.activeMcpSessions || 0,
      hasIssue: !peer3Snap.online,
      issueReason: !peer3Snap.online ? 'Local MCP 3 offline or unreachable over Tailscale' : null
    });
  }

  // Aggregate server-to-server mesh connections (including relayed multi-hop traffic + live mesh links)
  const serverLinksMap = new Map();
  const upsertServerLink = ({ fromNodeId, toNodeId, status, rttMs = null, transferBytes = 0, callCount = 0, label = '' }) => {
    const key = `${fromNodeId}->${toNodeId}`;
    const prev = serverLinksMap.get(key);
    const rank = { issue: 4, active: 3, idle: 2, past: 1 };
    const nextStatus = (!prev || (rank[status] || 0) >= (rank[prev.status] || 0)) ? status : prev.status;
    const totalBytes = (prev?.transferBytes || 0) + Math.max(0, Number(transferBytes) || 0);
    const totalCalls = (prev?.callCount || 0) + Math.max(0, Number(callCount) || 0);
    serverLinksMap.set(key, {
      id: key,
      fromNodeId,
      toNodeId,
      status: nextStatus,
      rttMs: rttMs ?? prev?.rttMs ?? null,
      transferBytes: totalBytes,
      transferLabel: formatBytesShort(totalBytes),
      callCount: totalCalls,
      label: label || prev?.label || 'Mesh Link'
    });
  };

  // Baseline mesh links between NODE-PRIMARY (node1) <-> NODE-PEER-2 (node2) and NODE-PRIMARY (node1) <-> NODE-PEER-3 (node3)
  upsertServerLink({
    fromNodeId: 'node1',
    toNodeId: 'node2',
    status: peerSnap.online ? 'idle' : 'past',
    rttMs: peerSnap.rttMs,
    transferBytes: peerSnap.online ? 2048 : 0,
    label: peerSnap.online ? `Tailscale Mesh · ${peerSnap.rttMs ?? 12}ms` : 'Mesh Offline'
  });
  upsertServerLink({
    fromNodeId: 'node1',
    toNodeId: 'node3',
    status: peer3Snap.online ? 'idle' : 'past',
    rttMs: peer3Snap.rttMs,
    transferBytes: peer3Snap.online ? 1024 : 0,
    label: peer3Snap.online ? `Tailscale Mesh · ${peer3Snap.rttMs ?? 40}ms` : 'Mesh Offline'
  });
  if (peerSnap.online && peer3Snap.online) {
    upsertServerLink({
      fromNodeId: 'node2',
      toNodeId: 'node3',
      status: 'idle',
      rttMs: null,
      transferBytes: 512,
      label: 'Peer-to-Peer Mesh'
    });
  }

  // Fold relayed connection traffic directly into serverLinks
  for (const c of connectionsMap.values()) {
    if (c.relayNodeId) {
      upsertServerLink({
        fromNodeId: c.nodeId,
        toNodeId: c.relayNodeId,
        status: c.status,
        transferBytes: c.transferBytes || 0,
        callCount: c.callCount || 1,
        label: `Relay (${c.lastTool || 'mesh'})`
      });
    }
  }

  // Prevent orphaned connections when capping visible agents to 18: always retain agents with active/issue connections first
  const allAgentsSorted = [...agentsMap.values()].sort((a, b) => {
    const ra = STATUS_RANK[a.status] || 0;
    const rb = STATUS_RANK[b.status] || 0;
    if (rb !== ra) return rb - ra;
    return (b.lastSeenMs || 0) - (a.lastSeenMs || 0);
  });
  const mustKeepIds = new Set();
  for (const c of connectionsMap.values()) {
    if (c.status === 'active' || c.status === 'issue') mustKeepIds.add(c.agentId);
  }
  const keptAgents = [];
  const keptIds = new Set();
  for (const a of allAgentsSorted) {
    if (mustKeepIds.has(a.id)) {
      keptAgents.push(a);
      keptIds.add(a.id);
    }
  }
  for (const a of allAgentsSorted) {
    if (keptAgents.length >= 18) break;
    if (!keptIds.has(a.id)) {
      keptAgents.push(a);
      keptIds.add(a.id);
    }
  }
  const visibleConnections = [...connectionsMap.values()].filter((c) => keptIds.has(c.agentId));

  return {
    ok: true,
    sampledAt: new Date().toISOString(),
    nodes: mcpNodes,
    serverLinks: [...serverLinksMap.values()],
    phones: fleetSlo?.phones || { s22: { online: false }, note: { online: false } },
    agents: keptAgents,
    truncatedAgents: Math.max(0, allAgentsSorted.length - keptAgents.length),
    projects: enrichedProjects,
    unlinkedProject: enrichedUnlinked,
    archiveSummary: {
      thresholdDays: 14,
      count: archivedProjectsList.length,
      projectCodes: archivedProjectsList.map((p) => p.codeName)
    },
    connections: visibleConnections,
    windows: unifiedWindows,
    sandbox: {
      online: Boolean(sandboxSnap?.online),
      mode: sandboxSnap?.mode || 'hidden_desktop',
      desktop: sandboxSnap?.desktop || 'WinSta0\\ComputerMCP_Sandbox',
      hasSecondMonitor: Boolean(winSnap?.hasSecondMonitor)
    },
    cuaDriver: winSnap?.cuaDriver || {
      builtInWindowsUiaDriver: true,
      chromiumIsolatedWorldCdpDriver: true,
      win32CreateDesktopSandbox: true
    }
  };
}

export async function executeHqWindowAction({ body = {}, bridge }) {
  const action = String(body.action || '').trim();
  const rawHwnd = Number(body.hwnd || 0);
  const hwnd = Number.isSafeInteger(rawHwnd) && rawHwnd > 0 ? rawHwnd : 0;
  const tabId = String(body.tabId || '').trim();
  const chromeTabId = Number.isSafeInteger(Number(body.chromeTabId)) && Number(body.chromeTabId) > 0 ? Number(body.chromeTabId) : null;
  const rawUrl = String(body.url || 'https://gemini.google.com/app').trim();
  const url = /^(https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/)/i.test(rawUrl)
    ? rawUrl
    : 'https://gemini.google.com/app';

  if (action === 'move_to_virtual') {
    if (hwnd > 0) {
      const snap = await getWinWindowsCached(false);
      const targetWin = (snap?.windows || []).find((w) => Number(w.hwnd) === hwnd);
      if (targetWin && isHqSelfDashboardTitle(targetWin.title)) {
        throw new Error('Blocked: cannot move the Computer MCP Headquarter dashboard window itself to the Virtual Screen');
      }
      winListCache.at = 0;
      return await runWinWindowHelper(['move-to-virtual', '--hwnd', String(hwnd), ...(body.offscreenOnly ? ['--offscreen-only'] : [])]);
    }
    winListCache.at = 0;
    if (body.useHiddenDesktop) {
      const workers = Math.max(1, Math.min(8, Number(body.workerCount) || 2));
      await ensureAgentWindowPool({ mode: 'hidden_desktop', workerCount: workers, targetUrl: url });
      return { ok: true, action, mode: 'hidden_desktop', desktop: 'WinSta0\\ComputerMCP_Sandbox', workerCount: workers, url };
    }
    if (chromeTabId || tabId) {
      const cmd = queueExtensionWindowCommand(String(chromeTabId || tabId), {
        action: 'detach_to_virtual',
        chromeTabId,
        tabId,
        url
      });
      bridge.markAutopilotTabPlacement?.(tabId || String(chromeTabId), 'virtual_offscreen');
      return { ok: true, queued: true, command: cmd };
    }
    throw new Error('Provide hwnd, tabId, or useHiddenDesktop:true');
  }

  if (action === 'bring_to_main') {
    winListCache.at = 0;
    if (hwnd > 0) {
      return await runWinWindowHelper(['bring-to-main', '--hwnd', String(hwnd)]);
    }
    if (chromeTabId || tabId) {
      const cmd = queueExtensionWindowCommand(String(chromeTabId || tabId), {
        action: 'bring_to_main',
        chromeTabId,
        tabId
      });
      bridge.markAutopilotTabPlacement?.(tabId || String(chromeTabId), 'main_screen');
      return { ok: true, queued: true, command: cmd };
    }
    throw new Error('Provide hwnd or tabId to bring back to Main Screen');
  }

  if (action === 'locate' || action === 'flash') {
    if (hwnd > 0) {
      return await runWinWindowHelper([action === 'flash' ? 'flash-window' : 'locate-window', '--hwnd', String(hwnd)]);
    }
    if (chromeTabId || tabId) {
      const cmd = queueExtensionWindowCommand(String(chromeTabId || tabId), {
        action: 'focus_tab',
        chromeTabId,
        tabId
      });
      return { ok: true, queued: true, command: cmd };
    }
    throw new Error('Provide hwnd or tabId to locate or flash');
  }

  if (action === 'uia_click_allow') {
    return await runWinWindowHelper(['uia-click-allow', ...(hwnd > 0 ? ['--hwnd', String(hwnd)] : [])], 10000);
  }

  if (action === 'start_hidden_desktop') {
    const workers = Math.max(1, Math.min(8, Number(body.workerCount) || 2));
    return await ensureAgentWindowPool({ mode: 'hidden_desktop', workerCount: workers, targetUrl: url });
  }

  throw new Error(`Unsupported HQ window action: ${action}`);
}
