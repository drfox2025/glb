#!/usr/bin/env node
/**
 * personaloop-mcp.mjs — Offline PersonaLoop v2.2 Human-Behavior Testing Agent Server & CLI for Antigravity
 *
 * Zero-cloud, air-gapped-capable human testing engine exposing:
 *  - Stdio JSON-RPC 2.0 MCP Server (auto-detects newline JSON-RPC 2.0 & Content-Length framing)
 *  - 18 Offline Human Testing Agents (Officer: beginner..elite, Gamer: newbie..champion, Artist: amateur..blue-chip, + 6 general)
 *  - Cross-surface offline execution: Local Web/HTML, Android ADB (ANDROID_HOME / Sdk), Godot 4 (--selfcheck / SceneTree suites)
 *  - Optional loopback-only local LLM cognition (127.0.0.1:1234 Bionic/LM Studio or 127.0.0.1:11434 Ollama) with deterministic fallback
 *  - Zero-Overlap SVG & Live DOM Typography/Number Collision Auditor
 *  - Antigravity Native Swarm Worker Brief Generator
 */

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fsSync, { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  PROFESSION_TIERS,
  PERSONA_PRESETS,
  resolvePersonaProfile,
  interviewPersona,
  runPersonaLoop,
  comparePersonas,
  acquirePersonaLoopSlot,
  isProcessAlive,
  auditStaticSvgAndHtmlOverlaps,
  renderPersonaLoopHtmlReport,
  synthesizeDeveloperBacklog
} from './personaloop.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const SERVER_VERSION = '4.0.0';

export const ANTIGRAVITY_INSTRUCTIONS = [
  'Offline PersonaLoop v4.0.0 Resource-Safe Human-Behavior Testing Agents (Officer, Gamer, Artist, and General UX archetypes).',
  'Equips personas with full cross-environment actuation (Web/Canvas/WebGL sliders/selects/drags/hotkeys/uploads, Win32 Desktop win32:<title>, Android ADB android:<pkg>, Godot 4 godot:<dir>), epistemic knowledge-limitation barriers, and a zero-broken-font / zero-overlap HTML report compiler.',
  'RESOURCE RULE: NEVER invoke multiple personaloop_run_agent calls in parallel; batch multi-persona passes into ONE personaloop_compare_agents call (2-4 personas max).',
  'Core tools:',
  '  - personaloop_list_agents      : Inspect all 18 personas with their epistemic knowledge limitations, available toolset, and SLA thresholds.',
  '  - personaloop_run_agent        : Execute a resource-bounded blindfold + Fitts-law human testing session across Web, win32:, android:, or godot:.',
  '  - personaloop_compare_agents   : Compare 2-4 personas sequentially inside ONE shared browser & optionally emit a self-audited HTML report.',
  '  - personaloop_interview_agent  : Conduct a post-session contextual interview grounded in episodic memory, jargon stalls, and SLA breaches.',
  '  - personaloop_audit_overlaps   : Audit HTML/SVG files for overlapping titles/numbers/bars/circles, <g transform>/<tspan>, broken fonts, and viewBox clipping.',
  '  - personaloop_render_report    : Compile a 100% self-contained, zero-broken-font, zero-overlap PersonaLoop v4.0 HTML report with P0-P3 Developer Action Matrix.',
  '  - personaloop_swarm_brief      : Generate single-runner + parallel-analyst Antigravity Swarm briefs that prevent concurrent browser stampedes.'
].join('\n');

// ============================================================================
// 1. OFFLINE TARGET GUARD & OPTIONAL LOOPBACK-ONLY LOCAL LLM ENRICHMENT
// ============================================================================

export function assertOfflineSafeTarget(target, allowExternalNetwork = false) {
  const raw = String(target || '').trim();
  if (!raw) throw new Error('Target is required (local HTML path, http://127.0.0.1:port, win32:<window>, android:<pkg>, or godot:<dir>).');
  if (allowExternalNetwork) return raw;
  if (/^(android:|godot:|win32:|desktop:)/i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    const isLocal =
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h === '[::1]' ||
      h.startsWith('192.168.') ||
      h.startsWith('10.') ||
      h.endsWith('.local') ||
      h.endsWith('.ts.net');
    if (!isLocal) {
      throw new Error(
        `Offline mode blocked external URL "${raw}". Pass a local file path, loopback/LAN URL, android:<pkg>, godot:<dir>, or set allowExternalNetwork=true.`
      );
    }
  }
  return raw;
}

