import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBridge } from '../bridge.mjs';
import { startGui } from '../gui-server.mjs';
import {
  scanWorkspaceManifestSync,
  finalizeTimeMachineTurn,
  undoWorkspaceTurn,
  softTrashFilesSync,
  restoreTrashSync,
  resolveJailedTimeMachinePathSync,
  readTurnLedgerSync
} from '../src/ide/time-machine.mjs';
import { syncExtensionManifests } from '../scripts/build-extension.mjs';

const execFileAsync = promisify(execFile);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestSecret() {
  return 'c'.repeat(64);
}

test('BugHunt #1: Truncated pre/post manifest scans (>maxFiles) NEVER falsely delete untouched pre-existing files on Undo', async (t) => {
  const wsRoot = makeTempDir('glb-bh-trunc-');
  t.after(() => { try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {} });

  const oldTime = new Date(Date.now() - 5000);
  for (let i = 0; i < 25; i++) {
    const fp = path.join(wsRoot, `existing_${String(i).padStart(2, '0')}.txt`);
    fs.writeFileSync(fp, `original-${i}\n`, 'utf8');
    fs.utimesSync(fp, oldTime, oldTime);
  }

  const preManifest = scanWorkspaceManifestSync(wsRoot, { storeInCas: true, maxFiles: 10 });
  assert.equal(preManifest._truncated, true);
  assert.equal(Object.keys(preManifest).length, 10);

  const startedAtMs = Date.now();
  fs.writeFileSync(path.join(wsRoot, 'existing_00.txt'), 'mutated-0\n', 'utf8');
  fs.writeFileSync(path.join(wsRoot, 'truly_new_by_exec.txt'), 'created-in-turn\n', 'utf8');

  const preState = Object.create(null);
  for (const [rel, info] of Object.entries(preManifest)) {
    preState[rel] = { exists: true, sha256: info.sha256, size: info.size };
  }

  const rec = await finalizeTimeMachineTurn({
    root: wsRoot,
    turnId: 'tm-trunc-1',
    transactionId: 'tx-trunc-1',
    tool: 'dsh_exec',
    conversationId: 'conv_trunc',
    account: '/u/0',
    sessionId: 's1',
    actor: 'acc:/u/0|conv:conv_trunc',
    startedAt: new Date(startedAtMs).toISOString(),
    startedAtMs,
    fullScan: true,
    preScanTruncated: true,
    preState
  });

  assert.ok(rec, 'Expected turn record');
  assert.deepEqual(rec.touchedFiles, ['existing_00.txt', 'truly_new_by_exec.txt']);

  const undone = await undoWorkspaceTurn(wsRoot, { turnId: 'tm-trunc-1', mode: 'conversation_safe' });
  assert.equal(undone.ok, true);
  assert.equal(fs.readFileSync(path.join(wsRoot, 'existing_00.txt'), 'utf8'), 'original-0\n');
  assert.equal(fs.existsSync(path.join(wsRoot, 'truly_new_by_exec.txt')), false);
  for (let i = 10; i < 25; i++) {
    const fp = path.join(wsRoot, `existing_${String(i).padStart(2, '0')}.txt`);
    assert.equal(fs.existsSync(fp), true, `Untouched pre-existing file existing_${i} must NEVER be deleted on Undo`);
  }
});

test('BugHunt #2: Symlink / Junction jail escape blocked during Undo and Soft-Trash Restore', async (t) => {
  const wsRoot = makeTempDir('glb-bh-jail-');
  const outsideDir = makeTempDir('glb-bh-outside-');
  t.after(() => {
    try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(outsideDir, { recursive: true, force: true }); } catch {}
  });

  fs.mkdirSync(path.join(wsRoot, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'sub', 'target.txt'), 'safe-v1\n', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'target.txt'), 'OUTSIDE_DO_NOT_TOUCH\n', 'utf8');

  const trashed = softTrashFilesSync(wsRoot, ['sub/target.txt'], { turnId: 'tm-jail' });
  assert.ok(trashed?.trashId);

  fs.rmSync(path.join(wsRoot, 'sub'), { recursive: true, force: true });
  fs.symlinkSync(outsideDir, path.join(wsRoot, 'sub'), process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(() => resolveJailedTimeMachinePathSync(wsRoot, 'sub/target.txt'), /Symlink\/junction denied|escapes/);
  assert.throws(() => restoreTrashSync(wsRoot, trashed.trashId), /Symlink\/junction denied|escapes/);
  assert.equal(fs.readFileSync(path.join(outsideDir, 'target.txt'), 'utf8'), 'OUTSIDE_DO_NOT_TOUCH\n');
});

