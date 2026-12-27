#!/usr/bin/env node
/**
 * install_personaloop_antigravity.mjs — Installs & synchronizes PersonaLoop v4.0
 * (core multi-file `personaloop` skill + 4 specialist offline testing skills + 7 MCP tools)
 * across Antigravity IDE/CLI, ~/.gemini/config/plugins, ~/.gemini/config/skills,
 * ~/.gemini/skill-library, ~/.agents/skills, ~/.codex/skills, sibling Portable folders, and PATH shims.
 */

import os from 'node:os';
import path from 'node:path';
import fsSync, { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MCP_TOOLS, ANTIGRAVITY_INSTRUCTIONS } from '../src/eval/personaloop-mcp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename), '..');

const NODE_EXE = process.execPath;
const MCP_SCRIPT = path.join(__dirname, 'src/eval/personaloop-mcp.mjs');

const SKILL_METAS = {
  personaloop: {
    domain: 'core',
    tags: ['qa', 'testing', 'personaloop', 'human-behavior', 'ux', 'win32', 'android', 'godot', 'report'],
    description:
      'Run resource-safe, realistic human-behavior QA testing and developer UX/performance diagnostics across Web/Canvas/WebGL, Native Windows Desktop (Win32/egui/wgpu), Android devices, and Godot 4 games using the PersonaLoop v4.0 engine.'
  },
  'personaloop-testing-agent': {
    domain: 'core',
    tags: ['qa', 'testing', 'offline', 'personaloop', 'human-behavior', 'antigravity', 'swarm'],
    description:
      'Use when testing any web app, Canvas/WebGL studio, Native Windows Desktop app (win32:), Android app (android:), HTML report, or Godot 4 game (godot:) offline like a real human user. Coordinates the 18 PersonaLoop v4.0 human-behavior testing agents.'
  },
  'personaloop-officer': {
    domain: 'core',
    tags: ['qa', 'officer', 'productivity', 'forms', 'enterprise', 'win32', 'offline'],
    description:
      'Use when testing forms, dashboards, admin panels, spreadsheets, desktop apps (win32:), or document workflows offline as an Officer persona across Beginner, Intermediate, Professional, and Elite mastery tiers.'
  },
  'personaloop-gamer': {
    domain: 'gamedev',
    tags: ['qa', 'gamer', 'godot', 'latency', 'hotkeys', 'combat', 'offline'],
    description:
      'Use when playtesting browser/Canvas/WebGL games, Godot 4 projects (godot:), native desktop games (win32:), combat mechanics, or high-APM interfaces offline across Newbie (45 APM) to Champion (285 APM) gamer personas.'
  },
  'personaloop-artist': {
    domain: 'core',
    tags: ['qa', 'artist', 'design', 'contrast', 'typography', 'svg', 'offline'],
    description:
      'Use when auditing visual interfaces, creative/vector/3D/photo studios, desktop creative apps (win32:), typography, WCAG AA >= 4.5:1 high-contrast button colors, and SVG/HTML reports offline across Amateur to Blue-Chip artist personas.'
  }
};

function sameRealPath(a, b) {
  try {
    if (!fsSync.existsSync(a) || !fsSync.existsSync(b)) return false;
    return fsSync.realpathSync(a).toLowerCase() === fsSync.realpathSync(b).toLowerCase();
  } catch {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  }
}

async function ensureDir(p) {
  await fs.mkdir(p, { recursive: true });
}

async function safeCopyFile(src, dst) {
  if (!fsSync.existsSync(src)) return false;
  await ensureDir(path.dirname(dst));
  if (sameRealPath(src, dst)) return false;
  await fs.copyFile(src, dst);
  return true;
}

async function safeCopyDirRecursive(srcDir, dstDir) {
  if (!fsSync.existsSync(srcDir)) return;
  await ensureDir(dstDir);
  if (sameRealPath(srcDir, dstDir)) return;
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      await safeCopyDirRecursive(s, d);
    } else if (ent.isFile()) {
      await safeCopyFile(s, d);
    }
  }
}

async function writeJsonPretty(filePath, data) {
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

async function upsertMcpConfig(cfgPath) {
  let cfg = { mcpServers: {} };
  if (fsSync.existsSync(cfgPath)) {
    try {
      const raw = await fs.readFile(cfgPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') cfg = parsed;
    } catch {
      const bak = `${cfgPath}.bak-${Date.now()}`;
      await fs.copyFile(cfgPath, bak).catch(() => {});
    }
  }
  if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};
  cfg.mcpServers.personaloop = {
    command: NODE_EXE,
    args: [MCP_SCRIPT, 'mcp'],
    env: {
      PERSONALOOP_OFFLINE: '1',
      ANDROID_HOME: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'),
      ANDROID_SDK_ROOT: process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk')
    },
    disabled: false
  };
  await writeJsonPretty(cfgPath, cfg);
}

async function installAntigravityMcpCache(mcpCacheDir) {
  const plDir = path.join(mcpCacheDir, 'personaloop');
  await ensureDir(plDir);
  await fs.writeFile(path.join(plDir, 'instructions.md'), ANTIGRAVITY_INSTRUCTIONS + '\n', 'utf8');
  for (const t of MCP_TOOLS) {
    const schemaDoc = {
      name: t.name,
      description: t.description,
      parameters: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        ...t.inputSchema
      }
    };
    await writeJsonPretty(path.join(plDir, `${t.name}.json`), schemaDoc);
  }
}

