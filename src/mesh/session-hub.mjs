/**
 * session-hub.mjs — Multi-Account / Multi-Conversation Shared-Project Hub & Tunnel Resilience (GLB v0.0.2)
 *
 * Implements the 4 upgrades adapted from Gemini-Bridge (v0.2.9) while guaranteeing
 * many-to-one shared-folder concurrency across multiple conversations, accounts (/u/0, /u/1, /u/6), and IDEs:
 *   1. Many-to-One Per-Conversation Workspace Bindings & Safety Modes (inherit | read_only | ask | paused)
 *   2. 1-Click Tunnel-Restart Session Rebinding when temporary trycloudflare.com URLs rotate
 *   3. Mid-Turn Live Steer / Note Queue + User Rollback Notices injected into the next MCP tool response
 *   4. Cloudflare Quick-Tunnel HTTP 429 Exponential Backoff Persistence (1m -> 5m -> 15m -> 30m -> 60m)
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const VALID_SAFETY_MODES = new Set(['inherit', 'read_only', 'ask', 'paused']);
const BACKOFF_LADDER_SEC = [60, 300, 900, 1800, 3600];
const STEER_TTL_MS = 24 * 60 * 60 * 1000;

const READ_ONLY_SAFE_TOOLS = new Set([
  'list_dir', 'read', 'read_file', 'read_files', 'read_symbol', 'file_outline',
  'glob', 'grep', 'code_search', 'code_def', 'computer_mcp_xerj', 'lsp',
  'check_syntax', 'git_ops', 'list_workspaces', 'workspace_bootstrap',
  'activity_stream', 'job_list', 'job_output', 'native_job_status',
  'harness_skills', 'memory_record', 'computer_mcp_mesh', 'computer_mcp_verify',
  'verify_artifact', 'media_vision', 'snapshot_manager'
]);

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function cleanToken(v, max = 128) {
  return String(v || '').trim().slice(0, max);
}

function bindingsPath(registryRoot) {
  return path.join(registryRoot, '.agents', 'conversation-bindings.json');
}

function steerPath(registryRoot) {
  return path.join(registryRoot, '.agents', 'steer-queue.json');
}

function backoffPath(registryRoot) {
  return path.join(registryRoot, '.agents', 'tunnel-backoff.json');
}

function makeBindingKey(conversationId, account = '') {
  const c = cleanToken(conversationId) || 'default';
  const a = cleanToken(account, 48).toLowerCase();
  return a ? `${a}::${c}` : `*::${c}`;
}

/**
 * Binds a conversation (and optional Google account slot like /u/0 or /u/1) to a workspace and safety mode.
 * Non-exclusive many-to-one: N conversations across M accounts can bind to the SAME workspace concurrently.
 */
export function bindConversationWorkspace(registryRoot, {
  conversationId,
  account = '',
  workspace = '',
  mode = 'inherit',
  origin = '',
  title = ''
} = {}) {
  const conv = cleanToken(conversationId);
  if (!conv) throw new Error('conversationId is required for per-chat binding');
  const normMode = cleanToken(mode, 24).toLowerCase() || 'inherit';
  if (!VALID_SAFETY_MODES.has(normMode)) {
    throw new Error(`Invalid safety mode "${mode}". Expected inherit, read_only, ask, or paused.`);
  }
  const state = readJsonSafe(bindingsPath(registryRoot), { version: 1, bindings: {}, tunnelMigrations: [] });
  if (!state.bindings || typeof state.bindings !== 'object') state.bindings = {};

  const key = makeBindingKey(conv, account);
  const prev = state.bindings[key] || state.bindings[`*::${conv}`] || {};
  const record = {
    key,
    conversationId: conv,
    account: cleanToken(account, 48) || prev.account || '',
    workspace: cleanToken(workspace, 64) || prev.workspace || '',
    mode: normMode,
    origin: cleanToken(origin, 200) || prev.origin || '',
    title: cleanToken(title, 140) || prev.title || '',
    updatedAt: new Date().toISOString()
  };
  state.bindings[key] = record;
  writeJsonAtomic(bindingsPath(registryRoot), state);
  return { ok: true, binding: record, sharedConversationsOnWorkspace: listWorkspacePeers(state.bindings, record.workspace) };
}

function listWorkspacePeers(bindingsObj, workspace) {
  if (!workspace) return [];
  return Object.values(bindingsObj || {})
    .filter((b) => b && b.workspace === workspace)
    .map((b) => ({ conversationId: b.conversationId, account: b.account || '', mode: b.mode || 'inherit' }));
}

