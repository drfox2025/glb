/**
 * vision-engine.mjs — Balanced 4-Tier Hybrid Vision Analysis, Multilingual OCR,
 * Scoped Read-Only Media Mounts & Transactional 2-Phase Undoable Media Sorting Engine
 */

import crypto from 'node:crypto';
import fsSync, { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hostExecutables, isValidWorkspaceName, systemWorkspaces } from '../bridge/bridge-schemas.mjs';
import {
  auditFile as runDecisionAuditFile,
  classifyMediaWithDecision,
  rankCandidates as runDecisionRankCandidates,
  resolveGeminiApiKey
} from '../mesh/gemini-decision.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_SCRIPT = path.join(__dirname, 'vision-worker.py');

export const VISION_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff']);

const FORBIDDEN_MOUNT_SEGMENTS = new Set([
  'windows',
  'system32',
  'syswow64',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  'system volume information',
  '$recycle.bin',
  'recovery',
  'perflogs',
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.bridge',
  '.agents',
  '.sessions'
]);

export function isForbiddenMediaMountTarget(absDir) {
  if (typeof absDir !== 'string' || !absDir.trim() || !path.isAbsolute(absDir) || absDir.includes('\0')) {
    return 'Absolute directory path required';
  }
  const normalized = path.resolve(absDir);
  const parsed = path.parse(normalized);
  if (normalized === parsed.root) {
    return 'Mounting an entire drive root is denied; select a specific media subfolder';
  }
  const relFromRoot = normalized.slice(parsed.root.length);
  const segments = relFromRoot.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  if (segments.length === 0) {
    return 'Mounting a root volume is denied';
  }
  for (const seg of segments) {
    if (FORBIDDEN_MOUNT_SEGMENTS.has(seg)) {
      return `Directory contains protected system or credential segment "${seg}"`;
    }
  }
  return null;
}

export async function loadMediaMounts(registryRoot) {
  const file = path.join(registryRoot, '.agents', 'media-mounts.json');
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const mounts = {};
    for (const [name, rec] of Object.entries(raw?.mounts || {})) {
      if (!isValidWorkspaceName(name) || !rec || typeof rec.path !== 'string') continue;
      if (isForbiddenMediaMountTarget(rec.path)) continue;
      mounts[name] = {
        name,
        path: path.resolve(rec.path),
        readOnly: true,
        label: typeof rec.label === 'string' ? rec.label.slice(0, 120) : name,
        addedAt: rec.addedAt || null
      };
    }
    return mounts;
  } catch {
    return {};
  }
}

