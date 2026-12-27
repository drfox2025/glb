import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const VALID_MODES = new Set(['once', 'interval', 'native_job', 'file_ready', 'http_ready', 'probe_exec', 'plan_continue']);
const VALID_ACTIONS = new Set(['create', 'list', 'get', 'update', 'pause', 'resume', 'cancel', 'remove', 'run_now', 'tick', 'events']);
const DEFAULT_MAX_RUNS_INTERVAL = 12;
const HARD_MAX_RUNS = 200;
const DEFAULT_EXPIRES_MS = 72 * 3600 * 1000; // 72h default safety horizon
const HARD_MAX_EXPIRES_MS = 14 * 24 * 3600 * 1000; // 14d hard ceiling
const DEFAULT_RUN_TTL_MS = 12 * 3600 * 1000; // 12h delivery window
const MIN_INTERVAL_SEC = 10;
const MIN_CHECK_SEC = 5;

export function isValidGeminiConversationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'gemini.google.com') return false;
    return /^\/(?:u\/\d+\/)?(?:app|gem)(?:\/[a-zA-Z0-9_-]+)?\/?$/.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function normalizeConnectorList(rawConnectors, fallbackServerName = 'Local MCP') {
  const items = Array.isArray(rawConnectors)
    ? rawConnectors
    : (typeof rawConnectors === 'string' && rawConnectors.trim()
      ? rawConnectors.split(/[+,;|]/).map(s => s.trim())
      : []);
  const cleaned = [];
  const seen = new Set();
  for (const raw of items) {
    const label = String(raw || '').replace(/^@+/, '').trim().slice(0, 64);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(label);
  }
  if (!cleaned.length && fallbackServerName) {
    cleaned.push(String(fallbackServerName).replace(/^@+/, '').trim() || 'Local MCP');
  }
  return cleaned.slice(0, 4);
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function parseTimestampMs(raw, nowMs) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e11 ? Math.round(raw) : Math.round(raw * 1000);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 1e11 ? n : n * 1000;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatScheduledPrompt(schedule, seq, conditionSummary = '', probeOutput = '') {
  const headerParts = [
    `Scheduled Task Continuation #${seq}/${schedule.maxRuns}`,
    `id="${schedule.id}"`,
    `mode=${schedule.mode}`,
    `workspace="${schedule.workspace}"`
  ];
  if (schedule.title) headerParts.splice(1, 0, `"${schedule.title}"`);
  const lines = [`[${headerParts.join(' · ')}]`];
  if (conditionSummary) lines.push(`Trigger status: ${conditionSummary}`);
  if (probeOutput) lines.push(`Local probe output:\n\`\`\`text\n${probeOutput.trim().slice(0, 1500)}\n\`\`\``);
  lines.push('');
  lines.push(schedule.prompt);
  if (schedule.maxRuns > 1 && seq < schedule.maxRuns) {
    lines.push('');
    lines.push(`(Scheduler note: ${schedule.maxRuns - seq} scheduled run(s) remaining on "${schedule.id}". If the overall long task is now complete, cancel it via batch_action({ workspace: "${schedule.workspace}", scheduler: { action: "cancel", id: "${schedule.id}" } }).)`);
  }
  return lines.join('\n').slice(0, 7800);
}

export function createLongTaskScheduler({
  stateDir,
  now = () => Date.now(),
  getServerName = () => 'Local MCP',
  resolveWorkspaceRoot = () => process.cwd(),
  resolveOriginContext = () => ({ convId: '', conversationUrl: '', connectors: [] }),
  getNativeJob = () => null,
  jailedPath = null,
  resolveProbeExecutable = null,
  publish = () => {},
  tickIntervalMs = 2000
} = {}) {
  if (!stateDir || typeof stateDir !== 'string') {
    throw new Error('createLongTaskScheduler requires stateDir');
  }
  const schedulesPath = path.join(stateDir, 'schedules.json');
  const eventsPath = path.join(stateDir, 'schedule-events.jsonl');

  const schedules = new Map();
  const dueRuns = new Map(); // runId -> runItem
  let persistChain = Promise.resolve();
  let tickInFlight = false;
  let closed = false;

  function loadFromDiskSync() {
    try {
      if (!fs.existsSync(schedulesPath)) return;
      const raw = JSON.parse(fs.readFileSync(schedulesPath, 'utf8'));
      if (Array.isArray(raw?.schedules)) {
        for (const s of raw.schedules) {
          if (s && typeof s.id === 'string') schedules.set(s.id, s);
        }
      }
      if (Array.isArray(raw?.dueRuns)) {
        for (const r of raw.dueRuns) {
          if (r && typeof r.runId === 'string') dueRuns.set(r.runId, r);
        }
      }
    } catch {
      // Corrupt or missing state starts clean without crashing bridge startup
    }
  }

  function persistAsync() {
    const snapshot = JSON.stringify({
      schema: 'mcp.long_task_schedules.v1',
      updatedAt: now(),
      schedules: [...schedules.values()],
      dueRuns: [...dueRuns.values()].slice(-128)
    }, null, 2) + '\n';
    persistChain = persistChain.catch(() => {}).then(async () => {
      await fsp.mkdir(stateDir, { recursive: true });
      const tmp = `${schedulesPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      await fsp.writeFile(tmp, snapshot, 'utf8');
      await fsp.rename(tmp, schedulesPath);
    });
    return persistChain;
  }

  function appendEvent(type, payload = {}) {
    const entry = JSON.stringify({
      time: new Date(now()).toISOString(),
      ts: now(),
      type,
      ...payload
    }) + '\n';
    persistChain = persistChain.catch(() => {}).then(async () => {
      await fsp.mkdir(stateDir, { recursive: true });
      let existing = '';
      try { existing = await fsp.readFile(eventsPath, 'utf8'); } catch {}
      const lines = existing ? existing.trimEnd().split('\n') : [];
      lines.push(entry.trimEnd());
      const bounded = lines.slice(-200).join('\n') + '\n';
      const tmp = `${eventsPath}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, bounded, 'utf8');
      await fsp.rename(tmp, eventsPath);
    });
  }

  function readRecentEvents(limit = 50) {
    try {
      if (!fs.existsSync(eventsPath)) return [];
      const lines = fs.readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-clampInt(limit, 1, 200, 50)).map(l => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean);
    } catch {
      return [];
    }
  }

  function pruneRuns(nowMs = now()) {
    let dirty = false;
    for (const [runId, run] of dueRuns.entries()) {
      if (run.status === 'leased' && Number(run.leaseExpiresAt) > 0 && nowMs >= run.leaseExpiresAt) {
        run.status = 'pending';
        run.leasedBy = null;
        run.leasedTabId = null;
        run.leaseExpiresAt = 0;
        dirty = true;
        appendEvent('schedule_lease_expired_requeued', { runId, scheduleId: run.scheduleId });
      }
      const ttl = Number(run.runTtlMs) || DEFAULT_RUN_TTL_MS;
      if (run.status === 'pending' && nowMs - (Number(run.enqueuedAt) || nowMs) > ttl) {
        run.status = 'expired';
        dirty = true;
        appendEvent('schedule_run_expired', { runId, scheduleId: run.scheduleId });
      }
    }
    if (dueRuns.size > 128) {
      for (const [runId, run] of dueRuns.entries()) {
        if (dueRuns.size <= 96) break;
        if (run.status === 'completed' || run.status === 'expired' || run.status === 'cancelled') {
          dueRuns.delete(runId);
          dirty = true;
        }
      }
    }
    return dirty;
  }

  function hasActivePendingRunForSchedule(scheduleId) {
    for (const run of dueRuns.values()) {
      if (run.scheduleId === scheduleId && (run.status === 'pending' || run.status === 'leased')) {
        return true;
      }
    }
    return false;
  }

  async function runLocalProbe(schedule) {
    const wsRoot = resolveWorkspaceRoot(schedule.workspace);
    if (schedule.mode === 'native_job') {
      const ids = Array.isArray(schedule.jobIds) ? schedule.jobIds : [];
      if (!ids.length) return { ready: true, terminal: true, summary: 'No jobIds specified' };
      const states = ids.map(jid => getNativeJob(jid) || { jobId: jid, status: 'not_found' });
      const allDone = states.every(s => ['completed', 'failed', 'cancelled', 'not_found'].includes(s.status));
      if (allDone) {
        const summary = states.map(s => {
          const code = s.output?.exitCode !== undefined ? ` exit=${s.output.exitCode}` : '';
          return `job ${String(s.jobId).slice(0, 8)}=${s.status}${code}`;
        }).join(', ');
        const tails = states
          .map(s => {
            const out = String(s.output?.stdout || '').trim().slice(-600);
            const err = String(s.output?.stderr || '').trim().slice(-400);
            return [out ? `[${String(s.jobId).slice(0, 8)} stdout] ${out}` : '', err ? `[${String(s.jobId).slice(0, 8)} stderr] ${err}` : ''].filter(Boolean).join('\n');
          })
          .filter(Boolean)
          .join('\n');
        return { ready: true, terminal: true, summary: `Watched native job(s) finished (${summary})`, output: tails };
      }
      if (schedule.heartbeatSec && now() - (schedule.lastEnqueuedAt || schedule.createdAt) >= schedule.heartbeatSec * 1000) {
        const runningSummary = states.map(s => `job ${String(s.jobId).slice(0, 8)}=${s.status}`).join(', ');
        return { ready: true, terminal: false, summary: `Periodic heartbeat while native job(s) running (${runningSummary})`, output: '' };
      }
      return { ready: false, terminal: false, summary: 'Native job(s) still running' };
    }

    if (schedule.mode === 'file_ready') {
      const rel = String(schedule.watchPath || '').trim();
      if (!rel) return { ready: false, terminal: false, summary: 'Missing watchPath' };
      const target = jailedPath ? await jailedPath(wsRoot, rel, true) : path.resolve(wsRoot, rel);
      try {
        const st = await fsp.stat(target);
        const minBytes = Math.max(1, Number(schedule.minBytes) || 1);
        const mtimeOk = !schedule.requireFreshMtime || st.mtimeMs >= schedule.createdAt - 1000;
        if (st.isFile() && st.size >= minBytes && mtimeOk) {
          return {
            ready: true,
            terminal: true,
            summary: `Artifact "${rel}" is ready (${st.size} bytes >= ${minBytes} bytes)`
          };
        }
      } catch {}
      if (schedule.timeoutAt && now() >= schedule.timeoutAt) {
        return {
          ready: true,
          terminal: true,
          summary: `Timeout waiting for artifact "${rel}" after ${Math.round((schedule.timeoutAt - schedule.createdAt) / 1000)}s`
        };
      }
      return { ready: false, terminal: false, summary: `Waiting for ${rel}` };
    }

    if (schedule.mode === 'http_ready') {
      const rawUrl = String(schedule.targetUrl || '').trim();
      let parsed;
      try { parsed = new URL(rawUrl); } catch { return { ready: false, terminal: false, summary: 'Invalid targetUrl' }; }
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        return { ready: false, terminal: false, summary: 'http_ready restricted to loopback' };
      }
      try {
        const res = await fetch(parsed.toString(), { method: 'GET', signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 500);
          return { ready: true, terminal: true, summary: `HTTP ${res.status} ready at ${parsed.toString()}`, output: snippet };
        }
      } catch {}
      if (schedule.timeoutAt && now() >= schedule.timeoutAt) {
        return { ready: true, terminal: true, summary: `Timeout waiting for HTTP 200 at ${parsed.toString()}` };
      }
      return { ready: false, terminal: false, summary: `Waiting for ${parsed.toString()}` };
    }

    if (schedule.mode === 'probe_exec') {
      if (!resolveProbeExecutable) return { ready: false, terminal: false, summary: 'Probe execution disabled' };
      const resolvedExec = resolveProbeExecutable(schedule.probeExecutable || 'python', wsRoot);
      const args = Array.isArray(schedule.probeArgs) ? schedule.probeArgs.map(String) : [];
      const res = await new Promise(resolve => {
        let stdout = '', stderr = '', settled = false;
        const done = out => { if (!settled) { settled = true; resolve(out); } };
        let child;
        try {
          child = spawn(resolvedExec, args, { cwd: wsRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (err) {
          return done({ exitCode: -1, stdout: '', stderr: String(err?.message || err) });
        }
        const timer = setTimeout(() => {
          try { child.kill(); } catch {}
          done({ exitCode: 124, stdout, stderr: `${stderr}\nProbe timed out after 12s` });
        }, 12000);
        child.stdout?.on('data', chunk => { if (stdout.length < 4096) stdout += String(chunk); });
        child.stderr?.on('data', chunk => { if (stderr.length < 2048) stderr += String(chunk); });
        child.on('error', err => { clearTimeout(timer); done({ exitCode: -1, stdout, stderr: String(err?.message || err) }); });
        child.on('close', code => { clearTimeout(timer); done({ exitCode: code ?? -1, stdout, stderr }); });
      });
      const expectCode = Number.isInteger(schedule.expectExitCode) ? schedule.expectExitCode : 0;
      schedule.lastProbeExitCode = res.exitCode;
      schedule.lastProbeAt = now();
      if (res.exitCode === expectCode) {
        return {
          ready: true,
          terminal: schedule.stopOnReady !== false,
          summary: `Local probe succeeded (exit ${res.exitCode})`,
          output: res.stdout || res.stderr
        };
      }
      if (schedule.timeoutAt && now() >= schedule.timeoutAt) {
        return {
          ready: true,
          terminal: true,
          summary: `Probe timeout reached (last exit=${res.exitCode})`,
          output: [res.stdout, res.stderr].filter(Boolean).join('\n')
        };
      }
      return { ready: false, terminal: false, summary: `Probe pending (exit ${res.exitCode})` };
    }

    if (schedule.mode === 'plan_continue') {
      const planFile = jailedPath ? await jailedPath(wsRoot, 'TASK_PLAN.md', false).catch(() => path.join(wsRoot, 'TASK_PLAN.md')) : path.join(wsRoot, 'TASK_PLAN.md');
      let planText = '';
      try { planText = await fsp.readFile(planFile, 'utf8'); } catch {}
      const pendingLines = planText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^-\s*\[(?: |\/)\]\s+\S/.test(l));
      if (!pendingLines.length) {
        return { ready: true, terminal: true, summary: 'All TASK_PLAN.md checklist items are complete (0 unchecked items remaining)' };
      }
      const ids = Array.isArray(schedule.jobIds) ? schedule.jobIds : [];
      const anyWatchedRunning = ids.some((jid) => (getNativeJob(jid)?.status === 'running'));
      if (anyWatchedRunning) {
        return { ready: false, terminal: false, summary: 'Waiting for watched background native job(s) before continuing TASK_PLAN.md' };
      }
      let briefSnippet = '';
      try {
        const briefPath = jailedPath ? await jailedPath(wsRoot, '.agents/CONTINUATION_BRIEF.md', false) : path.join(wsRoot, '.agents', 'CONTINUATION_BRIEF.md');
        briefSnippet = (await fsp.readFile(briefPath, 'utf8')).slice(0, 1200);
      } catch {}
      return {
        ready: true,
        terminal: false,
        summary: `${pendingLines.length} pending TASK_PLAN.md item(s) — next: ${pendingLines[0].slice(0, 140)}`,
        output: [pendingLines.slice(0, 6).join('\n'), briefSnippet].filter(Boolean).join('\n\n')
      };
    }

    return { ready: true, terminal: schedule.mode === 'once', summary: `Scheduled ${schedule.mode} timer reached` };
  }

  function enqueueRun(schedule, { conditionSummary = '', probeOutput = '', terminalCondition = false, nowMs = now() } = {}) {
    const seq = (Number(schedule.enqueuedCount) || 0) + 1;
    const runId = `${schedule.id}:r${seq}`;
    const promptText = formatScheduledPrompt(schedule, seq, conditionSummary, probeOutput);
    const runItem = {
      runId,
      scheduleId: schedule.id,
      title: schedule.title || schedule.id,
      seq,
      maxRuns: schedule.maxRuns,
      mode: schedule.mode,
      workspace: schedule.workspace,
      targetConversationId: schedule.conversationId || '',
      conversationUrl: schedule.conversationUrl || '',
      connectors: normalizeConnectorList(schedule.connectors, getServerName()),
      autoOpenTab: schedule.autoOpenTab !== false,
      wakePausedAutopilot: schedule.wakePausedAutopilot !== false,
      prompt: promptText,
      rawPrompt: schedule.prompt,
      conditionSummary,
      enqueuedAt: nowMs,
      runTtlMs: schedule.runTtlMs || DEFAULT_RUN_TTL_MS,
      status: 'pending',
      leasedBy: null,
      leasedTabId: null,
      leaseExpiresAt: 0,
      attempts: 0,
      deliveredAt: 0
    };
    dueRuns.set(runId, runItem);
    schedule.enqueuedCount = seq;
    schedule.lastEnqueuedAt = nowMs;
    schedule.lastRunId = runId;
    schedule.lastConditionSummary = conditionSummary;

    const reachedMax = seq >= schedule.maxRuns || terminalCondition;
    if (reachedMax || schedule.mode === 'once') {
      schedule.nextRunAt = null;
      schedule.status = 'waiting_delivery';
    } else if (schedule.mode === 'interval') {
      schedule.nextRunAt = nowMs + schedule.intervalSec * 1000;
    } else {
      schedule.nextRunAt = nowMs + (schedule.checkEverySec || 10) * 1000;
    }

    appendEvent('schedule_run_enqueued', {
      scheduleId: schedule.id,
      runId,
      seq,
      workspace: schedule.workspace,
      targetConversationId: schedule.conversationId || null,
      connectors: runItem.connectors,
      conditionSummary
    });
    publish('schedule_triggered', {
      summary: `Scheduled task "${schedule.title || schedule.id}" (#${seq}/${schedule.maxRuns}) queued for Auto-Pilot (${runItem.connectors.map(c => '@' + c).join(' ')})`,
      scheduleId: schedule.id,
      runId,
      workspace: schedule.workspace,
      targetConversationId: schedule.conversationId || null,
      conversationUrl: schedule.conversationUrl || null,
      connectors: runItem.connectors
    });
    return runItem;
  }

  async function evaluateTick({ forceScheduleId = '', forceConditionCheck = false, nowMs = now() } = {}) {
    if (closed || tickInFlight) return { ok: true, skipped: true };
    tickInFlight = true;
    let dirty = pruneRuns(nowMs);
    const triggered = [];
    try {
      for (const schedule of schedules.values()) {
        if (!schedule || schedule.status !== 'active') continue;
        const isForced = Boolean(forceScheduleId && schedule.id === forceScheduleId);
        if (!isForced && schedule.expiresAt && nowMs >= schedule.expiresAt) {
          schedule.status = 'expired';
          schedule.nextRunAt = null;
          dirty = true;
          appendEvent('schedule_expired', { scheduleId: schedule.id });
          continue;
        }
        if (!isForced && (Number(schedule.enqueuedCount) || 0) >= schedule.maxRuns) {
          schedule.status = hasActivePendingRunForSchedule(schedule.id) ? 'waiting_delivery' : 'completed';
          schedule.nextRunAt = null;
          dirty = true;
          continue;
        }
        // Never stack multiple undelivered runs for the same schedule
        if (!isForced && hasActivePendingRunForSchedule(schedule.id)) {
          continue;
        }
        const isCondMode = ['native_job', 'file_ready', 'http_ready', 'probe_exec'].includes(schedule.mode);
        const dueAt = Number(schedule.nextRunAt) || 0;
        if (!isForced && !(forceConditionCheck && isCondMode) && (!dueAt || nowMs < dueAt)) continue;

        if (isCondMode && !isForced) {
          schedule.lastCheckedAt = nowMs;
          const probe = await runLocalProbe(schedule);
          schedule.lastProbeSummary = probe.summary || '';
          dirty = true;
          if (!probe.ready) {
            schedule.nextRunAt = nowMs + (schedule.checkEverySec || 10) * 1000;
            continue;
          }
          const run = enqueueRun(schedule, {
            conditionSummary: probe.summary,
            probeOutput: probe.output || '',
            terminalCondition: Boolean(probe.terminal),
            nowMs
          });
          triggered.push(run);
        } else {
          let probeSummary = isForced ? 'Manual / immediate trigger' : `Scheduled ${schedule.mode} timer reached`;
          let probeOut = '';
          if (isForced && ['native_job', 'file_ready', 'http_ready', 'probe_exec'].includes(schedule.mode)) {
            const p = await runLocalProbe(schedule).catch(() => null);
            if (p?.summary) probeSummary = `${probeSummary} (${p.summary})`;
            if (p?.output) probeOut = p.output;
          }
          const run = enqueueRun(schedule, {
            conditionSummary: probeSummary,
            probeOutput: probeOut,
            terminalCondition: !isForced && schedule.mode === 'once',
            nowMs
          });
          triggered.push(run);
          dirty = true;
        }
      }
      if (dirty) await persistAsync();
      return { ok: true, triggered };
    } finally {
      tickInFlight = false;
    }
  }

  function createOrUpdateSchedule(spec = {}, { workspace = 'mcp' } = {}) {
    const nowMs = now();
    const cleanId = (typeof spec.id === 'string' && spec.id.trim())
      ? spec.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
      : `sched_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const existing = schedules.get(cleanId) || null;
    const mode = VALID_MODES.has(spec.mode) ? spec.mode : (existing?.mode || (spec.intervalSec ? 'interval' : 'once'));
    const prompt = (typeof spec.prompt === 'string' && spec.prompt.trim())
      ? spec.prompt.trim().slice(0, 6000)
      : (existing?.prompt || '');
    if (!prompt) {
      throw new Error('scheduler requires a non-empty prompt (1..6000 chars) to inject when triggered');
    }

    const effectiveWs = (typeof spec.workspace === 'string' && spec.workspace.trim())
      ? spec.workspace.trim()
      : (existing?.workspace || workspace || 'mcp');
    const origin = resolveOriginContext(effectiveWs) || {};

    let convId = typeof spec.conversationId === 'string' ? spec.conversationId.trim() : (existing?.conversationId ?? origin.convId ?? '');
    if (convId === 'root') convId = '';
    let convUrl = typeof spec.conversationUrl === 'string' && spec.conversationUrl.trim()
      ? spec.conversationUrl.trim()
      : (existing?.conversationUrl || origin.conversationUrl || '');
    if (convUrl && !isValidGeminiConversationUrl(convUrl)) {
      throw new Error('conversationUrl must be a https://gemini.google.com/app/<id> or /u/<n>/app/<id> URL');
    }
    const acctPrefix = (typeof origin.accountPrefix === 'string' && /^\/u\/\d+$/.test(origin.accountPrefix))
      ? origin.accountPrefix
      : ((typeof origin.conversationUrl === 'string' && origin.conversationUrl.match(/(\/u\/\d+)\/(?:app|gem)\//)?.[1]) || '');
    if (!convUrl && convId && /^[a-zA-Z0-9_-]{8,64}$/.test(convId)) {
      convUrl = `https://gemini.google.com${acctPrefix}/app/${convId}`;
    } else if (convUrl && acctPrefix && /^https:\/\/gemini\.google\.com\/(?:app|gem)\//.test(convUrl)) {
      convUrl = convUrl.replace(/^https:\/\/gemini\.google\.com\//, `https://gemini.google.com${acctPrefix}/`);
    }
    if (!convId && convUrl) {
      const m = convUrl.match(/\/app\/([a-zA-Z0-9_-]+)/);
      if (m) convId = m[1];
    }

    const connectors = spec.connectors !== undefined
      ? normalizeConnectorList(spec.connectors, getServerName())
      : (existing?.connectors?.length
        ? existing.connectors
        : normalizeConnectorList(origin.connectors?.length ? origin.connectors : [getServerName()], getServerName()));

    const intervalSec = clampInt(spec.intervalSec ?? existing?.intervalSec, MIN_INTERVAL_SEC, 604800, 300);
    const delaySec = spec.delaySec !== undefined
      ? clampInt(spec.delaySec, 1, 604800, 60)
      : (mode === 'interval' ? intervalSec : (['native_job', 'file_ready', 'http_ready', 'probe_exec'].includes(mode) ? 5 : 300));
    const checkEverySec = clampInt(spec.checkEverySec ?? existing?.checkEverySec, MIN_CHECK_SEC, 3600, mode === 'native_job' ? 5 : 15);
    const explicitRunAt = parseTimestampMs(spec.runAt, nowMs);

    const defaultMax = mode === 'once' ? 1 : (['file_ready', 'http_ready'].includes(mode) ? 1 : DEFAULT_MAX_RUNS_INTERVAL);
    const maxRuns = mode === 'once'
      ? 1
      : clampInt(spec.maxRuns ?? existing?.maxRuns, 1, HARD_MAX_RUNS, defaultMax);

    const expiresAtRaw = parseTimestampMs(spec.expiresAt, nowMs);
    const expiresAt = expiresAtRaw
      ? Math.min(nowMs + HARD_MAX_EXPIRES_MS, Math.max(nowMs + 10000, expiresAtRaw))
      : (existing?.expiresAt || (nowMs + DEFAULT_EXPIRES_MS));

    const timeoutSec = spec.timeoutSec !== undefined ? clampInt(spec.timeoutSec, 10, 604800, 3600) : null;
    const timeoutAt = timeoutSec ? (nowMs + timeoutSec * 1000) : (existing?.timeoutAt || null);

    const nextRunAt = explicitRunAt
      ? Math.max(nowMs + 500, explicitRunAt)
      : (nowMs + delaySec * 1000);

    const record = {
      id: cleanId,
      title: (typeof spec.title === 'string' && spec.title.trim()) ? spec.title.trim().slice(0, 160) : (existing?.title || `${mode} (${effectiveWs})`),
      mode,
      status: 'active',
      workspace: effectiveWs,
      prompt,
      connectors,
      conversationId: convId,
      conversationUrl: convUrl,
      autoOpenTab: spec.autoOpenTab !== undefined ? Boolean(spec.autoOpenTab) : (existing?.autoOpenTab ?? true),
      wakePausedAutopilot: spec.wakePausedAutopilot !== undefined ? Boolean(spec.wakePausedAutopilot) : (existing?.wakePausedAutopilot ?? true),
      delaySec,
      intervalSec,
      checkEverySec,
      heartbeatSec: spec.heartbeatSec ? clampInt(spec.heartbeatSec, 60, 86400, 1800) : (existing?.heartbeatSec || null),
      jobIds: Array.isArray(spec.jobIds) ? spec.jobIds.map(String).filter(Boolean).slice(0, 16) : (existing?.jobIds || []),
      watchPath: typeof spec.watchPath === 'string' ? spec.watchPath.trim().slice(0, 260) : (existing?.watchPath || ''),
      minBytes: spec.minBytes !== undefined ? clampInt(spec.minBytes, 1, 2147483647, 1) : (existing?.minBytes || 1),
      requireFreshMtime: spec.requireFreshMtime !== undefined ? Boolean(spec.requireFreshMtime) : (existing?.requireFreshMtime ?? false),
      targetUrl: typeof spec.targetUrl === 'string' ? spec.targetUrl.trim().slice(0, 512) : (existing?.targetUrl || ''),
      probeExecutable: typeof spec.probeExecutable === 'string' ? spec.probeExecutable.trim().slice(0, 64) : (existing?.probeExecutable || ''),
      probeArgs: Array.isArray(spec.probeArgs) ? spec.probeArgs.map(String).slice(0, 32) : (existing?.probeArgs || []),
      expectExitCode: Number.isInteger(spec.expectExitCode) ? spec.expectExitCode : (existing?.expectExitCode ?? 0),
      stopOnReady: spec.stopOnReady !== undefined ? Boolean(spec.stopOnReady) : (existing?.stopOnReady ?? true),
      maxRuns,
      enqueuedCount: spec.resetCount ? 0 : (existing?.enqueuedCount || 0),
      deliveredCount: spec.resetCount ? 0 : (existing?.deliveredCount || 0),
      createdAt: existing?.createdAt || nowMs,
      updatedAt: nowMs,
      nextRunAt,
      expiresAt,
      timeoutAt,
      runTtlMs: spec.runTtlMs ? clampInt(spec.runTtlMs, 60000, 172800000, DEFAULT_RUN_TTL_MS) : DEFAULT_RUN_TTL_MS,
      lastCheckedAt: existing?.lastCheckedAt || 0,
      lastEnqueuedAt: existing?.lastEnqueuedAt || 0,
      lastDeliveredAt: existing?.lastDeliveredAt || 0,
      lastRunId: existing?.lastRunId || null,
      lastConditionSummary: existing?.lastConditionSummary || ''
    };

    if (record.enqueuedCount >= record.maxRuns) {
      record.enqueuedCount = 0;
      record.deliveredCount = 0;
    }

    schedules.set(cleanId, record);
    void persistAsync();
    appendEvent(existing ? 'schedule_updated' : 'schedule_created', {
      scheduleId: cleanId,
      mode: record.mode,
      workspace: record.workspace,
      nextRunAt: record.nextRunAt,
      conversationId: record.conversationId || null,
      connectors: record.connectors
    });
    publish(existing ? 'schedule_updated' : 'schedule_created', {
      summary: `${existing ? 'Updated' : 'Created'} schedule "${record.title}" (${record.mode}, next wake in ${Math.max(1, Math.round((record.nextRunAt - nowMs) / 1000))}s -> ${record.connectors.map(c => '@' + c).join(' ')})`,
      scheduleId: cleanId,
      workspace: record.workspace,
      nextRunAt: record.nextRunAt
    });
    return { ok: true, schedule: { ...record } };
  }

  async function dispatchAction(input = {}, { workspace = 'mcp' } = {}) {
    const action = VALID_ACTIONS.has(input.action) ? input.action : 'list';
    if (action === 'create') {
      return createOrUpdateSchedule(input, { workspace });
    }
    if (action === 'update') {
      if (!input.id || !schedules.has(input.id)) {
        return { ok: false, error: `Schedule not found: ${input.id || '(missing id)'}` };
      }
      return createOrUpdateSchedule(input, { workspace });
    }
    if (action === 'get') {
      const s = schedules.get(String(input.id || ''));
      if (!s) return { ok: false, error: `Schedule not found: ${input.id || ''}` };
      const pending = [...dueRuns.values()].filter(r => r.scheduleId === s.id && (r.status === 'pending' || r.status === 'leased'));
      return { ok: true, schedule: { ...s }, pendingRuns: pending };
    }
    if (action === 'pause') {
      const s = schedules.get(String(input.id || ''));
      if (!s) return { ok: false, error: `Schedule not found: ${input.id || ''}` };
      s.status = 'paused';
      s.updatedAt = now();
      await persistAsync();
      appendEvent('schedule_paused', { scheduleId: s.id });
      return { ok: true, schedule: { ...s } };
    }
    if (action === 'resume') {
      const s = schedules.get(String(input.id || ''));
      if (!s) return { ok: false, error: `Schedule not found: ${input.id || ''}` };
      s.status = 'active';
      s.updatedAt = now();
      if (!s.nextRunAt || s.nextRunAt < now()) {
        s.nextRunAt = now() + Math.max(5, s.mode === 'interval' ? s.intervalSec : (s.checkEverySec || 10)) * 1000;
      }
      await persistAsync();
      appendEvent('schedule_resumed', { scheduleId: s.id, nextRunAt: s.nextRunAt });
      return { ok: true, schedule: { ...s } };
    }
    if (action === 'cancel' || action === 'remove') {
      const id = String(input.id || '');
      const s = schedules.get(id);
      if (!s) return { ok: false, error: `Schedule not found: ${id}` };
      for (const run of dueRuns.values()) {
        if (run.scheduleId === id && (run.status === 'pending' || run.status === 'leased')) {
          run.status = 'cancelled';
        }
      }
      if (action === 'remove') {
        schedules.delete(id);
      } else {
        s.status = 'cancelled';
        s.nextRunAt = null;
        s.updatedAt = now();
      }
      await persistAsync();
      appendEvent(action === 'remove' ? 'schedule_removed' : 'schedule_cancelled', { scheduleId: id });
      publish('schedule_cancelled', { summary: `Cancelled schedule "${s.title || id}"`, scheduleId: id, workspace: s.workspace });
      return { ok: true, id, status: action === 'remove' ? 'removed' : 'cancelled' };
    }
    if (action === 'run_now') {
      const id = String(input.id || '');
      const s = schedules.get(id);
      if (!s) return { ok: false, error: `Schedule not found: ${id}` };
      if (s.status === 'paused' || s.status === 'completed' || s.status === 'waiting_delivery') {
        s.status = 'active';
      }
      const res = await evaluateTick({ forceScheduleId: id, nowMs: now() });
      return { ok: true, triggered: res.triggered || [], schedule: { ...s } };
    }
    if (action === 'tick') {
      return await evaluateTick({ forceConditionCheck: true, nowMs: now() });
    }
    if (action === 'events') {
      return { ok: true, events: readRecentEvents(input.limit || 50) };
    }
    // Default: list
    pruneRuns(now());
    const wsFilter = typeof input.workspaceFilter === 'string' ? input.workspaceFilter.trim().toLowerCase() : '';
    const statusFilter = typeof input.statusFilter === 'string' ? input.statusFilter.trim().toLowerCase() : '';
    const isScheduleDeliverable = (schedId) => {
      const parent = schedules.get(String(schedId || ''));
      return !parent || !['paused', 'cancelled', 'expired'].includes(parent.status);
    };
    const list = [...schedules.values()]
      .filter(s => (!wsFilter || String(s.workspace || '').toLowerCase() === wsFilter) && (!statusFilter || s.status === statusFilter))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const pendingRuns = [...dueRuns.values()].filter(r => (r.status === 'pending' || r.status === 'leased') && isScheduleDeliverable(r.scheduleId));
    return { ok: true, count: list.length, schedules: list, pendingRuns };
  }

  function isScheduleRunnable(schedId) {
    const parent = schedules.get(String(schedId || ''));
    return !parent || !['paused', 'cancelled', 'expired'].includes(parent.status);
  }

  function getDueRunsForTab({ convId = '', tabId = '', tabWs = '', serverNow = now() } = {}) {
    pruneRuns(serverNow);
    const cleanConv = String(convId || '').trim();
    if (cleanConv === 'root') {
      return { dueSchedules: [], nextSchedule: null };
    }
    const cleanWs = String(tabWs || '').trim().toLowerCase();
    const myClaimer = (cleanConv && cleanConv !== 'root') ? cleanConv : (String(tabId || '').trim() || '');
    const matching = [];

    for (const run of dueRuns.values()) {
      if (!isScheduleRunnable(run.scheduleId)) continue;
      if (run.status !== 'pending' && !(run.status === 'leased' && myClaimer && run.leasedBy === myClaimer)) {
        continue;
      }
      if (run.targetConversationId) {
        if (!cleanConv || cleanConv !== run.targetConversationId) continue;
        matching.push(run);
        continue;
      }
      if (!cleanConv) continue;
      if (cleanWs && run.workspace && cleanWs !== String(run.workspace).toLowerCase()) {
        continue;
      }
      matching.push(run);
    }
    matching.sort((a, b) => (a.enqueuedAt || 0) - (b.enqueuedAt || 0));

    // Also compute next upcoming active schedule for this conversation so badge can display countdown
    let nextUpcoming = null;
    for (const s of schedules.values()) {
      if (s.status !== 'active' || !s.nextRunAt) continue;
      if (s.conversationId && cleanConv && cleanConv !== 'root' && s.conversationId !== cleanConv) continue;
      if (!s.conversationId && cleanWs && s.workspace && String(s.workspace).toLowerCase() !== cleanWs) continue;
      if (!nextUpcoming || s.nextRunAt < nextUpcoming.nextRunAt) {
        nextUpcoming = {
          id: s.id,
          title: s.title,
          mode: s.mode,
          nextRunAt: s.nextRunAt,
          inSec: Math.max(0, Math.round((s.nextRunAt - serverNow) / 1000)),
          connectors: s.connectors
        };
      }
    }

    return { dueSchedules: matching.slice(0, 4), nextSchedule: nextUpcoming };
  }

  function getDueSummaryForBackground({ serverNow = now() } = {}) {
    pruneRuns(serverNow);
    const due = [...dueRuns.values()]
      .filter(r => (r.status === 'pending' || r.status === 'leased') && isScheduleRunnable(r.scheduleId))
      .map(r => {
        let allowOpen = r.autoOpenTab !== false;
        if (allowOpen) {
          const prevWindows = Number(r.autoOpenWindows || 0);
          const lastWindowAt = Number(r.lastAutoOpenWindowAt || 0);
          if (prevWindows >= 2 && lastWindowAt > 0 && (serverNow - lastWindowAt) >= 85000) {
            allowOpen = false;
          } else if (!lastWindowAt || (serverNow - lastWindowAt) >= 85000) {
            r.autoOpenWindows = prevWindows + 1;
            r.lastAutoOpenWindowAt = serverNow;
          }
        }
        return {
          runId: r.runId,
          scheduleId: r.scheduleId,
          title: r.title,
          status: r.status,
          workspace: r.workspace,
          targetConversationId: r.targetConversationId || '',
          conversationUrl: r.conversationUrl || '',
          autoOpenTab: allowOpen,
          connectors: r.connectors,
          enqueuedAt: r.enqueuedAt,
          leasedBy: r.leasedBy || null,
          leaseExpiresAt: r.leaseExpiresAt || 0
        };
      });
    const activeUpcoming = [...schedules.values()]
      .filter(s => s.status === 'active' && s.nextRunAt)
      .sort((a, b) => a.nextRunAt - b.nextRunAt)
      .slice(0, 12)
      .map(s => ({
        id: s.id,
        title: s.title,
        mode: s.mode,
        workspace: s.workspace,
        conversationId: s.conversationId || '',
        conversationUrl: s.conversationUrl || '',
        nextRunAt: s.nextRunAt
      }));
    return {
      ok: true,
      serverNow,
      serverName: getServerName(),
      dueCount: due.length,
      dueRuns: due,
      activeSchedules: activeUpcoming
    };
  }

  function ackScheduledRun({ action = 'lease', runId = '', conversationId = '', tabId = '', leaseMs = 60000, error = '' } = {}) {
    const nowMs = now();
    pruneRuns(nowMs);
    const cleanRunId = String(runId || '').trim();
    const run = dueRuns.get(cleanRunId);
    if (!run) return { ok: false, claimed: false, leased: false, reason: 'not_found' };

    const cleanConv = String(conversationId || '').trim().slice(0, 128);
    const cleanTab = String(tabId || '').trim().slice(0, 128);
    const claimer = (cleanConv && cleanConv !== 'root') ? cleanConv : (cleanTab || 'anon');

    if (run.targetConversationId && cleanConv && cleanConv !== 'root' && run.targetConversationId !== cleanConv) {
      return { ok: true, claimed: false, leased: false, reason: 'wrong_conversation', targetConversationId: run.targetConversationId };
    }

    if (action === 'lease') {
      if (run.status === 'completed') {
        return { ok: true, claimed: false, leased: false, reason: 'already_completed' };
      }
      if (run.status === 'cancelled' || run.status === 'expired') {
        return { ok: true, claimed: false, leased: false, reason: `run_${run.status}` };
      }
      if (run.status === 'leased' && run.leasedBy && run.leasedBy !== claimer && run.leaseExpiresAt > nowMs) {
        return { ok: true, claimed: false, leased: false, reason: 'already_leased', leasedBy: run.leasedBy };
      }
      const duration = clampInt(leaseMs, 5000, 180000, 60000);
      run.status = 'leased';
      run.leasedBy = claimer;
      run.leasedTabId = cleanTab || null;
      run.leaseExpiresAt = nowMs + duration;
      run.attempts = (Number(run.attempts) || 0) + 1;
      void persistAsync();
      return { ok: true, claimed: true, leased: true, runId: run.runId, leasedBy: claimer, leaseExpiresAt: run.leaseExpiresAt, run: { ...run } };
    }

    if (action === 'complete') {
      if (run.status === 'completed') {
        return { ok: true, completed: true, alreadyCompleted: true, runId: run.runId };
      }
      if (run.status === 'leased' && run.leasedBy && run.leasedBy !== claimer && run.leaseExpiresAt > nowMs) {
        return { ok: true, completed: false, reason: 'leased_by_other', leasedBy: run.leasedBy };
      }
      run.status = 'completed';
      run.deliveredAt = nowMs;
      run.leasedBy = claimer;
      run.leaseExpiresAt = 0;

      const parent = schedules.get(run.scheduleId);
      if (parent) {
        parent.deliveredCount = (Number(parent.deliveredCount) || 0) + 1;
        parent.lastDeliveredAt = nowMs;
        parent.updatedAt = nowMs;
        if (!parent.conversationId && cleanConv && cleanConv !== 'root') {
          parent.conversationId = cleanConv;
        }
        if (parent.status === 'waiting_delivery' || (parent.deliveredCount >= parent.maxRuns && !parent.nextRunAt)) {
          parent.status = 'completed';
          parent.nextRunAt = null;
        }
      }
      void persistAsync();
      appendEvent('schedule_run_delivered', {
        scheduleId: run.scheduleId,
        runId: run.runId,
        seq: run.seq,
        conversationId: cleanConv || null,
        tabId: cleanTab || null
      });
      publish('schedule_delivered', {
        summary: `Auto-Pilot delivered scheduled run "${run.title}" (#${run.seq}/${run.maxRuns}) to conversation ${cleanConv || claimer}`,
        scheduleId: run.scheduleId,
        runId: run.runId,
        workspace: run.workspace,
        conversationId: cleanConv || null
      });
      return { ok: true, completed: true, runId: run.runId, scheduleStatus: parent?.status || 'unknown' };
    }

    if (action === 'release') {
      if (run.status === 'leased' && (!run.leasedBy || run.leasedBy === claimer)) {
        run.status = 'pending';
        run.leasedBy = null;
        run.leasedTabId = null;
        run.leaseExpiresAt = 0;
        if (error) run.lastError = String(error).slice(0, 300);
        void persistAsync();
        appendEvent('schedule_lease_released', { scheduleId: run.scheduleId, runId: run.runId, error: error ? String(error).slice(0, 200) : undefined });
      }
      return { ok: true, released: true, runId: run.runId };
    }

    return { ok: false, error: `Unsupported schedule ack action: ${action}` };
  }

  loadFromDiskSync();
  const timer = tickIntervalMs > 0 ? setInterval(() => { void evaluateTick().catch(() => {}); }, tickIntervalMs) : null;
  timer?.unref?.();

  async function close() {
    closed = true;
    if (timer) clearInterval(timer);
    await persistChain.catch(() => {});
  }

  return {
    dispatchAction,
    evaluateTick,
    getDueRunsForTab,
    getDueSummaryForBackground,
    ackScheduledRun,
    close
  };
}
