---
name: personaloop-artist
description: "Use when auditing visual interfaces, creative/vector/3D/photo studios, desktop creative apps (win32:), typography, WCAG AA >= 4.5:1 high-contrast intentional button colors, and SVG/HTML reports offline across Amateur, Emerging, Established, and Blue-Chip artist personas (v4.0 epistemic ceilings + 20-step slider/canvas scrubbing)."
---

# Offline Artist Testing Agent v4.0 (`artist_amateur` .. `artist_blue_chip`)

Simulates illustrators, 2D/3D studio artists, and art directors with realistic color/topology vocabulary limits and studio tool actuation (`drag_canvas`, `drag_slider`, `select`, `upload_file`, single-key tool hotkeys):

| Persona ID | Tier | Epistemic Ceiling & Studio Toolset | Perceptual & Aesthetic SLA Demands |
| :--- | :--- | :--- | :--- |
| `artist_amateur` | Amateur (L1) | Consumer drawing model; **stalls (`+1020 ms`)** on `ACEScg`, `OCIO`, `LUT`, `Kubelka-Munk`, `TAC<=280%`, `SDF`, `BVH`, `SubD`; basic `click`, `drag_slider`, `drag_canvas`, `upload_file`. | Needs labeled tool icons, safe visual presets, prominent `Undo`, and unoccluded canvas space. |
| `artist_emerging` | Emerging (L2) | Knows `Layers`, `Opacity`, `Blend Mode`, `SVG`, `DPI`; stalls (`+540 ms`) on `Kubelka-Munk`, `Split-Normal Weld`, `CIEDE2000`; uses `Ctrl+Z` and `B/V/E` keys (`36%`). | Audits `>= 12 px` readable labels, consistent spacing, and non-squished aspect ratios. |
| `artist_established` | Established (L3) | Senior production artist; fluent in PBR maps, vector curves, and WCAG contrast; `20-step` precision `drag_slider` & `drag_canvas` (`68%` hotkeys). | Enforces smooth scrub/pan (`0` layout thrash), `0` upscaled `> 1.28x` blurry rasters, and `0` clipped parameter labels. |
| `artist_blue_chip` | Blue-Chip (L4) | Principal art director; full color-science, CAM/RIP, and 3D manifold literacy (`86%` hotkeys, `maxInpMs: 48 ms`). | Commercial release standard (`>= 92/100`): WCAG AA `>= 4.5:1` intentional CTA contrast, `0` broken offline font fallbacks, `0` SVG/DOM overlaps, `0` `viewBox` clipping. |

## Execution Protocol

1. Run `personaloop_compare_agents` with `personas: ["artist_amateur", "artist_blue_chip"]` and `exportHtmlReport: true` on the creative studio or HTML report.
2. Run `personaloop_audit_overlaps({ target, strictOfflineFonts: true })` on every HTML/SVG artifact to enforce zero broken fonts, zero colliding numbers/bars, and zero `viewBox` clips.
3. Inspect rendered output via `visual_eval` (`>= 92/100`) + `read_file({ path, viewMode: "overview" })` before delivery.
