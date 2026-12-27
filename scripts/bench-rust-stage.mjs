#!/usr/bin/env node
/**
 * bench-rust-stage.mjs — Deterministic A/B Performance & Footprint Auditor
 * for Sequential Rust Component Conversions in Computer MCP.
 *
 * Stage 1: mcp-runner (ComputerMCP.exe supervisor footprint, memory & CLI latency)
 * Stage 2: mcp-fs-cas (Time-Machine 10,000-file NTFS scanner, CAS stager & event-loop lag)
 * Stage 3: mcp-media-glb (4K WIC Image Forensics, 2D FFT, Streaming PNG CRC32 & Binary .glb 3D Topology Audit)
 * Stage 4: mcp-code-index (Polyglot AST/Lexical Symbol Table, Inverted Okapi BM25 Search & PageRank Repo Map)
 * Stage 5: mcp-host-guard (Win32 Toolhelp32/PEB Process Guard, CPU Affinity/Priority & Stuck-Modifier Healer)
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn, execFile, spawnSync } from 'node:child_process';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    stage: 1,
    phase: 'before',
    exe: 'ComputerMCP.exe',
    guiPort: 8788,
    coldRuns: 5,
    warmRuns: 30,
    fileCount: 2000,
    out: '',
    compare: ''
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--stage' && argv[i + 1]) opts.stage = Number(argv[++i]);
    else if (a === '--phase' && argv[i + 1]) opts.phase = argv[++i];
    else if (a === '--exe' && argv[i + 1]) opts.exe = argv[++i];
    else if (a === '--gui-port' && argv[i + 1]) opts.guiPort = Number(argv[++i]);
    else if (a === '--cold' && argv[i + 1]) opts.coldRuns = Number(argv[++i]);
    else if (a === '--warm' && argv[i + 1]) opts.warmRuns = Number(argv[++i]);
    else if (a === '--files' && argv[i + 1]) opts.fileCount = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--compare' && argv[i + 1]) opts.compare = argv[++i];
  }
  return opts;
}

function summarizeSamples(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
  const pct = (q) => sorted[Math.min(n - 1, Math.floor(q * (n - 1)))];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: n,
    minMs: Number(sorted[0].toFixed(3)),
    p50Ms: Number(pct(0.5).toFixed(3)),
    p95Ms: Number(pct(0.95).toFixed(3)),
    maxMs: Number(sorted[n - 1].toFixed(3)),
    meanMs: Number((sum / n).toFixed(3))
  };
}

function benchSpawn(exePath, args, coldRuns, warmRuns) {
  const cold = [];
  for (let i = 0; i < coldRuns; i++) {
    const t0 = performance.now();
    const res = spawnSync(exePath, args, {
      cwd: projectRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000
    });
    const dt = performance.now() - t0;
    cold.push({ ms: dt, status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' });
  }
  const warm = [];
  for (let i = 0; i < warmRuns; i++) {
    const t0 = performance.now();
    const res = spawnSync(exePath, args, {
      cwd: projectRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000
    });
    const dt = performance.now() - t0;
    warm.push({ ms: dt, status: res.status });
  }
  const rawOut = (cold[0]?.stdout || '') + (cold[0]?.stderr || '');
  const sampleOut = rawOut.replace(/(\/mcp\/)[a-f0-9]{64}\b/gi, '$1<redacted>');
  return {
    args,
    exitCode: cold[0]?.status ?? -1,
    allExitZero: warm.every((r) => r.status === 0),
    sampleOutputHead: sampleOut.trim().slice(0, 320),
    cold: summarizeSamples(cold.map((r) => r.ms)),
    warm: summarizeSamples(warm.map((r) => r.ms))
  };
}

function measureWin32PeakMemory(exePath, args) {
  const pyCode = [
    'import ctypes, ctypes.wintypes as wt, json, subprocess, sys',
    'exe = sys.argv[1]',
    'args = sys.argv[2:]',
    'class PROCESS_MEMORY_COUNTERS(ctypes.Structure):',
    '    _fields_ = [',
    '        ("cb", wt.DWORD),',
    '        ("PageFaultCount", wt.DWORD),',
    '        ("PeakWorkingSetSize", ctypes.c_size_t),',
    '        ("WorkingSetSize", ctypes.c_size_t),',
    '        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),',
    '        ("QuotaPagedPoolUsage", ctypes.c_size_t),',
    '        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),',
    '        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),',
    '        ("PagefileUsage", ctypes.c_size_t),',
    '        ("PeakPagefileUsage", ctypes.c_size_t),',
    '    ]',
    'psapi = ctypes.WinDLL("psapi")',
    'GetProcessMemoryInfo = psapi.GetProcessMemoryInfo',
    'GetProcessMemoryInfo.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wt.DWORD]',
    'GetProcessMemoryInfo.restype = wt.BOOL',
    'peaks_ws, peaks_pf = [], []',
    'for _ in range(5):',
    '    p = subprocess.Popen([exe] + args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=0x08000000)',
    '    p.communicate(timeout=10)',
    '    pmc = PROCESS_MEMORY_COUNTERS()',
    '    pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)',
    '    if GetProcessMemoryInfo(int(p._handle), ctypes.byref(pmc), pmc.cb):',
    '        peaks_ws.append(int(pmc.PeakWorkingSetSize))',
    '        peaks_pf.append(int(pmc.PeakPagefileUsage))',
    'peaks_ws.sort(); peaks_pf.sort()',
    'mid = len(peaks_ws) // 2 if peaks_ws else 0',
    'print(json.dumps({',
    '    "peakWorkingSetBytes": peaks_ws[mid] if peaks_ws else 0,',
    '    "peakWorkingSetKB": round((peaks_ws[mid] / 1024.0), 1) if peaks_ws else 0,',
    '    "peakPrivateBytes": peaks_pf[mid] if peaks_pf else 0,',
    '    "peakPrivateKB": round((peaks_pf[mid] / 1024.0), 1) if peaks_pf else 0',
    '}))'
  ].join('\n');

  const pyRes = spawnSync('python', ['-P', '-c', pyCode, exePath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25000
  });
  if (pyRes.status === 0 && pyRes.stdout) {
    try {
      return JSON.parse(pyRes.stdout.trim());
    } catch {}
  }
  return { peakWorkingSetBytes: 0, peakWorkingSetKB: 0, peakPrivateBytes: 0, peakPrivateKB: 0 };
}

function runStage1(opts) {
  const exePath = path.resolve(projectRoot, opts.exe);
  if (!fs.existsSync(exePath)) {
    throw new Error(`Executable not found: ${exePath}`);
  }
  const buf = fs.readFileSync(exePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const deflatedBytes = zlib.deflateRawSync(buf, { level: 9 }).length;

  const zipPath = path.join(projectRoot, 'ComputerMCP-Control-Lite.zip');
  const zipBytes = fs.existsSync(zipPath) ? fs.statSync(zipPath).size : null;

  const helpBench = benchSpawn(exePath, ['-h'], opts.coldRuns, opts.warmRuns);
  const statusBench = benchSpawn(
    exePath,
    ['--status', '--gui-port', String(opts.guiPort)],
    opts.coldRuns,
    opts.warmRuns
  );
  const mem = measureWin32PeakMemory(exePath, ['--status', '--gui-port', String(opts.guiPort)]);

  return {
    stage: 1,
    component: 'mcp-runner (ComputerMCP.exe)',
    phase: opts.phase,
    host: os.hostname(),
    measuredAt: new Date().toISOString(),
    executable: {
      path: path.relative(projectRoot, exePath).replace(/\\/g, '/'),
      uncompressedBytes: buf.length,
      uncompressedKB: Number((buf.length / 1024).toFixed(1)),
      uncompressedMB: Number((buf.length / (1024 * 1024)).toFixed(2)),
      deflatedLevel9Bytes: deflatedBytes,
      deflatedLevel9KB: Number((deflatedBytes / 1024).toFixed(1)),
      sha256
    },
    controlLiteZipBytes: zipBytes,
    controlLiteZipMB: zipBytes ? Number((zipBytes / (1024 * 1024)).toFixed(2)) : null,
    memory: mem,
    benchmarks: {
      helpFlag: helpBench,
      liveStatusProbe: statusBench
    }
  };
}

function compareStage1(before, after) {
  const sizeRatio = after.executable.uncompressedBytes / before.executable.uncompressedBytes;
  const sizeReductionPct = Number(((1 - sizeRatio) * 100).toFixed(2));
  const deflateReductionPct = Number(
    ((1 - after.executable.deflatedLevel9Bytes / before.executable.deflatedLevel9Bytes) * 100).toFixed(2)
  );
  const helpSpeedupP50 = Number(
    (before.benchmarks.helpFlag.warm.p50Ms / Math.max(0.01, after.benchmarks.helpFlag.warm.p50Ms)).toFixed(2)
  );
  const helpSpeedupP95 = Number(
    (before.benchmarks.helpFlag.warm.p95Ms / Math.max(0.01, after.benchmarks.helpFlag.warm.p95Ms)).toFixed(2)
  );
  const statusSpeedupP50 = Number(
    (before.benchmarks.liveStatusProbe.warm.p50Ms / Math.max(0.01, after.benchmarks.liveStatusProbe.warm.p50Ms)).toFixed(2)
  );
  const statusSpeedupP95 = Number(
    (before.benchmarks.liveStatusProbe.warm.p95Ms / Math.max(0.01, after.benchmarks.liveStatusProbe.warm.p95Ms)).toFixed(2)
  );
  const wsReductionPct = before.memory.peakWorkingSetBytes > 0
    ? Number(((1 - after.memory.peakWorkingSetBytes / before.memory.peakWorkingSetBytes) * 100).toFixed(2))
    : 0;
  const privReductionPct = before.memory.peakPrivateBytes > 0
    ? Number(((1 - after.memory.peakPrivateBytes / before.memory.peakPrivateBytes) * 100).toFixed(2))
    : 0;

  const statusOnlineOk =
    after.benchmarks.liveStatusProbe.allExitZero &&
    after.benchmarks.liveStatusProbe.sampleOutputHead.includes('Computer MCP is ONLINE');

  const gates = {
    binarySizeUnder500KB: after.executable.uncompressedBytes < 500 * 1024,
    sizeReductionOver85Pct: sizeReductionPct >= 85,
    statusProbe100PctOnline: statusOnlineOk,
    noMemoryRegression: after.memory.peakWorkingSetBytes <= before.memory.peakWorkingSetBytes
  };
  const passed = Object.values(gates).every(Boolean);

  return {
    passed,
    gates,
    deltas: {
      uncompressedBytesBefore: before.executable.uncompressedBytes,
      uncompressedBytesAfter: after.executable.uncompressedBytes,
      uncompressedReductionPct: sizeReductionPct,
      deflatedBytesBefore: before.executable.deflatedLevel9Bytes,
      deflatedBytesAfter: after.executable.deflatedLevel9Bytes,
      deflatedReductionPct: deflateReductionPct,
      helpWarmP50SpeedupX: helpSpeedupP50,
      helpWarmP95SpeedupX: helpSpeedupP95,
      statusWarmP50SpeedupX: statusSpeedupP50,
      statusWarmP95SpeedupX: statusSpeedupP95,
      peakWorkingSetKBBefore: before.memory.peakWorkingSetKB,
      peakWorkingSetKBAfter: after.memory.peakWorkingSetKB,
      peakWorkingSetReductionPct: wsReductionPct,
      peakPrivateKBBefore: before.memory.peakPrivateKB,
      peakPrivateKBAfter: after.memory.peakPrivateKB,
      peakPrivateReductionPct: privReductionPct
    }
  };
}

async function seedSyntheticWorkspace(benchRoot, totalFiles) {
  // Clean any orphaned benchmark temp folders from prior interrupted runs
  try {
    const tmpBase = os.tmpdir();
    for (const name of fs.readdirSync(tmpBase)) {
      if (name.startsWith('mcp-bench-s2-') && path.join(tmpBase, name) !== benchRoot) {
        try { fs.rmSync(path.join(tmpBase, name), { recursive: true, force: true }); } catch {}
      }
    }
  } catch {}

  const dirsCount = 40;
  const filesPerDir = Math.max(1, Math.floor(totalFiles / dirsCount));
  const payloadBase = 'export function computeMetric(x) { return x * 42 + 7; }\n'.repeat(32); // ~1.8 KB
  const createdRelPaths = [];

  const subDirs = [];
  for (let d = 0; d < dirsCount; d++) {
    const sub = path.join(benchRoot, `pkg_${String(d).padStart(3, '0')}`, 'src');
    fs.mkdirSync(sub, { recursive: true });
    subDirs.push(d);
  }

  // Write files in parallel batches of 64 to keep NTFS setup under 2s
  const pending = [];
  for (const d of subDirs) {
    for (let f = 0; f < filesPerDir; f++) {
      const rel = `pkg_${String(d).padStart(3, '0')}/src/mod_${String(f).padStart(3, '0')}.mjs`;
      createdRelPaths.push(rel);
      pending.push(fsp.writeFile(path.join(benchRoot, rel), `// ${rel}\n${payloadBase}`, 'utf8'));
      if (pending.length >= 64) {
        await Promise.all(pending.splice(0, pending.length));
      }
    }
  }
  if (pending.length) await Promise.all(pending);

  fs.mkdirSync(path.join(benchRoot, 'node_modules', 'dummy_pkg'), { recursive: true });
  fs.writeFileSync(path.join(benchRoot, 'node_modules', 'dummy_pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');
  fs.mkdirSync(path.join(benchRoot, 'data'), { recursive: true });
  fs.writeFileSync(path.join(benchRoot, 'data', 'state.sqlite'), 'SQLITE_BENCH_HEADER_V1_'.repeat(64), 'utf8');
  fs.writeFileSync(path.join(benchRoot, 'data', 'state.sqlite-wal'), 'WAL_FRAME_0001_'.repeat(32), 'utf8');

  return { expectedCount: createdRelPaths.length + 2, sampleMutatePaths: createdRelPaths.slice(0, 25) };
}

async function runStage2(opts) {
  if (opts.phase === 'before') {
    process.env.MCP_DISABLE_RUST_FS_CAS = '1';
  } else {
    delete process.env.MCP_DISABLE_RUST_FS_CAS;
  }

  const tmPath = fs.existsSync(path.join(projectRoot, 'src', 'ide', 'time-machine.mjs'))
    ? path.join(projectRoot, 'src', 'ide', 'time-machine.mjs')
    : path.join(projectRoot, 'time-machine.mjs');
  const tmMod = await import(pathToFileURL(tmPath).href);
  const { scanWorkspaceManifestAsync } = tmMod;

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mcp-bench-s2-${opts.phase}-`));
  const rustBinPath = path.join(projectRoot, 'dist', 'bin', 'mcp-fs-cas.exe');
  const rustBinSize = fs.existsSync(rustBinPath) ? fs.statSync(rustBinPath).size : null;

  try {
    const { expectedCount, sampleMutatePaths } = await seedSyntheticWorkspace(benchRoot, opts.fileCount);
    if (opts.phase !== 'before' && typeof tmMod.prewarmRustFsCasDaemon === 'function') {
      await tmMod.prewarmRustFsCasDaemon();
    }
    const rssBefore = process.memoryUsage().rss;

    const warmEld = monitorEventLoopDelay({ resolution: 1 });
    let maxTimerDriftMs = 0;
    let lastTick = performance.now();
    let measuringWarmScan = false;
    const driftTimer = setInterval(() => {
      const now = performance.now();
      if (measuringWarmScan) {
        const drift = Math.max(0, now - lastTick - 4);
        if (drift > maxTimerDriftMs) maxTimerDriftMs = drift;
      }
      lastTick = now;
    }, 4);

    const timedScan = async (scanOpts, recordEventLoop = false) => {
      if (recordEventLoop) {
        lastTick = performance.now();
        measuringWarmScan = true;
        warmEld.enable();
      }
      const t0 = performance.now();
      try {
        const mf = await scanWorkspaceManifestAsync(benchRoot, scanOpts);
        return { mf, ms: performance.now() - t0 };
      } finally {
        if (recordEventLoop) {
          warmEld.disable();
          measuringWarmScan = false;
        }
      }
    };

    // 1. Cold Full CAS Baseline Runs (wipes .agents/cas before each cold run, default 2 runs)
    const coldCasSamples = [];
    let scannedCount = 0;
    let sampleManifestHash = '';
    const coldIterations = Math.min(2, Math.max(1, opts.coldRuns));
    for (let i = 0; i < coldIterations; i++) {
      await fsp.rm(path.join(benchRoot, '.agents'), { recursive: true, force: true });
      if (typeof tmMod.resetTimeMachineMemoForBench === 'function') {
        await tmMod.resetTimeMachineMemoForBench();
      }
      const { mf, ms } = await timedScan({
        storeInCas: true,
        sqliteOnlyCas: false,
        maxFiles: expectedCount + 500,
        maxScanMs: 30000
      });
      coldCasSamples.push(ms);
      const keys = Object.keys(mf).sort();
      scannedCount = keys.length;
      if (i === 0) {
        const digest = crypto.createHash('sha256');
        for (const k of keys) digest.update(`${k}:${mf[k].sha256}:${mf[k].size}\n`);
        sampleManifestHash = digest.digest('hex');
      }
    }

    // 2. Warm Pre-Exec Scan Runs (10 runs, sqliteOnlyCas: true)
    const warmRuns = Math.min(10, Math.max(5, opts.warmRuns));
    const warmPreSamples = [];
    for (let i = 0; i < warmRuns; i++) {
      const { mf, ms } = await timedScan({
        storeInCas: true,
        sqliteOnlyCas: true,
        maxFiles: expectedCount + 500,
        maxScanMs: 30000
      }, true);
      warmPreSamples.push(ms);
      scannedCount = Object.keys(mf).length;
    }

    // 3. Warm Post-Exec Mutated Scan Runs (25 files + 1 sqlite mutated per turn)
    const warmMutatedSamples = [];
    for (let i = 0; i < warmRuns; i++) {
      await Promise.all([
        ...sampleMutatePaths.map((rel) =>
          fsp.writeFile(path.join(benchRoot, rel), `// mutated turn ${i}\nexport const v = ${i};\n`, 'utf8')
        ),
        fsp.writeFile(path.join(benchRoot, 'data', 'state.sqlite-wal'), `WAL_TURN_${i}_`.repeat(32), 'utf8')
      ]);
      const { mf, ms } = await timedScan({
        storeInCas: false,
        sqliteOnlyCas: false,
        maxFiles: expectedCount + 500,
        maxScanMs: 30000
      }, true);
      warmMutatedSamples.push(ms);
      scannedCount = Object.keys(mf).length;
    }

    clearInterval(driftTimer);
    const rssAfter = process.memoryUsage().rss;

    if (typeof tmMod.shutdownRustFsCasDaemon === 'function') {
      await tmMod.shutdownRustFsCasDaemon();
    }

    return {
      stage: 2,
      component: 'mcp-fs-cas (Time-Machine NTFS Scanner & CAS Stager)',
      phase: opts.phase,
      rustEnabled: opts.phase !== 'before',
      rustBinaryBytes: rustBinSize,
      host: os.hostname(),
      measuredAt: new Date().toISOString(),
      dataset: {
        expectedFileCount: expectedCount,
        scannedFileCount: scannedCount,
        initialManifestSha256: sampleManifestHash
      },
      eventLoop: {
        p99LagMs: Number((warmEld.percentile(99) / 1e6).toFixed(3)),
        maxLagMs: Number((warmEld.max / 1e6).toFixed(3)),
        maxTimerDriftMs: Number(maxTimerDriftMs.toFixed(3))
      },
      memory: {
        nodeRssBeforeMB: Number((rssBefore / (1024 * 1024)).toFixed(2)),
        nodeRssAfterMB: Number((rssAfter / (1024 * 1024)).toFixed(2)),
        nodeRssDeltaMB: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2))
      },
      benchmarks: {
        coldFullCasBaseline: summarizeSamples(coldCasSamples),
        warmPreExecScan: summarizeSamples(warmPreSamples),
        warmPostExecMutatedScan: summarizeSamples(warmMutatedSamples)
      }
    };
  } finally {
    try {
      fs.rmSync(benchRoot, { recursive: true, force: true });
    } catch {}
  }
}

function compareStage2(before, after) {
  const coldSpeedupP50 = Number(
    (before.benchmarks.coldFullCasBaseline.p50Ms / Math.max(0.01, after.benchmarks.coldFullCasBaseline.p50Ms)).toFixed(2)
  );
  const warmPreSpeedupP50 = Number(
    (before.benchmarks.warmPreExecScan.p50Ms / Math.max(0.01, after.benchmarks.warmPreExecScan.p50Ms)).toFixed(2)
  );
  const warmPreSpeedupP95 = Number(
    (before.benchmarks.warmPreExecScan.p95Ms / Math.max(0.01, after.benchmarks.warmPreExecScan.p95Ms)).toFixed(2)
  );
  const warmMutSpeedupP50 = Number(
    (before.benchmarks.warmPostExecMutatedScan.p50Ms / Math.max(0.01, after.benchmarks.warmPostExecMutatedScan.p50Ms)).toFixed(2)
  );
  const warmMutSpeedupP95 = Number(
    (before.benchmarks.warmPostExecMutatedScan.p95Ms / Math.max(0.01, after.benchmarks.warmPostExecMutatedScan.p95Ms)).toFixed(2)
  );

  const gates = {
    exactFileCountParity:
      after.dataset.scannedFileCount === before.dataset.scannedFileCount &&
      after.dataset.scannedFileCount === after.dataset.expectedFileCount,
    exactInitialManifestHashParity:
      after.dataset.initialManifestSha256 === before.dataset.initialManifestSha256,
    warmPreExecSpeedupOver2_5x: warmPreSpeedupP95 >= 2.5,
    warmMutatedSpeedupOver2_5x: warmMutSpeedupP95 >= 2.5,
    nonBlockingEventLoop:
      after.eventLoop.maxLagMs < before.eventLoop.maxLagMs &&
      (after.eventLoop.maxTimerDriftMs <= 30.0 || after.eventLoop.maxTimerDriftMs < before.eventLoop.maxTimerDriftMs)
  };
  const passed = Object.values(gates).every(Boolean);

  return {
    passed,
    gates,
    deltas: {
      coldFullCasP50BeforeMs: before.benchmarks.coldFullCasBaseline.p50Ms,
      coldFullCasP50AfterMs: after.benchmarks.coldFullCasBaseline.p50Ms,
      coldFullCasSpeedupX: coldSpeedupP50,
      warmPreExecP50BeforeMs: before.benchmarks.warmPreExecScan.p50Ms,
      warmPreExecP50AfterMs: after.benchmarks.warmPreExecScan.p50Ms,
      warmPreExecP95SpeedupX: warmPreSpeedupP95,
      warmPreExecP50SpeedupX: warmPreSpeedupP50,
      warmMutatedP50BeforeMs: before.benchmarks.warmPostExecMutatedScan.p50Ms,
      warmMutatedP50AfterMs: after.benchmarks.warmPostExecMutatedScan.p50Ms,
      warmMutatedP95SpeedupX: warmMutSpeedupP95,
      warmMutatedP50SpeedupX: warmMutSpeedupP50,
      eventLoopP99BeforeMs: before.eventLoop.p99LagMs,
      eventLoopP99AfterMs: after.eventLoop.p99LagMs,
      maxTimerDriftBeforeMs: before.eventLoop.maxTimerDriftMs,
      maxTimerDriftAfterMs: after.eventLoop.maxTimerDriftMs
    }
  };
}

function crc32Buf(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  const crc = crc32Buf(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

function buildSyntheticCommercialPng(width = 2560, height = 1440) {
  const stride = 1 + width * 4;
  const raw = Buffer.allocUnsafe(stride * height);
  let rng = 0x9e3779b9;
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const inCardL = y >= 140 && y < 1260;
    const inBtnPrimary = y >= 220 && y < 330;
    const inBtnSecondary = y >= 370 && y < 480;
    const baseR = 14 + ((y * 16) / height);
    const baseB = 34 + ((y * 20) / height);
    for (let x = 0; x < width; x++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      const dither = ((rng >>> 29) & 3) - 1;
      let r = baseR + dither;
      let g = 20 + ((x * 16) / width) + dither;
      let b = baseB + dither;

      if (inCardL && x >= 150 && x < 960) {
        r = 244; g = 247; b = 252;
        if (inBtnPrimary && x >= 210 && x < 780) {
          const glyph = (x >= 280 && x < 710 && y >= 262 && y < 288 && ((x % 29) < 15));
          r = glyph ? 0 : 255;
          g = glyph ? 0 : 255;
          b = glyph ? 0 : 255;
        } else if (inBtnSecondary && x >= 210 && x < 780) {
          const glyph = (x >= 280 && x < 710 && y >= 412 && y < 438 && ((x % 29) < 15));
          r = glyph ? 255 : 0;
          g = glyph ? 255 : 0;
          b = glyph ? 255 : 0;
        } else if (y >= 560 && y < 600 && x >= 210 && x < 840) {
          r = 28; g = 36; b = 52;
        } else if (y >= 630 && y < 662 && x >= 210 && x < 760) {
          r = 74; g = 86; b = 108;
        }
      } else if (x >= 1110 && x < 2360 && y >= 180 && y < 1240) {
        const barIdx = Math.floor((x - 1110) / 137);
        const barLocalX = (x - 1110) % 137;
        const barTop = 1180 - ((barIdx % 5) + 2) * 138;
        if (barLocalX >= 21 && barLocalX < 109 && y >= barTop && y < 1180) {
          if ((barIdx & 1) === 0) {
            r = 56 + ((1180 - y) >> 3);
            g = 188;
            b = 246;
          } else {
            r = 250;
            g = 196 - ((1180 - y) >> 4);
            b = 58;
          }
        }
      }
      const p = rowOff + 1 + x * 4;
      raw[p] = Math.max(0, Math.min(255, r | 0));
      raw[p + 1] = Math.max(0, Math.min(255, g | 0));
      raw[p + 2] = Math.max(0, Math.min(255, b | 0));
      raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = zlib.deflateSync(raw, { level: 1 });
  const chunks = [Buffer.from('89504e470d0a1a0a', 'hex'), makePngChunk('IHDR', ihdr)];
  const step = 524288;
  for (let off = 0; off < compressed.length; off += step) {
    chunks.push(makePngChunk('IDAT', compressed.subarray(off, Math.min(compressed.length, off + step))));
  }
  chunks.push(makePngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function buildSyntheticTorusGlb(segU = 128, segV = 128) {
  const vertCount = segU * segV;
  const triCount = segU * segV * 2;
  const idxCount = triCount * 3;
  const posBytes = vertCount * 12;
  const normBytes = vertCount * 12;
  const uvBytes = vertCount * 8;
  const idxBytes = idxCount * 4;
  const totalBinBytes = posBytes + normBytes + uvBytes + idxBytes;
  const binBuf = Buffer.allocUnsafe(totalBinBytes);

  const majorR = 1.75;
  const minorR = 0.65;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let u = 0; u < segU; u++) {
    const theta = (u / segU) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    for (let v = 0; v < segV; v++) {
      const phi = (v / segV) * Math.PI * 2;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);
      const idx = u * segV + v;

      const ring = majorR + minorR * cosP;
      const px = ring * cosT;
      const py = minorR * sinP;
      const pz = ring * sinT;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const pOff = idx * 12;
      binBuf.writeFloatLE(px, pOff);
      binBuf.writeFloatLE(py, pOff + 4);
      binBuf.writeFloatLE(pz, pOff + 8);

      const nOff = posBytes + idx * 12;
      binBuf.writeFloatLE(cosP * cosT, nOff);
      binBuf.writeFloatLE(sinP, nOff + 4);
      binBuf.writeFloatLE(cosP * sinT, nOff + 8);

      const uvOff = posBytes + normBytes + idx * 8;
      binBuf.writeFloatLE(u / segU, uvOff);
      binBuf.writeFloatLE(v / segV, uvOff + 4);
    }
  }

  let iPtr = posBytes + normBytes + uvBytes;
  for (let u = 0; u < segU; u++) {
    const uNext = (u + 1) % segU;
    for (let v = 0; v < segV; v++) {
      const vNext = (v + 1) % segV;
      const i00 = u * segV + v;
      const i10 = uNext * segV + v;
      const i11 = uNext * segV + vNext;
      const i01 = u * segV + vNext;
      binBuf.writeUInt32LE(i00, iPtr);
      binBuf.writeUInt32LE(i10, iPtr + 4);
      binBuf.writeUInt32LE(i11, iPtr + 8);
      binBuf.writeUInt32LE(i00, iPtr + 12);
      binBuf.writeUInt32LE(i11, iPtr + 16);
      binBuf.writeUInt32LE(i01, iPtr + 20);
      iPtr += 24;
    }
  }

  const doc = {
    asset: { version: '2.0', generator: 'mcp-bench-stage3' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'PrecisionTorus', mesh: 0 }],
    meshes: [{
      name: 'PrecisionTorusMesh',
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
        indices: 3,
        mode: 4
      }]
    }],
    buffers: [{ byteLength: totalBinBytes }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: normBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + normBytes, byteLength: uvBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + normBytes + uvBytes, byteLength: idxBytes, target: 34963 }
    ],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: vertCount,
        type: 'VEC3',
        min: [Number(minX.toFixed(5)), Number(minY.toFixed(5)), Number(minZ.toFixed(5))],
        max: [Number(maxX.toFixed(5)), Number(maxY.toFixed(5)), Number(maxZ.toFixed(5))]
      },
      { bufferView: 1, byteOffset: 0, componentType: 5126, count: vertCount, type: 'VEC3' },
      { bufferView: 2, byteOffset: 0, componentType: 5126, count: vertCount, type: 'VEC2' },
      { bufferView: 3, byteOffset: 0, componentType: 5125, count: idxCount, type: 'SCALAR' }
    ]
  };

  const rawJson = JSON.stringify(doc);
  const paddedJson = Buffer.from(rawJson.padEnd(Math.ceil(rawJson.length / 4) * 4, ' '), 'utf8');
  const totalLen = 12 + 8 + paddedJson.length + 8 + binBuf.length;
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  header.writeUInt32LE(paddedJson.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);

  return {
    glbBuf: Buffer.concat([header, paddedJson, binHdr, binBuf]),
    expectedVertices: vertCount,
    expectedTriangles: triCount,
    expectedUniqueEdges: (triCount * 3) / 2
  };
}

async function runStage3(opts) {
  if (opts.phase === 'before') {
    process.env.MCP_DISABLE_RUST_MEDIA_GLB = '1';
  } else {
    delete process.env.MCP_DISABLE_RUST_MEDIA_GLB;
  }

  const vePath = fs.existsSync(path.join(projectRoot, 'src', 'eval', 'visual-eval.mjs'))
    ? path.join(projectRoot, 'src', 'eval', 'visual-eval.mjs')
    : path.join(projectRoot, 'visual-eval.mjs');
  const perfPath = fs.existsSync(path.join(projectRoot, 'src', 'eval', 'perf.mjs'))
    ? path.join(projectRoot, 'src', 'eval', 'perf.mjs')
    : path.join(projectRoot, 'perf.mjs');
  const veMod = await import(pathToFileURL(vePath).href);
  const perfMod = await import(pathToFileURL(perfPath).href);
  const { evaluateVisualOutput } = veMod;
  const { inspectArtifact } = perfMod;

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mcp-bench-s3-${opts.phase}-`));
  const rustBinCand1 = path.join(projectRoot, 'dist', 'bin', 'mcp-media-glb.exe');
  const rustBinCand2 = path.join(projectRoot, 'bin', 'mcp-media-glb.exe');
  const rustBinPath = fs.existsSync(rustBinCand1) ? rustBinCand1 : rustBinCand2;
  const rustBinSize = fs.existsSync(rustBinPath) ? fs.statSync(rustBinPath).size : null;

  try {
    const pngRel = 'studio_2560x1440.png';
    const glbRel = 'hero_32k.glb';
    const pngBuf = buildSyntheticCommercialPng(2560, 1440);
    const { glbBuf, expectedVertices, expectedTriangles, expectedUniqueEdges } = buildSyntheticTorusGlb(128, 128);

    fs.writeFileSync(path.join(benchRoot, pngRel), pngBuf);
    fs.writeFileSync(
      path.join(benchRoot, `${pngRel}.buttons.json`),
      JSON.stringify({
        viewportWidth: 2560,
        viewportHeight: 1440,
        buttons: [
          { id: 'btn_primary', label: 'LAUNCH STUDIO', role: 'primary', rect: [210, 220, 570, 110] },
          { id: 'btn_secondary', label: 'VIEW DOCS', role: 'secondary', rect: [210, 370, 570, 110] }
        ]
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(benchRoot, glbRel), glbBuf);

    if (opts.phase !== 'before' && typeof veMod.prewarmRustMediaGlbDaemon === 'function') {
      await veMod.prewarmRustMediaGlbDaemon();
    }

    const rssBefore = process.memoryUsage().rss;
    const warmEld = monitorEventLoopDelay({ resolution: 1 });
    let maxTimerDriftMs = 0;
    let lastTick = performance.now();
    let measuring = false;
    const driftTimer = setInterval(() => {
      const now = performance.now();
      if (measuring) {
        const drift = Math.max(0, now - lastTick - 4);
        if (drift > maxTimerDriftMs) maxTimerDriftMs = drift;
      }
      lastTick = now;
    }, 4);

    // 1. Cold + Warm 4K Image Forensics & Scoring (evaluateVisualOutput)
    const coldForensicsSamples = [];
    let lastVisualRes = null;
    for (let i = 0; i < Math.min(2, Math.max(1, opts.coldRuns)); i++) {
      const t0 = performance.now();
      lastVisualRes = await evaluateVisualOutput({
        root: benchRoot,
        target: pngRel,
        category: 'design',
        decisionVerify: false
      });
      coldForensicsSamples.push(performance.now() - t0);
    }

    const warmForensicsRuns = Math.min(10, Math.max(5, opts.warmRuns));
    const warmForensicsSamples = [];
    lastTick = performance.now();
    measuring = true;
    warmEld.enable();
    for (let i = 0; i < warmForensicsRuns; i++) {
      const t0 = performance.now();
      lastVisualRes = await evaluateVisualOutput({
        root: benchRoot,
        target: pngRel,
        category: 'design',
        decisionVerify: false
      });
      warmForensicsSamples.push(performance.now() - t0);
    }

    // 2. Warm 4K PNG Chunk & CRC32 Integrity Verification (inspectArtifact .png)
    const inspectPngRuns = Math.min(15, Math.max(8, opts.warmRuns));
    const inspectPngSamples = [];
    let lastPngInspect = null;
    for (let i = 0; i < inspectPngRuns; i++) {
      const t0 = performance.now();
      lastPngInspect = await inspectArtifact({ root: benchRoot, path: pngRel });
      inspectPngSamples.push(performance.now() - t0);
    }

    // 3. Warm 32,768-Triangle Binary .glb Verification & Topology Audit (inspectArtifact .glb)
    const inspectGlbRuns = Math.min(20, Math.max(10, opts.warmRuns));
    const inspectGlbSamples = [];
    let lastGlbInspect = null;
    for (let i = 0; i < inspectGlbRuns; i++) {
      const t0 = performance.now();
      lastGlbInspect = await inspectArtifact({ root: benchRoot, path: glbRel });
      inspectGlbSamples.push(performance.now() - t0);
    }

    warmEld.disable();
    measuring = false;
    clearInterval(driftTimer);
    const rssAfter = process.memoryUsage().rss;

    if (typeof veMod.shutdownRustMediaGlbDaemon === 'function') {
      await veMod.shutdownRustMediaGlbDaemon();
    }
    if (typeof perfMod.shutdownRustMediaGlbDaemon === 'function') {
      await perfMod.shutdownRustMediaGlbDaemon();
    }

    const m = lastVisualRes?.metrics || {};
    const hasRealForensics = typeof m.lumaMean === 'number' && typeof m.saturationMean === 'number';

    return {
      stage: 3,
      component: 'mcp-media-glb (WIC 4K Image Forensics, 2D FFT, Streaming PNG CRC32 & Binary .glb Topology)',
      phase: opts.phase,
      rustEnabled: opts.phase !== 'before',
      rustBinaryBytes: rustBinSize,
      host: os.hostname(),
      measuredAt: new Date().toISOString(),
      dataset: {
        pngBytes: pngBuf.length,
        pngDimensions: `${m.width || 0}x${m.height || 0}`,
        glbBytes: glbBuf.length,
        expectedVertices,
        expectedTriangles,
        expectedUniqueEdges
      },
      qualityAndTopology: {
        hasRealForensics,
        visualScore: lastVisualRes?.score ?? 0,
        commercialReady: Boolean(lastVisualRes?.commercialReady),
        defects: lastVisualRes?.defects ?? [],
        lumaMean: m.lumaMean ?? null,
        lumaStd: m.lumaStd ?? null,
        dynamicRange: m.dynamicRange ?? null,
        gradMean: m.gradMean ?? null,
        laplacianVar: m.laplacianVar ?? null,
        saturationMean: m.saturationMean ?? null,
        canvasButtonCount: m.canvasButtons?.count ?? null,
        fftMetrics: m.fftMetrics ?? null,
        pngInspectOk: Boolean(lastPngInspect?.ok),
        glbInspectOk: Boolean(lastGlbInspect?.ok),
        glbTopology: lastGlbInspect?.checks?.glb?.topology ?? null
      },
      eventLoop: {
        p99LagMs: Number((warmEld.percentile(99) / 1e6).toFixed(3)),
        maxLagMs: Number((warmEld.max / 1e6).toFixed(3)),
        maxTimerDriftMs: Number(maxTimerDriftMs.toFixed(3))
      },
      memory: {
        nodeRssBeforeMB: Number((rssBefore / (1024 * 1024)).toFixed(2)),
        nodeRssAfterMB: Number((rssAfter / (1024 * 1024)).toFixed(2)),
        nodeRssDeltaMB: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2))
      },
      benchmarks: {
        coldForensics2560x1440: summarizeSamples(coldForensicsSamples),
        warmForensics2560x1440: summarizeSamples(warmForensicsSamples),
        warmInspectPngCrc: summarizeSamples(inspectPngSamples),
        warmInspectGlb32kTris: summarizeSamples(inspectGlbSamples)
      }
    };
  } finally {
    try {
      fs.rmSync(benchRoot, { recursive: true, force: true });
    } catch {}
  }
}

function compareStage3(before, after) {
  const forensicsSpeedupP50 = Number(
    (before.benchmarks.warmForensics2560x1440.p50Ms / Math.max(0.01, after.benchmarks.warmForensics2560x1440.p50Ms)).toFixed(2)
  );
  const forensicsSpeedupP95 = Number(
    (before.benchmarks.warmForensics2560x1440.p95Ms / Math.max(0.01, after.benchmarks.warmForensics2560x1440.p95Ms)).toFixed(2)
  );
  const pngCrcSpeedupP50 = Number(
    (before.benchmarks.warmInspectPngCrc.p50Ms / Math.max(0.01, after.benchmarks.warmInspectPngCrc.p50Ms)).toFixed(2)
  );
  const pngCrcSpeedupP95 = Number(
    (before.benchmarks.warmInspectPngCrc.p95Ms / Math.max(0.01, after.benchmarks.warmInspectPngCrc.p95Ms)).toFixed(2)
  );
  const glbSpeedupP50 = Number(
    (before.benchmarks.warmInspectGlb32kTris.p50Ms / Math.max(0.01, after.benchmarks.warmInspectGlb32kTris.p50Ms)).toFixed(2)
  );

  const lumaDiff = (before.qualityAndTopology.hasRealForensics && after.qualityAndTopology.hasRealForensics)
    ? Math.abs((after.qualityAndTopology.lumaMean ?? 0) - (before.qualityAndTopology.lumaMean ?? 0))
    : 0;
  const topo = after.qualityAndTopology.glbTopology;

  const gates = {
    realForensicsActive: Boolean(after.qualityAndTopology.hasRealForensics && after.qualityAndTopology.commercialReady),
    visualScoreParity:
      !before.qualityAndTopology.hasRealForensics ||
      Math.abs(after.qualityAndTopology.visualScore - before.qualityAndTopology.visualScore) <= 1,
    lumaMetricConcordance: lumaDiff <= 0.5,
    pngCrcSpeedupOver2_5x: pngCrcSpeedupP95 >= 2.5,
    forensicsSpeedupOver2_5xOrUpgradedFromFallback:
      !before.qualityAndTopology.hasRealForensics || forensicsSpeedupP95 >= 2.5,
    glbWatertightManifoldVerified: Boolean(
      after.qualityAndTopology.pngInspectOk &&
      after.qualityAndTopology.glbInspectOk &&
      topo &&
      topo.vertexCount === after.dataset.expectedVertices &&
      topo.triangleCount === after.dataset.expectedTriangles &&
      topo.uniqueEdges === after.dataset.expectedUniqueEdges &&
      topo.openBoundaryEdges === 0 &&
      topo.nonManifoldEdges === 0 &&
      topo.isWatertightManifold === true
    ),
    nonBlockingEventLoop:
      after.eventLoop.maxLagMs < before.eventLoop.maxLagMs || after.eventLoop.maxLagMs <= 25.0
  };
  const passed = Object.values(gates).every(Boolean);

  return {
    passed,
    gates,
    deltas: {
      warmForensicsP50BeforeMs: before.benchmarks.warmForensics2560x1440.p50Ms,
      warmForensicsP50AfterMs: after.benchmarks.warmForensics2560x1440.p50Ms,
      warmForensicsP50SpeedupX: forensicsSpeedupP50,
      warmForensicsP95SpeedupX: forensicsSpeedupP95,
      warmPngCrcP50BeforeMs: before.benchmarks.warmInspectPngCrc.p50Ms,
      warmPngCrcP50AfterMs: after.benchmarks.warmInspectPngCrc.p50Ms,
      warmPngCrcP50SpeedupX: pngCrcSpeedupP50,
      warmPngCrcP95SpeedupX: pngCrcSpeedupP95,
      warmGlbP50BeforeMs: before.benchmarks.warmInspectGlb32kTris.p50Ms,
      warmGlbP50AfterMs: after.benchmarks.warmInspectGlb32kTris.p50Ms,
      warmGlbP50SpeedupX: glbSpeedupP50,
      lumaMeanBefore: before.qualityAndTopology.lumaMean,
      lumaMeanAfter: after.qualityAndTopology.lumaMean,
      eventLoopMaxLagBeforeMs: before.eventLoop.maxLagMs,
      eventLoopMaxLagAfterMs: after.eventLoop.maxLagMs,
      maxTimerDriftBeforeMs: before.eventLoop.maxTimerDriftMs,
      maxTimerDriftAfterMs: after.eventLoop.maxTimerDriftMs
    }
  };
}

async function seedSyntheticPolyglotRepo(benchRoot) {
  const pkgCount = 8;
  const filesPerPkg = 30; // 240 polyglot source files (.mjs, .ts, .py, .rs)
  const pending = [];
  let totalFiles = 0;

  for (let p = 0; p < pkgCount; p++) {
    const pkgDir = path.join(benchRoot, `pkg_${String(p).padStart(2, '0')}`);
    fs.mkdirSync(pkgDir, { recursive: true });
    for (let f = 0; f < filesPerPkg; f++) {
      const idx = p * filesPerPkg + f;
      const modKind = f % 4;
      if (modKind === 0) {
        const prevRel = f >= 4 ? `./mod_${String(f - 4).padStart(2, '0')}.mjs` : null;
        const isTargetSearch = p === 6 && f === 16;
        const body = [
          prevRel ? `import { helperMjs_${p}_${f - 4} } from '${prevRel}';` : '// root mjs module',
          '',
          `export class ServiceCluster_${p}_${f} {`,
          '  constructor(cfg = {}) {',
          '    this.scale = cfg.scale ?? 1;',
          '  }',
          `  computeFlux_${idx}(alpha, beta) {`,
          '    return (alpha * this.scale) + beta;',
          '  }',
          '}',
          '',
          isTargetSearch
            ? [
                'export class MatrixHarmonicSolver {',
                '  solveEigenValue(matrix, dampingFactor = 0.85) {',
                '    const eigenValue = matrix.reduce((a, b) => a + b, 0) * dampingFactor;',
                '    return { ok: true, eigenValue };',
                '  }',
                '}'
              ].join('\n')
            : '',
          `export function helperMjs_${p}_${f}(input) {`,
          `  const base = ${prevRel ? `helperMjs_${p}_${f - 4}(input)` : 'Number(input || 0)'};`,
          `  return base + ${idx + 1};`,
          '}',
          '// filler commentary lines for realistic file density\n'.repeat(18)
        ].join('\n');
        pending.push(fsp.writeFile(path.join(pkgDir, `mod_${String(f).padStart(2, '0')}.mjs`), body, 'utf8'));
      } else if (modKind === 1) {
        const isTargetSym = p === 4 && f === 13;
        const isDeepSym = p === 7 && f === 21;
        const body = [
          `export interface TelemetryPacket_${p}_${f} {`,
          '  timestampMs: number;',
          '  values: number[];',
          '}',
          '',
          isTargetSym
            ? [
                '// Calibrates multi-axis sensor tensor weights',
                'export function calibrateTelemetryTensor(packet, gain = 1.25) {',
                '  const scaled = packet.values.map((v) => v * gain);',
                '  if (scaled.length === 0) {',
                '    return { calibrated: false, norm: 0 };',
                '  }',
                '  const norm = scaled.reduce((acc, v) => acc + v * v, 0);',
                '  return { calibrated: true, norm };',
                '}'
              ].join('\n')
            : isDeepSym
              ? [
                  'export function deepHorizonTensor(values) {',
                  '  return values.length + 231;',
                  '}'
                ].join('\n')
              : '',
          `export function transformTs_${p}_${f}(pkt) {`,
          '  return pkt.values.length * 2;',
          '}',
          '// typescript module padding\n'.repeat(18)
        ].join('\n');
        pending.push(fsp.writeFile(path.join(pkgDir, `mod_${String(f).padStart(2, '0')}.ts`), body, 'utf8'));
      } else if (modKind === 2) {
        const isTargetXerj = p === 5 && f === 18;
        const body = [
          'import math',
          '',
          `class WorkerPipeline_${p}_${f}:`,
          '    def __init__(self, factor: float = 1.0):',
          '        self.factor = factor',
          '',
          isTargetXerj
            ? [
                'def computeQuantumOrbit(radius: float, mass: float) -> dict:',
                '    velocity = math.sqrt(max(mass, 0.0) / max(radius, 1e-6))',
                '    angular_momentum = velocity * radius',
                '    return {"velocity": velocity, "momentum": angular_momentum}'
              ].join('\n')
            : `def run_py_step_${p}_${f}(x: float) -> float:\n    return math.sin(x) + ${idx}.0`,
          '# python module padding\n'.repeat(18)
        ].join('\n');
        pending.push(fsp.writeFile(path.join(pkgDir, `mod_${String(f).padStart(2, '0')}.py`), body, 'utf8'));
      } else {
        const body = [
          `pub struct KernelNode_${p}_${f} {`,
          '    pub id: u64,',
          '    pub weight: f64,',
          '}',
          '',
          `pub fn evaluate_kernel_${p}_${f}(node: &KernelNode_${p}_${f}, delta: f64) -> f64 {`,
          `    (node.id as f64) * node.weight + delta + ${idx}.0`,
          '}',
          '// rust module padding\n'.repeat(18)
        ].join('\n');
        pending.push(fsp.writeFile(path.join(pkgDir, `mod_${String(f).padStart(2, '0')}.rs`), body, 'utf8'));
      }
      totalFiles++;
      if (pending.length >= 64) {
        await Promise.all(pending.splice(0, pending.length));
      }
    }
  }
  if (pending.length) await Promise.all(pending);
  fs.mkdirSync(path.join(benchRoot, 'node_modules', 'ignored_pkg'), { recursive: true });
  fs.writeFileSync(
    path.join(benchRoot, 'node_modules', 'ignored_pkg', 'index.js'),
    'export function calibrateTelemetryTensor() { return "WRONG_NODE_MODULES"; }\n',
    'utf8'
  );
  return { expectedSourceFiles: totalFiles };
}

async function runStage4(opts) {
  if (opts.phase === 'before') {
    process.env.MCP_DISABLE_RUST_CODE_INDEX = '1';
  } else {
    delete process.env.MCP_DISABLE_RUST_CODE_INDEX;
  }

  const cgPath = fs.existsSync(path.join(projectRoot, 'src', 'ide', 'ide-code-graph.mjs'))
    ? path.join(projectRoot, 'src', 'ide', 'ide-code-graph.mjs')
    : path.join(projectRoot, 'ide-code-graph.mjs');
  const xpPath = fs.existsSync(path.join(projectRoot, 'src', 'ide', 'xerj-provider.mjs'))
    ? path.join(projectRoot, 'src', 'ide', 'xerj-provider.mjs')
    : path.join(projectRoot, 'xerj-provider.mjs');

  const cgMod = await import(pathToFileURL(cgPath).href);
  const xpMod = await import(pathToFileURL(xpPath).href);
  const { localCodeSearch, readSymbol, extractLocalFileOutline, analyzeCodeGraph } = cgMod;
  const { createXerjProvider } = xpMod;

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mcp-bench-s4-${opts.phase}-`));
  const rustBinCand1 = path.join(projectRoot, 'dist', 'bin', 'mcp-code-index.exe');
  const rustBinCand2 = path.join(projectRoot, 'bin', 'mcp-code-index.exe');
  const rustBinPath = fs.existsSync(rustBinCand1) ? rustBinCand1 : rustBinCand2;
  const rustBinSize = fs.existsSync(rustBinPath) ? fs.statSync(rustBinPath).size : null;

  const jailedBenchPath = async (r, rel) => {
    const resolved = path.resolve(r, rel || '.');
    const normRoot = path.resolve(r);
    if (resolved !== normRoot && !resolved.startsWith(normRoot + path.sep)) {
      throw new Error('Path escape denied');
    }
    return resolved;
  };

  try {
    const { expectedSourceFiles } = await seedSyntheticPolyglotRepo(benchRoot);
    if (opts.phase !== 'before' && typeof cgMod.prewarmRustCodeIndexDaemon === 'function') {
      await cgMod.prewarmRustCodeIndexDaemon();
    }

    // Prime initial workspace index once for cold measurement
    const coldSearchSamples = [];
    for (let i = 0; i < 1; i++) {
      const t0 = performance.now();
      await localCodeSearch({
        root: benchRoot,
        query: 'MatrixHarmonicSolver eigenValue',
        limit: 5,
        jailedPath: jailedBenchPath
      });
      coldSearchSamples.push(performance.now() - t0);
    }

    const rssBefore = process.memoryUsage().rss;
    const warmEld = monitorEventLoopDelay({ resolution: 1 });
    let maxTimerDriftMs = 0;
    let lastTick = performance.now();
    let measuring = false;
    const driftTimer = setInterval(() => {
      const now = performance.now();
      if (measuring) {
        const drift = Math.max(0, now - lastTick - 4);
        if (drift > maxTimerDriftMs) maxTimerDriftMs = drift;
      }
      lastTick = now;
    }, 4);

    // 1. End-to-end xerjProvider.search (3 runs so dead :9200 in 'before' stays <10s)
    const provider = createXerjProvider({ root: benchRoot });
    const xerjSearchSamples = [];
    let xerjOutSample = '';
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      xerjOutSample = await provider.search('computeQuantumOrbit velocity', 5);
      xerjSearchSamples.push(performance.now() - t0);
    }

    lastTick = performance.now();
    measuring = true;
    warmEld.enable();

    // 2. Direct localCodeSearch (10 warm runs — pure JS vs Rust BM25 without :9200 HTTP)
    const directSearchRuns = Math.min(12, Math.max(8, opts.warmRuns));
    const directSearchSamples = [];
    let lastSearchHits = [];
    for (let i = 0; i < directSearchRuns; i++) {
      const t0 = performance.now();
      lastSearchHits = await localCodeSearch({
        root: benchRoot,
        query: 'MatrixHarmonicSolver eigenValue',
        limit: 5,
        jailedPath: jailedBenchPath
      });
      directSearchSamples.push(performance.now() - t0);
    }

    // 3. Direct readSymbol across 240 files (10 warm runs — pure JS vs Rust symbol index)
    const symRuns = Math.min(12, Math.max(8, opts.warmRuns));
    const readSymSamples = [];
    let lastSym = null;
    for (let i = 0; i < symRuns; i++) {
      const t0 = performance.now();
      lastSym = await readSymbol({
        root: benchRoot,
        symbol: 'calibrateTelemetryTensor',
        context_lines: 0,
        jailedPath: jailedBenchPath
      });
      readSymSamples.push(performance.now() - t0);
    }

    // 4. Direct analyzeCodeGraph('repo_map') across 240 files + 12-iter PageRank (8 warm runs)
    const repoMapRuns = Math.min(8, Math.max(5, opts.warmRuns));
    const repoMapSamples = [];
    let lastRepoMap = null;
    for (let i = 0; i < repoMapRuns; i++) {
      const t0 = performance.now();
      lastRepoMap = await analyzeCodeGraph({
        root: benchRoot,
        mode: 'repo_map',
        limit: 10,
        jailedPath: jailedBenchPath
      });
      repoMapSamples.push(performance.now() - t0);
    }

    const deepSym = await readSymbol({
      root: benchRoot,
      symbol: 'deepHorizonTensor',
      context_lines: 0,
      jailedPath: jailedBenchPath
    });

    const outlineOut = await extractLocalFileOutline(
      path.join(benchRoot, 'pkg_04', 'mod_13.ts'),
      'pkg_04/mod_13.ts'
    );

    warmEld.disable();
    measuring = false;
    clearInterval(driftTimer);
    const rssAfter = process.memoryUsage().rss;

    if (typeof cgMod.shutdownRustCodeIndexDaemon === 'function') {
      await cgMod.shutdownRustCodeIndexDaemon();
    }

    return {
      stage: 4,
      component: 'mcp-code-index (Polyglot Symbol Table, Inverted Okapi BM25 & PageRank Repo Map)',
      phase: opts.phase,
      rustEnabled: opts.phase !== 'before',
      rustBinaryBytes: rustBinSize,
      host: os.hostname(),
      measuredAt: new Date().toISOString(),
      dataset: {
        expectedSourceFiles,
        repoMapIndexedFiles: lastRepoMap?.totalFilesIndexed ?? 0
      },
      concordance: {
        xerjMatchedQuantumOrbit: xerjOutSample.includes('pkg_05/mod_18.py') && xerjOutSample.includes('computeQuantumOrbit'),
        topSearchPath: lastSearchHits[0]?.path ?? null,
        symbolFound: Boolean(lastSym?.found),
        symbolPath: lastSym?.path ?? null,
        symbolKind: lastSym?.kind ?? null,
        symbolStartLine: lastSym?.symbol_start_line ?? null,
        symbolEndLine: lastSym?.symbol_end_line ?? null,
        deepSymbolBeyond200Found: Boolean(deepSym?.found),
        outlineMatched: typeof outlineOut === 'string' && outlineOut.includes('calibrateTelemetryTensor')
      },
      eventLoop: {
        p99LagMs: Number((warmEld.percentile(99) / 1e6).toFixed(3)),
        maxLagMs: Number((warmEld.max / 1e6).toFixed(3)),
        maxTimerDriftMs: Number(maxTimerDriftMs.toFixed(3))
      },
      memory: {
        nodeRssBeforeMB: Number((rssBefore / (1024 * 1024)).toFixed(2)),
        nodeRssAfterMB: Number((rssAfter / (1024 * 1024)).toFixed(2)),
        nodeRssDeltaMB: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2))
      },
      benchmarks: {
        coldInitialIndexSearch: summarizeSamples(coldSearchSamples),
        xerjProviderSearch: summarizeSamples(xerjSearchSamples),
        warmDirectCodeSearch: summarizeSamples(directSearchSamples),
        warmDirectReadSymbol: summarizeSamples(readSymSamples),
        warmRepoMapPageRank: summarizeSamples(repoMapSamples)
      }
    };
  } finally {
    try {
      fs.rmSync(benchRoot, { recursive: true, force: true });
    } catch {}
  }
}

function compareStage4(before, after) {
  const xerjSpeedupP50 = Number(
    (before.benchmarks.xerjProviderSearch.p50Ms / Math.max(0.01, after.benchmarks.xerjProviderSearch.p50Ms)).toFixed(2)
  );
  const searchSpeedupP50 = Number(
    (before.benchmarks.warmDirectCodeSearch.p50Ms / Math.max(0.01, after.benchmarks.warmDirectCodeSearch.p50Ms)).toFixed(2)
  );
  const searchSpeedupP95 = Number(
    (before.benchmarks.warmDirectCodeSearch.p95Ms / Math.max(0.01, after.benchmarks.warmDirectCodeSearch.p95Ms)).toFixed(2)
  );
  const symSpeedupP50 = Number(
    (before.benchmarks.warmDirectReadSymbol.p50Ms / Math.max(0.01, after.benchmarks.warmDirectReadSymbol.p50Ms)).toFixed(2)
  );
  const symSpeedupP95 = Number(
    (before.benchmarks.warmDirectReadSymbol.p95Ms / Math.max(0.01, after.benchmarks.warmDirectReadSymbol.p95Ms)).toFixed(2)
  );
  const repoMapSpeedupP50 = Number(
    (before.benchmarks.warmRepoMapPageRank.p50Ms / Math.max(0.01, after.benchmarks.warmRepoMapPageRank.p50Ms)).toFixed(2)
  );
  const repoMapSpeedupP95 = Number(
    (before.benchmarks.warmRepoMapPageRank.p95Ms / Math.max(0.01, after.benchmarks.warmRepoMapPageRank.p95Ms)).toFixed(2)
  );

  const gates = {
    exactFileCountParity:
      after.dataset.repoMapIndexedFiles === after.dataset.expectedSourceFiles,
    exactSymbolDefinitionParity:
      after.concordance.symbolFound === true &&
      after.concordance.symbolPath === before.concordance.symbolPath &&
      after.concordance.symbolKind === before.concordance.symbolKind &&
      after.concordance.symbolStartLine === before.concordance.symbolStartLine &&
      after.concordance.symbolEndLine === before.concordance.symbolEndLine,
    topSearchAndOutlineParity:
      after.concordance.xerjMatchedQuantumOrbit === true &&
      after.concordance.topSearchPath === 'pkg_06/mod_16.mjs' &&
      after.concordance.outlineMatched === true,
    directCodeSearchSpeedupOver2_5x: searchSpeedupP95 >= 2.5,
    directReadSymbolSpeedupOver2_5x: symSpeedupP95 >= 2.5,
    repoMapSpeedupOver2_5x: repoMapSpeedupP95 >= 2.5,
    nonBlockingEventLoop:
      after.eventLoop.maxLagMs <= before.eventLoop.maxLagMs || after.eventLoop.maxLagMs <= 25.0
  };
  const passed = Object.values(gates).every(Boolean);

  return {
    passed,
    gates,
    deltas: {
      xerjProviderP50BeforeMs: before.benchmarks.xerjProviderSearch.p50Ms,
      xerjProviderP50AfterMs: after.benchmarks.xerjProviderSearch.p50Ms,
      xerjProviderP50SpeedupX: xerjSpeedupP50,
      directSearchP50BeforeMs: before.benchmarks.warmDirectCodeSearch.p50Ms,
      directSearchP50AfterMs: after.benchmarks.warmDirectCodeSearch.p50Ms,
      directSearchP50SpeedupX: searchSpeedupP50,
      directSearchP95SpeedupX: searchSpeedupP95,
      readSymbolP50BeforeMs: before.benchmarks.warmDirectReadSymbol.p50Ms,
      readSymbolP50AfterMs: after.benchmarks.warmDirectReadSymbol.p50Ms,
      readSymbolP50SpeedupX: symSpeedupP50,
      readSymbolP95SpeedupX: symSpeedupP95,
      repoMapP50BeforeMs: before.benchmarks.warmRepoMapPageRank.p50Ms,
      repoMapP50AfterMs: after.benchmarks.warmRepoMapPageRank.p50Ms,
      repoMapP50SpeedupX: repoMapSpeedupP50,
      repoMapP95SpeedupX: repoMapSpeedupP95,
      eventLoopMaxLagBeforeMs: before.eventLoop.maxLagMs,
      eventLoopMaxLagAfterMs: after.eventLoop.maxLagMs
    }
  };
}

function detectBenchPython() {
  const candidates = [
    process.env.PYTHON_EXE,
    'C:\\\\Python314\\\\python.exe',
    'C:\\\\Python313\\\\python.exe',
    'C:\\\\Python312\\\\python.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'python.exe')
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {}
  }
  return 'python';
}

function benchExecFileAsync(bin, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err?.code ?? 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? err.message : null
      });
    });
  });
}

async function runStage5(opts) {
  if (opts.phase === 'before') {
    process.env.MCP_DISABLE_RUST_HOST_GUARD = '1';
  } else {
    delete process.env.MCP_DISABLE_RUST_HOST_GUARD;
  }

  const hgPath = fs.existsSync(path.join(projectRoot, 'src', 'infra', 'host-resource-guard.mjs'))
    ? path.join(projectRoot, 'src', 'infra', 'host-resource-guard.mjs')
    : path.join(projectRoot, 'host-resource-guard.mjs');
  const adPath = path.join(projectRoot, 'mcp-autostart-daemon.mjs');

  const hgMod = await import(pathToFileURL(hgPath).href);
  const adMod = await import(pathToFileURL(adPath).href);
  const { computeLayaCpuAffinity, runHostResourceGuard } = hgMod;
  const { releaseOrphanedWin32Modifiers } = adMod;

  const rustBinCand1 = path.join(projectRoot, 'dist', 'bin', 'mcp-host-guard.exe');
  const rustBinCand2 = path.join(projectRoot, 'bin', 'mcp-host-guard.exe');
  const rustBinPath = fs.existsSync(rustBinCand1) ? rustBinCand1 : rustBinCand2;
  const rustBinSize = fs.existsSync(rustBinPath) ? fs.statSync(rustBinPath).size : null;

  const expectedAffinity = computeLayaCpuAffinity(os.cpus().length);
  const dummyChild = spawn(
    process.execPath,
    ['-e', '/* laya-agent server.mjs */ setInterval(() => {}, 60000)'],
    { windowsHide: true, stdio: 'ignore' }
  );

  try {
    await new Promise((r) => setTimeout(r, 120));
    if (opts.phase !== 'before' && typeof hgMod.prewarmRustHostGuardDaemon === 'function') {
      await hgMod.prewarmRustHostGuardDaemon();
    }

    const detectHostPython = async () => detectBenchPython();

    // Cold probe once
    const coldSamples = [];
    let coldRes = null;
    {
      const t0 = performance.now();
      coldRes = await runHostResourceGuard({
        reason: 'bench-cold',
        detectHostPython,
        execFileAsync: benchExecFileAsync,
        probeRunner: async ({ plan }) => ({
          dummyFound: plan.layaTargets.some((t) => t.pid === dummyChild.pid),
          layaCount: plan.layaTargets.length
        })
      });
      coldSamples.push(performance.now() - t0);
    }

    const rssBefore = process.memoryUsage().rss;
    const warmEld = monitorEventLoopDelay({ resolution: 1 });
    let maxTimerDriftMs = 0;
    let lastTick = performance.now();
    let measuring = false;
    const driftTimer = setInterval(() => {
      const now = performance.now();
      if (measuring) {
        const drift = Math.max(0, now - lastTick - 4);
        if (drift > maxTimerDriftMs) maxTimerDriftMs = drift;
      }
      lastTick = now;
    }, 4);

    lastTick = performance.now();
    measuring = true;
    warmEld.enable();

    // 1. Warm Host Resource Guard Snapshot + Planner
    const snapRuns = opts.phase === 'before' ? 2 : 8;
    const snapSamples = [];
    let lastSnapRes = coldRes;
    for (let i = 0; i < snapRuns; i++) {
      const t0 = performance.now();
      lastSnapRes = await runHostResourceGuard({
        reason: 'bench-snapshot',
        detectHostPython,
        execFileAsync: benchExecFileAsync,
        probeRunner: async ({ plan }) => ({
          dummyFound: plan.layaTargets.some((t) => t.pid === dummyChild.pid),
          layaCount: plan.layaTargets.length,
          lsCount: plan.languageServerBoostPids.length,
          reapCount: plan.reapTargets.length
        })
      });
      snapSamples.push(performance.now() - t0);
    }

    // 2. Warm Full Host Resource Guard Snapshot + Live Priority/Affinity Apply on Owned Dummy Child
    const applyRuns = opts.phase === 'before' ? 2 : 8;
    const applySamples = [];
    let lastApplyRes = null;
    for (let i = 0; i < applyRuns; i++) {
      const t0 = performance.now();
      lastApplyRes = await runHostResourceGuard({
        reason: 'bench-apply',
        detectHostPython,
        execFileAsync: benchExecFileAsync
      });
      applySamples.push(performance.now() - t0);
    }

    // 3. Warm Win32 Orphaned-Modifier Guard Check (dryRun: true)
    const modRuns = opts.phase === 'before' ? 4 : 10;
    const modSamples = [];
    let lastModRes = null;
    for (let i = 0; i < modRuns; i++) {
      const t0 = performance.now();
      lastModRes = await releaseOrphanedWin32Modifiers({
        minIdleMs: 1500,
        reason: 'bench-modifier',
        dryRun: true
      });
      modSamples.push(performance.now() - t0);
    }

    warmEld.disable();
    measuring = false;
    clearInterval(driftTimer);
    const rssAfter = process.memoryUsage().rss;

    if (typeof hgMod.shutdownRustHostGuardDaemon === 'function') {
      await hgMod.shutdownRustHostGuardDaemon();
    }

    const dummyEntry = Array.isArray(lastApplyRes?.throttledLaya)
      ? lastApplyRes.throttledLaya.find((t) => t.pid === dummyChild.pid)
      : null;
    const affinityMatched = Boolean(
      dummyEntry &&
      Array.isArray(dummyEntry.affinity) &&
      JSON.stringify([...dummyEntry.affinity].sort((a, b) => a - b)) ===
        JSON.stringify([...expectedAffinity].sort((a, b) => a - b))
    );

    return {
      stage: 5,
      component: 'mcp-host-guard (Win32 Toolhelp32/PEB Process Guard, CPU Affinity/Priority & Stuck-Modifier Healer)',
      phase: opts.phase,
      rustEnabled: opts.phase !== 'before',
      rustBinaryBytes: rustBinSize,
      host: os.hostname(),
      measuredAt: new Date().toISOString(),
      dataset: {
        logicalCpus: os.cpus().length,
        expectedAffinity,
        dummyPid: dummyChild.pid
      },
      concordance: {
        snapshotOk: Boolean(lastSnapRes?.ok),
        snapshotError: lastSnapRes?.error ?? null,
        dummyFoundInPebSnapshot: Boolean(lastSnapRes?.dummyFound),
        applyOk: Boolean(lastApplyRes?.ok),
        dummyAffinityVerified: affinityMatched,
        modifierGuardOk: Boolean(lastModRes?.ok),
        modifierStuckArrayValid: Array.isArray(lastModRes?.stuck)
      },
      eventLoop: {
        p99LagMs: Number((warmEld.percentile(99) / 1e6).toFixed(3)),
        maxLagMs: Number((warmEld.max / 1e6).toFixed(3)),
        maxTimerDriftMs: Number(maxTimerDriftMs.toFixed(3))
      },
      memory: {
        nodeRssBeforeMB: Number((rssBefore / (1024 * 1024)).toFixed(2)),
        nodeRssAfterMB: Number((rssAfter / (1024 * 1024)).toFixed(2)),
        nodeRssDeltaMB: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2))
      },
      benchmarks: {
        coldGuardSnapshot: summarizeSamples(coldSamples),
        warmGuardSnapshotAndPlan: summarizeSamples(snapSamples),
        warmGuardFullCycleApply: summarizeSamples(applySamples),
        warmWin32ModifierGuard: summarizeSamples(modSamples)
      }
    };
  } finally {
    try {
      dummyChild.kill();
    } catch {}
  }
}

