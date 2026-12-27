import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { extractPromptVariables, substitutePromptVariables, resolveSkillChains, federatePromptsChat } from '../memory/token-economizer.mjs';
import { formatSafeCodeFence } from '../memory/memory-provenance.mjs';
import { isFrontierFreehandTier, buildFreehandRuntimePrompt, initWorkingContext, loadAndValidateWorkingContext } from '../mesh/freehand-mode.mjs';
import { listFilesRecursive } from './ide-syntax.mjs';
import { execGit } from './ide-git-snapshots.mjs';
import { manageDaemonSession } from './ide-daemon.mjs';
import {
  SUPPORTED_SUBAGENT_SPECS,
  getSwitchyardTierCatalog,
  resolveSubagentTarget,
  selectAdversarialVerifierTier,
  parseAgyUnavailableModelSignal,
  parseCodexQuotaExhaustedSignal,
  recordUnavailableAgyModels,
  getUnavailableAgyModels,
  resetUnavailableAgyModels,
  loadRoutingStats,
  summarizeRoutingStats,
  recordRoutingOutcome
} from '../mesh/switchyard-router.mjs';

function normalizeAgyModelName(rawModel) {
  if (!rawModel || typeof rawModel !== 'string') return null;
  const trimmed = rawModel.trim();
  if (/^gemini-4-(?:hydrogen|neon|carbon|argon)$/i.test(trimmed)) return `${trimmed.toLowerCase()}-high`;
  if (/^gemini-4-(?:hydrogen|neon|carbon|argon)-(?:xhigh|high|medium|low)$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^gemini-3\.8-flash(?:-high)?$/i.test(trimmed)) return 'gemini-4-hydrogen-high';
  if (/^gemini-3(?:\.1)?-pro(?:-high)?$/i.test(trimmed)) return 'gemini-4-argon-high';
  if (/^claude-sonnet-5-5$/i.test(trimmed)) return 'claude-sonnet-5-5-high';
  return trimmed;
}

export function extractSubagentEvolutionNotes(stdout = '') {
  const text = String(stdout || '');
  const learned = [];
  let nextStep = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*>\s]+/, '');
    const lrnMatch = line.match(/^(?:LEARNED|DECISION|PITFALL|CONVENTION)\s*:\s*(.+)$/i);
    if (lrnMatch && lrnMatch[1].trim()) {
      const prefix = line.split(':')[0].trim().toLowerCase();
      const kind = ['decision', 'pitfall', 'convention'].includes(prefix) ? prefix : 'decision';
      learned.push(`${kind}: ${lrnMatch[1].trim()}`);
    }
    const nextMatch = line.match(/^NEXT[_\s-]*STEP\s*:\s*(.+)$/i);
    if (nextMatch && nextMatch[1].trim()) {
      nextStep = nextMatch[1].trim().slice(0, 280);
    }
  }
  return { learned: learned.slice(0, 4), nextStep };
}

export function buildSubagentPrompt({ prompt, files = [], role = null, tier = null, model = null, backend = null, freehandMode = false, workingContextPath = null, explicitSkillsOnly = false, briefPath = null, reportPath = null, reviewPackagePath = null, memoryBrief, peerDigest = null, nextStepHint = null, escalationHandoff = null, skillContexts = [] }) {
  const useFreehand = !role && (freehandMode === true || (freehandMode === 'auto' && isFrontierFreehandTier({ tier, model, backend })));
  if (useFreehand) {
    return buildFreehandRuntimePrompt({
      prompt,
      files,
      workingContextPath,
      escalationHandoff,
      explicitSkillContexts: explicitSkillsOnly ? skillContexts : []
    });
  }
  const sections = [prompt.trim()];
  if (files.length) {
    sections.push(`Target Workspace Files: ${files.join(', ')}`);
  }
  if (role === 'implementer') {
    const impLines = [
      '<SDD_IMPLEMENTER_CONTRACT>',
      ...(briefPath ? [`Requirements Brief (read verbatim first): ${briefPath}`] : []),
      ...(reportPath ? [`Write detailed implementation & RED->GREEN test report to: ${reportPath}`] : []),
      'Rules: Do NOT spawn nested subagents or reviewers. Watch new tests FAIL first (RED) before writing minimal production code (GREEN), run the full project test suite without deleting assertions, and end with STATUS: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED.',
      '</SDD_IMPLEMENTER_CONTRACT>'
    ];
    sections.push(impLines.join('\n'));
  } else if (role === 'verifier') {
    const verLines = [
      '<ADVERSARIAL_VERIFIER_CONTRACT>',
      ...(briefPath ? [`Task Brief: ${briefPath}`] : []),
      ...(reportPath ? [`Implementer Report: ${reportPath}`] : []),
      ...(reviewPackagePath ? [`Diff Review Package (BASE..HEAD): ${reviewPackagePath}`] : []),
      'Rules: Strictly READ-ONLY on source files. Verify implementation against spec and run the full test suite without deleting assertions. Cite repo-relative file paths and 1-based line numbers for every finding, and output both SPEC_VERDICT: PASS|FAIL and QUALITY_VERDICT: PASS|FAIL.',
      '</ADVERSARIAL_VERIFIER_CONTRACT>'
    ];
    sections.push(verLines.join('\n'));
  }
  if (Array.isArray(skillContexts) && skillContexts.length) {
    const renderedSkills = skillContexts.map(
      s => `<HARNESS_SKILL name="${s.name}" source="${s.harness}" path="${s.skillDir}">\n${s.instructions}\n</HARNESS_SKILL>`
    );
    sections.push(`Applied Native Harness Skills:\n${renderedSkills.join('\n\n')}`);
  }
  if (memoryBrief && typeof memoryBrief === 'object') {
    const contextLines = [];
    if (memoryBrief.activeGoal && memoryBrief.activeGoal !== '(none set)') {
      contextLines.push(`Active Goal: ${memoryBrief.activeGoal}`);
    }
    if (memoryBrief.constitution?.invariants?.length) {
      contextLines.push(`Invariants: ${memoryBrief.constitution.invariants.join(' | ')}`);
    }
    const decisionList = memoryBrief.keyDecisionsAndPitfalls ?? memoryBrief.decisions;
    if (decisionList?.length) {
      const items = decisionList
        .slice(-5)
        .map(d => `[${(d.kind || 'note').toUpperCase()}] ${d.title}: ${d.reason}`);
      contextLines.push(`Key Decisions & Pitfalls:\n- ${items.join('\n- ')}`);
    }
    if (contextLines.length) {
      sections.push(`<PROJECT_MEMORY_CONTEXT>\n${contextLines.join('\n')}\n</PROJECT_MEMORY_CONTEXT>`);
    }
  }
  if ((typeof peerDigest === 'string' && peerDigest.trim()) || (typeof nextStepHint === 'string' && nextStepHint.trim())) {
    const coordLines = [];
    if (peerDigest && peerDigest.trim()) coordLines.push(`Live Peer Activity & Claims:\n${peerDigest.trim()}`);
    if (nextStepHint && nextStepHint.trim()) coordLines.push(`Current Queued Next Step: ${nextStepHint.trim()}`);
    coordLines.push('Coordination Protocol: Do not edit files actively claimed by another peer. End your response with concise LEARNED: <decision/pitfall> and NEXT_STEP: <follow-up> lines.');
    sections.push(`<SHARED_COORDINATION_CONTEXT>\n${coordLines.join('\n')}\n</SHARED_COORDINATION_CONTEXT>`);
  }
  if (typeof escalationHandoff === 'string' && escalationHandoff.trim()) {
    sections.push(`<ESCALATION_HANDOFF>\n${formatSafeCodeFence(escalationHandoff.trim(), 'text')}\n</ESCALATION_HANDOFF>`);
  }
  sections.push(
    `<JEV_NOTARY_GATE>\nAll modified code and evidence-backed writing files are cryptographically verified by the out-of-process Jev Notary daemon (Ed25519 + live disk SHA-256). Never fabricate Jev reports or tamper with JevNotary files.\n</JEV_NOTARY_GATE>`
  );
  return sections.join('\n\n');
}

function parseSkillFrontmatter(markdown = '') {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { meta: {}, body: markdown };
  const meta = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim().toLowerCase();
    const rawVal = kv[2].trim();
    if (/^[>|][-+]?$/.test(rawVal)) {
      const block = [];
      const fold = rawVal.startsWith('>');
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) {
        i++;
        block.push(lines[i].trim());
      }
      meta[key] = block.join(fold ? ' ' : '\n').trim();
    } else if (rawVal) {
      meta[key] = rawVal.replace(/^['"]|['"]$/g, '');
    }
  }
  return { meta, body: markdown.slice(match[0].length) };
}

const SESSION_SKILL_LIMIT = 256;
const sessionSkillState = new Map();

function getOrCreateSessionSkills(sessionId = 'default') {
  const key = String(sessionId || 'default').trim() || 'default';
  let rec = sessionSkillState.get(key);
  if (!rec) {
    if (sessionSkillState.size >= SESSION_SKILL_LIMIT) {
      const oldest = sessionSkillState.keys().next().value;
      if (oldest !== undefined) sessionSkillState.delete(oldest);
    }
    rec = { active: new Map(), modulated: new Map(), unloaded: new Set(), turnSeq: 0, lastPhase: 'explore', updatedAt: Date.now() };
    sessionSkillState.set(key, rec);
  } else {
    if (!rec.modulated) rec.modulated = new Map();
    if (typeof rec.turnSeq !== 'number') rec.turnSeq = 0;
    rec.updatedAt = Date.now();
  }
  return { key, rec };
}

export const COLD_SKILL_EVICT_TURNS = 3;

export function modulateSessionSkills({
  sessionId = 'default',
  recommended = [],
  promotedGates = [],
  phase = 'explore',
  maxFocal = 3,
  coldEvictTurns = COLD_SKILL_EVICT_TURNS
} = {}) {
  const { key, rec } = getOrCreateSessionSkills(sessionId);
  rec.turnSeq += 1;
  rec.lastPhase = phase;
  const nowTurn = rec.turnSeq;
  const targetNames = [...new Set([...(recommended || []), ...(promotedGates || [])])];
  const targetLower = new Set(targetNames.map((n) => String(n).toLowerCase()));
  const autoActivated = [];
  const autoEvicted = [];

  for (const name of targetNames) {
    const low = String(name).toLowerCase();
    const prevMod = rec.modulated.get(low);
    if (prevMod) {
      prevMod.lastMatchedTurn = nowTurn;
      prevMod.phase = phase;
    } else {
      rec.modulated.set(low, { name, loadedTurn: nowTurn, lastMatchedTurn: nowTurn, phase });
      autoActivated.push(name);
    }
    const prevAct = rec.active.get(low);
    if (prevAct) {
      prevAct.lastMatchedTurn = nowTurn;
    }
    rec.unloaded.delete(name);
  }

  for (const [low, entry] of [...rec.modulated.entries()]) {
    if (!targetLower.has(low) && nowTurn - (entry.lastMatchedTurn || 0) >= coldEvictTurns) {
      rec.modulated.delete(low);
      rec.unloaded.add(entry.name);
      autoEvicted.push(entry.name);
    }
  }
  for (const [low, entry] of [...rec.active.entries()]) {
    if (entry.pinned) continue;
    const lastTurn = typeof entry.lastMatchedTurn === 'number' ? entry.lastMatchedTurn : nowTurn;
    if (!targetLower.has(low) && nowTurn - lastTurn >= coldEvictTurns) {
      rec.active.delete(low);
      rec.unloaded.add(entry.name);
      if (!autoEvicted.includes(entry.name)) autoEvicted.push(entry.name);
    }
  }

  const effCap = Math.max(1, Number(maxFocal) || 3) + (promotedGates?.length || 0);
  if (rec.modulated.size > effCap) {
    const candidates = [...rec.modulated.entries()]
      .filter(([low]) => !targetLower.has(low))
      .sort((a, b) => (a[1].lastMatchedTurn || 0) - (b[1].lastMatchedTurn || 0));
    while (rec.modulated.size > effCap && candidates.length > 0) {
      const [evLow, evEntry] = candidates.shift();
      rec.modulated.delete(evLow);
      rec.unloaded.add(evEntry.name);
      if (!autoEvicted.includes(evEntry.name)) autoEvicted.push(evEntry.name);
    }
  }

  const workingSet = [...rec.modulated.values()].map((m) => m.name);
  return {
    sessionId: key,
    turnSeq: nowTurn,
    phase,
    workingSet,
    autoActivated,
    autoEvicted,
    activeDirectives: getSkillMicroDirectives(autoActivated)
  };
}

export function clearSessionSkills(sessionId) {
  if (sessionId === undefined || sessionId === null) {
    sessionSkillState.clear();
    return { clearedAll: true };
  }
  const key = String(sessionId || 'default').trim() || 'default';
  const existed = sessionSkillState.delete(key);
  return { sessionId: key, cleared: existed };
}

