import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  PERSONA_PRESETS,
  PersonaStateMachine,
  resolvePersonaProfile
} from '../src/eval/personaloop-profiles.mjs';
import {
  decodePngRgba,
  encodePngRgba,
  normalizeHudAscii,
  renderTrajectoryOverlayPng
} from '../src/eval/personaloop-imaging.mjs';
import {
  auditStaticSvgAndHtmlOverlaps,
  renderPersonaLoopHtmlReport
} from '../src/eval/personaloop-report.mjs';
import { comparePersonas, runPersonaLoop } from '../src/eval/personaloop.mjs';
import { dispatchMcpToolCall } from '../src/eval/personaloop-mcp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename), '..');

test('1. Epistemic Persona Profiles: all 18 personas define knowledge limitations, skills & jargon-hesitation behavior', () => {
  const ids = Object.keys(PERSONA_PRESETS);
  assert.equal(ids.length, 18);

  for (const id of ids) {
    const p = resolvePersonaProfile(id);
    assert.ok(p.knowledgeProfile, `${id} missing knowledgeProfile`);
    assert.ok(Array.isArray(p.knowledgeProfile.knownVocabulary) && p.knowledgeProfile.knownVocabulary.length >= 3, `${id} missing knownVocabulary`);
    assert.ok(Array.isArray(p.knowledgeProfile.knowledgeLimitations), `${id} missing knowledgeLimitations`);
    assert.ok(typeof p.knowledgeProfile.mentalModel === 'string' && p.knowledgeProfile.mentalModel.length > 10, `${id} missing mentalModel`);
    assert.ok(p.skillCapabilities, `${id} missing skillCapabilities`);
    assert.ok(Array.isArray(p.skillCapabilities.availableTools) && p.skillCapabilities.availableTools.length >= 3, `${id} missing availableTools`);
  }

  const jargonObservation = {
    stateFingerprint: 'fp-jargon-1',
    screenTitle: 'Studio Color & Topology',
    visibleWordCount: 18,
    elements: [
      {
        visualId: 'v1',
        kind: 'button',
        visibleLabel: 'ACEScg OCIO Kubelka-Munk Bake',
        hasTooltipCue: true,
        saliency: 0.92,
        contrastRatio: 8.5,
        size: [220, 40],
        center: [210, 140],
        bbox: [100, 120, 220, 40]
      }
    ]
  };

  const amateurFsm = new PersonaStateMachine({ persona: 'artist_amateur', goal: 'Export painting', seed: 7 });
  const amateurDec = amateurFsm.decideNextAction(jargonObservation, { action: 'click', label: 'ACEScg' });
  assert.ok((amateurDec.jargonStallMs || 0) >= 400, `Expected artist_amateur jargonStallMs >= 400, got ${amateurDec.jargonStallMs}`);
  assert.equal(amateurFsm.jargonStalls, 1);

  const eliteFsm = new PersonaStateMachine({ persona: 'artist_blue_chip', goal: 'Export painting', seed: 7 });
  const eliteDec = eliteFsm.decideNextAction(jargonObservation, { action: 'click', label: 'ACEScg' });
  assert.equal(eliteDec.jargonStallMs || 0, 0, 'artist_blue_chip must not stall on color-science terminology');
  assert.equal(eliteFsm.jargonStalls, 0);
});

