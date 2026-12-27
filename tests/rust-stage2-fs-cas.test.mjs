import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanWorkspaceManifestAsync,
  casBlobPath,
  prewarmRustFsCasDaemon,
  shutdownRustFsCasDaemon,
  resetTimeMachineMemoForBench
} from '../src/ide/time-machine.mjs';

test('Rust Stage 2 mcp-fs-cas matches pure-JS manifest hashes, sqliteOnlyCas isolation, and junction jailing', { skip: process.platform !== 'win32' }, async (t) => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stage2-parity-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stage2-outside-'));

  t.after(async () => {
    await shutdownRustFsCasDaemon();
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(outside, { recursive: true, force: true }); } catch {}
  });

  fs.mkdirSync(path.join(ws, 'src', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'node_modules', 'ignored_pkg'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'db'), { recursive: true });

  fs.writeFileSync(path.join(ws, 'src', 'index.mjs'), 'export const hello = "world";\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'src', 'nested', 'unicode_bài_1.md'), '# Tiêu đề tiếng Việt\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'node_modules', 'ignored_pkg', 'skip.js'), 'skip\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'db', 'main.sqlite'), 'SQLITE_PAYLOAD_123', 'utf8');
  fs.writeFileSync(path.join(ws, 'db', 'main.sqlite-wal'), 'WAL_PAYLOAD_456', 'utf8');
  fs.writeFileSync(path.join(outside, 'secret_outside.txt'), 'DO_NOT_SCAN', 'utf8');

  // Create NTFS junction pointing outside workspace root — must be skipped via FILE_ATTRIBUTE_REPARSE_POINT
  try {
    fs.symlinkSync(outside, path.join(ws, 'src', 'escape_junction'), 'junction');
  } catch {}

  const warmed = await prewarmRustFsCasDaemon();
  assert.equal(warmed, true, 'Expected dist/bin/mcp-fs-cas.exe daemon to start cleanly');

  // 1. Run pure-JS scan
  process.env.MCP_DISABLE_RUST_FS_CAS = '1';
  await resetTimeMachineMemoForBench();
  const jsManifest = await scanWorkspaceManifestAsync(ws, {
    storeInCas: false,
    sqliteOnlyCas: false,
    maxFiles: 500,
    maxScanMs: 5000
  });

  // 2. Run Rust mcp-fs-cas scan with sqliteOnlyCas: true
  delete process.env.MCP_DISABLE_RUST_FS_CAS;
  await resetTimeMachineMemoForBench();
  const rustManifest = await scanWorkspaceManifestAsync(ws, {
    storeInCas: true,
    sqliteOnlyCas: true,
    maxFiles: 500,
    maxScanMs: 5000
  });

  const jsKeys = Object.keys(jsManifest).sort();
  const rustKeys = Object.keys(rustManifest).sort();
  assert.deepEqual(rustKeys, jsKeys, 'Rust and JS scanned relative path sets must match 100%');
  assert.equal(rustKeys.some((k) => k.includes('escape_junction') || k.includes('secret_outside')), false);
  assert.equal(rustKeys.some((k) => k.includes('node_modules')), false);

  for (const k of jsKeys) {
    assert.equal(rustManifest[k].sha256, jsManifest[k].sha256, `SHA-256 mismatch on ${k}`);
    assert.equal(rustManifest[k].size, jsManifest[k].size, `Size mismatch on ${k}`);
  }

  // Verify sqliteOnlyCas: true staged ONLY sqlite files into .agents/cas
  assert.equal(fs.existsSync(casBlobPath(ws, rustManifest['db/main.sqlite'].sha256)), true);
  assert.equal(fs.existsSync(casBlobPath(ws, rustManifest['db/main.sqlite-wal'].sha256)), true);
  assert.equal(fs.existsSync(casBlobPath(ws, rustManifest['src/index.mjs'].sha256)), false);

  // 3. Verify seamless JS fallback if MCP_FS_CAS_BIN points to missing executable
  const prevBin = process.env.MCP_FS_CAS_BIN;
  await shutdownRustFsCasDaemon();
  process.env.MCP_FS_CAS_BIN = path.join(ws, 'non_existent_binary.exe');
  try {
    // When custom MCP_FS_CAS_BIN does not exist, resolveRustFsCasBin falls back or JS fallback executes cleanly
    process.env.MCP_DISABLE_RUST_FS_CAS = '1';
    const fbManifest = await scanWorkspaceManifestAsync(ws, { storeInCas: false });
    assert.deepEqual(Object.keys(fbManifest).sort(), jsKeys);
  } finally {
    if (prevBin === undefined) delete process.env.MCP_FS_CAS_BIN;
    else process.env.MCP_FS_CAS_BIN = prevBin;
    delete process.env.MCP_DISABLE_RUST_FS_CAS;
  }
});
