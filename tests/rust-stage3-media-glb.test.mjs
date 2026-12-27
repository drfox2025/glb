import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { evaluateVisualOutput, shutdownRustMediaGlbDaemon } from '../src/eval/visual-eval.mjs';
import { inspectArtifact } from '../src/eval/perf.mjs';
import { resolveRustMediaGlbBin } from '../src/eval/rust-media-glb.mjs';

function crc32Js(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32Js(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodeRgbaPng(width, height, fillPixel) {
  const stride = 1 + width * 4;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fillPixel(x, y);
      const off = row + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 3 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function buildGlbFromMesh({ positions, indices, corruptOob = false, injectNan = false }) {
  const vertCount = positions.length;
  const posBuf = Buffer.allocUnsafe(vertCount * 12);
  for (let i = 0; i < vertCount; i++) {
    posBuf.writeFloatLE(injectNan && i === 0 ? Number.NaN : positions[i][0], i * 12);
    posBuf.writeFloatLE(positions[i][1], i * 12 + 4);
    posBuf.writeFloatLE(positions[i][2], i * 12 + 8);
  }
  const idxBuf = Buffer.allocUnsafe(indices.length * 2);
  for (let i = 0; i < indices.length; i++) {
    const val = corruptOob && i === indices.length - 1 ? vertCount + 42 : indices[i];
    idxBuf.writeUInt16LE(val, i * 2);
  }
  const padBytes = (4 - ((posBuf.length + idxBuf.length) % 4)) % 4;
  const bin = Buffer.concat([posBuf, idxBuf, Buffer.alloc(padBytes)]);
  const totalPayload = posBuf.length + idxBuf.length;

  const doc = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    buffers: [{ byteLength: totalPayload }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length }
    ],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: vertCount, type: 'VEC3' },
      { bufferView: 1, byteOffset: 0, componentType: 5123, count: indices.length, type: 'SCALAR' }
    ]
  };
  const jsonText = JSON.stringify(doc);
  const jsonPadded = Buffer.from(jsonText.padEnd(Math.ceil(jsonText.length / 4) * 4, ' '), 'utf8');
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + bin.length, 8);
  header.writeUInt32LE(jsonPadded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(bin.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonPadded, binHdr, bin]);
}

