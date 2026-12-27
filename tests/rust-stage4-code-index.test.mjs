import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function resolveIdeModule(name) {
  const srcCand = path.join(projectRoot, 'src', 'ide', name);
  if (fs.existsSync(srcCand)) return srcCand;
  return path.join(projectRoot, name);
}

const jailedTestPath = async (root, rel = '.') => {
  const normRoot = path.resolve(root);
  const target = path.resolve(normRoot, rel);
  if (target !== normRoot && !target.startsWith(normRoot + path.sep)) {
    throw new Error('Path escape denied');
  }
  return target;
};

test('Stage 4 mcp-code-index: check_port instant listener probe, 350-file deep symbol resolution, BM25 subwords, and incremental mtime sync', async () => {
  delete process.env.MCP_DISABLE_RUST_CODE_INDEX;
  const rustMod = await import(pathToFileURL(resolveIdeModule('rust-code-index.mjs')).href);
  const cgMod = await import(pathToFileURL(resolveIdeModule('ide-code-graph.mjs')).href);
  const xpMod = await import(pathToFileURL(resolveIdeModule('xerj-provider.mjs')).href);

  const bin = rustMod.resolveRustCodeIndexBin();
  assert.ok(bin && fs.existsSync(bin), `Expected mcp-code-index.exe binary, got: ${bin}`);
  assert.equal(await rustMod.prewarmRustCodeIndexDaemon(), true);

  // 1. Live vs unbound TCP port check via iphlpapi GetTcpTable/GetTcp6Table
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"hits":{"hits":[]}}');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const livePort = srv.address().port;
  try {
    const liveListening = await rustMod.probeLocalLoopbackHttpUrlViaRust(`http://127.0.0.1:${livePort}`);
    assert.equal(liveListening, true, 'Bound loopback HTTP server should report listening=true');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
  const deadListening = await rustMod.probeLocalLoopbackHttpUrlViaRust(`http://127.0.0.1:${livePort}`);
  assert.equal(deadListening, false, 'Closed loopback port should report listening=false without Winsock SYN delay');

  // 2. 350-file polyglot repo (exceeding legacy 200/250/300 JS caps) + incremental edit sync
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-s4-test-'));
  try {
    for (let i = 0; i < 348; i++) {
      const sub = path.join(tmpRoot, `pkg_${String(Math.floor(i / 30)).padStart(2, '0')}`);
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(
        path.join(sub, `unit_${String(i).padStart(3, '0')}.mjs`),
        `export function fillerUnit_${i}(v) {\n  return v + ${i};\n}\n`,
        'utf8'
      );
    }

    const deepDir = path.join(tmpRoot, 'zz_deep_pkg');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(
      path.join(deepDir, 'deep_solver.ts'),
      [
        ['import { fillerUnit_0 } from', '"../pkg_00/unit_000.mjs";'].join(' '),
        '',
        '// Deep symbol beyond 200-file JS scan limit',
        'export function solveHyperbolicTrajectory(velocityVec, massKg = 42) {',
        '  const base = fillerUnit_0(massKg);',
        '  return { speed: velocityVec.length * base };',
        '}'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(deepDir, 'quantum_kernel.py'),
      [
        'def compute_quantum_eigen_flux(alpha: float, beta: float) -> float:',
        '    return (alpha * 0.85) + beta'
      ].join('\n'),
      'utf8'
    );

    // Deep symbol at file #349 must resolve cleanly
    const sym = await cgMod.readSymbol({
      root: tmpRoot,
      symbol: 'solveHyperbolicTrajectory',
      context_lines: 0,
      jailedPath: jailedTestPath
    });
    assert.equal(sym.found, true);
    assert.equal(sym.path, 'zz_deep_pkg/deep_solver.ts');
    assert.equal(sym.kind, 'function');
    assert.equal(sym.symbol_start_line, 3);
    assert.equal(sym.symbol_end_line, 7);

    // Subword BM25 query ("quantum eigen flux" matching compute_quantum_eigen_flux)
    const passages = await cgMod.localCodeSearch({
      root: tmpRoot,
      query: 'quantum eigen flux',
      limit: 5,
      jailedPath: jailedTestPath
    });
    assert.ok(passages.length >= 1);
    assert.equal(passages[0].path, 'zz_deep_pkg/quantum_kernel.py');
    assert.equal(passages[0].kind, 'def');

    // xerjProvider against unbound port skips SYN timeout in <30ms and resolves deep symbol
    const provider = xpMod.createXerjProvider({
      url: `http://127.0.0.1:${livePort}`,
      root: tmpRoot
    });
    const t0 = performance.now();
    const defText = await provider.def('solveHyperbolicTrajectory');
    const elapsedMs = performance.now() - t0;
    assert.ok(defText.includes('zz_deep_pkg/deep_solver.ts:3 [function]'), defText);
    assert.ok(elapsedMs < 150, `Expected dead-port xerjProvider.def < 150ms, took ${elapsedMs.toFixed(2)}ms`);

    // Incremental mtime/size invalidation on live file edit
    fs.writeFileSync(
      path.join(deepDir, 'deep_solver.ts'),
      [
        ['import { fillerUnit_0 } from', '"../pkg_00/unit_000.mjs";'].join(' '),
        '',
        'export function solveRelativisticHorizon(cFactor) {',
        '  return fillerUnit_0(cFactor) * 299792;',
        '}'
      ].join('\n'),
      'utf8'
    );

    const oldSym = await cgMod.readSymbol({
      root: tmpRoot,
      symbol: 'solveHyperbolicTrajectory',
      context_lines: 0,
      jailedPath: jailedTestPath
    });
    assert.equal(oldSym.found, false, 'Removed symbol should be evicted on incremental sync');

    const newSym = await cgMod.readSymbol({
      root: tmpRoot,
      symbol: 'solveRelativisticHorizon',
      context_lines: 0,
      jailedPath: jailedTestPath
    });
    assert.equal(newSym.found, true, 'Newly added symbol should appear immediately on incremental sync');
    assert.equal(newSym.symbol_start_line, 3);

    // Repo map indexes all 350 files and ranks imported pkg_00/unit_000.mjs highest
    const repoMap = await cgMod.analyzeCodeGraph({
      root: tmpRoot,
      mode: 'repo_map',
      limit: 5,
      jailedPath: jailedTestPath
    });
    assert.equal(repoMap.totalFilesIndexed, 350);
    assert.equal(repoMap.rankedFiles[0].path, 'pkg_00/unit_000.mjs');
    assert.equal(repoMap.rankedFiles[0].importersCount, 1);
  } finally {
    await rustMod.shutdownRustCodeIndexDaemon();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Stage 4 mcp-code-index: MCP_DISABLE_RUST_CODE_INDEX=1 cleanly falls back to pure JS', async () => {
  process.env.MCP_DISABLE_RUST_CODE_INDEX = '1';
  const rustMod = await import(pathToFileURL(resolveIdeModule('rust-code-index.mjs')).href);
  const cgMod = await import(pathToFileURL(resolveIdeModule('ide-code-graph.mjs')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-s4-fallback-'));
  try {
    assert.equal(rustMod.resolveRustCodeIndexBin(), '');
    fs.writeFileSync(
      path.join(tmpRoot, 'sample.mjs'),
      'export function pureJsFallbackFn(x) {\n  return x * 3;\n}\n',
      'utf8'
    );
    const sym = await cgMod.readSymbol({
      root: tmpRoot,
      symbol: 'pureJsFallbackFn',
      context_lines: 0,
      jailedPath: jailedTestPath
    });
    assert.equal(sym.found, true);
    assert.equal(sym.path, 'sample.mjs');
    const hits = await cgMod.localCodeSearch({
      root: tmpRoot,
      query: 'pureJsFallbackFn',
      limit: 5,
      jailedPath: jailedTestPath
    });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].path, 'sample.mjs');
  } finally {
    delete process.env.MCP_DISABLE_RUST_CODE_INDEX;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
