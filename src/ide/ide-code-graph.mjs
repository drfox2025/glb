import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { SKYLOS_CODE_EXTENSIONS, SKYLOS_EXCLUDED_DIRS, relativizeSkylosFile, execSkylosAnalyzerJson, runSkylosAudit } from './ide-skylos.mjs';
import {
  prewarmRustCodeIndexDaemon,
  resetRustCodeIndexDaemon,
  shutdownRustCodeIndexDaemon,
  runRustCodeSearch,
  runRustReadSymbol,
  runRustFileOutline,
  runRustRepoMap
} from './rust-code-index.mjs';

export { prewarmRustCodeIndexDaemon, resetRustCodeIndexDaemon, shutdownRustCodeIndexDaemon };

export const SOURCE_EXTENSIONS = new Set([
  '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.hpp', '.cs'
]);
export const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.agents', '.sessions',
  'dist', 'build', 'target', '.next', 'coverage', '__pycache__',
  'ComputerMCP-Portable', 'gemini_cloud_images', 'qwen_studio_outputs',
  'vc_screenshots', 'Transfers', 'scratch'
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findSymbolStartInLines(lines, symbol, ext) {
  const esc = escapeRegExp(symbol);
  const endBound = '(?:\\b|(?![A-Za-z0-9_$]))';
  if (ext === '.py') {
    const pyPatterns = [
      { kind: 'function', regex: new RegExp(`^\\s*(?:async\\s+)?def\\s+${esc}\\s*\\(`) },
      { kind: 'class', regex: new RegExp(`^\\s*class\\s+${esc}${endBound}`) },
      { kind: 'variable', regex: new RegExp(`^\\s*${esc}\\s*(?::[^=]+)?=\\s*[^=]`) }
    ];
    for (const { kind, regex } of pyPatterns) {
      for (let i = 0; i < lines.length; i++) {
        if (regex.test(lines[i])) return { lineIndex: i, kind };
      }
    }
    return null;
  }
  const cPatterns = [
    { kind: 'function', regex: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${esc}${endBound}`) },
    { kind: 'class', regex: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${esc}${endBound}`) },
    { kind: 'type', regex: new RegExp(`^\\s*(?:export\\s+)?(?:interface|type|enum|struct|trait)\\s+${esc}${endBound}`) },
    { kind: 'function', regex: new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+${esc}${endBound}`) },
    { kind: 'function', regex: new RegExp(`^\\s*func\\s+(?:\\([^)]+\\)\\s*)?${esc}${endBound}`) },
    { kind: 'variable', regex: new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${esc}\\s*(?::[^=;]+)?=`) },
    { kind: 'method', regex: new RegExp(`^\\s*(?:(?:public|private|protected|static|async|get|set|override|readonly)\\s+)*${esc}\\s*\\([^;]*\\{`) }
  ];
  for (const { kind, regex } of cPatterns) {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      if (regex.test(lines[i])) return { lineIndex: i, kind };
    }
  }
  return null;
}

function extractPythonSymbolEnd(lines, startIdx) {
  const startLine = lines[startIdx];
  const baseIndent = startLine.match(/^\s*/)[0].length;
  let parenDepth = 0;
  let headerEnded = false;
  let lastContentLine = startIdx;

  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!headerEnded) {
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (ch === '#') break;
        if (ch === '(' || ch === '[' || ch === '{') parenDepth++;
        else if (ch === ')' || ch === ']' || ch === '}') parenDepth = Math.max(0, parenDepth - 1);
      }
      if (parenDepth === 0 && (trimmed.endsWith(':') || /:\s*(?:#.*)?$/.test(trimmed) || i === startIdx)) {
        headerEnded = true;
      }
      lastContentLine = i;
      continue;
    }
    if (!trimmed) continue;
    const indent = raw.match(/^\s*/)[0].length;
    if (indent <= baseIndent && !trimmed.startsWith('#')) break;
    if (indent > baseIndent) lastContentLine = i;
  }
  return lastContentLine;
}

function extractBraceSymbolEnd(lines, startIdx) {
  let braceDepth = 0;
  let parenDepth = 0;
  let sawOpenBrace = false;
  let inString = null;
  let inBlockComment = false;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    let inRegex = false;
    let inRegexCharClass = false;
    let prevTokenChar = '{';
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      const next = line[c + 1];
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          c++;
        }
        continue;
      }
      if (inString) {
        if (ch === '\\') {
          c++;
          continue;
        }
        if (ch === inString) inString = null;
        continue;
      }
      if (inRegex) {
        if (ch === '\\') {
          c++;
          continue;
        }
        if (ch === '[') inRegexCharClass = true;
        else if (ch === ']') inRegexCharClass = false;
        else if (ch === '/' && !inRegexCharClass) {
          inRegex = false;
          prevTokenChar = '/';
        }
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        c++;
        continue;
      }
      if (ch === '/' && next !== '/' && next !== '*' && '=(,[!:;&|?{}~+-*%^<>'.includes(prevTokenChar)) {
        inRegex = true;
        inRegexCharClass = false;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        inString = ch;
        prevTokenChar = ch;
        continue;
      }
      if (!/\s/.test(ch)) prevTokenChar = ch;
      if (ch === '(' || ch === '[') parenDepth++;
      else if (ch === ')' || ch === ']') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '{') {
        braceDepth++;
        sawOpenBrace = true;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (sawOpenBrace && braceDepth === 0 && parenDepth === 0) {
          return i;
        }
      } else if (ch === ';' && !sawOpenBrace && parenDepth === 0) {
        return i;
      }
    }
  }
  return Math.min(lines.length - 1, startIdx + 50);
}

async function collectSourceFiles(root, jailedPath, maxFiles = 200) {
  const results = [];
  async function walk(relDir) {
    if (results.length >= maxFiles) return;
    let absDir;
    try {
      absDir = await jailedPath(root, relDir);
    } catch {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const relPath = relDir === '.' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          await walk(relPath);
        }
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(relPath);
      }
    }
  }
  await walk('.');
  return results;
}

