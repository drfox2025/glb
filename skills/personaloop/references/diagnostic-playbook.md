# PersonaLoop v4.0 Diagnostic Playbook, Resource Budgets & Behavioral Reference

On-demand reference for host-resource budgets, quantitative cognitive-motor & epistemic equations, deterministic SUS calibration, report font/layout invariants, telemetry-to-code root-cause mapping, and structured persona debriefs.

## 0. Host Resource & Memory Budgets (`v4.0` Engine Invariants)

| Guardrail Parameter | Default Limit | Purpose & Failure Prevention |
| --- | --- | --- |
| `HOST_LOCK_PATH` | `1` active session/host | Atomic OS lockfile (`personaloop-host-singleflight.lock`) + in-process FIFO queue blocks parallel Chromium/Godot/Win32 stampedes across MCP servers and Swarm workers |
| `PERSONALOOP_MIN_FREE_RAM_MB` | `768 MB` floor | Blocks new browser/Godot launches when free system RAM is critically low |
| `maxAssetMb` (`createStreamingStaticServer`) | `24 MB` (`<=40 GB` RAM) / `64 MB` (`>40 GB` RAM) | Streams assets via `fs.createReadStream` (`0` V8 heap buffering), returning `413` on oversized `.glb`/media blobs so headless SwiftShader never allocates multi-GB 3D geometry buffers |
| `CHROMIUM_SAFE_ARGS` | `--mute-audio`, `--renderer-process-limit=2`, `--js-flags=--max-old-space-size=1024` | Eliminates headless `AudioContext` error floods and caps renderer V8 heap at `1 GB` |
| Headless `requestAnimationFrame` cap | `<= 20.8 FPS` (`48 ms` interval) | Prevents 60 FPS `Three.js` / `Canvas` loops from pegging 100% CPU under software SwiftShader between pointer actions |
| `maxSteps` / `maxSessionMs` / `maxLongTaskBudgetMs` | `4-5` steps / `25-30 s` / `10 s` long-task cap | Trips `resourceGuard.tripped = true` (`main_thread_runaway_stall`) and writes `report.json` cleanly instead of hanging |
| Offline Report Font Stack | `"Segoe UI Variable Text", "Segoe UI", system-ui` + `"Cascadia Mono", "Consolas", ui-monospace` | Guarantees `0` broken webfont fallbacks (`Times New Roman`) and deterministic glyph-width AABB math when external internet requests are blocked |
| Trajectory PNG Outer Header & Radial Pins | `padTop >= bannerH + 10 px` + 8-octant radii `[32, 48, 64]` (`minSep = 28 px`) | Preserves `100%` of the target app's top navbar and prevents repeated/rage-click step numbers from stacking on top of each other |

## 1. Quantitative Behavioral & Epistemic Equations

- **Shannon-Fitts Step Movement Time (`ms`)**:
  `MT = (a + b * log2(1 + D / W_e)) * speedScale + overshootPenaltyMs`
  Desktop: `a = 55 ms`, `b = 145 ms`; Touch: `a = 70 ms`, `b = 165 ms`. Add `overshootPenaltyMs = 110 ms` when `W_e < minTargetPx`, plus `85 ms` caution penalty when a destructive neighbor sits `< 12 px` away.
- **Hick-Hyman Choice + Epistemic Jargon Stall Latency (`ms`)**:
  `DecisionMs = fovealFixationMs * visibleScanGroups + hickB * log2(N_salient + 1) * runHabituationFactor + jargonStallMs`
  Use `runHabituationFactor = 1.0` on `Run 1 (Cold)` and `0.42` on `Run 2 (Habituated)` when spatial layout remains stable (`CLS <= 0.01`). When a target control matches `persona.knowledgeProfile.jargonPattern` without plain-language helper copy, add `jargonStallMs` (`+420..1050 ms`).
