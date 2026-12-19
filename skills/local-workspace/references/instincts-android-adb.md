---
domain: "android-adb"
target_skill: "local-workspace"
confidence: 0.82
instinct_count: 3
sources: ["fix_ledger"]
trust: "verified_local_telemetry"
---
# Android & Wireless ADB Recovery

Auto-clustered from verified Fix Ledger and session recovery telemetry (cluster confidence `0.82`).
- **[0.72 | fix_ledger | 1x]** *Trigger:* `CUDA out of memory VRAM Quadro M1000M ComfyUI Qwen Blender`
  - *Cause:* NODE-PRIMARY has a 2 GB Quadro M1000M GPU, while peer node NODE-PEER-2 has an RTX 4060 Ti (16 GB VRAM) + GTX 1070 (8 GB VRAM) and 88 CPU cores.
  - *Action:* Use mesh_dispatch with prefer:"gpu" (or callPeerMcp to NODE-PEER-2) for >=4 GB VRAM AI/render workloads while keeping ADB/coordinator tasks on NODE-PRIMARY.
- **[0.72 | fix_ledger | 1x]** *Trigger:* `FileNotFoundError WinError 2 adb devices platform-tools`
  - *Cause:* adb.exe is installed under %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe and not always on system PATH.
  - *Action:* Resolve adb via resolveAdbBin() in androidcli.mjs or %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe instead of bare "adb".
- **[0.72 | fix_ledger | 1x]** *Trigger:* `Galaxy S22 Ultra or Note 10 Lite offline sleeping ADB 5555`
  - *Cause:* Wi-Fi power save or unplugged USB changed endpoint state between <PRIMARY_SERIAL> / <DEVICE_LAN_IP>:5555 and <SECONDARY_SERIAL>.
  - *Action:* Query http://127.0.0.1:8808/api/wifi-kick for S22 MCP or http://127.0.0.1:8798/api/status for Note MCP via mcp-autostart-daemon.