export function extractStructuredSymbols(content, ext = '.mjs') {
  const lines = String(content || '').split(/\r?\n/);
  const exported = new Set();
  const topLevel = new Set();
  let inBlockComment = false;
  let inTemplate = false;
  let inPyDocstring = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (ext === '.py') {
      if (inPyDocstring) {
        if (trimmed.includes(inPyDocstring)) inPyDocstring = null;
        continue;
      }
      const docMatch = trimmed.match(/^("""|''')/);
      if (docMatch) {
        const delim = docMatch[1];
        if (trimmed.slice(3).indexOf(delim) === -1) inPyDocstring = delim;
        continue;
      }
    } else {
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        continue;
      }
      if (inTemplate) {
        for (let c = 0; c < raw.length; c++) {
          if (raw[c] === '\\') { c++; continue; }
          if (raw[c] === '`') { inTemplate = false; break; }
        }
        continue;
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBlockComment = true;
        continue;
      }
      let unescapedTicks = 0;
      let inSingle = false, inDouble = false;
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (ch === '\\') { c++; continue; }
        if (!inDouble && ch === "'") inSingle = !inSingle;
        else if (!inSingle && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === '/' && raw[c + 1] === '/') break;
        else if (!inSingle && !inDouble && ch === '/' && raw[c + 1] === '*') {
          const closeIdx = raw.indexOf('*/', c + 2);
          if (closeIdx === -1) { inBlockComment = true; break; }
          c = closeIdx + 1;
        } else if (!inSingle && !inDouble && ch === '`') {
          unescapedTicks++;
        }
      }
      if (unescapedTicks % 2 === 1) inTemplate = true;
    }
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#')) continue;
    if (ext === '.py') {
      const pyMatch = raw.match(/^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (pyMatch) {
        topLevel.add(`${pyMatch[1]}:${pyMatch[2]}`);
        if (!pyMatch[2].startsWith('_')) exported.add(pyMatch[2]);
      }
      continue;
    }
    const isTopLevelIndent = /^\S/.test(raw) || /^export\s/.test(trimmed);
    if (!isTopLevelIndent) continue;
    const fnMatch = trimmed.match(/^(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (fnMatch) {
      topLevel.add(`fn:${fnMatch[4]}`);
      if (fnMatch[1]) exported.add(fnMatch[4]);
      continue;
    }
    const clsMatch = trimmed.match(/^(export\s+)?(default\s+)?(abstract\s+)?(class|interface|type|enum|struct|trait)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (clsMatch) {
      topLevel.add(`${clsMatch[4]}:${clsMatch[5]}`);
      if (clsMatch[1]) exported.add(clsMatch[5]);
      continue;
    }
    const exportConstMatch = trimmed.match(/^export\s+(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (exportConstMatch) {
      topLevel.add(`const:${exportConstMatch[2]}`);
      exported.add(exportConstMatch[2]);
      continue;
    }
    const namedExportMatch = trimmed.match(/^export\s*\{([^}]+)\}/);
    if (namedExportMatch) {
      for (const part of namedExportMatch[1].split(',')) {
        const clean = part.trim();
        if (!clean) continue;
        const asMatch = clean.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
        exported.add(asMatch ? asMatch[2] : clean.split(/\s+/)[0]);
      }
    }
  }
  return { exported: [...exported], topLevel: [...topLevel], lineCount: lines.length };
}

export function verifyStructuralIntegrity({ path: relPath, beforeContent, afterContent, enforce = false } = {}) {
  if (typeof beforeContent !== 'string' || typeof afterContent !== 'string') return { ok: true, removedExports: [], removedTopLevel: [], warnings: [], diagnostics: [] };
  const ext = path.extname(relPath || '').toLowerCase();
  if (!SOURCE_EXTENSIONS.has(ext) && ext !== '.gd') return { ok: true, removedExports: [], removedTopLevel: [], warnings: [], diagnostics: [] };
  const before = extractStructuredSymbols(beforeContent, ext);
  const after = extractStructuredSymbols(afterContent, ext);
  const removedExports = before.exported.filter(sym => !after.exported.includes(sym));
  const removedTopLevel = before.topLevel.filter(sym => !after.topLevel.includes(sym));
  const shrinkageRatio = before.lineCount >= 20 ? (before.lineCount - after.lineCount) / before.lineCount : 0;
  const warnings = [];
  const diagnostics = [];
  if (removedExports.length > 0) {
    const msg = `Structural integrity alert in ${relPath}: removed exported symbol(s): ${removedExports.join(', ')}`;
    warnings.push(msg);
    if (enforce) diagnostics.push({ path: relPath, severity: 'error', message: msg });
  }
  if (shrinkageRatio > 0.5) {
    const msg = `Structural integrity alert in ${relPath}: file shrank by ${Math.round(shrinkageRatio * 100)}% (${before.lineCount} -> ${after.lineCount} lines)`;
    warnings.push(msg);
    if (enforce) diagnostics.push({ path: relPath, severity: 'error', message: msg });
  }
  return {
    ok: diagnostics.length === 0,
    beforeLines: before.lineCount,
    afterLines: after.lineCount,
    removedExports,
    removedTopLevel,
    warnings,
    diagnostics
  };
}

export async function analyzeCodeGraph({
  root,
  mode = 'repo_map',
  symbol,
  pattern,
  lang,
  limit = 15,
  targetPath,
  auditMode,
  confidence,
  jailedPath
}) {
  if (mode === 'code_audit') {
    return runSkylosAudit({
      root,
      auditMode: auditMode || pattern || 'fast',
      targetPath: targetPath || '.',
      confidence,
      limit,
      jailedPath
    });
  }
  if (mode === 'repo_map' && root) {
    const rustRepoMap = await runRustRepoMap(root, limit);
    if (rustRepoMap) return rustRepoMap;
  }
  const files = await collectSourceFiles(root, jailedPath, 300);
  const fileData = new Map();
  let totalRawBytes = 0;

  for (const relPath of files) {
    let absPath, content;
    try {
      absPath = await jailedPath(root, relPath);
      content = await fs.readFile(absPath, 'utf8');
    } catch {
      continue;
    }
    const normPath = relPath.replace(/\\/g, '/');
    totalRawBytes += Buffer.byteLength(content, 'utf8');
    const ext = path.extname(normPath).toLowerCase();
    const struct = extractStructuredSymbols(content, ext);
    const imports = [];
    const lines = content.split(/\r?\n/);
    for (const m of content.matchAll(/(?:import|export)\s+(?:[^;()'"]*?\s+from\s+)?['"]([^'\r\n"]+)['"]/g)) {
      const lineNo = content.slice(0, m.index).split(/\r?\n/).length;
      imports.push({ spec: m[1], line: lineNo });
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const reqMatch = line.match(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      if (reqMatch) imports.push({ spec: reqMatch[1], line: i + 1 });
      const pyImport = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+([A-Za-z0-9_.*,\s]+)/);
      if (pyImport) imports.push({ spec: pyImport[1], line: i + 1, symbols: pyImport[2] });
    }
    fileData.set(normPath, { path: normPath, ext, content, lines, struct, imports, inDegree: 0, outEdges: [], inEdges: [] });
  }

  for (const [srcPath, info] of fileData.entries()) {
    const srcDir = path.posix.dirname(srcPath);
    for (const imp of info.imports) {
      let resolved = null;
      if (imp.spec.startsWith('.')) {
        const baseCand = path.posix.normalize(path.posix.join(srcDir, imp.spec));
        for (const cand of [baseCand, `${baseCand}.mjs`, `${baseCand}.js`, `${baseCand}.ts`, `${baseCand}.py`, `${baseCand}/index.mjs`, `${baseCand}/index.js`]) {
          if (fileData.has(cand)) {
            resolved = cand;
            break;
          }
        }
      } else {
        const pyCand = imp.spec.replace(/\./g, '/') + '.py';
        if (fileData.has(pyCand)) resolved = pyCand;
      }
      if (resolved && resolved !== srcPath) {
        info.outEdges.push(resolved);
        const targetInfo = fileData.get(resolved);
        if (targetInfo) {
          targetInfo.inDegree++;
          targetInfo.inEdges.push({ from: srcPath, line: imp.line });
        }
      }
    }
  }

  if (mode === 'repo_map') {
    const N = Math.max(1, fileData.size);
    const ranks = new Map();
    for (const k of fileData.keys()) ranks.set(k, 1 / N);
    const damping = 0.85;
    for (let iter = 0; iter < 12; iter++) {
      const nextRanks = new Map();
      for (const k of fileData.keys()) nextRanks.set(k, (1 - damping) / N);
      for (const [k, info] of fileData.entries()) {
        const r = ranks.get(k) || 0;
        const outs = [...new Set(info.outEdges)];
        if (outs.length > 0) {
          const share = (damping * r) / outs.length;
          for (const target of outs) nextRanks.set(target, (nextRanks.get(target) || 0) + share);
        } else {
          const share = (damping * r) / N;
          for (const target of fileData.keys()) nextRanks.set(target, (nextRanks.get(target) || 0) + share);
        }
      }
      for (const [k, v] of nextRanks.entries()) ranks.set(k, v);
    }
    const rankedFiles = [...fileData.values()]
      .map(info => ({
        path: info.path,
        lines: info.lines.length,
        rankScore: Number(((ranks.get(info.path) || 0) * 100).toFixed(2)),
        importersCount: info.inEdges.length,
        importsCount: [...new Set(info.outEdges)].length,
        exportedSymbols: info.struct.exported.slice(0, 20),
        topLevelSymbols: info.struct.topLevel.slice(0, 15)
      }))
      .sort((a, b) => b.rankScore - a.rankScore || b.importersCount - a.importersCount)
      .slice(0, Math.min(50, Math.max(1, Number(limit) || 15)));

    const responseJson = JSON.stringify(rankedFiles);
    const responseBytes = Buffer.byteLength(responseJson, 'utf8');
    return {
      mode: 'repo_map',
      totalFilesIndexed: fileData.size,
      rankedFiles,
      tokenEfficiency: {
        rawWorkspaceTokensApprox: Math.ceil(totalRawBytes / 4),
        returnedTokensApprox: Math.ceil(responseBytes / 4),
        savingsPercent: totalRawBytes > 0 ? Number(((1 - responseBytes / totalRawBytes) * 100).toFixed(1)) : 0
      }
    };
  }

  if (mode === 'blast_radius' || mode === 'call_graph') {
    const cleanSym = String(symbol || '').trim();
    if (!cleanSym) throw Error(`${mode} requires a symbol name`);
    const escaped = cleanSym.replace(/[.*+?^${}()|[\]\\]/g, c => '\\' + c);
    const symRegex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
    const callRegex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}\\s*\\(`);

    const definitions = [];
    const callSites = [];
    const referenceSites = [];
    const affectedFiles = new Set();

    for (const info of fileData.values()) {
      if (!info.content.includes(cleanSym)) continue;
      for (let i = 0; i < info.lines.length; i++) {
        const line = info.lines[i];
        if (!symRegex.test(line)) continue;
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
        const isDef = new RegExp(`(?:function\\s*\\*?\\s+${escaped}(?![A-Za-z0-9_$])|class\\s+${escaped}(?![A-Za-z0-9_$])|def\\s+${escaped}(?![A-Za-z0-9_$])|(?:const|let|var)\\s+${escaped}\\s*(?::[^=;]+)?=)`).test(trimmed);
        if (isDef) {
          definitions.push({ path: info.path, line: i + 1, signature: trimmed.slice(0, 120), directImporters: info.inEdges.map(e => e.from) });
          for (const e of info.inEdges) affectedFiles.add(e.from);
        } else if (callRegex.test(trimmed)) {
          callSites.push({ path: info.path, line: i + 1, snippet: trimmed.slice(0, 120) });
          affectedFiles.add(info.path);
        } else {
          referenceSites.push({ path: info.path, line: i + 1, snippet: trimmed.slice(0, 120) });
          affectedFiles.add(info.path);
        }
      }
    }

    const transitiveDependents = new Set(affectedFiles);
    for (const f of [...affectedFiles]) {
      const fInfo = fileData.get(f);
      for (const edge of fInfo?.inEdges ?? []) transitiveDependents.add(edge.from);
    }

    return {
      mode,
      symbol: cleanSym,
      definitions,
      directCallSites: callSites.slice(0, 30),
      referenceSites: referenceSites.slice(0, 30),
      blastRadius: {
        directFilesCount: affectedFiles.size,
        transitiveFilesCount: transitiveDependents.size,
        affectedFiles: [...transitiveDependents].slice(0, 40),
        editSafeVerdict: transitiveDependents.size <= 1 ? 'isolated_low_risk' : transitiveDependents.size <= 4 ? 'moderate_cross_file_impact' : 'high_blast_radius_verify_all_callers'
      }
    };
  }

  if (mode === 'dead_code') {
    const cap = Math.min(100, Math.max(1, Number(limit) || 50));
    const unusedExports = [];
    for (const info of fileData.values()) {
      for (const expSym of info.struct.exported) {
        const escaped = expSym.replace(/[.*+?^${}()|[\]\\]/g, c => '\\' + c);
        const re = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
        let usedElsewhere = false;
        for (const other of fileData.values()) {
          if (other.path === info.path) continue;
          if (re.test(other.content)) {
            usedElsewhere = true;
            break;
          }
        }
        if (!usedElsewhere) {
          unusedExports.push({ path: info.path, symbol: expSym });
        }
      }
    }
    const skylosTargetRel = targetPath || '.';
    const hasSkylosLang = targetPath
      ? true
      : [...fileData.values()].some(f => SKYLOS_CODE_EXTENSIONS.has(f.ext));
    if (hasSkylosLang) {
      try {
        const rootReal = await fs.realpath(root);
        const safeTargetAbs = jailedPath ? await jailedPath(root, skylosTargetRel) : path.resolve(rootReal, skylosTargetRel);
        const conf = Number.isSafeInteger(confidence) ? Math.max(0, Math.min(100, confidence)) : 60;
        const sky = await execSkylosAnalyzerJson({
          targetAbs: safeTargetAbs,
          cwd: rootReal,
          conf,
          excludeFolders: SKYLOS_EXCLUDED_DIRS,
          enableSecrets: false,
          enableDanger: false,
          enableQuality: false,
          enableAiDefects: false,
          enableDepHallucinations: false,
          enableSca: false,
          timeoutMs: 90000
        });
        if (sky.ok && sky.data && typeof sky.data === 'object') {
          const mapDeadItem = item => ({
            path: relativizeSkylosFile(rootReal, item.file || item.basename || ''),
            name: item.simple_name || item.name || '',
            fullName: item.full_name || item.name || '',
            type: item.type || 'symbol',
            line: item.line ?? 1,
            confidence: item.confidence ?? conf,
            classification: item.dead_code_classification || 'candidate',
            reason: item.dead_code_reason || item.dead_code_decision?.primary_reason || undefined
          });
          const unusedFunctions = (sky.data.unused_functions ?? []).slice(0, cap).map(mapDeadItem);
          const unusedImports = (sky.data.unused_imports ?? []).slice(0, cap).map(mapDeadItem);
          const unusedClasses = (sky.data.unused_classes ?? []).slice(0, cap).map(mapDeadItem);
          const unusedVariables = (sky.data.unused_variables ?? []).slice(0, cap).map(mapDeadItem);
          const unusedFiles = (sky.data.unused_files ?? []).slice(0, cap).map(f =>
            typeof f === 'string'
              ? { path: relativizeSkylosFile(rootReal, f) }
              : { path: relativizeSkylosFile(rootReal, f.file || f.path || ''), confidence: f.confidence ?? conf }
          );
          return {
            mode: 'dead_code',
            engine: `skylos-${sky.version}+local`,
            totalFilesChecked: sky.data.analysis_summary?.total_files ?? fileData.size,
            unusedExportCandidates: unusedExports.slice(0, cap),
            unusedFunctions,
            unusedImports,
            unusedClasses,
            unusedVariables,
            unusedFiles,
            summary: {
              unusedExportCandidates: unusedExports.length,
              unusedFunctions: (sky.data.unused_functions ?? []).length,
              unusedImports: (sky.data.unused_imports ?? []).length,
              unusedClasses: (sky.data.unused_classes ?? []).length,
              unusedVariables: (sky.data.unused_variables ?? []).length,
              unusedFiles: (sky.data.unused_files ?? []).length
            }
          };
        }
      } catch {}
    }
    return {
      mode: 'dead_code',
      engine: 'local-regex',
      totalFilesChecked: fileData.size,
      unusedExportCandidates: unusedExports.slice(0, cap)
    };
  }

  if (mode === 'ast_pattern') {
    const pat = String(pattern || symbol || '').trim();
    if (!pat) throw Error('ast_pattern requires pattern');
    const sgBin = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep');
    try {
      await fs.stat(sgBin);
      const args = ['run', '--pattern', pat, '--json=compact'];
      if (lang) args.push('--lang', lang);
      const matches = await new Promise((resolve, reject) => {
        const child = spawn(sgBin, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => { child.kill(); reject(Error('ast-grep timeout')); }, 8000);
        child.stdout.on('data', d => { out += d.toString('utf8'); });
        child.on('close', () => { clearTimeout(timer); resolve(out); });
        child.on('error', err => { clearTimeout(timer); reject(err); });
      });
      const parsed = JSON.parse(matches || '[]');
      return {
        mode: 'ast_pattern',
        engine: 'ast-grep-native',
        pattern: pat,
        matches: parsed.slice(0, limit).map(m => ({
          path: String(m.file || '').replace(/\\/g, '/'),
          line: (m.range?.start?.line ?? 0) + 1,
          text: String(m.text || '').slice(0, 240)
        }))
      };
    } catch {
      const fallback = await localCodeSearch({ root, query: pat, limit, jailedPath });
      return { mode: 'ast_pattern', engine: 'local-structural', pattern: pat, matches: fallback };
    }
  }

  if (mode === 'trim_pack') {
    const intent = String(pattern || symbol || '').trim().toLowerCase();
    const intentTerms = intent.split(/[^a-z0-9_$]+/).filter(t => t.length >= 2);
    const tokenBudget = Math.max(250, Math.min(32000, Number(limit) > 50 ? Number(limit) : 2500));
    const charBudget = tokenBudget * 4;

    const scoredUnits = [];
    for (const info of fileData.values()) {
      let score = info.inDegree * 4 + info.struct.exported.length * 2;
      const lowerPath = info.path.toLowerCase();
      const lowerContent = info.content.toLowerCase();
      for (const term of intentTerms) {
        if (lowerPath.includes(term)) score += 15;
        if (info.struct.exported.some(s => s.toLowerCase().includes(term))) score += 12;
        if (lowerContent.includes(term)) score += 5;
      }
      const skeletonLines = [];
      for (let i = 0; i < info.lines.length; i++) {
        const l = info.lines[i];
        const t = l.trim();
        if (/^(?:export\s+|import\s+|async\s+function\b|function\b|class\b|interface\b|type\b|def\b|async\s+def\b|pub\s+fn\b|fn\b|func\b)/.test(t)) {
          skeletonLines.push(`L${i + 1}: ${t.slice(0, 140)}`);
        }
      }
      const skeleton = skeletonLines.length ? skeletonLines.join('\n') : info.lines.slice(0, 10).join('\n');
      const compact = info.lines.slice(0, 35).join('\n') + (info.lines.length > 35 ? `\n/* ... ${info.lines.length - 35} lines elided (Skeletons below) ... */\n` + skeletonLines.slice(0, 20).join('\n') : '');
      scoredUnits.push({
        path: info.path,
        score,
        totalLines: info.lines.length,
        fullText: info.content,
        compactText: compact,
        skeletonText: skeleton
      });
    }
    scoredUnits.sort((a, b) => b.score - a.score || a.totalLines - b.totalLines);

    let usedChars = 0;
    const packedUnits = [];
    for (const u of scoredUnits) {
      if (usedChars >= charBudget) break;
      const remaining = charBudget - usedChars;
      let tier = 'skeleton';
      let content = u.skeletonText;
      if (u.fullText.length <= remaining * 0.55 && u.fullText.length <= 6000) {
        tier = 'full';
        content = u.fullText;
      } else if (u.compactText.length <= remaining * 0.75) {
        tier = 'compact';
        content = u.compactText;
      }
      if (!content) continue;
      const slice = content.slice(0, remaining);
      usedChars += slice.length;
      packedUnits.push({ path: u.path, tier, score: u.score, totalLines: u.totalLines, content: slice });
    }
    return {
      mode: 'trim_pack',
      intent: intent || '(auto-ranked by dependency graph)',
      tokenBudget,
      usedTokensApprox: Math.ceil(usedChars / 4),
      rawWorkspaceTokensApprox: Math.ceil(totalRawBytes / 4),
      savingsPercent: totalRawBytes > 0 ? Number(((1 - usedChars / totalRawBytes) * 100).toFixed(1)) : 0,
      units: packedUnits
    };
  }

  if (mode === 'clone_detect') {
    const windowLines = 5;
    const blockMap = new Map();
    const clones = [];
    for (const info of fileData.values()) {
      let inBlockComment = false;
      const normLines = [];
      for (let idx = 0; idx < info.lines.length; idx++) {
        let raw = info.lines[idx];
        if (inBlockComment) {
          const endIdx = raw.indexOf('*/');
          if (endIdx === -1) continue;
          raw = raw.slice(endIdx + 2);
          inBlockComment = false;
        }
        raw = raw.replace(/\/\*[\s\S]*?\*\//g, '');
        const startBlock = raw.indexOf('/*');
        if (startBlock !== -1) {
          raw = raw.slice(0, startBlock);
          inBlockComment = true;
        }
        const norm = raw.replace(/(?<!:)\/\/.*$/, '').replace(/^\s*#.*$/, '').replace(/\s+/g, ' ').trim();
        if (norm.length >= 12 && !norm.startsWith('import ') && !norm.startsWith('*') && norm !== '}' && norm !== '};') {
          normLines.push({ line: idx + 1, norm });
        }
      }
      for (let i = 0; i <= normLines.length - windowLines; i++) {
        const slice = normLines.slice(i, i + windowLines);
        const fingerprint = slice.map(s => s.norm).join('\n');
        const loc = { path: info.path, startLine: slice[0].line, endLine: slice[windowLines - 1].line, preview: slice[0].norm.slice(0, 80) };
        if (blockMap.has(fingerprint)) {
          const prev = blockMap.get(fingerprint);
          if (prev.path !== loc.path || Math.abs(prev.startLine - loc.startLine) >= windowLines) {
            clones.push({ first: prev, duplicate: loc, linesMatched: windowLines });
          }
        } else {
          blockMap.set(fingerprint, loc);
        }
      }
    }
    return {
      mode: 'clone_detect',
      windowLines,
      totalClonesFound: clones.length,
      clones: clones.slice(0, Math.min(40, Math.max(1, Number(limit) || 15)))
    };
  }

  if (mode === 'knowledge_graph') {
    const nodes = new Map();
    const edges = [];
    const addNode = (id, type, label, meta = {}) => {
      if (!nodes.has(id)) nodes.set(id, { id, type, label, ...meta });
    };
    const addEdge = (from, to, relation, explanation, filePath = '', line = 1) => {
      edges.push({ from, to, relation, explanation, ...(filePath ? { path: filePath, line } : {}) });
    };

    const SQL_RESERVED_WORDS = new Set([
      'select', 'from', 'where', 'table', 'index', 'into', 'values', 'update', 'delete',
      'insert', 'create', 'drop', 'alter', 'join', 'inner', 'left', 'right', 'outer',
      'on', 'set', 'null', 'primary', 'foreign', 'key', 'constraint', 'temp', 'temporary', 'if', 'not', 'exists'
    ]);
    const knownSqlTables = new Set();
    // 1. Scan workspace for SQL, config (.json/.yaml/.yml/.toml/.env.example), and Markdown docs (excluding lockfiles & secrets)
    const SKIP_EXTRA_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.tsbuildinfo', 'composer.lock']);
    const SENSITIVE_EXTRA_RE = /(?:^\.bridge|^\.env(?!\.example$)|secret|credential|token|private|id_rsa|\.key$|\.pem$)/i;
    const extraFiles = [];
    const walkExtra = async (dirRel = '') => {
      if (extraFiles.length >= 140) return;
      let absDir;
      try { absDir = dirRel ? await jailedPath(root, dirRel) : root; } catch { return; }
      let entries = [];
      try { entries = await fs.readdir(absDir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (extraFiles.length >= 140) break;
        if (IGNORED_DIRS.has(ent.name)) continue;
        const rel = dirRel ? `${dirRel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          await walkExtra(rel);
        } else if (ent.isFile()) {
          const lower = ent.name.toLowerCase();
          if (SKIP_EXTRA_FILES.has(lower) || SENSITIVE_EXTRA_RE.test(ent.name)) continue;
          if (/\.(sql|json|ya?ml|toml|md)$/i.test(lower) || lower === '.env.example') {
            extraFiles.push(rel);
          }
        }
      }
    };
    await walkExtra('');

    // First pass: register code files & scan SQL/Config/Doc files
    for (const info of fileData.values()) {
      const symCount = (info.struct?.exported?.length ?? 0) + (info.struct?.functions?.length ?? 0) + (info.struct?.classes?.length ?? 0);
      addNode(`file:${info.path}`, 'code_file', info.path, { path: info.path, symbols: symCount });
      // Also detect inline CREATE TABLE inside code files
      info.lines.forEach((ln, idx) => {
        const cm = ln.match(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/i);
        if (cm && !SQL_RESERVED_WORDS.has(cm[1].toLowerCase())) {
          const tbl = cm[1].toLowerCase();
          knownSqlTables.add(tbl);
          addNode(`sql:${tbl}`, 'sql_table', tbl);
          addEdge(`file:${info.path}`, `sql:${tbl}`, 'defines_table', `${info.path}:${idx + 1} defines SQL table '${tbl}'`, info.path, idx + 1);
        }
      });
    }

    const docFiles = [];
    for (const rel of extraFiles) {
      let abs;
      try { abs = await jailedPath(root, rel); } catch { continue; }
      let st;
      try { st = await fs.stat(abs); } catch { continue; }
      if (!st.isFile() || st.size > 512 * 1024) continue;
      let text = '';
      try { text = await fs.readFile(abs, 'utf8'); } catch { continue; }
      const lower = rel.toLowerCase();

      if (lower.endsWith('.sql')) {
        addNode(`sql_file:${rel}`, 'sql_file', rel, { path: rel });
        let currentTable = null;
        text.split(/\r?\n/).forEach((ln, idx) => {
          const cm = ln.match(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/i);
          if (cm && !SQL_RESERVED_WORDS.has(cm[1].toLowerCase())) {
            currentTable = cm[1].toLowerCase();
            knownSqlTables.add(currentTable);
            addNode(`sql:${currentTable}`, 'sql_table', currentTable);
            addEdge(`sql_file:${rel}`, `sql:${currentTable}`, 'defines_table', `${rel}:${idx + 1} defines SQL table '${currentTable}'`, rel, idx + 1);
          }
          const fk = ln.match(/\bREFERENCES\s+[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/i);
          if (fk && currentTable && !SQL_RESERVED_WORDS.has(fk[1].toLowerCase())) {
            const targetTbl = fk[1].toLowerCase();
            knownSqlTables.add(targetTbl);
            addNode(`sql:${targetTbl}`, 'sql_table', targetTbl);
            addEdge(`sql:${currentTable}`, `sql:${targetTbl}`, 'foreign_key_to', `SQL table '${currentTable}' references '${targetTbl}' at ${rel}:${idx + 1}`, rel, idx + 1);
          }
        });
      } else if (lower === 'package.json' || lower.endsWith('/package.json')) {
        addNode(`config:${rel}`, 'config_file', rel);
        try {
          const pkg = JSON.parse(text);
          for (const [sName, sCmd] of Object.entries(pkg.scripts ?? {})) {
            if (typeof sCmd !== 'string') continue;
            addNode(`script:${sName}`, 'npm_script', `npm run ${sName}`);
            addEdge(`config:${rel}`, `script:${sName}`, 'declares_script', `${rel} defines npm script '${sName}'`, rel, 1);
            for (const m of sCmd.matchAll(/([a-zA-Z0-9_./-]+\.(?:mjs|js|cjs|ts|py))/g)) {
              const targetRel = m[1].replace(/^\.\//, '');
              if (fileData.has(targetRel)) {
                addEdge(`script:${sName}`, `file:${targetRel}`, 'executes_entrypoint', `npm script '${sName}' executes '${targetRel}'`, rel, 1);
              }
            }
          }
        } catch {}
      } else if (lower.endsWith('.env.example') || lower.endsWith('.yaml') || lower.endsWith('.yml') || lower.endsWith('.toml') || lower.endsWith('.json')) {
        addNode(`config:${rel}`, 'config_file', rel);
        if (lower.endsWith('.env.example')) {
          text.split(/\r?\n/).forEach((ln, idx) => {
            const em = ln.match(/^\s*([A-Z][A-Z0-9_]{2,})\s*=/);
            if (em) {
              addNode(`env:${em[1]}`, 'env_var', em[1]);
              addEdge(`config:${rel}`, `env:${em[1]}`, 'declares_env_var', `${rel}:${idx + 1} declares env var '${em[1]}'`, rel, idx + 1);
            }
          });
        }
      } else if (lower.endsWith('.md')) {
        docFiles.push({ rel, text });
      }
    }

    // Second pass: extract code -> module, code -> SQL table, code -> env_var, and code -> config edges
    for (const info of fileData.values()) {
      for (const imp of info.imports ?? []) {
        const target = typeof imp === 'string' ? imp : (imp?.spec || imp?.source || '');
        if (!target) continue;
        if (target.startsWith('.')) {
          const resolvedRel = path.posix.normalize(path.posix.join(path.posix.dirname(info.path), target));
          const candidates = [resolvedRel, `${resolvedRel}.mjs`, `${resolvedRel}.js`, `${resolvedRel}.ts`, `${resolvedRel}.py`, `${resolvedRel}/index.mjs`, `${resolvedRel}/index.js`];
          const hit = candidates.find(c => fileData.has(c));
          if (hit) {
            addEdge(`file:${info.path}`, `file:${hit}`, 'imports_module', `${info.path}:${imp?.line || 1} imports local module '${hit}'`, info.path, imp?.line || 1);
          }
        }
      }
      info.lines.forEach((ln, idx) => {
        for (const em of ln.matchAll(/\b(?:process\.env\.([A-Z][A-Z0-9_]{2,})|os\.environ(?:\.get)?\(\s*['"]([A-Z][A-Z0-9_]{2,})['"])/g)) {
          const envName = em[1] || em[2];
          addNode(`env:${envName}`, 'env_var', envName);
          addEdge(`file:${info.path}`, `env:${envName}`, 'reads_env_var', `${info.path}:${idx + 1} reads env var '${envName}'`, info.path, idx + 1);
        }
        if (knownSqlTables.size > 0) {
          for (const qm of ln.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/gi)) {
            const tbl = qm[1].toLowerCase();
            if (knownSqlTables.has(tbl)) {
              addEdge(`file:${info.path}`, `sql:${tbl}`, 'queries_table', `${info.path}:${idx + 1} queries/updates SQL table '${tbl}'`, info.path, idx + 1);
            }
          }
        }
        for (const cm of ln.matchAll(/['"`]([a-zA-Z0-9_./-]+\.(?:json|ya?ml|toml))['"`]/g)) {
          const cfgRel = cm[1].replace(/^\.\//, '');
          if (nodes.has(`config:${cfgRel}`)) {
            addEdge(`file:${info.path}`, `config:${cfgRel}`, 'references_config', `${info.path}:${idx + 1} references config '${cfgRel}'`, info.path, idx + 1);
          }
        }
      });
    }

    // Third pass: link Markdown docs & SKILL.md files to documented workspace code/SQL/config files
    for (const doc of docFiles) {
      let linkedAny = false;
      const docLines = doc.text.split(/\r?\n/);
      const documentableTargets = [
        ...[...fileData.values()].map(info => ({ nodeId: `file:${info.path}`, rel: info.path })),
        ...extraFiles.filter(r => !r.toLowerCase().endsWith('.md')).map(r => ({
          nodeId: r.toLowerCase().endsWith('.sql') ? `sql_file:${r}` : `config:${r}`,
          rel: r
        }))
      ];
      for (const tgt of documentableTargets) {
        if (!nodes.has(tgt.nodeId)) continue;
        const base = path.posix.basename(tgt.rel);
        if (base.length < 5) continue;
        const lineIdx = docLines.findIndex(l => l.includes(tgt.rel) || l.includes(`\`${base}\``));
        if (lineIdx >= 0) {
          if (!linkedAny) {
            addNode(`doc:${doc.rel}`, 'doc_file', doc.rel, { path: doc.rel });
            linkedAny = true;
          }
          addEdge(`doc:${doc.rel}`, tgt.nodeId, 'documents_file', `${doc.rel}:${lineIdx + 1} documents '${tgt.rel}'`, doc.rel, lineIdx + 1);
        }
      }
    }

    const q = String(pattern || symbol || '').trim().toLowerCase();
    const matchedNodes = new Set();
    let filteredEdges = edges;
    if (q && q !== '*' && q !== 'all') {
      for (const [id, n] of nodes.entries()) {
        if (id.toLowerCase().includes(q) || String(n.label).toLowerCase().includes(q)) matchedNodes.add(id);
      }
      filteredEdges = edges.filter(e =>
        matchedNodes.has(e.from) ||
        matchedNodes.has(e.to) ||
        e.relation.toLowerCase().includes(q) ||
        e.explanation.toLowerCase().includes(q)
      );
    }

    const maxEdges = Math.min(250, Math.max(10, Number(limit) || 80));
    const slicedEdges = filteredEdges.slice(0, maxEdges);
    const activeNodeIds = new Set();
    for (const e of slicedEdges) {
      activeNodeIds.add(e.from);
      activeNodeIds.add(e.to);
    }
    // Ensure standalone / zero-edge nodes matching query (or in small repos) are also visible
    if (q && q !== '*' && q !== 'all') {
      for (const id of matchedNodes) {
        if (activeNodeIds.size >= maxEdges * 2) break;
        activeNodeIds.add(id);
      }
    } else if (activeNodeIds.size < maxEdges) {
      for (const id of nodes.keys()) {
        if (activeNodeIds.size >= maxEdges) break;
        activeNodeIds.add(id);
      }
    }
    const nodeSummaryByType = {};
    for (const n of nodes.values()) {
      nodeSummaryByType[n.type] = (nodeSummaryByType[n.type] || 0) + 1;
    }
    return {
      mode: 'knowledge_graph',
      query: q || 'all',
      totalNodes: nodes.size,
      totalEdges: edges.length,
      matchedEdges: filteredEdges.length,
      nodeCountsByType: nodeSummaryByType,
      nodes: [...activeNodeIds].map(id => nodes.get(id)).filter(Boolean),
      edges: slicedEdges
    };
  }

  throw Error(`Unsupported analyzeCodeGraph mode: ${mode}`);
}

export async function localCodeSearch({ root, query, limit = 5, jailedPath }) {
  if (!root || typeof query !== 'string' || !query.trim()) return [];
  const cleanQuery = query.trim();
  const rustPassages = await runRustCodeSearch(root, cleanQuery, limit);
  if (rustPassages) return rustPassages;
  const terms = cleanQuery.toLowerCase().split(/[^a-z0-9_$]+/).filter(t => t.length >= 2);
  if (!terms.length) terms.push(cleanQuery.toLowerCase());
  const files = await collectSourceFiles(root, jailedPath, 250);
  const scored = [];
  for (const relPath of files) {
    let absPath, content;
    try {
      absPath = await jailedPath(root, relPath);
      content = await fs.readFile(absPath, 'utf8');
    } catch {
      continue;
    }
    const lowerContent = content.toLowerCase();
    if (!terms.some(t => lowerContent.includes(t))) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineLower = lines[i].toLowerCase();
      let lineScore = 0;
      if (lineLower.includes(cleanQuery.toLowerCase())) lineScore += 6;
      for (const t of terms) {
        if (lineLower.includes(t)) lineScore += 2;
      }
      if (lineScore > 0) {
        const isDef = /\b(function|class|def|const|let|var|export|interface|type|struct|fn|func)\b/.test(lines[i]);
        if (isDef) lineScore += 3;
        const start = Math.max(0, i - 1);
        const end = Math.min(lines.length, i + 4);
        scored.push({
          path: relPath.replace(/\\/g, '/'),
          line: i + 1,
          kind: isDef ? 'def' : 'match',
          score: lineScore,
          text: lines.slice(start, end).map((l, idx) => `${start + idx + 1}: ${l}`).join('\n')
        });
        i += 2;
      }
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.min(50, Math.max(1, Number(limit) || 5)));
}

export async function extractLocalFileOutline(absPath, displayPath = path.basename(absPath)) {
  const rustOutline = await runRustFileOutline(absPath, displayPath);
  if (rustOutline?.handled) return rustOutline.outline;
  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
  let content;
  try {
    content = await fs.readFile(absPath, 'utf8');
  } catch {
    return null;
  }
  const ext = path.extname(absPath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const symbols = [];
  let inBlockComment = false;
  let inTemplate = false;
  let inPyDocstring = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (ext === '.py') {
      if (inPyDocstring) {
        if (trimmed.includes(inPyDocstring)) inPyDocstring = null;
        continue;
      }
      const docMatch = trimmed.match(/^("""|''')/);
      if (docMatch) {
        const delim = docMatch[1];
        if (trimmed.slice(3).indexOf(delim) === -1) inPyDocstring = delim;
        continue;
      }
    } else {
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        continue;
      }
      if (inTemplate) {
        for (let c = 0; c < raw.length; c++) {
          if (raw[c] === '\\') { c++; continue; }
          if (raw[c] === '`') { inTemplate = false; break; }
        }
        continue;
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBlockComment = true;
        continue;
      }
      let unescapedTicks = 0;
      let inSingle = false, inDouble = false;
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (ch === '\\') { c++; continue; }
        if (!inDouble && ch === "'") inSingle = !inSingle;
        else if (!inSingle && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === '/' && raw[c + 1] === '/') break;
        else if (!inSingle && !inDouble && ch === '/' && raw[c + 1] === '*') {
          const closeIdx = raw.indexOf('*/', c + 2);
          if (closeIdx === -1) { inBlockComment = true; break; }
          c = closeIdx + 1;
        } else if (!inSingle && !inDouble && ch === '`') {
          unescapedTicks++;
        }
      }
      if (unescapedTicks % 2 === 1) inTemplate = true;
    }
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    if (ext === '.py') {
      const pyMatch = raw.match(/^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\)|:)?/);
      if (pyMatch) {
        const indent = pyMatch[1].length ? '  ' : '';
        symbols.push(`${indent}[${pyMatch[2]} L${i + 1}] ${pyMatch[3]}${pyMatch[4] && pyMatch[4] !== ':' ? pyMatch[4] : ''}`);
      }
      continue;
    }
    const fnMatch = trimmed.match(/^(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/);
    if (fnMatch) {
      symbols.push(`[${fnMatch[1] ? 'export fn' : 'fn'} L${i + 1}] ${fnMatch[4]}(${fnMatch[5].slice(0, 60)})`);
      continue;
    }
    const clsMatch = trimmed.match(/^(export\s+)?(default\s+)?(abstract\s+)?(class|interface|type|enum|struct|trait)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (clsMatch) {
      symbols.push(`[${clsMatch[1] ? 'export ' : ''}${clsMatch[4]} L${i + 1}] ${clsMatch[5]}`);
      continue;
    }
    const arrowMatch = trimmed.match(/^(export\s+)?(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=;]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/);
    if (arrowMatch) {
      symbols.push(`[${arrowMatch[1] ? 'export const=>' : 'const=>'} L${i + 1}] ${arrowMatch[3]}`);
      continue;
    }
    const exportConstMatch = trimmed.match(/^export\s+(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (exportConstMatch) {
      symbols.push(`[export ${exportConstMatch[1]} L${i + 1}] ${exportConstMatch[2]}`);
      continue;
    }
    const goRustMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|func)\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
    if (goRustMatch) {
      symbols.push(`[${goRustMatch[1]} L${i + 1}] ${goRustMatch[2]}(${goRustMatch[3].slice(0, 60)})`);
    }
  }
  if (!symbols.length) return `No symbols found in ${displayPath} (${lines.length} lines).`;
  return `Symbols in ${displayPath} (${lines.length} lines, ${symbols.length} symbols):\n` + symbols.slice(0, 160).map(s => `  - ${s}`).join('\n');
}

export async function readSymbol({ root, symbol, path: relPath, context_lines = 2, jailedPath }) {
  if (typeof symbol !== 'string' || !symbol.trim() || symbol.length > 256 || symbol.includes('\0')) {
    throw Error('Invalid symbol name');
  }
  const cleanSymbol = symbol.trim();
  const contextLines = Math.max(0, Math.min(50, Number.isSafeInteger(context_lines) ? context_lines : 2));
  if (relPath) {
    const absRel = await jailedPath(root, relPath);
    const stRel = await fs.stat(absRel);
    if (stRel.isFile() && stRel.size <= 4 * 1024 * 1024) {
      const rustRelRes = await runRustReadSymbol(root, cleanSymbol, relPath.replace(/\\/g, '/'), contextLines);
      if (rustRelRes) return rustRelRes;
    }
  } else if (root) {
    const rustRes = await runRustReadSymbol(root, cleanSymbol, '', contextLines);
    if (rustRes) return rustRes;
  }
  const candidates = relPath ? [relPath] : await collectSourceFiles(root, jailedPath);

  for (const candidate of candidates) {
    let absPath;
    try {
      absPath = await jailedPath(root, candidate);
      const st = await fs.stat(absPath);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
    } catch (error) {
      if (relPath) throw error;
      continue;
    }
    let content;
    try {
      content = await fs.readFile(absPath, 'utf8');
    } catch {
      continue;
    }
    if (!content.includes(cleanSymbol)) continue;
    const lines = content.split(/\r?\n/);
    const ext = path.extname(absPath).toLowerCase();
    const match = findSymbolStartInLines(lines, cleanSymbol, ext);
    if (!match) continue;

    let symbolStartIdx = match.lineIndex;
    while (symbolStartIdx > 0) {
      const prev = lines[symbolStartIdx - 1].trim();
      if (prev.startsWith('@') || prev.startsWith('//') || prev.startsWith('/*') || prev.startsWith('*') || prev.startsWith('#')) {
        symbolStartIdx--;
      } else {
        break;
      }
    }
    const symbolEndIdx = ext === '.py'
      ? extractPythonSymbolEnd(lines, match.lineIndex)
      : extractBraceSymbolEnd(lines, match.lineIndex);

    const startLine = Math.max(1, symbolStartIdx + 1 - contextLines);
    const endLine = Math.min(lines.length, symbolEndIdx + 1 + contextLines);
    const slice = lines.slice(startLine - 1, endLine);
    const numbered = slice.map((line, idx) => `${startLine + idx} | ${line}`).join('\n');
    const normalizedPath = candidate.replace(/\\/g, '/');

    return {
      found: true,
      symbol: cleanSymbol,
      kind: match.kind,
      path: normalizedPath,
      symbol_start_line: symbolStartIdx + 1,
      symbol_end_line: symbolEndIdx + 1,
      start_line: startLine,
      end_line: endLine,
      total_lines: lines.length,
      content: numbered
    };
  }

  return {
    found: false,
    symbol: cleanSymbol,
    path: relPath ? relPath.replace(/\\/g, '/') : null,
    message: `Symbol "${cleanSymbol}" not found${relPath ? ` in ${relPath}` : ' in workspace'}`
  };
}
