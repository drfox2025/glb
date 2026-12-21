/**
 * cli-compressor.mjs — Sub-5ms Native CLI Output Compressor & RTK Bridge
 * Inspired by rtk-ai/rtk v1: strips ANSI, progress spinners, duplicate noise lines,
 * and verbose build chatter while preserving diffs, JSON, and stack traces intact.
 * Keeps output byte-stable to protect LLM prompt-cache hit rates.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const PROGRESS_LINE_RE = /^\s*(?:\[?[#=\->.\s]{4,}\]?\s*\d{1,3}%|\d{1,3}%\s*\|.*|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-]\s+(?:Downloading|Installing|Building|Compiling|Resolving|Fetching|Extracting)\b.*|(?:added|audited|found \d+ vulnerabilities).*|\s*npm notice\b.*|\s*Downloading\s+https?:\/\/.*)$/i;

const stats = {
  calls: 0,
  inputBytes: 0,
  outputBytes: 0,
  savedBytes: 0
};

const RTK_CACHE_TTL_MS = 5 * 60 * 1000;
let rtkBinaryCache = { checkedAt: 0, value: null };

export function detectRtkBinary({ forceRefresh = false } = {}) {
  if (!forceRefresh && rtkBinaryCache.checkedAt > 0 && (Date.now() - rtkBinaryCache.checkedAt) < RTK_CACHE_TTL_MS) {
    return rtkBinaryCache.value;
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.RTK_BIN,
    path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'rtk.exe'),
    path.join(os.homedir(), '.local', 'bin', 'rtk.exe'),
    path.join(os.homedir(), '.cargo', 'bin', 'rtk.exe'),
    '/usr/local/bin/rtk',
    '/usr/bin/rtk'
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) {
        rtkBinaryCache = { checkedAt: Date.now(), value: c };
        return c;
      }
    } catch {}
  }
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['rtk'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000
    }).trim().split(/\r?\n/)[0];
    if (found && fs.existsSync(found)) {
      rtkBinaryCache = { checkedAt: Date.now(), value: found };
      return found;
    }
  } catch {}
  rtkBinaryCache = { checkedAt: Date.now(), value: null };
  return null;
}

export function isProtectedStructuredPayload(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return true;
  // Never corrupt JSON payloads or unified git diffs
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {}
  }
  if (/^diff --git /m.test(trimmed) || /^@@ -\d+,\d+ \+\d+,\d+ @@/m.test(trimmed)) {
    return true;
  }
  return false;
}

export function compressCliOutput(rawText, { preserveDiffs = true, maxChars = 24000 } = {}) {
  if (typeof rawText !== 'string' || !rawText) {
    return { text: rawText || '', compressed: false, savedBytes: 0, savedPct: 0 };
  }
  const inputBytes = Buffer.byteLength(rawText, 'utf8');
  if (preserveDiffs && isProtectedStructuredPayload(rawText)) {
    return { text: rawText, compressed: false, savedBytes: 0, savedPct: 0 };
  }

  // Normalize CRLF -> LF and resolve carriage-return progress overwrites
  const stripped = rawText
    .replace(ANSI_RE, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.includes('\r') ? line.split('\r').pop() : line));

  const outLines = [];
  let prevLine = null;
  let repeatCount = 0;
  let droppedProgress = 0;

  const flushRepeats = () => {
    if (repeatCount > 0) {
      outLines.push(`  ... [x${repeatCount + 1} identical lines]`);
      repeatCount = 0;
    }
  };

  for (const line of stripped) {
    if (PROGRESS_LINE_RE.test(line)) {
      droppedProgress++;
      continue;
    }
    const norm = line.trimEnd();
    if (norm === prevLine && norm.length > 0) {
      repeatCount++;
      continue;
    }
    flushRepeats();
    // Collapse consecutive blank lines to at most 1
    if (norm === '' && outLines.length > 0 && outLines[outLines.length - 1] === '') {
      continue;
    }
    outLines.push(norm);
    prevLine = norm;
  }
  flushRepeats();

  if (droppedProgress > 2) {
    outLines.unshift(`[cli-compressor: stripped ${droppedProgress} progress/noise lines]`);
  }

  let result = outLines.join('\n').trim();
  if (result.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.45);
    const tailLen = Math.floor(maxChars * 0.50);
    const omitted = result.length - headLen - tailLen;
    result = `${result.slice(0, headLen)}\n... [cli-compressor: omitted ${omitted} middle chars] ...\n${result.slice(-tailLen)}`;
  }

  const outputBytes = Buffer.byteLength(result, 'utf8');
  const savedBytes = Math.max(0, inputBytes - outputBytes);
  const savedPct = inputBytes > 0 ? Math.round((savedBytes / inputBytes) * 1000) / 10 : 0;

  stats.calls += 1;
  stats.inputBytes += inputBytes;
  stats.outputBytes += outputBytes;
  stats.savedBytes += savedBytes;

  return {
    text: result,
    compressed: savedBytes > 0,
    inputBytes,
    outputBytes,
    savedBytes,
    savedPct
  };
}

export function getCompressionStats() {
  const savedPct = stats.inputBytes > 0 ? Math.round((stats.savedBytes / stats.inputBytes) * 1000) / 10 : 0;
  return { ...stats, savedPct, rtkBinary: detectRtkBinary() };
}
