# PersonaLoop v4.0 Cross-Environment Actuation Toolbelt & Report CLI Reference

Reference for equipping PersonaLoop agents to operate Web/Canvas/WebGL, Native Windows Desktop (`win32:`), Android (`android:`), and Godot 4 (`godot:`) software, plus compiling zero-overlap offline HTML reports.

## 1. MCP Server Tools (`src/eval/personaloop-mcp.mjs` v4.0.0 — 7 Tools)

1. **`personaloop_list_agents`** (`{ profession?, tier? }`): Lists all 18 personas with Fitts/Hick kinematics, `knowledgeProfile`, `skillCapabilities`, and SLA thresholds.
2. **`personaloop_run_agent`** (`{ target, persona, goal?, seed?, maxSteps?, maxSessionMs?, maxAssetMb?, actions?, runLearnabilityPass?, exportHtmlReport?, brain?, godotScript?, allowGpuWindow? }`):
   - Runs one persona on `target` (`./index.html`, `http://127.0.0.1:<port>`, `win32:<windowTitle>`, `desktop:<windowTitle>`, `android:<pkg>`, or `godot:<project_dir>`).
   - Pass blindfold-guided `actions: [...]` (matching visible `label`, `kind`, or `visualId` — never hidden DOM CSS selectors!) to drive a deterministic Job-to-be-Done sequence while recording blindfold perception, Fitts movement time, epistemic jargon stalls, `INP`/long-task telemetry, and SLA breaches.
   - Pass `runLearnabilityPass: true` to execute `Run 1 (Cold)` + `Run 2 (Habituated)` inside the same browser instance and compute `LearnabilityGain %`.
   - Pass `exportHtmlReport: true` to auto-compile a self-contained zero-overlap HTML report alongside `report.json` and the de-collided `trace.png`.
3. **`personaloop_compare_agents`** (`{ target, personas, goal?, seed?, maxSteps?, runLearnabilityPass?, exportHtmlReport? }`):
   - Runs `2-4` personas sequentially inside **one shared browser & streaming static server** (`exportHtmlReport` defaults to `true`), producing a comparative `Level 1 vs Level 4` HTML report and `P0-P3` Developer Action Matrix.
4. **`personaloop_interview_agent`** (`{ reportPath, question }`):
   - Generates an evidence-anchored first-person persona debrief citing specific `actionTrace` timestamps, dead clicks, jargon stalls, SLA breaches, and testable pass criteria.
5. **`personaloop_audit_overlaps`** (`{ target, strictOfflineFonts? }`):
   - Zero-browser static SVG & HTML layout/font auditor (`<g transform>`, `<tspan>`, text-on-text, text-on-bar, text-on-circle, `viewBox` edge clipping, `< 11.5 px` micro-text, `\uFFFD` mojibake, `<meta charset="utf-8">`, and external CDN webfont traps when `strictOfflineFonts: true`).
6. **`personaloop_render_report`** (`{ reportPath, outPath?, title? }`):
   - Compiles any single-run or `comparePersonas` JSON output into a magazine-clean, 100%-offline-font, self-audited HTML report (`renders/personaloop_v4_report.html`) with embedded base64 trajectory PNGs and `P0-P3` backlog.
7. **`personaloop_swarm_brief`** (`{ target, personas?, goal? }`):
   - Generates `serialized_single_browser` Antigravity Swarm briefs where only the lead worker launches Chromium and peer specialists audit slices and source code.

## 2. Blindfold-Guided & Autonomous Action Primitives (`actions[]` Schema)

Because PersonaLoop enforces **Law 1 (Blindfold Visual Perception)**, guided `actions[]` match visible `label` / `text`, control `kind` (`button`, `input`, `select`, `slider`, `canvas`, `file_input`), or `visualId` — never hidden internal CSS `#id` selectors:

```json
[
  { "action": "hover", "label": "ACEScg OCIO LUT" },
  { "action": "select", "kind": "select", "value": "SVG Vector" },
  { "action": "drag_slider", "kind": "slider", "value": 0.8 },
  { "action": "drag_canvas", "kind": "canvas", "dragVector": { "dx": 120, "dy": 45 } },
  { "action": "upload_file", "kind": "file_input", "fileName": "reference_sketch.txt" },
  { "action": "type", "kind": "input", "text": "Hero Keyline" },
  { "action": "keyboard_shortcut", "key": "Control+s" },
  { "action": "click", "label": "Export Master" }
]
```

Supported `action` / `type` values across environments:
- **Web / Canvas / WebGL**: `click`, `double_click`, `right_click`, `hover`, `type`, `select`, `drag_slider`, `drag_canvas`, `keyboard_shortcut` (`key`), `upload_file` (`fileName`), `scroll` (`direction`), `back`.
- **Native Windows Desktop (`win32:<windowTitle>`)**: Enumerates interactive controls via `noca-controller.mjs` (`UIAutomation` tree + window rect) and executes `click`, `double_click`, `right_click`, `type`, `keyboard_shortcut` (`hotkey`), `drag_canvas`, and `scroll` via `noca-controller.mjs` / `wincli.mjs` (supports `PERSONALOOP_WIN32_DRY=1` for deterministic CI/sandbox dry-runs without stealing desktop cursor focus).
- **Android (`android:<serial>/<pkg>`)**: `tap` (`click`), `long_press`, `type`, `swipe` (`scroll`/`drag`), `back` (`KEYCODE_BACK`), `keyboard_shortcut` (`keyevent`).
- **Godot 4 (`godot:<project_dir>`)**: Headless scene boot + `res://tools/<suite>.gd` tactical/input verification under single-flight host lock.

## 3. CLI Quick Commands (`personaloop`)

```bash
personaloop doctor
personaloop agents --profession artist
personaloop run --target ./index.html --persona artist_amateur --steps 5
personaloop run --target "win32:SCE Desktop" --persona officer_beginner --steps 4
personaloop compare --target http://127.0.0.1:4173 --personas gamer_newbie,gamer_champion --steps 4
personaloop report --report renders/compare_report.json --out renders/qa_report.html
personaloop audit-overlaps --target renders/qa_report.html --strict-fonts
```
