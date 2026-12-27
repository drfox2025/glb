import zlib from 'node:zlib';

// ============================================================================
// 1. DETERMINISTIC SEEDED PRNG (Mulberry32 + Box-Muller Gaussian)
// ============================================================================

export function createSeededRng(seed = 42) {
  let state = (Number(seed) >>> 0) || 0x2a;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    seed: (Number(seed) >>> 0) || 42,
    next,
    range(min, max) {
      return min + (max - min) * next();
    },
    nextInt(min, max) {
      const lo = Math.ceil(min);
      const hi = Math.floor(max);
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    chance(p) {
      return next() < p;
    },
    pick(arr) {
      if (!Array.isArray(arr) || arr.length === 0) return undefined;
      return arr[Math.floor(next() * arr.length)];
    },
    gaussian(mean = 0, std = 1, clampSigma = 3.2) {
      const u1 = Math.max(1e-9, next());
      const u2 = next();
      const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      const clamped = Math.max(-clampSigma, Math.min(clampSigma, z0));
      return mean + clamped * std;
    }
  };
}

// ============================================================================
// 2. PURE-NODE ZERO-DEPENDENCY PNG RGBA CODEC + VISUAL DIFF + TRACE RENDERER
// ============================================================================

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngRgba(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG buffer');
  }
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null;
  const idats = [];

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'PLTE') {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format (${width}x${height}, bitDepth=${bitDepth}, interlace=${interlace})`);
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const bpp = channels;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const recon = new Uint8Array(width * height * bpp);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    const prevOut = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const xByte = raw[rowIn + i];
      const a = i >= bpp ? recon[rowOut + i - bpp] : 0;
      const b = y > 0 ? recon[prevOut + i] : 0;
      const c = (y > 0 && i >= bpp) ? recon[prevOut + i - bpp] : 0;
      let val = xByte;
      if (filter === 1) val = (xByte + a) & 0xff;
      else if (filter === 2) val = (xByte + b) & 0xff;
      else if (filter === 3) val = (xByte + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) val = (xByte + paethPredictor(a, b, c)) & 0xff;
      recon[rowOut + i] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: recon };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let px = 0; px < width * height; px++) {
    const di = px * 4;
    if (colorType === 2) {
      const si = px * 3;
      rgba[di] = recon[si]; rgba[di + 1] = recon[si + 1]; rgba[di + 2] = recon[si + 2]; rgba[di + 3] = 255;
    } else if (colorType === 3 && palette) {
      const idx = recon[px] * 3;
      rgba[di] = palette[idx] ?? 0; rgba[di + 1] = palette[idx + 1] ?? 0; rgba[di + 2] = palette[idx + 2] ?? 0; rgba[di + 3] = 255;
    } else if (colorType === 4) {
      const si = px * 2;
      rgba[di] = recon[si]; rgba[di + 1] = recon[si]; rgba[di + 2] = recon[si]; rgba[di + 3] = recon[si + 1];
    } else {
      const g = recon[px];
      rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g; rgba[di + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function encodePngRgba(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dstRow = y * (stride + 1);
    raw[dstRow] = 0; // filter 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, dstRow + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

export function computeVisualFrameDiff(prevBuf, nextBuf, roiBounds = null) {
  if (!prevBuf || !nextBuf) return { changedPixelsPct: 100, roiChangedPct: 100, outsideTargetChangedPct: 100, meanAbsDelta: 255 };
  if (Buffer.isBuffer(prevBuf) && Buffer.isBuffer(nextBuf) && prevBuf.equals(nextBuf)) {
    return { changedPixelsPct: 0, roiChangedPct: 0, outsideTargetChangedPct: 0, meanAbsDelta: 0 };
  }
  try {
    const a = decodePngRgba(prevBuf);
    const b = decodePngRgba(nextBuf);
    if (a.width !== b.width || a.height !== b.height) {
      return { changedPixelsPct: 100, roiChangedPct: 100, outsideTargetChangedPct: 100, meanAbsDelta: 128 };
    }
    const totalPx = a.width * a.height;
    const stepPx = totalPx > 900000 ? 3 : totalPx > 350000 ? 2 : 1;
    let sampledPx = 0;
    let changed = 0;
    let sumDelta = 0;
    let roiTotal = 0;
    let roiChanged = 0;
    let outTotal = 0;
    let outChanged = 0;
    const rx1 = roiBounds ? Math.max(0, Math.floor(roiBounds[0] - 4)) : -1;
    const ry1 = roiBounds ? Math.max(0, Math.floor(roiBounds[1] - 4)) : -1;
    const rx2 = roiBounds ? Math.min(a.width - 1, Math.ceil(roiBounds[2] + 4)) : -1;
    const ry2 = roiBounds ? Math.min(a.height - 1, Math.ceil(roiBounds[3] + 4)) : -1;
    const ox1 = roiBounds ? Math.max(0, Math.floor(roiBounds[0] - 6)) : -1;
    const oy1 = roiBounds ? Math.max(0, Math.floor(roiBounds[1] - 6)) : -1;
    const ox2 = roiBounds ? Math.min(a.width - 1, Math.ceil(roiBounds[2] + 6)) : -1;
    const oy2 = roiBounds ? Math.min(a.height - 1, Math.ceil(roiBounds[3] + 6)) : -1;

    for (let y = 0; y < a.height; y += stepPx) {
      const inRoiY = roiBounds && y >= ry1 && y <= ry2;
      const inFocusBoxY = roiBounds && y >= oy1 && y <= oy2;
      const rowBase = y * a.width;
      for (let x = 0; x < a.width; x += stepPx) {
        const idx = (rowBase + x) * 4;
        sampledPx++;
        const d = Math.abs(a.rgba[idx] - b.rgba[idx]) +
                  Math.abs(a.rgba[idx + 1] - b.rgba[idx + 1]) +
                  Math.abs(a.rgba[idx + 2] - b.rgba[idx + 2]);
        sumDelta += d;
        const isDiff = d >= 21;
        if (isDiff) changed++;
        if (inRoiY && x >= rx1 && x <= rx2) {
          roiTotal++;
          if (isDiff) roiChanged++;
        }
        if (!roiBounds || !(inFocusBoxY && x >= ox1 && x <= ox2)) {
          outTotal++;
          if (isDiff) outChanged++;
        }
      }
    }
    const wholePct = +((changed / Math.max(1, sampledPx)) * 100).toFixed(3);
    return {
      changedPixelsPct: wholePct,
      roiChangedPct: roiTotal > 0 ? +((roiChanged / roiTotal) * 100).toFixed(3) : wholePct,
      outsideTargetChangedPct: outTotal > 0 ? +((outChanged / outTotal) * 100).toFixed(3) : wholePct,
      meanAbsDelta: +(sumDelta / Math.max(1, sampledPx * 3)).toFixed(2)
    };
  } catch {
    const eq = prevBuf.equals(nextBuf);
    return { changedPixelsPct: eq ? 0 : 5, roiChangedPct: eq ? 0 : 5, outsideTargetChangedPct: eq ? 0 : 5, meanAbsDelta: 0 };
  }
}

// Full 95-glyph printable ASCII 5x7 bitmap font + Unicode diacritic folding so HUD banners never drop punctuation or Vietnamese names
const FONT_5X7 = {
  'A': [0x0e,0x11,0x11,0x1f,0x11,0x11,0x11], 'B': [0x1e,0x11,0x11,0x1e,0x11,0x11,0x1e],
  'C': [0x0e,0x11,0x10,0x10,0x10,0x11,0x0e], 'D': [0x1e,0x11,0x11,0x11,0x11,0x11,0x1e],
  'E': [0x1f,0x10,0x10,0x1e,0x10,0x10,0x1f], 'F': [0x1f,0x10,0x10,0x1e,0x10,0x10,0x10],
  'G': [0x0e,0x11,0x10,0x17,0x11,0x11,0x0f], 'H': [0x11,0x11,0x11,0x1f,0x11,0x11,0x11],
  'I': [0x0e,0x04,0x04,0x04,0x04,0x04,0x0e], 'J': [0x07,0x02,0x02,0x02,0x12,0x12,0x0c],
  'K': [0x11,0x12,0x14,0x18,0x14,0x12,0x11], 'L': [0x10,0x10,0x10,0x10,0x10,0x10,0x1f],
  'M': [0x11,0x1b,0x15,0x15,0x11,0x11,0x11], 'N': [0x11,0x19,0x15,0x13,0x11,0x11,0x11],
  'O': [0x0e,0x11,0x11,0x11,0x11,0x11,0x0e], 'P': [0x1e,0x11,0x11,0x1e,0x10,0x10,0x10],
  'Q': [0x0e,0x11,0x11,0x11,0x15,0x12,0x0d], 'R': [0x1e,0x11,0x11,0x1e,0x14,0x12,0x11],
  'S': [0x0f,0x10,0x10,0x0e,0x01,0x01,0x1e], 'T': [0x1f,0x04,0x04,0x04,0x04,0x04,0x04],
  'U': [0x11,0x11,0x11,0x11,0x11,0x11,0x0e], 'V': [0x11,0x11,0x11,0x11,0x11,0x0a,0x04],
  'W': [0x11,0x11,0x11,0x15,0x15,0x1b,0x11], 'X': [0x11,0x11,0x0a,0x04,0x0a,0x11,0x11],
  'Y': [0x11,0x11,0x0a,0x04,0x04,0x04,0x04], 'Z': [0x1f,0x01,0x02,0x04,0x08,0x10,0x1f],
  '0': [0x0e,0x11,0x13,0x15,0x19,0x11,0x0e], '1': [0x04,0x0c,0x04,0x04,0x04,0x04,0x0e],
  '2': [0x0e,0x11,0x01,0x06,0x08,0x10,0x1f], '3': [0x1f,0x02,0x04,0x06,0x01,0x11,0x0e],
  '4': [0x02,0x06,0x0a,0x12,0x1f,0x02,0x02], '5': [0x1f,0x10,0x1e,0x01,0x01,0x11,0x0e],
  '6': [0x06,0x08,0x10,0x1e,0x11,0x11,0x0e], '7': [0x1f,0x01,0x02,0x04,0x08,0x08,0x08],
  '8': [0x0e,0x11,0x11,0x0e,0x11,0x11,0x0e], '9': [0x0e,0x11,0x11,0x0f,0x01,0x02,0x0c],
  ':': [0x00,0x04,0x04,0x00,0x04,0x04,0x00], ';': [0x00,0x04,0x04,0x00,0x04,0x04,0x08],
  '=': [0x00,0x00,0x1f,0x00,0x1f,0x00,0x00], '-': [0x00,0x00,0x00,0x1f,0x00,0x00,0x00],
  '_': [0x00,0x00,0x00,0x00,0x00,0x00,0x1f], '.': [0x00,0x00,0x00,0x00,0x00,0x0c,0x0c],
  ',': [0x00,0x00,0x00,0x00,0x00,0x04,0x08], '|': [0x04,0x04,0x04,0x04,0x04,0x04,0x04],
  '+': [0x00,0x04,0x04,0x1f,0x04,0x04,0x00], '%': [0x18,0x19,0x02,0x04,0x08,0x13,0x03],
  '/': [0x01,0x02,0x02,0x04,0x08,0x08,0x10], '\\': [0x10,0x08,0x08,0x04,0x02,0x02,0x01],
  '(': [0x02,0x04,0x08,0x08,0x08,0x04,0x02], ')': [0x08,0x04,0x02,0x02,0x02,0x04,0x08],
  '[': [0x0e,0x08,0x08,0x08,0x08,0x08,0x0e], ']': [0x0e,0x02,0x02,0x02,0x02,0x02,0x0e],
  '{': [0x06,0x04,0x04,0x08,0x04,0x04,0x06], '}': [0x0c,0x04,0x04,0x02,0x04,0x04,0x0c],
  '<': [0x02,0x04,0x08,0x10,0x08,0x04,0x02], '>': [0x08,0x04,0x02,0x01,0x02,0x04,0x08],
  '!': [0x04,0x04,0x04,0x04,0x04,0x00,0x04], '?': [0x0e,0x11,0x01,0x02,0x04,0x00,0x04],
  '#': [0x0a,0x0a,0x1f,0x0a,0x1f,0x0a,0x0a], '$': [0x04,0x0f,0x14,0x0e,0x05,0x1e,0x04],
  '&': [0x0c,0x12,0x14,0x08,0x15,0x12,0x0d], '*': [0x00,0x04,0x15,0x0e,0x15,0x04,0x00],
  '@': [0x0e,0x11,0x17,0x15,0x17,0x10,0x0e], '^': [0x04,0x0a,0x11,0x00,0x00,0x00,0x00],
  '~': [0x00,0x00,0x08,0x15,0x02,0x00,0x00], '\'': [0x04,0x04,0x08,0x00,0x00,0x00,0x00],
  '"': [0x0a,0x0a,0x00,0x00,0x00,0x00,0x00], '`': [0x08,0x04,0x00,0x00,0x00,0x00,0x00],
  ' ': [0x00,0x00,0x00,0x00,0x00,0x00,0x00]
};

