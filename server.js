// Zero-dependency local HTTP + RFC 6455 WebSocket co-op room server for SS Marigold.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { PROTOCOL_VERSION } from './src/config.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const AUTO_EXIT = process.argv.includes('--auto-exit');
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_ROOM_SIZE = 8;
const MAX_ROOMS = 64;
const MAX_WS_PER_IP = 6;
const HTTP_RATE_LIMIT = 120;      // requests per IP per 60s (1 page load ≈ 14 reqs)
const HTTP_RATE_WINDOW_MS = 60_000;
const MAX_FRAME_BYTES = 256 * 1024;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOWED_RACES = new Set(['human', 'android', 'ooze', 'basalt', 'chitin', 'flora']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg'
};
const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg']);
const gzipCache = new Map(); // fullPath -> { mtimeMs, gz }
const ipHits = new Map();    // ip -> { count, resetAt }
const wsPerIp = new Map();   // ip -> active socket count

function getClientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.socket.remoteAddress || 'unknown';
}

function checkHttpRateLimit(ip) {
  const now = Date.now();
  let b = ipHits.get(ip);
  if (!b || now >= b.resetAt) {
    b = { count: 1, resetAt: now + HTTP_RATE_WINDOW_MS };
    ipHits.set(ip, b);
    return true;
  }
  b.count += 1;
  return b.count <= HTTP_RATE_LIMIT;
}

const cleanupRateTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of ipHits) {
    if (now >= b.resetAt) ipHits.delete(ip);
  }
}, 120_000);
cleanupRateTimer.unref();

/* ---------- MINIMAL RFC 6455 WEBSOCKET HELPERS ---------- */
function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function sendWsJson(client, obj) {
  if (!client || client.closed || !client.socket || client.socket.destroyed) return;
  try {
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    client.socket.write(encodeWsFrame(0x1, buf));
  } catch {
    closeClient(client);
  }
}

function sendWsClose(socket, code = 1000) {
  if (!socket || socket.destroyed) return;
  try {
    const payload = Buffer.allocUnsafe(2);
    payload.writeUInt16BE(code, 0);
    socket.end(encodeWsFrame(0x8, payload));
  } catch {
    try { socket.destroy(); } catch {}
  }
}

/* ---------- CO-OP ROOM RELAY ---------- */
const rooms = new Map(); // code -> { code, hostId, clients: Map<id, client>, started: boolean }
const clients = new Set();

