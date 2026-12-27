//! High-throughput 4K Image Pixel Forensics, Radix-2 2D Complex FFT Checkerboard/Anisotropy Detector,
//! and Companion Canvas Button Contrast/Collision Auditor.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use crate::json::{parse_json, push_json_str, JsonVal};
use crate::wic::decode_image_wic;

fn percentile_from_hist64k(hist: &[u32; 65536], total: u64, pct: f64) -> f64 {
    if total == 0 {
        return 0.0;
    }
    let pos = (pct / 100.0) * ((total - 1) as f64);
    let lo_rank = pos.floor() as u64;
    let hi_rank = pos.ceil() as u64;
    let frac = pos - (lo_rank as f64);

    let mut cum: u64 = 0;
    let mut lo_val: Option<f64> = None;
    let mut hi_val: f64 = 255.0;
    for (bin, &cnt) in hist.iter().enumerate() {
        if cnt == 0 {
            continue;
        }
        let next = cum + (cnt as u64);
        if lo_val.is_none() && next > lo_rank {
            lo_val = Some((bin as f64) * (255.0 / 65535.0));
        }
        if next > hi_rank {
            hi_val = (bin as f64) * (255.0 / 65535.0);
            break;
        }
        cum = next;
    }
    let lv = lo_val.unwrap_or(hi_val);
    lv + (hi_val - lv) * frac
}

fn exact_percentile_f32(sorted: &[f32], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let pos = (pct / 100.0) * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - (lo as f64);
    (sorted[lo] as f64) + ((sorted[hi] as f64) - (sorted[lo] as f64)) * frac
}

fn round_n(val: f64, decimals: i32) -> f64 {
    let f = 10f64.powi(decimals);
    (val * f).round() / f
}

/// In-place Radix-2 Cooley-Tukey 1D Complex FFT (`re` and `im` slices of length `n`, power of 2).
fn fft_1d_in_place(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let ang = -2.0 * core::f32::consts::PI / (len as f32);
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let mut base = 0usize;
        while base < n {
            let mut w_re = 1.0f32;
            let mut w_im = 0.0f32;
            for k in 0..half {
                let u_re = re[base + k];
                let u_im = im[base + k];
                let v_re = re[base + k + half] * w_re - im[base + k + half] * w_im;
                let v_im = re[base + k + half] * w_im + im[base + k + half] * w_re;
                re[base + k] = u_re + v_re;
                im[base + k] = u_im + v_im;
                re[base + k + half] = u_re - v_re;
                im[base + k + half] = u_im - v_im;
                let nw_re = w_re * wlen_re - w_im * wlen_im;
                let nw_im = w_re * wlen_im + w_im * wlen_re;
                w_re = nw_re;
                w_im = nw_im;
            }
            base += len;
        }
        len <<= 1;
    }
}

pub struct FftForensics {
    pub size: usize,
    pub checkerboard_spike_ratio: f64,
    pub spectral_anisotropy: f64,
    pub high_freq_energy_pct: f64,
}

fn patch_checkerboard_spike_ratio(luma: &[f32], w: usize, x0: usize, y0: usize, n: usize) -> f64 {
    let total = n * n;
    let mut mean = 0.0f64;
    for dy in 0..n {
        for &v in &luma[(y0 + dy) * w + x0..(y0 + dy) * w + x0 + n] {
            mean += v as f64;
        }
    }
    mean /= total as f64;

    let mut hann = vec![0.0f32; n];
    for (i, hv) in hann.iter_mut().enumerate() {
        *hv = 0.5 * (1.0 - (2.0 * core::f32::consts::PI * (i as f32) / (n as f32)).cos());
    }
    let mut re = vec![0.0f32; total];
    let mut im = vec![0.0f32; total];
    let mut var_sum = 0.0f64;
    for dy in 0..n {
        let wy = hann[dy];
        let src_row = &luma[(y0 + dy) * w + x0..(y0 + dy) * w + x0 + n];
        let dst_row = &mut re[dy * n..(dy + 1) * n];
        for dx in 0..n {
            let d = (src_row[dx] as f64) - mean;
            var_sum += d * d;
            dst_row[dx] = (d as f32) * wy * hann[dx];
        }
    }
    if (var_sum / (total as f64)) < 4.0 {
        return 1.0;
    }
    for row in 0..n {
        fft_1d_in_place(&mut re[row * n..(row + 1) * n], &mut im[row * n..(row + 1) * n]);
    }
    for r in 0..n {
        for c in (r + 1)..n {
            re.swap(r * n + c, c * n + r);
            im.swap(r * n + c, c * n + r);
        }
    }
    for col in 0..n {
        fft_1d_in_place(&mut re[col * n..(col + 1) * n], &mut im[col * n..(col + 1) * n]);
    }
    let mut mags = vec![0.0f32; total];
    for i in 0..total {
        mags[i] = ((re[i] as f64).hypot(im[i] as f64)) as f32;
    }
    let half_u = n / 2;
    let min_k = 2usize;
    let mut off_mags: Vec<f32> = Vec::with_capacity(half_u * half_u);
    for u in min_k..half_u {
        for v in min_k..half_u {
            off_mags.push(mags[u * n + v]);
        }
    }
    if off_mags.is_empty() {
        return 1.0;
    }
    let mid = off_mags.len() / 2;
    let (_, med_ref, _) =
        off_mags.select_nth_unstable_by(mid, |a, b| a.partial_cmp(b).unwrap_or(core::cmp::Ordering::Equal));
    let med = (*med_ref as f64).max(1e-2);
    let mut best = 1.0f64;
    for k in min_k..half_u {
        for dv in -1isize..=1isize {
            let v = ((k as isize) + dv) as usize;
            if v < min_k || v >= half_u {
                continue;
            }
            let diag_sym = (mags[k * n + v].min(mags[k * n + (n - v)])) as f64;
            let axis_bleed = ((mags[k * n] + mags[v]) as f64) * 0.35;
            let r = diag_sym / (med + axis_bleed);
            if r > best {
                best = r;
            }
        }
    }
    best
}

