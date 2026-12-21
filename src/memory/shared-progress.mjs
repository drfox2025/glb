import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';

const DEFAULT_TTL_MS = 300000;
const MIN_TTL_MS = 5000;
const MAX_TTL_MS = 3600000;

export function normalizeWorkspaceRelPath(root, rawPath) {
  if (rawPath === undefined || rawPath === null) return rawPath;
  if (typeof rawPath !== 'string') return rawPath;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === '.') return '.';
  if (!path.isAbsolute(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  const rootAbs = path.resolve(root);
  let targetAbs = path.resolve(trimmed);
  if (process.platform === 'win32' && /^[A-Za-z]:/.test(rootAbs) && /^[A-Za-z]:/.test(targetAbs)) {
    if (rootAbs[0].toLowerCase() === targetAbs[0].toLowerCase()) {
      targetAbs = rootAbs[0] + targetAbs.slice(1);
    }
  }
  const rel = path.relative(rootAbs, targetAbs);
  if (rel === '') return '.';
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return rawPath;
}

function normalizeActorId(actor, fallback = 'cloud') {
  const s = typeof actor === 'string' && actor.trim() ? actor.trim().toLowerCase() : fallback;
  return s.slice(0, 64);
}

export function resolveSessionActorId(explicitActor, sessionKey = 'default', fallback = 'cloud') {
  if (typeof explicitActor === 'string' && explicitActor.trim()) {
    return normalizeActorId(explicitActor, fallback);
  }
  if (typeof sessionKey === 'string' && sessionKey.trim() && sessionKey.trim() !== 'default') {
    const slug = sessionKey.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8);
    if (slug) return normalizeActorId(`cloud-${slug}`, fallback);
  }
  return normalizeActorId(fallback);
}

export function normalizeLearnedItems(rawLearned, actor = 'cloud') {
  const normActor = normalizeActorId(actor);
  const list = Array.isArray(rawLearned) ? rawLearned : (rawLearned !== undefined && rawLearned !== null ? [rawLearned] : []);
  const out = [];
  for (const item of list.slice(0, 8)) {
    let kind = 'decision';
    let title = '';
    let reason = '';
    if (typeof item === 'string' && item.trim()) {
      const raw = item.trim();
      const kindMatch = raw.match(/^(decision|pitfall|convention)\s*:\s*(.+)$/i);
      const body = kindMatch ? kindMatch[2].trim() : raw;
      if (kindMatch) kind = kindMatch[1].toLowerCase();
      const splitMatch = body.match(/^([^—:\n]{3,120})\s*(?:—|--|:)\s*(.+)$/s);
      if (splitMatch) {
        title = splitMatch[1].trim();
        reason = splitMatch[2].trim();
      } else {
        title = body.slice(0, 96);
        reason = body;
      }
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (['decision', 'pitfall', 'convention'].includes(String(item.kind || '').toLowerCase())) {
        kind = String(item.kind).toLowerCase();
      }
      title = String(item.title || item.summary || item.reason || '').trim().slice(0, 120);
      reason = String(item.reason || item.summary || item.title || '').trim().slice(0, 600);
    }
    if (!title || !reason) continue;
    const id = 'lrn-' + createHash('sha256').update(`${kind}|${title.toLowerCase()}|${reason.toLowerCase()}`).digest('hex').slice(0, 12);
    out.push({ id, actor: normActor, kind, title, reason, createdAt: new Date().toISOString() });
  }
  return out;
}

function emptyState() {
  return {
    version: 1,
    updatedAt: null,
    activeClaims: [],
    releasedClaimIds: [],
    milestones: [],
    recentLearnings: [],
    latestHandoff: null,
    lastTouchByActor: {}
  };
}

function statePaths(root) {
  const dir = path.join(root, '.agents');
  return {
    dir,
    stateFile: path.join(dir, 'shared-progress.json'),
    eventsFile: path.join(dir, 'shared-events.jsonl')
  };
}

