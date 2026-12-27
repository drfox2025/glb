<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo/gemini-local-bridge-horizontal-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo/gemini-local-bridge-horizontal-light.svg">
    <img src="./assets/logo/gemini-local-bridge-horizontal-dark.svg" alt="Gemini Local Bridge (GLB)" width="100%">
  </picture>
</p>

# Gemini Local Bridge (GLB)

<p align="center">
  <a href="https://github.com/drfox2025/glb/releases/tag/v0.0.3"><img src="https://img.shields.io/badge/release-v0.0.3-0f766e?style=flat-square" alt="Release v0.0.3"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.0.0-16a34a?style=flat-square&logo=node.js&logoColor=white" alt="Node >=20">
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-2563eb?style=flat-square" alt="MCP Streamable HTTP">
  <img src="https://img.shields.io/badge/extension-Chrome%20%26%20Firefox%20MV3-ea580c?style=flat-square" alt="Chrome & Firefox MV3">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-4b5563?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <b><a href="#quick-start-4-steps-to-connect-gemini">Quick Start</a></b> ·
  <b><a href="#whats-new-in-v003">What's New in v0.0.3</a></b> ·
  <b><a href="#managing-the-hq-dashboard-http1270018788">HQ Dashboard & CLI</a></b> ·
  <b><a href="#about-this-skeleton--modular-upgrades">Modular Harnesses</a></b> ·
  <b><a href="#-hướng-dẫn-sử-dụng-tiếng-việt">🇻🇳 Tiếng Việt</a></b>
</p>

> **A forkable Cloud-to-Local MCP framework** connecting Cloud Gemini (`gemini.google.com`) and desktop AI IDEs to your local workspaces — featuring **Multi-Account Shared-Project Concurrency**, **4-Layer Time-Machine Undo**, **Docker / Host-Lite isolation**, **`cloudflared` HTTPS**, an **HQ Dashboard**, and **pluggable coding harnesses**.

**MIT Licensed · Single runtime npm dependency (`@modelcontextprotocol/sdk`) · Windows, macOS & Linux**

---

## What's New in `v0.0.3`

- **Cloud Gemini Long-Task Endurance & `?profile=slim` 9-Tool Schema Diet (`bridge.mjs`, `src/bridge/bridge-bootstrap.mjs`)** — Cuts per-turn MCP tool schema bytes by **`~65%`** on real Cloud Gemini (`User-Agent: Google`) sessions when `?profile=slim` or `X-MCP-Client-Profile: slim` is active (with 1-call `economizer.action = "restore_tools"` expansion), isolates `200 KB / 250 KB` context budgets per conversation (`conv:<id>` / `sess:<key>`) so concurrent chats never bleed handoff banners, auto-writes `.agents/CONTINUATION_BRIEF.md` on compaction for 1-call `workspace_bootstrap({ compact: true })` tab resume, scopes `follow_up` job checks per session/conversation, caps `nativeJobs` persistence at `<= 104` entries, preserves `/u/<n>/` multi-account scheduler wake URLs alongside `plan_continue`, and ships `npm run audit:longtask` (`scripts/long-task-endurance-audit.mjs`).
- **Closed-Loop Per-Chat Skill Modulator `v3.1` (`src/mesh/smart-planner-catalog.mjs`, `src/ide/ide-subagents.mjs`)** — Replaces static skill pinning with a phase-aware closed-loop modulator (`0–3` focal skills per turn, `3`-turn cold-skill eviction, empirical workspace outcome priors, `< 300 B` delta nudges, and clean zero-prior resets once `TASK_PLAN.md` items are marked `- [x]`).
- **5-Stage Zero-Dependency Win32 Rust Hybrid Core (`crates/`, `~1.44 MB` Total, Automatic Node Fallbacks)** — Optional zero-crate Rust accelerators for Job Object supervision (`mcp-runner`), multi-threaded Time-Machine NTFS/CAS scanning (`mcp-fs-cas`, `12.6x–14.4x` faster), 4K WIC image forensics & IEEE-754 `f32`-welded `.glb` half-edge manifold auditing (`mcp-media-glb`, `21.8x–32.2x` faster), BM25 + PageRank code indexing (`mcp-code-index`, `32.7x–93.8x` faster), and delta CPU/RAM host guarding (`mcp-host-guard`, `284x–499x` faster).
- **Reactive 3D Blender Co-Pilot Sidecar (`batch_action.blender_copilot`) & PersonaLoop `v4.0` Offline QA Swarm** — Persistent headless Blender 4.x/5.x JSONL daemon (`~4 ms` warm `bmesh` + `BVHTree` spatial/manifold audit, `1920×1440` 4-view blueprint contact sheets, atomic `.blend` rollback, and `MCP_THERMAL_GUARD_HOSTS` laptop thermal protection) plus 18 offline human-behavior QA personas (`Level 1–4` Officer, Gamer, Artist & UX archetypes across Web/Canvas, Win32, Android & Godot 4).

