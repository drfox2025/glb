import { createRequire } from 'node:module';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const localRoot = fileURLToPath(new URL('../..', import.meta.url));

export function getDshCandidateDirs(env = process.env) {
  const fromEnv = env?.GLB_DSH_SEARCH_DIRS
    ? String(env.GLB_DSH_SEARCH_DIRS).split(path.delimiter).map((d) => d.trim()).filter(Boolean).map((d) => path.resolve(d))
    : [];
  const parentDir = path.resolve(localRoot, '..');
  const grandParentDir = path.resolve(localRoot, '..', '..');
  const baseNames = ['Deepseek_harness_v022', 'Deepseek-harness-v022', 'Deepseek-harness', 'Deepseek_harness'];
  const candidates = [
    ...fromEnv,
    path.join(localRoot, '.dsh-runtime'),
    ...baseNames.map((name) => path.join(parentDir, name)),
    ...baseNames.map((name) => path.join(grandParentDir, name))
  ];
  return [...new Set(candidates.map((p) => path.resolve(p)))];
}

export function hasDshBuiltRuntime(dir) {
  return Boolean(
    dir &&
    existsSync(path.join(dir, 'package.json')) &&
    (
      existsSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')) ||
      existsSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    )
  );
}

export function hasDshSourceTree(dir) {
  return Boolean(
    dir &&
    existsSync(path.join(dir, 'tsconfig.json')) &&
    (
      existsSync(path.join(dir, 'packages', 'boot', 'app-boot', 'src', 'index.ts')) ||
      existsSync(path.join(dir, 'packages', 'boot', 'app-boot', 'lib', 'index.js'))
    )
  );
}

export function isDshV022Runtime(dir) {
  if (!dir) return false;
  if (hasDshBuiltRuntime(dir)) return true;
  return existsSync(path.join(dir, 'packages', 'ptc-runtime')) || existsSync(path.join(dir, 'packages', 'bundle', 'acp-app'));
}

export function hasPrebuiltDshBoot(dir) {
  if (!dir) return false;
  if (hasDshBuiltRuntime(dir)) return true;
  return (
    existsSync(path.join(dir, 'packages', 'boot', 'app-boot', 'lib', 'index.js')) &&
    existsSync(path.join(dir, 'packages', 'core', 'tools', 'lib', 'index.js'))
  );
}

export function getDshInstalledVersion(dir) {
  const effective = resolveDshSourceHome(dir) ?? dir;
  if (!effective) return null;
  for (const rel of [
    ['node_modules', '@deepseek-ai', 'dsh', 'package.json'],
    ['node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'],
    ['package.json']
  ]) {
    try {
      const p = path.join(effective, ...rel);
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        if (parsed?.version) return String(parsed.version);
      }
    } catch {}
  }
  return null;
}

export function resolveDshSourceHome(home = process.env.BRIDGE_DSH_SOURCE ?? process.env.DSH_HOME) {
  if (home) {
    const resolved = path.resolve(home);
    const isLegacyUnmigratedDsh = /^deepseek[_-]harness$/i.test(path.basename(resolved)) && !isDshV022Runtime(resolved);
    if (!isLegacyUnmigratedDsh && (hasDshBuiltRuntime(resolved) || hasDshSourceTree(resolved))) return resolved;
    // Only auto-fallback to system DSH paths when home was defaulted to the Bridge/Portable root itself
    // or points to an unmigrated sibling DSH checkout while v022 is installed.
    const isBridgeOrLegacyDsh = resolved === path.resolve(localRoot)
      || existsSync(path.join(resolved, 'bridge.mjs'))
      || /^deepseek[_-]harness$/i.test(path.basename(resolved));
    if (!isBridgeOrLegacyDsh) return undefined;
  }
  for (const cand of getDshCandidateDirs()) {
    if (hasDshBuiltRuntime(cand) || hasDshSourceTree(cand)) return cand;
  }
  return undefined;
}

function resolveDefaultDshHome(home) {
  const srcHome = resolveDshSourceHome(home);
  if (srcHome && existsSync(path.join(srcHome, 'package.json')) && existsSync(path.join(srcHome, 'node_modules'))) {
    return srcHome;
  }
  if (home) {
    const resolved = path.resolve(home);
    if (existsSync(path.join(resolved, 'package.json')) && existsSync(path.join(resolved, 'node_modules'))) {
      return resolved;
    }
  }
  for (const cand of getDshCandidateDirs()) {
    if (existsSync(path.join(cand, 'package.json')) && existsSync(path.join(cand, 'node_modules'))) return cand;
  }
  if (home && existsSync(path.join(path.resolve(home), 'package.json'))) return path.resolve(home);
  return undefined;
}

