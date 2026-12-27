---
name: personaloop-gamer
description: "Use when playtesting browser/Canvas/WebGL games, Godot 4 projects (godot:), native desktop games (win32:), combat mechanics, or high-APM interfaces offline across Newbie (45 APM), Intermediate (110 APM), Expert (195 APM), and Champion (285 APM) gamer personas (v4.0 epistemic ceilings + canvas/hotkey actuation)."
---

# Offline Gamer Testing Agent v4.0 (`gamer_newbie` .. `gamer_champion`)

Simulates human playtesters across four mechanical, tactical, and epistemic tiers:

| Persona ID | Handle | APM / SLA | Epistemic Ceiling, Toolset & Failure Triggers |
| :--- | :--- | :--- | :--- |
| `gamer_newbie` | RookieKnight (L1) | `45 APM` (`maxInpMs: 200`) | Arcade intuition; **stalls (`+950 ms`)** on unexplained `AoE Falloff`, `IFRAME`, `Hitscan`, `DPS/DoT`, or unlabelled skill icons; HUD `click` + basic `drag_canvas` (`>= 32 px` hitboxes). |
| `gamer_intermediate` | SilverVanguard (L2) | `110 APM` (`maxInpMs: 120`) | Knows `Cooldown`, `Mana`, `AoE`, `Shield`, `Wait/Defend`; uses `right_click`, `drag_slider`, and `1-4`/`Space` hotkeys (`35%`); expects honest damage previews. |
| `gamer_expert` | MythicStriker (L3) | `195 APM` (`maxInpMs: 75`) | Exploits line-of-fire cover, moat/terrain modifiers, and hotkey chains (`70%`); flags dropped cast inputs and hitbox-to-sprite mismatches. |
| `gamer_champion` | GrandmasterZero (L4) | `285 APM` (`maxInpMs: 48`) | Zero tactical jargon barrier; `85%` hotkey cadence + precision `drag_canvas`; zero tolerance for preview-vs-execution math divergence or `> 48 ms` frame hitches. |

## Execution Protocol

1. **Web / Canvas / 3D Games (Single Shared Browser)**: Run ONE `personaloop_compare_agents` call with `personas: ["gamer_newbie", "gamer_champion"]`, `maxSteps: 4`, and `exportHtmlReport: true` (halt immediately if `resourceGuard.tripped` reports `main_thread_runaway_stall`).
2. **Godot 4 Projects**: Run `personaloop_run_agent` with `target: "godot:<project_dir>"`, `persona: "gamer_champion"`, and optional `godotScript: "res://tools/<suite>.gd"` (`--headless --audio-driver Dummy` default).
3. **Zero-Overlap Battle Report**: Render HTML summaries via `personaloop_render_report` and verify `0` overlapping titles/numbers via `personaloop_audit_overlaps({ strictOfflineFonts: true })`.