export async function probeLoopbackLlm(endpoint = '') {
  const candidates = endpoint
    ? [endpoint]
    : ['http://127.0.0.1:1234/v1/models', 'http://127.0.0.1:11434/v1/models'];
  for (const urlStr of candidates) {
    try {
      const u = new URL(urlStr);
      if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase())) continue;
      const body = await new Promise((resolve, reject) => {
        const req = http.get(urlStr, { timeout: 1200 }, res => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { data += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, data }));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        req.on('error', reject);
      });
      if (body.status >= 200 && body.status < 300) {
        const parsed = JSON.parse(body.data);
        const models = (parsed.data || parsed.models || []).map(m => m.id || m.name).filter(Boolean);
        if (models.length > 0) {
          const base = `${u.protocol}//${u.host}`;
          return { available: true, baseUrl: base, model: models[0], models };
        }
      }
    } catch {
      // Offline silent fallback
    }
  }
  return { available: false, baseUrl: null, model: null, models: [] };
}

export async function enrichWithLoopbackLlm(report, brainMode = 'deterministic', localEndpoint = '') {
  if (brainMode === 'deterministic') {
    return { modeUsed: 'deterministic', note: null };
  }
  const probe = await probeLoopbackLlm(localEndpoint);
  if (!probe.available) {
    return {
      modeUsed: 'deterministic_fallback',
      note: 'No loopback LLM active on 127.0.0.1:1234 or 127.0.0.1:11434; used deterministic System-1/System-2 persona engine.'
    };
  }
  try {
    const prompt = JSON.stringify({
      persona: report.persona.id,
      profession: report.persona.profession,
      tier: report.persona.tier,
      susScore: report.telemetry?.susScore,
      frustration: report.finalAffectiveState?.frustration,
      deadClicks: report.telemetry?.deadClicks,
      slaBreaches: report.expectationsReport?.slaBreaches?.map(b => b.label) || []
    });
    const payload = JSON.stringify({
      model: probe.model,
      temperature: 0.2,
      max_tokens: 180,
      messages: [
        {
          role: 'system',
          content: 'You are an offline QA persona synthesizer. Give 2 concise bullet points in first person summarizing the top UX friction and top fix.'
        },
        { role: 'user', content: prompt }
      ]
    });
    const u = new URL(`${probe.baseUrl}/v1/chat/completions`);
    const respText = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port,
          path: u.pathname,
          method: 'POST',
          timeout: 6500,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload)
          }
        },
        res => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', c => { data += c; });
          res.on('end', () => resolve(data));
        }
      );
      req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    const parsed = JSON.parse(respText);
    const critique = parsed?.choices?.[0]?.message?.content?.trim() || null;
    return { modeUsed: 'local_llm', model: probe.model, baseUrl: probe.baseUrl, critique };
  } catch {
    return { modeUsed: 'deterministic_fallback', note: 'Loopback LLM timed out; deterministic telemetry preserved.' };
  }
}

// ============================================================================
// 2. ZERO-OVERLAP SVG & HTML REPORT / UI COLLISION AUDITOR (IMPORTED FROM personaloop-report.mjs)
// ============================================================================

export { auditStaticSvgAndHtmlOverlaps, renderPersonaLoopHtmlReport, synthesizeDeveloperBacklog };

export async function auditTargetOverlaps({ target, root = process.cwd(), strictOfflineFonts = false } = {}) {
  const safe = assertOfflineSafeTarget(target, false);
  const resolved = /^https?:\/\//i.test(safe)
    ? null
    : path.isAbsolute(safe)
      ? safe
      : path.resolve(root, safe);

  if (resolved && fsSync.existsSync(resolved)) {
    const content = await fs.readFile(resolved, 'utf8');
    return auditStaticSvgAndHtmlOverlaps(content, resolved, { strictOfflineFonts });
  }
  throw new Error(`File not found for offline overlap audit: ${resolved || safe}`);
}

// ============================================================================
// 3. OFFLINE GODOT 4 ADAPTER (godot:<project_dir>)
// ============================================================================

