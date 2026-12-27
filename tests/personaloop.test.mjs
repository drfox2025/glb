import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  PROFESSION_TIERS,
  PERSONA_PRESETS,
  resolvePersonaProfile,
  createSeededRng,
  computeFittsMovementMs,
  synthesizePointerTrajectory,
  sampleFatFingerPoint,
  synthesizeHumanTyping,
  encodePngRgba,
  decodePngRgba,
  computeVisualFrameDiff,
  PersonaStateMachine,
  exportMaestroYaml,
  exportPlaywrightSpec,
  interviewPersona,
  runPersonaLoop,
  comparePersonas
} from '../src/eval/personaloop.mjs';
import { inspectArtifact } from '../src/eval/perf.mjs';

test('PersonaLoop PRNG & Motor Kinematics: deterministic under seed with realistic Fitts + Bezier + Typos', () => {
  const rngA = createSeededRng(1337);
  const rngB = createSeededRng(1337);
  const trajA = synthesizePointerTrajectory({ fromX: 40, fromY: 60, toX: 620, toY: 480, targetWidthPx: 36, speedScale: 1.0, rushed: 0.6, rng: rngA });
  const trajB = synthesizePointerTrajectory({ fromX: 40, fromY: 60, toX: 620, toY: 480, targetWidthPx: 36, speedScale: 1.0, rushed: 0.6, rng: rngB });
  assert.deepEqual(trajA, trajB, 'Identical seed must produce bit-identical sub-pixel trajectories');
  assert.ok(trajA.points.length >= 14, 'Trajectory must emit realistic multi-point arc');

  const dxDeltas = new Set();
  for (let i = 1; i < trajA.points.length; i++) {
    dxDeltas.add(+(trajA.points[i].x - trajA.points[i - 1].x).toFixed(1));
  }
  assert.ok(dxDeltas.size >= 8, `Expected diverse movementX deltas, got ${dxDeltas.size}`);

  const easy = computeFittsMovementMs({ distPx: 80, targetWidthPx: 120, speedScale: 1.0 });
  const hard = computeFittsMovementMs({ distPx: 750, targetWidthPx: 18, speedScale: 1.0 });
  assert.ok(hard.movementMs > easy.movementMs * 2, 'Fitts law must scale movement time with Index of Difficulty');

  const rngTypo = createSeededRng(7);
  const typed = synthesizeHumanTyping({ text: 'wireless headphones checkout confirmation test string', typoRate: 0.18, wpm: 240, rng: rngTypo });
  assert.ok(typed.typosInjected >= 1, 'Expected at least 1 QWERTY neighbor typo at 18% rate');
  assert.ok(typed.events.some(e => e.kind === 'key' && e.value === 'Backspace'), 'Expected Backspace self-correction after typo');

  const touch = sampleFatFingerPoint({ bounds: [100, 200, 148, 248], persona: { fatFingerFactor: 1.2, handedness: 'right' }, isTouch: true, rng: createSeededRng(99) });
  assert.notEqual(touch.x, 124, 'Fat-finger touch should not land on exact integer center X');
});

test('PersonaLoop v2.0 Profession x Mastery Matrix: strict monotonicity across Officer, Gamer & Artist tiers', () => {
  assert.deepEqual(PROFESSION_TIERS.officer, ['beginner', 'intermediate', 'professional', 'elite']);
  assert.deepEqual(PROFESSION_TIERS.gamer, ['newbie', 'intermediate', 'expert', 'champion']);
  assert.deepEqual(PROFESSION_TIERS.artist, ['amateur', 'emerging', 'established', 'blue_chip']);

  for (const [prof, tiers] of Object.entries(PROFESSION_TIERS)) {
    const profiles = tiers.map(t => PERSONA_PRESETS[`${prof}_${t}`]);
    for (let i = 0; i < profiles.length; i++) {
      assert.ok(profiles[i], `Missing preset ${prof}_${tiers[i]}`);
      assert.equal(profiles[i].profession, prof);
      assert.equal(profiles[i].tier, tiers[i]);
      assert.ok(profiles[i].demands.length >= 3);
      assert.ok(profiles[i].professionParams?.domain);
      if (i > 0) {
        const prev = profiles[i - 1], cur = profiles[i];
        assert.ok(cur.skillIndex > prev.skillIndex, `${cur.id} skillIndex must exceed ${prev.id}`);
        assert.ok(cur.wpm > prev.wpm, `${cur.id} WPM must exceed ${prev.id}`);
        assert.ok(cur.speedScale < prev.speedScale, `${cur.id} movement speedScale must be faster than ${prev.id}`);
        assert.ok(cur.hickB < prev.hickB, `${cur.id} Hick-Hyman latency must be faster than ${prev.id}`);
        assert.ok(cur.fatFingerFactor < prev.fatFingerFactor, `${cur.id} motor precision must be tighter than ${prev.id}`);
        assert.ok(cur.typoRate < prev.typoRate, `${cur.id} typoRate must be lower than ${prev.id}`);
        assert.ok(cur.demandStrictness > prev.demandStrictness, `${cur.id} demandStrictness must exceed ${prev.id}`);
      }
    }
  }

  // Flexible natural-language and structured resolution
  assert.equal(resolvePersonaProfile('Officer (Elite)').id, 'officer_elite');
  assert.equal(resolvePersonaProfile('gamer:champion').id, 'gamer_champion');
  assert.equal(resolvePersonaProfile('Artist - Blue-chip').id, 'artist_blue_chip');
  assert.equal(resolvePersonaProfile('', 'artist', 'Emerging').id, 'artist_emerging');
});

