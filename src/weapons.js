// Dorsal twin-barrel turret geometry, soft-lock targeting, lead pip math, heat & energy pulses.
import { CONFIG, SHIP_GRID, OAKHAVEN_WORLD_CENTER, OAKHAVEN_RING_OUTER_TILES, TURRET_PIVOT_FRAC_X, TURRET_PIVOT_FRAC_Y, TURRET_BARREL_START_H, TURRET_BARREL_LEN_H, TURRET_BARREL_OFF_H, TURRET_ASPECT_FALLBACK } from './config.js';
import { AudioEngine } from './audio.js';
import { state, asteroidField, lastAimClientX, lastAimClientY, aimByKeyboard, setLastAimClientX, setLastAimClientY, setAimByKeyboard, lastShipGeom, weaponKeys } from './state.js';
import { clientToWorldCoords, sensorsOnline, normalizeAngleRad, isWeaponsStationed, screenToWorld } from './ship.js';
import { spawnParticles, spawnAsteroidFragments, spawnScrapDrop } from './physics.js';
import { addLog } from './ui.js';
import { isGuest, sendShipCmd } from './net.js';

let turretAimSendAccum = 0;
let lastSentTurretAngle = null;

function getTurretGeomWorld(recoilNorm = 0) {
  const shipWRef = (lastShipGeom && lastShipGeom.shipW) || ((window.__shipMetrics && window.__shipMetrics.shipW) || 780);
  const shipHRef = (lastShipGeom && lastShipGeom.shipH) || (shipWRef * TURRET_ASPECT_FALLBACK);
  const aspect = shipHRef / Math.max(1, shipWRef);
  const heading = Number(state && state.heading) || 0;
  const tAng = Number(state && state.turretAngleRad) || 0;
  const hAng = heading + tAng;
  const cosH = Math.cos(heading);
  const sinH = Math.sin(heading);
  const dirX = Math.cos(hAng);
  const dirY = Math.sin(hAng);
  const perpX = -dirY;
  const perpY = dirX;
  // Turret pivot offset relative to ship reference center (0.50*shipW, 0.52*shipH)
  const pivotLocalX = TURRET_PIVOT_FRAC_X - 0.50; // +0.06 shipW
  const pivotLocalY = TURRET_PIVOT_FRAC_Y - 0.52; // 0
  const pivotWx = (state ? state.shipX : 0) + cosH * pivotLocalX - sinH * pivotLocalY;
  const pivotWy = (state ? state.shipY : 0) + sinH * pivotLocalX + cosH * pivotLocalY;
  // Exact barrel tip distance in world units (1.0 world unit === 1.0 shipW)
  const recoilH = Math.max(0, Number(recoilNorm) || 0) * 0.032;
  const tipDistH = TURRET_BARREL_START_H + TURRET_BARREL_LEN_H - recoilH * 1.6;
  const tipDistWorld = tipDistH * aspect;
  const barrelOffWorld = TURRET_BARREL_OFF_H * aspect;
  const muzzleWx = pivotWx + dirX * tipDistWorld;
  const muzzleWy = pivotWy + dirY * tipDistWorld;
  return {
    pivotLocalX, pivotLocalY,
    pivotWx, pivotWy,
    muzzleWx, muzzleWy,
    dirX, dirY, perpX, perpY,
    heading, tAng, hAng,
    tipDistWorld, barrelOffWorld,
    shipWRef, shipHRef, aspect
  };
}


function sensorsCanLead() {
  return !!state && sensorsOnline() && (Number(state.systems.sensors.power) || 0) >= 2;
}

