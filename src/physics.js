// Asteroids, swept collisions, particles, hazards, voyage progression, and main simulation tick.
import { CONFIG, CRUISE_LINES, RELIEF_LINES, SHIP_GRID, OAKHAVEN_WORLD_CENTER, OAKHAVEN_RING_OUTER_TILES, OAKHAVEN_RING_INNER_TILES, sysKeys, MAX_PARTICLES, ZOOM_MIN, ZOOM_MAX } from './config.js';
import { AudioEngine } from './audio.js';
import { viewportWrap } from './dom.js';
import { state, stars, setStars, particles, asteroids, setAsteroids, asteroidField, setAsteroidField, shockwaves, fireballs, debris, roomRects, shipDoors, shipWalkAspect, wasManualWalking, setWasManualWalking, lastShipGeom, keysHeld, rcsKeys, walkKeys, gameSettings } from './state.js';
import { isWalkableCrewNorm, isBlockedBySolidProp, isDockedAtOakhaven, isShipMotionLocked, isNearOakhavenKiosk, registerHarmlessShotWarning, findBotNextWaypoint, getActiveDockPort, isCrewInOakhaven, applySystemBlasterDamage, applyCrewDamage, getCrewRace, getCrewMaxHp, isBoltPassableNorm, checkBoltStepObstacle, findClosedDoorAtNorm, getNearbyDamagedDoor, isWrenchActiveOnDeck, isBlasterActiveOnDeck, findRoomContainingNorm, findPropAtNorm, getPropById, getPropNormRect, getNearbyInteractable, updateShipDoors, sensorsOnline, getEffectiveShieldPower, getEffectiveEnginePower, getEffectiveSpeedMult, getEngineThrottleDecayMult, isCrewInNav, isBrakeActive, normalizeAngleRad, getDistAndBearingToDest, setHelmSteer, setThrottle, enforcePowerBudget, activeFaultCount, hasVisibleIncomingAsteroid, getMaxShieldHp, getShieldRegenRate, getShieldDecayInfo, getRawAsteroidDamage, getImpactAngle, getShieldDrainMultAtAngle, shortestAngleDiff, formatBiasDeg, clearAlertState, clampPan, getCameraTargetRotation, screenToWorld, clearHelmKeysOnly } from './ship.js';
import { updateWeaponsAndPulses } from './weapons.js';
import { addLog, showModal, flashNoComponents, showGameOverModal, updateShieldLiveUI, updateHelmWheelLiveUI, syncUI } from './ui.js';
import { broadcastBlasterBolt, getRemoteCrewList, getStationOccupant, isGuest, sendShipCmd, sendCrewDamage } from './net.js';
import { getEquippedItem } from './inventory.js';

function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function spawnParticles(x, y, count = 6, color = '#ffd08a') {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  // Skip expensive bursts very far off-screen
  const W = (viewportWrap && viewportWrap.clientWidth) || 1280;
  const H = (viewportWrap && viewportWrap.clientHeight) || 800;
  if (x < -W * 2.5 || x > W * 3.5 || y < -H * 2.5 || y > H * 3.5) return;
  const n = Math.max(0, Math.min(24, Math.floor(count) || 0));
  if (particles.length + n > MAX_PARTICLES) {
    const drop = Math.min(particles.length, (particles.length + n) - MAX_PARTICLES);
    if (drop > 0) particles.splice(0, drop);
  }
  spawnContactBurst(x, y, n, color);
}

// Single source of truth for dorsal turret mount & twin-barrel geometry (V86)

function initStars() {
  setStars([]);
  for (let i = 0; i < 120; i++) {
    stars.push({
      x: Math.random(),
      y: Math.random(),
      size: Math.random() < 0.16 ? 2.1 : Math.random() < 0.5 ? 1.4 : 0.9,
      speed: 0.015 + Math.random() * 0.08,
      alpha: 0.25 + Math.random() * 0.65,
      hue: Math.random() < 0.2 ? '#f6d19a' : Math.random() < 0.35 ? '#b9dcfa' : '#f2eee6'
    });
  }
}


function computeAsteroidWorldPath(a, geom) {
  const { sx, sy, shipW, shipH } = geom;
  const cx = sx + shipW * 0.51;
  const cy = sy + shipH * 0.52;
  const shieldRx = shipW * 0.56;
  const shieldRy = shipH * 0.63;
  const shEffective = getEffectiveShieldPower();
  const willDeflect = shEffective > 0 && state.shieldHp >= getRawAsteroidDamage(a.size);

  // Direction from ship center outward toward incoming rock
  const dx = Math.cos(a.angle);
  const dy = Math.sin(a.angle);

  // Exact contact point on outer shield ellipse OR actual hull perimeter
  let tx, ty;
  if (willDeflect) {
    tx = cx + dx * shieldRx;
    ty = cy + dy * shieldRy;
  } else {
    const hullRx = shipW * 0.48;
    const hullRy = shipH * 0.37;
    tx = cx + dx * hullRx;
    ty = cy + dy * hullRy;
  }

  // Start far enough outside the ship/shield dome in ship world space
  const startRx = shieldRx + Math.max(150, shipW * 0.34);
  const startRy = shieldRy + Math.max(115, shipH * 0.42);
  const startX = cx + dx * startRx;
  const startY = cy + dy * startRy;

  const progress = 1 - Math.max(0, Math.min(1, a.time / a.maxTime));
  const ax = startX + (tx - startX) * progress;
  const ay = startY + (ty - startY) * progress;
  return { ax, ay, tx, ty, willDeflect };
}

function spawnContactBurst(x, y, count, color) {
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 35 + Math.random() * 130;
    spawnParticle(x, y, Math.cos(ang) * spd, Math.sin(ang) * spd, 0.35 + Math.random() * 0.45, 2 + Math.random() * 3, color);
  }
}


/* ---------- SPAWNING PARTICLES ---------- */
function spawnParticle(x, y, vx, vy, life, size, color, gravity = 0) {
  particles.push({ x, y, vx, vy, life, maxLife: life, size, color, gravity });
}

function spawnRoomBurst(key, count, color) {
  const r = roomRects[key];
  if (!r) return;
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 30 + Math.random() * 110;
    spawnParticle(
      r.x + r.w * (0.25 + Math.random() * 0.5),
      r.y + r.h * (0.25 + Math.random() * 0.5),
      Math.cos(ang) * spd,
      Math.sin(ang) * spd,
      0.35 + Math.random() * 0.45,
      2 + Math.random() * 3,
      color
    );
  }
}


/* ---------- HAZARD & MAINTENANCE FAULT GENERATORS ---------- */
function getAsteroidLabel(size) {
  return size === 1 ? 'Tiny' : size === 2 ? 'Medium' : size === 3 ? 'Large' : 'Massive';
}

function pickAsteroidSize(weights, rng = Math.random) {
  const r = rng();
  const arr = Array.isArray(weights) ? weights : [0.46, 0.32, 0.17, 0.05];
  let acc = 0;
  for (let i = 0; i < arr.length; i++) {
    acc += arr[i];
    if (r < acc) return i + 1;
  }
  return arr.length;
}

function createAsteroidRock(wx, wy, size, driftVx, driftVy, spinScale = 1.2, grace = 0, rng = Math.random) {
  const radius = size === 1 ? 9 : size === 2 ? 15 : size === 3 ? 22 : 32;
  const shape = [];
  const verts = size === 4 ? 9 : 7;
  for (let i = 0; i < verts; i++) {
    shape.push((size === 4 ? 0.78 : 0.76) + rng() * (size === 4 ? 0.30 : 0.34));
  }
  return {
    wx,
    wy,
    driftVx,
    driftVy,
    size,
    r: radius,
    rot: rng() * Math.PI * 2,
    vrot: (rng() - 0.5) * spinScale * (size === 4 ? 0.55 : 1.0),
    shape,
    shade: 0.85 + rng() * 0.28,
    prox: false,
    proxSeen: false,
    threat: false,
    threatEta: 0,
    threatX: 0,
    threatY: 0,
    warned: false,
    grace
  };
}

function computeImpactKinematics(dx, dy, rvxWorld, rvyWorld, rx, ry) {
  // Outward ellipse surface normal at contact point (dx, dy)
  const nxRaw = dx / Math.max(1e-3, rx * rx);
  const nyRaw = dy / Math.max(1e-3, ry * ry);
  const nLen = Math.hypot(nxRaw, nyRaw) || 1;
  const nx = nxRaw / nLen;
  const ny = nyRaw / nLen;

  const relSpd = Math.hypot(rvxWorld, rvyWorld);
  const nomSpd = Math.max(0.05, CONFIG.nominalImpactSpeed || 2.63);
  const relSpeedMult = Math.max(
    CONFIG.minRelativeSpeedDmgMult || 0.35,
    Math.min(CONFIG.maxRelativeSpeedDmgMult || 1.80, relSpd / nomSpd)
  );

  // Approaching alignment against outward normal: 0 = pure glancing swipe, 1 = dead-center head-on
  let headOn = 0.5;
  if (relSpd > 0.01) {
    const rux = rvxWorld / relSpd;
    const ruy = rvyWorld / relSpd;
    headOn = Math.max(0, Math.min(1, -(rux * nx + ruy * ny)));
  }
  const gMin = typeof CONFIG.glancingDmgMultMin === 'number' ? CONFIG.glancingDmgMultMin : 0.35;
  const angleMult = gMin + (1 - gMin) * headOn;
  const isHeadOn = headOn >= (CONFIG.headOnSplitThreshold || 0.55);

  return { nx, ny, relSpd, relSpeedMult, headOn, angleMult, isHeadOn };
}

function spawnAsteroidFragments(parentRock, childSizes, nx, ny) {
  const cap = CONFIG.maxDynamicAsteroids || 620;
  const tx = -ny;
  const ty = nx;
  const n = childSizes.length;
  const grace = CONFIG.fragmentGraceSec || 0.55;
  for (let k = 0; k < n; k++) {
    if (asteroidField.length >= cap) break;
    const cSize = childSizes[k];
    const spread = n === 1 ? 0 : ((k / (n - 1)) - 0.5) * 2.0; // -1..+1
    const kick = 0.14 + Math.random() * 0.12;
    const latKick = spread * (0.16 + Math.random() * 0.10);
    const vx = parentRock.driftVx * 0.45 + nx * kick + tx * latKick;
    const vy = parentRock.driftVy * 0.45 + ny * kick + ty * latKick;
    const offWx = nx * 0.08 + tx * spread * 0.07;
    const offWy = ny * 0.08 + ty * spread * 0.07;
    asteroidField.push(createAsteroidRock(
      parentRock.wx + offWx,
      parentRock.wy + offWy,
      cSize,
      vx,
      vy,
      2.8 + Math.random() * 1.6,
      grace
    ));
  }
}

function handlePostCollisionRock(rock, idx, kin, shipVxWorldPerSec, shipVyWorldPerSec, headingRad) {
  const sz = rock.size;
  // Rotate ship-local collision normal back to world space
  const cH = Math.cos(headingRad);
  const sH = Math.sin(headingRad);
  const wnx = kin.nx * cH - kin.ny * sH;
  const wny = kin.nx * sH + kin.ny * cH;

  // S1 (Tiny): always zapped/vaporized on contact
  if (sz === 1) {
    asteroidField.splice(idx, 1);
    return;
  }

  // S2 (Medium): bounce on glancing blow; split into 1-2 S1 fragments on head-on
  if (sz === 2) {
    if (!kin.isHeadOn) {
      const rvx = rock.driftVx - shipVxWorldPerSec;
      const rvy = rock.driftVy - shipVyWorldPerSec;
      const vDotN = rvx * wnx + rvy * wny;
      const restitution = 0.78;
      let newRvx = rvx - (1 + restitution) * vDotN * wnx;
      let newRvy = rvy - (1 + restitution) * vDotN * wny;
      if (newRvx * wnx + newRvy * wny < 0.12) {
        newRvx += wnx * 0.18;
        newRvy += wny * 0.18;
      }
      rock.driftVx = newRvx + shipVxWorldPerSec * 0.65;
      rock.driftVy = newRvy + shipVyWorldPerSec * 0.65 + (Math.random() - 0.5) * 0.08;
      rock.wx += wnx * 0.10;
      rock.wy += wny * 0.10;
      rock.vrot = (rock.vrot >= 0 ? -1 : 1) * (2.2 + Math.random() * 1.8);
      rock.grace = CONFIG.bounceCooldownSec || 0.45;
      rock.warned = false;
      rock.proxSeen = false;
      return;
    }
    const count = (kin.relSpeedMult >= 0.95 || Math.random() < 0.55) ? 2 : 1;
    const children = count === 2 ? [1, 1] : [1];
    asteroidField.splice(idx, 1);
    spawnAsteroidFragments(rock, children, wnx, wny);
    return;
  }

  // S3 (Large): head-on -> 3x S1 OR S2+S1; glancing -> S2+S1
  if (sz === 3) {
    const children = kin.isHeadOn
      ? (Math.random() < 0.5 ? [1, 1, 1] : [2, 1])
      : [2, 1];
    asteroidField.splice(idx, 1);
    spawnAsteroidFragments(rock, children, wnx, wny);
    return;
  }

  // S4 (Massive): head-on -> 3x S2 OR S3+S1; glancing -> S2 + 2x S1
  const children = kin.isHeadOn
    ? (Math.random() < 0.5 ? [2, 2, 2] : [3, 1])
    : [2, 1, 1];
  asteroidField.splice(idx, 1);
  spawnAsteroidFragments(rock, children, wnx, wny);
}

function getKestrelBeltRadii(theta) {
  const innerBase = CONFIG.kestrelBeltInnerRadiusWorld || 6.5;
  const outerBase = CONFIG.kestrelBeltOuterRadiusWorld || 35.0;
  const jitter = CONFIG.kestrelBeltJitterWorld || 2.8;
  const wobble = Math.sin(theta * 3 + 0.7) * 0.55 + Math.cos(theta * 5 - 1.1) * 0.45;
  const inner = Math.max((CONFIG.stationDockRadiusWorld || 1.85) + 2.5, innerBase + wobble * jitter * 0.55);
  const outer = Math.max(inner + 8.0, outerBase + wobble * jitter);
  return { inner, outer };
}

function getKestrelBeltProximity(x, y) {
  const destX = CONFIG.stationTravelSpanRatio;
  const dx = x - destX;
  const dy = y;
  const dist = Math.hypot(dx, dy);
  const theta = Math.atan2(dy, dx);
  const { inner, outer } = getKestrelBeltRadii(theta);
  return {
    dist,
    theta,
    inner,
    outer,
    inRing: dist >= inner && dist <= outer,
    distOutsideOuter: dist - outer
  };
}

function generateAsteroidField(seed) {
  const effSeed = Number.isFinite(seed) ? (seed >>> 0) : ((state && Number.isFinite(state.asteroidSeed)) ? (state.asteroidSeed >>> 0) : (Math.floor(Math.random() * 2147483647) >>> 0));
  if (state) state.asteroidSeed = effSeed;
  const rng = mulberry32(effSeed);
  setAsteroidField([]);
  const span = CONFIG.stationTravelSpanRatio;
  const safePct = CONFIG.asteroidSafeZonePct;
  const halfH = CONFIG.asteroidFieldHalfHeightWorld || 16.0;
  const outerMax = (CONFIG.kestrelBeltOuterRadiusWorld || 35.0) + (CONFIG.kestrelBeltJitterWorld || 2.8) + 2.0;

  // Calm, scenic open space outside the Kestrel ring & Oakhaven departure zone
  for (let i = 0; i < CONFIG.openSpaceAsteroidCount; i++) {
    let wx = 0;
    let wy = 0;
    for (let tries = 0; tries < 10; tries++) {
      const pct = safePct + rng() * Math.max(1, 96 - safePct);
      wx = (pct / 100) * span;
      wy = (rng() * 2 - 1) * halfH;
      if (Math.hypot(wx - span, wy) > outerMax) break;
    }
    const size = pickAsteroidSize(CONFIG.openSpaceSizeWeights, rng);
    const isFast = rng() < CONFIG.asteroidFastChance;
    const spd = (CONFIG.asteroidDriftSpeedMin + rng() * (CONFIG.asteroidDriftSpeedMax - CONFIG.asteroidDriftSpeedMin)) * (isFast ? CONFIG.asteroidFastSpeedMult : 1.0);
    const ang = rng() * Math.PI * 2;
    const rock = createAsteroidRock(wx, wy, size, Math.cos(ang) * spd, Math.sin(ang) * spd, isFast ? 2.4 : 1.2, 0, rng);
    rock.inKestrelRing = false;
    asteroidField.push(rock);
  }

  // Dense rough-circular asteroid ring surrounding Kestrel Station (clear inner docking zone)
  for (let i = 0; i < CONFIG.beltAsteroidCount; i++) {
    const theta = rng() * Math.PI * 2;
    const { inner, outer } = getKestrelBeltRadii(theta);
    // sqrt ensures uniform area density across the annulus
    const rad = inner + Math.sqrt(rng()) * Math.max(1, outer - inner);
    const wx = span + Math.cos(theta) * rad;
    const wy = Math.sin(theta) * rad;
    const size = pickAsteroidSize(CONFIG.denseBeltSizeWeights, rng);
    const isFast = rng() < CONFIG.asteroidFastChance;
    const spd = (CONFIG.asteroidDriftSpeedMin + rng() * (CONFIG.asteroidDriftSpeedMax - CONFIG.asteroidDriftSpeedMin)) * (isFast ? CONFIG.asteroidFastSpeedMult : 1.0);
    const ang = rng() * Math.PI * 2;
    const rock = createAsteroidRock(wx, wy, size, Math.cos(ang) * spd, Math.sin(ang) * spd, isFast ? 2.4 : 1.2, 0, rng);
    rock.inKestrelRing = true;
    asteroidField.push(rock);
  }
}

function applyAsteroidSync(data) {
  if (!state || !data) return;
  if (Number.isFinite(data.seed) && data.seed > 0 && state.asteroidSeed !== data.seed) {
    generateAsteroidField(data.seed);
  }
  const cx = Number(data.sx) || 0;
  const cy = Number(data.sy) || 0;
  const radius = Number(data.r) || 12.0;
  if (Array.isArray(data.rocks)) {
    // Replace only rocks inside the host's active sync window
    const keep = [];
    for (let i = 0; i < asteroidField.length; i++) {
      const r = asteroidField[i];
      if (Math.abs(r.wx - cx) > radius || Math.abs(r.wy - cy) > radius) {
        keep.push(r);
      }
    }
    for (let i = 0; i < data.rocks.length; i++) {
      const row = data.rocks[i];
      const wx = Number(row[0]);
      const wy = Number(row[1]);
      const size = Math.max(1, Math.min(4, Math.round(Number(row[2]) || 1)));
      const rot = Number(row[3]) || 0;
      const rock = createAsteroidRock(wx, wy, size, 0, 0, 0, 0);
      rock.rot = rot;
      rock.vrot = 0;
      keep.push(rock);
    }
    setAsteroidField(keep);
  }
  if (Array.isArray(data.pulses)) {
    state.weaponPulses = data.pulses.map((p) => ({
      wx: Number(p[0]) || 0,
      wy: Number(p[1]) || 0,
      vx: Number(p[2]) || 0,
      vy: Number(p[3]) || 0,
      ang: Number(p[4]) || 0,
      life: Math.max(0.05, Number(p[5]) || 0.2),
      maxLife: CONFIG.weaponPulseLifetime || 1.75,
      pwr: Number(p[6]) || 1
    }));
  }
}

function triggerSensorGhost() {
  const target = sysKeys[Math.floor(Math.random() * sysKeys.length)];
  const r = Math.random();
  const size = r < 0.35 ? 1 : r < 0.78 ? 2 : 3;
  const label = getAsteroidLabel(size);
  const warnTime = 2.4 + Math.random() * 0.8;
  const angle = (Math.random() * 2 - 1) * 1.0; // Strictly forward bow arc (-1.0 to +1.0 rad)
  const radius = size === 1 ? 9 : size === 2 ? 15 : 22;

  addLog(`Sensor contact: Size ${size} (${label}) asteroid incoming!`, 'warn');
  AudioEngine.playAlarm();

  asteroids.push({
    angle,
    targetSys: target,
    size,
    r: radius,
    rot: Math.random() * Math.PI * 2,
    vrot: (Math.random() - 0.5) * 3.5,
    time: warnTime,
    maxTime: warnTime,
    visible: true,
    ghost: true
  });
  state.incomingAsteroid = hasVisibleIncomingAsteroid() ? { active: true } : null;
  syncUI();
}

function triggerMaintenanceFault() {
  // STRICT RULE: Only systems at or below CONFIG.acuteFailureThreshold can fail!
  const eligible = sysKeys.filter(k =>
    state.systems[k].fault === null &&
    state.systems[k].maint <= CONFIG.acuteFailureThreshold
  );
  if (eligible.length === 0) return;

  const target = eligible[Math.floor(Math.random() * eligible.length)];
  const sys = state.systems[target];
  sys.maintaining = false;
  sys.repair = 0;

  if (target === 'reactor') {
    sys.fault = 'surge';
    enforcePowerBudget();
    addLog('ALERT: Worn Reactor suffered a power surge! Capacity dropped—patch [1].', 'warn');
    spawnRoomBurst('reactor', 16, '#f2b45a');
  } else if (target === 'engines') {
    sys.fault = 'stall';
    addLog('ALERT: Worn Engines stalled! Jump charge halted—patch [3].', 'warn');
    spawnRoomBurst('engines', 14, '#ee6f57');
  } else if (target === 'sensors') {
    sys.fault = 'glitch';
    state.sensorGhostTimer = 2.0; // First phantom contact arrives soon after glitch
    addLog('ALERT: Sensors glitched — zero hull breach, but false contacts ahead! Patch [4].', 'warn');
    spawnRoomBurst('sensors', 14, '#6cb4ee');
  } else {
    sys.fault = 'offline';
    addLog('ALERT: Shield emitter offline — no hull breach, but asteroids will hit unblocked! Patch [2].', 'warn');
    spawnRoomBurst(target, 14, '#7ee8d6');
  }
  AudioEngine.playSystemEmergencyAlarm();
  syncUI();
}

