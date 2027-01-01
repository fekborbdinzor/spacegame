// Ship layout, power/overcharge, doors, BFS pathfinding, shields, helm, and camera math.
import { CONFIG, BASE_POWER_BUDGET, MAX_SYS_PIPS, sysKeys, DOOR_APRON, SHIP_GRID, ROOM_GRID, DOOR_GRID_DEFS, OAKHAVEN_DOCK_RADIUS_WORLD, OAKHAVEN_WORLD_CENTER, OAKHAVEN_DOCK_PORTS, OAKHAVEN_TILE_SET, OAKHAVEN_TILE_MAP, OAKHAVEN_GRID, OAKHAVEN_NORM_BOUNDS, OAKHAVEN_DOORS, OAKHAVEN_PROPS, CREW_COLLISION_RADIUS_TILES, SHIP_PROPS, ROOM_STAND_NORM, RACES, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP } from './config.js';
import { AudioEngine } from './audio.js';
import { canvas, viewportWrap, ui } from './dom.js';
import { state, asteroids, asteroidField, shipDoors, setShipDoors, lastRoomNorms, lastShipGeom, lastMapMetrics, keysHeld, rcsKeys, walkKeys, weaponKeys, gameSettings } from './state.js';
import { resetTurretMouseAnchor } from './weapons.js';
import { render } from './render.js';
import { updateZoomUI, updateCameraModeUI, addLog, updateShieldLiveUI, syncUI } from './ui.js';
import { makeInitialInventory, getEquippedItem } from './inventory.js';
import { getRemoteCrewList, getStationOccupant, isGuest, sendShipCmd, sendCrewUpdateNow } from './net.js';

function isDockedAtOakhaven() {
  if (!state) return true;
  if (state.dockPhase) return state.dockPhase === 'docked';
  return true;
}

function isShipMotionLocked() {
  if (!state) return false;
  return !!state.dockPhase && state.dockPhase !== 'free';
}

function getActiveDockPort(portId) {
  const id = portId || (state && state.dockPort) || 'north';
  return OAKHAVEN_DOCK_PORTS.find((p) => p.id === id) || OAKHAVEN_DOCK_PORTS[0];
}

function getOakhavenDockStatus() {
  const sx = Number(state && state.shipX) || 0;
  const sy = Number(state && state.shipY) || 0;
  const hdg = Number(state && state.heading) || 0;
  const speed = Math.hypot(Number(state && state.vx) || 0, Number(state && state.vy) || 0);
  const maxD = Number(CONFIG.dockMaxDistWorld) || 1.8;
  const maxS = Number(CONFIG.dockMaxSpeed) || 0.45;
  const maxA = Number(CONFIG.dockMaxAngleDeg) || 25;

  let best = OAKHAVEN_DOCK_PORTS[0];
  let bestDist = Infinity;
  for (let i = 0; i < OAKHAVEN_DOCK_PORTS.length; i++) {
    const p = OAKHAVEN_DOCK_PORTS[i];
    const d = Math.hypot(sx - p.shipX, sy - p.shipY);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  const dist = bestDist;
  const angErrDeg = Math.abs(shortestAngleDiff(hdg, best.heading) * (180 / Math.PI));
  const distOk = dist <= maxD;
  const speedOk = speed <= maxS;
  const angOk = angErrDeg <= maxA;
  const hostile = !!(state && state.oakhavenHostile);
  const ringDestroyed = !!(state && state.oakhavenRingDestroyed);
  return { port: best, dist, speed, angErrDeg, maxD, maxS, maxA, distOk, speedOk, angOk, hostile, ringDestroyed, canDock: !hostile && !ringDestroyed && distOk && speedOk && angOk };
}

function toggleDock(fromRemote = false) {
  if (!state || state.mode !== 'playing') return false;
  if (!fromRemote && isGuest()) {
    sendShipCmd('toggle_dock', {});
    AudioEngine.playClick();
    return true;
  }
  if (state.dockPhase === 'docked') {
    const port = getActiveDockPort();
    state.dockPhase = 'undocking';
    state.throttle = 0;
    state.throttleFloat = 0;
    state.helmSteer = 0;
    state.helmLeverFloat = 0;
    state.turnRateDegPerSec = 0;
    AudioEngine.playTone(220, 0.16, 'triangle', 0.10, 140);
    addLog(`Undocking from ${CONFIG.originStation} (${port.id.toUpperCase()}) — retracting collar…`, 'cozy');
    syncUI();
    return true;
  }
  if (state.dockPhase === 'free') {
    const st = getOakhavenDockStatus();
    if (st.ringDestroyed) {
      AudioEngine.playTone(150, 0.12, 'sawtooth', 0.08, 100);
      addLog(`Cannot dock — ${CONFIG.originStation} outer ring is destroyed!`, 'warn');
      syncUI();
      return false;
    }
    if (st.hostile) {
      AudioEngine.playTone(150, 0.12, 'sawtooth', 0.08, 100);
      addLog(`Docking refused — ${CONFIG.originStation} is HOSTILE!`, 'warn');
      syncUI();
      return false;
    }
    if (!st.canDock) {
      AudioEngine.playTone(170, 0.09, 'triangle', 0.09, 130);
      addLog(`Cannot dock at ${st.port.id.toUpperCase()}: need dist ≤ ${st.maxD.toFixed(1)}, spd ≤ ${st.maxS.toFixed(2)}, hdg ±${st.maxA}°.`, 'warn');
      syncUI();
      return false;
    }
    state.dockPort = st.port.id;
    state.dockPhase = 'docking';
    state.throttle = 0;
    state.throttleFloat = 0;
    state.helmSteer = 0;
    state.helmLeverFloat = 0;
    state.turnRateDegPerSec = 0;
    AudioEngine.updateBooster(0, getEffectiveEnginePower(), 0, true);
    AudioEngine.playTone(300, 0.14, 'sine', 0.09, 440);
    addLog(`Docking autopilot engaged — aligning with ${st.port.id.toUpperCase()} port…`, 'ok');
    syncUI();
    return true;
  }
  return false;
}

function isCrewInOakhaven(nx, ny) {
  const y = ny !== undefined ? ny : (state && state.crew ? state.crew.y : 0);
  return y > SHIP_GRID.originY + 4 * SHIP_GRID.tileH;
}

function makeShipDoors() {
  const maxHp = Number(CONFIG.doorMaxHp) || 100;
  const allDefs = DOOR_GRID_DEFS.concat(OAKHAVEN_DOORS);
  return allDefs.map((d) => ({
    id: d.id,
    a: d.a,
    b: d.b,
    dir: d.dir,
    tx: d.tx,
    ty: d.ty,
    isAirlock: !!d.isAirlock,
    isCollarInner: !!d.isCollarInner,
    faction: d.faction || 'ship',
    standalone: !!d.standalone,
    nx: SHIP_GRID.originX + d.tx * SHIP_GRID.tileW,
    ny: SHIP_GRID.originY + d.ty * SHIP_GRID.tileH,
    open: 0,
    sounded: false,
    hp: maxHp,
    maxHp,
    broken: false
  }));
}


function getPropNormRect(prop) {
  const x0 = SHIP_GRID.originX + (prop.tx - prop.w * 0.5) * SHIP_GRID.tileW;
  const x1 = SHIP_GRID.originX + (prop.tx + prop.w * 0.5) * SHIP_GRID.tileW;
  const y0 = SHIP_GRID.originY + (prop.ty - prop.h * 0.5) * SHIP_GRID.tileH;
  const y1 = SHIP_GRID.originY + (prop.ty + prop.h * 0.5) * SHIP_GRID.tileH;
  return { x0, y0, x1, y1 };
}

function getPropById(id) {
  if (!id) return null;
  for (let i = 0; i < SHIP_PROPS.length; i++) {
    if (SHIP_PROPS[i].id === id) return SHIP_PROPS[i];
  }
  return null;
}

function findPropAtNorm(nx, ny, stationPadTiles) {
  const rx = CREW_COLLISION_RADIUS_TILES * SHIP_GRID.tileW;
  const ry = CREW_COLLISION_RADIUS_TILES * SHIP_GRID.tileH;
  for (let i = 0; i < SHIP_PROPS.length; i++) {
    const p = SHIP_PROPS[i];
    if (!p.solid) continue;
    const r = getPropNormRect(p);
    if (nx > r.x0 - rx && nx < r.x1 + rx && ny > r.y0 - ry && ny < r.y1 + ry) {
      return p;
    }
  }
  if (isDockedAtOakhaven() && Array.isArray(OAKHAVEN_PROPS)) {
    const sPad = stationPadTiles !== undefined ? stationPadTiles : CREW_COLLISION_RADIUS_TILES;
    const srx = sPad * SHIP_GRID.tileW;
    const sry = sPad * SHIP_GRID.tileH;
    for (let i = 0; i < OAKHAVEN_PROPS.length; i++) {
      const p = OAKHAVEN_PROPS[i];
      if (!p.solid) continue;
      const r = getPropNormRect(p);
      if (nx > r.x0 - srx && nx < r.x1 + srx && ny > r.y0 - sry && ny < r.y1 + sry) {
        return p;
      }
    }
  }
  return null;
}

function isBlockedBySolidProp(nx, ny, stationPadTiles) {
  return !!findPropAtNorm(nx, ny, stationPadTiles);
}

function getNearbyInteractable(nx, ny) {
  const crewRoom = findRoomContainingNorm(nx, ny);
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < SHIP_PROPS.length; i++) {
    const p = SHIP_PROPS[i];
    if (p.id === 'medbay') continue; // passive healing/respawn pod — no E interaction needed
    if (p.room && crewRoom && p.room !== crewRoom) continue; // never interact through walls
    const r = getPropNormRect(p);
    const cx = Math.max(r.x0, Math.min(r.x1, nx));
    const cy = Math.max(r.y0, Math.min(r.y1, ny));
    const dxTiles = (nx - cx) / SHIP_GRID.tileW;
    const dyTiles = (ny - cy) / SHIP_GRID.tileH;
    const distTiles = Math.hypot(dxTiles, dyTiles);
    const maxR = typeof p.interactRadius === 'number' ? p.interactRadius : 0.95;
    if (distTiles <= maxR && distTiles < bestDist) {
      bestDist = distTiles;
      best = p;
    }
  }
  return best;
}

