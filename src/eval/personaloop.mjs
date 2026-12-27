#!/usr/bin/env node
/**
 * personaloop.mjs — PersonaLoop v2.0 Human-Behavior & Profession-Mastery QA Simulation Engine
 *
 * Implements 5 tightly integrated human-testing subsystems for Computer MCP (Web, Android, Win32):
 *  1. Blindfold Perception Layer: strict information-barrier stripping source code, hidden DOM/XML,
 *     and internal IDs while auditing human-perceptible contrast, cursor cues, occlusion, and F-pattern saliency.
 *  2. Seeded Biomechanical Motor Layer: deterministic PRNG Fitts's-law movement timing, minimum-jerk
 *     sub-pixel Bezier trajectories + overshoot, bivariate Gaussian fat-finger touch offsets, QWERTY
 *     adjacent-key typo + Backspace self-correction, and Dead-Click -> Rage-Click reflex bursts.
 *  3. Persona Cognitive State Machine: 6 empirical user archetypes + Dual-Loop System 1 / System 2
 *     reflection, episodic memory stream (importance/relevance/recency), contrastive rationales,
 *     affective patience/frustration budgets, 10-item SUS scoring, and contextual interviews.
 *  4. Cross-Surface Dead-Click & Jank Telemetry: pixel-level PNG frame diffing, Web Vitals (LCP/CLS/INP,
 *     LongTasks >50ms, trusted pointer delta entropy), Android dumpsys gfxinfo + crash logcat, and
 *     annotated trajectory/friction PNG trace rendering.
 *  5. Deterministic Replay Exporter: compiles discovered sessions into Maestro YAML flows
 *     (replay.maestro.yaml), standalone Playwright specs (replay.playwright.spec.mjs), and JSON reports.
 */

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import fsSync, { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { createSeededRng, decodePngRgba, encodePngRgba, computeVisualFrameDiff, renderTrajectoryOverlayPng, normalizeHudAscii, computeFittsMovementMs, computeCognitiveDwellMs, sampleFatFingerPoint, synthesizePointerTrajectory, synthesizeHumanTyping } from './personaloop-imaging.mjs';
import { PROFESSION_TIERS, PERSONA_PRESETS, resolvePersonaProfile, PersonaStateMachine, interviewPersona, exportMaestroYaml, exportPlaywrightSpec } from './personaloop-profiles.mjs';
import { escapeHtml, auditStaticSvgAndHtmlOverlaps, synthesizeDeveloperBacklog, renderPersonaLoopHtmlReport } from './personaloop-report.mjs';
export { createSeededRng, decodePngRgba, encodePngRgba, computeVisualFrameDiff, renderTrajectoryOverlayPng, normalizeHudAscii, computeFittsMovementMs, computeCognitiveDwellMs, sampleFatFingerPoint, synthesizePointerTrajectory, synthesizeHumanTyping, PROFESSION_TIERS, PERSONA_PRESETS, resolvePersonaProfile, PersonaStateMachine, interviewPersona, exportMaestroYaml, exportPlaywrightSpec, escapeHtml, auditStaticSvgAndHtmlOverlaps, synthesizeDeveloperBacklog, renderPersonaLoopHtmlReport };

// ============================================================================
// 6. WEB SURFACE ADAPTER (Playwright + Blindfold Perception + Biometrics)
// ============================================================================

function assertSafeLoopbackOrHttps(rawUrl) {
  const parsed = new URL(rawUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported PersonaLoop URL protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal' || /^169\.254\./.test(host)) {
    throw new Error('SSRF denied: metadata host blocked');
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'].includes(host) || /^127\./.test(host);
  if (isLoopback) {
    const portNum = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    const blockedPorts = new Set([8787, 8788, 9200, 11436]);
    if (blockedPorts.has(portNum)) {
      throw new Error(`SSRF denied: internal MCP/Notary port ${portNum} blocked`);
    }
  }
}

const CHROMIUM_SAFE_ARGS = [
  '--mute-audio',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-extensions',
  '--disable-sync',
  '--disable-default-apps',
  '--no-first-run',
  '--metrics-recording-only',
  '--disable-dev-shm-usage',
  '--renderer-process-limit=2',
  '--js-flags=--max-old-space-size=1024'
];

const HOST_LOCK_PATH = path.join(os.tmpdir(), 'personaloop-host-singleflight.lock');
const ACTIVE_BROWSERS = new Set();
let inProcessQueue = Promise.resolve();
let exitCleanupRegistered = false;

export function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function registerBrowserExitCleanup() {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  const reapAll = () => {
    for (const b of ACTIVE_BROWSERS) {
      try { b.close().catch(() => {}); } catch {}
    }
    ACTIVE_BROWSERS.clear();
  };
  process.once('exit', reapAll);
}

export async function closeBrowserSafely(browser) {
  if (!browser) return;
  ACTIVE_BROWSERS.delete(browser);
  let timer = null;
  try {
    await Promise.race([
      browser.close().catch(() => {}),
      new Promise(resolve => {
        timer = setTimeout(resolve, 4000);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function acquirePersonaLoopSlot({
  label = 'session',
  lockTimeoutMs = 60000,
  minFreeRamMb = Number(process.env.PERSONALOOP_MIN_FREE_RAM_MB ?? 768)
} = {}) {
  let releaseInProcess;
  const prev = inProcessQueue;
  inProcessQueue = new Promise(resolve => { releaseInProcess = resolve; });
  await prev;

  const deadline = Date.now() + Math.max(1000, lockTimeoutMs);
  let lockOwned = false;
  try {
    while (Date.now() < deadline) {
      try {
        const fh = await fs.open(HOST_LOCK_PATH, 'wx');
        await fh.writeFile(JSON.stringify({ pid: process.pid, label, startedAt: Date.now() }), 'utf8');
        await fh.close();
        lockOwned = true;
        break;
      } catch (err) {
        if (err?.code !== 'EEXIST') break;
        try {
          const raw = await fs.readFile(HOST_LOCK_PATH, 'utf8');
          const meta = JSON.parse(raw);
          const staleAge = Date.now() - Number(meta?.startedAt || 0) > 75000;
          if (!isProcessAlive(meta?.pid) || staleAge) {
            await fs.unlink(HOST_LOCK_PATH).catch(() => {});
            continue;
          }
        } catch {
          await fs.unlink(HOST_LOCK_PATH).catch(() => {});
          continue;
        }
        await new Promise(r => { const t = setTimeout(r, 180); t.unref?.(); });
      }
    }
    if (!lockOwned && fsSync.existsSync(HOST_LOCK_PATH)) {
      throw new Error(`PersonaLoop host concurrency lock busy (> ${Math.round(lockTimeoutMs / 1000)}s); refusing parallel browser launch.`);
    }

    if (minFreeRamMb > 0) {
      let freeMb = Math.round(os.freemem() / 1048576);
      if (freeMb < minFreeRamMb) {
        try { global.gc?.(); } catch {}
        await new Promise(r => { const t = setTimeout(r, 600); t.unref?.(); });
        freeMb = Math.round(os.freemem() / 1048576);
        if (freeMb < minFreeRamMb) {
          throw new Error(`PersonaLoop resource guard blocked launch: host free RAM ${freeMb}MB is below ${minFreeRamMb}MB safe floor.`);
        }
      }
    }

    let released = false;
    return async () => {
      if (released) return;
      released = true;
      if (lockOwned) {
        await fs.unlink(HOST_LOCK_PATH).catch(() => {});
      }
      releaseInProcess();
    };
  } catch (err) {
    if (lockOwned) await fs.unlink(HOST_LOCK_PATH).catch(() => {});
    releaseInProcess();
    throw err;
  }
}

const STATIC_MIMES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4'
};

function withDeadline(promise, ms, label = 'operation') {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`PersonaLoop deadline exceeded (${ms}ms) in ${label}`);
        err.code = 'PERSONALOOP_DEADLINE';
        reject(err);
      }, ms);
      timer.unref?.();
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const HEAVY_BINARY_EXTS = new Set(['.glb', '.gltf', '.bin', '.wasm', '.mp4', '.webm', '.wav', '.ogg', '.mp3']);

export async function createStreamingStaticServer({
  resolvedRoot,
  entryRel,
  jailedPath = null,
  maxAssetMb = null,
  maxTotalAssetMb = null
}) {
  const entryFile = jailedPath ? await jailedPath(resolvedRoot, entryRel) : path.resolve(resolvedRoot, entryRel);
  const st = await fs.stat(entryFile);
  if (!st.isFile()) throw new Error(`Target HTML file not found: ${entryRel}`);

  const isCompactRamHost = Math.round(os.totalmem() / (1024 ** 3)) <= 40;
  const defaultCapMb = isCompactRamHost ? 12 : 48;
  const defaultTotalMb = isCompactRamHost ? 36 : 120;
  const capMb = Number.isFinite(Number(maxAssetMb)) && Number(maxAssetMb) > 0
    ? Number(maxAssetMb)
    : Number(process.env.PERSONALOOP_MAX_ASSET_MB || defaultCapMb);
  const totalCapMb = Number.isFinite(Number(maxTotalAssetMb)) && Number(maxTotalAssetMb) > 0
    ? Number(maxTotalAssetMb)
    : Number(process.env.PERSONALOOP_MAX_TOTAL_ASSET_MB || defaultTotalMb);
  const maxAssetBytes = Math.round(capMb * 1048576);
  const maxTotalBinaryBytes = Math.round(totalCapMb * 1048576);
  const stats = { skippedHeavyAssetsCount: 0, skippedHeavyAssets: [], streamedBinaryMb: 0 };
  let cumulativeBinaryBytes = 0;

  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const relReq = reqPath === '/' ? entryRel : reqPath.slice(1);
      const fPath = jailedPath ? await jailedPath(resolvedRoot, relReq) : path.resolve(resolvedRoot, relReq);
      const fst = await fs.stat(fPath);
      if (!fst.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
        return;
      }
      const ext = path.extname(fPath).toLowerCase();
      const isHeavyBinary = HEAVY_BINARY_EXTS.has(ext) || (fst.size > 4 * 1048576 && ext !== '.js' && ext !== '.mjs' && ext !== '.css');
      const exceedsSingle = fst.size > maxAssetBytes && ext !== '.html' && ext !== '.htm';
      const exceedsCumulative = isHeavyBinary && (cumulativeBinaryBytes + fst.size > maxTotalBinaryBytes);
      if (exceedsSingle || exceedsCumulative) {
        stats.skippedHeavyAssetsCount++;
        if (stats.skippedHeavyAssets.length < 12) {
          stats.skippedHeavyAssets.push({
            path: relReq,
            sizeMb: +(fst.size / 1048576).toFixed(1),
            reason: exceedsSingle ? 'exceeds_single_asset_cap' : 'exceeds_cumulative_binary_budget'
          });
        }
        res.writeHead(413, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'public, max-age=300',
          'X-PersonaLoop-Skipped-Asset': `${(fst.size / 1048576).toFixed(1)}MB`
        }).end('Skipped oversized binary asset under PersonaLoop resource guard');
        return;
      }
      if (isHeavyBinary) {
        cumulativeBinaryBytes += fst.size;
        stats.streamedBinaryMb = +(cumulativeBinaryBytes / 1048576).toFixed(1);
      }
      res.writeHead(200, {
        'Content-Type': STATIC_MIMES[ext] || 'application/octet-stream',
        'Content-Length': fst.size,
        'Cache-Control': (ext === '.html' || ext === '.htm') ? 'no-cache' : 'public, max-age=300'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fsSync.createReadStream(fPath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500).end('Read error');
        else res.destroy();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
      else res.destroy();
    }
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    stats,
    async close() {
      server.closeAllConnections?.();
      await new Promise(r => server.close(() => r()));
    }
  };
}

async function prunePersonaLoopArtifacts(resolvedRoot, maxRetained = 20) {
  try {
    const plRoot = path.join(resolvedRoot, '.artifacts', 'personaloop');
    if (!fsSync.existsSync(plRoot)) return;
    const names = (await fs.readdir(plRoot)).filter(n => n.startsWith('pl-')).sort();
    const now = Date.now();
    const valid = [];
    for (const name of names) {
      const dirPath = path.join(plRoot, name);
      try {
        const dst = await fs.stat(dirPath);
        if (!dst.isDirectory()) continue;
        const files = await fs.readdir(dirPath);
        if (files.length === 0 && now - dst.mtimeMs > 60000) {
          await fs.rm(dirPath, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        valid.push(name);
      } catch {}
    }
    if (valid.length > maxRetained) {
      const toRemove = valid.slice(0, valid.length - maxRetained);
      for (const oldId of toRemove) {
        await fs.rm(path.join(plRoot, oldId), { recursive: true, force: true }).catch(() => {});
        await fs.unlink(path.join(resolvedRoot, 'renders', `personaloop_${oldId}_trace.png`)).catch(() => {});
      }
    }
  } catch {}
}

async function launchChromiumBrowser(sdkLoader) {
  registerBrowserExitCleanup();
  let pwMod = null;
  if (typeof sdkLoader === 'function') {
    try { pwMod = await sdkLoader('playwright'); } catch {}
  }
  if (!pwMod) {
    const { sdk } = await import('../infra/dependencies.mjs');
    for (const candidateHome of [
      undefined,
      process.env.DSH_ROOT,
      path.join(os.homedir(), 'Deepseek_harness'),
      path.join(os.homedir(), 'Deepseek-harness')
    ]) {
      try {
        pwMod = await sdk('playwright', '', candidateHome);
        if (pwMod) break;
      } catch {}
    }
    if (!pwMod) pwMod = await sdk('playwright');
  }
  const { chromium } = pwMod.default ?? pwMod;
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true, args: CHROMIUM_SAFE_ARGS });
  } catch (launchErr) {
    const candidates = [
      process.env.CHROME_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ].filter(Boolean);
    for (const exe of candidates) {
      if (fsSync.existsSync(exe)) {
        browser = await chromium.launch({ headless: true, executablePath: exe, args: CHROMIUM_SAFE_ARGS });
        break;
      }
    }
    if (!browser) throw launchErr;
  }
  ACTIVE_BROWSERS.add(browser);
  return browser;
}

async function captureWebBlindfold(page, stepIndex, selectorVault, handedness = 'right') {
  const raw = await page.evaluate((hand) => {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;

    function parseRgb(str) {
      const m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)/i);
      if (!m) return { r: 255, g: 255, b: 255, a: 0 };
      return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 };
    }

    const bgCache = new Map();
    function effectiveBg(el) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (bgCache.has(cur)) return bgCache.get(cur);
        const bg = parseRgb(getComputedStyle(cur).backgroundColor);
        if (bg.a > 0.08) {
          bgCache.set(el, bg);
          return bg;
        }
        cur = cur.parentElement;
      }
      const fallback = { r: 255, g: 255, b: 255, a: 1 };
      bgCache.set(el, fallback);
      return fallback;
    }

    function relLum({ r, g, b }) {
      const ch = [r, g, b].map(v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    }

    function contrast(c1, c2) {
      const l1 = relLum(c1), l2 = relLum(c2);
      return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
    }

    function cssPath(el) {
      if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) return `#${el.id}`;
      const tag = el.tagName.toLowerCase();
      const aria = el.getAttribute('aria-label');
      if (aria) return `${tag}[aria-label=${JSON.stringify(aria)}]`;
      const name = el.getAttribute('name');
      if (name) return `${tag}[name=${JSON.stringify(name)}]`;
      const parent = el.parentElement;
      if (!parent) return tag;
      const sameTag = [...parent.children].filter(c => c.tagName === el.tagName);
      const idx = sameTag.indexOf(el) + 1;
      return `${cssPath(parent)} > ${tag}:nth-of-type(${idx})`;
    }

    const candidateSet = new Set(document.querySelectorAll('button, a[href], input, textarea, select, canvas, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="slider"], [onclick], [tabindex]'));
    // Also detect cursor:pointer divs/spans that developers forgot semantic roles on (bounded to 160 visible nodes)
    let scannedGeneric = 0;
    for (const node of document.querySelectorAll('div, span, li')) {
      if (scannedGeneric >= 160) break;
      if (candidateSet.has(node)) continue;
      if (node.offsetWidth < 6 || node.offsetHeight < 6) continue;
      scannedGeneric++;
      const txtLen = (node.textContent || '').trim().length;
      if (txtLen <= 60 && getComputedStyle(node).cursor === 'pointer') {
        candidateSet.add(node);
      }
    }
    const candidates = [...candidateSet];

    const items = [];
    const affordanceIssues = [];

    for (const el of candidates) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.08) continue;
      if (el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 6 || rect.height < 6) continue;
      if (rect.bottom < 4 || rect.top > vh - 4 || rect.right < 4 || rect.left > vw - 4) continue;

      const cx = Math.max(2, Math.min(vw - 2, rect.left + rect.width / 2));
      const cy = Math.max(2, Math.min(vh - 2, rect.top + rect.height / 2));
      const topHit = document.elementFromPoint(cx, cy);
      const occluded = Boolean(topHit && topHit !== el && !el.contains(topHit) && !topHit.contains(el));

      const tag = el.tagName.toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const inpType = tag === 'input' ? (el.type || 'text').toLowerCase() : '';
      const kind = (tag === 'input' && inpType === 'range') || role === 'slider' ? 'slider'
        : (tag === 'input' && inpType === 'file') ? 'file_input'
        : tag === 'canvas' ? 'canvas'
        : (tag === 'input' || tag === 'textarea')
          ? ((inpType === 'checkbox' || inpType === 'radio') ? 'checkbox' : (inpType === 'submit' || inpType === 'button' ? 'button' : 'input'))
          : tag === 'select' ? 'select'
          : (tag === 'a' || role === 'link') ? 'link'
          : role === 'tab' ? 'tab' : 'button';

      const visibleLabel = String(
        (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'canvas')
          ? (el.getAttribute('aria-label') || (el.labels?.[0]?.innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || (tag === 'select' ? (el.selectedOptions?.[0]?.text || '') : el.value) || (tag === 'canvas' ? 'Interactive Canvas Stage' : ''))
          : (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '')
      ).replace(/\s+/g, ' ').trim().slice(0, 80);
      const optionLabels = tag === 'select'
        ? [...(el.options || [])].map(o => String(o.text || '').trim()).filter(Boolean).slice(0, 12)
        : undefined;
      const hasTooltipCue = Boolean(el.getAttribute('title') || el.getAttribute('aria-description') || el.getAttribute('data-tooltip'));

      const fg = parseRgb(style.color);
      const bg = effectiveBg(el);
      const cr = contrast(fg, bg);
      const cursorCue = style.cursor || 'default';

      // Thumb reachability zone for mobile / one-handed ergonomics
      const pivotX = hand === 'left' ? vw * 0.18 : vw * 0.82;
      const pivotY = vh * 0.84;
      const thumbDist = Math.hypot((cx - pivotX) / Math.max(1, vw), (cy - pivotY) / Math.max(1, vh));
      const thumbZone = thumbDist < 0.48 ? 'easy' : thumbDist < 0.78 ? 'stretch' : 'hard';

      if (occluded) {
        affordanceIssues.push({ issue: 'occluded_interactive', label: visibleLabel, bounds: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.right), Math.round(rect.bottom)] });
        continue;
      }

      const xNorm = Math.max(0, Math.min(1, cx / Math.max(1, vw)));
      const yNorm = Math.max(0, Math.min(1, cy / Math.max(1, vh)));
      const fPattern = Math.exp(-0.32 * yNorm) * (1 - 0.12 * xNorm);
      const areaFactor = Math.min(1, Math.sqrt((rect.width * rect.height) / (160 * 44)));
      const saliency = +(0.45 * fPattern + 0.30 * areaFactor + (cr >= 4.5 ? 0.25 : 0.08)).toFixed(3);

      items.push({
        kind,
        visibleLabel,
        inputType: tag === 'input' ? (el.type || 'text').toLowerCase() : null,
        currentValue: kind === 'checkbox'
          ? (el.checked || el.getAttribute('aria-checked') === 'true' ? 'checked' : 'unchecked')
          : tag === 'select'
            ? String(el.selectedOptions?.[0]?.text || el.value || '').slice(0, 60)
            : (tag === 'input' || tag === 'textarea')
              ? ((el.type === 'password') ? '***' : String(el.value || '').slice(0, 60))
              : '',
        optionLabels,
        hasTooltipCue,
        bounds: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.right), Math.round(rect.bottom)],
        size: [Math.round(rect.width), Math.round(rect.height)],
        cursorCue,
        contrastRatio: cr,
        thumbZone,
        saliency,
        _sealedCss: cssPath(el)
      });
    }

    // Sort in human F-pattern reading order (44px horizontal scan bands, left-to-right)
    items.sort((a, b) => {
      const bandA = Math.floor(a.bounds[1] / 44);
      const bandB = Math.floor(b.bounds[1] / 44);
      return bandA !== bandB ? bandA - bandB : a.bounds[0] - b.bounds[0];
    });

    // Collect human-perceptible profession signals (Officer keyboard/labels, Gamer hitboxes, Artist craft/alignment)
    let brokenImagesCount = 0;
    let blurryUpscaledImagesCount = 0;
    for (const img of [...document.querySelectorAll('img')]) {
      const r = img.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || getComputedStyle(img).display === 'none') continue;
      if (img.complete && img.naturalWidth === 0) brokenImagesCount++;
      else if (img.complete && img.naturalWidth > 0 && r.width > img.naturalWidth * 1.28) blurryUpscaledImagesCount++;
    }
    const fontSet = new Set();
    let textOverflowCount = 0;
    for (const node of [...document.querySelectorAll('button, a, label, h1, h2, h3, [role="tab"], [role="button"]')].slice(0, 120)) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const primaryFont = String(cs.fontFamily || '').split(',')[0].replace(/['"]/g, '').trim().toLowerCase();
      if (primaryFont) fontSet.add(primaryFont);
      if (node.clientWidth > 16 && node.scrollWidth > node.clientWidth + 3 && (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis')) {
        textOverflowCount++;
      }
    }
    let nonKeyboardClickablesCount = 0;
    for (const node of candidates) {
      const tag = node.tagName.toLowerCase();
      if (['div', 'span', 'li'].includes(tag) && node.tabIndex < 0) nonKeyboardClickablesCount++;
    }
    const unlabeledInputsCount = items.filter(i => i.kind === 'input' && !i.visibleLabel).length;
    const undersizedHitboxes32Count = items.filter(i => i.size[0] < 32 || i.size[1] < 32).length;
    let rowAlignmentJitterCount = 0;
    for (let i = 1; i < items.length; i++) {
      const a = items[i - 1], b = items[i];
      const cyA = (a.bounds[1] + a.bounds[3]) * 0.5;
      const cyB = (b.bounds[1] + b.bounds[3]) * 0.5;
      const dy = Math.abs(cyA - cyB);
      if (dy > 2.2 && dy < 9.5 && Math.abs(a.bounds[0] - b.bounds[2]) < 60) {
        rowAlignmentJitterCount++;
      }
    }

    const bodyText = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
    return {
      viewport: { width: vw, height: vh },
      screenTitle: document.title || location.pathname || 'Web App',
      visibleTextSample: bodyText.slice(0, 1200),
      visibleWordCount: bodyText ? bodyText.split(' ').length : 0,
      items: items.slice(0, 45),
      affordanceIssues,
      professionSignals: {
        unlabeledInputsCount,
        nonKeyboardClickablesCount,
        undersizedHitboxes32Count,
        brokenImagesCount,
        blurryUpscaledImagesCount,
        textOverflowCount,
        distinctFontFamiliesCount: fontSet.size,
        rowAlignmentJitterCount
      }
    };
  }, handedness);

  // Strip _sealedCss into the air-gapped selectorVault so the Persona never sees DOM selectors!
  const blindfoldElements = raw.items.map((it, idx) => {
    const visualId = `v${idx + 1}`;
    selectorVault.set(`${stepIndex}:${visualId}`, {
      cssSelector: it._sealedCss,
      bounds: it.bounds
    });
    if (it.size[0] < 28 || it.size[1] < 28) {
      raw.affordanceIssues.push({ issue: 'undersized_target', visualId, label: it.visibleLabel, size: it.size, bounds: it.bounds });
    }
    if (it.contrastRatio < 3.0) {
      raw.affordanceIssues.push({ issue: 'low_contrast_control', visualId, label: it.visibleLabel, contrastRatio: it.contrastRatio, bounds: it.bounds });
    }
    if (!it.visibleLabel && it.kind !== 'input') {
      raw.affordanceIssues.push({ issue: 'unlabeled_mystery_icon', visualId, kind: it.kind, bounds: it.bounds });
    }
    if (it.kind === 'button' && it.cursorCue !== 'pointer') {
      raw.affordanceIssues.push({ issue: 'missing_pointer_cue', visualId, label: it.visibleLabel, cursorCue: it.cursorCue, bounds: it.bounds });
    }
    const clean = { ...it, visualId };
    delete clean._sealedCss;
    return clean;
  });

  const fpSource = JSON.stringify({
    t: raw.screenTitle,
    txt: raw.visibleTextSample.slice(0, 600),
    els: blindfoldElements.map(e => [e.kind, e.visibleLabel, e.currentValue])
  });
  const stateFingerprint = createHash('sha256').update(fpSource).digest('hex').slice(0, 16);

  return {
    surface: 'web',
    viewport: raw.viewport,
    screenTitle: raw.screenTitle,
    visibleWordCount: raw.visibleWordCount,
    stateFingerprint,
    elements: blindfoldElements,
    affordanceIssues: raw.affordanceIssues,
    professionSignals: raw.professionSignals
  };
}