export function normalizeHudAscii(str) {
  return String(str || '')
    .replace(/[đĐ]/g, 'D')
    .replace(/→|⇒/g, '->')
    .replace(/[•·]/g, '*')
    .replace(/[–—]/g, '-')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^\x20-\x7E]/g, '?');
}

function blendPx(rgba, w, h, x, y, r, g, b, alpha = 1.0) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;
  const idx = (iy * w + ix) * 4;
  const inv = 1 - alpha;
  rgba[idx] = Math.round(r * alpha + rgba[idx] * inv);
  rgba[idx + 1] = Math.round(g * alpha + rgba[idx + 1] * inv);
  rgba[idx + 2] = Math.round(b * alpha + rgba[idx + 2] * inv);
  rgba[idx + 3] = 255;
}

function drawText5x7(rgba, w, h, text, x0, y0, scale, color) {
  const upper = normalizeHudAscii(text);
  let cx = x0;
  for (const ch of upper) {
    const rows = FONT_5X7[ch] || FONT_5X7['?'];
    for (let ry = 0; ry < 7; ry++) {
      const mask = rows[ry];
      for (let rx = 0; rx < 5; rx++) {
        if ((mask >> (4 - rx)) & 1) {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              blendPx(rgba, w, h, cx + rx * scale + sx, y0 + ry * scale + sy, color[0], color[1], color[2], 1.0);
            }
          }
        }
      }
    }
    cx += 6 * scale;
  }
}

