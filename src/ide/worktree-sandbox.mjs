/**
 * worktree-sandbox.mjs — Stage 5: Ephemeral Git Worktree + Overlay Shadow Execution
 * Runs multi-file edits, syntax checks, AST structural guards, and verification suites
 * inside an isolated shadow worktree, atomically promoting to the live workspace ONLY when all gates pass.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { applySurgicalEdit, verifyStructuralIntegrity, checkPolyglotSyntax } from './ide-tools.mjs';
import { assertNoJevTamperInExec, isProtectedJevWriteTarget } from '../../jev-gate.mjs';

const BLOCKED_SHADOW_SHELLS = new Set(['cmd','cmd.exe','powershell','powershell.exe','pwsh','pwsh.exe','wscript','wscript.exe','cscript','cscript.exe','mshta','mshta.exe','rundll32','rundll32.exe','regsvr32','regsvr32.exe','reg','reg.exe','taskkill','taskkill.exe']);

const OVERLAY_SKIP_DIRS = new Set([
  '.git', 'node_modules', '.agents', '.worktrees', 'worktrees', 'dist', 'build', 'target', '__pycache__',
  '.pytest_cache', 'qwen_studio_outputs', 'gemini_cloud_images', 'Transfers', 'logs',
  'ComputerMCP-Portable'
]);

export function allocateSameVolumeScratchDir(root, prefix, runId) {
  try {
    if (root && fs.existsSync(root)) {
      const base = path.join(root, '.agents', 'worktrees');
      const target = path.join(base, `${prefix}-${runId}`);
      fs.mkdirSync(target, { recursive: true });
      return target;
    }
  } catch {}
  const fallback = path.join(os.tmpdir(), `${prefix}-${runId}`);
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function execFileAsync(bin, args, { cwd, timeoutMs = 60000 } = {}) {
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env: childEnv, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        timedOut: Boolean(err?.killed && err?.signal),
        stdout: String(stdout || ''),
        stderr: String(stderr || '')
      });
    });
  });
}

async function gitExecOrThrow(args, { cwd, timeoutMs = 15000 } = {}) {
  const res = await execFileAsync('git', args, { cwd, timeoutMs });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(res.stderr || `git ${args[0]} failed (exit ${res.exitCode})`);
  }
  return res.stdout;
}

async function isGitWorkTree(root) {
  try {
    const out = (await gitExecOrThrow(['rev-parse', '--is-inside-work-tree'], { cwd: root, timeoutMs: 10000 })).trim();
    return out === 'true';
  } catch {
    return false;
  }
}

function copyLightOverlay(srcRoot, dstRoot, { deltaOnly = false } = {}) {
  const walk = (relDir = '') => {
    const absDir = relDir ? path.join(srcRoot, relDir) : srcRoot;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (OVERLAY_SKIP_DIRS.has(entry.name) || entry.name.startsWith('scratch_')) continue;
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const srcFull = path.join(srcRoot, relPath);
      const dstFull = path.join(dstRoot, relPath);
      if (entry.isDirectory()) {
        fs.mkdirSync(dstFull, { recursive: true });
        walk(relPath);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(srcFull);
          if (st.size <= 16 * 1024 * 1024) {
            if (deltaOnly && fs.existsSync(dstFull)) {
              const dstSt = fs.statSync(dstFull);
              if (dstSt.isFile() && dstSt.size === st.size && fs.readFileSync(srcFull).equals(fs.readFileSync(dstFull))) {
                continue;
              }
            }
            fs.mkdirSync(path.dirname(dstFull), { recursive: true });
            fs.copyFileSync(srcFull, dstFull);
          }
        } catch {}
      }
    }
  };
  walk('');
}

function normalizeSafeRel(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = clean.split('/');
  if (!clean || clean.includes('\0') || clean.includes(':') || segs.includes('..') || path.isAbsolute(clean)) {
    throw new Error(`Unsafe relative path in shadow_worktree: ${relPath}`);
  }
  const first = (segs[0] || '').toLowerCase();
  if (['.git', '.agents', '.bridge', '.sessions'].includes(first) || /(?:^|\/)dibridge\.json$/i.test(clean) || /(?:^|\/)\.env(?:\.|$)/i.test(clean) || /\.(?:key|pem|pfx|p12|kdbx|dpapi)$/i.test(clean) || isProtectedJevWriteTarget(clean)) {
    throw new Error(`Protected path denied in shadow_worktree: ${relPath}`);
  }
  return clean;
}

export async function runInShadowWorktree({
  root,
  files = [],
  edits = [],
  enforceStructuralGuard = true,
  executable = null,
  args = [],
  timeoutMs = 60000,
  jailedPath = null,
  syntaxChecker = checkPolyglotSyntax
} = {}) {
  if (!root || !fs.existsSync(root)) {
    return { ok: false, promoted: false, error: 'Valid workspace root required' };
  }

  const runId = randomUUID().slice(0, 12);
  const shadowDir = allocateSameVolumeScratchDir(root, 'mcp-shadow', runId);

  let usedGitWorktree = false;
  try {
    if (await isGitWorkTree(root)) {
      try {
        await gitExecOrThrow(['worktree', 'add', '--detach', shadowDir, 'HEAD'], { cwd: root, timeoutMs: 25000 });
        usedGitWorktree = true;
      } catch {
        usedGitWorktree = false;
      }
    }
    if (usedGitWorktree) {
      // Overlay uncommitted modifications and untracked files onto detached HEAD worktree,
      // and propagate any uncommitted tracked deletions so shadow state mirrors live workspace.
      copyLightOverlay(root, shadowDir, { deltaOnly: true });
      try {
        const deletedOut = await gitExecOrThrow(['ls-files', '-d', '-z'], { cwd: root, timeoutMs: 4000 });
        for (const delRel of deletedOut.split('\0').filter(Boolean)) {
          const safeDel = normalizeSafeRel(delRel);
          const delShadow = path.join(shadowDir, safeDel);
          if (fs.existsSync(delShadow)) fs.rmSync(delShadow, { force: true });
        }
      } catch {}
    } else {
      copyLightOverlay(root, shadowDir);
    }

    // Link node_modules via junction on Windows if present in root so tests resolve packages without copying
    const rootNodeModules = path.join(root, 'node_modules');
    const shadowNodeModules = path.join(shadowDir, 'node_modules');
    if (fs.existsSync(rootNodeModules) && !fs.existsSync(shadowNodeModules)) {
      try {
        fs.symlinkSync(rootNodeModules, shadowNodeModules, 'junction');
      } catch {}
    }

    const touchedRelPaths = new Map(); // relPath -> { beforeText, afterBuffer, isText }
    // Ensure any dirty live file targeted by edits starts from current live content
    for (const ed of edits) {
      const rel = normalizeSafeRel(ed.path);
      if (jailedPath) await jailedPath(root, rel, true);
      const liveFile = path.join(root, rel);
      const shadowFile = path.join(shadowDir, rel);
      if (fs.existsSync(liveFile)) {
        fs.mkdirSync(path.dirname(shadowFile), { recursive: true });
        fs.copyFileSync(liveFile, shadowFile);
      }
    }

    // 1. Apply full file writes inside shadowDir
    for (const f of files) {
      const rel = normalizeSafeRel(f.path);
      if (jailedPath) await jailedPath(root, rel, true);
      const liveFile = path.join(root, rel);
      const beforeText = fs.existsSync(liveFile) && f.encoding !== 'base64'
        ? fs.readFileSync(liveFile, 'utf8')
        : null;
      const buf = f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8');
      const shadowTarget = path.join(shadowDir, rel);
      fs.mkdirSync(path.dirname(shadowTarget), { recursive: true });
      fs.writeFileSync(shadowTarget, buf);
      touchedRelPaths.set(rel, { beforeText, afterBuffer: buf, isText: f.encoding !== 'base64' });
    }

    // 2. Apply surgical edits inside shadowDir
    for (const ed of edits) {
      const rel = normalizeSafeRel(ed.path);
      const shadowTarget = path.join(shadowDir, rel);
      if (!fs.existsSync(shadowTarget)) {
        return { ok: false, promoted: false, isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay', error: `Target file not found: ${rel}` };
      }
      const currentText = fs.readFileSync(shadowTarget, 'utf8');
      const prevEntry = touchedRelPaths.get(rel);
      const beforeText = prevEntry ? prevEntry.beforeText : currentText;
      const updatedText = applySurgicalEdit(currentText, ed, rel);
      const buf = Buffer.from(updatedText, 'utf8');
      fs.writeFileSync(shadowTarget, buf);
      touchedRelPaths.set(rel, { beforeText, afterBuffer: buf, isText: true });
    }

    // 3. Validate syntax & AST structural integrity inside shadowDir (fail-closed)
    const resolvePy = () => ['C:\\Python314\\python.exe', 'C:\\Python313\\python.exe', 'C:\\Python312\\python.exe'].find((p) => fs.existsSync(p)) || 'python';
    const diagnostics = [];
    const structuralWarnings = {};
    for (const [rel, info] of touchedRelPaths.entries()) {
      if (!info.isText) continue;
      const afterText = info.afterBuffer.toString('utf8');
      const shadowFilename = path.join(shadowDir, rel);
      const syn = await syntaxChecker({
        root: shadowDir,
        path: rel,
        filename: shadowFilename,
        approve: async () => true,
        closing: () => false,
        execHeadless: (execArgs) => execFileAsync(
          execArgs.executable === 'python' ? resolvePy() : execArgs.executable,
          execArgs.args || [],
          { cwd: shadowDir, timeoutMs: execArgs.timeoutMs || 30000 }
        ),
        jailedPath: async (r, p) => path.join(r, normalizeSafeRel(p))
      }).catch((err) => ({
        ok: false,
        diagnostics: [{ path: rel, severity: 'error', message: `Syntax check threw unexpectedly: ${err?.message || String(err)}` }]
      }));
      if (syn?.diagnostics?.length) {
        diagnostics.push(...syn.diagnostics);
      } else if (syn?.ok === false) {
        diagnostics.push({ path: rel, severity: 'error', message: `Syntax verification failed for ${rel}` });
      }
      if (typeof info.beforeText === 'string') {
        const stCheck = verifyStructuralIntegrity({
          path: rel,
          beforeContent: info.beforeText,
          afterContent: afterText,
          enforce: Boolean(enforceStructuralGuard)
        });
        if (stCheck.warnings?.length || stCheck.removedExports?.length) {
          structuralWarnings[rel] = { removedExports: stCheck.removedExports || [], warnings: stCheck.warnings || [] };
        }
        if (stCheck.diagnostics?.length) diagnostics.push(...stCheck.diagnostics);
      }
    }

    if (diagnostics.length > 0) {
      return {
        ok: false,
        promoted: false,
        isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay',
        reason: 'syntax_or_structural_gate_failed',
        diagnostics,
        structuralWarnings
      };
    }

    // 4. Run verification command inside shadowDir if provided
    let verification = null;
    if (executable) {
      assertNoJevTamperInExec(executable, args);
      const exeBase = path.basename(String(executable)).toLowerCase();
      if (BLOCKED_SHADOW_SHELLS.has(exeBase)) {
        throw new Error(`Shadow worktree verification forbids raw shell binary "${exeBase}"`);
      }
      verification = await execFileAsync(executable, args, { cwd: shadowDir, timeoutMs });
      if (verification.exitCode !== 0 || verification.timedOut) {
        return {
          ok: false,
          promoted: false,
          isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay',
          reason: 'verification_command_failed',
          verification,
          structuralWarnings
        };
      }
    }

    // 5. All gates passed -> Save backup snapshot & transactionally promote into live root!
    const snapDir = path.join(root, '.agents', 'snapshots', `shadow-${runId}`);
    fs.mkdirSync(snapDir, { recursive: true });
    const promotedFiles = [];
    const promotionPlan = [];
    for (const [rel, info] of touchedRelPaths.entries()) {
      const liveTarget = jailedPath ? await jailedPath(root, rel, true) : path.join(root, rel);
      const existed = fs.existsSync(liveTarget);
      if (existed) {
        const snapFile = path.join(snapDir, rel);
        fs.mkdirSync(path.dirname(snapFile), { recursive: true });
        fs.copyFileSync(liveTarget, snapFile);
      }
      promotionPlan.push({ rel, liveTarget, existed, afterBuffer: info.afterBuffer });
    }
    try {
      for (const item of promotionPlan) {
        fs.mkdirSync(path.dirname(item.liveTarget), { recursive: true });
        const tmpTarget = `${item.liveTarget}.shadow-${runId}.tmp`;
        fs.writeFileSync(tmpTarget, item.afterBuffer);
        fs.renameSync(tmpTarget, item.liveTarget);
        promotedFiles.push(item.rel);
      }
    } catch (promoErr) {
      // Roll back any partially promoted files so live workspace stays consistent
      for (const rel of promotedFiles) {
        try {
          const item = promotionPlan.find((p) => p.rel === rel);
          if (!item) continue;
          if (item.existed) {
            fs.copyFileSync(path.join(snapDir, rel), item.liveTarget);
          } else if (fs.existsSync(item.liveTarget)) {
            fs.rmSync(item.liveTarget, { force: true });
          }
        } catch {}
      }
      throw promoErr;
    }

    return {
      ok: true,
      promoted: true,
      isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay',
      promotedFiles,
      snapshotBackup: `.agents/snapshots/shadow-${runId}`,
      verification,
      structuralWarnings
    };
  } finally {
    // Remove junction first on Windows so rmdir never traverses into root node_modules
    try {
      const jn = path.join(shadowDir, 'node_modules');
      if (fs.existsSync(jn) && fs.lstatSync(jn).isSymbolicLink()) fs.unlinkSync(jn);
    } catch {}
    if (usedGitWorktree) {
      try {
        await gitExecOrThrow(['worktree', 'remove', '--force', shadowDir], { cwd: root, timeoutMs: 8000 });
        await gitExecOrThrow(['worktree', 'prune'], { cwd: root, timeoutMs: 5000 });
      } catch {}
    }
    try {
      fs.rmSync(shadowDir, { recursive: true, force: true });
    } catch {}
  }
}

function buildCompactStructuredDiff(beforeText, afterText, relPath) {
  const beforeLines = typeof beforeText === 'string' ? beforeText.split(/\r?\n/) : [];
  const afterLines = String(afterText ?? '').split(/\r?\n/);
  const status = typeof beforeText === 'string' ? 'modified' : 'added';
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  let addedLines = 0;
  let removedLines = 0;
  const preview = [];
  for (const ln of beforeLines) {
    if (!afterSet.has(ln)) {
      removedLines++;
      if (preview.length < 16) preview.push(`- ${ln.slice(0, 140)}`);
    }
  }
  for (const ln of afterLines) {
    if (!beforeSet.has(ln)) {
      addedLines++;
      if (preview.length < 24) preview.push(`+ ${ln.slice(0, 140)}`);
    }
  }
  return {
    path: relPath,
    status,
    addedLines,
    removedLines,
    excerpt: preview.join('\n')
  };
}

function tryDeterministicShadowRepair(src, errText, relPath, fallbackEdits = []) {
  let nextSrc = src;
  for (const fbEdit of fallbackEdits) {
    if (!fbEdit.path || fbEdit.path === relPath) {
      try { nextSrc = applySurgicalEdit(nextSrc, fbEdit, relPath); } catch {}
    }
  }
  if (nextSrc !== src) return nextSrc;
  const refMatch = errText.match(/ReferenceError:\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+is not defined/);
  if (refMatch) {
    const badIdent = refMatch[1];
    const paramMatch = src.match(/(?:function\s+[A-Za-z0-9_$]*\s*\(([^)]+)\)|\(([^)]+)\)\s*=>)/);
    const rawParams = paramMatch ? (paramMatch[1] ?? paramMatch[2] ?? '') : '';
    if (rawParams) {
      const params = rawParams.split(',').map((p) => p.trim().split(/\s*=/)[0].trim()).filter(Boolean);
      const closeParam = params.find((p) =>
        badIdent.toLowerCase().startsWith(p.toLowerCase()) ||
        p.toLowerCase().startsWith(badIdent.toLowerCase()) ||
        (p.length >= 3 && badIdent.length >= 3 && p.slice(0, -1).toLowerCase() === badIdent.slice(0, -1).toLowerCase())
      );
      if (closeParam) {
        const escBad = badIdent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        nextSrc = src.replace(new RegExp(`(?<![A-Za-z0-9_$])${escBad}(?![A-Za-z0-9_$])`, 'g'), () => closeParam);
      }
    }
  }
  return nextSrc;
}

/**
 * Milestone 31 Upgrade #3: Autonomous Cloud-Steered Local Coding Loop
 * (`Spec -> Shadow Worktree -> Syntax/AST/Invariants/Oracle -> Repair Cycles -> Promote/Snapshot`)
 */