export function getSessionSkillSnapshot(sessionId = 'default') {
  const key = String(sessionId || 'default').trim() || 'default';
  const rec = sessionSkillState.get(key);
  if (!rec) {
    return {
      sessionId: key,
      alwaysOnRouter: ALWAYS_ON_SMART_PLANNER_META,
      activeCount: 0,
      totalActiveTokensEst: 0,
      activeSkills: [],
      modulatedWorkingSet: [],
      turnSeq: 0,
      lastPhase: 'explore',
      unloadedSkills: []
    };
  }
  const items = [...rec.active.values()];
  const modulatedNames = rec.modulated ? [...rec.modulated.values()].map((m) => m.name) : [];
  return {
    sessionId: key,
    alwaysOnRouter: ALWAYS_ON_SMART_PLANNER_META,
    activeCount: items.length,
    totalActiveTokensEst: items.reduce((sum, s) => sum + (s.tokensEst || 0), 0),
    activeSkills: items.map(s => ({
      name: s.name,
      harness: s.harness,
      tokensEst: s.tokensEst,
      loadedResources: [...s.resources],
      hits: s.hits,
      lastMatchedTurn: s.lastMatchedTurn ?? rec.turnSeq ?? 0
    })),
    modulatedWorkingSet: modulatedNames,
    turnSeq: rec.turnSeq || 0,
    lastPhase: rec.lastPhase || 'explore',
    unloadedSkills: [...rec.unloaded]
  };
}

const HARNESS_PRIORITY = {
  workspace: 1,
  'mcp-library': 2,
  antigravity: 3,
  'antigravity-library': 4,
  agents: 5,
  codex: 6,
  'antigravity-builtin': 7,
  'codex-system': 8
};

function dedupeDiscoveredSkills(discovered = []) {
  const byName = new Map();
  for (const item of discovered) {
    const key = String(item.name || item.folder || '').trim().toLowerCase();
    if (!key) continue;
    const isDotAgents = item.skillDir && item.skillDir.includes(`${path.sep}.agents${path.sep}`);
    const rank = (HARNESS_PRIORITY[item.harness] ?? 9) + (isDotAgents ? 3 : 0);
    const prev = byName.get(key);
    if (!prev || rank < prev._rank) {
      const alternates = prev ? [...new Set([...prev.alternateHarnesses, prev.harness])] : [];
      byName.set(key, { ...item, _rank: rank, alternateHarnesses: alternates });
    } else if (!prev.alternateHarnesses.includes(item.harness) && item.harness !== prev.harness) {
      prev.alternateHarnesses.push(item.harness);
    }
  }
  return [...byName.values()].map(({ _rank, ...rest }) => rest);
}

import {
  SMART_PLANNER_RULES,
  SMART_PLANNER_PURPOSE_INDEX,
  ALWAYS_ON_SMART_PLANNER_META,
  explainSkillSelection,
  evaluateSmartPlannerSuggestion,
  getSkillMicroDirectives
} from '../mesh/smart-planner-catalog.mjs';

export async function getHarnessSkillRoots(workspaceRoot) {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const moduleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const roots = [
    ...(workspaceRoot ? [
      { harness: 'workspace', dir: path.join(workspaceRoot, 'skills') },
      { harness: 'workspace', dir: path.join(workspaceRoot, '.agents', 'skills') }
    ] : []),
    { harness: 'mcp-library', dir: path.join(moduleDir, 'skills') },
    { harness: 'antigravity', dir: path.join(home, '.gemini', 'config', 'skills') },
    { harness: 'antigravity-builtin', dir: path.join(home, '.gemini', 'antigravity', 'builtin', 'skills') },
    { harness: 'antigravity-library', dir: path.join(home, '.gemini', 'skill-library', 'skills') },
    { harness: 'antigravity', dir: path.join(home, '.gemini', 'antigravity', 'skills') },
    { harness: 'antigravity', dir: path.join(localAppData, 'agy', 'skills') },
    { harness: 'codex-system', dir: path.join(home, '.codex', 'skills', '.system') },
    { harness: 'codex', dir: path.join(home, '.codex', 'skills') },
    { harness: 'agents', dir: path.join(home, '.agents', 'skills') }
  ];
  const existing = [];
  const seen = new Set();
  for (const item of roots) {
    const norm = path.resolve(item.dir);
    if (seen.has(norm)) continue;
    try {
      const st = await fs.stat(norm);
      if (st.isDirectory()) {
        seen.add(norm);
        existing.push({ harness: item.harness, dir: norm });
      }
    } catch {}
  }
  return existing;
}

