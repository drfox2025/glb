// Computer MCP Auto-Pilot v6.5 — Background Service Worker
// Bypasses gemini.google.com CSP (img-src & connect-src) to fetch local media as data: URIs,
// polls http://127.0.0.1:8787/autopilot/nudge reliably, and drives unthrottled background
// ticks & timers so unfocused/occluded Gemini windows click Allow/Always Allow and type Proceed.

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  const joined = chunks.join('');
  chunks.length = 0;
  return btoa(joined);
}

function toLoopbackMediaUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith('/media/')) {
      return `http://127.0.0.1:8787${parsed.pathname}${parsed.search}`;
    }
  } catch {}
  return null;
}
function toGuiMediaUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const idx = parsed.pathname.indexOf('/media/');
    if (idx >= 0) {
      let rel = decodeURIComponent(parsed.pathname.slice(idx + 7));
      const parts = rel.split('/');
      if (parts.length > 1 && /^[a-f0-9]{32,64}$/i.test(parts[0])) rel = parts.slice(1).join('/');
      const qp = new URLSearchParams();
      qp.set('path', rel);
      for (const k of ['ws', 'hq', 'hd', 'full', 'raw', 'preview', 'quality', 'maxDim', 'node']) {
        const v = parsed.searchParams.get(k);
        if (v !== null && v !== '') qp.set(k, v);
      }
      return `http://127.0.0.1:8788/api/media?${qp.toString()}`;
    }
  } catch {}
  return null;
}

const FAILED_MEDIA_TTL_MS = 5 * 60 * 1000;
const failedMediaFetchCache = new Map();

function mediaFailureCacheKey(rawUrl) {
  try {
    const gui = toGuiMediaUrl(rawUrl) || String(rawUrl || '');
    const u = new URL(gui, 'http://127.0.0.1:8788');
    for (const k of ['hq', 'hd', 'full', 'raw', 'preview', 'quality', 'maxDim', 'node', 'sig']) {
      u.searchParams.delete(k);
    }
    return u.pathname + '?' + u.searchParams.toString();
  } catch {
    return String(rawUrl || '');
  }
}