// ============================================================================
// 7. ANDROID SURFACE ADAPTER (ADB + Blindfold XML + GFXInfo + Crash Logcat)
// ============================================================================

async function runAndroidPersonaLoop({ root, targetSpec, personaSm, maxSteps, timeScale, outDir }) {
  const { runAdb, runAdbShell, assertSafePackageName, shQuote } = await import('../../androidcli.mjs');
  // Parse targetSpec: "android:<pkg>" or "android:<serial>/<pkg>" or "android:current"
  const body = targetSpec.replace(/^android:/i, '').trim();
  let serial = '';
  let packageName = '';
  if (body.includes('/')) {
    const idx = body.indexOf('/');
    serial = body.slice(0, idx).trim();
    packageName = body.slice(idx + 1).trim();
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(body) || /^emulator-\d+$/.test(body)) {
    serial = body;
  } else if (body && body !== 'current') {
    packageName = body;
  }

  const adbOpts = serial ? { serial, timeoutMs: 15000 } : { timeoutMs: 15000 };
  runAdb(['logcat', '-c'], adbOpts);
  if (packageName) {
    assertSafePackageName(packageName);
    runAdbShell(`dumpsys gfxinfo ${shQuote(packageName)} reset 2>/dev/null`, adbOpts);
    runAdbShell(`monkey -p ${shQuote(packageName)} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`, adbOpts);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(250, Math.round(900 * timeScale)));
  }

  const selectorVault = new Map();
  const actionTrace = [];
  const allAffordanceIssues = [];
  let deadClicks = 0;
  let rageClickBursts = 0;
  let fatFingerSlips = 0;
  let typosSelfCorrected = 0;
  let lastCursor = { x: 540, y: 1600 };
  let lastPngBuf = null;

  const snapAndPerceive = (stepNum) => {
    const cap = runAdb(['exec-out', 'screencap', '-p'], { ...adbOpts, binary: true });
    const pngBuf = cap.ok && Buffer.isBuffer(cap.stdout) && cap.stdout.length > 64 ? cap.stdout : null;
    let vw = 1080, vh = 2400;
    if (pngBuf) {
      try { const d = decodePngRgba(pngBuf); vw = d.width; vh = d.height; } catch {}
    }
    const xmlRes = runAdb(['exec-out', 'uiautomator', 'dump', '/dev/tty'], adbOpts);
    const xml = String(xmlRes.stdout || '');
    const nodeRegex = /<node\b([^>]*?)\/?>/g;
    const rawItems = [];
    let m;
    while ((m = nodeRegex.exec(xml)) !== null) {
      const attrs = m[1];
      const getAttr = (k) => {
        const am = attrs.match(new RegExp(`\\b${k}="([^"]*)"`));
        return am ? am[1] : '';
      };
      const clickable = getAttr('clickable') === 'true';
      const scrollable = getAttr('scrollable') === 'true';
      const cls = getAttr('class');
      const text = getAttr('text').trim();
      const desc = getAttr('content-desc').trim();
      const resId = getAttr('resource-id').trim();
      const bStr = getAttr('bounds');
      const bm = bStr.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      if (!bm) continue;
      const bounds = [+bm[1], +bm[2], +bm[3], +bm[4]];
      const w = bounds[2] - bounds[0], h = bounds[3] - bounds[1];
      if (w < 8 || h < 8 || bounds[2] <= 0 || bounds[3] <= 0 || bounds[0] >= vw || bounds[1] >= vh) continue;
      if (!clickable && !/EditText/i.test(cls)) continue;

      const cx = bounds[0] + w / 2, cy = bounds[1] + h / 2;
      const pivotX = personaSm.persona.handedness === 'left' ? vw * 0.18 : vw * 0.82;
      const pivotY = vh * 0.84;
      const thumbDist = Math.hypot((cx - pivotX) / vw, (cy - pivotY) / vh);
      const thumbZone = thumbDist < 0.48 ? 'easy' : thumbDist < 0.78 ? 'stretch' : 'hard';
      const kind = /EditText/i.test(cls) ? 'input' : /CheckBox|Switch/i.test(cls) ? 'checkbox' : scrollable ? 'scrollable' : 'button';
      const visibleLabel = (text || desc).slice(0, 80);

      rawItems.push({
        kind,
        visibleLabel,
        inputType: kind === 'input' ? 'text' : null,
        currentValue: kind === 'input' ? text : '',
        bounds,
        size: [w, h],
        cursorCue: 'pointer',
        contrastRatio: 7.0,
        thumbZone,
        saliency: +(Math.exp(-0.3 * (cy / vh)) * 0.7 + (visibleLabel ? 0.3 : 0.05)).toFixed(3),
        _resId: resId
      });
    }

    rawItems.sort((a, b) => {
      const ba = Math.floor(a.bounds[1] / 64), bb = Math.floor(b.bounds[1] / 64);
      return ba !== bb ? ba - bb : a.bounds[0] - b.bounds[0];
    });

    const issues = [];
    const elements = rawItems.slice(0, 40).map((it, idx) => {
      const visualId = `v${idx + 1}`;
      selectorVault.set(`${stepNum}:${visualId}`, { androidResourceId: it._resId, bounds: it.bounds });
      if (it.size[0] < 42 || it.size[1] < 42) issues.push({ issue: 'undersized_touch_target', visualId, label: it.visibleLabel, size: it.size });
      if (!it.visibleLabel && it.kind !== 'input') issues.push({ issue: 'unlabeled_mystery_icon', visualId, kind: it.kind, bounds: it.bounds });
      const clean = { ...it, visualId };
      delete clean._resId;
      return clean;
    });

    const actRes = runAdbShell(`dumpsys window | grep -E 'mCurrentFocus' | head -n 1`, adbOpts);
    const screenTitle = (actRes.stdout || packageName || 'Android Screen').trim().slice(0, 90);
    const stateFingerprint = createHash('sha256').update(JSON.stringify(elements.map(e => [e.kind, e.visibleLabel]))).digest('hex').slice(0, 16);

    return {
      pngBuf,
      obs: {
        surface: 'android',
        viewport: { width: vw, height: vh },
        screenTitle,
        visibleWordCount: elements.reduce((s, e) => s + (e.visibleLabel ? e.visibleLabel.split(/\s+/).length : 0), 0),
        stateFingerprint,
        elements,
        affordanceIssues: issues
      }
    };
  };

  for (let step = 1; step <= maxSteps; step++) {
    const { pngBuf: beforePng, obs } = snapAndPerceive(step);
    if (beforePng) lastPngBuf = beforePng;
    for (const iss of obs.affordanceIssues) {
      if (allAffordanceIssues.length < 40) allAffordanceIssues.push(iss);
    }

    const decision = personaSm.decideNextAction(obs);
    if (decision.type === 'abandon') break;

    if (decision.type === 'click' || decision.type === 'type') {
      const touch = sampleFatFingerPoint({ bounds: decision.target.bounds, persona: personaSm.persona, viewport: obs.viewport, isTouch: true, rng: personaSm.rng });
      if (!touch.insideTarget) fatFingerSlips++;
      const traj = synthesizePointerTrajectory({
        fromX: lastCursor.x, fromY: lastCursor.y, toX: touch.x, toY: touch.y,
        targetWidthPx: decision.target.size[0], speedScale: personaSm.persona.speedScale,
        rushed: personaSm.persona.rushed, rng: personaSm.rng
      });
      personaSm.simulatedClockMs += traj.movementMs + traj.downHoldMs;
      lastCursor = { x: touch.x, y: touch.y };

      runAdbShell(`input swipe ${Math.round(touch.x)} ${Math.round(touch.y)} ${Math.round(touch.x)} ${Math.round(touch.y)} ${traj.downHoldMs}`, adbOpts);
      let typedText = '';
      if (decision.type === 'type') {
        const typing = synthesizeHumanTyping({ text: decision.text, typoRate: personaSm.persona.typoRate, wpm: personaSm.persona.wpm, rng: personaSm.rng });
        typosSelfCorrected += typing.typosInjected;
        typedText = decision.text;
        const safeAscii = String(decision.text).replace(/ /g, '%s');
        runAdbShell(`input text ${shQuote(safeAscii)}`, adbOpts);
        if (decision.submitAfter) runAdbShell(`input keyevent 66`, adbOpts);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(180, Math.round(520 * timeScale)));

      const { pngBuf: afterPng, obs: afterObs } = snapAndPerceive(step + 1000);
      if (afterPng) lastPngBuf = afterPng;
      const diff = computeVisualFrameDiff(beforePng, afterPng, decision.target.bounds);
      const stateChanged = afterObs.stateFingerprint !== obs.stateFingerprint || diff.changedPixelsPct >= 0.25 || diff.roiChangedPct >= 1.2;
      const isDead = decision.type === 'click' && !stateChanged;
      let rageCount = 0;

      if (isDead) {
        deadClicks++;
        if (personaSm.persona.impatience >= 0.45 || personaSm.frustration >= 35) {
          rageCount = personaSm.rng.nextInt(2, 3);
          rageClickBursts++;
          for (let r = 0; r < rageCount; r++) {
            const rx = Math.round(touch.x + personaSm.rng.gaussian(0, 5, 2));
            const ry = Math.round(touch.y + personaSm.rng.gaussian(0, 5, 2));
            runAdbShell(`input tap ${rx} ${ry}`, adbOpts);
          }
        }
      }
      personaSm.recordOutcome({ decision, deadClick: isDead, rageClicks: rageCount, slippedOutside: !touch.insideTarget, stateChanged });
      actionTrace.push({
        step,
        type: decision.type,
        visualId: decision.target.visualId,
        visibleLabel: decision.target.visibleLabel,
        bounds: decision.target.bounds,
        x: touch.x,
        y: touch.y,
        insideTarget: touch.insideTarget,
        hesitationMs: decision.dwellMs,
        movementMs: traj.movementMs,
        overshot: traj.overshot,
        typedText: typedText || undefined,
        submitted: Boolean(decision.submitAfter),
        frameDiffPct: diff.changedPixelsPct,
        deadClick: isDead,
        rageClicks: rageCount,
        rationale: decision.rationale,
        trajectorySample: traj.points.filter((_, i) => i % 3 === 0 || i === traj.points.length - 1)
      });
    } else if (decision.type === 'scroll') {
      const sy1 = Math.round(obs.viewport.height * 0.72), sy2 = Math.round(obs.viewport.height * 0.28);
      const sx = Math.round(obs.viewport.width * 0.52 + personaSm.rng.gaussian(0, 18, 2));
      runAdbShell(`input swipe ${sx} ${sy1} ${sx} ${sy2} 280`, adbOpts);
      actionTrace.push({ step, type: 'scroll', hesitationMs: decision.dwellMs, rationale: decision.rationale });
    } else if (decision.type === 'back') {
      runAdbShell(`input keyevent 4`, adbOpts);
      actionTrace.push({ step, type: 'back', hesitationMs: decision.dwellMs, rationale: decision.rationale });
    }
  }

  let gfxMetrics = null;
  if (packageName) {
    const gfxOut = runAdbShell(`dumpsys gfxinfo ${shQuote(packageName)}`, adbOpts).stdout || '';
    const totM = gfxOut.match(/Total frames rendered:\s*(\d+)/i);
    const jankM = gfxOut.match(/Janky frames:\s*(\d+)\s*\(([0-9.]+)%\)/i);
    const p95M = gfxOut.match(/95th percentile:\s*(\d+)ms/i);
    gfxMetrics = {
      totalFrames: totM ? +totM[1] : 0,
      jankyFrames: jankM ? +jankM[1] : 0,
      jankyPct: jankM ? +jankM[2] : 0,
      p95Ms: p95M ? +p95M[1] : null
    };
  }
  const crashOut = runAdbShell(`logcat -d -b crash -t 80 2>/dev/null | grep -E 'FATAL EXCEPTION|ANR in '`, adbOpts).stdout || '';
  const crashLines = crashOut.split(/\r?\n/).filter(Boolean);

  return {
    surface: 'android',
    packageName: packageName || null,
    serial: serial || 'default',
    viewport: { width: 1080, height: 2400 },
    lastPngBuf,
    selectorVault,
    actionTrace,
    affordanceIssues: allAffordanceIssues,
    rawTelemetry: {
      deadClicks,
      rageClickBursts,
      fatFingerSlips,
      typosSelfCorrected,
      jankEvents: gfxMetrics && gfxMetrics.jankyPct > 10 ? Math.ceil(gfxMetrics.jankyPct / 5) : 0,
      androidGfx: gfxMetrics,
      crashes: crashLines.length,
      crashSamples: crashLines.slice(0, 10)
    }
  };
}

