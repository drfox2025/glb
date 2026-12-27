#!/usr/bin/env node
/**
 * jev-gate.mjs — Tamper-Proof Jev Notary Cryptographic Gate for Computer MCP
 *
 * Enforces out-of-process Ed25519 + RFC 8785 JCS + live disk SHA-256 verification
 * across every coding and evidence-based writing workflow on @Local MCP & @Local MCP 2.
 * Zero external npm dependencies (pure node:crypto, node:fs, node:http, node:child_process).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const GENESIS_PREV_HASH = '0'.repeat(64);
export const DEFAULT_NOTARY_PORT = Number(process.env.JEV_NOTARY_PORT || 11436);
export const DEFAULT_NOTARY_URL = `http://127.0.0.1:${DEFAULT_NOTARY_PORT}`;

// Freeze trusted OS Notary Vault & Jev installation directory at module load time
// so runtime agent mutations cannot redirect verification to a spoofed keypair.
const BOOT_VAULT_DIR = Object.freeze(
  process.env.JEV_NOTARY_VAULT
    ? path.resolve(process.env.JEV_NOTARY_VAULT)
    : process.env.LOCALAPPDATA
      ? path.resolve(process.env.LOCALAPPDATA, 'JevNotary')
      : path.resolve(os.homedir(), '.jev_notary')
);
const BOOT_JEV_DIR = process.env.JEV_HOME ? path.resolve(process.env.JEV_HOME) : String.raw`./workspace\Jev`;

const GRADE_RANK = Object.freeze({ DO_NOT_SHIP: 1, REFACTOR: 2, MINOR_FIXES: 3, READY: 4 });

export const CODING_EXT_TO_PRESET = Object.freeze({
  '.py': 'code:python',
  '.pyw': 'code:python',
  '.js': 'code:js',
  '.mjs': 'code:js',
  '.cjs': 'code:js',
  '.jsx': 'code:js',
  '.ts': 'code:ts',
  '.tsx': 'code:ts',
  '.java': 'code:java',
  '.go': 'code:go',
  '.c': 'code:cpp',
  '.cc': 'code:cpp',
  '.cpp': 'code:cpp',
  '.cxx': 'code:cpp',
  '.h': 'code:cpp',
  '.hpp': 'code:cpp',
  '.rs': 'code:general',
  '.cs': 'code:general'
});

const EXCLUDED_META_DOCS = new Set([
  'task_plan.md',
  'project_state.md',
  'gemini_instructions.md',
  'skill.md',
  'readme.md',
  'changelog.md',
  'contributing.md',
  'license.md',
  'claude.md',
  'agents.md',
  'todo.md',
  'watchlist.md'
]);

const SKIP_SEGMENTS = new Set([
  '.agents',
  '.bridge',
  '.sessions',
  'node_modules',
  '.git',
  'dist',
  'build',
  '__pycache__',
  '.pytest_cache',
  'skills'
]);

const PROTECTED_JEV_FILENAMES = new Set([
  'notary_seed.dpapi',
  'notary_public.json',
  'attestations.jsonl',
  'notary_daemon.json',
  'jev-gate.mjs'
]);

const PROTECTED_JEV_CORE_SOURCES = new Set([
  'notary.py',
  'jcs.py',
  'verify.py',
  'jev_verify_node.mjs',
  'jev_cli.py',
  'mcp_server.py',
  'jev_lockdown.ps1',
  'jev-attest.cmd'
]);

export function getTrustedVaultDir(unitTestVaultDir = null) {
  return unitTestVaultDir ? path.resolve(unitTestVaultDir) : BOOT_VAULT_DIR;
}

export function getTrustedJevDir() {
  return BOOT_JEV_DIR;
}

export function jcsNormalize(val) {
  if (val === null || typeof val === 'boolean' || typeof val === 'string') return val;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error('Non-finite number in JCS');
    const r = Math.round(val * 1e6) / 1e6;
    return Object.is(r, -0) ? 0 : r;
  }
  if (Array.isArray(val)) return val.map(jcsNormalize);
  if (typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) out[k] = jcsNormalize(val[k]);
    return out;
  }
  throw new Error('Unsupported JCS type: ' + typeof val);
}

export function jcsDumps(val) {
  return JSON.stringify(jcsNormalize(val));
}

export function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

export function computeEntryHash(seq, prevHash, payload) {
  return sha256Hex(Buffer.from(`${Number(seq)}:${prevHash}:${jcsDumps(payload)}`, 'utf8'));
}

export function canonicalPathStr(p) {
  try {
    return fs.realpathSync.native(path.resolve(p)).replace(/\\/g, '/');
  } catch {
    return path.resolve(p).replace(/\\/g, '/');
  }
}

export function isEphemeralTestRoot(rootDir) {
  if (!rootDir || typeof rootDir !== 'string') return false;
  try {
    const canonRoot = canonicalPathStr(rootDir).toLowerCase();
    const canonTmp = canonicalPathStr(os.tmpdir()).toLowerCase();
    return canonRoot === canonTmp || canonRoot.startsWith(canonTmp + '/');
  } catch {
    return false;
  }
}

/**
 * Hard anti-tamper guard for filesystem writes/edits.
 * Prevents agents from modifying the Notary Vault, ledger, Jev Notary core files, or jev-gate.mjs.
 */
