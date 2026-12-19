import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { listFilesRecursive } from './ide-syntax.mjs';
import { getWorkspaceTimeline, undoWorkspaceTurn, listTrashSync, restoreTrashSync } from './time-machine.mjs';

function buildLineDiff(oldText, newText, maxLines = 120) {
  if (oldText === newText) return { addedLines: 0, removedLines: 0, diff: '' };
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);
  const diffLines = [];
  let addedLines = 0;
  let removedLines = 0;
  const maxLen = Math.max(oldLines.length, newLines.length);

  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) continue;
    if (o !== undefined) {
      removedLines++;
      if (diffLines.length < maxLines) diffLines.push(`-${i + 1}: ${o}`);
    }
    if (n !== undefined) {
      addedLines++;
      if (diffLines.length < maxLines) diffLines.push(`+${i + 1}: ${n}`);
    }
  }
  return {
    addedLines,
    removedLines,
    diff: diffLines.join('\n')
  };
}

export async function manageSnapshots({
  root,
  action = 'list',
  snapshotId,
  paths: filterPaths,
  conversationId = '',
  account = '',
  mode = 'conversation_safe',
  force = false,
  onRollbackNotice = null,
  jailedPath,
  autoindexWorkspace
}) {
  if (action === 'timeline') {
    return { action: 'timeline', ...getWorkspaceTimeline(root, { conversationId, account }) };
  }
  if (action === 'undo') {
    const res = await undoWorkspaceTurn(root, {
      turnId: snapshotId || '',
      conversationId,
      account,
      mode,
      paths: filterPaths,
      force,
      onRollbackNotice
    });
    if (res.ok && autoindexWorkspace) void autoindexWorkspace(root);
    return { action: 'undo', ...res };
  }
  if (action === 'trash_list') {
    return { action: 'trash_list', items: listTrashSync(root) };
  }
  if (action === 'trash_restore') {
    if (!snapshotId) throw Error('trash_restore requires snapshotId (trashId)');
    const res = restoreTrashSync(root, snapshotId, { paths: filterPaths });
    if (res.restored?.length && autoindexWorkspace) void autoindexWorkspace(root);
    return { action: 'trash_restore', ...res };
  }
  if (snapshotId !== undefined && (typeof snapshotId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(snapshotId))) {
    throw Error('Invalid snapshotId');
  }
  const snapshotsRoot = await jailedPath(root, '.agents/snapshots');
  await fs.mkdir(snapshotsRoot, { recursive: true });
  const isInternalSnapMeta = (relPath) =>
    relPath === '.snapshot-meta.json' || relPath === 'manifest.json' || relPath.startsWith('_staged/');
  const readSnapMeta = async (dir) => {
    for (const metaName of ['.snapshot-meta.json', 'manifest.json']) {
      try {
        const raw = await fs.readFile(path.join(dir, metaName), 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
    return { kind: 'backup', addedFiles: [] };
  };

  const listSnapshotEntries = async () => {
    const dirEntries = await fs.readdir(snapshotsRoot, { withFileTypes: true }).catch(() => []);
    const items = [];
    for (const entry of dirEntries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[a-zA-Z0-9_-]{1,128}$/.test(entry.name)) continue;
      const snapDir = path.join(snapshotsRoot, entry.name);
      const st = await fs.stat(snapDir);
      const files = (await listFilesRecursive(snapDir)).filter(f => !isInternalSnapMeta(f.path));
      const meta = await readSnapMeta(snapDir);
      items.push({
        snapshotId: entry.name,
        kind: meta.kind || 'backup',
        ...(meta.spec ? { spec: String(meta.spec).slice(0, 200) } : {}),
        createdAt: new Date(st.mtimeMs).toISOString(),
        mtimeMs: st.mtimeMs,
        files: files.map(f => f.path),
        totalBytes: files.reduce((sum, f) => sum + f.size, 0)
      });
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return items;
  };

  if (action === 'list') {
    const items = await listSnapshotEntries();
    return {
      action: 'list',
      snapshots: items.map(({ mtimeMs, ...rest }) => rest)
    };
  }

  if (action === 'create') {
    if (!Array.isArray(filterPaths) || filterPaths.length === 0) {
      throw Error('snapshot_manager create requires a non-empty paths array');
    }
    const id = snapshotId || randomUUID();
    const snapDir = await jailedPath(root, `.agents/snapshots/${id}`);
    await fs.mkdir(snapDir, { recursive: true });
    const saved = [];
    for (const rel of filterPaths) {
      const src = await jailedPath(root, rel);
      const st = await fs.stat(src);
      if (!st.isFile() || st.size > 32 * 1024 * 1024) throw Error(`Snapshot requires regular file <=32 MiB: ${rel}`);
      const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
      const dest = await jailedPath(root, `.agents/snapshots/${id}/${cleanRel}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest);
      saved.push(cleanRel);
    }
    try {
      const allAfterCreate = await listSnapshotEntries();
      for (const oldSnap of allAfterCreate.slice(50)) {
        const oldDir = await jailedPath(root, `.agents/snapshots/${oldSnap.snapshotId}`);
        await fs.rm(oldDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch {}
    return {
      action: 'create',
      snapshotId: id,
      createdAt: new Date().toISOString(),
      files: saved
    };
  }

  const allSnapshots = await listSnapshotEntries();
  const targetId = snapshotId || allSnapshots[0]?.snapshotId;
  if (!targetId) throw Error('No snapshots available');
  const snapDir = await jailedPath(root, `.agents/snapshots/${targetId}`);
  const snapStat = await fs.stat(snapDir).catch(() => null);
  if (!snapStat || !snapStat.isDirectory()) throw Error(`Unknown snapshot: ${targetId}`);

  const meta = await readSnapMeta(snapDir);
  const snapFiles = (await listFilesRecursive(snapDir)).filter(f => !isInternalSnapMeta(f.path));
  const normalizedFilter = Array.isArray(filterPaths) && filterPaths.length
    ? new Set(filterPaths.map(p => p.replace(/\\/g, '/').replace(/^\/+/, '')))
    : null;
  const selectedFiles = snapFiles.filter(f => !normalizedFilter || normalizedFilter.has(f.path));

  if (action === 'diff') {
    const diffs = [];
    for (const file of selectedFiles) {
      const snapFile = await jailedPath(root, `.agents/snapshots/${targetId}/${file.path}`);
      const snapContent = await fs.readFile(snapFile, 'utf8');
      const wsFile = await jailedPath(root, file.path);
      let wsContent = null;
      try {
        wsContent = await fs.readFile(wsFile, 'utf8');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (meta.kind === 'staged') {
        if (wsContent === null) {
          diffs.push({ path: file.path, status: 'staged_new', addedLines: snapContent.split(/\r?\n/).length, removedLines: 0, diff: snapContent.slice(0, 1200) });
        } else if (wsContent === snapContent) {
          diffs.push({ path: file.path, status: 'unchanged', addedLines: 0, removedLines: 0, diff: '' });
        } else {
          const d = buildLineDiff(wsContent, snapContent);
          diffs.push({ path: file.path, status: 'staged_modified', ...d });
        }
      } else if (wsContent === null) {
        diffs.push({ path: file.path, status: 'missing_in_workspace', addedLines: 0, removedLines: snapContent.split(/\r?\n/).length, diff: '' });
      } else if (wsContent === snapContent) {
        diffs.push({ path: file.path, status: 'unchanged', addedLines: 0, removedLines: 0, diff: '' });
      } else {
        const d = buildLineDiff(snapContent, wsContent);
        diffs.push({ path: file.path, status: 'modified', ...d });
      }
    }
    return { action: 'diff', snapshotId: targetId, kind: meta.kind || 'backup', diffs };
  }

  if (action === 'promote') {
    const preBackupId = `pre-promote-${Date.now().toString(36)}`;
    const preBackupDir = await jailedPath(root, `.agents/snapshots/${preBackupId}`);
    let backedUpAny = false;
    const promoted = [];
    for (const file of selectedFiles) {
      const snapFile = await jailedPath(root, `.agents/snapshots/${targetId}/${file.path}`);
      const data = await fs.readFile(snapFile);
      const dest = await jailedPath(root, file.path, true);
      try {
        const curStat = await fs.stat(dest);
        if (curStat.isFile()) {
          const bDest = await jailedPath(root, `.agents/snapshots/${preBackupId}/${file.path}`);
          await fs.mkdir(path.dirname(bDest), { recursive: true });
          await fs.copyFile(dest, bDest);
          backedUpAny = true;
        }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const tmpDest = `${dest}.promote-${Date.now().toString(36)}.tmp`;
      await fs.writeFile(tmpDest, data);
      await fs.rename(tmpDest, dest);
      promoted.push(file.path);
    }
    if (backedUpAny) {
      await fs.writeFile(
        path.join(preBackupDir, '.snapshot-meta.json'),
        JSON.stringify({ id: preBackupId, kind: 'backup', sourceSnapshotId: targetId, createdAt: new Date().toISOString() }, null, 2) + '\n',
        'utf8'
      ).catch(() => {});
    }
    const metaPath = path.join(snapDir, '.snapshot-meta.json');
    try {
      const updatedMeta = { ...meta, promoted: true, kind: 'promoted', promotedAt: new Date().toISOString() };
      await fs.writeFile(metaPath, JSON.stringify(updatedMeta, null, 2) + '\n', 'utf8');
    } catch {}
    if (promoted.length && autoindexWorkspace) void autoindexWorkspace(root);
    return { action: 'promote', snapshotId: targetId, promoted, ...(backedUpAny ? { backupSnapshotId: preBackupId } : {}) };
  }

  if (action === 'restore') {
    const restored = [];
    for (const file of selectedFiles) {
      const snapFile = await jailedPath(root, `.agents/snapshots/${targetId}/${file.path}`);
      const data = await fs.readFile(snapFile);
      const dest = await jailedPath(root, file.path, true);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await jailedPath(root, file.path, true);
      await fs.writeFile(dest, data);
      restored.push(file.path);
    }
    const removedAdded = [];
    if ((meta.kind || 'backup') === 'backup' && Array.isArray(meta.addedFiles)) {
      for (const addedRel of meta.addedFiles) {
        if (normalizedFilter && !normalizedFilter.has(addedRel)) continue;
        try {
          const target = await jailedPath(root, addedRel, true);
          await fs.rm(target, { force: true });
          removedAdded.push(addedRel);
        } catch {}
      }
    }
    if ((restored.length || removedAdded.length) && autoindexWorkspace) void autoindexWorkspace(root);
    return { action: 'restore', snapshotId: targetId, restored, ...(removedAdded.length ? { removedAdded } : {}) };
  }

  throw Error(`Unsupported snapshot action: ${action}`);
}

function validateGitRef(ref) {
  if (ref === undefined) return;
  if (
    typeof ref !== 'string' ||
    !ref ||
    ref.startsWith('-') ||
    ref.includes('..') ||
    ref.includes('\0') ||
    ref.includes('@{') ||
    !/^[a-zA-Z0-9._/~^-]{1,128}$/.test(ref)
  ) {
    throw Error('Invalid git ref');
  }
}

export async function execGit(root, gitArgs, signal, timeoutMs = 15000) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|NODE_OPTIONS|NODE_PATH|^BRIDGE_)/i.test(k))
  );
  return new Promise((resolve, reject) => {
    const child = spawn('git', gitArgs, {
      cwd: root,
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('git command timed out'));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      if (stdout.length <= 128000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      if (stderr.length <= 32000) stderr += chunk.toString('utf8');
    });
    child.once('error', err => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0) {
        reject(Error((stderr || `git exited with code ${code}`).trim()));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

export async function runGitOps({
  root,
  action = 'status',
  path: singlePath,
  paths,
  ref,
  staged = false,
  limit = 20,
  context_lines = 3,
  start_line,
  end_line,
  max_chars = 32000,
  jailedPath,
  signal
}) {
  validateGitRef(ref);
  const realRoot = await fs.realpath(root);
  const rawPaths = [
    ...(singlePath !== undefined ? [singlePath] : []),
    ...(Array.isArray(paths) ? paths : [])
  ];
  const relPaths = [];
  for (const p of rawPaths) {
    const safe = await jailedPath(root, p);
    relPaths.push(path.relative(realRoot, safe).replace(/\\/g, '/'));
  }
  const maxChars = Math.max(256, Math.min(64000, Number.isSafeInteger(max_chars) ? max_chars : 32000));

  if (action === 'status') {
    const { stdout } = await execGit(
      realRoot,
      ['status', '--porcelain=v1', '-b', ...(relPaths.length ? ['--', ...relPaths] : [])],
      signal
    );
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    let branch = 'HEAD';
    const entries = [];
    for (const line of lines) {
      if (line.startsWith('## ')) {
        branch = line.slice(3).trim();
      } else if (line.length >= 4) {
        entries.push({
          index: line[0],
          workingTree: line[1],
          path: line.slice(3).trim()
        });
      }
    }
    return {
      action: 'status',
      branch,
      clean: entries.length === 0,
      entries,
      raw: stdout.slice(0, maxChars)
    };
  }

  if (action === 'diff') {
    const ctx = Math.max(0, Math.min(20, Number.isSafeInteger(context_lines) ? context_lines : 3));
    const gitArgs = [
      'diff',
      '--no-color',
      '--no-ext-diff',
      `-U${ctx}`,
      ...(staged ? ['--staged'] : []),
      ...(ref ? [ref] : []),
      ...(relPaths.length ? ['--', ...relPaths] : [])
    ];
    const { stdout } = await execGit(realRoot, gitArgs, signal);
    const truncated = stdout.length > maxChars;
    return {
      action: 'diff',
      staged: Boolean(staged),
      ref: ref ?? null,
      truncated,
      diff: stdout.slice(0, maxChars)
    };
  }

  if (action === 'log') {
    const count = Math.max(1, Math.min(200, Number.isSafeInteger(limit) ? limit : 20));
    const gitArgs = [
      'log',
      '--no-color',
      '-n',
      String(count),
      '--pretty=format:%H\t%h\t%an\t%ad\t%s',
      '--date=iso-strict',
      ...(ref ? [ref] : []),
      ...(relPaths.length ? ['--', ...relPaths] : [])
    ];
    const { stdout } = await execGit(realRoot, gitArgs, signal);
    const commits = stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        const [hash, shortHash, author, date, ...subjectParts] = line.split('\t');
        return { hash, shortHash, author, date, subject: subjectParts.join('\t') };
      });
    return { action: 'log', commits };
  }

  if (action === 'blame') {
    if (relPaths.length !== 1) {
      throw Error('git_ops blame requires a single path');
    }
    const sLine = start_line ?? 1;
    const eLine = end_line ?? sLine + 49;
    if (!Number.isSafeInteger(sLine) || sLine < 1 || !Number.isSafeInteger(eLine) || eLine < sLine) {
      throw Error('Invalid blame line range');
    }
    const { stdout } = await execGit(
      realRoot,
      ['blame', '--porcelain', `-L${sLine},${eLine}`, '--', relPaths[0]],
      signal
    );
    const rawLines = stdout.split(/\r?\n/);
    const lines = [];
    let currentCommit = '';
    let currentAuthor = '';
    let currentLineNo = sLine;
    for (const raw of rawLines) {
      const header = raw.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)/);
      if (header) {
        currentCommit = header[1].slice(0, 8);
        currentLineNo = Number(header[2]);
      } else if (raw.startsWith('author ')) {
        currentAuthor = raw.slice(7);
      } else if (raw.startsWith('\t')) {
        lines.push({
          line: currentLineNo,
          commit: currentCommit,
          author: currentAuthor,
          content: raw.slice(1)
        });
      }
    }
    return { action: 'blame', path: relPaths[0], lines };
  }

  throw Error(`Unsupported git_ops action: ${action}`);
}
