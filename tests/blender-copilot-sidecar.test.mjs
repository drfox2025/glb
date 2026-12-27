import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  resolveBlenderExecutable,
  resolveCoPilotSidecarScript,
  prewarmBlenderCoPilotDaemon,
  callBlenderCoPilotDaemon,
  runBlenderCoPilotStep,
  runBlenderWatchOnce,
  shutdownBlenderCoPilotDaemon
} from '../src/eval/blender-copilot.mjs';

const __testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__testDir, '..');
const rendersDir = path.join(repoRoot, 'renders');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

test('Track B Reactive 3D Blender Co-Pilot Sidecar: defect detection, atomic rollback, auto-heal, Rust GLB manifold concordance, watch mode & benchmark', async (t) => {
  const guardedHosts = String(process.env.MCP_THERMAL_GUARD_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const isThermalGuarded =
    (['1', 'true', 'yes'].includes(String(process.env.MCP_THERMAL_GUARD_LOCAL_BLENDER || '').trim().toLowerCase()) ||
      guardedHosts.includes(os.hostname().trim().toUpperCase())) &&
    !['1', 'true', 'yes'].includes(String(process.env.MCP_ALLOW_LOCAL_BLENDER || '').trim().toLowerCase());
  const blenderBin = resolveBlenderExecutable();
  if (isThermalGuarded || !blenderBin) {
    t.skip('Skipped live Blender daemon spawn (thermal-guarded host or Blender 4.x/5.x not installed locally)');
    return;
  }
  const sidecarScript = resolveCoPilotSidecarScript();
  assert.ok(sidecarScript, 'Expected scripts/blender-copilot-sidecar.py');

  fs.mkdirSync(rendersDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-copilot-trackb-'));
  const defectsSheetPath = path.join(rendersDir, 'copilot_trackb_defects_v1.png');
  const healedSheetPath = path.join(rendersDir, 'copilot_trackb_healed_v1.png');
  const healedGlbPath = path.join(rendersDir, 'copilot_trackb_beacon_v1.glb');
  const defectiveGlbPath = path.join(tmpDir, 'defective_step1.glb');

  t.after(async () => {
    await shutdownBlenderCoPilotDaemon({ includeRustDaemon: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Prewarm persistent headless Blender Co-Pilot daemon
  const warmInfo = await prewarmBlenderCoPilotDaemon({ factoryStartup: true });
  assert.equal(warmInfo?.ok, true);
  assert.ok(String(warmInfo?.blenderVersion || '').length >= 3);

  const pingStart = performance.now();
  const pingRes = await callBlenderCoPilotDaemon({ op: 'ping' });
  const warmPingMs = performance.now() - pingStart;
  assert.equal(pingRes?.ok, true);
  assert.ok(warmPingMs < 150, `Expected sub-150ms warm IPC ping, got ${warmPingMs.toFixed(2)} ms`);

  // 2. Step A: Intentionally flawed 3-defect hard-surface assembly
  //    - BasePlinth floating at Z = +0.26m with unapplied non-unit scale (1.18, 1.18, 1.0)
  //    - CorePillar clipping inside BasePlinth (BVHTree overlap)
  //    - CorePillar missing top cap face (4 open boundary edges) and missing UV map
  const flawedCode = `
clear_scene_clean()
bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.52, depth=0.28, location=(0.0, 0.0, 0.40))
plinth = bpy.context.active_object
plinth.name = "BasePlinth"
plinth.scale = (1.18, 1.18, 1.0)

bpy.ops.mesh.primitive_cube_add(size=0.44, location=(0.10, 0.0, 0.45))
pillar = bpy.context.active_object
pillar.name = "CorePillar"

bm = bmesh.new()
bm.from_mesh(pillar.data)
bm.faces.ensure_lookup_table()
top_face = max(bm.faces, key=lambda f: f.calc_center_median().z)
bm.faces.remove(top_face)
bm.to_mesh(pillar.data)
bm.free()
while len(pillar.data.uv_layers) > 0:
    pillar.data.uv_layers.remove(pillar.data.uv_layers[0])
`;

  const stepA = await runBlenderCoPilotStep({
    code: flawedCode,
    autoHeal: false,
    snapToGround: false,
    exportGlbPath: defectiveGlbPath,
    contactSheetPath: defectsSheetPath
  });

  assert.equal(stepA.ok, true);
  assert.equal(stepA.audit.passed, false, 'Expected defective Step A scene to fail Co-Pilot QA');
  assert.equal(stepA.audit.spatialRelations.penetratingPairs.length, 1);
  assert.equal(stepA.audit.sceneBounds.isGroundedAtZero, false);
  assert.ok(
    stepA.audit.defects.some((d) => d.includes('BVH_PENETRATION')),
    'Expected BVH_PENETRATION defect'
  );
  assert.ok(
    stepA.audit.defects.some((d) => d.includes('SCENE_UNGROUNDED')),
    'Expected SCENE_UNGROUNDED defect'
  );
  assert.equal(stepA.rustGlbAudit?.ok, true);
  assert.equal(
    stepA.rustGlbAudit?.watertightVerifiedByRust,
    false,
    'Expected Rust mcp-media-glb to detect open boundary hole on CorePillar'
  );
  assert.equal(stepA.rustGlbAudit?.topology?.openBoundaryEdges, 4);
  assert.equal(stepA.contactSheetForensics?.ok, true);
  assert.equal(stepA.contactSheetForensics?.width, 1920);
  assert.equal(stepA.contactSheetForensics?.height, 1440);

  // 3. Step B: Atomic .blend transaction rollback on mid-step runtime crash
  const crashStep = await runBlenderCoPilotStep({
    code: `
bpy.data.objects.remove(bpy.data.objects["BasePlinth"], do_unlink=True)
raise RuntimeError("Simulated mid-edit agent script exception")
`,
    rollbackOnException: true
  });
  assert.equal(crashStep.ok, false);
  assert.equal(crashStep.rolledBack, true);

  const postRollbackAudit = await runBlenderCoPilotStep({});
  assert.equal(postRollbackAudit.ok, true);
  assert.equal(
    postRollbackAudit.audit.meshCount,
    2,
    'Atomic checkpoint rollback must preserve both BasePlinth and CorePillar'
  );

  // 4. Step C: Co-Pilot guided repair + autoHeal + snapToGround + Rust watertight verification
  const repairCode = `
pillar = bpy.data.objects["CorePillar"]
bm = bmesh.new()
bm.from_mesh(pillar.data)
open_edges = [e for e in bm.edges if len(e.link_faces) == 1]
if open_edges:
    bmesh.ops.contextual_create(bm, geom=open_edges)
bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
bm.to_mesh(pillar.data)
bm.free()

# Stack CorePillar cleanly atop BasePlinth top plane (Z = 0.54 + 0.22 + 0.002m clearance)
pillar.location = (0.0, 0.0, 0.762)

# Add closed geodesic RelayDome resting atop CorePillar (Z = 0.982 + 0.18 + 0.002m)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.18, location=(0.0, 0.0, 1.164))
dome = bpy.context.active_object
dome.name = "RelayDome"
`;

  const stepC = await runBlenderCoPilotStep({
    code: repairCode,
    autoHeal: true,
    snapToGround: true,
    exportGlbPath: healedGlbPath,
    contactSheetPath: healedSheetPath
  });

  assert.equal(stepC.ok, true);
  assert.equal(stepC.audit.passed, true, `Expected healed Step C PASS, got: ${JSON.stringify(stepC.audit)}`);
  assert.ok(stepC.audit.score >= 95, `Expected Co-Pilot QA score >= 95, got ${stepC.audit.score}`);
  assert.equal(stepC.audit.spatialRelations.penetratingPairs.length, 0);
  assert.equal(stepC.audit.spatialRelations.floatingObjects.length, 0);
  assert.equal(stepC.audit.sceneBounds.isGroundedAtZero, true);
  assert.ok(Math.abs(stepC.audit.sceneBounds.sceneMinZ) <= 0.002);
  assert.ok(stepC.autoHealedActions.some((a) => a.includes('BasePlinth:applied_scale')));
  assert.ok(stepC.autoHealedActions.some((a) => a.includes('CorePillar:created_box_uv_map')));
  assert.ok(stepC.autoHealedActions.some((a) => a.includes('scene:snapped_to_ground_z0')));

  assert.equal(stepC.rustGlbAudit?.ok, true);
  assert.equal(
    stepC.rustGlbAudit?.watertightVerifiedByRust,
    true,
    `Expected Rust half-edge manifold audit to confirm watertight GLB, got: ${JSON.stringify(stepC.rustGlbAudit)}`
  );
  assert.equal(stepC.rustGlbAudit?.topology?.openBoundaryEdges, 0);
  assert.equal(stepC.rustGlbAudit?.topology?.nonManifoldEdges, 0);
  assert.equal(stepC.rustGlbAudit?.topology?.windingFlipEdges, 0);
  assert.equal(stepC.contactSheetForensics?.ok, true);
  assert.equal(stepC.contactSheetForensics?.width, 1920);
  assert.equal(stepC.contactSheetForensics?.height, 1440);

  // 5. External live file-watcher co-pilot mode (--watch --max-ticks 1)
  const watchOutDir = path.join(tmpDir, 'watch_out');
  const watchRes = await runBlenderWatchOnce({
    targetPath: healedGlbPath,
    outDir: watchOutDir,
    factoryStartup: true
  });
  assert.equal(watchRes.exitCode, 0);
  assert.equal(watchRes.events.length, 1);
  assert.equal(
    watchRes.events[0].passed,
    true,
    `Expected watch mode on healedGlbPath to pass, got report: ${fs.existsSync(watchRes.events[0]?.reportPath || '') ? fs.readFileSync(watchRes.events[0].reportPath, 'utf8') : JSON.stringify(watchRes)}`
  );
  assert.ok(fs.existsSync(watchRes.events[0].reportPath));
  assert.ok(fs.existsSync(watchRes.events[0].sheetPath));

  // 6. Cold Headless Blender vs. Warm Reactive Co-Pilot Sidecar Turnaround Benchmark
  const coldSamplesMs = [];
  for (let i = 0; i < 3; i++) {
    const coldSheet = path.join(tmpDir, `cold_sheet_${i}.png`);
    const t0 = performance.now();
    const res = spawnSync(
      blenderBin,
      [
        '--background',
        '--factory-startup',
        '--python',
        sidecarScript,
        '--',
        '--input',
        healedGlbPath,
        '--contact-sheet',
        coldSheet,
        '--json-marker'
      ],
      { cwd: repoRoot, windowsHide: true, encoding: 'utf8' }
    );
    const dt = performance.now() - t0;
    assert.equal(res.status, 0, `Cold Blender benchmark iteration ${i} failed: ${res.stderr || res.stdout}`);
    coldSamplesMs.push(dt);
  }

  const warmAuditSamplesMs = [];
  const warmFullSamplesMs = [];
  for (let i = 0; i < 5; i++) {
    const tAudit0 = performance.now();
    const aRes = await runBlenderCoPilotStep({});
    warmAuditSamplesMs.push(performance.now() - tAudit0);
    assert.equal(aRes.audit.passed, true);

    const iterSheet = path.join(tmpDir, `warm_sheet_${i}.png`);
    const iterGlb = path.join(tmpDir, `warm_out_${i}.glb`);
    const tFull0 = performance.now();
    const fRes = await runBlenderCoPilotStep({
      code: 'bpy.data.objects["RelayDome"].rotation_euler.z += 0.05',
      exportGlbPath: iterGlb,
      contactSheetPath: iterSheet
    });
    warmFullSamplesMs.push(performance.now() - tFull0);
    assert.equal(fRes.audit.passed, true);
    assert.equal(fRes.rustGlbAudit?.watertightVerifiedByRust, true);
  }

  const coldMedianMs = median(coldSamplesMs);
  const warmAuditMedianMs = median(warmAuditSamplesMs);
  const warmFullMedianMs = median(warmFullSamplesMs);

  const benchSummary = {
    host: os.hostname(),
    blenderVersion: warmInfo.blenderVersion,
    warmPingMs: Number(warmPingMs.toFixed(2)),
    coldHeadless4ViewMedianMs: Number(coldMedianMs.toFixed(2)),
    warmAuditOnlyMedianMs: Number(warmAuditMedianMs.toFixed(2)),
    warmFullStep4ViewAndGlbMedianMs: Number(warmFullMedianMs.toFixed(2)),
    speedupWarmAuditVsCold: Number((coldMedianMs / Math.max(0.1, warmAuditMedianMs)).toFixed(2)),
    speedupWarmFull4ViewVsCold: Number((coldMedianMs / Math.max(0.1, warmFullMedianMs)).toFixed(2)),
    speedupWarm4ViewVs22sWorkbench: Number((22000 / Math.max(0.1, warmFullMedianMs)).toFixed(2)),
    stepCSidecarTimingsMs: stepC.timingsMs
  };
  console.log('TRACK_B_COPILOT_BENCHMARK=' + JSON.stringify(benchSummary));
  assert.ok(benchSummary.speedupWarmAuditVsCold > 10, 'Expected >10x speedup for warm geometry/BVH audit vs cold Blender');
  assert.ok(benchSummary.speedupWarmFull4ViewVsCold > 2.5, 'Expected >2.5x speedup for full warm 4-view + GLB + Rust manifold step vs cold Blender');
});