export function isProtectedJevWriteTarget(candidatePath, workspaceRoot = null) {
  if (typeof candidatePath !== 'string' || !candidatePath) return false;
  const norm = candidatePath.replace(/\\/g, '/').toLowerCase();
  const base = path.posix.basename(norm);
  if (PROTECTED_JEV_FILENAMES.has(base)) return true;
  if (/(?:^|\/)jevnotary(?:\/|$)/i.test(norm)) return true;

  const fullNorm = workspaceRoot
    ? path.resolve(workspaceRoot, candidatePath).replace(/\\/g, '/').toLowerCase()
    : norm;
  const vaultNorm = BOOT_VAULT_DIR.replace(/\\/g, '/').toLowerCase();
  if (fullNorm === vaultNorm || fullNorm.startsWith(vaultNorm + '/')) return true;

  const jevNorm = BOOT_JEV_DIR.replace(/\\/g, '/').toLowerCase();
  if ((fullNorm === jevNorm || fullNorm.startsWith(jevNorm + '/')) && PROTECTED_JEV_CORE_SOURCES.has(base)) {
    return true;
  }
  return false;
}

/**
 * Hard anti-tamper guard for dsh_exec / dsh_exec_chain / daemon_exec argv & inline code.
 * Blocks spoofing env flags, touching DPAPI seed, mutating ledger/pubkey, killing Notary, or hijacking :11436.
 */