function findClosedDoorAtNorm(nx, ny) {
  const docked = isDockedAtOakhaven();
  const halfV = SHIP_GRID.tileH * 0.45; // matches visual 0.86x door frame
  const halfH = SHIP_GRID.tileW * 0.45;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (d.broken || d.open >= 0.35) continue;
    if (d.dir === 'v') {
      if (Math.abs(nx - d.nx) <= 0.0055 && Math.abs(ny - d.ny) <= halfV) return d;
    } else {
      if (Math.abs(ny - d.ny) <= 0.011 && Math.abs(nx - d.nx) <= halfH) return d;
    }
  }
  return null;
}

function getNearbyDamagedDoor(nx, ny, maxTiles = 0.95) {
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (!d.broken && d.hp >= d.maxHp - 0.05) continue;
    const distTiles = Math.hypot((nx - d.nx) / SHIP_GRID.tileW, (ny - d.ny) / SHIP_GRID.tileH);
    if (distTiles <= maxTiles && distTiles < bestDist) {
      bestDist = distTiles;
      best = d;
    }
  }
  return best;
}

function isPointInOakhavenTiles(nx, ny, padTiles = 0.14) {
  const fx = (nx - SHIP_GRID.originX) / SHIP_GRID.tileW;
  const fy = (ny - SHIP_GRID.originY) / SHIP_GRID.tileH;
  const c0 = Math.floor(fx - padTiles);
  const c1 = Math.floor(fx + padTiles);
  const r0 = Math.floor(fy - padTiles);
  const r1 = Math.floor(fy + padTiles);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (OAKHAVEN_TILE_SET.has(`${c},${r}`)) continue;
      if (r === 3 && c === 8) continue; // open seam into ship AIRLOCK (8,3)
      return false;
    }
  }
  return true;
}

function getShipRoomAtExactNorm(nx, ny) {
  const keys = Object.keys(lastRoomNorms);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const r = lastRoomNorms[k];
    if (nx >= r.x0 && nx < r.x1 && ny >= r.y0 && ny < r.y1) return k;
  }
  return null;
}

function getOpenDoorBetweenRooms(rA, rB, nx, ny) {
  const halfV = SHIP_GRID.tileH * 0.43; // matches visual 0.86x door!
  const halfH = SHIP_GRID.tileW * 0.43;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    const matches = (d.a === rA && d.b === rB) || (d.a === rB && d.b === rA);
    if (!matches) continue;
    if (d.isAirlock && !isDockedAtOakhaven()) continue;
    if (!d.broken && d.open < 0.35) continue;
    if (d.dir === 'v' && Math.abs(ny - d.ny) <= halfV) return d;
    if (d.dir === 'h' && Math.abs(nx - d.nx) <= halfH) return d;
  }
  return null;
}

function checkBoltStepObstacle(prevX, prevY, nx, ny) {
  // 1) Check closed doors anywhere along the step
  const doorHit = findClosedDoorAtNorm(nx, ny) || findClosedDoorAtNorm((prevX + nx) * 0.5, (prevY + ny) * 0.5);
  if (doorHit) return { hit: true, door: doorHit, prop: null };
  // 2) Check solid console & station Core Hub props (tight 0.04-tile bolt pad on station props!)
  const propHit = findPropAtNorm(nx, ny, 0.04);
  if (propHit) return { hit: true, door: null, prop: propHit };
  // 3) Check interior ship bulkhead walls (crossing between two different ship rooms without an open door!)
  const rPrev = getShipRoomAtExactNorm(prevX, prevY);
  const rNext = getShipRoomAtExactNorm(nx, ny);
  if (rPrev && rNext && rPrev !== rNext) {
    const midX = (prevX + nx) * 0.5;
    const midY = (prevY + ny) * 0.5;
    if (!getOpenDoorBetweenRooms(rPrev, rNext, midX, midY)) {
      // If it crossed right at a closed door between those rooms, return it so it takes damage!
      for (let i = 0; i < shipDoors.length; i++) {
        const d = shipDoors[i];
        const matches = (d.a === rPrev && d.b === rNext) || (d.a === rNext && d.b === rPrev);
        if (!matches) continue;
        if (d.dir === 'v' && Math.abs(midY - d.ny) <= SHIP_GRID.tileH * 0.49) return { hit: true, door: d, prop: null };
        if (d.dir === 'h' && Math.abs(midX - d.nx) <= SHIP_GRID.tileW * 0.49) return { hit: true, door: d, prop: null };
      }
      return { hit: true, door: null, prop: null };
    }
  }
  // 4) Check ship airlock -> station collar crossing when docked (or blocked when undocked)
  const inPrevOak = isPointInOakhavenTiles(prevX, prevY, 0.0);
  const inNextOak = isPointInOakhavenTiles(nx, ny, 0.0);
  if ((rPrev === 'airlock' && !rNext && inNextOak) || (!rPrev && inPrevOak && rNext === 'airlock')) {
    if (!isDockedAtOakhaven()) return { hit: true, door: null, prop: null };
    const airDoor = getOpenDoorBetweenRooms('airlock', 'st_collar', (prevX + nx) * 0.5, (prevY + ny) * 0.5);
    if (!airDoor) {
      const closedAir = shipDoors.find((d) => d.id === 'airlock_collar');
      return { hit: true, door: (closedAir && !closedAir.broken && closedAir.open < 0.35) ? closedAir : null, prop: null };
    }
  }
  // 5) Check outer hull / station exterior wall bounds
  if (!isBoltPassableNorm(nx, ny)) return { hit: true, door: null, prop: null };
  return { hit: false, door: null, prop: null };
}

function isBoltPassableNorm(nx, ny) {
  if (isBlockedBySolidProp(nx, ny, 0.04)) return false;
  if (findClosedDoorAtNorm(nx, ny)) return false;
  const keys = Object.keys(lastRoomNorms);
  for (let i = 0; i < keys.length; i++) {
    const r = lastRoomNorms[keys[i]];
    if (nx >= r.x0 && nx <= r.x1 && ny >= r.y0 && ny <= r.y1) return true;
  }
  if (isDockedAtOakhaven() && isPointInOakhavenTiles(nx, ny, 0.01)) {
    return true;
  }
  const halfV = SHIP_GRID.tileH * 0.43;
  const halfH = SHIP_GRID.tileW * 0.43;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (d.isAirlock && !isDockedAtOakhaven()) continue;
    if (!d.broken && d.open < 0.35) continue;
    if (d.dir === 'v') {
      if (Math.abs(nx - d.nx) <= 0.015 && Math.abs(ny - d.ny) <= halfV) return true;
    } else {
      if (Math.abs(ny - d.ny) <= 0.028 && Math.abs(nx - d.nx) <= halfH) return true;
    }
  }
  return false;
}

function isWrenchActiveOnDeck() {
  if (!state || state.mode !== 'playing' || state.stationed || state.mapMode || isExteriorView()) return false;
  const eq = getEquippedItem();
  return !!(eq && eq.id === 'wrench');
}

function isBlasterActiveOnDeck() {
  if (!state || !state.crew || (Number(state.crew.respawnTimer) || 0) > 0) return false;
  const inEva = !!state.crew.eva;
  if (state.mode !== 'playing' || state.stationed || state.mapMode || (!inEva && isExteriorView())) return false;
  const eq = getEquippedItem();
  return !!(eq && eq.id === 'blaster');
}

function applySystemBlasterDamage(sysKey, rawDmg) {
  if (!state || !state.systems || !state.systems[sysKey]) return { destroyed: false, hullDmg: 0 };
  const sys = state.systems[sysKey];
  const prev = Math.max(0, Number(sys.maint) || 0);
  const dmg = Math.max(0, Number(rawDmg) || 0);
  sys.maint = Math.max(0, prev - dmg);
  if (prev > 0 && sys.maint <= 0) {
    const hullDmg = Number(CONFIG.systemDestroyHullDmg) || 12;
    state.hull = Math.max(0, (Number(state.hull) || 0) - hullDmg);
    if (!sys.fault) {
      sys.fault = sysKey === 'reactor' ? 'surge' : (sysKey === 'sensors' ? 'glitch' : (sysKey === 'shields' ? 'leak' : 'offline'));
      sys.repair = 0;
    }
    if (sysKey === 'shields') state.shieldHp = 0;
    enforcePowerBudget();
    AudioEngine.playAsteroidCrack();
    addLog(`${sys.name} destroyed — hull breach! (−${hullDmg}% HULL)`, 'bad');
    syncUI();
    return { destroyed: true, hullDmg };
  }
  return { destroyed: false, hullDmg: 0 };
}

function toggleCargoCrate(forceState) {
  if (!state || state.mode !== 'playing') return false;
  const next = typeof forceState === 'boolean' ? forceState : !state.cargoOpen;
  state.cargoOpen = next;
  AudioEngine.playClick();
  syncUI();
  return true;
}

function registerHarmlessShotWarning(normX, normY, shooterName = '') {
  if (!state || state.oakhavenHostile) return false;
  const docked = isDockedAtOakhaven();
  // Triggers when a stray shot lands past the airlock hatch seam deep into the collar/station (never on AIRLOCK door corners!)
  const inStation = docked && normY > SHIP_GRID.originY + 4.18 * SHIP_GRID.tileH;
  if (!inStation) return false;
  if ((Number(state.oakhavenWarnLevel) || 0) < 1) {
    state.oakhavenWarnLevel = 1;
    state.oakhavenWarnTimer = 20.0;
    AudioEngine.playTone(320, 0.08, 'sawtooth', 0.055, 220);
    setTimeout(() => AudioEngine.playTone(270, 0.11, 'sawtooth', 0.055, 190), 95);
    addLog(
      shooterName
        ? `${CONFIG.originStation} Security annoyed by ${shooterName}'s stray shot — one more and they open fire!`
        : `${CONFIG.originStation} Security: "Watch your fire! One more shot and we open fire!"`,
      'warn'
    );
  } else {
    state.oakhavenWarnLevel = 2;
    state.oakhavenWarnTimer = 0;
    state.oakhavenHostile = true;
    AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
    addLog(`${CONFIG.originStation} Security had enough — HOSTILE! Station bulkheads locked!`, 'warn');
  }
  syncUI();
  return true;
}

function isNearOakhavenKiosk(nx, ny) {
  if (!state || !isDockedAtOakhaven()) return false;
  const kx = SHIP_GRID.originX + 8.5 * SHIP_GRID.tileW;
  const ky = SHIP_GRID.originY + 19.5 * SHIP_GRID.tileH;
  return Math.hypot((nx - kx) / SHIP_GRID.tileW, (ny - ky) / SHIP_GRID.tileH) <= 1.65;
}