export async function runCodingTask({
  root,
  spec,
  agent = 'local',
  files = [],
  edits = [],
  fallbackEdits = [],
  oracle = null,
  invariants = [],
  maxCycles = 3,
  promote = true,
  enforceStructuralGuard = true,
  staticReview = undefined,
  staticReviewer = null,
  recordFixFn = null,
  jailedPath = null,
  syntaxChecker = checkPolyglotSyntax,
  workerRunner = null
} = {}) {
  if (!root || !fs.existsSync(root)) {
    return { ok: false, promoted: false, error: 'Valid workspace root required' };
  }
  if (typeof spec !== 'string' || !spec.trim()) {
    return { ok: false, promoted: false, error: 'coding_task requires a non-empty spec' };
  }
  if (oracle?.executable) {
    assertNoJevTamperInExec(oracle.executable, oracle.args || []);
    const exeBase = path.basename(String(oracle.executable)).toLowerCase();
    if (BLOCKED_SHADOW_SHELLS.has(exeBase)) {
      throw new Error(`coding_task oracle forbids raw shell binary "${exeBase}"`);
    }
  }

  const boundedCycles = Math.max(1, Math.min(5, Number(maxCycles) || 3));
  const runId = randomUUID().slice(0, 12);
  const shadowDir = allocateSameVolumeScratchDir(root, 'mcp-coding', runId);
  let usedGitWorktree = false;

  try {
    if (await isGitWorkTree(root)) {
      try {
        await gitExecOrThrow(['worktree', 'add', '--detach', shadowDir, 'HEAD'], { cwd: root, timeoutMs: 25000 });
        usedGitWorktree = true;
      } catch {
        usedGitWorktree = false;
      }
    }
    copyLightOverlay(root, shadowDir, { deltaOnly: usedGitWorktree });
    const rootNodeModules = path.join(root, 'node_modules');
    const shadowNodeModules = path.join(shadowDir, 'node_modules');
    if (fs.existsSync(rootNodeModules) && !fs.existsSync(shadowNodeModules)) {
      try { fs.symlinkSync(rootNodeModules, shadowNodeModules, 'junction'); } catch {}
    }

    const trackedRels = new Set();
    const liveBaseline = new Map(); // rel -> { existed, beforeText }
    const ensureBaseline = async (rel) => {
      const safe = normalizeSafeRel(rel);
      if (jailedPath) await jailedPath(root, safe, true);
      if (!liveBaseline.has(safe)) {
        const livePath = path.join(root, safe);
        const existed = fs.existsSync(livePath) && fs.statSync(livePath).isFile();
        let beforeText = null;
        if (existed) {
          try { beforeText = fs.readFileSync(livePath, 'utf8'); } catch {}
        }
        liveBaseline.set(safe, { existed, beforeText });
      }
      trackedRels.add(safe);
      return safe;
    };

    // Apply initial Cloud-provided files & surgical edits on cycle 1
    for (const f of files) {
      const rel = await ensureBaseline(f.path);
      const buf = f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(String(f.content ?? ''), 'utf8');
      const dst = path.join(shadowDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf);
    }
    for (const ed of edits) {
      const rel = await ensureBaseline(ed.path);
      const dst = path.join(shadowDir, rel);
      if (!fs.existsSync(dst)) {
        return { ok: false, promoted: false, error: `Target file not found: ${rel}` };
      }
      const updated = applySurgicalEdit(fs.readFileSync(dst, 'utf8'), ed, rel);
      fs.writeFileSync(dst, updated, 'utf8');
    }

    const resolvePy = () => ['C:\\Python314\\python.exe', 'C:\\Python313\\python.exe', 'C:\\Python312\\python.exe'].find((p) => fs.existsSync(p)) || 'python';
    const cycleHistory = [];
    let lastDiagnostics = [];
    let lastTestReceipt = null;
    let feedback = '';
    let firstCycleFailure = '';
    let lastStaticReview = { ran: false, defectCount: 0 };

    for (let cycle = 1; cycle <= boundedCycles; cycle++) {
      let cycleWorkerMeta = null;
      if ((cycle === 1 && !files.length && !edits.length && typeof workerRunner === 'function') || (cycle > 1 && (typeof workerRunner === 'function' || fallbackEdits.length || lastTestReceipt))) {
        let mutatedInRepair = false;
        if (typeof workerRunner === 'function' && (cycle === 1 || agent !== 'local')) {
          const workerOut = await workerRunner({
            cycle,
            shadowDir,
            spec,
            agent,
            feedback,
            touchedFiles: [...trackedRels],
            cycleHistory: [...cycleHistory]
          });
          if (workerOut && typeof workerOut === 'object') {
            cycleWorkerMeta = {
              ...(workerOut.tier ? { tier: workerOut.tier } : {}),
              ...(workerOut.backend ? { backend: workerOut.backend } : {}),
              ...(workerOut.model ? { model: workerOut.model } : {}),
              ...(workerOut.escalatedFrom ? { escalatedFrom: workerOut.escalatedFrom } : {}),
              ...(workerOut.handoff ? { handoff: workerOut.handoff } : {})
            };
          }
          if (Array.isArray(workerOut?.touchedFiles)) {
            for (const wf of workerOut.touchedFiles) await ensureBaseline(wf);
          }
          const scanShadowChanges = (relDir = '') => {
            const abs = relDir ? path.join(shadowDir, relDir) : shadowDir;
            for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
              if (OVERLAY_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
              const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
              const sFull = path.join(shadowDir, rel);
              if (entry.isDirectory()) scanShadowChanges(rel);
              else if (entry.isFile()) {
                const lFull = path.join(root, rel);
                if (!fs.existsSync(lFull) || !fs.readFileSync(sFull).equals(fs.readFileSync(lFull))) {
                  trackedRels.add(rel);
                  if (!liveBaseline.has(rel)) {
                    liveBaseline.set(rel, {
                      existed: fs.existsSync(lFull),
                      beforeText: fs.existsSync(lFull) ? fs.readFileSync(lFull, 'utf8') : null
                    });
                  }
                  mutatedInRepair = true;
                }
              }
            }
          };
          scanShadowChanges('');
        }
        if (cycle > 1 && !mutatedInRepair) {
          for (const rel of trackedRels) {
            const dst = path.join(shadowDir, rel);
            if (!fs.existsSync(dst)) continue;
            const cur = fs.readFileSync(dst, 'utf8');
            const next = tryDeterministicShadowRepair(cur, feedback, rel, fallbackEdits);
            if (next !== cur) {
              fs.writeFileSync(dst, next, 'utf8');
              mutatedInRepair = true;
            }
          }
          if (!mutatedInRepair) break;
        }
      }

      const diagnostics = [];
      const structuralWarnings = {};
      for (const rel of trackedRels) {
        const shadowFile = path.join(shadowDir, rel);
        if (!fs.existsSync(shadowFile)) continue;
        const afterText = fs.readFileSync(shadowFile, 'utf8');
        const syn = await syntaxChecker({
          root: shadowDir,
          path: rel,
          filename: shadowFile,
          approve: async () => true,
          closing: () => false,
          execHeadless: (execArgs) => execFileAsync(
            execArgs.executable === 'python' ? resolvePy() : execArgs.executable,
            execArgs.args || [],
            { cwd: shadowDir, timeoutMs: execArgs.timeoutMs || 30000 }
          ),
          jailedPath: async (r, p) => path.join(r, normalizeSafeRel(p))
        }).catch((err) => ({
          ok: false,
          diagnostics: [{ path: rel, severity: 'error', message: String(err?.message || err) }]
        }));
        if (syn?.diagnostics?.length) diagnostics.push(...syn.diagnostics);
        else if (syn?.ok === false) diagnostics.push({ path: rel, severity: 'error', message: `Syntax check failed for ${rel}` });

        const base = liveBaseline.get(rel);
        if (base && typeof base.beforeText === 'string') {
          const stCheck = verifyStructuralIntegrity({
            path: rel,
            beforeContent: base.beforeText,
            afterContent: afterText,
            enforce: Boolean(enforceStructuralGuard)
          });
          if (stCheck.warnings?.length || stCheck.removedExports?.length) {
            structuralWarnings[rel] = { removedExports: stCheck.removedExports || [], warnings: stCheck.warnings || [] };
          }
          if (stCheck.diagnostics?.length) diagnostics.push(...stCheck.diagnostics);
        }

        for (const inv of invariants || []) {
          if (typeof inv === 'string' && inv.startsWith('must_contain:')) {
            const needle = inv.slice('must_contain:'.length);
            if (needle && !afterText.includes(needle)) {
              diagnostics.push({ path: rel, severity: 'error', message: `Invariant failed (missing "${needle}")` });
            }
          } else if (typeof inv === 'string' && inv.startsWith('forbid:')) {
            const needle = inv.slice('forbid:'.length);
            if (needle && afterText.includes(needle)) {
              diagnostics.push({ path: rel, severity: 'error', message: `Invariant failed (forbidden "${needle}" present)` });
            }
          }
        }
      }

      const shouldRunStaticReview = typeof staticReviewer === 'function' || staticReview === true || (staticReview !== false && !process.env.NODE_TEST_CONTEXT);
      if (diagnostics.length === 0 && shouldRunStaticReview) {
        if (typeof staticReviewer === 'function') {
          const revDiags = await staticReviewer({ shadowDir, files: [...trackedRels], cycle });
          if (Array.isArray(revDiags) && revDiags.length) diagnostics.push(...revDiags);
          lastStaticReview = { ran: true, defectCount: Array.isArray(revDiags) ? revDiags.length : 0 };
        } else {
          const auditScript = process.env.AUDIT_APP_SCRIPT || path.join(os.homedir(), '.gemini', 'config', 'skills', 'audit-app', 'scripts', 'audit_project.py');
          const codeRels = [...trackedRels].filter((r) => /\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|java|c|cpp|h|hpp|html)$/i.test(r));
          if (fs.existsSync(auditScript) && codeRels.length) {
            const auditDir = path.join(root, '.agents', 'worktrees');
            try { fs.mkdirSync(auditDir, { recursive: true }); } catch {}
            const outJson = path.join(fs.existsSync(auditDir) ? auditDir : os.tmpdir(), `mcp-audit-${runId}-${cycle}.json`);
            try {
              await execFileAsync(resolvePy(), ['-E', '-P', auditScript, shadowDir, '--mode', 'review', '--paths', ...codeRels, '--format', 'json', '-o', outJson], { cwd: shadowDir, timeoutMs: 45000 });
              const revDiags = [];
              if (fs.existsSync(outJson)) {
                const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8'));
                const findings = Array.isArray(parsed?.findings) ? parsed.findings : [];
                for (const f of findings) {
                  const sev = String(f?.severity || '').toLowerCase();
                  if (sev === 'critical' || sev === 'high') {
                    revDiags.push({ path: f.file || codeRels[0], severity: 'error', message: `[audit-app ${sev}] ${f.rule_id || ''}: ${f.message || f.title || 'defect'}` });
                  }
                }
              }
              diagnostics.push(...revDiags);
              lastStaticReview = { ran: true, defectCount: revDiags.length };
            } catch {
              lastStaticReview = { ran: false, defectCount: 0, skipped: true };
            } finally {
              try { if (fs.existsSync(outJson)) fs.rmSync(outJson, { force: true }); } catch {}
            }
          } else {
            lastStaticReview = { ran: false, defectCount: 0, skipped: true };
          }
        }
      }

      let oracleOut = null;
      if (diagnostics.length === 0 && oracle?.executable) {
        const t0 = Date.now();
        const rawOracle = await execFileAsync(oracle.executable, oracle.args || [], {
          cwd: shadowDir,
          timeoutMs: oracle.timeoutMs || 60000
        });
        oracleOut = {
          passed: rawOracle.exitCode === 0 && !rawOracle.timedOut,
          executable: path.basename(String(oracle.executable)),
          args: oracle.args || [],
          exitCode: rawOracle.exitCode,
          timedOut: rawOracle.timedOut,
          durationMs: Date.now() - t0,
          stdoutTail: rawOracle.stdout.slice(-1500),
          stderrTail: rawOracle.stderr.slice(-1500)
        };
      }

      const passedAll = diagnostics.length === 0 && (!oracle?.executable || Boolean(oracleOut?.passed));
      lastDiagnostics = diagnostics;
      lastTestReceipt = oracleOut || { passed: diagnostics.length === 0, exitCode: diagnostics.length === 0 ? 0 : 1, durationMs: 0 };
      cycleHistory.push({
        cycle,
        ...(cycleWorkerMeta || {}),
        changedFiles: [...trackedRels],
        diagnosticsCount: diagnostics.length,
        oracleExitCode: oracleOut ? oracleOut.exitCode : null,
        passed: passedAll
      });

      if (passedAll) {
        const snapshotId = `coding-${runId}`;
        const snapDir = path.join(root, '.agents', 'snapshots', snapshotId);
        fs.mkdirSync(snapDir, { recursive: true });
        const structuredDiff = [];
        const promotionPlan = [];
        const addedFiles = [];

        for (const rel of trackedRels) {
          const shadowFile = path.join(shadowDir, rel);
          if (!fs.existsSync(shadowFile)) continue;
          const afterBuf = fs.readFileSync(shadowFile);
          const base = liveBaseline.get(rel) || { existed: false, beforeText: null };
          const liveTarget = jailedPath ? await jailedPath(root, rel, true) : path.join(root, rel);
          if (!base.existed) addedFiles.push(rel);
          if (promote === false) {
            const stagedPath = path.join(snapDir, rel);
            fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
            fs.writeFileSync(stagedPath, afterBuf);
          } else if (base.existed && fs.existsSync(liveTarget)) {
            const backupPath = path.join(snapDir, rel);
            fs.mkdirSync(path.dirname(backupPath), { recursive: true });
            fs.copyFileSync(liveTarget, backupPath);
          }
          structuredDiff.push(buildCompactStructuredDiff(base.beforeText, afterBuf.toString('utf8'), rel));
          promotionPlan.push({ rel, liveTarget, existed: base.existed, afterBuf });
        }

        fs.writeFileSync(
          path.join(snapDir, '.snapshot-meta.json'),
          JSON.stringify({
            id: snapshotId,
            kind: promote === false ? 'staged' : 'backup',
            spec: spec.slice(0, 500),
            createdAt: new Date().toISOString(),
            promoted: promote !== false,
            files: [...trackedRels],
            addedFiles
          }, null, 2) + '\n',
          'utf8'
        );

        const promotedFiles = [];
        if (promote !== false) {
          try {
            for (const item of promotionPlan) {
              fs.mkdirSync(path.dirname(item.liveTarget), { recursive: true });
              const tmp = `${item.liveTarget}.${snapshotId}.tmp`;
              fs.writeFileSync(tmp, item.afterBuf);
              fs.renameSync(tmp, item.liveTarget);
              promotedFiles.push(item.rel);
            }
          } catch (promoErr) {
            for (const rel of promotedFiles) {
              const item = promotionPlan.find((p) => p.rel === rel);
              if (!item) continue;
              try {
                if (item.existed) fs.copyFileSync(path.join(snapDir, rel), item.liveTarget);
                else if (fs.existsSync(item.liveTarget)) fs.rmSync(item.liveTarget, { force: true });
              } catch {}
            }
            throw promoErr;
          }
        }

        if (cycle > 1 && firstCycleFailure) {
          try {
            const recFn = recordFixFn || (await import('../memory/fix-ledger.mjs')).recordFix;
            await recFn({
              root,
              errorSignature: firstCycleFailure.slice(0, 400),
              rootCause: `coding_task spec: ${spec.slice(0, 300)}`,
              solution: structuredDiff.map((d) => `${d.path} (+${d.addedLines}/-${d.removedLines})`).join(', ') || 'Repaired in shadow worktree',
              tags: ['coding_task', 'auto_repair']
            });
          } catch {}
        }

        const tierChain = cycleHistory.map((c) => c.tier).filter(Boolean);
        return {
          ok: true,
          spec: spec.slice(0, 500),
          isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay',
          promoted: promote !== false,
          snapshotId,
          cyclesUsed: cycle,
          changedFiles: [...trackedRels],
          promotedFiles,
          structuredDiff,
          staticReview: lastStaticReview,
          testReceipt: { ...lastTestReceipt, cyclesUsed: cycle },
          ...(tierChain.length ? {
            routing: {
              initialTier: tierChain[0],
              finalTier: tierChain.at(-1),
              escalated: cycleHistory.some((c) => Boolean(c.escalatedFrom)),
              tierChain
            }
          } : {}),
          cycleHistory
        };
      }

      feedback = [
        ...diagnostics.map((d) => `${d.path || 'file'}: ${d.message}`),
        oracleOut?.stderrTail || '',
        oracleOut?.stdoutTail || ''
      ].filter(Boolean).join('\n').slice(0, 3000);
      if (cycle === 1 && feedback) firstCycleFailure = feedback;
    }

    const failedTierChain = cycleHistory.map((c) => c.tier).filter(Boolean);
    return {
      ok: false,
      promoted: false,
      isolationMode: usedGitWorktree ? 'git-worktree' : 'overlay',
      reason: lastDiagnostics.length ? 'syntax_or_structural_or_invariant_failed' : 'acceptance_oracle_failed',
      cyclesUsed: cycleHistory.length,
      diagnostics: lastDiagnostics,
      staticReview: lastStaticReview,
      testReceipt: lastTestReceipt,
      ...(failedTierChain.length ? {
        routing: {
          initialTier: failedTierChain[0],
          finalTier: failedTierChain.at(-1),
          escalated: cycleHistory.some((c) => Boolean(c.escalatedFrom)),
          tierChain: failedTierChain
        }
      } : {}),
      cycleHistory
    };
  } finally {
    try {
      const jn = path.join(shadowDir, 'node_modules');
      if (fs.existsSync(jn) && fs.lstatSync(jn).isSymbolicLink()) fs.unlinkSync(jn);
    } catch {}
    if (usedGitWorktree) {
      try {
        await gitExecOrThrow(['worktree', 'remove', '--force', shadowDir], { cwd: root, timeoutMs: 8000 });
        await gitExecOrThrow(['worktree', 'prune'], { cwd: root, timeoutMs: 5000 });
      } catch {}
    }
    try { fs.rmSync(shadowDir, { recursive: true, force: true }); } catch {}
  }
}