export async function manageHarnessSkills({
  root,
  action = 'list',
  harness = 'all',
  skill,
  skills = [],
  query,
  resources = [],
  max_chars = 16000,
  offset = 0,
  subAction = 'search_prompts',
  promptId = '',
  variablesJson = '',
  limit = 8,
  sessionId = 'default',
  forceReload = false,
  autoLoad = false,
  dedupe
} = {}) {
  const skillRoots = await getHarnessSkillRoots(root);
  const filterHarness = (harness || 'all').toLowerCase();
  const matchesHarness = h => {
    if (filterHarness === 'all') return true;
    if (filterHarness === 'mcp-library' || filterHarness === 'library') return h === 'mcp-library' || h === 'workspace';
    if (filterHarness === 'antigravity' || filterHarness === 'agy') return h.startsWith('antigravity');
    if (filterHarness === 'codex') return h.startsWith('codex');
    return h === filterHarness;
  };
  const discovered = [];
  for (const { harness: sourceHarness, dir } of skillRoots) {
    if (!matchesHarness(sourceHarness)) continue;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'cloud skills') continue;
      const skillDir = path.join(dir, entry.name);
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      let raw = '';
      try {
        raw = await fs.readFile(skillMdPath, 'utf8');
      } catch {
        continue;
      }
      const { meta, body } = parseSkillFrontmatter(raw);
      const promptMeta = extractPromptVariables(raw);
      const firstLine = body.split(/\r?\n/).map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
      const rawDesc = (meta.description || firstLine).trim();
      const shortDesc = rawDesc.length <= 480
        ? rawDesc
        : rawDesc.slice(0, 480).replace(/\s+\S*$/, '') + '…';
      discovered.push({
        id: `${sourceHarness}:${entry.name}`,
        name: meta.name || entry.name,
        folder: entry.name,
        harness: sourceHarness,
        description: shortDesc,
        tokensEst: Math.max(1, Math.ceil(raw.length / 3.8)),
        chainsTo: promptMeta.chainsTo,
        variables: promptMeta.variables,
        skillDir,
        skillMdPath
      });
    }
  }

  let parsedVars = {};
  if (typeof variablesJson === 'string' && variablesJson.trim()) {
    try {
      const parsed = JSON.parse(variablesJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw Error('variablesJson must decode to a JSON object');
      }
      parsedVars = parsed;
    } catch (err) {
      throw Error(`Invalid variablesJson: ${err.message}`);
    }
  }

  const canonical = dedupeDiscoveredSkills(discovered);
  const { key: sessKey, rec: sessRec } = getOrCreateSessionSkills(sessionId);

  if (action === 'active') {
    return { action: 'active', ...getSessionSkillSnapshot(sessKey) };
  }

  if (action === 'clear') {
    const clearedNames = [...sessRec.active.values()].map(s => s.name);
    for (const nm of clearedNames) sessRec.unloaded.add(nm);
    sessRec.active.clear();
    if (sessRec.modulated) sessRec.modulated.clear();
    return { action: 'clear', sessionId: sessKey, clearedCount: clearedNames.length, unloaded: clearedNames, activeSkills: [] };
  }

  if (action === 'unload') {
    const cleanReqName = s => String(s || '').replace(/^[\s"'[\]]+|[\s"'[\]]+$/g, '').trim();
    const requested = [
      ...(typeof skill === 'string' ? skill.split(',').map(cleanReqName).filter(Boolean) : []),
      ...(Array.isArray(skills) ? skills.map(cleanReqName).filter(Boolean) : [])
    ];
    if (!requested.length) throw Error('harness_skills unload requires skill or skills');
    if (requested.includes('*') || requested.includes('all')) {
      return await manageHarnessSkills({ root, action: 'clear', sessionId: sessKey });
    }
    const unloaded = [];
    let tokensFreedEst = 0;
    for (const reqName of requested) {
      const low = reqName.toLowerCase();
      if (sessRec.modulated?.has(low)) sessRec.modulated.delete(low);
      for (const [k, v] of [...sessRec.active.entries()]) {
        if (k === low || v.name.toLowerCase() === low || v.id.toLowerCase() === low || k.includes(low)) {
          tokensFreedEst += v.tokensEst || 0;
          unloaded.push(v.name);
          sessRec.unloaded.add(v.name);
          sessRec.active.delete(k);
        }
      }
    }
    return {
      action: 'unload',
      sessionId: sessKey,
      unloaded,
      tokensFreedEst,
      activeSkills: [...sessRec.active.values()].map(s => s.name),
      subagentAutoUnloadTip: 'Delegate one-off heavy specialist tasks via subagent_exec({ agent: "codex" | "agy", skills: ["<skill>"], prompt: "..." }) for zero main-context token retention.'
    };
  }

  if (action === 'catalog') {
    const qLow = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const scopedPool = (filterHarness === 'all' && !qLow)
      ? canonical.filter(s => s.harness === 'workspace' || s.harness === 'mcp-library')
      : canonical.filter(s => !qLow || s.name.toLowerCase().includes(qLow) || s.description.toLowerCase().includes(qLow));
    const maxItems = Math.max(1, Math.min(80, Number.isSafeInteger(limit) && limit !== 8 ? limit : 64));
    const items = await Promise.all(scopedPool.slice(0, maxItems).map(async s => {
      let shards = [];
      try {
        const refDir = path.join(s.skillDir, 'references');
        const refEntries = await fs.readdir(refDir, { withFileTypes: true });
        shards = refEntries
          .filter(e => e.isFile())
          .slice(0, 8)
          .map(e => `references/${e.name}`);
      } catch {}
      const catEntry = SMART_PLANNER_PURPOSE_INDEX[s.name] || SMART_PLANNER_PURPOSE_INDEX[s.name.toLowerCase()] || null;
      const rawPurpose = catEntry?.purpose || s.description;
      const compactPurpose = rawPurpose.length <= 115 ? rawPurpose : rawPurpose.slice(0, 114).replace(/\s+\S*$/, '') + '…';
      const compactSummary = s.description.length <= 110 ? s.description : s.description.slice(0, 109).replace(/\s+\S*$/, '') + '…';
      return {
        name: s.name,
        harness: s.harness,
        category: catEntry?.category || 'general',
        purpose: compactPurpose,
        tokensEst: s.tokensEst,
        activeInSession: sessRec.active.has(s.name.toLowerCase()),
        shards: shards.slice(0, 5),
        chainsTo: (s.chainsTo?.length ? s.chainsTo : (catEntry?.chainsTo || [])).slice(0, 3),
        summary: compactSummary
      };
    }));
    return {
      action: 'catalog',
      sessionId: sessKey,
      alwaysOnRouter: ALWAYS_ON_SMART_PLANNER_META,
      universalSharedLibrary: true,
      totalCanonical: scopedPool.length,
      totalAcrossAllHarnesses: canonical.length,
      activeSkills: [...sessRec.active.values()].map(s => s.name),
      skills: items
    };
  }

  if (action === 'route') {
    const intentText = String(query || skill || '').trim();
    let planHint = '';
    if (!intentText && root) {
      try {
        planHint = (await fs.readFile(path.join(root, 'TASK_PLAN.md'), 'utf8')).slice(0, 600);
      } catch {}
    }
    const wsLabel = root ? path.basename(path.resolve(root)) : '';
    const activeNames = [...sessRec.active.values()].map(s => s.name);
    const byLower = new Map(canonical.map(s => [s.name.toLowerCase(), s]));
    const evalOut = evaluateSmartPlannerSuggestion({
      query: intentText,
      workspace: wsLabel,
      activeGoal: planHint,
      activeSkills: activeNames,
      canonicalSkills: canonical
    });
    const recommended = evalOut.recommended;
    const deferredGates = evalOut.deferredGates;
    const alreadyActive = evalOut.alreadyActive;
    const deltaToLoad = evalOut.deltaToActivate;
    const { recommendedDetails, disambiguationHints } = explainSkillSelection(recommended, intentText || evalOut.inferredSignal);
    const subagentCandidates = recommended
      .map(n => byLower.get(n.toLowerCase()))
      .filter(s => s && s.tokensEst >= 1500)
      .map(s => ({ name: s.name, tokensEst: s.tokensEst }));
    const out = {
      action: 'route',
      sessionId: sessKey,
      alwaysOnRouter: ALWAYS_ON_SMART_PLANNER_META,
      query: intentText,
      inferredFromContext: !intentText && Boolean(evalOut.inferredSignal),
      recommended,
      recommendedDetails,
      disambiguationHints,
      deferredGates,
      alreadyActive,
      deltaToLoad,
      activateMcp: evalOut.activateMcp,
      activateCloud: evalOut.activateCloud,
      userFacingSuggestion: evalOut.userFacingSuggestion,
      subagentCandidates,
      activeSkills: activeNames
    };
    if (autoLoad && deltaToLoad.length > 0) {
      out.loaded = await manageHarnessSkills({
        root,
        action: 'load',
        skills: deltaToLoad,
        resources,
        max_chars,
        variablesJson,
        sessionId: sessKey
      });
      out.activeSkills = [...sessRec.active.values()].map(s => s.name);
    }
    return out;
  }

  if (action === 'chains') {
    return resolveSkillChains({ discoveredSkills: canonical, skill });
  }

  if (action === 'prompts_chat') {
    return await federatePromptsChat({
      subAction,
      query,
      promptId,
      variables: parsedVars,
      limit
    });
  }

  if (action === 'list' || action === 'search') {
    const sourcePool = dedupe ? canonical : discovered;
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const filtered = q
      ? sourcePool.filter(s => s.name.toLowerCase().includes(q) || s.folder.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.harness.toLowerCase().includes(q))
      : sourcePool;
    const byHarness = {};
    for (const s of filtered) byHarness[s.harness] = (byHarness[s.harness] || 0) + 1;
    return {
      action,
      total: filtered.length,
      byHarness,
      skills: filtered.slice(0, 120).map(({ skillMdPath, ...rest }) => rest)
    };
  }

  if (action === 'load') {
    const requested = [
      ...(typeof skill === 'string' ? skill.split(',').map(s => s.trim()).filter(Boolean) : []),
      ...(Array.isArray(skills) ? skills.map(s => String(s || '').trim()).filter(Boolean) : [])
    ];
    if (!requested.length) throw Error('harness_skills load requires skill or skills');
    const loadedItems = [];
    for (const reqSkill of requested.slice(0, 16)) {
      const clean = reqSkill.toLowerCase();
      const target = canonical.find(
        s => s.id.toLowerCase() === clean || s.name.toLowerCase() === clean || s.folder.toLowerCase() === clean
      ) || discovered.find(
        s => s.id.toLowerCase() === clean || s.name.toLowerCase() === clean || s.folder.toLowerCase() === clean
      ) || canonical.find(
        s => s.name.toLowerCase().includes(clean) || s.folder.toLowerCase().includes(clean)
      );
      if (!target) {
        throw Error(`Harness skill "${reqSkill}" not found across ${skillRoots.length} skill stores`);
      }
      const normKey = target.name.toLowerCase();
      const existingRec = sessRec.active.get(normKey);
      const reqResList = Array.isArray(resources) ? resources.slice(0, 10).filter(r => typeof r === 'string' && !r.includes('..') && !path.isAbsolute(r)) : [];
      const auxFiles = (await listFilesRecursive(target.skillDir))
        .map(f => f.path.replace(/\\/g, '/'))
        .filter(p => p !== 'SKILL.md');
      if (existingRec && !forceReload && reqResList.every(r => existingRec.resources.has(r))) {
        existingRec.hits += 1;
        loadedItems.push({
          action: 'load',
          sessionId: sessKey,
          id: target.id,
          name: target.name,
          folder: target.folder,
          harness: target.harness,
          description: target.description,
          skillDir: target.skillDir,
          tokensEst: target.tokensEst,
          alreadyLoaded: true,
          tokensSaved: target.tokensEst,
          availableResources: auxFiles,
          message: `Skill "${target.name}" is already active in session "${sessKey}"; skipped duplicate SKILL.md injection.`
        });
        continue;
      }
      const rawMd = await fs.readFile(target.skillMdPath, 'utf8');
      const maxChars = Math.max(1000, Math.min(128000, Number.isSafeInteger(max_chars) ? max_chars : 16000));
      const startOffset = Math.max(0, Number.isSafeInteger(offset) ? offset : 0);
      const effectiveMd = Object.keys(parsedVars).length ? substitutePromptVariables(rawMd, parsedVars) : rawMd;
      const slicedMd = effectiveMd.slice(startOffset, startOffset + maxChars);
      const nextOffset = startOffset + slicedMd.length < effectiveMd.length ? startOffset + slicedMd.length : null;
      const loadedResources = {};
      const resSet = existingRec ? new Set(existingRec.resources) : new Set();
      for (const reqFile of reqResList) {
        const absRes = path.resolve(target.skillDir, reqFile);
        if (!absRes.startsWith(path.resolve(target.skillDir) + path.sep)) continue;
        try {
          const content = await fs.readFile(absRes, 'utf8');
          loadedResources[reqFile] = content.slice(0, maxChars);
          resSet.add(reqFile);
        } catch {}
      }
      sessRec.unloaded.delete(target.name);
      sessRec.active.set(normKey, {
        id: target.id,
        name: target.name,
        harness: target.harness,
        tokensEst: target.tokensEst,
        resources: resSet,
        loadedAt: Date.now(),
        loadedTurn: sessRec.turnSeq || 0,
        lastMatchedTurn: sessRec.turnSeq || 0,
        hits: existingRec ? existingRec.hits + 1 : 1
      });
      loadedItems.push({
        action: 'load',
        sessionId: sessKey,
        id: target.id,
        name: target.name,
        folder: target.folder,
        harness: target.harness,
        description: target.description,
        skillDir: target.skillDir,
        tokensEst: target.tokensEst,
        alreadyLoaded: false,
        availableResources: auxFiles,
        totalChars: rawMd.length,
        offset: startOffset,
        nextOffset,
        instructions: slicedMd,
        truncated: nextOffset !== null,
        resources: loadedResources,
        ...(target.tokensEst >= 1500 ? {
          autoUnloadHint: `Heavy skill (~${target.tokensEst} tokens): call harness_skills({ action: "unload", skill: "${target.name}" }) on domain switch, or isolate via subagent_exec({ skills: ["${target.name}"] }).`
        } : {})
      });
    }
    const activeSkills = [...sessRec.active.values()].map(s => s.name);
    if (loadedItems.length === 1) {
      return { ...loadedItems[0], activeSkills };
    }
    return { action: 'load', sessionId: sessKey, count: loadedItems.length, skills: loadedItems, activeSkills };
  }

  if (action === 'read' || action === 'apply') {
    if (typeof skill !== 'string' || !skill.trim()) {
      throw Error('harness_skills read/apply requires a skill name');
    }
    const clean = skill.trim().toLowerCase();
    const target = discovered.find(
      s => s.id.toLowerCase() === clean || s.name.toLowerCase() === clean || s.folder.toLowerCase() === clean
    ) || discovered.find(s => s.name.toLowerCase().includes(clean) || s.folder.toLowerCase().includes(clean));
    if (!target) {
      throw Error(`Harness skill "${skill}" not found across ${skillRoots.length} skill stores`);
    }
    const rawMd = await fs.readFile(target.skillMdPath, 'utf8');
    const maxChars = Math.max(1000, Math.min(128000, Number.isSafeInteger(max_chars) ? max_chars : 16000));
    const startOffset = Math.max(0, Number.isSafeInteger(offset) ? offset : 0);
    const effectiveMd = action === 'apply' ? substitutePromptVariables(rawMd, parsedVars) : rawMd;
    const slicedMd = effectiveMd.slice(startOffset, startOffset + maxChars);
    const nextOffset = startOffset + slicedMd.length < effectiveMd.length ? startOffset + slicedMd.length : null;
    const auxFiles = (await listFilesRecursive(target.skillDir))
      .map(f => f.path.replace(/\\/g, '/'))
      .filter(p => p !== 'SKILL.md');
    const loadedResources = {};
    for (const reqFile of Array.isArray(resources) ? resources.slice(0, 10) : []) {
      if (typeof reqFile !== 'string' || reqFile.includes('..') || path.isAbsolute(reqFile)) continue;
      const absRes = path.resolve(target.skillDir, reqFile);
      if (!absRes.startsWith(path.resolve(target.skillDir) + path.sep)) continue;
      try {
        const content = await fs.readFile(absRes, 'utf8');
        loadedResources[reqFile] = content.slice(0, maxChars);
      } catch {}
    }
    return {
      action,
      id: target.id,
      name: target.name,
      folder: target.folder,
      harness: target.harness,
      description: target.description,
      skillDir: target.skillDir,
      availableResources: auxFiles,
      totalChars: rawMd.length,
      offset: startOffset,
      nextOffset,
      instructions: slicedMd,
      truncated: nextOffset !== null,
      resources: loadedResources
    };
  }

  throw Error(`Unsupported harness_skills action: ${action}`);
}

const BINARY_CACHE_TTL_MS = 5 * 60 * 1000;
const SKILL_CACHE_MAX_ENTRIES = 64;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 120000;
const STALL_TRIP_THRESHOLD = 2;

const binaryResolutionCache = new Map();
const hydratedSkillCache = new Map();
const subagentCircuitBreakers = new Map();
const preflightHealthCache = new Map();

function canonicalBackendKey(agent) {
  const norm = String(agent || '').trim().toLowerCase();
  if (norm === 'agy' || norm === 'antigravity' || norm.startsWith('agy-')) return 'antigravity';
  if (norm === 'claude' || norm === 'claude-code') return 'claude';
  if (norm === 'opencode') return 'opencode';
  if (norm === 'custom') return 'custom';
  return String(agent || 'unknown');
}

export function getBackendCircuitAvailability(bypassCircuitBreaker = false) {
  if (bypassCircuitBreaker) return { antigravity: true, codex: true, opencode: true, claude: true, custom: true, dsh: false };
  const nowMs = Date.now();
  const isReady = (backend) => {
    const rec = subagentCircuitBreakers.get(backend);
    if (rec && rec.openUntil > nowMs) return false;
    const pf = preflightHealthCache.get(backend);
    if (pf && pf.ready === false) {
      if (pf.expiresAt && pf.expiresAt <= nowMs) preflightHealthCache.delete(backend);
      else return false;
    }
    return true;
  };
  return {
    antigravity: isReady('antigravity'),
    codex: isReady('codex'),
    opencode: isReady('opencode'),
    claude: isReady('claude'),
    custom: isReady('custom'),
    dsh: Boolean(preflightHealthCache.get('dsh')?.ready) && isReady('dsh')
  };
}

function getCircuitRecord(agent) {
  const key = canonicalBackendKey(agent);
  let rec = subagentCircuitBreakers.get(key);
  if (!rec) {
    rec = {
      backend: key,
      consecutiveStalls: 0,
      consecutiveFailures: 0,
      openUntil: 0,
      lastFailureReason: null,
      totalCalls: 0,
      totalSuccesses: 0,
      totalShortCircuits: 0
    };
    subagentCircuitBreakers.set(key, rec);
  }
  return rec;
}

export function resetSubagentPoolState() {
  binaryResolutionCache.clear();
  hydratedSkillCache.clear();
  subagentCircuitBreakers.clear();
  preflightHealthCache.clear();
  resetUnavailableAgyModels();
}

export function getSubagentPoolStatus() {
  const nowMs = Date.now();
  const cachedBinaries = {};
  for (const [k, v] of binaryResolutionCache.entries()) {
    if (v.expiresAt > nowMs) cachedBinaries[k] = v.resolvedPath;
  }
  const circuitBreakers = {};
  for (const [k, rec] of subagentCircuitBreakers.entries()) {
    const isOpen = rec.openUntil > nowMs;
    circuitBreakers[k] = {
      open: isOpen,
      retryAfterMs: isOpen ? rec.openUntil - nowMs : 0,
      consecutiveStalls: rec.consecutiveStalls,
      consecutiveFailures: rec.consecutiveFailures,
      lastFailureReason: rec.lastFailureReason,
      totalCalls: rec.totalCalls,
      totalSuccesses: rec.totalSuccesses,
      totalShortCircuits: rec.totalShortCircuits
    };
  }
  const backends = {};
  for (const [k, v] of preflightHealthCache.entries()) {
    backends[k] = v;
  }
  const uniqueCachedSkills = [...new Set([...hydratedSkillCache.values()].map(v => v.skillName))];
  return {
    cachedBinaries,
    cachedSkills: uniqueCachedSkills,
    cachedSkillCount: uniqueCachedSkills.length,
    backends,
    circuitBreakers
  };
}

async function loadCachedHarnessSkill({ root, skillName, maxChars = 32000 }) {
  const cleanName = String(skillName || '').trim();
  const cacheKey = `${path.resolve(root || '.')}::${cleanName.toLowerCase()}::${maxChars}`;
  const cached = hydratedSkillCache.get(cacheKey);
  if (cached && cached.skillMdPath) {
    try {
      const st = await fs.stat(cached.skillMdPath);
      if (st.mtimeMs === cached.mtimeMs) {
        return cached.payload;
      }
    } catch {
      hydratedSkillCache.delete(cacheKey);
    }
  }
  // Fast direct-path lookup before falling back to scanning all 6 skill stores
  if (/^[a-zA-Z0-9._-]+$/.test(cleanName)) {
    const moduleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const directCandidates = [
      root ? { harness: 'workspace', dir: path.join(path.resolve(root), 'skills', cleanName) } : null,
      { harness: 'mcp', dir: path.join(moduleDir, 'skills', cleanName) },
      { harness: 'antigravity', dir: path.join(os.homedir(), '.gemini', 'antigravity', 'skills', cleanName) },
      { harness: 'gemini', dir: path.join(os.homedir(), '.gemini', 'skills', cleanName) },
      { harness: 'claude', dir: path.join(os.homedir(), '.claude', 'skills', cleanName) },
      { harness: 'codex', dir: path.join(os.homedir(), '.codex', 'skills', cleanName) }
    ].filter(Boolean);
    for (const cand of directCandidates) {
      const mdPath = path.join(cand.dir, 'SKILL.md');
      try {
        const st = await fs.stat(mdPath);
        if (!st.isFile()) continue;
        const rawMd = await fs.readFile(mdPath, 'utf8');
        const { meta, body } = parseSkillFrontmatter(rawMd);
        const firstLine = body.split(/\r?\n/).map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
        const rawDesc = (meta.description || firstLine).trim();
        const slicedMd = rawMd.slice(0, maxChars);
        const payload = {
          action: 'apply',
          id: `${cand.harness}:${cleanName}`,
          name: meta.name || cleanName,
          folder: cleanName,
          harness: cand.harness,
          description: rawDesc.slice(0, 480),
          skillDir: cand.dir,
          availableResources: [],
          totalChars: rawMd.length,
          offset: 0,
          nextOffset: slicedMd.length < rawMd.length ? slicedMd.length : null,
          instructions: slicedMd,
          truncated: slicedMd.length < rawMd.length,
          resources: {}
        };
        if (hydratedSkillCache.size >= SKILL_CACHE_MAX_ENTRIES) {
          hydratedSkillCache.delete(hydratedSkillCache.keys().next().value);
        }
        hydratedSkillCache.set(cacheKey, {
          skillName: payload.name,
          skillMdPath: mdPath,
          mtimeMs: st.mtimeMs,
          payload
        });
        return payload;
      } catch {}
    }
  }
  const loaded = await manageHarnessSkills({ root, action: 'apply', skill: cleanName, max_chars: maxChars });
  if (loaded?.skillDir) {
    const mdPath = path.join(loaded.skillDir, 'SKILL.md');
    try {
      const st = await fs.stat(mdPath);
      if (hydratedSkillCache.size >= SKILL_CACHE_MAX_ENTRIES) {
        const oldestKey = hydratedSkillCache.keys().next().value;
        hydratedSkillCache.delete(oldestKey);
      }
      hydratedSkillCache.set(cacheKey, {
        skillName: loaded.name || cleanName,
        skillMdPath: mdPath,
        mtimeMs: st.mtimeMs,
        payload: loaded
      });
    } catch {}
  }
  return loaded;
}

export async function prewarmSubagentPool({ root, dshHome = null } = {}) {
  await Promise.all([
    resolveNativeAgentBinary('codex').catch(() => null),
    resolveNativeAgentBinary('antigravity').catch(() => null)
  ]);
  for (const backend of ['antigravity', 'codex', 'dsh']) {
    try {
      const pf = await preflightSubagentBackend({ root, agent: backend, dshHome });
      preflightHealthCache.set(backend, {
        ready: Boolean(pf.ok),
        ...(pf.error ? { reason: pf.error } : {}),
        checkedAt: new Date().toISOString()
      });
    } catch (err) {
      preflightHealthCache.set(backend, { ready: false, reason: String(err?.message || err), checkedAt: new Date().toISOString() });
    }
  }
  if (root) {
    await Promise.all([
      loadCachedHarnessSkill({ root, skillName: 'ponytail', maxChars: 32000 }).catch(() => null),
      loadCachedHarnessSkill({ root, skillName: 'visual-eval', maxChars: 32000 }).catch(() => null)
    ]);
  }
  return getSubagentPoolStatus();
}

export async function resolveNativeAgentBinary(agent, { forceRefresh = false } = {}) {
  const backendKey = canonicalBackendKey(agent);
  const envHintMap = {
    codex: process.env.CODEX_BIN || '',
    opencode: process.env.OPENCODE_BIN || '',
    claude: process.env.CLAUDE_BIN || '',
    custom: process.env.CUSTOM_HARNESS_BIN || '',
    antigravity: process.env.AGY_BIN || ''
  };
  const envHint = envHintMap[backendKey] || '';
  const nowMs = Date.now();
  if (!forceRefresh) {
    const hit = binaryResolutionCache.get(backendKey);
    if (hit && hit.expiresAt > nowMs && hit.envHint === envHint) {
      if (!path.isAbsolute(hit.resolvedPath)) return agent === 'agy' && hit.resolvedPath === 'antigravity' ? 'agy' : hit.resolvedPath;
      try {
        if ((await fs.stat(hit.resolvedPath)).isFile()) return hit.resolvedPath;
      } catch {
        binaryResolutionCache.delete(backendKey);
      }
    }
  }
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  if (backendKey === 'opencode') {
    const exeName = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
    const candidates = [
      process.env.OPENCODE_BIN,
      path.join(home, '.opencode', 'bin', exeName),
      path.join(home, '.local', 'bin', exeName),
      path.join(localAppData, 'Programs', 'opencode', exeName)
    ];
    for (const c of candidates) {
      if (!c) continue;
      try { if ((await fs.stat(c)).isFile()) { binaryResolutionCache.set(backendKey, { resolvedPath: c, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS }); return c; } } catch {}
    }
    binaryResolutionCache.set(backendKey, { resolvedPath: 'opencode', envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
    return 'opencode';
  }
  if (backendKey === 'claude') {
    const exeName = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const candidates = [
      process.env.CLAUDE_BIN,
      path.join(home, '.claude', 'local', exeName),
      path.join(home, '.local', 'bin', exeName),
      path.join(localAppData, 'Programs', 'claude', exeName)
    ];
    for (const c of candidates) {
      if (!c) continue;
      try { if ((await fs.stat(c)).isFile()) { binaryResolutionCache.set(backendKey, { resolvedPath: c, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS }); return c; } } catch {}
    }
    binaryResolutionCache.set(backendKey, { resolvedPath: 'claude', envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
    return 'claude';
  }
  if (backendKey === 'custom') {
    const customBin = (process.env.CUSTOM_HARNESS_BIN || '').trim() || 'custom-harness';
    binaryResolutionCache.set(backendKey, { resolvedPath: customBin, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
    return customBin;
  }
  if (agent === 'codex' || backendKey === 'codex') {
    const candidates = [process.env.CODEX_BIN];
    const codexBinRoots = [
      path.join(localAppData, 'OpenAI', 'Codex', 'bin'),
      'C:\\Users\\Public\\AppData\\Local\\OpenAI\\Codex\\bin'
    ];
    for (const codexBinRoot of codexBinRoots) {
      try {
        const dirs = await fs.readdir(codexBinRoot, { withFileTypes: true });
        const dirEntries = [];
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          const binPath = path.join(codexBinRoot, d.name, 'codex.exe');
          try {
            const st = await fs.stat(binPath);
            if (st.isFile()) dirEntries.push({ binPath, mtimeMs: st.mtimeMs });
          } catch {}
        }
        dirEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of dirEntries) candidates.push(item.binPath);
      } catch {}
    }
    candidates.push(
      path.join(home, '.local', 'bin', 'codex.exe'),
      path.join(localAppData, 'Programs', 'codex', 'codex.exe'),
      'C:\\Users\\Public\\.local\\bin\\codex.exe',
      'C:\\Users\\Public\\AppData\\Local\\Programs\\codex\\codex.exe'
    );
    for (const c of candidates) {
      if (!c) continue;
      try {
        if ((await fs.stat(c)).isFile()) {
          binaryResolutionCache.set(backendKey, { resolvedPath: c, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
          return c;
        }
      } catch {}
    }
    binaryResolutionCache.set(backendKey, { resolvedPath: 'codex', envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
    return 'codex';
  }
  const agyCandidates = [
    process.env.AGY_BIN,
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
    'C:\\Users\\Public\\AppData\\Local\\agy\\bin\\agy.exe',
    'C:\\Users\\Public\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.exe'
  ];
  for (const c of agyCandidates) {
    if (!c) continue;
    try {
      if ((await fs.stat(c)).isFile()) {
        binaryResolutionCache.set(backendKey, { resolvedPath: c, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
        return c;
      }
    } catch {}
  }
  binaryResolutionCache.set(backendKey, { resolvedPath: agent, envHint, expiresAt: nowMs + BINARY_CACHE_TTL_MS });
  return agent;
}

export async function runAgentBrowser({
  root,
  url,
  actions = [],
  timeoutMs = 25000,
  jailedPath,
  sdkLoader,
  signal
}) {
  if (!url || typeof url !== 'string') throw Error('browser agent requires a target url or workspace HTML file path');
  const http = await import('node:http');
  let localServer = null;
  let targetUrl = url.trim();
  const isRemoteHttp = /^https?:\/\//i.test(targetUrl);
  const assertSafeBrowserUrl = rawUrl => {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw Error(`Unsupported browser protocol: ${parsed.protocol}`);
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal' || /^169\.254\./.test(host)) {
      throw Error('SSRF denied: cloud metadata host blocked in agent_browser');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'].includes(host) || /^127\./.test(host);
    if (isLoopback) {
      const portNum = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      const blockedPorts = new Set([8787, 8788, 9200, Number(process.env.PORT || 8787), Number(process.env.GUI_PORT || 8788)].filter(Number.isFinite));
      if (blockedPorts.has(portNum)) {
        throw Error(`SSRF denied: internal control port ${portNum} blocked in agent_browser`);
      }
    }
  };
  if (isRemoteHttp) assertSafeBrowserUrl(targetUrl);
  for (const act of actions || []) {
    if (act && act.type === 'goto' && typeof act.url === 'string' && /^https?:\/\//i.test(act.url.trim())) {
      assertSafeBrowserUrl(act.url.trim());
    }
  }

  try {
    if (!isRemoteHttp) {
      const entryFile = await jailedPath(root, targetUrl);
      const st = await fs.stat(entryFile);
      if (!st.isFile()) throw Error(`Browser target file not found: ${targetUrl}`);
      const mimes = {
        '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary'
      };
      localServer = http.createServer(async (req, res) => {
        try {
          const reqPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
          const fPath = await jailedPath(root, reqPath === '/' ? targetUrl : reqPath.slice(1));
          const data = await fs.readFile(fPath);
          const ext = path.extname(fPath).toLowerCase();
          res.writeHead(200, { 'Content-Type': mimes[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
          res.end(data);
        } catch {
          res.writeHead(404).end('Not Found');
        }
      });
      await new Promise(resolve => localServer.listen(0, '127.0.0.1', resolve));
      targetUrl = `http://127.0.0.1:${localServer.address().port}/${targetUrl.replace(/\\/g, '/')}`;
    }

    let pwMod = null;
    try { pwMod = await sdkLoader('playwright'); } catch {}

    if (!pwMod) {
      // Zero-dependency Native CDP (Chrome DevTools Protocol) Engine over Node 24 WebSocket + Chrome/Edge/Playwright-Chromium
      const pwDir = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
      const candidates = [
        path.join(pwDir, 'chromium-1208', 'chrome-win', 'chrome.exe'),
        path.join(pwDir, 'chromium-1208', 'chrome-win64', 'chrome.exe'),
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      ];
      let bin = null;
      for (const c of candidates) {
        if (await fs.stat(c).then(s => s.isFile()).catch(() => false)) { bin = c; break; }
      }
      if (!bin) throw Error('No Chromium/Chrome/Edge binary found for Agent Browser');
      const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-cdp-'));
      const child = spawn(bin, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${userDataDir}`, '--remote-debugging-port=0', targetUrl
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

      try {
        const wsUrl = await new Promise((resolve, reject) => {
          let stderr = '';
          const timer = setTimeout(() => reject(Error('CDP startup timeout: ' + stderr)), 12000);
          const onData = d => {
            stderr += d.toString('utf8');
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\r\n\s]+)/);
            if (m) { clearTimeout(timer); resolve(m[1]); }
          };
          child.stderr.on('data', onData);
          child.stdout.on('data', onData);
          child.once('error', err => { clearTimeout(timer); reject(err); });
        });
        const httpBase = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
        let pageWsUrl = null;
        for (let i = 0; i < 25; i++) {
          const list = await fetch(`${httpBase}/json/list`).then(r => r.json()).catch(() => []);
          const pageTarget = list.find(t => t.type === 'page');
          if (pageTarget?.webSocketDebuggerUrl) { pageWsUrl = pageTarget.webSocketDebuggerUrl; break; }
          await new Promise(r => setTimeout(r, 150));
        }
        if (!pageWsUrl) throw Error('CDP page target not found');

        const ws = new WebSocket(pageWsUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener('open', resolve, { once: true });
          ws.addEventListener('error', reject, { once: true });
        });
        let msgId = 0;
        const pending = new Map();
        ws.addEventListener('message', ev => {
          try {
            const data = JSON.parse(String(ev.data));
            if (data.id && pending.has(data.id)) {
              const { resolve, reject } = pending.get(data.id);
              pending.delete(data.id);
              data.error ? reject(Error(data.error.message)) : resolve(data.result);
            }
          } catch {}
        });
        const sendCdp = (method, params = {}) => new Promise((resolve, reject) => {
          const id = ++msgId;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
        const evalJs = async expr => {
          const res = await sendCdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          return res?.result?.value;
        };
        await sendCdp('Page.enable');
        await sendCdp('Runtime.enable');
        for (let i = 0; i < 30; i++) {
          const ready = await evalJs('document.readyState');
          if (ready === 'complete' || ready === 'interactive') break;
          await new Promise(r => setTimeout(r, 100));
        }

        const actionResults = [];
        for (const act of Array.isArray(actions) ? actions.slice(0, 20) : []) {
          if (!act || typeof act !== 'object') continue;
          const type = String(act.type || act.action || '').toLowerCase();
          if (type === 'click' && act.selector) {
            const ok = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(act.selector)}); if (!el) return false; el.click(); return true; })()`);
            actionResults.push({ action: 'click', selector: act.selector, ok: Boolean(ok) });
          } else if ((type === 'fill' || type === 'type') && act.selector) {
            const valStr = String(act.value ?? act.text ?? '');
            const ok = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(act.selector)}); if (!el) return false; el.value = ${JSON.stringify(valStr)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            actionResults.push({ action: 'fill', selector: act.selector, ok: Boolean(ok) });
          } else if (type === 'wait') {
            await new Promise(r => setTimeout(r, Math.min(5000, Math.max(50, Number(act.ms) || 300))));
            actionResults.push({ action: 'wait', ok: true });
          } else if (type === 'evaluate' && typeof act.expression === 'string') {
            const val = await evalJs(act.expression);
            actionResults.push({ action: 'evaluate', result: val });
          }
        }

        const snapshot = await evalJs(`(() => {
          const interactive = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [onclick], h1, h2, h3')]
            .filter(el => el.getClientRects().length > 0)
            .slice(0, 45)
            .map((el, idx) => {
              const tag = el.tagName.toLowerCase();
              const role = el.getAttribute('role') || tag;
              const id = el.id ? '#' + el.id : '';
              const text = (el.textContent || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
              const css = getComputedStyle(el);
              const isBtn = tag === 'button' || role === 'button' || (tag === 'input' && ['button', 'submit'].includes(el.type));
              const contrastOk = !isBtn || (css.color === 'rgb(0, 0, 0)' && css.backgroundColor === 'rgb(255, 255, 255)') || (css.color === 'rgb(255, 255, 255)' && css.backgroundColor === 'rgb(0, 0, 0)');
              return { ref: '@e' + (idx + 1), selector: tag + id, role, text, ...(isBtn ? { contrastOk, fg: css.color, bg: css.backgroundColor } : {}) };
            });
          return {
            title: document.title,
            url: location.href,
            textExcerpt: (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 1200),
            interactiveElements: interactive,
            buttonContrastViolations: interactive.filter(i => i.contrastOk === false).length
          };
        })()`);

        let screenshotPath = null;
        try {
          const shotRes = await sendCdp('Page.captureScreenshot', { format: 'png' });
          if (shotRes?.data && root) {
            const shotDir = path.join(root, '.agents', 'browser-verify');
            await fs.mkdir(shotDir, { recursive: true });
            await fs.writeFile(path.join(shotDir, 'latest_screenshot.png'), Buffer.from(shotRes.data, 'base64'));
            screenshotPath = '.agents/browser-verify/latest_screenshot.png';
          }
        } catch {}
        ws.close();
        return {
          ok: true,
          engine: 'native-cdp',
          screenshotPath,
          screenshotHint: screenshotPath ? "Call read_file({ path: '.agents/browser-verify/latest_screenshot.png' }) to inspect or display the screenshot in chat via google:show_file." : undefined,
          target: url,
          title: snapshot?.title ?? '',
          finalUrl: snapshot?.url ?? targetUrl,
          actionResults,
          a11ySnapshot: snapshot?.interactiveElements ?? [],
          textExcerpt: snapshot?.textExcerpt ?? '',
          buttonContrastViolations: snapshot?.buttonContrastViolations ?? 0,
          consoleErrors: [],
          pageErrors: []
        };
      } finally {
        try { child.kill(); } catch {}
        await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const { chromium } = pwMod.default ?? pwMod;
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
    } catch {
      const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
      const executablePath = await fs.stat(chromePath).then(() => chromePath).catch(() => edgePath);
      browser = await chromium.launch({ headless: true, executablePath });
    }

    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      page.on('console', msg => { if (msg.type() === 'error' && consoleErrors.length < 20) consoleErrors.push(msg.text().slice(0, 300)); });
      page.on('pageerror', err => { if (pageErrors.length < 20) pageErrors.push(String(err.message).slice(0, 300)); });

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(30000, Math.max(2000, timeoutMs)) });

      const actionResults = [];
      for (const act of Array.isArray(actions) ? actions.slice(0, 20) : []) {
        if (!act || typeof act !== 'object') continue;
        const type = String(act.type || act.action || '').toLowerCase();
        if (type === 'click' && act.selector) {
          await page.locator(act.selector).first().click({ timeout: 5000 });
          actionResults.push({ action: 'click', selector: act.selector, ok: true });
        } else if ((type === 'fill' || type === 'type') && act.selector) {
          await page.locator(act.selector).first().fill(String(act.value ?? act.text ?? ''), { timeout: 5000 });
          actionResults.push({ action: 'fill', selector: act.selector, ok: true });
        } else if (type === 'press' && act.key) {
          if (act.selector) await page.locator(act.selector).first().press(String(act.key), { timeout: 5000 });
          else await page.keyboard.press(String(act.key));
          actionResults.push({ action: 'press', key: act.key, ok: true });
        } else if (type === 'wait') {
          await page.waitForTimeout(Math.min(5000, Math.max(50, Number(act.ms) || 300)));
          actionResults.push({ action: 'wait', ok: true });
        } else if (type === 'evaluate' && typeof act.expression === 'string') {
          const val = await page.evaluate(expr => (0, eval)(expr), act.expression);
          actionResults.push({ action: 'evaluate', result: val });
        }
      }

      const snapshot = await page.evaluate(() => {
        const interactive = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [onclick], h1, h2, h3')]
          .filter(el => el.getClientRects().length > 0)
          .slice(0, 45)
          .map((el, idx) => {
            const tag = el.tagName.toLowerCase();
            const role = el.getAttribute('role') || tag;
            const id = el.id ? `#${el.id}` : '';
            const text = (el.textContent || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
            const css = getComputedStyle(el);
            const isBtn = tag === 'button' || role === 'button' || (tag === 'input' && ['button', 'submit'].includes(el.type));
            const contrastOk = !isBtn || (css.color === 'rgb(0, 0, 0)' && css.backgroundColor === 'rgb(255, 255, 255)') || (css.color === 'rgb(255, 255, 255)' && css.backgroundColor === 'rgb(0, 0, 0)');
            return { ref: `@e${idx + 1}`, selector: `${tag}${id}`, role, text, ...(isBtn ? { contrastOk, fg: css.color, bg: css.backgroundColor } : {}) };
          });
        const bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
        return {
          title: document.title,
          url: location.href,
          textExcerpt: bodyText,
          interactiveElements: interactive,
          buttonContrastViolations: interactive.filter(i => i.contrastOk === false).length
        };
      });

      let screenshotPath = null;
      try {
        if (root) {
          const shotDir = path.join(root, '.agents', 'browser-verify');
          await fs.mkdir(shotDir, { recursive: true });
          await page.screenshot({ path: path.join(shotDir, 'latest_screenshot.png') });
          screenshotPath = '.agents/browser-verify/latest_screenshot.png';
        }
      } catch {}
      await context.close();
      return {
        ok: pageErrors.length === 0,
        screenshotPath,
        screenshotHint: screenshotPath ? "Call read_file({ path: '.agents/browser-verify/latest_screenshot.png' }) to inspect or display the screenshot in chat via google:show_file." : undefined,
        target: url,
        title: snapshot.title,
        finalUrl: snapshot.url,
        actionResults,
        a11ySnapshot: snapshot.interactiveElements,
        textExcerpt: snapshot.textExcerpt,
        buttonContrastViolations: snapshot.buttonContrastViolations,
        consoleErrors,
        pageErrors
      };
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    if (localServer) {
      localServer.closeAllConnections?.();
      await new Promise(resolve => localServer.close(resolve));
    }
  }
}

export function normalizeSubagentPath(root, targetPath) {
  if (targetPath === undefined || targetPath === null) return targetPath;
  if (typeof targetPath !== 'string') return targetPath;
  const trimmed = targetPath.trim();
  if (!trimmed || trimmed === '.') return '.';
  if (!path.isAbsolute(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed;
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
  return targetPath;
}

export async function preflightSubagentBackend({ root, agent, dshHome = null, dshRunner = null } = {}) {
  if ((agent === 'dsh' || agent === 'nvidia' || agent === 'external') && !dshRunner) {
    const candidateHomes = [
      dshHome,
      process.env.DSH_HOME,
      './.dsh-runtime',
      './.dsh-runtime',
      root ? path.resolve(root, '..', 'Deepseek-harness-v022') : null,
      root ? path.resolve(root, '..', 'Deepseek_harness') : null,
      './.dsh-runtime'
    ].filter(Boolean);
    let foundHome = null;
    for (const h of candidateHomes) {
      try {
        const st = await fs.stat(h);
        if (st.isDirectory()) { foundHome = h; break; }
      } catch {}
    }
    if (!foundHome) {
      return { ok: false, error: 'DSH preflight failed: Deepseek_harness directory not found. Fallback to batch_action or native Cloud subagent.' };
    }
    const requiredPkg = path.join(foundHome, 'node_modules', '@deepseek-ai', 'dsh-system-prompt');
    try {
      await fs.stat(requiredPkg);
    } catch {
      return {
        ok: false,
        error: `DSH preflight failed: missing @deepseek-ai/dsh-system-prompt in ${foundHome}. Fallback immediately to batch_action or native Cloud subagent.`
      };
    }
  }
  return { ok: true };
}

export async function runSubagent({
  root,
  agent,
  model = undefined,
  provider = undefined,
  baseUrl = undefined,
  apiKeyEnv = undefined,
  api = undefined,
  role = undefined,
  workerTier = undefined,
  briefPath = undefined,
  reportPath = undefined,
  reviewPackagePath = undefined,
  routing = undefined,
  escalationHandoff = null,
  sessionKey = 'default',
  recordStats = true,
  nodeName = null,
  prompt,
  files = [],
  skills = [],
  extraArgs,
  cwd,
  workspace,
  timeoutMs,
  syncWaitMs,
  stallTimeoutMs = 60000,
  circuitCooldownMs = DEFAULT_CIRCUIT_COOLDOWN_MS,
  bypassCircuitBreaker = false,
  isolated = false,
  freehandMode = false,
  preflight = true,
  background,
  worktree = false,
  keepWorktree = false,
  memoryBrief,
  peerDigest = null,
  nextStepHint = null,
  jailedPath,
  launchHeadless,
  dshRunner = null,
  dshHome = null,
  approve = null,
  context,
  signal
}) {
  const normAgent = String(agent || 'auto').trim().toLowerCase();
  if (!SUPPORTED_SUBAGENT_SPECS.includes(normAgent)) {
    throw Error(`Unsupported subagent: ${agent}`);
  }
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000 || prompt.includes('\0')) {
    throw Error('Subagent prompt must be 1..16000 characters');
  }
  const normalizedFiles = [];
  for (const f of files ?? []) {
    if (typeof f !== 'string' || !f.trim() || f.includes('\0')) throw Error('Invalid file path in subagent files');
    const relCandidate = normalizeSubagentPath(root, f);
    await jailedPath(root, relCandidate);
    normalizedFiles.push(relCandidate.replace(/\\/g, '/'));
  }
  const normalizeOptionalJailedRel = async (rawPath, label) => {
    if (rawPath === undefined || rawPath === null || rawPath === '') return null;
    if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) throw Error(`Invalid ${label} path`);
    const relCandidate = normalizeSubagentPath(root, rawPath);
    await jailedPath(root, relCandidate);
    return relCandidate.replace(/\\/g, '/');
  };
  const safeBriefPath = await normalizeOptionalJailedRel(briefPath, 'briefPath');
  const safeReportPath = await normalizeOptionalJailedRel(reportPath, 'reportPath');
  const safeReviewPackagePath = await normalizeOptionalJailedRel(reviewPackagePath, 'reviewPackagePath');
  const dshPreflight = (['dsh', 'nvidia', 'external'].includes(normAgent) || dshRunner || dshHome)
    ? await preflightSubagentBackend({ root, agent: 'dsh', dshHome, dshRunner }).catch(() => ({ ok: false }))
    : { ok: false };
  const baseAvail = getBackendCircuitAvailability(bypassCircuitBreaker);
  const backendAvailability = {
    ...baseAvail,
    ...(routing?.backendAvailability && typeof routing.backendAvailability === 'object' ? routing.backendAvailability : {}),
    dsh: routing?.backendAvailability?.dsh ?? Boolean(dshPreflight.ok && baseAvail.dsh !== false)
  };
  const normalizedExplicitModel = normalizeAgyModelName(model);
  const statsSummary = root ? summarizeRoutingStats(await loadRoutingStats(root)) : null;
  let switchyardDecision = resolveSubagentTarget({
    requestedAgent: normAgent,
    explicitModel: normalizedExplicitModel,
    prompt,
    files: normalizedFiles,
    sessionKey: routing?.sessionKey || sessionKey || context?.sessionId || 'default',
    picker: routing?.picker || 'efficient_first',
    confidenceThreshold: routing?.confidenceThreshold ?? 0.5,
    capableHoldTurns: routing?.capableHoldTurns ?? 2,
    recentSignals: routing?.recentSignals || {},
    backendAvailability,
    unavailableModels: bypassCircuitBreaker ? false : routing?.unavailableModels,
    statsSummary
  });
  const tierCatalog = getSwitchyardTierCatalog();
  const normWorkerTier = workerTier
    ? (['antigravity', 'agy'].includes(String(workerTier).trim().toLowerCase()) ? 'agy-flash' : String(workerTier).trim().toLowerCase())
    : null;
  const workerSpec = normWorkerTier ? tierCatalog[normWorkerTier] : null;
  const sharesWorkerModelOrTier = Boolean(
    normWorkerTier && (
      switchyardDecision.tier === normWorkerTier ||
      (normalizedExplicitModel && workerSpec?.model && normalizedExplicitModel === workerSpec.model)
    )
  );
  if (role === 'verifier' && (normAgent === 'auto' || sharesWorkerModelOrTier)) {
    const verTarget = selectAdversarialVerifierTier(normWorkerTier || switchyardDecision.tier, {
      domain: switchyardDecision.domain,
      backendAvailability,
      unavailableModels: bypassCircuitBreaker ? false : routing?.unavailableModels
    });
    const unavailableSet = bypassCircuitBreaker ? new Set() : getUnavailableAgyModels();
    const keepExplicit = normalizedExplicitModel &&
      verTarget.backend === 'antigravity' &&
      !unavailableSet.has(normalizedExplicitModel.toLowerCase()) &&
      (!workerSpec?.model || normalizedExplicitModel !== workerSpec.model);
    switchyardDecision = {
      ...switchyardDecision,
      tier: verTarget.tier,
      backend: verTarget.backend,
      model: keepExplicit ? normalizedExplicitModel : verTarget.model,
      decisionSource: 'adversarial_cross_model_verifier',
      reasons: [...(switchyardDecision.reasons || []), `cross_model_vs_${verTarget.workerTier}`]
    };
  }
  let effectiveBackend = switchyardDecision.backend;
  const rawModelCandidate = (switchyardDecision.decisionSource === 'adversarial_cross_model_verifier' || switchyardDecision.zeroAllowanceFallback)
    ? (switchyardDecision.model || null)
    : (normalizedExplicitModel || switchyardDecision.model || null);
  let effectiveModel = (effectiveBackend === 'codex' && rawModelCandidate && /^(?:gemini|claude)-/i.test(rawModelCandidate))
    ? null
    : rawModelCandidate;
  let effectiveAgentLabel = (normAgent === 'auto' || switchyardDecision.decisionSource === 'adversarial_cross_model_verifier' || switchyardDecision.zeroAllowanceFallback)
    ? switchyardDecision.tier
    : agent;
  let zeroAllowanceFallback = switchyardDecision.zeroAllowanceFallback || null;
  let cbRec = getCircuitRecord(effectiveBackend);
  const nowCircuitMs = Date.now();
  if (!bypassCircuitBreaker && cbRec.openUntil > nowCircuitMs) {
    cbRec.totalShortCircuits++;
    const retryAfterMs = cbRec.openUntil - nowCircuitMs;
    return {
      agent: effectiveAgentLabel,
      requestedAgent: agent,
      backend: effectiveBackend,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      switchyard: switchyardDecision,
      files: normalizedFiles,
      appliedSkills: [],
      exitCode: 1,
      timedOut: false,
      circuitOpen: true,
      retryAfterMs,
      stdout: '',
      stderr: `Circuit breaker OPEN for subagent backend "${cbRec.backend}" (${cbRec.consecutiveStalls} consecutive stalls/timeouts; last: ${cbRec.lastFailureReason || 'timeout'}). Retry in ${Math.ceil(retryAfterMs / 1000)}s or pass bypassCircuitBreaker:true.`,
      fallbackHint: 'Use batch_action or native Cloud invoke_subagent instead.',
      cwd: path.resolve(root, cwd ? normalizeSubagentPath(root, cwd) : '.'),
      executable: effectiveBackend
    };
  }
  cbRec.totalCalls++;
  const requestedSkills = Array.isArray(skills) ? skills : [];
  const isVisualTask = normalizedFiles.some(f => /\.(?:html?|css|scss|jsx|tsx|vue|svelte|png|jpe?g|webp|svg|glb)$/i.test(f))
    || /\b(?:ui|ux|interface|dashboard|page|layout|css|html|screenshot|image|photo|portrait|render|logo|icon|design|poster|chart|figure|game)\b/i.test(prompt);
  const autoDefaults = isolated ? [] : (isVisualTask ? ['ponytail', 'visual-eval'] : ['ponytail']);
  const mandatorySkills = [
    ...autoDefaults,
    ...requestedSkills.filter(s => typeof s === 'string' && !autoDefaults.includes(s.trim().toLowerCase()))
  ];
  const skillContexts = [];
  for (const skillName of mandatorySkills) {
    if (typeof skillName !== 'string' || !skillName.trim()) continue;
    try {
      const loaded = await loadCachedHarnessSkill({ root, skillName: skillName.trim(), maxChars: 32000 });
      skillContexts.push(loaded);
    } catch {}
  }
  const normalizedCwd = cwd !== undefined ? normalizeSubagentPath(root, cwd) : undefined;
  if (normalizedCwd !== undefined) {
    await jailedPath(root, normalizedCwd);
  }
  if (extraArgs !== undefined) {
    if (!Array.isArray(extraArgs) || extraArgs.some(a => typeof a !== 'string' || a.includes('\0'))) {
      throw Error('Invalid subagent args');
    }
  }
  const useFreehandRun = !role && (freehandMode === true || (freehandMode === 'auto' && isFrontierFreehandTier({ tier: effectiveAgentLabel, model: effectiveModel, backend: effectiveBackend })));
  const subCtxSessionId = `sub-${String(sessionKey || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)}`;
  let workingContextPath = null;
  if (useFreehandRun && root) {
    try {
      const wc = await initWorkingContext(root, subCtxSessionId, [{ role: 'user', content: prompt.trim() }]);
      if (wc.ok) workingContextPath = wc.relPath;
    } catch {}
  }
  const effectiveSkillsForPrompt = useFreehandRun
    ? skillContexts.filter((s) => requestedSkills.some((r) => String(r).trim().toLowerCase() === String(s.name || '').toLowerCase()))
    : skillContexts;
  const effectiveMemoryBrief = isolated ? null : memoryBrief;
  const hydratedPrompt = buildSubagentPrompt({
    prompt,
    files: normalizedFiles,
    role,
    tier: effectiveAgentLabel,
    model: effectiveModel,
    backend: effectiveBackend,
    freehandMode,
    workingContextPath,
    explicitSkillsOnly: requestedSkills.length > 0,
    briefPath: safeBriefPath,
    reportPath: safeReportPath,
    reviewPackagePath: safeReviewPackagePath,
    memoryBrief: effectiveMemoryBrief,
    peerDigest: isolated ? null : peerDigest,
    nextStepHint: isolated ? null : nextStepHint,
    escalationHandoff,
    skillContexts: effectiveSkillsForPrompt
  });
  let effectiveCwd = normalizedCwd ?? '.';
  let worktreeMeta = null;
  if (worktree === true) {
    const wtId = `subagent-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const wtRel = `.agents/worktrees/${wtId}`;
    const wtAbs = path.join(root, '.agents', 'worktrees', wtId);
    try {
      const checkRepo = await execGit(root, ['rev-parse', '--is-inside-work-tree'], signal).catch(() => null);
      if (checkRepo && checkRepo.stdout.trim() === 'true') {
        await fs.mkdir(path.dirname(wtAbs), { recursive: true });
        try {
          await execGit(root, ['worktree', 'add', '--detach', wtAbs, 'HEAD'], signal);
          for (const relF of normalizedFiles) {
            try {
              const srcAbs = await jailedPath(root, relF);
              const dstAbs = path.join(wtAbs, ...relF.split('/'));
              await fs.mkdir(path.dirname(dstAbs), { recursive: true });
              await fs.copyFile(srcAbs, dstAbs);
            } catch {}
          }
          effectiveCwd = normalizedCwd && normalizedCwd !== '.' ? `${wtRel}/${normalizedCwd.replace(/^\.\/?/, '')}` : wtRel;
          worktreeMeta = { isolated: true, worktreeId: wtId, worktreeRelPath: wtRel, worktreeAbs: wtAbs };
        } catch (addErr) {
          worktreeMeta = { isolated: false, warning: String(addErr?.message || 'git worktree add failed').slice(0, 200) };
        }
      } else {
        worktreeMeta = { isolated: false, warning: 'Workspace is not a Git repository; ran in standard workspace root' };
      }
    } catch (wtErr) {
      worktreeMeta = { isolated: false, warning: String(wtErr?.message || wtErr).slice(0, 200) };
    }
  }

  const startedAtMs = Date.now();
  let outcome;
  if (preflight !== false) {
    const preflightRes = await preflightSubagentBackend({ root, agent: effectiveBackend, dshHome, dshRunner });
    if (!preflightRes.ok) {
      return {
        agent: effectiveAgentLabel,
        requestedAgent: agent,
        backend: effectiveBackend,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        switchyard: switchyardDecision,
        files: normalizedFiles,
        appliedSkills: skillContexts.map(s => ({ id: s.id, name: s.name, harness: s.harness })),
        ...(worktreeMeta ? { worktreeIsolation: worktreeMeta } : {}),
        exitCode: 1,
        timedOut: false,
        preflightFailed: true,
        stdout: '',
        stderr: preflightRes.error,
        fallbackHint: 'Use batch_action or native Cloud invoke_subagent instead.',
        cwd: path.resolve(root, normalizedCwd ?? '.'),
        executable: effectiveBackend
      };
    }
  }
  if (effectiveBackend === 'dsh') {
    const targetRoot = worktreeMeta?.isolated && worktreeMeta.worktreeAbs
      ? path.resolve(worktreeMeta.worktreeAbs, normalizedCwd ?? '.')
      : path.resolve(root, normalizedCwd ?? '.');
    const taskObj = { taskId: randomUUID(), status: 'running', messages: [] };
    let stopFn = null;
    const onAbort = () => { void stopFn?.(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const runner = dshRunner ?? (await import('../../dsh.mjs')).runDsh;
      const modelArg = effectiveModel || (extraArgs || []).find(a => a.startsWith('--model='))?.slice(8);
      const providerArg = provider || (extraArgs || []).find(a => a.startsWith('--provider='))?.slice(11) || (normAgent === 'nvidia' ? 'nvidia' : (normAgent === 'external' ? 'external' : undefined));
      const baseUrlArg = baseUrl || (extraArgs || []).find(a => a.startsWith('--base-url='))?.slice(11);
      const apiKeyEnvArg = apiKeyEnv || (extraArgs || []).find(a => a.startsWith('--api-key-env='))?.slice(14);
      const apiArg = api || (extraArgs || []).find(a => a.startsWith('--api='))?.slice(6);
      const dshOut = await runner({
        root: targetRoot,
        home: dshHome,
        prompt: hydratedPrompt,
        model: modelArg,
        provider: providerArg,
        baseUrl: baseUrlArg,
        apiKeyEnv: apiKeyEnvArg,
        api: apiArg,
        approve: approve ?? (async () => true),
        task: taskObj,
        register: (fn) => { stopFn = fn; }
      });
      const textUpdates = taskObj.messages
        .map(m => typeof m === 'string' ? m : (m?.content?.text || m?.text || JSON.stringify(m)))
        .join('\n')
        .slice(-32000);
      const { recordDshNotaryReceipt } = await import('../infra/dsh-power.mjs');
      const receipt = await recordDshNotaryReceipt({
        root,
        sessionId: dshOut?.sessionId || taskObj.sessionId || taskObj.taskId,
        agent: providerArg ? `dsh-acp-${providerArg}` : 'dsh-acp-v022',
        prompt,
        status: taskObj.status === 'cancelled' ? 'cancelled' : 'completed',
        touchedFiles: normalizedFiles,
        summary: textUpdates.slice(0, 400) || `DSH ACP task (${dshOut?.stopReason || 'completed'})`
      });
      outcome = {
        exitCode: taskObj.status === 'cancelled' ? 130 : 0,
        timedOut: false,
        stdout: textUpdates || JSON.stringify({ status: 'completed', sessionId: receipt.sessionId }),
        stderr: '',
        cwd: targetRoot,
        executable: 'dsh-acp',
        dshSessionId: receipt.sessionId,
        notaryReceiptId: receipt.id
      };
    } catch (err) {
      outcome = {
        exitCode: 1,
        timedOut: /timed out/i.test(String(err?.message || '')),
        stdout: '',
        stderr: String(err?.message || err),
        cwd: targetRoot,
        executable: 'dsh-acp'
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  } else {
    const buildTargetCliArgs = (targetBackend, targetModel) => {
      if (targetBackend === 'opencode') {
        const rawArgs = extraArgs ? [...extraArgs] : [];
        const hasSubcmd = rawArgs[0] === 'run';
        const hasModelFlag = rawArgs.some(a => a === '-m' || a === '--model' || a.startsWith('--model='));
        const prefix = hasSubcmd ? [] : ['run'];
        const modelFlags = (!hasModelFlag && targetModel) ? ['-m', targetModel] : [];
        return [...prefix, ...modelFlags, ...rawArgs, hydratedPrompt];
      }
      if (targetBackend === 'claude') {
        const rawArgs = extraArgs ? [...extraArgs] : [];
        const hasPrint = rawArgs.includes('-p') || rawArgs.includes('--print');
        const hasPerm = rawArgs.includes('--dangerously-skip-permissions');
        const hasModelFlag = rawArgs.some(a => a === '--model' || a.startsWith('--model='));
        const prefix = [
          ...(hasPrint ? [] : ['-p']),
          ...(hasPerm ? [] : ['--dangerously-skip-permissions']),
          ...(!hasModelFlag && targetModel ? ['--model', targetModel] : [])
        ];
        return [...prefix, ...rawArgs, hydratedPrompt];
      }
      if (targetBackend === 'custom') {
        const rawArgs = extraArgs ? [...extraArgs] : [];
        if (process.env.CUSTOM_HARNESS_ARGS) {
          try {
            const tpl = JSON.parse(process.env.CUSTOM_HARNESS_ARGS);
            if (Array.isArray(tpl)) {
              const expanded = tpl
                .map(x => String(x).replace(/\{prompt\}/g, hydratedPrompt).replace(/\{model\}/g, targetModel || ''))
                .filter(Boolean);
              if (!tpl.some(x => String(x).includes('{prompt}'))) expanded.push(hydratedPrompt);
              return [...expanded, ...rawArgs];
            }
          } catch {}
        }
        return [...rawArgs, hydratedPrompt];
      }
      if (targetBackend === 'codex') {
        const cleanedArgs = [];
        const srcArgs = extraArgs ? [...extraArgs] : [];
        for (let i = 0; i < srcArgs.length; i++) {
          const a = srcArgs[i];
          if (a === '--full-auto' || a === '--disable-slash-commands' || a === '--dangerously-skip-permissions' || a === '--prompt' || a === '-p' || a === '--print') continue;
          if (a === '--mode' || a === '--effort') { i++; continue; }
          if (a.startsWith('--mode=') || a.startsWith('--effort=')) continue;
          cleanedArgs.push(a);
        }
        const hasExecSubcmd = cleanedArgs[0] === 'exec';
        const hasModelFlag = cleanedArgs.some(a => a === '-m' || a === '--model' || a.startsWith('--model='));
        const hasSandboxFlag = cleanedArgs.some(a => a === '--approve-for-me' || a === '-s' || a.startsWith('--sandbox') || a === '--dangerously-bypass-approvals-and-sandbox');
        const modelFlags = (!hasModelFlag && targetModel) ? ['-m', targetModel] : [];
        const basePrefix = hasExecSubcmd
          ? []
          : ['exec', ...(hasSandboxFlag ? [] : ['--approve-for-me']), '--skip-git-repo-check'];
        return [...basePrefix, ...modelFlags, ...cleanedArgs, hydratedPrompt];
      }
      const rawArgs = extraArgs ? [...extraArgs] : [];
      const defaultPrefix = [];
      if (!rawArgs.some(a => a === '--model' || a.startsWith('--model='))) {
        defaultPrefix.push('--model', normalizeAgyModelName(targetModel) || 'gemini-4-hydrogen-high');
      }
      if (!rawArgs.some(a => a === '--mode' || a.startsWith('--mode='))) defaultPrefix.push('--mode', 'auto');
      if (!rawArgs.includes('--dangerously-skip-permissions')) defaultPrefix.push('--dangerously-skip-permissions');
      const baseArgs = [...defaultPrefix, ...rawArgs];
      const hasPromptFlag = rawArgs.some(a => a === '--prompt' || a === '-p' || a === '--print');
      return hasPromptFlag ? [...baseArgs, hydratedPrompt] : [...baseArgs, '--prompt', hydratedPrompt];
    };
    const cliArgs = buildTargetCliArgs(effectiveBackend, effectiveModel);
    const resolvedExecutable = await resolveNativeAgentBinary(['codex', 'opencode', 'claude', 'custom'].includes(effectiveBackend) ? effectiveBackend : (normAgent === 'agy' ? 'agy' : 'antigravity'));
    outcome = await launchHeadless(
      {
        executable: resolvedExecutable,
        args: cliArgs,
        promptArgIndex: cliArgs.length - 1,
        cwd: effectiveCwd,
        workspace,
        timeoutMs: timeoutMs ?? 300000,
        ...(Number.isSafeInteger(stallTimeoutMs) && stallTimeoutMs > 0 ? { stallTimeoutMs } : {}),
        syncWaitMs: syncWaitMs ?? (background ? undefined : 12000),
        background
      },
      context,
      signal
    );
    if (outcome && !outcome.jobId && outcome.exitCode !== 0 && !outcome.timedOut && !outcome.stalled) {
      const combinedText = `${outcome.stderr || ''}\n${outcome.stdout || ''}`;
      const codexGate = effectiveBackend === 'codex' ? parseCodexQuotaExhaustedSignal(combinedText) : { matched: false };
      const gateSignal = effectiveBackend === 'antigravity' ? parseAgyUnavailableModelSignal(combinedText, effectiveModel) : { matched: false };
      if (codexGate.matched) {
        preflightHealthCache.set('codex', { ready: false, expiresAt: Date.now() + codexGate.ttlMs, reason: 'codex_usage_limit' });
      }
      if (gateSignal.matched) {
        recordUnavailableAgyModels(gateSignal.blockedModels, {
          ttlMs: gateSignal.suggestedTtlMs,
          hydrogenXHighAvailable: gateSignal.hydrogenXHighAvailable,
          preferredFallbackModel: gateSignal.preferredFallbackModel
        });
      }
      if (gateSignal.matched || codexGate.matched) {
        const tierForAgyModel = (m) => /^claude-/i.test(m) ? 'agy-claude' : (/^gemini-4-carbon/i.test(m) ? 'agy-carbon' : (/^gemini-4-neon/i.test(m) ? 'agy-neon' : 'agy-hydrogen'));
        const triedKeys = new Set([`${effectiveBackend}:${effectiveModel || ''}`]);
        const retryQueue = [];
        const pushUnique = (cand) => {
          const k = `${cand.backend}:${cand.model || ''}`;
          if (!triedKeys.has(k)) {
            triedKeys.add(k);
            retryQueue.push(cand);
          }
        };
        const preferCodexFirst = !codexGate.matched && backendAvailability.codex !== false && (
          role === 'verifier' || normAgent === 'agy-claude' || Boolean(effectiveModel && /^claude-/i.test(effectiveModel))
        );
        if (preferCodexFirst) {
          pushUnique({ backend: 'codex', agentLabel: 'codex', model: null });
        }
        const activeBlocked = getUnavailableAgyModels();
        for (const agyMod of ['gemini-4-hydrogen-xhigh', 'claude-sonnet-5-5-high', 'gemini-4-hydrogen-high']) {
          if (activeBlocked.has(agyMod)) continue;
          if (gateSignal.availableModels?.length > 0 && !gateSignal.availableModels.includes(agyMod)) continue;
          pushUnique({ backend: 'antigravity', agentLabel: tierForAgyModel(agyMod), model: agyMod });
        }
        if (!codexGate.matched && backendAvailability.codex !== false) {
          pushUnique({ backend: 'codex', agentLabel: 'codex', model: null });
        }
        const origTier = effectiveAgentLabel;
        const origModel = effectiveModel;
        const origReason = codexGate.matched ? 'codex_usage_limit' : gateSignal.reason;
        let attempts = 0;
        while (retryQueue.length > 0 && attempts < 3) {
          const rt = retryQueue.shift();
          if (rt.backend === 'antigravity' && rt.model && getUnavailableAgyModels().has(rt.model)) continue;
          if (rt.backend === 'codex' && preflightHealthCache.get('codex')?.ready === false) continue;
          attempts++;
          try {
            const rtExec = await resolveNativeAgentBinary(rt.backend === 'codex' ? 'codex' : (normAgent === 'agy' ? 'agy' : 'antigravity'));
            const rtArgs = buildTargetCliArgs(rt.backend, rt.model);
            const rtOutcome = await launchHeadless(
              {
                executable: rtExec,
                args: rtArgs,
                promptArgIndex: rtArgs.length - 1,
                cwd: effectiveCwd,
                workspace,
                timeoutMs: timeoutMs ?? 300000,
                ...(Number.isSafeInteger(stallTimeoutMs) && stallTimeoutMs > 0 ? { stallTimeoutMs } : {}),
                syncWaitMs: syncWaitMs ?? (background ? undefined : 12000),
                background
              },
              context,
              signal
            );
            effectiveBackend = rt.backend;
            effectiveAgentLabel = rt.agentLabel;
            effectiveModel = rt.model;
            cbRec = getCircuitRecord(effectiveBackend);
            outcome = rtOutcome;
            zeroAllowanceFallback = {
              reason: origReason,
              fromTier: origTier,
              fromModel: origModel,
              toTier: rt.agentLabel,
              toBackend: rt.backend,
              toModel: rt.model,
              blockedModels: [...getUnavailableAgyModels()]
            };
            switchyardDecision = {
              ...switchyardDecision,
              tier: rt.agentLabel,
              backend: rt.backend,
              model: rt.model,
              failoverFrom: origTier,
              zeroAllowanceFallback
            };
            if (rtOutcome.jobId || rtOutcome.exitCode === 0) break;
            const rtText = `${rtOutcome.stderr || ''}\n${rtOutcome.stdout || ''}`;
            if (rt.backend === 'antigravity') {
              const innerGate = parseAgyUnavailableModelSignal(rtText, rt.model);
              if (innerGate.matched) {
                recordUnavailableAgyModels(innerGate.blockedModels, {
                  ttlMs: innerGate.suggestedTtlMs,
                  hydrogenXHighAvailable: innerGate.hydrogenXHighAvailable,
                  preferredFallbackModel: innerGate.preferredFallbackModel
                });
              }
            } else if (rt.backend === 'codex') {
              const innerCodex = parseCodexQuotaExhaustedSignal(rtText);
              if (innerCodex.matched) {
                preflightHealthCache.set('codex', { ready: false, expiresAt: Date.now() + innerCodex.ttlMs, reason: 'codex_usage_limit' });
              }
            }
          } catch {}
        }
      }
    }
  }
  if (worktreeMeta?.isolated && !outcome.jobId) {
    try {
      const stOut = await execGit(worktreeMeta.worktreeAbs, ['status', '--porcelain'], signal);
      const changedFiles = (stOut.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      let patchRelPath = null;
      if (changedFiles.length > 0) {
        // Stage intent-to-add (-N) inside the isolated detached worktree so newly created untracked files are captured in git diff
        await execGit(worktreeMeta.worktreeAbs, ['add', '-N', '.'], signal).catch(() => {});
        const diffOut = await execGit(worktreeMeta.worktreeAbs, ['diff'], signal);
        if (diffOut.stdout) {
          patchRelPath = `.agents/worktrees/${worktreeMeta.worktreeId}.patch`;
          await fs.writeFile(path.join(root, ...patchRelPath.split('/')), diffOut.stdout, 'utf8');
        }
      }
      const shouldRemove = !keepWorktree && changedFiles.length === 0;
      if (shouldRemove) {
        await execGit(root, ['worktree', 'remove', '--force', worktreeMeta.worktreeAbs], signal).catch(() => {});
      }
      worktreeMeta = {
        isolated: true,
        worktreePath: worktreeMeta.worktreeRelPath,
        changedFiles,
        patchPath: patchRelPath,
        keptWorktree: !shouldRemove
      };
    } catch {}
  } else if (worktreeMeta?.isolated && outcome.jobId) {
    worktreeMeta = {
      isolated: true,
      worktreePath: worktreeMeta.worktreeRelPath,
      keptWorktree: true,
      pendingJobId: outcome.jobId
    };
  } else if (worktreeMeta?.worktreeAbs) {
    const { worktreeAbs, ...rest } = worktreeMeta;
    worktreeMeta = rest;
  }
  if (outcome && !outcome.jobId) {
    const subPassed = outcome.exitCode === 0 && !outcome.timedOut && !outcome.stalled;
    if (subPassed) {
      cbRec.consecutiveStalls = 0;
      cbRec.consecutiveFailures = 0;
      cbRec.openUntil = 0;
      cbRec.lastFailureReason = null;
      cbRec.totalSuccesses++;
    } else if (outcome.stalled || outcome.timedOut) {
      cbRec.consecutiveStalls++;
      cbRec.consecutiveFailures++;
      cbRec.lastFailureReason = String(outcome.stderr || (outcome.stalled ? 'stalled' : 'timedOut')).slice(0, 180);
      if (cbRec.consecutiveStalls >= STALL_TRIP_THRESHOLD) {
        cbRec.openUntil = Date.now() + Math.max(5000, Number(circuitCooldownMs) || DEFAULT_CIRCUIT_COOLDOWN_MS);
      }
    } else {
      cbRec.consecutiveFailures++;
      cbRec.lastFailureReason = String(outcome.stderr || `exitCode ${outcome.exitCode}`).slice(0, 180);
    }
    if (recordStats !== false && root) {
      await recordRoutingOutcome({
        root,
        node: nodeName,
        tier: switchyardDecision.tier,
        backend: effectiveBackend,
        model: effectiveModel,
        domain: switchyardDecision.domain,
        decisionSource: switchyardDecision.decisionSource,
        score: switchyardDecision.score,
        passed: subPassed,
        escalated: Boolean(routing?.escalated),
        startedOnEfficient: switchyardDecision.tier === 'agy-flash' && !routing?.escalated,
        cyclesUsed: routing?.cyclesUsed || 1,
        durationMs: Date.now() - startedAtMs
      }).catch(() => null);
    }
  }
  return {
    agent: effectiveAgentLabel,
    requestedAgent: agent,
    backend: effectiveBackend,
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(zeroAllowanceFallback ? { zeroAllowanceFallback } : {}),
    switchyard: switchyardDecision,
    files: normalizedFiles,
    appliedSkills: skillContexts.map(s => ({ id: s.id, name: s.name, harness: s.harness })),
    ...(worktreeMeta ? { worktreeIsolation: worktreeMeta } : {}),
    ...outcome
  };
}

// Upgrade #2 (OmniRoute RTK / Observation Compression): Lossless-on-errors stdout/stderr observation compressor
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07/g;
const ERROR_SIGNAL_RE = /\b(?:error|exception|fail|failed|failure|traceback|assertionerror|referenceerror|typeerror|syntaxerror|zerodivisionerror|valueerror|keyerror|fatal|panic|err!|warn|warning)\b|^\s+at\s+\S+|^\s*File\s+"[^"]+",\s+line\s+\d+|^\s*-->\s+\S+:\d+/i;
const PROGRESS_NOISE_RE = /^(?:\s*(?:downloading|extracting|resolving packages|fetching|unpacking|progress:)\b.*\b\d{1,3}%|\s*[\[\(]?[=#>-]{4,}\s*\d{1,3}%?[\]\)]?\s*|\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-]\s*)$/i;
const PASSING_TEST_LINE_RE = /^\s*(?:✔|✓|PASS\b|ok\s+\d+\s+-)/;

export function compressToolObservation(rawText, { maxLines = 160, preserveJson = true } = {}) {
  const input = String(rawText ?? '');
  if (!input || input.length < 320) {
    return { text: input, compressed: false, originalChars: input.length, compressedChars: input.length, savedPercent: 0 };
  }
  const trimmed = input.trim();
  if (preserveJson && ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
    try {
      JSON.parse(trimmed);
      return { text: input, compressed: false, originalChars: input.length, compressedChars: input.length, savedPercent: 0 };
    } catch {}
  }

  const rawLines = input.replace(ANSI_ESCAPE_RE, '').split(/\r?\n/);
  const stage1 = [];
  for (const rawLine of rawLines) {
    // Resolve terminal carriage-return (\r) spinner overwrites to the final visible frame
    const crResolved = rawLine.includes('\r') ? (rawLine.split('\r').filter(Boolean).at(-1) ?? '') : rawLine;
    if (PROGRESS_NOISE_RE.test(crResolved) && !ERROR_SIGNAL_RE.test(crResolved)) continue;
    stage1.push(crResolved);
  }

  // Coalesce consecutive identical lines and fold long runs of passing test lines
  const coalesced = [];
  let passBuffer = [];
  const flushPassBuffer = () => {
    if (!passBuffer.length) return;
    if (passBuffer.length <= 8) {
      coalesced.push(...passBuffer);
    } else {
      coalesced.push(...passBuffer.slice(0, 3));
      coalesced.push(`[... ${passBuffer.length - 5} passing test lines folded ...]`);
      coalesced.push(...passBuffer.slice(-2));
    }
    passBuffer = [];
  };

  for (let i = 0; i < stage1.length; i++) {
    const line = stage1[i];
    if (PASSING_TEST_LINE_RE.test(line) && !ERROR_SIGNAL_RE.test(line)) {
      passBuffer.push(line);
      continue;
    }
    flushPassBuffer();
    let repeatCount = 1;
    while (i + 1 < stage1.length && stage1[i + 1] === line && line.trim().length > 0 && !ERROR_SIGNAL_RE.test(line)) {
      repeatCount++;
      i++;
    }
    coalesced.push(repeatCount > 1 ? `${line} [x${repeatCount} repeated]` : line);
  }
  flushPassBuffer();

  let finalLines = coalesced;
  if (finalLines.length > maxLines) {
    const headCount = Math.floor(maxLines * 0.35);
    const tailCount = Math.floor(maxLines * 0.45);
    const middle = finalLines.slice(headCount, finalLines.length - tailCount);
    const keepIdx = new Set();
    for (let mIdx = 0; mIdx < middle.length; mIdx++) {
      if (ERROR_SIGNAL_RE.test(middle[mIdx])) {
        if (mIdx > 0) keepIdx.add(mIdx - 1);
        keepIdx.add(mIdx);
        if (mIdx + 1 < middle.length) keepIdx.add(mIdx + 1);
      }
      if (keepIdx.size >= 48) break;
    }
    const preservedErrors = [...keepIdx].sort((a, b) => a - b).map(idx => middle[idx]);
    const omittedCount = middle.length - preservedErrors.length;
    finalLines = [
      ...finalLines.slice(0, headCount),
      ...(omittedCount > 0 ? [`[... ${omittedCount} routine lines compressed; ${preservedErrors.length} diagnostic lines retained ...]`] : []),
      ...preservedErrors,
      ...finalLines.slice(finalLines.length - tailCount)
    ];
  }

  const outText = finalLines.join('\n');
  if (outText.length >= input.length * 0.94) {
    return { text: input, compressed: false, originalChars: input.length, compressedChars: input.length, savedPercent: 0 };
  }
  const savedPercent = +(((input.length - outText.length) / input.length) * 100).toFixed(1);
  return {
    text: outText,
    compressed: true,
    originalChars: input.length,
    compressedChars: outText.length,
    savedPercent
  };
}

export function compressExecObservation(execResult, { thresholdChars = 1600, maxLines = 160 } = {}) {
  if (!execResult || typeof execResult !== 'object' || execResult.jobId) return execResult;
  const rawOut = String(execResult.stdout ?? '');
  const rawErr = String(execResult.stderr ?? '');
  if (rawOut.length + rawErr.length < thresholdChars) return execResult;
  const cOut = rawOut.length >= 600 ? compressToolObservation(rawOut, { maxLines, preserveJson: true }) : { text: rawOut, compressed: false, originalChars: rawOut.length, compressedChars: rawOut.length };
  const cErr = rawErr.length >= 600 ? compressToolObservation(rawErr, { maxLines: Math.max(80, Math.floor(maxLines * 0.75)), preserveJson: false }) : { text: rawErr, compressed: false, originalChars: rawErr.length, compressedChars: rawErr.length };
  if (!cOut.compressed && !cErr.compressed) return execResult;
  const origTotal = rawOut.length + rawErr.length;
  const compTotal = cOut.compressedChars + cErr.compressedChars;
  return {
    ...execResult,
    stdout: cOut.text,
    stderr: cErr.text,
    observation_compression: {
      originalChars: origTotal,
      compressedChars: compTotal,
      savedChars: origTotal - compTotal,
      savedPercent: +(((origTotal - compTotal) / origTotal) * 100).toFixed(1)
    }
  };
}

// Upgrade #3: Smart Context Compaction & Digest Mode (`compactExecOutput`)
export function compactExecOutput(execResult, maxPassChars = 4000) {
  if (!execResult || typeof execResult !== 'object') return execResult;
  if (execResult.jobId || execResult.exitCode !== 0 || execResult.timedOut) return execResult;
  const rawOut = String(execResult.stdout ?? '');
  const rawErr = String(execResult.stderr ?? '');
  const passMatch = rawOut.match(/ℹ\s+pass\s+(\d+)/);
  const failMatch = rawOut.match(/ℹ\s+fail\s+(\d+)/);
  const durMatch = rawOut.match(/ℹ\s+duration_ms\s+([\d.]+)/);
  const selfTestMatch = rawOut.includes('SELF_TEST_ALL_PASSED');
  const isStructuredTestRun = Boolean(passMatch || selfTestMatch);
  const effectiveMax = isStructuredTestRun ? Math.min(maxPassChars, 600) : maxPassChars;
  const lines = rawOut.trim().split(/\r?\n/).filter(Boolean);
  const compactedStdout = rawOut.length <= effectiveMax
    ? rawOut
    : (isStructuredTestRun ? lines.slice(-6).join('\n').slice(-effectiveMax) : rawOut.slice(0, Math.floor(effectiveMax * 0.45)) + '\n... [compacted] ...\n' + rawOut.slice(-Math.floor(effectiveMax * 0.5)));
  const digest = {
    exitCode: 0,
    timedOut: false,
    compacted: rawOut.length > effectiveMax || isStructuredTestRun,
    originalStdoutBytes: execResult.observation_compression?.originalChars ?? Buffer.byteLength(rawOut, 'utf8'),
    ...(passMatch ? { testsPassed: Number(passMatch[1]), testsFailed: Number(failMatch?.[1] ?? 0) } : {}),
    ...(durMatch ? { durationMs: Number(durMatch[1]) } : {}),
    ...(selfTestMatch ? { selfTestAllPassed: true } : {}),
    ...(execResult.generatedMedia ? { generatedMedia: execResult.generatedMedia, mediaDisplayNotice: execResult.mediaDisplayNotice } : {}),
    stdout: compactedStdout,
    stderr: rawErr.slice(-200)
  };
  return digest;
}

// Upgrade #4 + v7.0 Upgrade #5: Idle-Evicted Persistent REPL & Warm Python/Blender IPC Kernel Pool (`manageDaemonSession`)