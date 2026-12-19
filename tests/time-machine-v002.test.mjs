import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBridge } from '../bridge.mjs';
import { allocateSameVolumeScratchDir } from '../src/ide/worktree-sandbox.mjs';
import {
  getWorkspaceTimeline,
  undoWorkspaceTurn,
  commitShadowGitVault,
  softTrashFilesSync,
  listTrashSync,
  restoreTrashSync
} from '../src/ide/time-machine.mjs';
import {
  listConversationBindings,
  rebindTunnelSessions,
  enqueueSteerNote,
  inspectTunnelOutputFor429,
  recordQuickTunnel429,
  getQuickTunnelBackoffStatus,
  clearQuickTunnelBackoff
} from '../src/mesh/session-hub.mjs';
import {
  syncExtensionManifests
} from '../scripts/build-extension.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestSecret() {
  return 'a'.repeat(64);
}

test('GLB v0.0.2: Multi-conversation / multi-account shared-project concurrency & conversation_safe Undo', async (t) => {
  const wsRoot = makeTempDir('glb-v002-shared-');
  t.after(() => {
    try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {}
  });

  // Seed initial project files + SQLite DB
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
  fs.mkdirSync(path.join(wsRoot, 'db'), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'src', 'alpha.js'), 'export const alpha = 1;\n', 'utf8');
  fs.writeFileSync(path.join(wsRoot, 'src', 'beta.js'), 'export const beta = 1;\n', 'utf8');
  fs.writeFileSync(path.join(wsRoot, 'src', 'shared.js'), 'export const shared = "v1";\n', 'utf8');
  fs.writeFileSync(path.join(wsRoot, 'db', 'app.sqlite'), 'SQLITE_V1_DATA', 'utf8');

  const bridge = await createBridge({
    root: wsRoot,
    secret: makeTestSecret(),
    jevGate: 'off'
  });
  t.after(() => bridge.close());

  // Bind TWO different conversations across TWO different accounts (/u/0 and /u/1) to the SAME shared workspace!
  const bindA = bridge.bindConversation({
    conversationId: 'conv_alpha',
    account: '/u/0',
    workspace: bridge.activeWorkspace,
    mode: 'inherit',
    origin: 'https://old-tunnel.trycloudflare.com'
  });
  const bindB = bridge.bindConversation({
    conversationId: 'conv_beta',
    account: '/u/1',
    workspace: bridge.activeWorkspace,
    mode: 'inherit',
    origin: 'https://old-tunnel.trycloudflare.com'
  });
  assert.equal(bindA.ok, true);
  assert.equal(bindB.ok, true);
  assert.equal(bindB.sharedConversationsOnWorkspace.length, 2, 'Many-to-one shared workspace binding must hold both conversations');

  // Turn 1 (conv_alpha on /u/0): edits src/alpha.js, creates src/alpha-created.js, and mutates db/app.sqlite via dsh_exec
  await bridge.call(
    'batch_action',
    {
      workspace: bridge.activeWorkspace,
      edits: [{ path: 'src/alpha.js', old_string: 'alpha = 1;', new_string: 'alpha = 999; // mistake!' }],
      files: [{ path: 'src/alpha-created.js', content: 'export const badFile = true;\n' }],
      dsh_exec: {
        executable: 'node',
        args: ['-e', 'require("node:fs").writeFileSync("db/app.sqlite", "SQLITE_CORRUPTED_BY_ALPHA")'],
        workspace: bridge.activeWorkspace
      }
    },
    undefined,
    { sessionId: 'sess-alpha', conversationId: 'conv_alpha', account: '/u/0' }
  );

  // Turn 2 (conv_beta on /u/1 working concurrently in the SAME folder): edits src/beta.js and creates src/beta-feature.js
  await bridge.call(
    'batch_action',
    {
      workspace: bridge.activeWorkspace,
      edits: [{ path: 'src/beta.js', old_string: 'beta = 1;', new_string: 'beta = 42; // valid peer work' }],
      files: [{ path: 'src/beta-feature.js', content: 'export const peerFeature = "keep-me";\n' }]
    },
    undefined,
    { sessionId: 'sess-beta', conversationId: 'conv_beta', account: '/u/1' }
  );

  assert.match(fs.readFileSync(path.join(wsRoot, 'src', 'alpha.js'), 'utf8'), /999/);
  assert.match(fs.readFileSync(path.join(wsRoot, 'src', 'beta.js'), 'utf8'), /42/);
  assert.equal(fs.readFileSync(path.join(wsRoot, 'db', 'app.sqlite'), 'utf8'), 'SQLITE_CORRUPTED_BY_ALPHA');

  // Out-of-band 1-Click Undo for conv_alpha ONLY (mode: conversation_safe)
  const undoAlpha = await bridge.undoWorkspace({
    workspace: bridge.activeWorkspace,
    conversationId: 'conv_alpha',
    account: '/u/0',
    mode: 'conversation_safe'
  });
  assert.equal(undoAlpha.ok, true, `Expected undoAlpha ok, got: ${JSON.stringify(undoAlpha)}`);

  // Verify conv_alpha's file edit, new file, AND dsh_exec SQLite mutation were all rolled back:
  assert.equal(fs.readFileSync(path.join(wsRoot, 'src', 'alpha.js'), 'utf8'), 'export const alpha = 1;\n');
  assert.equal(fs.existsSync(path.join(wsRoot, 'src', 'alpha-created.js')), false, 'Newly created file by conv_alpha moved to soft-trash');
  assert.equal(fs.readFileSync(path.join(wsRoot, 'db', 'app.sqlite'), 'utf8'), 'SQLITE_V1_DATA', 'SQLite DB restored from pre-dsh_exec CAS');

  // Verify conv_beta's concurrent edits in the SAME folder are 100% UNTOUCHED!
  assert.match(fs.readFileSync(path.join(wsRoot, 'src', 'beta.js'), 'utf8'), /beta = 42/);
  assert.equal(fs.existsSync(path.join(wsRoot, 'src', 'beta-feature.js')), true);

  // Verify Soft-Trash quarantined src/alpha-created.js (recoverable!)
  const trash = listTrashSync(wsRoot);
  assert.ok(trash.length >= 1, 'Expected soft-trash entry for undone newly-created file');

  // Verify conv_alpha receives [WORKSPACE ROLLED BACK BY USER] notice on its very next MCP call!
  const nextAlphaCall = await bridge.call(
    'list_dir',
    { workspace: bridge.activeWorkspace },
    undefined,
    { sessionId: 'sess-alpha', conversationId: 'conv_alpha', account: '/u/0' }
  );
  const nextAlphaText = nextAlphaCall.content.map((c) => c.text).join('\n');
  assert.match(nextAlphaText, /WORKSPACE ROLLED BACK BY USER/);

  // Same-file cross-conversation conflict guard:
  // conv_alpha edits src/shared.js -> v2, then conv_beta explicitly overrides claim & edits src/shared.js -> v3
  await bridge.call(
    'batch_action',
    { workspace: bridge.activeWorkspace, edits: [{ path: 'src/shared.js', old_string: '"v1"', new_string: '"v2_alpha"' }] },
    undefined,
    { sessionId: 'sess-alpha', conversationId: 'conv_alpha', account: '/u/0' }
  );
  const alphaSharedTurn = getWorkspaceTimeline(wsRoot, { conversationId: 'conv_alpha', limit: 5 }).turns.find((x) => x.canUndo);
  assert.ok(alphaSharedTurn);

  await bridge.call(
    'batch_action',
    {
      workspace: bridge.activeWorkspace,
      shared_progress: { action: 'claim', files: ['src/shared.js'], force: true },
      edits: [{ path: 'src/shared.js', old_string: '"v2_alpha"', new_string: '"v3_beta"' }]
    },
    undefined,
    { sessionId: 'sess-beta', conversationId: 'conv_beta', account: '/u/1' }
  );

  // Undoing alphaSharedTurn without force must detect conv_beta's post-turn edit on src/shared.js and refuse to clobber!
  const conflictRes = await undoWorkspaceTurn(wsRoot, {
    turnId: alphaSharedTurn.turnId,
    conversationId: 'conv_alpha',
    mode: 'conversation_safe',
    force: false
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.conflict, true);
  assert.equal(fs.readFileSync(path.join(wsRoot, 'src', 'shared.js'), 'utf8'), 'export const shared = "v3_beta";\n');

  // Verify >12 rapid turns never evict the pinned session baseline (no 10-snapshot cliff)
  for (let i = 0; i < 12; i++) {
    await bridge.call(
      'batch_action',
      { workspace: bridge.activeWorkspace, files: [{ path: 'src/rapid.txt', content: `step-${i}\n` }] },
      undefined,
      { sessionId: 'sess-alpha', conversationId: 'conv_alpha', account: '/u/0' }
    );
  }
  const fullTl = getWorkspaceTimeline(wsRoot, { limit: 100 });
  assert.ok(fullTl.turns.some((r) => r.pinned && r.kind === 'baseline'), 'Pinned baseline must survive >10 turns');
});