function toggleKiosk(forceState) {
  if (!state || state.mode !== 'playing') return false;
  if (state.oakhavenHostile && forceState !== false) {
    AudioEngine.playTone(150, 0.10, 'sawtooth', 0.07, 100);
    addLog(`${CONFIG.originStation} kiosk locked — station is HOSTILE!`, 'warn');
    syncUI();
    return false;
  }
  const next = typeof forceState === 'boolean' ? forceState : !state.kioskOpen;
  state.kioskOpen = next;
  AudioEngine.playClick();
  syncUI();
  return true;
}

function getCrewRace(raceId) {
  const id = raceId || (state && state.crew && state.crew.race) || (gameSettings && gameSettings.race) || 'human';
  return RACES[id] || RACES.human;
}

function getCrewMaxHp(raceId) {
  const race = getCrewRace(raceId);
  return Math.max(1, Math.round((Number(CONFIG.crewBaseMaxHp) || 100) * (Number(race.maxHpMult) || 1.0)));
}

function syncCrewRaceHp(raceId) {
  if (!state || !state.crew) return;
  const oldMax = Math.max(1, Number(state.crew.maxHp) || getCrewMaxHp(state.crew.race));
  const frac = Math.max(0, Math.min(1, (Number(state.crew.hp) ?? oldMax) / oldMax));
  const newMax = getCrewMaxHp(raceId);
  state.crew.race = raceId;
  state.crew.maxHp = newMax;
  state.crew.hp = Math.max(1, Math.round(frac * newMax));
}

function applyCrewDamage(rawAmount, kind = 'blaster', sourceName = '') {
  if (!state || !state.crew || state.mode !== 'playing') return 0;
  const c = state.crew;
  if ((Number(c.respawnTimer) || 0) > 0 || (Number(c.respawnGrace) || 0) > 0) return 0;
  const race = getCrewRace(c.race);
  let mult = 1.0;
  if (kind === 'blaster') mult = Number(race.blasterDmgMult) || 1.0;
  else if (kind === 'ion') mult = race.ionVulnerable ? (Number(CONFIG.ionCrewDmgMult) || 1.5) : 0.5;
  else if (kind === 'fire') mult = race.fireVulnerable ? (Number(race.fireDmgMult) || 1.5) : 1.0;
  const dmg = Math.max(0, rawAmount * mult);
  if (dmg <= 0) return 0;
  const maxHp = Math.max(1, Number(c.maxHp) || getCrewMaxHp(c.race));
  c.hp = Math.max(0, (Number(c.hp) ?? maxHp) - dmg);
  c.hurtFlash = Math.min(1, (Number(c.hurtFlash) || 0) + 0.85);
  if (kind === 'acid') {
    if ((Number(c.acidLogCd) || 0) <= 0) {
      c.acidLogCd = 1.6;
      addLog(sourceName ? `Burning from ${sourceName}'s Ooze contact!` : 'Acid contact damage!', 'warn');
    }
  } else {
    AudioEngine.playTone(kind === 'ion' ? 310 : 145, 0.09, 'sawtooth', 0.08, 72);
  }
  if (c.hp <= 0) {
    c.respawnTimer = Number(CONFIG.crewRespawnSec) || 10.0;
    if (!Array.isArray(state.decals)) state.decals = [];
    state.decals.push({ x: c.x, y: c.y, race: c.race || 'human', seed: Math.random() });
    if (state.decals.length > 24) state.decals.shift();
    if (state.stationed) setStationed(false);
    state.blasterFireHeld = false;
    state.wrenchActive = false;
    addLog(sourceName ? `Downed by ${sourceName}! Cloning at Clone Bay…` : 'Downed! Cloning at Clone Bay…', 'warn');
    AudioEngine.playAsteroidCrack();
  }
  syncUI();
  return dmg;
}

function isInsideShipDeckNorm(nx, ny) {
  const padX = 0.012;
  const padY = 0.026;
  const x0 = SHIP_GRID.originX + padX;
  const y0 = SHIP_GRID.originY + padY;
  const y1 = SHIP_GRID.originY + 4 * SHIP_GRID.tileH - padY;
  const x1 = SHIP_GRID.originX + 9 * SHIP_GRID.tileW - padX;
  if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) return true;
  if (isDockedAtOakhaven() && isPointInOakhavenTiles(nx, ny, 0.02)) return true;
  return false;
}

function isAirlockDoorLockedByAtmo(d) {
  if (!d) return false;
  const atmo = Number(state && state.airlockAtmo);
  const effAtmo = Number.isFinite(atmo) ? atmo : 1;
  // Inner ship <-> airlock doors lock whenever airlock isn't fully pressurized!
  if (d.id === 'shields_airlock' || d.id === 'nav_airlock') {
    return effAtmo < 0.98;
  }
  // Outer airlock hatch to open space locks unless depressurized to vacuum (when undocked)!
  if (d.id === 'airlock_collar' && !isDockedAtOakhaven()) {
    return effAtmo > 0.02;
  }
  return false;
}

function isBlockedByLockedStationDoor(nx, ny) {
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    const lockedHostile = d.faction === 'station' && state && state.oakhavenHostile;
    const lockedAtmo = isAirlockDoorLockedByAtmo(d);
    if (!lockedHostile && !lockedAtmo) continue;
    if (d.broken || d.open >= 0.35) continue;
    if (d.dir === 'v') {
      if (Math.abs(nx - d.nx) <= 0.022 && Math.abs(ny - d.ny) <= SHIP_GRID.tileH * 0.52) return true;
    } else {
      if (Math.abs(ny - d.ny) <= 0.048 && Math.abs(nx - d.nx) <= SHIP_GRID.tileW * 0.52) return true;
    }
  }
  return false;
}

function toggleAirlockAtmo(fromRemote = false) {
  if (!state || state.mode !== 'playing') return false;
  if (!fromRemote && isGuest()) {
    sendShipCmd('toggle_airlock', {});
    AudioEngine.playClick();
    return true;
  }
  const curTarget = Number(state.airlockTargetAtmo);
  const next = (Number.isFinite(curTarget) ? curTarget : 1) >= 0.5 ? 0 : 1;
  if (next === 0 && isDockedAtOakhaven()) {
    AudioEngine.playTone(170, 0.08, 'triangle', 0.07, 130);
    addLog(`Airlock sealed to ${CONFIG.originStation} — cannot vent while docked.`, 'cozy');
    syncUI();
    return false;
  }
  state.airlockTargetAtmo = next;
  if (next === 0) {
    AudioEngine.playTone(300, 0.28, 'sawtooth', 0.045, 90);
    addLog('Airlock venting atmosphere — sealing inner bulkheads…', 'warn');
  } else {
    AudioEngine.playTone(110, 0.28, 'triangle', 0.05, 320);
    addLog('Airlock pressurizing — sealing outer hatch…', 'cozy');
  }
  syncUI();
  return true;
}

function isWalkableCrewNorm(nx, ny, ignorePropCollisions = false) {
  if (state && state.crew && state.crew.eva) {
    // Free EVA spacewalk in open space around the ship (clamped generously so you can't lose the ship)
    return Math.abs(nx - 0.5) <= 12 && Math.abs(ny - 0.5) <= 24;
  }
  if (!ignorePropCollisions && isBlockedBySolidProp(nx, ny)) return false;
  if (isBlockedByLockedStationDoor(nx, ny)) return false;
  const padX = 0.020; // keeps crewmate shoulders cleanly inside walls & closed doors
  const padY = 0.044;
  const docked = isDockedAtOakhaven();
  const keys = Object.keys(lastRoomNorms);
  for (let i = 0; i < keys.length; i++) {
    const r = lastRoomNorms[keys[i]];
    if (nx >= r.x0 + padX && nx <= r.x1 - padX && ny >= r.y0 + padY && ny <= r.y1 - padY) {
      return true;
    }
  }
  if (docked && isPointInOakhavenTiles(nx, ny, 0.26)) {
    return true;
  }
  // Allow stepping straight out the undocked AIRLOCK hatch into EVA space (only when depressurized!)
  if (!docked && (Number(state && state.airlockAtmo) ?? 1) <= 0.02) {
    const airX0 = SHIP_GRID.originX + 8 * SHIP_GRID.tileW + 0.012;
    const airX1 = SHIP_GRID.originX + 9 * SHIP_GRID.tileW - 0.012;
    const airBotY = SHIP_GRID.originY + 4 * SHIP_GRID.tileH;
    if (nx >= airX0 && nx <= airX1 && ny >= airBotY - padY - 0.01 && ny <= airBotY + SHIP_GRID.tileH * 0.65) {
      return true;
    }
  }
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (d.isAirlock && !docked && (Number(state && state.airlockAtmo) ?? 1) > 0.02) continue;
    if (isAirlockDoorLockedByAtmo(d) && !d.broken) continue;
    const rA = lastRoomNorms[d.a] || OAKHAVEN_NORM_BOUNDS[d.a];
    const rB = lastRoomNorms[d.b] || OAKHAVEN_NORM_BOUNDS[d.b];
    if (!rA || !rB) continue;
    if (d.dir === 'v') {
      const left = rA.x0 < rB.x0 ? rA : rB;
      const right = rA.x0 < rB.x0 ? rB : rA;
      // Clamp doorway pass-through inside the shared wall's [y0+padY, y1-padY] so you can never sink past a room wall!
      const minY = Math.max(d.ny - 0.048, Math.max(left.y0, right.y0) + padY);
      const maxY = Math.min(d.ny + 0.048, Math.min(left.y1, right.y1) - padY);
      if (nx >= left.x1 - padX - 0.001 && nx <= right.x0 + padX + 0.001 && ny >= minY && ny <= maxY) {
        return true;
      }
    } else {
      const top = rA.y0 < rB.y0 ? rA : rB;
      const bot = rA.y0 < rB.y0 ? rB : rA;
      const minX = Math.max(d.nx - 0.024, Math.max(top.x0, bot.x0) + padX);
      const maxX = Math.min(d.nx + 0.024, Math.min(top.x1, bot.x1) - padX);
      if (ny >= top.y1 - padY - 0.001 && ny <= bot.y0 + padY + 0.001 && nx >= minX && nx <= maxX) {
        return true;
      }
    }
  }
  return false;
}