export function resolveConversationBinding(registryRoot, { conversationId = '', account = '' } = {}) {
  const conv = cleanToken(conversationId);
  if (!conv || conv === 'root') return null;
  const state = readJsonSafe(bindingsPath(registryRoot), { bindings: {} });
  const bindings = state.bindings || {};
  if (account) {
    const exact = bindings[makeBindingKey(conv, account)];
    if (exact) return exact;
  }
  if (bindings[`*::${conv}`]) return bindings[`*::${conv}`];
  // Fallback: match any account slot carrying this conversationId
  for (const b of Object.values(bindings)) {
    if (b && b.conversationId === conv) return b;
  }
  return null;
}

export function listConversationBindings(registryRoot, { workspace = '' } = {}) {
  const state = readJsonSafe(bindingsPath(registryRoot), { bindings: {}, tunnelMigrations: [] });
  const list = Object.values(state.bindings || {}).filter((b) => !workspace || b.workspace === workspace);
  return {
    ok: true,
    count: list.length,
    bindings: list,
    tunnelMigrations: (state.tunnelMigrations || []).slice(-10)
  };
}

/**
 * 1-Click Tunnel-Restart Session Rebinding:
 * Seamlessly migrates open conversation bindings & active connector origins when trycloudflare.com URLs rotate.
 */
export function rebindTunnelSessions(registryRoot, {
  oldOrigin = '',
  newOrigin = '',
  conversationId = '',
  account = '',
  workspace = '',
  mode = ''
} = {}) {
  const state = readJsonSafe(bindingsPath(registryRoot), { version: 1, bindings: {}, tunnelMigrations: [] });
  if (!state.bindings) state.bindings = {};
  if (!Array.isArray(state.tunnelMigrations)) state.tunnelMigrations = [];

  const cleanOld = cleanToken(oldOrigin, 200).replace(/\/+$/, '');
  const cleanNew = cleanToken(newOrigin, 200).replace(/\/+$/, '');
  let reboundCount = 0;

  for (const b of Object.values(state.bindings)) {
    if (!b) continue;
    const matchConv = conversationId ? b.conversationId === conversationId : true;
    const matchOrigin = cleanOld ? (!b.origin || b.origin === cleanOld) : true;
    if (matchConv && matchOrigin) {
      if (cleanNew) b.origin = cleanNew;
      if (workspace && conversationId) b.workspace = cleanToken(workspace, 64);
      if (mode && VALID_SAFETY_MODES.has(mode) && conversationId) b.mode = mode;
      b.reboundAt = new Date().toISOString();
      reboundCount++;
    }
  }

  if (conversationId && reboundCount === 0) {
    const created = bindConversationWorkspace(registryRoot, {
      conversationId,
      account,
      workspace,
      mode: VALID_SAFETY_MODES.has(mode) ? mode : 'inherit',
      origin: cleanNew
    });
    return { ok: true, reboundCount: 1, activeOrigin: cleanNew, binding: created.binding };
  }

  if (cleanNew) {
    state.tunnelMigrations.push({
      id: `reb-${randomUUID().slice(0, 8)}`,
      oldOrigin: cleanOld || null,
      newOrigin: cleanNew,
      reboundCount,
      at: new Date().toISOString()
    });
    if (state.tunnelMigrations.length > 25) state.tunnelMigrations.splice(0, state.tunnelMigrations.length - 25);
  }
  writeJsonAtomic(bindingsPath(registryRoot), state);
  return {
    ok: true,
    reboundCount,
    activeOrigin: cleanNew || null,
    bindings: Object.values(state.bindings)
  };
}

/**
 * Evaluates per-conversation safety mode (inherit | read_only | ask | paused) for a tool call.
 */
