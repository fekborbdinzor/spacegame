// Zero-dependency WebSocket co-op client (host-authoritative room relay).
import { CONFIG, RACES, RACE_SKINS, SHIP_GRID, ONLINE_SERVER_URL, PROTOCOL_VERSION, sysKeys } from './config.js';
import { state, shipDoors, asteroidField, gameSettings, getRaceSkinIdx } from './state.js';
import { getEquippedItem } from './inventory.js';

const CREW_SEND_INTERVAL = 0.05;     // 20 Hz local crew pose updates
const SNAPSHOT_SEND_INTERVAL = 0.05; // 20 Hz host ship state snapshots (smooth turning & motion!)
const ASTEROID_SEND_INTERVAL = 0.095; // ~10.5 Hz host nearby asteroid & turret pulse sync
const PING_SEND_INTERVAL = 2.5;      // lightweight RTT ping probe every 2.5s
const STORAGE_NAME_KEY = 'ss_marigold_callsign';
const STORAGE_NAME_CUSTOM_KEY = 'ss_marigold_callsign_custom';
const STORAGE_CONN_MODE_KEY = 'ss_marigold_conn_mode';
const STORAGE_CUSTOM_URL_KEY = 'ss_marigold_custom_url';

const RACE_NAMES = {
  human:   ['John', 'Dingo', 'Maya', 'Hank', 'Cole', 'Nora', 'Braum', 'Tess', 'Jude', 'Rory', 'Victor', 'Cleo', 'Otto', 'Milo', 'Wren'],
  android: ['Unit-7', 'Patch', 'Gears', 'Kilo', 'Servo', 'Chip', 'Null', 'Zed-4', 'Bolt', 'Turing', 'Ping', 'Rivet', 'Echo', 'Byte', 'Klank'],
  ooze:    ['Glorp', 'Splart', 'Bloop', 'Slurp', 'Jello', 'Mochi', 'Plop', 'Squish', 'Goob', 'Blob', 'Gelly', 'Dew', 'Oozie', 'Fizz'],
  basalt:  ['Crag', 'Flint', 'Rubble', 'Cinder', 'Basalt', 'Pebble', 'Grit', 'Gravel', 'Slag', 'Quarry', 'Cobble', 'Magma', 'Shale', 'Ash', 'Brim', 'Boulder'],
  chitin:  ['Chitter', 'Click', 'Skitter', 'Mantis', 'Clack', 'Scarab', 'Tick', 'Locust', 'Cricket', 'Buzz', 'Roach', 'Spike', 'Barb', 'Mite', 'Drone', 'Arty'],
  flora:   ['Fern', 'Ivy', 'Clover', 'Briar', 'Moss', 'Sprout', 'Nettle', 'Thistle', 'Kudzu', 'Vinea', 'Sage', 'Reed', 'Petal', 'Willow', 'Thorn', 'Twig', 'Bramble']
};

const _nameBags = {};