async function installSkillTree(skillsRoot) {
  const canonicalSkillsRoot = path.join(__dirname, 'skills');
  await ensureDir(skillsRoot);
  if (sameRealPath(canonicalSkillsRoot, skillsRoot)) return;
  for (const id of Object.keys(SKILL_METAS)) {
    const srcSkillDir = path.join(canonicalSkillsRoot, id);
    const dstSkillDir = path.join(skillsRoot, id);
    await safeCopyDirRecursive(srcSkillDir, dstSkillDir);
  }
}

async function updateSkillLibraryRegistry(gemHome) {
  const libSkillsDir = path.join(gemHome, 'skill-library', 'skills');
  await installSkillTree(libSkillsDir);
  const regPath = path.join(gemHome, 'skill-library', 'registry.json');
  if (!fsSync.existsSync(regPath)) return false;
  try {
    const reg = JSON.parse(await fs.readFile(regPath, 'utf8'));
    if (!Array.isArray(reg.skills)) return false;
    const byId = new Map(reg.skills.map(s => [s.id, s]));
    for (const [id, meta] of Object.entries(SKILL_METAS)) {
      byId.set(id, {
        id,
        name: id,
        description: meta.description,
        tags: meta.tags,
        domain: meta.domain,
        path: `\${GEMINI_HOME}/skill-library/skills/${id}`,
        sources: [path.join(gemHome, 'config', 'skills', id)]
      });
    }
    reg.skills = Array.from(byId.values()).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    await writeJsonPretty(regPath, reg);
    return true;
  } catch {
    return false;
  }
}

async function installPluginBundle(gemHome) {
  const pluginDir = path.join(gemHome, 'config', 'plugins', 'personaloop-plugin');
  await ensureDir(pluginDir);
  await writeJsonPretty(path.join(pluginDir, 'plugin.json'), {
    name: 'personaloop-plugin',
    displayName: 'PersonaLoop v4.0 Offline Human Testing Agents',
    version: '4.0.0',
    description:
      'Offline human-behavior testing agents (Officer, Gamer, Artist, and General UX archetypes) with epistemic knowledge ceilings, full cross-environment actuation (Web/Canvas, Win32 Desktop, Android, Godot 4), and zero-overlap offline-font HTML/PNG reports.',
    suggestedPrompts: [
      'Compare gamer_newbie and gamer_champion offline on this game and generate a zero-overlap PersonaLoop HTML report.',
      'Test win32:SCE Desktop as officer_beginner and check for jargon stalls or dead clicks.',
      'Audit this studio UI as artist_amateur vs artist_blue_chip with 20-step slider and canvas drags.'
    ],
    author: { name: 'Local Workspace QA Engineering' },
    license: 'Apache-2.0',
    keywords: ['qa', 'offline', 'personaloop', 'human-testing', 'officer', 'gamer', 'artist', 'win32', 'godot', 'android']
  });

  await writeJsonPretty(path.join(pluginDir, 'mcp_config.json'), {
    mcpServers: {
      personaloop: {
        command: NODE_EXE,
        args: [MCP_SCRIPT, 'mcp'],
        env: {
          PERSONALOOP_OFFLINE: '1',
          ANDROID_HOME: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'),
          ANDROID_SDK_ROOT: process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk')
        },
        disabled: false
      }
    }
  });

  await ensureDir(path.join(pluginDir, 'rules'));
  await fs.writeFile(
    path.join(pluginDir, 'rules', 'AGENTS.md'),
    [
      '# PersonaLoop v4.0 Offline Testing Guidelines',
      '',
      '- When asked to test an application, desktop window (`win32:`), Android APK (`android:`), Godot project (`godot:`), or web game like a human user, use the `personaloop` MCP tools (`personaloop_compare_agents`, `personaloop_run_agent`, `personaloop_interview_agent`, `personaloop_render_report`).',
      '- Always compile HTML reports with `personaloop_render_report` (or `exportHtmlReport: true`) and audit custom HTML/SVG layouts with `personaloop_audit_overlaps({ strictOfflineFonts: true })` so zero broken fonts or colliding labels ever ship.'
    ].join('\n') + '\n',
    'utf8'
  );

  await installSkillTree(path.join(pluginDir, 'skills'));
  return pluginDir;
}

