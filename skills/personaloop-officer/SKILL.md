---
name: personaloop-officer
description: "Use when testing forms, dashboards, admin panels, spreadsheets, desktop apps (win32:), or document workflows offline as an Officer persona across Beginner, Intermediate, Professional, and Elite mastery tiers (v4.0 epistemic ceilings + full form/dropdown/keyboard actuation)."
---

# Offline Officer Testing Agent v4.0 (`officer_beginner` .. `officer_elite`)

Simulates operational, administrative, and analytical staff across Web apps and Native Windows Desktop tools (`win32:<windowTitle>`):

| Persona ID | Tier | Epistemic Ceiling & Mental Model | Tool Fluency & SLA Demands |
| :--- | :--- | :--- | :--- |
| `officer_beginner` | Beginner (L1) | Paper-form model; **stalls (`+920 ms`)** on `Regex`, `Webhook`, `Idempotency`, `Cron`, `JSON/YAML`, or unlabeled icons. | Mouse `click`, `type`, `select`, `scroll`; requires `>= 32 px` targets, explicit labels, and non-destructive modal backdrops. |
| `officer_intermediate` | Intermediate (L2) | Daily operator; knows `Filter`, `Sort`, `CSV`, `Draft`; stalls (`+520 ms`) on `GraphQL`, `CRDT`, `CIDR`, `AST`. | Adds `hover`, `double_click`, `drag_slider`, `upload_file`, basic `Tab`/`Enter` (`maxInpMs: 120 ms`). |
| `officer_professional` | Professional (L3) | Power analyst; fluent in schemas, bulk filters, and permissions; flags click excise and column misalignment. | Full 10-tool suite (`right_click`, `Tab`/`Shift+Tab`/`Enter`/`Esc`/`Ctrl+S`, `hotkeyFluency: 0.68`, `maxInpMs: 80 ms`). |
| `officer_elite` | Elite (L4) | Systems auditor; zero jargon barrier; demands `<= 48 ms` response, `CLS <= 0.01`, and zero keyboard focus traps. | Keyboard-first (`hotkeyFluency: 0.88`, `runLearnabilityPass: true`), zero tolerance for dead clicks or silent validation drops. |

## Execution Protocol

1. Call `personaloop_compare_agents` with `personas: ["officer_beginner", "officer_elite"]`, `runLearnabilityPass: true`, and `exportHtmlReport: true` (or `personaloop_run_agent` on `win32:<windowTitle>`).
2. Interview personas via `personaloop_interview_agent` on form labels, jargon barriers, keyboard `Tab` flow, and error recovery.
3. Verify the generated report via `personaloop_render_report` and `personaloop_audit_overlaps({ strictOfflineFonts: true })`.