export async function saveMediaMounts(registryRoot, mountsMap) {
  const dir = path.join(registryRoot, '.agents');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'media-mounts.json');
  const tmp = path.join(dir, `.media-mounts-${crypto.randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), mounts: mountsMap }, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

export async function registerReadOnlyMediaMount({ registryRoot, existingWorkspaces = {}, name, targetPath, label = '' }) {
  if (!isValidWorkspaceName(name)) {
    throw Error(`Invalid media mount name "${name}" (use 1..64 alphanumeric/underscore/hyphen chars)`);
  }
  if (systemWorkspaces.includes(name) || (existingWorkspaces[name] && existingWorkspaces[name] !== null)) {
    throw Error(`Mount name "${name}" conflicts with an existing workspace`);
  }
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) {
    throw Error('Media mount targetPath must be an absolute directory path');
  }
  const preCheckErr = isForbiddenMediaMountTarget(targetPath);
  if (preCheckErr) throw Error(`Media mount denied: ${preCheckErr}`);

  const lstat = await fs.lstat(targetPath);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw Error('Media mount targetPath must be a physical directory (symlinks/junctions denied)');
  }
  const realDir = await fs.realpath(targetPath);
  const realSt = await fs.lstat(realDir);
  if (realSt.isSymbolicLink() || !realSt.isDirectory()) {
    throw Error('Media mount resolved target must be a physical directory');
  }
  const postCheckErr = isForbiddenMediaMountTarget(realDir);
  if (postCheckErr) throw Error(`Media mount denied: ${postCheckErr}`);

  const mounts = await loadMediaMounts(registryRoot);
  mounts[name] = {
    name,
    path: realDir,
    readOnly: true,
    label: String(label || path.basename(realDir) || name).slice(0, 120),
    addedAt: new Date().toISOString()
  };
  await saveMediaMounts(registryRoot, mounts);
  await fs.mkdir(path.join(registryRoot, '.agents', 'vision-mounts', name), { recursive: true });
  return mounts[name];
}

export async function removeReadOnlyMediaMount({ registryRoot, name }) {
  const mounts = await loadMediaMounts(registryRoot);
  if (!mounts[name]) return { removed: false, name };
  delete mounts[name];
  await saveMediaMounts(registryRoot, mounts);
  return { removed: true, name };
}

// ---------------------------------------------------------------------------
// Warm Persistent Python Vision Worker Pool
// ---------------------------------------------------------------------------
let workerProc = null;
let workerStdoutBuf = '';
let workerReqSeq = 0;
let workerIdleTimer = null;
const pendingWorkerReqs = new Map();
const WORKER_IDLE_TIMEOUT_MS = 180_000;

function resetWorkerIdleTimer() {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    if (pendingWorkerReqs.size === 0) {
      shutdownVisionWorker();
    }
  }, WORKER_IDLE_TIMEOUT_MS);
  workerIdleTimer.unref?.();
}

export function shutdownVisionWorker() {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
  const proc = workerProc;
  workerProc = null;
  workerStdoutBuf = '';
  if (proc) {
    try { proc.stdin?.end(); } catch {}
    try { proc.kill(); } catch {}
  }
  for (const [, entry] of pendingWorkerReqs) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Vision worker shut down'));
  }
  pendingWorkerReqs.clear();
}

function handleWorkerStdoutChunk(chunk) {
  workerStdoutBuf += chunk.toString('utf8');
  const markerStart = '<<<MCP_VISION_DONE:';
  const markerEnd = '>>>';
  for (;;) {
    const sIdx = workerStdoutBuf.indexOf(markerStart);
    if (sIdx < 0) {
      if (workerStdoutBuf.length > 65536) workerStdoutBuf = workerStdoutBuf.slice(-16384);
      break;
    }
    const eIdx = workerStdoutBuf.indexOf(markerEnd, sIdx + markerStart.length);
    if (eIdx < 0) break;
    const rawJson = workerStdoutBuf.slice(sIdx + markerStart.length, eIdx);
    workerStdoutBuf = workerStdoutBuf.slice(eIdx + markerEnd.length);
    let parsed = null;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      continue;
    }
    const reqEntry = pendingWorkerReqs.get(String(parsed.id || ''));
    if (!reqEntry) continue;
    pendingWorkerReqs.delete(String(parsed.id || ''));
    clearTimeout(reqEntry.timer);
    if (parsed.ok) reqEntry.resolve(parsed.data);
    else reqEntry.reject(new Error(parsed.error || 'Vision worker request failed'));
  }
}

function ensureVisionWorker() {
  if (workerProc && !workerProc.killed && workerProc.exitCode === null) {
    return workerProc;
  }
  const pyBin = hostExecutables.python || 'python';
  const child = spawn(pyBin, ['-P', WORKER_SCRIPT, '--worker'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
  });
  child.unref?.();
  child.stdin?.unref?.();
  child.stdout?.unref?.();
  child.stderr?.unref?.();

  workerProc = child;
  workerStdoutBuf = '';
  child.stdout.on('data', handleWorkerStdoutChunk);
  child.stderr.on('data', () => {});
  const onExit = (code) => {
    if (workerProc === child) workerProc = null;
    for (const [, entry] of pendingWorkerReqs) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`Vision worker exited unexpectedly (code=${code})`));
    }
    pendingWorkerReqs.clear();
  };
  child.on('close', onExit);
  child.on('error', (err) => {
    if (workerProc === child) workerProc = null;
    for (const [, entry] of pendingWorkerReqs) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pendingWorkerReqs.clear();
  });
  return child;
}

export function callVisionWorker(payload, { timeoutMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = ensureVisionWorker();
    } catch (err) {
      reject(err);
      return;
    }
    const id = `vw_${++workerReqSeq}_${Date.now()}`;
    const timer = setTimeout(() => {
      pendingWorkerReqs.delete(id);
      reject(new Error(`Vision worker timed out after ${timeoutMs}ms on cmd=${payload?.cmd}`));
    }, Math.max(1000, timeoutMs));
    timer.unref?.();
    // Ref stdout while an active call is in flight so Node waits for completion
    child.stdout?.ref?.();
    pendingWorkerReqs.set(id, {
      timer,
      resolve: (val) => {
        if (pendingWorkerReqs.size === 0) child.stdout?.unref?.();
        resetWorkerIdleTimer();
        resolve(val);
      },
      reject: (err) => {
        if (pendingWorkerReqs.size === 0) child.stdout?.unref?.();
        resetWorkerIdleTimer();
        reject(err);
      }
    });
    try {
      child.stdin.write(JSON.stringify({ ...payload, id }) + '\n', 'utf8');
    } catch (err) {
      clearTimeout(timer);
      pendingWorkerReqs.delete(id);
      if (pendingWorkerReqs.size === 0) child.stdout?.unref?.();
      reject(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Non-Polluting Disk Telemetry & Decision Cache
// ---------------------------------------------------------------------------
const inMemoryTelemetryCaches = new Map();

export function resolveVisionStateDir({ root, registryRoot, workspaceName = 'default', isReadOnlyMount = false }) {
  if (isReadOnlyMount) {
    const baseReg = registryRoot || root;
    return path.join(baseReg, '.agents', 'vision-mounts', workspaceName || 'mount');
  }
  return path.join(root, '.agents', 'vision');
}

async function loadJsonCache(filePath) {
  if (inMemoryTelemetryCaches.has(filePath)) return inMemoryTelemetryCaches.get(filePath);
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      inMemoryTelemetryCaches.set(filePath, parsed);
      return parsed;
    }
  } catch {}
  const fresh = {};
  inMemoryTelemetryCaches.set(filePath, fresh);
  return fresh;
}

async function persistJsonCache(filePath, obj, maxKeys = 4000) {
  const keys = Object.keys(obj);
  if (keys.length > maxKeys) {
    const drop = keys.length - maxKeys;
    for (let i = 0; i < drop; i++) delete obj[keys[i]];
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(obj), 'utf8');
  try {
    await fs.rename(tmp, filePath);
  } catch {
    await fs.copyFile(tmp, filePath).catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

function makeTelemetryCacheKey(relPath, stat) {
  return `${String(relPath).replaceAll('\\', '/')}::${stat.size}::${Math.trunc(stat.mtimeMs)}`;
}

export function compactTelemetryForReadPayload(tele) {
  if (!tele || !tele.ok) return null;
  const out = {
    width: tele.width,
    height: tele.height,
    megapixels: tele.megapixels,
    aspectRatio: tele.aspectRatio,
    format: tele.format,
    hasAlpha: tele.hasAlpha,
    ...(tele.hasAlpha ? { alphaCoverage: tele.alphaCoverage } : {}),
    pHash: tele.pHash,
    dHash: tele.dHash,
    sharpnessScore: tele.sharpnessScore,
    ...(tele.neuralAvaScore !== null && tele.neuralAvaScore !== undefined ? { neuralAvaScore: tele.neuralAvaScore } : {}),
    contentTypeHint: tele.contentTypeHint,
    hasTextLikely: tele.hasTextLikely,
    qualityFlags: tele.qualityFlags || [],
    dominantColors: (tele.dominantColors || []).slice(0, 5),
    saliencyRoi: tele.saliencyRoi,
    ...(tele.exif ? { exif: tele.exif } : {})
  };
  return out;
}

export async function getQuickImageTelemetry(absPath, { relPath = '', stat = null, stateDir = '' } = {}) {
  try {
    const st = stat || await fs.stat(absPath);
    const cacheFile = stateDir ? path.join(stateDir, 'telemetry-cache.json') : '';
    const key = makeTelemetryCacheKey(relPath || path.basename(absPath), st);
    let cacheObj = null;
    if (cacheFile) {
      cacheObj = await loadJsonCache(cacheFile);
      if (cacheObj[key]) return cacheObj[key];
    }
    const tele = await callVisionWorker({ cmd: 'telemetry', path: absPath, includeSha256: st.size <= 16 * 1024 * 1024 }, { timeoutMs: 12000 });
    if (tele?.ok && cacheObj && cacheFile) {
      cacheObj[key] = tele;
      void persistJsonCache(cacheFile, cacheObj, 4000).catch(() => {});
    }
    return tele?.ok ? tele : null;
  } catch {
    return null;
  }
}

export async function renderPrecisionImageView(opts) {
  const defaultTimeout = opts?.viewMode === 'contact_sheet'
    ? Number(process.env.BRIDGE_VISION_CONTACT_SHEET_TIMEOUT_MS || 45000)
    : Number(process.env.BRIDGE_VISION_RENDER_TIMEOUT_MS || 28000);
  const timeoutMs = Number.isFinite(Number(opts?.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : defaultTimeout;
  return callVisionWorker({ cmd: 'render_view', ...opts }, { timeoutMs });
}

// ---------------------------------------------------------------------------
// Perceptual Hashing & Burst Clustering Utilities
// ---------------------------------------------------------------------------
export function hammingDistanceHex64(hexA, hexB) {
  if (!hexA || !hexB || hexA.length !== 16 || hexB.length !== 16) return 64;
  try {
    let x = BigInt('0x' + hexA) ^ BigInt('0x' + hexB);
    let dist = 0;
    while (x > 0n) {
      x &= x - 1n;
      dist++;
    }
    return dist;
  } catch {
    return 64;
  }
}

async function collectVisionMediaPaths({ root, paths, glob, dir, maxFiles = 2000, jailedPath }) {
  const collected = [];
  const skipDirRe = /^(?:\.agents|\.git|\.bridge|\.sessions|\.artifacts|node_modules|__pycache__|_curated.*)$/i;

  if (Array.isArray(paths) && paths.length > 0) {
    for (const p of paths) {
      if (collected.length >= maxFiles) break;
      const cleanRel = String(p || '').replaceAll('\\', '/').replace(/^\.\//, '');
      const abs = await jailedPath(root, cleanRel);
      const st = await fs.stat(abs);
      if (st.isFile() && VISION_IMAGE_EXTS.has(path.extname(cleanRel).toLowerCase())) {
        collected.push({ relPath: cleanRel, absPath: abs, stat: st });
      }
    }
    return collected;
  }

  if (typeof glob === 'string' && glob.trim()) {
    const { findWorkspaceFiles } = await import('../ide/search-subprocess.mjs');
    const found = await findWorkspaceFiles({ root, pattern: glob.trim(), maxFiles: Math.min(maxFiles, 2000), checkPath: jailedPath });
    for (const rel of found.paths || []) {
      if (collected.length >= maxFiles) break;
      const ext = path.extname(rel).toLowerCase();
      if (!VISION_IMAGE_EXTS.has(ext)) continue;
      if (/(?:^|\/)vision_(?:sheet|curation)_/i.test(rel)) continue;
      try {
        const abs = await jailedPath(root, rel);
        const st = await fs.stat(abs);
        if (st.isFile()) collected.push({ relPath: rel.replaceAll('\\', '/'), absPath: abs, stat: st });
      } catch {}
    }
    return collected;
  }

  const startRel = typeof dir === 'string' && dir.trim() && dir.trim() !== '.' ? dir.trim().replaceAll('\\', '/').replace(/^\/+/, '') : '.';
  const startAbs = await jailedPath(root, startRel);
  const queue = [{ rel: startRel === '.' ? '' : startRel, abs: startAbs, depth: 0 }];

  while (queue.length > 0 && collected.length < maxFiles) {
    const cur = queue.shift();
    let entries = [];
    try {
      entries = await fs.readdir(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (collected.length >= maxFiles) break;
      if (ent.isSymbolicLink()) continue;
      const childRel = cur.rel ? `${cur.rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (skipDirRe.test(ent.name) || cur.depth >= 6) continue;
        try {
          const childAbs = await jailedPath(root, childRel);
          queue.push({ rel: childRel, abs: childAbs, depth: cur.depth + 1 });
        } catch {}
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!VISION_IMAGE_EXTS.has(ext)) continue;
        if (/^vision_(?:sheet|curation)_/i.test(ent.name)) continue;
        try {
          const childAbs = await jailedPath(root, childRel);
          const st = await fs.stat(childAbs);
          if (st.isFile()) collected.push({ relPath: childRel, absPath: childAbs, stat: st });
        } catch {}
      }
    }
  }
  return collected;
}

