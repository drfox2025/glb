/**
 * funnel-probe.mjs — Real public-ingress Tailscale Funnel DNS resolution,
 * direct-IP TLS SNI probing, and cooldown-bounded self-heal state tracking.
 */

import https from 'node:https';

const DNS_CACHE_TTL_MS = 5 * 60 * 1000;
const dnsCache = new Map();

export function isPrivateOrTailnetIpv4(ip) {
  if (typeof ip !== 'string') return true;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (octets.some((o) => o < 0 || o > 255)) return true;
  const [a, b] = octets;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // Tailnet CGNAT 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function clearDnsCache() {
  dnsCache.clear();
}

export async function resolvePublicIpv4ViaDoH(hostname, { timeoutMs = 3000, fetcher = fetch, bypassCache = false } = {}) {
  const cleanHost = String(hostname || '').trim().replace(/\.$/, '').toLowerCase();
  if (!cleanHost) return [];

  const cached = dnsCache.get(cleanHost);
  if (!bypassCache && cached && Date.now() - cached.at < DNS_CACHE_TTL_MS) {
    return cached.ips;
  }

  const endpoints = [
    `https://dns.google/resolve?name=${encodeURIComponent(cleanHost)}&type=A`,
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(cleanHost)}&type=A`
  ];

  for (const url of endpoints) {
    try {
      const res = await fetcher(url, {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res?.ok) continue;
      const data = await res.json();
      const answers = Array.isArray(data?.Answer) ? data.Answer : [];
      const ips = [...new Set(
        answers
          .filter((a) => a?.type === 1 && typeof a?.data === 'string' && !isPrivateOrTailnetIpv4(a.data))
          .map((a) => a.data.trim())
      )];
      if (ips.length > 0) {
        dnsCache.set(cleanHost, { at: Date.now(), ips });
        return ips;
      }
    } catch {
      // Fall back to next DoH provider
    }
  }
  return cached?.ips ?? [];
}

export function probePublicIpTls(ip, hostname, { path = '/', timeoutMs = 4500 } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      resolve(out);
    };

    const req = https.request(
      {
        host: ip,
        port: 443,
        path,
        method: 'GET',
        servername: hostname,
        headers: {
          Host: hostname,
          Connection: 'close',
          'User-Agent': 'ComputerMCP-FunnelProbe/1.0'
        },
        timeout: timeoutMs
      },
      (res) => {
        res.resume();
        res.once('end', () => {
          const rttMs = Date.now() - startedAt;
          const status = res.statusCode ?? 0;
          finish({
            ip,
            ok: status >= 200 && status < 400,
            status,
            rttMs,
            error: status >= 200 && status < 400 ? null : `HTTP_${status}`
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('ETIMEDOUT'));
    });

    req.on('error', (err) => {
      finish({
        ip,
        ok: false,
        status: 0,
        rttMs: Date.now() - startedAt,
        error: String(err?.code || err?.message || 'REQUEST_ERROR')
      });
    });

    req.end();
  });
}

export async function probePublicFunnel(
  hostname,
  { timeoutMs = 4500, slowThresholdMs = 3500, resolver = resolvePublicIpv4ViaDoH, prober = probePublicIpTls } = {}
) {
  const checkedAt = new Date().toISOString();
  const cleanHost = String(hostname || '').trim().replace(/\.$/, '').toLowerCase();
  if (!cleanHost) {
    return { ok: false, allOk: false, degraded: true, publicIps: [], results: [], minRttMs: null, maxRttMs: null, checkedAt };
  }

  const publicIps = (await resolver(cleanHost, { timeoutMs: Math.min(timeoutMs, 3000) })).slice(0, 4);
  if (!publicIps.length) {
    return { ok: false, allOk: false, degraded: true, publicIps: [], results: [], minRttMs: null, maxRttMs: null, checkedAt };
  }

  const results = await Promise.all(publicIps.map((ip) => prober(ip, cleanHost, { path: '/', timeoutMs })));
  const okResults = results.filter((r) => r?.ok);
  const ok = okResults.length > 0;
  const allOk = results.length > 0 && okResults.length === results.length;
  const rtts = okResults.map((r) => r.rttMs).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const minRttMs = rtts.length ? Math.min(...rtts) : null;
  const maxRttMs = rtts.length ? Math.max(...rtts) : null;
  const degraded = !allOk || (maxRttMs !== null && maxRttMs > slowThresholdMs);

  return { ok, allOk, degraded, publicIps, results, minRttMs, maxRttMs, checkedAt };
}

export function createFunnelHealState({
  failThreshold = 2,
  cooldownMs = 10 * 60 * 1000,
  healOnDegraded = false,
  primarySlowThresholdMs = 3500
} = {}) {
  let consecutiveFailures = 0;
  let lastHealAt = -Infinity;

  return {
    record(probeResult, nowMs = Date.now(), { wifiTransition = false, vpnActive = false, selfOnline = false, primarySlowThresholdMs: callPrimarySlowThresholdMs } = {}) {
      const fullHealthy = Boolean(probeResult?.ok && !probeResult?.degraded);
      if (fullHealthy) {
        consecutiveFailures = 0;
        return { shouldHeal: false, consecutiveFailures: 0, reason: 'healthy' };
      }

      // Multi-POP GeoDNS/anycast guard: if at least one public Funnel ingress POP responds fast,
      // Funnel is serving public traffic; tearing down Tailscale would sever live conversations.
      const effPrimarySlowMs = Number.isFinite(callPrimarySlowThresholdMs) ? callPrimarySlowThresholdMs : primarySlowThresholdMs;
      const primaryFastEnough = Boolean(
        !healOnDegraded &&
        probeResult?.ok &&
        (probeResult.minRttMs === null || probeResult.minRttMs <= effPrimarySlowMs)
      );
      if (primaryFastEnough) {
        consecutiveFailures = 0;
        return { shouldHeal: false, consecutiveFailures: 0, reason: 'primary_ingress_healthy' };
      }

      // ProtonVPN / full-tunnel WFP guard: local self-hairpinning to public Funnel IPs often gets ECONNRESET
      // while tailscaled control plane (Self.Online) and external Google Cloud ingress remain healthy.
      if (vpnActive && selfOnline && !probeResult?.ok) {
        return { shouldHeal: false, consecutiveFailures, reason: 'vpn_hairpin_bypassed' };
      }

      consecutiveFailures += 1;
      const elapsedSinceHeal = nowMs - lastHealAt;
      if (elapsedSinceHeal < cooldownMs) {
        return { shouldHeal: false, consecutiveFailures, reason: 'cooldown' };
      }

      const totallyUnreachable = !probeResult?.ok;
      if (wifiTransition && totallyUnreachable) {
        lastHealAt = nowMs;
        return { shouldHeal: true, consecutiveFailures, reason: 'wifi_transition_failure' };
      }

      if (consecutiveFailures >= failThreshold) {
        lastHealAt = nowMs;
        return {
          shouldHeal: true,
          consecutiveFailures,
          reason: probeResult?.ok ? 'consecutive_degraded' : 'consecutive_unreachable'
        };
      }

      return { shouldHeal: false, consecutiveFailures, reason: 'below_threshold' };
    },
    getState() {
      return { consecutiveFailures, lastHealAt };
    }
  };
}