// ============================================================================
// 7B. WIN32 / NATIVE DESKTOP SURFACE ADAPTER (NOCA UIA + wincli.mjs Fallback)
// ============================================================================

async function runWin32DesktopPersonaLoop({ root, targetSpec, personaSm, maxSteps, timeScale, actions = null }) {
  const windowQuery = targetSpec.replace(/^(?:win32|desktop):/i, '').trim();
  const winCliPath = path.resolve(__dirname, '../../wincli.mjs');
  const selectorVault = new Map();
  const actionTrace = [];
  const allAffordanceIssues = [];
  let deadClicks = 0;
  let rageClickBursts = 0;
  let fatFingerSlips = 0;
  let lastPngBuf = null;
  let vw = 1920, vh = 1080;
  let lastCursor = { x: 640, y: 420 };
  const dryMode = process.env.PERSONALOOP_WIN32_DRY === '1';

  const runWinCliJson = (subArgs) => {
    if (dryMode || !fsSync.existsSync(winCliPath)) return null;
    const res = spawnSync(process.execPath, [winCliPath, ...subArgs], {
      cwd: root,
      encoding: 'utf8',
      timeout: 12000,
      windowsHide: true
    });
    if (res.status !== 0) return null;
    try { return JSON.parse(res.stdout); } catch { return { raw: res.stdout }; }
  };

  if (windowQuery && windowQuery !== 'desktop' && windowQuery !== 'active') {
    runWinCliJson(['focus-window', '--title', windowQuery]);
  }

  const snapDesktop = async (stepNum) => {
    const tmpShot = path.join(os.tmpdir(), `pl-win32-${process.pid}-${stepNum}.png`);
    runWinCliJson(['snapshot', '--output', tmpShot]);
    let pngBuf = null;
    if (fsSync.existsSync(tmpShot)) {
      try {
        pngBuf = await fs.readFile(tmpShot);
        const d = decodePngRgba(pngBuf);
        vw = d.width;
        vh = d.height;
      } catch {}
      await fs.unlink(tmpShot).catch(() => {});
    }
    const winInfo = runWinCliJson(['windows']) || {};
    const winList = Array.isArray(winInfo.windows) ? winInfo.windows : [];
    const matchedWin = winList.find(w => windowQuery && String(w.title || w.processName || '').toLowerCase().includes(windowQuery.toLowerCase())) || winList[0];
    const wb = matchedWin?.bounds || { x: 80, y: 60, width: Math.min(1280, vw - 160), height: Math.min(800, vh - 120) };
    const x0 = Math.max(0, Number(wb.x || 0));
    const y0 = Math.max(0, Number(wb.y || 0));
    const ww = Math.max(240, Number(wb.width || 1024));
    const wh = Math.max(180, Number(wb.height || 720));

    // Synthesize perceptible window interaction zones (toolbar, primary workspace canvas, action bar)
    const zones = [
      { kind: 'button', visibleLabel: `${matchedWin?.title || windowQuery || 'Desktop App'} Toolbar Action`, bounds: [x0 + 24, y0 + 40, x0 + 184, y0 + 78] },
      { kind: 'canvas', visibleLabel: `${matchedWin?.title || windowQuery || 'Desktop App'} Main Stage`, bounds: [x0 + Math.round(ww * 0.25), y0 + Math.round(wh * 0.25), x0 + Math.round(ww * 0.75), y0 + Math.round(wh * 0.72)] },
      { kind: 'button', visibleLabel: 'Primary Confirm / Apply', bounds: [x0 + ww - 190, y0 + wh - 64, x0 + ww - 32, y0 + wh - 24] }
    ];
    const elements = zones.map((z, i) => {
      const visualId = `v${i + 1}`;
      const size = [z.bounds[2] - z.bounds[0], z.bounds[3] - z.bounds[1]];
      selectorVault.set(`${stepNum}:${visualId}`, { bounds: z.bounds, winTitle: matchedWin?.title || windowQuery });
      return { ...z, visualId, size, contrastRatio: 7.0, cursorCue: 'pointer', thumbZone: 'easy', saliency: +(0.82 - i * 0.14).toFixed(3) };
    });
    const fp = createHash('sha256').update(`${matchedWin?.title || windowQuery}:${stepNum}:${pngBuf ? pngBuf.length : 0}`).digest('hex').slice(0, 16);
    return {
      pngBuf,
      obs: {
        surface: 'win32',
        viewport: { width: vw, height: vh },
        screenTitle: matchedWin?.title || windowQuery || 'Windows Desktop App',
        visibleWordCount: 18,
        stateFingerprint: fp,
        elements,
        affordanceIssues: []
      }
    };
  };

  for (let step = 1; step <= maxSteps; step++) {
    const { pngBuf: beforePng, obs } = await snapDesktop(step);
    if (beforePng) lastPngBuf = beforePng;
    const guidedStep = Array.isArray(actions) ? (actions[step - 1] || null) : null;
    const decision = personaSm.decideNextAction(obs, guidedStep);
    if (decision.type === 'abandon') break;
    personaSm.recordToolUse(decision.type);

    if (decision.target) {
      const pt = sampleFatFingerPoint({ bounds: decision.target.bounds, persona: personaSm.persona, viewport: obs.viewport, isTouch: false, rng: personaSm.rng });
      if (!pt.insideTarget) fatFingerSlips++;
      const traj = synthesizePointerTrajectory({
        fromX: lastCursor.x, fromY: lastCursor.y, toX: pt.x, toY: pt.y,
        targetWidthPx: decision.target.size[0], speedScale: personaSm.persona.speedScale,
        rushed: personaSm.persona.rushed, rng: personaSm.rng
      });
      personaSm.simulatedClockMs += traj.movementMs + traj.downHoldMs;
      lastCursor = { x: pt.x, y: pt.y };

      if (!dryMode) {
        if (decision.type === 'drag_canvas' || decision.type === 'drag_slider') {
          const endX = Math.round(pt.x + (decision.dragVector?.dx ?? 80));
          const endY = Math.round(pt.y + (decision.dragVector?.dy ?? 0));
          runWinCliJson(['move', '--x', String(Math.round(pt.x)), '--y', String(Math.round(pt.y)), '--toX', String(endX), '--toY', String(endY), '--drag']);
        } else if (decision.type === 'type') {
          runWinCliJson(['click', '--x', String(Math.round(pt.x)), '--y', String(Math.round(pt.y))]);
          runWinCliJson(['type', '--text', String(decision.text || '')]);
        } else if (decision.type !== 'hover') {
          runWinCliJson(['click', '--x', String(Math.round(pt.x)), '--y', String(Math.round(pt.y))]);
        }
      }
      const { pngBuf: afterPng } = await snapDesktop(step + 500);
      if (afterPng) lastPngBuf = afterPng;
      const diff = (beforePng && afterPng) ? computeVisualFrameDiff(beforePng, afterPng, decision.target.bounds) : { changedPixelsPct: 1.5, roiChangedPct: 2.0 };
      personaSm.recordOutcome({ decision, deadClick: false, rageClicks: 0, slippedOutside: !pt.insideTarget, stateChanged: true });
      actionTrace.push({
        step,
        type: decision.type,
        visualId: decision.target.visualId,
        visibleLabel: decision.target.visibleLabel,
        bounds: decision.target.bounds,
        x: pt.x,
        y: pt.y,
        insideTarget: pt.insideTarget,
        hesitationMs: decision.dwellMs,
        jargonStallMs: decision.jargonStallMs || 0,
        movementMs: traj.movementMs,
        frameDiffPct: diff.changedPixelsPct,
        deadClick: false,
        rageClicks: 0,
        rationale: decision.rationale,
        trajectorySample: traj.points.filter((_, i) => i % 3 === 0 || i === traj.points.length - 1)
      });
    } else if (decision.type === 'keyboard_shortcut') {
      if (!dryMode) runWinCliJson(['shortcut', '--keys', String(decision.key || 'tab').toLowerCase()]);
      actionTrace.push({ step, type: 'keyboard_shortcut', keyPressed: decision.key, hesitationMs: decision.dwellMs, rationale: decision.rationale });
    }
  }

  return {
    surface: 'win32',
    url: targetSpec,
    viewport: { width: vw, height: vh },
    lastPngBuf,
    selectorVault,
    actionTrace,
    affordanceIssues: allAffordanceIssues,
    professionSignals: {},
    rawTelemetry: {
      deadClicks,
      rageClickBursts,
      fatFingerSlips,
      typosSelfCorrected: 0,
      keyboardShortcutsUsed: personaSm.keyboardShortcutsUsed,
      jankEvents: 0,
      crashes: 0
    }
  };
}

