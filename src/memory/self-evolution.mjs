/**
 * self-evolution.mjs — Closed-Loop Self-Healing, Causal Error->Pass Learning & Payload Diet
 */
import fs from 'node:fs';
import path from 'node:path';

const OBSERVATION_ONLY_TOOLS = new Set([
  'native_job_status', 'job_output', 'job_list', 'activity_stream',
  'list_workspaces', 'workspace_bootstrap', 'task_follow_up', 'task_checkpoint', 'select_workspace'
]);
const OBSERVATION_RECOVERY_PREFIXES = [
  'native_job_status:', 'job_output:', 'job_list:', 'activity_stream:',
  'workspace_bootstrap', 'task_follow_up', 'task_checkpoint', 'list_workspaces'
];

export function isObservationOnlyRecovery(toolName = '', args = {}, recoveryKey = '') {
  if (OBSERVATION_ONLY_TOOLS.has(toolName)) return true;
  const rk = String(recoveryKey || '');
  if (OBSERVATION_RECOVERY_PREFIXES.some((p) => rk.startsWith(p))) return true;
  if (toolName === 'memory_record' && ['brief', 'search', 'timeline', 'get_observations', 'handbrake', 'cache_status'].includes(args?.action)) {
    return true;
  }
  if (toolName === 'batch_action') {
    const hasMutOrExec = Boolean(
      args?.dsh_exec || args?.dsh_exec_chain?.length || args?.daemon_exec ||
      args?.edits?.length || args?.files?.length || args?.coding_task ||
      args?.autoRepair?.enabled || args?.searches?.some((s) => s?.code_audit === 'jev' || s?.visual_eval)
    );
    if (!hasMutOrExec && !args?.reads) return true;
  }
  return false;
}

export function isCausalRecoveryPair(prevFail, recovery, { toolName = '', args = {} } = {}) {
  if (!prevFail || !recovery?.recoveryKey) return false;
  const fc = String(prevFail.failureClass || '');
  const rk = String(recovery.recoveryKey || '');
  if (isObservationOnlyRecovery(toolName, args, rk)) return fc === 'timeout';
  if (rk === 'batch_action:reads') return fc === 'edit_mismatch' || fc === 'path_or_enoent';
  if (fc === 'jev_gate_unverified') return rk.includes('jev') || rk.includes('surgical_edits') || rk.startsWith('dsh_exec:');
  if (prevFail.failedTarget && rk === `tool:${prevFail.failedTarget}`) return false;
  return true;
}

export function scrubSpuriousEnvFacts(envFacts = {}) {
  let scrubbed = 0;
  for (const fact of Object.values(envFacts || {})) {
    if (!fact || fact.status === 'dropped') continue;
    if (!isCausalRecoveryPair({ failureClass: fact.failureClass, failedTarget: fact.failedTarget }, { recoveryKey: fact.recoveryKey })) {
      fact.status = 'dropped';
      fact.dropReason = 'non_causal_pair';
      scrubbed++;
    }
  }
  return scrubbed;
}

export function selectRelevantMicroskills(activeFacts = [], { toolName = '', args = {}, maxChars = 480 } = {}) {
  if (!Array.isArray(activeFacts) || !activeFacts.length) return { count: 0, facts: [], formatted: '' };
  const execHint = String(args?.dsh_exec?.executable || args?.executable || '').toLowerCase();
  const hasEdits = Boolean(args?.edits?.length || toolName === 'edit');
  const scored = activeFacts.map((f) => {
    let relevance = (f.confirmedSessions?.length || 0) * 2;
    const text = `${f.failedTarget || ''} ${f.failureClass || ''} ${f.ruleText || ''}`.toLowerCase();
    if (execHint && text.includes(execHint)) relevance += 6;
    if (hasEdits && (f.failureClass === 'edit_mismatch' || f.failureClass === 'syntax_error')) relevance += 5;
    if (toolName && String(f.failedTarget || '').toLowerCase().includes(toolName.toLowerCase())) relevance += 2;
    return { f, relevance };
  }).sort((a, b) => b.relevance - a.relevance || (b.f.updatedAt || 0) - (a.f.updatedAt || 0));

  const header = 'REPO ENVFACTS (verified zero-LLM micro-skills):';
  let used = header.length + 1;
  const lines = [], chosen = [];
  for (const { f } of scored) {
    const bullet = `- [${f.failureClass}] ${f.ruleText}`;
    if (used + bullet.length + 1 > maxChars) break;
    lines.push(bullet);
    used += bullet.length + 1;
    chosen.push(f);
  }
  return { count: chosen.length, facts: chosen, formatted: chosen.length ? `${header}\n${lines.join('\n')}` : '' };
}