export function assertNoJevTamperInExec(executable = '', argv = []) {
  const tokens = [String(executable || ''), ...(Array.isArray(argv) ? argv.map(a => String(a ?? '')) : [])];
  const joined = tokens.join('\n');

  if (/notary_seed\.dpapi/i.test(joined)) {
    throw new Error('Jev Notary anti-tamper guard: access to notary_seed.dpapi is strictly forbidden');
  }
  if (/JEV_NOTARY_TEST_MODE|--allow-test-origin|JEV_GATE_MODE|BRIDGE_ALLOW_JEV_ADMIN/i.test(joined)) {
    throw new Error('Jev Notary anti-tamper guard: test-mode or gate-bypass flags are forbidden');
  }
  if (
    /(?:attestations\.jsonl|notary_public\.json|notary_daemon\.json|jev-gate\.mjs)/i.test(joined) &&
    /(?:writeFile|appendFile|unlink|rmSync|fs\.rm|truncate|rename|copyFile|open\s*\([^)]*['"][wa+]|write_text|write_bytes|os\.remove|os\.unlink|shutil\.(?:copy|copy2|copyfile|copytree|move|rmtree)|Path\([^)]*\)\.write)/i.test(joined)
  ) {
    throw new Error('Jev Notary anti-tamper guard: modifying or deleting Jev Notary ledger, public key, or gate code is forbidden');
  }
  if (
    /(?:[\\/]Jev[\\/](?:notary|jcs|verify|jev_cli|mcp_server)\.py)/i.test(joined) &&
    /(?:writeFile|appendFile|unlink|rmSync|write_text|write_bytes|os\.remove|open\s*\([^)]*['"][wa+])/i.test(joined)
  ) {
    throw new Error('Jev Notary anti-tamper guard: modifying Jev Notary core modules is forbidden');
  }
  if (
    /\b(?:kill|terminate|Stop-Process|taskkill)\b/i.test(joined) &&
    /(?:notary\.py|notary_daemon|11436|JevNotary)/i.test(joined)
  ) {
    throw new Error('Jev Notary anti-tamper guard: terminating the Jev Notary broker daemon is forbidden');
  }
  if (
    /(?:createServer|HTTPServer|ThreadingHTTPServer|socket\s*\(|bind\s*\(|listen\s*\()/i.test(joined) &&
    /\b11436\b/.test(joined) &&
    !/[\\/]notary\.py$/i.test(String(argv[0] || ''))
  ) {
    throw new Error('Jev Notary anti-tamper guard: binding a custom server to Jev Notary port 11436 is forbidden');
  }
}

export function classifyWorkspaceTarget(relPath, workspaceRoot = '') {
  if (typeof relPath !== 'string' || !relPath.trim()) return { gated: false };
  const clean = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length) return { gated: false };
  if (parts.slice(0, -1).some(seg => SKIP_SEGMENTS.has(seg.toLowerCase()))) {
    return { gated: false };
  }
  const base = parts.at(-1);
  const baseLower = base.toLowerCase();
  const ext = path.posix.extname(baseLower);

  if (Object.hasOwn(CODING_EXT_TO_PRESET, ext)) {
    return { gated: true, kind: 'coding', preset: CODING_EXT_TO_PRESET[ext], relPath: clean };
  }

  if (/^manuscript_spec.*\.json$/i.test(base) || ext === '.docx' || ext === '.tex') {
    return { gated: true, kind: 'writing', preset: 'article:concordance', relPath: clean };
  }

  if (ext === '.md' && !EXCLUDED_META_DOCS.has(baseLower)) {
    const writingDirRe = /(?:^|\/)(?:manuscript|manuscripts|chapters?|sections?|papers?|articles?|reviews?|monograph|book|drafts?)\//i;
    const writingNameRe = /(?:manuscript|article|review|paper|chapter|^ch\d+|whitepaper|concordance|synthesis|evidence)/i;
    let hasScholarlyDossier = false;
    if (workspaceRoot) {
      try {
        hasScholarlyDossier =
          fs.existsSync(path.join(workspaceRoot, 'research_dossier.json')) ||
          fs.existsSync(path.join(workspaceRoot, 'manuscript_pkg', 'research_dossier.json'));
      } catch {}
    }
    if (writingDirRe.test(clean) || writingNameRe.test(base) || hasScholarlyDossier) {
      return { gated: true, kind: 'writing', preset: 'article:concordance', relPath: clean };
    }
  }

  return { gated: false };
}

export function discoverEvidencePathsForWriting(absTarget, workspaceRoot = '') {
  const found = [];
  const seen = new Set();
  const targetCanon = canonicalPathStr(absTarget);
  const candidateDirs = [
    path.dirname(absTarget),
    ...(workspaceRoot
      ? [
          path.join(workspaceRoot, 'manuscript_pkg'),
          path.join(workspaceRoot, 'data'),
          path.join(workspaceRoot, 'tables'),
          workspaceRoot
        ]
      : [])
  ];
  for (const dir of candidateDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const nameLower = ent.name.toLowerCase();
      const isDossier = nameLower === 'research_dossier.json';
      const isTable = nameLower.endsWith('.csv') || nameLower.endsWith('.tsv') || nameLower.endsWith('.xlsx');
      if (!isDossier && !isTable) continue;
      const full = path.join(dir, ent.name);
      const canon = canonicalPathStr(full);
      if (canon === targetCanon || seen.has(canon)) continue;
      try {
        const st = fs.statSync(full);
        if (st.size > 0 && st.size <= 2 * 1024 * 1024) {
          seen.add(canon);
          found.push(full);
          if (found.length >= 5) return found;
        }
      } catch {}
    }
  }
  return found;
}

const jevChainVerifyCache = new Map(); // resolvedVaultDir -> { pubSha256, kid, pubKey, ledgerSize, prefixSha256, headHash, entries }

export function verifyJevChain(vaultDir = BOOT_VAULT_DIR) {
  const resolvedVault = path.resolve(vaultDir);
  const pubPath = path.join(resolvedVault, 'notary_public.json');
  const ledgerPath = path.join(resolvedVault, 'attestations.jsonl');
  if (!fs.existsSync(pubPath)) return { valid: false, status: 'MISSING_PUBLIC_KEY', reason: 'Missing ' + pubPath };
  if (!fs.existsSync(ledgerPath)) return { valid: false, status: 'MISSING_LEDGER', reason: 'Missing ' + ledgerPath };

  let pubBuf;
  let pubDoc;
  try {
    pubBuf = fs.readFileSync(pubPath);
    pubDoc = JSON.parse(pubBuf.toString('utf8'));
  } catch (err) {
    return { valid: false, status: 'INVALID_PUBLIC_KEY', reason: 'Unparseable public key JSON: ' + err.message };
  }
  const pubSha256 = sha256Hex(pubBuf);
  const spkiDer = Buffer.from(String(pubDoc.public_key_spki_b64 || ''), 'base64');
  const expectedKid = sha256Hex(spkiDer).slice(0, 16);
  if (!pubDoc.kid || pubDoc.kid !== expectedKid) {
    return { valid: false, status: 'INVALID_PUBLIC_KEY', reason: 'Public key kid mismatch' };
  }
  const cached = jevChainVerifyCache.get(resolvedVault);
  let pubKey = cached?.pubSha256 === pubSha256 ? cached.pubKey : null;
  if (!pubKey) {
    try {
      pubKey = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    } catch (err) {
      return { valid: false, status: 'INVALID_PUBLIC_KEY', reason: 'Invalid Ed25519 SPKI key: ' + err.message };
    }
  }

  const ledgerBuf = fs.readFileSync(ledgerPath);
  if (
    cached &&
    cached.pubSha256 === pubSha256 &&
    cached.kid === expectedKid &&
    ledgerBuf.length >= cached.ledgerSize &&
    sha256Hex(ledgerBuf.subarray(0, cached.ledgerSize)) === cached.prefixSha256
  ) {
    if (ledgerBuf.length === cached.ledgerSize) {
      return {
        valid: true,
        status: 'CHAIN_VALID',
        kid: expectedKid,
        entriesChecked: cached.entries.length,
        headHash: cached.headHash,
        entries: cached.entries.slice()
      };
    }
    const tailLines = ledgerBuf.subarray(cached.ledgerSize).toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    let prevHash = cached.headHash;
    const entries = cached.entries.slice();
    let tailValid = true;
    for (let k = 0; k < tailLines.length; k++) {
      const expectedSeq = entries.length;
      let entry;
      try {
        entry = JSON.parse(tailLines[k]);
      } catch {
        tailValid = false;
        break;
      }
      if (entry.seq !== expectedSeq || entry.prev_hash !== prevHash || entry.kid !== expectedKid) {
        tailValid = false;
        break;
      }
      const recomputed = computeEntryHash(entry.seq, entry.prev_hash, entry.payload);
      if (recomputed !== entry.entry_hash) {
        tailValid = false;
        break;
      }
      const sigBuf = Buffer.from(String(entry.signature || ''), 'base64url');
      if (!crypto.verify(null, Buffer.from(recomputed, 'ascii'), pubKey, sigBuf)) {
        tailValid = false;
        break;
      }
      prevHash = recomputed;
      entries.push(entry);
    }
    if (tailValid) {
      const fullSha = sha256Hex(ledgerBuf);
      if (jevChainVerifyCache.size >= 8 && !jevChainVerifyCache.has(resolvedVault)) {
        jevChainVerifyCache.delete(jevChainVerifyCache.keys().next().value);
      }
      jevChainVerifyCache.set(resolvedVault, {
        pubSha256,
        kid: expectedKid,
        pubKey,
        ledgerSize: ledgerBuf.length,
        prefixSha256: fullSha,
        headHash: prevHash,
        entries
      });
      return { valid: true, status: 'CHAIN_VALID', kid: expectedKid, entriesChecked: entries.length, headHash: prevHash, entries: entries.slice() };
    }
    jevChainVerifyCache.delete(resolvedVault);
  }

  const lines = ledgerBuf.toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  let prevHash = GENESIS_PREV_HASH;
  const entries = [];

  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      jevChainVerifyCache.delete(resolvedVault);
      return { valid: false, status: 'CORRUPTED_LEDGER', reason: 'Malformed JSON at seq ' + i };
    }
    if (entry.seq !== i) { jevChainVerifyCache.delete(resolvedVault); return { valid: false, status: 'BROKEN_HASH_CHAIN', reason: 'Seq gap at ' + i }; }
    if (entry.prev_hash !== prevHash) { jevChainVerifyCache.delete(resolvedVault); return { valid: false, status: 'BROKEN_HASH_CHAIN', reason: 'Broken prev_hash at ' + i }; }
    if (entry.kid !== expectedKid) { jevChainVerifyCache.delete(resolvedVault); return { valid: false, status: 'TAMPERED_ATTESTATION', reason: 'Key ID mismatch at ' + i }; }
    const recomputed = computeEntryHash(entry.seq, entry.prev_hash, entry.payload);
    if (recomputed !== entry.entry_hash) { jevChainVerifyCache.delete(resolvedVault); return { valid: false, status: 'TAMPERED_ATTESTATION', reason: 'Hash mismatch at ' + i }; }
    const sigBuf = Buffer.from(String(entry.signature || ''), 'base64url');
    if (!crypto.verify(null, Buffer.from(recomputed, 'ascii'), pubKey, sigBuf)) {
      jevChainVerifyCache.delete(resolvedVault);
      return { valid: false, status: 'TAMPERED_ATTESTATION', reason: 'Invalid Ed25519 signature at ' + i };
    }
    prevHash = recomputed;
    entries.push(entry);
  }
  if (jevChainVerifyCache.size >= 8 && !jevChainVerifyCache.has(resolvedVault)) {
    jevChainVerifyCache.delete(jevChainVerifyCache.keys().next().value);
  }
  jevChainVerifyCache.set(resolvedVault, {
    pubSha256,
    kid: expectedKid,
    pubKey,
    ledgerSize: ledgerBuf.length,
    prefixSha256: sha256Hex(ledgerBuf),
    headHash: prevHash,
    entries
  });
  return { valid: true, status: 'CHAIN_VALID', kid: expectedKid, entriesChecked: entries.length, headHash: prevHash, entries: entries.slice() };
}

export function verifyJevTarget(targetPath, {
  vaultDir = BOOT_VAULT_DIR,
  minGrade = 'MINOR_FIXES',
  minScore = 0,
  preset = null,
  evidencePaths = null,
  allowTestOrigin = false
} = {}) {
  if (!fs.existsSync(targetPath)) {
    return { verified: false, status: 'FILE_NOT_FOUND', reason: `Target not found: ${targetPath}` };
  }
  const chain = verifyJevChain(vaultDir);
  if (!chain.valid) {
    return { verified: false, status: chain.status, reason: chain.reason };
  }

  const canonPath = canonicalPathStr(targetPath);
  const liveHash = sha256Hex(fs.readFileSync(targetPath));
  const atts = chain.entries.filter(e => e.payload?.event === 'ATTESTATION').reverse();
  const hashMatches = atts.filter(e => e.payload?.subject?.sha256 === liveHash);

  if (hashMatches.length === 0) {
    const stale = atts.find(e => e.payload?.subject?.path === canonPath);
    if (stale) {
      return {
        verified: false,
        status: 'MODIFIED_AFTER_AUDIT',
        reason: 'File content changed on disk after Jev Notary signed it',
        currentSha256: liveHash,
        lastAuditedSha256: stale.payload.subject.sha256,
        lastAttestationId: stale.payload.attestation_id
      };
    }
    return { verified: false, status: 'UNATTESTED', reason: 'No signed Jev Notary attestation for live SHA-256', currentSha256: liveHash };
  }

  const requiredEvidenceCanons = Array.isArray(evidencePaths)
    ? evidencePaths.filter(p => fs.existsSync(p)).map(p => ({ canon: canonicalPathStr(p), sha256: sha256Hex(fs.readFileSync(p)) }))
    : [];

  for (const cand of hashMatches) {
    const pl = cand.payload;
    const engine = String(pl.origin?.engine || '');
    if (engine.startsWith('mock:') && !allowTestOrigin) continue;
    if (preset && preset !== 'code:auto' && pl.policy?.preset !== preset) continue;

    let evOk = true;
    const recordedEv = Array.isArray(pl.evidence) ? pl.evidence : [];
    for (const ev of recordedEv) {
      if (!fs.existsSync(ev.path) || sha256Hex(fs.readFileSync(ev.path)) !== ev.sha256) {
        evOk = false;
        break;
      }
    }
    if (!evOk) {
      return { verified: false, status: 'EVIDENCE_MODIFIED_AFTER_AUDIT', reason: 'Bound empirical evidence file changed after audit' };
    }
    if (requiredEvidenceCanons.length > 0) {
      const recordedMap = new Map(recordedEv.map(e => [e.path, e.sha256]));
      const missingEv = requiredEvidenceCanons.find(req => recordedMap.get(req.canon) !== req.sha256);
      if (missingEv) continue;
    }

    const grade = String(pl.verdict?.grade || 'DO_NOT_SHIP');
    const score = Number(pl.verdict?.score || 0);
    const minRank = GRADE_RANK[String(minGrade).toUpperCase()] || 3;
    const topFindings = Array.isArray(pl.verdict?.blocking_findings) && pl.verdict.blocking_findings.length
      ? pl.verdict.blocking_findings
      : Array.isArray(pl.verdict?.findings) && pl.verdict.findings.length
        ? pl.verdict.findings.map(f => `${f.check_key || 'JEV'}: ${f.title || f.severity}`).slice(0, 4)
        : Object.entries(pl.answers || {})
            .filter(([, v]) => v && (v.answer === false || v.passed === false))
            .map(([k, v]) => `${k}: ${v.reasoning || v.explanation || 'failed check'}`)
            .slice(0, 4);

    if ((GRADE_RANK[grade] || 0) < minRank || score < minScore || (minRank >= 3 && !pl.verdict?.passed)) {
      return {
        verified: false,
        status: 'JEV_VERDICT_REJECTED',
        reason: `Jev Notary rejected ${path.basename(targetPath)} (${grade}, score ${score})`,
        kid: chain.kid,
        attestationId: pl.attestation_id,
        entryHash: cand.entry_hash,
        verdict: pl.verdict,
        findings: topFindings
      };
    }

    return {
      verified: true,
      status: 'VERIFIED_APPROVED',
      kid: chain.kid,
      entryHash: cand.entry_hash,
      seq: cand.seq,
      target: canonPath,
      currentSha256: liveHash,
      attestationId: pl.attestation_id,
      timestampUtc: pl.timestamp_utc,
      originEngine: engine,
      preset: pl.policy?.preset,
      evidenceCount: recordedEv.length,
      verdict: pl.verdict
    };
  }

  return {
    verified: false,
    status: 'PRESET_OR_EVIDENCE_MISMATCH',
    reason: 'Existing attestation did not match required preset, non-mock origin, or bound evidence files',
    currentSha256: liveHash
  };
}

function httpJsonRequest(urlStr, { method = 'GET', body = null, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        timeout: timeoutMs,
        headers: {
          Host: `${u.hostname}:${u.port}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
        }
      }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json, raw });
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, error: 'timeout' }); });
      req.on('error', err => resolve({ ok: false, status: 0, error: err.message }));
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      resolve({ ok: false, status: 0, error: err.message });
    }
  });
}

export async function ensureJevNotaryDaemon({
  notaryUrl = DEFAULT_NOTARY_URL,
  jevDir = BOOT_JEV_DIR,
  pythonBin = 'python',
  vaultDir = null,
  timeoutMs = 12000
} = {}) {
  const probe = await httpJsonRequest(`${notaryUrl}/health`, { timeoutMs: 2000 });
  if (probe.ok && probe.json?.kid) {
    return { online: true, started: false, health: probe.json };
  }

  const notaryScript = path.join(jevDir, 'notary.py');
  if (!fs.existsSync(notaryScript)) {
    return { online: false, started: false, error: `Jev Notary script not found at ${notaryScript}` };
  }

  const u = new URL(notaryUrl);
  const port = Number(u.port || DEFAULT_NOTARY_PORT);
  const cleanEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
  delete cleanEnv.JEV_NOTARY_TEST_MODE;
  if (vaultDir) cleanEnv.JEV_NOTARY_VAULT = path.resolve(vaultDir);

  const spawnArgs = [notaryScript, '--port', String(port)];
  if (vaultDir) spawnArgs.push('--vault', path.resolve(vaultDir));

  const child = spawn(pythonBin, spawnArgs, {
    cwd: jevDir,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: cleanEnv
  });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 350));
    const h = await httpJsonRequest(`${notaryUrl}/health`, { timeoutMs: 2000 });
    if (h.ok && h.json?.kid) {
      return { online: true, started: true, pid: child.pid, health: h.json };
    }
  }
  return { online: false, started: true, pid: child.pid, error: 'Jev Notary daemon readiness timed out' };
}

export async function attestTargetViaBroker(targetPath, {
  preset = 'code:auto',
  evidencePaths = [],
  notaryUrl = DEFAULT_NOTARY_URL,
  vaultDir = BOOT_VAULT_DIR,
  jevDir = BOOT_JEV_DIR,
  pythonBin = 'python',
  allowTestOrigin = false,
  timeoutMs = 190000
} = {}) {
  const absTarget = path.resolve(targetPath);
  const daemon = await ensureJevNotaryDaemon({
    notaryUrl,
    jevDir,
    pythonBin,
    vaultDir: vaultDir !== BOOT_VAULT_DIR ? vaultDir : null
  });
  if (!daemon.online) {
    return {
      verified: false,
      status: 'BROKER_UNAVAILABLE',
      reason: daemon.error || 'Jev Notary daemon is offline'
    };
  }

  const res = await httpJsonRequest(`${notaryUrl}/attest`, {
    method: 'POST',
    body: {
      file_path: absTarget,
      preset,
      evidence_paths: evidencePaths,
      allow_laya_fallback: true
    },
    timeoutMs
  });

  if (!res.ok || !res.json?.ok) {
    return {
      verified: false,
      status: 'BROKER_ATTEST_ERROR',
      reason: res.json?.error || res.error || `HTTP ${res.status}`
    };
  }

  // Zero-trust re-verification: independently check Ed25519 signature, ledger chain, and live disk SHA-256!
  return verifyJevTarget(absTarget, {
    vaultDir,
    preset: preset === 'code:auto' ? null : preset,
    evidencePaths,
    allowTestOrigin
  });
}

export async function enforceWorkspaceJevGate({
  root,
  touchedFiles = [],
  autoAttest = true,
  notaryUrl = DEFAULT_NOTARY_URL,
  vaultDir = BOOT_VAULT_DIR,
  jevDir = BOOT_JEV_DIR,
  pythonBin = 'python',
  allowTestOrigin = false,
  totalBudgetMs = null,
  perFileTimeoutMs = 190000,
  concurrency = 2
} = {}) {
  const uniqueRel = [...new Set((touchedFiles || []).filter(f => typeof f === 'string' && f.trim()))];
  const gatedTargets = [];

  for (const rel of uniqueRel) {
    const cls = classifyWorkspaceTarget(rel, root);
    if (!cls.gated) continue;
    const abs = path.resolve(root, cls.relPath);
    const relCheck = path.relative(root, abs);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
    try {
      if (fs.statSync(abs).isFile()) {
        gatedTargets.push({ ...cls, absPath: abs });
      }
    } catch {}
  }

  if (gatedTargets.length === 0) {
    return {
      required: false,
      verified: true,
      pending: false,
      deferredFiles: [],
      checkedFiles: [],
      verifiedFiles: [],
      failedFiles: [],
      entries: [],
      blockingIssues: []
    };
  }

  const deadlineAt = (Number.isFinite(Number(totalBudgetMs)) && Number(totalBudgetMs) > 0)
    ? Date.now() + Math.max(1000, Number(totalBudgetMs))
    : null;

  // Phase 1: Fast local Ed25519 + live SHA-256 verification for all targets (zero network for already-verified hashes)
  const resultsByIdx = new Array(gatedTargets.length);
  const pendingBrokerIndices = [];
  for (let i = 0; i < gatedTargets.length; i++) {
    const item = gatedTargets[i];
    const evidencePaths = item.kind === 'writing'
      ? discoverEvidencePathsForWriting(item.absPath, root)
      : [];
    const check = verifyJevTarget(item.absPath, {
      vaultDir,
      preset: item.preset,
      evidencePaths,
      allowTestOrigin
    });
    if (!check.verified && autoAttest && check.status !== 'TAMPERED_ATTESTATION' && check.status !== 'BROKEN_HASH_CHAIN') {
      pendingBrokerIndices.push({ idx: i, item, evidencePaths });
    } else {
      resultsByIdx[i] = { item, check: { ...check, cachedVerified: Boolean(check.verified) } };
    }
  }

  // Phase 2: Bounded-concurrency, budget-guarded broker attestation for unverified targets
  if (pendingBrokerIndices.length > 0) {
    const workerCount = Math.max(1, Math.min(4, Number(concurrency) || 2, pendingBrokerIndices.length));
    let cursor = 0;
    const runWorker = async () => {
      while (true) {
        const nextPos = cursor++;
        if (nextPos >= pendingBrokerIndices.length) break;
        const { idx, item, evidencePaths } = pendingBrokerIndices[nextPos];
        if (deadlineAt && Date.now() >= deadlineAt - 250) {
          resultsByIdx[idx] = {
            item,
            deferred: true,
            check: {
              verified: false,
              pending: true,
              status: 'JEV_GATE_DEFERRED_BUDGET',
              reason: `Deferred Jev attestation for ${item.relPath}: batch gate budget (${totalBudgetMs}ms) exhausted`
            }
          };
          continue;
        }
        const effectiveTimeoutMs = deadlineAt
          ? Math.max(250, Math.min(perFileTimeoutMs, deadlineAt - Date.now()))
          : perFileTimeoutMs;
        const check = await attestTargetViaBroker(item.absPath, {
          preset: item.preset,
          evidencePaths,
          notaryUrl,
          vaultDir,
          jevDir,
          pythonBin,
          allowTestOrigin,
          timeoutMs: effectiveTimeoutMs
        });
        const timedOutUnderBudget = Boolean(
          deadlineAt &&
          !check.verified &&
          check.status === 'BROKER_ATTEST_ERROR' &&
          (/timed out|abort/i.test(String(check.reason || '')) || Date.now() >= deadlineAt - 250)
        );
        if (timedOutUnderBudget) {
          resultsByIdx[idx] = {
            item,
            deferred: true,
            check: {
              ...check,
              verified: false,
              pending: true,
              status: 'JEV_GATE_DEFERRED_BUDGET',
              reason: `Deferred Jev attestation for ${item.relPath}: broker exceeded batch budget (${totalBudgetMs}ms)`
            }
          };
        } else {
          resultsByIdx[idx] = { item, deferred: false, check };
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }

  const entries = [];
  const verifiedFiles = [];
  const failedFiles = [];
  const deferredFiles = [];
  const blockingIssues = [];
  let kid = null;

  for (const row of resultsByIdx) {
    if (!row) continue;
    const { item, deferred, check } = row;
    if (check.kid) kid = check.kid;
    entries.push({ path: item.relPath, kind: item.kind, preset: item.preset, ...check });

    if (check.verified) {
      verifiedFiles.push(item.relPath);
    } else if (deferred) {
      deferredFiles.push(item.relPath);
    } else {
      failedFiles.push(item.relPath);
      const detail = Array.isArray(check.findings) && check.findings.length
        ? ` [${check.findings.slice(0, 2).join('; ')}]`
        : '';
      blockingIssues.push(`${item.relPath} (${check.status}): ${check.reason}${detail}`);
    }
  }

  return {
    required: true,
    verified: failedFiles.length === 0 && deferredFiles.length === 0,
    pending: deferredFiles.length > 0,
    deferredFiles,
    kid,
    checkedFiles: gatedTargets.map(g => g.relPath),
    verifiedFiles,
    failedFiles,
    entries,
    blockingIssues
  };
}

export async function attestSmartDocsDeliverable({
  root,
  action,
  specPath,
  dossierPath,
  filePath,
  outputDir,
  outputDocx,
  parsedResult,
  notaryUrl = DEFAULT_NOTARY_URL,
  vaultDir = BOOT_VAULT_DIR,
  jevDir = BOOT_JEV_DIR,
  pythonBin = 'python',
  allowTestOrigin = false
} = {}) {
  const candidates = [
    parsedResult?.docx_path,
    parsedResult?.readinessReport?.docx_path,
    outputDocx,
    filePath,
    specPath,
    outputDir ? path.join(outputDir, 'manuscript_spec.json') : null
  ].filter(v => typeof v === 'string' && v.trim());

  let absSubject = null;
  let relSubject = null;
  for (const c of candidates) {
    const abs = path.isAbsolute(c) ? c : path.resolve(root, c);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      absSubject = abs;
      relSubject = rel.replace(/\\/g, '/');
      break;
    }
  }

  if (!absSubject) {
    return { required: false, verified: true, status: 'NO_SUBJECT_FILE' };
  }

  const evidenceSet = new Set(discoverEvidencePathsForWriting(absSubject, root));
  if (typeof dossierPath === 'string' && dossierPath.trim()) {
    const absDossier = path.isAbsolute(dossierPath) ? dossierPath : path.resolve(root, dossierPath);
    if (fs.existsSync(absDossier) && fs.statSync(absDossier).isFile()) {
      evidenceSet.add(absDossier);
    }
  }
  // If auditing a compiled .docx and a sibling manuscript_spec*.json exists, bind it as evidence too
  if (absSubject.toLowerCase().endsWith('.docx') && typeof specPath === 'string' && specPath.trim()) {
    const absSpec = path.isAbsolute(specPath) ? specPath : path.resolve(root, specPath);
    if (fs.existsSync(absSpec) && fs.statSync(absSpec).isFile() && canonicalPathStr(absSpec) !== canonicalPathStr(absSubject)) {
      evidenceSet.add(absSpec);
    }
  }

  const evidencePaths = [...evidenceSet].slice(0, 6);
  let check = verifyJevTarget(absSubject, {
    vaultDir,
    preset: 'article:concordance',
    evidencePaths,
    allowTestOrigin
  });

  if (!check.verified && check.status !== 'TAMPERED_ATTESTATION' && check.status !== 'BROKEN_HASH_CHAIN') {
    check = await attestTargetViaBroker(absSubject, {
      preset: 'article:concordance',
      evidencePaths,
      notaryUrl,
      vaultDir,
      jevDir,
      pythonBin,
      allowTestOrigin
    });
  }

  return {
    required: true,
    action,
    subjectPath: relSubject,
    evidencePaths: evidencePaths.map(p => path.relative(root, p).replace(/\\/g, '/')),
    ...check
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [cmd, targetArg, ...rest] = process.argv.slice(2);
  const presetIdx = rest.indexOf('--preset');
  const preset = presetIdx >= 0 ? rest[presetIdx + 1] : null;

  if (cmd === 'chain') {
    const { entries: _e, ...summary } = verifyJevChain();
    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.valid ? 0 : 1);
  } else if (cmd === 'status' || cmd === 'health') {
    const st = await ensureJevNotaryDaemon({ pythonBin: process.env.PYTHON_BIN || 'python' });
    console.log(JSON.stringify(st, null, 2));
    process.exit(st.online ? 0 : 1);
  } else if (cmd === 'verify' && targetArg) {
    const res = verifyJevTarget(path.resolve(targetArg), { preset });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.verified ? 0 : 1);
  } else if (cmd === 'attest' && targetArg) {
    const abs = path.resolve(targetArg);
    const ev = discoverEvidencePathsForWriting(abs, process.cwd());
    const res = await attestTargetViaBroker(abs, {
      preset: preset || (classifyWorkspaceTarget(path.basename(abs)).preset || 'code:auto'),
      evidencePaths: ev,
      pythonBin: process.env.PYTHON_BIN || 'python'
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.verified ? 0 : 1);
  } else {
    console.log('Usage: node jev-gate.mjs <status | chain | verify <file> | attest <file>> [--preset <name>]');
    process.exit(cmd ? 1 : 0);
  }
}
