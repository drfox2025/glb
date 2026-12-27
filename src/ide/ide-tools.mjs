import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { checkPolyglotSyntax, validateContentSyntax } from './ide-syntax.mjs';
import { verifyStructuralIntegrity, extractStructuredSymbols, analyzeCodeGraph, localCodeSearch, extractLocalFileOutline, readSymbol } from './ide-code-graph.mjs';
import { manageSnapshots, runGitOps } from './ide-git-snapshots.mjs';
import { closeAllDaemonSessions, manageDaemonSession, buildContextPack } from './ide-daemon.mjs';
import { buildSubagentPrompt, getHarnessSkillRoots, manageHarnessSkills, clearSessionSkills, getSessionSkillSnapshot, modulateSessionSkills, resolveNativeAgentBinary, prewarmSubagentPool, getSubagentPoolStatus, resetSubagentPoolState, runAgentBrowser, runSubagent, compressToolObservation, compressExecObservation, compactExecOutput } from './ide-subagents.mjs';
import { resolveSkylosRuntime, runSkylosVerify, runSkylosAudit } from './ide-skylos.mjs';

export {
  checkPolyglotSyntax,
  validateContentSyntax,
  verifyStructuralIntegrity,
  extractStructuredSymbols,
  analyzeCodeGraph,
  localCodeSearch,
  extractLocalFileOutline,
  readSymbol,
  manageSnapshots,
  runGitOps,
  closeAllDaemonSessions,
  manageDaemonSession,
  buildContextPack,
  buildSubagentPrompt,
  getHarnessSkillRoots,
  manageHarnessSkills,
  clearSessionSkills,
  getSessionSkillSnapshot,
  modulateSessionSkills,
  resolveNativeAgentBinary,
  prewarmSubagentPool,
  getSubagentPoolStatus,
  resetSubagentPoolState,
  runAgentBrowser,
  runSubagent,
  compressToolObservation,
  compressExecObservation,
  compactExecOutput,
  resolveSkylosRuntime,
  runSkylosVerify,
  runSkylosAudit
};