pub fn compute_2d_fft_forensics(luma: &[f32], w: usize, h: usize) -> FftForensics {
    let min_side = w.min(h);
    let n = if min_side >= 256 {
        256
    } else if min_side >= 128 {
        128
    } else if min_side >= 64 {
        64
    } else {
        return FftForensics {
            size: 0,
            checkerboard_spike_ratio: 1.0,
            spectral_anisotropy: 1.0,
            high_freq_energy_pct: 0.0,
        };
    };

    let x0 = (w - n) / 2;
    let y0 = (h - n) / 2;
    let total = n * n;
    let mut mean = 0.0f64;
    for dy in 0..n {
        let row = &luma[(y0 + dy) * w + x0..(y0 + dy) * w + x0 + n];
        for &v in row {
            mean += v as f64;
        }
    }
    mean /= total as f64;

    let mut hann = vec![0.0f32; n];
    for (i, hv) in hann.iter_mut().enumerate() {
        *hv = 0.5 * (1.0 - (2.0 * core::f32::consts::PI * (i as f32) / (n as f32)).cos());
    }

    let mut re = vec![0.0f32; total];
    let mut im = vec![0.0f32; total];
    for dy in 0..n {
        let wy = hann[dy];
        let src_row = &luma[(y0 + dy) * w + x0..(y0 + dy) * w + x0 + n];
        let dst_row = &mut re[dy * n..(dy + 1) * n];
        for dx in 0..n {
            dst_row[dx] = ((src_row[dx] as f64 - mean) as f32) * wy * hann[dx];
        }
    }

    for row in 0..n {
        fft_1d_in_place(&mut re[row * n..(row + 1) * n], &mut im[row * n..(row + 1) * n]);
    }
    for r in 0..n {
        for c in (r + 1)..n {
            re.swap(r * n + c, c * n + r);
            im.swap(r * n + c, c * n + r);
        }
    }
    for col in 0..n {
        fft_1d_in_place(&mut re[col * n..(col + 1) * n], &mut im[col * n..(col + 1) * n]);
    }

    let half = (n / 2) as isize;
    let hf_r2_thresh = ((n as f64 * 0.5) * 0.35).powi(2);
    let mut total_ac_power = 0.0f64;
    let mut hf_power = 0.0f64;
    let mut cardinal_power = 0.0f64;
    let mut diag_power = 0.0f64;

    for u in 0..n {
        let fu = if (u as isize) <= half {
            u as isize
        } else {
            (u as isize) - (n as isize)
        };
        for v in 0..n {
            let fv = if (v as isize) <= half {
                v as isize
            } else {
                (v as isize) - (n as isize)
            };
            let idx = u * n + v;
            let p2 = (re[idx] as f64) * (re[idx] as f64) + (im[idx] as f64) * (im[idx] as f64);
            let r2 = (fu * fu + fv * fv) as f64;
            if r2 < 4.0 {
                continue;
            }
            total_ac_power += p2;
            if r2 >= hf_r2_thresh {
                hf_power += p2;
            }
            let afu = fu.abs();
            let afv = fv.abs();
            if r2 >= 16.0 {
                if afu <= 2 || afv <= 2 {
                    cardinal_power += p2;
                } else if (afu - afv).abs() <= 3 {
                    diag_power += p2;
                }
            }
        }
    }

    // Evaluate outer background corners (64x64) where baked transparency checkerboards appear around sprites
    let cn = 64usize;
    let tl_ratio = patch_checkerboard_spike_ratio(luma, w, 0, 0, cn);
    let tr_ratio = patch_checkerboard_spike_ratio(luma, w, w - cn, 0, cn);
    let br_ratio = patch_checkerboard_spike_ratio(luma, w, w - cn, h - cn, cn);
    let checkerboard_spike_ratio = round_n(tl_ratio.max(tr_ratio).max(br_ratio), 2);

    let spectral_anisotropy = if cardinal_power > 1e-6 && diag_power > 1e-6 {
        round_n(
            cardinal_power.max(diag_power) / cardinal_power.min(diag_power).max(1e-6),
            2,
        )
    } else {
        1.0
    };
    let high_freq_energy_pct = if total_ac_power > 1e-9 {
        round_n((hf_power * 100.0) / total_ac_power, 2)
    } else {
        0.0
    };

    FftForensics {
        size: n,
        checkerboard_spike_ratio,
        spectral_anisotropy,
        high_freq_energy_pct,
    }
}