function _shuffleNames(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pickRandomNameForRace(raceId, exclude = '') {
  const key = RACE_NAMES[raceId] ? raceId : 'human';
  const pool = RACE_NAMES[key];
  if (!Array.isArray(_nameBags[key]) || _nameBags[key].length === 0) {
    let bag = _shuffleNames(pool);
    // Avoid showing the exact same name back-to-back across a reshuffle!
    if (bag.length > 1 && bag[bag.length - 1] === exclude) {
      [bag[bag.length - 1], bag[0]] = [bag[0], bag[bag.length - 1]];
    }
    _nameBags[key] = bag;
  }
  let picked = _nameBags[key].pop();
  if (picked === exclude && _nameBags[key].length > 0) {
    const next = _nameBags[key].pop();
    _nameBags[key].unshift(picked);
    picked = next;
  }
  return picked || 'John';
}

function loadConnMode() {
  try {
    const m = localStorage.getItem(STORAGE_CONN_MODE_KEY);
    if (m === 'local' || m === 'online' || m === 'custom') return m;
  } catch {}
  return 'local';
}

function loadCustomServerUrl() {
  try {
    return String(localStorage.getItem(STORAGE_CUSTOM_URL_KEY) || '').trim();
  } catch {}
  return '';
}

export function setConnMode(mode) {
  const clean = (mode === 'online' || mode === 'custom') ? mode : 'local';
  if (netState.connMode === clean) return clean;
  if (isMultiplayer()) leaveRoom();
  else if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  netState.connMode = clean;
  netState.error = '';
  try { localStorage.setItem(STORAGE_CONN_MODE_KEY, clean); } catch {}
  notifyLobby();
  return clean;
}

export function setCustomServerUrl(raw) {
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  netState.customServerUrl = clean;
  try { localStorage.setItem(STORAGE_CUSTOM_URL_KEY, clean); } catch {}
  if (netState.connMode === 'custom' && ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  netState.error = '';
  notifyLobby();
  return clean;
}

function loadIsCustomCallsign() {
  try {
    const flag = localStorage.getItem(STORAGE_NAME_CUSTOM_KEY);
    if (flag === '1') return true;
    if (flag === '0') return false;
    // Upgrade legacy saved names: treat old CrewNN defaults as auto-generated, real names as custom
    const saved = localStorage.getItem(STORAGE_NAME_KEY);
    if (saved && saved.trim() && !/^Crew\d+$/i.test(saved.trim())) return true;
  } catch {}
  return false;
}

function loadSavedCallsign() {
  try {
    const saved = localStorage.getItem(STORAGE_NAME_KEY);
    if (saved && saved.trim() && !/^Crew\d+$/i.test(saved.trim())) return saved.trim().slice(0, 16);
  } catch {}
  return pickRandomNameForRace(gameSettings.race || 'human');
}

export function saveCallsign(name, markCustom = null) {
  const clean = String(name || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 16);
  if (markCustom === true && clean) {
    netState.hasCustomCallsign = true;
    try { localStorage.setItem(STORAGE_NAME_CUSTOM_KEY, '1'); } catch {}
  } else if (markCustom === false) {
    netState.hasCustomCallsign = false;
    try { localStorage.setItem(STORAGE_NAME_CUSTOM_KEY, '0'); } catch {}
  }
  netState.callsign = clean || netState.callsign || pickRandomNameForRace(gameSettings.race || 'human');
  try { localStorage.setItem(STORAGE_NAME_KEY, netState.callsign); } catch {}
  if (isConnected() && isMultiplayer()) {
    sendRaw({ type: 'profile_update', name: netState.callsign, race: gameSettings.race || 'human' });
  }
  notifyLobby();
  return netState.callsign;
}

export function rollCallsignForRace(raceId, force = false) {
  if (!force && netState.hasCustomCallsign) return netState.callsign;
  const rolled = pickRandomNameForRace(raceId || gameSettings.race || 'human', netState.callsign);
  return saveCallsign(rolled, false);
}

export const netState = {
  connected: false,
  connecting: false,
  connMode: loadConnMode(),            // 'local' | 'online' | 'custom'
  customServerUrl: loadCustomServerUrl(),
  role: 'solo',         // 'solo' | 'host' | 'guest'
  code: '',
  playerId: null,
  hasCustomCallsign: loadIsCustomCallsign(),
  callsign: loadSavedCallsign(),
  error: '',
  status: '',
  pingMs: null,
  peers: [],            // roster summary [{ id, name, race, isHost }]
  remoteCrew: new Map(), // id -> interpolated peer render object
  deckPings: []         // active visual ping ripples [{ x, y, name, race, age, maxAge }]
};

let ws = null;
let pendingAction = null;
let crewSendAccum = 0;
let snapSendAccum = 0;
let astSendAccum = 0;
let pingSendAccum = 0;
let lastCrewSig = '';

const callbacks = {
  onLobbyChange: null,
  onRemoteStart: null,
  onRemoteReset: null,
  onRemoteBolt: null,
  onRemoteGameOver: null,
  onHostLog: null,
  onLog: null,
  onSettingsSync: null,
  onShipCmd: null,
  onChat: null,
  onDeckPing: null,
  onCrewDamage: null,
  onAsteroidSync: null
};

export function registerNetCallbacks(cbs) {
  Object.assign(callbacks, cbs);
}

function notifyLobby() {
  if (typeof callbacks.onLobbyChange === 'function') callbacks.onLobbyChange(netState);
}

function logNet(msg, kind = 'cozy') {
  if (typeof callbacks.onLog === 'function' && state && state.mode === 'playing') {
    callbacks.onLog(msg, kind);
  }
}

export function isConnected() {
  return !!(ws && ws.readyState === WebSocket.OPEN);
}

export function isMultiplayer() {
  return netState.role === 'host' || netState.role === 'guest';
}

export function isHost() {
  return netState.role === 'host';
}

export function isGuest() {
  return netState.role === 'guest';
}

export function getRemoteCrewList() {
  return Array.from(netState.remoteCrew.values());
}

export function getStationOccupant(propId) {
  if (!propId || !isMultiplayer()) return null;
  for (const peer of netState.remoteCrew.values()) {
    if (peer.stationed && peer.stationPropId === propId) return peer;
  }
  return null;
}

export function getActiveDeckPings() {
  return netState.deckPings;
}

export function pushLocalDeckPing(x, y, name, race = 'human') {
  netState.deckPings.push({
    x,
    y,
    name: name || netState.callsign || 'Crew',
    race: RACES[race] ? race : 'human',
    age: 0,
    maxAge: 2.6
  });
  if (netState.deckPings.length > 12) netState.deckPings.shift();
}

function normalizeToWsUrl(rawUrl) {
  let s = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!s) return null;
  if (/^wss?:\/\//i.test(s)) {
    return /\/ws$/i.test(s) ? s : `${s}/ws`;
  }
  if (/^https?:\/\//i.test(s)) {
    return s.replace(/^http/i, 'ws') + (/\/ws$/i.test(s) ? '' : '/ws');
  }
  // Allow bare hostname or host:port (assume wss:// for public domains, ws:// for localhost/LAN IPs)
  const isLocal = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(s);
  return `${isLocal ? 'ws' : 'wss'}://${s}/ws`;
}

export function getActiveWsEndpoint() {
  if (netState.connMode === 'online') {
    return {
      url: normalizeToWsUrl(ONLINE_SERVER_URL),
      label: ONLINE_SERVER_URL ? 'Online (Render)' : 'Online (not configured yet)',
      missing: !ONLINE_SERVER_URL
    };
  }
  if (netState.connMode === 'custom') {
    const u = normalizeToWsUrl(netState.customServerUrl);
    return {
      url: u,
      label: u ? 'Custom server' : 'Custom (enter URL)',
      missing: !u
    };
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    url: `${proto}//${location.host}/ws`,
    label: 'Local / Same host',
    missing: false
  };
}

function wsUrl() {
  return getActiveWsEndpoint().url;
}

function sendRaw(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

function ensureSocket(onOpenAction) {
  const ep = getActiveWsEndpoint();
  if (!ep.url) {
    netState.connecting = false;
    netState.error = netState.connMode === 'online'
      ? 'No online server URL set yet — paste one in Custom or deploy to Render!'
      : 'Enter a server URL first (e.g. https://your-app.onrender.com).';
    netState.status = '';
    notifyLobby();
    return;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    if (onOpenAction) onOpenAction();
    return;
  }
  pendingAction = onOpenAction || null;
  if (ws && ws.readyState === WebSocket.CONNECTING) return;

  netState.connecting = true;
  netState.error = '';
  netState.status = 'Connecting…';
  notifyLobby();

  try {
    ws = new WebSocket(ep.url);
  } catch {
    netState.connecting = false;
    netState.error = `Invalid server address: ${ep.url}`;
    netState.status = '';
    notifyLobby();
    return;
  }

  ws.addEventListener('open', () => {
    netState.connected = true;
    netState.connecting = false;
    netState.error = '';
    netState.status = '';
    const act = pendingAction;
    pendingAction = null;
    if (act) act();
    notifyLobby();
  });

  ws.addEventListener('message', (ev) => {
    let msg = null;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    handleServerMessage(msg);
  });

  ws.addEventListener('close', () => {
    const wasInRoom = isMultiplayer();
    ws = null;
    netState.connected = false;
    netState.connecting = false;
    if (wasInRoom) {
      netState.role = 'solo';
      netState.code = '';
      netState.playerId = null;
      netState.peers = [];
      netState.remoteCrew.clear();
      netState.error = 'Disconnected from co-op server.';
      netState.status = '';
      logNet('Co-op connection lost — back in solo mode.', 'warn');
    }
    notifyLobby();
  });

  ws.addEventListener('error', () => {
    netState.error = 'Could not reach co-op server (run start.bat).';
    netState.status = '';
    notifyLobby();
  });
}

function defaultSpawnForPeer(id, name, race) {
  return {
    id,
    name: name || 'Crew',
    race: RACES[race] ? race : 'human',
    x: SHIP_GRID.originX + 7.2 * SHIP_GRID.tileW,
    y: SHIP_GRID.originY + 1.0 * SHIP_GRID.tileH,
    tx: SHIP_GRID.originX + 7.2 * SHIP_GRID.tileW,
    ty: SHIP_GRID.originY + 1.0 * SHIP_GRID.tileH,
    facingRad: 0,
    tfacing: 0,
    walkCycle: 0,
    moving: false,
    stationed: false,
    stationPropId: null,
    crewState: 'idle',
    equippedId: null,
    drawProg: 1,
    tDrawProg: 1,
    handReturnProg: 1,
    tHandReturnProg: 1,
    blasterAimOff: 0,
    tBlasterAimOff: 0,
    blasterRecoil: 0,
    blasterFlash: 0,
    wrenchActive: false,
    wrenchSwing: 0,
    hp: 100,
    maxHp: 100,
    hurtFlash: 0,
    down: false,
    hasUpdate: false
  };
}

function syncPeersMap(peers) {
  netState.peers = Array.isArray(peers) ? peers : [];
  const alive = new Set();
  for (const p of netState.peers) {
    if (!p || p.id === netState.playerId) continue;
    alive.add(p.id);
    const existing = netState.remoteCrew.get(p.id);
    if (existing) {
      existing.name = p.name || existing.name;
      if (RACES[p.race]) existing.race = p.race;
    } else {
      netState.remoteCrew.set(p.id, defaultSpawnForPeer(p.id, p.name, p.race));
    }
  }
  for (const id of Array.from(netState.remoteCrew.keys())) {
    if (!alive.has(id)) netState.remoteCrew.delete(id);
  }
}

function handleServerMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'error_msg':
      netState.error = msg.message || 'Server error.';
      netState.status = '';
      notifyLobby();
      break;

    case 'pong': {
      const sent = Number(msg.t);
      if (Number.isFinite(sent) && sent > 0) {
        const rtt = Math.max(1, Math.min(9999, Math.round(performance.now() - sent)));
        netState.pingMs = netState.pingMs === null ? rtt : Math.round(netState.pingMs * 0.65 + rtt * 0.35);
        notifyLobby();
      }
      break;
    }

    case 'room_joined':
      netState.role = msg.role === 'host' ? 'host' : 'guest';
      netState.code = msg.code || '';
      netState.playerId = msg.playerId || null;
      netState.error = '';
      netState.status = netState.role === 'host'
        ? `Hosting room ${netState.code}`
        : `Joined room ${netState.code}`;
      netState.remoteCrew.clear();
      syncPeersMap(msg.peers);
      lastCrewSig = '';
      pingSendAccum = PING_SEND_INTERVAL; // measure ping immediately on join!
      sendCrewUpdateNow();
      if (netState.role === 'host') {
        sendShipSnapshotNow();
      } else if (msg.started && state && state.mode === 'title' && typeof callbacks.onRemoteStart === 'function') {
        callbacks.onRemoteStart();
      }
      logNet(
        netState.role === 'host'
          ? `Co-op room ${netState.code} open — share this code with crewmates.`
          : `Joined co-op room ${netState.code}.`,
        'ok'
      );
      notifyLobby();
      break;

    case 'room_left':
      netState.role = 'solo';
      netState.code = '';
      netState.playerId = null;
      netState.peers = [];
      netState.remoteCrew.clear();
      netState.error = '';
      netState.status = '';
      netState.pingMs = null;
      notifyLobby();
      break;

    case 'room_closed':
      netState.role = 'solo';
      netState.code = '';
      netState.playerId = null;
      netState.peers = [];
      netState.remoteCrew.clear();
      netState.error = msg.reason || 'Host closed the room.';
      netState.status = '';
      logNet(netState.error + ' Returned to solo.', 'warn');
      notifyLobby();
      break;

    case 'peer_joined':
      syncPeersMap(msg.peers);
      if (msg.peer) {
        logNet(`${msg.peer.name} came aboard (${RACES[msg.peer.race]?.label || 'Crew'}).`, 'ok');
      }
      // Push immediate pose & snapshot so the newcomer sees everyone instantly
      lastCrewSig = '';
      pingSendAccum = PING_SEND_INTERVAL; // measure ping immediately on join!
      sendCrewUpdateNow();
      if (isHost()) sendShipSnapshotNow();
      notifyLobby();
      break;

    case 'peer_left':
      syncPeersMap(msg.peers);
      if (msg.name) logNet(`${msg.name} left the ship.`, 'cozy');
      notifyLobby();
      break;

    case 'peers_update':
      syncPeersMap(msg.peers);
      notifyLobby();
      break;

    case 'crew_update': {
      const id = msg.from;
      const d = msg.data;
      if (!id || id === netState.playerId || !d) return;
      let peer = netState.remoteCrew.get(id);
      if (!peer) {
        peer = defaultSpawnForPeer(id, msg.name, msg.race);
        netState.remoteCrew.set(id, peer);
      }
      if (msg.name) peer.name = msg.name;
      if (RACES[msg.race]) peer.race = msg.race;
      else if (RACES[d.race]) peer.race = d.race;
      if (Number.isFinite(Number(d.sk))) peer.skin = Math.max(0, Math.floor(Number(d.sk)));
      peer.handed = d.lh ? 'left' : 'right';
      const nx = Number(d.x);
      const ny = Number(d.y);
      if (Number.isFinite(nx) && Number.isFinite(ny)) {
        if (!peer.hasUpdate) {
          peer.x = nx;
          peer.y = ny;
          peer.facingRad = Number(d.f) || 0;
          peer.hasUpdate = true;
        }
        peer.tx = nx;
        peer.ty = ny;
      }
      if (Number.isFinite(Number(d.f))) peer.tfacing = Number(d.f);
      peer.moving = !!d.mv;
      if (Number.isFinite(Number(d.wc))) {
        if (peer.moving) peer.walkCycle = Number(d.wc);
        else peer.walkCycle = 0;
      }
      peer.stationed = !!d.st;
      peer.stationPropId = d.sp || null;
      peer.crewState = d.cs || 'idle';
      peer.equippedId = d.eq || null;
      if (Number.isFinite(Number(d.tdp))) {
        const tdp = Math.max(0, Math.min(1, Number(d.tdp)));
        peer.tDrawProg = tdp;
        if (!peer.hasUpdate) peer.drawProg = tdp;
      } else {
        peer.tDrawProg = 1;
        peer.drawProg = 1;
      }
      if (Number.isFinite(Number(d.hrp))) {
        const hrp = Math.max(0, Math.min(1, Number(d.hrp)));
        peer.tHandReturnProg = hrp;
        if (!peer.hasUpdate) peer.handReturnProg = hrp;
      } else {
        peer.tHandReturnProg = 1;
        peer.handReturnProg = 1;
      }
      if (Number.isFinite(Number(d.bao))) {
        peer.tBlasterAimOff = Number(d.bao);
        if (!peer.hasUpdate) peer.blasterAimOff = peer.tBlasterAimOff;
      } else {
        peer.tBlasterAimOff = 0;
        peer.blasterAimOff = 0;
      }
      peer.blasterRecoil = Number(d.br) || 0;
      peer.blasterFlash = Number(d.bf) || 0;
      peer.wrenchActive = !!d.wa;
      peer.wrenchSwing = Number(d.ws) || 0;
      if (Number.isFinite(Number(d.hp))) peer.hp = Number(d.hp);
      if (Number.isFinite(Number(d.mhp))) peer.maxHp = Math.max(1, Number(d.mhp));
      if (Number.isFinite(Number(d.hf))) peer.hurtFlash = Number(d.hf);
      peer.down = !!d.dn;
      peer.eva = !!d.eva;
      peer.invuln = !!d.inv;
      break;
    }

    case 'ship_snapshot':
      if (isGuest() && msg.data) applyShipSnapshot(msg.data);
      break;

    case 'asteroid_sync':
      if (isGuest() && msg.data && typeof callbacks.onAsteroidSync === 'function') {
        callbacks.onAsteroidSync(msg.data);
      }
      break;

    case 'game_event':
      handleGameEvent(msg.from, msg.event, msg.data, msg.name, msg.race);
      break;
  }
}

