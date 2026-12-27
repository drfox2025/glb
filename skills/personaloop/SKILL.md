---
name: personaloop
description: "Run resource-safe, realistic human-behavior QA testing and developer UX/performance diagnostics across Web/Canvas/WebGL, Native Windows Desktop (Win32/egui/wgpu), Android devices, and Godot 4 games using the PersonaLoop v4.0 engine (full 10-primitive actuation toolset, epistemic knowledge-bounded Level 1-4 personas, blindfold visual perception, Shannon-Fitts kinematics, Hick decision load, dynamic frustration/rage-click modeling, Run 1 vs Run 2 learnability, SUS scoring, and 100%-offline zero-overlap HTML/PNG report generation). Trigger when the user asks to test an app or game like a human, run PersonaLoop, compare user skill levels from 1 to 4 (e.g., \"gamer level 2\", \"officer 4\", \"artist 1 vs 4\"), diagnose usability friction or dead clicks/INP jank, or generate actionable UX and engineering backlog insights."
file_names:
  - references/diagnostic-playbook.md
  - references/persona-epistemic-matrix.md
  - references/environment-toolbelt.md
  - SKILL.md
---
# PersonaLoop Human-Behavior QA & Developer Diagnostics (v4.0)

Simulate realistic human perception, **epistemic knowledge ceilings**, motor control, and frustration across novice-to-elite skill levels (`1` to `4`) using full target-environment actuation tools, then compile verified zero-overlap, offline-font HTML/PNG reports and code-level `P0-P3` fixes.

## When to Use

- Testing a Web/Canvas/WebGL app, Native Windows Desktop app (`win32:<windowTitle>`), Android APK (`android:<pkg>`), or Godot 4 game (`godot:<project_dir>`) as a real human with bounded domain vocabulary, visual attention, motor error, and latency expectations.
- Comparing how domain novices (`Level 1`) and elites (`Level 4`) experience the same onboarding, form workflow, creative studio canvas, or combat/UI loop.
- Auditing false affordances (dead/rage clicks), jargon comprehension stalls, `INP` / frame-pacing SLA breaches, hitbox and touch-zone ergonomics, keyboard/hotkey ceiling bottlenecks, and `Run 1 vs Run 2` learnability.
- Producing a visual QA report (`personaloop_render_report`) with annotated trajectory traces and a `P0-P3` Developer Action Matrix guaranteed free of broken webfonts or overlapping SVG/DOM text.

## Mandatory Host Resource & Concurrency Guardrails

1. **Strict Single-Flight Serialization (`0` Parallel Browser / Godot / Win32 / ADB Runs)**:
   - **Never** launch parallel `personaloop_run_agent` or headless browser calls. Always batch multi-persona comparisons into **one** `personaloop_compare_agents` call (`2` personas default — `Level 1` + `Level 4`, hard max `4`), sharing one Chromium instance, one zero-heap streaming server, and `personaloop-host-singleflight.lock`.
   - In `personaloop_swarm_brief` (`serialized_single_browser`), **only the lead worker** runs `personaloop_compare_agents` once (`renders/swarm_shared_compare.json`); specialist workers analyze slices and run zero-browser `personaloop_audit_overlaps`.
2. **Heavy 3D / WebGL / `.glb` Preflight & Mesh Routing**:
   - On 3D/WebGL/Canvas targets (`Three.js`, `Babylon`, `Godot`, or assets `> 24 MB`), keep `maxSteps <= 4`, `maxSessionMs <= 25000`, `--mute-audio`, `rAF <= 20.8 FPS`, and `maxAssetMb` active (`24 MB` on `<= 40 GB` RAM hosts). Route heavy 3D suites to `@Local MCP 2` (dedicated GPU peer node) when available, and run Godot with `--headless --audio-driver Dummy` unless GPU rendering is explicitly requested.
3. **Runaway Main-Thread Circuit Breaker**:
   - If `resourceGuard.tripped: true` (`main_thread_runaway_stall` at `longTasksTotalMs >= 10000 ms`, `session_wall_timeout`, or `INP >= 2000 ms`), **stop further persona runs immediately** and fix the `P0` freeze first.

## 1. Cross-Environment Actuation Toolset (`v4.0`)

Persona agents genuinely operate target software using environment-native primitives gated by each persona's `skillCapabilities.availableTools` (load `references/environment-toolbelt.md` for full schemas and CLI/MCP invocation examples):