function makeRoomCode() {
  for (let tries = 0; tries < 40; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').slice(0, 4).toUpperCase();
}

function sanitizeName(raw, fallback = 'Crew') {
  const s = String(raw ?? '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 16);
  return s || fallback;
}

function sanitizeRace(raw) {
  const s = String(raw ?? 'human').toLowerCase();
  return ALLOWED_RACES.has(s) ? s : 'human';
}

function peerSummary(client) {
  return {
    id: client.id,
    name: client.name,
    race: client.race,
    isHost: !!(client.room && client.room.hostId === client.id)
  };
}

function roomPeersPayload(room) {
  return Array.from(room.clients.values(), peerSummary);
}

function broadcastRoom(room, msg, excludeId = null) {
  for (const c of room.clients.values()) {
    if (excludeId && c.id === excludeId) continue;
    sendWsJson(c, msg);
  }
}

function leaveCurrentRoom(client, reason = 'left') {
  const room = client.room;
  if (!room) return;
  client.room = null;
  room.clients.delete(client.id);

  if (room.hostId === client.id) {
    // Host left -> notify remaining guests and dissolve room cleanly
    broadcastRoom(room, { type: 'room_closed', reason: 'Host disconnected' });
    for (const peer of room.clients.values()) {
      peer.room = null;
    }
    room.clients.clear();
    rooms.delete(room.code);
  } else {
    broadcastRoom(room, {
      type: 'peer_left',
      id: client.id,
      name: client.name,
      reason,
      peers: roomPeersPayload(room)
    });
    if (room.clients.size === 0) rooms.delete(room.code);
  }
}

function closeClient(client) {
  if (!client || client.closed) return;
  client.closed = true;
  leaveCurrentRoom(client, 'disconnect');
  clients.delete(client);
  if (client.ip) {
    const n = (wsPerIp.get(client.ip) || 1) - 1;
    if (n <= 0) wsPerIp.delete(client.ip);
    else wsPerIp.set(client.ip, n);
  }
  try { client.socket.destroy(); } catch {}
  scheduleAutoExitIfIdle();
}

function handleClientMessage(client, msg) {
  if (!msg || typeof msg !== 'object') return;
  const type = msg.type;

  if (type === 'ping') {
    sendWsJson(client, { type: 'pong', t: msg.t });
    return;
  }

  if (type === 'create_room') {
    if (Number(msg.version) !== PROTOCOL_VERSION) {
      sendWsJson(client, { type: 'error_msg', message: 'New update live — please refresh the page to host!' });
      return;
    }
    if (rooms.size >= MAX_ROOMS) {
      sendWsJson(client, { type: 'error_msg', message: 'Server room limit reached — try again shortly.' });
      return;
    }
    leaveCurrentRoom(client, 'switched');
    client.name = sanitizeName(msg.name, 'Captain');
    client.race = sanitizeRace(msg.race);
    const code = makeRoomCode();
    const room = {
      code,
      hostId: client.id,
      clients: new Map([[client.id, client]]),
      started: !!msg.started
    };
    rooms.set(code, room);
    client.room = room;
    sendWsJson(client, {
      type: 'room_joined',
      role: 'host',
      code,
      playerId: client.id,
      started: room.started,
      peers: roomPeersPayload(room)
    });
    return;
  }

  if (type === 'join_room') {
    if (Number(msg.version) !== PROTOCOL_VERSION) {
      sendWsJson(client, { type: 'error_msg', message: 'New update live — please refresh the page to join!' });
      return;
    }
    const code = String(msg.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!code) {
      sendWsJson(client, { type: 'error_msg', message: 'Enter a 4-character room code.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      sendWsJson(client, { type: 'error_msg', message: `Room "${code}" not found.` });
      return;
    }
    if (room.clients.size >= MAX_ROOM_SIZE && client.room !== room) {
      sendWsJson(client, { type: 'error_msg', message: `Room "${code}" is full (${MAX_ROOM_SIZE} max).` });
      return;
    }
    if (rooms.size >= MAX_ROOMS) {
      sendWsJson(client, { type: 'error_msg', message: 'Server room limit reached — try again shortly.' });
      return;
    }
    leaveCurrentRoom(client, 'switched');
    client.name = sanitizeName(msg.name, `Crew${Math.floor(Math.random() * 90 + 10)}`);
    client.race = sanitizeRace(msg.race);
    room.clients.set(client.id, client);
    client.room = room;

    const peers = roomPeersPayload(room);
    sendWsJson(client, {
      type: 'room_joined',
      role: 'guest',
      code: room.code,
      playerId: client.id,
      started: room.started,
      peers
    });
    broadcastRoom(room, {
      type: 'peer_joined',
      peer: peerSummary(client),
      peers
    }, client.id);
    return;
  }

  if (type === 'leave_room') {
    leaveCurrentRoom(client, 'left');
    sendWsJson(client, { type: 'room_left' });
    return;
  }

  const room = client.room;
  if (!room) return;

  if (type === 'profile_update') {
    if (msg.name !== undefined) client.name = sanitizeName(msg.name, client.name);
    if (msg.race !== undefined) client.race = sanitizeRace(msg.race);
    broadcastRoom(room, {
      type: 'peers_update',
      peers: roomPeersPayload(room)
    });
    return;
  }

  if (type === 'crew_update') {
    if (msg.race !== undefined) client.race = sanitizeRace(msg.race);
    if (msg.name !== undefined) client.name = sanitizeName(msg.name, client.name);
    broadcastRoom(room, {
      type: 'crew_update',
      from: client.id,
      name: client.name,
      race: client.race,
      data: msg.data
    }, client.id);
    return;
  }

  if (type === 'ship_snapshot') {
    if (room.hostId !== client.id) return;
    if (msg.data && msg.data.mode === 'playing') room.started = true;
    broadcastRoom(room, {
      type: 'ship_snapshot',
      from: client.id,
      data: msg.data
    }, client.id);
    return;
  }

  if (type === 'asteroid_sync') {
    if (room.hostId !== client.id) return;
    broadcastRoom(room, {
      type: 'asteroid_sync',
      from: client.id,
      data: msg.data
    }, client.id);
    return;
  }

  if (type === 'game_event') {
    if (msg.event === 'start_game' && room.hostId === client.id) {
      room.started = true;
    }
    if (msg.event === 'ship_cmd') {
      // Forward guest ship/action commands straight to the authoritative host
      const host = room.clients.get(room.hostId);
      if (host && host.id !== client.id) {
        sendWsJson(host, {
          type: 'game_event',
          from: client.id,
          name: client.name,
          race: client.race,
          event: 'ship_cmd',
          data: msg.data
        });
      }
      return;
    }
    if (msg.event === 'crew_chat') {
      const text = String((msg.data && msg.data.text) || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 140);
      if (!text) return;
      broadcastRoom(room, {
        type: 'game_event',
        from: client.id,
        name: client.name,
        race: client.race,
        event: 'crew_chat',
        data: { text }
      }, client.id);
      return;
    }
    if (msg.event === 'deck_ping') {
      const x = Number(msg.data && msg.data.x);
      const y = Number(msg.data && msg.data.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      broadcastRoom(room, {
        type: 'game_event',
        from: client.id,
        name: client.name,
        race: client.race,
        event: 'deck_ping',
        data: { x, y, room: String((msg.data && msg.data.room) || '').slice(0, 24) }
      }, client.id);
      return;
    }
    if (msg.event === 'crew_damage') {
      const targetId = msg.data && msg.data.to;
      const target = targetId ? room.clients.get(targetId) : null;
      if (target && target.id !== client.id) {
        sendWsJson(target, {
          type: 'game_event',
          from: client.id,
          name: client.name,
          race: client.race,
          event: 'crew_damage',
          data: {
            amount: Math.max(0, Math.min(100, Number(msg.data.amount) || 0)),
            kind: String(msg.data.kind || 'blaster').slice(0, 16)
          }
        });
      }
      return;
    }
    broadcastRoom(room, {
      type: 'game_event',
      from: client.id,
      name: client.name,
      race: client.race,
      event: msg.event,
      data: msg.data
    }, client.id);
    return;
  }
}

/* ---------- OPTIONAL AUTO-EXIT WHEN LAST LOCAL TAB CLOSES (start.bat only) ---------- */
let everOpenedTab = false;
let openTabs = 0;
let autoExitTimer = null;

function cancelAutoExit() {
  if (autoExitTimer) {
    clearTimeout(autoExitTimer);
    autoExitTimer = null;
  }
}

function scheduleAutoExitIfIdle() {
  if (!AUTO_EXIT || !everOpenedTab) return;
  if (openTabs > 0 || clients.size > 0) {
    cancelAutoExit();
    return;
  }
  if (autoExitTimer) return;
  autoExitTimer = setTimeout(() => {
    if (openTabs <= 0 && clients.size === 0) {
      console.log('  All browser tabs closed — shutting down SS Marigold server.');
      process.exit(0);
    }
    autoExitTimer = null;
  }, 6000);
}

/* ---------- HTTP STATIC SERVER ---------- */
const server = http.createServer((req, res) => {
  const ip = getClientIp(req);
  if (!checkHttpRateLimit(ip)) {
    res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' });
    res.end('Too many requests');
    return;
  }
  const reqPath = (req.url || '/').split('?')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (decoded === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, clients: clients.size }));
    return;
  }

  if (decoded === '/tab-close') {
    openTabs = Math.max(0, openTabs - 1);
    scheduleAutoExitIfIdle();
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const fullPath = path.resolve(ROOT, rel);

  if (!fullPath.startsWith(ROOT + path.sep) && fullPath !== ROOT) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.code === 'ENOENT' ? `Not found: ${rel}` : 'Server error');
      return;
    }
    if (rel === 'index.html') {
      everOpenedTab = true;
      openTabs += 1;
      cancelAutoExit();
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (COMPRESSIBLE_EXTS.has(ext) && acceptEnc.includes('gzip') && data.length >= 512) {
      fs.stat(fullPath, (statErr, st) => {
        const mtimeMs = statErr ? 0 : st.mtimeMs;
        let cached = gzipCache.get(fullPath);
        if (!cached || cached.mtimeMs !== mtimeMs) {
          cached = { mtimeMs, gz: zlib.gzipSync(data, { level: 6 }) };
          gzipCache.set(fullPath, cached);
        }
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Encoding': 'gzip',
          'Vary': 'Accept-Encoding',
          'Cache-Control': 'no-store'
        });
        res.end(cached.gz);
      });
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

/* ---------- WEBSOCKET UPGRADE HANDLER ---------- */
server.on('upgrade', (req, socket) => {
  const reqPath = (req.url || '').split('?')[0];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  if (reqPath !== '/ws' || upgrade !== 'websocket' || !key) {
    socket.destroy();
    return;
  }
  const ip = getClientIp(req);
  const curWs = wsPerIp.get(ip) || 0;
  if (curWs >= MAX_WS_PER_IP) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wsPerIp.set(ip, curWs + 1);

  const accept = crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n` +
    '\r\n'
  );
  socket.setNoDelay(true);

  const client = {
    id: crypto.randomBytes(4).toString('hex'),
    ip,
    name: 'Crew',
    race: 'human',
    room: null,
    socket,
    closed: false
  };
  clients.add(client);

  let buf = Buffer.alloc(0);
  let fragChunks = [];
  let fragOpcode = 0;

  socket.on('data', (chunk) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        const bigLen = buf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          sendWsClose(socket, 1009);
          closeClient(client);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        sendWsClose(socket, 1009);
        closeClient(client);
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const frameEnd = offset + maskBytes + payloadLen;
      if (buf.length < frameEnd) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const m0 = buf[offset];
        const m1 = buf[offset + 1];
        const m2 = buf[offset + 2];
        const m3 = buf[offset + 3];
        const start = offset + 4;
        const mask = [m0, m1, m2, m3];
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = buf[start + i] ^ mask[i & 3];
        }
      } else {
        buf.copy(payload, 0, offset, offset + payloadLen);
      }

      buf = buf.subarray(frameEnd);

      if (opcode === 0x8) {
        sendWsClose(socket, 1000);
        closeClient(client);
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        try { socket.write(encodeWsFrame(0xA, payload)); } catch {}
        continue;
      }
      if (opcode === 0xA) {
        // Pong
        continue;
      }

      let fullPayload = null;
      let effOpcode = opcode;
      if (opcode === 0x0) {
        fragChunks.push(payload);
        if (fin) {
          fullPayload = Buffer.concat(fragChunks);
          effOpcode = fragOpcode;
          fragChunks = [];
          fragOpcode = 0;
        }
      } else if (fin) {
        fullPayload = payload;
      } else {
        fragOpcode = opcode;
        fragChunks = [payload];
      }

      if (fullPayload && effOpcode === 0x1) {
        let parsed = null;
        try {
          parsed = JSON.parse(fullPayload.toString('utf8'));
        } catch {
          continue;
        }
        handleClientMessage(client, parsed);
      }
    }
  });

  socket.on('close', () => closeClient(client));
  socket.on('end', () => closeClient(client));
  socket.on('error', () => closeClient(client));
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`SS Marigold server is already running at http://localhost:${PORT}/`);
    process.exit(0);
  }
  console.error('Server error:', err);
  process.exit(1);
});

function getLanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}/`;
  console.log('');
  console.log(`  SS Marigold is running at: ${url}`);
  const lans = getLanAddresses();
  if (lans.length > 0) {
    console.log(`  LAN co-op URL(s): ${lans.map((ip) => `http://${ip}:${PORT}/`).join('  ')}`);
  }
  console.log('  WebSocket relay ready at /ws (zero dependencies).');
  console.log('  Keep this window open while playing. Press Ctrl+C to stop.');
  console.log('');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  }
});