function drawDisc(rgba, w, h, cx, cy, radius, r, g, b, alpha = 0.88, ringOnly = false, ringThick = 2.5) {
  const r2 = radius * radius;
  const inner2 = Math.max(0, (radius - ringThick) * (radius - ringThick));
  const xMin = Math.max(0, Math.floor(cx - radius - 1));
  const xMax = Math.min(w - 1, Math.ceil(cx + radius + 1));
  const yMin = Math.max(0, Math.floor(cy - radius - 1));
  const yMax = Math.min(h - 1, Math.ceil(cy + radius + 1));
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 <= r2 && (!ringOnly || d2 >= inner2)) {
        blendPx(rgba, w, h, x, y, r, g, b, alpha);
      }
    }
  }
}

function drawSegment(rgba, w, h, x1, y1, x2, y2, r, g, b, alpha = 0.78, thick = 1.6) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(dist * 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    drawDisc(rgba, w, h, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, thick, r, g, b, alpha, false);
  }
}

export function renderTrajectoryOverlayPng(basePngBuf, actionTrace = [], summary = {}) {
  const { width: w, height: h, rgba } = decodePngRgba(basePngBuf);

  // 1. Draw pointer/drag trajectory arcs onto the app viewport
  for (const step of actionTrace) {
    const pts = step.trajectorySample || [];
    const isDrag = step.type === 'drag_slider' || step.type === 'drag_canvas';
    const rCol = isDrag ? 168 : 37;
    const gCol = isDrag ? 85 : 117;
    const bCol = isDrag ? 247 : 252;
    for (let i = 1; i < pts.length; i++) {
      drawSegment(rgba, w, h, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, rCol, gCol, bCol, 0.66, isDrag ? 2.1 : 1.5);
    }
  }

  // 2. Radial 8-octant callout de-collider so nearby or repeated clicks/rage-clicks never overlap numbered badges
  const placedBadges = [];
  const octants = [
    [1, -1], [1, 0.35], [-1, -1], [-1, 0.35],
    [0, -1.25], [0, 1.25], [1.25, 0], [-1.25, 0]
  ];
  for (let idx = 0; idx < actionTrace.length; idx++) {
    const step = actionTrace[idx];
    if (typeof step.x !== 'number' || typeof step.y !== 'number') continue;
    const ix = Math.max(8, Math.min(w - 8, step.x));
    const iy = Math.max(8, Math.min(h - 8, step.y));
    const isError = step.rageClicks > 0 || step.deadClick;
    const isSlow = !isError && (step.hesitationMs > 1100 || step.jargonStallMs > 0);

    // Crisp exact impact pin at (ix, iy)
    drawDisc(rgba, w, h, ix, iy, 4.5, isError ? 239 : 16, isError ? 68 : 185, isError ? 68 : 129, 0.95, false);

    let bx = ix;
    let by = iy;
    const minSep = 28;
    const collides = (cx, cy) => placedBadges.some(p => Math.hypot(p.x - cx, p.y - cy) < minSep);
    if (collides(bx, by)) {
      let resolved = false;
      for (const rad of [32, 48, 64]) {
        for (const [ox, oy] of octants) {
          const candX = Math.max(16, Math.min(w - 16, Math.round(ix + ox * rad)));
          const candY = Math.max(16, Math.min(h - 16, Math.round(iy + oy * rad)));
          if (!collides(candX, candY)) {
            bx = candX;
            by = candY;
            resolved = true;
            break;
          }
        }
        if (resolved) break;
      }
    }
    placedBadges.push({ x: bx, y: by });

    if (Math.hypot(bx - ix, by - iy) > 6) {
      drawSegment(rgba, w, h, ix, iy, bx, by, 255, 255, 255, 0.88, 1.4);
      drawSegment(rgba, w, h, ix, iy, bx, by, isError ? 220 : 15, isError ? 38 : 23, isError ? 38 : 42, 0.82, 0.9);
    }

    if (isError) {
      drawDisc(rgba, w, h, bx, by, 18, 239, 68, 68, 0.86, true, 2.5);
      drawDisc(rgba, w, h, bx, by, 12.5, 220, 38, 38, 0.95, false);
    } else if (isSlow) {
      drawDisc(rgba, w, h, bx, by, 16.5, 245, 158, 11, 0.85, true, 2.4);
      drawDisc(rgba, w, h, bx, by, 12, 16, 185, 129, 0.94, false);
    } else {
      drawDisc(rgba, w, h, bx, by, 12, 16, 185, 129, 0.94, false);
    }
    const label = String(idx + 1);
    drawText5x7(rgba, w, h, label, bx - label.length * 3 + 1, by - 3, 1, [255, 255, 255]);
  }

  // 3. Place HUD telemetry header in the dedicated outer top mat so 0% of the app's own top navbar is occluded!
  const scale = w >= 900 ? 2 : 1;
  const padX = Math.max(20, Math.round(w * 0.045));
  const padBottom = Math.max(20, Math.round(h * 0.045));
  const outW = w + padX * 2;
  const maxCols = Math.max(24, Math.floor((outW - padX * 2) / (6 * scale)));
  const lineA = `PERSONALOOP V4 ${summary.personaId || 'USER'} | SEED:${summary.seed ?? 42}`;
  const lineB = `STEPS:${actionTrace.length} | DEAD:${summary.deadClicks ?? 0} | RAGE:${summary.rageClickBursts ?? 0} | SUS:${summary.susScore ?? 0}`;
  const fullHud = `${lineA} | ${lineB}`;
  const hudLines = fullHud.length <= maxCols ? [fullHud] : [lineA.slice(0, maxCols), lineB.slice(0, maxCols)];
  const linePitch = 10 * scale;
  const bannerH = hudLines.length * linePitch + 12 * scale;
  const padTop = Math.max(bannerH + 10, Math.round(h * 0.05));
  const outH = h + padTop + padBottom;

  const framed = new Uint8Array(outW * outH * 4);
  for (let i = 0; i < outW * outH * 4; i += 4) {
    framed[i] = 18;
    framed[i + 1] = 23;
    framed[i + 2] = 34;
    framed[i + 3] = 255;
  }

  for (let li = 0; li < hudLines.length; li++) {
    drawText5x7(framed, outW, outH, hudLines[li], padX, 7 * scale + li * linePitch, scale, [248, 250, 252]);
  }

  for (let x = padX - 1; x <= padX + w; x++) {
    blendPx(framed, outW, outH, x, padTop - 1, 71, 85, 105, 1.0);
    blendPx(framed, outW, outH, x, padTop + h, 71, 85, 105, 1.0);
  }
  for (let y = padTop - 1; y <= padTop + h; y++) {
    blendPx(framed, outW, outH, padX - 1, y, 71, 85, 105, 1.0);
    blendPx(framed, outW, outH, padX + w, y, 71, 85, 105, 1.0);
  }
  for (let y = 0; y < h; y++) {
    const srcOff = y * w * 4;
    const dstOff = ((y + padTop) * outW + padX) * 4;
    framed.set(rgba.subarray(srcOff, srcOff + w * 4), dstOff);
  }

  return encodePngRgba(outW, outH, framed);
}