function computeTurretAimTarget() {
  if (!state) return null;
  const geom = getTurretGeomWorld(0);
  const hAng = geom.hAng;
  const dirX = geom.dirX;
  const dirY = geom.dirY;
  const ox = geom.muzzleWx;
  const oy = geom.muzzleWy;
  const maxRange = (CONFIG.weaponPulseSpeedWorld || 14.5) * (CONFIG.weaponPulseLifetime || 1.75);
  const shipWRef = geom.shipWRef;
  let bestRock = null;
  let bestDist = maxRange;
  for (let j = 0; j < asteroidField.length; j++) {
    const rock = asteroidField[j];
    if (!rock) continue;
    const rockRWorld = Math.max(0.028, (rock.r || 12) / shipWRef);
    const hitR = rockRWorld + 0.032;
    const rx = rock.wx - ox;
    const ry = rock.wy - oy;
    const proj = rx * dirX + ry * dirY;
    if (proj < 0 || proj > bestDist + hitR) continue;
    const px = ox + dirX * proj;
    const py = oy + dirY * proj;
    const dx = rock.wx - px;
    const dy = rock.wy - py;
    const d2 = dx * dx + dy * dy;
    if (d2 <= hitR * hitR) {
      const entry = Math.max(0, proj - Math.sqrt(Math.max(0, hitR * hitR - d2)));
      if (entry < bestDist) {
        bestDist = entry;
        bestRock = rock;
      }
    }
  }
  return {
    ox, oy, dirX, dirY, hAng, maxRange,
    hitRock: bestRock,
    hitDist: bestDist,
    hitWx: ox + dirX * bestDist,
    hitWy: oy + dirY * bestDist
  };
}

function getShipWorldVelocity() {
  if (!state || state.mode !== 'playing') return { vx: 0, vy: 0 };
  const span = CONFIG.stationTravelSpanRatio;
  const worldScaleVel = span / CONFIG.totalJourneySecondsAtCruise;
  return {
    vx: (Number(state.vx) || 0) * worldScaleVel,
    vy: (Number(state.vy) || 0) * worldScaleVel
  };
}

function solveInterceptTime(rx, ry, rvx, rvy, speed, maxT) {
  const a = (rvx * rvx + rvy * rvy) - speed * speed;
  const b = 2 * (rx * rvx + ry * rvy);
  const c = rx * rx + ry * ry;
  if (Math.abs(a) < 1e-6) {
    if (Math.abs(b) < 1e-6) return null;
    const t = -c / b;
    return (t > 0 && t <= maxT) ? t : null;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a);
  const t2 = (-b + sq) / (2 * a);
  let best = null;
  if (t1 > 0 && t1 <= maxT) best = t1;
  if (t2 > 0 && t2 <= maxT && (best === null || t2 < best)) best = t2;
  return best;
}

function computeLeadForRock(rock, geom, spd, maxT, sVel) {
  if (!rock) return null;
  const maxRange = spd * maxT;
  const ox = geom.muzzleWx;
  const oy = geom.muzzleWy;
  const rx = rock.wx - ox;
  const ry = rock.wy - oy;
  const dist = Math.hypot(rx, ry);
  if (dist < 0.03 || dist > maxRange) return null;
  const rvx = (Number(rock.driftVx) || 0) - sVel.vx;
  const rvy = (Number(rock.driftVy) || 0) - sVel.vy;
  const t = solveInterceptTime(rx, ry, rvx, rvy, spd, maxT);
  if (t === null) return null;
  const leadWx = ox + rx + rvx * t;
  const leadWy = oy + ry + rvy * t;
  const leadDist = Math.hypot(leadWx - ox, leadWy - oy);
  const leadAng = Math.atan2(leadWy - oy, leadWx - ox);
  const leadAngErr = Math.abs(normalizeAngleRad(leadAng - geom.hAng));
  const angOff = Math.abs(normalizeAngleRad(Math.atan2(ry, rx) - geom.hAng));
  const aimPtWx = ox + geom.dirX * leadDist;
  const aimPtWy = oy + geom.dirY * leadDist;
  const sepWorld = Math.hypot(aimPtWx - leadWx, aimPtWy - leadWy);
  const sepScreenPx = sepWorld * geom.shipWRef * Math.max(0.05, Number(state.zoom) || 1);
  const aligned = (leadAngErr <= (3.5 * Math.PI / 180)) || (sepScreenPx <= 14);
  return {
    rock,
    t,
    dist,
    leadDist,
    angOffDeg: +(angOff * 180 / Math.PI).toFixed(2),
    leadAngErrDeg: +(leadAngErr * 180 / Math.PI).toFixed(2),
    leadWx,
    leadWy,
    leadAng,
    aimPtWx,
    aimPtWy,
    sepScreenPx,
    aligned
  };
}