fn compute_thumb_std_128(rgba: &[u8], w: usize, h: usize) -> f64 {
    let scale = (128.0 / (w.max(h).max(1) as f64)).min(1.0);
    let tw = ((w as f64 * scale).round() as usize).max(1);
    let th = ((h as f64 * scale).round() as usize).max(1);
    let count = (tw * th) as f64;
    let mut sum = 0.0f64;
    let mut sum2 = 0.0f64;

    if tw == w && th == h {
        for px in rgba.chunks_exact(4) {
            let lum = 0.2126 * (px[0] as f64) + 0.7152 * (px[1] as f64) + 0.0722 * (px[2] as f64);
            sum += lum;
            sum2 += lum * lum;
        }
    } else {
        let sx_ratio = (w as f64) / (tw as f64);
        let sy_ratio = (h as f64) / (th as f64);
        for ty in 0..th {
            let fy = ((ty as f64 + 0.5) * sy_ratio - 0.5).clamp(0.0, (h - 1) as f64);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(h - 1);
            let wy = fy - (y0 as f64);
            for tx in 0..tw {
                let fx = ((tx as f64 + 0.5) * sx_ratio - 0.5).clamp(0.0, (w - 1) as f64);
                let x0 = fx.floor() as usize;
                let x1 = (x0 + 1).min(w - 1);
                let wx = fx - (x0 as f64);

                let sample_lum = |yy: usize, xx: usize| -> f64 {
                    let p = (yy * w + xx) * 4;
                    0.2126 * (rgba[p] as f64) + 0.7152 * (rgba[p + 1] as f64) + 0.0722 * (rgba[p + 2] as f64)
                };
                let l00 = sample_lum(y0, x0);
                let l10 = sample_lum(y0, x1);
                let l01 = sample_lum(y1, x0);
                let l11 = sample_lum(y1, x1);
                let top = l00 + (l10 - l00) * wx;
                let bot = l01 + (l11 - l01) * wx;
                let lum = top + (bot - top) * wy;
                sum += lum;
                sum2 += lum * lum;
            }
        }
    }
    let mean = sum / count;
    ((sum2 / count) - mean * mean).max(0.0).sqrt()
}