// ============================================================================
// 3. SEEDED BIOMECHANICAL MOTOR LAYER (Fitts + Bezier + Fat-Finger + Typos)
// ============================================================================

const QWERTY_NEIGHBORS = {
  q: 'wa', w: 'qesa', e: 'wrsd', r: 'etdf', t: 'ryfg', y: 'tugh', u: 'yijh', i: 'uokj', o: 'iplk', p: 'ol',
  a: 'qwsz', s: 'awedxz', d: 'serfcx', f: 'drtgvc', g: 'ftyhbv', h: 'gyujnb', j: 'huikmn', k: 'jiolm', l: 'kop',
  z: 'asx', x: 'zsdc', c: 'xdfv', v: 'cfgb', b: 'vghn', n: 'bhjm', m: 'njk',
  '1': '2q', '2': '13qw', '3': '24we', '4': '35er', '5': '46rt', '6': '57ty', '7': '68yu', '8': '79ui', '9': '80io', '0': '9op'
};

export function computeFittsMovementMs({ distPx, targetWidthPx, speedScale = 1.0, rng }) {
  const D = Math.max(1, Number(distPx) || 1);
  const W = Math.max(8, Number(targetWidthPx) || 32);
  const indexDifficulty = Math.log2(1 + D / W);
  const baseMs = (92 + 132 * indexDifficulty) * speedScale;
  const jitter = rng ? (1 + rng.gaussian(0, 0.11, 2.5)) : 1;
  return {
    indexDifficulty: +indexDifficulty.toFixed(3),
    movementMs: Math.max(60, Math.min(2600, Math.round(baseMs * jitter)))
  };
}

