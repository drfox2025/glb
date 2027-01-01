import { createHmac, timingSafeEqual } from 'node:crypto';

export function redactHttpUrlForLog(rawUrl) {
  return String(rawUrl || '/')
    .replace(/(\/mcp\/)[^/?#]+/gi, '$1[redacted]')
    .replace(/(\/media\/)[a-f0-9]{32,64}(?=\/)/gi, '$1[redacted]')
    .replace(/([?&](?:secret|token|key|sig|studioSig)=)[^&#]+/gi, '$1[redacted]');
}

const SCANNER_PROBE_RE = /^(?:\/\.env(?:\.[a-z0-9_-]+)?|\/\.git(?:\/|$)|\/\.svn(?:\/|$)|\/\.vscode(?:\/|$)|\/\.ds_store$|\/(?:wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php)|\/(?:phpinfo|info)\.php$|\/_profiler(?:\/|$)|\/actuator(?:\/|$)|\/server-status$|\/config\.json$|\/cgi-bin(?:\/|$)|\/\(x\([^)]*\)\)\/|\/media\/\.(?:env|git))/i;

export function isScannerProbePath(rawUrl, method = 'GET') {
  const cleanPath = String(rawUrl || '/').split('?')[0].trim();
  if (!cleanPath || cleanPath === '/') {
    return String(method || 'GET').toUpperCase() === 'POST';
  }
  return SCANNER_PROBE_RE.test(cleanPath);
}

export function createAuthRateLimiter({ maxFailures = 24, windowMs = 60000, banMs = 900000, maxEntries = 2048, now = Date.now } = {}) {
  const buckets = new Map();

  function prune(ts) {
    if (buckets.size <= 256) return;
    for (const [ip, rec] of buckets.entries()) {
      const expiredWindow = ts - rec.windowStart >= windowMs;
      const expiredBan = !rec.bannedUntil || ts >= rec.bannedUntil;
      if (expiredWindow && expiredBan) buckets.delete(ip);
    }
    while (buckets.size > maxEntries) {
      buckets.delete(buckets.keys().next().value);
    }
  }

  function normalizeIp(ip) {
    return String(ip || 'unknown').trim().toLowerCase().slice(0, 96) || 'unknown';
  }

  function isBlocked(ip) {
    const ts = now();
    const key = normalizeIp(ip);
    const rec = buckets.get(key);
    if (!rec) return false;
    if (rec.bannedUntil && ts < rec.bannedUntil) return true;
    if (ts - rec.windowStart >= windowMs) {
      buckets.delete(key);
      return false;
    }
    return rec.count >= maxFailures;
  }

  function retryAfterSec(ip) {
    const ts = now();
    const rec = buckets.get(normalizeIp(ip));
    if (!rec) return Math.ceil(windowMs / 1000);
    if (rec.bannedUntil && ts < rec.bannedUntil) return Math.max(1, Math.ceil((rec.bannedUntil - ts) / 1000));
    return Math.max(1, Math.ceil((rec.windowStart + windowMs - ts) / 1000));
  }

  function recordFailure(ip, weight = 1) {
    const ts = now();
    prune(ts);
    const key = normalizeIp(ip);
    const step = Math.max(1, Number(weight) || 1);
    const rec = buckets.get(key);
    if (!rec || (ts - rec.windowStart >= windowMs && (!rec.bannedUntil || ts >= rec.bannedUntil))) {
      const next = { count: step, windowStart: ts, bannedUntil: step >= maxFailures ? ts + banMs : 0 };
      buckets.set(key, next);
      return next.count;
    }
    rec.count += step;
    if (rec.count >= maxFailures && (!rec.bannedUntil || ts >= rec.bannedUntil)) {
      rec.bannedUntil = ts + banMs;
    }
    return rec.count;
  }

  function recordSuccess(ip) {
    buckets.delete(normalizeIp(ip));
  }

  return { isBlocked, retryAfterSec, recordFailure, recordSuccess };
}

function hmacHex32(secret, payload) {
  return createHmac('sha256', String(secret || '').toLowerCase())
    .update(payload)
    .digest('hex')
    .slice(0, 32);
}

function safeEqHex32(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ca = a.trim().toLowerCase();
  const cb = b.trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(ca) || !/^[a-f0-9]{32}$/.test(cb)) return false;
  return timingSafeEqual(Buffer.from(ca), Buffer.from(cb));
}

export function studioAnnotateSig(secret, wsName = 'mcp') {
  return hmacHex32(secret, `studio-annotate:${String(wsName || 'mcp').trim()}`);
}

export function verifyStudioAnnotateSig(secret, wsName, candidateSig) {
  if (!secret || !candidateSig) return false;
  return safeEqHex32(studioAnnotateSig(secret, wsName), candidateSig);
}

export function studioGallerySig(secret, wsName = 'mcp') {
  return hmacHex32(secret, `mobile-gallery:${String(wsName || 'mcp').trim()}`);
}

export function verifyStudioGallerySig(secret, wsName, candidateSig) {
  if (!secret || !candidateSig) return false;
  return safeEqHex32(studioGallerySig(secret, wsName), candidateSig);
}

export function isSameHostHttpsOrigin(rawOrigin, rawHostHeader) {
  if (!rawOrigin || !rawHostHeader) return false;
  try {
    const u = new URL(rawOrigin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return u.host.toLowerCase() === String(rawHostHeader).trim().toLowerCase();
  } catch {
    return false;
  }
}

export function applyHardenedSecurityHeaders(res, { allowSameOriginFrame = false } = {}) {
  if (!res.getHeader('X-Content-Type-Options')) res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!res.getHeader('Referrer-Policy')) res.setHeader('Referrer-Policy', 'no-referrer');
  if (!res.getHeader('Permissions-Policy')) res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!res.getHeader('X-Frame-Options')) res.setHeader('X-Frame-Options', allowSameOriginFrame ? 'SAMEORIGIN' : 'DENY');
}

const INLINE_EVAL_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '-command', '-encodedcommand']);

export function assertHostExecPolicy(executable, argv = []) {
  if (process.env.BRIDGE_STRICT_HOST_EXEC !== '1') return;
  const base = String(executable || '').replace(/^.*[\\/]/, '').toLowerCase();
  for (const arg of argv) {
    const low = String(arg || '').trim().toLowerCase();
    if (INLINE_EVAL_FLAGS.has(low)) {
      throw Error(`Strict Host Execution Policy (BRIDGE_STRICT_HOST_EXEC=1) blocked inline code flag "${arg}" on ${base}. Run dynamic scripts inside the isolated Docker container instead.`);
    }
  }
}