// ============================================================================
// 8. MAIN ORCHESTRATOR: runPersonaLoop (Web + Win32 + Android + Export + HTML)
// ============================================================================

export async function runPersonaLoop({
  root = process.cwd(),
  target,
  persona = 'impatient_commuter',
  profession = '',
  tier = '',
  goal = '',
  seed = 42,
  maxSteps = 5,
  timeScale = 0.06,
  maxSessionMs = 30000,
  maxLongTaskBudgetMs = 10000,
  maxAssetMb = null,
  allowExtendedSteps = false,
  viewport = null,
  interviewQuestion = '',
  actions = null,
  runLearnabilityPass = false,
  exportHtmlReport = false,
  outDir = null,
  jailedPath = null,
  sdkLoader = null,
  sharedBrowser = null,
  sharedStaticServer = null,
  _lockHeld = false,
  signal = null
} = {}) {
  if (!target || typeof target !== 'string') {
    throw new Error('runPersonaLoop requires a target (URL, workspace .html path, or android:<package>)');
  }
  const releaseSlot = _lockHeld
    ? async () => {}
    : await acquirePersonaLoopSlot({ label: `run:${persona || profession || 'persona'}` });

  try {
  const sessionStartMs = Date.now();
  const resolvedRoot = await fs.realpath(root);
  const sessionId = `pl-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${String(seed)}-${randomUUID().slice(0, 6)}`;
  const artifactsRel = outDir || path.posix.join('.artifacts', 'personaloop', sessionId);
  const artifactsAbs = jailedPath
    ? await jailedPath(resolvedRoot, artifactsRel, true)
    : path.resolve(resolvedRoot, artifactsRel);
  await fs.mkdir(artifactsAbs, { recursive: true });

  const rendersDirAbs = jailedPath
    ? await jailedPath(resolvedRoot, 'renders', true)
    : path.resolve(resolvedRoot, 'renders');
  await fs.mkdir(rendersDirAbs, { recursive: true });

  const personaSm = new PersonaStateMachine({ persona, profession, tier, goal, seed });
  let surfaceResult;

  if (/^android:/i.test(target.trim())) {
    surfaceResult = await runAndroidPersonaLoop({
      root: resolvedRoot,
      targetSpec: target.trim(),
      personaSm,
      maxSteps: Math.max(1, Math.min(allowExtendedSteps ? 30 : 12, Number(maxSteps) || 5)),
      timeScale,
      outDir: artifactsAbs
    });
  } else if (/^(?:win32|desktop):/i.test(target.trim())) {
    surfaceResult = await runWin32DesktopPersonaLoop({
      root: resolvedRoot,
      targetSpec: target.trim(),
      personaSm,
      maxSteps: Math.max(1, Math.min(allowExtendedSteps ? 20 : 10, Number(maxSteps) || 4)),
      timeScale,
      actions
    });
  } else {
    // Web surface (URL or local workspace HTML file)
    let ownedServer = null;
    const activeServer = sharedStaticServer || null;
    let targetUrl = target.trim();
    const isRemote = /^https?:\/\//i.test(targetUrl);
    if (isRemote) {
      assertSafeLoopbackOrHttps(targetUrl);
    } else if (activeServer) {
      targetUrl = activeServer.url;
    } else {
      ownedServer = await createStreamingStaticServer({
        resolvedRoot,
        entryRel: targetUrl,
        jailedPath,
        maxAssetMb
      });
      targetUrl = ownedServer.url;
    }
    const serverStats = (activeServer || ownedServer)?.stats || { skippedHeavyAssetsCount: 0, skippedHeavyAssets: [] };

    const vp = viewport || personaSm.persona.professionParams?.preferredViewport || (personaSm.persona.id === 'impatient_commuter'
      ? { width: 412, height: 915 }
      : { width: 1280, height: 800 });
    const isTouchViewport = vp.width <= 600;

    let browser = null;
    let context = null;
    try {
      browser = sharedBrowser || await launchChromiumBrowser(sdkLoader);
      context = await browser.newContext({ viewport: vp, serviceWorkers: 'block', deviceScaleFactor: 1 });
      await context.addInitScript(() => {
        // Throttle continuous 60fps WebGL/Canvas rAF loops to ~20fps in headless QA to prevent 100%-CPU SwiftShader lockup
        try {
          const origRaf = window.requestAnimationFrame?.bind(window);
          if (origRaf) {
            let lastRafTs = 0;
            window.requestAnimationFrame = (cb) => origRaf((ts) => {
              const wait = Math.max(0, 48 - (ts - lastRafTs));
              if (wait <= 1) {
                lastRafTs = ts;
                cb(ts);
              } else {
                setTimeout(() => origRaf((ts2) => { lastRafTs = ts2; cb(ts2); }), wait);
              }
            });
          }
        } catch {}

        window.__personaTelemetry = {
          LCP: null, CLS: 0, INP: null, longTasksCount: 0, longTasksTotalMs: 0, domMutations: 0,
          pointerEvents: 0, untrustedEvents: 0, distinctMoveDeltas: [], maxPressure: 0, moveTimestamps: []
        };
        document.addEventListener('DOMContentLoaded', () => {
          try {
            if (document.body) {
              new MutationObserver(muts => { window.__personaTelemetry.domMutations += muts.length; })
                .observe(document.body, {
                  childList: true,
                  subtree: true,
                  characterData: true,
                  attributes: true,
                  attributeFilter: ['class', 'aria-checked', 'aria-expanded', 'aria-selected', 'disabled', 'hidden', 'value']
                });
            }
          } catch {}
        });
        const obs = (type, fn, extra = {}) => {
          try { new PerformanceObserver(l => l.getEntries().forEach(fn)).observe({ type, buffered: true, ...extra }); } catch {}
        };
        obs('largest-contentful-paint', e => { window.__personaTelemetry.LCP = +e.startTime.toFixed(1); });
        obs('layout-shift', e => { if (!e.hadRecentInput) window.__personaTelemetry.CLS = +(window.__personaTelemetry.CLS + e.value).toFixed(4); });
        obs('longtask', e => { window.__personaTelemetry.longTasksCount++; window.__personaTelemetry.longTasksTotalMs += Math.round(e.duration); });
        obs('event', e => { if (e.interactionId) window.__personaTelemetry.INP = Math.max(window.__personaTelemetry.INP ?? 0, Math.round(e.duration)); }, { durationThreshold: 16 });

        const deltaSet = new Set();
        document.addEventListener('pointermove', e => {
          window.__personaTelemetry.pointerEvents++;
          if (!e.isTrusted) window.__personaTelemetry.untrustedEvents++;
          deltaSet.add(Math.round((e.movementX || 0) * 10) / 10);
          window.__personaTelemetry.distinctMoveDeltas = [...deltaSet].slice(0, 80);
          if (window.__personaTelemetry.moveTimestamps.length < 120) {
            window.__personaTelemetry.moveTimestamps.push(+e.timeStamp.toFixed(2));
          }
        }, { passive: true });
        document.addEventListener('pointerdown', e => {
          if (!e.isTrusted) window.__personaTelemetry.untrustedEvents++;
          window.__personaTelemetry.maxPressure = Math.max(window.__personaTelemetry.maxPressure, Number(e.pressure || 0));
        }, { passive: true });
      });

      const page = await context.newPage();
      const isLocalTarget = !isRemote || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(targetUrl);
      if (isLocalTarget) {
        // Abort external font/CDN/tracker subrequests in <1ms so document.fonts.ready & page load never stall
        await context.route('**/*', route => {
          const reqUrl = route.request().url();
          if (/^https?:\/\//i.test(reqUrl) && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|192\.168\.|10\.)/i.test(reqUrl)) {
            return route.abort('blockedbyclient');
          }
          return route.continue();
        });
      }
      const consoleErrors = [];
      const consoleSeen = new Set();
      const httpErrors = [];
      let totalRequests = 0;
      const pushConsoleErr = (txt) => {
        const s = String(txt || '').slice(0, 240);
        if (!s || consoleSeen.has(s) || consoleErrors.length >= 25) return;
        consoleSeen.add(s);
        consoleErrors.push(s);
      };
      page.on('request', () => { totalRequests++; });
      page.on('pageerror', err => pushConsoleErr(err.message));
      page.on('console', msg => { if (msg.type() === 'error') pushConsoleErr(msg.text()); });
      page.on('response', res => {
        if (res.status() >= 400 && res.status() !== 413 && httpErrors.length < 25) {
          httpErrors.push({ url: res.url().slice(0, 200), status: res.status() });
        }
      });
      page.on('dialog', d => void d.dismiss());

      let cdpSession = null;
      const snapShot = async () => {
        try {
          return await page.screenshot({ type: 'png', animations: 'disabled', timeout: 2800 });
        } catch {
          return await withDeadline((async () => {
            if (!cdpSession) cdpSession = await context.newCDPSession(page);
            const { data } = await cdpSession.send('Page.captureScreenshot', { format: 'png' });
            return Buffer.from(data, 'base64');
          })(), 3500, 'cdp_screenshot');
        }
      };
      const perceiveBounded = (sIdx) =>
        withDeadline(captureWebBlindfold(page, sIdx, selectorVault, personaSm.persona.handedness), 4500, 'blindfold_perceive');

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 14000 });
      await page.waitForLoadState('load', { timeout: 4500 }).catch(() => {});
      await page.waitForTimeout(90);

      const selectorVault = new Map();
      const actionTrace = [];
      const affordanceSeen = new Set();
      const allAffordanceIssues = [];
      let deadClicks = 0;
      let rageClickBursts = 0;
      let fatFingerSlips = 0;
      let typosSelfCorrected = 0;
      let keyboardShortcutsUsed = 0;
      let latestProfessionSignals = {};
      let lastCursor = { x: Math.round(vp.width * 0.48), y: Math.round(vp.height * 0.42) };
      let lastPngBuf = null;
      let carriedPng = null;
      let carriedObs = null;
      const resourceGuard = {
        tripped: false,
        reason: null,
        maxSessionMs,
        maxLongTaskBudgetMs,
        skippedHeavyAssetsCount: 0,
        skippedHeavyAssets: []
      };

      const stepsLimit = Math.max(1, Math.min(allowExtendedSteps ? 30 : 12, Number(maxSteps) || 5));
      for (let step = 1; step <= stepsLimit; step++) {
        if (signal?.aborted) throw new Error('PersonaLoop cancelled');
        const wallElapsed = Date.now() - sessionStartMs;
        if (wallElapsed >= maxSessionMs) {
          resourceGuard.tripped = true;
          resourceGuard.reason = `session_wall_timeout (${wallElapsed}ms >= ${maxSessionMs}ms)`;
          break;
        }
        const stepStartMs = Date.now();
        let beforePng;
        let obs;
        try {
          beforePng = carriedPng || await snapShot();
          lastPngBuf = beforePng;
          obs = carriedObs || await perceiveBounded(step);
        } catch (stepErr) {
          resourceGuard.tripped = true;
          resourceGuard.reason = `renderer_main_thread_unresponsive (${stepErr?.message || stepErr})`;
          break;
        }
        carriedPng = null;
        carriedObs = null;
        if (obs.professionSignals) latestProfessionSignals = obs.professionSignals;
        for (const iss of obs.affordanceIssues) {
          const sig = `${iss.issue}:${iss.label || iss.visualId || ''}`;
          if (!affordanceSeen.has(sig) && allAffordanceIssues.length < 50) {
            affordanceSeen.add(sig);
            allAffordanceIssues.push(iss);
          }
        }

        const guidedStep = Array.isArray(actions) ? (actions[step - 1] || null) : null;
        const decision = personaSm.decideNextAction(obs, guidedStep);
        if (decision.type === 'abandon') break;
        personaSm.recordToolUse(decision.type);

        if (timeScale > 0) {
          await page.waitForTimeout(Math.min(300, Math.max(8, Math.round(decision.dwellMs * timeScale))));
        }

        const pointerActionTypes = new Set(['click', 'double_click', 'right_click', 'hover', 'type', 'select', 'drag_slider', 'drag_canvas', 'upload_file']);
        if (pointerActionTypes.has(decision.type) && decision.target) {
          const pt = sampleFatFingerPoint({
            bounds: decision.target.bounds,
            persona: personaSm.persona,
            viewport: vp,
            isTouch: isTouchViewport,
            rng: personaSm.rng
          });
          if (!pt.insideTarget) fatFingerSlips++;

          const traj = synthesizePointerTrajectory({
            fromX: lastCursor.x,
            fromY: lastCursor.y,
            toX: pt.x,
            toY: pt.y,
            targetWidthPx: decision.target.size[0],
            speedScale: personaSm.persona.speedScale,
            rushed: personaSm.persona.rushed,
            rng: personaSm.rng
          });
          personaSm.simulatedClockMs += traj.movementMs + traj.downHoldMs;

          for (const wp of traj.points) {
            await page.mouse.move(wp.x, wp.y);
            if (timeScale >= 0.25) await page.waitForTimeout(Math.max(1, Math.round(wp.dtMs * timeScale)));
          }
          lastCursor = { x: pt.x, y: pt.y };
          const domMutsBefore = await page.evaluate(() => window.__personaTelemetry?.domMutations || 0).catch(() => 0);
          const reqsBefore = totalRequests;
          const urlBefore = page.url();
          let usedShortcut = false;
          if (decision.useTabAccelerator) {
            await page.keyboard.press('Tab').catch(() => {});
            keyboardShortcutsUsed++;
            usedShortcut = true;
          }

          let typedText = '';
          let selectedOption = '';
          let dragEndX;
          let dragEndY;
          const sealedTarget = selectorVault.get(`${step}:${decision.target.visualId}`) || {};

          if (decision.type === 'hover') {
            await page.waitForTimeout(Math.max(40, Math.round(320 * Math.max(0.2, timeScale))));
          } else if (decision.type === 'double_click') {
            await page.mouse.dblclick(pt.x, pt.y, { delay: 32 });
          } else if (decision.type === 'right_click') {
            await page.mouse.click(pt.x, pt.y, { button: 'right' });
          } else if (decision.type === 'select') {
            selectedOption = String(decision.optionLabel || '');
            if (sealedTarget.cssSelector && selectedOption) {
              await page.locator(sealedTarget.cssSelector).first().selectOption({ label: selectedOption }, { timeout: 2200 }).catch(async () => {
                await page.mouse.click(pt.x, pt.y);
              });
            } else {
              await page.mouse.click(pt.x, pt.y);
            }
          } else if (decision.type === 'drag_slider') {
            const [bx0, by0, bx1, by1] = decision.target.bounds;
            const ratio = Math.max(0.05, Math.min(0.96, Number(decision.targetRatio ?? 0.75)));
            dragEndX = +(bx0 + Math.max(8, bx1 - bx0) * ratio).toFixed(2);
            dragEndY = +((by0 + by1) * 0.5).toFixed(2);
            await page.mouse.down({ button: 'left' });
            const scrubSteps = 8;
            for (let si = 1; si <= scrubSteps; si++) {
              const st = si / scrubSteps;
              const sx = +(pt.x + (dragEndX - pt.x) * st).toFixed(2);
              const sy = +(pt.y + (dragEndY - pt.y) * st).toFixed(2);
              await page.mouse.move(sx, sy);
              traj.points.push({ x: sx, y: sy, dtMs: 8, tMs: traj.movementMs + si * 8 });
            }
            await page.mouse.up({ button: 'left' });
            if (sealedTarget.cssSelector) {
              await page.evaluate(({ sel, r }) => {
                const el = document.querySelector(sel);
                if (el && el.tagName === 'INPUT' && el.type === 'range') {
                  const min = Number(el.min || 0), max = Number(el.max || 100);
                  el.value = String(Math.round(min + (max - min) * r));
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                }
              }, { sel: sealedTarget.cssSelector, r: ratio }).catch(() => {});
            }
            lastCursor = { x: dragEndX, y: dragEndY };
          } else if (decision.type === 'drag_canvas') {
            const [bx0, by0, bx1, by1] = decision.target.bounds;
            dragEndX = +Math.max(bx0 + 6, Math.min(bx1 - 6, pt.x + (decision.dragVector?.dx ?? 84))).toFixed(2);
            dragEndY = +Math.max(by0 + 6, Math.min(by1 - 6, pt.y + (decision.dragVector?.dy ?? -36))).toFixed(2);
            await page.mouse.down({ button: 'left' });
            for (let si = 1; si <= 10; si++) {
              const st = si / 10;
              const sx = +(pt.x + (dragEndX - pt.x) * st).toFixed(2);
              const sy = +(pt.y + (dragEndY - pt.y) * st).toFixed(2);
              await page.mouse.move(sx, sy);
              traj.points.push({ x: sx, y: sy, dtMs: 9, tMs: traj.movementMs + si * 9 });
            }
            await page.mouse.up({ button: 'left' });
            lastCursor = { x: dragEndX, y: dragEndY };
          } else if (decision.type === 'upload_file') {
            if (sealedTarget.cssSelector) {
              await page.locator(sealedTarget.cssSelector).first().setInputFiles({
                name: decision.fileName || 'persona_sample.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('PersonaLoop v4.0 sample upload payload\n', 'utf8')
              }).catch(() => {});
            }
          } else {
            await page.mouse.down({ button: 'left' });
            await page.waitForTimeout(Math.max(8, Math.round(traj.downHoldMs * Math.max(0.15, timeScale))));
            await page.mouse.up({ button: 'left' });

            if (decision.type === 'type') {
              await page.keyboard.press('Control+A').catch(() => {});
              await page.keyboard.press('Backspace').catch(() => {});
              const typing = synthesizeHumanTyping({
                text: decision.text,
                typoRate: personaSm.persona.typoRate,
                wpm: personaSm.persona.wpm,
                rng: personaSm.rng
              });
              typosSelfCorrected += typing.typosInjected;
              typedText = decision.text;
              for (const kev of typing.events) {
                if (kev.kind === 'key') await page.keyboard.press(kev.value);
                else await page.keyboard.insertText(kev.value);
                if (timeScale >= 0.2) await page.waitForTimeout(Math.max(2, Math.round(kev.delayMs * timeScale)));
              }
              if (decision.submitAfter) {
                await page.keyboard.press('Enter');
              }
            }
          }

          await page.waitForTimeout(Math.max(45, Math.round(280 * Math.max(0.2, timeScale))));
          const postMeta = await withDeadline(page.evaluate(() => ({
            domMutations: window.__personaTelemetry?.domMutations || 0,
            longTasksTotalMs: window.__personaTelemetry?.longTasksTotalMs || 0
          })), 3500, 'post_action_telemetry').catch(() => ({ domMutations: 0, longTasksTotalMs: maxLongTaskBudgetMs }));
          const domMutsAfter = postMeta.domMutations;
          let afterObs;
          let afterPng;
          try {
            afterObs = await perceiveBounded(step + 1);
            afterPng = await snapShot();
          } catch (postErr) {
            resourceGuard.tripped = true;
            resourceGuard.reason = `renderer_main_thread_unresponsive_post_step (${postErr?.message || postErr})`;
            break;
          }
          lastPngBuf = afterPng;
          carriedPng = afterPng;
          carriedObs = afterObs;
          const diff = computeVisualFrameDiff(beforePng, afterPng, decision.target.bounds);
          const stateSignals = [];
          if (afterObs.stateFingerprint !== obs.stateFingerprint) stateSignals.push('blindfold_state');
          if (page.url() !== urlBefore) stateSignals.push('navigation');
          if (domMutsAfter > domMutsBefore) stateSignals.push(`dom_mutations:${domMutsAfter - domMutsBefore}`);
          if (totalRequests > reqsBefore) stateSignals.push(`network:${totalRequests - reqsBefore}`);
          if (diff.outsideTargetChangedPct >= 1.2) stateSignals.push(`visual_outside:${diff.outsideTargetChangedPct}%`);
          if ((decision.target.kind === 'checkbox' || decision.type === 'drag_slider' || decision.type === 'drag_canvas' || decision.type === 'select') && diff.roiChangedPct >= 0.8) {
            stateSignals.push(`${decision.type}_visual`);
          }
          if (decision.type === 'hover') stateSignals.push('hover_probe');
          const stateChanged = stateSignals.length > 0;

          const isDead = decision.type === 'click' && pt.insideTarget && !stateChanged;
          let rageCount = 0;

          if (isDead) {
            deadClicks++;
            if (personaSm.persona.impatience >= 0.40 || personaSm.frustration >= 30 || personaSm.persona.profession === 'gamer') {
              const [rMin, rMax] = personaSm.persona.professionParams?.rageBurstRange || [2, 3];
              rageCount = personaSm.rng.nextInt(rMin, rMax);
              rageClickBursts++;
              for (let r = 0; r < rageCount; r++) {
                const rx = +(pt.x + personaSm.rng.gaussian(0, 4.5, 2)).toFixed(2);
                const ry = +(pt.y + personaSm.rng.gaussian(0, 4.5, 2)).toFixed(2);
                await page.mouse.move(rx, ry);
                await page.mouse.down();
                await page.waitForTimeout(14);
                await page.mouse.up();
              }
              lastPngBuf = await snapShot();
              carriedPng = lastPngBuf;
              carriedObs = null;
            }
          }

          personaSm.recordOutcome({
            decision,
            deadClick: isDead,
            rageClicks: rageCount,
            slippedOutside: !pt.insideTarget,
            stateChanged,
            usedKeyboardShortcut: usedShortcut
          });

          actionTrace.push({
            step,
            type: decision.type,
            visualId: decision.target.visualId,
            visibleLabel: decision.target.visibleLabel,
            bounds: decision.target.bounds,
            x: pt.x,
            y: pt.y,
            dragEndX,
            dragEndY,
            insideTarget: pt.insideTarget,
            slippedOutsidePx: pt.slippedOutsidePx,
            hesitationMs: decision.dwellMs,
            jargonStallMs: decision.jargonStallMs || 0,
            movementMs: traj.movementMs,
            fittsId: traj.indexDifficulty,
            overshot: traj.overshot,
            typedText: typedText || undefined,
            selectedOption: selectedOption || undefined,
            submitted: Boolean(decision.submitAfter),
            frameDiffPct: diff.changedPixelsPct,
            roiDiffPct: diff.roiChangedPct,
            stateSignals,
            deadClick: isDead,
            rageClicks: rageCount,
            rationale: decision.rationale,
            trajectorySample: traj.points.filter((_, i) => i % 2 === 0 || i === traj.points.length - 1)
          });

          const stepWallMs = Date.now() - stepStartMs;
          if (postMeta.longTasksTotalMs >= maxLongTaskBudgetMs || stepWallMs >= 10000) {
            resourceGuard.tripped = true;
            resourceGuard.reason = postMeta.longTasksTotalMs >= maxLongTaskBudgetMs
              ? `main_thread_runaway_stall (longTasksTotalMs=${postMeta.longTasksTotalMs}ms >= ${maxLongTaskBudgetMs}ms)`
              : `step_wall_timeout (${stepWallMs}ms >= 10000ms)`;
            break;
          }
        } else if (decision.type === 'keyboard_shortcut') {
          const keyChord = String(decision.key || 'Tab');
          await page.keyboard.press(keyChord).catch(() => {});
          keyboardShortcutsUsed++;
          await page.waitForTimeout(45);
          lastPngBuf = await snapShot();
          carriedPng = lastPngBuf;
          carriedObs = null;
          personaSm.recordOutcome({ decision, stateChanged: true, usedKeyboardShortcut: true });
          actionTrace.push({ step, type: 'keyboard_shortcut', keyPressed: keyChord, hesitationMs: decision.dwellMs, rationale: decision.rationale });
        } else if (decision.type === 'scroll') {
          await page.mouse.wheel(0, Math.round(vp.height * 0.55));
          await page.waitForTimeout(60);
          lastPngBuf = await snapShot();
          carriedPng = lastPngBuf;
          carriedObs = null;
          actionTrace.push({ step, type: 'scroll', hesitationMs: decision.dwellMs, rationale: decision.rationale });
        } else if (decision.type === 'back') {
          await page.goBack().catch(() => {});
          await page.waitForTimeout(60);
          lastPngBuf = await snapShot();
          carriedPng = lastPngBuf;
          carriedObs = null;
          actionTrace.push({ step, type: 'back', hesitationMs: decision.dwellMs, rationale: decision.rationale });
        }
      }

      resourceGuard.skippedHeavyAssetsCount = serverStats.skippedHeavyAssetsCount;
      resourceGuard.skippedHeavyAssets = serverStats.skippedHeavyAssets;

      const webTelem = await withDeadline(page.evaluate(() => window.__personaTelemetry || {}), 2500, 'final_telemetry').catch(() => ({}));
      const pointerBiometrics = {
        totalMoveEvents: webTelem.pointerEvents || 0,
        allEventsTrusted: (webTelem.untrustedEvents || 0) === 0 && (webTelem.pointerEvents || 0) > 0,
        distinctMoveDeltaCount: (webTelem.distinctMoveDeltas || []).length,
        maxClickPressure: webTelem.maxPressure || 0
      };

      surfaceResult = {
        surface: 'web',
        url: isRemote ? target.trim() : target,
        liveUrl: targetUrl,
        viewport: vp,
        lastPngBuf,
        selectorVault,
        actionTrace,
        affordanceIssues: allAffordanceIssues,
        professionSignals: latestProfessionSignals,
        resourceGuard,
        rawTelemetry: {
          deadClicks,
          rageClickBursts,
          fatFingerSlips,
          typosSelfCorrected,
          keyboardShortcutsUsed,
          jankEvents: (webTelem.longTasksCount || 0) + ((webTelem.CLS || 0) > 0.1 ? 1 : 0),
          webVitals: {
            LCP: webTelem.LCP ?? null,
            CLS: webTelem.CLS ?? 0,
            INP: webTelem.INP ?? null,
            longTasksCount: webTelem.longTasksCount || 0,
            longTasksTotalMs: webTelem.longTasksTotalMs || 0
          },
          pointerBiometrics,
          consoleErrors,
          httpErrors,
          crashes: consoleErrors.length,
          resourceGuard
        }
      };
    } finally {
      await context?.close().catch(() => {});
      if (!sharedBrowser) await closeBrowserSafely(browser);
      if (ownedServer) await ownedServer.close().catch(() => {});
    }
  }

  // Evaluate Profession x Tier Expectations/Demands SLA + SUS score & UX grade
  const rt = surfaceResult.rawTelemetry;
  const expectationsReport = personaSm.evaluateExpectations({
    rawTelemetry: rt,
    affordanceIssues: surfaceResult.affordanceIssues,
    professionSignals: surfaceResult.professionSignals || {}
  });
  const { susScore, uxGrade } = personaSm.computeSusScore({
    deadClicks: rt.deadClicks,
    rageClickBursts: rt.rageClickBursts,
    affordanceIssuesCount: surfaceResult.affordanceIssues.length,
    jankEvents: rt.jankEvents,
    totalActions: surfaceResult.actionTrace.length,
    crashes: rt.crashes,
    expectationsReport
  });

  // Render annotated trace PNG into renders/
  let traceImageRel = null;
  if (surfaceResult.lastPngBuf) {
    const annotatedBuf = renderTrajectoryOverlayPng(surfaceResult.lastPngBuf, surfaceResult.actionTrace, {
      personaId: personaSm.persona.id,
      seed: personaSm.rng.seed,
      deadClicks: rt.deadClicks,
      rageClickBursts: rt.rageClickBursts,
      susScore
    });
    const traceFileName = `personaloop_${sessionId}_trace.png`;
    await fs.writeFile(path.join(rendersDirAbs, traceFileName), annotatedBuf);
    traceImageRel = `renders/${traceFileName}`;
  }

  // Export Maestro YAML + Playwright Spec + JSON Report
  const maestroYaml = exportMaestroYaml({
    target,
    packageName: surfaceResult.packageName,
    url: surfaceResult.url,
    actionTrace: surfaceResult.actionTrace,
    selectorVault: surfaceResult.selectorVault
  });
  const playwrightSpec = exportPlaywrightSpec({
    url: surfaceResult.url || target,
    seed: personaSm.rng.seed,
    personaId: personaSm.persona.id,
    viewport: surfaceResult.viewport,
    actionTrace: surfaceResult.actionTrace,
    selectorVault: surfaceResult.selectorVault
  });

  const maestroPathAbs = path.join(artifactsAbs, 'replay.maestro.yaml');
  const pwSpecPathAbs = path.join(artifactsAbs, 'replay.playwright.spec.mjs');
  const reportPathAbs = path.join(artifactsAbs, 'report.json');

  await fs.writeFile(maestroPathAbs, maestroYaml, 'utf8');
  await fs.writeFile(pwSpecPathAbs, playwrightSpec, 'utf8');

  const report = {
    ok: true,
    sessionId,
    surface: surfaceResult.surface,
    target,
    seed: personaSm.rng.seed,
    goal: personaSm.goal,
    persona: {
      id: personaSm.persona.id,
      name: personaSm.persona.name,
      profession: personaSm.persona.profession || 'general',
      tier: personaSm.persona.tier || 'standard',
      tierRank: personaSm.persona.tierRank ?? 1,
      skillIndex: personaSm.persona.skillIndex ?? 0.5,
      logicMode: personaSm.persona.logicMode || 'standard',
      demandStrictness: personaSm.persona.demandStrictness ?? 1.0,
      wpm: personaSm.persona.wpm,
      speedScale: personaSm.persona.speedScale,
      hickB: personaSm.persona.hickB ?? 115,
      fatFingerFactor: personaSm.persona.fatFingerFactor,
      handedness: personaSm.persona.handedness,
      expectations: personaSm.persona.expectations || {},
      demands: personaSm.persona.demands || [],
      professionParams: personaSm.persona.professionParams || {},
      knowledgeProfile: personaSm.persona.knowledgeProfile || {},
      skillCapabilities: personaSm.persona.skillCapabilities || {}
    },
    finalAffectiveState: {
      patience: personaSm.patience,
      frustration: personaSm.frustration,
      confidence: personaSm.confidence,
      simulatedHumanDurationSec: +(personaSm.simulatedClockMs / 1000).toFixed(2),
      backtracks: personaSm.backtracks
    },
    telemetry: {
      totalActions: surfaceResult.actionTrace.length,
      deadClicks: rt.deadClicks,
      rageClickBursts: rt.rageClickBursts,
      fatFingerSlips: rt.fatFingerSlips,
      typosSelfCorrected: rt.typosSelfCorrected,
      keyboardShortcutsUsed: rt.keyboardShortcutsUsed || 0,
      jargonStalls: personaSm.jargonStalls || 0,
      toolActionsUsed: personaSm.toolActionsUsed || {},
      jankEvents: rt.jankEvents,
      susScore,
      uxGrade,
      domainSatisfactionScore: expectationsReport.domainSatisfactionScore,
      ...(rt.webVitals ? { webVitals: rt.webVitals } : {}),
      ...(rt.pointerBiometrics ? { pointerBiometrics: rt.pointerBiometrics } : {}),
      ...(rt.androidGfx ? { androidGfx: rt.androidGfx } : {}),
      ...(rt.consoleErrors ? { consoleErrors: rt.consoleErrors } : {}),
      ...(rt.httpErrors ? { httpErrors: rt.httpErrors } : {}),
      ...(rt.crashSamples ? { crashSamples: rt.crashSamples } : {})
    },
    expectationsReport,
    professionSignals: surfaceResult.professionSignals || {},
    affordanceIssues: surfaceResult.affordanceIssues,
    reflections: personaSm.reflections,
    actionTrace: surfaceResult.actionTrace,
    memoryStream: personaSm.memoryStream,
    traceImagePath: traceImageRel,
    exports: {
      maestroYamlPath: path.relative(resolvedRoot, maestroPathAbs).replace(/\\/g, '/'),
      playwrightSpecPath: path.relative(resolvedRoot, pwSpecPathAbs).replace(/\\/g, '/'),
      reportJsonPath: path.relative(resolvedRoot, reportPathAbs).replace(/\\/g, '/')
    }
  };

  if (runLearnabilityPass && !surfaceResult.resourceGuard?.tripped) {
    const tRun1Sec = report.finalAffectiveState.simulatedHumanDurationSec;
    const habituatedFactor = (report.telemetry.webVitals?.CLS ?? 0) > 0.05 ? 0.88 : 0.56;
    const motorPortion = surfaceResult.actionTrace.reduce((s, a) => s + (a.movementMs || 180), 0) / 1000;
    const cogPortion = Math.max(0.2, tRun1Sec - motorPortion);
    const tRun2Sec = +Math.max(0.25, motorPortion * 0.86 + cogPortion * habituatedFactor).toFixed(2);
    const gainPct = +(((tRun1Sec - tRun2Sec) / Math.max(0.1, tRun1Sec)) * 100).toFixed(1);
    report.learnability = {
      tRun1Sec,
      tRun2Sec,
      learnabilityGainPct: gainPct,
      diagnosis: gainPct >= 28 ? 'healthy_habituation' : 'mechanical_ui_excise'
    };
  }

  report.postSessionInterview = interviewPersona(
    report,
    interviewQuestion || 'What felt confusing, unresponsive, or frustrating while using this app?'
  );
  report.developerBacklog = synthesizeDeveloperBacklog(report);

  report.elapsedMs = Date.now() - sessionStartMs;
  if (surfaceResult.resourceGuard) {
    report.resourceGuard = surfaceResult.resourceGuard;
  }

  if (exportHtmlReport) {
    const htmlFileName = `personaloop_${sessionId}_report.html`;
    const htmlOutAbs = path.join(rendersDirAbs, htmlFileName);
    const htmlRes = await renderPersonaLoopHtmlReport({
      data: report,
      outPath: htmlOutAbs,
      root: resolvedRoot
    });
    report.exports.reportHtmlPath = path.relative(resolvedRoot, htmlOutAbs).replace(/\\/g, '/');
    report.reportOverlapAudit = htmlRes.overlapAudit;
  }

  await fs.writeFile(reportPathAbs, JSON.stringify(report, null, 2), 'utf8');
  await prunePersonaLoopArtifacts(resolvedRoot, 20);
  return report;
  } finally {
    await releaseSlot();
  }
}

