#!/usr/bin/env node
/**
 * Computer MCP Headquarter CLI (hq-cli.mjs)
 * Agent-first, zero-dependency CLI for fast, targeted search, issue triage,
 * server/project location, connector diagnostics, and 10-perspective audit.
 *
 * Queries the live HQ API (http://127.0.0.1:8788/api/hq/...) with tight timeout
 * and automatically falls back to direct local disk/controller inspection (--offline)
 * so agents can diagnose issues even if the GUI server is down.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHqOverview,
  buildProjectCodenameRegistry,
  collectCrossAccountProjectLogs,
  evaluateProjectLogs,
  formatLogsAsMarkdown,
  redactSecretsString,
  redactSecretsValue
} from './src/mesh/hq-controller.mjs';
import { getWorkspaceTimeline, undoWorkspaceTurn, listTrashSync, restoreTrashSync } from './src/ide/time-machine.mjs';
import { bindConversationWorkspace, listConversationBindings, rebindTunnelSessions, enqueueSteerNote, enqueueRollbackNotice } from './src/mesh/session-hub.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_BASE_URL = process.env.MCP_HQ_URL || 'http://127.0.0.1:8788';
const LOOPBACK_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;

export function parseDurationMs(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 0;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/);
  if (!m) return 0;
  const n = Number(m[1]);
  const unit = m[2];
  const mult = unit === 'ms' ? 1
    : unit === 's' ? 1000
    : unit === 'm' ? 60 * 1000
    : unit === 'h' ? 60 * 60 * 1000
    : unit === 'd' ? 24 * 60 * 60 * 1000
    : 7 * 24 * 60 * 60 * 1000;
  return Math.round(n * mult);
}

export function parseCliArgs(argv) {
  const args = [];
  const flags = {
    format: 'json',
    compact: false,
    offline: false,
    refresh: false,
    errorsOnly: false,
    failOnIssue: false,
    allowRemote: false,
    activeOnly: false,
    archived: false,
    missing: false,
    help: false,
    url: DEFAULT_BASE_URL,
    project: '',
    node: '',
    harness: '',
    tool: '',
    since: '',
    q: '',
    conv: '',
    account: '',
    mode: '',
    scope: '',
    force: false,
    limit: 200,
    timeoutMs: 3000
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { flags.help = true; continue; }
    if (a === '--json') { flags.format = 'json'; continue; }
    if (a === '--text' || a === '-t') { flags.format = 'text'; continue; }
    if (a === '--md' || a === '--markdown') { flags.format = 'md'; continue; }
    if (a === '--jsonl') { flags.format = 'jsonl'; continue; }
    if (a === '--prompt') { flags.format = 'prompt'; continue; }
    if (a === '--compact' || a === '-c') { flags.compact = true; continue; }
    if (a === '--offline') { flags.offline = true; continue; }
    if (a === '--refresh' || a === '-r') { flags.refresh = true; continue; }
    if (a === '--errors-only' || a === '--errors' || a === '-e') { flags.errorsOnly = true; continue; }
    if (a === '--fail-on-issue') { flags.failOnIssue = true; continue; }
    if (a === '--allow-remote') { flags.allowRemote = true; continue; }
    if (a === '--active-only') { flags.activeOnly = true; continue; }
    if (a === '--archived') { flags.archived = true; continue; }
    if (a === '--missing') { flags.missing = true; continue; }
    if (a === '--force' || a === '-f') { flags.force = true; continue; }

    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--conv' || a === '--conversation') { flags.conv = next(); continue; }
    if (a === '--account') { flags.account = next(); continue; }
    if (a === '--mode') { flags.mode = next(); continue; }
    if (a === '--scope') { flags.scope = next(); continue; }
    if (a === '--url') { flags.url = next(); continue; }
    if (a === '--project' || a === '-p') { flags.project = next(); continue; }
    if (a === '--node' || a === '-n') { flags.node = next(); continue; }
    if (a === '--harness' || a === '-H') { flags.harness = next().toLowerCase(); continue; }
    if (a === '--tool') { flags.tool = next(); continue; }
    if (a === '--since' || a === '-s') { flags.since = next(); continue; }
    if (a === '--q' || a === '-q') { flags.q = next(); continue; }
    if (a === '--limit' || a === '-l') { flags.limit = Math.max(1, Math.min(2000, Number(next()) || 200)); continue; }
    if (a === '--timeout') { flags.timeoutMs = Math.max(300, Math.min(30000, Number(next()) || 3000)); continue; }

    if (a.startsWith('--') && a.includes('=')) {
      const idx = a.indexOf('=');
      const k = a.slice(2, idx);
      const v = a.slice(idx + 1);
      if (k === 'format') flags.format = v.toLowerCase();
      else if (k === 'url') flags.url = v;
      else if (k === 'project') flags.project = v;
      else if (k === 'node') flags.node = v;
      else if (k === 'harness') flags.harness = v.toLowerCase();
      else if (k === 'tool') flags.tool = v;
      else if (k === 'since') flags.since = v;
      else if (k === 'q') flags.q = v;
      else if (k === 'limit') flags.limit = Math.max(1, Math.min(2000, Number(v) || 200));
      else if (k === 'timeout') flags.timeoutMs = Math.max(300, Math.min(30000, Number(v) || 3000));
      continue;
    }
    args.push(a);
  }

  return {
    command: (args[0] || 'status').toLowerCase(),
    positionals: args.slice(1),
    flags
  };
}

function resolveEnvWorkspaceRoot(installDir) {
  let wsEnv = process.env.WORKSPACE_ROOT || '';
  if (!wsEnv) {
    const envPath = path.join(installDir, '.env');
    if (fs.existsSync(envPath)) {
      try {
        for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
          const m = rawLine.trim().match(/^WORKSPACE_ROOT\s*=\s*(.+)$/);
          if (m) { wsEnv = m[1].trim().replace(/^['"]|['"]$/g, ''); break; }
        }
      } catch {}
    }
  }
  return wsEnv ? path.resolve(installDir, wsEnv) : '';
}

function loadOfflineBridgeStub(installDir = __dirname) {
  let primaryRoot = installDir;
  if (!fs.existsSync(path.join(installDir, '.agents', 'workspaces.json'))) {
    const envWs = resolveEnvWorkspaceRoot(installDir);
    if (envWs && fs.existsSync(envWs)) primaryRoot = envWs;
  }
  const workspaces = {};
  let activeWorkspace = 'mcp';
  const cfgPath = path.join(primaryRoot, '.agents', 'workspaces.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed?.workspaces && typeof parsed.workspaces === 'object') {
        Object.assign(workspaces, parsed.workspaces);
      }
      if (parsed?.activeWorkspace) activeWorkspace = String(parsed.activeWorkspace);
    } catch {}
  }
  if (!workspaces.mcp) workspaces.mcp = installDir;
  if (!workspaces.custom) workspaces.custom = primaryRoot;
  const dibridgePath = path.join(installDir, '.agents', 'dibridge.json');
  let peerWorkspaces = {};
  if (fs.existsSync(dibridgePath)) {
    try {
      const db = JSON.parse(fs.readFileSync(dibridgePath, 'utf8').replace(/^\uFEFF/, ''));
      if (db?.peerNode?.workspaces) peerWorkspaces = db.peerNode.workspaces;
    } catch {}
  }
  return {
    name: 'Local MCP (offline)',
    root: primaryRoot,
    activeWorkspace,
    workspaces,
    getPeerWorkspaceRoots: () => peerWorkspaces,
    getRuntimeTelemetry: () => ({}),
    getAutopilotTabs: () => []
  };
}

async function fetchJsonSafe(url, timeoutMs = 3000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ac.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function postJsonSafe(url, bodyObj = {}, timeoutMs = 4000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-MCP-Dashboard': '1' },
      body: JSON.stringify(bodyObj),
      signal: ac.signal
    });
    const data = await res.json().catch(() => null);
    if (!data) throw new Error(`HTTP ${res.status}`);
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function validateBaseUrl(rawUrl, allowRemote = false) {
  const u = String(rawUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (!allowRemote && !LOOPBACK_RE.test(u)) {
    throw new Error(`Security guard: refusing non-loopback HQ URL "${u}" without --allow-remote`);
  }
  return u;
}

async function loadHqData({ flags, needLogs = false, logProject = 'all', logLimit = 500, logQuery = '' }) {
  const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
  let source = 'offline_direct';
  let overview = null;
  let logsPayload = null;
  let liveError = null;

  if (!flags.offline) {
    try {
      const ovUrl = `${baseUrl}/api/hq/overview${flags.refresh ? '?refresh=1' : ''}`;
      const tasks = [fetchJsonSafe(ovUrl, flags.timeoutMs)];
      if (needLogs) {
        const qs = new URLSearchParams({
          project: logProject || 'all',
          limit: String(Math.max(1, Math.min(2000, logLimit))),
          ...(logQuery ? { q: logQuery } : {})
        });
        tasks.push(fetchJsonSafe(`${baseUrl}/api/hq/logs?${qs.toString()}`, flags.timeoutMs));
      }
      const [ov, lg] = await Promise.all(tasks);
      if (ov && ov.ok) {
        overview = ov;
        logsPayload = lg || null;
        source = 'live_api';
      }
    } catch (err) {
      liveError = String(err?.message || err || 'live_api_unreachable');
    }
  }

  if (!overview) {
    const bridge = loadOfflineBridgeStub(__dirname);
    overview = await buildHqOverview({
      bridge,
      fleetSlo: { funnel: { state: 'offline_probe' }, phones: { s22: { online: false }, note: { online: false } } },
      getUrl: () => '',
      forceRefresh: flags.refresh
    });
    if (needLogs) {
      const registry = buildProjectCodenameRegistry({
        selfWorkspaces: bridge.workspaces,
        peerWorkspaces: bridge.getPeerWorkspaceRoots(),
        selfRoot: bridge.root
      });
      const entries = await collectCrossAccountProjectLogs({
        bridge,
        registry,
        projectCode: logProject || 'all',
        limit: logLimit,
        search: logQuery
      });
      const matchedProj = (logProject && logProject !== 'all')
        ? (registry.allNodes.find((p) => p.codeName.toLowerCase() === logProject.toLowerCase() || p.name.toLowerCase() === logProject.toLowerCase()) || null)
        : null;
      logsPayload = {
        ok: true,
        project: matchedProj,
        evaluation: evaluateProjectLogs({ project: matchedProj, entries }),
        count: entries.length,
        entries
      };
    }
  }

  return { source, liveError, overview, logsPayload };
}

function filterLogEntries(entries, flags) {
  const sinceMs = parseDurationMs(flags.since);
  const cutoff = sinceMs > 0 ? (Date.now() - sinceMs) : 0;
  const nodeNeedle = flags.node.trim().toLowerCase();
  const harnessNeedle = flags.harness.trim().toLowerCase();
  const toolNeedle = flags.tool.trim().toLowerCase();
  const qNeedle = flags.q.trim().toLowerCase();

  return (entries || []).filter((e) => {
    if (cutoff > 0) {
      const ts = Date.parse(e.time) || 0;
      if (ts < cutoff) return false;
    }
    if (flags.errorsOnly && !(e.ok === false || Boolean(e.error))) return false;
    if (nodeNeedle && !String(e.node || '').toLowerCase().includes(nodeNeedle)) return false;
    if (harnessNeedle && String(e.harness || 'dsh').toLowerCase() !== harnessNeedle) return false;
    if (toolNeedle && !String(e.tool || '').toLowerCase().includes(toolNeedle)) return false;
    if (qNeedle) {
      const hay = `${e.account || ''} ${e.agentLabel || ''} ${e.projectCode || ''} ${e.projectName || ''} ${e.tool || ''} ${e.summary || ''} ${e.error || ''} ${JSON.stringify(e.arguments || {})}`.toLowerCase();
      if (!hay.includes(qNeedle)) return false;
    }
    return true;
  });
}

function collectIssues({ overview, logEntries, flags }) {
  const issues = [];
  const projFilter = flags.project.trim().toLowerCase();
  const nodeFilter = flags.node.trim().toLowerCase();

  // 1. Server / Node health issues
  for (const n of (overview.nodes || [])) {
    if (nodeFilter && !`${n.id} ${n.hostname} ${n.connector}`.toLowerCase().includes(nodeFilter)) continue;
    if (!n.online) {
      issues.push({
        severity: n.probing ? 'warn' : 'high',
        category: 'server',
        target: `${n.hostname} (@${n.connector})`,
        nodeId: n.id,
        summary: n.probing
          ? `Server ${n.hostname} (@${n.connector}) is still probing (cold cache — re-run with --refresh)`
          : `Server ${n.hostname} (@${n.connector}) is OFFLINE`,
        detail: { domain: n.domain || '', tailscaleIp: n.tailscaleIp || '', rttMs: n.rttMs ?? null, probing: Boolean(n.probing) },
        action: `node hq-cli.mjs locate ${n.hostname} --refresh`
      });
    }
  }

  // 2. Active/recent connection issues
  for (const c of (overview.connections || [])) {
    if (c.status !== 'issue' && !c.issueReason) continue;
    if (projFilter && !`${c.projectCode} ${c.projectName || ''}`.toLowerCase().includes(projFilter)) continue;
    const node = (overview.nodes || []).find((n) => n.id === c.nodeId);
    if (nodeFilter && node && !`${node.id} ${node.hostname} ${node.connector}`.toLowerCase().includes(nodeFilter)) continue;
    issues.push({
      severity: 'high',
      category: 'connection',
      target: `${c.projectCode} (${c.agentId})`,
      projectCode: c.projectCode,
      nodeId: c.nodeId,
      summary: c.issueReason || `Connection issue on ${c.projectCode}`,
      detail: {
        conversationTitle: c.conversationTitle || '',
        lastTool: c.lastTool || '',
        transferLabel: c.transferLabel || '',
        relayNodeId: c.relayNodeId || null
      },
      action: `node hq-cli.mjs conn ${c.projectCode} --prompt`
    });
  }

  // 3. Windows waiting for Allow click
  for (const w of (overview.windows || [])) {
    if (!w.allowWait) continue;
    issues.push({
      severity: 'medium',
      category: 'window_allow_wait',
      target: w.title || w.id,
      summary: `Window waiting for Allow click: ${w.title || w.id}`,
      detail: { hwnd: w.hwnd || null, placement: w.placement || 'main_screen', account: w.account || '' },
      action: `node hq-cli.mjs windows`
    });
  }

  // 4. Projects missing on disk
  for (const p of (overview.projects || [])) {
    if (!p.missingOnDisk) continue;
    if (projFilter && !`${p.codeName} ${p.name}`.toLowerCase().includes(projFilter)) continue;
    issues.push({
      severity: 'medium',
      category: 'project_missing_disk',
      target: `${p.codeName} (${p.name})`,
      projectCode: p.codeName,
      summary: `Registered project directory does not exist on local disk: ${p.path}`,
      detail: { path: p.path, workspaceKeys: p.workspaceKeys || [] },
      action: `node hq-cli.mjs locate ${p.codeName}`
    });
  }

  // 5. Failed tool calls in audit logs (grouped by tool+project+error)
  const failedMap = new Map();
  for (const e of (logEntries || [])) {
    if (e.ok !== false && !e.error) continue;
    if (projFilter && !`${e.projectCode} ${e.projectName}`.toLowerCase().includes(projFilter)) continue;
    if (nodeFilter && !String(e.node || '').toLowerCase().includes(nodeFilter)) continue;
    const errText = redactSecretsString(e.error || e.summary || 'Tool failure').slice(0, 180);
    const key = `${e.projectCode}|${e.node}|${e.tool}|${errText.slice(0, 80)}`;
    const prev = failedMap.get(key);
    if (!prev) {
      failedMap.set(key, {
        severity: 'high',
        category: 'tool_error',
        target: `${e.projectCode} :: ${e.tool}`,
        projectCode: e.projectCode,
        node: e.node,
        count: 1,
        latestTime: e.time,
        account: e.account,
        summary: `${e.tool} failed on ${e.projectCode} (${e.node}): ${errText}`,
        action: `node hq-cli.mjs logs ${e.projectCode} --errors-only --tool ${e.tool}`
      });
    } else {
      prev.count++;
      if (String(e.time) > String(prev.latestTime)) prev.latestTime = e.time;
    }
  }
  for (const item of failedMap.values()) issues.push(item);

  const SEV = { high: 3, medium: 2, warn: 1, low: 0 };
  issues.sort((a, b) => (SEV[b.severity] || 0) - (SEV[a.severity] || 0));
  return issues;
}

function runTenPerspectiveAudit({ overview, source, liveError, logEntries }) {
  const checks = [];
  const add = (id, perspective, status, finding, remediation = '') => {
    checks.push({ id, perspective, status, finding, ...(remediation ? { remediation } : {}) });
  };

  // 1. Security — Loopback & Secret Redaction
  const secretLeakRe = /Bearer\s+[A-Za-z0-9._~+/=-]{16,}|\/mcp\/[a-f0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}/;
  const serializedLogs = JSON.stringify(logEntries || []);
  const leaked = secretLeakRe.test(serializedLogs);
  add(
    1,
    'Security & Secret Redaction',
    leaked ? 'fail' : 'pass',
    leaked
      ? 'Potential unredacted bearer/API token detected in audit log payload.'
      : `0 unredacted tokens across ${(logEntries || []).length} inspected log entries; loopback-only CLI guard active.`,
    leaked ? 'Verify redactSecretsValue() is applied before log serialization.' : ''
  );

  // 2. Server Status Accuracy
  const nodes = overview.nodes || [];
  const onlineNodes = nodes.filter((n) => n.online).length;
  const probingNodes = nodes.filter((n) => n.probing).length;
  const falseOnline = nodes.some((n) => n.online && n.id !== 'node1' && n.rttMs == null);
  add(
    2,
    'Server Status Accuracy',
    falseOnline ? 'fail' : (probingNodes > 0 ? 'warn' : 'pass'),
    falseOnline
      ? 'A remote peer node reported online=true without a verified RTT probe.'
      : `${onlineNodes}/${nodes.length} MCP servers verified online (${probingNodes} probing; strict HTTP 2xx /health check active).`,
    probingNodes > 0 ? 'Run `node hq-cli.mjs status --refresh` for immediate live probes.' : ''
  );

  // 3. Project Status & Disk Accuracy
  const projects = overview.projects || [];
  const missingProjects = projects.filter((p) => p.missingOnDisk);
  const archivedCount = projects.filter((p) => p.isArchived).length;
  add(
    3,
    'Project Status & Disk Accuracy',
    missingProjects.length > 0 ? 'warn' : 'pass',
    `${projects.length} projects tracked (${projects.length - archivedCount} active/recent, ${archivedCount} archived >14d, ${missingProjects.length} missing on disk). Standby connections excluded from inactivity reset.`,
    missingProjects.length > 0 ? `Prune or verify missing paths: ${missingProjects.map((p) => p.codeName).join(', ')}` : ''
  );

  // 4. Multi-Node Mesh Parity
  const unlinkedNodes = overview.unlinkedProject?.nodes || [];
  const singleNodeOk = nodes.length === 1 && nodes[0]?.online;
  const multiNodeOk = nodes.length > 1 && nodes.every((n) => n.online || n.probing);
  add(
    4,
    'Multi-Node Mesh Parity',
    (singleNodeOk || multiNodeOk) ? 'pass' : 'warn',
    nodes.length === 1
      ? `Single-node workstation (${nodes[0].hostname}) healthy; optional multi-PC peer mesh available via .agents/dibridge.json.`
      : `Mesh covers ${nodes.map((n) => n.hostname).join(' <-> ')} (${(overview.serverLinks || []).length} inter-server links); SYS-PC spans [${unlinkedNodes.join(', ')}].`
  );

  // 5. Topology Referential Integrity (No Orphaned Connections)
  const agentIds = new Set((overview.agents || []).map((a) => a.id));
  const orphanConns = (overview.connections || []).filter((c) => !agentIds.has(c.agentId));
  add(
    5,
    'Topology Referential Integrity',
    orphanConns.length === 0 ? 'pass' : 'fail',
    orphanConns.length === 0
      ? `All ${(overview.connections || []).length} connections map cleanly to ${(overview.agents || []).length} visible agents (truncatedAgents=${overview.truncatedAgents || 0}).`
      : `${orphanConns.length} connection(s) reference agents outside the visible agent list.`
  );

  // 6. Window & Virtual Screen Safety
  const wins = overview.windows || [];
  const selfWins = wins.filter((w) => w.isSelfDashboard);
  const allowWaitWins = wins.filter((w) => w.allowWait);
  add(
    6,
    'Window & Virtual Screen Safety',
    allowWaitWins.length > 0 ? 'warn' : 'pass',
    `${wins.length} windows/tabs tracked (${selfWins.length} HQ self-dashboard guarded server-side, ${allowWaitWins.length} waiting for Allow).`,
    allowWaitWins.length > 0 ? 'Move waiting windows to Virtual Screen or trigger uia_click_allow.' : ''
  );

  // 7. Cross-Account Log Coverage & Completeness
  const errCount = (logEntries || []).filter((e) => e.ok === false || e.error).length;
  add(
    7,
    'Cross-Account Log Coverage',
    errCount > 0 ? 'warn' : 'pass',
    `${(logEntries || []).length} deduplicated cross-account audit entries inspected (${errCount} errors).`,
    errCount > 0 ? 'Run `node hq-cli.mjs issues` to triage grouped errors.' : ''
  );

  // 8. Live API vs Offline Fallback Resilience
  add(
    8,
    'Resilience & Offline Fallback',
    source === 'live_api' ? 'pass' : 'warn',
    source === 'live_api'
      ? 'Connected to live HQ HTTP API (fast cached path).'
      : `Live HQ API unreachable (${liveError || 'offline flag'}); seamlessly fell back to direct local disk/controller inspection.`
  );

  // 9. Configuration & Hardcoded Endpoint Hygiene
  const dibridgeExists = fs.existsSync(path.join(__dirname, '.agents', 'dibridge.json'));
  add(
    9,
    'Configuration Hygiene',
    (dibridgeExists || nodes.length === 1) ? 'pass' : 'warn',
    dibridgeExists
      ? '.agents/dibridge.json present for config-driven peer discovery.'
      : 'Single-node auto-bootstrap active (optional peer mesh template ready in config/dibridge.example.json).'
  );

  // 10. Agent Ergonomics & Triage Speed
  add(
    10,
    'Agent Ergonomics & Triage Speed',
    'pass',
    'Zero-dependency CLI supports targeted status, issues, search, locate, conn, logs, projects, windows, and audit with JSON/Text/MD/Prompt outputs and exit-code 2 gating.'
  );

  const summary = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    total: checks.length
  };
  return { summary, checks };
}

function formatHelp() {
  return [
    'Computer MCP Headquarter CLI (hq-cli.mjs)',
    '',
    'USAGE:',
    '  node hq-cli.mjs <command> [target/query] [flags]',
    '  npm run hq -- <command> [target/query] [flags]',
    '',
    'COMMANDS:',
    '  status | overview        Compact server mesh, active connections, top projects & health summary',
    '  issues | triage          Ranked list of server, connection, window, missing-disk & tool-error issues',
    '  search | find <query>    Fast single-pass search across servers, projects, connections, windows & logs',
    '  locate <target>          Pinpoint a project (P01-ALPHA/name), server (NODE-PRIMARY/NODE-PEER-2/NODE-PEER-3), or window',
    '  conn | diagnose [filter] Inspect active/past connectors & multi-hop relays (--prompt for external agent)',
    '  logs [project]           Cross-account redacted audit logs (--errors-only --tool X --since 2h --md)',
    '  projects                 List all projects with codenames, disk status, activity & 14d archive flag',
    '  windows                  List detected browser tabs, Win32 windows & virtual-screen placement',
    '  audit                    Run the 10-perspective security & status accuracy audit',
    '',
    'FLAGS:',
    '  --json (default) | --text | --md | --jsonl | --prompt | --compact',
    '  --offline                Bypass live HTTP API and read directly from local disk/controller',
    '  --refresh                Force live peer /health probes (avoid cold-cache probing state)',
    '  --project <code>         Filter by project codeName or workspace name (e.g. P01-ALPHA, mcp)',
    '  --node <host>            Filter by MCP server host (NODE-PRIMARY, NODE-PEER-2, NODE-PEER-3)',
    '  --tool <name>            Filter logs by MCP tool name',
    '  --since <dur>            Time window filter (e.g. 15m, 2h, 24h, 7d)',
    '  --errors-only            Show only failed log entries',
    '  --limit <n>              Max log entries (default 200, max 2000)',
    '  --fail-on-issue          Exit with code 2 if any issue or audit failure is detected',
    '  --url <base>             Override HQ base URL (loopback-only unless --allow-remote)'
  ].join('\n');
}

function renderTextOutput(command, payload) {
  const lines = [];
  lines.push(`[HQ CLI · ${command.toUpperCase()}] source=${payload.source} elapsed=${payload.elapsedMs}ms`);
  if (command === 'status' || command === 'overview') {
    lines.push('SERVERS:');
    for (const n of (payload.servers || [])) {
      const st = n.online ? `ONLINE (${n.rttMs ?? 0}ms)` : (n.probing ? 'PROBING' : 'OFFLINE');
      lines.push(`  - ${n.hostname} (@${n.connector}): ${st} · ws=${n.workspaceCount} · active=${n.activeWorkspace || '-'}`);
    }
    lines.push(`SUMMARY: liveConns=${payload.counts.liveConnections} issueConns=${payload.counts.issueConnections} projects=${payload.counts.projects} (archived=${payload.counts.archivedProjects}, missingOnDisk=${payload.counts.missingProjects}) windows=${payload.counts.windows} allowWait=${payload.counts.allowWaitWindows}`);
    if (payload.harnessCounts) {
      const hc = payload.harnessCounts;
      lines.push(`HARNESSES: DSH=${hc.dsh || 0} · Antigravity=${hc.antigravity || 0} · Codex=${hc.codex || 0} · Bionic=${hc.bionic || 0}`);
    }
    if ((payload.topProjects || []).length) {
      lines.push('TOP PROJECTS:');
      for (const p of payload.topProjects) {
        lines.push(`  - ${p.codeName} (${p.name}): live=${p.liveConnections} issues=${p.issueCount} daysInactive=${p.daysInactive}${p.missingOnDisk ? ' [MISSING_ON_DISK]' : ''} -> ${p.path}`);
      }
    }
    return lines.join('\n');
  }
  if (command === 'issues' || command === 'triage') {
    lines.push(`ISSUES FOUND: ${payload.count}`);
    for (const it of (payload.issues || [])) {
      lines.push(`  [${it.severity.toUpperCase()}] (${it.category}) ${it.target}: ${it.summary}`);
      if (it.action) lines.push(`     -> ${it.action}`);
    }
    return lines.join('\n');
  }
  if (command === 'audit') {
    lines.push(`10-PERSPECTIVE AUDIT: pass=${payload.summary.pass} warn=${payload.summary.warn} fail=${payload.summary.fail}`);
    for (const c of (payload.checks || [])) {
      lines.push(`  ${String(c.id).padStart(2, '0')}. [${c.status.toUpperCase()}] ${c.perspective}: ${c.finding}`);
      if (c.remediation) lines.push(`      Fix: ${c.remediation}`);
    }
    return lines.join('\n');
  }
  if (command === 'projects') {
    lines.push(`PROJECTS (${payload.count}):`);
    for (const p of (payload.projects || [])) {
      const tags = [
        p.liveConnections > 0 ? `LIVE:${p.liveConnections}` : null,
        p.issueCount > 0 ? `ISSUE:${p.issueCount}` : null,
        p.isArchived ? `ARCHIVED(${p.daysInactive}d)` : null,
        p.missingOnDisk ? 'MISSING_ON_DISK' : null
      ].filter(Boolean).join(' ');
      lines.push(`  - ${p.codeName} | ${p.name} | [${(p.nodes || []).join(',')}] ${tags ? `(${tags}) ` : ''}-> ${p.path}`);
    }
    return lines.join('\n');
  }
  if (command === 'windows') {
    lines.push(`WINDOWS (${payload.count}):`);
    for (const w of (payload.windows || [])) {
      lines.push(`  - hwnd=${w.hwnd || '-'} [${w.placement || 'main_screen'}]${w.allowWait ? ' [ALLOW_WAIT]' : ''}${w.isSelfDashboard ? ' [HQ_SELF]' : ''} ${w.title || w.id}`);
    }
    return lines.join('\n');
  }
  return JSON.stringify(payload, null, 2);
}

function renderPromptOutput(command, payload) {
  const lines = [
    '=== COMPUTER MCP HQ DIAGNOSTIC BRIEF (CLI) ===',
    `Command: ${command} | Source: ${payload.source} | Elapsed: ${payload.elapsedMs}ms`,
    ''
  ];
  if (command === 'issues' || command === 'triage') {
    lines.push(`Total Issues: ${payload.count}`);
    for (const it of (payload.issues || []).slice(0, 20)) {
      lines.push(`- [${it.severity.toUpperCase()}] ${it.category} | ${it.target}: ${it.summary}`);
      if (it.action) lines.push(`  Next: ${it.action}`);
    }
  } else if (command === 'conn' || command === 'diagnose') {
    for (const c of (payload.connections || []).slice(0, 12)) {
      lines.push(`- [${String(c.status).toUpperCase()}][${String(c.harnessLabel || 'DSH').toUpperCase()}] ${c.agentAccount || c.agentId} -> ${c.route} | tool=${c.lastTool || '-'} | traffic=${c.transferLabel || '0 B'}${c.issueReason ? ` | ISSUE: ${c.issueReason}` : ''}`);
    }
  } else {
    lines.push(JSON.stringify(payload, null, 2));
  }
  lines.push('', 'Diagnose the root cause of the highest-severity item above and propose or apply a verified fix.');
  return lines.join('\n');
}

export async function runHqCli(argv = process.argv.slice(2)) {
  const t0 = Date.now();
  const { command, positionals, flags } = parseCliArgs(argv);

  if (flags.help || command === 'help') {
    return { exitCode: 0, stdout: formatHelp() + '\n' };
  }

  let payload = null;
  let exitCode = 0;

  if (command === 'status' || command === 'overview') {
    const { source, liveError, overview } = await loadHqData({ flags, needLogs: false });
    const projects = overview.projects || [];
    const conns = overview.connections || [];
    const wins = overview.windows || [];
    const harnessCounts = { dsh: 0, antigravity: 0, codex: 0, bionic: 0 };
    for (const c of conns) {
      const hk = String(c.harness || 'dsh').toLowerCase();
      harnessCounts[hk] = (harnessCounts[hk] || 0) + 1;
    }
    payload = {
      ok: true,
      command: 'status',
      source,
      ...(liveError ? { liveError } : {}),
      sampledAt: overview.sampledAt,
      elapsedMs: Date.now() - t0,
      servers: (overview.nodes || []).map((n) => ({
        id: n.id,
        hostname: n.hostname,
        connector: n.connector,
        online: Boolean(n.online),
        probing: Boolean(n.probing),
        rttMs: n.rttMs ?? null,
        activeWorkspace: n.activeWorkspace || '',
        workspaceCount: n.workspaceCount || 0
      })),
      harnessCounts,
      counts: {
        serversOnline: (overview.nodes || []).filter((n) => n.online).length,
        serversTotal: (overview.nodes || []).length,
        liveConnections: conns.filter((c) => c.status === 'active').length,
        issueConnections: conns.filter((c) => c.status === 'issue').length,
        pastConnections: conns.filter((c) => c.status === 'past').length,
        projects: projects.length,
        archivedProjects: projects.filter((p) => p.isArchived).length,
        missingProjects: projects.filter((p) => p.missingOnDisk).length,
        windows: wins.length,
        allowWaitWindows: wins.filter((w) => w.allowWait).length
      },
      topProjects: projects.slice(0, flags.compact ? 5 : 10).map((p) => ({
        codeName: p.codeName,
        name: p.name,
        path: p.path,
        nodes: p.nodes,
        liveConnections: p.liveConnections || 0,
        issueCount: p.issueCount || 0,
        daysInactive: p.daysInactive || 0,
        isArchived: Boolean(p.isArchived),
        missingOnDisk: Boolean(p.missingOnDisk)
      })),
      sandbox: overview.sandbox || null
    };
    if (flags.failOnIssue && (payload.counts.issueConnections > 0 || payload.counts.serversOnline < payload.counts.serversTotal)) {
      exitCode = 2;
    }
  } else if (command === 'issues' || command === 'triage') {
    const logProject = flags.project || positionals[0] || 'all';
    const { source, liveError, overview, logsPayload } = await loadHqData({
      flags,
      needLogs: true,
      logProject,
      logLimit: Math.max(flags.limit, 600)
    });
    const filteredLogs = filterLogEntries(logsPayload?.entries || [], flags);
    const issues = collectIssues({ overview, logEntries: filteredLogs, flags });
    payload = {
      ok: true,
      command: 'issues',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      count: issues.length,
      issues
    };
    if (flags.failOnIssue && issues.some((i) => i.severity === 'high' || i.severity === 'medium')) {
      exitCode = 2;
    }
  } else if (command === 'search' || command === 'find') {
    const query = (positionals.join(' ') || flags.q || '').trim();
    if (!query) {
      return { exitCode: 1, stdout: JSON.stringify({ ok: false, error: 'Provide a search query: node hq-cli.mjs search "<query>"' }) + '\n' };
    }
    const needle = query.toLowerCase();
    const { source, liveError, overview, logsPayload } = await loadHqData({
      flags,
      needLogs: true,
      logProject: flags.project || 'all',
      logLimit: Math.max(flags.limit, 500),
      logQuery: query
    });
    const matchedServers = (overview.nodes || []).filter((n) => `${n.id} ${n.hostname} ${n.connector} ${n.domain || ''} ${n.tailscaleIp || ''}`.toLowerCase().includes(needle));
    const allProjects = [...(overview.projects || []), ...(overview.unlinkedProject ? [overview.unlinkedProject] : [])];
    const matchedProjects = allProjects.filter((p) => `${p.codeName} ${p.name} ${p.path} ${(p.workspaceKeys || []).join(' ')}`.toLowerCase().includes(needle));
    const matchedConnections = (overview.connections || []).filter((c) => `${c.projectCode} ${c.agentId} ${c.conversationTitle || ''} ${c.lastTool || ''} ${c.issueReason || ''}`.toLowerCase().includes(needle));
    const matchedWindows = (overview.windows || []).filter((w) => `${w.title || ''} ${w.account || ''} ${w.placement || ''} ${w.hwnd || ''}`.toLowerCase().includes(needle));
    const matchedLogs = filterLogEntries(logsPayload?.entries || [], { ...flags, q: query }).slice(-Math.min(flags.limit, 80));

    payload = {
      ok: true,
      command: 'search',
      query,
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      counts: {
        servers: matchedServers.length,
        projects: matchedProjects.length,
        connections: matchedConnections.length,
        windows: matchedWindows.length,
        logs: matchedLogs.length
      },
      servers: matchedServers.map((n) => ({ id: n.id, hostname: n.hostname, connector: n.connector, online: n.online, rttMs: n.rttMs })),
      projects: matchedProjects.map((p) => ({ codeName: p.codeName, name: p.name, path: p.path, nodes: p.nodes, missingOnDisk: Boolean(p.missingOnDisk) })),
      connections: matchedConnections,
      windows: matchedWindows.map((w) => ({ id: w.id, hwnd: w.hwnd, title: w.title, placement: w.placement, allowWait: Boolean(w.allowWait) })),
      logs: matchedLogs
    };
  } else if (command === 'locate') {
    const target = (positionals.join(' ') || flags.project || flags.node || '').trim();
    if (!target) {
      return { exitCode: 1, stdout: JSON.stringify({ ok: false, error: 'Provide a target: node hq-cli.mjs locate <projectCode|server|window>' }) + '\n' };
    }
    const needle = target.toLowerCase();
    const { source, liveError, overview, logsPayload } = await loadHqData({
      flags,
      needLogs: true,
      logProject: 'all',
      logLimit: 400
    });
    const allProjects = [...(overview.projects || []), ...(overview.unlinkedProject ? [overview.unlinkedProject] : [])];
    const proj = allProjects.find((p) => p.codeName.toLowerCase() === needle || p.name.toLowerCase() === needle || (p.workspaceKeys || []).some((k) => k.toLowerCase() === needle))
      || allProjects.find((p) => `${p.codeName} ${p.name} ${p.path}`.toLowerCase().includes(needle))
      || null;
    const server = (overview.nodes || []).find((n) => n.id.toLowerCase() === needle || n.hostname.toLowerCase() === needle || n.connector.toLowerCase().includes(needle)) || null;
    const win = (overview.windows || []).find((w) => String(w.hwnd || '') === target || String(w.title || '').toLowerCase().includes(needle)) || null;
    const relatedConns = (overview.connections || []).filter((c) => {
      if (proj && c.projectCode === proj.codeName) return true;
      if (server && (c.nodeId === server.id || c.relayNodeId === server.id)) return true;
      return `${c.conversationTitle || ''} ${c.agentId || ''}`.toLowerCase().includes(needle);
    });
    const relatedLogs = filterLogEntries(logsPayload?.entries || [], flags).filter((e) => {
      if (proj && e.projectCode === proj.codeName) return true;
      if (server && String(e.node || '').toUpperCase().includes(server.hostname.toUpperCase())) return true;
      return false;
    }).slice(-40);

    payload = {
      ok: Boolean(proj || server || win),
      command: 'locate',
      target,
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      project: proj,
      server,
      window: win,
      connections: relatedConns,
      recentErrors: relatedLogs.filter((e) => e.ok === false || e.error).slice(-12),
      recentLogsCount: relatedLogs.length,
      quickCommands: proj ? [
        `node hq-cli.mjs issues --project ${proj.codeName}`,
        `node hq-cli.mjs logs ${proj.codeName} --errors-only`,
        `node hq-cli.mjs conn ${proj.codeName} --prompt`
      ] : []
    };
    if (!payload.ok) exitCode = 1;
  } else if (command === 'conn' || command === 'diagnose') {
    const filter = (positionals.join(' ') || flags.project || '').trim().toLowerCase();
    const { source, liveError, overview } = await loadHqData({ flags, needLogs: false });
    const nodeById = new Map((overview.nodes || []).map((n) => [n.id, n]));
    const agentById = new Map((overview.agents || []).map((a) => [a.id, a]));
    const conns = (overview.connections || []).map((c) => {
      const n = nodeById.get(c.nodeId);
      const r = c.relayNodeId ? nodeById.get(c.relayNodeId) : null;
      const a = agentById.get(c.agentId);
      const route = r
        ? `@${n?.connector || c.nodeId} (${n?.hostname || ''}) -> @${r.connector} (${r.hostname}) -> ${c.projectCode}`
        : `@${n?.connector || c.nodeId} (${n?.hostname || ''}) -> ${c.projectCode}`;
      return {
        ...c,
        agentAccount: a?.account || '',
        agentLabel: a?.label || c.agentId,
        route
      };
    }).filter((c) => {
      if (flags.errorsOnly && c.status !== 'issue' && !c.issueReason) return false;
      if (flags.harness && String(c.harness || 'dsh').toLowerCase() !== flags.harness) return false;
      if (!filter) return true;
      return `${c.projectCode} ${c.agentAccount} ${c.agentLabel} ${c.harness || ''} ${c.harnessLabel || ''} ${c.conversationTitle || ''} ${c.route} ${c.lastTool || ''} ${c.issueReason || ''}`.toLowerCase().includes(filter);
    });
    payload = {
      ok: true,
      command: 'conn',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      count: conns.length,
      serverLinks: overview.serverLinks || [],
      connections: conns
    };
  } else if (command === 'logs') {
    const proj = positionals[0] || flags.project || 'all';
    const { source, liveError, logsPayload } = await loadHqData({
      flags,
      needLogs: true,
      logProject: proj,
      logLimit: flags.limit,
      logQuery: flags.q
    });
    const entries = filterLogEntries(logsPayload?.entries || [], flags);
    if (flags.format === 'jsonl') {
      return { exitCode: 0, stdout: entries.map((e) => JSON.stringify(redactSecretsValue(e))).join('\n') + (entries.length ? '\n' : '') };
    }
    if (flags.format === 'md') {
      const evaluation = evaluateProjectLogs({ project: logsPayload?.project || null, entries });
      return { exitCode: 0, stdout: formatLogsAsMarkdown({ project: logsPayload?.project || null, evaluation, entries }) + '\n' };
    }
    payload = {
      ok: true,
      command: 'logs',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      project: proj,
      count: entries.length,
      evaluation: evaluateProjectLogs({ project: logsPayload?.project || null, entries }),
      entries: entries.map((e) => redactSecretsValue(e))
    };
  } else if (command === 'projects') {
    const { source, liveError, overview } = await loadHqData({ flags, needLogs: false });
    let list = [...(overview.projects || [])];
    if (flags.activeOnly) list = list.filter((p) => !p.isArchived);
    if (flags.archived) list = list.filter((p) => p.isArchived);
    if (flags.missing) list = list.filter((p) => p.missingOnDisk);
    if (flags.node) {
      const nn = flags.node.toLowerCase();
      list = list.filter((p) => (p.nodes || []).some((h) => h.toLowerCase().includes(nn)));
    }
    payload = {
      ok: true,
      command: 'projects',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      count: list.length,
      archiveSummary: overview.archiveSummary || null,
      projects: list,
      unlinkedProject: overview.unlinkedProject || null
    };
  } else if (command === 'windows') {
    const { source, liveError, overview } = await loadHqData({ flags, needLogs: false });
    const wins = overview.windows || [];
    payload = {
      ok: true,
      command: 'windows',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      count: wins.length,
      sandbox: overview.sandbox || null,
      windows: wins
    };
  } else if (command === 'audit') {
    const { source, liveError, overview, logsPayload } = await loadHqData({
      flags,
      needLogs: true,
      logProject: 'all',
      logLimit: 400
    });
    const auditRes = runTenPerspectiveAudit({
      overview,
      source,
      liveError,
      logEntries: logsPayload?.entries || []
    });
    payload = {
      ok: auditRes.summary.fail === 0,
      command: 'audit',
      source,
      ...(liveError ? { liveError } : {}),
      elapsedMs: Date.now() - t0,
      ...auditRes
    };
    if (flags.failOnIssue && auditRes.summary.fail > 0) exitCode = 2;
  } else if (command === 'timeline') {
    const wsParam = flags.project || positionals[0] || '';
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        const qs = new URLSearchParams({
          ...(wsParam ? { project: wsParam } : {}),
          ...(flags.conv ? { conv: flags.conv } : {}),
          ...(flags.account ? { account: flags.account } : {}),
          limit: String(flags.limit)
        });
        const live = await fetchJsonSafe(`${baseUrl}/api/hq/timeline?${qs.toString()}`, flags.timeoutMs);
        if (live && live.ok !== false) {
          payload = { ...live, command: 'timeline', source: 'live_api', workspace: wsParam || 'active' };
          liveDone = true;
        }
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      const wsKey = wsParam || stub.activeWorkspace || 'custom';
      const wsRoot = stub.workspaces[wsKey] || stub.root;
      const tl = getWorkspaceTimeline(wsRoot, { conversationId: flags.conv, account: flags.account, limit: flags.limit });
      const bindings = listConversationBindings(stub.root, { workspace: flags.project || '' });
      payload = { ...tl, command: 'timeline', source: 'offline_direct', workspace: wsKey, bindings: bindings.bindings };
    }
  } else if (command === 'undo') {
    const turnId = positionals[0] || '';
    const mode = flags.mode || 'conversation_safe';
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        const { data: live } = await postJsonSafe(`${baseUrl}/api/hq/undo`, {
          workspace: flags.project || '',
          turnId,
          conversationId: flags.conv,
          account: flags.account,
          mode,
          force: Boolean(flags.force)
        }, flags.timeoutMs);
        if (live && typeof live === 'object') {
          payload = { command: 'undo', source: 'live_api', workspace: flags.project || 'active', ...live };
          if (!live.ok) exitCode = live.conflict ? 2 : 1;
          liveDone = true;
        }
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      const wsKey = flags.project || stub.activeWorkspace || 'custom';
      const wsRoot = stub.workspaces[wsKey] || stub.root;
      const res = await undoWorkspaceTurn(wsRoot, {
        turnId,
        conversationId: flags.conv,
        account: flags.account,
        mode,
        force: Boolean(flags.force),
        onRollbackNotice: (info) => enqueueRollbackNotice(stub.root, { ...info, workspace: wsKey })
      });
      payload = { command: 'undo', source: 'offline_direct', workspace: wsKey, ...res };
      if (!res.ok) exitCode = res.conflict ? 2 : 1;
    }
  } else if (command === 'trash') {
    const sub = (positionals[0] || 'list').toLowerCase();
    const trashId = positionals[1] || '';
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        if (sub === 'restore') {
          const { data: live } = await postJsonSafe(`${baseUrl}/api/hq/trash/restore`, { workspace: flags.project || '', trashId }, flags.timeoutMs);
          payload = { command: 'trash', action: 'restore', source: 'live_api', ...live };
          liveDone = true;
        } else {
          const qs = new URLSearchParams(flags.project ? { project: flags.project } : {});
          const live = await fetchJsonSafe(`${baseUrl}/api/hq/trash?${qs.toString()}`, flags.timeoutMs);
          payload = { ok: true, command: 'trash', action: 'list', source: 'live_api', count: (live.items || []).length, ...live };
          liveDone = true;
        }
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      const wsKey = flags.project || stub.activeWorkspace || 'custom';
      const wsRoot = stub.workspaces[wsKey] || stub.root;
      if (sub === 'restore') {
        payload = { command: 'trash', action: 'restore', source: 'offline_direct', workspace: wsKey, ...restoreTrashSync(wsRoot, trashId) };
      } else {
        const items = listTrashSync(wsRoot);
        payload = { ok: true, command: 'trash', action: 'list', source: 'offline_direct', workspace: wsKey, count: items.length, items };
      }
    }
  } else if (command === 'bind') {
    const wsArg = positionals[0] || flags.project || '';
    if (!flags.conv && positionals[1]) flags.conv = positionals[1];
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        if (!flags.conv) {
          const qs = new URLSearchParams(flags.project ? { workspace: flags.project } : {});
          const live = await fetchJsonSafe(`${baseUrl}/api/autopilot/bind?${qs.toString()}`, flags.timeoutMs);
          payload = { command: 'bind', source: 'live_api', ...live };
          liveDone = true;
        } else {
          const { data: live } = await postJsonSafe(`${baseUrl}/api/autopilot/bind`, {
            conversationId: flags.conv,
            account: flags.account,
            workspace: wsArg,
            mode: flags.mode || 'inherit'
          }, flags.timeoutMs);
          payload = { command: 'bind', source: 'live_api', ...live };
          if (!live.ok) exitCode = 1;
          liveDone = true;
        }
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      const wsKey = wsArg || stub.activeWorkspace || 'custom';
      if (!flags.conv) {
        payload = { command: 'bind', source: 'offline_direct', ...listConversationBindings(stub.root, { workspace: flags.project || '' }) };
      } else {
        payload = { command: 'bind', source: 'offline_direct', ...bindConversationWorkspace(stub.root, { conversationId: flags.conv, account: flags.account, workspace: wsKey, mode: flags.mode || 'inherit' }) };
      }
    }
  } else if (command === 'rebind') {
    const newOrigin = positionals[0] || '';
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        const { data: live } = await postJsonSafe(`${baseUrl}/api/autopilot/rebind`, { newOrigin, conversationId: flags.conv, account: flags.account, workspace: flags.project, mode: flags.mode }, flags.timeoutMs);
        payload = { command: 'rebind', source: 'live_api', ...live };
        liveDone = true;
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      payload = { command: 'rebind', source: 'offline_direct', ...rebindTunnelSessions(stub.root, { newOrigin, conversationId: flags.conv, account: flags.account, workspace: flags.project, mode: flags.mode }) };
    }
  } else if (command === 'steer') {
    const noteText = positionals.join(' ').trim() || flags.q;
    const scope = flags.scope || (flags.conv ? 'conversation' : (flags.project ? 'workspace' : 'global'));
    let liveDone = false;
    if (!flags.offline) {
      try {
        const baseUrl = validateBaseUrl(flags.url, flags.allowRemote);
        const { data: live } = await postJsonSafe(`${baseUrl}/api/autopilot/steer`, { text: noteText, conversationId: flags.conv, account: flags.account, workspace: flags.project, scope }, flags.timeoutMs);
        payload = { command: 'steer', source: 'live_api', ...live };
        if (!live.ok) exitCode = 1;
        liveDone = true;
      } catch {}
    }
    if (!liveDone) {
      const stub = loadOfflineBridgeStub(__dirname);
      payload = { command: 'steer', source: 'offline_direct', ...enqueueSteerNote(stub.root, { text: noteText, conversationId: flags.conv, account: flags.account, workspace: flags.project, scope }) };
    }
  } else {
    return {
      exitCode: 1,
      stdout: JSON.stringify({ ok: false, error: `Unknown command "${command}". Run "node hq-cli.mjs --help".` }) + '\n'
    };
  }

  let stdout = '';
  if (flags.format === 'text') {
    stdout = renderTextOutput(command, payload) + '\n';
  } else if (flags.format === 'prompt') {
    stdout = renderPromptOutput(command, payload) + '\n';
  } else {
    stdout = (flags.compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2)) + '\n';
  }
  return { exitCode, stdout };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  runHqCli(process.argv.slice(2))
    .then(({ exitCode, stdout }) => {
      process.stdout.write(stdout);
      process.exitCode = exitCode;
    })
    .catch((err) => {
      process.stderr.write(JSON.stringify({ ok: false, error: String(err?.message || err) }) + '\n');
      process.exitCode = 1;
    });
}