export function computeCognitiveDwellMs({ visibleElementsCount = 6, visibleWordsCount = 25, wpm = 230, hickB = 115, speedScale = 1.0, rng }) {
  const hickMs = hickB * Math.log2(Math.max(1, visibleElementsCount) + 1);
  const skimWords = Math.min(visibleWordsCount, 28);
  const readMs = (skimWords / Math.max(80, wpm)) * 60000 * 0.32;
  const raw = (hickMs + readMs) * speedScale * (rng ? (1 + rng.gaussian(0, 0.14, 2.4)) : 1);
  return Math.max(110, Math.min(3400, Math.round(raw)));
}

export function sampleFatFingerPoint({ bounds, persona, viewport = { width: 1280, height: 800 }, isTouch = false, rng }) {
  const [x1, y1, x2, y2] = bounds;
  const w = Math.max(2, x2 - x1);
  const h = Math.max(2, y2 - y1);
  const cx = x1 + w * 0.5;
  const cy = y1 + h * 0.5;
  const fatFactor = Number(persona?.fatFingerFactor ?? (isTouch ? 1.15 : 0.65));

  // Thumb approach bias on touch/narrow viewports; subtle visual-center bias on desktop mouse
  const handBiasX = isTouch ? (persona?.handedness === 'left' ? -Math.min(5, w * 0.08) : Math.min(5, w * 0.08)) : 0;
  const handBiasY = isTouch ? Math.min(5.5, h * 0.10) : 0;
  const sigmaX = Math.max(2.2, Math.min(13.5, (isTouch ? 7.5 : 4.2) * fatFactor));
  const sigmaY = Math.max(2.2, Math.min(13.5, (isTouch ? 7.5 : 4.2) * fatFactor));

  const rawX = cx + handBiasX + rng.gaussian(0, sigmaX, 2.8);
  const rawY = cy + handBiasY + rng.gaussian(0, sigmaY, 2.8);
  const x = +Math.max(1, Math.min(viewport.width - 2, rawX)).toFixed(2);
  const y = +Math.max(1, Math.min(viewport.height - 2, rawY)).toFixed(2);
  const insideTarget = x >= x1 && x <= x2 && y >= y1 && y <= y2;
  const dxOut = x < x1 ? x1 - x : x > x2 ? x - x2 : 0;
  const dyOut = y < y1 ? y1 - y : y > y2 ? y - y2 : 0;

  return {
    x,
    y,
    centerX: +cx.toFixed(2),
    centerY: +cy.toFixed(2),
    insideTarget,
    slippedOutsidePx: +Math.hypot(dxOut, dyOut).toFixed(2)
  };
}