function compareStage5(before, after) {
  const snapSpeedupP50 = Number(
    (before.benchmarks.warmGuardSnapshotAndPlan.p50Ms / Math.max(0.01, after.benchmarks.warmGuardSnapshotAndPlan.p50Ms)).toFixed(2)
  );
  const snapSpeedupP95 = Number(
    (before.benchmarks.warmGuardSnapshotAndPlan.p95Ms / Math.max(0.01, after.benchmarks.warmGuardSnapshotAndPlan.p95Ms)).toFixed(2)
  );
  const applySpeedupP50 = Number(
    (before.benchmarks.warmGuardFullCycleApply.p50Ms / Math.max(0.01, after.benchmarks.warmGuardFullCycleApply.p50Ms)).toFixed(2)
  );
  const applySpeedupP95 = Number(
    (before.benchmarks.warmGuardFullCycleApply.p95Ms / Math.max(0.01, after.benchmarks.warmGuardFullCycleApply.p95Ms)).toFixed(2)
  );
  const modSpeedupP50 = Number(
    (before.benchmarks.warmWin32ModifierGuard.p50Ms / Math.max(0.01, after.benchmarks.warmWin32ModifierGuard.p50Ms)).toFixed(2)
  );
  const modSpeedupP95 = Number(
    (before.benchmarks.warmWin32ModifierGuard.p95Ms / Math.max(0.01, after.benchmarks.warmWin32ModifierGuard.p95Ms)).toFixed(2)
  );

  const gates = {
    pebCmdlineAndSnapshotParity: Boolean(
      after.concordance.snapshotOk &&
      after.concordance.dummyFoundInPebSnapshot
    ),
    livePriorityAndCpuAffinityVerified: Boolean(
      after.concordance.applyOk &&
      after.concordance.dummyAffinityVerified
    ),
    win32ModifierGuardVerified: Boolean(
      after.concordance.modifierGuardOk &&
      after.concordance.modifierStuckArrayValid
    ),
    snapshotSpeedupOver2_5xOrUpgradedFromNoPsutil:
      !before.concordance.snapshotOk || snapSpeedupP95 >= 2.5,
    applySpeedupOver2_5xOrUpgradedFromNoPsutil:
      !before.concordance.applyOk || applySpeedupP95 >= 2.5,
    modifierGuardSpeedupOver2_5x: modSpeedupP95 >= 2.5,
    nonBlockingEventLoop:
      after.eventLoop.maxLagMs <= before.eventLoop.maxLagMs || after.eventLoop.maxLagMs <= 25.0
  };
  const passed = Object.values(gates).every(Boolean);

  return {
    passed,
    gates,
    deltas: {
      snapshotP50BeforeMs: before.benchmarks.warmGuardSnapshotAndPlan.p50Ms,
      snapshotP50AfterMs: after.benchmarks.warmGuardSnapshotAndPlan.p50Ms,
      snapshotP50SpeedupX: snapSpeedupP50,
      snapshotP95SpeedupX: snapSpeedupP95,
      fullApplyP50BeforeMs: before.benchmarks.warmGuardFullCycleApply.p50Ms,
      fullApplyP50AfterMs: after.benchmarks.warmGuardFullCycleApply.p50Ms,
      fullApplyP50SpeedupX: applySpeedupP50,
      fullApplyP95SpeedupX: applySpeedupP95,
      modifierGuardP50BeforeMs: before.benchmarks.warmWin32ModifierGuard.p50Ms,
      modifierGuardP50AfterMs: after.benchmarks.warmWin32ModifierGuard.p50Ms,
      modifierGuardP50SpeedupX: modSpeedupP50,
      modifierGuardP95SpeedupX: modSpeedupP95,
      beforeHadPsutil: before.concordance.snapshotOk,
      eventLoopMaxLagBeforeMs: before.eventLoop.maxLagMs,
      eventLoopMaxLagAfterMs: after.eventLoop.maxLagMs
    }
  };
}