fn audit_companion_canvas_buttons(img_path: &Path, luma: &[f32], w: usize, h: usize) -> Option<String> {
    let ext = img_path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let sidecar1 = if ext.is_empty() {
        img_path.with_extension("buttons.json")
    } else {
        img_path.with_extension(format!("{}.buttons.json", ext))
    };
    let sidecar2 = img_path
        .parent()
        .map(|p| p.join("button_hits.json"))
        .unwrap_or_else(|| Path::new("button_hits.json").to_path_buf());

    for sc in [&sidecar1, &sidecar2] {
        if !sc.is_file() {
            continue;
        }
        let raw_txt = match fs::read_to_string(sc) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let parsed = match parse_json(&raw_txt) {
            Some(v) => v,
            None => continue,
        };

        let img_name = img_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let (btn_slice, vp_w, vp_h): (&[JsonVal], f64, f64) = match &parsed {
            JsonVal::Arr(arr) => (arr.as_slice(), w as f64, h as f64),
            JsonVal::Obj(_) => {
                let vw = parsed.get_f64("viewportWidth").unwrap_or(w as f64);
                let vh = parsed.get_f64("viewportHeight").unwrap_or(h as f64);
                if let Some(arr) = parsed.get_arr("buttons") {
                    (arr, vw, vh)
                } else if let Some(arr) = parsed.get_arr(img_name) {
                    (arr, vw, vh)
                } else {
                    (&[], vw, vh)
                }
            }
            _ => continue,
        };

        let sx_b = (w as f64) / vp_w.max(1.0);
        let sy_b = (h as f64) / vp_h.max(1.0);
        let mut violations: Vec<String> = Vec::new();
        let mut small_targets: Vec<String> = Vec::new();
        let mut overlaps: Vec<String> = Vec::new();
        let mut clean_boxes: Vec<(String, usize, usize, usize, usize)> = Vec::new();

        for b_item in btn_slice.iter().take(80) {
            let rc: Option<[f64; 4]> = if let Some(arr) = b_item.get_arr("rect") {
                if arr.len() == 4 {
                    Some([
                        arr[0].as_f64().unwrap_or(0.0),
                        arr[1].as_f64().unwrap_or(0.0),
                        arr[2].as_f64().unwrap_or(0.0),
                        arr[3].as_f64().unwrap_or(0.0),
                    ])
                } else {
                    None
                }
            } else if let (Some(x), Some(y), Some(bw), Some(bh)) = (
                b_item.get_f64("x"),
                b_item.get_f64("y"),
                b_item.get_f64("width"),
                b_item.get_f64("height"),
            ) {
                Some([x, y, bw, bh])
            } else {
                None
            };
            let [rx, ry, rw, rh] = match rc {
                Some(v) => v,
                None => continue,
            };
            let bx = rx * sx_b;
            let by = ry * sy_b;
            let bw_px = rw * sx_b;
            let bh_px = rh * sy_b;

            let raw_lbl = b_item
                .get_str("label")
                .or_else(|| b_item.get_str("id"))
                .unwrap_or("btn");
            let lbl: String = raw_lbl.chars().take(40).collect();
            if lbl.ends_with("_surface") || (bw_px > 0.55 * (w as f64) && bh_px > 0.45 * (h as f64)) {
                continue;
            }
            let mut role = b_item.get_str("role").unwrap_or("").to_ascii_lowercase();
            if role.is_empty() {
                let bg_c = b_item.get_str("bgColor").unwrap_or("").to_ascii_lowercase();
                role = if bg_c == "#ffffff" {
                    "primary".to_string()
                } else if bg_c == "#000000" {
                    "secondary".to_string()
                } else {
                    "icon_hud".to_string()
                };
            }

            let x0 = (bx.round() as isize).max(0) as usize;
            let y0 = (by.round() as isize).max(0) as usize;
            let x1 = ((bx + bw_px).round() as isize).max(0).min(w as isize) as usize;
            let y1 = ((by + bh_px).round() as isize).max(0).min(h as isize) as usize;
            if x1 <= x0 + 3 || y1 <= y0 + 3 {
                continue;
            }

            clean_boxes.push((lbl.clone(), x0, y0, x1, y1));
            if (x1 - x0) < 34 || (y1 - y0) < 24 {
                small_targets.push(format!("{} ({}x{}px)", lbl, x1 - x0, y1 - y0));
            }

            let mut patch: Vec<f32> = Vec::with_capacity((y1 - y0) * (x1 - x0));
            for yy in y0..y1 {
                patch.extend_from_slice(&luma[yy * w + x0..yy * w + x1]);
            }
            patch.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(core::cmp::Ordering::Equal));
            let bp1 = exact_percentile_f32(&patch, 1.0);
            let bp50 = exact_percentile_f32(&patch, 50.0);
            let bp99 = exact_percentile_f32(&patch, 99.0);

            if role == "primary" && !(bp50 >= 195.0 && bp1 <= 58.0) {
                violations.push(format!("{} (p1={:.0}, p50={:.0}, p99={:.0})", lbl, bp1, bp50, bp99));
            } else if role == "secondary" && !(bp50 <= 48.0 && bp99 >= 200.0) {
                violations.push(format!("{} (p1={:.0}, p50={:.0}, p99={:.0})", lbl, bp1, bp50, bp99));
            } else if (role == "primary" || role == "secondary") && !(bp99 >= 200.0 && bp1 <= 58.0) {
                violations.push(format!("{} (p1={:.0}, p50={:.0}, p99={:.0})", lbl, bp1, bp50, bp99));
            } else if role == "auto" && (bp99 - bp1) < 85.0 {
                violations.push(format!(
                    "{} low internal text/fill contrast (range={:.0})",
                    lbl,
                    bp99 - bp1
                ));
            }
        }

        for i in 0..clean_boxes.len() {
            for j in (i + 1)..clean_boxes.len() {
                let (ref la, ax0, ay0, ax1, ay1) = clean_boxes[i];
                let (ref lb, bx0, by0, bx1, by1) = clean_boxes[j];
                let ix = ax1.min(bx1).saturating_sub(ax0.max(bx0));
                let iy = ay1.min(by1).saturating_sub(ay0.max(by0));
                let inter = (ix * iy) as f64;
                let area_a = (ax1 - ax0) * (ay1 - ay0);
                let area_b = (bx1 - bx0) * (by1 - by0);
                let min_a = area_a.min(area_b).max(1) as f64;
                if inter / min_a > 0.15 {
                    overlaps.push(format!("\"{}\" overlaps \"{}\"", la, lb));
                }
            }
        }

        let mut out = String::with_capacity(256);
        let _ = write!(out, "{{\"count\":{},\"violations\":[", clean_boxes.len());
        for (i, v) in violations.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_json_str(&mut out, v);
        }
        out.push_str("],\"smallTargets\":[");
        for (i, s) in small_targets.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_json_str(&mut out, s);
        }
        out.push_str("],\"overlaps\":[");
        for (i, o) in overlaps.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_json_str(&mut out, o);
        }
        out.push_str("]}");
        return Some(out);
    }
    None
}

