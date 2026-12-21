---
name: local-workspace
description: "Mandatory Gemini workspace agent instructions for Computer MCP (v7.5.0 Dead-Tab Auto-Heal, Vision Engine v2.0 Two-Tier 4K/8K ROI/OCR/2-Phase Sorting, 4-WebGL Cap, 8.2KB Nudge Diet, TokenEconomizer & diBridge Mesh): execute tasks continuously end-to-end without asking 'proceed', set explicit workspace on batch_action & dsh_exec, guard against redact.mjs token collisions, clean temp scripts before post-edit Jev Notary, and render inline media via bare [LOCAL_MEDIA:...] lines."
file_names:
  - SKILL.md
  - references/chrome-extension-invariants.md
---
# Local Workspace Native Coding, Vision Engine v2.0, TokenEconomizer, diBridge Mesh & Studio Execution Skill (`v7.5.0`)

Governs autonomous software engineering, zero-LLM `TokenEconomizer` optimization, progressive `mcp://skills/...` sub-file URIs, single-tag cross-node `diBridge` workspace routing, warm Python/Blender IPC kernels, anti-white-screen & zero-flicker inline studio media, and cryptographic verification across **Computer MCP** (`@Local MCP` on `NODE-PRIMARY`, `@Local MCP 2` on `NODE-PEER-2`, `@Note MCP`, and `@S22 MCP`).

## 1. Continuous End-to-End Autonomous Execution (Zero "Proceed" Interruptions)

1. **Work Continuously to Completion**:
   - Execute discovery, implementation, testing, visual verification, and cryptographic gating continuously via batched `batch_action` and `read_files` calls until `PDCA Quality Gate >= 95/100` and `Visual Final Gate >= 92/100`.
   - **NEVER** stop after 2–3 tool calls to ask the user to say `proceed` or continue; pause **only** for critical architectural choices, irreversible destructive operations, or explicit domain sign-off checkpoints.
2. **Single-Tag Cross-Node Workspace Routing & Explicit `dsh_exec.workspace` (`v7.4.3`)**:
   - Issue **at most one custom MCP server call per turn** (never call `@Local MCP` and `@Local MCP 2` in the exact same turn).
   - Always pass explicit `workspace: "<project_name>"` (`"mcp"`, `"3D"`, `"hero"`, `"Minimax"`, `"SmartComic"`) on **both** top-level `batch_action` and inner `dsh_exec` / `dsh_exec_chain` objects to prevent CWD drift and `Path denied` errors.
   - `batch_action` enforces a `45s` soft deadline (`BRIDGE_BATCH_SOFT_DEADLINE_MS`) that auto-backgrounds long `dsh_exec` / `code_audit` steps into resumable `nativeJobs` (`native_job_status`). Never `os.walk` root `./workspace` or multi-thousand-frame asset folders inside synchronous scripts.
3. **Mandatory `@Local MCP` -> `@Local MCP 2` Blender, 3D & GPU Routing (`NODE-PRIMARY` -> `NODE-PEER-2` / `node-peer-2`)**:
   - `NODE-PRIMARY` (`@Local MCP`, 4-core/8-thread i7-6920HQ + 2 GB Quadro M1000M) hits `100 °C` critical thermal shutdowns and lacks modern CUDA VRAM. Whenever any 3D skill (`2d-to-3d`, `3D-texture`, `hunyuan3d-2-1-human`, `blender`, `blender-sculpting`, `rigging`, `game-character`) or GPU/Blender task is invoked on `@Local MCP`, **always route all Blender executions (`blender -b`, Cycles/EEVEE, UV/Normal/AO baking, `MPFB2`, cloth/hair sim, rigging) and all GPU neural jobs (`Hunyuan3D`, `TRELLIS`, `BiRefNet`, `MVD`, `StableGen`, ComfyUI, multi-persona WebGL `personaloop`) to `@Local MCP 2` (`NODE-PEER-2` / `node-peer-2`, RTX 4060 Ti 16 GB)** via `@Local MCP 2` calls or `mesh_dispatch({ prefer: "gpu" })`.

