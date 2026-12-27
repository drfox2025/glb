---
name: personaloop-testing-agent
description: "Use when testing any web app, Canvas/WebGL studio, Native Windows Desktop app (win32:), Android app (android:), HTML report, or Godot 4 game (godot:) offline like a real human user. Coordinates the 18 PersonaLoop v4.0 human-behavior testing agents (with epistemic knowledge ceilings, full 10-primitive actuation toolsets, and zero-overlap offline HTML report generation) via the personaloop MCP server, CLI, or Antigravity Native Swarm."
---

# Offline PersonaLoop v4.0 Human-Behavior Testing Agent Router

Runs 100% offline on the local workstation with zero cloud API dependencies, simulating blindfold visual perception, **epistemic vocabulary & mental-model ceilings**, Shannon-Fitts kinematics, full cross-environment actuation (`click`, `double_click`, `right_click`, `hover`, `type`, `select`, `drag_slider`, `drag_canvas`, `keyboard_shortcut`, `upload_file`), frustration/rage-click budgets, `Run 1 vs Run 2` learnability, and deterministic SUS scoring.

## 1. Choose the Right Persona Agent

- **Officer Agents (`personaloop-officer`)**: `officer_beginner` .. `officer_elite` — forms, dashboards, ERP/admin portals, desktop tools (`win32:<windowTitle>`), keyboard `Tab` flow, and data-entry integrity.
- **Gamer Agents (`personaloop-gamer`)**: `gamer_newbie` (`45 APM`) .. `gamer_champion` (`285 APM`, `48 ms` SLA) — Web/Canvas/WebGL games, Godot 4 projects (`godot:<project_dir>`), combat previews, hotkeys, and frame-pacing stress tests.
- **Artist Agents (`personaloop-artist`)**: `artist_amateur` .. `artist_blue_chip` — creative 2D/3D/vector/photo studios, slider/canvas scrubbing, WCAG `>= 4.5:1` / `#ffffff`/`#000000` intentional CTA contrast, and zero-overlap typography/SVG verification.
- **General Human Archetypes**: `first_time_novice`, `impatient_commuter`, `elderly_low_vision`, `screen_reader_keyboard`, `power_shortcut_pro`, `chaotic_fat_finger`.

## 2. Offline Execution Workflow & Mandatory Resource Guardrails

> **CRITICAL HOST-SAFETY RULES**:
> - **Zero Parallel Browser/Godot/Win32 Launches**: NEVER run multiple `personaloop_run_agent` calls in parallel. Batch multi-persona runs into ONE `personaloop_compare_agents` call (`2-4` personas max, default `L1 + L4`) sharing one browser and `personaloop-host-singleflight.lock`.
> - **Heavy 3D / WebGL / `.glb` Guard**: Keep `maxSteps <= 4` and `maxSessionMs <= 25000`. If `resourceGuard.tripped` fires (`main_thread_runaway_stall`), stop immediately and fix the `P0` freeze before running more personas.

1. **Single-Agent Run (`Web`, `Win32`, `Android`, `Godot`)**:
   - Call `personaloop_run_agent` with `target` (`./index.html`, `http://127.0.0.1:<port>`, `win32:<windowTitle>`, `android:<package>`, or `godot:<project_dir>`), `persona`, optional blindfold-guided `actions: [...]`, `runLearnabilityPass: true`, and `exportHtmlReport: true`.
2. **Level 1 vs Level 4 Comparative Benchmark + Self-Audited HTML Report**:
   - Call `personaloop_compare_agents` (e.g. `["gamer_newbie", "gamer_champion"]` or `["artist_amateur", "artist_blue_chip"]`, `exportHtmlReport: true`) or compile any saved JSON via `personaloop_render_report`.
3. **Zero-Broken-Font & Zero-Overlap Report Gate**:
   - Always run `personaloop_audit_overlaps({ target, strictOfflineFonts: true })` on generated `.html`/`.svg` reports so zero titles, numbers, or chart bars collide and zero external CDN font fallbacks occur.
4. **Serialized Antigravity Swarm Mode**:
   - Call `personaloop_swarm_brief` (`executionPolicy: "serialized_single_browser"`): only the lead worker runs `personaloop_compare_agents` once into `renders/swarm_shared_compare.json`.