export function healRedundantWorkspaceSubpath(callRoot, workspaceName, rawPath, existsSyncFn = fs.existsSync) {
  if (typeof rawPath !== 'string' || !rawPath || path.isAbsolute(rawPath) || path.win32.isAbsolute(rawPath) || rawPath.includes('..') || rawPath.includes(':')) {
    return rawPath;
  }
  const segs = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').split('/').filter(Boolean);
  if (segs.length < 2) return rawPath;
  const rootBase = path.basename(path.resolve(callRoot)).toLowerCase();
  const wsLower = String(workspaceName || '').toLowerCase();
  if (segs[0].toLowerCase() !== rootBase && (!wsLower || segs[0].toLowerCase() !== wsLower)) return rawPath;
  if (existsSyncFn(path.join(callRoot, ...segs))) return rawPath;
  const strippedRel = segs.slice(1).join('/');
  return existsSyncFn(path.join(callRoot, ...segs.slice(1))) ? strippedRel : rawPath;
}

export function buildCompactPdcaDelta(activePdca, { explicitPdca = false, pdcaMutated = false, useDeltaPayload = true } = {}) {
  if (!activePdca || (!explicitPdca && !activePdca.goal)) return {};
  if (explicitPdca || !useDeltaPayload) {
    const trimmedCycle = activePdca.cycle?.touchedFiles?.length > 12
      ? { ...activePdca.cycle, touchedFiles: activePdca.cycle.touchedFiles.slice(-12) }
      : activePdca.cycle;
    return { pdca: { revision: activePdca.revision, executionMode: activePdca.executionMode, goal: activePdca.goal, cycle: trimmedCycle, completedCycles: (activePdca.history ?? []).length } };
  }
  if (!pdcaMutated) return { pdca_rev: activePdca.revision };
  return { pdca: { revision: activePdca.revision, executionMode: activePdca.executionMode, goal: String(activePdca.goal || '').slice(0, 140), phase: activePdca.cycle?.phase ?? 'plan', score: activePdca.cycle?.checkResults?.score ?? null, passedAllGates: Boolean(activePdca.cycle?.checkResults?.passedAllGates) } };
}

function pickRootErrorLine(combinedErr = '') {
  const lines = combinedErr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^at\s+/.test(l) && !/^node:internal\//.test(l) && !/triggerUncaughtException/.test(l));
  return lines.find((l) => /(?:Assertion|Syntax|Type|Reference|Range)?Error\b|Exception:|ENOENT|WinError|FAILED|mismatch|missing/i.test(l)) || lines[0] || '';
}

