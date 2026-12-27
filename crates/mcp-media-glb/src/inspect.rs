//! Fast Native Artifact Structural & 3D Topology Auditor (.png, .jpg, .webp, .exe, .glb).
//! Uses a compile-time 4x256 Slice-by-4 IEEE 802.3 CRC32 table (~4 GB/s) and zero-copy
//! glTF 2.0 binary accessor slicing with half-edge manifold watertightness verification.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use crate::json::{parse_json, push_json_str, JsonVal};

const fn build_crc32_tables() -> [[u32; 256]; 4] {
    let mut tables = [[0u32; 256]; 4];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut b = 0;
        while b < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            b += 1;
        }
        tables[0][i] = crc;
        i += 1;
    }
    let mut t = 1usize;
    while t < 4 {
        let mut j = 0usize;
        while j < 256 {
            let prev = tables[t - 1][j];
            tables[t][j] = (prev >> 8) ^ tables[0][(prev & 0xFF) as usize];
            j += 1;
        }
        t += 1;
    }
    tables
}

static CRC32_SLICE4: [[u32; 256]; 4] = build_crc32_tables();

pub fn crc32_fast(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    let mut chunks = bytes.chunks_exact(4);
    for c in &mut chunks {
        let word = u32::from_le_bytes([c[0], c[1], c[2], c[3]]) ^ crc;
        crc = CRC32_SLICE4[3][(word & 0xFF) as usize]
            ^ CRC32_SLICE4[2][((word >> 8) & 0xFF) as usize]
            ^ CRC32_SLICE4[1][((word >> 16) & 0xFF) as usize]
            ^ CRC32_SLICE4[0][((word >> 24) & 0xFF) as usize];
    }
    for &b in chunks.remainder() {
        crc = (crc >> 8) ^ CRC32_SLICE4[0][((crc ^ (b as u32)) & 0xFF) as usize];
    }
    !crc
}

fn round5(v: f64) -> f64 {
    (v * 100_000.0).round() / 100_000.0
}

pub fn inspect_png_bytes(data: &[u8]) -> Result<(u32, u32), String> {
    if data.len() < 8 || &data[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("Invalid PNG signature".to_string());
    }
    let mut offset = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut idat = false;
    let mut ended = false;
    let mut count = 0usize;

    while offset < data.len() {
        if offset + 12 > data.len() {
            return Err("Truncated PNG chunk".to_string());
        }
        let length = u32::from_be_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]) as usize;
        let chunk_type = &data[offset + 4..offset + 8];
        let end = offset
            .checked_add(12)
            .and_then(|v| v.checked_add(length))
            .ok_or_else(|| "PNG chunk exceeds file size".to_string())?;
        if end > data.len() {
            return Err("PNG chunk exceeds file size".to_string());
        }
        let actual_crc = crc32_fast(&data[offset + 4..end - 4]);
        let expected_crc = u32::from_be_bytes([data[end - 4], data[end - 3], data[end - 2], data[end - 1]]);
        if actual_crc != expected_crc {
            return Err("PNG chunk CRC mismatch".to_string());
        }
        if count == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return Err("PNG requires leading IHDR".to_string());
            }
            width = u32::from_be_bytes([
                data[offset + 8],
                data[offset + 9],
                data[offset + 10],
                data[offset + 11],
            ]);
            height = u32::from_be_bytes([
                data[offset + 12],
                data[offset + 13],
                data[offset + 14],
                data[offset + 15],
            ]);
            if width == 0 || height == 0 {
                return Err("Invalid PNG dimensions".to_string());
            }
        }
        count += 1;
        if chunk_type == b"IDAT" {
            idat = true;
        }
        if chunk_type == b"IEND" {
            if length != 0 || end != data.len() {
                return Err("Invalid PNG IEND".to_string());
            }
            ended = true;
        }
        offset = end;
    }

    if !(idat && ended) {
        return Err("PNG requires IDAT and IEND".to_string());
    }
    Ok((width, height))
}

#[derive(Debug, Clone)]
pub struct GlbTopologySummary {
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub primitive_count: usize,
    pub node_count: usize,
    pub material_count: usize,
    pub texture_count: usize,
    pub animation_count: usize,
    pub skin_count: usize,
    pub unique_edges: usize,
    pub open_boundary_edges: usize,
    pub non_manifold_edges: usize,
    pub winding_flip_edges: usize,
    pub degenerate_triangles: usize,
    pub degenerate_ratio: f64,
    pub non_finite_vertices: usize,
    pub non_finite_normals: usize,
    pub unnormalized_normals: usize,
    pub uv_out_of_unit_range: usize,
    pub oob_indices: usize,
    pub is_watertight_manifold: bool,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub extent: [f64; 3],
    pub diagonal: f64,
}

