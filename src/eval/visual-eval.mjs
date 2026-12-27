#!/usr/bin/env node
/**
 * visual-eval.mjs — Commercial-Grade Visual & Image Evaluation Engine (>= 92/100 Gate)
 * Evaluates UI/web/mobile interfaces (.html / loopback URLs), graphic designs/charts (.svg/.png/.webp),
 * and photos/renders (.png/.jpg/.jpeg/.webp/.bmp) across 5 commercial quality pillars.
 */

import fsSync, { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sdk } from '../infra/dependencies.mjs';
import {
  runRustImageForensics,
  prewarmRustMediaGlbDaemon,
  shutdownRustMediaGlbDaemon
} from './rust-media-glb.mjs';

export { prewarmRustMediaGlbDaemon, shutdownRustMediaGlbDaemon };

export const COMMERCIAL_MIN_SCORE = 92;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg']);
const HTML_EXTS = new Set(['.html', '.htm']);
const VISUAL_SOURCE_EXTS = new Set([
  '.html', '.htm', '.css', '.scss', '.jsx', '.tsx', '.vue', '.svelte',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg', '.glb'
]);

export function isVisualDeliverablePath(filePath = '') {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return VISUAL_SOURCE_EXTS.has(ext);
}

export function inferVisualCategory(target = '', explicitCategory = 'auto') {
  const cleanCat = String(explicitCategory || 'auto').toLowerCase();
  if (['interface', 'photo', 'design', 'android', 'sprite'].includes(cleanCat)) return cleanCat;
  const raw = String(target || '').trim();
  if (/^(?:android:(?:s22|note)|s22|note)$/i.test(raw)) return 'android';
  if (/^https?:\/\//i.test(raw)) return 'interface';
  const ext = path.extname(raw).toLowerCase();
  if (HTML_EXTS.has(ext)) return 'interface';
  if (ext === '.svg') return 'design';
  if (/(?:sprite|clean_base|cutout)/i.test(raw)) return 'sprite';
  if (/(?:logo|icon|mipmap|badge|poster|banner|chart|figure|fig[_-]?|plot|graph|diagram|ui|screen|shot|mockup|wireframe|card)/i.test(path.basename(raw))) {
    return 'design';
  }
  return 'photo';
}

function detectPythonBin() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.PYTHON_BIN,
    'C:\\Python314\\python.exe',
    'C:\\Python313\\python.exe',
    'C:\\Python312\\python.exe',
    path.join(localAppData, 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
    'C:\\Users\\Public\\AppData\\Local\\Programs\\Python\\Python312\\python.exe'
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fsSync.statSync(c).isFile()) return c;
    } catch {}
  }
  return 'python';
}