async function fetchMediaAsDataUri(targetUrl) {
  if (typeof targetUrl === 'string' && targetUrl.startsWith('/api/media')) targetUrl = 'http://127.0.0.1:8788' + targetUrl;
  else if (typeof targetUrl === 'string' && targetUrl.startsWith('/')) targetUrl = 'http://127.0.0.1:8787' + targetUrl;
  const failKey = mediaFailureCacheKey(targetUrl);
  const cachedFailUntil = failedMediaFetchCache.get(failKey) || 0;
  if (cachedFailUntil > Date.now()) {
    return { ok: false, notFound: true, cached: true, error: 'HTTP 404 (cached)' };
  }
  const candidates = [];
  const guiUrl = toGuiMediaUrl(targetUrl);
  if (guiUrl) {
    candidates.push(guiUrl);
  }
  const loopback = toLoopbackMediaUrl(targetUrl);
  if (loopback && loopback !== targetUrl) candidates.push(loopback);
  const isUnsignedRemoteMedia = typeof targetUrl === 'string' && /^https?:\/\/(?!127\.0\.0\.1|localhost)/i.test(targetUrl) && targetUrl.includes('/media/') && !/[?&]sig=[a-f0-9]{16,}/i.test(targetUrl);
  if (!candidates.length || !isUnsignedRemoteMedia) {
    candidates.push(targetUrl);
  }
  if (guiUrl && !guiUrl.includes('node=peer')) {
    candidates.push(guiUrl + '&node=peer');
  }

  let lastError = 'Failed to fetch media';
  let sawNotFound = false;
  let sawNetworkFailure = false;
  const isStreamMedia = (() => {
    if (typeof targetUrl !== 'string') return false;
    if (/\.(?:mp4|webm|mov|ogv|mp3|wav|ogg)(?:[?&#]|$)/i.test(targetUrl)) return true;
    try {
      return /\.(?:mp4|webm|mov|ogv|mp3|wav|ogg)(?:[?&#]|$)/i.test(decodeURIComponent(targetUrl));
    } catch {
      return false;
    }
  })();
  const isModelMedia = (() => {
    if (typeof targetUrl !== 'string') return false;
    if (/\.(?:glb|gltf|obj)(?:[?&#]|$)/i.test(targetUrl)) return true;
    try {
      return /\.(?:glb|gltf|obj)(?:[?&#]|$)/i.test(decodeURIComponent(targetUrl));
    } catch {
      return false;
    }
  })();
  const wantsExplicitPreview = typeof targetUrl === 'string' && /[?&]preview=1(?:[&#]|$)/i.test(targetUrl);
  const wantsExplicitHqOrFull = typeof targetUrl === 'string' && /[?&](?:full=1|raw=1|hq=1|hd=1|preview=0|quality=(?:hq|hd|high|uhd|4k|full|raw|original|lossless)|maxDim=\d+)/i.test(targetUrl);
  const withHqFlag = (u) => u + (u.includes('?') ? '&' : '?') + 'hq=1';
  const withFullFlag = (u) => u.includes('full=') ? u : (u + (u.includes('?') ? '&' : '?') + 'full=1');
  const expandedCandidates = [];
  for (const c of candidates) {
    if (isModelMedia) {
      if (!expandedCandidates.includes(c)) expandedCandidates.push(c);
    } else if (isStreamMedia) {
      if (/^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(c)) {
        expandedCandidates.push(withFullFlag(c));
      }
      if (!expandedCandidates.includes(c)) expandedCandidates.push(c);
    } else if (wantsExplicitHqOrFull || wantsExplicitPreview) {
      if (!expandedCandidates.includes(c)) expandedCandidates.push(c);
    } else {
      if (/^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(c)) {
        expandedCandidates.push(withFullFlag(c));
        expandedCandidates.push(withHqFlag(c));
      }
      if (!expandedCandidates.includes(c)) expandedCandidates.push(c);
    }
  }
  for (const url of expandedCandidates) {
    try {
      const isLocal = /^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(url);
      const res = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        headers: isLocal ? { 'X-MCP-Extension': '1' } : undefined
      });
      if (!res.ok) {
        if (res.status === 404 || res.status === 410 || res.status === 403) sawNotFound = true;
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const mimeType = (res.headers.get('content-type') || 'image/png').split(';')[0].trim();
      const previewCompressed = res.headers.get('x-mcp-preview-compressed') === '1';
      const mediaQuality = (res.headers.get('x-mcp-media-quality') || (previewCompressed ? 'preview' : 'full')).trim();
      const originalSize = Number(res.headers.get('x-mcp-original-size') || 0);
      const width = Number(res.headers.get('x-mcp-image-width') || 0);
      const height = Number(res.headers.get('x-mcp-image-height') || 0);
      const originalWidth = Number(res.headers.get('x-mcp-original-width') || 0);
      const originalHeight = Number(res.headers.get('x-mcp-original-height') || 0);
      const expectedCl = Number(res.headers.get('content-length') || 0);
      if (!isStreamMedia && !isModelMedia && !wantsExplicitHqOrFull && expectedCl > 6 * 1024 * 1024 && /[?&]full=1(?:[&#]|$)/i.test(url) && expandedCandidates.length > 1) {
        try { await res.body?.cancel?.(); } catch {}
        lastError = 'Deferred >6MiB lossless image to 4K preview until zoomed';
        continue;
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0 || (expectedCl > 0 && buf.byteLength < expectedCl)) {
        lastError = `Incomplete media stream (${buf.byteLength}/${expectedCl})`;
        continue;
      }
      const u8 = new Uint8Array(buf);
      if (mimeType === 'image/png' && (u8.length < 24 || u8[u8.length - 8] !== 0x49 || u8[u8.length - 7] !== 0x45 || u8[u8.length - 6] !== 0x4e || u8[u8.length - 5] !== 0x44)) {
        lastError = 'Truncated PNG (missing IEND)';
        continue;
      }
      if ((mimeType === 'image/jpeg' || mimeType === 'image/jpg') && (u8.length < 4 || u8[u8.length - 2] !== 0xff || u8[u8.length - 1] !== 0xd9)) {
        lastError = 'Truncated JPEG (missing EOI)';
        continue;
      }
      const maxInlineBytes = (isStreamMedia || isModelMedia) ? (96 * 1024 * 1024) : (32 * 1024 * 1024);
      if (buf.byteLength > maxInlineBytes) {
        lastError = `Media exceeds ${(isStreamMedia || isModelMedia) ? 96 : 32} MiB inline limit`;
        continue;
      }
      const b64 = arrayBufferToBase64(buf);
      failedMediaFetchCache.delete(failKey);
      return { ok: true, dataUri: `data:${mimeType};base64,${b64}`, mimeType, byteLength: buf.byteLength, previewCompressed, mediaQuality, originalSize, width, height, originalWidth, originalHeight };
    } catch (err) {
      sawNetworkFailure = true;
      lastError = err?.message || String(err);
    }
  }
  if (sawNotFound && !sawNetworkFailure) {
    if (failedMediaFetchCache.size >= 512) failedMediaFetchCache.delete(failedMediaFetchCache.keys().next().value);
    failedMediaFetchCache.set(failKey, Date.now() + FAILED_MEDIA_TTL_MS);
    return { ok: false, notFound: true, error: lastError };
  }
  return { ok: false, error: lastError };
}

const virtualParkedTabs = new Map(); // tabId -> { originWindowId, originIndex, virtualWindowId, placement }

async function handleHqWindowCommand(cmd, senderTab) {
  if (!cmd || typeof cmd !== 'object') return;
  const tId = Number(cmd.chromeTabId || senderTab?.id || 0);
  if (!tId || !chrome.tabs || !chrome.windows) return;
  try {
    if (cmd.action === 'detach_to_virtual') {
      const tab = await chrome.tabs.get(tId).catch(() => null);
      if (!tab) return;
      const originWin = await chrome.windows.get(tab.windowId).catch(() => null);
      const parkedWin = await chrome.windows.create({
        tabId: tId,
        focused: false,
        type: 'normal',
        left: -3200,
        top: 60,
        width: 1240,
        height: 840
      });
      virtualParkedTabs.set(tId, {
        originWindowId: tab.windowId,
        originIndex: tab.index,
        originLeft: originWin?.left ?? 80,
        originTop: originWin?.top ?? 50,
        virtualWindowId: parkedWin?.id || null,
        placement: 'virtual_offscreen'
      });
    } else if (cmd.action === 'bring_to_main') {
      const tab = await chrome.tabs.get(tId).catch(() => null);
      if (!tab) return;
      const saved = virtualParkedTabs.get(tId);
      virtualParkedTabs.delete(tId);
      if (saved?.originWindowId && saved.originWindowId !== tab.windowId) {
        const origExists = await chrome.windows.get(saved.originWindowId).catch(() => null);
        if (origExists) {
          await chrome.tabs.move(tId, { windowId: saved.originWindowId, index: -1 });
          await chrome.tabs.update(tId, { active: true });
          await chrome.windows.update(saved.originWindowId, { focused: true });
          return;
        }
      }
      await chrome.windows.update(tab.windowId, {
        left: saved?.originLeft && saved.originLeft > -400 ? saved.originLeft : 80,
        top: saved?.originTop && saved.originTop > -100 ? saved.originTop : 50,
        width: 1280,
        height: 860,
        state: 'normal',
        focused: true
      });
      await chrome.tabs.update(tId, { active: true });
    } else if (cmd.action === 'focus_tab') {
      const tab = await chrome.tabs.get(tId).catch(() => null);
      if (!tab) return;
      if (virtualParkedTabs.has(tId)) {
        await handleHqWindowCommand({ ...cmd, action: 'bring_to_main' }, senderTab);
        return;
      }
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(tId, { active: true });
    }
  } catch (e) {
    console.warn('[HQ Window Command]', e);
  }
}

async function pollLocalNudge(nudgeUrl, senderTab) {
  let target = nudgeUrl || 'http://127.0.0.1:8787/autopilot/nudge';
  if (senderTab?.id) {
    const sep = target.includes('?') ? '&' : '?';
    const place = virtualParkedTabs.get(senderTab.id)?.placement || '';
    target += `${sep}chromeTabId=${senderTab.id}&chromeWinId=${senderTab.windowId || 0}${place ? `&place=${encodeURIComponent(place)}` : ''}`;
  }
  try {
    const res = await fetch(target, { method: 'GET', cache: 'no-store', credentials: 'omit' });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    if (data?.hqWindowCommand) {
      void handleHqWindowCommand(data.hqWindowCommand, senderTab);
    }
    // Do NOT call chrome.runtime.reload() from background polling (prevents ERR_FILE_NOT_FOUND on open popups and active blob: media URLs)
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function ackLocalNudge(ackUrl, payload) {
  const candidates = [];
  if (typeof ackUrl === 'string' && ackUrl) candidates.push(ackUrl);
  candidates.push('http://127.0.0.1:8788/api/autopilot/ack', 'http://127.0.0.1:8787/autopilot/ack');
  const seen = new Set();
  for (const target of candidates) {
    if (!target || seen.has(target)) continue;
    seen.add(target);
    try {
      const res = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        body: JSON.stringify(payload || {})
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && typeof data === 'object') return data;
    } catch {}
  }
  return { ok: false, claimed: false, error: 'ack_unreachable' };
}

async function ackLocalSchedule(ackUrl, payload) {
  const candidates = [];
  if (typeof ackUrl === 'string' && ackUrl) candidates.push(ackUrl);
  candidates.push('http://127.0.0.1:8788/api/autopilot/schedule-ack', 'http://127.0.0.1:8787/autopilot/schedule-ack');
  const seen = new Set();
  for (const target of candidates) {
    if (!target || seen.has(target)) continue;
    seen.add(target);
    try {
      const res = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        body: JSON.stringify(payload || {})
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && typeof data === 'object') return data;
    } catch {}
  }
  return { ok: false, claimed: false, leased: false, error: 'schedule_ack_unreachable' };
}

async function submitMediaAnnotation(annotateUrl, payload) {
  await ensureCorsAndOriginRules();
  const candidates = [];
  if (typeof annotateUrl === 'string' && annotateUrl) candidates.push(annotateUrl);
  candidates.push('http://127.0.0.1:8788/api/autopilot/annotate', 'http://127.0.0.1:8787/autopilot/annotate');
  const seen = new Set();
  let lastErr = 'annotate_unreachable';
  for (const target of candidates) {
    if (!target || seen.has(target)) continue;
    seen.add(target);
    try {
      const res = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MCP-Extension': '1' },
        cache: 'no-store',
        credentials: 'omit',
        body: JSON.stringify(payload || {})
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.ok) return data;
      lastErr = data?.error || `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  return { ok: false, error: lastErr };
}

async function fetchTextAsset(targetUrl) {
  if (typeof targetUrl === 'string' && targetUrl.startsWith('/api/media')) targetUrl = 'http://127.0.0.1:8788' + targetUrl;
  else if (typeof targetUrl === 'string' && targetUrl.startsWith('/')) targetUrl = 'http://127.0.0.1:8787' + targetUrl;
  const candidates = [];
  const guiUrl = toGuiMediaUrl(targetUrl);
  if (guiUrl) candidates.push(guiUrl);
  const loopback = toLoopbackMediaUrl(targetUrl);
  if (loopback && loopback !== targetUrl) candidates.push(loopback);
  if (targetUrl) candidates.push(targetUrl);
  if (guiUrl && !guiUrl.includes('node=peer')) candidates.push(guiUrl + '&node=peer');
  let lastError = 'Failed to fetch text asset';
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', cache: 'no-store', credentials: 'omit', headers: { 'X-MCP-Extension': '1' } });
      if (!res.ok) { lastError = `HTTP ${res.status}`; continue; }
      const text = await res.text();
      if (text.length > 16 * 1024 * 1024) { lastError = 'Text asset exceeds 16 MiB'; continue; }
      return { ok: true, text, mimeType: (res.headers.get('content-type') || 'text/html').split(';')[0].trim() };
    } catch (err) {
      lastError = err?.message || String(err);
    }
  }
  return { ok: false, error: lastError };
}

function injectMainWorldAlwaysVisible(tabId) {
  if (!tabId || !chrome.scripting?.executeScript) return;
  chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      // Stop any legacy MAIN-world bookmarklet instance so it never conflicts with the ISOLATED-world extension
      try {
        if (window._geminiAutoPilotController && typeof window._geminiAutoPilotController.stop === 'function') {
          window._geminiAutoPilotController.stop('Stopped MAIN-world bookmarklet (Extension active)', true);
        }
        window._geminiAutoPilot = false;
        if (window._geminiAutoPilotInterval) { clearInterval(window._geminiAutoPilotInterval); window._geminiAutoPilotInterval = null; }
        if (window._geminiMcpIconInterval) { clearInterval(window._geminiMcpIconInterval); window._geminiMcpIconInterval = null; }
        if (window._geminiAutoPilotObserver) { window._geminiAutoPilotObserver.disconnect(); window._geminiAutoPilotObserver = null; }
        if (window._geminiMcpIconObserver) { window._geminiMcpIconObserver.disconnect(); window._geminiMcpIconObserver = null; }
      } catch {}
      try {
        for (const el of document.querySelectorAll('[data-mcp-badge], [data-mcp-mention-badge], [data-mcp-icon-node], [data-mcp-icon-patched]')) {
          if (el.tagName === 'DIV' || el.tagName === 'BUTTON' || el.closest('rich-textarea, .input-area, .input-area-container, .ql-editor')) {
            el.removeAttribute('data-mcp-badge');
            el.removeAttribute('data-mcp-mention-badge');
            el.removeAttribute('data-mcp-icon-node');
            el.removeAttribute('data-mcp-icon-patched');
          }
        }
      } catch {}
      // Self-heal any legacy MAIN-world visibilityState hijack so Chrome GPU/compositor recovery & visibilitychange repaints never lock into a blank white surface
      try {
        delete document.visibilityState;
        delete document.hidden;
        delete document.hasFocus;
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
        if (window._mcpAlwaysVisiblePatched || (desc?.get && !String(desc.get).includes('[native code]'))) {
          const ifr = document.createElement('iframe');
          ifr.style.display = 'none';
          (document.documentElement || document.body)?.appendChild(ifr);
          const cleanProto = ifr.contentWindow?.Document?.prototype;
          if (cleanProto) {
            for (const prop of ['visibilityState', 'hidden', 'webkitVisibilityState', 'webkitHidden', 'hasFocus']) {
              const d = Object.getOwnPropertyDescriptor(cleanProto, prop);
              if (d) Object.defineProperty(Document.prototype, prop, d);
            }
          }
          ifr.remove();
          window._mcpAlwaysVisiblePatched = false;
        }
      } catch {}
    }
  }).catch(() => {});
}

// Persistent port registry for unthrottled multi-window background ticks
const activePorts = new Set();
let tickInterval = null;

function ensureTickInterval() {
  if (tickInterval) return;
  tickInterval = setInterval(() => {
    if (!activePorts.size) {
      clearInterval(tickInterval);
      tickInterval = null;
      return;
    }
    for (const port of [...activePorts]) {
      try {
        port.postMessage({ type: 'MCP_AUTOPILOT_TICK', ts: Date.now() });
      } catch {
        activePorts.delete(port);
      }
    }
  }, 1500);
}

chrome.runtime.onConnect?.addListener((port) => {
  if (port?.name !== 'mcp-autopilot-keepalive') return;
  activePorts.add(port);
  if (port.sender?.tab?.id) {
    injectMainWorldAlwaysVisible(port.sender.tab.id);
  }
  ensureTickInterval();
  port.onMessage.addListener((msg) => {
    if (msg?.type === 'MCP_BG_DELAY') {
      const waitMs = Math.max(0, Math.min(30000, Number(msg.ms) || 0));
      setTimeout(() => {
        try { port.postMessage({ type: 'MCP_BG_DELAY_DONE', id: msg.id }); } catch {}
      }, waitMs);
    }
  });
  port.onDisconnect.addListener(() => {
    activePorts.delete(port);
  });
});


// === MCP_SAVE_CLOUD_IMAGE HANDLER ===
const savedImageUrls = new Map();
const failedImageUrls = new Set();

async function ensureCorsAndOriginRules() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) return;
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [9001, 9002, 9003],
      addRules: [
        {
          id: 9001,
          priority: 100,
          action: {
            type: 'modifyHeaders',
            responseHeaders: [
              { header: 'access-control-allow-origin', operation: 'remove' },
              { header: 'access-control-allow-credentials', operation: 'remove' }
            ]
          },
          condition: {
            urlFilter: '||lh3.google.com/',
            resourceTypes: ['xmlhttprequest', 'image', 'other']
          }
        },
        {
          id: 9002,
          priority: 100,
          action: {
            type: 'modifyHeaders',
            responseHeaders: [
              { header: 'access-control-allow-origin', operation: 'remove' },
              { header: 'access-control-allow-credentials', operation: 'remove' }
            ]
          },
          condition: {
            urlFilter: '||googleusercontent.com/',
            resourceTypes: ['xmlhttprequest', 'image', 'other']
          }
        },
        {
          id: 9003,
          priority: 100,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'set', value: 'http://127.0.0.1:8788' }
            ]
          },
          condition: {
            urlFilter: 'http://127.0.0.1:8788/api/autopilot/',
            resourceTypes: ['xmlhttprequest', 'other']
          }
        }
      ]
    });
  } catch (e) {
    console.warn('DNR setup note:', e);
  }
}
void ensureCorsAndOriginRules();

async function saveCloudImageToLocalPC({ url, dataBase64, fileName, subdir = 'gemini_cloud_images' }) {
  if (url && savedImageUrls.has(url)) {
    return savedImageUrls.get(url);
  }
  if (url && failedImageUrls.has(url)) {
    return { ok: false, skipped: true, reason: 'previously_failed' };
  }
  if (typeof url === 'string' && (/\.svg(?:$|\?)/i.test(url) || url.includes('gstatic.com'))) {
    return { ok: false, skipped: true };
  }
  await ensureCorsAndOriginRules();
  let b64 = dataBase64 || '';
  let ext = 'jpg';
  try {
    if (!b64 && typeof url === 'string' && url) {
      if (url.startsWith('data:image/')) {
        const m = url.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (m) {
          ext = m[1] === 'jpeg' ? 'jpg' : m[1];
          b64 = m[2];
        }
      } else {
        let resp = null;
        if (url.includes('lh3.google.com/rd-gg/')) {
          resp = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
        } else {
          resp = await fetch(url, { credentials: 'include', cache: 'force-cache' });
        }
        if (!resp || !resp.ok) throw new Error(`HTTP ${resp ? resp.status : 'ERR'} fetching cloud image`);
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('png')) ext = 'png';
        else if (ct.includes('webp')) ext = 'webp';
        const buf = await resp.arrayBuffer();
        if (buf.byteLength < 4096) throw new Error('Image too small (<4KB)');
        b64 = arrayBufferToBase64(buf);
      }
    }
    if (!b64) throw new Error('No image data to save');
    const cleanName = (fileName || `gemini_cloud_${Date.now()}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const uploadRes = await fetch('http://127.0.0.1:8788/api/autopilot/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: cleanName, dataBase64: b64, subdir })
    });
    const resJson = await uploadRes.json();
    if (url && resJson && resJson.ok) {
      if (savedImageUrls.size >= 128) savedImageUrls.delete(savedImageUrls.keys().next().value);
      savedImageUrls.set(url, resJson);
    } else if (url) {
      if (failedImageUrls.size >= 256) failedImageUrls.clear();
      failedImageUrls.add(url);
    }
    return resJson;
  } catch (err) {
    if (url) failedImageUrls.add(url);
    return { ok: false, error: err?.message || String(err) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'MCP_SAVE_CLOUD_IMAGE') {
    saveCloudImageToLocalPC(message).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_OPEN_LOCAL_FILE' && typeof message.path === 'string') {
    ensureCorsAndOriginRules().then(() => fetch('http://127.0.0.1:8788/api/autopilot/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: message.path, reveal: true })
    })).then(r => r.json()).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (!message || typeof message !== 'object') return false;
  if (message.type === 'MCP_ENSURE_ALWAYS_VISIBLE') {
    if (sender?.tab?.id) injectMainWorldAlwaysVisible(sender.tab.id);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'MCP_BG_DELAY') {
    const waitMs = Math.max(0, Math.min(30000, Number(message.ms) || 0));
    setTimeout(() => {
      try { sendResponse({ ok: true }); } catch {}
    }, waitMs);
    return true;
  }
  if (message.type === 'MCP_FETCH_MEDIA_DATA_URI' && typeof message.url === 'string') {
    fetchMediaAsDataUri(message.url).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_POLL_NUDGE') {
    pollLocalNudge(message.url, sender?.tab).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_ACK_NUDGE') {
    ackLocalNudge(message.url, message.payload).then(sendResponse).catch(err => sendResponse({ ok: false, claimed: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_ACK_SCHEDULE') {
    ackLocalSchedule(message.url, message.payload).then(sendResponse).catch(err => sendResponse({ ok: false, claimed: false, leased: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_SUBMIT_ANNOTATION') {
    submitMediaAnnotation(message.url, message.payload).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_PILL_ACTION' && typeof message.endpoint === 'string') {
    if (!/^\/api\/autopilot\/(?:bind|rebind|steer|undo|timeline)(?:\?|$)/.test(message.endpoint)) {
      sendResponse({ ok: false, error: 'Disallowed pill endpoint' });
      return false;
    }
    const baseOrigin = (typeof message.guiOrigin === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(message.guiOrigin))
      ? message.guiOrigin
      : 'http://127.0.0.1:8788';
    const method = message.method === 'GET' ? 'GET' : 'POST';
    ensureCorsAndOriginRules()
      .then(() => fetch(baseOrigin + message.endpoint, {
        method,
        headers: {
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          'X-MCP-Extension': '1'
        },
        ...(method === 'POST' ? { body: JSON.stringify(message.payload || {}) } : {})
      }))
      .then((r) => r.json())
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message.type === 'MCP_FETCH_TEXT_ASSET' && typeof message.url === 'string') {
    fetchTextAsset(message.url).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (message.type === 'MCP_LOAD_VENDOR_BUNDLE') {
    const tabId = sender?.tab?.id;
    if (!tabId || !chrome.scripting?.executeScript) {
      sendResponse({ ok: false, error: 'no_tab_scripting' });
      return false;
    }
    const files = message.bundle === 'three'
      ? ['vendor/three-studio.bundle.js']
      : (message.bundle === 'audacity'
        ? [
            'vendor/audacity-waveform-math.js',
            'vendor/audacity-canvas-painter.js',
            'vendor/audacity-selector-bar.js',
            'vendor/audacity-edit-widget.js'
          ]
        : []);
    if (!files.length) {
      sendResponse({ ok: false, error: 'unknown_bundle' });
      return false;
    }
    chrome.scripting.executeScript({ target: { tabId }, files })
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message.type === 'MCP_CLEANSE_MEMORY') {
    cleanseBrowserMemory({ aggressive: message.aggressive !== false, reason: message.reason || 'popup' })
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  return false;
});

chrome.action?.onClicked?.addListener(async (tab) => {
  if (!tab?.id || !tab.url?.startsWith('https://gemini.google.com/')) return;
  try {
    injectMainWorldAlwaysVisible(tab.id);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  } catch (e) {
    console.warn('Auto-Pilot inject failed:', e);
  }
});

const blankTabReloadTimestamps = new Map();
const SESSION_STATE_KEY = 'mcp_sw_ephemeral_state_v1';
let sessionStateHydrated = false;
let sessionStateHydratePromise = null;

function pruneMapEntries(map, maxAgeMs = 10 * 60 * 1000, maxEntries = 64) {
  const cutoff = Date.now() - maxAgeMs;
  for (const [k, ts] of map.entries()) {
    if (!Number.isFinite(ts) || ts < cutoff) map.delete(k);
  }
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

async function ensureSessionStateHydrated() {
  if (sessionStateHydrated) return;
  if (sessionStateHydratePromise) return sessionStateHydratePromise;
  sessionStateHydratePromise = (async () => {
    try {
      if (!chrome.storage?.session?.get) return;
      const stored = await chrome.storage.session.get(SESSION_STATE_KEY);
      const st = stored?.[SESSION_STATE_KEY];
      if (st && typeof st === 'object') {
        if (Number.isFinite(st.lastHandledCleanseSeq) && st.lastHandledCleanseSeq > lastHandledCleanseSeq) {
          lastHandledCleanseSeq = st.lastHandledCleanseSeq;
        }
        const hydrateNumMap = (srcObj, dstMap, keyAsNumber = true) => {
          if (!srcObj || typeof srcObj !== 'object') return;
          for (const [k, v] of Object.entries(srcObj)) {
            const key = keyAsNumber ? Number(k) : String(k);
            const ts = Number(v);
            if ((keyAsNumber ? Number.isFinite(key) : Boolean(key)) && Number.isFinite(ts)) {
              dstMap.set(key, Math.max(dstMap.get(key) || 0, ts));
            }
          }
          pruneMapEntries(dstMap);
        };
        hydrateNumMap(st.blankTabReloadTimestamps, blankTabReloadTimestamps, true);
        hydrateNumMap(st.discardedTabReloads, discardedTabReloads, true);
        hydrateNumMap(st.autoOpenedScheduleTabs, autoOpenedScheduleTabs, false);
      }
    } catch {} finally {
      sessionStateHydrated = true;
      sessionStateHydratePromise = null;
    }
  })();
  return sessionStateHydratePromise;
}

function persistSessionState() {
  try {
    if (!chrome.storage?.session?.set) return;
    pruneMapEntries(blankTabReloadTimestamps);
    pruneMapEntries(discardedTabReloads);
    pruneMapEntries(autoOpenedScheduleTabs);
    void chrome.storage.session.set({
      [SESSION_STATE_KEY]: {
        lastHandledCleanseSeq,
        blankTabReloadTimestamps: Object.fromEntries(blankTabReloadTimestamps.entries()),
        discardedTabReloads: Object.fromEntries(discardedTabReloads.entries()),
        autoOpenedScheduleTabs: Object.fromEntries(autoOpenedScheduleTabs.entries())
      }
    }).catch(() => {});
  } catch {}
}

function withScriptTimeout(promise, timeoutMs = 2000) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('script_probe_timeout')), timeoutMs);
    })
  ]);
}

async function nudgeTabCompositorRepaint(tabId) {
  if (!tabId || !chrome.scripting?.executeScript) return false;
  try {
    await withScriptTimeout(chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        try {
          // Never set transform:translateZ(0) on documentElement/body (promotes multi-10,000px
          // chats into a giant D3D11/Viz backing texture -> SharedMemoryRegionCreationFailure & white tab)
          // and never dispatch synthetic window resize storms. Clear any stuck root transform and
          // touch only the 30x24px fixed Auto-Pilot badge opacity to wake Viz frame submission.
          const root = document.documentElement;
          if (root && root.style.transform === 'translateZ(0)') root.style.transform = '';
          if (document.body && document.body.style.transform === 'translateZ(0)') document.body.style.transform = '';
          const badge = document.getElementById('gemini-autopilot-badge');
          if (badge) {
            badge.style.opacity = '0.999';
            requestAnimationFrame(() => {
              try { if (badge.style.opacity === '0.999') badge.style.opacity = ''; } catch {}
            });
          }
        } catch {}
      }
    }), 1200);
    return true;
  } catch {
    return false;
  }
}

async function healBlankOrDeadGeminiTab(tabId) {
  if (!tabId || !chrome.tabs?.get || !chrome.tabs?.reload || !chrome.scripting?.executeScript) return false;
  await ensureSessionStateHydrated();
  const nowTs = Date.now();
  const prevReload = blankTabReloadTimestamps.get(tabId) || 0;
  let tab = null;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return false;
  }
  if (!tab?.url || !tab.url.startsWith('https://gemini.google.com/')) return false;
  if (tab.status !== 'complete') return false;

  const probeDom = async () => {
    const res = await withScriptTimeout(chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (document.readyState !== 'complete') return { loading: true, hasUi: true, generating: false, hasDraft: false };
        const hasShell = Boolean(document.querySelector('chat-app, bard-sidenav-container, main, [role="main"], rich-textarea, [contenteditable="true"], iframe'));
        const txtLen = hasShell ? 1 : ((document.body?.childElementCount || 0) > 0 ? (document.body?.textContent || '').slice(0, 256).trim().length : 0);
        const generating = Boolean(document.querySelector('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="Stop" i], .stop-generating-button, [data-is-streaming="true"]'));
        const editorEl = document.querySelector('.ql-editor, [contenteditable="true"], textarea');
        const hasDraft = Boolean(editorEl && (editorEl.textContent || editorEl.value || '').slice(0, 128).trim().length > 0);
        return { loading: false, hasUi: Boolean(hasShell || txtLen > 0), generating, hasDraft };
      }
    }), 2000);
    return res?.[0]?.result || { loading: false, hasUi: true, generating: false, hasDraft: false };
  };

  try {
    const first = await probeDom();
    if (first.hasUi) {
      // Non-destructively wake evicted GraphiteDawnD3D11 / viz::Surface tiles without reloading
      void nudgeTabCompositorRepaint(tabId);
      return false;
    }
    if (!first.loading && !first.hasUi && !first.generating && !first.hasDraft) {
      await nudgeTabCompositorRepaint(tabId);
      if (nowTs - prevReload < 90000) return false;
      await new Promise(r => setTimeout(r, 2600));
      const second = await probeDom();
      if (!second.loading && !second.hasUi && !second.generating && !second.hasDraft && (Date.now() - (blankTabReloadTimestamps.get(tabId) || 0)) >= 90000) {
        blankTabReloadTimestamps.set(tabId, Date.now());
        persistSessionState();
        await chrome.tabs.reload(tabId);
        return true;
      }
    }
  } catch {
    // Never reload when executeScript times out or rejects on a busy/streaming/unfreezing tab;
    // nudge compositor non-destructively and only reload if a subsequent probe succeeds and confirms an empty DOM.
    await nudgeTabCompositorRepaint(tabId);
    if (nowTs - prevReload < 90000) return false;
    await new Promise(r => setTimeout(r, 2600));
    const recheckTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!recheckTab?.active || recheckTab.status !== 'complete' || !recheckTab.url?.startsWith('https://gemini.google.com/')) return false;
    try {
      const retryProbe = await probeDom();
      if (retryProbe.loading || retryProbe.hasUi || retryProbe.generating || retryProbe.hasDraft) return false;
      if ((Date.now() - (blankTabReloadTimestamps.get(tabId) || 0)) >= 90000) {
        blankTabReloadTimestamps.set(tabId, Date.now());
        await chrome.tabs.reload(tabId);
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

async function injectAllOpenGeminiTabs() {
  try {
    await ensureCorsAndOriginRules();
    const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    for (const tab of tabs || []) {
      if (!tab?.id) continue;
      if (tab.active) {
        const reloaded = await healBlankOrDeadGeminiTab(tab.id);
        if (reloaded) continue;
      }
      injectMainWorldAlwaysVisible(tab.id);
      let alreadyCurrent = false;
      try {
        const st = await chrome.tabs.sendMessage(tab.id, { target: 'MCP_POPUP_CONTROL', action: 'status' });
        if (st?.ok && (st.version === '7.7.4' || st.version === chrome.runtime.getManifest?.()?.version)) alreadyCurrent = true;
      } catch {}
      if (!alreadyCurrent) {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        }).catch(() => {});
      }
    }
  } catch {}
}

chrome.tabs?.onActivated?.addListener(({ tabId }) => {
  if (tabId) void healBlankOrDeadGeminiTab(tabId);
});

chrome.windows?.onFocusChanged?.addListener(async (windowId) => {
  if (!windowId || windowId < 0 || !chrome.tabs?.query) return;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, windowId });
    if (activeTab?.id && activeTab.url?.startsWith('https://gemini.google.com/')) {
      void healBlankOrDeadGeminiTab(activeTab.id);
    }
  } catch {}
});

chrome.runtime.onInstalled?.addListener(() => {
  ensureScheduleWakeAlarm();
  void injectAllOpenGeminiTabs();
});

chrome.runtime.onStartup?.addListener(() => {
  ensureScheduleWakeAlarm();
  void injectAllOpenGeminiTabs();
});

// === MV3 Long-Task Scheduler Wake & Closed/Discarded Tab Auto-Resurrection ===
const SCHEDULE_ALARM_NAME = 'mcp-scheduler-wake';
const MEMORY_GUARD_ALARM_NAME = 'mcp-memory-guard';
const MAX_AUTO_OPEN_ATTEMPTS_PER_RUN = 2;
const autoOpenedScheduleTabs = new Map(); // convKey -> timestamp
const autoOpenAttemptsByRun = new Map(); // runKey -> attempts
const discardedTabReloads = new Map(); // tabId -> timestamp
const newlyOpenedScheduleTabIds = new Set();
let scheduleSuperviseInFlight = false;
let lastHandledCleanseSeq = 0;

function ensureScheduleWakeAlarm() {
  if (!chrome.alarms?.create) return;
  try {
    chrome.alarms.create(SCHEDULE_ALARM_NAME, { periodInMinutes: 0.5 });
    chrome.alarms.create(MEMORY_GUARD_ALARM_NAME, { periodInMinutes: 3 });
  } catch {}
}

async function cleanseBrowserMemory({ aggressive = false, reason = 'auto' } = {}) {
  savedImageUrls.clear();
  failedImageUrls.clear();
  if (!chrome.tabs?.query) return { ok: true, discardedCount: 0, closedDuplicates: 0, purgedGeminiTabs: 0, reason };

  let runningConvs = new Set();
  try {
    const res = await fetch('http://127.0.0.1:8788/api/autopilot/nudge?sinceMediaId=9007199254740991&omitDataUri=1', { cache: 'no-store', credentials: 'omit' });
    if (res.ok) {
      const d = await res.json();
      for (const cid of (d?.runningJobConvIds || [])) {
        if (cid) runningConvs.add(String(cid));
      }
      if (d?.lastToolConvId && Number(d?.inFlight || 0) > 0) runningConvs.add(String(d.lastToolConvId));
    }
  } catch {}

  const allTabs = await chrome.tabs.query({}) || [];
  let closedDuplicates = 0;
  let discardedCount = 0;
  let purgedGeminiTabs = 0;
  let seenDashboardTab = false;
  const nowTs = Date.now();
  const idleCutoffMs = aggressive ? 15000 : (8 * 60 * 1000);

  for (const tab of allTabs) {
    if (!tab?.id) continue;
    const url = String(tab.url || '');
    const isDashboard = /^http:\/\/(?:127\.0\.0\.1|localhost):8788\/?(?:[#?]|$)/i.test(url);
    if (isDashboard) {
      if (seenDashboardTab && !tab.active && !tab.pinned && chrome.tabs.remove) {
        try { await chrome.tabs.remove(tab.id); closedDuplicates++; continue; } catch {}
      }
      seenDashboardTab = true;
    }
    if (!tab.active && !tab.pinned && (url === 'chrome://newtab/' || url === 'about:blank') && chrome.tabs.remove) {
      try { await chrome.tabs.remove(tab.id); closedDuplicates++; continue; } catch {}
    }
    const isGemini = url.startsWith('https://gemini.google.com/');
    let geminiState = null;
    if (isGemini && !tab.discarded) {
      try {
        const pr = await chrome.tabs.sendMessage(tab.id, { target: 'MCP_POPUP_CONTROL', action: 'purge_memory' });
        if (pr?.ok) {
          purgedGeminiTabs++;
          geminiState = pr;
        }
      } catch {}
    }
    if (tab.active || tab.discarded || tab.pinned || tab.audible) continue;
    if (!aggressive && allTabs.filter(t => !t.discarded).length < 6) continue;
    if (tab.lastAccessed && (nowTs - tab.lastAccessed) < idleCutoffMs) continue;
    if (isGemini) {
      // Never call chrome.tabs.discard on gemini.google.com tabs: discarding tears down live StreamGenerate
      // sockets (erasing uncommitted turns) and causes cold /u/N/app/...?pageId=none white-screen hydration stalls.
      // Memory on Gemini tabs is reclaimed safely in-place via purge_memory above.
      continue;
    }
    if (chrome.tabs.discard) {
      try {
        const disc = await chrome.tabs.discard(tab.id);
        if (disc) discardedCount++;
      } catch {}
    }
  }
  return { ok: true, reason, aggressive, discardedCount, closedDuplicates, purgedGeminiTabs };
}

async function fetchDueSchedulesFromLocalServers() {
  const endpoints = [
    'http://127.0.0.1:8788/api/autopilot/schedules/due',
    'http://127.0.0.1:8787/autopilot/schedules/due'
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, { method: 'GET', cache: 'no-store', credentials: 'omit' });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && data.ok && Array.isArray(data.dueRuns)) return data;
    } catch {}
  }
  return null;
}

function tabHasLiveKeepalivePort(tabId) {
  for (const p of activePorts) {
    if (p?.sender?.tab?.id === tabId) return true;
  }
  return false;
}

async function superviseScheduledWakeups() {
  if (scheduleSuperviseInFlight || !chrome.tabs?.query) return;
  scheduleSuperviseInFlight = true;
  try {
    await ensureSessionStateHydrated();
    const summary = await fetchDueSchedulesFromLocalServers();
    const remoteCleanseSeq = Number(summary?.browserCleanse?.seq || 0);
    if (remoteCleanseSeq > lastHandledCleanseSeq) {
      lastHandledCleanseSeq = remoteCleanseSeq;
      persistSessionState();
      await cleanseBrowserMemory({ aggressive: summary?.browserCleanse?.aggressive !== false, reason: 'remote_bridge' });
    }
    if (!summary || !Array.isArray(summary.dueRuns) || !summary.dueRuns.length) return;
    const pendingRuns = summary.dueRuns.filter(r => r && r.status === 'pending');
    if (!pendingRuns.length) return;

    const openTabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' }) || [];
    const nowTs = Date.now();

    for (const run of pendingRuns) {
      const targetConv = String(run.targetConversationId || '').trim();
      const targetUrl = String(run.conversationUrl || '').trim();
      const isEstablishedUrl = (u) => typeof u === 'string' && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem)\/[A-Za-z0-9_-]+/.test(u);
      const establishedTabs = openTabs.filter(t => isEstablishedUrl(t.url));
      let matchedTab = null;
      if (targetConv) {
        matchedTab = establishedTabs.find(t => typeof t.url === 'string' && (t.url.includes(`/app/${targetConv}`) || t.url.includes(`/gem/${targetConv}`)));
      } else if (establishedTabs.length > 0) {
        matchedTab = establishedTabs.find(t => t.active) || establishedTabs[0];
      }

      if (matchedTab?.id) {
        if (matchedTab.discarded) {
          const prevReload = discardedTabReloads.get(matchedTab.id) || 0;
          if (nowTs - prevReload >= 60000) {
            discardedTabReloads.set(matchedTab.id, nowTs);
            persistSessionState();
            try { await chrome.tabs.reload(matchedTab.id); } catch {}
          }
          continue;
        }
        const healed = await healBlankOrDeadGeminiTab(matchedTab.id);
        if (healed) continue;
        if (!tabHasLiveKeepalivePort(matchedTab.id)) {
          injectMainWorldAlwaysVisible(matchedTab.id);
          chrome.scripting?.executeScript?.({ target: { tabId: matchedTab.id }, files: ['content.js'] }).catch(() => {});
        } else {
          for (const port of [...activePorts]) {
            if (port?.sender?.tab?.id === matchedTab.id) {
              try { port.postMessage({ type: 'MCP_AUTOPILOT_TICK', scheduleWake: true, ts: nowTs }); } catch {}
            }
          }
        }
      } else if (run.autoOpenTab !== false && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem)\/[a-zA-Z0-9_-]+/.test(targetUrl) && chrome.tabs?.create) {
        const key = targetConv || targetUrl;
        const runKey = String(run.runId || key);
        const attempts = autoOpenAttemptsByRun.get(runKey) || 0;
        const lastOpen = autoOpenedScheduleTabs.get(key) || 0;
        if (attempts < MAX_AUTO_OPEN_ATTEMPTS_PER_RUN && nowTs - lastOpen >= 90000) {
          autoOpenedScheduleTabs.set(key, nowTs);
          autoOpenAttemptsByRun.set(runKey, attempts + 1);
          if (autoOpenAttemptsByRun.size > 256) autoOpenAttemptsByRun.delete(autoOpenAttemptsByRun.keys().next().value);
          persistSessionState();
          let openUrl = targetUrl;
          if (/^https:\/\/gemini\.google\.com\/(?:app|gem)\//.test(openUrl)) {
            const refTab = (openTabs.find(t => t.active && typeof t.url === 'string' && /\/u\/\d+\//.test(t.url))
              || openTabs.find(t => typeof t.url === 'string' && /\/u\/\d+\//.test(t.url)));
            const acct = refTab?.url?.match(/(\/u\/\d+)\//)?.[1] || '';
            if (acct) openUrl = openUrl.replace(/^https:\/\/gemini\.google\.com\//, `https://gemini.google.com${acct}/`);
          }
          try {
            const created = await chrome.tabs.create({ url: openUrl, active: false });
            if (created?.id) newlyOpenedScheduleTabIds.add(created.id);
          } catch {}
        }
      }
    }
  } catch {} finally {
    scheduleSuperviseInFlight = false;
  }
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name === SCHEDULE_ALARM_NAME) {
    void superviseScheduledWakeups();
  } else if (alarm?.name === MEMORY_GUARD_ALARM_NAME) {
    void cleanseBrowserMemory({ aggressive: false, reason: 'periodic_guard' });
  }
});

chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
  if (changeInfo?.status === 'complete' && newlyOpenedScheduleTabIds.has(tabId)) {
    newlyOpenedScheduleTabIds.delete(tabId);
    if (tab?.url?.startsWith('https://gemini.google.com/')) {
      injectMainWorldAlwaysVisible(tabId);
      chrome.scripting?.executeScript?.({ target: { tabId }, files: ['content.js'] }).catch(() => {});
    }
  }
});

ensureScheduleWakeAlarm();