function computeLineOffsets(content) {
  const offsets = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function replaceWithinTarget(target, oldStr, newStr, replaceAll, filePath) {
  if (replaceAll && !String(oldStr ?? '').trim()) {
    throw Error(`replace_all requires a non-whitespace old_string in ${filePath}`);
  }
  let needle = oldStr;
  let replacement = newStr;
  let matches = target.split(needle).length - 1;
  if (matches === 0) {
    const targetHasCrlf = target.includes('\r\n');
    const oldHasCrlf = oldStr.includes('\r\n');
    if (targetHasCrlf !== oldHasCrlf) {
      needle = targetHasCrlf ? oldStr.replace(/\r?\n/g, '\r\n') : oldStr.replace(/\r\n/g, '\n');
      replacement = targetHasCrlf ? newStr.replace(/\r?\n/g, '\r\n') : newStr.replace(/\r\n/g, '\n');
      matches = target.split(needle).length - 1;
    }
  }
  if (matches === 0) {
    const eol = target.includes('\r\n') ? '\r\n' : '\n';
    const targetLines = target.split(/\r?\n/);
    const needleLines = oldStr.split(/\r?\n/).map(l => l.trimEnd());
    while (needleLines.length > 1 && needleLines[0] === '') needleLines.shift();
    while (needleLines.length > 1 && needleLines.at(-1) === '') needleLines.pop();
    if (needleLines.length >= 1) {
      const candidateIndices = [];
      for (let i = 0; i <= targetLines.length - needleLines.length; i++) {
        let ok = true;
        for (let j = 0; j < needleLines.length; j++) {
          if (targetLines[i + j].trim() !== needleLines[j].trim()) {
            ok = false;
            break;
          }
        }
        if (ok) candidateIndices.push(i);
      }
      if (candidateIndices.length === 1 || (replaceAll && candidateIndices.length >= 1)) {
        const repLinesRaw = newStr.split(/\r?\n/);
        for (let k = candidateIndices.length - 1; k >= 0; k--) {
          const idx = candidateIndices[k];
          const targetIndent = (targetLines[idx].match(/^\s*/)?.[0]) ?? '';
          const needleIndent = (needleLines[0].match(/^\s*/)?.[0]) ?? '';
          const adjustedRep = repLinesRaw.map(line => {
            if (!line.trim()) return '';
            if (needleIndent && line.startsWith(needleIndent)) {
              return targetIndent + line.slice(needleIndent.length);
            }
            return line;
          });
          targetLines.splice(idx, needleLines.length, ...adjustedRep);
          if (!replaceAll) break;
        }
        return targetLines.join(eol);
      }
      const needleNonEmpty = needleLines.map(l => l.trim()).filter(Boolean);
      if (needleNonEmpty.length >= 2) {
        const spanMatches = [];
        for (let i = 0; i < targetLines.length; i++) {
          if (targetLines[i].trim() !== needleNonEmpty[0]) continue;
          let ti = i, ni = 0, blanks = 0;
          while (ti < targetLines.length && ni < needleNonEmpty.length) {
            const cur = targetLines[ti].trim();
            if (!cur) {
              blanks++;
              if (blanks > 6) break;
              ti++;
              continue;
            }
            if (cur !== needleNonEmpty[ni]) break;
            ni++;
            ti++;
          }
          if (ni === needleNonEmpty.length) spanMatches.push({ start: i, len: ti - i });
        }
        if (spanMatches.length === 1 || (replaceAll && spanMatches.length >= 1)) {
          const repLinesRaw = newStr.split(/\r?\n/);
          const needleIndent = (needleLines.find(l => l.trim())?.match(/^\s*/)?.[0]) ?? '';
          for (let k = spanMatches.length - 1; k >= 0; k--) {
            const { start, len } = spanMatches[k];
            const targetIndent = (targetLines[start].match(/^\s*/)?.[0]) ?? '';
            const adjustedRep = repLinesRaw.map(line => {
              if (!line.trim()) return '';
              if (needleIndent && line.startsWith(needleIndent)) return targetIndent + line.slice(needleIndent.length);
              return line;
            });
            targetLines.splice(start, len, ...adjustedRep);
            if (!replaceAll) break;
          }
          return targetLines.join(eol);
        }
      }
    }
  }
  if (matches === 0) {
    // Idempotent check for Dual-MCP (@Local MCP + @Local MCP 2) or retried edits:
    // If oldStr is no longer present, check whether newStr is already uniquely applied in target.
    const cleanNew = newStr.trim();
    const cleanOld = oldStr.trim();
    if (cleanNew.length > 0 && cleanNew !== cleanOld) {
      const oldFirstLine = cleanOld.split(/\r?\n/)[0]?.trim() ?? '';
      const newFirstLine = cleanNew.split(/\r?\n/)[0]?.trim() ?? '';
      const oldLastLine = cleanOld.split(/\r?\n/).at(-1)?.trim() ?? '';
      const newLastLine = cleanNew.split(/\r?\n/).at(-1)?.trim() ?? '';
      const hasContextAnchor = cleanNew.length >= 12 ||
        cleanNew.includes(cleanOld) ||
        (oldFirstLine.length >= 4 && oldFirstLine === newFirstLine) ||
        (oldLastLine.length >= 4 && oldLastLine === newLastLine);
      if (hasContextAnchor) {
        const targetHasCrlf = target.includes('\r\n');
        const normalizedRep = targetHasCrlf ? newStr.replace(/\r?\n/g, '\r\n') : newStr.replace(/\r\n/g, '\n');
        const repExactMatches = target.split(normalizedRep).length - 1;
        if (repExactMatches === 1 || (replaceAll && repExactMatches >= 1)) {
          return target;
        }
        const targetLines = target.split(/\r?\n/);
        const repLines = newStr.split(/\r?\n/).map(l => l.trimEnd());
        while (repLines.length > 1 && repLines[0] === '') repLines.shift();
        while (repLines.length > 1 && repLines.at(-1) === '') repLines.pop();
        if (repLines.length >= 1) {
          let trimmedMatches = 0;
          for (let i = 0; i <= targetLines.length - repLines.length; i++) {
            let ok = true;
            for (let j = 0; j < repLines.length; j++) {
              if (targetLines[i + j].trim() !== repLines[j].trim()) {
                ok = false;
                break;
              }
            }
            if (ok) trimmedMatches++;
          }
          if (trimmedMatches === 1 || (replaceAll && trimmedMatches >= 1)) {
            return target;
          }
        }
      }
    }
  }
  if (matches === 0 || (!replaceAll && matches !== 1)) {
    throw Error(`Edit text must occur ${replaceAll ? 'at least once' : 'exactly once'} in ${filePath}`);
  }
  return replaceAll ? target.split(needle).join(replacement) : target.replace(needle, () => replacement);
}

export function computeLineRangeHash(content, startLine, endLine) {
  const lines = String(content ?? '').split(/\r?\n/);
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.min(lines.length, Math.max(s, Number(endLine) || s));
  const sliceText = lines.slice(s - 1, e).join('\n');
  return createHash('sha256').update(sliceText, 'utf8').digest('hex');
}

export function applySurgicalEdit(content, rawEdit, filePath = rawEdit?.path ?? '') {
  if (typeof content !== 'string') throw Error('Editable content must be a string');
  if (!rawEdit || typeof rawEdit !== 'object') throw Error('Invalid edit payload');

  // Upgrade #2A: Unified Diff Hunk Patching (`unified_diff` without `old_string`)
  if (typeof rawEdit.unified_diff === 'string' && rawEdit.unified_diff.trim()) {
    const diffText = rawEdit.encoding === 'base64'
      ? Buffer.from(rawEdit.unified_diff, 'base64').toString('utf8')
      : rawEdit.unified_diff;
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const fileLines = content.split(/\r?\n/);
    const diffLines = diffText.split(/\r?\n/);
    const hunks = [];
    let currentHunk = null;
    for (const dLine of diffLines) {
      const m = dLine.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (m) {
        currentHunk = { oldStart: Number(m[1]), lines: [] };
        hunks.push(currentHunk);
        continue;
      }
      if (!currentHunk) continue;
      if (dLine.startsWith('--- ') || dLine.startsWith('+++ ') || dLine.startsWith('\\ No newline')) continue;
      if (dLine.startsWith('+') || dLine.startsWith('-') || dLine.startsWith(' ') || dLine === '') {
        currentHunk.lines.push(dLine === '' ? ' ' : dLine);
      }
    }
    if (!hunks.length) throw Error(`No valid @@ unified diff hunks in ${filePath}`);
    for (let h = hunks.length - 1; h >= 0; h--) {
      const hunk = hunks[h];
      const oldChunk = hunk.lines.filter(l => !l.startsWith('+')).map(l => l.slice(1));
      const newChunk = hunk.lines.filter(l => !l.startsWith('-')).map(l => l.slice(1));
      while (oldChunk.length > 0 && oldChunk.at(-1) === '' && newChunk.at(-1) === '' && hunk.lines.at(-1) === ' ') {
        oldChunk.pop();
        newChunk.pop();
        hunk.lines.pop();
      }
      let matchIdx = -1;
      const preferredIdx = Math.max(0, hunk.oldStart - 1);
      const matchesAt = idx => {
        if (idx < 0 || idx + oldChunk.length > fileLines.length) return false;
        for (let j = 0; j < oldChunk.length; j++) {
          if (fileLines[idx + j].trim() !== oldChunk[j].trim()) return false;
        }
        return true;
      };
      if (matchesAt(preferredIdx)) {
        matchIdx = preferredIdx;
      } else {
        for (let delta = 1; delta <= fileLines.length; delta++) {
          if (matchesAt(preferredIdx - delta)) { matchIdx = preferredIdx - delta; break; }
          if (matchesAt(preferredIdx + delta)) { matchIdx = preferredIdx + delta; break; }
        }
      }
      if (matchIdx < 0) {
        const matchesNewAt = idx => {
          if (newChunk.length === 0 || idx < 0 || idx + newChunk.length > fileLines.length) return false;
          for (let j = 0; j < newChunk.length; j++) {
            if (fileLines[idx + j].trim() !== newChunk[j].trim()) return false;
          }
          return true;
        };
        let alreadyApplied = matchesNewAt(preferredIdx);
        if (!alreadyApplied) {
          for (let delta = 1; delta <= fileLines.length; delta++) {
            if (matchesNewAt(preferredIdx - delta) || matchesNewAt(preferredIdx + delta)) {
              alreadyApplied = true;
              break;
            }
          }
        }
        if (alreadyApplied) continue;
        throw Error(`Unified diff hunk at line ${hunk.oldStart} did not match ${filePath}`);
      }
      fileLines.splice(matchIdx, oldChunk.length, ...newChunk);
    }
    return fileLines.join(eol);
  }

  // Upgrade #2B: Direct Line-Range Replacement (`start_line` + `end_line` + `new_string` without `old_string`)
  if ((rawEdit.old_string === undefined || rawEdit.old_string === '') && rawEdit.start_line !== undefined && rawEdit.end_line !== undefined && typeof rawEdit.new_string === 'string') {
    const startLine = rawEdit.start_line;
    const endLine = rawEdit.end_line;
    if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine) || endLine < startLine) {
      throw Error('Invalid line-range edit payload');
    }
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    if (startLine > lines.length + 1) {
      throw Error(`Edit start_line ${startLine} exceeds file length (${lines.length}) in ${filePath}`);
    }
    const clampedEndIdx = Math.min(lines.length, endLine);
    if (typeof rawEdit.anchor_start === 'string' && rawEdit.anchor_start.trim()) {
      const firstLine = lines[startLine - 1] ?? '';
      if (!firstLine.includes(rawEdit.anchor_start.trim()) && !firstLine.trim().includes(rawEdit.anchor_start.trim())) {
        throw Error(`Line-range anchor_start mismatch at line ${startLine} in ${filePath}: expected "${rawEdit.anchor_start.trim()}", found "${firstLine.trim().slice(0, 80)}"`);
      }
    }
    if (typeof rawEdit.anchor_end === 'string' && rawEdit.anchor_end.trim()) {
      const lastLine = lines[Math.max(0, clampedEndIdx - 1)] ?? '';
      if (!lastLine.includes(rawEdit.anchor_end.trim()) && !lastLine.trim().includes(rawEdit.anchor_end.trim())) {
        throw Error(`Line-range anchor_end mismatch at line ${clampedEndIdx} in ${filePath}: expected "${rawEdit.anchor_end.trim()}", found "${lastLine.trim().slice(0, 80)}"`);
      }
    }
    if (typeof rawEdit.expected_line_hash === 'string' && rawEdit.expected_line_hash.trim()) {
      const wanted = rawEdit.expected_line_hash.trim().toLowerCase();
      const actualHash = computeLineRangeHash(content, startLine, clampedEndIdx);
      if (!actualHash.startsWith(wanted)) {
        throw Error(`Line-range hash mismatch in ${filePath} (${startLine}..${clampedEndIdx}): expected prefix ${wanted}, got ${actualHash.slice(0, 16)}`);
      }
    }
    const repStr = rawEdit.encoding === 'base64'
      ? Buffer.from(rawEdit.new_string, 'base64').toString('utf8')
      : rawEdit.new_string;
    const repLines = repStr === '' ? [] : repStr.split(/\r?\n/);
    const deleteCount = Math.max(0, Math.min(lines.length, endLine) - (startLine - 1));
    lines.splice(startLine - 1, deleteCount, ...repLines);
    return lines.join(eol);
  }

  if (typeof rawEdit.old_string !== 'string' || !rawEdit.old_string || typeof rawEdit.new_string !== 'string') {
    throw Error('Invalid edit payload');
  }
  const edit = rawEdit.encoding === 'base64'
    ? {
        ...rawEdit,
        old_string: Buffer.from(rawEdit.old_string, 'base64').toString('utf8'),
        new_string: Buffer.from(rawEdit.new_string, 'base64').toString('utf8')
      }
    : rawEdit;
  if (!edit.old_string) throw Error('Invalid edit payload');
  if (edit.start_line === undefined && edit.end_line === undefined) {
    return replaceWithinTarget(content, edit.old_string, edit.new_string, Boolean(edit.replace_all), filePath);
  }
  const offsets = computeLineOffsets(content);
  const totalLines = offsets.length;
  const startLine = edit.start_line ?? 1;
  const endLine = edit.end_line ?? totalLines;
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine) || endLine < startLine) {
    throw Error('Invalid edit payload');
  }
  if (startLine > totalLines) {
    throw Error(`Edit start_line ${startLine} exceeds file length (${totalLines}) in ${filePath}`);
  }
  const sliceStart = offsets[startLine - 1];
  const clampedEnd = Math.min(totalLines, endLine);
  const sliceEnd = clampedEnd < totalLines ? offsets[clampedEnd] : content.length;
  try {
    const updatedSlice = replaceWithinTarget(
      content.slice(sliceStart, sliceEnd),
      edit.old_string,
      edit.new_string,
      Boolean(edit.replace_all),
      filePath
    );
    return content.slice(0, sliceStart) + updatedSlice + content.slice(sliceEnd);
  } catch (err) {
    if (!edit.replace_all) {
      const winStart = Math.max(1, startLine - 80);
      const winEnd = Math.min(totalLines, endLine + 80);
      if (winStart > 1 || winEnd < totalLines) {
        const wStartOff = offsets[winStart - 1];
        const wEndOff = winEnd < totalLines ? offsets[winEnd] : content.length;
        try {
          const wSlice = replaceWithinTarget(content.slice(wStartOff, wEndOff), edit.old_string, edit.new_string, false, filePath);
          return content.slice(0, wStartOff) + wSlice + content.slice(wEndOff);
        } catch {}
      }
      return replaceWithinTarget(content, edit.old_string, edit.new_string, false, filePath);
    }
    throw err;
  }
}