- **Deterministic SUS (`0-100`) Calibration**:
  Start from baseline `94` (`>= 85` Ship-Ready, `72-84` Good / `P2` polish, `55-71` Friction-Heavy / `P1`, `< 55` Broken / `P0`):
  - `-6` per false-affordance dead click (cap `-24`)
  - `-8` per rage-click burst caused by unacknowledged `> 280 ms` action (cap `-24`)
  - `-4` per unexplained epistemic jargon stall blocking `Level 1-2` comprehension (cap `-16`)
  - `-5` per `maxInpMs` p95 SLA breach on primary interactive controls (cap `-20`)
  - `-7` per adjacent-hazard slip or `CLS` mid-reach misclick (cap `-21`)
  - `-12` per state-loss / wiped-input event on validation, modal close, or back navigation
  - `-8` when `LearnabilityGain < 15%` AND `T_run2` exceeds ideal Fitts path by `> 1.8x`
  - `-20` on task abandonment (`F >= bailoutFrustration`, `3` consecutive unguided errors, or `resourceGuard.tripped`)

## 2. Symptom-to-Code Root-Cause & Engineering Fix Matrix

| Observed Human Symptom | Measured Signal | Likely Code / UI Root Cause | Concrete Engineering Fix & Verification Target |
| --- | --- | --- | --- |
| **False-Affordance Dead Click** (`L1-L2`) | `deadClicks >= 1` on card/pill, or naive click on `<select>`/`<input type="range">` | Static badge styled like button, click handler bound only to inner `<span>`, or custom control ignores native select/drag interaction | Bind handler to full outer box (`>= 32 px` desktop, `>= 48 dp` touch) or strip button chrome from static badges (`0` dead clicks) |
| **Epistemic Jargon Stall** (`L1-L2`) | `jargonStalls >= 1` (`+420..1050 ms` freeze + hover probe) | Raw internal abbreviations (`ACEScg`, `Kubelka-Munk`, `Regex`, `Idempotency`, `IFRAME`) exposed without plain labels or presets | Pair technical controls with plain-English labels, descriptive hover tooltips, and safe visual presets while keeping `L4` shortcuts |
| **Rage-Click Async Freeze** (`All Levels`) | `2-3` rapid clicks within `600 ms` | Handler (`> 280 ms`) lacks `< 50 ms` pressed/loading visual acknowledgement or idempotency guard | Render instant optimistic/spinner state, lock duplicate submits without shifting width, and debounce handler |
| **Runaway WebGL / Main-Thread Stall** | `resourceGuard.tripped = true` (`longTasksTotalMs >= 10s`) | Synchronous main-thread loop, unthrottled software-WebGL shadows, or `> 24 MB` `.glb` main-thread decode | Compress `.glb` (`<= 8 MB`), gate heavy shaders on SwiftShader, move compute to Web Workers, and yield main thread |
| **Keyboard Focus Skip / Trap** (`L3-L4`) | `keyboard_shortcut` / `Tab` probe failure | Clickable `<div>` lacks `<button>` semantics / `tabIndex=0`, or closed modal fails to restore focus | Convert to native `<button>` / `<dialog>` with `:focus-visible` outline and focus restoration |
| **Scrub / Canvas Pan Jank** (`Artist / Gamer L3-L4`) | `p95 INP > maxInpMs` during `drag_slider` or `drag_canvas` | `pointermove` triggers full component re-render or reads layout properties after DOM writes | Cache bounds on `pointerdown`, batch updates in `requestAnimationFrame` + `translate3d`, and set `contain: layout paint` |
| **Broken Report Fonts or Colliding SVG Labels** | `auditStaticSvgAndHtmlOverlaps` failure (`external_webfont_dependency`, `svg_text_overlap`, `encoding_mojibake`) | Offline Chromium blocks Google Fonts (`Times New Roman` fallback shifts metrics), narrow fixed SVG label gutter, or raw banner over screenshot | Compile reports via `personaloop_render_report` (offline `Segoe UI` + `Cascadia Mono`, dynamic `axisX`, outer HTML legends, de-collided radial trace pins) |

## 3. First-Person Persona Debrief Protocol (`personaloop_interview_agent`)

1. **Cite the Exact Friction Moment & Tool Primitive**: Reference the step, control, and metric (*"At step 2 (`ACEScg / OCIO`), I stalled for 1,020 ms because the pigment profile had no plain-English preset or tooltip"*).
2. **Contrast Novice Epistemics vs. Elite Throughput**: `Level 1` voices comprehension and safety barriers; `Level 4` voices latency (`<= 48 ms`), input buffering, hotkey gaps, and visual/math precision.
3. **Close with a Testable Pass Criterion**: Pair every complaint with the exact metric threshold required on the next PDCA verification run.