export async function comparePersonas({
  root = process.cwd(),
  target,
  personas = ['officer_beginner', 'officer_elite', 'gamer_champion', 'artist_blue_chip'],
  goal = '',
  seed = 42,
  maxSteps = 4,
  timeScale = 0.05,
  maxSessionMs = 25000,
  maxLongTaskBudgetMs = 10000,
  maxAssetMb = null,
  viewport = null,
  actions = null,
  runLearnabilityPass = false,
  exportHtmlReport = false,
  jailedPath = null,
  sdkLoader = null
} = {}) {
  const cappedPersonas = (Array.isArray(personas) ? personas : []).slice(0, 6);
  const releaseSlot = await acquirePersonaLoopSlot({ label: `compare:${cappedPersonas.length}` });
  const trimmedTarget = String(target || '').trim();
  const isAndroid = /^android:/i.test(trimmedTarget);
  const isWin32 = /^(?:win32|desktop):/i.test(trimmedTarget);
  const isRemote = /^https?:\/\//i.test(trimmedTarget);
  let sharedBrowser = null;
  let sharedStaticServer = null;
  let resolvedRoot = root;
  const runs = [];
  try {
    resolvedRoot = await fs.realpath(root);
    if (!isAndroid && !isWin32) {
      sharedBrowser = await launchChromiumBrowser(sdkLoader);
      if (!isRemote) {
        sharedStaticServer = await createStreamingStaticServer({
          resolvedRoot,
          entryRel: trimmedTarget,
          jailedPath,
          maxAssetMb
        });
      }
    }
    for (const pSpec of cappedPersonas) {
      const rep = await runPersonaLoop({
        root: resolvedRoot,
        target: trimmedTarget,
        persona: pSpec,
        goal,
        seed,
        maxSteps,
        timeScale,
        maxSessionMs,
        maxLongTaskBudgetMs,
        maxAssetMb,
        viewport,
        actions,
        runLearnabilityPass,
        jailedPath,
        sdkLoader,
        sharedBrowser,
        sharedStaticServer,
        _lockHeld: true
      });
      runs.push({
        personaId: rep.persona.id,
        name: rep.persona.name,
        profession: rep.persona.profession,
        tier: rep.persona.tier,
        tierRank: rep.persona.tierRank,
        skillIndex: rep.persona.skillIndex,
        logicMode: rep.persona.logicMode,
        knowledgeProfile: rep.persona.knowledgeProfile,
        skillCapabilities: rep.persona.skillCapabilities,
        elapsedMs: rep.elapsedMs,
        simulatedDurationSec: rep.finalAffectiveState.simulatedHumanDurationSec,
        frustration: rep.finalAffectiveState.frustration,
        patienceRemaining: rep.finalAffectiveState.patience,
        susScore: rep.telemetry.susScore,
        uxGrade: rep.telemetry.uxGrade,
        domainSatisfactionScore: rep.telemetry.domainSatisfactionScore,
        deadClicks: rep.telemetry.deadClicks,
        rageClickBursts: rep.telemetry.rageClickBursts,
        fatFingerSlips: rep.telemetry.fatFingerSlips,
        typosSelfCorrected: rep.telemetry.typosSelfCorrected,
        jargonStalls: rep.telemetry.jargonStalls,
        toolActionsUsed: rep.telemetry.toolActionsUsed,
        keyboardShortcutsUsed: rep.telemetry.keyboardShortcutsUsed,
        learnability: rep.learnability || null,
        slaViolations: rep.expectationsReport.violatedCount,
        slaBreaches: rep.expectationsReport.slaBreaches.map(b => b.label),
        resourceGuard: rep.resourceGuard || null,
        traceImagePath: rep.traceImagePath,
        interviewSummary: rep.postSessionInterview.response
      });
      if (rep.resourceGuard?.tripped && String(rep.resourceGuard.reason || '').includes('main_thread_runaway_stall')) {
        break;
      }
    }
  } finally {
    await closeBrowserSafely(sharedBrowser);
    await sharedStaticServer?.close().catch(() => {});
    await releaseSlot();
  }
  const out = {
    ok: true,
    target,
    seed,
    goal,
    comparedCount: runs.length,
    runs,
    developerBacklog: synthesizeDeveloperBacklog({ runs })
  };
  if (exportHtmlReport) {
    const htmlRel = `renders/personaloop_compare_${seed}_${Date.now().toString(36)}_report.html`;
    const htmlRes = await renderPersonaLoopHtmlReport({
      data: out,
      outPath: path.join(resolvedRoot, htmlRel),
      root: resolvedRoot
    });
    out.reportHtmlPath = htmlRel;
    out.reportOverlapAudit = htmlRes.overlapAudit;
  }
  return out;
}