<details>
<summary><b>Highlights from <code>v0.0.2</code></b></summary>

- **Unified Bottom-Right Extension Control & Trusted-Types Shadow DOM (`chrome-extension/content.js`, `background.js`)** — Consolidates Auto-Pilot and Time-Machine into **one** `56×58px` draggable bottom-right HUD (`#gemini-autopilot-badge`) + anchored zero-`.innerHTML` Shadow DOM popover (`#gemini-autopilot-popover`, compliant with `gemini.google.com` Trusted Types CSP). Click the badge to open **Project Bind**, **Safety Mode** (`inherit` · `read_only` · `ask` · `paused`), **Mid-Turn Steer** (`This Chat` / `Shared Proj`), **`conversation_safe` 1-Click Undo**, **Rebind Tunnel**, and **Auto-Pilot Pause/Nudge** (`▶` button nudges immediately; `Shift+Click` toggles Pause/Resume; `Esc` or outside click closes cleanly).
- **Non-Blocking Async 4-Layer Time-Machine Rollback (`src/ide/time-machine.mjs`, `bridge.mjs`)** — Isolated Shadow Git Vault (`.agents/undo.git` with lock-free per-call index) + Same-Volume Binary CAS (`.agents/cas/`, zero `C:` temp-drive exhaustion) + 14-day Soft-Trash Quarantine (`.agents/trash/`) + WAL-safe SQLite backups + event-loop-yielding `beginTimeMachineTurnAsync` (`<250ms` max drift, `mtime+size` ledger cache, concurrent baseline deduplication, and symlink-jailed pre/post target resolution) + automatic `[WORKSPACE ROLLED BACK BY USER]` agent injection.
- **Multi-Account Shared-Folder Concurrency & `/u/<n>/` Scheduled-Tab Routing (`src/mesh/session-hub.mjs`, `chrome-extension/background.js`)** — Multiple Gemini chats across `/u/0`, `/u/1`, `/u/6` and local IDEs can work **concurrently on the same project folder** (`many-to-one` binding) while scheduled task wakeups preserve the active `/u/<n>/` account prefix and `/app/` or `/gem/` route (`<= 2` auto-open attempts per run).
- **Host Resource Guard, Freeze Self-Heal & Windows Atomic State Writes (`src/infra/host-resource-guard.mjs`, `mcp-autostart-daemon.mjs`, `src/memory/shared-progress.mjs`)** — Automatic background CPU affinity + `BELOW_NORMAL` priority throttling for local ONNX evaluators, superseded IDE/MCP sidecar reaping, inter-process reconcile locking (`acquireInterProcessLock`), unresponsive child-bridge freeze recovery (`createBridgeFreezeTracker`), active-traffic Funnel RTT protection, 5-minute `rtk` binary cache, and per-file `EPERM`/`EBUSY`/`EACCES` atomic rename retry queues on Windows.
- **1-Line Bootstrap, Quick-Tunnel `429` Backoff & Cross-Browser MV3** — Zero-prerequisite `bootstrap.ps1` / `bootstrap.sh` installers with deterministic 32-char Chromium Extension ID generation, Firefox MV3 manifest (`chrome-extension/manifest.firefox.json`), and persisted Cloudflare `429` exponential backoff (`1m -> 5m -> 15m -> 30m -> 60m`).

</details>

---

## Quick Start: 4 Steps to Connect Gemini

### Step 1 — Run GLB

**Fastest — 1-Line Bootstrap (Windows PowerShell or macOS/Linux)**
```powershell
# Windows (PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.ps1 | iex"
```
```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.sh | bash
```