test('BugHunt #3 & #7: Drive-by web CSRF (text/plain & cross-site) blocked on /api/autopilot/{steer,undo,bind}, while Firefox moz-extension:// & JSON work', async (t) => {
  const wsRoot = makeTempDir('glb-bh-csrf-');
  t.after(() => { try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {} });

  const bridge = await createBridge({ root: wsRoot, secret: makeTestSecret(), home: null, jevGate: 'off' });
  const gui = await startGui({ bridge, getUrl: () => 'https://demo.trycloudflare.com/mcp/' + makeTestSecret(), port: 0 });
  t.after(async () => { await gui.close(); await bridge.close(); });

  const evilOriginRes = await fetch(`${gui.url}/api/autopilot/steer`, {
    method: 'POST',
    headers: { Origin: 'https://evil-attacker.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'injected', scope: 'global' })
  });
  assert.equal(evilOriginRes.status, 403);

  const textPlainCsrf = await fetch(`${gui.url}/api/autopilot/steer`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ text: 'injected-via-simple-post', scope: 'global' })
  });
  assert.ok([403, 415].includes(textPlainCsrf.status), `Expected 403 or 415, got ${textPlainCsrf.status}`);

  const textPlainSameHost = await fetch(`${gui.url}/api/autopilot/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ mode: 'full_workspace' })
  });
  assert.equal(textPlainSameHost.status, 415, 'Must reject non-JSON Content-Type to force CORS preflight');

  const mozSteer = await fetch(`${gui.url}/api/autopilot/steer`, {
    method: 'POST',
    headers: { Origin: 'moz-extension://12345678-aaaa-bbbb-cccc-1234567890ab', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Valid Firefox pill steer', scope: 'conversation', conversationId: 'conv_ff' })
  });
  assert.equal(mozSteer.status, 200);
  const mozNudge = await fetch(`${gui.url}/api/autopilot/nudge?conv=conv_ff&omitDataUri=1`, {
    headers: { Origin: 'moz-extension://12345678-aaaa-bbbb-cccc-1234567890ab' }
  });
  assert.equal(mozNudge.status, 200);

  const extTmp = makeTempDir('glb-ff-perm-');
  t.after(() => { try { fs.rmSync(extTmp, { recursive: true, force: true }); } catch {} });
  fs.mkdirSync(path.join(extTmp, 'chrome-extension'), { recursive: true });
  fs.writeFileSync(path.join(extTmp, 'chrome-extension', 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'GLB FF Perm Test',
    version: '0.0.2',
    permissions: ['storage', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess'],
    background: { service_worker: 'background.js' }
  }), 'utf8');
  const built = syncExtensionManifests({ rootDir: extTmp });
  const ff = JSON.parse(fs.readFileSync(built.firefoxManifestPath, 'utf8'));
  assert.equal(ff.permissions.includes('declarativeNetRequestWithHostAccess'), false);
  assert.equal(ff.permissions.includes('declarativeNetRequest'), true);
});

test('BugHunt #5, #6 & #9: Simultaneous first-turn writes never cross-contaminate touchedFiles, ledger lock prevents clobber, and live hq-cli undo works', async (t) => {
  const wsRoot = makeTempDir('glb-bh-livecli-');
  t.after(() => { try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {} });
  fs.writeFileSync(path.join(wsRoot, 'a.txt'), 'a-v1\n', 'utf8');
  fs.writeFileSync(path.join(wsRoot, 'b.txt'), 'b-v1\n', 'utf8');

  const secret = makeTestSecret();
  const bridge = await createBridge({ root: wsRoot, secret, home: null, jevGate: 'off' });
  await bridge.listen(0);
  const gui = await startGui({ bridge, getUrl: () => `${bridge.url}/mcp/${secret}`, port: 0 });
  t.after(async () => { await gui.close(); await bridge.close(); });

  const mcpRpc = async (query, toolName, toolArgs) => {
    const res = await fetch(`${bridge.url}/mcp/${secret}?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: toolArgs } })
    });
    assert.equal(res.status, 200);
    return await res.json();
  };

  await Promise.all([
    mcpRpc('conv=chat_u0&acct=/u/0', 'write_file', { path: 'a.txt', content: 'a-v2-wrong\n' }),
    mcpRpc('conv=chat_u1&acct=/u/1', 'write_file', { path: 'b.txt', content: 'b-v2-good\n' })
  ]);

  assert.equal(fs.readFileSync(path.join(wsRoot, 'a.txt'), 'utf8'), 'a-v2-wrong\n');
  assert.equal(fs.readFileSync(path.join(wsRoot, 'b.txt'), 'utf8'), 'b-v2-good\n');

  const cliPath = fileURLToPath(new URL('../hq-cli.mjs', import.meta.url));
  const { stdout: tlRaw } = await execFileAsync(process.execPath, [cliPath, 'timeline', '--url', gui.url, '--conv', 'chat_u0']);
  const tlJson = JSON.parse(tlRaw);
  assert.equal(tlJson.ok, true);
  assert.equal(tlJson.source, 'live_api');
  const u0Turn = tlJson.turns.find((x) => x.conversationId === 'chat_u0' && x.canUndo);
  assert.ok(u0Turn);
  assert.deepEqual(u0Turn.touchedFiles, ['a.txt'], 'Simultaneous first-turn write by chat_u0 must NEVER sweep chat_u1 b.txt');

  const [{ stdout: undoRaw }] = await Promise.all([
    execFileAsync(process.execPath, [cliPath, 'undo', '--url', gui.url, '--conv', 'chat_u0']),
    mcpRpc('conv=chat_u1&acct=/u/1', 'write_file', { path: 'c.txt', content: 'c-concurrent\n' })
  ]);
  const undoJson = JSON.parse(undoRaw);
  assert.equal(undoJson.ok, true);
  assert.equal(undoJson.source, 'live_api');
  assert.equal(fs.readFileSync(path.join(wsRoot, 'a.txt'), 'utf8'), 'a-v1\n');
  assert.equal(fs.readFileSync(path.join(wsRoot, 'b.txt'), 'utf8'), 'b-v2-good\n');
  assert.equal(fs.readFileSync(path.join(wsRoot, 'c.txt'), 'utf8'), 'c-concurrent\n');

  const ledger = readTurnLedgerSync(wsRoot);
  assert.ok(ledger.some((r) => r.conversationId === 'chat_u1' && r.touchedFiles?.includes('c.txt')));
});