test('GLB v0.0.2: Per-chat safety modes (read_only & paused), mid-turn steer broadcast, tunnel rebind & 429 backoff', async (t) => {
  const wsRoot = makeTempDir('glb-v002-modes-');
  t.after(() => {
    try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {}
  });
  fs.writeFileSync(path.join(wsRoot, 'notes.txt'), 'hello\n', 'utf8');

  const bridge = await createBridge({
    root: wsRoot,
    secret: makeTestSecret(),
    jevGate: 'off'
  });
  t.after(() => bridge.close());

  // Bind conv_ro as read_only, conv_rw as inherit, and conv_paused as paused on the SAME project
  bridge.bindConversation({ conversationId: 'conv_ro', account: '/u/0', workspace: bridge.activeWorkspace, mode: 'read_only', origin: 'https://a.trycloudflare.com' });
  bridge.bindConversation({ conversationId: 'conv_rw', account: '/u/6', workspace: bridge.activeWorkspace, mode: 'inherit', origin: 'https://a.trycloudflare.com' });
  bridge.bindConversation({ conversationId: 'conv_paused', account: '/u/2', workspace: bridge.activeWorkspace, mode: 'paused' });

  // conv_ro can read_files, but write/edit is rejected!
  const roRead = await bridge.call('read_files', { path: 'notes.txt' }, undefined, { conversationId: 'conv_ro', account: '/u/0' });
  assert.equal(Boolean(roRead.isError), false);

  await assert.rejects(
    () => bridge.call('batch_action', { files: [{ path: 'blocked.txt', content: 'nope' }] }, undefined, { conversationId: 'conv_ro', account: '/u/0' }),
    /READ_ONLY safety mode/
  );

  // Meanwhile conv_rw on the SAME project writes freely!
  await bridge.call('batch_action', { files: [{ path: 'allowed.txt', content: 'ok' }] }, undefined, { conversationId: 'conv_rw', account: '/u/6' });
  assert.equal(fs.readFileSync(path.join(wsRoot, 'allowed.txt'), 'utf8'), 'ok');

  // conv_paused is blocked completely
  await assert.rejects(
    () => bridge.call('list_dir', {}, undefined, { conversationId: 'conv_paused', account: '/u/2' }),
    /PAUSED/
  );

  // Workspace-scoped steer note broadcasts once to EACH active conversation on the shared project!
  enqueueSteerNote(wsRoot, {
    text: 'Team rule: keep public exports backward-compatible',
    scope: 'workspace',
    workspace: bridge.activeWorkspace
  });
  const outRo = await bridge.call('list_dir', {}, undefined, { conversationId: 'conv_ro', account: '/u/0' });
  const outRw = await bridge.call('list_dir', {}, undefined, { conversationId: 'conv_rw', account: '/u/6' });
  assert.match(outRo.content.map((c) => c.text).join('\n'), /LIVE USER STEER.*backward-compatible/);
  assert.match(outRw.content.map((c) => c.text).join('\n'), /LIVE USER STEER.*backward-compatible/);

  // Second call by conv_ro does not re-deliver already consumed broadcast steer
  const outRo2 = await bridge.call('list_dir', {}, undefined, { conversationId: 'conv_ro', account: '/u/0' });
  assert.doesNotMatch(outRo2.content.map((c) => c.text).join('\n'), /backward-compatible/);

  // Tunnel-restart 1-click rebinding migrates all eligible sessions to b.trycloudflare.com
  const rebound = rebindTunnelSessions(wsRoot, {
    oldOrigin: 'https://a.trycloudflare.com',
    newOrigin: 'https://b.trycloudflare.com'
  });
  assert.equal(rebound.ok, true);
  assert.equal(rebound.reboundCount, 3);
  const allBindings = listConversationBindings(wsRoot).bindings;
  assert.equal(allBindings.filter((b) => b.origin === 'https://b.trycloudflare.com').length, 3);

  // Quick-Tunnel HTTP 429 exponential backoff ladder (60 -> 300 -> 900 -> 1800 -> 3600)
  const det = inspectTunnelOutputFor429('ERR failed to request quick Tunnel: 429 Too Many Requests (Retry-After: 120)');
  assert.equal(det.rateLimited, true);
  assert.equal(det.retryAfterSec, 120);
  const b1 = recordQuickTunnel429(wsRoot, { nowMs: 1000 });
  assert.equal(b1.waitSec, 60);
  const b2 = recordQuickTunnel429(wsRoot, { nowMs: 2000 });
  assert.equal(b2.waitSec, 300);
  const stActive = getQuickTunnelBackoffStatus(wsRoot, 5000);
  assert.equal(stActive.skip, true);
  clearQuickTunnelBackoff(wsRoot);
  assert.equal(getQuickTunnelBackoffStatus(wsRoot, 5000).skip, false);

  // Same-volume worktree scratch allocation & Soft-Trash restore
  const scratch = allocateSameVolumeScratchDir(wsRoot, 'mcp-shadow', 'unit1');
  assert.ok(scratch.startsWith(path.join(wsRoot, '.agents', 'worktrees')));

  const trashed = softTrashFilesSync(wsRoot, ['allowed.txt'], { turnId: 'manual-1', reason: 'cleanup' });
  assert.ok(trashed?.trashId);
  assert.equal(fs.existsSync(path.join(wsRoot, 'allowed.txt')), false);
  restoreTrashSync(wsRoot, trashed.trashId);
  assert.equal(fs.readFileSync(path.join(wsRoot, 'allowed.txt'), 'utf8'), 'ok');

  // Verify Shadow Git Vault (.agents/undo.git) commits cleanly with lock-free per-call GIT_INDEX_FILE without touching workspace .git
  const vaultSha = await commitShadowGitVault(wsRoot, ['notes.txt'], '[v0.0.2] verify isolated undo.git');
  assert.equal(fs.existsSync(path.join(wsRoot, '.git')), false, 'Workspace .git must remain untouched');
  if (vaultSha) {
    assert.match(vaultSha, /^[0-9a-f]{12}$/);
    assert.equal(fs.existsSync(path.join(wsRoot, '.agents', 'undo.git', 'HEAD')), true);
  }

  // Firefox MV3 manifest + deterministic 32-char [a-p] Chromium Extension ID
  const extTmp = makeTempDir('glb-ext-');
  t.after(() => { try { fs.rmSync(extTmp, { recursive: true, force: true }); } catch {} });
  fs.mkdirSync(path.join(extTmp, 'chrome-extension'), { recursive: true });
  fs.writeFileSync(path.join(extTmp, 'chrome-extension', 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'GLB Test',
    version: '0.0.2',
    background: { service_worker: 'background.js' }
  }), 'utf8');
  const built = syncExtensionManifests({ rootDir: extTmp, ensureKey: true });
  assert.equal(built.ok, true);
  assert.match(built.extensionId, /^[a-p]{32}$/);
  const builtAgain = syncExtensionManifests({ rootDir: extTmp, ensureKey: true });
  assert.equal(builtAgain.extensionId, built.extensionId, 'Extension ID must be deterministic across runs');
  const ffJson = JSON.parse(fs.readFileSync(built.firefoxManifestPath, 'utf8'));
  assert.deepEqual(ffJson.background, { scripts: ['background.js'] });
  assert.equal(ffJson.browser_specific_settings.gecko.id, 'glb-autopilot@drfox2025.github.io');
});
