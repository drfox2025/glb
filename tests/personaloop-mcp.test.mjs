import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  assertOfflineSafeTarget,
  auditStaticSvgAndHtmlOverlaps,
  dispatchMcpToolCall,
  generateAntigravitySwarmBriefs,
  handleJsonRpcMessage,
  runOfflineDoctor
} from '../src/eval/personaloop-mcp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename), '..');

test('1. Offline target guard blocks external internet URLs while allowing local files, loopback, android:, and godot:', () => {
  assert.equal(assertOfflineSafeTarget('./fixture.html'), './fixture.html');
  assert.equal(assertOfflineSafeTarget('http://127.0.0.1:8288/'), 'http://127.0.0.1:8288/');
  assert.equal(assertOfflineSafeTarget('android:com.android.settings'), 'android:com.android.settings');
  assert.equal(assertOfflineSafeTarget('godot:C:\\Users\\Public\\Projects\\BattlefieldPrototype'), 'godot:C:\\Users\\Public\\Projects\\BattlefieldPrototype');
  assert.equal(assertOfflineSafeTarget('win32:SCE Desktop'), 'win32:SCE Desktop');
  assert.equal(assertOfflineSafeTarget('desktop:GridCraft'), 'desktop:GridCraft');
  assert.throws(() => assertOfflineSafeTarget('https://example.com/login'), /Offline mode blocked external URL/);
});

test('2. JSON-RPC initialize & tools/list expose all 6 offline Antigravity tools and 18 human personas', async () => {
  const initResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'antigravity-ide', version: '1.0' } }
  });
  assert.equal(initResp.result.serverInfo.name, 'personaloop');
  assert.ok(initResp.result.instructions.includes('personaloop_run_agent'));

  const listResp = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listResp.result.tools.length, 7);

  const allAgents = await dispatchMcpToolCall('personaloop_list_agents', {});
  assert.equal(allAgents.ok, true);
  assert.equal(allAgents.count, 18);

  const gamers = await dispatchMcpToolCall('personaloop_list_agents', { profession: 'gamer' });
  assert.equal(gamers.count, 4);
  assert.deepEqual(
    gamers.personas.map(p => p.id).sort(),
    ['gamer_champion', 'gamer_expert', 'gamer_intermediate', 'gamer_newbie']
  );
});