test('2. Full Web/Canvas Actuation Toolset (select, drag_slider, drag_canvas, hover, keyboard_shortcut, upload_file, guided actions & Run 1 vs Run 2 learnability)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pl-v4-tools-'));
  const appPath = path.join(tmpDir, 'studio_bench.html');

  await fs.writeFile(
    appPath,
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Creative & Tactical Toolbench</title>
<style>
  body { font-family: "Segoe UI", system-ui, sans-serif; background: #F8FAFC; color: #0F172A; margin: 0; padding: 28px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; margin-bottom: 18px; }
  button, select, input[type="text"] {
    min-height: 38px; padding: 8px 16px; font-size: 14px; border-radius: 8px;
    border: 1.5px solid #0F172A; background: #FFFFFF; color: #0F172A;
  }
  button.primary { background: #0F172A; color: #FFFFFF; font-weight: 600; cursor: pointer; }
  #paint-canvas { border: 2px solid #1E293B; background: #FFFFFF; border-radius: 8px; display: block; }
  #status-log { margin-top: 14px; font-family: Consolas, monospace; font-size: 13px; color: #0F172A; }
</style>
</head>
<body>
  <h1>Studio Multi-Tool Harness</h1>
  <div class="toolbar">
    <button id="jargon-pill" title="Color space preset" onmouseenter="window.__hovered=true">ACEScg OCIO LUT</button>
    <label>Format
      <select id="fmt-select" aria-label="Format" onchange="window.__selected=this.value; updateLog()">
        <option value="png">PNG Raster</option>
        <option value="svg">SVG Vector</option>
      </select>
    </label>
    <label>Opacity
      <input id="opacity-slider" aria-label="Opacity" type="range" min="0" max="100" value="20" oninput="window.__sliderVal=Number(this.value); updateLog()">
    </label>
    <label>Asset
      <input id="asset-file" aria-label="Asset" type="file" onchange="window.__uploaded=(this.files&&this.files[0]?this.files[0].name:'none'); updateLog()">
    </label>
    <input id="title-input" aria-label="Artwork title" type="text" placeholder="Artwork title" oninput="window.__typed=this.value; updateLog()">
    <button id="commit-btn" class="primary" onclick="window.__committed=(window.__committed||0)+1; updateLog()">Export Master</button>
  </div>
  <canvas id="paint-canvas" width="460" height="200" aria-label="Drawing Canvas"></canvas>
  <div id="status-log">Ready</div>
  <script>
    window.__strokes = 0;
    window.__shortcutSave = 0;
    const cv = document.getElementById('paint-canvas');
    const ctx = cv.getContext('2d');
    let drawing = false;
    cv.addEventListener('pointerdown', (e) => { drawing = true; ctx.beginPath(); ctx.moveTo(e.offsetX, e.offsetY); });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      ctx.lineTo(e.offsetX, e.offsetY);
      ctx.stroke();
      window.__strokes++;
    });
    window.addEventListener('pointerup', () => { if (drawing) { drawing = false; updateLog(); } });
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        window.__shortcutSave++;
        updateLog();
      }
    });
    function updateLog() {
      document.getElementById('status-log').textContent = JSON.stringify({
        hovered: Boolean(window.__hovered),
        selected: window.__selected || 'png',
        slider: window.__sliderVal ?? 20,
        uploaded: window.__uploaded || '',
        typed: window.__typed || '',
        strokes: window.__strokes,
        shortcutSave: window.__shortcutSave,
        committed: window.__committed || 0
      });
    }
  </script>