function updateSoftLockTarget(aimOpt) {
  if (!state || !isWeaponsStationed() || state.mapMode || !sensorsCanLead()) {
    if (state) state.softLockedAsteroid = null;
    return null;
  }
  const geom = getTurretGeomWorld(0);
  const spd = CONFIG.weaponPulseSpeedWorld || 14.5;
  const maxT = CONFIG.weaponPulseLifetime || 1.75;
  const sVel = getShipWorldVelocity();
  const shipWRef = geom.shipWRef;
  const zoomNow = Math.max(0.08, Number(state.zoom) || 1);
  const pxToWorld = 1 / (shipWRef * zoomNow);
  const aim = aimOpt || computeTurretAimTarget();

  const hasPtr = lastAimClientX !== null && lastAimClientY !== null;
  const ptrW = hasPtr ? clientToWorldCoords(lastAimClientX, lastAimClientY) : null;

  // 1. Check explicit right-click manual lock first (stays locked until destroyed, out of range, or unlocked)
  if (state.manualLockAsteroid) {
    if (!asteroidField.includes(state.manualLockAsteroid)) {
      state.manualLockAsteroid = null;
    } else {
      const mLead = computeLeadForRock(state.manualLockAsteroid, geom, spd, maxT, sVel);
      if (mLead) {
        state.softLockedAsteroid = state.manualLockAsteroid;
        return mLead;
      }
      state.manualLockAsteroid = null;
    }
  }

  // 2. Validate existing sticky soft-lock
  let locked = state.softLockedAsteroid;
  let lockedLead = null;
  if (locked) {
    if (!asteroidField.includes(locked)) {
      locked = null;
    } else {
      lockedLead = computeLeadForRock(locked, geom, spd, maxT, sVel);
      if (!lockedLead) locked = null;
    }
  }

  // 2. Deliberate mouse hover directly onto an asteroid acquires or switches target
  if (ptrW) {
    let hovered = null;
    let hoveredScore = Infinity;
    const hoverPadWorld = 12 * pxToWorld;
    for (let j = 0; j < asteroidField.length; j++) {
      const rock = asteroidField[j];
      if (!rock) continue;
      const rockRWorld = Math.max(0.028, (rock.r || 12) / shipWRef);
      const acquireR = rockRWorld * 1.45 + hoverPadWorld;
      const dPtr = Math.hypot(rock.wx - ptrW.wx, rock.wy - ptrW.wy);
      if (dPtr <= acquireR && dPtr < hoveredScore) {
        const lCheck = computeLeadForRock(rock, geom, spd, maxT, sVel);
        if (lCheck) {
          hoveredScore = dPtr;
          hovered = rock;
        }
      }
    }
    if (hovered && hovered !== locked) {
      locked = hovered;
      lockedLead = computeLeadForRock(locked, geom, spd, maxT, sVel);
    }
  }

  // 3. Sticky hysteresis: keep lock while cursor stays near asteroid OR its lead crosshair OR sightline hits it
  if (locked && lockedLead) {
    const rockRWorld = Math.max(0.028, (locked.r || 12) / shipWRef);
    const sightHitting = !!(aim && aim.hitRock === locked);
    if (ptrW && !sightHitting && !aimByKeyboard) {
      const rockLeash = rockRWorld * 2.8 + 46 * pxToWorld;
      const leadLeash = 68 * pxToWorld;
      const dRock = Math.hypot(locked.wx - ptrW.wx, locked.wy - ptrW.wy);
      const dLead = Math.hypot(lockedLead.leadWx - ptrW.wx, lockedLead.leadWy - ptrW.wy);
      if (dRock > rockLeash && dLead > leadLeash) {
        locked = null;
        lockedLead = null;
      }
    }
  }

  // 4. If nothing is soft-locked yet, acquire the sightline hit asteroid
  if (!locked && aim && aim.hitRock) {
    const lHit = computeLeadForRock(aim.hitRock, geom, spd, maxT, sVel);
    if (lHit) {
      locked = aim.hitRock;
      lockedLead = lHit;
    }
  }

  state.softLockedAsteroid = locked || null;
  return lockedLead;
}

