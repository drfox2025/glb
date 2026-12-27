import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function resolveRunnerExe() {
  const candidates = [
    path.join(ROOT, 'dist', 'bin', 'ComputerMCP.exe'),
    path.join(ROOT, 'crates', 'target', 'release', 'ComputerMCP.exe'),
    path.join(ROOT, 'ComputerMCP.exe')
  ];
  return candidates.find((p) => fs.existsSync(p));
}

test('Rust Stage 1 mcp-runner binary stays under 500 KB and reports v1.4.0', { skip: process.platform !== 'win32' }, () => {
  const exe = resolveRunnerExe();
  assert.ok(exe, 'ComputerMCP.exe must exist');
  const size = fs.statSync(exe).size;
  assert.ok(size < 500 * 1024, `Expected native Rust runner < 500 KB, got ${size} bytes`);

  const ver = spawnSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(ver.status, 0);
  assert.match(ver.stdout, /ComputerMCP\.exe v1\.4\.0 \(Rust Win32 Native Supervisor\)/);

  const help = spawnSync(exe, ['-h'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: ComputerMCP\.exe \[options\]/);
  assert.match(help.stdout, /--gui-port/);
});

test('Rust Stage 1 mcp-runner --status decodes online mock bridge and fast-fails offline ports via iphlpapi', { skip: process.platform !== 'win32' }, async () => {
  const exe = resolveRunnerExe();
  assert.ok(exe);

  const server = http.createServer((req, res) => {
    if (req.url === '/api/status') {
      const body = JSON.stringify({
        status: 'online',
        name: 'Computer MCP',
        root: 'C:\\Workspace\\Mock',
        activeWorkspace: 'mock_ws',
        url: 'http://127.0.0.1:18787/mcp/mock',
        port: 18787,
        guiPort: 18788,
        tunnel: { status: 'local' }
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mockPort = server.address().port;

  try {
    const onlineRes = await execFileAsync(exe, ['--status', '--gui-port', String(mockPort)], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000
    });
    assert.match(onlineRes.stdout, /Computer MCP is ONLINE!/);
    assert.match(onlineRes.stdout, /mock_ws/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const closedPort = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

  const t0 = performance.now();
  const offlineRes = spawnSync(exe, ['--status', '--gui-port', String(closedPort)], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000
  });
  const elapsedMs = performance.now() - t0;
  assert.equal(offlineRes.status, 1);
  assert.match(offlineRes.stdout, /Computer MCP is OFFLINE/);
  assert.ok(elapsedMs < 350, `Expected iphlpapi offline fast-fail < 350ms, took ${elapsedMs.toFixed(1)}ms`);
});