function checkHullMilestones() {
  if (!state || !state.loggedHullMilestones) return;
  const h = Number(state.hull) || 0;
  if (h <= 75 && !state.loggedHullMilestones[75]) {
    state.loggedHullMilestones[75] = true;
    addLog('Hull integrity at 75%.', 'cozy');
  }
  if (h <= 50 && !state.loggedHullMilestones[50]) {
    state.loggedHullMilestones[50] = true;
    addLog('Hull integrity below 50% — watch shields!', 'warn');
  }
  if (h <= 25 && !state.loggedHullMilestones[25]) {
    state.loggedHullMilestones[25] = true;
    addLog('CRITICAL: Hull integrity below 25%!', 'warn');
  }
}

function applyCollisionMomentumLoss(size, absorbedFrac = 0, angleMult = 1.0) {
  const vx0 = Number(state && state.vx) || 0;
  const vy0 = Number(state && state.vy) || 0;
  const vBefore = Math.hypot(vx0, vy0);
  if (vBefore <= 0.001) return 0;
  const baseTbl = CONFIG.asteroidMomentumLossBySize || { 1: 0.12, 2: 0.28, 3: 0.50, 4: 0.80 };
  const baseLoss = typeof baseTbl[size] === 'number' ? baseTbl[size] : 0.28;
  const aFrac = Math.max(0, Math.min(1, absorbedFrac));
  const hullFrac = 1 - aFrac;
  const shieldF = typeof CONFIG.shieldMomentumLossFactor === 'number' ? CONFIG.shieldMomentumLossFactor : 0.15;
  const hullF = typeof CONFIG.hullMomentumLossFactor === 'number' ? CONFIG.hullMomentumLossFactor : 1.0;
  const blendedFactor = aFrac * shieldF + hullFrac * hullF;
  const angScale = Math.max(0, Math.min(1, angleMult));
  const lossFrac = Math.max(0, Math.min(1, baseLoss * blendedFactor * angScale));
  const scale = Math.max(0, 1 - lossFrac);
  state.vx = vx0 * scale;
  state.vy = vy0 * scale;
  state.velocity = Math.hypot(state.vx, state.vy);
  return vBefore - state.velocity;
}

function resolveAsteroid(targetKey, unseen = false, size = 2, contactPt = null, impactAngle = 0, kin = null) {
  const label = getAsteroidLabel(size);
  const relMult = kin ? kin.relSpeedMult : 1.0;
  const angMult = kin ? kin.angleMult : 1.0;
  const rawDmg = Math.max(1, Math.round(getRawAsteroidDamage(size) * relMult * angMult));
  const drainMult = getShieldDrainMultAtAngle(impactAngle);
  const shieldCost = rawDmg * drainMult;
  const curShHp = Math.max(0, Number(state.shieldHp) || 0);

  // Full Shield Energy Buffer absorption (0 hull damage, 0 wear, NO log entry)
  if (curShHp >= shieldCost) {
    state.shieldHp = Math.max(0, curShHp - shieldCost);
    applyCollisionMomentumLoss(size, 1.0, angMult); // 15% of hull momentum loss, scaled by angle
    state.shake = (size >= 4 ? 4.5 : size === 3 ? 3.5 : 2.5) * Math.max(0.5, angMult);
    if (contactPt) spawnContactBurst(contactPt.x, contactPt.y, 24, drainMult < 1 ? '#8cf7e6' : '#7ee8d6');
    else spawnRoomBurst('shields', 24, drainMult < 1 ? '#8cf7e6' : '#7ee8d6');
    AudioEngine.playShieldFizzle(size, false);
    syncUI();
    return;
  }

  // Partial absorb (shield break) OR unshielded direct hit
  const hadShield = curShHp > 0;
  const absorbedFrac = hadShield && shieldCost > 0 ? Math.max(0, Math.min(1, curShHp / shieldCost)) : 0;
  const hullDmg = hadShield ? Math.max(1, Math.round(rawDmg * (1 - absorbedFrac))) : rawDmg;
  const vDrop = applyCollisionMomentumLoss(size, absorbedFrac, angMult);
  state.shieldHp = 0;
  state.hull = Math.max(0, state.hull - hullDmg);
  state.shake = hullDmg >= 35 ? 20 : hullDmg >= 15 ? 15 : 8;
  state.damageFlash = hullDmg >= 35 ? 0.88 : hullDmg >= 15 ? 0.72 : 0.38;
  if (hadShield) {
    AudioEngine.playShieldFizzle(size, true);
  } else {
    AudioEngine.playImpact();
  }

  const wear = Math.max(4, Math.round(CONFIG.asteroidMaintWear * (hullDmg / 15)));
  const targetSys = state.systems[targetKey];
  targetSys.maint = Math.max(0, targetSys.maint - wear);
  if (contactPt) spawnContactBurst(contactPt.x, contactPt.y, size === 4 ? 34 : 24, hadShield ? '#a5e8dc' : '#ff8e70');
  else spawnRoomBurst(targetKey, size === 4 ? 34 : 24, hadShield ? '#a5e8dc' : '#ff8e70');

  // Only log individual heavy hits exceeding majorHitLogThresholdPct of startingHull
  const majorThreshold = (CONFIG.majorHitLogThresholdPct / 100) * CONFIG.startingHull;
  if (hullDmg > majorThreshold) {
    const velNote = vDrop >= 0.01 ? ` (vel −${vDrop.toFixed(2)}x)` : '';
    const angNote = kin ? (kin.isHeadOn ? 'head-on ' : 'glancing ') : '';
    if (hadShield) {
      addLog(`Shields breached — heavy ${angNote}hit! Size ${size} (${label}) hit ${targetSys.name} for −${hullDmg} hull${velNote}!`, 'warn');
    } else {
      addLog(`HEAVY IMPACT: ${angNote ? angNote[0].toUpperCase() + angNote.slice(1) : ''}Size ${size} (${label}) hit ${targetSys.name} for −${hullDmg} hull${velNote}!`, 'warn');
    }
  }
  checkHullMilestones();
  if (targetSys.fault === null && targetSys.maint <= CONFIG.acuteFailureThreshold) {
    targetSys.fault = targetKey === 'sensors' ? 'glitch' : (targetKey === 'shields' ? 'offline' : (targetKey === 'reactor' ? 'surge' : 'stall'));
    targetSys.repair = 0;
    AudioEngine.playSystemEmergencyAlarm();
  }
  checkGameOver();
  syncUI();
}

function spawnExplosionBlast(x, y, scale = 1) {
  shockwaves.push({
    x, y,
    r: 8 * scale,
    maxR: 135 * scale,
    life: 0.72,
    maxLife: 0.72,
    color: '#ffd996'
  });
  for (let i = 0; i < 6; i++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = Math.random() * 18 * scale;
    fireballs.push({
      x: x + Math.cos(ang) * dist,
      y: y + Math.sin(ang) * dist,
      vx: Math.cos(ang) * (18 + Math.random() * 34),
      vy: Math.sin(ang) * (18 + Math.random() * 34),
      r: (14 + Math.random() * 20) * scale,
      life: 0.45 + Math.random() * 0.45,
      maxLife: 0.9,
      hot: i < 2
    });
  }
  spawnContactBurst(x, y, Math.round(18 * scale), '#ffbc6b');
  spawnContactBurst(x, y, Math.round(12 * scale), '#ee6f57');
}

function shatterShipDebris() {
  const { sx, sy, shipW, shipH } = lastShipGeom;
  const cx = sx + shipW * 0.5;
  const cy = sy + shipH * 0.5;
  const palette = ['#252b38', '#333b4d', '#a87d4b', '#d49b54', '#1f2533', '#525b6e'];
  for (let i = 0; i < 24; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 42 + Math.random() * 145;
    debris.push({
      x: cx + (Math.random() - 0.5) * shipW * 0.55,
      y: cy + (Math.random() - 0.5) * shipH * 0.45,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      w: 10 + Math.random() * 26,
      h: 5 + Math.random() * 14,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 4.5,
      color: palette[Math.floor(Math.random() * palette.length)],
      trim: Math.random() < 0.45
    });
  }
  // Lingering smoke & warm embers
  for (let i = 0; i < 28; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 25 + Math.random() * 110;
    spawnParticle(
      cx + (Math.random() - 0.5) * shipW * 0.4,
      cy + (Math.random() - 0.5) * shipH * 0.35,
      Math.cos(ang) * spd,
      Math.sin(ang) * spd,
      1.2 + Math.random() * 1.4,
      2.5 + Math.random() * 4.5,
      i % 3 === 0 ? '#ffd285' : (i % 3 === 1 ? '#ee6f57' : 'rgba(95, 102, 118, 0.55)')
    );
  }
  spawnExplosionBlast(cx, cy, 1.85);
}


function checkGameOver() {
  if (state.hull <= 0 && state.mode === 'playing') {
    state.hull = 0;
    state.mapMode = false;
    state.mode = 'exploding';
    state.explosionTimer = 0;
    state.coreFlash = 1.0;
    state.shipShattered = false;
    state.blastStep = 0;
    state.incomingAsteroid = null;
    state.burstQueue = [];
    setAsteroids([]);
    clearAlertState();
    state.shake = 22;
    AudioEngine.silenceBoosters(0.06);
    AudioEngine.playShipExplosion();
    addLog('CRITICAL: Structural failure! Abandon ship!', 'warn');
    const { sx, sy, shipW, shipH } = lastShipGeom;
    spawnExplosionBlast(sx + shipW * 0.5, sy + shipH * 0.5, 1.25);
    syncUI();
  }
}

function triggerVoyageArrival() {
  AudioEngine.silenceBoosters(0.12);
  state.jumpsCompleted++;
  state.jump = 100;
  state.incomingAsteroid = null;
  state.burstQueue = [];
  setAsteroids([]);
  sysKeys.forEach(k => {
    state.systems[k].fault = null;
    state.systems[k].repair = 0;
    state.systems[k].maintaining = false;
  });
  clearAlertState();
  state.mode = 'victory';
  AudioEngine.playChime([392, 523.25, 659.25, 783.99], 0.22, 0.09);
  addLog(`Docking clamps locked at ${CONFIG.destStation} (${CONFIG.destPlanet}). Welcome home!`, 'ok');
  showModal(
    `${CONFIG.originPlanet} → ${CONFIG.destPlanet} Complete`,
    `Docked at ${CONFIG.destStation}`,
    `You cleared the ${CONFIG.destPlanet} approach belt and eased the Marigold straight into orbit. Kettle’s still warm.`,
    'Fly Another Route',
    true
  );
  syncUI();
}

