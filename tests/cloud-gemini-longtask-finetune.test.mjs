import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createBridge } from '../bridge.mjs';
import { modulateSessionSkills, clearSessionSkills, COLD_SKILL_EVICT_TURNS } from '../src/ide/ide-subagents.mjs';
import { createLongTaskScheduler } from '../src/mesh/long-task-scheduler.mjs';
import { warmLocalWorkspaceMetaAsync } from '../src/mesh/hq-controller.mjs';
import { readWorkspaceModulationContext } from '../src/mesh/smart-planner-catalog.mjs';
import { MAX_WS_SESSIONS, closeAllWsSessions } from '../src/infra/ws-cursor-pool.mjs';

const decodeMcp = (res) => JSON.parse(res.content[0].text.split('\n\n---\nFOLLOW_UP_REQUIRED ')[0]);

async function makeBridgeFixture(t, envOverrides = {}) {
  const savedEnv = {};
  for (const [k, v] of Object.entries(envOverrides)) {
    savedEnv[k] = process.env[k];
    process.env[k] = String(v);
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glb-cloud-longtask-'));
  const secret = 'd'.repeat(64);
  const bridge = await createBridge({
    root,
    secret,
    home: null,
    approvalPolicy: 'auto',
    approval: async () => true
  });
  await bridge.listen(0);
  t.after(async () => {
    await bridge.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  return { root, secret, bridge };
}

test('Cloud Gemini ?profile=slim honors 9-tool schema diet under User-Agent: Google and supports 1-call restore_tools', async (t) => {
  const { secret, bridge } = await makeBridgeFixture(t);
  const mcpEndpoint = `${bridge.url}/mcp/${secret}?profile=slim`;

  const initRes = await fetch(mcpEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Google-Cloud-Gemini/1.0'
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'Google', version: '1.0' }
      }
    })
  });
  assert.equal(initRes.status, 200);
  assert.ok(initRes.headers.get('mcp-session-id'));

  const listRes = await fetch(mcpEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Google-Cloud-Gemini/1.0'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  const toolNames = listJson.result.tools.map((x) => x.name).sort();
  assert.deepEqual(toolNames, [
    'batch_action',
    'dsh_exec',
    'dsh_ptc',
    'harness_skills',
    'native_job_status',
    'read_files',
    'task_checkpoint',
    'task_follow_up',
    'workspace_bootstrap'
  ]);

  await bridge.call('batch_action', {
    economizer: { action: 'restore_tools', tools: ['verify_artifact'] }
  });
  const listAfterRestore = await (await fetch(mcpEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Google-Cloud-Gemini/1.0'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })
  })).json();
  assert.ok(listAfterRestore.result.tools.some((x) => x.name === 'verify_artifact'));
});

test('Per-conversation context budget isolation, auto-compaction CONTINUATION_BRIEF, and Smart-Planner v3.1 bootstrap recovery', async (t) => {
  const { root, bridge } = await makeBridgeFixture(t, { BRIDGE_AUTO_COMPACT_BYTES: '36000' });
  await fs.writeFile(path.join(root, 'big.txt'), 'X'.repeat(40000), 'utf8');

  const r1 = decodeMcp(await bridge.call('read_files', { paths: ['big.txt'], max_chars: 16000, max_total_chars: 32000 }, undefined, { sessionId: 'sess-alpha', conversationId: 'conv-alpha' }));
  const r2 = decodeMcp(await bridge.call('read_files', { paths: ['big.txt'], start_line: 1, max_chars: 16000, max_total_chars: 32000 }, undefined, { sessionId: 'sess-alpha', conversationId: 'conv-alpha' }));
  const r3 = decodeMcp(await bridge.call('read_files', { paths: ['big.txt'], start_line: 1, max_chars: 16000, max_total_chars: 32000 }, undefined, { sessionId: 'sess-alpha', conversationId: 'conv-alpha' }));
  assert.ok(r1._autoCompacted || r2._autoCompacted || r3._autoCompacted, 'Expected Conversation A to auto-compact');

  await fs.writeFile(path.join(root, 'small.txt'), 'hello world\n', 'utf8');
  const resB = decodeMcp(
    await bridge.call('read_files', { paths: ['small.txt'] }, undefined, { sessionId: 'sess-beta', conversationId: 'conv-beta' })
  );
  assert.equal(resB._handoffWarning, undefined);
  assert.equal(resB._autoCompacted, undefined);

  const boot = decodeMcp(
    await bridge.call('workspace_bootstrap', { compact: true }, undefined, { sessionId: 'sess-resume', conversationId: 'conv-resume' })
  );
  assert.ok(boot.continuationBrief && boot.continuationBrief.includes('auto_context_compaction'));
  assert.equal(boot.skillLibrary?.alwaysOnRouter?.version, '3.1');
  assert.ok(boot.skillLibrary?.suggestedForConversation);
});