export function findLocalGodotBinary() {
  const envBin = process.env.GODOT_BIN || process.env.GODOT4_BIN;
  if (envBin && fsSync.existsSync(envBin)) return envBin;
  const candidates = [
    'D:\\Godot\\Godot_v4.7.2-stable_win64_console.exe',
    'D:\\Godot\\Godot_v4.7.2-stable_win64.exe',
    'C:\\Godot\\Godot_v4.7.2-stable_win64.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'godot.exe')
  ];
  for (const c of candidates) {
    if (fsSync.existsSync(c)) return c;
  }
  const whereRes = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['godot'], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (whereRes.status === 0 && whereRes.stdout.trim()) {
    return whereRes.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

export async function runOfflineGodotPersonaCheck({ projectDir, personaId = 'gamer_intermediate', scriptRes = '', allowGpuWindow = false }) {
  const godot = findLocalGodotBinary();
  if (!godot) {
    return { ok: false, error: 'Local Godot binary not found on host.' };
  }
  const releaseSlot = await acquirePersonaLoopSlot({ label: `godot:${personaId}` });
  try {
    const persona = resolvePersonaProfile(personaId);
    const args = scriptRes
      ? (allowGpuWindow
          ? ['--rendering-driver', 'opengl3', '--audio-driver', 'Dummy', '--path', projectDir, '-s', scriptRes, '--', '--phase', 'after']
          : ['--headless', '--audio-driver', 'Dummy', '--path', projectDir, '-s', scriptRes, '--', '--phase', 'after'])
      : ['--headless', '--audio-driver', 'Dummy', '--path', projectDir, '--', '--selfcheck'];
    const t0 = Date.now();
    const proc = spawnSync(godot, args, {
      encoding: 'utf8',
      timeout: 25000,
      killSignal: 'SIGKILL',
      windowsHide: true
    });
    const elapsedMs = Date.now() - t0;
    const stdout = String(proc.stdout || '');
    const stderr = String(proc.stderr || '');
    const selfcheckPass = stdout.includes('SELFCHECK PASS');
    let suitePayload = null;
    for (const ln of stdout.split(/\r?\n/)) {
      const m = ln.match(/^[A-Z0-9_]*SUITE_JSON:(\{.*\})$/);
      if (m) {
        try { suitePayload = JSON.parse(m[1]); } catch {}
      }
    }
    const ok = proc.status === 0 && (selfcheckPass || Boolean(suitePayload));
    return {
      ok,
      surface: 'godot',
      godotBinary: godot,
      projectDir,
      persona: { id: persona.id, name: persona.name, tier: persona.tier, maxInpMs: persona.expectations?.maxInpMs ?? 120 },
      exitCode: proc.status,
      timedOut: proc.error?.code === 'ETIMEDOUT',
      elapsedMs,
      selfcheckPass,
      suitePayload,
      stderrPreview: stderr.slice(0, 600)
    };
  } finally {
    await releaseSlot();
  }
}

// ============================================================================
// 4. ANTIGRAVITY NATIVE SWARM BRIEF GENERATOR (SINGLE-RUNNER SERIALIZED)
// ============================================================================

export function generateAntigravitySwarmBriefs({
  target,
  personas = ['officer_elite', 'gamer_champion', 'artist_blue_chip'],
  goal = 'Audit usability, responsiveness, and visual overlap defects offline.'
} = {}) {
  const safeTarget = String(target || './index.html');
  const capped = (Array.isArray(personas) && personas.length > 0 ? personas : ['officer_elite', 'gamer_champion', 'artist_blue_chip']).slice(0, 4);
  const resolvedList = capped.map(pid => resolvePersonaProfile(pid));
  const sharedBatchArtifact = 'renders/swarm_shared_compare.json';
  const personaCsv = resolvedList.map(p => p.id).join(', ');
  const leadHandle = `${resolvedList[0].profession || 'qa'}-${resolvedList[0].tier || 1}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase();

  const workers = resolvedList.map((p, idx) => {
    const workerName = `${p.profession || 'qa'}-${p.tier || idx + 1}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
    const outReport = `renders/swarm_${p.id}_report.json`;
    const isLeadRunner = idx === 0;
    return {
      swarmCall: {
        action: 'add',
        name: workerName,
        brief: isLeadRunner
          ? [
              `You are the lead offline PersonaLoop telemetry runner + ${p.name} (${p.id}) specialist for ${safeTarget}. Goal: ${goal}`,
              `RESOURCE INVARIANT: Run ONE shared-browser personaloop_compare_agents call with personas=[${resolvedList.map(x => `"${x.id}"`).join(', ')}], maxSteps=4, and save the combined output to ${sharedBatchArtifact} plus your role analysis to ${outReport}.`,
              `Do NOT spawn extra parallel browser instances. If ${safeTarget} is HTML/SVG, also run static personaloop_audit_overlaps.`,
              `Post ${sharedBatchArtifact} ready status plus your ${p.id} SUS, SLA breaches, and top 3 fixes to the swarm board.`
            ].join(' ')
          : [
              `You are the offline PersonaLoop ${p.name} (${p.id}, profession=${p.profession}, tier=${p.tier}) specialist analyst for ${safeTarget}. Goal: ${goal}`,
              `RESOURCE INVARIANT: Do NOT launch a duplicate browser session; wait for @${leadHandle} to write ${sharedBatchArtifact} and inspect your ${p.id} slice (plus run zero-browser static personaloop_audit_overlaps + source root-cause analysis), writing ONLY ${outReport}.`,
              `Post your ${p.id} SUS score, domainSatisfactionScore, SLA breaches, and top 3 code-level fixes to the swarm board.`
            ].join(' ')
      },
      personaId: p.id,
      ownedArtifact: outReport
    };
  });

  workers.push({
    swarmCall: {
      action: 'add',
      name: 'qa-verifier',
      brief: [
        `You are the Swarm QA Verifier for ${safeTarget} (personas: ${personaCsv}).`,
        `Wait for ${workers.map(w => '@' + w.swarmCall.name).join(', ')} to post their PersonaLoop findings.`,
        `Cross-check all reported SLA breaches, verify zero overlapping titles/numbers via personaloop_audit_overlaps, and post a consolidated prioritized remediation checklist.`
      ].join(' ')
    },
    personaId: 'verifier',
    ownedArtifact: 'renders/swarm_consolidated_verdict.md'
  });

  return {
    ok: true,
    executionPolicy: 'serialized_single_browser',
    swarmTitle: `Offline PersonaLoop QA Swarm — ${path.basename(safeTarget)}`,
    workerCount: workers.length,
    workers
  };
}

