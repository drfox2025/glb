import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function resolveInfraModule(name) {
  const srcCand = path.join(projectRoot, 'src', 'infra', name);
  if (fs.existsSync(srcCand)) return srcCand;
  return path.join(projectRoot, name);
}

test('Stage 5 mcp-host-guard: live PEB cmdline/cwd extraction, CPU affinity/priority/EmptyWorkingSet apply, safe child reaping, and modifier/supervisor probes', async () => {
  delete process.env.MCP_DISABLE_RUST_HOST_GUARD;
  const rustMod = await import(pathToFileURL(resolveInfraModule('rust-host-guard.mjs')).href);
  const hgMod = await import(pathToFileURL(resolveInfraModule('host-resource-guard.mjs')).href);

  const bin = rustMod.resolveRustHostGuardBin();
  assert.ok(bin && fs.existsSync(bin), `Expected mcp-host-guard.exe binary, got: ${bin}`);
  assert.equal(await rustMod.prewarmRustHostGuardDaemon(), true);

  const dummyLaya = spawn(
    process.execPath,
    ['-e', '/* stage5-laya-agent server.mjs */ const buf = Buffer.alloc(8 * 1024 * 1024, 7); setInterval(() => { buf[0] ^= 1; }, 60000);'],
    { cwd: projectRoot, windowsHide: true, stdio: 'ignore' }
  );
  const dummyReap = spawn(
    process.execPath,
    ['-e', '/* stage5-disposable-sidecar */ setInterval(() => {}, 60000);'],
    { cwd: projectRoot, windowsHide: true, stdio: 'ignore' }
  );

  try {
    await new Promise((r) => setTimeout(r, 150));

    // 1. Live snapshot + PEB command-line & cwd verification + host memory telemetry
    const snap = await rustMod.runRustHostSnapshot();
    assert.ok(snap && snap.ok, 'Expected valid snapshot from mcp-host-guard');
    assert.equal(snap.logicalCpus, os.cpus().length);
    assert.ok(snap.system.totalPhysMb > 512, `Expected totalPhysMb > 512, got ${snap.system?.totalPhysMb}`);
    assert.ok(snap.system.availPhysMb > 0);
    assert.ok(snap.system.memoryLoadPct > 0 && snap.system.memoryLoadPct <= 100);

    const foundDummy = snap.processes.find((p) => p.pid === dummyLaya.pid);
    assert.ok(foundDummy, `Expected dummyLaya pid=${dummyLaya.pid} in Win32 Toolhelp32 snapshot`);
    assert.ok(foundDummy.cmdline.includes('stage5-laya-agent') && foundDummy.cmdline.includes('server.mjs'), foundDummy.cmdline);
    assert.ok(foundDummy.rssMb >= 1, `Expected rssMb >= 1, got ${foundDummy.rssMb}`);
    assert.ok(foundDummy.createTimeSec > 1700000000, `Expected Unix epoch createTimeSec, got ${foundDummy.createTimeSec}`);

    // 2. Live apply: CPU affinity, BELOW_NORMAL priority, K32EmptyWorkingSet, and safe disposable child termination
    const expectedAffinity = hgMod.computeLayaCpuAffinity(os.cpus().length);
    const applied = await rustMod.runRustHostApply({
      layaTargets: [
        {
          pid: dummyLaya.pid,
          affinity: expectedAffinity,
          belowNormal: true,
          trimWorkingSet: true
        }
      ],
      languageServerBoostPids: [],
      reapTargets: [
        {
          pid: dummyReap.pid,
          reason: 'superseded_sidecar:stage5_test'
        }
      ]
    });
    assert.ok(applied, 'Expected apply result');
    const throttled = applied.throttledLaya.find((t) => t.pid === dummyLaya.pid);
    assert.ok(throttled, 'Expected dummyLaya in throttledLaya');
    assert.deepEqual([...throttled.affinity].sort((a, b) => a - b), [...expectedAffinity].sort((a, b) => a - b));
    assert.ok(applied.reaped.some((r) => r.pid === dummyReap.pid && r.reason === 'superseded_sidecar:stage5_test'));

    // Wait briefly and confirm dummyReap exited while dummyLaya remains alive
    await new Promise((r) => setTimeout(r, 80));
    assert.notEqual(dummyReap.exitCode, null, 'Expected dummyReap to be terminated by TerminateProcess');
    assert.equal(dummyLaya.exitCode, null, 'Expected dummyLaya to remain alive after throttling');

    // 3. Win32 stuck-modifier dry-run & supervisor probe
    const modCheck = await rustMod.runRustCheckModifiers({ minIdleMs: 1500, dryRun: true });
    assert.equal(modCheck?.ok, true);
    assert.ok(Array.isArray(modCheck.stuck));

    const supProbe = await rustMod.runRustSupervisorProbe({ recycle: false });
    assert.equal(supProbe?.ok, true);
    assert.equal(typeof supProbe.supervisorRunning, 'boolean');
    assert.ok(Array.isArray(supProbe.supervisorPids));

    // 4. Zero-Python runHostResourceGuard succeeds even when detectHostPython & execFileAsync are omitted!
    const zeroPythonRes = await hgMod.runHostResourceGuard({ reason: 'zero-python-test' });
    assert.equal(zeroPythonRes.ok, true);
    assert.ok(zeroPythonRes.throttledLaya.some((t) => t.pid === dummyLaya.pid));
  } finally {
    try { dummyLaya.kill(); } catch {}
    try { dummyReap.kill(); } catch {}
    await rustMod.shutdownRustHostGuardDaemon();
  }
});

test('Stage 5 mcp-host-guard: MCP_DISABLE_RUST_HOST_GUARD=1 cleanly disables binary and preserves JS fallback', async () => {
  process.env.MCP_DISABLE_RUST_HOST_GUARD = '1';
  const rustMod = await import(pathToFileURL(resolveInfraModule('rust-host-guard.mjs')).href);
  const hgMod = await import(pathToFileURL(resolveInfraModule('host-resource-guard.mjs')).href);
  try {
    assert.equal(rustMod.resolveRustHostGuardBin(), '');
    assert.equal(await rustMod.runRustHostSnapshot(), null);
    const res = await hgMod.runHostResourceGuard({
      reason: 'fallback-test',
      snapshotProvider: async () => ({ logicalCpus: 8, processes: [] })
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.throttledLaya, []);
  } finally {
    delete process.env.MCP_DISABLE_RUST_HOST_GUARD;
  }
});