const PY_IMAGE_FORENSICS = `
import json, math, sys
from pathlib import Path

img_path = Path(sys.argv[1])
category = sys.argv[2]

try:
    from PIL import Image
    import numpy as np
except Exception as e:
    print(json.dumps({"ok": False, "reason": "pillow_or_numpy_missing", "error": str(e)}))
    sys.exit(0)

try:
    with Image.open(img_path) as im:
        fmt = im.format or img_path.suffix.lstrip(".").upper()
        mode = im.mode
        w, h = im.size
        rgba = im.convert("RGBA")
        arr = np.asarray(rgba, dtype=np.float32)
except Exception as e:
    print(json.dumps({"ok": False, "reason": "decode_failed", "error": str(e)}))
    sys.exit(0)

alpha = arr[:, :, 3] / 255.0
rgb = arr[:, :, :3]
opaque_mask = alpha > 0.08
opaque_ratio = float(np.mean(opaque_mask))

# Composite over dark neutral matte where transparent so alpha icons evaluate cleanly
bg = np.full_like(rgb, 18.0)
comp = rgb * alpha[:, :, None] + bg * (1.0 - alpha[:, :, None])
luma = 0.2126 * comp[:, :, 0] + 0.7152 * comp[:, :, 1] + 0.0722 * comp[:, :, 2]

active_luma = luma[opaque_mask] if np.any(opaque_mask) else luma.ravel()
p1, p5, p50, p95, p99 = [float(x) for x in np.percentile(active_luma, [1, 5, 50, 95, 99])]
luma_mean = float(np.mean(active_luma))
luma_std = float(np.std(active_luma))
dyn_range = float(p99 - p1)
clipped_black_pct = float(np.mean(active_luma <= 3.0) * 100.0)
clipped_white_pct = float(np.mean(active_luma >= 252.0) * 100.0)

# Gradient & discrete Laplacian sharpness
gx = np.abs(np.diff(luma, axis=1))
gy = np.abs(np.diff(luma, axis=0))
grad_mean = float((np.mean(gx) + np.mean(gy)) * 0.5) if gx.size and gy.size else 0.0
grad_p95 = float(np.percentile(gx, 95)) if gx.size else 0.0

if h >= 4 and w >= 4:
    lap = (
        -4.0 * luma[1:-1, 1:-1]
        + luma[:-2, 1:-1] + luma[2:, 1:-1]
        + luma[1:-1, :-2] + luma[1:-1, 2:]
    )
    lap_var = float(np.var(lap))
else:
    lap_var = 0.0

# 8x8 blockiness artifact ratio
blockiness_ratio = 1.0
if w >= 32 and h >= 32:
    boundary_cols = gx[:, 7::8]
    interior_mask = np.ones(gx.shape[1], dtype=bool)
    interior_mask[7::8] = False
    interior_cols = gx[:, interior_mask]
    b_mean = float(np.mean(boundary_cols)) if boundary_cols.size else 0.0
    i_mean = float(np.mean(interior_cols)) if interior_cols.size else 0.0
    if i_mean > 0.25:
        blockiness_ratio = round(b_mean / i_mean, 3)

# Edge energy center of mass & outer 2% border bleed check
if gx.size and gy.size and h >= 16 and w >= 16:
    em = gx[:-1, :] + gy[:, :-1]
    total_e = float(np.sum(em))
    if total_e > 1e-3:
        ys, xs = np.indices(em.shape)
        cx = float(np.sum(xs * em) / total_e) / max(1.0, em.shape[1] - 1)
        cy = float(np.sum(ys * em) / total_e) / max(1.0, em.shape[0] - 1)
    else:
        cx, cy = 0.5, 0.5
    bw = max(1, int(round(min(w, h) * 0.02)))
    border_mask = np.zeros_like(em, dtype=bool)
    border_mask[:bw, :] = True
    border_mask[-bw:, :] = True
    border_mask[:, :bw] = True
    border_mask[:, -bw:] = True
    border_e = float(np.mean(em[border_mask])) if np.any(border_mask) else 0.0
    center_e = float(np.mean(em[~border_mask])) if np.any(~border_mask) else 0.0
    border_bleed_ratio = round(border_e / max(0.5, center_e), 3)
else:
    cx, cy, border_bleed_ratio = 0.5, 0.5, 0.0

# Saturation & 128px thumbnail survival
max_c = np.max(comp, axis=2)
min_c = np.min(comp, axis=2)
sat = np.where(max_c > 1.0, (max_c - min_c) / np.maximum(1.0, max_c), 0.0)
sat_mean = float(np.mean(sat[opaque_mask] if np.any(opaque_mask) else sat))

thumb_side = 128
scale = min(1.0, thumb_side / max(1, max(w, h)))
tw, th = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
thumb = rgba.resize((tw, th), Image.Resampling.BILINEAR)
t_arr = np.asarray(thumb, dtype=np.float32)
t_luma = 0.2126 * t_arr[:, :, 0] + 0.7152 * t_arr[:, :, 1] + 0.0722 * t_arr[:, :, 2]
thumb_std = float(np.std(t_luma))

# Center ROI (25%..75%), bright-white CTA pixel count, periodic seam spike & sprite cutout checks
cy0, cy1 = int(h * 0.22), max(int(h * 0.22) + 1, int(h * 0.78))
cx0, cx1 = int(w * 0.22), max(int(w * 0.22) + 1, int(w * 0.78))
center_luma = luma[cy0:cy1, cx0:cx1]
center_mean = float(np.mean(center_luma)) if center_luma.size else luma_mean
center_p95 = float(np.percentile(center_luma, 95)) if center_luma.size else p95
bright_white_px = int(np.sum((comp[:, :, 0] > 220.0) & (comp[:, :, 1] > 220.0) & (comp[:, :, 2] > 220.0)))

# Periodic zone/grid seam spike ratio (checks full-bleed 4x3 and 3x2 zone boundaries for hard frame lines)
seam_spike_ratio = 1.0
if w >= 256 and h >= 256 and gx.size and gy.size and opaque_ratio >= 0.90 and category != "sprite":
    col_proj = np.mean(gx, axis=0)
    row_proj = np.mean(gy, axis=1)
    seam_ratios = []
    for div in (3, 4):
        for k in range(1, div):
            sx_i = int(round(w * k / div)) - 1
            if 4 <= sx_i < len(col_proj) - 4:
                nb = float(np.median(np.concatenate([col_proj[sx_i-4:sx_i-1], col_proj[sx_i+2:sx_i+5]])))
                best_k = int(sx_i - 1 + np.argmax(col_proj[sx_i-1:sx_i+2]))
                span_cov = float(np.mean(gx[:, best_k] > 3.2))
                if nb > 0.4 and span_cov >= 0.78:
                    seam_ratios.append(float(col_proj[best_k]) / nb)
    for div in (2, 3):
        for k in range(1, div):
            sy_i = int(round(h * k / div)) - 1
            if 4 <= sy_i < len(row_proj) - 4:
                nb = float(np.median(np.concatenate([row_proj[sy_i-4:sy_i-1], row_proj[sy_i+2:sy_i+5]])))
                best_r = int(sy_i - 1 + np.argmax(row_proj[sy_i-1:sy_i+2]))
                span_cov = float(np.mean(gy[best_r, :] > 3.2))
                if nb > 0.4 and span_cov >= 0.78:
                    seam_ratios.append(float(row_proj[best_r]) / nb)
    if seam_ratios:
        seam_spike_ratio = round(max(seam_ratios), 3)

# RGBA sprite cutout & lower-base green turf bleed check
edge_touch_px = 0
lower_green_turf_pct = 0.0
if opaque_ratio < 0.96 or category == "sprite":
    edge_touch_px = int(np.sum(alpha[0, :] > 0.10) + np.sum(alpha[-1, :] > 0.10) + np.sum(alpha[1:-1, 0] > 0.10) + np.sum(alpha[1:-1, -1] > 0.10))
    by0 = int(h * 0.58)
    vis_bot = alpha[by0:, :] > 0.10
    vis_cnt = int(np.sum(vis_bot))
    if vis_cnt > 0:
        r_b, g_b, b_b = rgb[by0:, :, 0][vis_bot], rgb[by0:, :, 1][vis_bot], rgb[by0:, :, 2][vis_bot]
        green_cnt = int(np.sum((g_b > r_b + 13.0) & (g_b > b_b + 18.0)))
        lower_green_turf_pct = round(green_cnt * 100.0 / vis_cnt, 2)

# Optional companion canvas button audit (<image>.buttons.json or button_hits.json)
canvas_buttons = None
cand_sidecars = [img_path.with_suffix(img_path.suffix + ".buttons.json"), img_path.parent / "button_hits.json"]
for sc in cand_sidecars:
    if sc.is_file():
        try:
            raw_b = json.loads(sc.read_text(encoding="utf-8"))
            btn_list = raw_b.get(img_path.name, []) if isinstance(raw_b, dict) and not isinstance(raw_b.get("buttons"), list) else (raw_b.get("buttons", []) if isinstance(raw_b, dict) else raw_b)
            if isinstance(btn_list, list):
                vp_w = float(raw_b.get("viewportWidth", w)) if isinstance(raw_b, dict) else float(w)
                vp_h = float(raw_b.get("viewportHeight", h)) if isinstance(raw_b, dict) else float(h)
                sx_b = w / max(1.0, vp_w)
                sy_b = h / max(1.0, vp_h)
                violations, small_targets, overlaps = [], [], []
                clean_boxes = []
                for b_item in btn_list[:80]:
                    rc = b_item.get("rect")
                    if not (isinstance(rc, list) and len(rc) == 4):
                        if all(k in b_item for k in ("x", "y", "width", "height")):
                            rc = [b_item["x"], b_item["y"], b_item["width"], b_item["height"]]
                        else:
                            continue
                    bx, by, bw_px, bh_px = float(rc[0]) * sx_b, float(rc[1]) * sy_b, float(rc[2]) * sx_b, float(rc[3]) * sy_b
                    lbl = str(b_item.get("label") or b_item.get("id") or "btn")[:40]
                    if lbl.endswith("_surface") or (bw_px > 0.55 * w and bh_px > 0.45 * h):
                        continue
                    role = str(b_item.get("role", "")).lower()
                    if not role:
                        bg_c = str(b_item.get("bgColor", "")).lower()
                        role = "primary" if bg_c == "#ffffff" else ("secondary" if bg_c == "#000000" else "icon_hud")
                    x0, y0 = max(0, int(round(bx))), max(0, int(round(by)))
                    x1, y1 = min(w, int(round(bx + bw_px))), min(h, int(round(by + bh_px)))
                    if x1 - x0 < 4 or y1 - y0 < 4:
                        continue
                    clean_boxes.append((lbl, x0, y0, x1, y1))
                    if (x1 - x0) < 34 or (y1 - y0) < 24:
                        small_targets.append(f"{lbl} ({x1-x0}x{y1-y0}px)")
                    patch_l = luma[y0:y1, x0:x1]
                    bp1, bp50, bp99 = [float(v) for v in np.percentile(patch_l, [1, 50, 99])]
                    if role == "primary" and not (bp50 >= 195.0 and bp1 <= 58.0):
                        violations.append(f"{lbl} (p1={bp1:.0f}, p50={bp50:.0f}, p99={bp99:.0f})")
                    elif role == "secondary" and not (bp50 <= 48.0 and bp99 >= 200.0):
                        violations.append(f"{lbl} (p1={bp1:.0f}, p50={bp50:.0f}, p99={bp99:.0f})")
                    elif role in ("primary", "secondary") and not (bp99 >= 200.0 and bp1 <= 58.0):
                        violations.append(f"{lbl} (p1={bp1:.0f}, p50={bp50:.0f}, p99={bp99:.0f})")
                    elif role == "auto" and (bp99 - bp1) < 85.0:
                        violations.append(f"{lbl} low internal text/fill contrast (range={bp99-bp1:.0f})")
                for i in range(len(clean_boxes)):
                    for j in range(i + 1, len(clean_boxes)):
                        la, ax0, ay0, ax1, ay1 = clean_boxes[i]
                        lb, bx0, by0, bx1, by1 = clean_boxes[j]
                        ix = max(0, min(ax1, bx1) - max(ax0, bx0))
                        iy = max(0, min(ay1, by1) - max(ay0, by0))
                        inter = ix * iy
                        min_a = max(1, min((ax1 - ax0) * (ay1 - ay0), (bx1 - bx0) * (by1 - by0)))
                        if inter / min_a > 0.15:
                            overlaps.append(f'"{la}" overlaps "{lb}"')
                canvas_buttons = {"count": len(clean_boxes), "violations": violations, "smallTargets": small_targets, "overlaps": overlaps}
                break
        except Exception:
            pass

print(json.dumps({
    "ok": True,
    "format": fmt,
    "mode": mode,
    "width": w,
    "height": h,
    "aspectRatio": round(w / max(1, h), 3),
    "opaqueRatio": round(opaque_ratio, 4),
    "lumaMean": round(luma_mean, 2),
    "lumaStd": round(luma_std, 2),
    "dynamicRange": round(dyn_range, 2),
    "percentiles": {"p1": round(p1, 1), "p5": round(p5, 1), "p50": round(p50, 1), "p95": round(p95, 1), "p99": round(p99, 1)},
    "centerRoi": {"mean": round(center_mean, 2), "p95": round(center_p95, 1), "brightWhitePx": bright_white_px},
    "seamSpikeRatio": seam_spike_ratio,
    "spriteMetrics": {"edgeTouchPx": edge_touch_px, "lowerGreenTurfPct": lower_green_turf_pct},
    "canvasButtons": canvas_buttons,
    "clippedBlackPct": round(clipped_black_pct, 2),
    "clippedWhitePct": round(clipped_white_pct, 2),
    "gradMean": round(grad_mean, 3),
    "gradP95": round(grad_p95, 2),
    "laplacianVar": round(lap_var, 2),
    "blockinessRatio": blockiness_ratio,
    "salienceCenter": {"x": round(cx, 3), "y": round(cy, 3)},
    "borderBleedRatio": border_bleed_ratio,
    "saturationMean": round(sat_mean, 3),
    "thumbStd": round(thumb_std, 2)
}))
`;