function findRoomContainingNorm(nx, ny) {
  const keys = Object.keys(lastRoomNorms);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const r = lastRoomNorms[k];
    if (nx >= r.x0 && nx <= r.x1 && ny >= r.y0 && ny <= r.y1) return k;
  }
  const c = Math.floor((nx - SHIP_GRID.originX) / SHIP_GRID.tileW);
  const r = Math.floor((ny - SHIP_GRID.originY) / SHIP_GRID.tileH);
  const stTile = OAKHAVEN_TILE_MAP.get(`${c},${r}`);
  if (stTile) return stTile.zone;
  return findNearestRoomNorm(nx, ny);
}

function getDoorBetween(rA, rB) {
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if ((d.a === rA && d.b === rB) || (d.a === rB && d.b === rA)) return d;
  }
  return null;
}

function findNearestRoomNorm(x, y) {
  let best = 'nav';
  let bestD = Infinity;
  for (const rk of Object.keys(ROOM_STAND_NORM)) {
    const p = ROOM_STAND_NORM[rk];
    const dd = Math.hypot(x - p.x, y - p.y);
    if (dd < bestD) { bestD = dd; best = rk; }
  }
  return best;
}

function bfsRoomPath(startRoom, destRoom) {
  if (startRoom === destRoom) return [destRoom];
  const adj = {};
  for (const rk of Object.keys(ROOM_STAND_NORM)) adj[rk] = [];
  for (const d of shipDoors) {
    adj[d.a].push(d.b);
    adj[d.b].push(d.a);
  }
  const queue = [[startRoom]];
  const visited = new Set([startRoom]);
  while (queue.length > 0) {
    const path = queue.shift();
    const cur = path[path.length - 1];
    for (const nxt of adj[cur]) {
      if (nxt === destRoom) return path.concat(nxt);
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(path.concat(nxt));
      }
    }
  }
  return [startRoom, destRoom];
}

function pushDoorAprons(waypoints, door, fromRoom, toRoom) {
  // Orthogonal centerline pass-through: approach apron -> exact door center -> exit apron
  const forward = (fromRoom === door.a && toRoom === door.b);
  const sign = forward ? 1 : -1;
  if (door.dir === 'v') {
    waypoints.push({ x: door.nx - sign * DOOR_APRON, y: door.ny, doorId: door.id, roomId: fromRoom, apron: true });
    waypoints.push({ x: door.nx, y: door.ny, doorId: door.id, roomId: toRoom, isDoorCenter: true });
    waypoints.push({ x: door.nx + sign * DOOR_APRON, y: door.ny, doorId: door.id, roomId: toRoom, apron: true });
  } else {
    waypoints.push({ x: door.nx, y: door.ny - sign * DOOR_APRON, doorId: door.id, roomId: fromRoom, apron: true });
    waypoints.push({ x: door.nx, y: door.ny, doorId: door.id, roomId: toRoom, isDoorCenter: true });
    waypoints.push({ x: door.nx, y: door.ny + sign * DOOR_APRON, doorId: door.id, roomId: toRoom, apron: true });
  }
}

function buildCrewDoorwayPath(fromX, fromY, destRoom) {
  const startRoom = findNearestRoomNorm(fromX, fromY);
  const waypoints = [];

  // Mid-walk redirect safety: if currently right on top of a doorway seam, step straight out perpendicularly
  let exitRoom = startRoom;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    const offPerp = d.dir === 'v' ? Math.abs(fromX - d.nx) : Math.abs(fromY - d.ny);
    const offAlong = d.dir === 'v' ? Math.abs(fromY - d.ny) : Math.abs(fromX - d.nx);
    if (offPerp < 0.032 && offAlong < 0.045) {
      // Choose the side of the door that matches startRoom so we exit perpendicularly into that room
      const toA = (startRoom === d.a);
      const sign = toA ? -1 : 1;
      exitRoom = toA ? d.a : d.b;
      waypoints.push({ x: d.nx, y: d.ny, doorId: d.id, roomId: exitRoom, isDoorCenter: true });
      if (d.dir === 'v') {
        waypoints.push({ x: d.nx + sign * DOOR_APRON, y: d.ny, doorId: d.id, roomId: exitRoom, apron: true });
      } else {
        waypoints.push({ x: d.nx, y: d.ny + sign * DOOR_APRON, doorId: d.id, roomId: exitRoom, apron: true });
      }
      break;
    }
  }

  const rooms = bfsRoomPath(exitRoom, destRoom);
  for (let i = 0; i < rooms.length - 1; i++) {
    const rA = rooms[i];
    const rB = rooms[i + 1];
    const door = getDoorBetween(rA, rB);
    if (door) {
      pushDoorAprons(waypoints, door, rA, rB);
    }
    const st = ROOM_STAND_NORM[rB];
    if (st) {
      waypoints.push({ x: st.x, y: st.y, doorId: null, roomId: rB });
    }
  }
  if (waypoints.length === 0 && ROOM_STAND_NORM[destRoom]) {
    const st = ROOM_STAND_NORM[destRoom];
    waypoints.push({ x: st.x, y: st.y, doorId: null, roomId: destRoom });
  }
  return waypoints;
}


function clientToWorldCoords(clientX, clientY) {
  const pt = screenToWorld(clientX, clientY);
  const shipCx = lastShipGeom.sx + lastShipGeom.shipW * 0.5;
  const shipCy = lastShipGeom.sy + lastShipGeom.shipH * 0.52;
  const shipWRef = Math.max(1, lastShipGeom.shipW || 780);
  const lx = pt.x - shipCx;
  const ly = pt.y - shipCy;
  const h = Number(state && state.heading) || 0;
  const ch = Math.cos(h);
  const sh = Math.sin(h);
  return {
    wx: state.shipX + (lx * ch - ly * sh) / shipWRef,
    wy: state.shipY + (lx * sh + ly * ch) / shipWRef
  };
}

function worldCoordsToClient(wx, wy) {
  const rect = canvas.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  const shipCx = lastShipGeom.sx + lastShipGeom.shipW * 0.5;
  const shipCy = lastShipGeom.sy + lastShipGeom.shipH * 0.52;
  const shipWRef = Math.max(1, lastShipGeom.shipW || 780);
  const px = shipCx + (wx - state.shipX) * shipWRef;
  const py = shipCy + (wy - state.shipY) * shipWRef;
  const camRot = getCameraRotation();
  const c = Math.cos(camRot);
  const s = Math.sin(camRot);
  const rx = px - W / 2;
  const ry = py - H / 2;
  const vx = rx * c - ry * s;
  const vy = rx * s + ry * c;
  return {
    x: rect.left + (W / 2 + state.panX) + vx * state.zoom,
    y: rect.top + (H / 2 + state.panY) + vy * state.zoom
  };
}


function updateShipDoors(dt) {
  if (!state || !state.crew) return;
  const docked = isDockedAtOakhaven();
  const cx = state.crew.x;
  const cy = state.crew.y;
  const path = state.crewPath || [];
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (d.broken) {
      d.open = 1; // damaged out of HP -> jammed wide open until repaired with Deck Wrench
      continue;
    }
    let botNear = false;
    // Only STATION-faction doors open automatically for Security Bots; SHIP doors stay locked against them!
    if (d.faction === 'station' && Array.isArray(state.stationBots)) {
      for (let bi = 0; bi < state.stationBots.length; bi++) {
        const bt = state.stationBots[bi];
        if (bt && !bt.dead && Math.hypot(bt.x - d.nx, bt.y - d.ny) < 0.135) {
          botNear = true;
          break;
        }
      }
    }
    if (d.faction === 'station' && state.oakhavenHostile) {
      // Hostile station locks intact bulkheads against PLAYERS, while its own Security Bots pass freely!
      if (botNear) {
        d.open = Math.min(1, d.open + 8.0 * dt);
      } else {
        d.open = Math.max(0, d.open - 5.5 * dt);
        d.sounded = false;
      }
      continue;
    }
    if (isAirlockDoorLockedByAtmo(d)) {
      d.open = Math.max(0, d.open - 6.0 * dt);
      d.sounded = false;
      continue;
    }
    const dist = Math.hypot(cx - d.nx, cy - d.ny);
    let onUpcomingPath = false;
    const lookLimit = Math.min(path.length, 3);
    for (let k = 0; k < lookLimit; k++) {
      if (path[k].doorId === d.id && dist < 0.22) {
        onUpcomingPath = true;
        break;
      }
    }
    let remoteNear = false;
    const remotes = getRemoteCrewList();
    for (let r = 0; r < remotes.length; r++) {
      const p = remotes[r];
      if (p && Math.hypot(p.x - d.nx, p.y - d.ny) < 0.125) {
        remoteNear = true;
        break;
      }
    }
    const shouldOpen = dist < 0.125 || onUpcomingPath || remoteNear || botNear;
    if (shouldOpen) {
      if (d.open < 0.05 && !d.sounded) {
        d.sounded = true;
        if (typeof AudioEngine !== 'undefined' && AudioEngine.playTone) {
          AudioEngine.playTone(190, 0.06, 'sine', 0.025, 290);
        }
      }
      d.open = Math.min(1, d.open + 7.5 * dt);
    } else {
      d.open = Math.max(0, d.open - 4.0 * dt);
      if (d.open < 0.08) d.sounded = false;
    }
  }
}