// ============================================================================
// 5. OFFLINE DOCTOR DIAGNOSTIC
// ============================================================================

export async function runOfflineDoctor() {
  const home = os.homedir();
  const gemHome = process.env.GEMINI_HOME || path.join(home, '.gemini');
  const checks = {
    nodeVersion: process.version,
    platform: process.platform,
    hostname: os.hostname(),
    personaloopEnginePresent: fsSync.existsSync(path.join(__dirname, 'personaloop.mjs')),
    personaCount: Object.keys(PERSONA_PRESETS).length,
    androidAdbPresent: fsSync.existsSync(path.join(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'), 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')),
    godotPresent: Boolean(findLocalGodotBinary()),
    antigravityConfigMcp: fsSync.existsSync(path.join(gemHome, 'config', 'mcp_config.json')),
    antigravityIdeMcp: fsSync.existsSync(path.join(gemHome, 'antigravity-ide', 'mcp_config.json')),
    antigravityPluginInstalled: fsSync.existsSync(path.join(gemHome, 'config', 'plugins', 'personaloop-plugin', 'plugin.json')),
    antigravitySkillsInstalled: [
      'personaloop-testing-agent',
      'personaloop-officer',
      'personaloop-gamer',
      'personaloop-artist'
    ].every(s => fsSync.existsSync(path.join(gemHome, 'config', 'skills', s, 'SKILL.md'))),
    loopbackLlm: await probeLoopbackLlm()
  };
  checks.ok =
    checks.personaloopEnginePresent &&
    checks.personaCount >= 18 &&
    checks.antigravityPluginInstalled &&
    checks.antigravitySkillsInstalled;
  return checks;
}

// ============================================================================
// 6. MCP TOOL DEFINITIONS & STDIO JSON-RPC 2.0 SERVER
// ============================================================================

