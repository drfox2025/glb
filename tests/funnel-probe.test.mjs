import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPrivateOrTailnetIpv4,
  probePublicFunnel,
  createFunnelHealState
} from '../src/infra/funnel-probe.mjs';

test('isPrivateOrTailnetIpv4 flags private, loopback, link-local, and Tailnet CGNAT IPs while allowing public IPs', () => {
  for (const priv of ['100.90.80.70', '100.64.0.1', '100.127.255.254', '127.0.0.1', '192.168.1.19', '10.0.0.1', '172.16.0.1', '169.254.1.1']) {
    assert.equal(isPrivateOrTailnetIpv4(priv), true, `Expected ${priv} to be flagged`);
  }
  for (const pub of ['203.0.113.10', '203.0.113.20', '100.63.0.1', '100.128.0.1', '8.8.8.8']) {
    assert.equal(isPrivateOrTailnetIpv4(pub), false, `Expected ${pub} to be allowed as public`);
  }
});

test('probePublicFunnel reports healthy, partial-timeout degraded, slow degraded, and unreachable states accurately', async () => {
  const resolver = async () => ['203.0.113.10', '203.0.113.20'];

  const healthy = await probePublicFunnel('my-node.tailnet-example.ts.net', {
    resolver,
    prober: async (ip) => ({ ip, ok: true, status: 200, rttMs: 900, error: null })
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.allOk, true);
  assert.equal(healthy.degraded, false);
  assert.equal(healthy.minRttMs, 900);
  assert.equal(healthy.maxRttMs, 900);

  const oneDown = await probePublicFunnel('my-node.tailnet-example.ts.net', {
    resolver,
    prober: async (ip) => ip === '203.0.113.10'
      ? { ip, ok: false, status: 0, rttMs: 4500, error: 'ETIMEDOUT' }
      : { ip, ok: true, status: 200, rttMs: 1100, error: null }
  });
  assert.equal(oneDown.ok, true);
  assert.equal(oneDown.allOk, false);
  assert.equal(oneDown.degraded, true);
  assert.equal(oneDown.minRttMs, 1100);

  const slow = await probePublicFunnel('my-node.tailnet-example.ts.net', {
    resolver,
    slowThresholdMs: 3500,
    prober: async (ip) => ({
      ip,
      ok: true,
      status: 200,
      rttMs: ip === '203.0.113.10' ? 5200 : 900,
      error: null
    })
  });
  assert.equal(slow.ok, true);
  assert.equal(slow.allOk, true);
  assert.equal(slow.degraded, true);
  assert.equal(slow.maxRttMs, 5200);

  const bothDown = await probePublicFunnel('my-node.tailnet-example.ts.net', {
    resolver,
    prober: async (ip) => ({ ip, ok: false, status: 0, rttMs: 4500, error: 'ETIMEDOUT' })
  });
  assert.equal(bothDown.ok, false);
  assert.equal(bothDown.allOk, false);
  assert.equal(bothDown.degraded, true);
  assert.equal(bothDown.minRttMs, null);
});

test('createFunnelHealState triggers on 2nd failure or Wi-Fi transition failure, resets on healthy probe, and enforces 10m cooldown', () => {
  const heal = createFunnelHealState({ failThreshold: 2, cooldownMs: 10 * 60 * 1000 });
  const bad = { ok: false, allOk: false, degraded: true };
  const good = { ok: true, allOk: true, degraded: false };

  const t0 = 1_000_000;
  assert.deepEqual(heal.record(bad, t0), { shouldHeal: false, consecutiveFailures: 1, reason: 'below_threshold' });
  const second = heal.record(bad, t0 + 30_000);
  assert.equal(second.shouldHeal, true);
  assert.equal(second.consecutiveFailures, 2);

  // Cooldown blocks immediate re-trigger
  const duringCooldown = heal.record(bad, t0 + 60_000);
  assert.equal(duringCooldown.shouldHeal, false);
  assert.equal(duringCooldown.reason, 'cooldown');

  // Healthy probe resets consecutive failure count
  const reset = heal.record(good, t0 + 90_000);
  assert.equal(reset.shouldHeal, false);
  assert.equal(reset.consecutiveFailures, 0);

  // After cooldown, Wi-Fi transition failure triggers immediately on 1st failure
  const wifiFail = heal.record(bad, t0 + 30_000 + 10 * 60 * 1000 + 1000, { wifiTransition: true });
  assert.equal(wifiFail.shouldHeal, true);
  assert.equal(wifiFail.reason, 'wifi_transition_failure');

  // Primary POP healthy (680ms) while secondary GeoDNS POP times out must NEVER trigger destructive tailscale down
  const partialGeoDns = { ok: true, allOk: false, degraded: true, minRttMs: 680, maxRttMs: 680 };
  for (let i = 0; i < 4; i++) {
    const d = heal.record(partialGeoDns, t0 + 25 * 60 * 1000 + i * 60_000);
    assert.equal(d.shouldHeal, false);
    assert.equal(d.reason, 'primary_ingress_healthy');
  }

  // ProtonVPN local self-hairpin ECONNRESET when tailscaled Self.Online=true must bypass destructive bounce
  const vpnHairpin = heal.record(bad, t0 + 40 * 60 * 1000, { vpnActive: true, selfOnline: true });
  assert.equal(vpnHairpin.shouldHeal, false);
  assert.equal(vpnHairpin.reason, 'vpn_hairpin_bypassed');

  // Slow primary 200 OK (4800ms) with per-call primarySlowThresholdMs=6500 must NEVER trigger destructive bounce
  const slowPrimary = { ok: true, allOk: false, degraded: true, minRttMs: 4800, maxRttMs: 4800 };
  for (let i = 0; i < 4; i++) {
    const d = heal.record(slowPrimary, t0 + 50 * 60 * 1000 + i * 30_000, { primarySlowThresholdMs: 6500 });
    assert.equal(d.shouldHeal, false);
    assert.equal(d.reason, 'primary_ingress_healthy');
  }
});