function computeFreelancerLeadPip(aimOpt) {
  if (!state || !isWeaponsStationed() || state.mapMode || !sensorsCanLead()) {
    if (state) state.softLockedAsteroid = null;
    return null;
  }
  const lockedLead = updateSoftLockTarget(aimOpt);
  if (lockedLead) {
    lockedLead.softLocked = true;
    return lockedLead;
  }
  const geom = getTurretGeomWorld(0);
  const spd = CONFIG.weaponPulseSpeedWorld || 14.5;
  const maxT = CONFIG.weaponPulseLifetime || 1.75;
  const coneHalfRad = (24 * Math.PI) / 180;
  const sVel = getShipWorldVelocity();
  let best = null;
  let bestAng = Infinity;
  let bestDist = Infinity;
  for (let j = 0; j < asteroidField.length; j++) {
    const rock = asteroidField[j];
    if (!rock) continue;
    const cand = computeLeadForRock(rock, geom, spd, maxT, sVel);
    if (!cand) continue;
    const angOff = cand.angOffDeg * Math.PI / 180;
    if (angOff > coneHalfRad) continue;
    if (angOff < bestAng - 0.015 || (Math.abs(angOff - bestAng) <= 0.015 && cand.dist < bestDist)) {
      bestAng = angOff;
      bestDist = cand.dist;
      best = cand;
    }
  }
  if (best) best.softLocked = false;
  return best;
}


function aimTurretAtClientPoint(clientX, clientY) {
  if (!state || !isWeaponsStationed() || state.mapMode || getEffectiveWeaponPower() <= 0) return false;
  const pt = screenToWorld(clientX, clientY);
  const pivotX = lastShipGeom.sx + lastShipGeom.shipW * TURRET_PIVOT_FRAC_X;
  const pivotY = lastShipGeom.sy + lastShipGeom.shipH * TURRET_PIVOT_FRAC_Y;
  const dx = pt.x - pivotX;
  const dy = pt.y - pivotY;
  if (Math.hypot(dx, dy) < 1e-3) return false;
  state.turretAngleRad = normalizeAngleRad(Math.atan2(dy, dx));
  return true;
}

function resetTurretMouseAnchor() {
  setLastAimClientX(null);
  setLastAimClientY(null);
  setAimByKeyboard(false);
}

function getEffectiveWeaponPower() {
  if (!state || !state.systems || !state.systems.weapons) return 0;
  const w = state.systems.weapons;
  if (w.fault !== null) return 0;
  return Math.max(0, Math.min(CONFIG.weaponMaxPips || 3, Number(w.power) || 0));
}

function fireSingleWeaponPulse(fromRemote = false) {
  const pwr = getEffectiveWeaponPower();
  if (pwr <= 0 || state.weaponsOverheated) return false;
  const barrelIdx = (Number(state.turretBarrelIndex) || 0) % 2;
  state.turretBarrelIndex = barrelIdx === 0 ? 1 : 0;
  if (!fromRemote && isGuest()) {
    // Guest requests authoritative fire from host; play snappy alternating local barrel feel
    sendShipCmd('turret_fire', { angle: Number(state.turretAngleRad) || 0 });
    if (barrelIdx === 0) { state.turretRecoilL = 1.0; state.turretFlashL = 1.0; }
    else { state.turretRecoilR = 1.0; state.turretFlashR = 1.0; }
    state.turretRecoil = 1.0;
    state.turretFlash = 1.0;
    AudioEngine.playLaser(pwr, (Number(state.weaponHeat) || 0) / 100);
    return true;
  }
  const geom = getTurretGeomWorld(0);
  const hAng = geom.hAng;
  const dirX = geom.dirX;
  const dirY = geom.dirY;
  const perpX = geom.perpX;
  const perpY = geom.perpY;
  const spd = CONFIG.weaponPulseSpeedWorld || 14.5;
  const sideSign = (barrelIdx === 0 ? -1 : 1) * geom.barrelOffWorld;
  const wx = geom.muzzleWx + perpX * sideSign;
  const wy = geom.muzzleWy + perpY * sideSign;
  const centerWx = geom.muzzleWx;
  const centerWy = geom.muzzleWy;
  const sVel = getShipWorldVelocity();
  state.weaponPulses.push({
    wx, wy,
    spawnCenterWx: centerWx, spawnCenterWy: centerWy,
    vx: sVel.vx + dirX * spd,
    vy: sVel.vy + dirY * spd,
    muzzleVx: dirX * spd,
    muzzleVy: dirY * spd,
    ang: hAng,
    life: CONFIG.weaponPulseLifetime || 1.75,
    maxLife: CONFIG.weaponPulseLifetime || 1.75,
    pwr
  });
  if (barrelIdx === 0) { state.turretRecoilL = 1.0; state.turretFlashL = 1.0; }
  else { state.turretRecoilR = 1.0; state.turretFlashR = 1.0; }
  state.turretRecoil = 1.0;
  state.turretFlash = 1.0;
  const heatAdd = CONFIG.weaponHeatPerShot || 7.0;
  state.weaponHeat = Math.min(100, (Number(state.weaponHeat) || 0) + heatAdd);
  const wSys = state.systems.weapons;
  const wearPerShot = Number(CONFIG.weaponMaintDecayPerShot) || 0;
  if (wSys && wSys.fault === null && wearPerShot > 0) {
    wSys.maint = Math.max(0, wSys.maint - wearPerShot);
  }
  if (state.weaponHeat >= 100) {
    state.weaponHeat = 100;
    state.weaponsOverheated = true;
    AudioEngine.playOverheat();
    addLog('Turret OVERHEATED! Cooling down before firing resumes.', 'warn');
  } else {
    AudioEngine.playLaser(pwr, state.weaponHeat / 100);
  }
  return true;
}