export const MCP_TOOLS = [
  {
    name: 'personaloop_list_agents',
    description:
      'List all 18 offline PersonaLoop human-behavior testing agents (Officer: beginner..elite, Gamer: newbie..champion, Artist: amateur..blue-chip, plus 6 general human UX archetypes) with their motor speed, Hick/Fitts parameters, expectations, and SLA thresholds.',
    inputSchema: {
      type: 'object',
      properties: {
        profession: {
          type: 'string',
          description: 'Optional filter: "officer", "gamer", "artist", or "general".'
        },
        tier: {
          type: 'string',
          description: 'Optional mastery tier filter (e.g., "beginner", "newbie", "intermediate", "expert", "champion", "elite", "blue-chip").'
        }
      }
    }
  },
  {
    name: 'personaloop_run_agent',
    description:
      'Run an offline PersonaLoop human-behavior testing agent on a local HTML file, loopback web app (http://127.0.0.1:port), Android package (android:<pkg>), or Godot 4 project (godot:<project_dir>). Returns SUS score, UX grade, domain SLA breaches, annotated trajectory PNG, Maestro YAML, and Playwright spec.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Target to test offline: local .html path, http://127.0.0.1:<port>, android:<package>, or godot:<project_dir>.'
        },
        persona: {
          type: 'string',
          description: 'Persona ID (e.g., "officer_beginner", "officer_elite", "gamer_newbie", "gamer_intermediate", "gamer_champion", "artist_amateur", "artist_blue_chip").'
        },
        goal: {
          type: 'string',
          description: 'Task goal the human persona is trying to accomplish.'
        },
        seed: {
          type: 'integer',
          description: 'Deterministic PRNG seed (default: 42).'
        },
        maxSteps: {
          type: 'integer',
          description: 'Maximum human interaction steps (default: 6).'
        },
        brain: {
          type: 'string',
          enum: ['deterministic', 'local_llm', 'auto'],
          description: 'Offline cognition mode: "deterministic" (0ms air-gapped heuristic) or "local_llm"/"auto" (probes 127.0.0.1:1234 Bionic/LM Studio or 127.0.0.1:11434 Ollama with deterministic fallback).'
        },
        godotScript: {
          type: 'string',
          description: 'Optional res://tools/<suite>.gd script when target starts with "godot:".'
        },
        actions: {
          type: 'array',
          description: 'Optional guided workflow step hints ([{ action: "click"|"type"|"select"|"drag_slider"|"drag_canvas"|"hover"|"key"|"upload", label, value }]).',
          items: { type: 'object' }
        },
        runLearnabilityPass: {
          type: 'boolean',
          description: 'Compute Run 1 (Cold) vs Run 2 (Habituated) learnability gain %.'
        },
        exportHtmlReport: {
          type: 'boolean',
          description: 'Compile a self-contained, zero-broken-font, zero-overlap HTML report alongside report.json.'
        },
        allowExternalNetwork: {
          type: 'boolean',
          description: 'Set true only when intentionally testing a non-local internet URL.'
        }
      },
      required: ['target']
    }
  },
  {
    name: 'personaloop_compare_agents',
    description:
      'Benchmark multiple offline human personas or mastery tiers side-by-side on the same target and PRNG seed (e.g. ["gamer_newbie", "gamer_intermediate", "gamer_champion"] or ["officer_beginner", "officer_elite"]).',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Local .html path, loopback URL, or android:<pkg>.'
        },
        personas: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of persona IDs to compare.'
        },
        goal: {
          type: 'string',
          description: 'Shared task goal.'
        },
        seed: {
          type: 'integer',
          description: 'Deterministic seed (default: 42).'
        },
        maxSteps: {
          type: 'integer',
          description: 'Maximum steps per persona (default: 5).'
        },
        runLearnabilityPass: {
          type: 'boolean',
          description: 'Include Run 1 vs Run 2 learnability metrics per persona.'
        },
        exportHtmlReport: {
          type: 'boolean',
          description: 'Compile a self-contained, zero-overlap multi-persona HTML report.'
        }
      },
      required: ['target']
    }
  },
  {
    name: 'personaloop_interview_agent',
    description:
      'Conduct an offline contextual interview with a persona from a completed session report.json, grounded strictly in its episodic memory stream, frustration spikes, and SLA breaches.',
    inputSchema: {
      type: 'object',
      properties: {
        reportPath: {
          type: 'string',
          description: 'Path to the session report.json produced by personaloop_run_agent.'
        },
        question: {
          type: 'string',
          description: 'Question to ask the human tester persona.'
        }
      },
      required: ['reportPath']
    }
  },
  {
    name: 'personaloop_audit_overlaps',
    description:
      'Offline Zero-Overlap Typography, Font & Chart Auditor. Checks HTML/SVG deliverables for text-on-text collisions, text-on-bar/circle overlaps, <g transform> & <tspan> bounds, viewBox edge clipping, broken font encodings, and <12px font violations.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Path to local .html or .svg file to audit.'
        },
        strictOfflineFonts: {
          type: 'boolean',
          description: 'Flag external CDN Google Fonts that fail or reflow metrics offline.'
        }
      },
      required: ['target']
    }
  },
  {
    name: 'personaloop_render_report',
    description:
      'Compile a 100% self-contained, zero-broken-font, zero-overlap PersonaLoop v4.0 HTML QA report (with auto-solved SVG charts, embedded de-collided trace PNGs, epistemic persona profiles, and P0-P3 Developer Action Matrix) from a report.json or compare JSON file.',
    inputSchema: {
      type: 'object',
      properties: {
        reportPath: {
          type: 'string',
          description: 'Path to report.json or compare_result.json.'
        },
        outPath: {
          type: 'string',
          description: 'Output .html path (defaults to renders/personaloop_v4_report.html).'
        },
        title: {
          type: 'string',
          description: 'Optional report headline.'
        }
      },
      required: ['reportPath']
    }
  },
  {
    name: 'personaloop_swarm_brief',
    description:
      'Generate ready-to-run Antigravity Native Swarm worker briefs (with non-colliding output file ownership plus a qa-verifier worker) for parallel multi-persona offline testing.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Target app path or loopback URL.'
        },
        personas: {
          type: 'array',
          items: { type: 'string' },
          description: 'Personas to spawn as parallel swarm workers.'
        },
        goal: {
          type: 'string',
          description: 'Testing objective.'
        }
      },
      required: ['target']
    }
  }
];