/* ---------- SIMULATION UPDATE ---------- */
function update(dt) {
  // Gate Helm keysHeld + Brake strictly to when stationed inside Navigation ('nav')
  if (state.mode === 'playing' && !isCrewInNav()) {
    if (typeof clearHelmKeysOnly === 'function') clearHelmKeysOnly();
    state.localHelmBusy = false;
    state.localThrottleBusy = false;
  }

  // Smooth WASD keyboard control for Throttle (W/S) & Helm Steering (A/D) — Navigation room only when free
  if (isCrewInNav() && !isShipMotionLocked()) {
    const thrDir = (keysHeld.w ? 1 : 0) - (keysHeld.s ? 1 : 0);
    state.localThrottleBusy = (thrDir !== 0 || !!state.helmPointerHeld);
    if (thrDir !== 0) {
      if ((state.throttleDetentPause || 0) > 0) {
        state.throttleDetentPause = Math.max(0, state.throttleDetentPause - dt);
      } else {
        const tDetent = Math.max(0, Number(CONFIG.throttleDetentPct) || 8);
        const prevPos = Number(state.throttleFloat ?? state.throttle) || 0;
        const prevThr = Number(state.throttle) || 0;
        let nextThr = Math.max(-100, Math.min(100, prevPos + thrDir * (CONFIG.throttleKeyRatePerSec || 65) * dt));
        if (prevThr !== 0 && Math.abs(nextThr) <= tDetent && Math.sign(prevPos) === -thrDir) {
          setThrottle(0, true);
          state.throttleDetentPause = CONFIG.throttleDetentHoldSec || 0.16;
        } else if (prevThr === 0 && Math.abs(nextThr) <= tDetent) {
          nextThr = thrDir * (tDetent + 2);
          setThrottle(nextThr, false);
        } else {
          state.throttleFloat = nextThr;
          const nextThrInt = Math.round(nextThr);
          if (Math.abs(nextThrInt) <= tDetent) {
            setThrottle(0, true);
          } else if (nextThrInt !== state.throttle) {
            state.throttle = nextThrInt;
            AudioEngine.updateBooster(nextThrInt, getEffectiveEnginePower(), Number(state.velocity) || 0, true);
            if (isGuest()) sendShipCmd('set_throttle', { val: nextThrInt, snap: false });
            syncUI();
          }
        }
      }
    } else {
      state.throttleDetentPause = 0;
    }

    const steerDir = (keysHeld.d ? 1 : 0) - (keysHeld.a ? 1 : 0);
    state.localHelmBusy = (steerDir !== 0 || !!state.helmPointerHeld);
    if (steerDir !== 0) {
      state.turnLockDir = 0;
      if ((state.helmDetentPause || 0) > 0) {
        state.helmDetentPause = Math.max(0, state.helmDetentPause - dt);
      } else {
        const detent = Math.max(0, Number(CONFIG.helmDetentPct) || 8);
        const prevPos = Number(state.helmLeverFloat ?? state.helmSteer) || 0;
        const prevSteer = Number(state.helmSteer) || 0;
        let nextPos = Math.max(-100, Math.min(100, prevPos + steerDir * (CONFIG.helmKeyRatePerSec || 95) * dt));
        // Crossed into center detent from non-zero steering => snap to 0° and catch briefly
        if (prevSteer !== 0 && Math.abs(nextPos) <= detent && Math.sign(prevPos) === -steerDir) {
          setHelmSteer(0, true);
          state.helmDetentPause = CONFIG.helmDetentHoldSec || 0.16;
        } else if (prevSteer === 0 && Math.abs(nextPos) <= detent) {
          // Leaving 0° center detent via continuous hold jumps cleanly past deadzone edge
          nextPos = steerDir * (detent + 2);
          setHelmSteer(nextPos, false);
        } else {
          state.helmLeverFloat = nextPos;
          const rounded = Math.round(nextPos);
          if (Math.abs(rounded) <= detent) {
            setHelmSteer(0, true);
          } else {
            const sign = rounded < 0 ? -1 : 1;
            const frac = (Math.abs(rounded) - detent) / Math.max(1, 100 - detent);
            state.helmSteer = rounded;
            state.turnRateDegPerSec = sign * frac * (Number(CONFIG.maxTurnDegPerSec) || 38);
            if (isGuest()) sendShipCmd('set_helm_steer', { val: rounded, snap: false });
            syncUI();
          }
        }
      }
    } else {
      state.helmDetentPause = 0;
      // Auto-return steering lever smoothly to 0° when A/D & mouse hold released (unless locked via Alt!)
      if (!state.turnLockDir && !state.helmPointerHeld && (Number(state.helmSteer) || 0) !== 0) {
        const retRate = (Number(CONFIG.helmAutoReturnRatePerSec) || 210) * dt;
        const curPos = Number(state.helmLeverFloat ?? state.helmSteer) || 0;
        const detent = Math.max(0, Number(CONFIG.helmDetentPct) || 8);
        if (Math.abs(curPos) <= Math.max(retRate, detent)) {
          setHelmSteer(0, false);
        } else {
          const nextPos = curPos - Math.sign(curPos) * retRate;
          state.helmLeverFloat = nextPos;
          const rounded = Math.round(nextPos);
          const sign = rounded < 0 ? -1 : 1;
          const frac = Math.max(0, (Math.abs(rounded) - detent) / Math.max(1, 100 - detent));
          state.helmSteer = rounded;
          state.turnRateDegPerSec = sign * frac * (Number(CONFIG.maxTurnDegPerSec) || 38);
          if (isGuest()) sendShipCmd('set_helm_steer', { val: rounded, snap: false });
        }
      }
    }
  }

  // 2D Newtonian velocity, heading & coasting physics (authoritative on host/solo; guests receive snapshots!)
  if (state.mode === 'playing' && !isShipMotionLocked() && !isGuest()) {
    // Safety net: clear remote guest helm holds if no guest is seated at Navigation
    if (!getStationOccupant('nav')) {
      state.remoteBrakeHeld = false;
      state.remoteRcsFwd = 0;
      state.remoteRcsSide = 0;
    }
    // Steering angular inertia: brief weighty ramp up/down toward commanded turn rate!
    const targetTurnRate = Number(state.turnRateDegPerSec) || 0;
    const prevLiveTurn = Number(state.liveTurnRateDegPerSec) || 0;
    const maxTurnStep = (Number(CONFIG.helmTurnRampDegPerSec) || 95) * dt;
    const turnErr = targetTurnRate - prevLiveTurn;
    const liveTurn = Math.abs(turnErr) <= maxTurnStep ? targetTurnRate : (prevLiveTurn + Math.sign(turnErr) * maxTurnStep);
    state.liveTurnRateDegPerSec = liveTurn;
    if (Math.abs(liveTurn) > 0.01) {
      state.heading = normalizeAngleRad((Number(state.heading) || 0) + (liveTurn * Math.PI / 180) * dt);
    }
    if (isCrewInNav() && (Math.abs(liveTurn - prevLiveTurn) > 0.01 || Math.abs(liveTurn) > 0.05)) {
      updateHelmWheelLiveUI();
    }

    const effEngPhys = getEffectiveEnginePower();
    const thrFracPhys = Math.max(-100, Math.min(100, Number(state.throttle) || 0)) / 100;
    const tblPhys = CONFIG.journeySpeedByEnginePips;
    const engAccelMult = effEngPhys > 0 && Array.isArray(tblPhys) && typeof tblPhys[Math.min(effEngPhys, tblPhys.length - 1)] === 'number'
      ? tblPhys[Math.min(effEngPhys, tblPhys.length - 1)]
      : 0;
    const hdgPhys = Number(state.heading) || 0;
    const fwdX = Math.cos(hdgPhys);
    const fwdY = Math.sin(hdgPhys);
    const sideX = -fwdY;
    const sideY = fwdX;
    // Throttle = Target forward/reverse cruise speed (constant engine accel until target speed is reached!)
    const prevThrustDir = Number(state.engineThrustDir) || 0;
    state.engineThrustDir = 0;
    const shouldDriveSpeed = (thrFracPhys !== 0) || (gameSettings.autoStopAtZeroThrottle !== false);
    if (shouldDriveSpeed && engAccelMult > 0 && !isBrakeActive()) {
      const targetFwd = thrFracPhys * CONFIG.maxForwardSpeed;
      const vx0 = Number(state.vx) || 0;
      const vy0 = Number(state.vy) || 0;
      const curFwd = vx0 * fwdX + vy0 * fwdY;
      const errFwd = targetFwd - curFwd;
      const accelMag = CONFIG.baseAccelPerSec * engAccelMult;
      const maxStep = accelMag * dt;
      if (Math.abs(errFwd) > 0.0005) {
        const dv = Math.abs(errFwd) <= maxStep ? errFwd : Math.sign(errFwd) * maxStep;
        state.vx = vx0 + fwdX * dv;
        state.vy = vy0 + fwdY * dv;
        state.engineThrustDir = dv > 0 ? 1 : -1;
      }
    }
    // Subtle audio drop when engines settle cleanly into a non-zero target cruise speed!
    if (prevThrustDir !== 0 && state.engineThrustDir === 0 && thrFracPhys !== 0 && !isBrakeActive()) {
      AudioEngine.playCruiseLock();
    }
    // Cardinal Shift+WASD RCS nudge thrusters (softer accel & capped low max speed for fine docking!)
    const navLocal = isCrewInNav();
    const rcsFwd = navLocal ? ((rcsKeys.w ? 1 : 0) - (rcsKeys.s ? 1 : 0)) : (Number(state.remoteRcsFwd) || 0);
    const rcsSide = navLocal ? ((rcsKeys.d ? 1 : 0) - (rcsKeys.a ? 1 : 0)) : (Number(state.remoteRcsSide) || 0);
    state.rcsNudgeFwd = (engAccelMult > 0) ? rcsFwd : 0;
    state.rcsNudgeSide = (engAccelMult > 0) ? rcsSide : 0;
    if ((rcsFwd !== 0 || rcsSide !== 0) && engAccelMult > 0) {
      state.rcsHissCd = (Number(state.rcsHissCd) || 0) - dt;
      if (state.rcsHissCd <= 0) {
        state.rcsHissCd = 0.16;
        AudioEngine.playRcsHiss(0.04);
      }
      const nLen = Math.hypot(rcsFwd, rcsSide) || 1;
      const nAccel = (Number(CONFIG.rcsNudgeAccelPerSec) || 0.20) * engAccelMult * dt;
      const nCap = Number(CONFIG.rcsNudgeMaxSpeed) || 0.55;
      const nf = rcsFwd / nLen;
      const ns = rcsSide / nLen;
      const curSpdR = Math.hypot(Number(state.vx) || 0, Number(state.vy) || 0);
      const tryVx = (Number(state.vx) || 0) + (fwdX * nf + sideX * ns) * nAccel;
      const tryVy = (Number(state.vy) || 0) + (fwdY * nf + sideY * ns) * nAccel;
      const trySpdR = Math.hypot(tryVx, tryVy);
      if (trySpdR <= nCap || trySpdR <= curSpdR) {
        state.vx = tryVx;
        state.vy = tryVy;
      }
    } else {
      state.rcsHissCd = 0;
    }
    // Auto-damp lateral (sideways) drift smoothly so cornering feels crisp & upgrade-friendly!
    if (engAccelMult > 0 && rcsSide === 0 && !isBrakeActive()) {
      const vxL = Number(state.vx) || 0;
      const vyL = Number(state.vy) || 0;
      const curSide = vxL * sideX + vyL * sideY;
      if (Math.abs(curSide) > 0.0005) {
        const dampRate = (Number(CONFIG.lateralDampRatePerSec) || 1.05) * engAccelMult;
        const keep = Math.exp(-dampRate * dt);
        const newSide = curSide * keep;
        const dSide = newSide - curSide;
        state.vx = vxL + sideX * dSide;
        state.vy = vyL + sideY * dSide;
      }
    }
    const spdNow = Math.hypot(Number(state.vx) || 0, Number(state.vy) || 0);
    if (spdNow > CONFIG.maxForwardSpeed) {
      const k = CONFIG.maxForwardSpeed / spdNow;
      state.vx *= k;
      state.vy *= k;
    }

    // Hold-to-Brake (Inertial all-axis dampener): slows 2D momentum opposing (vx, vy) regardless of heading
    if (isBrakeActive() && engAccelMult > 0) {
      const vxB = Number(state.vx) || 0;
      const vyB = Number(state.vy) || 0;
      const spdB = Math.hypot(vxB, vyB);
      if (spdB > 0) {
        const brakeRatio = typeof CONFIG.brakePowerRatioVsReverse === 'number' ? CONFIG.brakePowerRatioVsReverse : 0.75;
        const brakeDecel = CONFIG.baseAccelPerSec * engAccelMult * brakeRatio;
        const dv = brakeDecel * dt;
        if (spdB <= dv) {
          state.vx = 0;
          state.vy = 0;
        } else {
          const sScale = (spdB - dv) / spdB;
          state.vx = vxB * sScale;
          state.vy = vyB * sScale;
        }
      }
    }

    state.velocity = Math.hypot(Number(state.vx) || 0, Number(state.vy) || 0);
    // If throttle === 0, brake not held, or Engines === 0 / STALL, (vx, vy) stays unchanged (pure 2D coasting!)
  } else if (state.mode === 'playing' && isGuest() && isCrewInNav()) {
    updateHelmWheelLiveUI();
  }

  // Camera rotation: smooth shortest-angle slerp on mode switch, crisp lock once settled
  const camTarget = getCameraTargetRotation();
  if (state.cameraTransitioning) {
    const camCur = Number(state.cameraRot) || 0;
    const camDiff = normalizeAngleRad(camTarget - camCur);
    if (Math.abs(camDiff) < 0.003) {
      state.cameraRot = camTarget;
      state.cameraTransitioning = false;
    } else {
      state.cameraRot = normalizeAngleRad(camCur + camDiff * Math.min(1, dt * (CONFIG.cameraSlerpRate || 10)));
    }
  } else {
    state.cameraRot = camTarget;
  }
  if (state.zoomTransitioning && !state.mapMode) {
    const zCur = Number(state.zoom) || CONFIG.onDeckZoom;
    const zTgt = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(state.targetZoom) || CONFIG.onDeckZoom));
    const zDiff = zTgt - zCur;
    if (Math.abs(zDiff) < 0.004) {
      state.zoom = zTgt;
      state.zoomTransitioning = false;
    } else {
      state.zoom = zCur + zDiff * Math.min(1, dt * (CONFIG.zoomLerpRate || 8.5));
    }
    clampPan();
  }

  // 2D starfield parallax following actual (vx, vy) drift direction
  const vStar = Math.max(0, Number(state.velocity) || 0);
  const starBoost = state.mode === 'playing'
    ? (vStar <= 0.001 ? 0.18 : 0.18 + (vStar / CONFIG.maxForwardSpeed) * (2.2 - 0.18))
    : state.mode === 'victory' ? 0.12 : 0.35;
  const starDirX = vStar > 0.001 ? state.vx / vStar : Math.cos(Number(state.heading) || 0);
  const starDirY = vStar > 0.001 ? state.vy / vStar : Math.sin(Number(state.heading) || 0);
  for (const s of stars) {
    s.x -= s.speed * starBoost * starDirX * dt;
    s.y -= s.speed * starBoost * starDirY * dt;
    if (s.x < -0.02) s.x = 1.02;
    else if (s.x > 1.02) s.x = -0.02;
    if (s.y < -0.02) s.y = 1.02;
    else if (s.y > 1.02) s.y = -0.02;
  }

  // Update particles even during pause-light transitions
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += p.gravity * dt;
    if (p.life <= 0) particles.splice(i, 1);
  }

  if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 28);
  if (state.jumpFlash > 0) state.jumpFlash = Math.max(0, state.jumpFlash - dt * 1.15);
  if (state.damageFlash > 0) state.damageFlash = Math.max(0, state.damageFlash - dt * 2.4);

  // Smoothly drive crisis border intensity & hard-clear when resolved
  const shouldAlarm = state.mode === 'playing' && (activeFaultCount() > 0 || state.incomingAsteroid !== null);
  if (shouldAlarm) {
    state.alarmLevel = Math.min(1, state.alarmLevel + dt * 4.5);
  } else {
    state.alarmLevel = Math.max(0, state.alarmLevel - dt * 3.5);
    if (state.alarmLevel < 0.01) {
      state.alarmLevel = 0;
      state.alarmBlink = 0;
    }
  }

  // Animate active shockwaves, fireballs, and drifting hull debris in all modes
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const sw = shockwaves[i];
    sw.life -= dt;
    sw.r += (sw.maxR - sw.r) * Math.min(1, dt * 6.5);
    if (sw.life <= 0) shockwaves.splice(i, 1);
  }
  for (let i = fireballs.length - 1; i >= 0; i--) {
    const fb = fireballs[i];
    fb.life -= dt;
    fb.x += fb.vx * dt;
    fb.y += fb.vy * dt;
    fb.r += 16 * dt;
    if (fb.life <= 0) fireballs.splice(i, 1);
  }
  for (const d of debris) {
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    d.vx *= Math.pow(0.68, dt);
    d.vy *= Math.pow(0.68, dt);
    d.rot += d.vrot * dt;
  }
  if (state.coreFlash > 0) state.coreFlash = Math.max(0, state.coreFlash - dt * 2.2);

  if (state.mode === 'exploding') {
    state.explosionTimer += dt;
    const blastOrder = [
      { t: 0.16, room: 'reactor', scale: 1.05 },
      { t: 0.42, room: 'shields', scale: 0.92 },
      { t: 0.66, room: 'engines', scale: 1.0 },
      { t: 0.90, room: 'sensors', scale: 0.85 }
    ];
    while (state.blastStep < blastOrder.length && state.explosionTimer >= blastOrder[state.blastStep].t) {
      const b = blastOrder[state.blastStep++];
      const r = roomRects[b.room];
      if (r) {
        spawnExplosionBlast(r.x + r.w / 2, r.y + r.h / 2, b.scale);
        state.shake = Math.max(state.shake, 16);
      }
    }
    if (!state.shipShattered && state.explosionTimer >= 0.98) {
      state.shipShattered = true;
      state.coreFlash = 0.88;
      state.shake = 24;
      shatterShipDebris();
    }
    if (state.shipShattered && Math.random() < dt * 8) {
      const { sx, sy, shipW, shipH } = lastShipGeom;
      spawnParticle(
        sx + shipW * (0.25 + Math.random() * 0.5),
        sy + shipH * (0.25 + Math.random() * 0.5),
        (Math.random() - 0.5) * 35,
        -10 - Math.random() * 25,
        0.9 + Math.random() * 0.8,
        3 + Math.random() * 4,
        Math.random() < 0.4 ? '#ffbe6b' : 'rgba(92, 98, 114, 0.45)'
      );
    }
    if (state.explosionTimer >= state.explosionDuration) {
      state.mode = 'gameover';
      showGameOverModal();
      syncUI();
    }
    return;
  }

  if (state.mode === 'jump') {
    state.mode = 'playing';
    return;
  }

  if (state.mode !== 'playing') return;

  state.elapsed += dt;
  state.alarmBlink += dt * 4.8;

  const faults = activeFaultCount();
  const inCrisis = faults > 0 || state.incomingAsteroid !== null;

  const effAudioThr = (isBrakeActive() && (Number(state.velocity) || 0) > 0.01 && (Number(state.throttle) || 0) === 0)
    ? -Math.round(100 * (CONFIG.brakePowerRatioVsReverse || 0.75))
    : (Number(state.throttle) || 0);
  AudioEngine.updateBooster(effAudioThr, getEffectiveEnginePower(), Number(state.velocity) || 0, state.mode === 'playing');

  // Periodic alert: distinct red-alert klaxon for active system faults; classic beep for asteroid-only threats
  if (inCrisis) {
    AudioEngine.alarmTimer -= dt;
    if (AudioEngine.alarmTimer <= 0) {
      AudioEngine.alarmTimer = faults > 0 ? 3.2 : 2.8;
      if (faults > 0) AudioEngine.playSystemEmergencyAlarm();
      else AudioEngine.playAlarm();
    }
  } else {
    AudioEngine.alarmTimer = 0.5;
  }

  const guestMode = isGuest();

  // Update Sensors GLITCH phantom/ghost contacts (host/solo authoritative)
  if (!guestMode) {
    for (let i = asteroids.length - 1; i >= 0; i--) {
      const a = asteroids[i];
      a.time -= dt;
      a.rot += a.vrot * dt;
      if (a.ghost && a.time <= 0.25) {
        const pt = computeAsteroidWorldPath(a, lastShipGeom);
        asteroids.splice(i, 1);
        spawnContactBurst(pt.ax, pt.ay, 12, 'rgba(138, 198, 245, 0.75)');
        addLog('False contact — sensor glitch.', 'cozy');
        continue;
      }
      if (a.time <= 0) {
        asteroids.splice(i, 1);
      }
    }
  }

  // Update persistent world-space drifting asteroid field + real physics collision + smart Sensors
  // Regenerating Shield Energy Buffer (continuous when powered & online — host/solo authoritative)
  const effShPipsRegen = getEffectiveShieldPower();
  const maxShHpNow = getMaxShieldHp();
  if (!guestMode) {
    if (effShPipsRegen <= 0 || maxShHpNow <= 0) {
      state.shieldHp = 0;
    } else {
      state.shieldHp = Math.min(maxShHpNow, Math.max(0, Number(state.shieldHp) || 0));
      state.shieldHp = Math.min(maxShHpNow, state.shieldHp + getShieldRegenRate() * dt);
    }
  }

  // Physical slew/lag for 360° Shield Bias
  const maxBiasS = typeof CONFIG.shieldBiasStrength === 'number' ? CONFIG.shieldBiasStrength : 0.5;
  const rampRate = (typeof CONFIG.shieldBiasRampPerSec === 'number' ? CONFIG.shieldBiasRampPerSec : 0.45) * dt;
  const slewRad = ((typeof CONFIG.shieldBiasSlewDegPerSec === 'number' ? CONFIG.shieldBiasSlewDegPerSec : 75) * Math.PI / 180) * dt;
  if (state.shieldBiasTargetActive) {
    if ((state.shieldBiasStrengthCur || 0) < 0.02) {
      state.shieldBiasAngle = state.shieldBiasTargetAngle;
    } else {
      const diff = shortestAngleDiff(state.shieldBiasAngle, state.shieldBiasTargetAngle);
      if (Math.abs(diff) <= slewRad) state.shieldBiasAngle = state.shieldBiasTargetAngle;
      else state.shieldBiasAngle += Math.sign(diff) * slewRad;
    }
    state.shieldBiasStrengthCur = Math.min(maxBiasS, (state.shieldBiasStrengthCur || 0) + rampRate);
  } else {
    state.shieldBiasStrengthCur = Math.max(0, (state.shieldBiasStrengthCur || 0) - rampRate);
  }
  state.shieldBiasActive = state.shieldBiasStrengthCur > 0.005;

  updateShieldLiveUI();

  const { sx: uSx, sy: uSy, shipW: uW, shipH: uH } = lastShipGeom;
  const shipCx = uSx + uW * 0.5;
  const shipCy = uSy + uH * 0.52;
  const span = CONFIG.stationTravelSpanRatio;
  const worldScaleVel = span / CONFIG.totalJourneySecondsAtCruise;
  const shipVxWorldPerSec = state.mode === 'playing' ? (Number(state.vx) || 0) * worldScaleVel : 0;
  const shipVyWorldPerSec = state.mode === 'playing' ? (Number(state.vy) || 0) * worldScaleVel : 0;
  const headingNow = Number(state.heading) || 0;
  const cosNegH = Math.cos(-headingNow);
  const sinNegH = Math.sin(-headingNow);
  const sensOn = sensorsOnline();
  const sensPips = sensOn ? state.systems.sensors.power : 0; // 0=Blind, 1=Proximity, 2=Predictive
  const proxRadius = uW * CONFIG.sensorProximityRadiusRatio;
  const predRange = uW * CONFIG.sensorPredictiveRangeRatio;
  const halfHWrap = (CONFIG.asteroidFieldHalfHeightWorld || 16.0) + 1.5;

  for (let i = asteroidField.length - 1; i >= 0; i--) {
    const r = asteroidField[i];
    r.wx += r.driftVx * dt;
    r.wy += r.driftVy * dt;
    r.rot += r.vrot * dt;

    if (r.inKestrelRing) {
      const destX = CONFIG.stationTravelSpanRatio;
      const rdx = r.wx - destX;
      const rdy = r.wy;
      const rDist = Math.hypot(rdx, rdy);
      const rAng = Math.atan2(rdy, rdx);
      const { inner: rIn, outer: rOut } = getKestrelBeltRadii(rAng);
      if (rDist < rIn - 1.0 || rDist > rOut + 5.0) {
        const newTheta = rAng + Math.PI + (Math.random() - 0.5) * 0.6;
        const { inner: nIn, outer: nOut } = getKestrelBeltRadii(newTheta);
        const nRad = nIn + Math.sqrt(Math.random()) * Math.max(1, nOut - nIn);
        r.wx = destX + Math.cos(newTheta) * nRad;
        r.wy = Math.sin(newTheta) * nRad;
      }
    } else {
      if (r.wy > halfHWrap) r.wy = -halfHWrap;
      else if (r.wy < -halfHWrap) r.wy = halfHWrap;
    }

    // Relative position in world space (isotropic shipW units), then rotated into ship-local frame
    const dxW = (r.wx - state.shipX) * uW;
    const dyW = (r.wy - state.shipY) * uW;
    const dx = dxW * cosNegH - dyW * sinNegH;
    const dy = dxW * sinNegH + dyW * cosNegH;

    // Relative velocity in world space & ship-local frame
    const rvxWorld = r.driftVx - shipVxWorldPerSec;
    const rvyWorld = r.driftVy - shipVyWorldPerSec;
    const rvxLocal = rvxWorld * cosNegH - rvyWorld * sinNegH;
    const rvyLocal = rvxWorld * sinNegH + rvyWorld * cosNegH;

    if (r.grace > 0) r.grace = Math.max(0, r.grace - dt);

    if (!guestMode && r.grace <= 0 && Math.abs(dx) < uW * 0.68 && Math.abs(dy) < uH * 0.74) {
      const hitAngle = getImpactAngle(dx, dy, uW * 0.56, uH * 0.63);
      const kin = computeImpactKinematics(dx, dy, rvxLocal, rvyLocal, uW * 0.56, uH * 0.63);
      const scaledRawDmg = Math.max(1, Math.round(getRawAsteroidDamage(r.size) * kin.relSpeedMult * kin.angleMult));
      const shieldCostHit = scaledRawDmg * getShieldDrainMultAtAngle(hitAngle);
      const blocksFully = state.shieldHp >= shieldCostHit;
      if (blocksFully) {
        const srx = uW * 0.56 + r.r;
        const sry = uH * 0.63 + r.r;
        if ((dx * dx) / (srx * srx) + (dy * dy) / (sry * sry) <= 1.0) {
          const cx = shipCx + Math.cos(hitAngle) * uW * 0.56;
          const cy = shipCy + Math.sin(hitAngle) * uH * 0.63;
          const rockRef = r;
          const rockWarned = Boolean(r.warned);
          const rockSize = r.size;
          handlePostCollisionRock(rockRef, i, kin, shipVxWorldPerSec, shipVyWorldPerSec, headingNow);
          resolveAsteroid('shields', !rockWarned, rockSize, { x: cx, y: cy }, hitAngle, kin);
          continue;
        }
      }
      const hrx = uW * 0.49 + r.r;
      const hry = uH * 0.40 + r.r;
      if ((dx * dx) / (hrx * hrx) + (dy * dy) / (hry * hry) <= 1.0) {
        const targetSys = sysKeys[Math.floor(Math.random() * sysKeys.length)];
        const ang = Math.atan2(dy / (uH * 0.40), dx / (uW * 0.49));
        const cx = shipCx + Math.cos(ang) * uW * 0.48;
        const cy = shipCy + Math.sin(ang) * uH * 0.39;
        const rockRef = r;
        const rockWarned = Boolean(r.warned);
        const rockSize = r.size;
        handlePostCollisionRock(rockRef, i, kin, shipVxWorldPerSec, shipVyWorldPerSec, headingNow);
        resolveAsteroid(targetSys, !rockWarned, rockSize, { x: cx, y: cy }, hitAngle, kin);
        continue;
      }
    }

    // 2-Tier Sensors check in full 2D relative frame
    r.prox = false;
    r.threat = false;

    if (sensPips === 1) {
      if (dx * dx + dy * dy <= proxRadius * proxRadius) {
        r.prox = true;
        if (!r.proxSeen) {
          r.proxSeen = true;
          if (state.elapsed - state.lastProxPing > 1.4) {
            state.lastProxPing = state.elapsed;
            AudioEngine.playProximityPing();
          }
        }
      } else {
        r.proxSeen = false;
      }
    } else if (!guestMode && sensPips >= 2) {
      const rawRockDmg = getRawAsteroidDamage(r.size);
      const curSh = Number(state.shieldHp) || 0;
      const dist2 = dx * dx + dy * dy;
      if (dist2 > (uW * 0.35) * (uW * 0.35) && dist2 < predRange * predRange) {
        const rvxPx = rvxLocal * uW;
        const rvyPx = rvyLocal * uW;
        const v2 = rvxPx * rvxPx + rvyPx * rvyPx;
        if (v2 > 64) {
          const tHit = -(dx * rvxPx + dy * rvyPx) / v2;
          if (tHit > 0 && tHit <= 6.2) {
            const px = dx + rvxPx * tHit;
            const py = dy + rvyPx * tHit;
            const hrx = uW * 0.49 + r.r;
            const hry = uH * 0.40 + r.r;
            if ((px * px) / (hrx * hrx) + (py * py) / (hry * hry) <= 1.02) {
              const projAngle = getImpactAngle(px, py, uW * 0.56, uH * 0.63);
              const projKin = computeImpactKinematics(px, py, rvxLocal, rvyLocal, uW * 0.56, uH * 0.63);
              const scaledPredDmg = Math.max(1, Math.round(rawRockDmg * projKin.relSpeedMult * projKin.angleMult));
              const drainM = getShieldDrainMultAtAngle(projAngle);
              const shieldCost = scaledPredDmg * drainM;
              if (shieldCost > curSh) {
                const absorbedFrac = shieldCost > 0 ? Math.max(0, Math.min(1, curSh / shieldCost)) : 0;
                const expectedDmg = curSh > 0 ? Math.max(1, Math.round(scaledPredDmg * (1 - absorbedFrac))) : scaledPredDmg;
                // Store threat point in world pixel offset relative to ship center
                const cP = Math.cos(headingNow);
                const sP = Math.sin(headingNow);
                r.threat = true;
                r.threatEta = tHit;
                r.threatX = shipCx + (px * cP - py * sP);
                r.threatY = shipCy + (px * sP + py * cP);
                if (!r.warned) {
                  r.warned = true;
                  addLog(`THREAT: Size ${r.size} (${getAsteroidLabel(r.size)}) will breach Shields at ${formatBiasDeg(projAngle)} (−${expectedDmg} hull, ${tHit.toFixed(1)}s)!`, 'warn');
                  AudioEngine.playAlarm();
                }
              }
            }
          }
        }
      }
    }
  }
  if (!guestMode) {
    state.incomingAsteroid = hasVisibleIncomingAsteroid() ? { active: true } : null;

    // Temperature dynamics
    const coolant = state.systems.reactor.fault === null ? 4.4 : 0;
    const heatLoad = (state.systems.reactor.fault === 'surge' ? 9.5 : 0) +
                     (state.overcharge ? 5.5 : 0) +
                     (state.systems.engines.fault === 'stall' ? 4.0 : 0) +
                     (state.systems.engines.power === 3 ? 2.4 : 0.8);
    const targetTemp = Math.min(92, Math.max(18, 20 + heatLoad * 4.5 - coolant * 1.6));
    state.temp += (targetTemp - state.temp) * Math.min(1, dt * 1.4);

    // Gradual maintenance wear per system (no automatic passive healing — use the Deck Wrench to repair!)
    for (const k of sysKeys) {
      const sys = state.systems[k];
      if (sys.fault === null) {
        let loadMult;
        if (k === 'reactor') {
          loadMult = state.overcharge ? (CONFIG.overchargeDecayMult || 3.0) : 1.0;
        } else if (k === 'sensors') {
          const sTbl = CONFIG.sensorDecayMultByPips;
          loadMult = Array.isArray(sTbl) && typeof sTbl[Math.min(sys.power, sTbl.length - 1)] === 'number'
            ? sTbl[Math.min(sys.power, sTbl.length - 1)]
            : (sys.power === 0 ? CONFIG.idleDecayMultiplier : 1.0);
        } else if (k === 'shields') {
          loadMult = getShieldDecayInfo().mult;
        } else {
          loadMult = sys.power === 0
            ? CONFIG.idleDecayMultiplier
            : 1 + (sys.power - 1) * CONFIG.loadedDecayMultiplier;
        }
        const sysMult = (CONFIG.maintenanceDecayMultiplierBySystem && typeof CONFIG.maintenanceDecayMultiplierBySystem[k] === 'number')
          ? CONFIG.maintenanceDecayMultiplierBySystem[k]
          : 1.0;
        const throttleDecayMult = k === 'engines' ? getEngineThrottleDecayMult() : 1.0;
        sys.maint = Math.max(0, sys.maint - CONFIG.maintenanceDecayPerSec * loadMult * sysMult * throttleDecayMult * dt);
      }
    }

    // Hull drain ONLY from Reactor ('surge') and Engines ('stall'); Sensors ('glitch') and Shields ('offline') do 0 hull damage!
    let hullDrain = 0;
    for (const k of sysKeys) {
      const f = state.systems[k].fault;
      if (f === 'surge') {
        hullDrain += 1.4;
        if (Math.random() < dt * 9) spawnRoomBurst(k, 1, '#f7c163');
      } else if (f === 'stall') {
        hullDrain += 0.65;
        if (Math.random() < dt * 6) spawnRoomBurst(k, 1, '#ee6f57');
      } else if (f === 'offline') {
        if (Math.random() < dt * 4) spawnRoomBurst(k, 1, '#7ee8d6');
      } else if (f === 'glitch') {
        if (Math.random() < dt * 4) spawnRoomBurst(k, 1, '#6cb4ee');
      }
    }
    if (state.temp > 58) hullDrain += (state.temp - 58) * 0.04;
    if (hullDrain > 0) {
      state.hull = Math.max(0, state.hull - hullDrain * dt);
      checkHullMilestones();
      checkGameOver();
    }

    // True 2D position integration OR 4-port Docking / Undocking state machine
    // Airlock atmosphere pressurization / depressurization cycle (1.6s smooth transition with mist FX)
    {
      const targetAtmo = Number.isFinite(Number(state.airlockTargetAtmo)) ? Number(state.airlockTargetAtmo) : 1;
      const curAtmo = Number.isFinite(Number(state.airlockAtmo)) ? Number(state.airlockAtmo) : 1;
      if (Math.abs(targetAtmo - curAtmo) > 0.002) {
        const rate = 1 / 1.6;
        const dir = targetAtmo > curAtmo ? 1 : -1;
        const nextAtmo = Math.max(0, Math.min(1, curAtmo + dir * rate * dt));
        state.airlockAtmo = nextAtmo;
        // Swishing vapor mist puffs inside AIRLOCK while cycling
        if (Math.random() < 0.55 && lastShipGeom.shipW > 0) {
          const alX = lastShipGeom.sx + (SHIP_GRID.originX + (8.15 + Math.random() * 0.7) * SHIP_GRID.tileW) * lastShipGeom.shipW;
          const alY = lastShipGeom.sy + (SHIP_GRID.originY + (2.35 + Math.random() * 1.3) * SHIP_GRID.tileH) * lastShipGeom.shipH;
          const vy = dir < 0 ? (32 + Math.random() * 38) : (-28 - Math.random() * 24);
          spawnParticle(alX, alY, (Math.random() - 0.5) * 26, vy, 0.28 + Math.random() * 0.22, 2.2 + Math.random() * 2.0, dir < 0 ? '#cfe8f7' : '#a8f0dc');
        }
        if (Math.abs(targetAtmo - nextAtmo) <= 0.002) {
          state.airlockAtmo = targetAtmo;
          if (targetAtmo === 0) {
            addLog('Airlock depressurized — outer hatch unlocked for EVA.', 'ok');
            AudioEngine.playTone(150, 0.14, 'sine', 0.06, 95);
          } else {
            addLog('Airlock pressurized — inner bulkheads unlocked.', 'ok');
            AudioEngine.playChime([330, 440], 0.09, 0.05);
          }
          syncUI();
        }
      }
    }

    // Oakhaven Station regenerating defense shield tick (permanently offline if outer ring is destroyed!)
    if (state.oakhavenShieldFlash > 0) state.oakhavenShieldFlash = Math.max(0, state.oakhavenShieldFlash - dt * 3.2);
    if (state.oakhavenRingDamageFlash > 0) state.oakhavenRingDamageFlash = Math.max(0, state.oakhavenRingDamageFlash - dt * 3.8);
    const oakShMax = Math.max(1, Number(state.oakhavenShieldMax) || Number(CONFIG.oakhavenShieldMax) || 28);
    if (state.oakhavenRingDestroyed) {
      state.oakhavenShieldHp = 0;
      state.oakhavenShieldDownTimer = 9999;
    } else if ((Number(state.oakhavenShieldDownTimer) || 0) > 0) {
      state.oakhavenShieldDownTimer = Math.max(0, state.oakhavenShieldDownTimer - dt);
      if (state.oakhavenShieldDownTimer <= 0) {
        state.oakhavenShieldHp = Math.min(oakShMax, Math.max(4, oakShMax * 0.25));
        addLog(`${CONFIG.originStation} shields back online and recharging!`, 'warn');
        AudioEngine.playTone(320, 0.16, 'sine', 0.07, 520);
      }
    } else if ((Number(state.oakhavenShieldHp) ?? oakShMax) < oakShMax) {
      state.oakhavenShieldHp = Math.min(oakShMax, (Number(state.oakhavenShieldHp) ?? oakShMax) + (Number(CONFIG.oakhavenShieldRegen) || 3.4) * dt);
    }

    // Hostile Oakhaven Dome Defense Turret & world-space defense bolts (alternating twin barrels!)
    if (state.oakhavenTurretRecoilL > 0) state.oakhavenTurretRecoilL = Math.max(0, state.oakhavenTurretRecoilL - dt * 5.2);
    if (state.oakhavenTurretRecoilR > 0) state.oakhavenTurretRecoilR = Math.max(0, state.oakhavenTurretRecoilR - dt * 5.2);
    if (state.oakhavenTurretFlashL > 0) state.oakhavenTurretFlashL = Math.max(0, state.oakhavenTurretFlashL - dt * 9.5);
    if (state.oakhavenTurretFlashR > 0) state.oakhavenTurretFlashR = Math.max(0, state.oakhavenTurretFlashR - dt * 9.5);
    if (!isGuest()) {
      const tHp = Number(state.oakhavenTurretHp) || 0;
      if (state.oakhavenHostile && tHp > 0 && !isDockedAtOakhaven()) {
        const dxS = (Number(state.shipX) || 0) - OAKHAVEN_WORLD_CENTER.x;
        const dyS = (Number(state.shipY) || 0) - OAKHAVEN_WORLD_CENTER.y;
        const distS = Math.hypot(dxS, dyS);
        const bSpd = Number(CONFIG.oakhavenTurretBoltSpeed) || 6.2;
        const startR = 1.65 * SHIP_GRID.tileW;
        // Predictive intercept lead using the ship's real world-space velocity (shipW/s)
        const unitsPerSec = getEffectiveSpeedMult() > 0
          ? (CONFIG.stationTravelSpanRatio / CONFIG.totalJourneySecondsAtCruise)
          : 0;
        const svx = (Number(state.vx) || 0) * unitsPerSec;
        const svy = (Number(state.vy) || 0) * unitsPerSec;
        let tLead = 0;
        if (distS > startR && bSpd > 0.01) {
          const qa = svx * svx + svy * svy - bSpd * bSpd;
          const qb = 2 * (dxS * svx + dyS * svy - startR * bSpd);
          const qc = dxS * dxS + dyS * dyS - startR * startR;
          if (Math.abs(qa) < 1e-5) {
            if (Math.abs(qb) > 1e-5) {
              const tLin = -qc / qb;
              if (tLin > 0) tLead = tLin;
            }
          } else {
            const disc = qb * qb - 4 * qa * qc;
            if (disc >= 0) {
              const sqrtD = Math.sqrt(disc);
              const t1 = (-qb - sqrtD) / (2 * qa);
              const t2 = (-qb + sqrtD) / (2 * qa);
              if (t1 > 0 && t2 > 0) tLead = Math.min(t1, t2);
              else if (t1 > 0) tLead = t1;
              else if (t2 > 0) tLead = t2;
            } else {
              tLead = (distS - startR) / bSpd;
            }
          }
          tLead = Math.max(0, Math.min(3.0, tLead));
        }
        const aimAng = Math.atan2(dyS + svy * tLead, dxS + svx * tLead);
        const curTAng = Number(state.oakhavenTurretAngle) || 0;
        const maxTStep = ((Number(CONFIG.oakhavenTurretTurnDegPerSec) || 42) * Math.PI / 180) * dt;
        const tDiff = shortestAngleDiff(curTAng, aimAng);
        state.oakhavenTurretAngle = Math.abs(tDiff) <= maxTStep ? aimAng : (curTAng + Math.sign(tDiff) * maxTStep);
        const alignedToShip = Math.abs(shortestAngleDiff(state.oakhavenTurretAngle, aimAng)) <= 0.30; // ~±17°
        if (distS <= 16.0) {
          state.oakhavenTurretFireCd = (Number(state.oakhavenTurretFireCd) || 0) - dt;
          if (alignedToShip && state.oakhavenTurretFireCd <= 0) {
            state.oakhavenTurretFireCd = Number(CONFIG.oakhavenTurretFireInterval) || 1.65;
            const fireAng = state.oakhavenTurretAngle;
            const sideIdx = state.oakhavenTurretBarrelSide ? 1 : 0;
            state.oakhavenTurretBarrelSide = sideIdx ? 0 : 1;
            if (sideIdx === 0) {
              state.oakhavenTurretRecoilL = 1.0;
              state.oakhavenTurretFlashL = 1.0;
            } else {
              state.oakhavenTurretRecoilR = 1.0;
              state.oakhavenTurretFlashR = 1.0;
            }
            const latOff = (sideIdx === 0 ? -0.19 : 0.19) * SHIP_GRID.tileW;
            const perpAng = fireAng + Math.PI * 0.5;
            if (!Array.isArray(state.stationBolts)) state.stationBolts = [];
            state.stationBolts.push({
              wx: OAKHAVEN_WORLD_CENTER.x + Math.cos(fireAng) * startR + Math.cos(perpAng) * latOff,
              wy: OAKHAVEN_WORLD_CENTER.y + Math.sin(fireAng) * startR + Math.sin(perpAng) * latOff,
              vx: Math.cos(fireAng) * bSpd,
              vy: Math.sin(fireAng) * bSpd,
              ang: fireAng,
              life: 3.0
            });
            AudioEngine.playStationCannon();
          }
        }
      }
      if (Array.isArray(state.stationBolts) && state.stationBolts.length > 0) {
        const sxN = Number(state.shipX) || 0;
        const syN = Number(state.shipY) || 0;
        for (let i = state.stationBolts.length - 1; i >= 0; i--) {
          const b = state.stationBolts[i];
          b.wx += b.vx * dt;
          b.wy += b.vy * dt;
          b.life -= dt;
          if (b.life <= 0) { state.stationBolts.splice(i, 1); continue; }
          const dShip = Math.hypot(b.wx - sxN, b.wy - syN);
          const shEff = getEffectiveShieldPower();
          const hitR = shEff > 0 && state.shieldHp > 0 ? 0.56 : 0.42;
          if (dShip <= hitR) {
            const rawD = Number(CONFIG.oakhavenTurretBoltDmg) || 7;
            if (shEff > 0 && state.shieldHp > 0) {
              const abs = Math.min(state.shieldHp, rawD);
              state.shieldHp = Math.max(0, state.shieldHp - abs);
              const bleed = rawD - abs;
              if (bleed > 0) state.hull = Math.max(0, state.hull - bleed);
              state.shieldFlash = 0.85;
              AudioEngine.playTone(260, 0.08, 'sine', 0.06, 150);
            } else {
              state.hull = Math.max(0, state.hull - rawD);
              state.shake = Math.max(state.shake || 0, 6);
              AudioEngine.playAsteroidCrack();
            }
            checkHullMilestones();
            checkGameOver();
            state.stationBolts.splice(i, 1);
          }
        }
      }
      // Floating Salvage Scrap drift & magnet-scoop pickup (ship OR EVA crewmate!)
      if (Array.isArray(state.scrapDrops) && state.scrapDrops.length > 0) {
        const shipPickR = Number(CONFIG.scrapPickupRadiusWorld) || 1.05;
        const sxP = Number(state.shipX) || 0;
        const syP = Number(state.shipY) || 0;
        let evaWx = null;
        let evaWy = null;
        if (state.crew && state.crew.eva) {
          const hA = Number(state.heading) || 0;
          const lx = state.crew.x - 0.50;
          const ly = (state.crew.y - 0.52) * (shipWalkAspect || (355 / 780));
          evaWx = sxP + lx * Math.cos(hA) - ly * Math.sin(hA);
          evaWy = syP + lx * Math.sin(hA) + ly * Math.cos(hA);
        }
        for (let i = state.scrapDrops.length - 1; i >= 0; i--) {
          const sc = state.scrapDrops[i];
          sc.wx += (sc.vx || 0) * dt;
          sc.wy += (sc.vy || 0) * dt;
          sc.vx = (sc.vx || 0) * Math.max(0, 1 - dt * 1.4);
          sc.vy = (sc.vy || 0) * Math.max(0, 1 - dt * 1.4);
          sc.life -= dt;
          if (sc.life <= 0) { state.scrapDrops.splice(i, 1); continue; }
          const dShip = Math.hypot(sc.wx - sxP, sc.wy - syP);
          const dEva = evaWx !== null ? Math.hypot(sc.wx - evaWx, sc.wy - evaWy) : Infinity;
          if (dShip <= shipPickR || dEva <= 0.65) {
            state.scrap = (Number(state.scrap) || 0) + (sc.amt || 1);
            AudioEngine.playChime([523.25, 659.25], 0.06, 0.05);
            state.scrapDrops.splice(i, 1);
            syncUI();
          }
        }
      }
    }

    const collarRate = 1 / Math.max(0.2, Number(CONFIG.collarAnimSec) || 0.9);
    const activePort = getActiveDockPort();
    if (state.dockPhase === 'docked') {
      state.shipX = activePort.shipX;
      state.shipY = activePort.shipY;
      state.vx = 0;
      state.vy = 0;
      state.velocity = 0;
      state.heading = activePort.heading;
      state.throttle = 0;
      state.throttleFloat = 0;
      state.helmSteer = 0;
      state.helmLeverFloat = 0;
      state.turnRateDegPerSec = 0;
      state.liveTurnRateDegPerSec = 0;
      state.turnLockDir = 0;
      state.helmPointerHeld = false;
      state.collarExtend = 1;
      if ((Number(state.dockUndockGrace) || 0) > 0) {
        state.dockUndockGrace = Math.max(0, (Number(state.dockUndockGrace) || 0) - dt);
      }
    } else if (state.dockPhase === 'undocking') {
      state.vx = 0;
      state.vy = 0;
      state.velocity = 0;
      state.throttle = 0;
      state.helmSteer = 0;
      state.turnRateDegPerSec = 0;
      state.liveTurnRateDegPerSec = 0;
      state.turnLockDir = 0;
      state.helmPointerHeld = false;
      state.dockUndockGrace = 0;
      state.collarExtend = Math.max(0, (Number(state.collarExtend) ?? 1) - collarRate * dt);
      if (state.collarExtend <= 0.001) {
        state.collarExtend = 0;
        state.dockPhase = 'free';
        addLog(`Undocked from ${CONFIG.originStation} (${activePort.id.toUpperCase()}) — helm unlocked!`, 'ok');
        AudioEngine.playChime([392, 523.25], 0.11, 0.06);
        syncUI();
      }
    } else if (state.dockPhase === 'docking') {
      // Thruster-driven Docking Autopilot: real angular RCS turning + real linear thruster approach & braking!
      const dx = activePort.shipX - (Number(state.shipX) || 0);
      const dy = activePort.shipY - (Number(state.shipY) || 0);
      const dist = Math.hypot(dx, dy);
      const hDiff = shortestAngleDiff(Number(state.heading) || 0, activePort.heading);

      // Physical rotational thrusters (fires real RCS puffs automatically via turnRateDegPerSec!)
      const maxTurnDeg = 26;
      const desTurnDeg = Math.max(-maxTurnDeg, Math.min(maxTurnDeg, (hDiff * 180 / Math.PI) * 1.35));
      state.turnRateDegPerSec = Math.abs(hDiff) > 0.015 ? desTurnDeg : 0;
      state.heading = normalizeAngleRad((Number(state.heading) || 0) + (state.turnRateDegPerSec * Math.PI / 180) * dt);

      // Physical linear maneuvering thrusters toward activePort with smooth braking deceleration curve
      const unitsPerSec = CONFIG.stationTravelSpanRatio / CONFIG.totalJourneySecondsAtCruise;
      const curVx = Number(state.vx) || 0;
      const curVy = Number(state.vy) || 0;
      const maxApproach = 0.55;
      const desSpeed = dist > 0.01 ? Math.min(maxApproach, dist * 0.72) : 0;
      const desVx = dist > 0.001 ? (dx / dist) * desSpeed : 0;
      const desVy = dist > 0.001 ? (dy / dist) * desSpeed : 0;
      const dvx = desVx - curVx;
      const dvy = desVy - curVy;
      const dvMag = Math.hypot(dvx, dvy);
      const maxAccel = 0.42 * dt; // deliberate, weighty thruster feel
      if (dvMag <= maxAccel) {
        state.vx = desVx;
        state.vy = desVy;
      } else {
        state.vx = curVx + (dvx / dvMag) * maxAccel;
        state.vy = curVy + (dvy / dvMag) * maxAccel;
      }
      state.velocity = Math.hypot(state.vx, state.vy);
      // Slight visual thruster plume cue while actively maneuvering
      state.throttle = dvMag > 0.02 ? Math.min(35, Math.round(dvMag * 90)) : 0;
      state.shipX = (Number(state.shipX) || 0) + state.vx * unitsPerSec * dt;
      state.shipY = (Number(state.shipY) || 0) + state.vy * unitsPerSec * dt;

      // Soft physical latch only once genuinely parked & aligned
      const aligned = dist < 0.03 && state.velocity < 0.05 && Math.abs(hDiff) < 0.028;
      if (aligned) {
        state.shipX = activePort.shipX;
        state.shipY = activePort.shipY;
        state.vx = 0;
        state.vy = 0;
        state.velocity = 0;
        state.heading = activePort.heading;
        state.throttle = 0;
        state.turnRateDegPerSec = 0;
        state.collarExtend = Math.min(1, (Number(state.collarExtend) || 0) + collarRate * dt);
        if (state.collarExtend >= 0.999) {
          state.collarExtend = 1;
          state.dockPhase = 'docked';
          state.dockUndockGrace = Number(CONFIG.dockUndockGraceSec) || 1.0;
          state.airlockTargetAtmo = 1; // equalize with pressurized station automatically on dock!
          addLog(`Docked at ${CONFIG.originStation} (${activePort.id.toUpperCase()}) — airlock unsealed.`, 'ok');
          AudioEngine.playChime([330, 440, 523.25], 0.12, 0.07);
          syncUI();
        }
      }
    } else {
      state.collarExtend = 0;
      const speedMult = getEffectiveSpeedMult();
      if (speedMult > 0) {
        const unitsPerSec = CONFIG.stationTravelSpanRatio / CONFIG.totalJourneySecondsAtCruise;
        state.shipX = (Number(state.shipX) || 0) + (Number(state.vx) || 0) * unitsPerSec * dt;
        state.shipY = (Number(state.shipY) || 0) + (Number(state.vy) || 0) * unitsPerSec * dt;
      }
    }
    const { dist: distToKestrel } = getDistAndBearingToDest();
    state.jump = Math.max(0, Math.min(100, (1 - distToKestrel / CONFIG.stationTravelSpanRatio) * 100));
    // Real 2D Euclidean proximity alert for the Kestrel asteroid ring (requires Sensors >= 1 pip, not GLITCH)
    const beltProx = getKestrelBeltProximity(Number(state.shipX) || 0, Number(state.shipY) || 0);
    if (beltProx.distOutsideOuter > (CONFIG.beltSensorRearmMarginWorld || 24.0)) {
      state.beltAlertArmed = true;
    }
    const sensorsReadyForBelt = sensorsOnline() && state.systems.sensors.power >= 1 && state.systems.sensors.fault !== 'glitch';
    if (state.beltAlertArmed && beltProx.distOutsideOuter <= (CONFIG.beltSensorWarnMarginWorld || 14.0) && sensorsReadyForBelt) {
      state.beltAlertArmed = false;
      state.enteredDenseBelt = true;
      addLog(`Sensors: Approaching dense asteroid ring around ${CONFIG.destStation}.`, 'warn');
      AudioEngine.playBeltProximityCue();
      syncUI();
    }
    if (!state.visitedKestrelLogged && distToKestrel <= (CONFIG.stationDockRadiusWorld || 1.85)) {
      state.visitedKestrelLogged = true;
      addLog(`Passing ${CONFIG.destStation} — open space ahead.`, 'ok');
    }
    if (state.waypoint) {
      const wpDist = Math.hypot(
        state.waypoint.x - (Number(state.shipX) || 0),
        state.waypoint.y - (Number(state.shipY) || 0)
      );
      if (!state.waypoint.arrived && wpDist <= (CONFIG.waypointArrivalRadiusWorld || 2.0)) {
        state.waypoint.arrived = true;
        addLog(`Arrived at ${state.waypoint.label}.`, 'ok');
        AudioEngine.playChime([523.25, 659.25], 0.14, 0.09);
        syncUI();
      }
    }
  } else {
    // Visual spark ambience for active faults on guests (no authoritative damage/alerts!)
    for (const k of sysKeys) {
      const f = state.systems[k].fault;
      if (f === 'surge' && Math.random() < dt * 9) spawnRoomBurst(k, 1, '#f7c163');
      else if (f === 'stall' && Math.random() < dt * 6) spawnRoomBurst(k, 1, '#ee6f57');
      else if (f === 'offline' && Math.random() < dt * 4) spawnRoomBurst(k, 1, '#7ee8d6');
      else if (f === 'glitch' && Math.random() < dt * 4) spawnRoomBurst(k, 1, '#6cb4ee');
    }
    const { dist: distToKestrel } = getDistAndBearingToDest();
    state.jump = Math.max(0, Math.min(100, (1 - distToKestrel / CONFIG.stationTravelSpanRatio) * 100));
  }

  // Crew movement along BFS doorway path (no diagonal clipping through walls) & auto sliding doors
  updateShipDoors(dt);
  updateWeaponsAndPulses(dt);
  const c = state.crew;
  const race = getCrewRace();
  const ignoreCol = !!race.ignorePropCollisions;
  const walkAspect = shipWalkAspect || (355 / 780);
  const speedNorm = (CONFIG.crewWalkSpeed || 0.22) * (Number(race.speedMult) || 1.0) * (c.eva ? 1.15 : 1.0); // slight boost on EVA thrusters
  const isDown = (Number(c.respawnTimer) || 0) > 0;
  const canManualWalk = state.mode === 'playing' && !isDown && !state.stationed && !state.mapMode;
  const mwX = canManualWalk ? ((walkKeys.d ? 1 : 0) - (walkKeys.a ? 1 : 0)) : 0;
  const mwY = canManualWalk ? ((walkKeys.s ? 1 : 0) - (walkKeys.w ? 1 : 0)) : 0;
  const hasManualInput = (mwX !== 0 || mwY !== 0);

  let movedThisFrame = false;
  let manualRoomChanged = false;
  const startCrewX = c.x;
  const startCrewY = c.y;

  if (hasManualInput) {
    let moveSpeedNorm = speedNorm;
    const moveAng = Math.atan2(mwY * walkAspect, mwX);
    if (!isBlasterActiveOnDeck()) {
      c.facingRad = moveAng;
    } else {
      // Gradual backpedal slow-down: 0% penalty at 45° off dead-back, scaling smoothly up to 30% slower straight backwards!
      const backAngleDiff = Math.abs(shortestAngleDiff(c.facingRad || 0, moveAng));
      const degFromBack = (Math.PI - backAngleDiff) * (180 / Math.PI);
      if (degFromBack < 45) {
        moveSpeedNorm *= 1 - 0.30 * (1 - degFromBack / 45);
      }
    }
    if (state.crewPath && state.crewPath.length > 0) state.crewPath.length = 0;
    const uLen = Math.hypot(mwX, mwY * walkAspect);
    const stepDist = moveSpeedNorm * dt;
    const stepX = mwX !== 0 ? (mwX / uLen) * stepDist : 0;
    const stepY = mwY !== 0 ? ((mwY * walkAspect) / uLen) * (stepDist / walkAspect) : 0;

    // Exact screen-space WASD with smooth wall sliding (Ooze ignores walls, doors, and consoles)
    const tryX = c.x + stepX;
    const tryY = c.y + stepY;
    if (isWalkableCrewNorm(tryX, tryY, ignoreCol)) {
      c.x = tryX;
      c.y = tryY;
      movedThisFrame = true;
    } else {
      if (stepX !== 0 && isWalkableCrewNorm(tryX, c.y, ignoreCol)) {
        c.x = tryX;
        movedThisFrame = true;
      } else if (stepX !== 0 && stepY === 0) {
        // Gentle doorway-corner bevel: if snagged on a door lip pressing L/R, nudge smoothly perpendicular
        const nudge = Math.abs(stepX) * 0.9;
        if (isWalkableCrewNorm(tryX, c.y - nudge / walkAspect, ignoreCol)) {
          c.x = tryX; c.y -= nudge / walkAspect; movedThisFrame = true;
        } else if (isWalkableCrewNorm(tryX, c.y + nudge / walkAspect, ignoreCol)) {
          c.x = tryX; c.y += nudge / walkAspect; movedThisFrame = true;
        }
      }
      if (stepY !== 0 && isWalkableCrewNorm(c.x, tryY, ignoreCol)) {
        c.y = tryY;
        movedThisFrame = true;
      } else if (stepY !== 0 && stepX === 0) {
        const nudge = Math.abs(stepY) * 0.9 * walkAspect;
        if (isWalkableCrewNorm(c.x - nudge, tryY, ignoreCol)) {
          c.x -= nudge; c.y = tryY; movedThisFrame = true;
        } else if (isWalkableCrewNorm(c.x + nudge, tryY, ignoreCol)) {
          c.x += nudge; c.y = tryY; movedThisFrame = true;
        }
      }
    }
    c.tx = c.x;
    c.ty = c.y;
    c.bob = 0;
    c.state = 'walk';
    setWasManualWalking(true);
    const nextRoom = findRoomContainingNorm(c.x, c.y);
    if (nextRoom && nextRoom !== c.targetRoom) {
      c.targetRoom = nextRoom;
      manualRoomChanged = true;
    }
    if (manualRoomChanged) syncUI();

    // Subtle EVA micro-thruster puffs behind crewmate while floating in open space
    if (c.eva && movedThisFrame && Math.random() < 0.45) {
      const swP = Math.max(1, lastShipGeom.shipW || 780);
      const shP = Math.max(1, lastShipGeom.shipH || 355);
      const px = lastShipGeom.sx + c.x * swP - (mwX / uLen) * 11;
      const py = lastShipGeom.sy + c.y * shP - ((mwY * walkAspect) / uLen) * 11;
      spawnParticle(px, py, -(mwX / uLen) * (28 + Math.random() * 24), -((mwY * walkAspect) / uLen) * (28 + Math.random() * 24), 0.22 + Math.random() * 0.16, 1.8 + Math.random() * 1.4, '#b8f2ff');
    }
  } else {
    if (wasManualWalking) {
      setWasManualWalking(false);
      c.tx = c.x;
      c.ty = c.y;
      const nextRoom = findRoomContainingNorm(c.x, c.y);
      if (nextRoom) c.targetRoom = nextRoom;
      c.state = 'idle';
      syncUI();
    }
  }

  let stepBudget = hasManualInput ? 0 : speedNorm * dt; // constant uniform shipW-units/s

  while (stepBudget > 0) {
    if (state.crewPath && state.crewPath.length > 0) {
      c.tx = state.crewPath[0].x;
      c.ty = state.crewPath[0].y;
    }
    const dx = c.tx - c.x;
    const dy = c.ty - c.y;
    const uDist = Math.hypot(dx, dy * walkAspect);
    if (uDist <= 1e-5) {
      c.x = c.tx;
      c.y = c.ty;
      if (state.crewPath && state.crewPath.length > 1) {
        state.crewPath.shift();
        c.tx = state.crewPath[0].x;
        c.ty = state.crewPath[0].y;
        continue;
      }
      break;
    }
    movedThisFrame = true;
    if (stepBudget >= uDist) {
      c.x = c.tx;
      c.y = c.ty;
      stepBudget -= uDist;
      if (state.crewPath && state.crewPath.length > 1) {
        state.crewPath.shift();
        c.tx = state.crewPath[0].x;
        c.ty = state.crewPath[0].y;
        continue;
      }
      break;
    } else {
      const frac = stepBudget / uDist;
      c.x += dx * frac;
      c.y += dy * frac;
      stepBudget = 0;
    }
  }

  // Unified tool draw/stow/swap (~0.24s draw, ~0.18s stow, ~0.16s empty-hand return) for Blaster, Wrench & Med Injector!
  const toolDrawDur = 0.24;
  const toolStowDur = 0.18;
  const handReturnDur = 0.16;
  const blasterEqNow = isBlasterActiveOnDeck();
  const eqItemNow = getEquippedItem();
  const rawEqId = (eqItemNow && (eqItemNow.id === 'blaster' || eqItemNow.id === 'wrench' || eqItemNow.id === 'injector'))
    ? eqItemNow.id
    : null;
  const targetToolId = (state.mode === 'playing' && !state.stationed && !state.mapMode && !isDown && (rawEqId !== 'blaster' || blasterEqNow))
    ? rawEqId
    : null;
  if (state.shownToolId === undefined) {
    state.shownToolId = targetToolId;
    state.toolDrawProg = targetToolId ? 1 : 0;
    state.handReturnProg = 1;
    state._stowingSounded = false;
  }
  if (state.stationed || state.mapMode || isDown) {
    state.shownToolId = null;
    state.toolDrawProg = 0;
    state.handReturnProg = 1;
    state._stowingSounded = false;
  } else if (state.shownToolId === targetToolId) {
    state._stowingSounded = false;
    if (targetToolId) {
      state.handReturnProg = 1;
      state.toolDrawProg = Math.min(1, (Number(state.toolDrawProg) || 0) + dt / toolDrawDur);
    } else {
      state.toolDrawProg = 0;
      if ((Number(state.handReturnProg) ?? 1) < 1) {
        state.handReturnProg = Math.min(1, (Number(state.handReturnProg) || 0) + dt / handReturnDur);
      }
    }
  } else {
    // Switching tools or holstering: stow current tool smoothly FIRST!
    if (state.shownToolId) {
      if (!state._stowingSounded) {
        state._stowingSounded = true;
        AudioEngine.playBlasterDraw(0.065);
      }
      state.toolDrawProg = Math.max(0, (Number(state.toolDrawProg) || 0) - dt / toolStowDur);
      if (state.toolDrawProg <= 0) {
        state.shownToolId = targetToolId;
        state._stowingSounded = false;
        if (targetToolId) {
          state.toolDrawProg = 0;
          state.handReturnProg = 1;
          AudioEngine.playBlasterDraw(0.092);
        } else {
          state.handReturnProg = 0; // start Phase 2 empty-hand return!
        }
      }
    } else {
      // Coming from empty hands: start drawing new tool immediately (picking up smoothly if hand was returning!)
      state.shownToolId = targetToolId;
      state._stowingSounded = false;
      state.toolDrawProg = Math.max(0, 1 - (Number(state.handReturnProg) ?? 1));
      state.handReturnProg = 1;
      AudioEngine.playBlasterDraw(0.092);
    }
  }
  state.wasBlasterEquipped = blasterEqNow;
  state.blasterDrawProg = state.shownToolId === 'blaster' ? (Number(state.toolDrawProg) || 0) : 0;
  state.blasterDrawTimer = (blasterEqNow && (state.shownToolId !== 'blaster' || (Number(state.toolDrawProg) || 0) < 0.999))
    ? Math.max(0.01, (1 - (Number(state.blasterDrawProg) || 0)) * toolDrawDur)
    : 0;
  if (state.blasterCooldown > 0) state.blasterCooldown = Math.max(0, state.blasterCooldown - dt);
  if (state.blasterRecoil > 0) state.blasterRecoil = Math.max(0, state.blasterRecoil - dt * 9.5);
  if (state.blasterFlash > 0) state.blasterFlash = Math.max(0, state.blasterFlash - dt * 14.0);

  // When stationed at a console, turn the crewmate cleanly to face it
  if (state.stationed && state.stationPropId) {
    const sp = getPropById(state.stationPropId);
    if (sp) {
      const r = getPropNormRect(sp);
      const pcx = (r.x0 + r.x1) * 0.5;
      const pcy = (r.y0 + r.y1) * 0.5;
      const targetAng = Math.atan2((pcy - c.y) * walkAspect, pcx - c.x);
      const diff = shortestAngleDiff(c.facingRad || 0, targetAng);
      c.facingRad = (c.facingRad || 0) + diff * Math.min(1, dt * 14);
    }
    c.walkCycle = 0;
  } else if ((blasterEqNow || (!hasManualInput && !movedThisFrame)) && !state.mapMode && c.aimClientX !== null && c.aimClientY !== null) {
    // Face the mouse cursor whenever holding the blaster OR standing still (smoothly avoids snapping on draw/holster!)
    const pt = screenToWorld(c.aimClientX, c.aimClientY);
    const crewPx = lastShipGeom.sx + lastShipGeom.shipW * c.x;
    const crewPy = lastShipGeom.sy + lastShipGeom.shipH * c.y;
    if (Math.hypot(pt.x - crewPx, pt.y - crewPy) > 2) {
      c.facingRad = Math.atan2(pt.y - crewPy, pt.x - crewPx);
    }
  } else if (!hasManualInput && movedThisFrame) {
    const mdx = c.x - startCrewX;
    const mdy = (c.y - startCrewY) * walkAspect;
    if (Math.hypot(mdx, mdy) > 1e-5) {
      c.facingRad = Math.atan2(mdy, mdx);
    }
  }
  // Compute natural close-range wrist/arm convergence angle (mirrored cleanly for left-handed players!)
  if (blasterEqNow && !state.stationed && !state.mapMode && c.aimClientX !== null && c.aimClientY !== null) {
    const pt = screenToWorld(c.aimClientX, c.aimClientY);
    const crewPx = lastShipGeom.sx + lastShipGeom.shipW * c.x;
    const crewPy = lastShipGeom.sy + lastShipGeom.shipH * c.y;
    const dxW = pt.x - crewPx;
    const dyW = pt.y - crewPy;
    const fAng = Number(c.facingRad) || 0;
    const cF = Math.cos(-fAng);
    const sF = Math.sin(-fAng);
    const locX = (dxW * cF - dyW * sF) / 1.22;
    const locY = (dxW * sF + dyW * cF) / 1.22;
    const handSign = gameSettings.handed === 'left' ? -1 : 1;
    const dcx = locX - 9.0;
    const dcy = (locY - handSign * 8.9) * handSign;
    const rawOff = Math.hypot(dcx, dcy) >= 12 ? Math.atan2(dcy, dcx) : 0;
    state.blasterAimOff = Math.max(-0.72, Math.min(0.32, rawOff));
  } else {
    state.blasterAimOff = 0;
  }

  // Smooth walking leg/arm cycle (zero position drift!)
  if (movedThisFrame && !state.stationed) {
    c.walkCycle = (Number(c.walkCycle) || 0) + dt * 13.5;
  } else {
    c.walkCycle = 0;
  }

  // Rapid fire while holding left-click with Pulse Blaster equipped On Deck (once drawn!)
  if (blasterEqNow && (Number(state.blasterDrawTimer) || 0) <= 0 && state.blasterFireHeld && state.blasterCooldown <= 0) {
    fireBlasterBolt();
  }

  // Update ship-local Pulse Blaster bolts (pass through rooms & open doors, spark on walls/closed doors/consoles)
  if (Array.isArray(state.blasterBolts) && state.blasterBolts.length > 0) {
    const boltSpd = 1.55; // shipW units/sec
    const sw = Math.max(1, lastShipGeom.shipW || 780);
    const sh = Math.max(1, lastShipGeom.shipH || 355);
    for (let i = state.blasterBolts.length - 1; i >= 0; i--) {
      const b = state.blasterBolts[i];
      b.life -= dt;
      if (b.life <= 0) {
        state.blasterBolts.splice(i, 1);
        continue;
      }
      const steps = 6;
      let hit = false;
      for (let s = 0; s < steps; s++) {
        const subDt = dt / steps;
        const prevX = b.nx;
        const prevY = b.ny;
        const nx = b.nx + b.vx * boltSpd * subDt;
        const ny = b.ny + (b.vy * boltSpd * subDt) / walkAspect;
        // Bot security bolt vs local player! (18 dmg — real threat!)
        if (b.bot && (Number(c.respawnTimer) || 0) <= 0) {
          const dMe = Math.hypot((nx - c.x) * sw, (ny - c.y) * sh);
          if (dMe <= 14.5) {
            applyCrewDamage(18, 'blaster', 'Security Bot');
            hit = true;
            break;
          }
        }
        // Player blaster vs Oakhaven interior Turret Control Core (5x5 CORE HUB upper-left: tx=7.1, ty=18.1)
        if (!b.remote && !b.bot && !b.eva && isDockedAtOakhaven() && (Number(state.turretCtrlHp) || 0) > 0 && (Number(state.oakhavenTurretHp) || 0) > 0) {
          const tcx = SHIP_GRID.originX + 7.1 * SHIP_GRID.tileW;
          const tcy = SHIP_GRID.originY + 18.1 * SHIP_GRID.tileH;
          if (Math.abs((nx - tcx) * sw) <= 19.0 && Math.abs((ny - tcy) * sh) <= 19.0) {
            const cDmg = Number(CONFIG.turretCtrlBlasterDmg) || 2;
            if (isGuest()) {
              sendShipCmd('blaster_hit', { kind: 'turret_ctrl', dmg: cDmg });
              AudioEngine.playTone(185, 0.09, 'sawtooth', 0.06, 100);
            } else {
              if (!state.oakhavenHostile) {
                state.oakhavenHostile = true;
                addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
                AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
              }
              state.turretCtrlHp = Math.max(0, (Number(state.turretCtrlHp) ?? 12) - cDmg);
              if (state.turretCtrlHp <= 0) {
                state.oakhavenTurretHp = 0;
                AudioEngine.playAsteroidCrack();
                addLog(`${CONFIG.originStation} Turret Control destroyed — dome turret DISABLED!`, 'ok');
                syncUI();
              } else {
                AudioEngine.playTone(185, 0.09, 'sawtooth', 0.06, 100);
              }
            }
            const htx = lastShipGeom.sx + tcx * sw;
            const hty = lastShipGeom.sy + tcy * sh;
            for (let k = 0; k < 10; k++) {
              const ang = Math.random() * Math.PI * 2;
              spawnParticle(htx, hty, Math.cos(ang) * 95, Math.sin(ang) * 95, 0.24, 2.3, k % 2 === 0 ? '#ff8b73' : '#f2b45a');
            }
            hit = true;
            break;
          }
        }
        // Player blaster vs Oakhaven Station Security Bots (works both on station AND when boarding ship!)
        if (!b.remote && !b.bot && !b.eva && Array.isArray(state.stationBots)) {
          let hitBot = null;
          for (let bi = 0; bi < state.stationBots.length; bi++) {
            const bt = state.stationBots[bi];
            if (!bt || bt.dead) continue;
            if (Math.hypot((nx - bt.x) * sw, (ny - bt.y) * sh) <= 15.0) { hitBot = bt; break; }
          }
          if (hitBot) {
            const bDmg = Number(CONFIG.blasterCrewDmg) || 16;
            if (isGuest()) {
              sendShipCmd('blaster_hit', { kind: 'bot', id: hitBot.id, dmg: bDmg });
              AudioEngine.playTone(175, 0.08, 'sawtooth', 0.06, 95);
            } else {
              if (!state.oakhavenHostile) {
                state.oakhavenHostile = true;
                addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
                AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
              }
              hitBot.hp = Math.max(0, hitBot.hp - bDmg);
              hitBot.hurtFlash = 1.0;
              if (hitBot.hp <= 0) {
                hitBot.dead = true;
                state.scrap = (Number(state.scrap) || 0) + 2;
                AudioEngine.playAsteroidCrack();
                addLog('Station Security Bot destroyed (+2 Scrap)!', 'ok');
                syncUI();
              } else {
                AudioEngine.playTone(175, 0.08, 'sawtooth', 0.06, 95);
              }
            }
            const hxB = lastShipGeom.sx + hitBot.x * sw;
            const hyB = lastShipGeom.sy + hitBot.y * sh;
            for (let k = 0; k < 8; k++) {
              const ang = Math.random() * Math.PI * 2;
              spawnParticle(hxB, hyB, Math.cos(ang) * 90, Math.sin(ang) * 90, 0.22, 2.2, k % 2 === 0 ? '#7ee8ff' : '#ffb37a');
            }
            hit = true;
            break;
          }
        }
        // Blaster PvP vs remote crewmates (when Host's Friendly Fire is ON)
        if (!b.remote && !b.bot && gameSettings.friendlyFire) {
          const peers = getRemoteCrewList();
          let hitPeer = null;
          for (let pIdx = 0; pIdx < peers.length; pIdx++) {
            const p = peers[pIdx];
            if (!p || p.down) continue;
            const dPx = Math.hypot((nx - p.x) * sw, (ny - p.y) * sh);
            if (dPx <= 14.5) { hitPeer = p; break; }
          }
          if (hitPeer) {
            sendCrewDamage(hitPeer.id, Number(CONFIG.blasterCrewDmg) || 16, 'blaster');
            const hx = lastShipGeom.sx + nx * sw;
            const hy = lastShipGeom.sy + ny * sh;
            for (let k = 0; k < 7; k++) {
              const ang = Math.atan2(-b.vy, -b.vx) + (Math.random() - 0.5) * 1.8;
              const spd = 45 + Math.random() * 95;
              spawnParticle(hx, hy, Math.cos(ang) * spd, Math.sin(ang) * spd, 0.2, 2.1, k % 2 === 0 ? '#ff8b73' : '#f7d082');
            }
            AudioEngine.playTone(165, 0.08, 'sawtooth', 0.06, 90);
            hit = true;
            break;
          }
        }
        let obs = { hit: false, door: null, prop: null };
        let evaHitColor = null;
        if (b.eva) {
          // EVA bolt vs ship exterior hull ellipse (excluding open airlock hatch zone)
          const hdx = (nx - 0.50) / 0.49;
          const hdy = (ny - 0.52) / 0.37;
          const inOpenHatch = nx >= SHIP_GRID.originX + 8 * SHIP_GRID.tileW && nx <= SHIP_GRID.originX + 9 * SHIP_GRID.tileW && ny >= SHIP_GRID.originY + 3.6 * SHIP_GRID.tileH;
          if (!inOpenHatch && (hdx * hdx + hdy * hdy) <= 1.0) {
            obs = { hit: true, door: null, prop: null };
            evaHitColor = '#f2b45a';
          } else if (!isDockedAtOakhaven()) {
            // EVA bolt vs Oakhaven Station shield & ring/hub armor in world space!
            const hAng = Number(state.heading) || 0;
            const cH = Math.cos(hAng);
            const sH = Math.sin(hAng);
            const locX = nx - 0.50;
            const locY = (ny - 0.52) * walkAspect;
            const bWx = (Number(state.shipX) || 0) + locX * cH - locY * sH;
            const bWy = (Number(state.shipY) || 0) + locX * sH + locY * cH;
            const oDist = Math.hypot(bWx - OAKHAVEN_WORLD_CENTER.x, bWy - OAKHAVEN_WORLD_CENTER.y);
            const oakShR = (OAKHAVEN_RING_OUTER_TILES + 1.15) * SHIP_GRID.tileW;
            const oakOutR = OAKHAVEN_RING_OUTER_TILES * SHIP_GRID.tileW;
            const oakInR = OAKHAVEN_RING_INNER_TILES * SHIP_GRID.tileW;
            const oakHubR = 3.85 * SHIP_GRID.tileW;
            const shDown = (Number(state.oakhavenShieldDownTimer) || 0) > 0;
            const shMax = Math.max(1, Number(state.oakhavenShieldMax) || Number(CONFIG.oakhavenShieldMax) || 28);
            const prevLocX = prevX - 0.50;
            const prevLocY = (prevY - 0.52) * walkAspect;
            const pWx = (Number(state.shipX) || 0) + prevLocX * cH - prevLocY * sH;
            const pWy = (Number(state.shipY) || 0) + prevLocX * sH + prevLocY * cH;
            const pDist = Math.hypot(pWx - OAKHAVEN_WORLD_CENTER.x, pWy - OAKHAVEN_WORLD_CENTER.y);
            if (!shDown && (Number(state.oakhavenShieldHp) ?? shMax) > 0 && pDist > oakShR * 0.96 && oDist <= oakShR) {
              obs = { hit: true, door: null, prop: null };
              evaHitColor = '#8ce0ff';
              if (!b.remote) {
                const hitAng = Math.atan2(bWy - OAKHAVEN_WORLD_CENTER.y, bWx - OAKHAVEN_WORLD_CENTER.x);
                if (isGuest()) {
                  sendShipCmd('blaster_hit', { kind: 'station_shield', dmg: 0.5, ang: hitAng });
                } else {
                  if (!state.oakhavenHostile) {
                    state.oakhavenHostile = true;
                    addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
                    AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
                  }
                  state.oakhavenShieldHp = Math.max(0, (Number(state.oakhavenShieldHp) ?? shMax) - 0.5);
                  state.oakhavenShieldFlash = 0.85;
                  state.oakhavenShieldHitAngle = hitAng;
                  if (state.oakhavenShieldHp <= 0) {
                    state.oakhavenShieldDownTimer = Number(CONFIG.oakhavenShieldDownSec) || 8.0;
                    addLog(`${CONFIG.originStation} shields DOWN! (${state.oakhavenShieldDownTimer.toFixed(0)}s reboot)`, 'warn');
                  }
                }
              }
            } else if ((oDist <= oakOutR && oDist >= oakInR) || oDist <= oakHubR) {
              obs = { hit: true, door: null, prop: null };
              evaHitColor = '#ffb37a';
              if (!b.remote) {
                if (isGuest()) {
                  sendShipCmd('blaster_hit', { kind: 'station_shield', dmg: 0 });
                } else if (!state.oakhavenHostile) {
                  state.oakhavenHostile = true;
                  addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
                  AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
                }
              }
            }
          }
          // EVA bolt vs asteroids (0.5 dmg per shot vs ship cannon's 1.0 dmg!)
          if (!obs.hit) {
            const hAngA = Number(state.heading) || 0;
            const cHA = Math.cos(hAngA);
            const sHA = Math.sin(hAngA);
            const locXA = nx - 0.50;
            const locYA = (ny - 0.52) * walkAspect;
            const aWx = (Number(state.shipX) || 0) + locXA * cHA - locYA * sHA;
            const aWy = (Number(state.shipY) || 0) + locXA * sHA + locYA * cHA;
            const wVx = b.vx * cHA - b.vy * sHA;
            const wVy = b.vx * sHA + b.vy * cHA;
            for (let j = asteroidField.length - 1; j >= 0; j--) {
              const rock = asteroidField[j];
              const rockRWorld = Math.max(0.028, (rock.r || 12) / sw);
              const hitR = rockRWorld + 0.022;
              const adx = aWx - rock.wx;
              const ady = aWy - rock.wy;
              if (adx * adx + ady * ady <= hitR * hitR) {
                obs = { hit: true, door: null, prop: null };
                const sz = rock.size || 2;
                if (rock.hp === undefined) {
                  rock.hp = sz === 1 ? 1 : sz === 2 ? 2 : sz === 3 ? 3 : 5;
                }
                const willBreak = (rock.hp - 0.5) <= 0;
                evaHitColor = willBreak ? '#ffd08a' : '#7ee8d6';
                if (!b.remote) {
                  if (isGuest()) {
                    sendShipCmd('blaster_hit', { kind: 'asteroid', wx: aWx, wy: aWy, vx: wVx, vy: wVy, dmg: 0.5 });
                    AudioEngine.playAsteroidCrack();
                  } else {
                    rock.hp -= 0.5;
                    AudioEngine.playAsteroidCrack();
                    if (rock.hp <= 0) {
                      const pLen = Math.hypot(wVx, wVy) || 1;
                      const fnx = wVx / pLen;
                      const fny = wVy / pLen;
                      asteroidField.splice(j, 1);
                      if (sz === 2) spawnAsteroidFragments(rock, [1, 1], fnx, fny);
                      else if (sz === 3) spawnAsteroidFragments(rock, [2, 1], fnx, fny);
                      else if (sz >= 4) spawnAsteroidFragments(rock, [2, 2], fnx, fny);
                      spawnScrapDrop(rock.wx, rock.wy, sz);
                    }
                  }
                }
                break;
              }
            }
          }
        } else {
          obs = checkBoltStepObstacle(prevX, prevY, nx, ny);
        }
        // Hostile bot bolts pass straight through WRECKED consoles (or non-system props like Helm/Crate) so Ooze can't hide forever!
        if (b.bot && obs.hit && obs.prop) {
          const pId = obs.prop.id;
          const pSt = obs.prop.station;
          if (pId === 'medbay' && state.cloneBayDisabled) obs = { hit: false, door: null, prop: null };
          else if (pId === 'nav' || pId === 'cargo_crate') obs = { hit: false, door: null, prop: null };
          else if (pSt && pSt !== 'nav' && state.systems[pSt] && (Number(state.systems[pSt].maint) || 0) <= 0) {
            obs = { hit: false, door: null, prop: null };
          }
        }
        if (obs.hit) {
          const hitDoor = obs.door;
          const hitProp = obs.prop;
          const hitSys = (gameSettings.friendlyFire && hitProp && hitProp.station && hitProp.station !== 'nav')
            ? state.systems[hitProp.station]
            : null;
          const botHitSys = !!(b.bot && hitProp && hitProp.station && hitProp.station !== 'nav' && state.systems[hitProp.station]);
          let damagedSomething = false;
          // Bot breaches CLOSED SHIP doors (NEVER its own station doors!)
          const canDmgDoor = !!(hitDoor && (b.bot ? hitDoor.faction !== 'station' : (hitDoor.faction === 'station' || gameSettings.friendlyFire)));
          if (!b.remote && canDmgDoor) {
            damagedSomething = true;
            const dDmg = b.bot ? 18 : (Number(CONFIG.blasterDoorDmg) || 25);
            if (!b.bot && isGuest()) {
              sendShipCmd('blaster_hit', { kind: 'door', id: hitDoor.id, dmg: dDmg });
              AudioEngine.playTone(210, 0.08, 'sawtooth', 0.06, 115);
            } else if (!isGuest()) {
              hitDoor.hp = Math.max(0, hitDoor.hp - dDmg);
              if (!b.bot && hitDoor.faction === 'station' && !state.oakhavenHostile) {
                state.oakhavenHostile = true;
                addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
                AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
              }
              if (hitDoor.hp <= 0 && !hitDoor.broken) {
                hitDoor.broken = true;
                hitDoor.open = 1;
                AudioEngine.playAsteroidCrack();
                addLog(b.bot ? 'Security Bot breached a ship door — jammed open!' : `${hitDoor.faction === 'station' ? 'Station' : 'Bulkhead'} door destroyed — jammed open!`, 'warn');
              } else {
                AudioEngine.playTone(210, 0.08, 'sawtooth', 0.06, 115);
              }
            }
          } else if (!b.remote && b.bot && hitProp && hitProp.id === 'medbay' && !state.cloneBayDisabled) {
            // Hostile bots shoot & disable the Clone Bay!
            damagedSomething = true;
            if (!isGuest()) {
              state.cloneBayHp = Math.max(0, (Number(state.cloneBayHp) ?? 100) - 18);
              AudioEngine.playTone(165, 0.09, 'sawtooth', 0.06, 95);
              if (state.cloneBayHp <= 0) {
                state.cloneBayDisabled = true;
                spawnRoomBurst('galley', 22, '#ff8b73');
                AudioEngine.playAsteroidCrack();
                addLog('Clone Bay DESTROYED — no cloning available!', 'bad');
                syncUI();
              }
            }
          } else if (!b.remote && ((!b.bot && hitSys) || botHitSys)) {
            damagedSomething = true;
            const dmg = b.bot ? 6.0 : (Number(CONFIG.blasterFriendlyFireMaintDmg) || 4.0);
            if (!b.bot && isGuest()) {
              sendShipCmd('blaster_hit', { kind: 'sys', id: hitProp.station, dmg });
              AudioEngine.playTone(170, 0.08, 'sawtooth', 0.06, 95);
            } else if (!isGuest()) {
              const res = applySystemBlasterDamage(hitProp.station, dmg);
              if (res.destroyed) {
                spawnRoomBurst(hitProp.station, 16, '#ff8b73');
                checkHullMilestones();
                checkGameOver();
              } else {
                AudioEngine.playTone(170, 0.08, 'sawtooth', 0.06, 95);
              }
            }
          }
          // Spawn impact sparks right ON the actual door face / contact point (never floating in mid-air!)
          let hitNormX = nx;
          let hitNormY = ny;
          if (hitDoor) {
            if (hitDoor.dir === 'v') hitNormX = hitDoor.nx;
            else hitNormY = hitDoor.ny;
          }
          const hx = lastShipGeom.sx + hitNormX * sw;
          const hy = lastShipGeom.sy + hitNormY * sh;
          const sparkCount = (hitDoor && hitDoor.broken) ? 14 : 6;
          for (let k = 0; k < sparkCount; k++) {
            const ang = Math.atan2(-b.vy, -b.vx) + (Math.random() - 0.5) * (hitDoor && hitDoor.broken ? 2.4 : 1.4);
            const spd = 40 + Math.random() * 105;
            const col = evaHitColor || (damagedSomething ? (k % 2 === 0 ? '#ff8b73' : '#f2b45a') : (k % 2 === 0 ? '#9ef0e4' : '#f2b45a'));
            spawnParticle(hx, hy, Math.cos(ang) * spd, Math.sin(ang) * spd, 0.16 + Math.random() * 0.18, 1.8 + Math.random() * 1.5, col);
          }
          if (!b.remote && !b.bot && !b.eva && !damagedSomething && !state.oakhavenHostile) {
            const isCollarDoor = !!(hitDoor && hitDoor.id === 'airlock_collar');
            const warnX = isCollarDoor ? c.x : hitNormX;
            const warnY = isCollarDoor ? c.y : Math.max(hitNormY, c.y);
            if (isGuest()) sendShipCmd('blaster_hit', { kind: 'warn_shot', x: warnX, y: warnY });
            else registerHarmlessShotWarning(warnX, warnY);
          }
          hit = true;
          break;
        }
        b.nx = nx;
        b.ny = ny;
      }
      if (hit) state.blasterBolts.splice(i, 1);
    }
  }

  // Oakhaven Station Security Bots AI (BFS pathfinding; rally across station & chase onto SS Marigold!)
  if (Array.isArray(state.stationBots)) {
    const swB = Math.max(1, lastShipGeom.shipW || 780);
    const shB = Math.max(1, lastShipGeom.shipH || 355);
    const peersB = getRemoteCrewList();
    const dockedBots = isDockedAtOakhaven();
    const hostileAll = !!state.oakhavenHostile;
    if (!hostileAll && !isGuest() && (Number(state.oakhavenWarnLevel) || 0) >= 1) {
      state.oakhavenWarnTimer = Math.max(0, (Number(state.oakhavenWarnTimer) || 0) - dt);
      if (state.oakhavenWarnTimer <= 0) {
        state.oakhavenWarnLevel = 0;
        addLog(`${CONFIG.originStation} Security lowered weapons — stay sharp.`, 'cozy');
        syncUI();
      }
    }
    const warnedAll = !hostileAll && (Number(state.oakhavenWarnLevel) || 0) >= 1;
    const localBlasterDrawn = isBlasterActiveOnDeck();
    for (let i = 0; i < state.stationBots.length; i++) {
      const bt = state.stationBots[i];
      if (!bt || bt.dead) continue;
      const botOnStation = isCrewInOakhaven(bt.x, bt.y);
      if (botOnStation && !dockedBots) continue; // stays hidden inside closed station when undocked
      if (bt.hurtFlash > 0) bt.hurtFlash = Math.max(0, bt.hurtFlash - dt * 3.0);
      // Track nearby crew who have a blaster drawn AND are actually in the bot's line of sight (not through walls!)
      let armedWatchTarget = null;
      let armedBestDist = 5.5;
      if (!hostileAll) {
        const botCanSee = (fx, fy, txEnd, tyEnd) => {
          const distPxR = Math.hypot((txEnd - fx) * swB, (tyEnd - fy) * shB);
          const stepsR = Math.max(8, Math.ceil(distPxR / 6));
          let lx = fx;
          let ly = fy;
          for (let rs = 1; rs <= stepsR; rs++) {
            const f = rs / stepsR;
            const tx = fx + (txEnd - fx) * f;
            const ty = fy + (tyEnd - fy) * f;
            if (findClosedDoorAtNorm(tx, ty)) return false;
            if (checkBoltStepObstacle(lx, ly, tx, ty).hit) return false;
            lx = tx;
            ly = ty;
          }
          return true;
        };
        const candDraw = [{ x: c.x, y: c.y, eva: !!c.eva, down: (Number(c.respawnTimer) || 0) > 0, armed: localBlasterDrawn }]
          .concat(peersB.map((p) => ({
            x: p.x, y: p.y, eva: !!p.eva, down: !!p.down,
            armed: p.equippedId === 'blaster' && !p.stationed && !p.down
          })));
        for (const p of candDraw) {
          if (!p || p.down || p.eva || !p.armed) continue;
          if (!dockedBots && isCrewInOakhaven(p.x, p.y)) continue;
          const dT = Math.hypot((p.x - bt.x) / SHIP_GRID.tileW, (p.y - bt.y) / SHIP_GRID.tileH);
          if (dT < armedBestDist && botCanSee(bt.x, bt.y, p.x, p.y)) { armedBestDist = dT; armedWatchTarget = p; }
        }
      }
      bt.alert = hostileAll || warnedAll || !!armedWatchTarget;
      // Snappy human-like reaction delays (staggered draw ~0.34–0.48s, staggered stow ~0.56–0.80s)
      // + 2-phase stow -> empty-hand return matching the player's cross-draw rig!
      const baseBotDelay = 0.34 + ((i * 0.037) % 0.14);
      const baseBotStowDelay = 0.56 + ((i * 0.053) % 0.24);
      const botHandReturnDur = 0.16;
      if (bt.drawProg === undefined) bt.drawProg = 0;
      if (bt.handReturnProg === undefined) bt.handReturnProg = 1;
      if (bt.alert) {
        bt.stowDelay = baseBotStowDelay;
        bt._stowSounded = false;
        const curDraw = Number(bt.drawProg) || 0;
        if (bt.drawDelay === undefined || (!bt._wasAlert && curDraw <= 0.05 && bt.handReturnProg >= 0.99)) {
          bt.drawDelay = baseBotDelay;
        } else if (!bt._wasAlert && curDraw > 0.05) {
          bt.drawDelay = 0; // already mid-stow or armed -> raise immediately
        }
        if (bt.drawDelay > 0) {
          bt.drawDelay = Math.max(0, bt.drawDelay - dt);
          // Finish any in-progress empty-hand return cleanly while reacting
          if (bt.handReturnProg < 1) {
            bt.handReturnProg = Math.min(1, bt.handReturnProg + dt / botHandReturnDur);
          }
        } else {
          if (bt.handReturnProg < 1) {
            bt.drawProg = Math.max(0, 1 - bt.handReturnProg);
            bt.handReturnProg = 1;
          }
          if ((Number(bt.drawProg) || 0) < 0.02) {
            AudioEngine.playBlasterDraw(0.06);
          }
          bt.drawProg = Math.min(1, (Number(bt.drawProg) || 0) + dt / 0.26);
        }
      } else {
        bt.drawDelay = baseBotDelay;
        const curDraw = Number(bt.drawProg) || 0;
        if (curDraw > 0) {
          if (bt.stowDelay === undefined || bt._wasAlert) {
            bt.stowDelay = baseBotStowDelay;
          }
          if (bt.stowDelay > 0) {
            bt.stowDelay = Math.max(0, bt.stowDelay - dt);
          } else {
            if (!bt._stowSounded) {
              bt._stowSounded = true;
              AudioEngine.playBlasterDraw(0.05);
            }
            const nextDraw = Math.max(0, curDraw - dt / 0.22);
            if (nextDraw <= 0.02) {
              bt.drawProg = 0;
              bt.handReturnProg = 0; // start Phase 2 empty-hand return with zero snap!
              bt._stowSounded = false;
            } else {
              bt.drawProg = nextDraw;
            }
          }
        } else {
          bt.stowDelay = baseBotStowDelay;
          bt._stowSounded = false;
          if (bt.handReturnProg < 1) {
            bt.handReturnProg = Math.min(1, bt.handReturnProg + dt / botHandReturnDur);
          }
        }
      }
      bt._wasAlert = bt.alert;
      // When hostile, rally from anywhere on the station OR chase players aboard SS Marigold!
      let target = null;
      let bestDistT = hostileAll ? 80 : 6.5;
      const cand = [{ x: c.x, y: c.y, eva: !!c.eva, down: (Number(c.respawnTimer) || 0) > 0 }].concat(peersB);
      for (const p of cand) {
        if (!p || p.down || p.eva) continue;
        if (!dockedBots && isCrewInOakhaven(p.x, p.y)) continue;
        if (!hostileAll && !isCrewInOakhaven(p.x, p.y) && !armedWatchTarget && !warnedAll) continue;
        const dT = Math.hypot((p.x - bt.x) / SHIP_GRID.tileW, (p.y - bt.y) / SHIP_GRID.tileH);
        if (dT < bestDistT) { bestDistT = dT; target = p; }
      }
      if (!hostileAll && armedWatchTarget) target = armedWatchTarget;
      // If hostile and ALL live players are dead (down), bots switch target straight to the Clone Bay!
      let targetIsCloneBay = false;
      if (!target && hostileAll && !state.cloneBayDisabled) {
        target = {
          x: SHIP_GRID.originX + 1.96 * SHIP_GRID.tileW,
          y: SHIP_GRID.originY + 0.56 * SHIP_GRID.tileH
        };
        bestDistT = Math.hypot((target.x - bt.x) / SHIP_GRID.tileW, (target.y - bt.y) / SHIP_GRID.tileH);
        targetIsCloneBay = true;
      }
      if (target) {
        const targetAng = Math.atan2((target.y - bt.y) * shB, (target.x - bt.x) * swB);
        if (hostileAll && !isGuest()) {
          // 1) Update BFS path first so we always know the EXACT doorway on our route!
          bt.pathTimer = (Number(bt.pathTimer) || 0) - dt;
          if (bt.pathTimer <= 0 || !bt.nextWp) {
            bt.pathTimer = 0.30;
            bt.nextWp = findBotNextWaypoint(bt.x, bt.y, target.x, target.y);
          }

          // 2) Dense ray-step LOS check (~every 4px) from BOTH bot center AND actual blaster muzzle!
          const targetProp = !targetIsCloneBay ? findPropAtNorm(target.x, target.y) : null;
          const rayClear = (fx, fy, txEnd, tyEnd) => {
            const distPxR = Math.hypot((txEnd - fx) * swB, (tyEnd - fy) * shB);
            const stepsR = Math.max(10, Math.ceil(distPxR / 4));
            let lx = fx;
            let ly = fy;
            for (let rs = 1; rs <= stepsR; rs++) {
              const f = rs / stepsR;
              const tx = fx + (txEnd - fx) * f;
              const ty = fy + (tyEnd - fy) * f;
              if (findClosedDoorAtNorm(tx, ty)) return false;
              const ob = checkBoltStepObstacle(lx, ly, tx, ty);
              if (ob.hit) {
                if (targetIsCloneBay && ob.prop && ob.prop.id === 'medbay') return true;
                if (targetProp && ob.prop && ob.prop.id === targetProp.id) return true;
                // Wrecked consoles don't block bot line of fire!
                if (ob.prop && ob.prop.station && ob.prop.station !== 'nav' && state.systems[ob.prop.station] && (Number(state.systems[ob.prop.station].maint) || 0) <= 0) {
                  lx = tx; ly = ty; continue;
                }
                return false;
              }
              lx = tx;
              ly = ty;
            }
            return true;
          };
          const hasCenterLOS = rayClear(bt.x, bt.y, target.x, target.y);
          const scB = 1.22;
          const mOffX = 12.0 * scB; // breech/mid-barrel so visible bolts travel cleanly into targets & doors
          const mOffY = 8.9 * scB;
          const cT = Math.cos(targetAng);
          const sT = Math.sin(targetAng);
          const testMx = bt.x + (cT * mOffX - sT * mOffY) / swB;
          const testMy = bt.y + (sT * mOffX + cT * mOffY) / shB;
          const distToTargetPx = Math.hypot((target.x - bt.x) * swB, (target.y - bt.y) * shB);
          const hasMuzzleLOS = hasCenterLOS
            && (distToTargetPx < 24 || (rayClear(bt.x, bt.y, testMx, testMy) && rayClear(testMx, testMy, target.x, target.y)));
          const hasLOS = hasCenterLOS && hasMuzzleLOS;

          // 3) If no LOS, check if the NEXT doorway along our BFS route is a closed SHIP door we can breach!
          let blockingShipDoor = null;
          if (!hasCenterLOS && bt.nextWp) {
            const dSteps = 20;
            for (let ds = 1; ds <= dSteps; ds++) {
              const f = ds / dSteps;
              const px = bt.x + (bt.nextWp.x - bt.x) * f;
              const py = bt.y + (bt.nextWp.y - bt.y) * f;
              const cd = findClosedDoorAtNorm(px, py);
              if (cd && cd.faction !== 'station') {
                blockingShipDoor = cd;
                break;
              }
            }
          }
          // Fallback only when BFS has no active waypoint (e.g. off-grid edge): nearest closed ship door closer to target
          if (!hasCenterLOS && !blockingShipDoor && !bt.nextWp) {
            let bestDd = 1.65;
            for (let di = 0; di < shipDoors.length; di++) {
              const dd = shipDoors[di];
              if (dd.faction === 'station' || dd.broken || dd.open >= 0.35) continue;
              const dToBot = Math.hypot((dd.nx - bt.x) / SHIP_GRID.tileW, (dd.ny - bt.y) / SHIP_GRID.tileH);
              const dBotToT = Math.hypot((target.x - bt.x) / SHIP_GRID.tileW, (target.y - bt.y) / SHIP_GRID.tileH);
              const dDoorToT = Math.hypot((target.x - dd.nx) / SHIP_GRID.tileW, (target.y - dd.ny) / SHIP_GRID.tileH);
              if (dToBot < bestDd && dDoorToT < dBotToT - 0.15) {
                bestDd = dToBot;
                blockingShipDoor = dd;
              }
            }
          }

          const isLowHp = bt.hp <= (bt.maxHp || 85) * 0.5;
          let moveAng = null;
          let mvSpd = 0.0;
          const doorDistTiles = blockingShipDoor
            ? Math.hypot((blockingShipDoor.nx - bt.x) / SHIP_GRID.tileW, (blockingShipDoor.ny - bt.y) / SHIP_GRID.tileH)
            : Infinity;
          // Walk squarely up to the door center first (<= 1.25 tiles & aligned along the doorway!) before firing real bolts!
          const perpAlignOk = blockingShipDoor
            ? (blockingShipDoor.dir === 'v'
              ? Math.abs(bt.y - blockingShipDoor.ny) <= SHIP_GRID.tileH * 0.30
              : Math.abs(bt.x - blockingShipDoor.nx) <= SHIP_GRID.tileW * 0.30)
            : false;
          const shootingDoor = !!(blockingShipDoor && doorDistTiles <= 1.25 && perpAlignOk);
          const standOffDist = targetIsCloneBay ? 1.6 : 2.0;
          if (isLowHp && hasLOS && !targetIsCloneBay && bestDistT <= 6.5) {
            // Low-HP tactical retreat & gentle lateral weave (below 50% HP)
            moveAng = targetAng + Math.PI + Math.sin(performance.now() * 0.0028 + i * 2.1) * 0.72;
            mvSpd = 0.09;
          } else if (blockingShipDoor && !shootingDoor) {
            // Walk straight to an aligned breach point right in front of the closed ship door!
            const standOffX = blockingShipDoor.dir === 'v' ? (bt.x < blockingShipDoor.nx ? -0.58 * SHIP_GRID.tileW : 0.58 * SHIP_GRID.tileW) : 0;
            const standOffY = blockingShipDoor.dir === 'h' ? (bt.y < blockingShipDoor.ny ? -0.58 * SHIP_GRID.tileH : 0.58 * SHIP_GRID.tileH) : 0;
            const aimX = blockingShipDoor.nx + standOffX;
            const aimY = blockingShipDoor.ny + standOffY;
            moveAng = Math.atan2((aimY - bt.y) * shB, (aimX - bt.x) * swB);
            mvSpd = 0.13;
          } else if (!shootingDoor && (!hasLOS || bestDistT > standOffDist)) {
            if (!hasCenterLOS && bt.nextWp) {
              moveAng = Math.atan2((bt.nextWp.y - bt.y) * shB, (bt.nextWp.x - bt.x) * swB);
              mvSpd = 0.13;
            } else {
              // Close straight in (flushes out players hugging console corners like Reactor!)
              moveAng = targetAng;
              mvSpd = 0.12;
            }
          }

          // Match bot model facing to what it is actually doing (breaching door, walking corridor, or engaging target!)
          if (shootingDoor && blockingShipDoor) {
            bt.facingRad = Math.atan2((blockingShipDoor.ny - bt.y) * shB, (blockingShipDoor.nx - bt.x) * swB);
          } else if (moveAng !== null && (!hasLOS || (blockingShipDoor && !shootingDoor))) {
            bt.facingRad = moveAng;
          } else {
            bt.facingRad = targetAng;
          }

          if (moveAng !== null && mvSpd > 0) {
            const stepX = Math.cos(moveAng) * mvSpd * dt;
            const stepY = (Math.sin(moveAng) * mvSpd * dt) / walkAspect;
            const tryX = bt.x + stepX;
            const tryY = bt.y + stepY;
            if (isLowHp && hasLOS && !targetIsCloneBay && bestDistT <= 6.5) {
              if (isWalkableCrewNorm(tryX, tryY, false)) { bt.x = tryX; bt.y = tryY; }
              else if (isWalkableCrewNorm(tryX, bt.y, false)) bt.x = tryX;
              else if (isWalkableCrewNorm(bt.x, tryY, false)) bt.y = tryY;
            } else {
              // Prevent walking straight through CLOSED ship doors OR solid consoles (so Ooze can't melt bots inside props!)
              const blockedAt = (px, py) => {
                const cd = findClosedDoorAtNorm(px, py);
                if (cd && cd.faction !== 'station') return true;
                return isBlockedBySolidProp(px, py);
              };
              if (!blockedAt(tryX, tryY)) {
                bt.x = tryX;
                bt.y = tryY;
              } else if (!blockedAt(tryX, bt.y)) {
                bt.x = tryX;
              } else if (!blockedAt(bt.x, tryY)) {
                bt.y = tryY;
              }
            }
            bt.walkCycle = (Number(bt.walkCycle) || 0) + dt * 11;
          } else {
            bt.walkCycle = 0;
          }
          bt.fireCd = (Number(bt.fireCd) || 0) - dt;
          const wantsBotFire = ((hasLOS && bestDistT <= 6.5) || shootingDoor) && (Number(bt.drawProg) || 0) >= 0.98;
          if (wantsBotFire && bt.fireCd <= 0) {
            bt.fireCd = 0.62;
            const aimPointX = shootingDoor ? blockingShipDoor.nx : target.x;
            const aimPointY = shootingDoor ? blockingShipDoor.ny : target.y;
            const aimAng = Math.atan2((aimPointY - bt.y) * shB, (aimPointX - bt.x) * swB);
            const cA = Math.cos(aimAng);
            const sA = Math.sin(aimAng);
            // Always fire a REAL visible laser bolt from the bot's right-hand blaster barrel aimed directly at the target!
            const rawMx = bt.x + (cA * mOffX - sA * mOffY) / swB;
            const rawMy = bt.y + (sA * mOffX + cA * mOffY) / shB;
            const boltAng = Math.atan2((aimPointY - rawMy) * shB, (aimPointX - rawMx) * swB);
            bt.facingRad = boltAng;
            const botBolt = {
              nx: rawMx,
              ny: rawMy,
              vx: Math.cos(boltAng),
              vy: Math.sin(boltAng),
              ang: boltAng,
              life: 0.9,
              maxLife: 0.9,
              bot: true
            };
            if (!Array.isArray(state.blasterBolts)) state.blasterBolts = [];
            state.blasterBolts.push(botBolt);
            broadcastBlasterBolt(botBolt);
            AudioEngine.playBlaster();
          }
        } else {
          bt.facingRad = targetAng;
        }
      } else {
        bt.walkCycle = 0;
      }
    }

    // Soft bot-to-bot separation so squads fan out naturally (~3 can share a tile, never pixel-stack!)
    if (!isGuest()) {
      const minSepPx = 24;
      for (let i = 0; i < state.stationBots.length; i++) {
        const a = state.stationBots[i];
        if (!a || a.dead) continue;
        for (let j = i + 1; j < state.stationBots.length; j++) {
          const b = state.stationBots[j];
          if (!b || b.dead) continue;
          const dxPx = (b.x - a.x) * swB;
          const dyPx = (b.y - a.y) * shB;
          const dPx = Math.hypot(dxPx, dyPx);
          if (dPx < minSepPx) {
            const ang = dPx > 0.01 ? Math.atan2(dyPx, dxPx) : (i * 1.9 + j * 1.1);
            const pushPx = Math.min(2.2, (minSepPx - dPx) * 0.35);
            const ox = (Math.cos(ang) * pushPx) / swB;
            const oy = (Math.sin(ang) * pushPx) / shB;
            if (isWalkableCrewNorm(a.x - ox, a.y - oy, false)) { a.x -= ox; a.y -= oy; }
            if (isWalkableCrewNorm(b.x + ox, b.y + oy, false)) { b.x += ox; b.y += oy; }
          }
        }
      }
    }
  }

  // EVA spacewalk entry/exit via AIRLOCK hatch when undocked!
  {
    const airX0 = SHIP_GRID.originX + 8 * SHIP_GRID.tileW;
    const airX1 = SHIP_GRID.originX + 9 * SHIP_GRID.tileW;
    const airTopY = SHIP_GRID.originY + 2 * SHIP_GRID.tileH;
    const airBotY = SHIP_GRID.originY + 4 * SHIP_GRID.tileH;
    const dockedNow = isDockedAtOakhaven();
    if (!dockedNow && !c.eva && c.y > airBotY && c.x >= airX0 && c.x <= airX1) {
      c.eva = true;
      addLog('Stepping out into open space — EVA thrusters active!', 'cozy');
      AudioEngine.playTone(180, 0.22, 'triangle', 0.07, 90);
      syncUI();
    } else if (c.eva && c.x >= airX0 && c.x <= airX1 && c.y >= airTopY && c.y <= airBotY - 0.015) {
      c.eva = false;
      c.targetRoom = 'airlock';
      addLog('Back inside Airlock — mag-boots engaged.', 'ok');
      AudioEngine.playTone(260, 0.14, 'sine', 0.06, 380);
      syncUI();
    } else if (dockedNow && c.eva && isCrewInOakhaven(c.x, c.y)) {
      c.eva = false;
      syncUI();
    }
  }

  // Safety recall: if the ship undocks while crew is inside Oakhaven Station (not EVA), return them to ship AIRLOCK
  if (!isDockedAtOakhaven() && !c.eva && isCrewInOakhaven(c.x, c.y)) {
    c.x = SHIP_GRID.originX + 8.5 * SHIP_GRID.tileW;
    c.y = SHIP_GRID.originY + 3.0 * SHIP_GRID.tileH;
    c.tx = c.x;
    c.ty = c.y;
    c.targetRoom = 'airlock';
    addLog('Airlock sealing on departure — returned to Airlock.', 'warn');
  }

  // Smooth, zoom-independent On-Deck / EVA camera follow (stored in unzoomed world px so zoom stays dead-centered!)
  {
    const W = (viewportWrap && viewportWrap.clientWidth) || 1280;
    const H = (viewportWrap && viewportWrap.clientHeight) || 800;
    let tgtFx = 0;
    let tgtFy = 0;
    const onDeck = state.mode === 'playing' && !state.stationed && !state.mapMode;
    const headingDownToStation = c.y > SHIP_GRID.originY + 3.55 * SHIP_GRID.tileH && c.x > SHIP_GRID.originX + 8.0 * SHIP_GRID.tileW;
    const insideStation = c.y > SHIP_GRID.originY + 4.0 * SHIP_GRID.tileH;
    if (onDeck && (c.eva || (isDockedAtOakhaven() && (insideStation || headingDownToStation)))) {
      const sw = lastShipGeom.shipW || 780;
      const sh = lastShipGeom.shipH || 355;
      const crewLocalX = lastShipGeom.sx + c.x * sw;
      const crewLocalY = lastShipGeom.sy + c.y * sh;
      tgtFx = W / 2 - crewLocalX;
      tgtFy = H / 2 - crewLocalY;
    }
    const alpha = Math.min(1, dt * 8.0);
    state.deckFollowX = (Number(state.deckFollowX) || 0) + (tgtFx - (Number(state.deckFollowX) || 0)) * alpha;
    state.deckFollowY = (Number(state.deckFollowY) || 0) + (tgtFy - (Number(state.deckFollowY) || 0)) * alpha;
    if (Math.abs(state.deckFollowX) < 0.25 && tgtFx === 0) state.deckFollowX = 0;
    if (Math.abs(state.deckFollowY) < 0.25 && tgtFy === 0) state.deckFollowY = 0;

    // Un-cheesable cursor-biased turret camera (hard-capped in ship-relative world space, stronger bias when zoomed in!)
    let tgtTx = 0;
    let tgtTy = 0;
    if (state.mode === 'playing' && !state.mapMode && state.stationed && state.stationPropId === 'weapons' && state.lastAimClientX !== undefined) {
      const zNow = Math.max(0.10, Number(state.zoom) || 0.16);
      const swRef = Math.max(1, lastShipGeom.shipW || 780);
      const dx = (Number(state.lastAimClientX) || W * 0.5) - W * 0.5;
      const dy = (Number(state.lastAimClientY) || H * 0.5) - H * 0.5;
      // Smoothly increase cursor bias as you zoom in (0.30 at far zoom -> 0.58 zoomed in!)
      const zoomBias = Math.max(0.30, Math.min(0.58, 0.25 + zNow * 0.35));
      // Hard max look radius in WORLD space (3.2 ship lengths from ship center — impossible to cheese infinitely!)
      const maxLookPx = 3.2 * swRef * zNow;
      let desX = Math.max(-W * 0.40, Math.min(W * 0.40, -dx * zoomBias));
      let desY = Math.max(-H * 0.40, Math.min(H * 0.40, -dy * zoomBias));
      const desLen = Math.hypot(desX, desY);
      if (desLen > maxLookPx) {
        desX = (desX / desLen) * maxLookPx;
        desY = (desY / desLen) * maxLookPx;
      }
      tgtTx = desX;
      tgtTy = desY;
    }
    const tAlpha = Math.min(1, dt * 6.5);
    state.turretCamX = (Number(state.turretCamX) || 0) + (tgtTx - (Number(state.turretCamX) || 0)) * tAlpha;
    state.turretCamY = (Number(state.turretCamY) || 0) + (tgtTy - (Number(state.turretCamY) || 0)) * tAlpha;
    if (Math.abs(state.turretCamX) < 0.25 && tgtTx === 0) state.turretCamX = 0;
    if (Math.abs(state.turretCamY) < 0.25 && tgtTy === 0) state.turretCamY = 0;
  }

  // Crew combat timers, respawn, and Ooze passive acid contact damage
  if (c.hurtFlash > 0) c.hurtFlash = Math.max(0, c.hurtFlash - dt * 2.8);
  if (c.respawnGrace > 0) c.respawnGrace = Math.max(0, c.respawnGrace - dt);
  if (c.meleeCooldown > 0) c.meleeCooldown = Math.max(0, c.meleeCooldown - dt);
  if (c.acidLogCd > 0) c.acidLogCd = Math.max(0, c.acidLogCd - dt);
  // Game Over if Clone Bay is disabled while ALL players are dead!
  if (!isGuest() && state.mode === 'playing' && state.cloneBayDisabled) {
    const meDown = (Number(c.respawnTimer) || 0) > 0;
    const peersDead = getRemoteCrewList().every((p) => !p || p.down);
    if (meDown && peersDead) {
      state.gameOverReason = 'crew';
      state.mode = 'gameover';
      showGameOverModal();
      syncUI();
      return;
    }
  }

  if ((Number(c.respawnTimer) || 0) > 0) {
    if (!state.cloneBayDisabled) {
      const prevSec = Math.ceil(c.respawnTimer);
      c.respawnTimer = Math.max(0, c.respawnTimer - dt);
      if (Math.ceil(c.respawnTimer) !== prevSec) syncUI();
    }
    if (c.respawnTimer <= 0 && !state.cloneBayDisabled) {
      c.maxHp = getCrewMaxHp(c.race);
      c.hp = c.maxHp;
      c.x = SHIP_GRID.originX + 1.96 * SHIP_GRID.tileW;
      c.y = SHIP_GRID.originY + 1.15 * SHIP_GRID.tileH;
      c.tx = c.x;
      c.ty = c.y;
      c.eva = false;
      c.targetRoom = 'galley';
      c.respawnGrace = 2.0; // 2s spawn-protection grace window against spawn camping!
      addLog('Cloned back aboard at the Clone Bay.', 'ok');
      syncUI();
    }
  } else {
    // Passive Medbay / Clone Bay healing when standing nearby
    const medProp = getPropById('medbay');
    if (medProp && !c.eva) {
      const mDist = Math.hypot(
        (c.x - (SHIP_GRID.originX + medProp.tx * SHIP_GRID.tileW)) / SHIP_GRID.tileW,
        (c.y - (SHIP_GRID.originY + medProp.ty * SHIP_GRID.tileH)) / SHIP_GRID.tileH
      );
      const maxHpM = Math.max(1, Number(c.maxHp) || 100);
      if (mDist <= 1.25 && !state.cloneBayDisabled && (Number(c.hp) ?? maxHpM) < maxHpM) {
        c.hp = Math.min(maxHpM, (Number(c.hp) ?? 0) + (Number(CONFIG.medbayHealPerSec) || 12) * dt);
      }
    }
    // Auto-close Storage Crate / Kiosk UI if player walks away
    if (state.cargoOpen && state.nearbyPropId !== 'cargo_crate') {
      state.cargoOpen = false;
      syncUI();
    }
    if (state.kioskOpen && !isNearOakhavenKiosk(c.x, c.y)) {
      state.kioskOpen = false;
      syncUI();
    }
  }
  if ((Number(c.respawnTimer) || 0) <= 0) {
    const myRace = getCrewRace(c.race);
    const acidDps = Number(myRace.contactDamagePerSec) || 0;
    if (acidDps > 0) {
      const sw = Math.max(1, lastShipGeom.shipW || 780);
      const sh = Math.max(1, lastShipGeom.shipH || 355);
      // Co-op PvP crewmates (only when Friendly Fire is ON)
      if (gameSettings.friendlyFire) {
        const peers = getRemoteCrewList();
        for (let i = 0; i < peers.length; i++) {
          const p = peers[i];
          if (!p || p.down) continue;
          if (Math.hypot((c.x - p.x) * sw, (c.y - p.y) * sh) <= 22) {
            sendCrewDamage(p.id, acidDps * dt, 'acid');
            if (Math.random() < dt * 8) {
              spawnParticle(lastShipGeom.sx + p.x * sw, lastShipGeom.sy + p.y * sh, (Math.random() - 0.5) * 45, -20 - Math.random() * 35, 0.28, 2.3, '#4be3a6');
            }
          }
        }
      }
      // Hostile station security bots, doors & Turret Control Core (never starts a fight on calm/friendly targets!)
      const guestMode = isGuest();
      let sendGuestTick = false;
      if (guestMode) {
        c.acidBotTick = (Number(c.acidBotTick) || 0) + dt;
        if (c.acidBotTick >= 0.25) {
          c.acidBotTick = 0;
          sendGuestTick = true;
        }
      }
      const dockedAcid = isDockedAtOakhaven();
      if (state.oakhavenHostile && Array.isArray(state.stationBots)) {
        for (let bi = 0; bi < state.stationBots.length; bi++) {
          const bt = state.stationBots[bi];
          if (!bt || bt.dead) continue;
          if (!dockedAcid && isCrewInOakhaven(bt.x, bt.y)) continue;
          if (Math.hypot((c.x - bt.x) * sw, (c.y - bt.y) * sh) <= 22) {
            if (guestMode) {
              if (sendGuestTick) sendShipCmd('blaster_hit', { kind: 'bot', id: bt.id, dmg: acidDps * 0.25 });
            } else {
              bt.hp = Math.max(0, bt.hp - acidDps * dt);
              bt.hurtFlash = Math.min(1, Math.max(Number(bt.hurtFlash) || 0, 0.55));
              if (bt.hp <= 0) {
                bt.dead = true;
                state.scrap = (Number(state.scrap) || 0) + 2;
                AudioEngine.playAsteroidCrack();
                addLog('Security Bot dissolved by acid contact (+2 Scrap)!', 'ok');
                syncUI();
              }
            }
            if (Math.random() < dt * 10) {
              spawnParticle(lastShipGeom.sx + bt.x * sw, lastShipGeom.sy + bt.y * sh, (Math.random() - 0.5) * 50, -18 - Math.random() * 38, 0.3, 2.4, '#4be3a6');
            }
          }
        }
      }
      // Doors: hostile station doors OR ship doors (when Friendly Fire is ON)
      for (let di = 0; di < shipDoors.length; di++) {
        const d = shipDoors[di];
        if (!d || d.broken || d.open >= 0.35) continue;
        const canAcidDoor = d.faction === 'station' ? !!state.oakhavenHostile : !!gameSettings.friendlyFire;
        if (!canAcidDoor) continue;
        if (d.faction === 'station' && !dockedAcid) continue;
        const nearDoor = d.dir === 'v'
          ? (Math.abs(c.x - d.nx) <= 0.028 && Math.abs(c.y - d.ny) <= SHIP_GRID.tileH * 0.48)
          : (Math.abs(c.y - d.ny) <= 0.052 && Math.abs(c.x - d.nx) <= SHIP_GRID.tileW * 0.48);
        if (!nearDoor) continue;
        if (guestMode) {
          if (sendGuestTick) sendShipCmd('blaster_hit', { kind: 'door', id: d.id, dmg: acidDps * 0.25 });
        } else {
          d.hp = Math.max(0, d.hp - acidDps * dt);
          if (d.hp <= 0 && !d.broken) {
            d.broken = true;
            d.open = 1;
            AudioEngine.playAsteroidCrack();
            addLog(`${d.faction === 'station' ? 'Station' : 'Bulkhead'} door melted open by acid!`, 'warn');
            syncUI();
          }
        }
        if (Math.random() < dt * 10) {
          spawnParticle(lastShipGeom.sx + d.nx * sw, lastShipGeom.sy + d.ny * sh, (Math.random() - 0.5) * 48, -18 - Math.random() * 34, 0.28, 2.3, '#4be3a6');
        }
      }
      // Oakhaven Core Hub Turret Control Core (hostile only!)
      if (state.oakhavenHostile && dockedAcid && (Number(state.turretCtrlHp) || 0) > 0 && (Number(state.oakhavenTurretHp) || 0) > 0) {
        const tcx = SHIP_GRID.originX + 7.1 * SHIP_GRID.tileW;
        const tcy = SHIP_GRID.originY + 18.1 * SHIP_GRID.tileH;
        if (Math.hypot((c.x - tcx) * sw, (c.y - tcy) * sh) <= 36) {
          if (guestMode) {
            if (sendGuestTick) sendShipCmd('blaster_hit', { kind: 'turret_ctrl', dmg: acidDps * 0.25 });
          } else {
            state.turretCtrlHp = Math.max(0, (Number(state.turretCtrlHp) ?? 12) - acidDps * dt);
            if (state.turretCtrlHp <= 0) {
              state.oakhavenTurretHp = 0;
              AudioEngine.playAsteroidCrack();
              addLog(`${CONFIG.originStation} Turret Control dissolved by acid — dome turret DISABLED!`, 'ok');
              syncUI();
            }
          }
          if (Math.random() < dt * 12) {
            spawnParticle(lastShipGeom.sx + tcx * sw, lastShipGeom.sy + tcy * sh, (Math.random() - 0.5) * 52, -20 - Math.random() * 36, 0.3, 2.5, '#4be3a6');
          }
        }
      }
    }
  }

  // Update nearest interactable console/object strictly by proximity
  const prevNear = state.nearbyPropId || null;
  const nearProp = getNearbyInteractable(c.x, c.y);
  const nextNear = nearProp ? nearProp.id : null;
  if (nextNear !== prevNear) {
    state.nearbyPropId = nextNear;
    syncUI();
  }

  // Active Deck Wrench repair (left-click hold near a worn/faulted console or damaged/broken door)
  if (state.wrenchTickCd > 0) state.wrenchTickCd = Math.max(0, state.wrenchTickCd - dt);
  const usingWrench = isWrenchActiveOnDeck() && !!state.wrenchActive;
  let wrenchRepaired = false;
  if (usingWrench) {
    const sw = Math.max(1, lastShipGeom.shipW || 780);
    const sh = Math.max(1, lastShipGeom.shipH || 355);
    const nearConsole = state.nearbyPropId ? getPropById(state.nearbyPropId) : null;
    const nearSys = (nearConsole && nearConsole.station && nearConsole.station !== 'nav') ? state.systems[nearConsole.station] : null;
    const consoleNeedsWork = !!(nearSys && (nearSys.fault !== null || nearSys.maint < 99.95));
    const nearDoor = !consoleNeedsWork ? getNearbyDamagedDoor(c.x, c.y) : null;

    if (consoleNeedsWork) {
      wrenchRepaired = true;
      const r = getPropNormRect(nearConsole);
      const pcx = (r.x0 + r.x1) * 0.5;
      const pcy = (r.y0 + r.y1) * 0.5;
      c.facingRad = Math.atan2((pcy - c.y) * walkAspect, pcx - c.x);
      state.wrenchSwing = (Number(state.wrenchSwing) || 0) + dt * 16;
      const sxPt = lastShipGeom.sx + pcx * sw;
      const syPt = lastShipGeom.sy + pcy * sh;
      if (nearSys.fault !== null) {
        if (state.components < CONFIG.repairCost) {
          state.wrenchActive = false;
          flashNoComponents();
        } else if (isGuest()) {
          sendShipCmd('wrench_repair', { kind: 'fault', id: nearConsole.station, dt });
          if (Math.random() < dt * 10) spawnParticle(sxPt + (Math.random() - 0.5) * 18, syPt + (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 60, -25 - Math.random() * 40, 0.22, 2.2, '#f7d082');
          if (state.wrenchTickCd <= 0) {
            state.wrenchTickCd = 0.22;
            AudioEngine.playRepairTick();
          }
        } else {
          const repairSpeed = 0.40 + (state.systems.reactor.fault === null ? 0.16 : 0);
          nearSys.repair = Math.min(1, nearSys.repair + repairSpeed * dt);
          if (Math.random() < dt * 10) spawnParticle(sxPt + (Math.random() - 0.5) * 18, syPt + (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 60, -25 - Math.random() * 40, 0.22, 2.2, '#f7d082');
          if (state.wrenchTickCd <= 0) {
            state.wrenchTickCd = 0.22;
            AudioEngine.playRepairTick();
          }
          if (nearSys.repair >= 1) {
            const oldFault = nearSys.fault;
            state.components = Math.max(0, state.components - CONFIG.repairCost);
            nearSys.fault = null;
            nearSys.repair = 0;
            nearSys.maint = Math.min(100, nearSys.maint + CONFIG.faultMaintBoost);
            state.repairsDone++;
            spawnRoomBurst(nearConsole.station, 14, '#79e0ce');
            addLog(`Patched ${nearSys.name} (${oldFault}) with Deck Wrench · −${CONFIG.repairCost} part${CONFIG.repairCost === 1 ? '' : 's'}.`, 'ok');
            if (nearConsole.station === 'sensors') setAsteroids(asteroids.filter(a => !a.ghost));
            if (state.components === 0) {
              addLog('No repair components left! Hold Shields or jump for salvage.', 'warn');
            }
            if (activeFaultCount() === 0 && !state.incomingAsteroid) {
              clearAlertState();
              addLog(RELIEF_LINES[Math.floor(Math.random() * RELIEF_LINES.length)], 'cozy');
              AudioEngine.playChime([392, 493.9, 587.3], 0.13, 0.07);
            } else {
              AudioEngine.playChime([440, 554.4], 0.11, 0.06);
            }
            syncUI();
          }
        }
      } else if (isGuest()) {
        sendShipCmd('wrench_repair', { kind: 'maint', id: nearConsole.station, dt });
        if (Math.random() < dt * 9) spawnParticle(sxPt + (Math.random() - 0.5) * 18, syPt + (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 50, -20 - Math.random() * 35, 0.20, 2.0, '#f2b45a');
        if (state.wrenchTickCd <= 0) {
          state.wrenchTickCd = 0.24;
          AudioEngine.playRepairTick();
        }
      } else {
        nearSys.maint = Math.min(100, nearSys.maint + (Number(CONFIG.wrenchRepairMaintPerSec) || 20) * dt);
        if (Math.random() < dt * 9) spawnParticle(sxPt + (Math.random() - 0.5) * 18, syPt + (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 50, -20 - Math.random() * 35, 0.20, 2.0, '#f2b45a');
        if (state.wrenchTickCd <= 0) {
          state.wrenchTickCd = 0.24;
          AudioEngine.playRepairTick();
        }
      }
    } else if (nearDoor) {
      wrenchRepaired = true;
      c.facingRad = Math.atan2((nearDoor.ny - c.y) * walkAspect, nearDoor.nx - c.x);
      state.wrenchSwing = (Number(state.wrenchSwing) || 0) + dt * 16;
      const sxPt = lastShipGeom.sx + nearDoor.nx * sw;
      const syPt = lastShipGeom.sy + nearDoor.ny * sh;
      if (isGuest()) {
        sendShipCmd('wrench_repair', { kind: 'door', id: nearDoor.id, dt });
      } else {
        nearDoor.hp = Math.min(nearDoor.maxHp, nearDoor.hp + (Number(CONFIG.wrenchRepairDoorHpPerSec) || 34) * dt);
        if (nearDoor.broken && nearDoor.hp >= nearDoor.maxHp * 0.5) {
          nearDoor.broken = false;
          AudioEngine.playChime([440, 587.3], 0.10, 0.06);
          addLog('Bulkhead door repaired and back online.', 'ok');
        }
      }
      if (Math.random() < dt * 9) spawnParticle(sxPt + (Math.random() - 0.5) * 10, syPt + (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 55, -20 - Math.random() * 35, 0.20, 2.0, '#79e0ce');
      if (state.wrenchTickCd <= 0) {
        state.wrenchTickCd = 0.24;
        AudioEngine.playRepairTick();
      }
    } else {
      state.wrenchSwing = (Number(state.wrenchSwing) || 0) + dt * 12;
    }
  } else {
    state.wrenchSwing = 0;
  }

  if (movedThisFrame || hasManualInput) {
    c.bob = 0; // straight, steady walking — no wave/wobble offset
    c.state = wrenchRepaired ? 'repair' : 'walk';
  } else if (wrenchRepaired) {
    c.bob = 0;
    c.state = 'repair';
  } else if (c.actionTimer > 0) {
    c.actionTimer -= dt;
    c.state = 'sip';
    c.bob = 0;
  } else {
    if (state.crewPath) state.crewPath.length = 0;
    c.x = c.tx;
    c.y = c.ty;
    c.state = 'idle';
    c.bob = 0;
  }

  // Periodic phantom/ghost asteroid reports & faults (host/solo authoritative)
  if (!guestMode) {
    if (state.systems.sensors.fault !== null) {
      state.sensorGhostTimer -= dt;
      if (state.sensorGhostTimer <= 0) {
        triggerSensorGhost();
        const gSpan = Math.max(0.5, CONFIG.sensorGhostIntervalMax - CONFIG.sensorGhostIntervalMin);
        state.sensorGhostTimer = CONFIG.sensorGhostIntervalMin + Math.random() * gSpan;
      }
    }

    if (!inCrisis) {
      state.faultCheckTimer -= dt;
      if (state.faultCheckTimer <= 0) {
        state.faultCheckTimer = CONFIG.faultCheckCooldown;
        triggerMaintenanceFault();
      }
      state.cruiseLogTimer -= dt;
      if (state.cruiseLogTimer <= 0) {
        state.cruiseLogTimer = CONFIG.flavorLogCooldownMin + Math.random() * Math.max(0, CONFIG.flavorLogCooldownMax - CONFIG.flavorLogCooldownMin);
        addLog(CRUISE_LINES[Math.floor(Math.random() * CRUISE_LINES.length)]);
      }
    }
  }
}


function performCrewMelee() {
  if (!state || !state.crew || state.mode !== 'playing' || state.stationed || state.mapMode) return false;
  const c = state.crew;
  if ((Number(c.respawnTimer) || 0) > 0 || (Number(c.meleeCooldown) || 0) > 0) return false;
  const sw = Math.max(1, lastShipGeom.shipW || 780);
  const sh = Math.max(1, lastShipGeom.shipH || 355);
  const ang = Number(c.facingRad) || 0;
  const fx = Math.cos(ang);
  const fy = Math.sin(ang);
  const myRace = getCrewRace(c.race);
  const baseDmg = Number(CONFIG.crewMeleeDmg) || 14;
  const dmg = baseDmg * (Number(myRace.meleeDmgMult) || 1.0);
  c.meleeCooldown = 0.42;
  state.wrenchSwing = (Number(state.wrenchSwing) || 0) + 2.4;

  // Quick swipe arc spark right in front of the player
  const ax = lastShipGeom.sx + c.x * sw + fx * 20;
  const ay = lastShipGeom.sy + c.y * sh + fy * 20;
  for (let k = 0; k < 5; k++) {
    const spread = (k - 2) * 0.26;
    spawnParticle(ax, ay, Math.cos(ang + spread) * 75, Math.sin(ang + spread) * 75, 0.14, 2.0, myRace.id === 'chitin' ? '#e08d58' : '#f7d082');
  }
  AudioEngine.playTone(myRace.id === 'chitin' ? 280 : 210, 0.06, 'triangle', 0.06, 95);

  if (gameSettings.friendlyFire) {
    const peers = getRemoteCrewList();
    for (let i = 0; i < peers.length; i++) {
      const p = peers[i];
      if (!p || p.down) continue;
      const dx = (p.x - c.x) * sw;
      const dy = (p.y - c.y) * sh;
      const dist = Math.hypot(dx, dy);
      if (dist <= 38) {
        sendCrewDamage(p.id, dmg, 'melee');
      }
    }
  }
  return true;
}

function fireBlasterBolt() {
  if (!state || !isBlasterActiveOnDeck()) return false;
  if ((Number(state.blasterDrawTimer) || 0) > 0) return false;
  if (state.blasterCooldown > 0) return false;
  const c = state.crew;
  const sw = Math.max(1, lastShipGeom.shipW || 780);
  const sh = Math.max(1, lastShipGeom.shipH || 355);
  const ang = Number(c.facingRad) || 0;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  // Match rendered pivoted hand + rotated barrel tip in drawCrewmate() (scale 1.22, mirrored for lefty!)
  const scale = 1.22;
  const handSign = gameSettings.handed === 'left' ? -1 : 1;
  const aimOff = Math.max(-0.72, Math.min(0.32, Number(state.blasterAimOff) || 0));
  const armPivotAng = aimOff * 0.45;
  const gripLocX = 0.4 + Math.cos(armPivotAng) * 8.6;
  const gripLocY = 8.9 + Math.sin(armPivotAng) * 8.6;
  const lx = (gripLocX + Math.cos(aimOff) * 8.0) * scale;
  const ly = handSign * (gripLocY + Math.sin(aimOff) * 8.0) * scale;
  const mx = c.x + (cosA * lx - sinA * ly) / sw;
  const my = c.y + (sinA * lx + cosA * ly) / sh;
  // Prevent poking the blaster muzzle through a closed door, wall, or prop!
  let spawnX = mx;
  let spawnY = my;
  const raySteps = 8;
  let px = c.x;
  let py = c.y;
  let muzzleBlocked = false;
  let blockedObs = null;
  for (let rs = 1; !c.eva && rs <= raySteps; rs++) {
    const t = rs / raySteps;
    const rx = c.x + (mx - c.x) * t;
    const ry = c.y + (my - c.y) * t;
    const obs = checkBoltStepObstacle(px, py, rx, ry);
    if (obs.hit) {
      muzzleBlocked = true;
      blockedObs = obs;
      spawnX = px;
      spawnY = py;
      break;
    }
    px = rx;
    py = ry;
  }
  if (!Array.isArray(state.blasterBolts)) state.blasterBolts = [];
  if (muzzleBlocked && blockedObs && !c.eva) {
    // Immediate point-blank impact right on this side of the door/wall/prop (never shoots through!)
    const hitDoor = blockedObs.door;
    const hitProp = blockedObs.prop;
    const hitSys = (gameSettings.friendlyFire && hitProp && hitProp.station && hitProp.station !== 'nav')
      ? state.systems[hitProp.station]
      : null;
    let damagedSomething = false;
    if (hitDoor && (hitDoor.faction === 'station' || gameSettings.friendlyFire)) {
      damagedSomething = true;
      const dDmg = Number(CONFIG.blasterDoorDmg) || 25;
      if (isGuest()) {
        sendShipCmd('blaster_hit', { kind: 'door', id: hitDoor.id, dmg: dDmg });
        AudioEngine.playTone(210, 0.08, 'sawtooth', 0.06, 115);
      } else {
        hitDoor.hp = Math.max(0, hitDoor.hp - dDmg);
        if (hitDoor.faction === 'station' && !state.oakhavenHostile) {
          state.oakhavenHostile = true;
          addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
          AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
        }
        if (hitDoor.hp <= 0 && !hitDoor.broken) {
          hitDoor.broken = true;
          hitDoor.open = 1;
          AudioEngine.playAsteroidCrack();
          addLog(`${hitDoor.faction === 'station' ? 'Station' : 'Bulkhead'} door destroyed — jammed open!`, 'warn');
        } else {
          AudioEngine.playTone(210, 0.08, 'sawtooth', 0.06, 115);
        }
      }
    } else if (hitSys) {
      damagedSomething = true;
      const dmg = Number(CONFIG.blasterFriendlyFireMaintDmg) || 4.0;
      if (isGuest()) {
        sendShipCmd('blaster_hit', { kind: 'sys', id: hitProp.station, dmg });
        AudioEngine.playTone(170, 0.08, 'sawtooth', 0.06, 95);
      } else {
        const res = applySystemBlasterDamage(hitProp.station, dmg);
        if (res.destroyed) {
          spawnRoomBurst(hitProp.station, 16, '#ff8b73');
          checkHullMilestones();
          checkGameOver();
        } else {
          AudioEngine.playTone(170, 0.08, 'sawtooth', 0.06, 95);
        }
      }
    }
    const hx = lastShipGeom.sx + spawnX * sw;
    const hy = lastShipGeom.sy + spawnY * sh;
    const sparkCount = (hitDoor && hitDoor.broken) ? 14 : 6;
    for (let k = 0; k < sparkCount; k++) {
      const spAng = Math.atan2(-sinA, -cosA) + (Math.random() - 0.5) * 1.8;
      const spd = 40 + Math.random() * 105;
      const col = damagedSomething ? (k % 2 === 0 ? '#ff8b73' : '#f2b45a') : (k % 2 === 0 ? '#9ef0e4' : '#f2b45a');
      spawnParticle(hx, hy, Math.cos(spAng) * spd, Math.sin(spAng) * spd, 0.16 + Math.random() * 0.18, 1.8 + Math.random() * 1.5, col);
    }
    state.blasterCooldown = Number(CONFIG.blasterCooldownSec) || 0.42;
    state.blasterRecoil = 1.0;
    state.blasterFlash = 1.0;
    AudioEngine.playBlaster();
    if (!damagedSomething && !state.oakhavenHostile) {
      if (isGuest()) sendShipCmd('blaster_hit', { kind: 'warn_shot', x: c.x, y: c.y });
      else registerHarmlessShotWarning(c.x, c.y);
    }
    return true;
  }
  // Fire straight down the visually aimed barrel (matches rotated blaster barrel tip 100%, lefty & righty!)
  const boltAng = ang + handSign * aimOff;
  const bolt = {
    nx: spawnX,
    ny: spawnY,
    vx: Math.cos(boltAng),
    vy: Math.sin(boltAng),
    ang: boltAng,
    life: 1.15,
    maxLife: 1.15,
    eva: !!c.eva
  };
  state.blasterBolts.push(bolt);
  broadcastBlasterBolt(bolt);
  state.blasterCooldown = Number(CONFIG.blasterCooldownSec) || 0.42;
  state.blasterRecoil = 1.0;
  state.blasterFlash = 1.0;
  AudioEngine.playBlaster();
  return true;
}

function spawnScrapDrop(wx, wy, rockSize = 1) {
  if (!state || isGuest()) return;
  if (Math.random() > (Number(CONFIG.scrapDropChance) || 0.72)) return;
  if (!Array.isArray(state.scrapDrops)) state.scrapDrops = [];
  if (state.scrapDrops.length >= 48) state.scrapDrops.shift();
  const amt = rockSize >= 4 ? 3 : rockSize === 3 ? 2 : 1;
  const ang = Math.random() * Math.PI * 2;
  const spd = 0.08 + Math.random() * 0.14;
  state.scrapDrops.push({
    wx, wy,
    vx: Math.cos(ang) * spd,
    vy: Math.sin(ang) * spd,
    amt,
    life: 60
  });
}

export {
  fireBlasterBolt,
  performCrewMelee,
  applyAsteroidSync,
  spawnScrapDrop,
  spawnParticles,
  initStars,
  computeAsteroidWorldPath,
  spawnContactBurst,
  spawnParticle,
  spawnRoomBurst,
  getAsteroidLabel,
  pickAsteroidSize,
  createAsteroidRock,
  computeImpactKinematics,
  spawnAsteroidFragments,
  handlePostCollisionRock,
  getKestrelBeltRadii,
  getKestrelBeltProximity,
  generateAsteroidField,
  triggerSensorGhost,
  triggerMaintenanceFault,
  checkHullMilestones,
  applyCollisionMomentumLoss,
  resolveAsteroid,
  spawnExplosionBlast,
  shatterShipDebris,
  checkGameOver,
  triggerVoyageArrival,
  update
};