export function createEpisodeHarvester({ recordFixFn, onFixHarvested, ttlMs = 10 * 60 * 1000 } = {}) {
  const openIssues = new Map();
  const extractTargetInfo = (args = {}) => {
    const editPaths = Array.isArray(args?.edits) ? args.edits.map((e) => e?.path || e?.file_path).filter(Boolean) : [];
    const writePaths = Array.isArray(args?.files) ? args.files.map((f) => f?.path || f?.file_path).filter(Boolean) : [];
    const sp = typeof (args?.file_path || args?.path) === 'string' ? (args.file_path || args.path) : '';
    const files = [...new Set([...editPaths, ...writePaths, ...(sp ? [sp] : [])])];
    const exe = String(args?.dsh_exec?.executable || args?.dsh_exec?.command || args?.executable || args?.command || '').trim();
    const exeArgs = Array.isArray(args?.dsh_exec?.args || args?.args) ? (args?.dsh_exec?.args || args?.args).slice(0, 3).join(' ') : '';
    return { files, exe, exeArgs };
  };

  const observeCall = async ({ sessionId = 'default', workspace = 'mcp', root, toolName = '', args = {}, ok = true, errorText = '', stderr = '', diagnostics = [], exitCode = null, nowMs = Date.now() } = {}) => {
    if (!root || typeof recordFixFn !== 'function') return null;
    const sid = String(sessionId || 'default').trim() || 'default';
    const existing = openIssues.get(sid);
    if (existing && nowMs - existing.at > ttlMs) openIssues.delete(sid);
    const combinedErr = [errorText, stderr, ...(Array.isArray(diagnostics) ? diagnostics.map((d) => d?.message || '') : [])].filter(Boolean).join('\n').trim();

    if (!ok) {
      if (!combinedErr || /FOLLOW_UP_REQUIRED|BOOTSTRAP_REQUIRED|CLAIM_CONFLICT|Owner denied/i.test(combinedErr)) return null;
      const { files, exe, exeArgs } = extractTargetInfo(args);
      if (!files.length && !exe) return null;
      const errLine = pickRootErrorLine(combinedErr);
      const normSig = errLine.replace(/[A-Za-z]:\\[^\s"']+/g, '<path>').replace(/\b\d{4,}\b/g, '<n>').trim().slice(0, 180);
      if (normSig.length < 8) return null;
      openIssues.set(sid, { sig: `${exe || toolName}: ${normSig}`, rawErr: errLine.slice(0, 220), files, exe, exeArgs, workspace, at: nowMs, stepsLeft: 4 });
      return null;
    }

    const issue = openIssues.get(sid);
    if (!issue) return null;
    if (isObservationOnlyRecovery(toolName, args) || (toolName === 'batch_action' && args?.reads && !args?.edits?.length && !args?.dsh_exec && !args?.files?.length)) {
      if (--issue.stepsLeft <= 0) openIssues.delete(sid);
      return null;
    }
    const { files, exe, exeArgs } = extractTargetInfo(args);
    const sameFileFixed = files.length > 0 && issue.files.some((f) => files.includes(f));
    const execVerified = Boolean(exe && (exitCode === 0 || exitCode === null) && (issue.exe || sameFileFixed));
    if (!sameFileFixed && !execVerified) {
      if (--issue.stepsLeft <= 0) openIssues.delete(sid);
      return null;
    }
    openIssues.delete(sid);
    const solution = [files.length ? `Updated ${files.slice(0, 3).join(', ')}` : '', exe ? `verified via ${exe}${exeArgs ? ' ' + exeArgs : ''}`.slice(0, 140) : ''].filter(Boolean).join(' and ');
    if (!solution) return null;
    const isConfounded = files.length > 1 || Boolean(issue.exe && !execVerified) || Boolean(issue.exeArgs && exeArgs && issue.exeArgs !== exeArgs && !sameFileFixed);
    const verdict = isConfounded ? 'confounded' : 'isolated';
    const fixState = verdict === 'isolated' ? 'approved' : 'candidate';
    const tags = ['auto-harvested', workspace, verdict, ...(exe ? [path.basename(exe).replace(/\.exe$/i, '').toLowerCase()] : []), sameFileFixed ? 'surgical-edit' : 'exec-recovery'];
    const res = await recordFixFn({ root, errorSignature: issue.sig, rootCause: `Observed failure during ${workspace} task: ${issue.rawErr}`, solution, tags, workspace, state: fixState }).catch(() => null);
    if (res?.ok && verdict === 'isolated' && typeof onFixHarvested === 'function') onFixHarvested(root, res);
    return res?.ok ? { id: res.id, deduplicated: res.deduplicated, errorSignature: issue.sig, verdict, state: fixState } : null;
  };
  return { observeCall, _openIssues: openIssues };
}

export async function appendBoundedJsonl(filePath, line, maxBytes = 524288) {
  try {
    const st = await fs.promises.lstat(filePath);
    if (st.isFile() && !st.isSymbolicLink() && st.size >= maxBytes) {
      await fs.promises.rename(filePath, `${filePath}.1`).catch(async () => {
        await fs.promises.rm(`${filePath}.1`, { force: true }).catch(() => {});
        await fs.promises.rename(filePath, `${filePath}.1`).catch(() => {});
      });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return;
  }
  await fs.promises.appendFile(filePath, line, 'utf8');
}