// Fast 4-way tile-grid BFS across BOTH Oakhaven Station and SS Marigold so hostile bots smoothly rally & board!
const _shipDoorPairs = DOOR_GRID_DEFS.concat(OAKHAVEN_DOORS);
const _shipRoomAtTile = (c, r) => {
  for (const rk of Object.keys(ROOM_GRID)) {
    const g = ROOM_GRID[rk];
    if (c >= g.c && c < g.c + g.w && r >= g.r && r < g.r + g.h) return rk;
  }
  return null;
};
function _canBotStepTiles(c1, r1, c2, r2, docked) {
  const s1 = _shipRoomAtTile(c1, r1);
  const s2 = _shipRoomAtTile(c2, r2);
  const o1 = OAKHAVEN_TILE_SET.has(`${c1},${r1}`);
  const o2 = OAKHAVEN_TILE_SET.has(`${c2},${r2}`);
  if (s2 && s1 === s2) return true;
  if (o2 && o1 && docked) return true;
  // Door crossing between two ship rooms or ship airlock <-> station collar
  if (s1 && s2 && s1 !== s2) {
    return _shipDoorPairs.some((d) => {
      if (!((d.a === s1 && d.b === s2) || (d.a === s2 && d.b === s1))) return false;
      if (d.dir === 'v') return Math.max(c1, c2) === d.tx && Math.floor(d.ty) === r1;
      return Math.max(r1, r2) === d.ty && Math.floor(d.tx) === c1;
    });
  }
  if (docked && ((s1 === 'airlock' && c2 === 8 && r2 === 4) || (c1 === 8 && r1 === 4 && s2 === 'airlock'))) return true;
  return false;
}
function findBotNextWaypoint(fromX, fromY, toX, toY) {
  const docked = isDockedAtOakhaven();
  const sc = Math.floor((fromX - SHIP_GRID.originX) / SHIP_GRID.tileW);
  const sr = Math.floor((fromY - SHIP_GRID.originY) / SHIP_GRID.tileH);
  const tc = Math.floor((toX - SHIP_GRID.originX) / SHIP_GRID.tileW);
  const tr = Math.floor((toY - SHIP_GRID.originY) / SHIP_GRID.tileH);
  if (sc === tc && sr === tr) return { x: toX, y: toY };
  const startKey = `${sc},${sr}`;
  const goalKey = `${tc},${tr}`;
  const queue = [[sc, sr]];
  const parent = new Map([[startKey, null]]);
  let found = false;
  let guard = 0;
  while (queue.length > 0 && guard++ < 420) {
    const [cc, cr] = queue.shift();
    if (cc === tc && cr === tr) { found = true; break; }
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = cc + dc;
      const nr = cr + dr;
      const nk = `${nc},${nr}`;
      if (parent.has(nk)) continue;
      if (!_canBotStepTiles(cc, cr, nc, nr, docked)) continue;
      parent.set(nk, [cc, cr]);
      queue.push([nc, nr]);
    }
  }
  if (!found) return null;
  let cur = [tc, tr];
  let prev = parent.get(goalKey);
  while (prev && !(prev[0] === sc && prev[1] === sr)) {
    cur = prev;
    prev = parent.get(`${cur[0]},${cur[1]}`);
  }
  return {
    x: SHIP_GRID.originX + (cur[0] + 0.5) * SHIP_GRID.tileW,
    y: SHIP_GRID.originY + (cur[1] + 0.5) * SHIP_GRID.tileH
  };
}

function makeInitialStationBots() {
  const bHp = Number(CONFIG.oakhavenBotMaxHp) || 85;
  const mk = (id, tx, ty) => ({
    id,
    x: SHIP_GRID.originX + tx * SHIP_GRID.tileW,
    y: SHIP_GRID.originY + ty * SHIP_GRID.tileH,
    facingRad: -Math.PI * 0.5,
    hp: bHp,
    maxHp: bHp,
    fireCd: 0.8 + Math.random() * 0.6,
    hurtFlash: 0,
    drawProg: 0,
    handReturnProg: 1,
    dead: false
  });
  return [
    mk('bot_n',  7.4,  7.1),
    mk('bot_s',  9.6, 31.9),
    mk('bot_w', -4.0, 18.4),
    mk('bot_e', 21.0, 20.6)
  ];
}

function makeInitialState(keepStats = false) {
  return {
    mode: 'title', // title | playing | paused | jump | victory | gameover
    sector: 1,
    jumpsCompleted: keepStats && state ? state.jumpsCompleted : 0,
    repairsDone: keepStats && state ? state.repairsDone : 0,
    hull: CONFIG.startingHull,
    shieldHp: CONFIG.shieldMaxByPips[2],
    shieldBiasTargetActive: false,
    shieldBiasTargetAngle: 0, // target radians commanded by player
    shieldBiasActive: false,  // true while live bias strength > 0
    shieldBiasAngle: 0,       // live slewing angle radians: 0=Fore(+X), -PI/2=Port(-Y), PI=Aft(-X), PI/2=Starboard(+Y)
    shieldBiasStrengthCur: 0, // live 0..CONFIG.shieldBiasStrength
    loggedHullMilestones: { 75: false, 50: false, 25: false },
    components: CONFIG.startingComponents,
    lastNoCompLog: -10,
    lastThrottleLog: -10,
    lastProxPing: -10,
    temp: 22,
    throttle: CONFIG.startingThrottle,
    throttleFloat: CONFIG.startingThrottle,
    throttleDetentPause: 0,
    brakingHeld: false,
    remoteBrakeHeld: false,
    remoteBrakeActive: false,
    remoteRcsFwd: 0,
    remoteRcsSide: 0,
    helmSteer: 0,
    helmLeverFloat: 0,
    helmDetentPause: 0,
    turnRateDegPerSec: 0,
    heading: 0,        // radians: 0 = facing +X (toward Kestrel Station, HDG 000°)
    shipX: 0,          // world position in shipW units (Oakhaven = 0,0)
    shipY: 0,
    vx: 0,             // 2D Newtonian velocity components (in velocity multiplier units)
    vy: 0,
    velocity: 0,       // scalar speed magnitude = hypot(vx, vy)
    jump: 0,           // derived 0..100% distance progress toward Kestrel Station
    enteredDenseBelt: false,
    beltAlertArmed: true,
    elapsed: 0,
    selectedSys: 'reactor',
    crisisCooldown: CONFIG.firstCrisisDelay,
    burstQueue: [],
    faultCheckTimer: CONFIG.faultCheckCooldown,
    sensorGhostTimer: CONFIG.sensorGhostIntervalMin,
    cruiseLogTimer: CONFIG.flavorLogFirstDelay,
    jumpFlash: 0,
    jumpTimer: 0,
    shake: 0,
    alarmBlink: 0,
    alarmLevel: 0,   // Smooth 0..1 crisis border intensity; decays cleanly to 0
    damageFlash: 0,  // Short impact pulse; decays quickly to 0
    zoom: CONFIG.onDeckZoom,
    targetZoom: CONFIG.onDeckZoom,
    zoomTransitioning: false,
    stationed: false,
    nearbyPropId: 'nav',
    stationPropId: null,
    logExpanded: false,
    logUnread: 0,
    mapMode: false,
    waypoint: null, // { x, y, label, arrived } or null on fresh game
    visitedKestrelLogged: false,
    cameraMode: 'side',
    cameraRot: 0,
    cameraTransitioning: false,
    panX: 0,
    panY: 0,
    deckFollowX: 0,
    deckFollowY: 0,
    dockPhase: 'docked',     // 'docked' | 'undocking' | 'free' | 'docking'
    dockPort: 'north',       // 'north' | 'east' | 'south' | 'west'
    dockUndockGrace: 0,      // Grace timer (s) after docking finishes before WASD auto-undocks
    collarExtend: 1.0,       // 0 = retracted into station, 1 = extended & sealed to ship AIRLOCK
    oakhavenShieldHp: Number(CONFIG.oakhavenShieldMax) || 28,
    oakhavenShieldMax: Number(CONFIG.oakhavenShieldMax) || 28,
    oakhavenShieldDownTimer: 0,
    oakhavenShieldFlash: 0,
    oakhavenShieldHitAngle: 0,
    oakhavenHostile: false,
    oakhavenWarnLevel: 0,    // 0 = calm, 1 = annoyed / final warning, 2 = hostile
    oakhavenWarnTimer: 0,    // seconds before warning decays back to 0 if crew stops shooting
    oakhavenTurretHp: Number(CONFIG.oakhavenTurretMaxHp) || 72,
    oakhavenTurretMaxHp: Number(CONFIG.oakhavenTurretMaxHp) || 72,
    turretCtrlHp: Number(CONFIG.turretCtrlMaxHp) || 12,
    turretCtrlMaxHp: Number(CONFIG.turretCtrlMaxHp) || 12,
    oakhavenRingHp: Number(CONFIG.oakhavenOuterRingMaxHp) || 600,
    oakhavenRingMaxHp: Number(CONFIG.oakhavenOuterRingMaxHp) || 600,
    oakhavenRingDestroyed: false,
    oakhavenRingDamageFlash: 0,
    oakhavenTurretAngle: 0,
    oakhavenTurretFireCd: 1.2,
    oakhavenTurretRecoil: 0,
    oakhavenTurretFlash: 0,
    stationBolts: [],        // world-space hostile Oakhaven defense bolts
    scrap: 0,                // shared salvage Scrap collected from asteroids
    scrapDrops: [],          // world-space floating Scrap chunks [{ wx, wy, vx, vy, amt, life }]
    stationBots: makeInitialStationBots(), // 4 Android security bots (1 per Oakhaven dock bay!)
    decals: [],              // persistent floor carnage marks from fallen crewmates
    cloneBayHp: 100,
    cloneBayMaxHp: 100,
    cloneBayDisabled: false,
    gameOverReason: 'hull',  // 'hull' | 'crew'
    kioskOpen: false,
    airlockAtmo: 1.0,        // 1.0 = pressurized (ATMO), 0.0 = vacuum (VAC)
    airlockTargetAtmo: 1,    // 1 = pressurize, 0 = vent/depressurize
    cargoCrate: { injector: 3, parts: 0 }, // shared ship storage crate
    cargoOpen: false,
    explosionTimer: 0,
    explosionDuration: 2.45,
    coreFlash: 0,
    shipShattered: false,
    blastStep: 0,
    overcharge: false,
    incomingAsteroid: null, // { timer, targetSys }
    turretAngleRad: 0,       // Dorsal turret angle relative to ship nose (0 = forward/bow, full 360°)
    turretBarrelIndex: 0,    // Strictly alternates 0 (port) <-> 1 (starboard) per shot
    turretRecoil: 0,         // 0..1 legacy peak visual recoil (kept in sync with L/R)
    turretRecoilL: 0,        // 0..1 port barrel recoil
    turretRecoilR: 0,        // 0..1 starboard barrel recoil
    turretFlash: 0,          // 0..1 legacy peak muzzle flash
    turretFlashL: 0,         // 0..1 port barrel flash
    turretFlashR: 0,         // 0..1 starboard barrel flash
    weaponHeat: 0,           // 0..100 heat gauge
    weaponsOverheated: false,
    weaponFireCooldown: 0,
    weaponFireHeld: false,   // Space or Fire button hold
    weaponPulses: [],        // World-space active energy pulses
    softLockedAsteroid: null, // V86 sticky soft-lock target while stationed at Weapons
    manualLockAsteroid: null, // Right-click hard-locked target (Sensors >= 2 pips)
    turretCamX: 0,            // Cursor-biased camera balance offset while in Weapons turret
    turretCamY: 0,
    blasterBolts: [],        // Ship-local Pulse Blaster bolts fired On Deck
    blasterFireHeld: false,
    blasterCooldown: 0,
    blasterRecoil: 0,
    blasterFlash: 0,
    wrenchActive: false,
    wrenchSwing: 0,
    wrenchTickCd: 0,
    systems: {
      reactor: { name: 'Reactor', power: 0, max: 0, fault: null, repair: 0, maint: CONFIG.startingMaintenance, maintaining: false },
      shields: { name: 'Shields', power: 2, max: MAX_SYS_PIPS, fault: null, repair: 0, maint: CONFIG.startingMaintenance, maintaining: false },
      engines: { name: 'Engines', power: 2, max: MAX_SYS_PIPS, fault: null, repair: 0, maint: CONFIG.startingMaintenance, maintaining: false },
      sensors: { name: 'Sensors', power: 1, max: CONFIG.sensorsMaxPips, fault: null, repair: 0, maint: CONFIG.startingMaintenance, maintaining: false },
      weapons: { name: 'Weapons', power: 1, max: CONFIG.weaponMaxPips, fault: null, repair: 0, maint: CONFIG.startingMaintenance, maintaining: false }
    },
    crewPath: [],
    crew: {
      x: SHIP_GRID.originX + 7.45 * SHIP_GRID.tileW,
      y: SHIP_GRID.originY + 1.00 * SHIP_GRID.tileH, // spawn right in front of the Helm console facing bow
      tx: SHIP_GRID.originX + 7.45 * SHIP_GRID.tileW,
      ty: SHIP_GRID.originY + 1.00 * SHIP_GRID.tileH,
      targetRoom: 'nav',
      state: 'idle', // idle | walk | repair | sip
      actionTimer: 0,
      bob: 0,
      walkCycle: 0,
      facingRad: 0, // 0 = facing right/bow (+X) in ship-local top-down space
      aimClientX: null,
      aimClientY: null,
      race: (gameSettings && RACES[gameSettings.race]) ? gameSettings.race : 'human',
      hp: getCrewMaxHp((gameSettings && RACES[gameSettings.race]) ? gameSettings.race : 'human'),
      maxHp: getCrewMaxHp((gameSettings && RACES[gameSettings.race]) ? gameSettings.race : 'human'),
      respawnTimer: 0,
      respawnGrace: 0,
      hurtFlash: 0,
      meleeCooldown: 0,
      acidLogCd: 0,
      eva: false
    },
    asteroidSeed: Math.floor(Math.random() * 2147483647),
    inventory: makeInitialInventory(),
    logs: []
  };
}


