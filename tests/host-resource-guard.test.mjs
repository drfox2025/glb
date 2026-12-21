import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLayaCpuAffinity,
  extractSidecarSlotKey,
  planHostResourceActions,
  runHostResourceGuard
} from '../src/infra/host-resource-guard.mjs';

test('computeLayaCpuAffinity reserves physical core 0 on 8-thread laptops and caps 88-thread workstations to upper 8 logical CPUs', () => {
  assert.deepEqual(computeLayaCpuAffinity(8), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(computeLayaCpuAffinity(4), [2, 3]);
  assert.deepEqual(computeLayaCpuAffinity(88), [80, 81, 82, 83, 84, 85, 86, 87]);
  assert.deepEqual(computeLayaCpuAffinity(2), [0, 1]);
});

test('extractSidecarSlotKey identifies canonical Antigravity sidecar names and ignores normal UI/tools', () => {
  assert.equal(
    extractSidecarSlotKey({
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\scientific-literature\\sidecars\\citations_viewer',
      cmdline: 'cmd.exe /c agy-node.cmd --import=register_loader.js dist/server.cjs'
    }),
    'citations_viewer'
  );
  assert.equal(
    extractSidecarSlotKey({
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\scientific-literature',
      cmdline: 'node sidecars/citations_viewer/dist/mcp_entry.cjs'
    }),
    'citations_viewer'
  );
  assert.equal(
    extractSidecarSlotKey({
      cwd: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\Antigravity',
      cmdline: 'Antigravity.exe --type=renderer --user-data-dir=C:\\Users\\Admin\\AppData\\Roaming\\Antigravity'
    }),
    null
  );
});

test('planHostResourceActions throttles Laya SLM, reaps superseded Antigravity sidecar trees, and deduplicates codex-collab-mcp without touching active apps', () => {
  const processes = [
    // Laya SLM idle with leaked 2400 MB RSS (> 2200 MB leak ceiling)
    {
      pid: 5868,
      ppid: 13660,
      name: 'node.exe',
      createTimeSec: 1000,
      rssMb: 2400,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Administrator\\.gemini\\config\\skills\\laya-agent\\scripts',
      cmdline: 'C:\\Program Files\\nodejs\\node.exe server.mjs'
    },
    // Antigravity main UI + renderer (MUST NEVER BE REAPED)
    {
      pid: 20548,
      ppid: 3860,
      name: 'Antigravity.exe',
      createTimeSec: 2000,
      rssMb: 115,
      cpuPct: 0.2,
      cwd: 'C:\\Program Files\\Antigravity',
      cmdline: 'Antigravity.exe'
    },
    {
      pid: 16368,
      ppid: 20548,
      name: 'Antigravity.exe',
      createTimeSec: 2001,
      rssMb: 400,
      cpuPct: 5.0,
      cwd: 'C:\\Program Files\\Antigravity',
      cmdline: 'Antigravity.exe --type=renderer'
    },
    // Live language_server.exe
    {
      pid: 8808,
      ppid: 20548,
      name: 'language_server.exe',
      createTimeSec: 2005,
      rssMb: 640,
      cpuPct: 4.0,
      cwd: 'C:\\Program Files\\Antigravity',
      cmdline: 'language_server.exe --standalone --override_ide_name antigravity'
    },
    // Old generation (t=2010) superseded sidecars: citations_viewer + device-hub
    {
      pid: 21560,
      ppid: 8808,
      name: 'cmd.exe',
      createTimeSec: 2010,
      rssMb: 3.8,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\scientific-literature\\sidecars\\citations_viewer',
      cmdline: 'cmd.exe /c agy-node.cmd --import=register_loader.js dist/server.cjs'
    },
    {
      pid: 22048,
      ppid: 21560,
      name: 'Antigravity.exe',
      createTimeSec: 2011,
      rssMb: 75.0,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\scientific-literature\\sidecars\\citations_viewer',
      cmdline: 'Antigravity.exe --import=register_loader.js dist/server.cjs'
    },
    {
      pid: 22176,
      ppid: 8808,
      name: 'cmd.exe',
      createTimeSec: 2010,
      rssMb: 3.8,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\android-cli-plugin\\sidecars\\device-hub',
      cmdline: 'cmd.exe /c agy-node.cmd --import=register_loader.js ../launch.mjs device-hub'
    },
    {
      pid: 18116,
      ppid: 22176,
      name: 'Antigravity.exe',
      createTimeSec: 2011,
      rssMb: 75.9,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\android-cli-plugin\\sidecars\\device-hub',
      cmdline: 'Antigravity.exe --import=register_loader.js ../launch.mjs device-hub'
    },
    // Fresh reload generation (t=5000): new citations_viewer + swarm_board
    {
      pid: 4352,
      ppid: 8808,
      name: 'node.exe',
      createTimeSec: 5000,
      rssMb: 53.1,
      cpuPct: 0.1,
      cwd: 'C:\\Users\\Admin\\.gemini\\config\\plugins\\scientific-literature',
      cmdline: 'node sidecars/citations_viewer/dist/mcp_entry.cjs'
    },
    {
      pid: 2204,
      ppid: 8808,
      name: 'cmd.exe',
      createTimeSec: 5000,
      rssMb: 4.9,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\antigravity\\builtin\\plugins\\swarm\\sidecars\\swarm_board',
      cmdline: 'cmd.exe /c agy-node.cmd --import=register_loader.js main.mjs'
    },
    {
      pid: 8316,
      ppid: 2204,
      name: 'Antigravity.exe',
      createTimeSec: 5001,
      rssMb: 124.9,
      cpuPct: 0.0,
      cwd: 'C:\\Users\\Admin\\.gemini\\antigravity\\builtin\\plugins\\swarm\\sidecars\\swarm_board',
      cmdline: 'Antigravity.exe --import=register_loader.js main.mjs'
    },
    // Codex parent with duplicate codex-collab-mcp in same cwd
    {
      pid: 22400,
      ppid: 19812,
      name: 'codex.exe',
      createTimeSec: 2100,
      rssMb: 190,
      cpuPct: 1.0,
      cwd: 'C:\\Codex',
      cmdline: 'codex.exe app-server'
    },
    {
      pid: 22764,
      ppid: 22400,
      name: 'node.exe',
      createTimeSec: 2200,
      rssMb: 43.2,
      cpuPct: 0.0,
      cwd: 'C:\\Projects\\SampleApp',
      cmdline: 'node C:\\Projects\\glb\\codex-collab-mcp.mjs'
    },
    {
      pid: 18496,
      ppid: 22400,
      name: 'node.exe',
      createTimeSec: 4800,
      rssMb: 41.0,
      cpuPct: 0.0,
      cwd: 'C:\\Projects\\SampleApp',
      cmdline: 'node C:\\Projects\\glb\\codex-collab-mcp.mjs'
    }
  ];

  const plan = planHostResourceActions({ logicalCpus: 8, processes });
  assert.equal(plan.layaTargets.length, 1);
  assert.equal(plan.layaTargets[0].pid, 5868);
  assert.deepEqual(plan.layaTargets[0].affinity, [2, 3, 4, 5, 6, 7]);
  assert.equal(plan.layaTargets[0].belowNormal, true);
  assert.equal(plan.layaTargets[0].trimWorkingSet, true);

  assert.deepEqual(plan.languageServerBoostPids, [8808]);

  const killPids = plan.reapTargets.map((t) => t.pid).sort((a, b) => a - b);
  // Must kill old sidecars (21560, 22048, 22176, 18116) and older codex-collab-mcp (22764), keeping 4352, 2204, 8316, 18496, 20548, 16368
  assert.deepEqual(killPids, [18116, 21560, 22048, 22176, 22764]);
});

test('runHostResourceGuard delegates via probeRunner cleanly', async () => {
  const res = await runHostResourceGuard({
    reason: 'unit-test',
    probeRunner: async ({ plan }) => ({
      throttledLaya: plan.layaTargets.map((x) => x.pid),
      reapedPids: plan.reapTargets.map((x) => x.pid),
      trimmedMb: 1520.4
    }),
    snapshotProvider: async () => ({
      logicalCpus: 8,
      processes: [
        {
          pid: 5868,
          ppid: 13660,
          name: 'node.exe',
          createTimeSec: 100,
          rssMb: 1680,
          cpuPct: 0.1,
          cwd: 'C:\\laya-agent\\scripts',
          cmdline: 'node server.mjs'
        }
      ]
    })
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.throttledLaya, [5868]);
  assert.equal(res.trimmedMb, 1520.4);
});