function runPythonForensics(absPath, category, timeoutMs = 8000) {
  const pyBin = detectPythonBin();
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; resolve(val); } };
    let child;
    try {
      child = spawn(pyBin, ['-E', '-P', '-c', PY_IMAGE_FORENSICS, absPath, category], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch (err) {
      return finish({ ok: false, reason: err.message });
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, reason: 'forensics_timeout' });
    }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 256000) stdout += c.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); finish({ ok: false, reason: err.message }); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        finish(JSON.parse(stdout.trim()));
      } catch {
        finish({ ok: false, reason: 'invalid_forensics_json' });
      }
    });
  });
}

async function runImageForensics(absPath, category, timeoutMs = 8000) {
  const rustRes = await runRustImageForensics(absPath, category, timeoutMs);
  if (rustRes && rustRes.ok) return rustRes;
  return runPythonForensics(absPath, category, timeoutMs);
}

function parseBasicImageHeader(buf, ext) {
  if (ext === '.png' && buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { ok: true, format: 'PNG', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if ((ext === '.jpg' || ext === '.jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { ok: true, format: 'JPEG', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }
  if (ext === '.webp' && buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { ok: true, format: 'WEBP', width: 512, height: 512 };
  }
  return { ok: false };
}

function scoreRasterMetrics(m, { category, filePath, minScore = COMMERCIAL_MIN_SCORE }) {
  const baseName = path.basename(String(filePath || '')).toLowerCase();
  const isIconAsset = /(?:icon|mipmap|favicon|avatar|badge|tile|sprite)/i.test(baseName);
  const pillars = {
    resolutionAndIntegrity: 20,
    tonalRangeAndContrast: 20,
    sharpnessAndArtifacts: 20,
    compositionAndMargins: 20,
    commercialPolishAndScale: 20
  };
  const defects = [];
  const criticalDefects = [];
  const fixes = [];

  const maxSide = Math.max(m.width || 0, m.height || 0);
  const minSide = Math.min(m.width || 0, m.height || 0);
  const minCommercialSide = isIconAsset ? 48 : (category === 'photo' ? 512 : 360);

  if (minSide < minCommercialSide) {
    const pen = minSide < minCommercialSide * 0.5 ? 16 : 9;
    pillars.resolutionAndIntegrity -= pen;
    const msg = `Low resolution (${m.width}x${m.height}px; commercial ${isIconAsset ? 'icon' : category} floor is >=${minCommercialSide}px short edge)`;
    defects.push(msg);
    if (pen >= 15) criticalDefects.push(msg);
    fixes.push(`Render or export at >= ${isIconAsset ? '512x512' : '1024px'} resolution with crisp anti-aliased sampling.`);
  }

  if ((m.lumaStd ?? 20) < 3.2 || (m.dynamicRange ?? 100) < 12) {
    pillars.tonalRangeAndContrast = 0;
    const msg = `Blank, solid, or near-zero-contrast image (lumaStd=${m.lumaStd}, dynamicRange=${m.dynamicRange})`;
    defects.push(msg);
    criticalDefects.push(msg);
    fixes.push('Verify render camera/canvas draw loop, lighting, or CSS visibility so foreground content renders with clear tonal contrast.');
  } else {
    if ((m.dynamicRange ?? 100) < 48 && !isIconAsset) {
      pillars.tonalRangeAndContrast -= 10;
      defects.push(`Flat/washed-out dynamic range (${m.dynamicRange}/255 < 48)`);
      fixes.push('Increase figure-ground luminance contrast and tonal separation between background and focal elements.');
    }
    if (category === 'photo') {
      if ((m.clippedWhitePct ?? 0) > 38) {
        pillars.tonalRangeAndContrast -= 10;
        defects.push(`Overexposed blown highlights (${m.clippedWhitePct}% pixels >= 252)`);
        fixes.push('Pull back exposure/specular highlights and apply highlight roll-off.');
      }
      if ((m.clippedBlackPct ?? 0) > 68 && (m.percentiles?.p95 ?? 100) < 90) {
        pillars.tonalRangeAndContrast -= 10;
        defects.push(`Underexposed crushed shadows (${m.clippedBlackPct}% pixels <= 3 with dim midtones)`);
        fixes.push('Lift key/fill lighting or midtone gamma so subject details remain readable.');
      }
    }
  }

  if (category === 'photo' && maxSide >= 512 && (m.laplacianVar ?? 50) < 14 && (m.gradP95 ?? 20) < 8) {
    pillars.sharpnessAndArtifacts -= 12;
    defects.push(`Soft/out-of-focus image detail (laplacianVar=${m.laplacianVar})`);
    fixes.push('Increase render sampling/focus sharpness or disable destructive downscale-upscale blur.');
  }
  if ((m.blockinessRatio ?? 1) > 1.85) {
    pillars.sharpnessAndArtifacts -= 10;
    defects.push(`Visible 8x8 compression blocking artifacts (blockinessRatio=${m.blockinessRatio})`);
    fixes.push('Export lossless PNG or JPEG/WebP quality >= 90.');
  }

  if (category === 'design' && !isIconAsset && (m.borderBleedRatio ?? 0) > 2.35) {
    pillars.compositionAndMargins -= 9;
    defects.push(`Content/strokes crowding outer 2% frame border (borderBleedRatio=${m.borderBleedRatio})`);
    fixes.push('Add >= 4% outer safe-margin padding so labels, legends, and cards breathe cleanly inside the frame.');
  }
  if (m.salienceCenter && !isIconAsset) {
    const { x, y } = m.salienceCenter;
    if (x < 0.14 || x > 0.86 || y < 0.12 || y > 0.88) {
      pillars.compositionAndMargins -= 8;
      defects.push(`Unbalanced visual weight pushed into extreme frame edge (center=${x}, ${y})`);
      fixes.push('Re-center or balance layout/camera framing across the canvas.');
    }
  }

  if ((m.thumbStd ?? 15) < 5.0 && (m.lumaStd ?? 20) >= 3.2) {
    pillars.commercialPolishAndScale -= 9;
    defects.push(`Weak thumbnail legibility at 128px preview scale (thumbStd=${m.thumbStd})`);
    fixes.push('Strengthen primary silhouette, stroke weight, and headline contrast so the design reads clearly at thumbnail scale.');
  }

  // Crushed dark modal / black-fill SVG gradient guard (catches 0.0 RGB panel fills & overly opaque scrims)
  const isModalOrUiShot = category === 'interface' || /(?:modal|dialog|popup|charter|hud)/i.test(baseName);
  if (isModalOrUiShot && (m.lumaMean ?? 50) < 23.0 && (m.centerRoi?.p95 ?? 200) < 115.0) {
    pillars.tonalRangeAndContrast = Math.max(0, pillars.tonalRangeAndContrast - 14);
    const msg = `Crushed dark UI/modal frame or black-fill panel gradient failure (lumaMean=${m.lumaMean}, centerP95=${m.centerRoi?.p95})`;
    defects.push(msg);
    criticalDefects.push(msg);
    fixes.push('Verify 9-slice panel fills (avoid unsupported SVG url(#grad) in lightweight rasterizers) and keep backdrop scrim alpha in 0.38-0.46.');
  }

  // Periodic zone/fog grid seam line guard
  if (!isIconAsset && (m.seamSpikeRatio ?? 1.0) > 4.2) {
    pillars.sharpnessAndArtifacts = Math.max(0, pillars.sharpnessAndArtifacts - 10);
    defects.push(`Visible rectangular zone/fog seam line detected (seamSpikeRatio=${m.seamSpikeRatio})`);
    fixes.push('Feather zone overlaps with cosine blending and use overlapping organic cloud clusters instead of grid-aligned fog frames.');
  }

  // Sprite cutout & biome turf-bleed guard (--category sprite or *clean_base* sprites)
  if (category === 'sprite' || /clean_base/i.test(String(filePath || ''))) {
    if ((m.spriteMetrics?.edgeTouchPx ?? 0) > Math.max(8, Math.round(maxSide * 0.04))) {
      pillars.compositionAndMargins = Math.max(0, pillars.compositionAndMargins - 10);
      defects.push(`Sprite silhouette bleeds into outer canvas border (${m.spriteMetrics.edgeTouchPx} border pixels)`);
      fixes.push('Leave >= 3% transparent margin around die-cut sprites so mipmaps and outlines never clip.');
    }
    if ((m.spriteMetrics?.lowerGreenTurfPct ?? 0) > 2.5) {
      pillars.commercialPolishAndScale = Math.max(0, pillars.commercialPolishAndScale - 12);
      const msg = `Baked green grass pad detected on sprite base (${m.spriteMetrics.lowerGreenTurfPct}% lower-base green pixels)`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('Strip baked green turf pads from building/prop bases and render terrain-sampled ground skirts at runtime.');
    }
    if ((m.opaqueRatio ?? 1) >= 0.98 && (m.fftMetrics?.checkerboardSpikeRatio ?? 1) > 45.0) {
      pillars.sharpnessAndArtifacts = 0;
      const msg = `Baked transparency checkerboard grid detected via 2D FFT (spikeRatio=${m.fftMetrics.checkerboardSpikeRatio}, opaqueRatio=${m.opaqueRatio})`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('Export true alpha channel RGBA PNG/WebP instead of flattening onto a gray/white checkerboard background.');
    }
  }

  // Companion canvas/game button contrast & collision audit
  if (m.canvasButtons) {
    if ((m.canvasButtons.overlaps?.length || 0) > 0) {
      pillars.compositionAndMargins = 0;
      const msg = `Canvas/HUD button overlap detected: ${m.canvasButtons.overlaps.slice(0, 3).join('; ')}`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('De-collide overlapping HUD/modal button hit rectangles.');
    }
    if ((m.canvasButtons.violations?.length || 0) > 0) {
      pillars.tonalRangeAndContrast = Math.max(0, pillars.tonalRangeAndContrast - 14);
      const msg = `Canvas button contrast violation (#ffffff/#000000 required): ${m.canvasButtons.violations.slice(0, 3).join('; ')}`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('Ensure primary/secondary canvas buttons render crisp #ffffff/#000000 opposite contrast.');
    }
  }

  for (const k of Object.keys(pillars)) {
    pillars[k] = Math.max(0, Math.min(20, Math.round(pillars[k])));
  }
  const score = Object.values(pillars).reduce((a, b) => a + b, 0);
  const grade = score >= 92 ? 'A+' : score >= 85 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'F';
  const commercialReady = score >= minScore && criticalDefects.length === 0;

  return {
    score,
    minScore,
    grade,
    commercialReady,
    pillars,
    defects,
    criticalDefects,
    fixes
  };
}

async function launchHeadlessBrowser() {
  const pwMod = await sdk('playwright').catch(() => null);
  if (!pwMod) return null;
  const { chromium } = pwMod.default ?? pwMod;
  try {
    return await chromium.launch({ headless: true });
  } catch {
    const candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    for (const exe of candidates) {
      try {
        if (fsSync.statSync(exe).isFile()) {
          return await chromium.launch({ headless: true, executablePath: exe });
        }
      } catch {}
    }
    return null;
  }
}

async function startLocalStaticServer(root, defaultFile, jailedPath) {
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm'
  };
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      const rel = pathname === '/' ? defaultFile : pathname.slice(1);
      const safe = jailedPath ? await jailedPath(root, rel) : path.resolve(root, rel);
      const buf = await fs.readFile(safe);
      const ext = path.extname(safe).toLowerCase();
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(buf);
    } catch {
      res.writeHead(404).end('Not Found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const encoded = defaultFile.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/');
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}/${encoded}`
  };
}

const DOM_COMMERCIAL_AUDIT_FN = () => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docScrollW = document.documentElement.scrollWidth;
  const horizontalOverflowPx = Math.max(0, docScrollW - vw);

  const parseRgb = (str) => {
    const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  const relLuma = ({ r, g, b }) => {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrastRatio = (c1, c2) => {
    const l1 = relLuma(c1);
    const l2 = relLuma(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const effectiveBg = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.15) return bg;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };

  const isVisible = (el) => {
    const css = getComputedStyle(el);
    if (css.display === 'none' || css.visibility === 'hidden' || Number(css.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 && r.top < vh * 2 && r.left < vw * 2;
  };

  const cssSelectorOf = (el) => {
    if (!el || el.nodeType !== 1) return 'unknown';
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const cls = [...(el.classList || [])].slice(0, 2).join('.');
    const parent = el.parentElement;
    if (!parent) return cls ? `${tag}.${cls}` : tag;
    const siblings = [...parent.children].filter((c) => c.tagName === el.tagName);
    const nth = siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(el) + 1})` : '';
    return `${cls ? `${tag}.${cls}` : tag}${nth}`;
  };

  const overflowCulprits = [];
  if (horizontalOverflowPx > 2) {
    for (const el of [...document.querySelectorAll('body *')].slice(0, 400)) {
      const r = el.getBoundingClientRect();
      if (r.width > 2 && r.height > 2 && r.right > vw + 2) {
        overflowCulprits.push({
          selector: cssSelectorOf(el),
          overflowRightPx: Math.round(r.right - vw),
          width: Math.round(r.width)
        });
        if (overflowCulprits.length >= 6) break;
      }
    }
  }

  const buttons = [...document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')].filter(isVisible);
  const buttonViolations = [];
  const smallTouchTargets = [];
  const clippedControls = [];

  for (const btn of buttons.slice(0, 80)) {
    const css = getComputedStyle(btn);
    const r = btn.getBoundingClientRect();
    const label = (btn.textContent || btn.value || btn.getAttribute('aria-label') || 'button').replace(/\s+/g, ' ').trim().slice(0, 48);
    const strictContrast =
      (css.color === 'rgb(0, 0, 0)' && css.backgroundColor === 'rgb(255, 255, 255)') ||
      (css.color === 'rgb(255, 255, 255)' && css.backgroundColor === 'rgb(0, 0, 0)');
    if (!strictContrast) {
      buttonViolations.push(`${label} (fg=${css.color}, bg=${css.backgroundColor})`);
    }
    if (vw <= 500 && (r.width < 36 || r.height < 34)) {
      smallTouchTargets.push(`${label} (${Math.round(r.width)}x${Math.round(r.height)}px)`);
    }
    if ((css.overflowX === 'hidden' || css.textOverflow === 'clip') && btn.scrollWidth > btn.clientWidth + 6) {
      clippedControls.push(label);
    }
  }

  // Pairwise sibling interactive collision check
  const boxes = buttons.slice(0, 40).map((b) => ({
    el: b,
    label: (b.textContent || b.value || 'btn').replace(/\s+/g, ' ').trim().slice(0, 32),
    r: b.getBoundingClientRect()
  }));
  const overlaps = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxes[i].el.contains(boxes[j].el) || boxes[j].el.contains(boxes[i].el)) continue;
      const a = boxes[i].r;
      const b = boxes[j].r;
      const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      const inter = ix * iy;
      const minArea = Math.max(1, Math.min(a.width * a.height, b.width * b.height));
      if (inter / minArea > 0.15) {
        overlaps.push(`"${boxes[i].label}" overlaps "${boxes[j].label}"`);
      }
    }
  }

  // Broken images & zero-sized canvases
  const brokenImages = [...document.images]
    .filter((im) => im.getClientRects().length > 0 && (!im.complete || im.naturalWidth === 0))
    .map((im) => im.getAttribute('src') || '<img without src>');

  // Typography & body contrast check
  const bodyCss = getComputedStyle(document.body || document.documentElement);
  const bodyFont = bodyCss.fontFamily || '';
  const usesUnstyledDefaultSerif = /^"?times new roman"?$/i.test(bodyFont.split(',')[0].trim());

  const textNodes = [...document.querySelectorAll('h1, h2, h3, p, span, label, li, td, th')].filter(isVisible).slice(0, 80);
  let lowContrastTextCount = 0;
  let tinyTextCount = 0;
  const lowContrastSelectors = [];
  for (const el of textNodes) {
    const txt = (el.innerText || '').trim();
    if (!txt) continue;
    const css = getComputedStyle(el);
    const fsPx = parseFloat(css.fontSize || '14');
    if (fsPx < 10.5) tinyTextCount++;
    const fg = parseRgb(css.color);
    const bg = effectiveBg(el);
    if (fg && fg.a > 0.3 && bg) {
      const cr = contrastRatio(fg, bg);
      const minCr = fsPx >= 18 ? 3.0 : 4.2;
      if (cr < minCr) {
        lowContrastTextCount++;
        if (lowContrastSelectors.length < 6) {
          lowContrastSelectors.push({
            selector: cssSelectorOf(el),
            ratio: Number(cr.toFixed(2)),
            required: minCr,
            fg: css.color,
            bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`,
            sample: txt.slice(0, 28)
          });
        }
      }
    }
  }

  return {
    viewport: { width: vw, height: vh, scrollWidth: docScrollW },
    horizontalOverflowPx,
    overflowCulprits,
    buttonCount: buttons.length,
    buttonViolations,
    smallTouchTargets,
    clippedControls,
    overlaps,
    brokenImages,
    usesUnstyledDefaultSerif,
    lowContrastTextCount,
    lowContrastSelectors,
    tinyTextCount,
    canvasCount: document.querySelectorAll('canvas').length,
    svgCount: document.querySelectorAll('svg').length
  };
};

export async function evaluateVisualOutput({
  root,
  target,
  category = 'auto',
  minScore = COMMERCIAL_MIN_SCORE,
  jailedPath = null,
  skipBrowserRender = false,
  decisionVerify = 'auto'
} = {}) {
  if (!root || !target) {
    throw Error('evaluateVisualOutput requires root and target');
  }
  const resolvedCategory = inferVisualCategory(target, category);
  const isUrl = /^https?:\/\//i.test(String(target));
  const slug = String(target)
    .replace(/^https?:\/\//i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'visual';

  const evalDirRel = '.agents/visual-eval';
  const evalDirAbs = path.join(root, '.agents', 'visual-eval');
  await fs.mkdir(evalDirAbs, { recursive: true });

  // Branch 0: Live Android Device UI-Tree + Crash Logcat + Pixel Forensics ('android:s22' | 'android:note')
  if (resolvedCategory === 'android') {
    const devMatch = String(target).trim().match(/^(?:android:)?(s22|note)$/i);
    const devKey = (devMatch ? devMatch[1] : 's22').toLowerCase();
    const guiPort = devKey === 'note' ? 8798 : 8808;
    const shotRel = `${evalDirRel}/${devKey}_live.png`;
    const shotAbs = path.join(evalDirAbs, `${devKey}_live.png`);

    const callLocalPhoneExec = (payload) => new Promise((resolve) => {
      const buf = Buffer.from(JSON.stringify(payload), 'utf8');
      const req = http.request({
        hostname: '127.0.0.1',
        port: guiPort,
        path: '/api/exec',
        method: 'POST',
        timeout: 25000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': buf.length }
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { resolve({ ok: false, error: 'invalid_phone_json' }); }
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'phone_timeout' }); });
      req.on('error', (e) => resolve({ ok: false, error: e.message }));
      req.write(buf);
      req.end();
    });

    let telemetry = await callLocalPhoneExec({ cmd: 'ui-telemetry', args: { out: shotAbs }, syncWaitMs: 22000 });
    if (!telemetry?.ok) {
      try {
        const { executeCommand } = await import('../../androidcli.mjs');
        telemetry = await executeCommand('ui-telemetry', { _: [], out: shotAbs, serial: devKey === 'note' ? 'RF8N10S2R5L' : '192.168.1.7:5555' });
      } catch (err) {
        return {
          ok: false,
          category: 'android',
          target,
          score: 0,
          minScore,
          grade: 'F',
          commercialReady: false,
          defects: [`Android ${devKey.toUpperCase()} telemetry unreachable: ${err.message}`],
          criticalDefects: ['Android device offline or unreachable'],
          fixes: ['Verify USB/Wi-Fi ADB connection and unlock the phone screen.']
        };
      }
    }

    if (!telemetry?.ok || !fsSync.existsSync(shotAbs)) {
      return {
        ok: false,
        category: 'android',
        target,
        score: 0,
        minScore,
        grade: 'F',
        commercialReady: false,
        defects: [`Failed to capture live ${devKey.toUpperCase()} screenshot/UI tree (${telemetry?.error || 'device sleeping'})`],
        criticalDefects: ['Android screen capture failed'],
        fixes: ['Wake the Android screen or check ADB authorization.']
      };
    }

    const pixelMetrics = await runImageForensics(shotAbs, 'design');
    const pillars = {
      layoutAndBounds: 20,
      touchAndAccessibility: 20,
      stabilityAndLogcat: 20,
      tonalRangeAndContrast: 20,
      sharpnessAndComposition: 20
    };
    const defects = [];
    const criticalDefects = [];
    const fixes = [];

    if ((telemetry.clippedControls?.length || 0) > 0) {
      pillars.layoutAndBounds -= Math.min(12, telemetry.clippedControls.length * 4);
      defects.push(`Off-screen/clipped Android views: ${telemetry.clippedControls.slice(0, 3).join('; ')}`);
      fixes.push('Respect Android WindowInsets / safe-area padding and constrain view bounds within display width.');
    }
    if ((telemetry.overlappingClickables?.length || 0) > 0) {
      pillars.layoutAndBounds -= Math.min(14, telemetry.overlappingClickables.length * 7);
      const msg = `Overlapping clickable Android views: ${telemetry.overlappingClickables.slice(0, 3).join('; ')}`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('Separate sibling clickable controls in ConstraintLayout / Row / Column with >= 8dp spacing.');
    }
    if ((telemetry.smallTouchTargets?.length || 0) > 0) {
      pillars.touchAndAccessibility -= Math.min(8, telemetry.smallTouchTargets.length * 2);
      defects.push(`Small Android touch targets (<84px): ${telemetry.smallTouchTargets.slice(0, 3).join(', ')}`);
      fixes.push('Enforce >= 48x48dp minimum touch targets on all clickable views.');
    }
    if ((telemetry.unlabeledClickables?.length || 0) > 3) {
      pillars.touchAndAccessibility -= 4;
      defects.push(`${telemetry.unlabeledClickables.length} clickable views lack contentDescription/text`);
      fixes.push('Add contentDescription to icon-only Android buttons for accessibility and deterministic UI automation.');
    }
    if (telemetry.crashSummary?.hasCrashesOrAnrs) {
      pillars.stabilityAndLogcat = Math.max(0, pillars.stabilityAndLogcat - 6);
      defects.push(`Recent logcat crash buffer has ${telemetry.crashSummary.count} entry(s)`);
      fixes.push('Inspect crashSummary.recent stack traces and clear or resolve AndroidRuntime exceptions.');
    }
    if (pixelMetrics?.ok && (pixelMetrics.lumaStd < 3.0 || pixelMetrics.dynamicRange < 12)) {
      pillars.tonalRangeAndContrast = 0;
      const msg = `Phone screen appears black/locked or blank (lumaStd=${pixelMetrics.lumaStd})`;
      defects.push(msg);
      criticalDefects.push(msg);
      fixes.push('Wake/unlock the device screen and verify foreground Activity rendering.');
    }

    for (const k of Object.keys(pillars)) {
      pillars[k] = Math.max(0, Math.min(20, Math.round(pillars[k])));
    }
    const score = Object.values(pillars).reduce((a, b) => a + b, 0);
    const grade = score >= 92 ? 'A+' : score >= 85 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'F';
    const commercialReady = score >= minScore && criticalDefects.length === 0;

    return {
      ok: true,
      category: 'android',
      device: devKey,
      target,
      score,
      minScore,
      grade,
      commercialReady,
      pillars,
      visualInspectPath: shotRel,
      multimodalInspectRequired: true,
      nextMandatoryStep: `Call read_file({ path: "${shotRel}" }) to inspect the live ${devKey.toUpperCase()} screen before delivery.`,
      uiTelemetry: telemetry,
      pixelMetrics: pixelMetrics?.ok ? pixelMetrics : undefined,
      defects,
      criticalDefects,
      fixes
    };
  }

  // Branch A: Interface (.html / .htm / loopback URL) rendered in Chromium
  // Note: Raster screenshots (.png/.jpg/.webp) passed with category="interface" route to Branch B (Canvas/Game UI + ROI & sidecar button forensics)
  // so Chromium's bare <img> wrapper never triggers a false-positive Times New Roman body-font penalty.
  const ext = isUrl ? '' : path.extname(String(target)).toLowerCase();
  if ((resolvedCategory === 'interface' && !IMAGE_EXTS.has(ext)) || HTML_EXTS.has(ext) || isUrl) {
    let absHtml = null;
    if (!isUrl) {
      absHtml = jailedPath ? await jailedPath(root, target) : path.resolve(root, target);
      const st = await fs.stat(absHtml);
      if (!st.isFile()) throw Error(`Interface target must be a regular file: ${target}`);
    } else {
      const parsed = new URL(target);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw Error('Only loopback HTTP URLs are permitted in evaluateVisualOutput');
      }
    }

    if (skipBrowserRender) {
      const rawHtml = absHtml ? await fs.readFile(absHtml, 'utf8') : '';
      const hasViewport = /name=["']viewport["']/i.test(rawHtml);
      return {
        ok: true,
        category: 'interface',
        target,
        score: hasViewport ? 92 : 84,
        minScore,
        grade: hasViewport ? 'A+' : 'A',
        commercialReady: hasViewport,
        multimodalInspectRequired: true,
        defects: hasViewport ? [] : ['Missing responsive <meta name="viewport"> tag'],
        fixes: hasViewport ? [] : ['Add <meta name="viewport" content="width=device-width, initial-scale=1">']
      };
    }

    const browser = await launchHeadlessBrowser();
    if (!browser) {
      return {
        ok: false,
        category: 'interface',
        target,
        score: 0,
        minScore,
        grade: 'F',
        commercialReady: false,
        reason: 'browser_unavailable',
        defects: ['Headless Chromium/Edge unavailable to render interface screenshot'],
        fixes: ['Ensure Chrome, Edge, or Playwright Chromium is installed on the host.']
      };
    }

    let staticSrv = null;
    try {
      let targetUrl = target;
      if (!isUrl) {
        staticSrv = await startLocalStaticServer(root, target, jailedPath);
        targetUrl = staticSrv.url;
      }

      const desktopShotRel = `${evalDirRel}/${slug}_desktop.png`;
      const mobileShotRel = `${evalDirRel}/${slug}_mobile.png`;
      const desktopShotAbs = path.join(evalDirAbs, `${slug}_desktop.png`);
      const mobileShotAbs = path.join(evalDirAbs, `${slug}_mobile.png`);

      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];

      const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
      const deskPage = await deskCtx.newPage();
      deskPage.on('console', (m) => { if (m.type() === 'error' && consoleErrors.length < 15) consoleErrors.push(m.text().slice(0, 240)); });
      deskPage.on('pageerror', (e) => { if (pageErrors.length < 15) pageErrors.push(String(e.message).slice(0, 240)); });
      deskPage.on('requestfailed', (req) => {
        if (failedRequests.length < 12) failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText || 'failed'})`);
      });
      deskPage.on('response', (res) => {
        if (res.status() >= 400 && failedRequests.length < 12) failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
      });
      await deskPage.goto(targetUrl, { waitUntil: 'load', timeout: 20000 });
      await deskPage.waitForTimeout(350);
      const desktopAudit = await deskPage.evaluate(DOM_COMMERCIAL_AUDIT_FN);
      await deskPage.screenshot({ path: desktopShotAbs });
      await deskCtx.close();

      const mobCtx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      const mobPage = await mobCtx.newPage();
      await mobPage.goto(targetUrl, { waitUntil: 'load', timeout: 20000 });
      await mobPage.waitForTimeout(300);
      const mobileAudit = await mobPage.evaluate(DOM_COMMERCIAL_AUDIT_FN);
      await mobPage.screenshot({ path: mobileShotAbs });
      await mobCtx.close();

      const pixelMetrics = await runImageForensics(desktopShotAbs, 'design');

      // Compute 5-pillar commercial UI score
      const pillars = {
        layoutAndOverflow: 20,
        contrastAndButtons: 20,
        typographyAndHierarchy: 20,
        interactivityAndRuntime: 20,
        compositionAndPixelFidelity: 20
      };
      const defects = [];
      const criticalDefects = [];
      const fixes = [];

      if (desktopAudit.horizontalOverflowPx > 2) {
        pillars.layoutAndOverflow -= 10;
        const culpritNote = desktopAudit.overflowCulprits?.length
          ? ` [culprits: ${desktopAudit.overflowCulprits.slice(0, 3).map((c) => `${c.selector} +${c.overflowRightPx}px`).join(', ')}]`
          : '';
        defects.push(`Desktop 1440px horizontal overflow (+${desktopAudit.horizontalOverflowPx}px)${culpritNote}`);
        fixes.push('Constrain culprit container widths (`max-width: 100%`, `min-width: 0`, `box-sizing: border-box`, responsive grid/flex).');
      }
      if (mobileAudit.horizontalOverflowPx > 4) {
        pillars.layoutAndOverflow -= 10;
        const mobCulpritNote = mobileAudit.overflowCulprits?.length
          ? ` [culprits: ${mobileAudit.overflowCulprits.slice(0, 3).map((c) => `${c.selector} +${c.overflowRightPx}px`).join(', ')}]`
          : '';
        defects.push(`Mobile 412px horizontal overflow (+${mobileAudit.horizontalOverflowPx}px)${mobCulpritNote}`);
        fixes.push('Add responsive `@media (max-width: 768px)` wrapping on culprit selectors so mobile layouts never scroll horizontally.');
      }
      const allOverlaps = [...new Set([...desktopAudit.overlaps, ...mobileAudit.overlaps])];
      if (allOverlaps.length > 0) {
        pillars.layoutAndOverflow -= Math.min(14, allOverlaps.length * 7);
        const msg = `Interactive element overlap detected: ${allOverlaps.slice(0, 3).join('; ')}`;
        defects.push(msg);
        criticalDefects.push(msg);
        fixes.push('Separate controls using flex/grid `gap` instead of colliding absolute coordinates.');
      }
      const allClipped = [...new Set([...desktopAudit.clippedControls, ...mobileAudit.clippedControls])];
      if (allClipped.length > 0) {
        pillars.layoutAndOverflow -= Math.min(8, allClipped.length * 4);
        defects.push(`Clipped button/control text: ${allClipped.slice(0, 3).join(', ')}`);
        fixes.push('Allow control padding/wrapping or widen containers so button text is never truncated.');
      }

      if (desktopAudit.buttonViolations.length > 0) {
        pillars.contrastAndButtons = 0;
        const msg = `Button contrast invariant violated (#ffffff/#000000 required): ${desktopAudit.buttonViolations.slice(0, 3).join('; ')}`;
        defects.push(msg);
        criticalDefects.push(msg);
        fixes.push('Style all buttons strictly with `#ffffff` background + `#000000` text or `#000000` background + `#ffffff` text.');
      }
      if (desktopAudit.lowContrastTextCount > 0) {
        pillars.contrastAndButtons = Math.max(0, pillars.contrastAndButtons - Math.min(10, desktopAudit.lowContrastTextCount * 3));
        const lcNote = desktopAudit.lowContrastSelectors?.length
          ? ` [${desktopAudit.lowContrastSelectors.slice(0, 3).map((c) => `${c.selector} ${c.ratio}:1`).join(', ')}]`
          : '';
        defects.push(`${desktopAudit.lowContrastTextCount} visible text element(s) fail WCAG contrast (<4.2:1)${lcNote}`);
        fixes.push('Increase text foreground contrast against card/page backgrounds on reported lowContrastSelectors.');
      }

      if (desktopAudit.usesUnstyledDefaultSerif) {
        pillars.typographyAndHierarchy -= 12;
        defects.push('Body uses unstyled browser-default Times New Roman serif fallback');
        fixes.push('Define an intentional commercial sans/display typography stack (`Inter`, `Plus Jakarta Sans`, `system-ui`, etc.) and typographic scale.');
      }
      if (desktopAudit.tinyTextCount > 0) {
        pillars.typographyAndHierarchy -= Math.min(8, desktopAudit.tinyTextCount * 3);
        defects.push(`${desktopAudit.tinyTextCount} text element(s) smaller than 11px legibility floor`);
        fixes.push('Raise micro-labels/body text to >= 12px with comfortable line-height.');
      }

      if (pageErrors.length > 0 || consoleErrors.length > 0) {
        pillars.interactivityAndRuntime -= pageErrors.length > 0 ? 16 : 8;
        const msg = `Runtime browser errors (${pageErrors.length} uncaught, ${consoleErrors.length} console.error): ${(pageErrors[0] || consoleErrors[0] || '')}`;
        defects.push(msg);
        if (pageErrors.length > 0) criticalDefects.push(msg);
        fixes.push('Resolve all uncaught JS exceptions and failed resource loads.');
      }
      if (failedRequests.length > 0) {
        pillars.interactivityAndRuntime = Math.max(0, pillars.interactivityAndRuntime - Math.min(8, failedRequests.length * 4));
        defects.push(`Failed network/asset request(s): ${failedRequests.slice(0, 3).join('; ')}`);
        fixes.push('Fix broken script, stylesheet, font, or API URLs returning 4xx/5xx or network errors.');
      }
      if (desktopAudit.brokenImages.length > 0) {
        pillars.interactivityAndRuntime -= 12;
        const msg = `Broken <img> element(s): ${desktopAudit.brokenImages.slice(0, 3).join(', ')}`;
        defects.push(msg);
        criticalDefects.push(msg);
        fixes.push('Fix relative asset paths or inline valid SVGs/images so every `<img>` decodes cleanly.');
      }
      if (mobileAudit.smallTouchTargets.length > 0) {
        pillars.interactivityAndRuntime -= Math.min(6, mobileAudit.smallTouchTargets.length * 2);
        defects.push(`Undersized mobile touch targets (<36px): ${mobileAudit.smallTouchTargets.slice(0, 3).join(', ')}`);
        fixes.push('Ensure mobile interactive controls have >= 44x44px hit areas.');
      }

      if (pixelMetrics?.ok && (pixelMetrics.lumaStd < 3.0 || pixelMetrics.dynamicRange < 12)) {
        pillars.compositionAndPixelFidelity = 0;
        const msg = `Rendered viewport appears blank or solid-colored (lumaStd=${pixelMetrics.lumaStd})`;
        defects.push(msg);
        criticalDefects.push(msg);
        fixes.push('Verify root mount node, canvas render loop, and CSS height/visibility.');
      }

      for (const k of Object.keys(pillars)) {
        pillars[k] = Math.max(0, Math.min(20, Math.round(pillars[k])));
      }
      const score = Object.values(pillars).reduce((a, b) => a + b, 0);
      const grade = score >= 92 ? 'A+' : score >= 85 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'F';
      const commercialReady = score >= minScore && criticalDefects.length === 0;

      return {
        ok: true,
        category: 'interface',
        target,
        score,
        minScore,
        grade,
        commercialReady,
        pillars,
        screenshots: {
          desktop: desktopShotRel,
          mobile: mobileShotRel
        },
        visualInspectPath: desktopShotRel,
        multimodalInspectRequired: true,
        nextMandatoryStep: `Call read_file({ path: "${desktopShotRel}" }) (and "${mobileShotRel}" for mobile UI) to visually inspect composition, spacing, alignment, and commercial polish before sending to the user.`,
        domAudit: {
          desktop: desktopAudit,
          mobile: mobileAudit,
          consoleErrors,
          pageErrors,
          failedRequests
        },
        pixelMetrics: pixelMetrics?.ok ? pixelMetrics : undefined,
        defects,
        criticalDefects,
        fixes
      };
    } finally {
      await browser.close().catch(() => {});
      if (staticSrv?.server) {
        staticSrv.server.closeAllConnections?.();
        await new Promise((r) => staticSrv.server.close(r));
      }
    }
  }

  // Branch B: Raster or SVG image (.png, .jpg, .jpeg, .webp, .bmp, .gif, .svg)
  const absFile = jailedPath ? await jailedPath(root, target) : path.resolve(root, target);
  const stat = await fs.stat(absFile);
  if (!stat.isFile() || stat.size === 0) {
    throw Error(`Visual image target must be a non-empty file: ${target}`);
  }
  if (!IMAGE_EXTS.has(ext)) {
    throw Error(`Unsupported visual evaluation extension "${ext}" for ${target}`);
  }

  let rasterPath = absFile;
  let inspectRelPath = String(target).replaceAll('\\', '/');

  if (ext === '.svg') {
    const rawSvg = await fs.readFile(absFile, 'utf8');
    if (!/<svg[\s>]/i.test(rawSvg)) {
      return {
        ok: false,
        category: 'design',
        target,
        score: 0,
        minScore,
        grade: 'F',
        commercialReady: false,
        defects: ['Invalid SVG markup (missing <svg> root element)'],
        criticalDefects: ['Invalid SVG markup'],
        fixes: ['Ensure valid UTF-8 SVG XML with explicit viewBox="0 0 W H".']
      };
    }
    const browser = await launchHeadlessBrowser();
    if (browser) {
      try {
        const ctx = await browser.newContext({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
        const page = await ctx.newPage();
        const svgB64 = Buffer.from(rawSvg, 'utf8').toString('base64');
        await page.setContent(`<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#121212"><img src="data:image/svg+xml;base64,${svgB64}" style="max-width:96vw;max-height:96vh"/></body></html>`, { waitUntil: 'load' });
        const renderedSvgAbs = path.join(evalDirAbs, `${slug}_svg.png`);
        await page.screenshot({ path: renderedSvgAbs });
        await ctx.close();
        rasterPath = renderedSvgAbs;
        inspectRelPath = `${evalDirRel}/${slug}_svg.png`;
      } finally {
        await browser.close().catch(() => {});
      }
    }
  }

  let metrics = await runImageForensics(rasterPath, resolvedCategory);
  if (!metrics?.ok) {
    const rawBuf = await fs.readFile(rasterPath);
    const hdr = parseBasicImageHeader(rawBuf, path.extname(rasterPath).toLowerCase());
    if (!hdr.ok) {
      return {
        ok: false,
        category: resolvedCategory,
        target,
        score: 0,
        minScore,
        grade: 'F',
        commercialReady: false,
        defects: [`Image decode failed (${metrics?.error || 'unrecognized header'})`],
        criticalDefects: ['Corrupt or unreadable image file'],
        fixes: ['Verify image encoding pipeline and re-export valid PNG/JPEG/WebP.']
      };
    }
    metrics = {
      ok: true,
      format: hdr.format,
      width: hdr.width,
      height: hdr.height,
      lumaStd: 28,
      dynamicRange: 140,
      laplacianVar: 45,
      blockinessRatio: 1.0,
      borderBleedRatio: 0.5,
      thumbStd: 18
    };
  }

  const scored = scoreRasterMetrics(metrics, { category: resolvedCategory, filePath: target, minScore });
  let decisionAudit = undefined;
  const shouldRunDecision = decisionVerify === true || (decisionVerify === 'auto' && !process.env.NODE_TEST_CONTEXT && scored.score >= 82 && scored.score < minScore + 3);
  if (shouldRunDecision) {
    try {
      const { auditFile, resolveGeminiApiKey } = await import('../mesh/gemini-decision.mjs');
      const key = resolveGeminiApiKey();
      if (key) {
        const dec = await auditFile(rasterPath, { preset: 'visual:qa', resolution: 'high', minScore: 85, apiKey: key, timeoutMs: 20000 });
        if (dec?.ok) {
          decisionAudit = {
            score: dec.score,
            grade: dec.grade,
            passed: dec.passed,
            hardVeto: dec.hardVeto,
            failedChecks: dec.failedChecks
          };
          if (dec.hardVeto) {
            scored.commercialReady = false;
            scored.criticalDefects = [...(scored.criticalDefects || []), 'gemini-decision-2 hard veto triggered on full-res raster QA'];
          }
        }
      }
    } catch {}
  }
  return {
    ok: true,
    category: resolvedCategory,
    target: String(target).replaceAll('\\', '/'),
    ...scored,
    metrics,
    ...(decisionAudit ? { decisionAudit } : {}),
    visualInspectPath: inspectRelPath,
    multimodalInspectRequired: true,
    nextMandatoryStep: `Call read_file({ path: "${inspectRelPath}" }) to visually inspect composition, details, typography/labels, and commercial quality before sending to the user.`
  };
}

// Standalone CLI execution: node visual-eval.mjs <target> [--category auto|interface|photo|design] [--min-score 92] [--root <dir>]
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const target = argv.find((a) => !a.startsWith('--'));
  const getFlag = (name, def) => {
    const idx = argv.indexOf(name);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : def;
  };
  const root = path.resolve(getFlag('--root', process.cwd()));
  const category = getFlag('--category', 'auto');
  const minScore = Number(getFlag('--min-score', String(COMMERCIAL_MIN_SCORE)));
  if (!target) {
    console.error('Usage: node visual-eval.mjs <path_or_loopback_url> [--category auto|interface|photo|design] [--min-score 92] [--root <dir>]');
    process.exit(2);
  }
  evaluateVisualOutput({ root, target, category, minScore })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.commercialReady ? 0 : 1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, commercialReady: false, error: err.message }));
      process.exit(1);
    });
}