function sanitizeSlugSegment(raw, fallback = 'default') {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || fallback;
}

function globPatternToRegExp(pattern) {
  let norm = String(pattern || '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!norm) return null;
  if (norm.endsWith('/')) norm += '**';
  let reStr = '^';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === '*' && norm[i + 1] === '*') {
      if (norm[i + 2] === '/') {
        reStr += '(?:.+/)?';
        i += 2;
      } else {
        reStr += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      reStr += '[^/]*';
    } else if (ch === '?') {
      reStr += '[^/]';
    } else if ('\\.^$+()[]{}|'.includes(ch)) {
      reStr += '\\' + ch;
    } else {
      reStr += ch;
    }
  }
  reStr += '$';
  return new RegExp(reStr);
}

function matchesAnyLaneGlob(relPath, globs = []) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
  for (const g of Array.isArray(globs) ? globs : []) {
    const re = globPatternToRegExp(g);
    if (re && re.test(clean)) return true;
  }
  return false;
}

function hashLaneFileState(absPath) {
  try {
    if (fs.existsSync(absPath) && fs.lstatSync(absPath).isFile()) {
      return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
    }
  } catch {}
  return '__DELETED__';
}

function scanLaneOverlayFiles(dirAbs) {
  const out = {};
  const walk = (relDir = '') => {
    const abs = relDir ? path.join(dirAbs, relDir) : dirAbs;
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (OVERLAY_SKIP_DIRS.has(entry.name) || entry.name.startsWith('scratch_')) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const full = path.join(dirAbs, rel);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) out[rel] = hashLaneFileState(full);
    }
  };
  walk('');
  return out;
}

