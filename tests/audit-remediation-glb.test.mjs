import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createBridge } from '../bridge.mjs';
import {
  beginTimeMachineTurnAsync,
  finalizeTimeMachineTurn,
  undoWorkspaceTurn,
  readTurnLedgerSync,
  casBlobPath
} from '../src/ide/time-machine.mjs';
import {
  GENESIS_PREV_HASH,
  jcsDumps,
  sha256Hex,
  computeEntryHash,
  canonicalPathStr,
  enforceWorkspaceJevGate
} from '../jev-gate.mjs';
import { auditFile, auditFileCacheClear } from '../src/mesh/gemini-decision.mjs';
import { getDshCandidateDirs, resolveDshSourceHome } from '../src/infra/dependencies.mjs';
import { pruneAgentsStorage } from '../src/infra/agents-retention.mjs';

const SECRET = 'e'.repeat(64);
const decodeText = (res) => JSON.parse(res.content.find((c) => c.type === 'text').text.split('\n\n---\n')[0]);

test('GLB Defect 2: Time-Machine CAS baselines, >4MiB fullScan pre-state CAS, and transactional undo', async (t) => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), 'glb-tm-remed-'));
  t.after(() => fsp.rm(ws, { recursive: true, force: true }).catch(() => {}));

  await fsp.writeFile(path.join(ws, 'a.txt'), 'a-1\n');
  await fsp.writeFile(path.join(ws, 'b.txt'), 'b-1\n');
  const big = crypto.randomBytes(5 * 1024 * 1024);
  await fsp.writeFile(path.join(ws, 'big.bin'), big);

  const fullCtx = await beginTimeMachineTurnAsync(ws, { tool: 'dsh_exec', conversationId: 'c1', fullScan: true });
  await fsp.writeFile(path.join(ws, 'big.bin'), Buffer.from('broken'));
  const bigTurn = await finalizeTimeMachineTurn(fullCtx, { summary: 'mutate big' });
  const undoBig = await undoWorkspaceTurn(ws, { turnId: bigTurn.turnId, mode: 'conversation_safe' });
  assert.equal(undoBig.ok, true);
  assert.equal(Buffer.compare(await fsp.readFile(path.join(ws, 'big.bin')), big), 0);

  const records = readTurnLedgerSync(ws);
  const base = records.find((r) => r.kind === 'baseline');
  assert.ok(base.manifestCasSha256 && base.preState === null);

  // Transactional preflight failure
  const txCtx = await beginTimeMachineTurnAsync(ws, { tool: 'batch_action', conversationId: 'c2', knownTargetPaths: ['a.txt', 'b.txt'] });
  await fsp.writeFile(path.join(ws, 'a.txt'), 'a-2\n');
  await fsp.writeFile(path.join(ws, 'b.txt'), 'b-2\n');
  const txTurn = await finalizeTimeMachineTurn(txCtx, { summary: 'tx' });
  await fsp.rm(casBlobPath(ws, txTurn.preState['b.txt'].sha256), { force: true });
  const badUndo = await undoWorkspaceTurn(ws, { turnId: txTurn.turnId, mode: 'conversation_safe' });
  assert.equal(badUndo.ok, false);
  assert.equal(await fsp.readFile(path.join(ws, 'a.txt'), 'utf8'), 'a-2\n');
});