export function synthesizePointerTrajectory({ fromX, fromY, toX, toY, targetWidthPx = 44, speedScale = 1.0, rushed = 0.3, rng }) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.hypot(dx, dy);
  const { indexDifficulty, movementMs } = computeFittsMovementMs({ distPx: dist, targetWidthPx, speedScale, rng });

  // Device polling ~125Hz (8ms mean interval with hardware-like jitter)
  const rawSteps = Math.max(14, Math.min(42, Math.round(movementMs / 9.5)));
  const nx = dist > 1e-3 ? -dy / dist : 0;
  const ny = dist > 1e-3 ? dx / dist : 1;
  const arcSign = rng.chance(0.5) ? 1 : -1;
  const arcMag = Math.min(68, dist * rng.range(0.06, 0.17)) * arcSign;

  const cp1x = fromX + dx * rng.range(0.22, 0.34) + nx * arcMag;
  const cp1y = fromY + dy * rng.range(0.22, 0.34) + ny * arcMag;
  const cp2x = fromX + dx * rng.range(0.66, 0.80) + nx * arcMag * rng.range(0.25, 0.65);
  const cp2y = fromY + dy * rng.range(0.66, 0.80) + ny * arcMag * rng.range(0.25, 0.65);

  const doOvershoot = indexDifficulty > 3.4 && dist > 90 && rng.chance(0.22 + 0.38 * rushed);
  const overScale = doOvershoot ? rng.range(5.5, 13.5) / Math.max(1, dist) : 0;
  const aimX = toX + dx * overScale;
  const aimY = toY + dy * overScale;

  const points = [];
  let elapsed = 0;
  for (let i = 1; i <= rawSteps; i++) {
    const tau = i / rawSteps;
    // Minimum-jerk human velocity bell curve: s(t) = 10t^3 - 15t^4 + 6t^5
    const s = tau * tau * tau * (10 + tau * (-15 + 6 * tau));
    const u = 1 - s;
    const bx = u * u * u * fromX + 3 * u * u * s * cp1x + 3 * u * s * s * cp2x + s * s * s * aimX;
    const by = u * u * u * fromY + 3 * u * u * s * cp1y + 3 * u * s * s * cp2y + s * s * s * aimY;
    const tremorScale = i === rawSteps && !doOvershoot ? 0.15 : 0.68 * (1 - 0.5 * tau);
    const dtMs = Math.max(4, Math.round(8.2 + rng.gaussian(0, 2.3, 2.2)));
    elapsed += dtMs;
    points.push({
      x: +(bx + rng.gaussian(0, tremorScale, 2.4)).toFixed(2),
      y: +(by + rng.gaussian(0, tremorScale, 2.4)).toFixed(2),
      dtMs,
      tMs: elapsed
    });
  }

  if (doOvershoot) {
    const corrSteps = rng.nextInt(3, 5);
    for (let k = 1; k <= corrSteps; k++) {
      const ct = k / corrSteps;
      const dtMs = Math.max(5, Math.round(11 + rng.gaussian(0, 2.5, 2.0)));
      elapsed += dtMs;
      points.push({
        x: +(aimX + (toX - aimX) * ct + (k < corrSteps ? rng.gaussian(0, 0.35) : 0)).toFixed(2),
        y: +(aimY + (toY - aimY) * ct + (k < corrSteps ? rng.gaussian(0, 0.35) : 0)).toFixed(2),
        dtMs,
        tMs: elapsed
      });
    }
  } else if (points.length > 0) {
    points[points.length - 1].x = +toX.toFixed(2);
    points[points.length - 1].y = +toY.toFixed(2);
  }

  const downHoldMs = Math.max(38, Math.round(rng.gaussian(74, 18, 2.2)));
  return {
    indexDifficulty,
    movementMs: elapsed,
    downHoldMs,
    overshot: doOvershoot,
    points
  };
}

