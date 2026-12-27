#!/usr/bin/env python3
"""
blender_blueprint_renderer.py — Pure-NumPy 1920x1440 4-View Orthographic + 3/4 Clay Blueprint Renderer.

Renders Front (-Y), Right (+X), Top (+Z), and 3/4 Isometric (38 deg / 26 deg) studio clay views
with Z-buffer rasterization, Set-of-Mark object badges, Z=0.00m ground datum, coral-crimson
topological defect highlighting, and amber BVH interpenetration highlighting without OpenGL or PIL.
"""
from __future__ import annotations

import math
from pathlib import Path
import struct
import time
from typing import Any
import zlib

import numpy as np

OBJ_PALETTE: tuple[tuple[int, int, int], ...] = (
    (96, 178, 229),   # Studio Sky Clay
    (112, 204, 176),  # Mint Ceramic
    (224, 182, 118),  # Warm Sandstone
    (178, 148, 232),  # Lavender Clay
    (138, 206, 132),  # Sage Clay
    (232, 152, 124),  # Terracotta
)

_BADGE_COLORS: tuple[tuple[int, int, int], ...] = (
    (14, 116, 144),
    (29, 78, 216),
    (180, 83, 9),
    (109, 40, 217),
    (4, 120, 87),
    (190, 24, 93),
)