function getPowerBudget() {
  const base = (state && state.overcharge)
    ? Math.round(BASE_POWER_BUDGET * (CONFIG.overchargePowerMult || 1.5))
    : BASE_POWER_BUDGET;
  return state.systems.reactor.fault === 'surge' ? Math.max(0, base - 2) : base;
}

function getUsedPower() {
  return (state.systems.shields.power || 0)
    + (state.systems.engines.power || 0)
    + (state.systems.sensors.power || 0)
    + (state.systems.weapons ? (state.systems.weapons.power || 0) : 0);
}

function toggleOvercharge(forceState, fromRemote = false) {
  if (!state || state.mode !== 'playing') return;
  const next = typeof forceState === 'boolean' ? forceState : !state.overcharge;
  if (next === state.overcharge) return;
  if (!fromRemote && isGuest()) {
    sendShipCmd('toggle_overcharge', { next });
    AudioEngine.playClick();
    return;
  }
  state.overcharge = next;
  if (next) {
    addLog(`Reactor Overcharge ON — ${getPowerBudget()} pips (+50%), 3× decay rate.`, 'warn');
    AudioEngine.playTone(320, 0.14, 'triangle', 0.12, 480);
  } else {
    const before = getUsedPower();
    enforcePowerBudget();
    const shed = before - getUsedPower();
    addLog(
      shed > 0
        ? `Reactor Overcharge OFF — ${shed} excess pip${shed === 1 ? '' : 's'} shed.`
        : 'Reactor Overcharge OFF — power output nominal.',
      'cozy'
    );
    AudioEngine.playTone(260, 0.11, 'sine', 0.1, 180);
  }
  syncUI();
}

function sensorsOnline() {
  return state.systems.sensors.power >= 1 && state.systems.sensors.fault === null;
}

function getEffectiveShieldPower() {
  return state.systems.shields.fault !== null ? 0 : state.systems.shields.power;
}

function getEffectiveEnginePower() {
  return state.systems.engines.fault === 'stall' ? 0 : state.systems.engines.power;
}

function getEffectiveSpeedMult() {
  return Math.max(0, Number(state.velocity) || 0);
}

function getEngineThrottleDecayMult() {
  const idleMult = typeof CONFIG.engineIdleThrottleDecayMult === 'number' ? CONFIG.engineIdleThrottleDecayMult : 0.10;
  const effEng = getEffectiveEnginePower();
  const thr = Math.max(-100, Math.min(100, Number(state && state.throttle) || 0));
  let thrustFrac = 0;
  if (effEng > 0) {
    if (thr > 0) thrustFrac = thr / 100;
    else if (thr < 0 && (Number(state && state.velocity) || 0) > 0.001) thrustFrac = Math.abs(thr) / 100;
  }
  return idleMult + (1 - idleMult) * thrustFrac;
}

function isCrewInNav() {
  return !!(state && state.mode === 'playing' && state.stationed && state.crew && state.crew.state !== 'walk' && state.stationPropId === 'nav');
}

function clearHeldNavKeys() {
  if (state) state.weaponFireHeld = false;
  if (typeof weaponKeys !== 'undefined' && weaponKeys) { weaponKeys.a = false; weaponKeys.d = false; weaponKeys.space = false; }
  if (typeof keysHeld !== 'undefined' && keysHeld) {
    keysHeld.w = false;
    keysHeld.a = false;
    keysHeld.s = false;
    keysHeld.d = false;
    keysHeld.b = false;
  }
  if (typeof rcsKeys !== 'undefined' && rcsKeys) {
    rcsKeys.w = false; rcsKeys.a = false; rcsKeys.s = false; rcsKeys.d = false;
  }
  if (state) {
    state.brakingHeld = false;
    state.helmDetentPause = 0;
    state.throttleDetentPause = 0;
  }
  const navBrakeEl = document.getElementById('navBrakeBtn');
  if (navBrakeEl) navBrakeEl.classList.remove('active');
}

function setStationed(nextStationed) {
  if (!state) return;
  if (nextStationed) {
    if (state.mode !== 'playing' || state.crew.state === 'walk') return;
    if (isNearOakhavenKiosk(state.crew.x, state.crew.y)) {
      toggleKiosk();
      return;
    }
    const prop = getPropById(state.nearbyPropId) || getNearbyInteractable(state.crew.x, state.crew.y);
    if (!prop) return; // strictly require standing near an interactable console/object
    if (prop.id === 'airlock_ctrl' || prop.id === 'airlock_ctrl_ext') {
      toggleAirlockAtmo();
      return;
    }
    if (prop.id === 'cargo_crate') {
      toggleCargoCrate();
      return;
    }
    if (prop.id === 'medbay') {
      AudioEngine.playChime([440, 554.37], 0.08, 0.05);
      addLog('Clone Bay active — stand nearby to heal & respawn here.', 'ok');
      syncUI();
      return;
    }
    const occ = getStationOccupant(prop.id);
    if (occ) {
      addLog(`${prop.label} is in use by ${occ.name}.`, 'warn');
      AudioEngine.playTone(170, 0.08, 'triangle', 0.09, 130);
      syncUI();
      return;
    }
    if (typeof walkKeys !== 'undefined') {
      walkKeys.w = false; walkKeys.a = false; walkKeys.s = false; walkKeys.d = false;
    }
    clearHeldNavKeys();
    state.blasterFireHeld = false;
    state.wrenchActive = false;
    state.nearbyPropId = prop.id;
    state.stationPropId = prop.id;
    state.crew.targetRoom = prop.room;
    state.stationed = true;
    if (prop.station === 'nav') {
      state.cameraMode = 'forward';
      state.cameraTransitioning = true;
      state.targetZoom = CONFIG.helmZoom;
      state.zoomTransitioning = true;
      state.panX = 0;
      state.panY = 0;
    } else if (prop.station === 'weapons') {
      state.cameraMode = 'forward';
      state.cameraTransitioning = true;
      state.targetZoom = CONFIG.weaponsZoom;
      state.zoomTransitioning = true;
      state.panX = 0;
      state.panY = 0;
      if (typeof resetTurretMouseAnchor === 'function') resetTurretMouseAnchor();
    } else {
      state.softLockedAsteroid = null;
      state.cameraMode = 'side';
      state.cameraTransitioning = true;
    }
    AudioEngine.playClick();
  } else {
    clearHeldNavKeys();
    state.stationed = false;
    state.stationPropId = null;
    if (state.cameraMode !== 'side' || Math.abs((Number(state.targetZoom) || CONFIG.onDeckZoom) - CONFIG.onDeckZoom) > 0.005) {
      state.cameraMode = 'side';
      state.cameraTransitioning = true;
      state.targetZoom = CONFIG.onDeckZoom;
      state.zoomTransitioning = true;
      state.panX = 0;
      state.panY = 0;
    }
    AudioEngine.playClick();
  }
  sendCrewUpdateNow();
  syncUI();
}


function isBrakeActive() {
  return !!(state && ((isCrewInNav() && (state.brakingHeld || keysHeld.b)) || state.remoteBrakeHeld || state.remoteBrakeActive));
}

function getMotionState() {
  const effEng = getEffectiveEnginePower();
  const thr = Number(state.throttle) || 0;
  const v = Number(state.velocity) || 0;
  if (isBrakeActive() && effEng > 0 && v > 0.001) return 'BRAKING';
  if (thr > 0 && effEng > 0 && v < CONFIG.maxForwardSpeed - 0.001) return 'ACCEL';
  if (thr < 0 && effEng > 0 && v > 0.001) return 'BRAKING';
  if (v <= 0.001) return 'STOPPED';
  return 'COASTING';
}

function normalizeAngleRad(a) {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r <= -Math.PI) r += Math.PI * 2;
  return r;
}