function handleGameEvent(fromId, event, data, senderName, senderRace) {
  if (event === 'start_game') {
    if (isGuest() && typeof callbacks.onRemoteStart === 'function') {
      callbacks.onRemoteStart(data && Number.isFinite(data.seed) ? data.seed : undefined);
    }
    return;
  }
  if (event === 'host_reset') {
    if (isGuest() && typeof callbacks.onRemoteReset === 'function') {
      callbacks.onRemoteReset(data && Number.isFinite(data.seed) ? data.seed : undefined);
    }
    return;
  }
  if (event === 'host_log' && data && data.msg && typeof callbacks.onHostLog === 'function') {
    if (isGuest()) callbacks.onHostLog(data.msg, data.kind || '');
    return;
  }
  if (event === 'crew_damage' && data && typeof callbacks.onCrewDamage === 'function') {
    callbacks.onCrewDamage(Number(data.amount) || 0, data.kind || 'blaster', senderName || 'Crew');
    return;
  }
  if (event === 'blaster_bolt' && data && typeof callbacks.onRemoteBolt === 'function') {
    callbacks.onRemoteBolt(data, fromId);
    return;
  }
  if (event === 'ship_cmd' && isHost() && data && typeof callbacks.onShipCmd === 'function') {
    callbacks.onShipCmd(data.cmd, data.payload || {}, senderName || 'Crew', fromId);
    return;
  }
  if (event === 'crew_chat' && data && data.text && typeof callbacks.onChat === 'function') {
    callbacks.onChat(senderName || 'Crew', data.text, senderRace || 'human');
    return;
  }
  if (event === 'deck_ping' && data && Number.isFinite(Number(data.x)) && Number.isFinite(Number(data.y))) {
    pushLocalDeckPing(Number(data.x), Number(data.y), senderName || 'Crew', senderRace || 'human');
    if (typeof callbacks.onDeckPing === 'function') {
      callbacks.onDeckPing(senderName || 'Crew', data.room || '');
    }
  }
}

