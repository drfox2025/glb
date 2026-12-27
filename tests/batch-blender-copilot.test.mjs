import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createBridge, jailedPath, tools } from '../bridge.mjs';
import { stripEconomizerCloudFooter } from '../src/memory/token-economizer.mjs';
import {
  resolveBlenderExecutable,
  validateBlenderCoPilotBatchConfig,
  shutdownBlenderCoPilotDaemon
} from '../src/eval/blender-copilot.mjs';

const __testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__testDir, '..');

function parseBatchReply(res) {
  const raw = String(res?.content?.[0]?.text ?? '');
  const cleaned = stripEconomizerCloudFooter(raw).split('\n\n---')[0].split('\n\nREPO ENVFACTS')[0].trim();
  return JSON.parse(cleaned);
}

test('batch_action.blender_copilot: schema declaration, jailed path security, thermal offload guard, atomic rollback, auto-heal + Rust GLB manifold & studio scopedMedia', async (t) => {
  const batchTool = tools.find((item) => item.name === 'batch_action');
  assert.ok(batchTool, 'Expected batch_action tool definition');
  const copilotProp = batchTool.inputSchema.properties.blender_copilot;
  assert.ok(copilotProp, 'Expected blender_copilot property in batch_action schema');
  assert.deepEqual(copilotProp.properties.action.enum, [
    'step',
    'audit',
    'ping',
    'reset_scene',
    'watch_once',
    'shutdown'
  ]);

  // 1. Verify thermal guard blocks local Blender Co-Pilot spawns on guarded hosts unless MCP_ALLOW_LOCAL_BLENDER=1,
  //    while always allowing action="shutdown".
  await assert.rejects(
    () =>
      validateBlenderCoPilotBatchConfig(
        { action: 'ping' },
        {
          callRoot: repoRoot,
          jailedPath,
          hostname: 'NODE-THERMAL-LAPTOP',
          env: { MCP_THERMAL_GUARD_HOSTS: 'NODE-THERMAL-LAPTOP', MCP_ALLOW_LOCAL_BLENDER: '0' }
        }
      ),
    /thermal-guarded|thermal protection/i
  );
  const shutdownCfg = await validateBlenderCoPilotBatchConfig(
    { action: 'shutdown' },
    {
      callRoot: repoRoot,
      jailedPath,
      hostname: 'NODE-THERMAL-LAPTOP',
      env: { MCP_THERMAL_GUARD_HOSTS: 'NODE-THERMAL-LAPTOP', MCP_ALLOW_LOCAL_BLENDER: '0' }
    }
  );
  assert.equal(shutdownCfg.action, 'shutdown');

  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'mcp-batch-copilot-'));
  const bridge = await createBridge({
    root: tmpRoot,
    secret: 'b'.repeat(64),
    approval: async () => true,
    approvalPolicy: 'auto',
    jevGate: 'off',
    workspaces: { mcp: tmpRoot, sample: tmpRoot }
  });

  t.after(async () => {
    await bridge.close();
    await shutdownBlenderCoPilotDaemon({ includeRustDaemon: true });
    await rm(tmpRoot, { recursive: true, force: true });
  });

  // 2. Path-jailing must reject traversal outside workspace
  await assert.rejects(
    () =>
      validateBlenderCoPilotBatchConfig(
        {
          action: 'audit',
          exportGlbPath: '../escape_outside_workspace.glb'
        },
        {
          callRoot: tmpRoot,
          jailedPath,
          hostname: 'NODE-GPU-PEER',
          env: {}
        }
      ),
    /outside|denied|jail|invalid/i
  );

  // 3. On thermal-guarded hosts (or when Blender is not installed locally), verify graceful handling
  const guardedHosts = String(process.env.MCP_THERMAL_GUARD_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const isThermalGuardedHost =
    (['1', 'true', 'yes'].includes(String(process.env.MCP_THERMAL_GUARD_LOCAL_BLENDER || '').trim().toLowerCase()) ||
      guardedHosts.includes(os.hostname().trim().toUpperCase())) &&
    !['1', 'true', 'yes'].includes(String(process.env.MCP_ALLOW_LOCAL_BLENDER || '').trim().toLowerCase());

  if (isThermalGuardedHost) {
    await assert.rejects(
      () =>
        bridge.call('batch_action', {
          workspace: 'mcp',
          blender_copilot: { action: 'ping' }
        }),
      /thermal-guarded|thermal protection/i
    );
    const cleanShutdown = parseBatchReply(
      await bridge.call('batch_action', {
        workspace: 'mcp',
        blender_copilot: { action: 'shutdown' }
      })
    );
    assert.equal(cleanShutdown.blender_copilot?.ok, true);
    return;
  }

  const blenderBin = resolveBlenderExecutable();
  if (!blenderBin) {
    t.skip('Skipped live Blender Co-Pilot execution because Blender 4.x/5.x is not installed on this host');
    return;
  }

  await assert.rejects(
    () =>
      bridge.call('batch_action', {
        workspace: 'sample',
        blender_copilot: {
          action: 'audit',
          exportGlbPath: '../escape_outside_workspace.glb'
        }
      }),
    /outside|denied|jail|invalid/i
  );

  // 4. Warm ping via batch_action.blender_copilot
  const pingOut = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: { action: 'ping' }
    })
  );
  assert.equal(pingOut.blender_copilot?.ok, true);
  assert.equal(pingOut.blender_copilot?.action, 'ping');
  assert.ok(String(pingOut.blender_copilot?.blenderVersion || '').length >= 3);

  // 5. Step 1: Flawed 3D assembly directly through batch_action.blender_copilot
  const step1Out = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: {
        code: `
clear_scene_clean()
bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.48, depth=0.24, location=(0.0, 0.0, 0.36))
base = bpy.context.active_object
base.name = "PedestalBase"
base.scale = (1.16, 1.16, 1.0)

bpy.ops.mesh.primitive_cube_add(size=0.40, location=(0.08, 0.0, 0.40))
mast = bpy.context.active_object
mast.name = "SensorMast"

bm = bmesh.new()
bm.from_mesh(mast.data)
bm.faces.ensure_lookup_table()
top_f = max(bm.faces, key=lambda f: f.calc_center_median().z)
bm.faces.remove(top_f)
bm.to_mesh(mast.data)
bm.free()
while len(mast.data.uv_layers) > 0:
    mast.data.uv_layers.remove(mast.data.uv_layers[0])
`
      }
    })
  );
  assert.equal(step1Out.blender_copilot?.ok, true);
  assert.equal(step1Out.blender_copilot?.audit?.passed, false);
  assert.equal(step1Out.blender_copilot?.audit?.spatialRelations?.penetratingPairs?.length, 1);
  assert.equal(step1Out.blender_copilot?.audit?.sceneBounds?.isGroundedAtZero, false);

  // 6. Step 2: Mid-step Python exception rolls back .blend checkpoint atomically
  const crashOut = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: {
        code: `
bpy.data.objects.remove(bpy.data.objects["PedestalBase"], do_unlink=True)
raise RuntimeError("Simulated mid-batch 3D script failure")
`,
        rollbackOnException: true
      }
    })
  );
  assert.equal(crashOut.blender_copilot?.ok, false);
  assert.equal(crashOut.blender_copilot?.rolledBack, true);

  const postRollback = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: { action: 'audit' }
    })
  );
  assert.equal(postRollback.blender_copilot?.audit?.meshCount, 2);

  // 7. Step 3: Repair + autoHeal + snapToGround + .glb & 1920x1440 4-view blueprint + scopedMedia
  const healedOut = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: {
        code: `
mast = bpy.data.objects["SensorMast"]
bm = bmesh.new()
bm.from_mesh(mast.data)
open_edges = [e for e in bm.edges if len(e.link_faces) == 1]
if open_edges:
    bmesh.ops.contextual_create(bm, geom=open_edges)
bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
bm.to_mesh(mast.data)
bm.free()

mast.location = (0.0, 0.0, 0.682)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.17, location=(0.0, 0.0, 1.054))
crown = bpy.context.active_object
crown.name = "BeaconCrown"
`,
        autoHeal: true,
        snapToGround: true,
        exportGlbPath: 'renders/batch_blender_copilot_v1.glb',
        contactSheetPath: 'renders/batch_blender_copilot_v1.png'
      }
    })
  );

  const bc = healedOut.blender_copilot;
  assert.equal(bc?.ok, true);
  assert.equal(bc?.audit?.passed, true);
  assert.equal(bc?.audit?.score, 100);
  assert.equal(bc?.rustGlbAudit?.watertightVerifiedByRust, true);
  assert.equal(bc?.rustGlbAudit?.topology?.openBoundaryEdges, 0);
  assert.equal(bc?.contactSheetForensics?.width, 1920);
  assert.equal(bc?.contactSheetForensics?.height, 1440);
  assert.equal(
    bc?.contactSheet?.scopedMedia,
    '[LOCAL_MEDIA:image|renders/batch_blender_copilot_v1.png?ws=mcp]'
  );
  assert.equal(
    bc?.exportedGlb?.scopedMedia,
    '[LOCAL_MEDIA:model|renders/batch_blender_copilot_v1.glb?ws=mcp]'
  );

  const tmpPng = path.join(tmpRoot, 'renders', 'batch_blender_copilot_v1.png');
  const tmpGlb = path.join(tmpRoot, 'renders', 'batch_blender_copilot_v1.glb');
  assert.ok(fs.existsSync(tmpPng));
  assert.ok(fs.existsSync(tmpGlb));
  fs.mkdirSync(path.join(repoRoot, 'renders'), { recursive: true });
  fs.copyFileSync(tmpPng, path.join(repoRoot, 'renders', 'batch_blender_copilot_v1.png'));
  fs.copyFileSync(tmpGlb, path.join(repoRoot, 'renders', 'batch_blender_copilot_v1.glb'));

  // 8. action: 'watch_once' directly through batch_action.blender_copilot
  const watchOut = parseBatchReply(
    await bridge.call('batch_action', {
      workspace: 'mcp',
      blender_copilot: {
        action: 'watch_once',
        inputPath: 'renders/batch_blender_copilot_v1.glb',
        outDir: 'renders/copilot_watch_batch_tmp'
      }
    })
  );
  assert.equal(watchOut.blender_copilot?.ok, true);
  assert.equal(watchOut.blender_copilot?.events?.length, 1);
  assert.equal(watchOut.blender_copilot?.events?.[0]?.passed, true);
  assert.match(String(watchOut.blender_copilot?.events?.[0]?.scopedMedia || ''), /^\[LOCAL_MEDIA:image\|/);
});