function radToHeadingDeg(a) {
  const d = ((a * 180 / Math.PI) % 360 + 360) % 360;
  return Math.round(d) % 360;
}

function formatHeadingDeg(a) {
  return String(radToHeadingDeg(a)).padStart(3, '0') + '°';
}


function getDistAndBearingToWaypoint() {
  if (!state || !state.waypoint) return null;
  const dx = state.waypoint.x - (Number(state.shipX) || 0);
  const dy = state.waypoint.y - (Number(state.shipY) || 0);
  return {
    x: state.waypoint.x,
    y: state.waypoint.y,
    label: state.waypoint.label || 'Waypoint',
    arrived: !!state.waypoint.arrived,
    dist: Math.hypot(dx, dy),
    bearingRad: Math.atan2(dy, dx)
  };
}

function setWaypointFromMapClick(clientX, clientY) {
  if (!state || !state.mapMode || !lastMapMetrics) return;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const m = lastMapMetrics;
  const snap = CONFIG.mapStationSnapPx || 20;
  if (Math.hypot(x - m.x1, y - m.cy) <= snap) {
    state.waypoint = { x: CONFIG.stationTravelSpanRatio, y: 0, label: CONFIG.destStation, arrived: false };
  } else if (Math.hypot(x - m.x0, y - m.cy) <= snap) {
    state.waypoint = { x: 0, y: 0, label: CONFIG.originStation, arrived: false };
  } else {
    const wx = (x - m.x0) / m.mapPxPerWorld;
    const wy = (y - m.cy) / m.mapPxPerWorld;
    state.waypoint = { x: wx, y: wy, label: `WP (${Math.round(wx)}, ${Math.round(wy)})`, arrived: false };
  }
  AudioEngine.playClick();
  if (state.waypoint) {
    sendShipCmd('set_waypoint', { x: state.waypoint.x, y: state.waypoint.y, label: state.waypoint.label });
  }
  syncUI();
  render();
}

function clearWaypoint() {
  if (!state || !state.waypoint) return;
  state.waypoint = null;
  sendShipCmd('clear_waypoint', {});
  AudioEngine.playClick();
  syncUI();
  render();
}

function getDistAndBearingToDest() {
  const span = CONFIG.stationTravelSpanRatio;
  const dx = span - (Number(state && state.shipX) || 0);
  const dy = -(Number(state && state.shipY) || 0);
  return {
    dist: Math.hypot(dx, dy),
    bearingRad: Math.atan2(dy, dx)
  };
}

function setHelmSteer(val, playSnap = true, fromRemote = false) {
  if (isShipMotionLocked()) {
    state.helmSteer = 0;
    state.helmLeverFloat = 0;
    state.turnRateDegPerSec = 0;
    return;
  }
  const raw = Math.max(-100, Math.min(100, Math.round(Number(val) || 0)));
  const detent = Math.max(0, Number(CONFIG.helmDetentPct) || 8);
  const maxTurn = Number(CONFIG.maxTurnDegPerSec) || 38;
  const wasNonZero = (Number(state.helmSteer) || 0) !== 0;

  if (Math.abs(raw) <= detent) {
    state.helmSteer = 0;
    state.helmLeverFloat = 0;
    state.turnRateDegPerSec = 0;
    if (playSnap && wasNonZero) {
      AudioEngine.playTone(620, 0.032, 'triangle', 0.05);
    }
  } else {
    const sign = raw < 0 ? -1 : 1;
    const frac = (Math.abs(raw) - detent) / Math.max(1, 100 - detent);
    state.helmSteer = raw;
    state.helmLeverFloat = raw;
    state.turnRateDegPerSec = sign * frac * maxTurn;
  }
  if (!fromRemote && isGuest()) sendShipCmd('set_helm_steer', { val: state.helmSteer, snap: !!playSnap });
  syncUI();
}

function setThrottle(val, playSnap = true, fromRemote = false) {
  if (isShipMotionLocked()) {
    state.throttle = 0;
    state.throttleFloat = 0;
    AudioEngine.updateBooster(0, getEffectiveEnginePower(), 0, state.mode === 'playing');
    return;
  }
  const raw = Math.max(-100, Math.min(100, Math.round(Number(val) || 0)));
  const detent = Math.max(0, Number(CONFIG.throttleDetentPct) || 8);
  const wasNonZero = (Number(state.throttle) || 0) !== 0;

  if (Math.abs(raw) <= detent) {
    state.throttle = 0;
    state.throttleFloat = 0;
    if (playSnap && wasNonZero) {
      AudioEngine.playTone(620, 0.032, 'triangle', 0.05);
    }
    AudioEngine.updateBooster(0, getEffectiveEnginePower(), Number(state.velocity) || 0, state.mode === 'playing');
    if (!fromRemote && isGuest()) sendShipCmd('set_throttle', { val: 0, snap: !!playSnap });
    syncUI();
    return;
  }

  state.throttleFloat = raw;
  if (state.throttle === raw) return;
  state.throttle = raw;
  AudioEngine.updateBooster(raw, getEffectiveEnginePower(), Number(state.velocity) || 0, state.mode === 'playing');
  if (!fromRemote && isGuest()) sendShipCmd('set_throttle', { val: raw, snap: !!playSnap });
  syncUI();
}

function getAsteroidRateMultiplier() {
  const eff = getEffectiveEnginePower();
  const tbl = CONFIG.asteroidRateByEnginePips;
  return Array.isArray(tbl) && typeof tbl[Math.min(eff, tbl.length - 1)] === 'number'
    ? tbl[Math.min(eff, tbl.length - 1)]
    : 1.0;
}

function enforcePowerBudget() {
  const budget = getPowerBudget();
  let used = getUsedPower();
  const order = ['weapons', 'sensors', 'engines', 'shields'];
  while (used > budget) {
    let reduced = false;
    for (const k of order) {
      if (state.systems[k].power > 0 && !(k === 'reactor' && state.systems[k].power <= 0)) {
        state.systems[k].power--;
        used--;
        reduced = true;
        break;
      }
    }
    if (!reduced) break;
  }
}

function activeFaultCount() {
  return sysKeys.filter(k => state.systems[k].fault !== null).length;
}

function hasVisibleIncomingAsteroid() {
  return asteroids.some(a => a.visible) || (sensorsOnline() && state.systems.sensors.power >= 2 && asteroidField.some(r => r.threat));
}

function getMaxShieldHp() {
  const p = getEffectiveShieldPower();
  const tbl = CONFIG.shieldMaxByPips;
  return Array.isArray(tbl) && typeof tbl[Math.min(p, tbl.length - 1)] === 'number'
    ? tbl[Math.min(p, tbl.length - 1)] : 0;
}

function getShieldRegenRate() {
  const p = getEffectiveShieldPower();
  const tbl = CONFIG.shieldRegenByPips;
  return Array.isArray(tbl) && typeof tbl[Math.min(p, tbl.length - 1)] === 'number'
    ? tbl[Math.min(p, tbl.length - 1)] : 0;
}

function getShieldDecayInfo() {
  const effShPips = getEffectiveShieldPower();
  if (effShPips <= 0) {
    return { mult: CONFIG.idleDecayMultiplier, isRegen: false, sharePct: 0 };
  }
  const maxShHp = getMaxShieldHp();
  const curShHp = Math.max(0, Number(state && state.shieldHp) || 0);
  const share = typeof CONFIG.shieldRegenDecayShare === 'number' ? CONFIG.shieldRegenDecayShare : 0.50;
  const linearLevel = effShPips / 2; // 1->0.5x, 2->1.0x, 3->1.5x linear scaling
  const isRegen = curShHp < maxShHp - 0.01;
  const activeFactor = (1 - share) + (isRegen ? share : 0);
  return {
    mult: linearLevel * activeFactor,
    isRegen,
    sharePct: Math.round(activeFactor * 100)
  };
}

function getRawAsteroidDamage(size) {
  return CONFIG.asteroidBaseDamage[size] || CONFIG.asteroidBaseDamage[2] || 14;
}

function getImpactAngle(dx, dy, rx = 1, ry = 1) {
  return Math.atan2(dy / Math.max(1e-3, ry), dx / Math.max(1e-3, rx));
}

function getShieldDrainMultAtAngle(impactAngle) {
  if (!state) return 1.0;
  const s = Math.max(0, Number(state.shieldBiasStrengthCur) || 0);
  if (s <= 0.001) return 1.0;
  return 1.0 - s * Math.cos(impactAngle - state.shieldBiasAngle);
}

function shortestAngleDiff(fromRad, toRad) {
  const diff = toRad - fromRad;
  return Math.atan2(Math.sin(diff), Math.cos(diff));
}

function formatBiasDeg(rad) {
  let deg = Math.round(((rad * 180) / Math.PI) % 360);
  if (deg < 0) deg += 360;
  return String(deg).padStart(3, '0') + '°';
}