export function checkConversationSafetyMode(binding, toolName, args = {}) {
  const mode = binding?.mode || 'inherit';
  if (mode === 'inherit') return { allowed: true, mode, requireExplicitApproval: false };
  if (mode === 'paused') {
    return {
      allowed: false,
      mode,
      error: `Conversation "${binding.conversationId}" is currently PAUSED by the user. Unpause from the GLB pill or HQ dashboard before executing tools.`
    };
  }

  const isBatchReadOnly = toolName === 'batch_action' && !(
    args?.files?.length || args?.edits?.length || args?.dsh_exec || args?.dsh_exec_chain?.length ||
    args?.daemon_exec || args?.coding_task || args?.shadow_worktree || args?.plan || args?.pdca ||
    (args?.dsh_ptc && args.dsh_ptc.readOnly !== true)
  );
  const isSnapReadOnly = toolName === 'snapshot_manager' && ['list', 'diff', 'timeline', 'trash_list'].includes(args?.action || 'list');
  const isMemReadOnly = toolName === 'memory_record' && !['save_observation', 'record_decision', 'update_constitution'].includes(args?.action || '');
  const isMediaReadOnly = toolName === 'media_vision' && ['inspect', 'contact_sheet', 'compare', 'curate_plan', 'mount_list'].includes(args?.action || 'inspect');
  const isReadCall = (
    isBatchReadOnly ||
    isSnapReadOnly ||
    isMemReadOnly ||
    isMediaReadOnly ||
    (READ_ONLY_SAFE_TOOLS.has(toolName) && !['batch_action', 'snapshot_manager', 'memory_record', 'media_vision'].includes(toolName))
  );

  if (mode === 'read_only') {
    if (!isReadCall) {
      return {
        allowed: false,
        mode,
        error: `Conversation "${binding.conversationId}" is in READ_ONLY safety mode on workspace "${binding.workspace || 'active'}". Switch mode to inherit/ask to modify files or execute commands.`
      };
    }
    return { allowed: true, mode, requireExplicitApproval: false };
  }

  if (mode === 'ask') {
    return { allowed: true, mode, requireExplicitApproval: !isReadCall };
  }

  return { allowed: true, mode: 'inherit', requireExplicitApproval: false };
}

/**
 * Mid-Turn Live Steer / Note Queue + Out-of-Band Rollback Notice Queue.
 */
export function enqueueSteerNote(registryRoot, {
  text,
  kind = 'steer',
  scope = 'conversation',
  conversationId = '',
  account = '',
  workspace = '',
  author = 'user'
} = {}) {
  const cleanText = String(text || '').trim().slice(0, 4000);
  if (!cleanText) throw new Error('Steer note text cannot be empty');
  const validScope = ['conversation', 'workspace', 'global'].includes(scope)
    ? scope
    : (conversationId ? 'conversation' : (workspace ? 'workspace' : 'global'));
  const state = readJsonSafe(steerPath(registryRoot), { version: 1, notes: [] });
  if (!Array.isArray(state.notes)) state.notes = [];
  const nowMs = Date.now();
  state.notes = state.notes.filter((n) => (nowMs - (Date.parse(n.createdAt) || 0)) < STEER_TTL_MS);

  const note = {
    id: `st-${nowMs.toString(36)}-${randomUUID().slice(0, 5)}`,
    kind: kind === 'rollback' ? 'rollback' : 'steer',
    scope: validScope,
    conversationId: cleanToken(conversationId),
    account: cleanToken(account, 48),
    workspace: cleanToken(workspace, 64),
    author: cleanToken(author, 48) || 'user',
    text: cleanText,
    createdAt: new Date(nowMs).toISOString(),
    deliveredTo: []
  };
  state.notes.push(note);
  if (state.notes.length > 120) state.notes.splice(0, state.notes.length - 120);
  writeJsonAtomic(steerPath(registryRoot), state);
  return { ok: true, note };
}

export function enqueueRollbackNotice(registryRoot, { turnId, undoTurnId, conversationId = '', account = '', workspace = '', files = [], mode = 'conversation_safe' } = {}) {
  const fileList = (files || []).slice(0, 10).join(', ') + ((files || []).length > 10 ? ` (+${files.length - 10} more)` : '');
  return enqueueSteerNote(registryRoot, {
    kind: 'rollback',
    scope: conversationId ? 'conversation' : 'workspace',
    conversationId,
    account,
    workspace,
    author: 'time-machine',
    text: `[WORKSPACE ROLLED BACK BY USER (${mode}): Turn ${turnId} -> ${undoTurnId}. Reverted files: ${fileList || '(none)'}. Do NOT re-apply these reverted changes unless the user explicitly asks.]`
  });
}