async function installCliShims(homeDir) {
  const cmdContent = `@echo off\r\n"${NODE_EXE}" "${MCP_SCRIPT}" %*\r\n`;
  const shims = [
    path.join(__dirname, 'cmd', 'personaloop.cmd'),
    path.join(homeDir, '.local', 'bin', 'personaloop.cmd'),
    path.join(homeDir, '.gemini', 'antigravity', 'bin', 'personaloop.cmd')
  ];
  const written = [];
  for (const s of shims) {
    try {
      await ensureDir(path.dirname(s));
      await fs.writeFile(s, cmdContent, 'utf8');
      written.push(s);
    } catch {}
  }
  return written;
}

async function main() {
  const home = os.homedir();
  const gemHome = process.env.GEMINI_HOME || path.join(home, '.gemini');

  const mcpConfigs = [
    path.join(gemHome, 'config', 'mcp_config.json'),
    path.join(gemHome, 'antigravity-ide', 'mcp_config.json')
  ];
  if (fsSync.existsSync(path.join(gemHome, 'antigravity', 'mcp_config.json'))) {
    mcpConfigs.push(path.join(gemHome, 'antigravity', 'mcp_config.json'));
  }
  for (const c of mcpConfigs) {
    await upsertMcpConfig(c);
  }

  for (const sub of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const base = path.join(gemHome, sub);
    if (fsSync.existsSync(base)) {
      await installAntigravityMcpCache(path.join(base, 'mcp'));
    }
  }

  const pluginDir = await installPluginBundle(gemHome);
  const skillTargets = [
    path.join(gemHome, 'config', 'skills'),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(__dirname, 'skills')
  ];
  if (fsSync.existsSync(path.join(gemHome, 'antigravity'))) {
    skillTargets.push(path.join(gemHome, 'antigravity', 'skills'));
  }
  for (const st of skillTargets) {
    await installSkillTree(st);
  }
  const registryUpdated = await updateSkillLibraryRegistry(gemHome);

  const siblingCandidates = [
    path.resolve(__dirname, '..'),
    path.join(path.resolve(__dirname, '..'), 'ComputerMCP-Portable'),
    path.join(__dirname, 'repo')
  ];
  const syncRelFiles = [
    'src/eval/personaloop.mjs',
    'src/eval/personaloop-mcp.mjs',
    'src/eval/personaloop-imaging.mjs',
    'src/eval/personaloop-profiles.mjs',
    'src/eval/personaloop-report.mjs',
    'tests/personaloop.test.mjs',
    'tests/personaloop-mcp.test.mjs',
    'tests/personaloop-v4-upgrade.test.mjs',
    'scripts/install_personaloop_antigravity.mjs'
  ];
  const mirroredDirs = [];
  for (const cand of siblingCandidates) {
    if (fsSync.existsSync(cand) && !sameRealPath(cand, __dirname)) {
      for (const fn of syncRelFiles) {
        const src = path.join(__dirname, fn);
        const dst = path.join(cand, fn);
        if (fsSync.existsSync(path.dirname(dst)) || cand.includes('ComputerMCP')) {
          await safeCopyFile(src, dst);
        }
        const flatDst = path.join(cand, path.basename(fn));
        if (fsSync.existsSync(flatDst)) {
          await safeCopyFile(src, flatDst);
        }
      }
      if (fsSync.existsSync(path.join(cand, 'skills'))) {
        await installSkillTree(path.join(cand, 'skills'));
      }
      mirroredDirs.push(cand);
    }
  }

  const shims = await installCliShims(home);

  const summary = {
    ok: true,
    version: '4.0.0',
    hostname: os.hostname(),
    mcpScript: MCP_SCRIPT,
    toolCount: MCP_TOOLS.length,
    mcpConfigsUpdated: mcpConfigs,
    pluginDir,
    skillTargetsUpdated: skillTargets,
    registryUpdated,
    mirroredDirs,
    cliShims: shims
  };
  console.log(JSON.stringify(summary, null, 2));

  if (process.argv.includes('--verify-tests')) {
    const testFiles = [
      'tests/personaloop.test.mjs',
      'tests/personaloop-mcp.test.mjs',
      'tests/personaloop-v4-upgrade.test.mjs'
    ].filter(f => fsSync.existsSync(path.join(__dirname, f)));
    const res = spawnSync(NODE_EXE, ['--test', '--test-concurrency=1', ...testFiles], {
      cwd: __dirname,
      encoding: 'utf8',
      timeout: 95000,
      windowsHide: true
    });
    console.log(res.stdout);
    if (res.status !== 0) {
      console.error(res.stderr);
      process.exit(res.status || 1);
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
