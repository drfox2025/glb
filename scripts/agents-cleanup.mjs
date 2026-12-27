#!/usr/bin/env node
/**
 * agents-cleanup.mjs — Dry-run-by-default retention & hygiene utility for .agents/ runtime state.
 *
 * Usage:
 *   node scripts/agents-cleanup.mjs                  # dry-run report
 *   node scripts/agents-cleanup.mjs --apply          # apply retention cleanup
 *   node scripts/agents-cleanup.mjs --apply --no-cas # skip orphan CAS pruning
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneAgentsStorage } from '../src/infra/agents-retention.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function getNumArg(args, flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] !== undefined) {
    const n = Number(args[idx + 1]);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const targetRoot = args.includes('--root') && args[args.indexOf('--root') + 1]
  ? path.resolve(args[args.indexOf('--root') + 1])
  : ROOT;

const res = await pruneAgentsStorage(targetRoot, {
  dryRun: !apply,
  maxTempDirAgeHours: getNumArg(args, '--temp-hours', 24),
  maxLogDays: getNumArg(args, '--log-days', 14),
  maxLogFiles: getNumArg(args, '--max-logs', 5000),
  maxSnapshotDays: getNumArg(args, '--snapshot-days', 14),
  minCasAgeHours: getNumArg(args, '--cas-hours', 48),
  maxBaselines: getNumArg(args, '--max-baselines', 10),
  compactLedger: !args.includes('--no-ledger'),
  pruneTempDirs: !args.includes('--no-temp'),
  pruneLogs: !args.includes('--no-logs'),
  pruneSnapshots: !args.includes('--no-snapshots'),
  pruneOrphanCas: !args.includes('--no-cas')
});

process.stdout.write(JSON.stringify(res, null, 2) + '\n');