function pruneExpiredClaims(claims, nowMs = Date.now()) {
  if (!Array.isArray(claims)) return [];
  return claims.filter((c) => c && typeof c.expiresAt === 'number' && c.expiresAt > nowMs && Array.isArray(c.files) && c.files.length > 0);
}

export async function loadSharedProgress(root, nowMs = Date.now()) {
  const { stateFile } = statePaths(root);
  try {
    const raw = await fs.readFile(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    const state = {
      ...emptyState(),
      ...(parsed && typeof parsed === 'object' ? parsed : {})
    };
    state.activeClaims = pruneExpiredClaims(state.activeClaims, nowMs);
    return { exists: true, state };
  } catch {
    return { exists: false, state: emptyState() };
  }
}

const stateWriteQueues = new Map();
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function enqueueStateWrite(key, fn) {
  const prev = stateWriteQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  stateWriteQueues.set(key, next);
  return next.finally(() => {
    if (stateWriteQueues.get(key) === next) stateWriteQueues.delete(key);
  });
}

async function renameWithRetry(tmpFile, destFile, maxAttempts = 5) {
  const delays = [20, 40, 70, 110, 150];
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(tmpFile, destFile);
      return;
    } catch (err) {
      lastErr = err;
      if (!RETRYABLE_RENAME_CODES.has(err?.code) || attempt === maxAttempts - 1) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 25);
      await new Promise((r) => setTimeout(r, delays[attempt] + jitter));
    }
  }
  throw lastErr;
}