| Target Surface | Target URI / Harness | Actuation Primitives Available to Personas |
| --- | --- | --- |
| **Web / Loopback / Canvas / WebGL** | `./index.html`, `http://127.0.0.1:<port>` | `click`, `double_click`, `right_click`, `hover` (tooltip/affordance probe), `type` (QWERTY adjacency slips + Backspace), `select` (`<select>` options), `drag_slider` (`<input type="range">` 20-step scrub), `drag_canvas` (`<canvas>` stroke/pan drag), `keyboard_shortcut` (`Tab`, `Enter`, `Esc`, single-key tool hotkeys), `upload_file`, `scroll`, `back`, blindfold-guided `actions[]`, and `runLearnabilityPass` (`Run 1` vs `Run 2`) |
| **Native Windows Desktop (Win32 / egui / wgpu / Qt)** | `win32:<windowTitle>` or `desktop:<windowTitle>` | Live UI Automation accessibility tree + window screenshot blindfold perception, `click`, `double_click`, `right_click`, `type`, `keyboard_shortcut` (`hotkey`), `drag_canvas`, and `scroll` via NOCA / `wincli.mjs` |
| **Android Physical / Emulator** | `android:<pkg>` or `android:<serial>/<pkg>` | `uiautomator dump` hierarchy + screenshot perception, `tap`, `long_press`, `swipe` / `scroll`, `type`, `keyevent` (`BACK`, `ENTER`), `dumpsys gfxinfo` frame-jank audit, and Maestro `.yaml` replay export |
| **Godot 4 Games** | `godot:<project_dir>` (`godotScript`) | Headless `--headless --audio-driver Dummy` (or GPU window) scene boot, combat/input script driver, frame-time SLA audit, and tactical invariant verification |
| **Cloud / Remote Web** | `web_browser_agent:actuate` | Sequential single-tab blindfold visual navigation, form manipulation, and Fitts/Hick timing capture |

## 2. Track & Level 1-4 Personas: Knowledge Limitations, Skills & Behaviors

Resolve numeric levels `1-4` automatically to canonical persona IDs (`Officer` for SaaS/forms/admin, `Gamer` for games/real-time sims, `Artist` for creative/2D/3D/report tools; plus 6 general archetypes: `first_time_novice`, `impatient_commuter`, `elderly_low_vision`, `screen_reader_keyboard`, `power_shortcut_pro`, `chaotic_fat_finger`). Load `references/persona-epistemic-matrix.md` for full per-persona vocabulary boundaries and recovery behaviors.

| Level | Officer / Gamer / Artist IDs | Motor & SLA (`speedScale` / `hickB` / `maxInpMs`) | Epistemic Knowledge Ceiling (`knowledgeProfile`) | Tool Fluency & Error-Recovery Behavior (`skillCapabilities`) |
| --- | --- | --- | --- | --- |
| **1 (Novice)** | `officer_beginner` · `gamer_newbie` (`45 APM`) · `artist_amateur` | `1.18` / `136 ms/bit` / `200 ms` (`>= 32 px` / `48 dp`) | **Everyday plain-language mental model**: freezes on unexplained jargon (`Regex`, `Webhook`, `Idempotency`, `ACEScg`, `OCIO`, `Kubelka-Munk`, `BVH`, `SDF`, `AoE`, `IFRAME`, `DPS`), triggering `+420-1050 ms` `jargonStalls`, confidence loss, and hover/tooltip searches | Point-and-click + basic `type`/`scroll` only (`hotkeyProbeRate: 0.05`); hesitant on raw sliders/canvas without visual presets; backs out or abandons (`bailoutFrustration: 70`) after 3 unguided failures |
| **2 (Intermediate)** | `officer_intermediate` · `gamer_intermediate` (`110 APM`) · `artist_emerging` | `0.88` / `92 ms/bit` / `120 ms` (`>= 28 px` / `44 dp`) | **Working practitioner literacy**: knows standard domain controls (`CSV`, `Filter`, `Cooldown`, `Mana`, `Layers`, `Opacity`, `SVG`), stalls on esoteric engine/pipeline internals (`CRDT`, `Hitscan`, `GCR TAC<=280%`) | Uses `select`, `drag_slider`, `drag_canvas`, `Tab`/`Enter`, and common `Ctrl+Z`/`Ctrl+S` shortcuts (`0.35`); retries once via visible reset/undo before escalating frustration |
| **3 (Expert)** | `officer_professional` · `gamer_expert` (`195 APM`) · `artist_established` | `0.62` / `64 ms/bit` / `75-80 ms` (`>= 28 px`) | **Deep production fluency**: understands domain schemas, tactical cover/resistance math, WCAG contrast, and non-destructive node/layer pipelines; flags misleading labels or preview-vs-commit mismatches | High shortcut & direct-manipulation fluency (`0.65`): chains `keyboard_shortcut`, `right_click` context menus, `double_click` inline edits, and `20-step` precision scrubs; uses `Esc`/`Ctrl+Z` immediately on mode slips |
| **4 (Elite)** | `officer_elite` · `gamer_champion` (`285 APM`) · `artist_blue_chip` | `0.46` / `44 ms/bit` / `48 ms` (`>= 28 px`) | **Zero jargon barrier, strict invariants auditor**: full technical vocabulary; zero tolerance for preview math lies, silent data truncation, broken color management, low-contrast CTAs, or `CLS > 0.01` | Muscle-memory hotkey & high-cadence execution (`0.85`): stress-tests `100-150 ms` input buffering, rapid scrub/pan `LayoutCount`, and `#ffffff`/`#000000` / WCAG `>= 4.5:1` perceptual polish |