test('Bug 5: Edge scanner probe classifier & weighted 429 ban rate limiter', async () => {
  const { isScannerProbePath, createAuthRateLimiter } = await import('../src/security/http-guard.mjs');
  for (const [method, url] of [
    ['GET', '/.env'],
    ['GET', '/.env.production'],
    ['GET', '/.git/config'],
    ['GET', '/phpinfo.php'],
    ['GET', '/media/.env'],
    ['GET', '/(X(A))/a:test'],
    ['POST', '/'],
  ]) {
    assert.equal(isScannerProbePath(url, method), true, `Expected scanner probe: ${method} ${url}`);
  }
  for (const [method, url] of [
    ['GET', '/'],
    ['GET', '/health'],
    ['POST', '/mcp/secret123'],
    ['GET', '/media/renders/hero.png'],
    ['GET', '/.well-known/oauth-protected-resource'],
  ]) {
    assert.equal(isScannerProbePath(url, method), false, `Expected benign path: ${method} ${url}`);
  }

  let clock = 1000000;
  const lim = createAuthRateLimiter({ maxFailures: 12, windowMs: 60000, banMs: 900000, now: () => clock });
  assert.equal(lim.isBlocked('198.51.100.7'), false);
  lim.recordFailure('198.51.100.7', 4);
  lim.recordFailure('198.51.100.7', 4);
  assert.equal(lim.isBlocked('198.51.100.7'), false);
  lim.recordFailure('198.51.100.7', 4);
  assert.equal(lim.isBlocked('198.51.100.7'), true);
  assert.ok(lim.retryAfterSec('198.51.100.7') >= 899);
  clock += 901000;
  assert.equal(lim.isBlocked('198.51.100.7'), false);
});