export function dependencyRequire(home = process.env.BRIDGE_DSH_SOURCE ?? process.env.DSH_HOME) {
  const resolvedHome = resolveDefaultDshHome(home);
  if (resolvedHome) {
    return createRequire(path.join(resolvedHome, 'package.json'));
  }
  return createRequire(path.join(localRoot, 'package.json'));
}

export function installedPath(name, suffix = '', home = process.env.BRIDGE_DSH_SOURCE ?? process.env.DSH_HOME) {
  // 1. Check local standalone node_modules first (only for non-@deepseek-ai packages unless explicitly requested)
  if (!name.startsWith('@deepseek-ai/')) {
    try {
      const localReq = createRequire(path.join(localRoot, 'package.json'));
      const resolved = localReq.resolve(name + suffix);
      if (existsSync(resolved)) return resolved;
    } catch {}
  }

  // 2. Otherwise resolve from DSH_HOME
  const effectiveHome = resolveDefaultDshHome(home);
  if (!effectiveHome) {
    throw Error(`Package "${name}" not found in local node_modules and DSH_HOME is not set`);
  }
  const rootPkg = path.join(path.resolve(effectiveHome), 'package.json');
  const require = createRequire(rootPkg);
  try {
    const direct = require.resolve(name + suffix);
    if (existsSync(direct)) return direct;
  } catch {}
  const dshUmbrellaPkg = path.join(effectiveHome, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  if (existsSync(dshUmbrellaPkg)) {
    try {
      return createRequire(dshUmbrellaPkg).resolve(name + suffix);
    } catch {}
  }
  const store = path.join(effectiveHome, 'node_modules', '.pnpm');
  const prefix = name.replace('/', '+') + '@';
  const found = existsSync(store) ? readdirSync(store).filter(p => p.startsWith(prefix)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  if (found.length >= 1) return createRequire(path.join(store, found.at(-1), 'package.json')).resolve(name + suffix);
  if (!name.startsWith('@deepseek-ai/')) {
    for (const altHome of getDshCandidateDirs()) {
      if (path.resolve(altHome) === path.resolve(effectiveHome)) continue;
      const altPkg = path.join(altHome, 'package.json');
      if (!existsSync(altPkg) || !existsSync(path.join(altHome, 'node_modules'))) continue;
      try {
        const altDirect = createRequire(altPkg).resolve(name + suffix);
        if (existsSync(altDirect)) return altDirect;
      } catch {}
      const altStore = path.join(altHome, 'node_modules', '.pnpm');
      const altFound = existsSync(altStore) ? readdirSync(altStore).filter(p => p.startsWith(prefix)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
      if (altFound.length >= 1) {
        try { return createRequire(path.join(altStore, altFound.at(-1), 'package.json')).resolve(name + suffix); } catch {}
      }
    }
  }
  const resolved = require.resolve(name + suffix);
  const relative = path.relative(path.join(effectiveHome, 'node_modules'), resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error(`${name} is not installed inside DSH node_modules`);
  return resolved;
}

export function resolveDshModuleUrl(pkgName, legacyRelPath = '', home = process.env.BRIDGE_DSH_SOURCE ?? process.env.DSH_HOME) {
  const effectiveHome = resolveDshSourceHome(home) ?? resolveDefaultDshHome(home) ?? home;
  if (effectiveHome) {
    try {
      return pathToFileURL(installedPath(pkgName, '', effectiveHome)).href;
    } catch {}
    if (legacyRelPath) {
      const libAlt = legacyRelPath.replace(/\/src\/index\.ts$/, '/lib/index.js').replace(/\\src\\index\.ts$/, '\\lib\\index.js');
      if (libAlt !== legacyRelPath && existsSync(path.join(effectiveHome, libAlt))) {
        return pathToFileURL(path.join(effectiveHome, libAlt)).href;
      }
      const srcCandidate = path.join(effectiveHome, legacyRelPath);
      if (existsSync(srcCandidate)) {
        return pathToFileURL(srcCandidate).href;
      }
    }
  }
  return pathToFileURL(installedPath(pkgName, '', effectiveHome)).href;
}

export async function sdk(name, suffix = '', home = process.env.BRIDGE_DSH_SOURCE ?? process.env.DSH_HOME) {
  const effectiveHome = resolveDefaultDshHome(home);
  return import(pathToFileURL(installedPath(name, suffix, effectiveHome)).href);
}
