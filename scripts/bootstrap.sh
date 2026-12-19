#!/usr/bin/env bash
# Gemini Local Bridge (GLB v0.0.2) — Zero-Prerequisite macOS / Linux 1-Liner Bootstrap
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/drfox2025/glb/main/scripts/bootstrap.sh | bash

set -euo pipefail

REPO_URL="${GLB_REPO_URL:-https://github.com/drfox2025/glb.git}"
INSTALL_DIR="${GLB_INSTALL_DIR:-$HOME/gemini-local-bridge}"

echo "[GLB v0.0.2] Bootstrapping Gemini Local Bridge into ${INSTALL_DIR} ..."

if ! command -v git >/dev/null 2>&1; then
  echo "[GLB] Error: git is required. Install git via apt/dnf/brew and re-run." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "[GLB] Installing Node.js via Homebrew..."
    brew install node
  else
    echo "[GLB] Error: Node.js >= 20 is required (https://nodejs.org)." >&2
    exit 1
  fi
fi

if ! command -v cloudflared >/dev/null 2>&1 && ! command -v tailscale >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "[GLB] Installing cloudflared via Homebrew for instant zero-account HTTPS..."
    brew install cloudflared || true
  fi
fi

if [ -d "${INSTALL_DIR}/.git" ]; then
  echo "[GLB] Updating existing GLB checkout..."
  git -c safe.directory='*' -C "${INSTALL_DIR}" checkout -- chrome-extension/manifest.json chrome-extension/manifest.firefox.json >/dev/null 2>&1 || true
  git -c safe.directory='*' -C "${INSTALL_DIR}" pull --ff-only
else
  echo "[GLB] Cloning GLB repository..."
  git clone --depth 1 "${REPO_URL}" "${INSTALL_DIR}"
fi

cd "${INSTALL_DIR}"
npm install --omit=dev --no-audit --no-fund
node scripts/build-extension.mjs --ensure-key
node launcher.mjs --setup-ides >/dev/null 2>&1 || true

if [ "${GLB_NO_START:-0}" != "1" ]; then
  echo "[GLB] Starting Gemini Local Bridge + HQ Dashboard (:8788)..."
  exec node launcher.mjs --open
fi