/* ---------- PUBLIC ROOM ACTIONS ---------- */
export function hostRoom(callsign, race) {
  const name = saveCallsign(callsign || netState.callsign);
  const r = RACES[race] ? race : (gameSettings.race || 'human');
  ensureSocket(() => {
    sendRaw({
      type: 'create_room',
      version: PROTOCOL_VERSION,
      name,
      race: r,
      started: !!(state && state.mode === 'playing')
    });
  });
}

export function joinRoom(code, callsign, race) {
  const cleanCode = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (!cleanCode) {
    netState.error = 'Enter a 4-character room code.';
    notifyLobby();
    return;
  }
  const name = saveCallsign(callsign || netState.callsign);
  const r = RACES[race] ? race : (gameSettings.race || 'human');
  ensureSocket(() => {
    sendRaw({
      type: 'join_room',
      version: PROTOCOL_VERSION,
      code: cleanCode,
      name,
      race: r
    });
  });
}

export function leaveRoom() {
  if (ws && ws.readyState === WebSocket.OPEN && isMultiplayer()) {
    sendRaw({ type: 'leave_room' });
  }
  netState.role = 'solo';
  netState.code = '';
  netState.playerId = null;
  netState.peers = [];
  netState.remoteCrew.clear();
  netState.error = '';
  netState.status = '';
  notifyLobby();
}

export function notifyProfileChanged() {
  if (!isMultiplayer() || !isConnected()) return;
  sendRaw({
    type: 'profile_update',
    name: netState.callsign,
    race: gameSettings.race || 'human'
  });
  sendCrewUpdateNow();
}

export function notifyHostGameStarted() {
  if (!isHost() || !isConnected()) return;
  const seed = state && Number.isFinite(state.asteroidSeed) ? state.asteroidSeed : undefined;
  sendRaw({ type: 'game_event', event: 'start_game', data: { seed } });
  sendShipSnapshotNow();
  sendAsteroidSyncNow();
}

export function notifyHostReset(seed) {
  if (!isHost() || !isConnected()) return;
  sendRaw({ type: 'game_event', event: 'host_reset', data: { seed } });
  sendShipSnapshotNow();
  sendAsteroidSyncNow();
}

export function broadcastHostLog(msg, kind = '') {
  if (!isHost() || !isConnected() || !msg) return;
  sendRaw({ type: 'game_event', event: 'host_log', data: { msg: String(msg).slice(0, 180), kind } });
}

export function sendCrewDamage(targetId, amount, kind = 'blaster') {
  if (!isMultiplayer() || !isConnected() || !targetId) return false;
  return sendRaw({
    type: 'game_event',
    event: 'crew_damage',
    data: { to: targetId, amount, kind }
  });
}

