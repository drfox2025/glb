/**
 * ws-cursor-pool.mjs — Bounded Cursor-Based Loopback WebSocket Session Pool
 * Adapted from h3ma209/Blitz (src/core/mcp_server.rs: McpWsSession, MAX_MCP_WS_SESSIONS).
 * Zero npm dependencies (RFC-6455 client codec over node:http/https) for live studio debugging.
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isAllowedPerfTarget } from './http-load-perf.mjs';

export const MAX_WS_SESSIONS = 16;
const MAX_RING_MESSAGES = 256;
const sessions = new Map();

function encodeClientTextFrame(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function decodeServerFrames(state, onMessage, onClose) {
  while (state.buf.length >= 2) {
    const b0 = state.buf[0];
    const b1 = state.buf[1];
    const opcode = b0 & 0x0f;
    const isMasked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (state.buf.length < 4) return;
      len = state.buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (state.buf.length < 10) return;
      len = Number(state.buf.readBigUInt64BE(2));
      offset = 10;
    }
    const maskBytes = isMasked ? 4 : 0;
    if (state.buf.length < offset + maskBytes + len) return;
    const payload = Buffer.from(state.buf.subarray(offset + maskBytes, offset + maskBytes + len));
    if (isMasked) {
      const m = state.buf.subarray(offset, offset + 4);
      for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
    }
    state.buf = state.buf.subarray(offset + maskBytes + len);
    if (opcode === 0x08) { onClose(); return; }
    if (opcode === 0x01 || opcode === 0x02) {
      onMessage(opcode === 0x01 ? payload.toString('utf8') : payload.toString('base64'), opcode === 0x02);
    }
  }
}

export function openWsSession(wsUrl, { headers = {}, timeoutMs = 5000, allowExternal = false } = {}) {
  const httpEquiv = String(wsUrl || '').replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
  if (!isAllowedPerfTarget(httpEquiv, { allowExternal })) {
    return Promise.reject(new Error(`WebSocket URL blocked by loopback/Tailnet policy: ${wsUrl}`));
  }
  if (sessions.size >= MAX_WS_SESSIONS) {
    return Promise.reject(new Error(`Maximum concurrent WebSocket sessions (${MAX_WS_SESSIONS}) reached`));
  }

  const parsed = new URL(httpEquiv);
  const mod = parsed.protocol === 'https:' ? https : http;
  const wsKey = crypto.randomBytes(16).toString('base64');

  return new Promise((resolve, reject) => {
    const req = mod.request(parsed, {
      method: 'GET',
      timeout: timeoutMs,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        ...headers
      }
    });

    req.once('upgrade', (_res, socket, head) => {
      const sessionId = `ws-${crypto.randomUUID().slice(0, 8)}`;
      const entry = {
        sessionId,
        url: wsUrl,
        socket,
        open: true,
        cursor: 0,
        baseSeq: 0,
        messages: [],
        frameState: { buf: head?.length ? Buffer.from(head) : Buffer.alloc(0) }
      };

      const pushMsg = (data, binary) => {
        const seq = entry.baseSeq + entry.messages.length;
        entry.messages.push({ seq, data, binary, ts: Date.now() });
        if (entry.messages.length > MAX_RING_MESSAGES) {
          entry.messages.shift();
          entry.baseSeq++;
        }
      };

      socket.on('data', (chunk) => {
        entry.frameState.buf = Buffer.concat([entry.frameState.buf, chunk]);
        decodeServerFrames(entry.frameState, pushMsg, () => { entry.open = false; socket.end(); });
      });
      socket.on('close', () => { entry.open = false; });
      socket.on('error', () => { entry.open = false; });
      if (entry.frameState.buf.length > 0) {
        decodeServerFrames(entry.frameState, pushMsg, () => { entry.open = false; socket.end(); });
      }

      sessions.set(sessionId, entry);
      resolve({ sessionId, url: wsUrl, cursor: 0 });
    });

    req.once('response', (res) => reject(new Error(`WebSocket upgrade rejected (${res.statusCode})`)));
    req.once('timeout', () => req.destroy(new Error('WebSocket connect timed out')));
    req.once('error', reject);
    req.end();
  });
}

export function sendWsSession(sessionId, text) {
  const s = sessions.get(sessionId);
  if (!s || !s.open) throw new Error(`Active WebSocket session not found: ${sessionId}`);
  s.socket.write(encodeClientTextFrame(text));
  return { ok: true, sessionId };
}

export function readWsSession(sessionId, { cursor = null } = {}) {
  const s = sessions.get(sessionId);
  if (!s) throw new Error(`WebSocket session not found: ${sessionId}`);
  const fromSeq = typeof cursor === 'number' ? Math.max(cursor, s.baseSeq) : Math.max(s.cursor, s.baseSeq);
  const items = s.messages.filter((m) => m.seq >= fromSeq);
  const nextCursor = s.baseSeq + s.messages.length;
  s.cursor = nextCursor;
  return { sessionId, open: s.open, cursor: nextCursor, messages: items };
}

export function closeWsSession(sessionId) {
  const s = sessions.get(sessionId);
  if (!s) return { closed: false };
  s.open = false;
  sessions.delete(sessionId);
  try { s.socket.destroy(); } catch {}
  return { closed: true, sessionId };
}

export function closeAllWsSessions() {
  const ids = [...sessions.keys()];
  for (const id of ids) closeWsSession(id);
  return { closedCount: ids.length };
}