_FONT_5X7: dict[str, tuple[str, ...]] = {
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01111", "10000", "10000", "10000", "10000", "10000", "01111"),
    "D": ("11110", "10001", "10001", "10001", "10001", "10001", "11110"),
    "E": ("11111", "10000", "10000", "11110", "10000", "10000", "11111"),
    "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
    "G": ("01111", "10000", "10000", "10011", "10001", "10001", "01111"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("01110", "00100", "00100", "00100", "00100", "00100", "01110"),
    "J": ("00001", "00001", "00001", "00001", "10001", "10001", "01110"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10101", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "Q": ("01110", "10001", "10001", "10001", "10101", "10010", "01101"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "V": ("10001", "10001", "10001", "10001", "10001", "01010", "00100"),
    "W": ("10001", "10001", "10001", "10101", "10101", "11011", "10001"),
    "X": ("10001", "10001", "01010", "00100", "01010", "10001", "10001"),
    "Y": ("10001", "10001", "01010", "00100", "00100", "00100", "00100"),
    "Z": ("11111", "00001", "00010", "00100", "01000", "10000", "11111"),
    "0": ("01110", "10011", "10101", "10101", "11001", "10001", "01110"),
    "1": ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    "2": ("01110", "10001", "00001", "00110", "01000", "10000", "11111"),
    "3": ("11110", "00001", "00001", "01110", "00001", "00001", "11110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
    "5": ("11111", "10000", "11110", "00001", "00001", "10001", "01110"),
    "6": ("01110", "10000", "11110", "10001", "10001", "10001", "01110"),
    "7": ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    "8": ("01110", "10001", "10001", "01110", "10001", "10001", "01110"),
    "9": ("01110", "10001", "10001", "01111", "00001", "00001", "01110"),
    ".": ("00000", "00000", "00000", "00000", "00000", "01100", "01100"),
    ",": ("00000", "00000", "00000", "00000", "00110", "00100", "01000"),
    ":": ("00000", "00110", "00110", "00000", "00110", "00110", "00000"),
    "-": ("00000", "00000", "00000", "11111", "00000", "00000", "00000"),
    "_": ("00000", "00000", "00000", "00000", "00000", "00000", "11111"),
    "+": ("00000", "00100", "00100", "11111", "00100", "00100", "00000"),
    "=": ("00000", "00000", "11111", "00000", "11111", "00000", "00000"),
    "/": ("00001", "00010", "00100", "01000", "10000", "00000", "00000"),
    "%": ("11001", "11010", "00100", "01000", "10110", "00110", "00000"),
    "[": ("01110", "01000", "01000", "01000", "01000", "01000", "01110"),
    "]": ("01110", "00010", "00010", "00010", "00010", "00010", "01110"),
    "(": ("00010", "00100", "01000", "01000", "01000", "00100", "00010"),
    ")": ("01000", "00100", "00010", "00010", "00010", "00100", "01000"),
    "|": ("00100", "00100", "00100", "00100", "00100", "00100", "00100"),
    " ": ("00000", "00000", "00000", "00000", "00000", "00000", "00000"),
}


def _encode_png_rgb(img: np.ndarray) -> bytes:
    """Encode HxWx3 uint8 RGB ndarray to valid PNG bytes using stdlib zlib."""
    h, w, _ = img.shape
    raw_rows = np.empty((h, w * 3 + 1), dtype=np.uint8)
    raw_rows[:, 0] = 0
    raw_rows[:, 1:] = img.reshape(h, w * 3)
    compressed = zlib.compress(raw_rows.tobytes(), level=6)

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", compressed) + _chunk(b"IEND", b"")


def _draw_rect(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, color: tuple[int, int, int]) -> None:
    h, w, _ = img.shape
    xa, xb = max(0, min(w, x0)), max(0, min(w, x1))
    ya, yb = max(0, min(h, y0)), max(0, min(h, y1))
    if xb > xa and yb > ya:
        img[ya:yb, xa:xb] = color


def _draw_line(
    img: np.ndarray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    color: tuple[int, int, int],
    thickness: int = 1,
) -> None:
    h, w, _ = img.shape
    dx = x1 - x0
    dy = y1 - y0
    steps = int(max(abs(dx), abs(dy)))
    if steps <= 0:
        ix, iy = int(round(x0)), int(round(y0))
        if 0 <= ix < w and 0 <= iy < h:
            img[iy, ix] = color
        return
    steps = min(steps, 4000)
    t = np.linspace(0.0, 1.0, steps + 1, dtype=np.float32)
    xs = np.rint(x0 + dx * t).astype(np.int32)
    ys = np.rint(y0 + dy * t).astype(np.int32)
    for ox in range(-(thickness // 2), thickness - (thickness // 2)):
        for oy in range(-(thickness // 2), thickness - (thickness // 2)):
            px = xs + ox
            py = ys + oy
            mask = (px >= 0) & (px < w) & (py >= 0) & (py < h)
            img[py[mask], px[mask]] = color


def _draw_text(
    img: np.ndarray,
    text: str,
    x: int,
    y: int,
    color: tuple[int, int, int] = (248, 250, 252),
    scale: int = 2,
) -> int:
    h, w, _ = img.shape
    cx = x
    for ch in text.upper():
        glyph = _FONT_5X7.get(ch, _FONT_5X7[" "])
        for ry, row in enumerate(glyph):
            for rx, bit in enumerate(row):
                if bit == "1":
                    px0 = cx + rx * scale
                    py0 = y + ry * scale
                    px1 = min(w, px0 + scale)
                    py1 = min(h, py0 + scale)
                    if px0 >= 0 and py0 >= 0 and px1 > px0 and py1 > py0:
                        img[py0:py1, px0:px1] = color
        cx += 6 * scale
    return cx


def _project_vertices(coords: np.ndarray, view_kind: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    x = coords[:, 0]
    y = coords[:, 1]
    z = coords[:, 2]
    if view_kind == "front":
        return x, z, -y
    if view_kind == "right":
        return y, z, x
    if view_kind == "top":
        return x, -y, z
    az = math.radians(38.0)
    el = math.radians(26.0)
    ca, sa = math.cos(az), math.sin(az)
    ce, se = math.cos(el), math.sin(el)
    u = ca * x + sa * y
    fwd = -sa * x + ca * y
    v = -se * fwd + ce * z
    depth = -ce * fwd - se * z
    return u, v, depth


def _view_normal(normals: np.ndarray, view_kind: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    nx = normals[:, 0]
    ny = normals[:, 1]
    nz = normals[:, 2]
    if view_kind == "front":
        return nx, nz, -ny
    if view_kind == "right":
        return ny, nz, nx
    if view_kind == "top":
        return nx, -ny, nz
    az = math.radians(38.0)
    el = math.radians(26.0)
    ca, sa = math.cos(az), math.sin(az)
    ce, se = math.cos(el), math.sin(el)
    nu = ca * nx + sa * ny
    nfwd = -sa * nx + ca * ny
    nv = -se * nfwd + ce * nz
    nd = -ce * nfwd - se * nz
    return nu, nv, nd


def render_4view_blueprint_sheet(
    out_path: str,
    report: dict[str, Any],
    render_items: list[dict[str, Any]],
    width: int = 1920,
    height: int = 1440,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    header_h = 92
    img = np.zeros((height, width, 3), dtype=np.uint8)

    _draw_rect(img, 0, 0, width, header_h, (24, 33, 50))
    _draw_rect(img, 0, header_h - 3, width, header_h, (56, 189, 248))

    status_ok = bool(report.get("passed"))
    badge_bg = (5, 150, 105) if status_ok else (220, 38, 38)
    badge_txt = f"QA PASS {report.get('score', 0):.1f}/100" if status_ok else f"DEFECTS {report.get('score', 0):.1f}/100"
    _draw_rect(img, 26, 18, 365, 74, badge_bg)
    _draw_text(img, badge_txt, 39, 36, (255, 255, 255), scale=3)

    sb = report.get("sceneBounds") or {}
    dims = sb.get("dimensions") or [0.0, 0.0, 0.0]
    min_z = sb.get("sceneMinZ", 0.0)
    title_line = (
        f"BLENDER 3D CO-PILOT | OBJS:{report.get('meshCount', 0)} "
        f"TRIS:{report.get('totalTriangles', 0)} "
        f"DIM:{dims[0]:.2f}X{dims[1]:.2f}X{dims[2]:.2f}M "
        f"MIN_Z:{min_z:+.3f}M"
    )
    _draw_text(img, title_line, 386, 22, (241, 245, 249), scale=2)

    pen_cnt = len(report.get("spatialRelations", {}).get("penetratingPairs", []))
    flt_cnt = len(report.get("spatialRelations", {}).get("floatingObjects", []))
    nm_cnt = sum(o.get("nonManifoldEdges", 0) for o in report.get("objects", []))
    ob_cnt = sum(o.get("openBoundaryEdges", 0) for o in report.get("objects", []))
    sub_line = (
        f"NON-MANIFOLD:{nm_cnt}  OPEN-EDGES:{ob_cnt}  "
        f"BVH-CLIPS:{pen_cnt}  FLOATING:{flt_cnt}  "
        f"[RED=TOPO DEFECT  AMBER=BVH CLIP]"
    )
    _draw_text(img, sub_line, 386, 54, (186, 204, 226), scale=2)

    panel_w = width // 2
    panel_h = (height - header_h) // 2
    panels = [
        ("front", "1. FRONT ELEVATION (-Y ORTHO)", 0, header_h),
        ("right", "2. RIGHT ELEVATION (+X ORTHO)", panel_w, header_h),
        ("top", "3. TOP PLAN (+Z ORTHO)", 0, header_h + panel_h),
        ("iso", "4. 3/4 STUDIO CLAY + DEFECTS (ISO 38/26)", panel_w, header_h + panel_h),
    ]

    all_pts = [it["coords"] for it in render_items if len(it["coords"]) > 0]
    joined_pts = np.vstack(all_pts) if all_pts else np.array([[-0.5, -0.5, 0.0], [0.5, 0.5, 1.0]], dtype=np.float32)

    body_h = max(1, height - header_h)
    for vkind, vtitle, px0, py0 in panels:
        pw, ph = panel_w, panel_h
        tile = np.zeros((ph, pw, 3), dtype=np.uint8)

        g0 = (py0 - header_h) / float(body_h)
        g1 = (py0 + ph - header_h) / float(body_h)
        grad_y = np.linspace(g0, g1, ph, dtype=np.float32)[:, None]
        gx_idx = (px0 + np.arange(pw, dtype=np.uint32))[None, :]
        gy_idx = (py0 + np.arange(ph, dtype=np.uint32))[:, None]
        grain = (((gx_idx * np.uint32(73) + gy_idx * np.uint32(151) + (gx_idx * gy_idx) * np.uint32(19)) % np.uint32(5)).astype(np.float32) - 2.0) * 0.85
        tile[:, :, 0] = np.clip(np.rint(36.0 + 26.0 * grad_y + grain), 0, 255).astype(np.uint8)
        tile[:, :, 1] = np.clip(np.rint(46.0 + 32.0 * grad_y + grain), 0, 255).astype(np.uint8)
        tile[:, :, 2] = np.clip(np.rint(64.0 + 42.0 * grad_y + grain), 0, 255).astype(np.uint8)

        gx_mask = ((px0 + np.arange(pw)) % 53) == 27
        gy_mask = ((py0 + np.arange(ph)) % 53) == 27
        tile[gy_mask, :, :] = np.clip(tile[gy_mask, :, :].astype(np.int16) + 9, 0, 255).astype(np.uint8)
        tile[:, gx_mask, :] = np.clip(tile[:, gx_mask, :].astype(np.int16) + 9, 0, 255).astype(np.uint8)

        fx0, fy0, fx1, fy1 = 11, 11, pw - 13, ph - 11
        tile[fy0, fx0 : fx1 + 1] = (72, 92, 122)
        tile[fy1, fx0 : fx1 + 1] = (72, 92, 122)
        tile[fy0 : fy1 + 1, fx0] = (72, 92, 122)
        tile[fy0 : fy1 + 1, fx1] = (72, 92, 122)

        u_all, v_all, _ = _project_vertices(joined_pts, vkind)
        if vkind in ("front", "right"):
            vmin_f = min(float(v_all.min()), 0.0)
            vmax_f = max(float(v_all.max()), 0.05)
        else:
            vmin_f = float(v_all.min())
            vmax_f = float(v_all.max())
        umin_f, umax_f = float(u_all.min()), float(u_all.max())

        span_u = max(1e-3, umax_f - umin_f)
        span_v = max(1e-3, vmax_f - vmin_f)
        margin = 0.74
        scale_px = min((pw * margin) / span_u, ((ph - 44) * margin) / span_v)
        cu = 0.5 * (umin_f + umax_f)
        cv = 0.5 * (vmin_f + vmax_f)
        cx_px = pw * 0.5 + 2.3
        cy_px = 42 + (ph - 42) * 0.52

        def to_screen(u_arr: np.ndarray, v_arr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
            return cx_px + (u_arr - cu) * scale_px, cy_px - (v_arr - cv) * scale_px

        if vkind in ("front", "right"):
            _, gy_arr = to_screen(np.array([0.0], dtype=np.float32), np.array([0.0], dtype=np.float32))
            gy = int(round(float(gy_arr[0])))
            g_col = (52, 211, 153) if abs(min_z) <= 0.015 else (251, 191, 36)
            _draw_line(tile, 28, gy, pw - 28, gy, g_col, thickness=2)
            _draw_text(tile, "Z=0.00M GROUND", 34, max(44, gy - 18), g_col, scale=2)
        elif vkind == "top":
            ax_x, ax_y = to_screen(np.array([0.0], dtype=np.float32), np.array([0.0], dtype=np.float32))
            ix0, iy0 = int(round(float(ax_x[0]))), int(round(float(ax_y[0])))
            _draw_line(tile, 28, iy0, pw - 28, iy0, (94, 129, 172), thickness=1)
            _draw_line(tile, ix0, 44, ix0, ph - 20, (94, 129, 172), thickness=1)

        zbuf = np.full((ph, pw), -1e30, dtype=np.float32)
        total_scene_tris = max(1, sum(len(it["tris"]) for it in render_items))
        tri_stride = max(1, total_scene_tris // 18000)
        badge_anchors: list[tuple[int, str, int, int, tuple[int, int, int]]] = []

        for idx_it, item in enumerate(render_items):
            coords = item["coords"]
            tris = item["tris"]
            if len(coords) == 0 or len(tris) == 0:
                continue
            u_v, v_v, d_v = _project_vertices(coords, vkind)
            sx_v, sy_v = to_screen(u_v, v_v)

            bcx = int(np.clip(round(float(sx_v.mean())), 40, pw - 160))
            bcy = int(np.clip(round(float(sy_v.min()) - 22), 48, ph - 32))
            badge_anchors.append((item["markId"], item["name"], bcx, bcy, _BADGE_COLORS[idx_it % len(_BADGE_COLORS)]))

            nu, nv, nd = _view_normal(item["triNormals"], vkind)
            n_len = np.maximum(1e-6, np.sqrt(nu * nu + nv * nv + nd * nd))
            nu /= n_len
            nv /= n_len
            nd /= n_len
            key_dot = np.clip(0.46 * nu + 0.54 * nv + 0.70 * np.abs(nd), 0.0, 1.0)
            rim_dot = np.power(np.clip(1.0 - np.abs(nd), 0.0, 1.0), 2.2) * 0.28
            lit = np.clip(0.28 + 0.68 * key_dot + rim_dot, 0.20, 1.12)

            base_r, base_g, base_b = item["color"]
            bad_faces = item["badFaces"]
            pen_faces = item["penetratingFaces"]
            orig_faces = item["triFaceOrig"]

            for ti in range(0, len(tris), tri_stride):
                i0, i1, i2 = int(tris[ti, 0]), int(tris[ti, 1]), int(tris[ti, 2])
                x0f, y0f, z0f = float(sx_v[i0]), float(sy_v[i0]), float(d_v[i0])
                x1f, y1f, z1f = float(sx_v[i1]), float(sy_v[i1]), float(d_v[i1])
                x2f, y2f, z2f = float(sx_v[i2]), float(sy_v[i2]), float(d_v[i2])

                min_x = max(0, int(math.floor(min(x0f, x1f, x2f))))
                max_x = min(pw - 1, int(math.ceil(max(x0f, x1f, x2f))))
                min_y = max(40, int(math.floor(min(y0f, y1f, y2f))))
                max_y = min(ph - 1, int(math.ceil(max(y0f, y1f, y2f))))
                if min_x > max_x or min_y > max_y:
                    continue

                denom = (y1f - y2f) * (x0f - x2f) + (x2f - x1f) * (y0f - y2f)
                if abs(denom) < 0.25:
                    continue
                inv_d = 1.0 / denom

                orig_f = orig_faces[ti]
                shade = float(lit[ti])
                if orig_f in bad_faces:
                    cr, cg, cb = 244, 63, 94
                elif orig_f in pen_faces:
                    cr, cg, cb = 245, 158, 11
                else:
                    cr = int(min(255, round(base_r * shade + 24 * shade)))
                    cg = int(min(255, round(base_g * shade + 24 * shade)))
                    cb = int(min(255, round(base_b * shade + 26 * shade)))

                xs = np.arange(min_x, max_x + 1, dtype=np.float32)[None, :] + 0.5
                ys = np.arange(min_y, max_y + 1, dtype=np.float32)[:, None] + 0.5
                w0 = ((y1f - y2f) * (xs - x2f) + (x2f - x1f) * (ys - y2f)) * inv_d
                w1 = ((y2f - y0f) * (xs - x2f) + (x0f - x2f) * (ys - y2f)) * inv_d
                w2 = 1.0 - w0 - w1
                inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
                if not inside.any():
                    continue
                z_interp = w0 * z0f + w1 * z1f + w2 * z2f
                z_slice = zbuf[min_y : max_y + 1, min_x : max_x + 1]
                vis = inside & (z_interp > z_slice)
                if vis.any():
                    z_slice[vis] = z_interp[vis]
                    t_slice = tile[min_y : max_y + 1, min_x : max_x + 1]
                    t_slice[vis] = (cr, cg, cb)

            for ev0, ev1, ekind in item["featureEdges"]:
                if ekind == 1:
                    ecol, ethick = (251, 113, 133), 2
                elif ekind == 2:
                    ecol, ethick = (251, 191, 36), 2
                else:
                    ecol, ethick = (226, 232, 240), 1
                _draw_line(tile, float(sx_v[ev0]), float(sy_v[ev0]), float(sx_v[ev1]), float(sy_v[ev1]), ecol, thickness=ethick)

        title_w = min(pw - 36, len(vtitle) * 12 + 28)
        _draw_rect(tile, 18, 14, 18 + title_w, 46, (20, 28, 42))
        _draw_text(tile, vtitle, 28, 22, (241, 245, 249), scale=2)

        used_boxes: list[tuple[int, int, int, int]] = []
        for mid, mname, bx, by, bcol in badge_anchors:
            label = f"[{mid}] {mname[:12]}"
            bw = len(label) * 12 + 12
            bh = 22
            cur_y = by
            for _ in range(5):
                if any(not (bx + bw < ux0 or bx > ux1 or cur_y + bh < uy0 or cur_y > uy1) for ux0, uy0, ux1, uy1 in used_boxes):
                    cur_y = min(ph - bh - 14, cur_y + bh + 4)
                else:
                    break
            used_boxes.append((bx, cur_y, bx + bw, cur_y + bh))
            _draw_rect(tile, bx, cur_y, bx + bw, cur_y + bh, bcol)
            _draw_text(tile, label, bx + 6, cur_y + 4, (255, 255, 255), scale=2)

        img[py0 : py0 + ph, px0 : px0 + pw] = tile

    out_p = Path(out_path).resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)
    png_bytes = _encode_png_rgb(img)
    out_p.write_bytes(png_bytes)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "ok": True,
        "path": str(out_p),
        "width": width,
        "height": height,
        "bytes": len(png_bytes),
        "renderMs": elapsed_ms,
    }
