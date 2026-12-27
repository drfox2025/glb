import { killTree } from '../../dsh.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { jailedPath } from '../../bridge.mjs';
import { extractLocalFileOutline, localCodeSearch, readSymbol } from './ide-tools.mjs';
import { probeLocalLoopbackHttpUrlViaRust } from './rust-code-index.mjs';

const DEFAULT_EXE = './workspace\\xerj\\xerj-1.0.0-rc.98-x86_64-pc-windows-msvc\\xerj.exe';

export function findXerjExe() {
  if (process.env.XERJ_PATH && fs.existsSync(process.env.XERJ_PATH)) return process.env.XERJ_PATH;
  if (fs.existsSync(DEFAULT_EXE)) return DEFAULT_EXE;
  return 'xerj';
}

export async function workspaceIndexPrefix(root) {
  const canonical = await fs.promises.realpath(root);
  const normalized = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  return 'mcpws' + createHash('sha256').update(normalized).digest('hex');
}

export function createXerjProvider({
  url = process.env.XERJ_URL || 'http://127.0.0.1:9200',
  root,
  exePath = findXerjExe()
} = {}) {

  const searchUrl = async () => `${url}/${await workspaceIndexPrefix(root)}-*/_search`;
  async function scopedHit(hit) {
    const relative = hit._source?.ax_path;
    if (typeof relative !== 'string' || !relative) return null;
    const safe = await jailedPath(root, relative.replace(/\\/g, '/'));
    const stat = await fs.promises.stat(safe);
    if (!stat.isFile()) return null;
    return path.relative(await fs.promises.realpath(root), safe).replace(/\\/g, '/');
  }

  async function runCli(args, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const child = spawn(exePath, [...args, '--url', url], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const outChunks = [], errChunks = [];
      let outLen = 0, errLen = 0;
      const timer = setTimeout(() => {
        void killTree(child);
        reject(new Error('XERJ CLI timeout'));
      }, timeoutMs);

      child.stdout.on('data', d => { if (outLen < 131072) { outChunks.push(d); outLen += d.length; } });
      child.stderr.on('data', d => { if (errLen < 131072) { errChunks.push(d); errLen += d.length; } });
      child.on('close', code => {
        clearTimeout(timer);
        const stdout = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(outChunks));
        const stderr = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(errChunks));
        if (code === 0 || code === 3) resolve(stdout.trim());
        else reject(new Error(stderr.trim() || `Exit code ${code}`));
      });
      child.on('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function formatPassages(passages) {
    if (!passages || passages.length === 0) return 'No matching code passages found.';
    return passages.map(p => {
      const header = `─── ${p.path}${p.line ? `:${p.line}` : ''}  ${p.kind ? `[${p.kind}]` : ''} (score: ${Number(p.score || 0).toFixed(2)})`;
      const indent = p.text.split('\n').map(l => '    ' + l).join('\n');
      return `${header}\n${indent}`;
    }).join('\n\n');
  }

  function formatOutline(filePath, rawDefs) {
    if (!rawDefs) return `No AST symbols extracted for ${filePath}.`;
    const lines = rawDefs.split('\n').map(s => s.trim()).filter(Boolean);
    if (lines.length === 0) return `No symbols found in ${filePath}.`;
    return `Symbols in ${filePath}:\n` + lines.map(l => `  - ${l}`).join('\n');
  }

  async function search(query, limit = 5) {
    // The CLI has no workspace selector; use only jailed HTTP results when endpoint is listening.
    try {
      if ((await probeLocalLoopbackHttpUrlViaRust(url)) !== false) {
        const esBody = {
          size: Math.min(50,Math.max(1,Number(limit)||5)),
          query: {
            bool: {
              should: [
                { multi_match: { query, fields: ["body", "defs", "title"], type: "most_fields" } },
                { match_phrase: { defs: { query, boost: 4 } } }
              ]
            }
          },
          _source: ["ax_path", "title", "defs"],
          fields: ["_passage"]
        };

        const res = await fetch(await searchUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(esBody),
          signal: AbortSignal.timeout(3000)
        });

        if (res.ok) {
          const data = await res.json();
          const hits = data.hits?.hits || [];
          const passages = [];
          for (const h of hits) {
            let scopedPath;
            try { scopedPath = await scopedHit(h); } catch { continue; }
            if (!scopedPath) continue;
            const p = h.fields?._passage?.[0] || h._source?.defs || '';
            passages.push({
              path: scopedPath,
              score: h._score,
              text: typeof p === 'string' ? p : p.text || JSON.stringify(p)
            });
          }
          if (passages.length > 0) return formatPassages(passages);
          if (root) void autoindexWorkspace(root, { exePath, url });
        }
      }
    } catch {}

    // 2. Local AST + BM25 code_search engine when XERJ HTTP daemon is cold or unindexed
    if (root) {
      try {
        const localPassages = await localCodeSearch({ root, query, limit, jailedPath });
        if (localPassages.length > 0) return formatPassages(localPassages);
        return `No matching symbols or passages found in active workspace for query "${query}".`;
      } catch {}
    }

    // 3. Fallback message
    return `[Search fallback] XERJ has no usable result at ${url}. The mandatory code_search attempt is complete; use glob/grep or focused read_file for manual inspection, then retry XERJ for new symbols.`;
  }

  async function def(symbol) {
    // Unscoped CLI output is unsafe; share search's workspace-scoped HTTP index.

    // 1. Try HTTP lookup in defs field when endpoint is listening
    try {
      if ((await probeLocalLoopbackHttpUrlViaRust(url)) !== false) {
        const res = await fetch(await searchUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            size: 5,
            query: { bool: { should: [{ term: { name: symbol } }, { match_phrase: { defs: symbol } }], minimum_should_match: 1 } },
            _source: ["ax_path", "defs", "code", "name", "line", "kind"]
          }),
          signal: AbortSignal.timeout(3000)
        });
        if (res.ok) {
          const data = await res.json();
          const hits = data.hits?.hits || [];
          if (hits.length > 0) {
            const valid = [];
            for (const h of hits) {
              let rel;
              try { rel = await scopedHit(h); } catch { continue; }
              if (!rel) continue;
              const source = h._source;
              const definition = source.code || source.defs;
              if (typeof definition !== 'string' || !definition) continue;
              valid.push(`─── ${rel}${Number.isInteger(source.line) && source.line > 0 ? ':' + source.line : ''}\n${definition}`);
            }
            if (valid.length > 0) return valid.join('\n\n');
          }
        }
      }
    } catch {}

    // 2. Local AST symbol definition resolver when XERJ HTTP daemon is cold or unindexed
    if (root) {
      try {
        const found = await readSymbol({ root, symbol, context_lines: 2, jailedPath });
        if (found?.found) {
          return `─── ${found.path}:${found.symbol_start_line} [${found.kind}]\n${found.content}`;
        }
      } catch {}
    }

    return `No XERJ definition found for symbol "${symbol}". The mandatory code_def attempt is complete; use code_search with related terms, then glob/grep or focused read_file if needed.`;
  }

  async function outline(filePath) {
    try {
      let cleanPath = filePath.replace(/^[./\\]+/, '').replace(/\\/g, '/');
      if (root) {
        const safe = await jailedPath(root, filePath);
        const st = await fs.promises.stat(safe).catch(() => null);
        if (!st || !st.isFile()) return `No outline indexed for "${filePath}".`;
        cleanPath = path.relative(await fs.promises.realpath(root), safe).replace(/\\/g, '/');
      }
      if ((await probeLocalLoopbackHttpUrlViaRust(url)) !== false) {
        const res = await fetch(await searchUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            size: 1,
            query: { term: { ax_path: cleanPath } },
            _source: ["ax_path", "defs"]
          }),
          signal: AbortSignal.timeout(3000)
        });
        if (res.ok) {
          const data = await res.json();
          for (const hit of data.hits?.hits ?? []) {
            let rel;
            try { rel = await scopedHit(hit); } catch { continue; }
            if (rel === cleanPath && hit._source?.defs) return formatOutline(cleanPath, hit._source.defs);
          }
        }
      }
    } catch {}

    if (root) {
      try {
        const safe = await jailedPath(root, filePath);
        const fallbackOutline = await extractLocalFileOutline(safe, filePath.replace(/^[./\\]+/, '').replace(/\\/g, '/'));
        if (fallbackOutline && !fallbackOutline.startsWith('No symbols found in ')) return fallbackOutline;
      } catch {}
    }

    return `Outline unavailable for ${filePath}. Use focused read_file line ranges to inspect the file directly.`;
  }

  return {
    search,
    def,
    outline,
    formatPassages,
    formatOutline,
    runCli
  };
}

