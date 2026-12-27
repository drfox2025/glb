/**
 * agents-retention.mjs — Safe retention & storage hygiene for .agents/ runtime state.
 *
 * Protects active sessions, audit ledgers, memory, and all CAS blobs referenced by
 * undo-ledger.jsonl (including CAS-stored baseline manifests), while pruning:
 *  - Stale ephemeral test/sandbox temp directories (outside-*, ws-active-*, expiry-*, security-*)
 *  - Bloated Time-Machine baselines via compactTimeMachineLedger()
 *  - Expired .agents/logs files beyond retention days/count
 *  - Expired .agents/snapshots directories beyond retention days
 *  - Unreferenced .agents/cas blobs older than minCasAgeHours
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  compactTimeMachineLedger,
  readTurnLedgerSync,
  readManifestFromCasSync
} from '../ide/time-machine.mjs';

const EPHEMERAL_DIR_RE = /^(?:outside-|ws-active-|expiry-|security-)[A-Za-z0-9_-]{4,}$/;

function collectReferencedCasShas(root) {
  const referenced = new Set();
  const records = readTurnLedgerSync(root);
  for (const rec of records) {
    if (rec?.manifestCasSha256 && typeof rec.manifestCasSha256 === 'string') {
      referenced.add(rec.manifestCasSha256);
      const manifest = readManifestFromCasSync(root, rec.manifestCasSha256);
      if (manifest && typeof manifest === 'object') {
        for (const info of Object.values(manifest)) {
          if (info?.sha256 && !String(info.sha256).startsWith('stat:')) {
            referenced.add(info.sha256);
          }
        }
      }
    }
    for (const field of ['preState', 'postState']) {
      const stateMap = rec?.[field];
      if (!stateMap || typeof stateMap !== 'object') continue;
      for (const info of Object.values(stateMap)) {
        if (info?.sha256 && !String(info.sha256).startsWith('stat:')) {
          referenced.add(info.sha256);
        }
      }
    }
  }
  return referenced;
}

function getDirStatsSync(dirPath) {
  let bytes = 0;
  let files = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files++;
        } catch {}
      }
    }
  };
  walk(dirPath);
  return { bytes, files };
}

export function inspectAgentsStorage(root, {
  nowMs = Date.now(),
  maxTempDirAgeHours = 24,
  maxLogDays = 14,
  maxLogFiles = 5000,
  maxSnapshotDays = 14,
  minCasAgeHours = 48,
  maxBaselines = 10
} = {}) {
  const agentsDir = path.join(root, '.agents');
  if (!fs.existsSync(agentsDir)) {
    return {
      ok: true,
      exists: false,
      staleTempDirs: [],
      expiredLogs: [],
      expiredSnapshots: [],
      orphanCasBlobs: [],
      undoLedger: { exists: false, bytes: 0, baselineCount: 0, inlineBaselines: 0 }
    };
  }

  const tempCutoff = nowMs - Math.max(0, maxTempDirAgeHours) * 3600_000;
  const logCutoff = nowMs - Math.max(0, maxLogDays) * 86400_000;
  const snapCutoff = nowMs - Math.max(0, maxSnapshotDays) * 86400_000;
  const casCutoff = nowMs - Math.max(0, minCasAgeHours) * 3600_000;

  // 1. Stale ephemeral test/sandbox temp directories
  const staleTempDirs = [];
  for (const ent of fs.readdirSync(agentsDir, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    if (!EPHEMERAL_DIR_RE.test(ent.name)) continue;
    const full = path.join(agentsDir, ent.name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs <= tempCutoff) {
        const stats = getDirStatsSync(full);
        staleTempDirs.push({ name: ent.name, path: full, mtimeMs: st.mtimeMs, ...stats });
      }
    } catch {}
  }

  // 2. Expired logs in .agents/logs
  const expiredLogs = [];
  const logsDir = path.join(agentsDir, 'logs');
  if (fs.existsSync(logsDir)) {
    const allLogs = [];
    const walkLogs = (d) => {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        const full = path.join(d, e.name);
        if (e.isDirectory()) walkLogs(full);
        else if (e.isFile()) {
          try {
            const st = fs.statSync(full);
            allLogs.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    };
    walkLogs(logsDir);
    allLogs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < allLogs.length; i++) {
      const item = allLogs[i];
      if (item.mtimeMs < logCutoff || i >= maxLogFiles) {
        expiredLogs.push(item);
      }
    }
  }

  // 3. Expired snapshots in .agents/snapshots
  const expiredSnapshots = [];
  const snapsDir = path.join(agentsDir, 'snapshots');
  if (fs.existsSync(snapsDir)) {
    for (const ent of fs.readdirSync(snapsDir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(snapsDir, ent.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < snapCutoff) {
          const stats = ent.isDirectory() ? getDirStatsSync(full) : { bytes: st.size, files: 1 };
          expiredSnapshots.push({ name: ent.name, path: full, isDir: ent.isDirectory(), mtimeMs: st.mtimeMs, ...stats });
        }
      } catch {}
    }
  }

  // 4. Undo ledger baseline bloat check
  const ledgerPath = path.join(agentsDir, 'undo-ledger.jsonl');
  const records = readTurnLedgerSync(root);
  const baselines = records.filter((r) => r.kind === 'baseline');
  const inlineBaselines = baselines.filter((r) => !r.manifestCasSha256 && r.preState && Object.keys(r.preState).length > 0).length;
  const undoLedger = {
    exists: fs.existsSync(ledgerPath),
    bytes: fs.existsSync(ledgerPath) ? fs.statSync(ledgerPath).size : 0,
    totalRecords: records.length,
    baselineCount: baselines.length,
    inlineBaselines,
    excessBaselines: Math.max(0, baselines.length - maxBaselines)
  };

  // 5. Orphan CAS blobs (strictly unreferenced by any ledger record or baseline manifest)
  const referencedCas = collectReferencedCasShas(root);
  const orphanCasBlobs = [];
  const casDir = path.join(agentsDir, 'cas');
  if (fs.existsSync(casDir)) {
    for (const bucket of fs.readdirSync(casDir, { withFileTypes: true })) {
      if (!bucket.isDirectory() || bucket.isSymbolicLink()) continue;
      const bucketPath = path.join(casDir, bucket.name);
      for (const blob of fs.readdirSync(bucketPath, { withFileTypes: true })) {
        if (!blob.isFile() || blob.isSymbolicLink()) continue;
        if (referencedCas.has(blob.name)) continue;
        const full = path.join(bucketPath, blob.name);
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs <= casCutoff) {
            orphanCasBlobs.push({ sha256: blob.name, path: full, size: st.size, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
    }
  }

  const reclaimableBytes =
    staleTempDirs.reduce((s, d) => s + d.bytes, 0) +
    expiredLogs.reduce((s, f) => s + f.size, 0) +
    expiredSnapshots.reduce((s, d) => s + d.bytes, 0) +
    orphanCasBlobs.reduce((s, b) => s + b.size, 0);

  return {
    ok: true,
    exists: true,
    reclaimableBytes,
    reclaimableMB: Number((reclaimableBytes / 1048576).toFixed(2)),
    staleTempDirs,
    expiredLogsCount: expiredLogs.length,
    expiredLogsBytes: expiredLogs.reduce((s, f) => s + f.size, 0),
    expiredLogs,
    expiredSnapshots,
    orphanCasBlobsCount: orphanCasBlobs.length,
    orphanCasBlobsBytes: orphanCasBlobs.reduce((s, b) => s + b.size, 0),
    orphanCasBlobs,
    undoLedger
  };
}

export async function pruneAgentsStorage(root, {
  dryRun = true,
  nowMs = Date.now(),
  maxTempDirAgeHours = 24,
  maxLogDays = 14,
  maxLogFiles = 5000,
  maxSnapshotDays = 14,
  minCasAgeHours = 48,
  maxBaselines = 10,
  compactLedger = true,
  pruneTempDirs = true,
  pruneLogs = true,
  pruneSnapshots = true,
  pruneOrphanCas = true
} = {}) {
  const plan = inspectAgentsStorage(root, {
    nowMs,
    maxTempDirAgeHours,
    maxLogDays,
    maxLogFiles,
    maxSnapshotDays,
    minCasAgeHours,
    maxBaselines
  });
  if (!plan.exists || dryRun) {
    return {
      ok: true,
      dryRun: true,
      reclaimableBytes: plan.reclaimableBytes || 0,
      reclaimableMB: plan.reclaimableMB || 0,
      counts: {
        staleTempDirs: plan.staleTempDirs.length,
        expiredLogs: plan.expiredLogs.length,
        expiredSnapshots: plan.expiredSnapshots.length,
        orphanCasBlobs: plan.orphanCasBlobs.length,
        inlineBaselines: plan.undoLedger.inlineBaselines,
        excessBaselines: plan.undoLedger.excessBaselines
      },
      undoLedger: plan.undoLedger
    };
  }

  let freedBytes = 0;
  let removedTempDirs = 0;
  let removedLogs = 0;
  let removedSnapshots = 0;
  let removedCasBlobs = 0;
  let ledgerCompaction = null;

  // Compact undo ledger BEFORE checking orphan CAS blobs so newly CAS-stored baseline manifests are preserved
  if (compactLedger && (plan.undoLedger.inlineBaselines > 0 || plan.undoLedger.excessBaselines > 0)) {
    const beforeBytes = plan.undoLedger.bytes;
    ledgerCompaction = await compactTimeMachineLedger(root, { maxBaselines });
    const ledgerPath = path.join(root, '.agents', 'undo-ledger.jsonl');
    const afterBytes = fs.existsSync(ledgerPath) ? fs.statSync(ledgerPath).size : 0;
    freedBytes += Math.max(0, beforeBytes - afterBytes);
    ledgerCompaction.beforeBytes = beforeBytes;
    ledgerCompaction.afterBytes = afterBytes;
  }

  if (pruneTempDirs) {
    for (const d of plan.staleTempDirs) {
      try {
        await fsp.rm(d.path, { recursive: true, force: true });
        removedTempDirs++;
        freedBytes += d.bytes;
      } catch {}
    }
  }

  if (pruneLogs) {
    for (const f of plan.expiredLogs) {
      try {
        await fsp.rm(f.path, { force: true });
        removedLogs++;
        freedBytes += f.size;
      } catch {}
    }
  }

  if (pruneSnapshots) {
    for (const s of plan.expiredSnapshots) {
      try {
        await fsp.rm(s.path, { recursive: true, force: true });
        removedSnapshots++;
        freedBytes += s.bytes;
      } catch {}
    }
  }

  if (pruneOrphanCas) {
    // Recompute referenced SHAs after ledger compaction so zero active blobs are ever removed
    const freshReferenced = collectReferencedCasShas(root);
    for (const b of plan.orphanCasBlobs) {
      if (freshReferenced.has(b.sha256)) continue;
      try {
        await fsp.rm(b.path, { force: true });
        removedCasBlobs++;
        freedBytes += b.size;
      } catch {}
    }
  }

  return {
    ok: true,
    dryRun: false,
    freedBytes,
    freedMB: Number((freedBytes / 1048576).toFixed(2)),
    removed: {
      tempDirs: removedTempDirs,
      logs: removedLogs,
      snapshots: removedSnapshots,
      casBlobs: removedCasBlobs
    },
    ledgerCompaction
  };
}