</body>
</html>`,
    'utf8'
  );

  try {
    const rep = await runPersonaLoop({
      root: tmpDir,
      target: 'studio_bench.html',
      persona: 'artist_established',
      goal: 'Configure vector export, scrub opacity, draw stroke, upload reference, and save',
      maxSteps: 8,
      runLearnabilityPass: true,
      exportHtmlReport: true,
      timeScale: 0.02,
      actions: [
        { action: 'hover', label: 'ACEScg OCIO LUT' },
        { action: 'select', kind: 'select', value: 'SVG Vector' },
        { action: 'drag_slider', kind: 'slider', value: 0.8 },
        { action: 'drag_canvas', kind: 'canvas', dragVector: { dx: 120, dy: 45 } },
        { action: 'upload_file', kind: 'file_input', fileName: 'sample_ref.txt' },
        { action: 'type', kind: 'input', text: 'Vector Master' },
        { action: 'keyboard_shortcut', key: 'Control+s' },
        { action: 'click', label: 'Export Master' }
      ]
    });

    assert.equal(rep.ok, true);
    assert.ok((rep.telemetry.toolActionsUsed.select || 0) >= 1, 'select action must be recorded');
    assert.ok((rep.telemetry.toolActionsUsed.drag_slider || 0) >= 1, 'drag_slider action must be recorded');
    assert.ok((rep.telemetry.toolActionsUsed.drag_canvas || 0) >= 1, 'drag_canvas action must be recorded');
    assert.ok((rep.telemetry.toolActionsUsed.upload_file || 0) >= 1, 'upload_file action must be recorded');
    assert.ok((rep.telemetry.toolActionsUsed.keyboard_shortcut || 0) >= 1, 'keyboard_shortcut action must be recorded');
    assert.ok(rep.learnability && rep.learnability.tRun1Sec > 0 && rep.learnability.tRun2Sec > 0, 'Learnability Run 1 vs Run 2 telemetry must be populated');
    assert.ok(rep.exports?.reportHtmlPath, 'exportHtmlReport must emit reportHtmlPath');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('3. Native Windows Desktop (win32:) surface adapter executes clean dry-run perception & actuation loop', async () => {
  const prevDry = process.env.PERSONALOOP_WIN32_DRY;
  process.env.PERSONALOOP_WIN32_DRY = '1';
  try {
    const rep = await runPersonaLoop({
      root: __dirname,
      target: 'win32:SCE Desktop Curriculum Studio',
      persona: 'officer_beginner',
      goal: 'Inspect syllabus module and save draft',
      maxSteps: 3,
      timeScale: 0.02
    });
    assert.equal(rep.ok, true);
    assert.equal(rep.surface, 'win32');
    assert.equal(rep.persona.id, 'officer_beginner');
    assert.ok(rep.actionTrace.length >= 2);
    assert.ok(rep.telemetry.susScore > 0);
  } finally {
    if (prevDry === undefined) delete process.env.PERSONALOOP_WIN32_DRY;
    else process.env.PERSONALOOP_WIN32_DRY = prevDry;
  }
});

test('4. Imaging v4.0: non-occluding top studio header, radial badge de-collider & full ASCII/Vietnamese HUD glyph folding', () => {
  const folded = normalizeHudAscii('Độ trễ #1 (98%) [OK] → Pass!');
  assert.equal(folded, 'DO TRE #1 (98%) [OK] -> PASS!');

  const w = 320;
  const h = 180;
  const raw = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      raw[idx] = 12;
      raw[idx + 1] = 222;
      raw[idx + 2] = 240;
      raw[idx + 3] = 255;
    }
  }
  const srcPng = encodePngRgba(w, h, raw);

  const repeatedTrace = [1, 2, 3, 4].map(step => ({
    x: 160,
    y: 95,
    deadClick: step === 4,
    rageClicks: step === 4 ? 2 : 0,
    trajectory: [
      { x: 40, y: 50 },
      { x: 160, y: 95 }
    ]
  }));

  const outPng = renderTrajectoryOverlayPng(srcPng, repeatedTrace, {
    personaId: 'gamer_newbie',
    seed: 42,
    deadClicks: 1,
    rageClickBursts: 1,
    susScore: 82.5
  });

  const decoded = decodePngRgba(outPng);
  const padX = Math.max(20, Math.round(w * 0.045));
  const padBottom = Math.max(20, Math.round(h * 0.045));
  assert.equal(decoded.width, w + padX * 2);
  assert.ok(decoded.height > h + padBottom + 18, `Expected outer top header mat, got height=${decoded.height}`);

  const padTop = decoded.height - h - padBottom;
  // Pixel (10, 2) inside original app navbar sits at (padX + 10, padTop + 2) and must remain untouched bright cyan (12, 222, 240)
  const navIdx = ((padTop + 2) * decoded.width + (padX + 10)) * 4;
  assert.equal(decoded.rgba[navIdx], 12);
  assert.equal(decoded.rgba[navIdx + 1], 222);
  assert.equal(decoded.rgba[navIdx + 2], 240);
});

test('5. Report UI v4.0: strict overlap/font auditor catches <g transform>, <tspan>, micro-fonts & CDN fonts, and compiles live showcase HTML report cleanly', async () => {
  const brokenReport = `<!doctype html><html><head>
    <link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
    </head><body>
    <p>Corrupted glyph: \uFFFD</p>
    <svg viewBox="0 0 360 140">
      <g transform="translate(40, 30)">
        <text x="10" y="20" font-size="9">Tiny Micro Label</text>
        <text x="12" y="22" font-size="15"><tspan x="12" dy="0">Colliding Group Title</tspan></text>
      </g>
    </svg></body></html>`;

  const badAudit = auditStaticSvgAndHtmlOverlaps(brokenReport, 'broken.html', { strictOfflineFonts: true });
  assert.equal(badAudit.ok, false);
  const kinds = new Set(badAudit.issues.map(i => i.kind));
  assert.ok(kinds.has('external_cdn_font_dependency'), 'Must flag external Google Fonts CDN dependency');
  assert.ok(kinds.has('mojibake_replacement_char'), 'Must flag U+FFFD replacement glyph');
  assert.ok(kinds.has('font_too_small'), 'Must flag <11.5px micro font');
  assert.ok(kinds.has('svg_text_overlap'), 'Must catch <g transform> + <tspan> text overlap');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pl-v4-showcase-'));
  const demoHtml = path.join(tmpDir, 'vector_studio_demo.html');
  await fs.writeFile(
    demoHtml,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>VectorCraft Studio</title>
    <style>
      body { font-family: "Segoe UI", system-ui, sans-serif; background: #F8FAFC; color: #0F172A; padding: 28px; margin: 0; }
      .bar { display: flex; gap: 14px; align-items: center; padding: 12px 16px; background: #0F172A; color: #FFFFFF; border-radius: 10px; }
      .bar button { min-height: 36px; padding: 8px 16px; border-radius: 6px; border: 1px solid #FFFFFF; background: #FFFFFF; color: #000000; font-weight: 600; cursor: pointer; }
      .workspace { display: grid; grid-template-columns: 260px 1fr; gap: 20px; margin-top: 20px; }
      .panel { background: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 10px; padding: 16px; }
      label { display: block; font-size: 14px; font-weight: 600; margin-bottom: 10px; }
      select, input[type="range"], input[type="text"] { width: 100%; min-height: 36px; margin-top: 4px; }
      canvas { width: 100%; height: 220px; background: #FFFFFF; border: 1.5px solid #94A3B8; border-radius: 10px; display: block; }
    </style></head><body>
      <div class="bar">
        <strong>VectorCraft Studio v4</strong>
        <button id="preset-jargon" title="Kubelka-Munk pigment mixing">ACEScg OCIO Kubelka-Munk</button>
        <button id="export-cta" onclick="document.getElementById('msg').textContent='Exported Clean SVG'">Export Clean SVG</button>
      </div>
      <div class="workspace">
        <div class="panel">
          <label>Color Profile
            <select id="profile-sel" aria-label="Color Profile" onchange="document.getElementById('msg').textContent='Profile: '+this.value">
              <option value="srgb">Standard sRGB (Recommended)</option>
              <option value="cmyk">CMYK Print TAC 280%</option>
            </select>
          </label>
          <label>Stroke Smoothing
            <input id="smooth-range" aria-label="Stroke Smoothing" type="range" min="0" max="100" value="55">
          </label>
          <label>Artboard Title
            <input id="art-title" aria-label="Artboard Title" type="text" placeholder="Enter artboard name">
          </label>
        </div>
        <div class="panel">
          <canvas id="art-canvas" width="540" height="220" aria-label="Vector Artboard"></canvas>
          <p id="msg" style="margin-top:12px;font-size:14px;color:#1E293B">Ready for vector stroke</p>
        </div>
      </div>
    </body></html>`,
    'utf8'
  );

  try {
    const cmp = await comparePersonas({
      root: tmpDir,
      target: 'vector_studio_demo.html',
      personas: ['artist_amateur', 'artist_blue_chip'],
      goal: 'Adjust color profile, test pigment mode, and export clean SVG',
      maxSteps: 4,
      runLearnabilityPass: true,
      exportHtmlReport: false,
      timeScale: 0.02
    });
    assert.equal(cmp.ok, true);
    assert.equal(cmp.runs.length, 2);

    const showcaseOut = path.join(__dirname, 'renders', 'personaloop_v4_showcase_report.html');
    const rendered = await renderPersonaLoopHtmlReport({
      data: cmp,
      title: 'PersonaLoop v4.0 — Novice vs. Blue-Chip Studio Diagnostic Report',
      outPath: showcaseOut,
      root: tmpDir
    });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.overlapAudit.ok, true);
    assert.equal(rendered.overlapAudit.issueCount, 0);

    const cmpJsonPath = path.join(tmpDir, 'cmp.json');
    await fs.writeFile(cmpJsonPath, JSON.stringify(cmp, null, 2), 'utf8');
    const mcpRendered = await dispatchMcpToolCall('personaloop_render_report', {
      reportPath: cmpJsonPath,
      outPath: path.join(tmpDir, 'mcp_out.html'),
      title: 'MCP Tool #7 Report Verification'
    });
    assert.equal(mcpRendered.ok, true);
    assert.equal(mcpRendered.overlapAudit.issueCount, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