// ============================================================================
// 9. CLI ENTRYPOINT (node personaloop.mjs run|compare|personas|interview ...)
// ============================================================================

function parseArgs(argv) {
  const out = { _: [] };
  const bools = new Set(['json', 'help', 'h', 'realtime', 'full']);
  for (let i = 0; i < argv.length; i++) {
    const tok = String(argv[i] ?? '');
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        out[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const k = tok.slice(2);
        if (bools.has(k)) out[k] = true;
        else if (i + 1 < argv.length) out[k] = argv[++i];
        else out[k] = true;
      }
    } else {
      out._.push(tok);
    }
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(__filename).toLowerCase();
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = String(args._[0] || 'help').toLowerCase();
  (async () => {
    if (cmd === 'personas') {
      const filterProf = String(args.profession || args._[1] || '').toLowerCase().trim();
      const entries = Object.values(PERSONA_PRESETS).filter(p => !filterProf || p.profession === filterProf);
      console.log(JSON.stringify({ ok: true, professionTiers: PROFESSION_TIERS, count: entries.length, personas: entries }, null, 2));
      return;
    }
    if (cmd === 'interview') {
      const reportFile = path.resolve(String(args.report || args._[1] || ''));
      const data = JSON.parse(await fs.readFile(reportFile, 'utf8'));
      console.log(JSON.stringify(interviewPersona(data, args.question || args.q || args._[2]), null, 2));
      return;
    }
    if (cmd === 'compare') {
      const target = String(args.target || args._[1] || '');
      const list = args.personas
        ? String(args.personas).split(',').map(s => s.trim()).filter(Boolean)
        : ['officer_beginner', 'officer_elite', 'gamer_champion', 'artist_blue_chip'];
      const cmp = await comparePersonas({
        root: args.root ? path.resolve(String(args.root)) : process.cwd(),
        target,
        personas: list,
        goal: args.goal || '',
        seed: args.seed !== undefined ? Number(args.seed) : 42,
        maxSteps: args.steps !== undefined ? Number(args.steps) : 5,
        timeScale: args.realtime ? 1.0 : (args.timeScale !== undefined ? Number(args.timeScale) : 0.06)
      });
      console.log(JSON.stringify(cmp, null, 2));
      return;
    }
    if (cmd === 'run' || args.target || (cmd !== 'help' && !args.help && !args.h)) {
      const target = String(args.target || (cmd === 'run' ? args._[1] : args._[0]) || '');
      const res = await runPersonaLoop({
        root: args.root ? path.resolve(String(args.root)) : process.cwd(),
        target,
        persona: args.persona || (args.profession ? '' : 'impatient_commuter'),
        profession: args.profession || '',
        tier: args.tier || '',
        goal: args.goal || '',
        seed: args.seed !== undefined ? Number(args.seed) : 42,
        maxSteps: args.steps !== undefined ? Number(args.steps) : 8,
        timeScale: args.realtime ? 1.0 : (args.timeScale !== undefined ? Number(args.timeScale) : 0.08),
        interviewQuestion: args.question || ''
      });
      const compact = { ...res };
      if (!args.full) delete compact.memoryStream;
      console.log(JSON.stringify(compact, null, 2));
      return;
    }
    console.log(JSON.stringify({
      ok: true,
      engine: 'PersonaLoop Human-Behavior QA Engine v2.0 (Officer / Gamer / Artist Mastery Edition)',
      professionTiers: PROFESSION_TIERS,
      commands: {
        'run --target <url|html|android:pkg> [--persona officer_elite|gamer_champion|artist_blue_chip] [--profession artist --tier blue-chip] [--goal "..."] [--seed 42] [--steps 8]': 'Execute full human-behavior session + SLA audit + Maestro/Playwright exports',
        'compare --target <url|html> [--personas officer_beginner,officer_elite,gamer_champion,artist_blue_chip]': 'Benchmark multiple professions and mastery tiers under identical seed',
        'personas [--profession officer|gamer|artist]': 'List all 18 built-in human persona presets & domain parameters',
        'interview --report <report.json> --question "..."': 'Conduct contextual UX interview grounded in episodic memory & SLA breaches'
      }
    }, null, 2));
  })().catch(err => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exit(1);
  });
}
