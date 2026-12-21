import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquireInterProcessLock,
  createBridgeFreezeTracker
} from '../mcp-autostart-daemon.mjs';
import {
  beginTimeMachineTurnAsync,
  finalizeTimeMachineTurn,
  readTurnLedgerAsync,
  undoWorkspaceTurn
} from '../src/ide/time-machine.mjs';

test('acquireInterProcessLock enforces mutual exclusion, reclaims stale dead-PID lock, and releases cleanly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-lock-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const lockPath = path.join(dir, 'reconcile.lock');

  const release1 = await acquireInterProcessLock(lockPath, { waitMs: 500, reason: 'holder-1' });
  assert.equal(typeof release1, 'function');

  // Second contender must fail while active PID holds lock
  const contender = await acquireInterProcessLock(lockPath, { waitMs: 120, pollMs: 30, reason: 'holder-2' });
  assert.equal(contender, null);

  release1();
  assert.equal(fs.existsSync(lockPath), false);

  // Dead PID lock must be reclaimed immediately
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'dead', startedAt: Date.now(), reason: 'crashed' }), 'utf8');
  const release3 = await acquireInterProcessLock(lockPath, { waitMs: 300, pollMs: 25, reason: 'reclaimer' });
  assert.equal(typeof release3, 'function');
  release3();
  assert.equal(fs.existsSync(lockPath), false);

  // Stale timestamp lock (even if PID alive) must be reclaimed
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'stale', startedAt: Date.now() - 120_000, reason: 'hung' }), 'utf8');
  const release4 = await acquireInterProcessLock(lockPath, { staleMs: 5000, waitMs: 300, pollMs: 25, reason: 'stale-reclaim' });
  assert.equal(typeof release4, 'function');
  release4();
  assert.equal(fs.existsSync(lockPath), false);
});

test('createBridgeFreezeTracker triggers recycle on 6th consecutive tick, enforces 10m cooldown, and resets on healthy', () => {
  const tracker = createBridgeFreezeTracker({ threshold: 6, cooldownMs: 10 * 60 * 1000 });
  const t0 = 1_000_000;

  for (let i = 1; i <= 5; i++) {
    const d = tracker.recordUnresponsive(t0 + i * 30_000);
    assert.equal(d.shouldRecycleChild, false);
    assert.equal(d.consecutiveRecovering, i);
    assert.equal(d.reason, 'below_threshold');
  }

  // Healthy tick resets counter
  tracker.recordHealthy();
  assert.equal(tracker.getState().consecutiveRecovering, 0);

  for (let i = 1; i <= 5; i++) {
    const d = tracker.recordUnresponsive(t0 + 300_000 + i * 30_000);
    assert.equal(d.shouldRecycleChild, false);
  }
  const sixth = tracker.recordUnresponsive(t0 + 300_000 + 6 * 30_000);
  assert.equal(sixth.shouldRecycleChild, true);
  assert.equal(sixth.totalHeals, 1);

  // Next 6 consecutive failures within 10m cooldown must NOT trigger another recycle
  for (let i = 1; i <= 7; i++) {
    const d = tracker.recordUnresponsive(t0 + 500_000 + i * 30_000);
    assert.equal(d.shouldRecycleChild, false);
    assert.equal(d.reason, 'cooldown');
  }

  // After cooldown elapses, next unresponsive tick triggers recycle
  const postCooldown = tracker.recordUnresponsive(t0 + 480_000 + 10 * 60 * 1000 + 1000);
  assert.equal(postCooldown.shouldRecycleChild, true);
  assert.equal(postCooldown.totalHeals, 2);
});

test('beginTimeMachineTurnAsync + finalizeTimeMachineTurn stay non-blocking, deduplicate baselines, and preserve conversation_safe undo', async (t) => {
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-async-'));
  t.after(() => { try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch {} });

  // Seed 240 files across subdirectories
  for (let d = 0; d < 6; d++) {
    const sub = path.join(wsRoot, `mod${d}`);
    fs.mkdirSync(sub, { recursive: true });
    for (let f = 0; f < 40; f++) {
      fs.writeFileSync(path.join(sub, `file_${f}.js`), `export const v_${d}_${f} = ${f};\n`, 'utf8');
    }
  }

  // Start 50ms event-loop heartbeat probe
  let maxDriftMs = 0;
  let lastTick = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const drift = now - lastTick - 50;
    if (drift > maxDriftMs) maxDriftMs = drift;
    lastTick = now;
  }, 50);

  try {
    // Launch 4 concurrent turns for the same new actor -> must deduplicate baseline to 1 record
    const turns = await Promise.all([1, 2, 3, 4].map(() =>
      beginTimeMachineTurnAsync(wsRoot, {
        tool: 'batch_action',
        conversationId: 'conv_dedup',
        account: '/u/0',
        knownTargetPaths: ['mod0/file_0.js'],
        fullScan: true
      })
    ));

    const ledgerAfterBegin = await readTurnLedgerAsync(wsRoot);
    const baselines = ledgerAfterBegin.filter((r) => r.kind === 'baseline');
    assert.equal(baselines.length, 1, 'Concurrent initial turns must deduplicate baseline creation');

    // Mutate one file and create one new file
    fs.writeFileSync(path.join(wsRoot, 'mod0', 'file_0.js'), 'export const v_0_0 = 999;\n', 'utf8');
    fs.writeFileSync(path.join(wsRoot, 'mod0', 'created.js'), 'export const created = true;\n', 'utf8');

    const finalized = await finalizeTimeMachineTurn(turns[0], { summary: 'async test turn' });
    assert.ok(finalized);
    assert.deepEqual(finalized.touchedFiles.sort(), ['mod0/created.js', 'mod0/file_0.js']);

    const undoRes = await undoWorkspaceTurn(wsRoot, {
      turnId: finalized.turnId,
      mode: 'conversation_safe'
    });
    assert.equal(undoRes.ok, true);
    assert.equal(fs.readFileSync(path.join(wsRoot, 'mod0', 'file_0.js'), 'utf8'), 'export const v_0_0 = 0;\n');
    assert.equal(fs.existsSync(path.join(wsRoot, 'mod0', 'created.js')), false);
  } finally {
    clearInterval(timer);
  }

  assert.ok(maxDriftMs < 250, `Expected max event-loop drift < 250ms during async scan/finalize, got ${maxDriftMs}ms`);
});