export async function saveSharedProgress(root, state, eventEntry = null) {
  const { dir, stateFile, eventsFile } = statePaths(root);
  const queueKey = process.platform === 'win32' ? path.resolve(stateFile).toLowerCase() : path.resolve(stateFile);
  return enqueueStateWrite(queueKey, async () => {
    await fs.mkdir(dir, { recursive: true });
    const nowIso = new Date().toISOString();
    const nextState = {
      ...state,
      version: 1,
      updatedAt: nowIso,
      activeClaims: pruneExpiredClaims(state.activeClaims, Date.now()),
      releasedClaimIds: [...new Set(Array.isArray(state.releasedClaimIds) ? state.releasedClaimIds.filter(Boolean) : [])].slice(-64),
      milestones: (state.milestones || []).slice(-24),
      recentLearnings: (state.recentLearnings || []).slice(-24)
    };
    const tmpFile = path.join(dir, `.shared-progress-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmpFile, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
      await renameWithRetry(tmpFile, stateFile);
    } catch (err) {
      await fs.unlink(tmpFile).catch(() => {});
      throw err;
    }

    if (eventEntry) {
      const line = JSON.stringify({ ts: nowIso, ...eventEntry }) + '\n';
      await fs.appendFile(eventsFile, line, 'utf8').catch(() => {});
    }
    return nextState;
  });
}

async function computeFileDigests(root, jailedPath, relFiles = []) {
  const digests = {};
  for (const rel of relFiles.slice(0, 16)) {
    try {
      const abs = jailedPath ? await jailedPath(root, rel) : path.resolve(root, rel);
      const st = await fs.stat(abs);
      if (st.isFile() && st.size <= 16 * 1024 * 1024) {
        const buf = await fs.readFile(abs);
        digests[rel] = createHash('sha256').update(buf).digest('hex').slice(0, 16);
      }
    } catch {}
  }
  return digests;
}

export async function checkSharedClaimConflicts({
  root,
  actor = 'cloud',
  parentActor = null,
  targetPaths = [],
  force = false,
  allowSameNodeAutoLease = false,
  localNode = '',
  nowMs = Date.now()
}) {
  if (force || !targetPaths.length) return { ok: true, conflicts: [] };
  const { exists, state } = await loadSharedProgress(root, nowMs);
  if (!exists || !state.activeClaims.length) return { ok: true, conflicts: [] };

  const normActor = normalizeActorId(actor);
  const normParent = parentActor ? normalizeActorId(parentActor, '') : '';
  const normLocalNode = typeof localNode === 'string' ? localNode.trim().toLowerCase() : '';
  const normTargets = targetPaths
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => normalizeWorkspaceRelPath(root, p));

  const conflicts = [];
  for (const claim of state.activeClaims) {
    if (claim.actor === normActor || (normParent && claim.actor === normParent)) continue;
    // Stateless Cloud Gemini turns mint a fresh UUID Mcp-Session-Id per HTTP turn (cloud-<8hex>);
    // allow superseding an implicit 90s autoLease from a prior stateless Cloud turn on the same node,
    // while keeping explicit claims, persistent session IDs, and cross-node claims strictly enforced.
    if (
      allowSameNodeAutoLease &&
      claim.autoLease === true &&
      /^cloud(?:-[a-f0-9]{8})?$/i.test(String(claim.actor || '')) &&
      /^cloud(?:-[a-f0-9]{8})?$/i.test(normActor) &&
      (!claim.node || !normLocalNode || String(claim.node).trim().toLowerCase() === normLocalNode)
    ) {
      continue;
    }
    const overlap = claim.files.filter((cf) => normTargets.includes(cf));
    if (overlap.length > 0) {
      conflicts.push({
        owner: claim.actor,
        ...(claim.node ? { node: claim.node } : {}),
        files: overlap,
        intent: claim.intent || '',
        expiresInSec: Math.max(1, Math.round((claim.expiresAt - nowMs) / 1000))
      });
    }
  }
  if (!conflicts.length) return { ok: true, conflicts: [] };
  const detail = conflicts
    .map((c) => `${c.files.join(', ')} claimed by "${c.owner}"${c.node ? ` on ${c.node}` : ''} (${c.intent || 'active edit'}, ${c.expiresInSec}s remaining)`)
    .join('; ');
  return {
    ok: false,
    conflicts,
    message: `${detail}. Coordinate via batch_action.shared_progress or pass shared_progress:{ force: true } to override.`
  };
}

export async function recordSharedAutoTouch({
  root,
  jailedPath,
  actor = 'cloud',
  node = null,
  touchedFiles = [],
  summary = '',
  testsPassed = null,
  exitCode = null,
  autoLeaseMs = 0
}) {
  const normActor = normalizeActorId(actor);
  const normFiles = [...new Set(touchedFiles.map((f) => normalizeWorkspaceRelPath(root, f)).filter(Boolean))];
  if (!normFiles.length) return null;

  const { state } = await loadSharedProgress(root);
  const nowMs = Date.now();
  for (const claim of state.activeClaims) {
    if (claim.actor === normActor && claim.files.some((cf) => normFiles.includes(cf))) {
      claim.expiresAt = Math.max(claim.expiresAt, nowMs + DEFAULT_TTL_MS);
    }
  }
  if (Number(autoLeaseMs) > 0) {
    const unclaimedBySelf = normFiles.filter(
      (f) => !state.activeClaims.some((c) => c.actor === normActor && c.files.includes(f))
    );
    if (unclaimedBySelf.length > 0) {
      const ttl = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(autoLeaseMs)));
      const autoClaimId = 'auto-' + createHash('sha256').update(`${normActor}:${[...unclaimedBySelf].sort().join(',')}`).digest('hex').slice(0, 8);
      state.releasedClaimIds = (state.releasedClaimIds || []).filter((id) => id !== autoClaimId);
      state.activeClaims = state.activeClaims.filter((c) => c.claimId !== autoClaimId);
      state.activeClaims.push({
        claimId: autoClaimId,
        actor: normActor,
        ...(node ? { node: String(node).slice(0, 32) } : {}),
        files: unclaimedBySelf.slice(0, 32),
        intent: String(summary || 'Active file modification').slice(0, 200),
        autoLease: true,
        claimedAt: new Date(nowMs).toISOString(),
        expiresAt: nowMs + ttl
      });
    }
  }
  const digests = await computeFileDigests(root, jailedPath, normFiles);
  state.lastTouchByActor = state.lastTouchByActor || {};
  state.lastTouchByActor[normActor] = {
    actor: normActor,
    files: normFiles.slice(0, 16),
    fileDigests: digests,
    summary: String(summary || '').slice(0, 240),
    testsPassed,
    exitCode,
    updatedAt: new Date(nowMs).toISOString()
  };
  return saveSharedProgress(root, state, {
    event: 'auto_touch',
    actor: normActor,
    files: normFiles.slice(0, 16),
    testsPassed,
    exitCode
  });
}

function formatPeerDigest(state, viewerActor, maxChars = 1100) {
  const lines = [];
  const peerClaims = (state.activeClaims || []).filter((c) => c.actor !== viewerActor);
  for (const c of peerClaims) {
    const remSec = Math.max(1, Math.round((c.expiresAt - Date.now()) / 1000));
    lines.push(`[ACTIVE PEER CLAIM by ${c.actor}${c.node ? `@${c.node}` : ''} (${remSec}s left)]: ${c.files.join(', ')}${c.intent ? ` — ${c.intent}` : ''}`);
  }
  if (state.latestHandoff && (state.latestHandoff.to === viewerActor || state.latestHandoff.to === 'any' || state.latestHandoff.from !== viewerActor)) {
    const h = state.latestHandoff;
    lines.push(`[LATEST HANDOFF ${h.from} -> ${h.to}]: ${h.summary}${h.nextStep ? ` | Next: ${h.nextStep}` : ''}${h.testsPassed !== null && h.testsPassed !== undefined ? ` | testsPassed=${h.testsPassed}` : ''}`);
  }
  const peerLearnings = (state.recentLearnings || []).filter((l) => l && l.actor !== viewerActor).slice(-3);
  for (const l of peerLearnings) {
    lines.push(`[PEER LEARNED by ${l.actor} (${l.kind || 'decision'})]: ${l.title} — ${l.reason}`);
  }
  const peerTouches = Object.values(state.lastTouchByActor || {}).filter((t) => t && t.actor !== viewerActor);
  for (const t of peerTouches) {
    const digStr = Object.entries(t.fileDigests || {}).slice(0, 4).map(([f, d]) => `${f}@${d.slice(0, 8)}`).join(', ');
    lines.push(`[PEER TOUCH by ${t.actor} at ${t.updatedAt}]: ${digStr || t.files.join(', ')}${t.testsPassed !== null ? ` (testsPassed=${t.testsPassed})` : ''}`);
  }
  const peerMilestones = (state.milestones || []).filter((m) => m.actor !== viewerActor).slice(-3);
  for (const m of peerMilestones) {
    lines.push(`[PEER MILESTONE ${m.actor} · ${m.status}]: ${m.title || m.id} — ${m.summary}`);
  }
  if (!lines.length) return null;
  return lines.join('\n').slice(0, maxChars);
}

export function mergeSharedProgressState(localRaw, peerRaw, peerNode = 'peer', nowMs = Date.now()) {
  const local = { ...emptyState(), ...(localRaw && typeof localRaw === 'object' ? localRaw : {}) };
  const peer = { ...emptyState(), ...(peerRaw && typeof peerRaw === 'object' ? peerRaw : {}) };
  const releasedSet = new Set([
    ...(Array.isArray(local.releasedClaimIds) ? local.releasedClaimIds : []),
    ...(Array.isArray(peer.releasedClaimIds) ? peer.releasedClaimIds : [])
  ].filter(Boolean));

  const claimsById = new Map();
  for (const c of pruneExpiredClaims(local.activeClaims, nowMs)) {
    if (c.claimId && releasedSet.has(c.claimId)) continue;
    claimsById.set(c.claimId || `${c.actor}:${c.files.join(',')}`, c);
  }
  for (const c of pruneExpiredClaims(peer.activeClaims, nowMs)) {
    if (c.claimId && releasedSet.has(c.claimId)) continue;
    const key = c.claimId || `${c.actor}:${c.files.join(',')}`;
    const tagged = c.node ? c : { ...c, node: peerNode };
    const existing = claimsById.get(key);
    if (!existing || (tagged.expiresAt || 0) > (existing.expiresAt || 0)) {
      claimsById.set(key, tagged);
    }
  }

  let latestHandoff = local.latestHandoff || null;
  if (peer.latestHandoff) {
    if (!latestHandoff || String(peer.latestHandoff.createdAt || '') > String(latestHandoff.createdAt || '')) {
      latestHandoff = peer.latestHandoff;
    }
  }

  const milestonesMap = new Map();
  for (const m of [...(local.milestones || []), ...(peer.milestones || [])]) {
    if (!m || !m.id) continue;
    const key = `${m.id}::${m.actor || 'cloud'}`;
    const prev = milestonesMap.get(key);
    if (!prev || String(m.updatedAt || '') >= String(prev.updatedAt || '')) {
      milestonesMap.set(key, m);
    }
  }
  const mergedMilestones = [...milestonesMap.values()]
    .sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')))
    .slice(-24);

  const learningsMap = new Map();
  for (const l of [...(local.recentLearnings || []), ...(peer.recentLearnings || [])]) {
    if (!l || !l.id) continue;
    learningsMap.set(l.id, l);
  }
  const mergedLearnings = [...learningsMap.values()]
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(-24);

  const mergedTouches = { ...(local.lastTouchByActor || {}) };
  for (const [actKey, touch] of Object.entries(peer.lastTouchByActor || {})) {
    if (!touch || typeof touch !== 'object') continue;
    const prev = mergedTouches[actKey];
    if (!prev || String(touch.updatedAt || '') > String(prev.updatedAt || '')) {
      mergedTouches[actKey] = touch;
    }
  }

  return {
    version: 1,
    updatedAt: new Date(nowMs).toISOString(),
    activeClaims: [...claimsById.values()],
    releasedClaimIds: [...releasedSet].slice(-64),
    milestones: mergedMilestones,
    recentLearnings: mergedLearnings,
    latestHandoff,
    lastTouchByActor: mergedTouches
  };
}

export async function getPeerProgressDigest({ root, viewerActor = 'cloud', maxChars = 900 }) {
  const normViewer = normalizeActorId(viewerActor);
  const { exists, state } = await loadSharedProgress(root);
  if (!exists) {
    return { active: false, peerDigest: null, activeClaims: [], latestHandoff: null, recentMilestones: [] };
  }
  const peerDigest = formatPeerDigest(state, normViewer, maxChars);
  return {
    active: Boolean(peerDigest || state.activeClaims.length || state.latestHandoff || state.milestones.length),
    updatedAt: state.updatedAt,
    peerDigest,
    activeClaims: state.activeClaims,
    latestHandoff: state.latestHandoff,
    recentMilestones: (state.milestones || []).slice(-6)
  };
}

export async function dispatchSharedProgress({
  root,
  jailedPath,
  action = 'digest',
  payload = {},
  defaultActor = 'cloud'
}) {
  const actor = normalizeActorId(payload.actor, defaultActor);
  const nowMs = Date.now();
  const rawFiles = Array.isArray(payload.files) ? payload.files : [];
  const normFiles = [];
  for (const f of rawFiles) {
    if (typeof f !== 'string' || !f.trim() || f.includes('\0')) throw Error('Invalid file path in shared_progress.files');
    const rel = normalizeWorkspaceRelPath(root, f);
    if (jailedPath) await jailedPath(root, rel, true);
    normFiles.push(rel);
  }

  if (action === 'digest') {
    const snap = await getPeerProgressDigest({ root, viewerActor: actor });
    return { ok: true, action: 'digest', actor, ...snap };
  }

  const { state } = await loadSharedProgress(root, nowMs);

  if (action === 'claim') {
    if (!normFiles.length) throw Error('shared_progress claim requires non-empty files[]');
    const conflictCheck = await checkSharedClaimConflicts({
      root,
      actor,
      targetPaths: normFiles,
      force: Boolean(payload.force),
      nowMs
    });
    if (!conflictCheck.ok) {
      return { ok: false, action: 'claim', code: 'CLAIM_CONFLICT', actor, conflicts: conflictCheck.conflicts, message: conflictCheck.message };
    }
    const ttlMs = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(payload.ttlMs) || DEFAULT_TTL_MS));
    state.activeClaims = state.activeClaims
      .map((c) => ({ ...c, files: c.files.filter((cf) => !normFiles.includes(cf)) }))
      .filter((c) => c.files.length > 0);
    const claimEntry = {
      claimId: randomUUID().slice(0, 8),
      actor,
      ...(payload.node ? { node: String(payload.node).slice(0, 32) } : {}),
      files: normFiles,
      intent: String(payload.intent || payload.summary || '').slice(0, 200),
      claimedAt: new Date(nowMs).toISOString(),
      expiresAt: nowMs + ttlMs
    };
    state.releasedClaimIds = (state.releasedClaimIds || []).filter((id) => id !== claimEntry.claimId);
    state.activeClaims.push(claimEntry);
    const saved = await saveSharedProgress(root, state, { event: 'claim', actor, files: normFiles, ttlMs });
    return { ok: true, action: 'claim', claim: claimEntry, activeClaims: saved.activeClaims };
  }

  if (action === 'release') {
    const beforeCount = state.activeClaims.length;
    const newlyReleased = [];
    state.activeClaims = state.activeClaims
      .map((c) => {
        if (c.actor !== actor && !payload.force) return c;
        if (!normFiles.length) {
          if (c.claimId) newlyReleased.push(c.claimId);
          return null;
        }
        const remaining = c.files.filter((cf) => !normFiles.includes(cf));
        if (!remaining.length && c.claimId) newlyReleased.push(c.claimId);
        return remaining.length ? { ...c, files: remaining } : null;
      })
      .filter(Boolean);
    state.releasedClaimIds = [...new Set([...(state.releasedClaimIds || []), ...newlyReleased])].slice(-64);
    const saved = await saveSharedProgress(root, state, { event: 'release', actor, files: normFiles });
    return { ok: true, action: 'release', releasedClaims: beforeCount - saved.activeClaims.length, activeClaims: saved.activeClaims };
  }

  if (action === 'report') {
    const status = ['in_progress', 'completed', 'blocked'].includes(payload.status) ? payload.status : 'completed';
    const learnedEntries = normalizeLearnedItems(payload.learned, actor);
    const strictEvo = payload.requireEvolution === true || process.env.BRIDGE_STRICT_EVOLUTION === '1';
    if (strictEvo && status === 'completed' && (!learnedEntries.length || !String(payload.nextStep || '').trim())) {
      throw Error('EVOLUTION_LEDGER_REQUIRED: Record both learned (what was learned: decision/pitfall/convention) and nextStep (what is next) when completing a milestone.');
    }
    const digests = await computeFileDigests(root, jailedPath, normFiles);
    const milestone = {
      id: String(payload.milestoneId || `m-${randomUUID().slice(0, 6)}`).slice(0, 64),
      title: String(payload.title || payload.milestoneId || 'Milestone update').slice(0, 160),
      status,
      actor,
      summary: String(payload.summary || '').slice(0, 400),
      nextStep: payload.nextStep ? String(payload.nextStep).slice(0, 240) : null,
      ...(learnedEntries.length ? { learned: learnedEntries } : {}),
      files: normFiles,
      fileDigests: digests,
      testsPassed: typeof payload.testsPassed === 'boolean' ? payload.testsPassed : null,
      updatedAt: new Date(nowMs).toISOString()
    };
    const existingIdx = state.milestones.findIndex((m) => m.id === milestone.id && m.actor === actor);
    if (existingIdx >= 0) state.milestones[existingIdx] = milestone;
    else state.milestones.push(milestone);
    if (learnedEntries.length) {
      const byId = new Map((state.recentLearnings || []).map((l) => [l.id, l]));
      for (const l of learnedEntries) byId.set(l.id, l);
      state.recentLearnings = [...byId.values()].slice(-24);
    }

    if (status === 'completed' && normFiles.length) {
      const newlyReleased = [];
      state.activeClaims = state.activeClaims
        .map((c) => {
          if (c.actor !== actor) return c;
          const remaining = c.files.filter((cf) => !normFiles.includes(cf));
          if (!remaining.length && c.claimId) newlyReleased.push(c.claimId);
          return remaining.length ? { ...c, files: remaining } : null;
        })
        .filter(Boolean);
      state.releasedClaimIds = [...new Set([...(state.releasedClaimIds || []), ...newlyReleased])].slice(-64);
    }
    const saved = await saveSharedProgress(root, state, { event: 'report', actor, milestoneId: milestone.id, status, files: normFiles });
    return { ok: true, action: 'report', milestone, learnedEntries, activeClaims: saved.activeClaims };
  }

  if (action === 'handoff') {
    const learnedEntries = normalizeLearnedItems(payload.learned, actor);
    const strictEvo = payload.requireEvolution === true || process.env.BRIDGE_STRICT_EVOLUTION === '1';
    if (strictEvo && (!learnedEntries.length || !String(payload.nextStep || '').trim())) {
      throw Error('EVOLUTION_LEDGER_REQUIRED: Record both learned (what was learned: decision/pitfall/convention) and nextStep (what is next) on handoff.');
    }
    const to = normalizeActorId(payload.to, actor.startsWith('cloud') ? 'antigravity' : 'cloud');
    const digests = await computeFileDigests(root, jailedPath, normFiles);
    const handoff = {
      id: `ho-${randomUUID().slice(0, 8)}`,
      from: actor,
      to,
      summary: String(payload.summary || '').slice(0, 500),
      nextStep: String(payload.nextStep || '').slice(0, 300),
      ...(learnedEntries.length ? { learned: learnedEntries } : {}),
      files: normFiles,
      fileDigests: digests,
      testsPassed: typeof payload.testsPassed === 'boolean' ? payload.testsPassed : null,
      createdAt: new Date(nowMs).toISOString()
    };
    state.latestHandoff = handoff;
    if (learnedEntries.length) {
      const byId = new Map((state.recentLearnings || []).map((l) => [l.id, l]));
      for (const l of learnedEntries) byId.set(l.id, l);
      state.recentLearnings = [...byId.values()].slice(-24);
    }
    if (normFiles.length) {
      const newlyReleased = [];
      state.activeClaims = state.activeClaims
        .map((c) => {
          if (c.actor !== actor) return c;
          const remaining = c.files.filter((cf) => !normFiles.includes(cf));
          if (!remaining.length && c.claimId) newlyReleased.push(c.claimId);
          return remaining.length ? { ...c, files: remaining } : null;
        })
        .filter(Boolean);
      state.releasedClaimIds = [...new Set([...(state.releasedClaimIds || []), ...newlyReleased])].slice(-64);
    }
    const saved = await saveSharedProgress(root, state, { event: 'handoff', from: actor, to, files: normFiles });
    return { ok: true, action: 'handoff', handoff, learnedEntries, activeClaims: saved.activeClaims };
  }

  if (action === 'merge_bundle') {
    const { applyCoordinationBundle } = await import('../../dibridge.mjs');
    const merged = await applyCoordinationBundle(root, payload.bundle || {}, payload.node || actor || 'peer');
    return { ok: true, action: 'merge_bundle', ...merged };
  }

  if (action === 'sync_peer') {
    const { syncCoordinationWithPeer } = await import('../../dibridge.mjs');
    const synced = await syncCoordinationWithPeer({
      root,
      workspace: payload.workspace || 'mcp',
      localNode: payload.node || null,
      peerConfigPath: payload.peerConfigPath || null
    });
    return { ok: Boolean(synced?.ok), action: 'sync_peer', ...synced };
  }

  if (action === 'swarm_post' || action === 'swarm_board' || action === 'sdd_init' || action === 'sdd_brief' || action === 'sdd_review_package' || action === 'sdd_ruling' || action === 'step_record' || action === 'step_recap') {
    const sdd = await import('../mesh/sdd-swarm.mjs');
    if (action === 'swarm_post') {
      return sdd.postSwarmBoardMessage({
        root,
        swarmId: payload.swarmId || payload.milestoneId || 'default',
        from: actor,
        to: payload.to ? String(payload.to).split(/[,\s]+/).filter(Boolean) : [],
        kind: payload.swarmKind || 'note',
        owns: Array.isArray(payload.owns) ? payload.owns : normFiles,
        mustNotTouch: Array.isArray(payload.mustNotTouch) ? payload.mustNotTouch : [],
        doneMeans: payload.doneMeans || '',
        body: payload.summary || payload.intent || ''
      });
    }
    if (action === 'swarm_board') {
      return sdd.readSwarmBoard({
        root,
        swarmId: payload.swarmId || payload.milestoneId || 'default',
        mention: payload.to || null,
        sinceSeq: payload.sinceSeq ?? 0,
        quietThresholdMs: payload.ttlMs ?? 180000
      });
    }
    if (action === 'sdd_init') {
      return sdd.initSddWorkspace({ root, planPath: payload.planPath });
    }
    if (action === 'sdd_brief') {
      return sdd.extractTaskBrief({ root, planPath: payload.planPath, taskId: payload.taskId });
    }
    if (action === 'sdd_review_package') {
      return sdd.buildReviewPackage({ root, planPath: payload.planPath, baseSha: payload.baseSha, headSha: payload.headSha || 'HEAD', taskId: payload.taskId || 'branch' });
    }
    if (action === 'sdd_ruling') {
      const completedTask = payload.taskId && payload.baseSha
        ? { taskId: payload.taskId, baseSha: payload.baseSha, headSha: payload.headSha || 'HEAD', status: payload.status || 'clean' }
        : null;
      return sdd.appendSddLedger({
        root,
        planPath: payload.planPath,
        ruling: payload.ruling || (!completedTask && !payload.note ? payload.summary : null),
        completedTask,
        note: payload.note || null
      });
    }
    if (action === 'step_record') {
      return sdd.recordFlatWindowStep({
        root,
        runId: payload.runId || payload.milestoneId || 'default',
        stepNumber: payload.stepNumber || 1,
        compactEvery: payload.compactEvery || 8,
        input: { files: normFiles, intent: payload.intent || '' },
        result: { summary: payload.summary || '', testsPassed: payload.testsPassed ?? null },
        summary: payload.summary || payload.title || ''
      });
    }
    if (action === 'step_recap') {
      return sdd.buildFlatWindowRecap({
        root,
        runId: payload.runId || payload.milestoneId || 'default',
        goal: payload.title || payload.intent || ''
      });
    }
  }

  if (action === 'lane_create' || action === 'lane_merge' || action === 'lane_cleanup' || action === 'lane_status') {
    const { managePersistentLane } = await import('../ide/worktree-sandbox.mjs');
    const subAct = action.slice('lane_'.length);
    const laneOut = await managePersistentLane({
      root,
      action: subAct,
      planSlug: payload.planSlug || payload.planPath || payload.swarmId || 'default',
      lane: payload.lane || payload.laneId || actor,
      ownedGlobs: Array.isArray(payload.owns) ? payload.owns : normFiles,
      forbiddenGlobs: Array.isArray(payload.mustNotTouch) ? payload.mustNotTouch : [],
      executable: payload.resolvedExecutable || null,
      args: Array.isArray(payload.args) ? payload.args : [],
      timeoutMs: payload.timeoutMs || 60000,
      force: Boolean(payload.force),
      jailedPath
    });
    return { ...laneOut, action };
  }

  throw Error(`Unsupported shared_progress action: ${action}`);
}