#[derive(Debug, Clone)]
pub struct GlbInspection {
    pub chunks: usize,
    pub meshes: usize,
    pub scenes: usize,
    pub topology: GlbTopologySummary,
}

struct BufferViewMeta {
    byte_offset: usize,
    byte_length: usize,
    byte_stride: Option<usize>,
}

struct AccessorMeta {
    buffer_view: Option<usize>,
    byte_offset: usize,
    component_type: usize,
    count: usize,
    acc_type: String,
}

fn read_f32_le(slice: &[u8], off: usize) -> f32 {
    f32::from_le_bytes([slice[off], slice[off + 1], slice[off + 2], slice[off + 3]])
}

#[inline]
fn canon_f32_bits(v: f32) -> u32 {
    if v == 0.0 {
        0
    } else {
        v.to_bits()
    }
}

fn audit_glb_topology(doc: &JsonVal, bin_opt: Option<&[u8]>) -> Result<GlbTopologySummary, String> {
    let meshes = doc.get_arr("meshes").unwrap_or(&[]);
    let nodes = doc.get_arr("nodes").unwrap_or(&[]);
    let materials = doc.get_arr("materials").unwrap_or(&[]);
    let textures = doc.get_arr("textures").unwrap_or(&[]);
    let animations = doc.get_arr("animations").unwrap_or(&[]);
    let skins = doc.get_arr("skins").unwrap_or(&[]);
    let raw_views = doc.get_arr("bufferViews").unwrap_or(&[]);
    let raw_accs = doc.get_arr("accessors").unwrap_or(&[]);

    let mut views: Vec<BufferViewMeta> = Vec::with_capacity(raw_views.len());
    for v in raw_views {
        views.push(BufferViewMeta {
            byte_offset: v.get_safe_usize("byteOffset").unwrap_or(0),
            byte_length: v.get_safe_usize("byteLength").unwrap_or(0),
            byte_stride: v.get_safe_usize("byteStride"),
        });
    }

    let mut accs: Vec<AccessorMeta> = Vec::with_capacity(raw_accs.len());
    for a in raw_accs {
        accs.push(AccessorMeta {
            buffer_view: a.get_safe_usize("bufferView"),
            byte_offset: a.get_safe_usize("byteOffset").unwrap_or(0),
            component_type: a.get_safe_usize("componentType").unwrap_or(0),
            count: a.get_safe_usize("count").unwrap_or(0),
            acc_type: a.get_str("type").unwrap_or("").to_string(),
        });
    }

    let bin = bin_opt.unwrap_or(&[]);
    let mut total_vertices = 0usize;
    let mut total_triangles = 0usize;
    let mut primitive_count = 0usize;
    let mut degenerate_triangles = 0usize;
    let mut non_finite_vertices = 0usize;
    let mut non_finite_normals = 0usize;
    let mut unnormalized_normals = 0usize;
    let mut uv_out_of_unit_range = 0usize;
    let mut oob_indices = 0usize;

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;

    let mut edges: Vec<(u64, i8)> = Vec::new();
    const MAX_MANIFOLD_EDGES: usize = 1_500_000;

    for mesh in meshes {
        let prims = mesh.get_arr("primitives").unwrap_or(&[]);
        for prim in prims {
            primitive_count += 1;
            let mode = prim.get_safe_usize("mode").unwrap_or(4);
            let attrs = match prim.get("attributes") {
                Some(a) => a,
                None => continue,
            };
            let pos_acc_idx = match attrs.get_safe_usize("POSITION") {
                Some(idx) if idx < accs.len() => idx,
                _ => continue,
            };
            let pos_acc = &accs[pos_acc_idx];
            if pos_acc.component_type != 5126 || pos_acc.acc_type != "VEC3" || pos_acc.count == 0 {
                continue;
            }
            let pos_bv_idx = match pos_acc.buffer_view {
                Some(i) if i < views.len() => i,
                _ => return Err("GLB POSITION accessor references invalid bufferView".to_string()),
            };
            let pos_bv = &views[pos_bv_idx];
            let pos_stride = pos_bv.byte_stride.unwrap_or(12);
            if pos_stride < 12 {
                return Err("GLB POSITION bufferView stride smaller than 12 bytes".to_string());
            }
            let pos_base = pos_bv
                .byte_offset
                .checked_add(pos_acc.byte_offset)
                .ok_or_else(|| "GLB POSITION accessor byte offset overflow".to_string())?;
            let pos_last_end = pos_base
                .checked_add((pos_acc.count - 1).saturating_mul(pos_stride))
                .and_then(|v| v.checked_add(12))
                .ok_or_else(|| "GLB POSITION accessor span overflow".to_string())?;
            if pos_last_end > bin.len() || pos_acc.byte_offset + (pos_acc.count - 1) * pos_stride + 12 > pos_bv.byte_length {
                return Err("GLB POSITION accessor exceeds bufferView bounds".to_string());
            }

            let base_vertex_offset = total_vertices as u32;
            let mut local_positions: Vec<[f32; 3]> = Vec::with_capacity(pos_acc.count);
            let mut local_welded_ids: Vec<u32> = Vec::with_capacity(pos_acc.count);
            let mut pos_weld_map: HashMap<[u32; 3], u32> = HashMap::with_capacity(pos_acc.count);
            let mut next_welded_id: u32 = base_vertex_offset;
            for vi in 0..pos_acc.count {
                let off = pos_base + vi * pos_stride;
                let px = read_f32_le(bin, off);
                let py = read_f32_le(bin, off + 4);
                let pz = read_f32_le(bin, off + 8);
                if !(px.is_finite() && py.is_finite() && pz.is_finite()) {
                    non_finite_vertices += 1;
                    let wid = next_welded_id;
                    next_welded_id += 1;
                    local_welded_ids.push(wid);
                } else {
                    let (dx, dy, dz) = (px as f64, py as f64, pz as f64);
                    if dx < min_x { min_x = dx; }
                    if dy < min_y { min_y = dy; }
                    if dz < min_z { min_z = dz; }
                    if dx > max_x { max_x = dx; }
                    if dy > max_y { max_y = dy; }
                    if dz > max_z { max_z = dz; }
                    let key = [canon_f32_bits(px), canon_f32_bits(py), canon_f32_bits(pz)];
                    let wid = *pos_weld_map.entry(key).or_insert_with(|| {
                        let id = next_welded_id;
                        next_welded_id += 1;
                        id
                    });
                    local_welded_ids.push(wid);
                }
                local_positions.push([px, py, pz]);
            }
            total_vertices += pos_acc.count;

            // Optional NORMAL check
            if let Some(norm_idx) = attrs.get_safe_usize("NORMAL") {
                if norm_idx < accs.len() {
                    let n_acc = &accs[norm_idx];
                    if n_acc.component_type == 5126 && n_acc.acc_type == "VEC3" && n_acc.count > 0 {
                        if let Some(nbv_i) = n_acc.buffer_view {
                            if nbv_i < views.len() {
                                let nbv = &views[nbv_i];
                                let n_stride = nbv.byte_stride.unwrap_or(12).max(12);
                                let n_base = nbv.byte_offset + n_acc.byte_offset;
                                if n_base + (n_acc.count - 1) * n_stride + 12 <= bin.len() {
                                    for vi in 0..n_acc.count {
                                        let off = n_base + vi * n_stride;
                                        let nx = read_f32_le(bin, off);
                                        let ny = read_f32_le(bin, off + 4);
                                        let nz = read_f32_le(bin, off + 8);
                                        if !(nx.is_finite() && ny.is_finite() && nz.is_finite()) {
                                            non_finite_normals += 1;
                                        } else {
                                            let len = (nx * nx + ny * ny + nz * nz).sqrt();
                                            if (len - 1.0).abs() > 0.05 {
                                                unnormalized_normals += 1;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Optional TEXCOORD_0 check
            if let Some(uv_idx) = attrs.get_safe_usize("TEXCOORD_0") {
                if uv_idx < accs.len() {
                    let u_acc = &accs[uv_idx];
                    if u_acc.component_type == 5126 && u_acc.acc_type == "VEC2" && u_acc.count > 0 {
                        if let Some(ubv_i) = u_acc.buffer_view {
                            if ubv_i < views.len() {
                                let ubv = &views[ubv_i];
                                let u_stride = ubv.byte_stride.unwrap_or(8).max(8);
                                let u_base = ubv.byte_offset + u_acc.byte_offset;
                                if u_base + (u_acc.count - 1) * u_stride + 8 <= bin.len() {
                                    for vi in 0..u_acc.count {
                                        let off = u_base + vi * u_stride;
                                        let u = read_f32_le(bin, off);
                                        let v = read_f32_le(bin, off + 4);
                                        if !(u.is_finite() && v.is_finite())
                                            || !(-0.001..=1.001).contains(&u)
                                            || !(-0.001..=1.001).contains(&v)
                                        {
                                            uv_out_of_unit_range += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if mode != 4 {
                continue;
            }

            let mut record_tri = |i0: usize, i1: usize, i2: usize| {
                total_triangles += 1;
                if i0 >= local_positions.len() || i1 >= local_positions.len() || i2 >= local_positions.len() {
                    oob_indices += 1;
                    return;
                }
                let p0 = local_positions[i0];
                let p1 = local_positions[i1];
                let p2 = local_positions[i2];
                let e1x = (p1[0] - p0[0]) as f64;
                let e1y = (p1[1] - p0[1]) as f64;
                let e1z = (p1[2] - p0[2]) as f64;
                let e2x = (p2[0] - p0[0]) as f64;
                let e2y = (p2[1] - p0[1]) as f64;
                let e2z = (p2[2] - p0[2]) as f64;
                let cx = e1y * e2z - e1z * e2y;
                let cy = e1z * e2x - e1x * e2z;
                let cz = e1x * e2y - e1y * e2x;
                let area2_sq = cx * cx + cy * cy + cz * cz;
                let g0 = local_welded_ids[i0];
                let g1 = local_welded_ids[i1];
                let g2 = local_welded_ids[i2];
                if i0 == i1 || i1 == i2 || i2 == i0 || g0 == g1 || g1 == g2 || g2 == g0 || area2_sq <= 4e-24 {
                    degenerate_triangles += 1;
                }
                if edges.len() + 3 <= MAX_MANIFOLD_EDGES && g0 != g1 && g1 != g2 && g2 != g0 {
                    for (a, b) in [(g0, g1), (g1, g2), (g2, g0)] {
                        let (lo, hi, dir) = if a < b { (a, b, 1i8) } else { (b, a, -1i8) };
                        edges.push((((lo as u64) << 32) | (hi as u64), dir));
                    }
                }
            };

            if let Some(idx_acc_i) = prim.get_safe_usize("indices") {
                if idx_acc_i >= accs.len() {
                    return Err("GLB primitive indices accessor out of range".to_string());
                }
                let i_acc = &accs[idx_acc_i];
                let elem_bytes = match i_acc.component_type {
                    5121 => 1usize,
                    5123 => 2usize,
                    5125 => 4usize,
                    _ => return Err("Unsupported GLB index componentType".to_string()),
                };
                let ibv_i = i_acc
                    .buffer_view
                    .filter(|&i| i < views.len())
                    .ok_or_else(|| "GLB indices accessor references invalid bufferView".to_string())?;
                let ibv = &views[ibv_i];
                let i_stride = ibv.byte_stride.unwrap_or(elem_bytes).max(elem_bytes);
                let i_base = ibv.byte_offset + i_acc.byte_offset;
                if i_acc.count >= 3 {
                    let last_end = i_base + (i_acc.count - 1) * i_stride + elem_bytes;
                    if last_end > bin.len() || i_acc.byte_offset + (i_acc.count - 1) * i_stride + elem_bytes > ibv.byte_length {
                        return Err("GLB indices accessor exceeds bufferView bounds".to_string());
                    }
                    let read_idx = |k: usize| -> usize {
                        let off = i_base + k * i_stride;
                        match elem_bytes {
                            1 => bin[off] as usize,
                            2 => u16::from_le_bytes([bin[off], bin[off + 1]]) as usize,
                            _ => u32::from_le_bytes([bin[off], bin[off + 1], bin[off + 2], bin[off + 3]]) as usize,
                        }
                    };
                    let tri_n = i_acc.count / 3;
                    for t in 0..tri_n {
                        record_tri(read_idx(t * 3), read_idx(t * 3 + 1), read_idx(t * 3 + 2));
                    }
                }
            } else {
                let tri_n = pos_acc.count / 3;
                for t in 0..tri_n {
                    record_tri(t * 3, t * 3 + 1, t * 3 + 2);
                }
            }
        }
    }

    if non_finite_vertices > 0 {
        return Err("GLB POSITION accessor contains NaN or Infinity coordinates".to_string());
    }
    if oob_indices > 0 {
        return Err("GLB primitive triangle index exceeds POSITION vertex count".to_string());
    }

    edges.sort_unstable_by_key(|&(k, _)| k);
    let mut unique_edges = 0usize;
    let mut open_boundary_edges = 0usize;
    let mut non_manifold_edges = 0usize;
    let mut winding_flip_edges = 0usize;

    let mut idx = 0usize;
    while idx < edges.len() {
        let key = edges[idx].0;
        let mut run_len = 0usize;
        let mut dir_sum: i32 = 0;
        while idx < edges.len() && edges[idx].0 == key {
            dir_sum += edges[idx].1 as i32;
            run_len += 1;
            idx += 1;
        }
        unique_edges += 1;
        if run_len == 1 {
            open_boundary_edges += 1;
        } else if run_len > 2 {
            non_manifold_edges += 1;
        } else if dir_sum != 0 {
            winding_flip_edges += 1;
        }
    }

    let (bbox_min, bbox_max, extent, diagonal) = if min_x.is_finite() {
        let ex = max_x - min_x;
        let ey = max_y - min_y;
        let ez = max_z - min_z;
        let diag = (ex * ex + ey * ey + ez * ez).sqrt();
        (
            [round5(min_x), round5(min_y), round5(min_z)],
            [round5(max_x), round5(max_y), round5(max_z)],
            [round5(ex), round5(ey), round5(ez)],
            round5(diag),
        )
    } else {
        ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], 0.0)
    };

    let is_watertight_manifold = total_triangles > 0
        && open_boundary_edges == 0
        && non_manifold_edges == 0
        && winding_flip_edges == 0
        && degenerate_triangles == 0;
    let degenerate_ratio = if total_triangles > 0 {
        round5((degenerate_triangles as f64) / (total_triangles as f64))
    } else {
        0.0
    };

    Ok(GlbTopologySummary {
        vertex_count: total_vertices,
        triangle_count: total_triangles,
        primitive_count,
        node_count: nodes.len(),
        material_count: materials.len(),
        texture_count: textures.len(),
        animation_count: animations.len(),
        skin_count: skins.len(),
        unique_edges,
        open_boundary_edges,
        non_manifold_edges,
        winding_flip_edges,
        degenerate_triangles,
        degenerate_ratio,
        non_finite_vertices,
        non_finite_normals,
        unnormalized_normals,
        uv_out_of_unit_range,
        oob_indices,
        is_watertight_manifold,
        bbox_min,
        bbox_max,
        extent,
        diagonal,
    })
}

pub fn inspect_glb_bytes(data: &[u8]) -> Result<GlbInspection, String> {
    if data.len() < 20 || &data[0..4] != b"glTF" || u32::from_le_bytes([data[4], data[5], data[6], data[7]]) != 2 {
        return Err("Invalid GLB v2 header".to_string());
    }
    let declared_len = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if declared_len != data.len() {
        return Err("GLB declared length does not match file size".to_string());
    }

    let mut chunks: Vec<(u32, &[u8])> = Vec::new();
    let mut offset = 12usize;
    while offset < data.len() {
        if offset + 8 > data.len() {
            return Err("Truncated GLB chunk header".to_string());
        }
        let length = u32::from_le_bytes([data[offset], data[offset + 1], data[offset + 2], data[offset + 3]]) as usize;
        let ctype = u32::from_le_bytes([data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7]]);
        if length % 4 != 0 || offset + 8 + length > data.len() {
            return Err("Invalid GLB chunk length".to_string());
        }
        chunks.push((ctype, &data[offset + 8..offset + 8 + length]));
        offset += 8 + length;
    }

    let json_count = chunks.iter().filter(|(t, _)| *t == 0x4e4f_534a).count();
    if chunks.first().map(|(t, _)| *t) != Some(0x4e4f_534a) || json_count != 1 {
        return Err("GLB requires one leading JSON chunk".to_string());
    }

    let json_str = core::str::from_utf8(chunks[0].1).map_err(|_| "Invalid UTF-8 in GLB JSON chunk".to_string())?;
    let document = parse_json(json_str).ok_or_else(|| "Invalid JSON in GLB JSON chunk".to_string())?;

    let asset_ver = document.get("asset").and_then(|a| a.get_str("version"));
    if asset_ver != Some("2.0") {
        return Err("GLB JSON requires asset.version 2.0".to_string());
    }

    let bin_indices: Vec<usize> = chunks
        .iter()
        .enumerate()
        .filter_map(|(i, (t, _))| if *t == 0x004e_4942 { Some(i) } else { None })
        .collect();
    if bin_indices.len() > 1 || (!bin_indices.is_empty() && bin_indices[0] != 1) {
        return Err("Invalid GLB BIN chunk ordering".to_string());
    }
    let bin_slice = bin_indices.first().map(|&idx| chunks[idx].1);

    let buffers = document.get_arr("buffers").unwrap_or(&[]);
    for (i, buffer) in buffers.iter().enumerate() {
        let has_uri = buffer.get("uri").is_some() && buffer.get("uri") != Some(&JsonVal::Null);
        let bl = buffer.get_safe_usize("byteLength");
        let bin_len = bin_slice.map(|b| b.len()).unwrap_or(0);
        let valid = i == 0
            && !has_uri
            && match bl {
                Some(len) => len >= 1 && bin_len >= len && (bin_len - len) <= 3,
                None => false,
            };
        if !valid {
            return Err("GLB verification requires a valid embedded buffer".to_string());
        }
    }

    let buffer_views = document.get_arr("bufferViews").unwrap_or(&[]);
    for view in buffer_views {
        let buf_idx = view.get_safe_usize("buffer");
        let buf_size = buf_idx
            .and_then(|bi| buffers.get(bi))
            .and_then(|b| b.get_safe_usize("byteLength"));
        let start = if view.get("byteOffset").is_none() {
            Some(0usize)
        } else {
            view.get_safe_usize("byteOffset")
        };
        let vlen = view.get_safe_usize("byteLength");
        let ok = match (buf_size, start, vlen) {
            (Some(sz), Some(st), Some(ln)) => ln > 0 && st.checked_add(ln).map(|e| e <= sz).unwrap_or(false),
            _ => false,
        };
        if !ok {
            return Err("GLB bufferView exceeds embedded data".to_string());
        }
    }

    let images = document.get_arr("images").unwrap_or(&[]);
    for image in images {
        let has_uri = image.get("uri").is_some() && image.get("uri") != Some(&JsonVal::Null);
        let bv_ok = image
            .get_safe_usize("bufferView")
            .map(|bi| bi < buffer_views.len())
            .unwrap_or(false);
        let mime_ok = matches!(image.get_str("mimeType"), Some("image/png") | Some("image/jpeg"));
        if has_uri || !bv_ok || !mime_ok {
            return Err("GLB verification requires embedded PNG/JPEG textures".to_string());
        }
    }

    let topology = audit_glb_topology(&document, bin_slice)?;
    Ok(GlbInspection {
        chunks: chunks.len(),
        meshes: document.get_arr("meshes").map(|m| m.len()).unwrap_or(0),
        scenes: document.get_arr("scenes").map(|s| s.len()).unwrap_or(0),
        topology,
    })
}

pub fn inspect_jpeg_bytes(data: &[u8]) -> Result<(u16, u16), String> {
    if data.len() < 24 || data[0] != 0xFF || data[1] != 0xD8 {
        return Err("Invalid JPEG SOI header".to_string());
    }
    let mut idx = 2usize;
    let mut width = 0u16;
    let mut height = 0u16;
    while idx + 9 < data.len() {
        if data[idx] != 0xFF {
            idx += 1;
            continue;
        }
        let marker = data[idx + 1];
        if (0xC0..=0xCF).contains(&marker) && marker != 0xC4 && marker != 0xC8 && marker != 0xCC {
            height = u16::from_be_bytes([data[idx + 5], data[idx + 6]]);
            width = u16::from_be_bytes([data[idx + 7], data[idx + 8]]);
            break;
        }
        let seg_len = u16::from_be_bytes([data[idx + 2], data[idx + 3]]) as usize;
        if seg_len < 2 {
            break;
        }
        idx += 2 + seg_len;
    }
    if width == 0 || height == 0 {
        return Err("Invalid JPEG SOF dimensions".to_string());
    }
    Ok((width, height))
}

pub fn inspect_artifact_json(path_str: &str, format_hint: &str, min_bytes: u64) -> String {
    let p = Path::new(path_str);
    let meta = match fs::metadata(p) {
        Ok(m) => m,
        Err(e) => {
            let mut out = String::from("{\"ok\":false,\"error\":");
            push_json_str(&mut out, &e.to_string());
            out.push('}');
            return out;
        }
    };
    if !meta.is_file() {
        return "{\"ok\":false,\"error\":\"Artifact must be a regular file\"}".to_string();
    }
    let file_size = meta.len();
    if file_size < min_bytes {
        return "{\"ok\":false,\"error\":\"Artifact is smaller than minBytes\"}".to_string();
    }

    let fmt = if !format_hint.is_empty() {
        format_hint.to_ascii_lowercase()
    } else {
        p.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };

    if fmt != "exe" && file_size > 64 * 1024 * 1024 {
        return "{\"ok\":false,\"error\":\"Web/3D artifact exceeds 64 MiB inspection limit\"}".to_string();
    }

    let data = match fs::read(p) {
        Ok(d) => d,
        Err(e) => {
            let mut out = String::from("{\"ok\":false,\"error\":");
            push_json_str(&mut out, &e.to_string());
            out.push('}');
            return out;
        }
    };

    match fmt.as_str() {
        "png" => match inspect_png_bytes(&data) {
            Ok((w, h)) => format!(
                "{{\"ok\":true,\"size\":{},\"checks\":{{\"png\":{{\"width\":{},\"height\":{},\"crc\":true}}}}}}",
                file_size, w, h
            ),
            Err(err) => {
                let mut out = String::from("{\"ok\":false,\"error\":");
                push_json_str(&mut out, &err);
                out.push('}');
                out
            }
        },
        "jpg" | "jpeg" => match inspect_jpeg_bytes(&data) {
            Ok((w, h)) => format!(
                "{{\"ok\":true,\"size\":{},\"checks\":{{\"jpeg\":{{\"width\":{},\"height\":{},\"soi\":true}}}}}}",
                file_size, w, h
            ),
            Err(err) => {
                let mut out = String::from("{\"ok\":false,\"error\":");
                push_json_str(&mut out, &err);
                out.push('}');
                out
            }
        },
        "webp" => {
            if data.len() >= 30 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
                format!(
                    "{{\"ok\":true,\"size\":{},\"checks\":{{\"webp\":{{\"riff\":true,\"webp\":true}}}}}}",
                    file_size
                )
            } else {
                "{\"ok\":false,\"error\":\"Invalid WebP RIFF header\"}".to_string()
            }
        }
        "glb" => match inspect_glb_bytes(&data) {
            Ok(g) => {
                let t = &g.topology;
                let mut out = String::with_capacity(640);
                let _ = write!(
                    out,
                    "{{\"ok\":true,\"size\":{},\"checks\":{{\"glb\":{{\"version\":2,\"chunks\":{},\"meshes\":{},\"scenes\":{},\"validation\":\"container and embedded buffer bounds; viewer assertions required for rendering\",\"topology\":{{\"vertexCount\":{},\"triangleCount\":{},\"primitiveCount\":{},\"nodeCount\":{},\"materialCount\":{},\"textureCount\":{},\"animationCount\":{},\"skinCount\":{},\"uniqueEdges\":{},\"openBoundaryEdges\":{},\"nonManifoldEdges\":{},\"windingFlipEdges\":{},\"degenerateTriangles\":{},\"degenerateRatio\":{},\"nonFiniteVertices\":{},\"nonFiniteNormals\":{},\"unnormalizedNormals\":{},\"uvOutOfUnitRange\":{},\"oobIndices\":{},\"isWatertightManifold\":{},\"bboxMin\":[{},{},{}],\"bboxMax\":[{},{},{}],\"extent\":[{},{},{}],\"diagonal\":{}}}}}}}}}",
                    file_size,
                    g.chunks,
                    g.meshes,
                    g.scenes,
                    t.vertex_count,
                    t.triangle_count,
                    t.primitive_count,
                    t.node_count,
                    t.material_count,
                    t.texture_count,
                    t.animation_count,
                    t.skin_count,
                    t.unique_edges,
                    t.open_boundary_edges,
                    t.non_manifold_edges,
                    t.winding_flip_edges,
                    t.degenerate_triangles,
                    t.degenerate_ratio,
                    t.non_finite_vertices,
                    t.non_finite_normals,
                    t.unnormalized_normals,
                    t.uv_out_of_unit_range,
                    t.oob_indices,
                    t.is_watertight_manifold,
                    t.bbox_min[0],
                    t.bbox_min[1],
                    t.bbox_min[2],
                    t.bbox_max[0],
                    t.bbox_max[1],
                    t.bbox_max[2],
                    t.extent[0],
                    t.extent[1],
                    t.extent[2],
                    t.diagonal
                );
                out
            }
            Err(err) => {
                let mut out = String::from("{\"ok\":false,\"error\":");
                push_json_str(&mut out, &err);
                out.push('}');
                out
            }
        },
        _ => "{\"ok\":false,\"error\":\"Unsupported artifact format\"}".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_crc32_slice4_ieee_vector() {
        assert_eq!(crc32_fast(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_fast(b""), 0x0000_0000);
    }

    fn build_tetrahedron_glb(corrupt_oob_index: bool) -> Vec<u8> {
        let verts: [[f32; 3]; 4] = [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.5, 0.8660254, 0.0],
            [0.5, 0.2886751, 0.8164966],
        ];
        // Consistently outward-oriented counter-clockwise faces
        let mut indices: [u16; 12] = [
            0, 2, 1,
            0, 1, 3,
            1, 2, 3,
            2, 0, 3,
        ];
        if corrupt_oob_index {
            indices[11] = 99;
        }
        let mut bin = Vec::with_capacity(48 + 24);
        for v in &verts {
            for c in v {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        for idx in &indices {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        let json = r#"{"asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1,"mode":4}]}],"buffers":[{"byteLength":72}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":48},{"buffer":0,"byteOffset":48,"byteLength":24}],"accessors":[{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"},{"bufferView":1,"componentType":5123,"count":12,"type":"SCALAR"}]}"#;
        let mut json_bytes = json.as_bytes().to_vec();
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(b' ');
        }
        let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
        let mut glb = Vec::with_capacity(total_len);
        glb.extend_from_slice(b"glTF");
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(total_len as u32).to_le_bytes());
        glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x4e4f_534au32.to_le_bytes());
        glb.extend_from_slice(&json_bytes);
        glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x004e_4942u32.to_le_bytes());
        glb.extend_from_slice(&bin);
        glb
    }

    #[test]
    fn test_glb_watertight_tetrahedron_and_oob_guard() {
        let valid = build_tetrahedron_glb(false);
        let res = inspect_glb_bytes(&valid).expect("valid tetrahedron GLB");
        assert_eq!(res.topology.vertex_count, 4);
        assert_eq!(res.topology.triangle_count, 4);
        assert_eq!(res.topology.unique_edges, 6);
        assert_eq!(res.topology.open_boundary_edges, 0);
        assert_eq!(res.topology.non_manifold_edges, 0);
        assert_eq!(res.topology.winding_flip_edges, 0);
        assert!(res.topology.is_watertight_manifold);

        let bad = build_tetrahedron_glb(true);
        let err = inspect_glb_bytes(&bad).expect_err("OOB index must fail");
        assert!(err.contains("exceeds POSITION vertex count"), "Got: {}", err);
    }

    fn build_uv_split_tetrahedron_glb(drop_last_face: bool) -> Vec<u8> {
        let corners: [[f32; 3]; 4] = [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.5, 0.8660254, 0.0],
            [0.5, 0.2886751, 0.8164966],
        ];
        let faces: [[usize; 3]; 4] = [
            [0, 2, 1],
            [0, 1, 3],
            [1, 2, 3],
            [2, 0, 3],
        ];
        let face_slice = if drop_last_face { &faces[..3] } else { &faces[..] };
        let vert_count = face_slice.len() * 3;
        let mut bin = Vec::with_capacity(vert_count * 12 + vert_count * 2);
        for f in face_slice {
            for &ci in f {
                for coord in corners[ci] {
                    bin.extend_from_slice(&coord.to_le_bytes());
                }
            }
        }
        for idx in 0..(vert_count as u16) {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let pos_bytes = vert_count * 12;
        let idx_bytes = vert_count * 2;
        let json = format!(
            "{{\"asset\":{{\"version\":\"2.0\"}},\"scenes\":[{{\"nodes\":[0]}}],\"nodes\":[{{\"mesh\":0}}],\"meshes\":[{{\"primitives\":[{{\"attributes\":{{\"POSITION\":0}},\"indices\":1,\"mode\":4}}]}}],\"buffers\":[{{\"byteLength\":{}}}],\"bufferViews\":[{{\"buffer\":0,\"byteOffset\":0,\"byteLength\":{}}},{{\"buffer\":0,\"byteOffset\":{},\"byteLength\":{}}}],\"accessors\":[{{\"bufferView\":0,\"componentType\":5126,\"count\":{},\"type\":\"VEC3\"}},{{\"bufferView\":1,\"componentType\":5123,\"count\":{},\"type\":\"SCALAR\"}}]}}",
            bin.len(), pos_bytes, pos_bytes, idx_bytes, vert_count, vert_count
        );
        let mut json_bytes = json.into_bytes();
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(b' ');
        }
        let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
        let mut glb = Vec::with_capacity(total_len);
        glb.extend_from_slice(b"glTF");
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(total_len as u32).to_le_bytes());
        glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x4e4f_534au32.to_le_bytes());
        glb.extend_from_slice(&json_bytes);
        glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x004e_4942u32.to_le_bytes());
        glb.extend_from_slice(&bin);
        glb
    }

    #[test]
    fn test_glb_uv_seam_split_vertices_remain_watertight() {
        let closed_split = build_uv_split_tetrahedron_glb(false);
        let res = inspect_glb_bytes(&closed_split).expect("UV-seam split closed tetrahedron");
        assert_eq!(res.topology.vertex_count, 12);
        assert_eq!(res.topology.triangle_count, 4);
        assert_eq!(res.topology.unique_edges, 6);
        assert_eq!(res.topology.open_boundary_edges, 0);
        assert_eq!(res.topology.non_manifold_edges, 0);
        assert!(res.topology.is_watertight_manifold);

        let open_split = build_uv_split_tetrahedron_glb(true);
        let open_res = inspect_glb_bytes(&open_split).expect("UV-seam split open tetrahedron");
        assert_eq!(open_res.topology.open_boundary_edges, 3);
        assert!(!open_res.topology.is_watertight_manifold);
    }
}