function updateWeaponsAndPulses(dt) {
  if (!state || state.mode !== 'playing') return;
  const pwrNow = getEffectiveWeaponPower();
  if (pwrNow <= 0) {
    state.softLockedAsteroid = null;
  }
  if (isWeaponsStationed() && pwrNow > 0 && typeof weaponKeys !== 'undefined') {
    const turnDir = (weaponKeys.d ? 1 : 0) - (weaponKeys.a ? 1 : 0);
    if (turnDir !== 0) {
      setAimByKeyboard(true);
      const radPerSec = ((CONFIG.weaponTurretTurnDegPerSec || 135) * Math.PI) / 180;
      state.turretAngleRad = normalizeAngleRad((Number(state.turretAngleRad) || 0) + turnDir * radPerSec * dt);
    }
    if (isGuest()) {
      turretAimSendAccum += dt;
      const ang = Number(state.turretAngleRad) || 0;
      if (turretAimSendAccum >= 0.065 && (lastSentTurretAngle === null || Math.abs(ang - lastSentTurretAngle) > 0.008)) {
        turretAimSendAccum = 0;
        lastSentTurretAngle = ang;
        sendShipCmd('turret_aim', { angle: Math.round(ang * 1000) / 1000 });
      }
    }
  }

  state.turretRecoilL = Math.max(0, (Number(state.turretRecoilL) || 0) - dt * 7.5);
  state.turretRecoilR = Math.max(0, (Number(state.turretRecoilR) || 0) - dt * 7.5);
  state.turretFlashL = Math.max(0, (Number(state.turretFlashL) || 0) - dt * 11.0);
  state.turretFlashR = Math.max(0, (Number(state.turretFlashR) || 0) - dt * 11.0);
  state.turretRecoil = Math.max(state.turretRecoilL, state.turretRecoilR);
  state.turretFlash = Math.max(state.turretFlashL, state.turretFlashR);
  state.weaponFireCooldown = Math.max(0, (Number(state.weaponFireCooldown) || 0) - dt);

  const coolRate = CONFIG.weaponCoolingPerSec || 18.0;
  if (state.weaponHeat > 0) {
    state.weaponHeat = Math.max(0, state.weaponHeat - coolRate * dt);
    if (state.weaponsOverheated && state.weaponHeat <= (CONFIG.weaponOverheatUnlockHeat || 25.0)) {
      state.weaponsOverheated = false;
      AudioEngine.playCoolReady();
      addLog('Turret cooled and ready to fire.', 'cozy');
    }
  }

  const pwr = getEffectiveWeaponPower();
  const wantsFire = isWeaponsStationed() && (state.weaponFireHeld || (typeof weaponKeys !== 'undefined' && weaponKeys.space));
  if (wantsFire && pwr > 0 && !state.weaponsOverheated && state.weaponFireCooldown <= 0) {
    const rates = CONFIG.weaponFireRates || [0, 1.4, 3.2, 5.1];
    const fireRate = rates[pwr] || 1.4;
    fireSingleWeaponPulse();
    state.weaponFireCooldown = 1 / Math.max(0.2, fireRate);
  }

  const shipWRef = (window.__shipMetrics && window.__shipMetrics.shipW) || 780;
  const pulses = state.weaponPulses;
  for (let i = pulses.length - 1; i >= 0; i--) {
    const p = pulses[i];
    const prevWx = p.wx;
    const prevWy = p.wy;
    p.wx += p.vx * dt;
    p.wy += p.vy * dt;
    p.life -= dt;
    if (p.life <= 0) {
      pulses.splice(i, 1);
      continue;
    }
    if (isGuest()) continue; // Host runs authoritative pulse-vs-asteroid hits & splits
    const segDx = p.wx - prevWx;
    const segDy = p.wy - prevWy;
    const segLenSq = segDx * segDx + segDy * segDy;
    let hit = false;

    // Pulse vs Oakhaven Station regenerating defense shield (only blocks shots moving INWARD from outside!)
    const oakCx = OAKHAVEN_WORLD_CENTER.x;
    const oakCy = OAKHAVEN_WORLD_CENTER.y;
    const oakShieldR = (OAKHAVEN_RING_OUTER_TILES + 1.15) * SHIP_GRID.tileW;
    const prevOakDist = Math.hypot(prevWx - oakCx, prevWy - oakCy);
    const curOakDist = Math.hypot(p.wx - oakCx, p.wy - oakCy);
    const movingInward = ((p.wx - oakCx) * p.vx + (p.wy - oakCy) * p.vy) < 0;
    const oakShDown = (Number(state.oakhavenShieldDownTimer) || 0) > 0;
    const oakShMax = Math.max(1, Number(state.oakhavenShieldMax) || Number(CONFIG.oakhavenShieldMax) || 28);
    if (!oakShDown && (Number(state.oakhavenShieldHp) ?? oakShMax) > 0 && movingInward && prevOakDist > oakShieldR * 0.96 && curOakDist <= oakShieldR) {
      hit = true;
      if (!state.oakhavenHostile) {
        state.oakhavenHostile = true;
        addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
        AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
      }
      const dmg = (Number(p.pwr) || 1) >= 3 ? (Number(CONFIG.oakhavenMaxPowerCannonDmg) || 2) : 1;
      state.oakhavenShieldHp = Math.max(0, (Number(state.oakhavenShieldHp) ?? oakShMax) - dmg);
      state.oakhavenShieldFlash = 1;
      state.oakhavenShieldHitAngle = Math.atan2(p.wy - oakCy, p.wx - oakCx);
      const sxPos = (lastShipGeom.sx + lastShipGeom.shipW * 0.5) + (p.wx - state.shipX) * shipWRef;
      const syPos = (lastShipGeom.sy + lastShipGeom.shipH * 0.52) + (p.wy - state.shipY) * shipWRef;
      if (state.oakhavenShieldHp <= 0) {
        state.oakhavenShieldDownTimer = Number(CONFIG.oakhavenShieldDownSec) || 8.0;
        spawnParticles(sxPos, syPos, 18, '#74d6ff');
        AudioEngine.playAsteroidCrack();
        addLog(`${CONFIG.originStation} shields DOWN! (${state.oakhavenShieldDownTimer.toFixed(0)}s reboot)`, 'warn');
      } else {
        spawnParticles(sxPos, syPos, 6, '#8ce0ff');
        AudioEngine.playTone(280 + Math.random() * 60, 0.07, 'sine', 0.055, 160);
      }
      pulses.splice(i, 1);
      continue;
    } else if (oakShDown && movingInward) {
      const oakTurretR = 3.95 * SHIP_GRID.tileW;
      const oakHullR = OAKHAVEN_RING_OUTER_TILES * SHIP_GRID.tileW;
      const spdSq = p.vx * p.vx + p.vy * p.vy;
      const lineDistToHub = spdSq > 1e-8
        ? Math.abs((oakCx - p.wx) * p.vy - (oakCy - p.wy) * p.vx) / Math.sqrt(spdSq)
        : curOakDist;
      const turretAlive = (Number(state.oakhavenTurretHp) || 0) > 0;
      const aimingAtTurret = turretAlive && lineDistToHub <= oakTurretR;
      // Snipe the raised hub dome defense turret directly once the station shield is down!
      // Shots aimed toward the hub dome pass over the lower outer ring instead of being swallowed by oakHullR.
      if (aimingAtTurret && prevOakDist > oakTurretR * 0.92 && curOakDist <= oakTurretR) {
        hit = true;
        if (!state.oakhavenHostile) {
          state.oakhavenHostile = true;
          addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
          AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
        }
        const tDmg = (Number(p.pwr) || 1) >= 3 ? (Number(CONFIG.oakhavenMaxPowerCannonDmg) || 2) : 1;
        state.oakhavenTurretHp = Math.max(0, (Number(state.oakhavenTurretHp) || 0) - tDmg);
        const sxPos = (lastShipGeom.sx + lastShipGeom.shipW * 0.5) + (p.wx - state.shipX) * shipWRef;
        const syPos = (lastShipGeom.sy + lastShipGeom.shipH * 0.52) + (p.wy - state.shipY) * shipWRef;
        if (state.oakhavenTurretHp <= 0) {
          spawnParticles(sxPos, syPos, 24, '#ff8b73');
          AudioEngine.playAsteroidCrack();
          addLog(`${CONFIG.originStation} defense turret DISABLED!`, 'ok');
        } else {
          spawnParticles(sxPos, syPos, 8, '#ffb37a');
          AudioEngine.playTone(190, 0.08, 'sawtooth', 0.06, 110);
        }
        pulses.splice(i, 1);
        continue;
      }
      if (!aimingAtTurret && !state.oakhavenRingDestroyed && prevOakDist > oakHullR * 0.96 && curOakDist <= oakHullR) {
        hit = true;
        if (!state.oakhavenHostile) {
          state.oakhavenHostile = true;
          addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
          AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
        }
        state.oakhavenShieldFlash = 0.7;
        state.oakhavenShieldHitAngle = Math.atan2(p.wy - oakCy, p.wx - oakCx);
        const sxPos = (lastShipGeom.sx + lastShipGeom.shipW * 0.5) + (p.wx - state.shipX) * shipWRef;
        const syPos = (lastShipGeom.sy + lastShipGeom.shipH * 0.52) + (p.wy - state.shipY) * shipWRef;
        if (CONFIG.oakhavenOuterRingDestructible) {
          const rDmg = (Number(p.pwr) || 1) >= 3 ? (Number(CONFIG.oakhavenMaxPowerCannonDmg) || 2) : 1;
          const rMax = Math.max(1, Number(state.oakhavenRingMaxHp) || Number(CONFIG.oakhavenOuterRingMaxHp) || 60);
          const curR = Number.isFinite(Number(state.oakhavenRingHp)) ? Number(state.oakhavenRingHp) : rMax;
          state.oakhavenRingHp = Math.max(0, curR - rDmg);
          state.oakhavenRingDamageFlash = 1.0;
          if (state.oakhavenRingHp <= 0) {
            state.oakhavenRingDestroyed = true;
            state.oakhavenShieldHp = 0;
            state.oakhavenShieldDownTimer = 9999;
            state.shake = Math.max(Number(state.shake) || 0, 14);
            for (let bi = 0; bi < 8; bi++) {
              const ba = (bi * Math.PI * 2) / 8;
              const bx = (lastShipGeom.sx + lastShipGeom.shipW * 0.5) + ((oakCx + Math.cos(ba) * oakHullR * 0.92) - state.shipX) * shipWRef;
              const by = (lastShipGeom.sy + lastShipGeom.shipH * 0.52) + ((oakCy + Math.sin(ba) * oakHullR * 0.92) - state.shipY) * shipWRef;
              spawnParticles(bx, by, 14, bi % 2 === 0 ? '#ff8b73' : '#f2b45a');
            }
            if (!Array.isArray(state.scrapDrops)) state.scrapDrops = [];
            for (let si = 0; si < 6; si++) {
              const sa = (si * Math.PI * 2) / 6 + Math.random() * 0.4;
              const sr = oakHullR * (0.86 + Math.random() * 0.22);
              state.scrapDrops.push({
                wx: oakCx + Math.cos(sa) * sr,
                wy: oakCy + Math.sin(sa) * sr,
                vx: Math.cos(sa) * 0.14,
                vy: Math.sin(sa) * 0.14,
                amt: 2,
                life: 90
              });
            }
            AudioEngine.playAsteroidCrack();
            addLog(`${CONFIG.originStation} outer ring SHATTERED — shields permanently offline, salvage drifting!`, 'bad');
          } else {
            spawnParticles(sxPos, syPos, 10, '#ffb37a');
            AudioEngine.playAsteroidCrack();
          }
        } else {
          spawnParticles(sxPos, syPos, 9, '#ffb37a');
          AudioEngine.playAsteroidCrack();
        }
        pulses.splice(i, 1);
        continue;
      }
    }
    for (let j = asteroidField.length - 1; j >= 0; j--) {
      const rock = asteroidField[j];
      const rockRWorld = Math.max(0.028, (rock.r || 12) / shipWRef);
      const hitR = rockRWorld + 0.032;
      let tProj = 0;
      if (segLenSq > 1e-8) {
        tProj = Math.max(0, Math.min(1, ((rock.wx - prevWx) * segDx + (rock.wy - prevWy) * segDy) / segLenSq));
      }
      const cx = prevWx + segDx * tProj;
      const cy = prevWy + segDy * tProj;
      const dx = cx - rock.wx;
      const dy = cy - rock.wy;
      if (dx * dx + dy * dy <= hitR * hitR) {
        hit = true;
        const sz = rock.size || 2;
        if (rock.hp === undefined) {
          rock.hp = sz === 1 ? 1 : sz === 2 ? 2 : sz === 3 ? 3 : 5;
        }
        rock.hp -= 1;
        AudioEngine.playAsteroidCrack();
        const sxPos = (lastShipGeom.sx + lastShipGeom.shipW * 0.5) + (p.wx - state.shipX) * shipWRef;
        const syPos = (lastShipGeom.sy + lastShipGeom.shipH * 0.52) + (p.wy - state.shipY) * shipWRef;
        spawnParticles(sxPos, syPos, rock.hp <= 0 ? 12 : 5, rock.hp <= 0 ? '#ffd08a' : '#7ee8d6');
        if (rock.hp <= 0) {
          const pLen = Math.hypot(p.vx, p.vy) || 1;
          const nx = p.vx / pLen, ny = p.vy / pLen;
          if (sz <= 1) {
            asteroidField.splice(j, 1);
          } else if (sz === 2) {
            asteroidField.splice(j, 1);
            spawnAsteroidFragments(rock, [1, 1], nx, ny);
          } else if (sz === 3) {
            asteroidField.splice(j, 1);
            spawnAsteroidFragments(rock, [2, 1], nx, ny);
          } else {
            asteroidField.splice(j, 1);
            spawnAsteroidFragments(rock, [2, 2], nx, ny);
          }
          spawnScrapDrop(rock.wx, rock.wy, sz);
        }
        break;
      }
    }
    if (hit) {
      pulses.splice(i, 1);
    }
  }
}