export function synthesizeHumanTyping({ text, typoRate = 0.025, wpm = 210, rng }) {
  const str = String(text ?? '');
  const baseIki = Math.max(42, Math.min(260, Math.round(60000 / (Math.max(60, wpm) * 5))));
  const events = [];
  let typosInjected = 0;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const lower = ch.toLowerCase();
    const wordBoundaryBoost = ch === ' ' ? rng.range(1.25, 1.75) : 1.0;
    const delayMs = Math.max(28, Math.round(baseIki * wordBoundaryBoost * (1 + rng.gaussian(0, 0.24, 2.4))));

    if (typoRate > 0 && QWERTY_NEIGHBORS[lower] && rng.chance(typoRate)) {
      const neighbors = QWERTY_NEIGHBORS[lower];
      const wrongChar = neighbors[rng.nextInt(0, neighbors.length - 1)];
      const casedWrong = ch === ch.toUpperCase() && ch !== lower ? wrongChar.toUpperCase() : wrongChar;
      typosInjected++;
      events.push({ kind: 'char', value: casedWrong, delayMs, isTypo: true });
      events.push({ kind: 'key', value: 'Backspace', delayMs: rng.nextInt(165, 310), isCorrection: true });
      events.push({ kind: 'char', value: ch, delayMs: rng.nextInt(65, 135), isCorrectedChar: true });
    } else {
      events.push({ kind: 'char', value: ch, delayMs, isTypo: false });
    }
  }
  return { text: str, typosInjected, events };
}