<details>
<summary><b>🤖 Or Paste This Prompt to Your Local Coding Agent (Claude Code / Codex / Cursor / Antigravity)</b></summary>

```text
Clone https://github.com/drfox2025/glb.git into ~/gemini-local-bridge, run `npm install`, `npm run build:ext`, and `npm run doctor`, register local IDEs with `npm run setup:ides`, start the bridge (`npm start`), and print the HQ Dashboard URL (http://127.0.0.1:8788) plus unpacked Chrome/Firefox extension path.
```
</details>

**Option A — Docker (Recommended, Zero Host Installs)**
Includes Node 22, Python 3, `git`, `ripgrep`, and **Cloudflare `cloudflared`** (`amd64` / `arm64`) inside a non-root container. Starts a live public `https://*.trycloudflare.com` endpoint automatically with no account needed.

```bash
git clone https://github.com/drfox2025/glb.git
cd glb
docker compose up -d --build glb
```

- Pass `TUNNEL_PROVIDER=local` in `docker-compose.yml` (or `-e TUNNEL_PROVIDER=local`) for loopback-only mode without a public tunnel.
- Build with `--build-arg INSTALL_CLOUDFLARED=0` if you want to skip bundling `cloudflared`.

**Option B — Local Node.js 20+**
Docker is optional (falls back to Host-Lite mode if Docker isn't running). For public HTTPS outside Docker, install either **Cloudflare `cloudflared`** (`winget install Cloudflare.cloudflared` / `brew install cloudflared`) or **Tailscale** with **Funnel** enabled.

```bash
npm install
npm run doctor      # check Node, SDK, Docker, tunnels & harnesses
npm run quickstart  # start bridge (:8787) + HQ dashboard (:8788) and open browser
```

One-click launchers: `Start-Gemini-Local-Bridge.bat` (Windows) · `Start-Gemini-Local-Bridge.command` (macOS) · `./start.sh` (Linux).

**Option C — Local AI IDEs Only (No Tunnel Needed)**
Auto-register GLB in installed IDEs (Claude Desktop, Cursor, Windsurf, VS Code, Antigravity, Codex):

```bash
npm run setup:ides
```

---

### Step 2 — Get the Connector URL

1. Open the HQ Dashboard at **`http://127.0.0.1:8788`** (or check container logs with `docker compose logs -f glb` — note that secrets are redacted in logs).
2. Under **Cloud connector setup**, click **`Copy Complete URL`** (or the **`🔗 Copy MCP URL`** button in the top bar).
   - It looks like: `https://<your-tunnel-domain>/mcp/<YOUR_256_BIT_SECRET>`
   - If your client separates URL and token, use **Option 2: Base URL + Password** (`Copy Base URL` + `Show` / `Copy Secret`).
3. Keep this URL private — anyone with the full URL can reach your connected workspace.

---

### Step 3 — Add It to Gemini Web

1. Open **`gemini.google.com`** and add a new Custom MCP Connector (for example, named **`Local MCP`** or **`GLB`**).
2. Paste your copied `https://<your-tunnel-domain>/mcp/<YOUR_256_BIT_SECRET>` URL (no trailing slash).
3. Tag it in any chat:
   - `@Local MCP list the files in my workspace and summarize WELCOME.md`
   - `@Local MCP run the tests and explain any failures`

*(Optional)* Load the unpacked **`chrome-extension/`** folder in `chrome://extensions` (Developer mode) — or `manifest.firefox.json` in Firefox `about:debugging` (`>= 128`) — for inline image/video/3D media cards, Auto-Pilot wakeups, and the **unified single bottom-right Shadow DOM control button** (Project Bind, Safety Mode, Live Steer, `1-Click Undo`, and Tunnel Rebind).

---

### Step 4 — Using Gemini: Chat Mode vs Task Mode

GLB supports both quick conversational turns and long autonomous builds. Switch execution mode anytime inside the HQ Dashboard (**`One-Shot`**, **`Task Mode`**, or **`Interactive`**) or via `.env` (`BRIDGE_EXECUTION_MODE`).

| Mode | Best For | How It Behaves | Example Prompt |
| :--- | :--- | :--- | :--- |
| **Chat Mode** (`One-Shot` / `Interactive`) | Quick Q&A, reading files, code review, small single-file edits, running a fast command | Runs each tool call directly and returns results in the current turn | `@Local MCP explain how launcher.mjs picks the HTTPS tunnel provider` |
| **Task Mode** (`Task Mode`) | Multi-file features, refactors, build-test-fix loops, and long-running jobs (`>30s`) | Tracks a **`Task plan`** checklist, auto-backgrounds slow commands (`>28s`) with live log polling, and writes checkpoint handoffs so long work survives context compaction | `@Local MCP add input validation to src/server.mjs, write unit tests, run npm test until green, and summarize the diff` |

---

## Managing the HQ Dashboard (`http://127.0.0.1:8788`)

The **`Gemini Local Bridge (GLB) HQ`** dashboard is your local control panel for workspaces, runtime controls, logs, and credentials:

- **Cloud connector setup:** Copy your live MCP URL (`Copy Complete URL`), switch to `Base URL + Password`, or rotate keys under **`🔐 Credentials`** / **`Generate 24/7 Key`** (remember to update Gemini if you rotate the secret).
- **Target & Working Directories (`Manage Projects`):** Add folders (**`+ Add Project`**), switch the active workspace (**`Switch Target`**), and click **`Save directories`**.
- **HQ Monitoring Views:** Inspect **`Servers`**, **`Projects`**, **`Connections`**, **`Windows`**, **`Logs`**, and **`Gallery`** from one place.
- **Task Plan & Memory:** Add or track checklist items (**`+ Add Task`**), reset the tool-call budget meter (**`Reset Meter`**), and export context with **`Copy Handoff Brief`**.
- **Runtime Controls:** Apply config changes without dropping connections (**`Save settings (Zero-Drop)`** / **`Apply Live Controls`**), hot-reload runtime code (**`⚡ Hot Reload Runtime`**), or restart cleanly (**`Restart Server`**).
- **Terminal Equivalent (including Time-Machine Undo & Shared Bindings):** Manage, roll back, and steer from the CLI anytime:
  ```bash
  npm run hq -- status
  npm run hq -- timeline --project mcp
  npm run hq -- undo --conv <convId>           # Conversation-safe Undo (preserves concurrent chats!)
  npm run hq -- bind <project> --conv <convId> --mode read_only
  npm run hq -- steer "Keep exports backward-compatible" --project <project> --scope workspace
  npm run hq -- trash list
  npm run hq -- audit
  ```

---

## About This Skeleton & Modular Upgrades

This repo is intentionally structured as a **forkable starter skeleton**. Keep what you need, strip out the rest, or upgrade individual modules independently. Copy `env.example` to `.env` to override defaults (optional — GLB auto-bootstraps without it).

### 1. Plug In or Swap Coding Harnesses
All built-in workspace tools work with **zero external CLI installed**. To delegate multi-file subagent runs via `subagent_exec`, set `DEFAULT_HARNESS` in `.env`:

```ini
# Built-in presets: opencode | codex | claude | antigravity | dsh | custom
DEFAULT_HARNESS=opencode

# Optional binary overrides (auto-discovered from PATH if omitted):
# OPENCODE_BIN=opencode
# CODEX_BIN=codex
# CLAUDE_BIN=claude
# AGY_BIN=agy
# DSH_HOME=/path/to/Deepseek-harness

# Plug in ANY custom CLI coding agent (Aider, Goose, internal runner, etc.):
# CUSTOM_HARNESS_BIN=aider
# CUSTOM_HARNESS_ARGS=["--yes-always","--message","{prompt}"]
```

### 2. Add, Modify, or Remove Coding & Workspace Tools
| Module | Path | What to Customize |
| :--- | :--- | :--- |
| **Tool schemas & routing** | `src/bridge/bridge-schemas.mjs` | Add/prune exposed MCP tools and tune descriptions for Gemini |
| **Server core & security** | `bridge.mjs`, `src/security/` | Path-token auth, redaction, rate limiting, owner approval gates |
| **Coding & search tools** | `src/ide/` | File/AST search, git snapshots, syntax checks, subagent runners, worktrees |
| **Sandbox & platform** | `src/platform/` | Docker shell isolation, container readiness, host CLI adapters |
| **Tunnels & lifecycle** | `launcher.mjs`, `src/infra/` | Configure or add HTTPS tunnel providers (`auto`, `cloudflare`, `tailscale`, `ngrok`, `local`) |
| **Skills library** | `skills/` | Drop in `<2 KB` Markdown skill files loaded on demand via `smart-planner` |
| **Multi-PC mesh & HQ** | `src/mesh/`, `hq-cli.mjs` | Optional multi-machine coordination and health auditing |

### 3. Sandbox & Approval Policy

```ini
WORKSPACE_ROOT=./workspace
BRIDGE_APPROVAL_POLICY=auto     # auto | read_auto | manual
BRIDGE_DOCKER_DISABLED=0        # 0 = Docker sandbox default, 1 = Host-Lite mode
BRIDGE_CONTAINER_MEMORY=2g
TUNNEL_PROVIDER=auto            # auto | cloudflare | tailscale | ngrok | local
```

---

## Ideas for Forks (What Else You Can Build)

- **OAuth / SSO Auth Layer:** Replace the 256-bit path-token secret with OAuth 2.1, mTLS, or reverse-proxy JWT auth for teams.
- **Domain-Specific MCP Packs:** Strip out coding tools and ship focused servers for databases, home labs, IoT/robotics, bioinformatics, 3D rendering, or document automation.
- **Minimal Single-Tool Bridges:** Keep `launcher.mjs`, `bridge.mjs`, and `src/security/`, then expose just 1–3 custom tools for ultra-lean context overhead.
- **Custom Approval & Audit UIs:** Extend `gui-server.mjs` and `public/` with Slack/Discord approvals, webhooks, or OpenTelemetry tracing.
- **CI / Remote Lab Workers:** Run the Dockerized image on ephemeral cloud VMs or Raspberry Pi nodes with bundled `cloudflared` for instant remote HTTPS access.
- **Slim Model Profiles:** Define lightweight toolsets (like `?profile=freehand`) tailored to different cloud or local LLM context budgets.

---

## Useful Commands

```bash
npm run doctor        # Check Node, SDK, workspace, Docker, tunnels & harnesses
npm run smoke         # End-to-end local MCP handshake & tool verification
npm test              # Unit & security regression test suite
npm run hq -- status  # HQ status (`audit` for 10-perspective check)
npm run setup:ides    # Auto-register GLB in local desktop AI IDEs
docker compose up -d --build glb   # Run GLB + bundled cloudflared in Docker
```

See [`SETUP.md`](./SETUP.md) for a quick configuration checklist and [`env.example`](./env.example) for all environment variables.

## 🇻🇳 Hướng dẫn sử dụng (Tiếng Việt)

> **Lưu ý quan trọng nhất:** Khi chat với Gemini, bạn **bắt buộc phải gắn thẻ MCP** (ví dụ `@Local MCP` hoặc đúng tên connector bạn đã đặt) trong tin nhắn nếu muốn Gemini **đọc, ghi, sửa file hoặc chạy lệnh** tại workspace trên máy tính. Nếu không có thẻ `@...`, Gemini sẽ chỉ trả lời bình thường và **không truy cập** vào máy của bạn.

### 1. Chạy GLB (Phiên bản `v0.0.3`)

> **Điểm mới trong `v0.0.3`:**
> - **Tối ưu tác vụ chạy dài nhiều giờ trên Cloud Gemini (`?profile=slim` + cô lập ngữ cảnh theo từng tab chat):** Giảm **`~65%`** dung lượng schema công cụ với `?profile=slim` (khôi phục linh hoạt bất kỳ tool nào chỉ với 1 lệnh `restore_tools`), tách riêng bộ đếm ngữ cảnh `200 KB / 250 KB` cho từng cuộc hội thoại (`conv:<id>`) để các tab chạy song song không làm nhiễu cảnh báo của nhau, tự động xuất `.agents/CONTINUATION_BRIEF.md` khi nén ngữ cảnh để chuyển sang tab mới bằng 1 lệnh `workspace_bootstrap({ compact: true })`, cô lập quyền đóng `follow_up` theo phiên, khóa trần `104` background jobs chống lỗi khởi động lại, và bổ sung bộ kiểm thử độ bền `npm run audit:longtask`.
> - **Bộ điều phối kỹ năng khép kín `Smart-Planner v3.1`:** Tự động chọn `0–3` kỹ năng trọng tâm theo giai đoạn hội thoại, thu hồi kỹ năng nguội sau `3` lượt để giữ gọn prompt, và xóa sạch thiên kiến cũ ngay khi mục trong `TASK_PLAN.md` được đánh dấu hoàn thành `- [x]`.
> - **Kiến trúc lai Rust 5 tầng không phụ thuộc ngoài (`crates/`, tổng `~1.44 MB`) & Blender 3D Co-Pilot + PersonaLoop `v4.0`:** Tăng tốc quét NTFS/CAS (`12.6x–14.4x`), kiểm định ảnh 4K & lưới `.glb` watertight (`21.8x–32.2x`), chỉ mục mã nguồn BM25/PageRank (`32.7x–93.8x`), giám sát CPU/RAM (`284x–499x`), tích hợp sidecar Blender 3D phản hồi tức thì (`batch_action.blender_copilot`, `~4 ms` warm audit + bản vẽ kỹ thuật 4 góc nhìn `1920×1440`) và 18 agent kiểm thử hành vi người dùng offline `PersonaLoop v4.0` (`v0.0.2` Unified Shadow DOM HUD & 4-Layer Time-Machine vẫn được giữ trọn vẹn).

**Nhanh nhất — Cài đặt tự động bằng 1 dòng lệnh:**
```powershell
# Windows (PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.ps1 | iex"
```
```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.sh | bash
```

**Cách 1 — Dùng Docker (Khuyên dùng, không cần cài thêm trên máy)**
Container đã tích hợp sẵn Node 22, Python 3, `git`, `ripgrep` và **Cloudflare `cloudflared`** (`amd64` / `arm64`). Khi chạy, hệ thống tự động tạo link `https://*.trycloudflare.com` công khai mà không cần đăng nhập tài khoản Cloudflare.

```bash
git clone https://github.com/drfox2025/glb.git
cd glb
docker compose up -d --build glb
```

- Nếu chỉ muốn dùng nội bộ (không tạo link public): thêm `TUNNEL_PROVIDER=local`.
- Nếu không muốn đóng gói `cloudflared`: build với `--build-arg INSTALL_CLOUDFLARED=0`.

**Cách 2 — Chạy trực tiếp bằng Node.js 20+**
Docker là tùy chọn (nếu không bật Docker, GLB tự chạy chế độ Host-Lite). Để lấy HTTPS công khai ngoài Docker, hãy cài **Cloudflare `cloudflared`** (`winget install Cloudflare.cloudflared` / `brew install cloudflared`) hoặc **Tailscale Funnel**.

```bash
npm install
npm run doctor      # kiểm tra nhanh Node, SDK, Docker, tunnel & harness
npm run quickstart  # chạy bridge (:8787) + dashboard (:8788) và mở trình duyệt
```

Hoặc mở bằng file 1-click: `Start-Gemini-Local-Bridge.bat` (Windows) · `Start-Gemini-Local-Bridge.command` (macOS) · `./start.sh` (Linux).

---

### 2. Lấy URL và kết nối với Gemini Web

1. Mở HQ Dashboard tại **`http://127.0.0.1:8788`** (hoặc xem log bằng `docker compose logs -f glb`, trong đó secret luôn được ẩn để đảm bảo an toàn).
2. Tại mục **Cloud connector setup**, bấm **`Copy Complete URL`** (hoặc nút **`🔗 Copy MCP URL`** trên thanh tiêu đề).
   - URL có dạng: `https://<ten-mien-tunnel>/mcp/<MA_BI_MAT_256_BIT>`
   - Nếu công cụ của bạn tách riêng địa chỉ và mật khẩu, dùng **Option 2: Base URL + Password** (`Copy Base URL` + `Show` / `Copy Secret`).
   - **Không chia sẻ URL đầy đủ này** cho người khác vì đây là chìa khóa truy cập workspace của bạn.
3. Vào **`gemini.google.com`** → thêm một Custom MCP Connector (đặt tên ví dụ **`Local MCP`** hoặc **`GLB`**) → dán URL vừa copy (không có dấu `/` ở cuối).

---

### 3. Sử dụng với Gemini (Bắt buộc gắn thẻ `@MCP`)

Luôn đặt thẻ **`@Local MCP`** (đúng tên bạn đã đặt khi kết nối) trong yêu cầu mỗi khi cần thao tác trên máy:

- ✅ **Đúng (Gemini sẽ thao tác trực tiếp trên workspace):**
  - `@Local MCP liệt kê các file trong workspace và tóm tắt file README.md`
  - `@Local MCP sửa lỗi hàm xử lý URL trong src/server.mjs rồi chạy npm test`
- ❌ **Chưa gắn thẻ (Gemini không đọc/ghi file local):**
  - `tóm tắt file README.md trong máy tôi`

**Chọn chế độ chạy trên Gemini (Chat Mode vs Task Mode):**
- **Chat Mode (`One-Shot` / `Interactive`):** phù hợp hỏi đáp nhanh, đọc file, review code, sửa nhỏ 1 file hoặc chạy lệnh ngắn.
- **Task Mode (`Task Mode`):** phù hợp tính năng nhiều file, refactor lớn, vòng lặp build–test–sửa lỗi và các tác vụ chạy lâu (`>28 giây` tự động chạy nền, theo dõi log trực tiếp, lưu **`Task plan`** và checkpoint để không mất ngữ cảnh).

---

### 4. Quản lý HQ Dashboard (`http://127.0.0.1:8788`)

Dashboard **`Gemini Local Bridge (GLB) HQ`** là nơi điều khiển toàn bộ dự án, quyền truy cập và theo dõi hệ thống:

- **Kết nối & bảo mật:** Copy URL kết nối (**`Copy Complete URL`**), hoặc tạo lại khóa mới tại **`🔐 Credentials`** / **`Generate 24/7 Key`** (nếu đổi khóa, nhớ cập nhật lại URL bên Gemini).
- **Quản lý thư mục dự án (`Manage Projects`):** Bấm **`+ Add Project`** để thêm workspace mới, **`Switch Target`** để đổi dự án đang hoạt động, và **`Save directories`** để lưu.
- **Giám sát hệ thống:** Chuyển nhanh giữa các mục **`Servers`**, **`Projects`**, **`Connections`**, **`Windows`**, **`Logs`**, và **`Gallery`**.
- **Theo dõi công việc dài:** Thêm/xem checklist trong **`Task plan`** (**`+ Add Task`**), đặt lại bộ đếm với **`Reset Meter`**, hoặc xuất tóm tắt ngữ cảnh qua **`Copy Handoff Brief`**.
- **Điều khiển runtime:** Áp dụng thay đổi không làm rớt kết nối (**`Save settings (Zero-Drop)`** / **`Apply Live Controls`**), nạp nóng code (**`⚡ Hot Reload Runtime`**), hoặc khởi động lại (**`Restart Server`**).
- **Dùng nhanh qua terminal (bao gồm Time-Machine Undo & Steer):**
  `npm run hq -- status` · `npm run hq -- timeline` · `npm run hq -- undo --conv <convId>` · `npm run hq -- trash list` · `npm run hq -- audit`.

---

### 5. Cài và dùng Chrome Extension (`Gemini Local Bridge Auto-Pilot`)

Tiện ích mở rộng **`Gemini Local Bridge Auto-Pilot (GLB)`** (Manifest V3, nằm trong thư mục `chrome-extension/`) là tùy chọn rất nên cài nếu bạn hay chạy tác vụ dài trên Gemini Web:

1. Mở Chrome và truy cập **`chrome://extensions`**.
2. Bật công tắc **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
3. Bấm **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục **`chrome-extension/`** bên trong repo `glb`.
4. **Tính năng chính khi dùng kèm Gemini Web:**
   - **Auto-Pilot wakeup:** tự động đánh thức tab Gemini khi các job chạy nền hoàn tất.
   - **Always-Allow helper:** hỗ trợ giữ luồng thực thi mượt mà khi bạn chạy nhiều bước.
   - **Inline local media:** xem trực tiếp ảnh, video và mô hình 3D `.glb` từ workspace ngay trong khung chat Gemini.

---

## License

[MIT](./LICENSE) — Copyright (c) 2026 [drfox2025](https://github.com/drfox2025)