test('GLB Defect 3, 4, 5: Bounded Jev gate, batched native_job_status, and deduplicated read_file media', async (t) => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), 'glb-bridge-remed-'));
  const b = await createBridge({ root: ws, secret: SECRET, home: null, approval: async () => true, jevGate: 'off' });
  t.after(async () => {
    await b.close();
    await fsp.rm(ws, { recursive: true, force: true }).catch(() => {});
  });

  // Batched native_job_status with default long-poll
  const j1 = decodeText(await b.call('dsh_exec', { executable: process.execPath, args: ['-e', 'setTimeout(()=>console.log("ok1"),200)'], background: true }));
  const j2 = decodeText(await b.call('dsh_exec', { executable: process.execPath, args: ['-e', 'setTimeout(()=>console.log("ok2"),250)'], background: true }));
  const res = decodeText(await b.call('native_job_status', { jobIds: [j1.jobId, j2.jobId], waitAll: true }));
  assert.equal(res.terminalCount, 2);

  // Deduplicated image read_file & no vmPad
  const w = 128, h = 128;
  const bmp = Buffer.alloc(54 + w * h * 3);
  bmp.write('BM', 0); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let i = 54; i < bmp.length; i++) bmp[i] = (i * 41) & 0xff;
  await fsp.writeFile(path.join(ws, 'img.bmp'), bmp);
  const imgRes = await b.call('read_file', { path: 'img.bmp', includeBase64: true });
  const imgPayload = decodeText(imgRes);
  assert.ok(imgPayload.b64Data.length > 4096);
  assert.equal(imgPayload.data, undefined);
  assert.equal(imgRes.content.filter((c) => c.type === 'image').length, 0);

  // Jev gate cached verify + budget
  const vaultDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'glb-jev-v-'));
  t.after(() => fsp.rm(vaultDir, { recursive: true, force: true }).catch(() => {}));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const kid = sha256Hex(spkiDer).slice(0, 16);
  await fsp.writeFile(path.join(vaultDir, 'notary_public.json'), JSON.stringify({ version: 1, algorithm: 'Ed25519', kid, public_key_spki_b64: spkiDer.toString('base64') }));
  await fsp.writeFile(path.join(vaultDir, 'attestations.jsonl'), '');
  await fsp.writeFile(path.join(ws, 'x.mjs'), 'export const x = 1;\n');
  const target = path.join(ws, 'x.mjs');
  const payload = { version: 1, event: 'ATTESTATION', attestation_id: 'a1', timestamp_utc: new Date().toISOString(), origin: { engine: 'local:laya-slm' }, subject: { kind: 'file', path: canonicalPathStr(target), label: 'x.mjs', sha256: sha256Hex(fs.readFileSync(target)), size_bytes: fs.statSync(target).size }, evidence: [], policy: { preset: 'code:js', questions_sha256: 'b'.repeat(64), checkpoint_keys: ['security'] }, verdict: { passed: true, grade: 'READY', score: 99, blocking_findings: [] } };
  const entryHash = computeEntryHash(0, GENESIS_PREV_HASH, payload);
  const sig = crypto.sign(null, Buffer.from(entryHash, 'ascii'), privateKey).toString('base64url');
  await fsp.writeFile(path.join(vaultDir, 'attestations.jsonl'), jcsDumps({ seq: 0, prev_hash: GENESIS_PREV_HASH, entry_hash: entryHash, kid, signature: sig, payload }) + '\n');
  const gate = await enforceWorkspaceJevGate({ root: ws, touchedFiles: ['x.mjs'], autoAttest: false, vaultDir });
  assert.equal(gate.verified, true);
  assert.equal(gate.entries[0].cachedVerified, true);
});

test('GLB Defect 6, 7, 9: Decision cache, deduplicated absolute DSH candidates, and agents retention', async (t) => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), 'glb-misc-remed-'));
  t.after(() => fsp.rm(ws, { recursive: true, force: true }).catch(() => {}));

  // Defect 6: Decision cache
  const target = path.join(ws, 'doc.md');
  const cachePath = path.join(ws, 'cache.json');
  await fsp.writeFile(target, 'Hello world\n');
  auditFileCacheClear(cachePath);
  let calls = 0;
  const runner = async ({ questions, model }) => {
    calls++;
    const answers = Object.fromEntries(Object.keys(questions).map((k) => [k, { noul: 0.05, confidence: 0.95 }]));
    return { ok: true, model, latencyMs: 50, answers, usage: { total_input_tokens: 100 } };
  };
  await auditFile(target, { preset: 'article:concordance', logLedger: false, cachePath, decisionRunner: runner });
  const hit = await auditFile(target, { preset: 'article:concordance', logLedger: false, cachePath, decisionRunner: runner });
  assert.equal(calls, 1);
  assert.equal(hit.cached, true);

  // Defect 7: Deduplicated absolute DSH candidates
  const cands = getDshCandidateDirs();
  assert.equal(new Set(cands).size, cands.length);
  assert.ok(cands.every((c) => path.isAbsolute(c)));
  assert.ok(typeof resolveDshSourceHome === 'function');

  // Defect 9: Retention dry-run & apply
  await fsp.mkdir(path.join(ws, '.agents', 'outside-stale99'), { recursive: true });
  const old = new Date(Date.now() - 48 * 3600_000);
  await fsp.utimes(path.join(ws, '.agents', 'outside-stale99'), old, old);
  const res = await pruneAgentsStorage(ws, { dryRun: false });
  assert.equal(res.removed.tempDirs, 1);
  assert.equal(fs.existsSync(path.join(ws, '.agents', 'outside-stale99')), false);
});