function lockAsteroidAtClientPoint(clientX, clientY) {
  if (!state || !sensorsCanLead()) return null;
  const geom = getTurretGeomWorld(0);
  const spd = CONFIG.weaponPulseSpeedWorld || 14.5;
  const maxT = CONFIG.weaponPulseLifetime || 1.75;
  const sVel = getShipWorldVelocity();
  const shipWRef = geom.shipWRef;
  const zoomNow = Math.max(0.08, Number(state.zoom) || 1);
  const pxToWorld = 1 / (shipWRef * zoomNow);
  const ptrW = clientToWorldCoords(clientX, clientY);
  let best = null;
  let bestD = Infinity;
  const padW = 28 * pxToWorld;
  for (let j = 0; j < asteroidField.length; j++) {
    const rock = asteroidField[j];
    if (!rock) continue;
    const rockR = Math.max(0.028, (rock.r || 12) / shipWRef);
    const d = Math.hypot(rock.wx - ptrW.wx, rock.wy - ptrW.wy);
    if (d <= rockR * 1.8 + padW && d < bestD) {
      if (computeLeadForRock(rock, geom, spd, maxT, sVel)) {
        bestD = d;
        best = rock;
      }
    }
  }
  state.manualLockAsteroid = best;
  state.softLockedAsteroid = best;
  if (best) AudioEngine.playTone(540, 0.08, 'triangle', 0.06, 720);
  else AudioEngine.playTone(260, 0.06, 'sine', 0.04, 190);
  return best;
}

export {
  getTurretGeomWorld,
  sensorsCanLead,
  lockAsteroidAtClientPoint,
  computeTurretAimTarget,
  getShipWorldVelocity,
  solveInterceptTime,
  computeLeadForRock,
  updateSoftLockTarget,
  computeFreelancerLeadPip,
  aimTurretAtClientPoint,
  resetTurretMouseAnchor,
  getEffectiveWeaponPower,
  fireSingleWeaponPulse,
  updateWeaponsAndPulses
};