async function main() {
  const opts = parseArgs(process.argv);
  let report;
  if (opts.stage === 1) {
    report = runStage1(opts);
    if (opts.compare) {
      const beforePath = path.resolve(projectRoot, opts.compare);
      const beforeJson = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
      report.comparison = compareStage1(beforeJson, report);
    }
  } else if (opts.stage === 2) {
    report = await runStage2(opts);
    if (opts.compare) {
      const beforePath = path.resolve(projectRoot, opts.compare);
      const beforeJson = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
      report.comparison = compareStage2(beforeJson, report);
    }
  } else if (opts.stage === 3) {
    report = await runStage3(opts);
    if (opts.compare) {
      const beforePath = path.resolve(projectRoot, opts.compare);
      const beforeJson = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
      report.comparison = compareStage3(beforeJson, report);
    }
  } else if (opts.stage === 4) {
    report = await runStage4(opts);
    if (opts.compare) {
      const beforePath = path.resolve(projectRoot, opts.compare);
      const beforeJson = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
      report.comparison = compareStage4(beforeJson, report);
    }
  } else if (opts.stage === 5) {
    report = await runStage5(opts);
    if (opts.compare) {
      const beforePath = path.resolve(projectRoot, opts.compare);
      const beforeJson = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
      report.comparison = compareStage5(beforeJson, report);
    }
  } else {
    throw new Error(`Stage ${opts.stage} benchmark harness not yet configured.`);
  }

  if (opts.out) {
    const outPath = path.resolve(projectRoot, opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