test('3. Stdio MCP subprocess handles both newline JSON-RPC and Content-Length framing cleanly', async () => {
  const runStdioProbe = framingMode =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'src/eval/personaloop-mcp.mjs'), 'mcp'], {
        cwd: __dirname,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let out = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Stdio probe timeout (${framingMode}): ${out}`));
      }, 8000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        out += chunk;
        if (out.includes('"personaloop_audit_overlaps"')) {
          clearTimeout(timer);
          child.kill();
          resolve(out);
        }
      });
      const req1 = JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
      const req2 = JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} });
      if (framingMode === 'content-length') {
        child.stdin.write(`Content-Length: ${Buffer.byteLength(req1)}\r\n\r\n${req1}`);
        child.stdin.write(`Content-Length: ${Buffer.byteLength(req2)}\r\n\r\n${req2}`);
      } else {
        child.stdin.write(`${req1}\n${req2}\n`);
      }
    });

  const nlOut = await runStdioProbe('newline');
  assert.ok(!nlOut.includes('Content-Length:'));
  assert.ok(nlOut.includes('"personaloop_run_agent"'));

  const clOut = await runStdioProbe('content-length');
  assert.ok(clOut.includes('Content-Length:'));
  assert.ok(clOut.includes('"personaloop_run_agent"'));
});

test('4. Zero-overlap SVG & HTML auditor catches colliding labels/bars and passes clean charts', () => {
  const badHtml = `
    <svg viewBox="0 0 400 200">
      <text x="40" y="60" font-size="16">Title Alpha</text>
      <text x="45" y="62" font-size="16">Overlapping Number 99%</text>
      <rect x="100" y="100" width="120" height="24" />
      <text x="110" y="116" font-size="14">Inside Bar Collision</text>
    </svg>`;
  const badRes = auditStaticSvgAndHtmlOverlaps(badHtml, 'bad.html');
  assert.equal(badRes.ok, false);
  assert.ok(badRes.issues.some(i => i.kind === 'svg_text_overlap'));
  assert.ok(badRes.issues.some(i => i.kind === 'svg_text_on_bar_overlap'));

  const cleanHtml = `
    <svg viewBox="0 0 640 220">
      <text x="12" y="64" font-size="14">Champion Tier</text>
      <rect x="180" y="48" width="240" height="20" />
      <text x="432" y="63" font-size="14">96.5 SUS</text>
    </svg>`;
  const cleanRes = auditStaticSvgAndHtmlOverlaps(cleanHtml, 'clean.html');
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.issueCount, 0);
});

test('5. Live offline HTML persona execution + post-session interview + swarm brief generation', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pl-offline-'));
  const htmlPath = path.join(tmpDir, 'offline_app.html');
  await fs.writeFile(
    htmlPath,
    `<!doctype html>
    <html><head><meta charset="utf-8"><title>Offline Test Console</title>
    <style>
      body { font-family: sans-serif; background: #ffffff; color: #000000; padding: 32px; }
      button { background: #000000; color: #ffffff; padding: 12px 22px; font-size: 16px; border: 2px solid #000000; cursor: pointer; }
      input { padding: 10px; font-size: 16px; border: 1px solid #333; margin-right: 12px; }
    </style></head>
    <body>
      <h1>Offline Order Desk</h1>
      <label for="q">Order Code</label>
      <input id="q" placeholder="Enter code" />
      <button id="go" onclick="document.getElementById('out').textContent = 'Submitted: ' + (document.getElementById('q').value || 'OK')">Submit Order</button>
      <p id="out">Ready</p>
    </body></html>`,
    'utf8'
  );

  try {
    const rep = await dispatchMcpToolCall('personaloop_run_agent', {
      target: htmlPath,
      persona: 'officer_elite',
      goal: 'Submit an order code',
      seed: 101,
      maxSteps: 3,
      brain: 'deterministic'
    });
    assert.equal(rep.ok, true);
    assert.equal(rep.persona.id, 'officer_elite');
    assert.equal(rep.offlineBrain.modeUsed, 'deterministic');
    assert.ok(rep.telemetry.susScore > 0);

    const reportAbs = path.resolve(process.cwd(), rep.exports.reportJsonPath);
    const interview = await dispatchMcpToolCall('personaloop_interview_agent', {
      reportPath: reportAbs,
      question: 'How responsive was the order button?'
    });
    assert.equal(interview.ok, true);
    assert.ok(interview.response.length > 15);

    const swarm = generateAntigravitySwarmBriefs({
      target: htmlPath,
      personas: ['officer_elite', 'gamer_champion', 'artist_blue_chip']
    });
    assert.equal(swarm.workerCount, 4); // 3 persona workers + 1 qa-verifier
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('6. Offline doctor confirms Antigravity plugin, skills, and MCP configs are active', async () => {
  const doc = await runOfflineDoctor();
  assert.equal(doc.ok, true);
  assert.equal(doc.antigravityPluginInstalled, true);
  assert.equal(doc.antigravitySkillsInstalled, true);
});

test('7. Resource-Exhaustion Guards: single-flight lock, streaming oversized-asset skip, runaway main-thread breaker & clean stdio exit', async () => {
  const { acquirePersonaLoopSlot, createStreamingStaticServer, runPersonaLoop } = await import('../src/eval/personaloop.mjs');

  let activeCount = 0;
  let peakConcurrency = 0;
  await Promise.all([1, 2, 3].map(async (i) => {
    const release = await acquirePersonaLoopSlot({ label: `test-${i}`, minFreeRamMb: 0 });
    try {
      activeCount++;
      peakConcurrency = Math.max(peakConcurrency, activeCount);
      await new Promise(r => setTimeout(r, 25));
    } finally {
      activeCount--;
      await release();
    }
  }));
  assert.equal(peakConcurrency, 1, 'acquirePersonaLoopSlot must strictly serialize concurrent callers');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pl-resguard-'));
  try {
    await fs.writeFile(
      path.join(tmpDir, 'game.html'),
      `<!doctype html><html><body>
        <button id="actBtn" onclick="const t=performance.now(); while(performance.now()-t<240){} document.getElementById('st').textContent='Clicked'">Start Run</button>
        <div id="st">Idle</div>
        <script>fetch('/heavy.glb').catch(()=>{});</script>
      </body></html>`,
      'utf8'
    );
    await fs.writeFile(path.join(tmpDir, 'heavy.glb'), Buffer.alloc(2 * 1024 * 1024, 7));

    const srv = await createStreamingStaticServer({ resolvedRoot: tmpDir, entryRel: 'game.html', maxAssetMb: 1 });
    try {
      const resp = await fetch(`${srv.url}heavy.glb`);
      assert.equal(resp.status, 413, 'Oversized binary asset must return 413 without buffering');
      assert.equal(srv.stats.skippedHeavyAssetsCount, 1);
    } finally {
      await srv.close();
    }

    const rep = await runPersonaLoop({
      root: tmpDir,
      target: 'game.html',
      persona: 'gamer_newbie',
      maxSteps: 6,
      maxLongTaskBudgetMs: 120,
      maxAssetMb: 1,
      timeScale: 0.02,
      viewport: { width: 800, height: 500 }
    });
    assert.equal(rep.ok, true);
    assert.equal(rep.resourceGuard?.tripped, true, 'Circuit breaker must trip when longTasksTotalMs exceeds budget');
    assert.match(String(rep.resourceGuard?.reason || ''), /main_thread_runaway_stall/);
    assert.equal(rep.telemetry.totalActions, 1);
    assert.ok(rep.resourceGuard.skippedHeavyAssetsCount >= 1);

    const swarm = generateAntigravitySwarmBriefs({ target: 'game.html', personas: ['gamer_newbie', 'gamer_champion'] });
    assert.equal(swarm.executionPolicy, 'serialized_single_browser');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'src/eval/personaloop-mcp.mjs'), 'mcp'], {
      cwd: __dirname,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('MCP server failed to exit after stdin.end()'));
    }, 5000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      assert.equal(code, 0);
      resolve();
    });
    child.stdin.end();
  });
});