function getActiveBiasPreset() {
  if (!state || !state.shieldBiasTargetActive) return 'neutral';
  const norm = ((state.shieldBiasTargetAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const eps = 0.06;
  if (norm < eps || norm > Math.PI * 2 - eps) return 'fore';
  if (Math.abs(norm - Math.PI * 0.5) < eps) return 'starboard';
  if (Math.abs(norm - Math.PI) < eps) return 'aft';
  if (Math.abs(norm - Math.PI * 1.5) < eps) return 'port';
  return null;
}

function setShieldBiasPreset(preset) {
  if (preset === 'neutral') {
    state.shieldBiasTargetActive = false;
  } else if (preset === 'fore') {
    state.shieldBiasTargetActive = true;
    state.shieldBiasTargetAngle = 0;
  } else if (preset === 'port') {
    state.shieldBiasTargetActive = true;
    state.shieldBiasTargetAngle = -Math.PI * 0.5;
  } else if (preset === 'aft') {
    state.shieldBiasTargetActive = true;
    state.shieldBiasTargetAngle = Math.PI;
  } else if (preset === 'starboard') {
    state.shieldBiasTargetActive = true;
    state.shieldBiasTargetAngle = Math.PI * 0.5;
  } else {
    return;
  }
  if (state.shieldBiasTargetActive && (state.shieldBiasStrengthCur || 0) < 0.02) {
    state.shieldBiasAngle = state.shieldBiasTargetAngle;
  }
  AudioEngine.playTone(preset === 'neutral' ? 420 : 510, 0.055, 'triangle', 0.07);
  sendShipCmd('set_shield_bias', { preset, active: !!state.shieldBiasTargetActive, angle: Number(state.shieldBiasTargetAngle) || 0 });
  updateShieldLiveUI();
}


function getAsteroidDamage(size) {
  const raw = getRawAsteroidDamage(size);
  const shHp = Math.max(0, Number(state && state.shieldHp) || 0);
  return Math.max(0, raw - shHp);
}


function clearAlertState() {
  if (!state) return;
  state.alarmLevel = 0;
  state.alarmBlink = 0;
  state.damageFlash = 0;
  state.shake = 0;
  if (ui.compChip) ui.compChip.classList.remove('flash');
}


function isHelmStationed() {
  return !!(state && state.stationed && state.crew && state.crew.state !== 'walk' && state.stationPropId === 'nav');
}

function isWeaponsStationed() {
  return !!(state && state.stationed && state.crew && state.crew.state !== 'walk' && state.stationPropId === 'weapons');
}

function isExteriorZoomStation() {
  return isHelmStationed() || isWeaponsStationed();
}

function getExteriorBlend(z = state ? state.zoom : 1) {
  if (isExteriorZoomStation()) return 1;
  const t = CONFIG.exteriorViewThreshold;
  const high = t + 0.06;
  const low = t - 0.02;
  if (z >= high) return 0;
  if (z <= low) return 1;
  return (high - z) / (high - low);
}

function isExteriorView() {
  return !!(state && (state.mapMode || isExteriorZoomStation() || state.zoom <= CONFIG.exteriorViewThreshold + 0.001));
}

function getZoomStepFor(z, dir) {
  if (dir < 0) {
    if (z <= 0.36) return 0.05;
    return ZOOM_STEP;
  } else {
    if (z < 0.34) return 0.05;
    return ZOOM_STEP;
  }
}

function setMapMode(active) {
  if (!state) return;
  state.mapMode = !!active;
  updateZoomUI();
}

function toggleMapMode() {
  if (!state) return;
  setMapMode(!state.mapMode);
}

function stepZoomOut() {
  if (!state || state.mapMode) return;
  if (state.zoom <= ZOOM_MIN + 0.001) return;
  const step = getZoomStepFor(state.zoom, -1);
  setZoom(state.zoom - step);
}

function stepZoomIn() {
  if (!state || state.mapMode) return;
  if (state.zoom >= ZOOM_MAX - 0.001) return;
  const step = getZoomStepFor(state.zoom, 1);
  setZoom(state.zoom + step);
}

function clampPan() {
  const W = viewportWrap.clientWidth || 800;
  const H = viewportWrap.clientHeight || 400;
  const maxPanX = Math.max(0, (W * (state.zoom - 1)) * 0.5 + (state.zoom > 1 ? 60 : 0));
  const maxPanY = Math.max(0, (H * (state.zoom - 1)) * 0.5 + (state.zoom > 1 ? 40 : 0));
  if (state.zoom <= 1 || !isExteriorZoomStation()) {
    state.panX = 0;
    state.panY = 0;
  } else {
    state.panX = Math.max(-maxPanX, Math.min(maxPanX, state.panX));
    state.panY = Math.max(-maxPanY, Math.min(maxPanY, state.panY));
  }
}

function setZoom(nextZoom) {
  if (!state || state.mapMode) return;
  state.zoomTransitioning = false;
  state.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(nextZoom * 100) / 100));
  state.targetZoom = state.zoom;
  clampPan();
  updateZoomUI();
}

function resetZoom() {
  if (!state) return;
  state.mapMode = false;
  const defZ = (state.stationed && state.crew && state.crew.targetRoom === 'nav') ? CONFIG.helmZoom : (state.stationed && state.crew && state.crew.targetRoom === 'weapons') ? CONFIG.weaponsZoom : CONFIG.onDeckZoom;
  state.zoomTransitioning = false;
  state.zoom = defZ;
  state.targetZoom = defZ;
  state.panX = 0;
  state.panY = 0;
  updateZoomUI();
}


function getCameraTargetRotation() {
  const h = Number(state && state.heading) || 0;
  if (!state) return 0;
  if (state.cameraMode === 'forward') return -Math.PI / 2 - h;
  if (state.cameraMode === 'side') return -h;
  return 0;
}

function getCameraRotation() {
  return Number(state && state.cameraRot) || 0;
}


function setCameraMode(mode) {
  if (!state) return;
  if (mode !== 'free' && mode !== 'forward' && mode !== 'side') return;
  if (state.cameraMode === mode) {
    updateCameraModeUI();
    return;
  }
  state.cameraMode = mode;
  if (state.mode === 'playing') {
    state.cameraTransitioning = true;
  } else {
    state.cameraRot = getCameraTargetRotation();
    state.cameraTransitioning = false;
  }
  updateCameraModeUI();
  render();
}

function screenToWorld(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const W = rect.width;
  const H = rect.height;
  const vx = (x - (W / 2 + state.panX + (Number(state.deckFollowX) || 0) * state.zoom + (Number(state.turretCamX) || 0))) / state.zoom;
  const vy = (y - (H / 2 + state.panY + (Number(state.deckFollowY) || 0) * state.zoom + (Number(state.turretCamY) || 0))) / state.zoom;
  // Inverse-rotate by camera rotation around viewport center
  const camRot = getCameraRotation();
  const cr = Math.cos(-camRot);
  const sr = Math.sin(-camRot);
  const wx = W / 2 + vx * cr - vy * sr;
  const wy = H / 2 + vx * sr + vy * cr;
  // Transform into ship-local unrotated frame so room clicks work accurately at any heading
  const shipCx = lastShipGeom.sx + lastShipGeom.shipW * 0.5;
  const shipCy = lastShipGeom.sy + lastShipGeom.shipH * 0.52;
  const dx = wx - shipCx;
  const dy = wy - shipCy;
  const h = Number(state && state.heading) || 0;
  const c = Math.cos(-h);
  const s = Math.sin(-h);
  return {
    x: shipCx + dx * c - dy * s,
    y: shipCy + dx * s + dy * c
  };
}


function clearHelmKeysOnly() {
  const hadBrake = !!(keysHeld.b || (state && state.brakingHeld));
  const hadRcs = !!(rcsKeys.w || rcsKeys.a || rcsKeys.s || rcsKeys.d);
  keysHeld.w = false;
  keysHeld.a = false;
  keysHeld.s = false;
  keysHeld.d = false;
  keysHeld.b = false;
  rcsKeys.w = false;
  rcsKeys.a = false;
  rcsKeys.s = false;
  rcsKeys.d = false;
  if (state) {
    state.brakingHeld = false;
    state.helmDetentPause = 0;
    state.throttleDetentPause = 0;
  }
  if (isGuest()) {
    if (hadBrake) sendShipCmd('set_brake', { active: false });
    if (hadRcs) sendShipCmd('set_rcs', { fwd: 0, side: 0 });
  }
  const bb = document.getElementById('navBrakeBtn');
  if (bb) bb.classList.remove('active');
}
function clearHeldKeys() {
  clearHelmKeysOnly();
  walkKeys.w = false;
  walkKeys.a = false;
  walkKeys.s = false;
  walkKeys.d = false;
  if (state) {
    state.brakingHeld = false;
    state.helmDetentPause = 0;
    state.throttleDetentPause = 0;
  }
  const bb = document.getElementById('navBrakeBtn');
  if (bb) bb.classList.remove('active');
}

setShipDoors(makeShipDoors());

export {
  isDockedAtOakhaven,
  isShipMotionLocked,
  getActiveDockPort,
  getOakhavenDockStatus,
  toggleDock,
  toggleAirlockAtmo,
  toggleCargoCrate,
  isNearOakhavenKiosk,
  toggleKiosk,
  registerHarmlessShotWarning,
  findBotNextWaypoint,
  applySystemBlasterDamage,
  isAirlockDoorLockedByAtmo,
  isCrewInOakhaven,
  makeShipDoors,
  getPropNormRect,
  getPropById,
  findPropAtNorm,
  isBlockedBySolidProp,
  getNearbyInteractable,
  isBoltPassableNorm,
  checkBoltStepObstacle,
  findClosedDoorAtNorm,
  getNearbyDamagedDoor,
  isWrenchActiveOnDeck,
  isBlasterActiveOnDeck,
  getCrewRace,
  getCrewMaxHp,
  syncCrewRaceHp,
  applyCrewDamage,
  isInsideShipDeckNorm,
  isWalkableCrewNorm,
  findRoomContainingNorm,
  getDoorBetween,
  findNearestRoomNorm,
  bfsRoomPath,
  pushDoorAprons,
  buildCrewDoorwayPath,
  clientToWorldCoords,
  worldCoordsToClient,
  updateShipDoors,
  makeInitialState,
  getPowerBudget,
  getUsedPower,
  toggleOvercharge,
  sensorsOnline,
  getEffectiveShieldPower,
  getEffectiveEnginePower,
  getEffectiveSpeedMult,
  getEngineThrottleDecayMult,
  isCrewInNav,
  clearHeldNavKeys,
  setStationed,
  isBrakeActive,
  getMotionState,
  normalizeAngleRad,
  radToHeadingDeg,
  formatHeadingDeg,
  getDistAndBearingToWaypoint,
  setWaypointFromMapClick,
  clearWaypoint,
  getDistAndBearingToDest,
  setHelmSteer,
  setThrottle,
  getAsteroidRateMultiplier,
  enforcePowerBudget,
  activeFaultCount,
  hasVisibleIncomingAsteroid,
  getMaxShieldHp,
  getShieldRegenRate,
  getShieldDecayInfo,
  getRawAsteroidDamage,
  getImpactAngle,
  getShieldDrainMultAtAngle,
  shortestAngleDiff,
  formatBiasDeg,
  getActiveBiasPreset,
  setShieldBiasPreset,
  getAsteroidDamage,
  clearAlertState,
  isHelmStationed,
  isWeaponsStationed,
  isExteriorZoomStation,
  getExteriorBlend,
  isExteriorView,
  getZoomStepFor,
  setMapMode,
  toggleMapMode,
  stepZoomOut,
  stepZoomIn,
  clampPan,
  setZoom,
  resetZoom,
  getCameraTargetRotation,
  getCameraRotation,
  setCameraMode,
  screenToWorld,
  clearHelmKeysOnly,
  clearHeldKeys
};