test('Session-scoped follow_up completion succeeds while another peer conversation runs a background job + multi-job native_job_status', async (t) => {
  const { bridge } = await makeBridgeFixture(t);

  const peerJob1 = decodeMcp(
    await bridge.call(
      'dsh_exec',
      { executable: 'node', background: true, args: ['-e', 'setTimeout(() => console.log("peer1"), 700)'] },
      undefined,
      { sessionId: 'peer-sess-b', conversationId: 'conv-peer-b' }
    )
  );
  const peerJob2 = decodeMcp(
    await bridge.call(
      'dsh_exec',
      { executable: 'node', background: true, args: ['-e', 'setTimeout(() => console.log("peer2"), 800)'] },
      undefined,
      { sessionId: 'peer-sess-b', conversationId: 'conv-peer-b' }
    )
  );
  assert.equal(peerJob1.status, 'running');
  assert.equal(peerJob2.status, 'running');

  const cloudBatch = decodeMcp(
    await bridge.call(
      'batch_action',
      {
        files: [{ path: 'session-a.txt', content: 'done\n' }],
        follow_up: {
          followUpId: 'active',
          status: 'completed',
          summary: 'Cloud Session A finished cleanly',
          verification: 'Verified session-a.txt written'
        }
      },
      undefined,
      { sessionId: 'cloud-sess-a', conversationId: 'conv-cloud-a' }
    )
  );
  assert.equal(cloudBatch.follow_up?.status, 'completed');

  const multiStatus = decodeMcp(
    await bridge.call(
      'native_job_status',
      { jobIds: [peerJob1.jobId, peerJob2.jobId], waitAll: true, waitMs: 5000 },
      undefined,
      { sessionId: 'peer-sess-b', conversationId: 'conv-peer-b' }
    )
  );
  assert.equal(multiStatus.total, 2);
  assert.equal(multiStatus.runningCount, 0);
  assert.equal(multiStatus.terminalCount, 2);
});

test('Closed-loop Smart-Planner v3.1 modulateSessionSkills evicts cold skills, scheduler filters paused runs + preserves /u/N & plan_continue, and HQ async cache works', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'glb-mod-sched-'));
  let sched = null;
  t.after(async () => {
    if (sched) await sched.close();
    clearSessionSkills('test-mod-sess');
    closeAllWsSessions();
    await new Promise((r) => setTimeout(r, 40));
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });

  assert.equal(COLD_SKILL_EVICT_TURNS, 3);
  const t1 = modulateSessionSkills({ sessionId: 'test-mod-sess', recommended: ['blender', '3D-texture'], phase: 'implement' });
  assert.deepEqual(t1.workingSet, ['blender', '3D-texture']);
  modulateSessionSkills({ sessionId: 'test-mod-sess', recommended: ['ponytail'], phase: 'implement' });
  modulateSessionSkills({ sessionId: 'test-mod-sess', recommended: ['ponytail'], phase: 'verify', promotedGates: ['jev-notary'] });
  const t4 = modulateSessionSkills({ sessionId: 'test-mod-sess', recommended: ['ponytail'], phase: 'verify', promotedGates: ['jev-notary'] });
  assert.ok(t4.autoEvicted.includes('blender') && t4.autoEvicted.includes('3D-texture'));
  assert.ok(!t4.workingSet.includes('blender'));

  await fs.writeFile(path.join(tmpDir, 'TASK_PLAN.md'), '# Plan\n- [x] Done\n- [ ] Remaining\n', 'utf8');
  let fakeNow = 1_700_000_000_000;
  sched = createLongTaskScheduler({
    stateDir: tmpDir,
    now: () => fakeNow,
    getServerName: () => 'Local MCP',
    resolveWorkspaceRoot: () => tmpDir,
    resolveOriginContext: () => ({
      convId: 'c_abc123456789',
      conversationUrl: 'https://gemini.google.com/u/2/app/c_abc123456789'
    }),
    tickIntervalMs: 60000
  });

  const created = await sched.dispatchAction({
    action: 'create',
    id: 'plan_cont_1',
    mode: 'plan_continue',
    delaySec: 5,
    prompt: 'Continue next unchecked item'
  });
  assert.equal(created.ok, true);
  assert.equal(created.schedule.conversationUrl, 'https://gemini.google.com/u/2/app/c_abc123456789');

  fakeNow += 10_000;
  const tickRes = await sched.dispatchAction({ action: 'tick' });
  assert.equal(tickRes.triggered.length, 1);
  assert.equal(sched.getDueSummaryForBackground({ serverNow: fakeNow }).dueCount, 1);

  await sched.dispatchAction({ action: 'pause', id: 'plan_cont_1' });
  assert.equal(sched.getDueSummaryForBackground({ serverNow: fakeNow }).dueCount, 0);
  assert.equal(sched.getDueRunsForTab({ convId: 'c_abc123456789', serverNow: fakeNow }).dueSchedules.length, 0);

  const meta = await warmLocalWorkspaceMetaAsync({ sample: tmpDir });
  assert.equal(meta.sample.existsOnDisk, true);
  assert.equal(MAX_WS_SESSIONS, 16);

  // Completed - [x] **WBS-1** [DO]: lines must return clean H0 '' modulation context (zero stale-topic leakage)
  await fs.writeFile(
    path.join(tmpDir, 'TASK_PLAN.md'),
    '# Task Plan\n- [x] **WBS-1** [DO]: Collect & rig 3D characters\n- [x] **WBS-2** [CHECK]: Verify all gates\n',
    'utf8'
  );
  assert.equal(readWorkspaceModulationContext(tmpDir, { ttlMs: 0 }), '');
});