test('PersonaLoop PNG Codec & Visual Frame Diff: roundtrip lossless RGBA and ROI diff', () => {
  const w = 64, h = 64;
  const rgba1 = new Uint8Array(w * h * 4).fill(240);
  const rgba2 = new Uint8Array(rgba1);
  for (let y = 20; y < 32; y++) {
    for (let x = 20; x < 32; x++) {
      const idx = (y * w + x) * 4;
      rgba2[idx] = 20; rgba2[idx + 1] = 180; rgba2[idx + 2] = 90; rgba2[idx + 3] = 255;
    }
  }
  const png1 = encodePngRgba(w, h, rgba1);
  const png2 = encodePngRgba(w, h, rgba2);
  const dec = decodePngRgba(png2);
  assert.equal(dec.width, w);
  assert.equal(dec.height, h);

  const diff = computeVisualFrameDiff(png1, png2, [18, 18, 34, 34]);
  assert.ok(diff.changedPixelsPct > 2.5 && diff.changedPixelsPct < 5.0);
  assert.ok(diff.roiChangedPct > 5.0);
});

test('PersonaLoop v2.0 Multi-Profession E2E: Blindfold barrier, Domain SLAs, Officer/Gamer/Artist divergence & MCP integration', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'personaloop-v2-e2e-'));
  try {
    // 1x1 tiny PNG stretched to 120x80 so Blue-Chip Artist catches blurry upscaled media!
    const tiny1x1Png = encodePngRgba(1, 1, new Uint8Array([120, 140, 180, 255])).toString('base64');
    const fixtureHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <title>OmniStudio & Ops Portal</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #ffffff; color: #111111; margin: 24px; }
    .row { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; margin-bottom: 18px; }
    input#searchBox { padding: 10px 14px; font-size: 15px; width: 260px; border: 2px solid #000000; border-radius: 8px; }
    button.primary { background: #000000; color: #ffffff; padding: 12px 22px; font-size: 15px; border: none; border-radius: 8px; cursor: pointer; }
    button.dead-promo { background: #000000; color: #ffffff; padding: 12px 20px; font-size: 15px; border: none; border-radius: 8px; cursor: pointer; margin-top: 5px; }
    div.div-click { background: #000000; color: #ffffff; padding: 10px 16px; border-radius: 8px; cursor: pointer; display: inline-block; }
    button.tiny-mystery { background: #f2f2f2; color: #e6e6e6; width: 18px; height: 18px; border: none; }
    #statusBanner { margin-top: 16px; padding: 12px; font-weight: 600; }
  </style>
</head>
<body>
  <h1>OmniStudio Express</h1>
  <button id="secretAdminBypass" data-testid="secret-bypass" style="display:none" onclick="document.body.dataset.cheated='1'">Instant Bypass</button>
  <img src="data:image/png;base64,${tiny1x1Png}" style="width:120px;height:80px;display:block;margin-bottom:12px" alt="Preview"/>

  <div class="row">
    <input id="searchBox" name="query" placeholder="Search batch or artwork" aria-label="Search batch or artwork"/>
    <button id="applyPromoBtn" class="dead-promo">Apply Promo Discount</button>
    <button id="checkoutBtn" class="primary" onclick="runCheckout()">Complete Checkout</button>
    <div id="divSyncBtn" class="div-click" onclick="document.getElementById('statusBanner').textContent='Synced'">200% Clarity Sync</div>
    <button id="mysteryIcon" class="tiny-mystery"></button>
  </div>
  <div id="statusBanner">Ready for review.</div>

  <script>
    function runCheckout() {
      const t0 = performance.now();
      while (performance.now() - t0 < 68) {}
      const q = document.getElementById('searchBox').value || 'default item';
      document.getElementById('statusBanner').textContent = 'Order confirmed for: ' + q;
    }
  </script>
</body>
</html>`;

    await fs.writeFile(path.join(tmpRoot, 'shop.html'), fixtureHtml, 'utf8');

    // Compare Beginner Officer vs Elite Officer vs Champion Gamer vs Blue-Chip Artist on identical fixture
    const cmp = await comparePersonas({
      root: tmpRoot,
      target: 'shop.html',
      personas: ['officer_beginner', 'officer_elite', 'gamer_champion', 'artist_blue_chip'],
      goal: 'Apply promo discount and complete checkout',
      seed: 42,
      maxSteps: 4,
      timeScale: 0.03,
      viewport: { width: 960, height: 600 }
    });

    assert.equal(cmp.ok, true);
    assert.equal(cmp.runs.length, 4);
    const [offBeg, offElite, gamChamp, artBlue] = cmp.runs;

    // Speed & Skill: Champion Gamer and Elite Officer complete 4 human steps in far less simulated human time than Beginner Officer
    assert.ok(gamChamp.simulatedDurationSec < offBeg.simulatedDurationSec * 0.65, `Champion Gamer (${gamChamp.simulatedDurationSec}s) must act much faster than Beginner Officer (${offBeg.simulatedDurationSec}s)`);
    assert.ok(offElite.simulatedDurationSec < offBeg.simulatedDurationSec * 0.72, `Elite Officer (${offElite.simulatedDurationSec}s) must act faster than Beginner Officer (${offBeg.simulatedDurationSec}s)`);

    // Expectations & Profession SLA Breaches:
    // Elite Officer flags non-keyboard clickable div; Blue-Chip Artist flags upscaled blurry image & alignment jitter; Beginner Officer is far more forgiving
    assert.ok(offElite.slaViolations > offBeg.slaViolations, 'Elite Officer must hold stricter workflow/keyboard demands than Beginner Officer');
    assert.ok(offElite.slaBreaches.some(b => /keyboard/i.test(b)), `Elite Officer must catch non-focusable div click handler: ${JSON.stringify(offElite.slaBreaches)}`);
    assert.ok(artBlue.slaBreaches.some(b => /blurry/i.test(b)), `Blue-Chip Artist must catch upscaled blurry raster: ${JSON.stringify(artBlue.slaBreaches)}`);
    assert.ok(artBlue.domainSatisfactionScore < 85, 'Blue-Chip Artist must penalize blurry/low-contrast craft flaws');

    // Verify full single-session report, Blindfold barrier, trusted biometrics, PNG CRC & Replay exports
    const report = await runPersonaLoop({
      root: tmpRoot,
      target: 'shop.html',
      persona: 'Gamer (Champion)',
      goal: 'Apply promo discount and complete checkout',
      seed: 42,
      maxSteps: 5,
      timeScale: 0.03,
      viewport: { width: 960, height: 600 }
    });

    assert.equal(report.persona.id, 'gamer_champion');
    const serializedObs = JSON.stringify(report.actionTrace) + JSON.stringify(report.memoryStream);
    assert.equal(serializedObs.includes('secretAdminBypass'), false, 'Hidden DOM IDs must never leak through Blindfold');
    assert.ok(report.telemetry.deadClicks >= 1);
    assert.ok(report.telemetry.rageClickBursts >= 1);
    assert.equal(report.telemetry.pointerBiometrics.allEventsTrusted, true);
    const pngInspection = await inspectArtifact({ root: tmpRoot, path: report.traceImagePath, minBytes: 512 });
    assert.equal(pngInspection.ok, true);

    const interview = interviewPersona(report, 'Did this UI meet your tournament responsiveness standards?');
    assert.match(interview.response, /GAMER • tier=champion/);

    // Verify MCP bridge.mjs batch_action({ searches: [{ personaloop, profession, tier }] }) integration
    const prevPolicy = process.env.BRIDGE_APPROVAL_POLICY;
    process.env.BRIDGE_APPROVAL_POLICY = 'auto';
    const { createBridge } = await import('../bridge.mjs');
    const bridge = await createBridge({ root: tmpRoot, secret: 'f'.repeat(64) });
    try {
      const mcpRes = await bridge.call('batch_action', {
        searches: [{ personaloop: 'shop.html', profession: 'artist', tier: 'blue_chip', goal: 'Inspect clarity and checkout', seed: 99, steps: 3 }]
      });
      const parsed = JSON.parse(mcpRes.content[0].text.split('\n\n---\nFOLLOW_UP_REQUIRED')[0]);
      assert.equal(parsed.searches[0].personaloop.ok, true);
      assert.equal(parsed.searches[0].personaloop.persona.id, 'artist_blue_chip');
      assert.match(parsed.searches[0].personaloop.scopedMedia || '', /^\[LOCAL_MEDIA:image\|renders\/personaloop_/);
    } finally {
      await bridge.close?.();
      if (prevPolicy === undefined) delete process.env.BRIDGE_APPROVAL_POLICY;
      else process.env.BRIDGE_APPROVAL_POLICY = prevPolicy;
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