export async function startXerjDaemon(dataDir = './workspace\\xerj\\data') {
  const url = process.env.XERJ_URL || 'http://127.0.0.1:9200';
  if (process.env.BRIDGE_DOCKER_DISABLED === '1' && process.env.PORT === '0') {
    return { spawned: false, ready: false, url };
  }
  if ((await probeLocalLoopbackHttpUrlViaRust(url)) !== false) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (res.ok) return { spawned: false, ready: true, url };
    } catch {}
  }

  const exe = findXerjExe();
  if (!fs.existsSync(exe)) {
    return { spawned: false, ready: false, url };
  }

  const child = spawn(exe, ['--data-dir', dataDir, '--insecure', '--bind', '127.0.0.1'], {
    windowsHide: true,
    stdio: 'ignore'
  });

  let failed = false;
  child.once('error', () => { failed = true; });
  child.once('exit', () => { failed = true; });
  const start = Date.now();
  while (Date.now() - start < 2500) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(600) });
      if (res.ok) return { spawned: true, ready: true, child, url };
    } catch {}
    if (failed) break;
    await new Promise(r => setTimeout(r, 400));
  }
  return { spawned: true, ready: false, child, url };
}

const autoindexInFlight = new Map();
// Directories that add noise or are very large and should not be indexed by XERJ
const AUTOINDEX_EXCLUDES = ['_archive', '.tmp', 'Transfers', 'ComputerMCP-Portable', 'node_modules', '.git', 'vc_screenshots', 'scratch', 'gemini_cloud_images', 'qwen_studio_outputs'];
export async function autoindexWorkspace(root, { exePath = findXerjExe(), url = process.env.XERJ_URL || 'http://127.0.0.1:9200' } = {}) {
  if (!fs.existsSync(exePath) || !root) return;
  const nowMs = Date.now();
  const prev = autoindexInFlight.get(root);
  if (prev && (prev.running || nowMs - prev.lastEndedAt < 3000)) return;
  const state = { running: true, lastEndedAt: nowMs };
  autoindexInFlight.set(root, state);
  try {
    const prefix = await workspaceIndexPrefix(root);
    const excludeArgs = AUTOINDEX_EXCLUDES.flatMap(d => ['--exclude', d]);
    const child = spawn(exePath, ['autoindex', root, '--url', url, '--prefix', prefix, '--state-dir', path.join(os.homedir(), '.xerj', 'autoindex', prefix), '--yes', '--no-graph', ...excludeArgs], {
      windowsHide: true,
      stdio: 'ignore'
    });
    const done = () => { state.running = false; state.lastEndedAt = Date.now(); };
    child.once('exit', done);
    child.once('error', e => { done(); console.error('[XERJ autoindex error]', e.message); });
    child.unref();
  } catch (e) {
    state.running = false;
    state.lastEndedAt = Date.now();
    console.error('[XERJ autoindex error]', e.message);
  }
}