## 3. Core Human Behavior Laws

1. **Blindfold Visual & Epistemic Barrier (Zero DOM or Vocabulary Cheating)**: Agents perceive only rendered visual signifiers, contrast, hitboxes, and visible text. Never read hidden DOM IDs or source code to guess mystery icons, and never let `Level 1` bypass `jargonPattern` stalls on unexplained technical terms.
2. **Shannon-Fitts Kinematics & Adjacent Hazard Slips**: `MT = (a + b * log2(1 + D / W_e)) * speedScale`. Apply overshoot penalties when `W < minTargetPx` and flag **Adjacent Hazard Slips** when destructive buttons sit `< 12 px` from primary CTAs.
3. **Norman Error Taxonomy (Mistakes vs. Slips)**: Separate **Planning/Evaluation Mistakes** (false-affordance dead clicks, jargon stalls, hidden scroll folds) from **Execution Slips** (backdrop-click data wipe, fat-finger touch slips, swallowed rapid hotkeys).
4. **Stateful Frustration & Rage-Clicks**: Track frustration `F` (`0-100`; `-4` recovery per `< 100 ms` step, `+18` on `2-3` tap rage-click bursts when feedback exceeds `280 ms`, `+22` on `CLS > 0.01`, `+35` on wiped user input).
5. **Shared-Browser Two-Pass Learnability (`runLearnabilityPass: true`)**: Measure `T_run1 (Cold)` vs `T_run2 (Habituated)` in one session and compute `LearnabilityGain = (T_run1 - T_run2) / T_run1` (`>= 30%` onboarding curve vs `< 15%` permanent mechanical UI excise).

## 4. Zero-Broken-Font, Zero-Overlap Report UI Protocol (`v4.0`)

Eliminate broken webfont fallbacks, covered app toolbars, and colliding SVG titles/numbers in every PersonaLoop deliverable:

1. **Use Built-In Offline Report Compiler (`personaloop_render_report` / `exportHtmlReport: true`)**:
   - Compiles self-contained UTF-8 HTML reports (`<meta charset="utf-8">`) using **100% offline metric-calibrated OS font stacks** (`"Segoe UI Variable Text", "Segoe UI", system-ui` + `"Cascadia Mono", "Consolas", ui-monospace`) with **zero external Google Fonts/CDN links** (which fail under offline security guards and shift glyph widths).
   - Places chart legends in responsive HTML flex rows **outside** `<svg>`, computes left `axisX` (`215-280 px`) dynamically from label character length, enforces `84 px` / `64 px` vertical row pitch and `142-150 px` right value gutters, embeds epistemic persona cards + base64 trajectory PNGs + `P0-P3` Developer Action Matrix, and runs a fail-closed overlap/font self-audit before saving.
2. **Non-Occluding Studio Header & Radial Callout De-Collision in Trace PNGs**:
   - `renderTrajectoryOverlayPng` renders its HUD summary bar in an **outer top studio mat** (`padTop`) above the screenshot (`0%` of the app's own top navbar covered), folds full 95-char ASCII + Vietnamese diacritics cleanly, and separates repeated/rage-click step badges across an **8-octant radial de-collider** (`>= 28 px` center separation) connected by leader lines to exact impact pins.
3. **Fail-Closed Static & Visual Verification Before Delivery**:
   - Run `personaloop_audit_overlaps` (`strictOfflineFonts: true`) on every HTML/SVG report to verify `0` `<g transform>`/`<tspan>` text-on-text, text-on-bar, or text-on-circle overlaps, `0` `viewBox` edge clips, `0` `< 11.5 px` micro-fonts, and `0` `\uFFFD` mojibake characters.
   - Verify final rendered HTML/PNG outputs via `visual_eval` (`>= 92/100`, Grade `A+`) and multimodal `read_file` inspection before presenting `[LOCAL_MEDIA:image|renders/<report_preview>.png?ws=<ws>]`.
   - Load `references/diagnostic-playbook.md` when calibrating SUS deductions, mapping telemetry to code fixes, or formatting persona interviews.

## Gotchas

- Never spawn parallel browser/Godot sessions or retry loops after `resourceGuard.tripped: true`.
- Never hand-author ad-hoc `<svg>` report charts with external `@import` Google Fonts or fixed narrow `140 px` label columns; use `personaloop_render_report` and verify with `personaloop_audit_overlaps({ strictOfflineFonts: true })`.
- Never fix `Level 1` jargon/comprehension stalls by adding mandatory confirmation modals that slow `Level 3-4` experts; add plain-English labels, tooltips, presets, and non-blocking undo.