pub fn run_image_forensics_json(path_str: &str, category: &str) -> String {
    let img_path = Path::new(path_str);
    let decoded = match decode_image_wic(img_path) {
        Ok(d) => d,
        Err(err) => {
            let mut out = String::from("{\"ok\":false,\"reason\":\"decode_failed\",\"error\":");
            push_json_str(&mut out, &err);
            out.push('}');
            return out;
        }
    };

    let w = decoded.width;
    let h = decoded.height;
    let n_px = w * h;
    let rgba = &decoded.rgba;

    let mut luma = vec![0.0f32; n_px];
    let mut hist_opq = Box::new([0u32; 65536]);

    let mut opaque_count: u64 = 0;
    let mut sum_lum_opq: f64 = 0.0;
    let mut sum_lum2_opq: f64 = 0.0;
    let mut sum_sat_opq: f64 = 0.0;
    let mut black_opq: u64 = 0;
    let mut white_opq: u64 = 0;

    let mut sum_lum_all: f64 = 0.0;
    let mut sum_lum2_all: f64 = 0.0;
    let mut sum_sat_all: f64 = 0.0;
    let mut black_all: u64 = 0;
    let mut white_all: u64 = 0;
    let mut bright_white_px: u64 = 0;

    for (i, px) in rgba.chunks_exact(4).enumerate() {
        let r = px[0] as f32;
        let g = px[1] as f32;
        let b = px[2] as f32;
        let a = (px[3] as f32) * (1.0 / 255.0);
        let inv = 18.0 * (1.0 - a);
        let cr = r * a + inv;
        let cg = g * a + inv;
        let cb = b * a + inv;
        let lum = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        luma[i] = lum;

        if cr > 220.0 && cg > 220.0 && cb > 220.0 {
            bright_white_px += 1;
        }
        let max_c = cr.max(cg).max(cb);
        let min_c = cr.min(cg).min(cb);
        let sat = if max_c > 1.0 {
            ((max_c - min_c) / max_c.max(1.0)) as f64
        } else {
            0.0
        };

        let ld = lum as f64;
        sum_lum_all += ld;
        sum_lum2_all += ld * ld;
        sum_sat_all += sat;
        if lum <= 3.0 {
            black_all += 1;
        }
        if lum >= 252.0 {
            white_all += 1;
        }

        if a > 0.08 {
            opaque_count += 1;
            sum_lum_opq += ld;
            sum_lum2_opq += ld * ld;
            sum_sat_opq += sat;
            if lum <= 3.0 {
                black_opq += 1;
            }
            if lum >= 252.0 {
                white_opq += 1;
            }
            let bin = (lum.clamp(0.0, 255.0) * (65535.0 / 255.0)).round() as usize;
            hist_opq[bin] += 1;
        }
    }

    let opaque_ratio = (opaque_count as f64) / (n_px.max(1) as f64);
    let (active_cnt, luma_mean, luma_std, sat_mean, clipped_black_pct, clipped_white_pct) = if opaque_count > 0 {
        let cnt = opaque_count as f64;
        let m = sum_lum_opq / cnt;
        let var = ((sum_lum2_opq / cnt) - m * m).max(0.0);
        (
            opaque_count,
            m,
            var.sqrt(),
            sum_sat_opq / cnt,
            (black_opq as f64) * 100.0 / cnt,
            (white_opq as f64) * 100.0 / cnt,
        )
    } else {
        hist_opq.fill(0);
        for &lum in &luma {
            let bin = (lum.clamp(0.0, 255.0) * (65535.0 / 255.0)).round() as usize;
            hist_opq[bin] += 1;
        }
        let cnt = n_px.max(1) as f64;
        let m = sum_lum_all / cnt;
        let var = ((sum_lum2_all / cnt) - m * m).max(0.0);
        (
            n_px as u64,
            m,
            var.sqrt(),
            sum_sat_all / cnt,
            (black_all as f64) * 100.0 / cnt,
            (white_all as f64) * 100.0 / cnt,
        )
    };

    let p1 = percentile_from_hist64k(&hist_opq, active_cnt, 1.0);
    let p5 = percentile_from_hist64k(&hist_opq, active_cnt, 5.0);
    let p50 = percentile_from_hist64k(&hist_opq, active_cnt, 50.0);
    let p95 = percentile_from_hist64k(&hist_opq, active_cnt, 95.0);
    let p99 = percentile_from_hist64k(&hist_opq, active_cnt, 99.0);
    let dyn_range = p99 - p1;

    // Fused single-pass spatial gradient, Laplacian, blockiness, salience, border-bleed & seam projection
    let mut gx_hist = Box::new([0u32; 65536]);
    let mut gx_sum: f64 = 0.0;
    let mut gy_sum: f64 = 0.0;
    let mut b_sum: f64 = 0.0;
    let mut b_cnt: u64 = 0;
    let mut i_sum: f64 = 0.0;
    let mut i_cnt: u64 = 0;

    let mut col_proj = vec![0.0f64; w.saturating_sub(1)];
    let mut col_gt32 = vec![0u32; w.saturating_sub(1)];
    let mut row_proj = vec![0.0f64; h.saturating_sub(1)];
    let mut row_gt32 = vec![0u32; h.saturating_sub(1)];

    let bw = ((w.min(h) as f64 * 0.02).round() as usize).max(1);
    let eh = h.saturating_sub(1);
    let ew = w.saturating_sub(1);
    let mut total_e: f64 = 0.0;
    let mut sum_xe: f64 = 0.0;
    let mut sum_ye: f64 = 0.0;
    let mut border_e_sum: f64 = 0.0;
    let mut border_e_cnt: u64 = 0;
    let mut center_e_sum: f64 = 0.0;
    let mut center_e_cnt: u64 = 0;

    let mut lap_sum: f64 = 0.0;
    let mut lap_sum2: f64 = 0.0;
    let mut lap_cnt: u64 = 0;

    for y in 0..h {
        let row_off = y * w;
        let has_next_y = y + 1 < h;
        let has_prev_y = y >= 1;
        for x in 0..w {
            let cur = luma[row_off + x];
            let mut dx = 0.0f32;
            if x + 1 < w {
                dx = (luma[row_off + x + 1] - cur).abs();
                let dxf = dx as f64;
                gx_sum += dxf;
                let gbin = (dx.clamp(0.0, 255.0) * (65535.0 / 255.0)).round() as usize;
                gx_hist[gbin] += 1;
                if (x & 7) == 7 {
                    b_sum += dxf;
                    b_cnt += 1;
                } else {
                    i_sum += dxf;
                    i_cnt += 1;
                }
                col_proj[x] += dxf;
                if dx > 3.2 {
                    col_gt32[x] += 1;
                }
            }
            if has_next_y {
                let dy = (luma[row_off + w + x] - cur).abs();
                let dyf = dy as f64;
                gy_sum += dyf;
                row_proj[y] += dyf;
                if dy > 3.2 {
                    row_gt32[y] += 1;
                }
                if x + 1 < w {
                    let e = (dx + dy) as f64;
                    total_e += e;
                    sum_xe += (x as f64) * e;
                    sum_ye += (y as f64) * e;
                    if y < bw || y >= eh.saturating_sub(bw) || x < bw || x >= ew.saturating_sub(bw) {
                        border_e_sum += e;
                        border_e_cnt += 1;
                    } else {
                        center_e_sum += e;
                        center_e_cnt += 1;
                    }
                }
            }
            if has_prev_y && has_next_y && x >= 1 && x + 1 < w {
                let lv = (-4.0 * cur
                    + luma[row_off - w + x]
                    + luma[row_off + w + x]
                    + luma[row_off + x - 1]
                    + luma[row_off + x + 1]) as f64;
                lap_sum += lv;
                lap_sum2 += lv * lv;
                lap_cnt += 1;
            }
        }
    }

    let gx_total = (h * ew) as u64;
    let gy_total = (eh * w) as u64;
    let grad_mean = if gx_total > 0 && gy_total > 0 {
        ((gx_sum / (gx_total as f64)) + (gy_sum / (gy_total as f64))) * 0.5
    } else {
        0.0
    };
    let grad_p95 = if gx_total > 0 {
        percentile_from_hist64k(&gx_hist, gx_total, 95.0)
    } else {
        0.0
    };
    let lap_var = if lap_cnt > 0 && h >= 4 && w >= 4 {
        let lm = lap_sum / (lap_cnt as f64);
        ((lap_sum2 / (lap_cnt as f64)) - lm * lm).max(0.0)
    } else {
        0.0
    };

    let mut blockiness_ratio = 1.0f64;
    if w >= 32 && h >= 32 && i_cnt > 0 {
        let b_mean = if b_cnt > 0 { b_sum / (b_cnt as f64) } else { 0.0 };
        let i_mean = i_sum / (i_cnt as f64);
        if i_mean > 0.25 {
            blockiness_ratio = round_n(b_mean / i_mean, 3);
        }
    }

    let (cx, cy, border_bleed_ratio) = if gx_total > 0 && gy_total > 0 && h >= 16 && w >= 16 {
        let (scx, scy) = if total_e > 1e-3 {
            (
                (sum_xe / total_e) / ((ew.saturating_sub(1)).max(1) as f64),
                (sum_ye / total_e) / ((eh.saturating_sub(1)).max(1) as f64),
            )
        } else {
            (0.5, 0.5)
        };
        let border_e = if border_e_cnt > 0 {
            border_e_sum / (border_e_cnt as f64)
        } else {
            0.0
        };
        let center_e = if center_e_cnt > 0 {
            center_e_sum / (center_e_cnt as f64)
        } else {
            0.0
        };
        (scx, scy, round_n(border_e / center_e.max(0.5), 3))
    } else {
        (0.5, 0.5, 0.0)
    };

    // Seam spike ratio
    let mut seam_spike_ratio = 1.0f64;
    if w >= 256 && h >= 256 && gx_total > 0 && gy_total > 0 && opaque_ratio >= 0.90 && category != "sprite" {
        for v in &mut col_proj {
            *v /= h as f64;
        }
        for v in &mut row_proj {
            *v /= w as f64;
        }
        let mut max_seam = 0.0f64;
        for div in [3usize, 4usize] {
            for k in 1..div {
                let sx_i = ((w as f64 * (k as f64) / (div as f64)).round() as isize) - 1;
                if sx_i >= 4 && (sx_i as usize) + 4 < col_proj.len() {
                    let s = sx_i as usize;
                    let mut nb_arr = [
                        col_proj[s - 4],
                        col_proj[s - 3],
                        col_proj[s - 2],
                        col_proj[s + 2],
                        col_proj[s + 3],
                        col_proj[s + 4],
                    ];
                    nb_arr.sort_by(|a, b| a.partial_cmp(b).unwrap_or(core::cmp::Ordering::Equal));
                    let nb = (nb_arr[2] + nb_arr[3]) * 0.5;
                    let mut best_k = s - 1;
                    if col_proj[s] > col_proj[best_k] {
                        best_k = s;
                    }
                    if col_proj[s + 1] > col_proj[best_k] {
                        best_k = s + 1;
                    }
                    let span_cov = (col_gt32[best_k] as f64) / (h as f64);
                    if nb > 0.4 && span_cov >= 0.78 {
                        let r = col_proj[best_k] / nb;
                        if r > max_seam {
                            max_seam = r;
                        }
                    }
                }
            }
        }
        for div in [2usize, 3usize] {
            for k in 1..div {
                let sy_i = ((h as f64 * (k as f64) / (div as f64)).round() as isize) - 1;
                if sy_i >= 4 && (sy_i as usize) + 4 < row_proj.len() {
                    let s = sy_i as usize;
                    let mut nb_arr = [
                        row_proj[s - 4],
                        row_proj[s - 3],
                        row_proj[s - 2],
                        row_proj[s + 2],
                        row_proj[s + 3],
                        row_proj[s + 4],
                    ];
                    nb_arr.sort_by(|a, b| a.partial_cmp(b).unwrap_or(core::cmp::Ordering::Equal));
                    let nb = (nb_arr[2] + nb_arr[3]) * 0.5;
                    let mut best_r = s - 1;
                    if row_proj[s] > row_proj[best_r] {
                        best_r = s;
                    }
                    if row_proj[s + 1] > row_proj[best_r] {
                        best_r = s + 1;
                    }
                    let span_cov = (row_gt32[best_r] as f64) / (w as f64);
                    if nb > 0.4 && span_cov >= 0.78 {
                        let r = row_proj[best_r] / nb;
                        if r > max_seam {
                            max_seam = r;
                        }
                    }
                }
            }
        }
        if max_seam > 0.0 {
            seam_spike_ratio = round_n(max_seam, 3);
        }
    }

    // Center ROI
    let cy0 = ((h as f64) * 0.22) as usize;
    let cy1 = (((h as f64) * 0.78) as usize).max(cy0 + 1).min(h);
    let cx0 = ((w as f64) * 0.22) as usize;
    let cx1 = (((w as f64) * 0.78) as usize).max(cx0 + 1).min(w);
    let mut c_hist = Box::new([0u32; 65536]);
    let mut c_sum = 0.0f64;
    let mut c_cnt = 0u64;
    for yy in cy0..cy1 {
        for &lum in &luma[yy * w + cx0..yy * w + cx1] {
            c_sum += lum as f64;
            c_cnt += 1;
            let bin = (lum.clamp(0.0, 255.0) * (65535.0 / 255.0)).round() as usize;
            c_hist[bin] += 1;
        }
    }
    let center_mean = if c_cnt > 0 { c_sum / (c_cnt as f64) } else { luma_mean };
    let center_p95 = if c_cnt > 0 {
        percentile_from_hist64k(&c_hist, c_cnt, 95.0)
    } else {
        p95
    };

    // Sprite cutout & lower-base green turf check
    let mut edge_touch_px: u64 = 0;
    let mut lower_green_turf_pct: f64 = 0.0;
    if opaque_ratio < 0.96 || category == "sprite" {
        for x in 0..w {
            if rgba[x * 4 + 3] > 25 {
                edge_touch_px += 1;
            }
            if h > 1 && rgba[((h - 1) * w + x) * 4 + 3] > 25 {
                edge_touch_px += 1;
            }
        }
        if h > 2 {
            for y in 1..(h - 1) {
                if rgba[(y * w) * 4 + 3] > 25 {
                    edge_touch_px += 1;
                }
                if w > 1 && rgba[(y * w + (w - 1)) * 4 + 3] > 25 {
                    edge_touch_px += 1;
                }
            }
        }
        let by0 = ((h as f64) * 0.58) as usize;
        let mut vis_cnt: u64 = 0;
        let mut green_cnt: u64 = 0;
        for y in by0..h {
            for x in 0..w {
                let p = (y * w + x) * 4;
                if rgba[p + 3] > 25 {
                    vis_cnt += 1;
                    let r_b = rgba[p] as f32;
                    let g_b = rgba[p + 1] as f32;
                    let b_b = rgba[p + 2] as f32;
                    if g_b > r_b + 13.0 && g_b > b_b + 18.0 {
                        green_cnt += 1;
                    }
                }
            }
        }
        if vis_cnt > 0 {
            lower_green_turf_pct = round_n((green_cnt as f64) * 100.0 / (vis_cnt as f64), 2);
        }
    }

    let thumb_std = compute_thumb_std_128(rgba, w, h);
    let canvas_buttons_json = audit_companion_canvas_buttons(img_path, &luma, w, h);
    let fft = compute_2d_fft_forensics(&luma, w, h);

    let mut out = String::with_capacity(768);
    out.push_str("{\"ok\":true,\"engine\":\"rust-wic-fft\",\"format\":");
    push_json_str(&mut out, &decoded.format);
    out.push_str(",\"mode\":");
    push_json_str(&mut out, &decoded.mode);
    let _ = write!(
        out,
        ",\"width\":{},\"height\":{},\"aspectRatio\":{},\"opaqueRatio\":{},\"lumaMean\":{},\"lumaStd\":{},\"dynamicRange\":{},\"percentiles\":{{\"p1\":{},\"p5\":{},\"p50\":{},\"p95\":{},\"p99\":{}}},\"centerRoi\":{{\"mean\":{},\"p95\":{},\"brightWhitePx\":{}}},\"seamSpikeRatio\":{},\"spriteMetrics\":{{\"edgeTouchPx\":{},\"lowerGreenTurfPct\":{}}},\"canvasButtons\":{},\"clippedBlackPct\":{},\"clippedWhitePct\":{},\"gradMean\":{},\"gradP95\":{},\"laplacianVar\":{},\"blockinessRatio\":{},\"salienceCenter\":{{\"x\":{},\"y\":{}}},\"borderBleedRatio\":{},\"saturationMean\":{},\"thumbStd\":{},\"fftMetrics\":{{\"size\":{},\"checkerboardSpikeRatio\":{},\"spectralAnisotropy\":{},\"highFreqEnergyPct\":{}}}}}",
        w,
        h,
        round_n((w as f64) / (h.max(1) as f64), 3),
        round_n(opaque_ratio, 4),
        round_n(luma_mean, 2),
        round_n(luma_std, 2),
        round_n(dyn_range, 2),
        round_n(p1, 1),
        round_n(p5, 1),
        round_n(p50, 1),
        round_n(p95, 1),
        round_n(p99, 1),
        round_n(center_mean, 2),
        round_n(center_p95, 1),
        bright_white_px,
        seam_spike_ratio,
        edge_touch_px,
        lower_green_turf_pct,
        canvas_buttons_json.as_deref().unwrap_or("null"),
        round_n(clipped_black_pct, 2),
        round_n(clipped_white_pct, 2),
        round_n(grad_mean, 3),
        round_n(grad_p95, 2),
        round_n(lap_var, 2),
        blockiness_ratio,
        round_n(cx, 3),
        round_n(cy, 3),
        border_bleed_ratio,
        round_n(sat_mean, 3),
        round_n(thumb_std, 2),
        fft.size,
        fft.checkerboard_spike_ratio,
        fft.spectral_anisotropy,
        fft.high_freq_energy_pct
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_2d_fft_detects_baked_checkerboard_vs_smooth_gradient() {
        let w = 256usize;
        let h = 256usize;
        let mut smooth = vec![0.0f32; w * h];
        let mut checker = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                smooth[y * w + x] = ((x + y) as f32) * 0.45;
                let cell = ((x / 8) + (y / 8)) & 1;
                checker[y * w + x] = if cell == 0 { 204.0 } else { 255.0 };
            }
        }
        let fft_smooth = compute_2d_fft_forensics(&smooth, w, h);
        let fft_checker = compute_2d_fft_forensics(&checker, w, h);
        assert_eq!(fft_smooth.size, 256);
        assert!(
            fft_checker.checkerboard_spike_ratio > 25.0,
            "Expected high checkerboard spike ratio, got {}",
            fft_checker.checkerboard_spike_ratio
        );
        assert!(
            fft_checker.checkerboard_spike_ratio > fft_smooth.checkerboard_spike_ratio * 4.0,
            "Checkerboard ({}) must exceed smooth gradient ({}) by >4x",
            fft_checker.checkerboard_spike_ratio,
            fft_smooth.checkerboard_spike_ratio
        );
    }
}