function buildXmpSidecarXml({ category, rating = 3, label = 'Pick', tags = [], ocrSnippet = '', sharpnessScore = 0 }) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const allTags = [...new Set([category, ...tags].filter(Boolean))];
  const tagItems = allTags.map((t) => `          <rdf:li>${esc(t)}</rdf:li>`).join('\n');
  return [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '    <rdf:Description rdf:about=""',
    '      xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
    '      xmlns:dc="http://purl.org/dc/elements/1.1/"',
    `      xmp:CreatorTool="Computer MCP Vision Engine v2.0"`,
    `      xmp:Rating="${Math.max(1, Math.min(5, Math.round(rating)))}"`,
    `      xmp:Label="${esc(label)}">`,
    '      <dc:subject>',
    '        <rdf:Bag>',
    tagItems,
    '        </rdf:Bag>',
    '      </dc:subject>',
    ocrSnippet ? `      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${esc(ocrSnippet.slice(0, 400))} (sharpness=${sharpnessScore})</rdf:li></rdf:Alt></dc:description>` : '',
    '    </rdf:Description>',
    '  </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>\n'
  ].filter(Boolean).join('\n');
}

async function computeFileSha256(absPath) {
  const buf = await fs.readFile(absPath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length
  };
}

// ---------------------------------------------------------------------------
// Main Unified Vision Operation Dispatcher
// ---------------------------------------------------------------------------
export async function runVisionOperation({
  action = 'inspect',
  root,
  registryRoot = root,
  workspaceName = 'default',
  isReadOnlyMount = false,
  workspaces = {},
  jailedPath,
  approve = async () => true,
  recordRecentMedia = null,
  decisionClassifier = classifyMediaWithDecision,
  decisionAuditor = runDecisionAuditFile,
  decisionRanker = runDecisionRankCandidates,
  apiKey = '',
  args = {}
} = {}) {
  const act = String(action || args.vision || args.action || 'inspect').trim().toLowerCase();
  const stateDir = resolveVisionStateDir({ root, registryRoot, workspaceName, isReadOnlyMount });
  await fs.mkdir(stateDir, { recursive: true });

  // 1. Read-Only Media Mount Management
  if (act === 'mount_list') {
    const mounts = await loadMediaMounts(registryRoot);
    return { ok: true, action: 'mount_list', mounts: Object.values(mounts) };
  }
  if (act === 'mount_add') {
    const mountName = String(args.mountName || args.name || '').trim();
    const mountPath = String(args.mountPath || args.targetPath || args.dir || '').trim();
    if (!mountName || !mountPath) throw Error('mount_add requires mountName and absolute mountPath');
    if (!await approve(`Mount external directory "${mountPath}" as read-only media mount "${mountName}"`)) {
      throw Error('Owner denied read-only media mount');
    }
    const created = await registerReadOnlyMediaMount({
      registryRoot,
      existingWorkspaces: workspaces,
      name: mountName,
      targetPath: mountPath,
      label: args.label || ''
    });
    return { ok: true, action: 'mount_add', mount: created };
  }
  if (act === 'mount_remove') {
    const mountName = String(args.mountName || args.name || '').trim();
    if (!mountName) throw Error('mount_remove requires mountName');
    if (!await approve(`Remove read-only media mount "${mountName}"`)) {
      throw Error('Owner denied mount_remove');
    }
    const res = await removeReadOnlyMediaMount({ registryRoot, name: mountName });
    return { ok: true, action: 'mount_remove', ...res };
  }

  // 2. Deep High-Precision Single or Multi-Image Inspection (`inspect`)
  if (act === 'inspect') {
    const targets = await collectVisionMediaPaths({
      root,
      paths: args.paths || (args.path ? [args.path] : undefined),
      glob: args.glob,
      dir: (!args.path && !args.paths && !args.glob) ? (args.dir || '.') : undefined,
      maxFiles: Math.min(Number(args.limit) || 16, 64),
      jailedPath
    });
    if (targets.length === 0) {
      throw Error('No matching image files found to inspect');
    }
    const resolvedKey = resolveGeminiApiKey(apiKey);
    const results = [];
    for (const item of targets) {
      const tele = await getQuickImageTelemetry(item.absPath, { relPath: item.relPath, stat: item.stat, stateDir });
      const wantOcr = args.ocr === true || (args.ocr !== false && Boolean(tele?.hasTextLikely));
      let ocr = null;
      if (wantOcr) {
        ocr = await callVisionWorker({ cmd: 'ocr', path: item.absPath, preferVietnamese: true }, { timeoutMs: 22000 });
      }
      let decisionAudit = null;
      const wantDecision = args.decisionVerify === true || (args.decisionVerify !== false && args.qaGate === true && Boolean(resolvedKey));
      if (wantDecision && (resolvedKey || decisionAuditor !== runDecisionAuditFile)) {
        try {
          decisionAudit = await decisionAuditor(item.absPath, {
            preset: 'visual:qa',
            stepGoal: args.goal || '',
            resolution: 'high',
            apiKey: resolvedKey,
            timeoutMs: 20000
          });
        } catch (err) {
          decisionAudit = { ok: false, error: err.message };
        }
      }
      const recommendedRois = [
        ...(tele?.saliencyRoi ? [{ kind: 'salient_subject', crop: tele.saliencyRoi }] : []),
        ...(ocr?.autoRois || [])
      ];
      results.push({
        path: item.relPath,
        workspace: workspaceName,
        readOnlyMount: isReadOnlyMount,
        telemetry: compactTelemetryForReadPayload(tele) || tele,
        ocr: ocr ? {
          engine: ocr.engine,
          lineCount: ocr.lineCount,
          charCount: ocr.charCount,
          avgConfidence: ocr.avgConfidence,
          fullText: ocr.fullText,
          blocks: (ocr.blocks || []).slice(0, 80)
        } : null,
        decisionAudit: decisionAudit ? {
          ok: decisionAudit.ok,
          score: decisionAudit.score,
          grade: decisionAudit.grade,
          passed: decisionAudit.passed,
          status: decisionAudit.status,
          failedChecks: decisionAudit.failedChecks
        } : null,
        recommendedRois,
        roiReadHint: recommendedRois[0]
          ? `Pass read_file({ path: "${item.relPath}", workspace: "${workspaceName}", viewMode: "roi", crop: ${JSON.stringify(recommendedRois[0].crop)} }) for 1:1 native pixel inspection.`
          : undefined
      });
    }
    return {
      ok: true,
      action: 'inspect',
      workspace: workspaceName,
      count: results.length,
      items: results.length === 1 ? undefined : results,
      ...(results.length === 1 ? results[0] : {})
    };
  }

  // 3. Numbered Multi-Image Contact Sheet (`contact_sheet`)
  if (act === 'contact_sheet') {
    const allTargets = await collectVisionMediaPaths({
      root,
      paths: args.paths || (args.path ? [args.path] : undefined),
      glob: args.glob,
      dir: (!args.path && !args.paths && !args.glob) ? (args.dir || '.') : undefined,
      maxFiles: 500,
      jailedPath
    });
    if (allTargets.length === 0) throw Error('No images matched for contact_sheet');
    const offset = Math.max(0, Number(args.offset) || 0);
    const grid = ['2x2', '3x3', '4x4', '5x5'].includes(args.grid) ? args.grid : (allTargets.length - offset <= 16 ? '4x4' : '5x5');
    const cap = grid === '2x2' ? 4 : grid === '3x3' ? 9 : grid === '5x5' ? 25 : 16;
    const pageTargets = allTargets.slice(offset, offset + cap);
    const labels = Object.fromEntries(pageTargets.map((t) => [t.absPath, t.relPath]));

    const sheetId = `${Date.now().toString(36)}_${offset}`;
    let sheetRelPath = null;
    let sheetAbsPath = null;
    if (!isReadOnlyMount) {
      sheetRelPath = `renders/vision_sheet_${sheetId}.webp`;
      sheetAbsPath = path.join(root, 'renders', `vision_sheet_${sheetId}.webp`);
    } else {
      sheetAbsPath = path.join(stateDir, 'sheets', `vision_sheet_${sheetId}.webp`);
    }

    const rendered = await renderPrecisionImageView({
      viewMode: 'contact_sheet',
      paths: pageTargets.map((t) => t.absPath),
      labels,
      grid,
      outPath: sheetAbsPath,
      maxBytes: Number(args.maxBytes) || 46000,
      title: args.title || `${workspaceName} [${offset + 1}..${offset + pageTargets.length} of ${allTargets.length}]`
    });

    const mappedItems = (rendered.items || []).map((it, idx) => ({
      ...it,
      path: pageTargets[idx]?.relPath || it.label
    }));

    let scopedMedia = undefined;
    if (sheetRelPath && recordRecentMedia && fsSync.existsSync(sheetAbsPath)) {
      const st = await fs.stat(sheetAbsPath);
      const buf = await fs.readFile(sheetAbsPath);
      await recordRecentMedia({
        path: sheetRelPath,
        filename: sheetAbsPath,
        workspace: workspaceName,
        mimeType: 'image/webp',
        size: st.size,
        dataBuf: buf,
        tool: 'media_vision'
      });
      scopedMedia = `[LOCAL_MEDIA:image|${sheetRelPath}?ws=${encodeURIComponent(workspaceName)}]`;
    }

    return {
      ok: true,
      action: 'contact_sheet',
      workspace: workspaceName,
      grid: rendered.grid,
      offset,
      totalMatched: allTargets.length,
      renderedCount: mappedItems.length,
      hasMore: offset + mappedItems.length < allTargets.length,
      nextOffset: offset + mappedItems.length < allTargets.length ? offset + mappedItems.length : null,
      sheetPath: sheetRelPath,
      scopedMedia,
      mimeType: rendered.mime || 'image/webp',
      width: rendered.width,
      height: rendered.height,
      items: mappedItems,
      ...(args.includeBase64 !== false ? { b64Data: rendered.b64 } : {})
    };
  }

  // 4. Quantitative + Multimodal A/B Candidate Comparison (`compare`)
  if (act === 'compare') {
    const rawPaths = args.paths || [];
    if (!Array.isArray(rawPaths) || rawPaths.length < 2) {
      throw Error('compare requires paths: [pathA, pathB, ...] (at least 2 images)');
    }
    const resolved = [];
    for (const rp of rawPaths.slice(0, 8)) {
      const cleanRel = String(rp || '').replaceAll('\\', '/');
      const abs = await jailedPath(root, cleanRel);
      resolved.push({ relPath: cleanRel, absPath: abs });
    }
    const pairMetrics = await callVisionWorker({
      cmd: 'compare',
      pathA: resolved[0].absPath,
      pathB: resolved[1].absPath
    }, { timeoutMs: 20000 });

    let decisionRanking = null;
    const resolvedKey = resolveGeminiApiKey(apiKey);
    if (args.decisionVerify !== false && (resolvedKey || decisionRanker !== runDecisionRankCandidates)) {
      try {
        decisionRanking = await decisionRanker(
          resolved.map((r) => r.absPath),
          {
            preset: 'visual:qa',
            stepGoal: args.goal || '',
            resolution: 'high',
            apiKey: resolvedKey
          }
        );
      } catch (err) {
        decisionRanking = { ok: false, error: err.message };
      }
    }

    const compareMediaTag = !isReadOnlyMount
      ? `[LOCAL_MEDIA:compare|${resolved[0].relPath}|${resolved[1].relPath}?ws=${encodeURIComponent(workspaceName)}]`
      : undefined;

    return {
      ok: true,
      action: 'compare',
      workspace: workspaceName,
      candidates: resolved.map((r) => r.relPath),
      pairForensics: {
        exactByteMatch: pairMetrics.exactByteMatch,
        ssim: pairMetrics.ssim,
        meanDeltaE: pairMetrics.meanDeltaE,
        p95DeltaE: pairMetrics.p95DeltaE,
        pHashHamming: pairMetrics.pHashHamming,
        sharpnessDelta: pairMetrics.sharpnessDelta,
        neuralAvaDelta: pairMetrics.neuralAvaDelta,
        maxDiffRoi: pairMetrics.maxDiffRoi
      },
      decisionRanking,
      compareMediaTag
    };
  }

  // 5. Phase 1: Transactional Read-Only Curation & Sorting Plan (`curate_plan`)
  if (act === 'curate_plan') {
    const targets = await collectVisionMediaPaths({
      root,
      paths: args.paths,
      glob: args.glob,
      dir: args.dir || '.',
      maxFiles: Math.min(Number(args.limit) || 1000, 5000),
      jailedPath
    });
    if (targets.length === 0) throw Error('No images found to curate');

    const categories = Array.isArray(args.categories) && args.categories.length >= 2
      ? args.categories.map((c) => String(c).trim()).filter(Boolean)
      : ['documents_receipts', 'ui_screenshots', 'diagrams_charts', 'portraits_people', 'photos_scenes', 'design_assets'];

    const cacheFile = path.join(stateDir, 'telemetry-cache.json');
    const teleCache = await loadJsonCache(cacheFile);
    const teleByRel = new Map();
    const uncached = [];

    for (const item of targets) {
      const ck = makeTelemetryCacheKey(item.relPath, item.stat);
      if (teleCache[ck]) {
        teleByRel.set(item.relPath, teleCache[ck]);
      } else {
        uncached.push({ ...item, cacheKey: ck });
      }
    }

    // Batch compute uncached telemetry in chunks of 24 via warm worker
    for (let i = 0; i < uncached.length; i += 24) {
      const chunk = uncached.slice(i, i + 24);
      const batchOut = await callVisionWorker({
        cmd: 'telemetry',
        paths: chunk.map((c) => c.absPath),
        includeSha256: true
      }, { timeoutMs: 25000 });
      for (let j = 0; j < chunk.length; j++) {
        const tRes = batchOut?.items?.[j];
        if (tRes?.ok) {
          teleCache[chunk[j].cacheKey] = tRes;
          teleByRel.set(chunk[j].relPath, tRes);
        }
      }
    }
    if (uncached.length > 0) {
      await persistJsonCache(cacheFile, teleCache, 5000).catch(() => {});
    }

    // Exact SHA-256 duplicate & perceptual burst clustering (pHash Hamming <= threshold)
    const burstHamming = Number.isSafeInteger(args.burstHammingThreshold) ? args.burstHammingThreshold : 6;
    const quarantineDefects = args.quarantineDefects !== false;
    const seenSha = new Map();
    const burstClusters = []; // [{ id, heroRel, members: [relPath] }]
    const itemMeta = new Map();

    for (const item of targets) {
      const tele = teleByRel.get(item.relPath);
      if (!tele) continue;
      const heroScore = Number(((0.55 * (tele.sharpnessScore || 50)) + (0.45 * (tele.neuralAvaScore ?? tele.sharpnessScore ?? 50))).toFixed(2));
      const rec = {
        relPath: item.relPath,
        absPath: item.absPath,
        sha256: tele.sha256,
        fileSize: tele.fileSize || item.stat.size,
        width: tele.width,
        height: tele.height,
        pHash: tele.pHash,
        sharpnessScore: tele.sharpnessScore,
        neuralAvaScore: tele.neuralAvaScore,
        heroScore,
        qualityFlags: tele.qualityFlags || [],
        contentTypeHint: tele.contentTypeHint,
        hasTextLikely: tele.hasTextLikely,
        duplicateOf: null,
        burstClusterId: null,
        isBurstHero: true
      };

      if (tele.sha256 && seenSha.has(tele.sha256)) {
        rec.duplicateOf = seenSha.get(tele.sha256);
        rec.isBurstHero = false;
      } else {
        if (tele.sha256) seenSha.set(tele.sha256, item.relPath);
        // Match against existing burst clusters
        let matchedCluster = null;
        for (const cl of burstClusters) {
          if (hammingDistanceHex64(tele.pHash, cl.anchorPhash) <= burstHamming) {
            matchedCluster = cl;
            break;
          }
        }
        if (matchedCluster) {
          rec.burstClusterId = matchedCluster.id;
          matchedCluster.members.push(rec);
        } else {
          const clId = `burst_${burstClusters.length + 1}`;
          rec.burstClusterId = clId;
          burstClusters.push({ id: clId, anchorPhash: tele.pHash, members: [rec] });
        }
      }
      itemMeta.set(item.relPath, rec);
    }

    // Elect sharpest/highest-AVA hero frame within every multi-shot burst
    for (const cl of burstClusters) {
      if (cl.members.length <= 1) continue;
      cl.members.sort((a, b) => b.heroScore - a.heroScore);
      cl.members.forEach((m, idx) => {
        m.isBurstHero = idx === 0;
        if (idx > 0) m.burstHeroPath = cl.members[0].relPath;
      });
    }

    // Tier-1 Local / Mesh GPU Semantic Classification on primary non-duplicate items
    const primaryItems = [...itemMeta.values()].filter((m) => !m.duplicateOf);
    const teleByAbs = Object.fromEntries(primaryItems.map((m) => [m.absPath, teleByRel.get(m.relPath)]));
    let semOut = null;
    const wantPeerClip = args.meshGpu === true || (args.meshGpu !== false && !process.env.NODE_TEST_CONTEXT && primaryItems.length >= 16);
    if (wantPeerClip) {
      try {
        const dbFile = path.join(path.resolve(__dirname, '..', '..'), '.agents', 'dibridge.json');
        if (fsSync.existsSync(dbFile)) {
          const { callPeerMcp } = await import('../../dibridge.mjs');
          const peerItems = [];
          let peerOk = true;
          for (let i = 0; i < primaryItems.length; i += 8) {
            const slicePaths = primaryItems.slice(i, i + 8).map((m) => m.absPath);
            const thumbsOut = await callVisionWorker({ cmd: 'make_clip_thumbs', paths: slicePaths, size: 160 }, { timeoutMs: 12000 });
            const validThumbs = (thumbsOut?.items || []).filter((t) => t.b64);
            if (!validThumbs.length) continue;
            const reqB64 = Buffer.from(JSON.stringify({ cmd: 'semantic_classify_thumbs', thumbs: validThumbs, categories }), 'utf8').toString('base64');
            if (reqB64.length > 26000) { peerOk = false; break; }
            const pyRunner = 'import sys, json, base64, importlib.util; sp=importlib.util.spec_from_file_location("vw","src/eval/vision-worker.py"); m=importlib.util.module_from_spec(sp); sp.loader.exec_module(m); print(json.dumps(m.dispatch_request(json.loads(base64.b64decode(sys.argv[1]).decode("utf-8")))))';
            const peerRes = await callPeerMcp('dsh_exec', {
              workspace: 'mcp',
              executable: 'python',
              args: ['-P', '-c', pyRunner, reqB64]
            }, 22000).catch(() => null);
            const rawTxt = peerRes?.raw?.result?.content?.[0]?.text || '';
            const execObj = rawTxt ? JSON.parse(rawTxt.split('\n\n---\n')[0]) : null;
            const clipObj = (execObj?.exitCode === 0 && execObj?.stdout) ? JSON.parse(execObj.stdout.trim().split(/\r?\n/).pop()) : null;
            if (clipObj?.ok && Array.isArray(clipObj.items)) {
              peerItems.push(...clipObj.items);
            } else {
              peerOk = false;
              break;
            }
          }
          if (peerOk && peerItems.length > 0) {
            semOut = { ok: true, engine: 'peer_open_clip', items: peerItems };
          }
        }
      } catch {}
    }
    if (!semOut?.ok) {
      semOut = await callVisionWorker({
        cmd: 'semantic_classify',
        paths: primaryItems.map((m) => m.absPath),
        categories,
        telemetryByPath: teleByAbs
      }, { timeoutMs: 25000 });
    }

    const semByAbs = new Map((semOut?.items || []).map((s) => [s.path, s]));

    // Tier-2 Out-of-Band `gemini-decision-2` Auto-Escalation for Borderline Items
    const resolvedKey = resolveGeminiApiKey(apiKey);
    const allowEscalation = args.autoEscalateDecision !== false && (Boolean(resolvedKey) || decisionClassifier !== classifyMediaWithDecision);
    const maxEscalations = Math.max(0, Math.min(Number(args.maxDecisionEscalations ?? 32), 120));
    const decisionCacheFile = path.join(stateDir, 'decision-cache.json');
    const decisionCache = await loadJsonCache(decisionCacheFile);
    const catsSig = crypto.createHash('sha1').update(categories.join('|')).digest('hex').slice(0, 12);

    const borderlineQueue = [];
    for (const m of primaryItems) {
      const sem = semByAbs.get(m.absPath) || {};
      m.category = sem.category || categories[0];
      m.confidence = sem.confidence ?? 0.6;
      m.top2Margin = sem.top2Margin ?? 0.1;
      m.classificationEngine = sem.engine || 'optical_heuristic_v14';
      m.borderline = Boolean(sem.borderline);

      const severeDefect = m.qualityFlags.some((f) => ['BLURRY_OUT_OF_FOCUS', 'MOTION_BLUR', 'WRONG_FOCUS'].includes(f));
      if (quarantineDefects && severeDefect) {
        m.assignedBucket = '_review_defects';
        m.triageLabel = 'Reject';
        m.starRating = 1;
        continue;
      }
      if (!m.isBurstHero) {
        m.assignedBucket = '_burst_alternates';
        m.triageLabel = 'Review';
        m.starRating = 3;
        continue;
      }
      if (m.borderline && allowEscalation && borderlineQueue.length < maxEscalations) {
        borderlineQueue.push(m);
      }
      m.assignedBucket = m.category;
      m.triageLabel = 'Pick';
      m.starRating = m.heroScore >= 82 ? 5 : m.heroScore >= 68 ? 4 : 3;
    }

    let decisionEscalatedCount = 0;
    let decisionCacheDirty = false;
    // Process escalations with bounded concurrency = 4
    for (let i = 0; i < borderlineQueue.length; i += 4) {
      const batch = borderlineQueue.slice(i, i + 4);
      await Promise.all(batch.map(async (m) => {
        const dKey = m.sha256 ? `${m.sha256}::${catsSig}` : '';
        if (dKey && decisionCache[dKey]) {
          const cachedDec = decisionCache[dKey];
          m.category = cachedDec.category;
          m.assignedBucket = cachedDec.isUnusable && quarantineDefects ? '_review_defects' : cachedDec.category;
          m.confidence = cachedDec.confidence;
          m.top2Margin = cachedDec.top2Margin;
          m.classificationEngine = 'gemini-decision-2(cached)';
          m.borderline = false;
          decisionEscalatedCount++;
          return;
        }
        try {
          let ocrSnippet = '';
          if (m.hasTextLikely) {
            const ocrQuick = await callVisionWorker({ cmd: 'ocr', path: m.absPath, maxBlocks: 24, preferVietnamese: true }, { timeoutMs: 12000 }).catch(() => null);
            ocrSnippet = ocrQuick?.fullText || '';
          }
          const dec = await decisionClassifier(m.absPath, {
            categories,
            categoryDescriptions: args.categoryDescriptions || {},
            contextHint: args.goal || '',
            ocrSnippet,
            resolution: 'medium',
            apiKey: resolvedKey,
            timeoutMs: 18000
          });
          if (dec?.ok && dec.category) {
            m.category = dec.category;
            m.assignedBucket = dec.isUnusable && quarantineDefects ? '_review_defects' : dec.category;
            m.confidence = dec.confidence;
            m.top2Margin = dec.top2Margin;
            m.classificationEngine = 'gemini-decision-2';
            m.borderline = false;
            decisionEscalatedCount++;
            if (dKey) {
              decisionCache[dKey] = {
                category: dec.category,
                confidence: dec.confidence,
                top2Margin: dec.top2Margin,
                isUnusable: Boolean(dec.isUnusable)
              };
              decisionCacheDirty = true;
            }
          }
        } catch {}
      }));
    }
    if (decisionCacheDirty) {
      await persistJsonCache(decisionCacheFile, decisionCache, 1500).catch(() => {});
    }

    // Finalize exact duplicate buckets & aggregate summary counts
    const bucketCounts = {};
    const assignments = [];
    for (const item of targets) {
      const m = itemMeta.get(item.relPath);
      if (!m) continue;
      if (m.duplicateOf) {
        m.assignedBucket = '_duplicates';
        m.triageLabel = 'Reject';
        m.starRating = 1;
        m.category = 'duplicate';
        m.confidence = 1.0;
      }
      bucketCounts[m.assignedBucket] = (bucketCounts[m.assignedBucket] || 0) + 1;
      assignments.push({
        path: m.relPath,
        sha256: m.sha256,
        bytes: m.fileSize,
        width: m.width,
        height: m.height,
        pHash: m.pHash,
        bucket: m.assignedBucket,
        category: m.category,
        confidence: m.confidence,
        engine: m.classificationEngine,
        sharpnessScore: m.sharpnessScore,
        neuralAvaScore: m.neuralAvaScore,
        heroScore: m.heroScore,
        starRating: m.starRating,
        triageLabel: m.triageLabel,
        qualityFlags: m.qualityFlags,
        duplicateOf: m.duplicateOf,
        burstClusterId: m.burstClusterId,
        isBurstHero: m.isBurstHero,
        burstHeroPath: m.burstHeroPath || null
      });
    }

    const planId = `vp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const previewSample = assignments.slice(0, 16);
    let previewSheetRel = null;
    let previewSheetAbs = !isReadOnlyMount
      ? path.join(root, 'renders', `vision_curation_${planId}_sheet.webp`)
      : path.join(stateDir, 'sheets', `vision_curation_${planId}_sheet.webp`);
    if (!isReadOnlyMount) previewSheetRel = `renders/vision_curation_${planId}_sheet.webp`;

    let scopedMedia = undefined;
    try {
      const sheetLabels = Object.fromEntries(previewSample.map((a) => [path.join(root, a.path), `[${a.bucket}] ${path.posix.basename(a.path)}`]));
      await renderPrecisionImageView({
        viewMode: 'contact_sheet',
        paths: previewSample.map((a) => path.join(root, a.path)),
        labels: sheetLabels,
        grid: previewSample.length <= 9 ? '3x3' : '4x4',
        outPath: previewSheetAbs,
        title: `Curation Plan ${planId} (${assignments.length} files)`
      });
      if (previewSheetRel && recordRecentMedia && fsSync.existsSync(previewSheetAbs)) {
        const st = await fs.stat(previewSheetAbs);
        const buf = await fs.readFile(previewSheetAbs);
        await recordRecentMedia({
          path: previewSheetRel,
          filename: previewSheetAbs,
          workspace: workspaceName,
          mimeType: 'image/webp',
          size: st.size,
          dataBuf: buf,
          tool: 'media_vision'
        });
        scopedMedia = `[LOCAL_MEDIA:image|${previewSheetRel}?ws=${encodeURIComponent(workspaceName)}]`;
      }
    } catch {}

    const planObj = {
      planId,
      createdAt: new Date().toISOString(),
      sourceWorkspace: workspaceName,
      sourceRoot: root,
      isReadOnlyMount,
      totalFiles: assignments.length,
      categories,
      bucketCounts,
      decisionEscalatedCount,
      previewSheetPath: previewSheetRel,
      assignments
    };
    const plansDir = path.join(stateDir, 'plans');
    await fs.mkdir(plansDir, { recursive: true });
    await fs.writeFile(path.join(plansDir, `plan_${planId}.json`), JSON.stringify(planObj, null, 2) + '\n', 'utf8');

    return {
      ok: true,
      action: 'curate_plan',
      planId,
      workspace: workspaceName,
      readOnlyMount: isReadOnlyMount,
      totalScanned: assignments.length,
      bucketCounts,
      multiShotBurstsDetected: burstClusters.filter((c) => c.members.length > 1).length,
      exactDuplicatesDetected: bucketCounts._duplicates || 0,
      defectsQuarantined: bucketCounts._review_defects || 0,
      decisionEscalatedCount,
      previewSheetPath: previewSheetRel,
      scopedMedia,
      sampleAssignments: assignments.slice(0, 25),
      nextStepHint: `Review bucketCounts and previewSheetPath, then call curate_apply with planId="${planId}", outputDir="_curated" (or outputWorkspace), and mode="copy" | "xmp_sidecar" | "move".`
    };
  }

  // 6. Phase 2: Owner-Approved Transactional Apply with SHA-256 Undo Journal (`curate_apply`)
  if (act === 'curate_apply') {
    const planId = String(args.planId || '').trim();
    if (!planId || !/^vp_[a-z0-9_]+$/i.test(planId)) throw Error('Valid planId from curate_plan required');
    const planFile = path.join(stateDir, 'plans', `plan_${planId}.json`);
    if (!fsSync.existsSync(planFile)) throw Error(`Curation plan not found: ${planId}`);
    const planObj = JSON.parse(await fs.readFile(planFile, 'utf8'));

    const mode = String(args.mode || 'copy').toLowerCase();
    if (!['copy', 'xmp_sidecar', 'move', 'hardlink'].includes(mode)) {
      throw Error('Invalid curate_apply mode (expected copy, xmp_sidecar, move, or hardlink)');
    }
    if (isReadOnlyMount && mode === 'move') {
      throw Error('Cannot use mode="move" on a read-only media mount; use mode="copy" or "xmp_sidecar" into a writable destination workspace');
    }

    // Resolve destination root & directory
    let destRoot = root;
    let destIsJailedWorkspace = !isReadOnlyMount;
    if (args.outputWorkspace) {
      if (!workspaces[args.outputWorkspace]) throw Error(`Destination outputWorkspace "${args.outputWorkspace}" is not a writable workspace`);
      destRoot = workspaces[args.outputWorkspace];
      destIsJailedWorkspace = true;
    } else if (isReadOnlyMount) {
      throw Error('When curating a read-only media mount, pass outputWorkspace (a writable workspace name) for sorted output');
    }

    if (mode === 'hardlink' && destIsJailedWorkspace) {
      throw Error('mode="hardlink" is blocked inside jailed workspaces because bridge-fs denies nlink > 1 files; use mode="copy", "xmp_sidecar", or "move"');
    }

    const outRelBase = String(args.outputDir || '_curated').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '') || '_curated';
    const destBaseAbs = await jailedPath(destRoot, outRelBase, true);

    if (!await approve(`Apply media curation plan ${planId} (${planObj.totalFiles} items, mode=${mode}) -> ${outRelBase}`)) {
      throw Error('Owner denied curate_apply');
    }

    const includeQuarantine = args.includeQuarantine !== false;
    const ops = [];
    const createdDirs = new Set();

    const ensureTrackedDir = async (absD) => {
      let cur = destBaseAbs;
      if (!fsSync.existsSync(cur)) {
        await fs.mkdir(cur, { recursive: true });
        createdDirs.add(cur);
      }
      const rel = path.relative(destBaseAbs, absD);
      for (const seg of rel.split(path.sep).filter(Boolean)) {
        cur = path.join(cur, seg);
        if (!fsSync.existsSync(cur)) {
          await fs.mkdir(cur, { recursive: true });
          createdDirs.add(cur);
        }
      }
    };

    for (const item of planObj.assignments || []) {
      if (!includeQuarantine && String(item.bucket || '').startsWith('_')) continue;
      const srcAbs = await jailedPath(root, item.path, false);
      if (!fsSync.existsSync(srcAbs)) continue;

      const safeBucket = String(item.bucket || 'uncategorized').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const baseName = path.basename(item.path);
      const parsedName = path.parse(baseName);

      if (mode === 'xmp_sidecar') {
        const bucketDir = path.join(destBaseAbs, safeBucket);
        await ensureTrackedDir(bucketDir);
        const xmpRel = `${outRelBase}/${safeBucket}/${parsedName.name}.xmp`;
        const xmpAbs = await jailedPath(destRoot, xmpRel, true);
        const xml = buildXmpSidecarXml({
          category: item.category,
          rating: item.starRating,
          label: item.triageLabel,
          tags: item.qualityFlags,
          sharpnessScore: item.sharpnessScore
        });
        await fs.writeFile(xmpAbs, xml, 'utf8');
        const postHash = await computeFileSha256(xmpAbs);
        ops.push({
          op: 'xmp_sidecar',
          srcAbs,
          srcRel: item.path,
          dstAbs: xmpAbs,
          dstRel: xmpRel,
          sha256: postHash.sha256,
          bytes: postHash.bytes
        });
        continue;
      }

      const bucketDir = path.join(destBaseAbs, safeBucket);
      await ensureTrackedDir(bucketDir);
      let candidateName = baseName;
      let suffix = 1;
      while (fsSync.existsSync(path.join(bucketDir, candidateName))) {
        candidateName = `${parsedName.name}_${suffix++}${parsedName.ext}`;
      }
      const dstRel = `${outRelBase}/${safeBucket}/${candidateName}`;
      const dstAbs = await jailedPath(destRoot, dstRel, true);
      const preHash = item.sha256 ? { sha256: item.sha256, bytes: item.bytes } : await computeFileSha256(srcAbs);

      if (mode === 'copy') {
        await fs.copyFile(srcAbs, dstAbs);
      } else if (mode === 'move') {
        await jailedPath(root, item.path, true);
        try {
          await fs.rename(srcAbs, dstAbs);
        } catch {
          await fs.copyFile(srcAbs, dstAbs);
          const verifyMoved = await computeFileSha256(dstAbs);
          if (verifyMoved.sha256 !== preHash.sha256) {
            await fs.rm(dstAbs, { force: true });
            throw Error(`SHA-256 mismatch while moving ${item.path}`);
          }
          await fs.unlink(srcAbs);
        }
      } else if (mode === 'hardlink') {
        await fs.link(srcAbs, dstAbs);
      }

      const postHash = await computeFileSha256(dstAbs);
      if (preHash.sha256 && postHash.sha256 !== preHash.sha256) {
        throw Error(`Integrity verification failed after ${mode} on ${dstRel}`);
      }
      ops.push({
        op: mode,
        srcAbs,
        srcRel: item.path,
        dstAbs,
        dstRel,
        sha256: postHash.sha256,
        bytes: postHash.bytes
      });
    }

    const journalId = `vj_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const journalObj = {
      journalId,
      planId,
      mode,
      appliedAt: new Date().toISOString(),
      undoneAt: null,
      sourceWorkspace: workspaceName,
      sourceRoot: root,
      destRoot,
      outputDir: outRelBase,
      createdDirs: [...createdDirs],
      operations: ops
    };
    const journalsDir = path.join(stateDir, 'journals');
    await fs.mkdir(journalsDir, { recursive: true });
    await fs.writeFile(path.join(journalsDir, `journal_${journalId}.json`), JSON.stringify(journalObj, null, 2) + '\n', 'utf8');

    return {
      ok: true,
      action: 'curate_apply',
      journalId,
      planId,
      mode,
      outputDir: outRelBase,
      appliedCount: ops.length,
      undoHint: `Call curate_undo with journalId="${journalId}" to atomically revert all ${ops.length} operations.`
    };
  }

  // 7. Cryptographic 1-Click Rollback (`curate_undo`)
  if (act === 'curate_undo') {
    const journalId = String(args.journalId || '').trim();
    if (!journalId || !/^vj_[a-z0-9_]+$/i.test(journalId)) throw Error('Valid journalId required for curate_undo');
    const journalFile = path.join(stateDir, 'journals', `journal_${journalId}.json`);
    if (!fsSync.existsSync(journalFile)) throw Error(`Curation journal not found: ${journalId}`);
    const journalObj = JSON.parse(await fs.readFile(journalFile, 'utf8'));
    if (journalObj.undoneAt) {
      return { ok: true, action: 'curate_undo', journalId, alreadyUndoneAt: journalObj.undoneAt, restoredCount: 0 };
    }
    if (!await approve(`Undo media curation journal ${journalId} (${journalObj.operations?.length || 0} operations)`)) {
      throw Error('Owner denied curate_undo');
    }

    let restoredMoves = 0;
    let removedGenerated = 0;
    const skippedModified = [];

    for (const opRec of [...(journalObj.operations || [])].reverse()) {
      if (!fsSync.existsSync(opRec.dstAbs)) continue;
      const curHash = await computeFileSha256(opRec.dstAbs);
      if (opRec.sha256 && curHash.sha256 !== opRec.sha256 && !args.force) {
        skippedModified.push(opRec.dstRel);
        continue;
      }
      if (opRec.op === 'move') {
        await fs.mkdir(path.dirname(opRec.srcAbs), { recursive: true });
        if (fsSync.existsSync(opRec.srcAbs)) {
          skippedModified.push(opRec.srcRel);
          continue;
        }
        try {
          await fs.rename(opRec.dstAbs, opRec.srcAbs);
        } catch {
          await fs.copyFile(opRec.dstAbs, opRec.srcAbs);
          await fs.unlink(opRec.dstAbs);
        }
        restoredMoves++;
      } else {
        await fs.unlink(opRec.dstAbs);
        removedGenerated++;
      }
    }

    // Clean empty directories created by curate_apply (deepest first)
    const sortedDirs = [...(journalObj.createdDirs || [])].sort((a, b) => b.length - a.length);
    for (const d of sortedDirs) {
      try {
        const items = await fs.readdir(d);
        if (items.length === 0) await fs.rmdir(d);
      } catch {}
    }

    if (skippedModified.length === 0) {
      journalObj.undoneAt = new Date().toISOString();
      await fs.writeFile(journalFile, JSON.stringify(journalObj, null, 2) + '\n', 'utf8');
    }

    return {
      ok: skippedModified.length === 0,
      action: 'curate_undo',
      journalId,
      restoredMoves,
      removedGenerated,
      skippedModified
    };
  }

  throw Error(`Unsupported vision action "${act}" (valid: inspect, contact_sheet, compare, curate_plan, curate_apply, curate_undo, mount_list, mount_add, mount_remove)`);
}