export function broadcastBlasterBolt(bolt) {
  if (!isMultiplayer() || !isConnected() || !bolt) return;
  sendRaw({
    type: 'game_event',
    event: 'blaster_bolt',
    data: {
      nx: bolt.nx,
      ny: bolt.ny,
      vx: bolt.vx,
      vy: bolt.vy,
      ang: bolt.ang,
      life: bolt.life,
      eva: bolt.eva ? 1 : 0,
      bot: bolt.bot ? 1 : 0
    }
  });
}

export function sendShipCmd(cmd, payload = {}) {
  if (!isGuest() || !isConnected() || !cmd) return false;
  return sendRaw({
    type: 'game_event',
    event: 'ship_cmd',
    data: { cmd, payload }
  });
}

export function sendCrewChat(text) {
  const clean = String(text || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 140);
  if (!clean) return '';
  if (isMultiplayer() && isConnected()) {
    sendRaw({ type: 'game_event', event: 'crew_chat', data: { text: clean } });
  }
  return clean;
}

export function sendDeckPing(x, y, room = '') {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  pushLocalDeckPing(x, y, netState.callsign, gameSettings.race || 'human');
  if (isMultiplayer() && isConnected()) {
    sendRaw({ type: 'game_event', event: 'deck_ping', data: { x, y, room } });
  }
  return true;
}

/* ---------- CREW & SHIP SYNC ---------- */
function buildCrewPayload() {
  if (!state || !state.crew) return null;
  const c = state.crew;
  const eq = getEquippedItem();
  const wc = Number(c.walkCycle) || 0;
  return {
    x: Math.round(c.x * 10000) / 10000,
    y: Math.round(c.y * 10000) / 10000,
    f: Math.round((Number(c.facingRad) || 0) * 1000) / 1000,
    wc: Math.round(wc * 100) / 100,
    mv: wc > 0.001 && !state.stationed ? 1 : 0,
    st: state.stationed ? 1 : 0,
    sp: state.stationed ? (state.stationPropId || null) : null,
    cs: c.state || 'idle',
    eq: state.shownToolId !== undefined ? (state.shownToolId || null) : (eq ? eq.id : null),
    tdp: Math.round(Math.max(0, Math.min(1, Number(state.toolDrawProg ?? 1))) * 100) / 100,
    hrp: Math.round(Math.max(0, Math.min(1, Number(state.handReturnProg ?? 1))) * 100) / 100,
    bao: Math.round((Number(state.blasterAimOff) || 0) * 100) / 100,
    race: c.race || gameSettings.race || 'human',
    sk: getRaceSkinIdx(c.race || gameSettings.race || 'human'),
    lh: gameSettings.handed === 'left' ? 1 : 0,
    br: Math.round((Number(state.blasterRecoil) || 0) * 100) / 100,
    bf: Math.round((Number(state.blasterFlash) || 0) * 100) / 100,
    wa: state.wrenchActive ? 1 : 0,
    ws: Math.round((Number(state.wrenchSwing) || 0) * 100) / 100,
    hp: Math.round((Number(state.crew.hp) ?? 100) * 10) / 10,
    mhp: Math.max(1, Number(state.crew.maxHp) || 100),
    hf: Math.round((Number(state.crew.hurtFlash) || 0) * 100) / 100,
    dn: (Number(state.crew.respawnTimer) || 0) > 0 ? 1 : 0,
    eva: state.crew.eva ? 1 : 0,
    inv: (Number(state.crew.respawnGrace) || 0) > 0 ? 1 : 0
  };
}

export function sendCrewUpdateNow() {
  if (!isMultiplayer() || !isConnected() || !state || !state.crew) return;
  const payload = buildCrewPayload();
  if (!payload) return;
  const sig = JSON.stringify(payload);
  lastCrewSig = sig;
  sendRaw({
    type: 'crew_update',
    name: netState.callsign,
    race: payload.race,
    data: payload
  });
}