export async function dispatchMcpToolCall(name, args = {}) {
  if (name === 'personaloop_list_agents') {
    const prof = String(args.profession || '').toLowerCase().trim();
    const tier = String(args.tier || '').toLowerCase().trim();
    const personas = Object.values(PERSONA_PRESETS).filter(p => {
      if (prof && String(p.profession || 'general').toLowerCase() !== prof) return false;
      if (tier && String(p.tier || '').toLowerCase() !== tier) return false;
      return true;
    });
    return {
      ok: true,
      offlineReady: true,
      professionTiers: PROFESSION_TIERS,
      count: personas.length,
      personas
    };
  }

  if (name === 'personaloop_run_agent') {
    const rawTarget = assertOfflineSafeTarget(args.target, Boolean(args.allowExternalNetwork));
    if (/^godot:/i.test(rawTarget)) {
      const projectDir = rawTarget.replace(/^godot:/i, '').trim();
      return await runOfflineGodotPersonaCheck({
        projectDir,
        personaId: args.persona || 'gamer_intermediate',
        scriptRes: args.godotScript || '',
        allowGpuWindow: Boolean(args.allowGpuWindow)
      });
    }
    const report = await runPersonaLoop({
      root: process.cwd(),
      target: rawTarget,
      persona: args.persona || 'gamer_intermediate',
      goal: args.goal || '',
      seed: Number.isFinite(Number(args.seed)) ? Number(args.seed) : 42,
      maxSteps: Math.min(12, Math.max(1, Number.isFinite(Number(args.maxSteps)) ? Number(args.maxSteps) : 5)),
      maxSessionMs: Number.isFinite(Number(args.maxSessionMs)) ? Number(args.maxSessionMs) : 30000,
      maxAssetMb: Number.isFinite(Number(args.maxAssetMb)) ? Number(args.maxAssetMb) : null,
      actions: Array.isArray(args.actions) ? args.actions : null,
      runLearnabilityPass: Boolean(args.runLearnabilityPass),
      exportHtmlReport: Boolean(args.exportHtmlReport),
      timeScale: 0.05
    });
    const brainInfo = await enrichWithLoopbackLlm(report, args.brain || 'deterministic');
    report.offlineBrain = brainInfo;
    return report;
  }

  if (name === 'personaloop_compare_agents') {
    const rawTarget = assertOfflineSafeTarget(args.target, Boolean(args.allowExternalNetwork));
    return await comparePersonas({
      root: process.cwd(),
      target: rawTarget,
      personas: Array.isArray(args.personas) && args.personas.length > 0
        ? args.personas.slice(0, 4)
        : ['officer_beginner', 'officer_elite'],
      goal: args.goal || '',
      seed: Number.isFinite(Number(args.seed)) ? Number(args.seed) : 42,
      maxSteps: Math.min(10, Math.max(1, Number.isFinite(Number(args.maxSteps)) ? Number(args.maxSteps) : 4)),
      maxSessionMs: Number.isFinite(Number(args.maxSessionMs)) ? Number(args.maxSessionMs) : 25000,
      maxAssetMb: Number.isFinite(Number(args.maxAssetMb)) ? Number(args.maxAssetMb) : null,
      runLearnabilityPass: Boolean(args.runLearnabilityPass),
      exportHtmlReport: args.exportHtmlReport !== undefined ? Boolean(args.exportHtmlReport) : true,
      timeScale: 0.05
    });
  }

  if (name === 'personaloop_interview_agent') {
    const reportFile = path.resolve(String(args.reportPath || ''));
    const report = JSON.parse(await fs.readFile(reportFile, 'utf8'));
    return {
      ok: true,
      ...interviewPersona(
        report,
        args.question || 'What felt confusing, unresponsive, or visually cluttered during your session?'
      )
    };
  }

  if (name === 'personaloop_audit_overlaps') {
    return await auditTargetOverlaps({ target: args.target, root: process.cwd(), strictOfflineFonts: Boolean(args.strictOfflineFonts) });
  }

  if (name === 'personaloop_render_report') {
    const srcFile = path.resolve(process.cwd(), String(args.reportPath || ''));
    const parsedData = JSON.parse(await fs.readFile(srcFile, 'utf8'));
    const outFile = args.outPath
      ? path.resolve(process.cwd(), String(args.outPath))
      : path.resolve(process.cwd(), 'renders', 'personaloop_v4_report.html');
    return await renderPersonaLoopHtmlReport({
      data: parsedData,
      title: args.title || '',
      outPath: outFile,
      root: process.cwd()
    });
  }

  if (name === 'personaloop_swarm_brief') {
    return generateAntigravitySwarmBriefs({
      target: args.target,
      personas: args.personas,
      goal: args.goal
    });
  }

  throw new Error(`Unknown PersonaLoop MCP tool: ${name}`);
}