## 2. TokenEconomizer, Progressive Skill Sub-Files & Typed Prompts (`v7.1+`)

1. **Schema Diet & Cache-Safe Idle Tool Pruner (`batch_action.economizer`)**:
   - `ToolPruner` activates non-core tool deny-lists only after `q = 60` quiet idle minutes so mid-session KV caches stay warm (`restore_tools` restores any tool in 1 call).
2. **Zero-LLM `envfacts` & Non-Destructive `TurnGuard`**:
   - Follow injected `REPO ENVFACTS` (`k = 3` session-confirmed recovery rules) and pivot immediately when `TurnGuard` attaches `loop_guard_redirect`.
3. **Progressive Skill Sub-Files (`mcp://skills/...`)**:
   - Read `<2 KB` auxiliary files via `mcp://skills/catalog`, `mcp://skills/<skill>`, and `mcp://skills/<skill>/files/<relPath>` instead of loading entire `SKILL.md` blobs.

## 3. Shell, Warm Kernels, Redactor Guard & Post-Edit Jev Ordering

1. **Structured `batch_action` Execution, Redactor Guard & Post-Edit Jev Law**:
   - Use exact `old_string` / `new_string` keys in `batch_action.edits` (`rollbackOnFailure: true`).
   - **Redactor Collision Guard (`redact.mjs`)**: Never embed multi-kilobyte unbroken base64/hex blobs or literal `/mcp/<64-hex>`, `sk-...`, or `token/secret/api_key = "<8+ chars>"` strings inside `batch_action.files`/`edits`; build test fixtures dynamically (`'a'.repeat(64)`) and synthesize large rasters directly in host Python scripts so `redact.mjs` never scrubs source literals into `[REDACTED]`.
   - **Delete Temp Helpers BEFORE Post-Edit Jev Notary**: Because `batch_action.searches` executes *before* `files`/`edits`, unlink temporary `_tmp*.py` / `oracle_test.*` scripts at the end of verification and run `searches: [{ code_audit: "jev", path: "..." }]` (`127.0.0.1:11436`, Ed25519 + live disk `SHA-256`) in the Check/Act call **after** permanent edits land on disk (max 2–3 files per call).
   - **Python & Process Spawning**: Use `python -P` (`PYTHONSAFEPATH`, never `-E` when user site-packages like `cv2`/`PIL` are required), and invoke `'node'` via `PATH` rather than `C:\Program Files\...` path literals inside `dsh_exec.args`.
2. **Warm Python, Node & Headless Blender Kernels (`daemon_exec.action = "kernel_exec"`)**:
   - Reuse warm IPC sessions (`session: "py-lab"`, `executable: "python" | "blender" | "node"`) to eliminate `2–5s` cold-spawn overhead.

## 4. Anti-White-Screen, Vision Engine v2.0, Zero-Flicker Video & Studio Media Protocol (`v7.5.0`)

1. **Save User-Facing Renders in `renders/` with Versioned Filenames**:
   - Internal paths (`.agents/`, `.artifacts/`, credentials) are blocked on `/api/media` (`isSensitiveInternalMediaPath`). Save user-facing images/videos in `renders/` using **new versioned filenames** on recapture.