function buildShipSnapshot() {
  if (!state) return null;
  const systems = {};
  for (const k of sysKeys) {
    const s = state.systems[k];
    if (!s) continue;
    systems[k] = {
      p: s.power,
      m: Math.round((Number(s.maint) || 0) * 10) / 10,
      f: s.fault || null,
      r: Math.round((Number(s.repair) || 0) * 100) / 100
    };
  }
  const doors = shipDoors.map((d) => ({
    id: d.id,
    o: Math.round((Number(d.open) || 0) * 100) / 100,
    hp: Math.round((Number(d.hp) || 0) * 10) / 10,
    b: d.broken ? 1 : 0
  }));
  return {
    mode: state.mode,
    hull: Math.round((Number(state.hull) || 0) * 10) / 10,
    shd: Math.round((Number(state.shieldHp) || 0) * 10) / 10,
    comp: state.components,
    temp: Math.round((Number(state.temp) || 22) * 10) / 10,
    thr: Math.round((Number(state.throttle) || 0) * 10) / 10,
    str: Math.round((Number(state.helmSteer) || 0) * 10) / 10,
    tr: Math.round((Number(state.turnRateDegPerSec) || 0) * 10) / 10,
    ltr: Math.round((Number(state.liveTurnRateDegPerSec) || 0) * 10) / 10,
    tlk: Number(state.turnLockDir) || 0,
    etd: Number(state.engineThrustDir) || 0,
    rnf: Number(state.rcsNudgeFwd) || 0,
    rns: Number(state.rcsNudgeSide) || 0,
    brk: (state.brakingHeld || state.remoteBrakeHeld) ? 1 : 0,
    hdg: Math.round((Number(state.heading) || 0) * 1000) / 1000,
    sx: Math.round((Number(state.shipX) || 0) * 1000) / 1000,
    sy: Math.round((Number(state.shipY) || 0) * 1000) / 1000,
    vx: Math.round((Number(state.vx) || 0) * 1000) / 1000,
    vy: Math.round((Number(state.vy) || 0) * 1000) / 1000,
    vel: Math.round((Number(state.velocity) || 0) * 1000) / 1000,
    oc: state.overcharge ? 1 : 0,
    ta: Math.round((Number(state.turretAngleRad) || 0) * 1000) / 1000,
    wh: Math.round((Number(state.weaponHeat) || 0) * 10) / 10,
    wo: state.weaponsOverheated ? 1 : 0,
    sba: state.shieldBiasTargetActive ? 1 : 0,
    sbang: Math.round((Number(state.shieldBiasTargetAngle) || 0) * 1000) / 1000,
    wp: state.waypoint ? { x: Math.round(state.waypoint.x * 100) / 100, y: Math.round(state.waypoint.y * 100) / 100, label: state.waypoint.label, arrived: !!state.waypoint.arrived } : null,
    ff: gameSettings.friendlyFire ? 1 : 0,
    sn: gameSettings.shipName || 'SS Marigold',
    inc: state.incomingAsteroid ? 1 : 0,
    dp: state.dockPhase || 'docked',
    dpt: state.dockPort || 'north',
    ce: Math.round((Number(state.collarExtend) ?? 1) * 100) / 100,
    osh: Math.round((Number(state.oakhavenShieldHp) ?? 28) * 10) / 10,
    osd: Math.round((Number(state.oakhavenShieldDownTimer) || 0) * 10) / 10,
    osf: Math.round((Number(state.oakhavenShieldFlash) || 0) * 100) / 100,
    osa: Math.round((Number(state.oakhavenShieldHitAngle) || 0) * 100) / 100,
    ohs: state.oakhavenHostile ? 1 : 0,
    owl: Number(state.oakhavenWarnLevel) || 0,
    oth: Math.round((Number(state.oakhavenTurretHp) ?? 72) * 10) / 10,
    tch: Math.round((Number(state.turretCtrlHp) ?? 12) * 10) / 10,
    ota: Math.round((Number(state.oakhavenTurretAngle) || 0) * 100) / 100,
    tfr: ((state.oakhavenTurretRecoilL || 0) > 0.02 || (state.oakhavenTurretRecoilR || 0) > 0.02 || (state.oakhavenTurretFlashL || 0) > 0.02 || (state.oakhavenTurretFlashR || 0) > 0.02)
      ? [
          Math.round((Number(state.oakhavenTurretRecoilL) || 0) * 100) / 100,
          Math.round((Number(state.oakhavenTurretRecoilR) || 0) * 100) / 100,
          Math.round((Number(state.oakhavenTurretFlashL) || 0) * 100) / 100,
          Math.round((Number(state.oakhavenTurretFlashR) || 0) * 100) / 100
        ]
      : null,
    orh: Math.round((Number(state.oakhavenRingHp) ?? 600) * 10) / 10,
    ord: state.oakhavenRingDestroyed ? 1 : 0,
    orf: Math.round((Number(state.oakhavenRingDamageFlash) || 0) * 100) / 100,
    scr: Math.max(0, Math.floor(Number(state.scrap) || 0)),
    scd: Array.isArray(state.scrapDrops) ? state.scrapDrops.slice(0, 24).map((s) => [Math.round(s.wx * 100) / 100, Math.round(s.wy * 100) / 100, s.amt || 1]) : [],
    stb: Array.isArray(state.stationBolts) ? state.stationBolts.slice(0, 16).map((b) => [Math.round(b.wx * 100) / 100, Math.round(b.wy * 100) / 100, Math.round(b.ang * 100) / 100]) : [],
    bots: Array.isArray(state.stationBots) ? state.stationBots.map((bt) => [bt.id, Math.round(bt.x * 10000) / 10000, Math.round(bt.y * 10000) / 10000, Math.round(bt.facingRad * 100) / 100, Math.round(bt.hp), bt.dead ? 1 : 0, bt.alert ? 1 : 0, Math.round(Math.max(0, Math.min(1, Number(bt.drawProg) || 0)) * 100) / 100, Math.round(Math.max(0, Math.min(1, bt.handReturnProg === undefined ? 1 : Number(bt.handReturnProg))) * 100) / 100]) : [],
    dec: Array.isArray(state.decals) ? state.decals.slice(-24).map((dc) => [Math.round(dc.x * 1000) / 1000, Math.round(dc.y * 1000) / 1000, dc.race, Math.round((dc.seed || 0) * 100) / 100]) : [],
    cbh: Math.round(Number(state.cloneBayHp) ?? 100),
    cbd: state.cloneBayDisabled ? 1 : 0,
    gor: state.gameOverReason || 'hull',
    aa: Math.round((Number(state.airlockAtmo) ?? 1) * 100) / 100,
    at: Number.isFinite(Number(state.airlockTargetAtmo)) ? Number(state.airlockTargetAtmo) : 1,
    cc: state.cargoCrate ? { i: Math.max(0, Math.floor(state.cargoCrate.injector || 0)), p: Math.max(0, Math.floor(state.cargoCrate.parts || 0)) } : { i: 0, p: 0 },
    rd: Number(state.repairsDone) || 0,
    jc: Number(state.jumpsCompleted) || 0,
    sys: systems,
    doors
  };
}

export function sendShipSnapshotNow() {
  if (!isHost() || !isConnected() || !state) return;
  const snap = buildShipSnapshot();
  if (!snap) return;
  sendRaw({ type: 'ship_snapshot', data: snap });
}

export function sendAsteroidSyncNow() {
  if (!isHost() || !isConnected() || !state || state.mode !== 'playing') return;
  const sx = Number(state.shipX) || 0;
  const sy = Number(state.shipY) || 0;
  const radius = 12.0; // sync nearby active rocks around the ship (keeps packets tiny!)
  const rocks = [];
  for (let i = 0; i < asteroidField.length; i++) {
    const r = asteroidField[i];
    if (Math.abs(r.wx - sx) <= radius && Math.abs(r.wy - sy) <= radius) {
      rocks.push([
        Math.round(r.wx * 100) / 100,
        Math.round(r.wy * 100) / 100,
        r.size,
        Math.round(r.rot * 100) / 100
      ]);
      if (rocks.length >= 64) break;
    }
  }
  const pulses = [];
  if (Array.isArray(state.weaponPulses)) {
    for (let i = 0; i < state.weaponPulses.length && i < 24; i++) {
      const p = state.weaponPulses[i];
      pulses.push([
        Math.round(p.wx * 100) / 100,
        Math.round(p.wy * 100) / 100,
        Math.round(p.vx * 100) / 100,
        Math.round(p.vy * 100) / 100,
        Math.round(p.ang * 1000) / 1000,
        Math.round(p.life * 100) / 100,
        p.pwr || 1
      ]);
    }
  }
  sendRaw({
    type: 'asteroid_sync',
    data: {
      seed: state.asteroidSeed || 0,
      sx: Math.round(sx * 100) / 100,
      sy: Math.round(sy * 100) / 100,
      r: radius,
      rocks,
      pulses
    }
  });
}