test('Stage 3 mcp-media-glb: Win32 WIC image forensics parity, 2D FFT baked-checkerboard sprite guard & fallback', async () => {
  if (process.platform !== 'win32') return;
  delete process.env.MCP_DISABLE_RUST_MEDIA_GLB;
  const bin = resolveRustMediaGlbBin();
  assert.ok(bin && fs.existsSync(bin), 'Expected mcp-media-glb.exe binary to exist');

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcp-s3-media-'));
  try {
    const designPng = encodeRgbaPng(640, 480, (x, y) => {
      if (x >= 60 && x < 580 && y >= 50 && y < 430) {
        if (x >= 100 && x < 300 && y >= 90 && y < 150) {
          const g = x >= 130 && x < 270 && y >= 112 && y < 128 && (x % 18 < 9);
          return g ? [0, 0, 0, 255] : [255, 255, 255, 255];
        }
        if (x >= 100 && x < 300 && y >= 180 && y < 240) {
          const g = x >= 130 && x < 270 && y >= 202 && y < 218 && (x % 18 < 9);
          return g ? [255, 255, 255, 255] : [0, 0, 0, 255];
        }
        if (x >= 350 && x < 530 && y >= 100 && y < 380) {
          return [48, 186, 242, 255];
        }
        return [30, 41, 59, 255];
      }
      return [15, 23, 42, 255];
    });
    const designPath = path.join(tmpDir, 'dashboard_card.png');
    await fsp.writeFile(designPath, designPng);
    await fsp.writeFile(
      `${designPath}.buttons.json`,
      JSON.stringify({
        viewportWidth: 640,
        viewportHeight: 480,
        buttons: [
          { label: 'PRIMARY', role: 'primary', rect: [100, 90, 200, 60] },
          { label: 'SECONDARY', role: 'secondary', rect: [100, 180, 200, 60] }
        ]
      }),
      'utf8'
    );

    const rustEval = await evaluateVisualOutput({
      root: tmpDir,
      target: 'dashboard_card.png',
      category: 'design',
      decisionVerify: false
    });
    assert.equal(rustEval.metrics.engine, 'rust-wic-fft');
    assert.equal(rustEval.commercialReady, true, JSON.stringify(rustEval.defects));
    assert.equal(rustEval.score, 100);
    assert.equal(rustEval.metrics.canvasButtons?.count, 2);
    assert.equal(rustEval.metrics.fftMetrics?.size, 256);

    const fakeSpriteBuf = encodeRgbaPng(512, 512, (x, y) => {
      const dx = x - 256;
      const dy = y - 256;
      if (dx * dx + dy * dy < 80 * 80) {
        return [230, 90, 45, 255];
      }
      const cell = ((x >> 3) + (y >> 3)) & 1;
      const v = cell === 0 ? 204 : 255;
      return [v, v, v, 255];
    });
    await fsp.writeFile(path.join(tmpDir, 'fake_cutout_sprite.png'), fakeSpriteBuf);
    const badSpriteEval = await evaluateVisualOutput({
      root: tmpDir,
      target: 'fake_cutout_sprite.png',
      category: 'sprite',
      decisionVerify: false
    });
    assert.ok(
      badSpriteEval.metrics.fftMetrics.checkerboardSpikeRatio > 45.0,
      `Expected FFT checkerboardSpikeRatio > 45, got ${badSpriteEval.metrics.fftMetrics.checkerboardSpikeRatio}`
    );
    assert.equal(badSpriteEval.commercialReady, false);
    assert.ok(badSpriteEval.defects.some((d) => /checkerboard/i.test(d)));

    const cleanSpriteBuf = encodeRgbaPng(512, 512, (x, y) => {
      const dx = x - 256;
      const dy = y - 256;
      if (dx * dx + dy * dy < 140 * 140) {
        const shade = Math.max(30, Math.min(245, 140 + ((dx - dy) >> 1)));
        return [shade, 95, 220, 255];
      }
      return [0, 0, 0, 0];
    });
    await fsp.writeFile(path.join(tmpDir, 'clean_hero_sprite.png'), cleanSpriteBuf);
    const goodSpriteEval = await evaluateVisualOutput({
      root: tmpDir,
      target: 'clean_hero_sprite.png',
      category: 'sprite',
      decisionVerify: false
    });
    assert.equal(goodSpriteEval.commercialReady, true, JSON.stringify(goodSpriteEval.defects));
  } finally {
    await shutdownRustMediaGlbDaemon();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 3 mcp-media-glb: Slice-by-4 PNG CRC32 & binary glTF 2.0 (.glb) half-edge manifold 3D topology audit', async () => {
  if (process.platform !== 'win32') return;
  delete process.env.MCP_DISABLE_RUST_MEDIA_GLB;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcp-s3-glb-'));
  try {
    const validPng = encodeRgbaPng(64, 64, (x, y) => [x * 4, y * 4, 180, 255]);
    await fsp.writeFile(path.join(tmpDir, 'ok.png'), validPng);
    const pngOk = await inspectArtifact({ root: tmpDir, path: 'ok.png' });
    assert.equal(pngOk.ok, true);
    assert.deepEqual(pngOk.checks.png, { width: 64, height: 64, crc: true });

    const corruptPng = Buffer.from(validPng);
    corruptPng[corruptPng.length - 18] ^= 0x04;
    await fsp.writeFile(path.join(tmpDir, 'corrupt.png'), corruptPng);
    const pngBad = await inspectArtifact({ root: tmpDir, path: 'corrupt.png' });
    assert.equal(pngBad.ok, false);
    assert.match(pngBad.diagnostics[0].message, /PNG chunk CRC mismatch/);

    const tetraGlb = buildGlbFromMesh({
      positions: [
        [0, 0, 0],
        [1, 0, 0],
        [0.5, 0.8660254, 0],
        [0.5, 0.2886751, 0.8164966]
      ],
      indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]
    });
    await fsp.writeFile(path.join(tmpDir, 'tetra.glb'), tetraGlb);
    const tetraRes = await inspectArtifact({ root: tmpDir, path: 'tetra.glb' });
    assert.equal(tetraRes.ok, true, JSON.stringify(tetraRes.diagnostics));
    const topo = tetraRes.checks.glb.topology;
    assert.equal(topo.vertexCount, 4);
    assert.equal(topo.triangleCount, 4);
    assert.equal(topo.uniqueEdges, 6);
    assert.equal(topo.openBoundaryEdges, 0);
    assert.equal(topo.nonManifoldEdges, 0);
    assert.equal(topo.windingFlipEdges, 0);
    assert.equal(topo.isWatertightManifold, true);

    const quadGlb = buildGlbFromMesh({
      positions: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0]
      ],
      indices: [0, 1, 2, 0, 2, 3]
    });
    await fsp.writeFile(path.join(tmpDir, 'open_quad.glb'), quadGlb);
    const quadRes = await inspectArtifact({ root: tmpDir, path: 'open_quad.glb' });
    assert.equal(quadRes.ok, true);
    assert.equal(quadRes.checks.glb.topology.openBoundaryEdges, 4);
    assert.equal(quadRes.checks.glb.topology.isWatertightManifold, false);

    await fsp.writeFile(
      path.join(tmpDir, 'oob.glb'),
      buildGlbFromMesh({
        positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        indices: [0, 1, 2],
        corruptOob: true
      })
    );
    const oobRes = await inspectArtifact({ root: tmpDir, path: 'oob.glb' });
    assert.equal(oobRes.ok, false);
    assert.match(oobRes.diagnostics[0].message, /exceeds POSITION vertex count/);

    await fsp.writeFile(
      path.join(tmpDir, 'nan.glb'),
      buildGlbFromMesh({
        positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        indices: [0, 1, 2],
        injectNan: true
      })
    );
    const nanRes = await inspectArtifact({ root: tmpDir, path: 'nan.glb' });
    assert.equal(nanRes.ok, false);
    assert.match(nanRes.diagnostics[0].message, /NaN or Infinity/);
  } finally {
    await shutdownRustMediaGlbDaemon();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