2. **Sybill-Safe Registration, Two-Tier `4K/8K` Vision Engine (`read_file` & `media_vision`) & Bare `[LOCAL_MEDIA:...]` Lines**:
   - **Display vs. Pixel Inspection**: Plain `read_file({ path })` registers `[LOCAL_MEDIA:...]` and returns `<250`-token `visionTelemetry` (`width`, `height`, `pHash`, `sharpnessScore`, `neuralAvaScore`, `qualityFlags`) while omitting `>12 KB` Base64 (`b64DataOmitted: true`). Whenever Cloud Gemini must visually inspect image pixels in its sandbox, pass `viewMode: "overview"` (sharp `<=1600px` WebP in JSON `b64Data`), `crop: { x, y, w, h }` (**1:1 native pixel ROI**), `viewMode: "tiles"` (`6%` seam overlap), or `viewMode: "contact_sheet"` (`#01..#25` grid).
   - **100%-Res Multilingual OCR, Read-Only Mounts & 2-Phase Sorting (`media_vision`)**: Call `media_vision` (`action: "inspect"` for 100%-res Vietnamese+English ONNX RapidOCR + `Tesseract vie+eng` + `recommendedRois`; `action: "compare"` for SSIM/Delta-E/sharpness + `gemini-decision-2` ranking; `action: "mount_add"` for zero-pollution read-only external photo mounts; `action: "curate_plan" -> "curate_apply" -> "curate_undo"` for burst hero selection, blur quarantine, `@Local MCP 2` `open_clip` + `gemini-decision-2` tie-breaking, and SHA-256 rollback).
   - Register user-facing media via `visual_eval`, `verify_artifact`, `media_vision`, or `read_file`, then emit bare workspace-scoped tags on their own plain-text line:
     - Image / Video / Audio: `[LOCAL_MEDIA:image|<rel_path>?ws=<ws>]` · `[LOCAL_MEDIA:video|<rel_path>?ws=<ws>]` · `[LOCAL_MEDIA:audio|<rel_path>?ws=<ws>]`
     - GPU A/B Compare Slider: `[LOCAL_MEDIA:compare|<before>|<after>?ws=<ws>]`
     - WebGL `.glb` 3D Turntable: `[LOCAL_MEDIA:model|<mesh.glb>?ws=<ws>]`
   - **Default Sound Engineering (`audacity-cli`)**: Use Audacity 3.7.7 CLI (`mod-script-pipe` Named Pipes `\\.\pipe\ToSrvPipe` & `\\.\pipe\FromSrvPipe`) by default for all audio mastering, loudness normalization, silence/breath control, and `/audio-studio` `.md`/`.json` review execution via `dsh_exec({ workspace: "<ws>", executable: "audacity-cli", args: ["master", "<in>", "--preset", "podcast"] })` or `args: ["apply-review", "<review.json>", "--in", "<in>"]`.
   - When editing `chrome-extension/` or `bridge.mjs`, load `references/chrome-extension-invariants.md`.
3. **Turn-1 User Attachment & Markup Persistence (`references/`)**:
   - Public share links (`share.gemini.google/*`) strip user-uploaded images; whenever a prompt includes an uploaded markup, layout sketch, or reference image needed across multi-step builds, persist the image or its extracted coordinates into `<workspace>/references/` on Turn 1 before starting long renders.

## 5. Complementary Ecosystem Toolkit (`v8.0`, via `dsh_exec`)

- **Headless Desktop UI (`agent-desktop`)**: Prefer `dsh_exec({ executable: "agent-desktop", args: ["snapshot", "--app", "<App>", "-i"] })` over coordinate clicks in `wincli.mjs`—operates via OS accessibility refs (`@snap:e8`) without stealing focus or mouse control.
- **Browser Automation & Live Debugging (`agent-browser`, `chrome-devtools`)**: Use `agent-browser` (`open`, `snapshot -i`, `click @e1`) for token-lean web flows, and `chrome-devtools` for live console, network waterfall, and source-mapped stack trace debugging.
- **Structural AST Refactoring (`sg` / `ast-grep`)**: Use `dsh_exec({ executable: "sg", args: ["run", "-p", "<pattern>", "-l", "js", "."] })` for syntax-aware cross-file search and rewrites.
- **CLI Compression (`rtk`)**: Prefix noisy `git`, `cargo`, `npm`, or test commands with `executable: "rtk"` for 60–90% stdout token savings in <25 ms (`rtk gain` shows savings).
- **Zero-Secret Egress (`egress-proxy`) & Health (`ecosystem-cli`)**: Run `dsh_exec({ executable: "ecosystem-cli", args: ["doctor"] })` to verify installed binaries, `args: ["provenance", "check"]` for evidence-linked memory staleness, or `args: ["recipes", "match", "<query>"]` for reusable tool recipes.