function applyShipSnapshot(d) {
  if (!state || !d) return;
  if (d.mode === 'playing' && state.mode === 'title' && typeof callbacks.onRemoteStart === 'function') {
    callbacks.onRemoteStart();
  } else if (d.mode === 'exploding' && state.mode === 'playing') {
    state.mode = 'exploding';
    state.explosionTimer = 0;
    state.blastStep = 0;
    state.shipShattered = false;
  } else if (d.mode === 'gameover' && state.mode !== 'gameover' && typeof callbacks.onRemoteGameOver === 'function') {
    state.mode = 'gameover';
    callbacks.onRemoteGameOver();
  }
  state.hull = Number.isFinite(d.hull) ? d.hull : state.hull;
  if (Number.isFinite(d.rd)) state.repairsDone = d.rd;
  if (d.dp) {
    if (d.dp === 'docked' && state.dockPhase === 'docking') {
      state.dockUndockGrace = Number(CONFIG.dockUndockGraceSec) || 1.0;
    } else if (d.dp !== 'docked') {
      state.dockUndockGrace = 0;
    }
    state.dockPhase = d.dp;
  }
  if (d.dpt) state.dockPort = d.dpt;
  if (Number.isFinite(d.ce)) state.collarExtend = d.ce;
  if (Number.isFinite(d.osh)) state.oakhavenShieldHp = d.osh;
  if (Number.isFinite(d.osd)) state.oakhavenShieldDownTimer = d.osd;
  if (Number.isFinite(d.osf)) state.oakhavenShieldFlash = d.osf;
  if (Number.isFinite(d.osa)) state.oakhavenShieldHitAngle = d.osa;
  if (d.ohs !== undefined) state.oakhavenHostile = !!d.ohs;
  if (d.owl !== undefined) state.oakhavenWarnLevel = Number(d.owl) || 0;
  if (Number.isFinite(d.oth)) state.oakhavenTurretHp = d.oth;
  if (Number.isFinite(d.tch)) state.turretCtrlHp = d.tch;
  if (Number.isFinite(d.ota)) state.oakhavenTurretAngle = d.ota;
  if (Array.isArray(d.tfr) && d.tfr.length === 4) {
    state.oakhavenTurretRecoilL = Math.max(Number(state.oakhavenTurretRecoilL) || 0, Number(d.tfr[0]) || 0);
    state.oakhavenTurretRecoilR = Math.max(Number(state.oakhavenTurretRecoilR) || 0, Number(d.tfr[1]) || 0);
    state.oakhavenTurretFlashL = Math.max(Number(state.oakhavenTurretFlashL) || 0, Number(d.tfr[2]) || 0);
    state.oakhavenTurretFlashR = Math.max(Number(state.oakhavenTurretFlashR) || 0, Number(d.tfr[3]) || 0);
  }
  if (Number.isFinite(d.orh)) state.oakhavenRingHp = d.orh;
  if (d.ord !== undefined) state.oakhavenRingDestroyed = !!d.ord;
  if (Number.isFinite(d.orf)) state.oakhavenRingDamageFlash = d.orf;
  if (Number.isFinite(d.scr)) state.scrap = d.scr;
  if (Array.isArray(d.scd)) {
    state.scrapDrops = d.scd.map((a) => ({ wx: a[0], wy: a[1], vx: 0, vy: 0, amt: a[2] || 1, life: 45 }));
  }
  if (Array.isArray(d.stb)) {
    state.stationBolts = d.stb.map((a) => ({ wx: a[0], wy: a[1], vx: 0, vy: 0, ang: a[2] || 0, life: 3 }));
  }
  if (Array.isArray(d.dec)) {
    state.decals = d.dec.map((a) => ({ x: a[0], y: a[1], race: a[2] || 'human', seed: a[3] || 0 }));
  }
  if (Number.isFinite(d.cbh)) state.cloneBayHp = d.cbh;
  if (d.cbd !== undefined) state.cloneBayDisabled = !!d.cbd;
  if (d.gor) state.gameOverReason = d.gor;
  if (Array.isArray(d.bots) && Array.isArray(state.stationBots)) {
    for (const row of d.bots) {
      const bt = state.stationBots.find((b) => b.id === row[0]);
      if (bt) {
        bt.x = row[1]; bt.y = row[2]; bt.facingRad = row[3]; bt.hp = row[4]; bt.dead = !!row[5];
        if (row[6] !== undefined) bt.alert = !!row[6];
        if (row[7] !== undefined) bt.drawProg = Math.max(0, Math.min(1, Number(row[7]) || 0));
        if (row[8] !== undefined) bt.handReturnProg = Math.max(0, Math.min(1, Number(row[8]) || 0));
      }
    }
  }
  if (Number.isFinite(d.aa)) state.airlockAtmo = d.aa;
  if (Number.isFinite(d.at)) state.airlockTargetAtmo = d.at;
  if (d.cc && typeof d.cc === 'object') {
    if (!state.cargoCrate) state.cargoCrate = { injector: 0, parts: 0 };
    if (Number.isFinite(Number(d.cc.i))) state.cargoCrate.injector = Math.max(0, Math.floor(Number(d.cc.i)));
    if (Number.isFinite(Number(d.cc.p))) state.cargoCrate.parts = Math.max(0, Math.floor(Number(d.cc.p)));
  }
  if (Number.isFinite(d.jc)) state.jumpsCompleted = d.jc;
  if (d.inc !== undefined) state.incomingAsteroid = d.inc ? { active: true } : null;
  state.shieldHp = Number.isFinite(d.shd) ? d.shd : state.shieldHp;
  state.components = Number.isFinite(d.comp) ? d.comp : state.components;
  state.temp = Number.isFinite(d.temp) ? d.temp : state.temp;
  if (!state.localThrottleBusy) {
    state.throttle = Number.isFinite(d.thr) ? d.thr : state.throttle;
    state.throttleFloat = state.throttle;
  }
  if (!state.localHelmBusy) {
    state.helmSteer = Number.isFinite(d.str) ? d.str : state.helmSteer;
    state.helmLeverFloat = state.helmSteer;
    if (Number.isFinite(d.tr)) state.turnRateDegPerSec = d.tr;
  }
  if (Number.isFinite(d.ltr)) state.liveTurnRateDegPerSec = d.ltr;
  if (d.tlk !== undefined) state.turnLockDir = Number(d.tlk) || 0;
  if (d.etd !== undefined) state.engineThrustDir = Number(d.etd) || 0;
  if (d.rnf !== undefined) state.rcsNudgeFwd = Number(d.rnf) || 0;
  if (d.rns !== undefined) state.rcsNudgeSide = Number(d.rns) || 0;
  if (d.brk !== undefined) state.remoteBrakeActive = !!d.brk;
  state.heading = Number.isFinite(d.hdg) ? d.hdg : state.heading;
  state.shipX = Number.isFinite(d.sx) ? d.sx : state.shipX;
  state.shipY = Number.isFinite(d.sy) ? d.sy : state.shipY;
  state.vx = Number.isFinite(d.vx) ? d.vx : state.vx;
  state.vy = Number.isFinite(d.vy) ? d.vy : state.vy;
  state.velocity = Number.isFinite(d.vel) ? d.vel : state.velocity;
  state.overcharge = !!d.oc;
  if (!(state.stationed && state.stationPropId === 'weapons')) {
    state.turretAngleRad = Number.isFinite(d.ta) ? d.ta : state.turretAngleRad;
  }
  state.weaponHeat = Number.isFinite(d.wh) ? d.wh : state.weaponHeat;
  state.weaponsOverheated = !!d.wo;
  if (d.sba !== undefined) {
    state.shieldBiasTargetActive = !!d.sba;
    if (Number.isFinite(d.sbang)) {
      state.shieldBiasTargetAngle = d.sbang;
      if ((state.shieldBiasStrengthCur || 0) < 0.02) state.shieldBiasAngle = d.sbang;
    }
  }
  if (d.wp !== undefined) {
    state.waypoint = d.wp ? { x: d.wp.x, y: d.wp.y, label: d.wp.label, arrived: !!d.wp.arrived } : null;
  }

  const nextFf = !!d.ff;
  let settingsChanged = false;
  if (gameSettings.friendlyFire !== nextFf) {
    gameSettings.friendlyFire = nextFf;
    settingsChanged = true;
  }
  if (typeof d.sn === 'string' && d.sn.trim()) {
    const cleanSn = d.sn.trim().slice(0, 20);
    if (gameSettings.shipName !== cleanSn) {
      gameSettings.shipName = cleanSn;
      settingsChanged = true;
    }
  }
  if (settingsChanged && typeof callbacks.onSettingsSync === 'function') {
    callbacks.onSettingsSync();
  }

  if (d.sys && state.systems) {
    for (const k of sysKeys) {
      const src = d.sys[k];
      const dst = state.systems[k];
      if (!src || !dst) continue;
      dst.power = src.p;
      dst.maint = src.m;
      dst.fault = src.f || null;
      dst.repair = src.r || 0;
    }
  }

  if (Array.isArray(d.doors)) {
    for (const sd of d.doors) {
      const localDoor = shipDoors.find((ld) => ld.id === sd.id);
      if (!localDoor) continue;
      localDoor.hp = Number.isFinite(sd.hp) ? sd.hp : localDoor.hp;
      localDoor.broken = !!sd.b;
      if (localDoor.broken) localDoor.open = 1;
    }
  }
}

function shortestDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function tickMultiplayer(dt) {
  // Always age active deck pings (works in solo too!)
  if (netState.deckPings.length > 0) {
    for (let i = netState.deckPings.length - 1; i >= 0; i--) {
      netState.deckPings[i].age += dt;
      if (netState.deckPings[i].age >= netState.deckPings[i].maxAge) {
        netState.deckPings.splice(i, 1);
      }
    }
  }

  if (!isMultiplayer()) return;

  // Smoothly interpolate all remote crewmates at full display framerate
  const posAlpha = Math.min(1, dt * 16);
  const rotAlpha = Math.min(1, dt * 18);
  for (const peer of netState.remoteCrew.values()) {
    peer.x += (peer.tx - peer.x) * posAlpha;
    peer.y += (peer.ty - peer.y) * posAlpha;
    peer.facingRad += shortestDiff(peer.facingRad, peer.tfacing) * rotAlpha;
    if (Number.isFinite(peer.tDrawProg)) peer.drawProg = (Number.isFinite(peer.drawProg) ? peer.drawProg : 1) + (peer.tDrawProg - (Number.isFinite(peer.drawProg) ? peer.drawProg : 1)) * Math.min(1, dt * 22);
    if (Number.isFinite(peer.tHandReturnProg)) peer.handReturnProg = (Number.isFinite(peer.handReturnProg) ? peer.handReturnProg : 1) + (peer.tHandReturnProg - (Number.isFinite(peer.handReturnProg) ? peer.handReturnProg : 1)) * Math.min(1, dt * 22);
    if (Number.isFinite(peer.tBlasterAimOff)) peer.blasterAimOff = (Number.isFinite(peer.blasterAimOff) ? peer.blasterAimOff : 0) + (peer.tBlasterAimOff - (Number.isFinite(peer.blasterAimOff) ? peer.blasterAimOff : 0)) * rotAlpha;
    if (peer.blasterRecoil > 0) peer.blasterRecoil = Math.max(0, peer.blasterRecoil - dt * 6);
    if (peer.blasterFlash > 0) peer.blasterFlash = Math.max(0, peer.blasterFlash - dt * 10);
    if (peer.wrenchActive) peer.wrenchSwing += dt * 14;
  }

  if (!isConnected()) return;

  pingSendAccum += dt;
  if (pingSendAccum >= PING_SEND_INTERVAL) {
    pingSendAccum = 0;
    sendRaw({ type: 'ping', t: performance.now() });
  }

  crewSendAccum += dt;
  if (crewSendAccum >= CREW_SEND_INTERVAL) {
    crewSendAccum = 0;
    const payload = buildCrewPayload();
    if (payload) {
      const sig = JSON.stringify(payload);
      if (sig !== lastCrewSig) {
        lastCrewSig = sig;
        sendRaw({
          type: 'crew_update',
          name: netState.callsign,
          race: payload.race,
          data: payload
        });
      }
    }
  }

  if (isHost()) {
    snapSendAccum += dt;
    if (snapSendAccum >= SNAPSHOT_SEND_INTERVAL) {
      snapSendAccum = 0;
      sendShipSnapshotNow();
    }
    astSendAccum += dt;
    if (astSendAccum >= ASTEROID_SEND_INTERVAL) {
      astSendAccum = 0;
      sendAsteroidSyncNow();
    }
  }
}
