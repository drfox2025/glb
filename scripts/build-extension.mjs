#!/usr/bin/env node
/**
 * build-extension.mjs — Cross-Browser Manifest Builder & Deterministic Chromium Extension ID Tool (GLB v0.0.2)
 *
 * 1. Generates chrome-extension/manifest.firefox.json (Firefox MV3 >= 128.0 with background.scripts + gecko ID).
 * 2. Computes deterministic 32-char [a-p] Chromium Extension ID from public RSA SPKI key (or generates & persists
 *    a local public key in .agents/extension-public-spki.b64 + manifest.json when --ensure-key is passed).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

export function computeChromiumExtensionIdFromSpkiBase64(spkiB64) {
  const der = Buffer.from(String(spkiB64 || '').trim(), 'base64');
  const hex = createHash('sha256').update(der).digest('hex').slice(0, 32);
  let extId = '';
  for (let i = 0; i < hex.length; i++) {
    const nibble = parseInt(hex[i], 16);
    extId += String.fromCharCode(97 + nibble); // 'a'..'p'
  }
  return extId;
}

export function buildFirefoxManifestObject(chromeManifest) {
  const ff = JSON.parse(JSON.stringify(chromeManifest));
  if (ff.key) delete ff.key;
  if (Array.isArray(ff.permissions)) {
    ff.permissions = ff.permissions.filter((p) => p !== 'declarativeNetRequestWithHostAccess');
  }
  // Firefox MV3 uses background.scripts instead of service_worker
  ff.background = {
    scripts: ['background.js']
  };
  ff.browser_specific_settings = {
    gecko: {
      id: 'glb-autopilot@drfox2025.github.io',
      strict_min_version: '128.0'
    }
  };
  return ff;
}

export function syncExtensionManifests({ rootDir = ROOT, extRelDir = 'chrome-extension', ensureKey = false } = {}) {
  const extDir = path.join(rootDir, extRelDir);
  const chromeManifestPath = path.join(extDir, 'manifest.json');
  if (!fs.existsSync(chromeManifestPath)) {
    throw new Error(`manifest.json not found at ${chromeManifestPath}`);
  }
  const chromeManifest = JSON.parse(fs.readFileSync(chromeManifestPath, 'utf8'));
  let spkiB64 = typeof chromeManifest.key === 'string' ? chromeManifest.key.trim() : '';

  if (ensureKey && !spkiB64) {
    const cachePath = path.join(rootDir, '.agents', 'extension-public-spki.txt');
    if (fs.existsSync(cachePath)) {
      spkiB64 = fs.readFileSync(cachePath, 'utf8').trim();
    } else {
      const { publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });
      spkiB64 = publicKey.toString('base64');
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, spkiB64 + '\n', 'utf8');
    }
    chromeManifest.key = spkiB64;
    fs.writeFileSync(chromeManifestPath, JSON.stringify(chromeManifest, null, 2) + '\n', 'utf8');
  }

  const firefoxManifest = buildFirefoxManifestObject(chromeManifest);
  const firefoxManifestPath = path.join(extDir, 'manifest.firefox.json');
  fs.writeFileSync(firefoxManifestPath, JSON.stringify(firefoxManifest, null, 2) + '\n', 'utf8');

  const extensionId = spkiB64 ? computeChromiumExtensionIdFromSpkiBase64(spkiB64) : null;
  return {
    ok: true,
    chromeManifestPath,
    firefoxManifestPath,
    extensionId,
    geckoId: firefoxManifest.browser_specific_settings.gecko.id
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  const ensureKey = process.argv.includes('--ensure-key');
  const printIdOnly = process.argv.includes('--print-id');
  const extDirIdx = process.argv.indexOf('--ext-dir');
  const extRelDir = extDirIdx >= 0 && process.argv[extDirIdx + 1] ? process.argv[extDirIdx + 1] : 'chrome-extension';
  const out = syncExtensionManifests({ rootDir: ROOT, extRelDir, ensureKey });
  if (printIdOnly) {
    process.stdout.write((out.extensionId || '') + '\n');
  } else {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  }
}