function parsePorcelainPaths(porcelainOut) {
  const entries = [];
  for (const line of String(porcelainOut || '').split(/\r?\n/).filter(Boolean)) {
    const status = line.slice(0, 2);
    const rawRest = line.slice(3).trim();
    if ((status.startsWith('R') || status.startsWith('C')) && rawRest.includes(' -> ')) {
      const [oldPart, newPart] = rawRest.split(' -> ').map((s) => s.trim().replace(/^"(.*)"$/, '$1').replace(/\\/g, '/'));
      if (status.startsWith('R') && oldPart) entries.push({ status: 'D', rel: oldPart });
      if (newPart) entries.push({ status: 'M', rel: newPart });
    } else {
      const rel = rawRest.replace(/^"(.*)"$/, '$1').replace(/\\/g, '/');
      if (rel && !rel.endsWith('/')) entries.push({ status, rel });
    }
  }
  return entries.filter(
    (item) => item.rel && item.rel !== 'node_modules' && !item.rel.startsWith('.agents/') && !item.rel.startsWith('.worktrees/')
  );
}

export async function managePersistentLane({
  root,
  action = 'create',
  planSlug = 'default',
  lane = 'worker',
  ownedGlobs = [],
  forbiddenGlobs = [],
  executable = null,
  args = [],
  timeoutMs = 60000,
  force = false,
  jailedPath = null
} = {}) {
  if (!root || !fs.existsSync(root)) {
    return { ok: false, error: 'Valid workspace root required' };
  }
  const pSlug = sanitizeSlugSegment(planSlug, 'default');
  const lSlug = sanitizeSlugSegment(lane, 'worker');
  const laneRel = `.worktrees/${pSlug}/${lSlug}`;
  const laneAbs = path.join(root, '.worktrees', pSlug, lSlug);
  const metaPath = path.join(root, '.agents', 'lanes', pSlug, `${lSlug}.json`);

  if (action === 'create') {
    fs.mkdirSync(path.dirname(laneAbs), { recursive: true });
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    let usedGitWorktree = false;
    if (!fs.existsSync(path.join(laneAbs, '.git'))) {
      if (await isGitWorkTree(root)) {
        try {
          await gitExecOrThrow(['worktree', 'add', '--detach', laneAbs, 'HEAD'], { cwd: root, timeoutMs: 25000 });
          usedGitWorktree = true;
        } catch {
          usedGitWorktree = false;
        }
      }
      copyLightOverlay(root, laneAbs, { deltaOnly: usedGitWorktree });
      if (usedGitWorktree) {
        try {
          const deletedOut = await gitExecOrThrow(['ls-files', '-d', '-z'], { cwd: root, timeoutMs: 4000 });
          for (const delRel of deletedOut.split('\0').filter(Boolean)) {
            const safeDel = normalizeSafeRel(delRel);
            const delTarget = path.join(laneAbs, safeDel);
            if (fs.existsSync(delTarget)) fs.rmSync(delTarget, { force: true });
          }
        } catch {}
      }
    } else {
      usedGitWorktree = true;
    }
    const rootNodeModules = path.join(root, 'node_modules');
    const laneNodeModules = path.join(laneAbs, 'node_modules');
    if (fs.existsSync(rootNodeModules) && !fs.existsSync(laneNodeModules)) {
      try { fs.symlinkSync(rootNodeModules, laneNodeModules, 'junction'); } catch {}
    }
    const laneIsGit = await isGitWorkTree(laneAbs);
    const baseSha = laneIsGit
      ? (await gitExecOrThrow(['rev-parse', 'HEAD'], { cwd: laneAbs })).trim()
      : null;
    let baselineHashes = {};
    if (laneIsGit) {
      try {
        const initPorcelain = await gitExecOrThrow(['status', '--porcelain', '-uall'], { cwd: laneAbs });
        for (const item of parsePorcelainPaths(initPorcelain)) {
          baselineHashes[item.rel] = hashLaneFileState(path.join(laneAbs, item.rel));
        }
      } catch {}
    } else {
      baselineHashes = scanLaneOverlayFiles(laneAbs);
    }
    const meta = {
      planSlug: pSlug,
      lane: lSlug,
      laneRel,
      laneAbs,
      usedGitWorktree,
      baseSha,
      ownedGlobs: Array.isArray(ownedGlobs) ? ownedGlobs.filter(Boolean) : [],
      forbiddenGlobs: Array.isArray(forbiddenGlobs) ? forbiddenGlobs.filter(Boolean) : [],
      baselineHashes,
      promoted: false,
      createdAt: new Date().toISOString()
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    const { baselineHashes: _bh, ...publicMeta } = meta;
    return { ok: true, action: 'create', ...publicMeta, baselineDirtyCount: Object.keys(baselineHashes).length };
  }

  let savedMeta = null;
  if (fs.existsSync(metaPath)) {
    try { savedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch {}
  }
  const effOwned = (Array.isArray(ownedGlobs) && ownedGlobs.length) ? ownedGlobs : (savedMeta?.ownedGlobs || []);
  const effForbidden = (Array.isArray(forbiddenGlobs) && forbiddenGlobs.length) ? forbiddenGlobs : (savedMeta?.forbiddenGlobs || []);

  const collectLaneDirtyFiles = async () => {
    if (!fs.existsSync(laneAbs)) return [];
    const byRel = new Map();
    const baseHashes = savedMeta?.baselineHashes || {};
    if (await isGitWorkTree(laneAbs)) {
      try {
        if (savedMeta?.baseSha) {
          const headNow = (await gitExecOrThrow(['rev-parse', 'HEAD'], { cwd: laneAbs })).trim();
          if (headNow && headNow !== savedMeta.baseSha) {
            const committedOut = await gitExecOrThrow(
              ['diff', '--name-status', '--find-renames', `${savedMeta.baseSha}..${headNow}`],
              { cwd: laneAbs }
            );
            for (const line of committedOut.split(/\r?\n/).filter(Boolean)) {
              const parts = line.split('\t');
              const code = parts[0] || 'M';
              if (code.startsWith('R') && parts[1] && parts[2]) {
                byRel.set(parts[1].replace(/\\/g, '/'), 'D');
                byRel.set(parts[2].replace(/\\/g, '/'), 'M');
              } else if (parts[1]) {
                byRel.set(parts[1].replace(/\\/g, '/'), code.startsWith('D') ? 'D' : 'M');
              }
            }
          }
        }
        const out = await gitExecOrThrow(['status', '--porcelain', '-uall'], { cwd: laneAbs });
        for (const item of parsePorcelainPaths(out)) {
          const curHash = hashLaneFileState(path.join(laneAbs, item.rel));
          if (!byRel.has(item.rel) && Object.hasOwn(baseHashes, item.rel) && baseHashes[item.rel] === curHash) {
            continue;
          }
          byRel.set(item.rel, item.status.includes('D') || curHash === '__DELETED__' ? 'D' : 'M');
        }
      } catch {}
    } else {
      const currentOverlay = scanLaneOverlayFiles(laneAbs);
      for (const [rel, curHash] of Object.entries(currentOverlay)) {
        if (baseHashes[rel] !== curHash) byRel.set(rel, 'M');
      }
      for (const rel of Object.keys(baseHashes)) {
        if (!Object.hasOwn(currentOverlay, rel)) byRel.set(rel, 'D');
      }
    }
    return [...byRel.entries()]
      .filter(([rel]) => {
        if (!rel || rel === 'node_modules' || rel.startsWith('.agents/') || rel.startsWith('.worktrees/')) return false;
        if (Object.hasOwn(baseHashes, rel) && hashLaneFileState(path.join(laneAbs, rel)) === baseHashes[rel]) return false;
        return true;
      })
      .map(([rel, status]) => ({ rel, status }));
  };

  if (action === 'status') {
    const dirty = await collectLaneDirtyFiles();
    return { ok: true, action: 'status', exists: fs.existsSync(laneAbs), laneRel, laneAbs, dirtyFiles: dirty.map((d) => d.rel), meta: savedMeta };
  }

  if (action === 'merge') {
    if (!fs.existsSync(laneAbs)) return { ok: false, promoted: false, error: `Lane worktree not found: ${laneRel}` };
    const dirty = await collectLaneDirtyFiles();
    const changedRels = dirty.map((d) => d.rel);
    const violations = [];
    for (const rel of changedRels) {
      if (effForbidden.length && matchesAnyLaneGlob(rel, effForbidden)) {
        violations.push(rel);
      } else if (effOwned.length && !matchesAnyLaneGlob(rel, effOwned)) {
        violations.push(rel);
      }
    }
    if (violations.length > 0) {
      return {
        ok: false,
        promoted: false,
        reason: 'lane_ownership_violation',
        violations,
        ownedGlobs: effOwned,
        forbiddenGlobs: effForbidden
      };
    }

    let verification = null;
    if (executable) {
      assertNoJevTamperInExec(executable, args);
      const exeBase = path.basename(String(executable)).toLowerCase();
      if (BLOCKED_SHADOW_SHELLS.has(exeBase)) {
        throw new Error(`Lane merge verification forbids raw shell binary "${exeBase}"`);
      }
      verification = await execFileAsync(executable, args, { cwd: laneAbs, timeoutMs });
      if (verification.exitCode !== 0 || verification.timedOut) {
        return { ok: false, promoted: false, reason: 'verification_command_failed', verification };
      }
    }

    const snapId = `lane-${pSlug}-${lSlug}-${Date.now().toString(36)}`;
    const snapDir = path.join(root, '.agents', 'snapshots', snapId);
    fs.mkdirSync(snapDir, { recursive: true });
    const promotedFiles = [];
    for (const item of dirty) {
      const safeRel = normalizeSafeRel(item.rel);
      const liveTarget = jailedPath ? await jailedPath(root, safeRel, true) : path.join(root, safeRel);
      const laneSource = path.join(laneAbs, safeRel);
      if (fs.existsSync(liveTarget) && fs.statSync(liveTarget).isFile()) {
        const snapTarget = path.join(snapDir, safeRel);
        fs.mkdirSync(path.dirname(snapTarget), { recursive: true });
        fs.copyFileSync(liveTarget, snapTarget);
      }
      if (item.status.includes('D') || !fs.existsSync(laneSource)) {
        if (fs.existsSync(liveTarget)) fs.rmSync(liveTarget, { force: true });
      } else {
        fs.mkdirSync(path.dirname(liveTarget), { recursive: true });
        const tmp = `${liveTarget}.lane-${randomUUID().slice(0, 6)}.tmp`;
        fs.copyFileSync(laneSource, tmp);
        fs.renameSync(tmp, liveTarget);
      }
      promotedFiles.push(safeRel);
    }
    if (savedMeta) {
      fs.writeFileSync(metaPath, JSON.stringify({ ...savedMeta, promoted: true, promotedAt: new Date().toISOString(), promotedFiles }, null, 2) + '\n', 'utf8');
    }
    return { ok: true, action: 'merge', promoted: true, promotedFiles, snapshotBackup: `.agents/snapshots/${snapId}`, verification };
  }

  if (action === 'cleanup') {
    if (fs.existsSync(laneAbs)) {
      const dirty = await collectLaneDirtyFiles();
      if (dirty.length > 0 && !savedMeta?.promoted && !force) {
        return {
          ok: false,
          action: 'cleanup',
          reason: 'uncommitted_lane_changes',
          dirtyFiles: dirty.map((d) => d.rel)
        };
      }
      try {
        const jn = path.join(laneAbs, 'node_modules');
        if (fs.existsSync(jn) && fs.lstatSync(jn).isSymbolicLink()) fs.unlinkSync(jn);
      } catch {}
      if (await isGitWorkTree(root)) {
        try {
          await gitExecOrThrow(['worktree', 'remove', '--force', laneAbs], { cwd: root, timeoutMs: 8000 });
          await gitExecOrThrow(['worktree', 'prune'], { cwd: root, timeoutMs: 5000 });
        } catch {}
      }
      fs.rmSync(laneAbs, { recursive: true, force: true });
    }
    if (fs.existsSync(metaPath)) fs.rmSync(metaPath, { force: true });
    return { ok: true, action: 'cleanup', laneRel, laneAbs };
  }

  throw new Error(`Unsupported persistent lane action: ${action}`);
}