export function consumePendingNotices(registryRoot, { conversationId = '', workspace = '', sessionId = '' } = {}) {
  const fp = steerPath(registryRoot);
  if (!fs.existsSync(fp)) return [];
  const state = readJsonSafe(fp, { notes: [] });
  if (!Array.isArray(state.notes) || !state.notes.length) return [];

  const consumerKey = cleanToken(conversationId) || cleanToken(sessionId) || 'default';
  const delivered = [];
  let dirty = false;
  const remaining = [];

  for (const note of state.notes) {
    if (!note) continue;
    const alreadySeen = Array.isArray(note.deliveredTo) && note.deliveredTo.includes(consumerKey);
    if (alreadySeen) {
      remaining.push(note);
      continue;
    }
    let matches = false;
    if (note.scope === 'conversation') {
      matches = Boolean(note.conversationId && conversationId && note.conversationId === conversationId) ||
        Boolean(!note.conversationId && (!note.workspace || note.workspace === workspace));
    } else if (note.scope === 'workspace') {
      matches = Boolean(!note.workspace || note.workspace === workspace);
    } else if (note.scope === 'global') {
      matches = true;
    }

    if (matches) {
      delivered.push(note);
      dirty = true;
      if (note.scope === 'workspace' || note.scope === 'global') {
        // Keep broadcast notes available for other concurrent conversations on the shared project!
        note.deliveredTo = [...(note.deliveredTo || []), consumerKey];
        if (note.deliveredTo.length < 16) remaining.push(note);
      }
      // Single-conversation notes are popped once delivered
    } else {
      remaining.push(note);
    }
  }

  if (dirty) {
    writeJsonAtomic(fp, { version: 1, notes: remaining });
  }
  return delivered;
}

export function formatPendingNoticesBanner(notes) {
  if (!Array.isArray(notes) || !notes.length) return '';
  return notes.map((n) => (
    n.kind === 'rollback'
      ? n.text
      : `[LIVE USER STEER (${n.scope}${n.workspace ? `:${n.workspace}` : ''})]: ${n.text}`
  )).join('\n');
}

/**
 * Cloudflare Quick-Tunnel HTTP 429 Exponential Backoff Persistence.
 */
export function inspectTunnelOutputFor429(chunkText) {
  const txt = String(chunkText || '');
  if (!/(?:\b429\b|Too Many Requests|rate.?limit(?:ed)?|unauthenticated.*limit)/i.test(txt)) {
    return { rateLimited: false, retryAfterSec: 0 };
  }
  const ra = txt.match(/retry[-_ ]after[:=\s]+(\d+)/i);
  const retryAfterSec = ra ? Math.max(30, Math.min(7200, Number(ra[1]) || 0)) : 0;
  return { rateLimited: true, retryAfterSec };
}

export function recordQuickTunnel429(registryRoot, { retryAfterSec = 0, reason = 'HTTP 429 Too Many Requests', nowMs = Date.now() } = {}) {
  const cur = readJsonSafe(backoffPath(registryRoot), { attempts: 0, nextRetryAtMs: 0 });
  const attempts = (Number(cur.attempts) || 0) + 1;
  const ladderSec = BACKOFF_LADDER_SEC[Math.min(attempts - 1, BACKOFF_LADDER_SEC.length - 1)];
  const waitSec = Math.max(ladderSec, Number(retryAfterSec) || 0);
  const next = {
    attempts,
    waitSec,
    last429At: new Date(nowMs).toISOString(),
    nextRetryAtMs: nowMs + waitSec * 1000,
    nextRetryAt: new Date(nowMs + waitSec * 1000).toISOString(),
    reason: String(reason || 'HTTP 429').slice(0, 240)
  };
  writeJsonAtomic(backoffPath(registryRoot), next);
  return next;
}

export function clearQuickTunnelBackoff(registryRoot) {
  const fp = backoffPath(registryRoot);
  if (fs.existsSync(fp)) {
    writeJsonAtomic(fp, { attempts: 0, waitSec: 0, nextRetryAtMs: 0, clearedAt: new Date().toISOString() });
  }
}

export function getQuickTunnelBackoffStatus(registryRoot, nowMs = Date.now()) {
  const cur = readJsonSafe(backoffPath(registryRoot), { attempts: 0, nextRetryAtMs: 0 });
  const nextMs = Number(cur.nextRetryAtMs) || 0;
  if (!cur.attempts || nextMs <= nowMs) {
    return { skip: false, attempts: Number(cur.attempts) || 0, remainingSec: 0, nextRetryAt: null };
  }
  return {
    skip: true,
    attempts: cur.attempts,
    remainingSec: Math.ceil((nextMs - nowMs) / 1000),
    nextRetryAt: cur.nextRetryAt || new Date(nextMs).toISOString(),
    reason: cur.reason || 'HTTP 429 cooldown active'
  };
}