export async function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  // Notifications have no id and expect no response
  if (id === undefined || id === null) {
    return null;
  }

  try {
    if (method === 'initialize') {
      const clientProto = params?.protocolVersion || '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'personaloop', version: SERVER_VERSION },
          instructions: ANTIGRAVITY_INSTRUCTIONS
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const out = await dispatchMcpToolCall(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: out?.ok === false
        }
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2) }],
        isError: true
      }
    };
  }
}

export function startStdioMcpServer() {
  // Redirect console.log to stderr so stray logs never corrupt JSON-RPC stdout
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  console.log = (...a) => process.stderr.write(a.join(' ') + '\n');

  let framing = null; // 'content-length' | 'newline'
  let buf = Buffer.alloc(0);

  const sendResponse = obj => {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (framing === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      origStdoutWrite(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      origStdoutWrite(`${json}\n`);
    }
  };

  const pump = async () => {
    while (buf.length > 0) {
      // Trim leading CR/LF whitespace when in newline mode or before detecting framing
      if (framing !== 'content-length') {
        let trimIdx = 0;
        while (trimIdx < buf.length && (buf[trimIdx] === 13 || buf[trimIdx] === 10 || buf[trimIdx] === 32 || buf[trimIdx] === 9)) {
          trimIdx++;
        }
        if (trimIdx > 0) buf = buf.subarray(trimIdx);
        if (buf.length === 0) break;
      }

      if (!framing) {
        const head = buf.subarray(0, Math.min(buf.length, 32)).toString('ascii');
        framing = /^content-length:/i.test(head) ? 'content-length' : 'newline';
      }

      if (framing === 'content-length') {
        const sepIdx = buf.indexOf('\r\n\r\n');
        if (sepIdx < 0) break;
        const headerStr = buf.subarray(0, sepIdx).toString('ascii');
        const m = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buf = buf.subarray(sepIdx + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = sepIdx + 4;
        if (buf.length < bodyStart + len) break;
        const jsonStr = buf.subarray(bodyStart, bodyStart + len).toString('utf8');
        buf = buf.subarray(bodyStart + len);
        let parsed = null;
        try { parsed = JSON.parse(jsonStr); } catch {}
        if (parsed) {
          const resp = await handleJsonRpcMessage(parsed);
          sendResponse(resp);
        }
      } else {
        const nlIdx = buf.indexOf(10); // '\n'
        if (nlIdx < 0) break;
        const line = buf.subarray(0, nlIdx).toString('utf8').trim();
        buf = buf.subarray(nlIdx + 1);
        if (!line) continue;
        let parsed = null;
        try { parsed = JSON.parse(line); } catch {}
        if (parsed) {
          const resp = await handleJsonRpcMessage(parsed);
          sendResponse(resp);
        }
      }
    }
  };

  let chain = Promise.resolve();
  let shuttingDown = false;
  const parentPid = process.ppid;
  const shutdownServer = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    chain.finally(() => process.exit(0));
    const t = setTimeout(() => process.exit(0), 1500);
    t.unref?.();
  };

  process.stdin.on('data', chunk => {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    chain = chain.then(pump).catch(err => {
      process.stderr.write(`personaloop-mcp error: ${err?.message || err}\n`);
    });
  });
  process.stdin.on('end', shutdownServer);
  process.stdin.on('close', shutdownServer);
  process.once('SIGINT', shutdownServer);
  process.once('SIGTERM', shutdownServer);

  if (parentPid && parentPid > 1) {
    const ppidTimer = setInterval(() => {
      if (!isProcessAlive(parentPid)) shutdownServer();
    }, 15000);
    ppidTimer.unref?.();
  }
}

// ============================================================================
// 7. OFFLINE CLI DISPATCHER
// ============================================================================

function parseCliArgs(argv) {
  const out = { _: [] };
  const bools = new Set(['help', 'h', 'allow-external']);
  for (let i = 0; i < argv.length; i++) {
    const tok = String(argv[i] ?? '');
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) out[tok.slice(2, eq)] = tok.slice(eq + 1);
      else {
        const k = tok.slice(2);
        if (bools.has(k)) out[k] = true;
        else if (i + 1 < argv.length) out[k] = argv[++i];
        else out[k] = true;
      }
    } else {
      out._.push(tok);
    }
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(__filename).toLowerCase();
if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const sub = String(args._[0] || (process.stdin.isTTY ? 'help' : 'mcp')).toLowerCase();

  if (sub === 'mcp' || args.mcp) {
    startStdioMcpServer();
  } else {
    (async () => {
      if (sub === 'doctor') {
        const doc = await runOfflineDoctor();
        console.log(JSON.stringify(doc, null, 2));
        process.exit(doc.ok ? 0 : 1);
      }
      if (sub === 'agents' || sub === 'personas') {
        const out = await dispatchMcpToolCall('personaloop_list_agents', {
          profession: args.profession || args._[1] || '',
          tier: args.tier || ''
        });
        console.log(JSON.stringify(out, null, 2));
        return;
      }
      if (sub === 'run') {
        const out = await dispatchMcpToolCall('personaloop_run_agent', {
          target: args.target || args._[1],
          persona: args.persona || 'gamer_intermediate',
          goal: args.goal || '',
          seed: args.seed ? Number(args.seed) : 42,
          maxSteps: args.steps ? Number(args.steps) : 6,
          brain: args.brain || 'deterministic',
          godotScript: args['godot-script'] || '',
          allowExternalNetwork: Boolean(args['allow-external'])
        });
        console.log(JSON.stringify(out, null, 2));
        process.exit(out.ok === false ? 1 : 0);
      }
      if (sub === 'compare') {
        const personas = args.personas ? String(args.personas).split(',').map(s => s.trim()).filter(Boolean) : undefined;
        const out = await dispatchMcpToolCall('personaloop_compare_agents', {
          target: args.target || args._[1],
          personas,
          goal: args.goal || '',
          seed: args.seed ? Number(args.seed) : 42,
          maxSteps: args.steps ? Number(args.steps) : 5
        });
        console.log(JSON.stringify(out, null, 2));
        return;
      }
      if (sub === 'interview') {
        const out = await dispatchMcpToolCall('personaloop_interview_agent', {
          reportPath: args.report || args._[1],
          question: args.question || args.q || args._[2]
        });
        console.log(JSON.stringify(out, null, 2));
        return;
      }
      if (sub === 'audit-overlaps') {
        const out = await dispatchMcpToolCall('personaloop_audit_overlaps', {
          target: args.target || args._[1],
          strictOfflineFonts: Boolean(args['strict-fonts'])
        });
        console.log(JSON.stringify(out, null, 2));
        process.exit(out.ok ? 0 : 1);
      }
      if (sub === 'report') {
        const out = await dispatchMcpToolCall('personaloop_render_report', {
          reportPath: args.report || args.input || args._[1],
          outPath: args.out || args._[2] || '',
          title: args.title || ''
        });
        console.log(JSON.stringify(out, null, 2));
        process.exit(out.ok ? 0 : 1);
      }
      if (sub === 'swarm-brief') {
        const personas = args.personas ? String(args.personas).split(',').map(s => s.trim()).filter(Boolean) : undefined;
        const out = await dispatchMcpToolCall('personaloop_swarm_brief', {
          target: args.target || args._[1],
          personas,
          goal: args.goal
        });
        console.log(JSON.stringify(out, null, 2));
        return;
      }
      console.log(
        [
          'PersonaLoop Offline Testing Agent CLI & Antigravity MCP Server (v2.2.0)',
          'Usage:',
          '  personaloop mcp                                            Start Stdio MCP server for Antigravity',
          '  personaloop doctor                                         Verify offline readiness & Antigravity registration',
          '  personaloop agents [--profession officer|gamer|artist]     List 18 offline human testing personas',
          '  personaloop run --target <path|url|android:pkg|godot:dir> [--persona gamer_champion] [--brain deterministic|local_llm]',
          '  personaloop compare --target <path|url> --personas gamer_newbie,gamer_intermediate,gamer_champion',
          '  personaloop interview --report <report.json> --question "..."',
          '  personaloop audit-overlaps --target <report.html|chart.svg>',
          '  personaloop swarm-brief --target <path|url> --personas officer_elite,gamer_champion,artist_blue_chip'
        ].join('\n')
      );
    })().catch(err => {
      console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
      process.exit(1);
    });
  }
}