function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function runAutoRepairLoop({
  root,
  touchedFiles = [],
  failedExec = null,
  autoRepair = {},
  jailedPath,
  runVerification
} = {}) {
  const maxAttempts = Math.min(3, Math.max(1, Number(autoRepair?.maxAttempts ?? 2)));
  const attempts = [];
  let currentExec = failedExec;
  const originalBackups = new Map();
  for (const relPath of touchedFiles) {
    try {
      const fullPath = await jailedPath(root, relPath, true);
      originalBackups.set(fullPath, await fs.readFile(fullPath, 'utf8'));
    } catch {}
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const errText = `${currentExec?.stderr ?? ''}\n${currentExec?.stdout ?? ''}`.trim();
    let repairedInAttempt = false;
    const patchedFiles = [];

    for (const relPath of touchedFiles) {
      try {
        const fullPath = await jailedPath(root, relPath, true);
        const src = await fs.readFile(fullPath, 'utf8');
        let nextSrc = src;

        if (Array.isArray(autoRepair.fallbackEdits)) {
          for (const fbEdit of autoRepair.fallbackEdits) {
            if ((fbEdit.path || relPath) === relPath) {
              try { nextSrc = applySurgicalEdit(nextSrc, fbEdit, relPath); } catch {}
            }
          }
        }

        const refMatch = errText.match(/ReferenceError:\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s+is not defined/);
        if (refMatch && nextSrc === src) {
          const badIdent = refMatch[1];
          const paramMatch = src.match(/function\s+[a-zA-Z0-9_$]*\s*\(([^)]+)\)/);
          if (paramMatch) {
            const params = paramMatch[1].split(',').map(p => p.trim().split(/\s*=/)[0].trim()).filter(Boolean);
            const closeParam = params.find(p =>
              badIdent.toLowerCase().startsWith(p.toLowerCase()) ||
              p.toLowerCase().startsWith(badIdent.toLowerCase()) ||
              (p.length >= 3 && badIdent.length >= 3 && p.slice(0, -1).toLowerCase() === badIdent.slice(0, -1).toLowerCase())
            );
            if (closeParam) {
              const escBad = escapeRegExp(badIdent);
              nextSrc = src.replace(new RegExp(`(?<![A-Za-z0-9_$])${escBad}(?![A-Za-z0-9_$])`, 'g'), () => closeParam);
            }
          }
        }

        if (nextSrc !== src) {
          await fs.writeFile(fullPath, nextSrc, 'utf8');
          patchedFiles.push(relPath);
          repairedInAttempt = true;
        }
      } catch {}
    }

    if (!repairedInAttempt && touchedFiles.length > 0 && autoRepair.agent !== 'deterministic') {
      const targetRel = touchedFiles[0];
      const llmUrl = autoRepair.endpoint || process.env.BRIDGE_LOCAL_LLM_URL || 'http://127.0.0.1:1234/v1/chat/completions';
      let parsedLlmUrl;
      try { parsedLlmUrl = new URL(llmUrl); } catch { throw Error('Invalid autoRepair endpoint URL'); }
      const configuredOrigin = process.env.BRIDGE_LOCAL_LLM_URL ? (() => { try { return new URL(process.env.BRIDGE_LOCAL_LLM_URL).origin; } catch { return null; } })() : null;
      const isLoopbackHost = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsedLlmUrl.hostname.toLowerCase());
      if (!['http:', 'https:'].includes(parsedLlmUrl.protocol) || (!isLoopbackHost && parsedLlmUrl.origin !== configuredOrigin)) {
        throw Error('autoRepair endpoint must be a loopback address (127.0.0.1 / localhost) or match BRIDGE_LOCAL_LLM_URL');
      }
      try {
        const fullPath = await jailedPath(root, targetRel, true);
        const src = await fs.readFile(fullPath, 'utf8');
        // N08: Never truncate files > 6000 chars via full-file LLM replacement
        if (src.length <= 6000) {
          const res = await fetch(llmUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: autoRepair.model || undefined,
              temperature: 0,
              max_tokens: 2400,
              messages: [
                { role: 'system', content: 'Return ONLY the corrected file content inside a single ``` code block with zero explanation.' },
                { role: 'user', content: `File (${targetRel}):\n\`\`\`\n${src}\n\`\`\`\n\nError:\n${errText.slice(0, 2000)}\n\nFix the bug and return the full corrected file.` }
              ]
            }),
            signal: AbortSignal.timeout(8000)
          });
          if (res.ok) {
            const data = await res.json();
            const reply = String(data?.choices?.[0]?.message?.content ?? '');
            const fence = reply.match(/```(?:[a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)```/);
            const candidate = (fence ? fence[1] : reply).trim();
            if (candidate && candidate !== src.trim() && candidate.length >= Math.floor(src.trim().length * 0.5)) {
              await fs.writeFile(fullPath, candidate + '\n', 'utf8');
              patchedFiles.push(targetRel);
              repairedInAttempt = true;
            }
          }
        }
      } catch {}
    }

    if (!repairedInAttempt) {
      attempts.push({ attempt, repaired: false, patchedFiles: [] });
      break;
    }

    currentExec = await runVerification();
    const passed = currentExec && currentExec.exitCode === 0 && !currentExec.timedOut;
    attempts.push({ attempt, repaired: passed, patchedFiles, exitCode: currentExec?.exitCode ?? null });
    if (passed) {
      return { repaired: true, attempts, finalExec: currentExec };
    }
  }

  for (const [fullPath, origContent] of originalBackups.entries()) {
    try { await fs.writeFile(fullPath, origContent, 'utf8'); } catch {}
  }
  return { repaired: false, attempts, finalExec: currentExec };
}
