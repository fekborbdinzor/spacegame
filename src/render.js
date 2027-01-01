// Canvas 2D rendering routines (decoupled from simulation state transitions).
import { CONFIG, RACE_SKINS, sysKeys, SHIP_GRID, ROOM_GRID, OAKHAVEN_CENTER_TILE, OAKHAVEN_RING_OUTER_TILES, OAKHAVEN_RING_INNER_TILES, OAKHAVEN_TILES, OAKHAVEN_TILE_SET, OAKHAVEN_GRID, OAKHAVEN_DOCK_PORTS, SHIP_PROPS, TURRET_PIVOT_FRAC_X, TURRET_PIVOT_FRAC_Y, TURRET_BARREL_START_H, TURRET_BARREL_LEN_H, TURRET_BARREL_OFF_H } from './config.js';
import { canvas, ctx, viewportWrap } from './dom.js';
import { state, stars, particles, asteroids, asteroidField, shockwaves, fireballs, debris, roomRects, setRoomRects, shipDoors, setShipWalkAspect, lastRoomNorms, lastShipGeom, setLastShipGeom, setLastMapMetrics, currentDpr, setCurrentDpr, gameSettings, getStatusPalette, getRaceSkinIdx } from './state.js';
import { getCrewRace, isDockedAtOakhaven, isAirlockDoorLockedByAtmo, isCrewInOakhaven, checkBoltStepObstacle, getActiveDockPort, getOakhavenDockStatus, sensorsOnline, getEffectiveShieldPower, getEffectiveEnginePower, getEffectiveSpeedMult, isCrewInNav, isBrakeActive, getMotionState, formatHeadingDeg, getDistAndBearingToWaypoint, activeFaultCount, getMaxShieldHp, shortestAngleDiff, isWeaponsStationed, getExteriorBlend, getCameraRotation } from './ship.js';
import { computeTurretAimTarget, computeFreelancerLeadPip, getEffectiveWeaponPower } from './weapons.js';
import { computeAsteroidWorldPath, getKestrelBeltRadii } from './physics.js';
import { getEquippedItem } from './inventory.js';
import { getRemoteCrewList, getActiveDeckPings } from './net.js';

function buildOakhavenRects(sx, sy, shipW, shipH) {
  const tileW = shipW * SHIP_GRID.tileW;
  const tileH = shipH * SHIP_GRID.tileH;
  const out = {};
  for (const [k, g] of Object.entries(OAKHAVEN_GRID)) {
    out[k] = {
      x: sx + shipW * (SHIP_GRID.originX + g.c * SHIP_GRID.tileW),
      y: sy + shipH * (SHIP_GRID.originY + g.r * SHIP_GRID.tileH),
      w: g.w * tileW,
      h: g.h * tileH,
      label: g.label
    };
  }
  return out;
}

function drawOakhavenStation(sx, sy, shipW, shipH, docked, textCounterRot = 0) {
  const pal = getStatusPalette();
  const tileW = shipW * SHIP_GRID.tileW;
  const tileH = shipH * SHIP_GRID.tileH;
  const ox = sx + shipW * SHIP_GRID.originX;
  const oy = sy + shipH * SHIP_GRID.originY;
  const rects = buildOakhavenRects(sx, sy, shipW, shipH);
  const timeSec = performance.now() * 0.001;

  // Circular orbital ring center & radii (wraps cleanly around ALL pure square-grid rooms!)
  const ringCx = ox + OAKHAVEN_CENTER_TILE.cx * tileW;
  const ringCy = oy + OAKHAVEN_CENTER_TILE.cy * tileH;
  const outerR = OAKHAVEN_RING_OUTER_TILES * tileW;
  const innerR = OAKHAVEN_RING_INNER_TILES * tileW;
  const midR = (outerR + innerR) * 0.5;

  ctx.save();

  // 1) Classic circular orbital ring shell & radial truss spokes (outer silhouette!)
  ctx.save();
  ctx.translate(ringCx, ringCy);

  // Subtle recessed metallic ring shadow
  ctx.beginPath();
  ctx.arc(0, 0, outerR + 6, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(8, 12, 20, 0.35)';
  ctx.fill();

  // 8 structural radial spoke struts tying the ring to the central hub dome
  ctx.strokeStyle = '#333d50';
  ctx.lineWidth = Math.max(8, tileW * 0.24);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ctx.moveTo(Math.cos(a) * (tileW * 1.4), Math.sin(a) * (tileW * 1.4));
    ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
  }
  ctx.stroke();

  // Dark metallic circular ring annulus (evenodd cutout leaves open space in the middle!)
  ctx.beginPath();
  ctx.arc(0, 0, outerR, 0, Math.PI * 2, false);
  ctx.arc(0, 0, innerR, 0, Math.PI * 2, true);
  ctx.fillStyle = '#222936';
  ctx.fill('evenodd');

  // Brass outer & inner circular trims
  ctx.strokeStyle = '#c29255';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, outerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(0, 0, innerR, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle dashed structural seam around mid-ring
  ctx.save();
  ctx.setLineDash([12, 16]);
  ctx.strokeStyle = 'rgba(218, 170, 96, 0.22)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(0, 0, midR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Pulsing perimeter navigation beacons around the outer ring
  const pulse = 0.45 + 0.55 * Math.sin(timeSec * 3.4);
  ctx.fillStyle = docked ? pal.good : pal.warn;
  ctx.globalAlpha = pulse;
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * (outerR - 7), Math.sin(a) * (outerR - 7), 3.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Central round command hub dome backing (sized cleanly behind the 5x5 CORE HUB room)
  const hubR = tileW * 3.75;
  const hubGrad = ctx.createRadialGradient(-hubR * 0.25, -hubR * 0.25, hubR * 0.1, 0, 0, hubR);
  hubGrad.addColorStop(0, '#3e485c');
  hubGrad.addColorStop(0.6, '#262e3e');
  hubGrad.addColorStop(1, '#181e2a');
  ctx.fillStyle = hubGrad;
  ctx.strokeStyle = '#c29255';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, hubR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore(); // end ringCx/ringCy

  // Closed exterior armored cover when NOT docked OR zoomed out to exterior view (Helm/Weapons/far zoom)
  const extBlend = getExteriorBlend();
  const showCover = !docked || extBlend > 0.45;
  const cExt = docked ? 1 : Math.max(0, Math.min(1, Number(state && state.collarExtend) || 0));
  const activePort = getActiveDockPort();
  const collarRot = showCover ? activePort.heading : 0;

  // 2) Animated retractable 1x2 docking collar (rotates onto active cardinal port when covered)
  if (cExt > 0.02) {
    ctx.save();
    ctx.translate(ringCx, ringCy);
    ctx.rotate(collarRot);
    const fullH = 2 * tileH;
    const curH = fullH * cExt;
    const colX = -tileW * 0.5;
    const colBaseY = -13.5 * tileH; // outer wall of cardinal 2x3 docking bay
    const colTopY = colBaseY - curH;
    ctx.fillStyle = showCover ? '#2a3344' : '#202a39';
    ctx.fillRect(colX, colTopY, tileW, curH + 1.5);
    if (!showCover) {
      ctx.strokeStyle = 'rgba(218, 170, 96, 0.18)';
      ctx.lineWidth = 1;
      if (curH > tileH) {
        ctx.beginPath();
        ctx.moveTo(colX, colBaseY - tileH);
        ctx.lineTo(colX + tileW, colBaseY - tileH);
        ctx.stroke();
      }
    } else {
      // Closed exterior collar rib lines
      ctx.strokeStyle = 'rgba(218, 170, 96, 0.35)';
      ctx.lineWidth = 1.6;
      for (let ry = colBaseY - tileH * 0.45; ry > colTopY + 6; ry -= tileH * 0.45) {
        ctx.beginPath();
        ctx.moveTo(colX + 3, ry);
        ctx.lineTo(colX + tileW - 3, ry);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = '#c29255';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(colX, colBaseY);
    ctx.lineTo(colX, colTopY);
    ctx.moveTo(colX + tileW, colBaseY);
    ctx.lineTo(colX + tileW, colTopY);
    if (showCover || cExt < 0.98) {
      // Solid sealed brass bulkhead cap across the moving collar tip
      ctx.moveTo(colX - 1, colTopY);
      ctx.lineTo(colX + tileW + 1, colTopY);
    }
    ctx.stroke();
    // Crisp dark backing plate on the collar tip when unsealed so it reads as a solid hatch
    if (cExt < 0.98) {
      ctx.fillStyle = '#394559';
      ctx.fillRect(colX + 1.5, colTopY + 1, tileW - 3, 6);
    }
    // Glowing collar tip lights
    ctx.fillStyle = cExt >= 0.98 ? pal.good : pal.warn;
    ctx.globalAlpha = pulse;
    ctx.fillRect(colX + 5, colTopY + 2, 10, 4);
    ctx.fillRect(colX + tileW - 15, colTopY + 2, 10, 4);
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  if (showCover) {
    // Sleek closed metallic exterior cover over ring, 4 axial spokes, 4 docking housings, and 5x5 hub dome!
    ctx.save();
    ctx.translate(ringCx, ringCy);

    // 4 heavy armored axial spoke corridors (sheared stubs if outer ring is destroyed!)
    const ringDestroyed = !!(state && state.oakhavenRingDestroyed);
    const ringMaxHp = Math.max(1, Number(state && state.oakhavenRingMaxHp) || Number(CONFIG.oakhavenOuterRingMaxHp) || 60);
    const ringHp = Math.max(0, Number.isFinite(Number(state && state.oakhavenRingHp)) ? Number(state.oakhavenRingHp) : ringMaxHp);
    const ringDmgFrac = 1 - (ringHp / ringMaxHp);
    const ringFlash = Math.max(0, Math.min(1, Number(state && state.oakhavenRingDamageFlash) || 0));
    ctx.fillStyle = '#2a3345';
    ctx.strokeStyle = ringDestroyed ? '#6b4238' : '#c29255';
    ctx.lineWidth = 2.2;
    const spW = tileW * 1.45;
    const spLen = ringDestroyed ? (innerR * 0.62) : (innerR + tileW * 0.5);
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.rotate(i * Math.PI * 0.5);
      ctx.fillRect(-spW * 0.5, -spLen, spW, spLen);
      ctx.strokeRect(-spW * 0.5, -spLen, spW, spLen);
      if (ringDestroyed) {
        ctx.fillStyle = '#ff8b73';
        ctx.globalAlpha = 0.35 + 0.35 * pulse;
        ctx.fillRect(-spW * 0.35, -spLen - 2, spW * 0.7, 4);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#2a3345';
      } else {
        // Warm corridor hull seam strip
        ctx.strokeStyle = 'rgba(218, 170, 96, 0.25)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(0, -spLen + 8);
        ctx.lineTo(0, -tileW * 3.4);
        ctx.stroke();
        ctx.strokeStyle = '#c29255';
        ctx.lineWidth = 2.2;
      }
      ctx.restore();
    }

    if (ringDestroyed) {
      // Shattered outer ring debris arcs (charred hull chunks drifting along the old orbit!)
      const segs = [
        [0.14, 0.62, 1.03], [0.85, 1.18, 0.96], [1.46, 1.98, 1.06],
        [2.28, 2.75, 0.98], [3.08, 3.46, 1.05], [3.82, 4.30, 0.95],
        [4.62, 5.05, 1.04], [5.42, 5.95, 0.99]
      ];
      for (let si = 0; si < segs.length; si++) {
        const [a0, a1, rMul] = segs[si];
        const rIn = innerR * rMul;
        const rOut = outerR * rMul;
        ctx.beginPath();
        ctx.arc(0, 0, rOut, a0, a1, false);
        ctx.arc(0, 0, rIn, a1, a0, true);
        ctx.closePath();
        ctx.fillStyle = si % 2 === 0 ? '#241c1d' : '#1f2530';
        ctx.fill();
        ctx.strokeStyle = si % 3 === 0 ? '#8c4b3f' : '#694e3f';
        ctx.lineWidth = 2.2;
        ctx.stroke();
        // Faint flickering ember glow on sheared segment ends
        ctx.fillStyle = `rgba(255, 138, 92, ${(0.28 + 0.35 * pulse).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(Math.cos(a0) * midR * rMul, Math.sin(a0) * midR * rMul, 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(Math.cos(a1) * midR * rMul, Math.sin(a1) * midR * rMul, 3.4, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      // Closed armored outer ring plating
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2, false);
      ctx.arc(0, 0, innerR, 0, Math.PI * 2, true);
      const rGrad = ctx.createRadialGradient(-outerR * 0.18, -outerR * 0.18, innerR * 0.8, 0, 0, outerR);
      rGrad.addColorStop(0, '#364156');
      rGrad.addColorStop(0.55, '#252d3c');
      rGrad.addColorStop(1, '#1c2230');
      ctx.fillStyle = rGrad;
      ctx.fill('evenodd');

      // Subtle red-orange impact flash when ring armor takes cannon hits
      if (ringFlash > 0.03) {
        ctx.fillStyle = `rgba(255, 130, 90, ${(ringFlash * 0.28).toFixed(3)})`;
        ctx.fill('evenodd');
      }

      // Outer & inner brass armor rims
      ctx.strokeStyle = ringDmgFrac > 0.5 ? '#c47858' : '#c29255';
      ctx.lineWidth = 3.6;
      ctx.beginPath(); ctx.arc(0, 0, outerR, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.arc(0, 0, innerR, 0, Math.PI * 2); ctx.stroke();

      // Radial armor panel seam lines around the covered ring
      ctx.strokeStyle = 'rgba(18, 22, 32, 0.72)';
      ctx.lineWidth = 2.0;
      for (let i = 0; i < 24; i++) {
        const a = (i * Math.PI * 2) / 24;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
        ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
        ctx.stroke();
      }

      // Progressive orange hull fracture cracks as ring armor drops below 85%
      if (ringDmgFrac > 0.15) {
        const cracks = Math.ceil(ringDmgFrac * 14);
        ctx.strokeStyle = `rgba(255, 138, 92, ${(0.35 + ringDmgFrac * 0.55).toFixed(3)})`;
        ctx.lineWidth = 2.2;
        for (let ci = 0; ci < cracks; ci++) {
          const ca = ((ci * 2.399) + 0.4) % (Math.PI * 2);
          ctx.beginPath();
          ctx.moveTo(Math.cos(ca) * (innerR + 4), Math.sin(ca) * (innerR + 4));
          ctx.lineTo(Math.cos(ca + 0.04) * midR, Math.sin(ca + 0.04) * midR);
          ctx.lineTo(Math.cos(ca - 0.03) * (outerR - 4), Math.sin(ca - 0.03) * (outerR - 4));
          ctx.stroke();
        }
      }

      // Warm glowing viewport window strips around the inhabited ring cover
      ctx.fillStyle = ringDmgFrac > 0.65 ? 'rgba(255, 140, 100, 0.45)' : 'rgba(255, 222, 158, 0.65)';
      for (let i = 0; i < 24; i++) {
        if (i % 3 === 0) continue;
        const a = ((i + 0.5) * Math.PI * 2) / 24;
        ctx.save();
        ctx.rotate(a);
        ctx.fillRect(midR - 3, -5, 6, 10);
        ctx.restore();
      }

      // 4 symmetric cardinal docking bay housings + recessed airlock doors (so collars emerge cleanly from walls!)
      for (let i = 0; i < OAKHAVEN_DOCK_PORTS.length; i++) {
        const p = OAKHAVEN_DOCK_PORTS[i];
        const isAct = p.id === activePort.id;
        ctx.save();
        ctx.rotate(p.heading);
        const bayW = tileW * 5.1;
        const bayTop = -outerR - tileW * 0.12;
        const bayH = outerR - innerR + tileW * 0.24;
        ctx.fillStyle = '#242c3b';
        ctx.strokeStyle = '#c29255';
        ctx.lineWidth = 2.2;
        ctx.fillRect(-bayW * 0.5, bayTop, bayW, bayH);
        ctx.strokeRect(-bayW * 0.5, bayTop, bayW, bayH);
        // Recessed sealed collar hatch inside the housing face
        ctx.fillStyle = '#141922';
        ctx.fillRect(-tileW * 0.56, bayTop - 1, tileW * 1.12, tileW * 0.26);
        ctx.strokeStyle = isAct && cExt > 0.02 ? pal.good : 'rgba(218, 170, 96, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(-tileW * 0.56, bayTop - 1, tileW * 1.12, tileW * 0.26);
        // Flanking docking guide beacons on each cardinal bay
        ctx.fillStyle = isAct && docked ? pal.good : pal.warn;
        ctx.globalAlpha = pulse;
        ctx.beginPath();
        ctx.arc(-bayW * 0.36, bayTop + 6, 4.2, 0, Math.PI * 2);
        ctx.arc( bayW * 0.36, bayTop + 6, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        // In-world projected docking alignment bracket when approaching this port!
        if (state && state.dockPhase === 'free' && !state.oakhavenHostile && !state.oakhavenRingDestroyed) {
          const dStat = getOakhavenDockStatus();
          if (dStat && dStat.port && dStat.port.id === p.id && dStat.dist <= 6.0) {
            const bCol = dStat.canDock ? pal.good : pal.warn;
            const brW = tileW * 2.2;
            const brY = bayTop - tileW * 0.55;
            const brH = tileW * 0.72;
            ctx.strokeStyle = bCol;
            ctx.lineWidth = dStat.canDock ? 3.2 : 2.2;
            ctx.globalAlpha = 0.62 + 0.34 * pulse;
            ctx.beginPath();
            ctx.moveTo(-brW * 0.5, brY + brH * 0.4); ctx.lineTo(-brW * 0.5, brY); ctx.lineTo(-brW * 0.25, brY);
            ctx.moveTo( brW * 0.25, brY); ctx.lineTo( brW * 0.5, brY); ctx.lineTo( brW * 0.5, brY + brH * 0.4);
            ctx.stroke();
            ctx.globalAlpha = 1;
            const lbl = dStat.canDock ? 'DOCK READY [U]' : `${dStat.dist.toFixed(1)}u · ${dStat.speed.toFixed(2)}spd · ${Math.round(dStat.angErrDeg)}°`;
            ctx.font = '700 10.5px ui-sans-serif, system-ui, sans-serif';
            drawUprightText(lbl, 0, brY - 12, textCounterRot - p.heading, { color: bCol });
          }
        }
        ctx.restore();
      }

      // Live outer ring HP bar above the hub dome once damaged
      if (ringDmgFrac > 0.01) {
        const bw = tileW * 4.2;
        const bh = 7;
        const by = -outerR - 22;
        ctx.fillStyle = 'rgba(10, 14, 22, 0.9)';
        ctx.fillRect(-bw * 0.5, by, bw, bh);
        ctx.fillStyle = ringDmgFrac > 0.6 ? '#ff6f57' : '#f2b45a';
        ctx.fillRect(-bw * 0.5, by, bw * (ringHp / ringMaxHp), bh);
        ctx.strokeStyle = 'rgba(218, 170, 96, 0.65)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(-bw * 0.5, by, bw, bh);
      }
    }

    // Armored circular command hub dome roof (covers full 5x5 CORE HUB!)
    const domeR = tileW * 3.85;
    const dGrad = ctx.createRadialGradient(-domeR * 0.28, -domeR * 0.28, domeR * 0.1, 0, 0, domeR);
    dGrad.addColorStop(0, '#4c5970');
    dGrad.addColorStop(0.6, '#2d3749');
    dGrad.addColorStop(1, '#1a202c');
    ctx.fillStyle = dGrad;
    ctx.strokeStyle = '#c29255';
    ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.arc(0, 0, domeR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Glowing inner command skylight & Oakhaven Defense Turret (with its own HP bar!)
    const oakHostile = !!(state && state.oakhavenHostile);
    const tMaxHp = Math.max(1, Number(state && state.oakhavenTurretMaxHp) || Number(CONFIG.oakhavenTurretMaxHp) || 18);
    const tHp = Math.max(0, Number(state && state.oakhavenTurretHp) ?? tMaxHp);
    const tDead = tHp <= 0;
    ctx.fillStyle = oakHostile ? 'rgba(238, 111, 87, 0.24)' : 'rgba(255, 224, 160, 0.22)';
    ctx.strokeStyle = oakHostile ? pal.bad : (docked ? pal.good : pal.warn);
    ctx.lineWidth = 2.0;
    ctx.beginPath(); ctx.arc(0, 0, domeR * 0.44, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Heavy armored rotating hub dome defense cannon (detailed octagonal turret ring + alternating twin barrels!)
    const tRecL = Math.max(0, Number(state && state.oakhavenTurretRecoilL) || 0) * tileW * 0.20;
    const tRecR = Math.max(0, Number(state && state.oakhavenTurretRecoilR) || 0) * tileW * 0.20;
    const tFlL = Math.max(0, Number(state && state.oakhavenTurretFlashL) || 0);
    const tFlR = Math.max(0, Number(state && state.oakhavenTurretFlashR) || 0);
    ctx.save();
    // Base octagonal armored turret ring with corner bolts
    const ringR = Math.max(18, tileW * 1.15);
    ctx.fillStyle = '#1b2230';
    ctx.strokeStyle = tDead ? '#5c3b3b' : '#a87d4b';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let ov = 0; ov < 8; ov++) {
      const oa = (ov * Math.PI) / 4 + Math.PI / 8;
      if (ov === 0) ctx.moveTo(Math.cos(oa) * ringR, Math.sin(oa) * ringR);
      else ctx.lineTo(Math.cos(oa) * ringR, Math.sin(oa) * ringR);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = tDead ? '#4f3333' : '#d49b54';
    for (let rv = 0; rv < 8; rv++) {
      const ra = (rv * Math.PI) / 4;
      ctx.beginPath();
      ctx.arc(Math.cos(ra) * (ringR * 0.80), Math.sin(ra) * (ringR * 0.80), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.rotate(Number(state && state.oakhavenTurretAngle) || 0);
    // Elevated gun-mount housing shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    roundedRect(-tileW * 0.65 + 3, -tileW * 0.56 + 4, tileW * 1.42, tileW * 1.12, 6);
    ctx.fill();
    // Heavy twin ribbed barrels with cooling coils & brass muzzle brakes (independent alternating recoil & flash!)
    const barrels = [
      { byOff: -tileW * 0.28, tRec: tRecL, tFl: tFlL },
      { byOff:  tileW * 0.10, tRec: tRecR, tFl: tFlR }
    ];
    for (const { byOff, tRec, tFl } of barrels) {
      const bx0 = tileW * 0.22 - tRec;
      const bLen = tileW * 1.65;
      const bH = tileW * 0.18;
      ctx.fillStyle = tDead ? '#241a1a' : '#252e3e';
      ctx.strokeStyle = tDead ? '#5c3b3b' : '#8b9ab0';
      ctx.lineWidth = 1.4;
      ctx.fillRect(bx0, byOff, bLen, bH);
      ctx.strokeRect(bx0, byOff, bLen, bH);
      // Cooling coil glow ribs along each barrel
      if (!tDead) {
        ctx.fillStyle = oakHostile ? '#ff8b73' : '#6cb4ee';
        for (let cr = 0.28; cr <= 0.72; cr += 0.22) {
          ctx.fillRect(bx0 + bLen * cr, byOff + bH * 0.18, tileW * 0.08, bH * 0.64);
        }
      }
      // Brass muzzle brake collar
      ctx.fillStyle = tDead ? '#4f3333' : '#d49b54';
      ctx.fillRect(bx0 + bLen - tileW * 0.16, byOff - 1.5, tileW * 0.16, bH + 3);
      // Forward-flaring muzzle flash anchored at the un-recoiled muzzle tip (barrel kicks back behind the flash!)
      if (!tDead && tFl > 0.05) {
        const mxF = tileW * 0.22 + bLen + 2;
        const myF = byOff + bH * 0.5;
        const fLen = tileW * (0.55 + tFl * 0.65);
        const fW = tileW * (0.20 + tFl * 0.16);
        const fg = ctx.createLinearGradient(mxF, myF, mxF + fLen, myF);
        fg.addColorStop(0, `rgba(255, 245, 200, ${(tFl * 0.95).toFixed(3)})`);
        fg.addColorStop(0.45, `rgba(255, 145, 100, ${(tFl * 0.78).toFixed(3)})`);
        fg.addColorStop(1, 'rgba(255, 110, 80, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.moveTo(mxF, myF - bH * 0.45);
        ctx.quadraticCurveTo(mxF + fLen * 0.4, myF - fW, mxF + fLen, myF);
        ctx.quadraticCurveTo(mxF + fLen * 0.4, myF + fW, mxF, myF + bH * 0.45);
        ctx.closePath();
        ctx.fill();
      }
    }
    // Armored turret hull housing
    ctx.fillStyle = tDead ? '#2b1e1e' : '#3a465c';
    ctx.strokeStyle = tDead ? '#664040' : (oakHostile ? pal.bad : '#c29255');
    ctx.lineWidth = 2.2;
    roundedRect(-tileW * 0.68, -tileW * 0.56, tileW * 1.38, tileW * 1.12, 6);
    ctx.fill(); ctx.stroke();
    // Armor seam panel & inner hatch plate
    ctx.fillStyle = tDead ? '#211717' : '#262f40';
    roundedRect(-tileW * 0.42, -tileW * 0.34, tileW * 0.76, tileW * 0.68, 4);
    ctx.fill();
    // Glowing targeting optic slit
    ctx.fillStyle = tDead ? '#402626' : (oakHostile ? '#ff5f4d' : '#f2b45a');
    ctx.fillRect(tileW * 0.34, -tileW * 0.24, tileW * 0.18, tileW * 0.48);
    ctx.restore();

    // Turret HP bar (shown when hostile or damaged)
    if (oakHostile || tHp < tMaxHp) {
      const bw = tileW * 2.8;
      const by = -domeR - 18;
      ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
      ctx.fillRect(-bw * 0.5, by, bw, 8);
      ctx.fillStyle = tDead ? '#5a3838' : pal.bad;
      ctx.fillRect(-bw * 0.5, by, bw * Math.max(0, Math.min(1, tHp / tMaxHp)), 8);
    }

    // Stenciled "OHS" hull decal on the armored hub dome (matching SS Marigold's "SM" decal)
    ctx.save();
    ctx.rotate(textCounterRot);
    ctx.fillStyle = 'rgba(243, 224, 184, 0.42)';
    ctx.font = `800 ${Math.max(18, Math.round(tileW * 1.1))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('OHS', 0, domeR * 0.72);
    ctx.restore();

    ctx.restore();
  } else {
    // Open walkable 171-tile PURE SQUARE-GRID interior (docked On Deck!)
    for (let i = 0; i < OAKHAVEN_TILES.length; i++) {
      const t = OAKHAVEN_TILES[i];
      if (t.zone === 'st_collar') continue; // drawn above as smooth animated collar
      const tx = ox + t.c * tileW;
      const ty = oy + t.r * tileH;
      const isHub = t.zone === 'st_hub';
      const isSpoke = t.zone.startsWith('st_spoke_');
      ctx.fillStyle = isHub ? '#283242' : isSpoke ? '#2c3749' : '#232d3b';
      ctx.fillRect(tx, ty, tileW + 0.5, tileH + 0.5);
      ctx.strokeStyle = 'rgba(218, 170, 96, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(tx, ty, tileW, tileH);
    }

    // 3) Crisp warm brass perimeter bulkhead wall on every exposed tile edge (zero diagonal seams, zero curved walls!)
    ctx.strokeStyle = '#c29255';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let i = 0; i < OAKHAVEN_TILES.length; i++) {
      const t = OAKHAVEN_TILES[i];
      if (t.zone === 'st_collar') continue;
      const tx = ox + t.c * tileW;
      const ty = oy + t.r * tileH;
      const has = (dc, dr) => {
        const nc = t.c + dc;
        const nr = t.r + dr;
        if (nc === 8 && (nr === 4 || nr === 5)) return cExt >= 0.98;
        return OAKHAVEN_TILE_SET.has(`${nc},${nr}`);
      };
      if (!has(0, -1)) { ctx.moveTo(tx, ty); ctx.lineTo(tx + tileW, ty); }
      if (!has(0,  1)) { ctx.moveTo(tx, ty + tileH); ctx.lineTo(tx + tileW, ty + tileH); }
      if (!has(-1, 0)) { ctx.moveTo(tx, ty); ctx.lineTo(tx, ty + tileH); }
      if (!has(1,  0)) { ctx.moveTo(tx + tileW, ty); ctx.lineTo(tx + tileW, ty + tileH); }
    }
    ctx.stroke();

    // Extra solid brass wall shoulders flanking the inner collar doorway so it never floats detached
    const cjY = oy + 6 * tileH;
    const cjLeft = ox + 8 * tileW;
    const cjRight = ox + 9 * tileW;
    ctx.strokeStyle = '#c29255';
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(cjLeft - 8, cjY); ctx.lineTo(cjLeft + 8, cjY);
    ctx.moveTo(cjRight - 8, cjY); ctx.lineTo(cjRight + 8, cjY);
    ctx.stroke();

    // Retracted extendable collar housings & interior airlock bays on the 3 inactive dock ports
    // (Leaves the active extended collar at angle 0 completely untouched!)
    const dockPortAngles = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
    for (let di = 0; di < dockPortAngles.length; di++) {
      const ang = dockPortAngles[di];
      if (ang === 0 && cExt > 0.02) continue;
      ctx.save();
      ctx.translate(ringCx, ringCy);
      ctx.rotate(ang);
      const wallY = -13.5 * tileH;
      const halfCW = tileW * 0.5;
      const stubH = tileH * 0.28;
      const apronH = tileH * 0.34;

      // Subtle interior floor threshold apron & amber warning ticks showing where the collar opens
      ctx.fillStyle = '#1d2635';
      ctx.fillRect(-halfCW * 1.12, wallY + 1, tileW * 1.12, apronH);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfCW * 1.12, wallY + apronH - 5, tileW * 1.12, 5);
      ctx.clip();
      ctx.strokeStyle = 'rgba(242, 180, 90, 0.38)';
      ctx.lineWidth = 3.5;
      for (let sxH = -halfCW * 1.4; sxH < halfCW * 1.4; sxH += 9) {
        ctx.beginPath();
        ctx.moveTo(sxH, wallY + apronH + 1);
        ctx.lineTo(sxH + 7, wallY + apronH - 6);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(194, 146, 85, 0.32)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(-halfCW * 1.12, wallY + 1, tileW * 1.12, apronH);

      // Compact retracted accordion collar stub protruding just outside the outer wall
      ctx.fillStyle = '#202938';
      ctx.fillRect(-halfCW, wallY - stubH, tileW, stubH + 1);
      // Folded collar bellows ribs
      ctx.strokeStyle = 'rgba(218, 170, 96, 0.42)';
      ctx.lineWidth = 1.3;
      const rib1 = wallY - stubH * 0.34;
      const rib2 = wallY - stubH * 0.67;
      ctx.beginPath();
      ctx.moveTo(-halfCW + 2, rib1); ctx.lineTo(halfCW - 2, rib1);
      ctx.moveTo(-halfCW + 2, rib2); ctx.lineTo(halfCW - 2, rib2);
      ctx.stroke();
      // Brass housing frame + sealed outer cap
      ctx.strokeStyle = '#c29255';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-halfCW, wallY + 1);
      ctx.lineTo(-halfCW, wallY - stubH);
      ctx.lineTo(halfCW, wallY - stubH);
      ctx.lineTo(halfCW, wallY + 1);
      ctx.stroke();
      // Dark backing bar & standby amber collar lights
      ctx.fillStyle = '#364256';
      ctx.fillRect(-halfCW + 1.5, wallY - stubH + 1, tileW - 3, 5);
      ctx.fillStyle = pal.warn;
      ctx.globalAlpha = 0.4 + 0.55 * pulse;
      ctx.fillRect(-halfCW + 5, wallY - stubH + 1.5, 9, 3.5);
      ctx.fillRect(halfCW - 14, wallY - stubH + 1.5, 9, 3.5);
      ctx.globalAlpha = 1;

      // Flush twin-leaf sealed bulkhead hatch across the inner wall face
      ctx.fillStyle = '#2d3749';
      ctx.fillRect(-halfCW + 2, wallY - 3, tileW - 4, 7);
      ctx.strokeStyle = '#c29255';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(-halfCW + 2, wallY - 3, tileW - 4, 7);
      // Center seam + locking latches
      ctx.strokeStyle = '#141a24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, wallY - 3);
      ctx.lineTo(0, wallY + 4);
      ctx.stroke();
      ctx.fillStyle = '#f2b45a';
      ctx.fillRect(-5, wallY - 0.5, 3, 2);
      ctx.fillRect(2, wallY - 0.5, 3, 2);

      // Matching brass wall shoulders flanking the doorway
      ctx.strokeStyle = '#c29255';
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.moveTo(-halfCW - 8, wallY); ctx.lineTo(-halfCW + 8, wallY);
      ctx.moveTo(halfCW - 8, wallY); ctx.lineTo(halfCW + 8, wallY);
      ctx.stroke();

      ctx.restore();
    }

    // 4) Subtle room/hub corner labels (rotated to match the active docking port!)
    const portOrder = ['north', 'east', 'south', 'west'];
    const portNames = { north: 'NORTH DOCK', east: 'EAST DOCK', south: 'SOUTH DOCK', west: 'WEST DOCK' };
    const slotKeys = ['st_north', 'st_east', 'st_south', 'st_west'];
    const portShift = Math.max(0, portOrder.indexOf(activePort.id));
    const slotLabelMap = {};
    for (let i = 0; i < 4; i++) {
      slotLabelMap[slotKeys[i]] = portNames[portOrder[(i + portShift) % 4]];
    }
    for (const [key, r] of Object.entries(rects)) {
      if (key === 'st_collar' && cExt < 0.98) continue;
      const lbl = slotLabelMap[key] || r.label;
      if (lbl) drawCornerRoomTag(r, lbl, textCounterRot);
    }

    // 5) Subtle seam outline & stenciled "OHS" floor decal inside the 5x5 CORE HUB
    const hubRct = rects.st_hub;
    if (hubRct) {
      ctx.strokeStyle = state && state.oakhavenHostile ? 'rgba(238, 111, 87, 0.72)' : 'rgba(218, 170, 96, 0.55)';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(hubRct.x, hubRct.y, hubRct.w, hubRct.h);
      ctx.save();
      ctx.translate(hubRct.x + hubRct.w * 0.5, hubRct.y + hubRct.h * 0.5);
      ctx.rotate(textCounterRot);
      ctx.fillStyle = 'rgba(243, 224, 184, 0.14)';
      ctx.font = `800 ${Math.max(24, Math.round(tileW * 1.35))}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('OHS', 0, 0);
      ctx.restore();

      // Friendly Trade Kiosk terminal dead center in the 5x5 CORE HUB!
      const kx = hubRct.x + hubRct.w * 0.5;
      const ky = hubRct.y + hubRct.h * 0.5;
      const khost = !!(state && state.oakhavenHostile);
      ctx.save();
      ctx.fillStyle = khost ? '#2e1d20' : '#1b2b38';
      ctx.strokeStyle = khost ? pal.bad : '#f2b45a';
      ctx.lineWidth = 1.8;
      roundedRect(kx - 16, ky - 16, 32, 32, 6);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = khost ? pal.bad : '#58c0ae';
      ctx.fillRect(kx - 9, ky - 8, 18, 9);
      ctx.fillStyle = khost ? '#ff9aa3' : '#ffe2a3';
      ctx.font = '700 8px ui-sans-serif, system-ui, sans-serif';
      drawUprightText(khost ? 'LOCKED' : 'KIOSK', kx, ky + 9, textCounterRot, { color: khost ? '#ff9aa3' : '#ffe2a3' });
      const nearK = state.crew && isDockedAtOakhaven() && Math.hypot((state.crew.x - (SHIP_GRID.originX + 8.5 * SHIP_GRID.tileW)) / SHIP_GRID.tileW, (state.crew.y - (SHIP_GRID.originY + 19.5 * SHIP_GRID.tileH)) / SHIP_GRID.tileH) <= 1.65;
      if (nearK) {
        ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
        drawUprightText(khost ? 'HOSTILE' : '[E] Kiosk', kx, ky - 26, textCounterRot, { color: khost ? pal.bad : '#f2b45a' });
      }
      ctx.restore();

      // Non-interactable, shootable Turret Control Core (5x5 CORE HUB upper-left: tx=7.1, ty=18.1)
      const tcx = ox + 7.1 * tileW;
      const tcy = oy + 18.1 * tileH;
      const cMax = Math.max(1, Number(state && state.turretCtrlMaxHp) || Number(CONFIG.turretCtrlMaxHp) || 12);
      const cCur = Math.max(0, Number(state && state.turretCtrlHp) ?? cMax);
      const domeDead = (Number(state && state.oakhavenTurretHp) ?? 1) <= 0;
      const tOff = cCur <= 0 || domeDead;
      ctx.save();
      ctx.fillStyle = tOff ? '#261a1b' : '#2d3749';
      ctx.strokeStyle = tOff ? '#6b3b3b' : (khost ? pal.bad : '#d49b54');
      ctx.lineWidth = 2.0;
      roundedRect(tcx - 15, tcy - 15, 30, 30, 5);
      ctx.fill(); ctx.stroke();
      // Glowing turret control optic core
      ctx.fillStyle = tOff ? '#3d2424' : (khost ? '#ff6f57' : '#f2b45a');
      ctx.beginPath(); ctx.arc(tcx, tcy - 2, 6, 0, Math.PI * 2); ctx.fill();
      ctx.font = '700 7.5px ui-sans-serif, system-ui, sans-serif';
      drawUprightText(tOff ? 'OFFLINE' : 'TURRET', tcx, tcy + 9, textCounterRot, { color: tOff ? '#b07070' : '#ffe2a3' });
      // Live HP bar directly beneath when damaged or hostile
      if (cCur < cMax || khost || domeDead) {
        const bw = 34;
        ctx.fillStyle = 'rgba(10, 14, 22, 0.9)';
        ctx.fillRect(tcx - bw * 0.5, tcy + 18, bw, 4.5);
        ctx.fillStyle = tOff ? '#5c3b3b' : pal.bad;
        ctx.fillRect(tcx - bw * 0.5, tcy + 18, bw * (tOff ? 0 : cCur / cMax), 4.5);
      }
      ctx.restore();
    }
  }

  // 5.5) Oakhaven Station regenerating defense shield dome (absorbs ship cannon pulses!)
  if (showCover) {
    const shMax = Math.max(1, Number(state && state.oakhavenShieldMax) || Number(CONFIG.oakhavenShieldMax) || 28);
    const shHp = Math.max(0, Number(state && state.oakhavenShieldHp) ?? shMax);
    const shDown = Math.max(0, Number(state && state.oakhavenShieldDownTimer) || 0);
    const shFlash = Math.max(0, Math.min(1, Number(state && state.oakhavenShieldFlash) || 0));
    const shAng = Number(state && state.oakhavenShieldHitAngle) || 0;
    const shieldR = outerR + tileW * 1.15;
    if (shDown <= 0 && shHp > 0) {
      const frac = Math.max(0, Math.min(1, shHp / shMax));
      ctx.save();
      ctx.translate(ringCx, ringCy);
      // Subtle continuous station shield shell (brightens clearly when under fire!)
      ctx.beginPath();
      ctx.arc(0, 0, shieldR, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(92, 198, 255, ${(0.025 + shFlash * 0.08).toFixed(3)})`;
      ctx.fill();
      ctx.strokeStyle = (state && state.oakhavenHostile)
        ? `rgba(255, 130, 110, ${(0.18 + frac * 0.16 + shFlash * 0.48).toFixed(3)})`
        : `rgba(116, 214, 255, ${(0.16 + frac * 0.16 + shFlash * 0.48).toFixed(3)})`;
      ctx.lineWidth = 2.0 + shFlash * 3.0;
      ctx.stroke();
      // Localized glowing hit-ripple arc facing the incoming cannon pulse
      if (shFlash > 0.03) {
        ctx.beginPath();
        ctx.arc(0, 0, shieldR, shAng - 0.55, shAng + 0.55);
        ctx.strokeStyle = `rgba(215, 248, 255, ${(shFlash * 0.95).toFixed(3)})`;
        ctx.lineWidth = 5.5 + shFlash * 5.0;
        ctx.stroke();
      }
      ctx.restore();
    } else if (shDown > 0 && shFlash > 0.05) {
      // Brief sparks on hull while shield is rebooting
      ctx.save();
      ctx.translate(ringCx, ringCy);
      ctx.strokeStyle = `rgba(255, 160, 120, ${(shFlash * 0.55).toFixed(3)})`;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([14, 18]);
      ctx.beginPath();
      ctx.arc(0, 0, shieldR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
  return showCover ? null : rects;
}

function drawShipDoors(sx, sy, shipW, shipH, extraRects = null) {
  const pal = getStatusPalette();
  const fullyDocked = isDockedAtOakhaven() && (Number(state && state.collarExtend) || 0) >= 0.98;
  for (let i = 0; i < shipDoors.length; i++) {
    const d = shipDoors[i];
    if (d.isCollarInner && !extraRects) continue;
    const rA = roomRects[d.a] || (extraRects && extraRects[d.a]);
    const rB = roomRects[d.b] || (extraRects && extraRects[d.b]);
    if (d.standalone) {
      if (!extraRects) continue;
    } else if (d.isAirlock) {
      if (!rA) continue;
    } else if (!rA || !rB) {
      continue;
    }
    const isStationDoor = d.faction === 'station';
    const isLockedHostile = (isStationDoor && !!(state && state.oakhavenHostile) && !d.broken && d.open < 0.35) || (isAirlockDoorLockedByAtmo(d) && !d.broken);

    ctx.save();
    if (d.dir === 'v') {
      // Vertical bulkhead seam centered cleanly inside a single tile edge
      const mx = sx + shipW * (SHIP_GRID.originX + d.tx * SHIP_GRID.tileW);
      const my = sy + shipH * (SHIP_GRID.originY + d.ty * SHIP_GRID.tileH);
      if (shipW > 0 && shipH > 0) {
        d.nx = (mx - sx) / shipW;
        d.ny = (my - sy) / shipH;
      }
      let gapW = 6.5;
      if (rA && rB) {
        const left = rA.x < rB.x ? rA : rB;
        const right = rA.x < rB.x ? rB : rA;
        gapW = Math.max(5.5, right.x - (left.x + left.w) + 5.5);
      }
      const tilePx = Math.max(12, shipH * SHIP_GRID.tileH);
      const doorH = tilePx * 0.86; // longer visual doorway so crew pass cleanly inside frame!
      const leafH = d.broken ? 2.5 : (doorH * 0.5) * (1 - d.open * 0.88);
      const doorHpFrac = Math.max(0, Math.min(1, (Number(d.hp ?? 100)) / Math.max(1, Number(d.maxHp ?? 100))));
      const isDamaged = !d.broken && doorHpFrac < 0.995;

      // Recessed dark doorway frame
      ctx.fillStyle = d.broken ? '#241214' : '#0d121a';
      ctx.fillRect(mx - gapW * 0.5, my - doorH * 0.5, gapW, doorH);
      // Subtle threshold glow when open/opening (coral warning if broken/jammed!)
      if (d.broken) {
        ctx.fillStyle = 'rgba(238, 111, 87, 0.26)';
        ctx.fillRect(mx - gapW * 0.42, my - doorH * 0.46, gapW * 0.84, doorH * 0.92);
      } else if (d.open > 0.05) {
        ctx.fillStyle = isStationDoor
          ? `rgba(116, 214, 255, ${(0.18 * d.open).toFixed(3)})`
          : `rgba(242, 180, 90, ${(0.18 * d.open).toFixed(3)})`;
        ctx.fillRect(mx - gapW * 0.35, my - doorH * 0.46, gapW * 0.7, doorH * 0.92);
      }
      // Frame rails (station doors use cool cyan-steel trim; coral-red when locked down hostile!)
      ctx.strokeStyle = d.broken ? pal.bad : isLockedHostile ? pal.bad : isDamaged ? pal.warn : (isStationDoor ? 'rgba(116, 206, 232, 0.72)' : 'rgba(212, 155, 84, 0.55)');
      ctx.lineWidth = d.broken || isLockedHostile ? 1.6 : 1.25;
      ctx.strokeRect(mx - gapW * 0.5, my - doorH * 0.5, gapW, doorH);
      // Sliding door leaves (top & bottom retract symmetrically; scorched stubs if jammed open)
      ctx.fillStyle = d.broken ? '#6b3332' : isLockedHostile ? '#5a2b30' : isDamaged ? '#695348' : (isStationDoor ? '#2c4252' : '#2f3746');
      ctx.fillRect(mx - gapW * 0.42, my - doorH * 0.5, gapW * 0.84, leafH);
      ctx.fillRect(mx - gapW * 0.42, my + doorH * 0.5 - leafH, gapW * 0.84, leafH);
      ctx.strokeStyle = d.broken || isLockedHostile ? pal.bad : (isStationDoor ? '#74cee8' : '#d49b54');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx - gapW * 0.42, my - doorH * 0.5 + leafH);
      ctx.lineTo(mx + gapW * 0.42, my - doorH * 0.5 + leafH);
      ctx.moveTo(mx - gapW * 0.42, my + doorH * 0.5 - leafH);
      ctx.lineTo(mx + gapW * 0.42, my + doorH * 0.5 - leafH);
      ctx.stroke();

      // Tiny vertical HP bar beside damaged/broken door
      if (isDamaged || d.broken) {
        const bx = mx + gapW * 0.5 + 3;
        const bh = Math.max(14, doorH * 0.72);
        const by = my - bh * 0.5;
        ctx.fillStyle = 'rgba(10, 14, 22, 0.90)';
        ctx.fillRect(bx, by, 3.2, bh);
        if (doorHpFrac > 0) {
          ctx.fillStyle = doorHpFrac < 0.5 ? pal.bad : pal.warn;
          ctx.fillRect(bx, by + bh * (1 - doorHpFrac), 3.2, bh * doorHpFrac);
        }
      }
    } else {
      // Horizontal bulkhead seam centered cleanly inside a single tile edge
      const mx = sx + shipW * (SHIP_GRID.originX + d.tx * SHIP_GRID.tileW);
      const my = sy + shipH * (SHIP_GRID.originY + d.ty * SHIP_GRID.tileH);
      if (shipW > 0 && shipH > 0) {
        d.nx = (mx - sx) / shipW;
        d.ny = (my - sy) / shipH;
      }
      let gapH = 6.5;
      if (rA && rB) {
        const top = rA.y < rB.y ? rA : rB;
        const bot = rA.y < rB.y ? rB : rA;
        gapH = Math.max(5.5, bot.y - (top.y + top.h) + 5.5);
      }
      const tilePx = Math.max(12, shipH * SHIP_GRID.tileH);
      const doorW = tilePx * 0.86; // longer visual doorway so crew pass cleanly inside frame!
      const leafW = d.broken ? 2.5 : (doorW * 0.5) * (1 - d.open * 0.88);
      const doorHpFrac = Math.max(0, Math.min(1, (Number(d.hp ?? 100)) / Math.max(1, Number(d.maxHp ?? 100))));
      const isDamaged = !d.broken && doorHpFrac < 0.995;

      // Recessed dark doorway frame
      ctx.fillStyle = d.broken ? '#241214' : '#0d121a';
      ctx.fillRect(mx - doorW * 0.5, my - gapH * 0.5, doorW, gapH);
      // Subtle threshold glow when open/opening (coral warning if broken/jammed!)
      if (d.broken) {
        ctx.fillStyle = 'rgba(238, 111, 87, 0.26)';
        ctx.fillRect(mx - doorW * 0.46, my - gapH * 0.42, doorW * 0.92, gapH * 0.84);
      } else if (d.open > 0.05) {
        ctx.fillStyle = isStationDoor
          ? `rgba(116, 214, 255, ${(0.18 * d.open).toFixed(3)})`
          : `rgba(242, 180, 90, ${(0.18 * d.open).toFixed(3)})`;
        ctx.fillRect(mx - doorW * 0.46, my - gapH * 0.35, doorW * 0.92, gapH * 0.7);
      }
      // Frame rails (station doors use cool cyan-steel trim; coral-red when locked down hostile!)
      ctx.strokeStyle = d.broken ? pal.bad : isLockedHostile ? pal.bad : isDamaged ? pal.warn : (isStationDoor ? 'rgba(116, 206, 232, 0.72)' : 'rgba(212, 155, 84, 0.55)');
      ctx.lineWidth = d.broken || isLockedHostile ? 1.6 : 1.25;
      ctx.strokeRect(mx - doorW * 0.5, my - gapH * 0.5, doorW, gapH);
      // Sliding door leaves (left & right retract symmetrically; scorched stubs if jammed open)
      ctx.fillStyle = d.broken ? '#6b3332' : isLockedHostile ? '#5a2b30' : isDamaged ? '#695348' : (isStationDoor ? '#2c4252' : '#2f3746');
      ctx.fillRect(mx - doorW * 0.5, my - gapH * 0.42, leafW, gapH * 0.84);
      ctx.fillRect(mx + doorW * 0.5 - leafW, my - gapH * 0.42, leafW, gapH * 0.84);
      ctx.strokeStyle = d.broken || isLockedHostile ? pal.bad : (isStationDoor ? '#74cee8' : '#d49b54');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx - doorW * 0.5 + leafW, my - gapH * 0.42);
      ctx.lineTo(mx - doorW * 0.5 + leafW, my + gapH * 0.42);
      ctx.moveTo(mx + doorW * 0.5 - leafW, my - gapH * 0.42);
      ctx.lineTo(mx + doorW * 0.5 - leafW, my + gapH * 0.42);
      ctx.stroke();

      // Tiny horizontal HP bar below damaged/broken door
      if (isDamaged || d.broken) {
        const bw = Math.max(16, doorW * 0.72);
        const bx = mx - bw * 0.5;
        const by = my + gapH * 0.5 + 3;
        ctx.fillStyle = 'rgba(10, 14, 22, 0.90)';
        ctx.fillRect(bx, by, bw, 3.2);
        if (doorHpFrac > 0) {
          ctx.fillStyle = doorHpFrac < 0.5 ? pal.bad : pal.warn;
          ctx.fillRect(bx, by, bw * doorHpFrac, 3.2);
        }
      }
    }
    ctx.restore();
  }
}


function drawShieldWheel() {
  const wc = document.getElementById('shieldWheelCanvas');
  if (!wc || !state) return;
  const wctx = wc.getContext('2d');
  const W = wc.width;
  const H = wc.height;
  const cx = W / 2;
  const cy = H / 2;
  const R = 70;
  wctx.clearRect(0, 0, W, H);

  // Subtle slate backing disc
  wctx.save();
  wctx.beginPath();
  wctx.arc(cx, cy, R + 12, 0, Math.PI * 2);
  wctx.fillStyle = '#0e141f';
  wctx.fill();
  wctx.lineWidth = 2;
  wctx.strokeStyle = 'rgba(242, 180, 90, 0.25)';
  wctx.stroke();

  // Seamless single continuous gradient ring (no dividing seams)
  const maxS = Math.max(0.01, CONFIG.shieldBiasStrength || 0.5);
  const curS = Math.max(0, Number(state.shieldBiasStrengthCur) || 0);
  const bNorm = Math.min(1, curS / maxS);
  const active = bNorm > 0.01;
  const bAng = state.shieldBiasAngle || 0;
  const targetActive = Boolean(state.shieldBiasTargetActive);
  const tAng = state.shieldBiasTargetAngle || 0;

  wctx.beginPath();
  wctx.arc(cx, cy, R, 0, Math.PI * 2);
  if (active) {
    const px = cx + Math.cos(bAng) * R;
    const py = cy + Math.sin(bAng) * R;
    const ox = cx - Math.cos(bAng) * R;
    const oy = cy - Math.sin(bAng) * R;
    const rg = wctx.createLinearGradient(ox, oy, px, py);
    const lowR = Math.round(88 + bNorm * (68 - 88));
    const lowG = Math.round(192 + bNorm * (94 - 192));
    const lowB = Math.round(174 + bNorm * (118 - 174));
    const lowA = 0.58 - bNorm * 0.34;
    const hiR = Math.round(88 + bNorm * (126 - 88));
    const hiG = Math.round(192 + bNorm * (250 - 192));
    const hiB = Math.round(174 + bNorm * (232 - 174));
    const hiA = 0.58 + bNorm * 0.38;
    rg.addColorStop(0.0, `rgba(${lowR}, ${lowG}, ${lowB}, ${lowA})`);
    rg.addColorStop(0.5, 'rgba(88, 192, 174, 0.58)');
    rg.addColorStop(1.0, `rgba(${hiR}, ${hiG}, ${hiB}, ${hiA})`);
    wctx.strokeStyle = rg;
    wctx.lineWidth = 10 + bNorm * 3;
  } else {
    wctx.strokeStyle = 'rgba(88, 192, 174, 0.56)';
    wctx.lineWidth = 9;
  }
  wctx.stroke();

  // Cardinal tick marks
  wctx.strokeStyle = 'rgba(248, 236, 212, 0.32)';
  wctx.lineWidth = 2;
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI * 0.5;
    wctx.beginPath();
    wctx.moveTo(cx + Math.cos(a) * (R - 14), cy + Math.sin(a) * (R - 14));
    wctx.lineTo(cx + Math.cos(a) * (R - 22), cy + Math.sin(a) * (R - 22));
    wctx.stroke();
  }

  // Tiny ship silhouette pointing Fore (+X / right)
  wctx.save();
  wctx.translate(cx, cy);
  wctx.fillStyle = '#364155';
  wctx.strokeStyle = '#d49b54';
  wctx.lineWidth = 2.5;
  wctx.beginPath();
  wctx.moveTo(22, 0);
  wctx.lineTo(-14, -12);
  wctx.lineTo(-9, 0);
  wctx.lineTo(-14, 12);
  wctx.closePath();
  wctx.fill();
  wctx.stroke();
  wctx.restore();

  // Clickable center Neutral hub (ring + crisp N glyph)
  const hubR = 13;
  const isNeutralTarget = !targetActive;
  wctx.save();
  wctx.beginPath();
  wctx.arc(cx, cy, hubR + 5, 0, Math.PI * 2);
  wctx.strokeStyle = isNeutralTarget ? 'rgba(122, 245, 226, 0.35)' : 'rgba(242, 180, 90, 0.24)';
  wctx.lineWidth = 1.5;
  wctx.stroke();

  wctx.beginPath();
  wctx.arc(cx, cy, hubR, 0, Math.PI * 2);
  wctx.fillStyle = isNeutralTarget ? '#5ed9c6' : '#1f2838';
  wctx.fill();
  wctx.lineWidth = 2;
  wctx.strokeStyle = isNeutralTarget ? '#eafffc' : 'rgba(242, 180, 90, 0.55)';
  wctx.stroke();

  wctx.font = '800 11px ui-sans-serif, system-ui, sans-serif';
  wctx.textAlign = 'center';
  wctx.textBaseline = 'middle';
  wctx.fillStyle = isNeutralTarget ? '#0d1820' : 'rgba(243, 233, 216, 0.80)';
  wctx.fillText('N', cx, cy + 0.5);
  wctx.restore();

  // Hollow/dashed target reticle whenever target is active & still catching up
  const angErr = targetActive ? Math.abs(shortestAngleDiff(bAng, tAng)) : 0;
  const isSlewing = (targetActive && (!active || angErr > 0.02 || bNorm < 0.98)) || (!targetActive && active);
  if (targetActive && isSlewing) {
    const tx = cx + Math.cos(tAng) * R;
    const ty = cy + Math.sin(tAng) * R;
    wctx.save();
    wctx.setLineDash([4, 3]);
    wctx.beginPath();
    wctx.arc(tx, ty, 13, 0, Math.PI * 2);
    wctx.strokeStyle = '#f2b45a';
    wctx.lineWidth = 2.5;
    wctx.stroke();
    wctx.setLineDash([]);
    wctx.restore();
  }

  // Live solid handle knob sweeping smoothly into position
  if (active) {
    const hx = cx + Math.cos(bAng) * R;
    const hy = cy + Math.sin(bAng) * R;
    wctx.beginPath();
    wctx.arc(hx, hy, 11.5, 0, Math.PI * 2);
    wctx.fillStyle = '#7af5e2';
    wctx.fill();
    wctx.lineWidth = 3;
    wctx.strokeStyle = '#121822';
    wctx.stroke();
    wctx.beginPath();
    wctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
    wctx.fillStyle = '#f2b45a';
    wctx.fill();
  }

  wctx.restore();
}


/* ---------- CANVAS RENDERING ---------- */

function syncMobileContextHeight() {
  return;
  const ctxEl = document.getElementById('contextConsole');
  if (!ctxEl) return;
  if (window.innerWidth > 768) {
    ctxEl.style.height = '';
    ctxEl.style.minHeight = '';
    return;
  }
  const panes = Array.from(ctxEl.querySelectorAll('.ctx-pane'));
  if (!panes.length) return;
  const saved = panes.map(p => ({
    el: p,
    wasActive: p.classList.contains('active'),
    display: p.style.display,
    position: p.style.position,
    visibility: p.style.visibility,
    left: p.style.left,
    top: p.style.top,
    width: p.style.width,
    pointerEvents: p.style.pointerEvents
  }));
  const w = ctxEl.clientWidth || Math.max(240, window.innerWidth - 28);
  let maxH = 0;
  saved.forEach(s => {
    const p = s.el;
    p.style.display = 'flex';
    p.style.visibility = 'hidden';
    p.style.position = 'absolute';
    p.style.left = '-9999px';
    p.style.top = '0';
    p.style.width = w + 'px';
    p.style.pointerEvents = 'none';
    const h = p.scrollHeight || p.getBoundingClientRect().height || 0;
    if (h > maxH) maxH = h;
  });
  saved.forEach(s => {
    const p = s.el;
    p.style.display = s.display;
    p.style.position = s.position;
    p.style.visibility = s.visibility;
    p.style.left = s.left;
    p.style.top = s.top;
    p.style.width = s.width;
    p.style.pointerEvents = s.pointerEvents;
  });
  const lockedH = Math.ceil(maxH + 4);
  ctxEl.style.minHeight = lockedH + 'px';
  ctxEl.style.height = lockedH + 'px';
}

function resizeCanvas() {
  const rect = viewportWrap.getBoundingClientRect();
  setCurrentDpr(Math.min(window.devicePixelRatio || 1, 2));
  canvas.width = Math.max(1, Math.ceil(rect.width * currentDpr));
  canvas.height = Math.max(1, Math.ceil(rect.height * currentDpr));
  ctx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
  syncMobileContextHeight();
}

function roundedRect(x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// World-space orbital station rendered at real physical scale relative to SS Marigold
function drawWorldStation(cx, cy, radius, accentColor, label, dockSide, timeSec) {
  ctx.save();
  ctx.translate(cx, cy);

  // Subtle soft ambient station glow behind hull
  const halo = ctx.createRadialGradient(0, 0, radius * 0.3, 0, 0, radius * 1.45);
  halo.addColorStop(0, dockSide === 'right' ? 'rgba(88, 192, 174, 0.14)' : 'rgba(242, 180, 90, 0.16)');
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 1.45, 0, Math.PI * 2);
  ctx.fill();

  // Vertical solar / radiator wings (top & bottom)
  const wingW = radius * 0.24;
  const wingH = radius * 0.42;
  for (const wy of [-radius - wingH * 0.88, radius - wingH * 0.12]) {
    ctx.fillStyle = '#1b283b';
    ctx.strokeStyle = 'rgba(218, 162, 82, 0.55)';
    ctx.lineWidth = 2.2;
    ctx.fillRect(-wingW / 2, wy, wingW, wingH);
    ctx.strokeRect(-wingW / 2, wy, wingW, wingH);

    // Grid lines on solar panel
    ctx.strokeStyle = 'rgba(116, 172, 212, 0.25)';
    ctx.lineWidth = 1.1;
    for (let i = 1; i <= 3; i++) {
      const ly = wy + (wingH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(-wingW / 2 + 2, ly);
      ctx.lineTo(wingW / 2 - 2, ly);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, wy + 2);
    ctx.lineTo(0, wy + wingH - 2);
    ctx.stroke();
  }

  // Heavy structural cross-truss spokes
  ctx.strokeStyle = '#333d50';
  ctx.lineWidth = Math.max(14, radius * 0.11);
  ctx.beginPath();
  ctx.moveTo(-radius * 0.92, 0); ctx.lineTo(radius * 0.92, 0);
  ctx.moveTo(0, -radius * 0.92); ctx.lineTo(0, radius * 0.92);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(218, 162, 82, 0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-radius * 0.88, -radius * 0.04); ctx.lineTo(radius * 0.88, -radius * 0.04);
  ctx.moveTo(-radius * 0.88, radius * 0.04); ctx.lineTo(radius * 0.88, radius * 0.04);
  ctx.stroke();

  // Outer pressurized ring habitat
  const ringW = Math.max(26, radius * 0.17);
  ctx.strokeStyle = '#252d3c';
  ctx.lineWidth = ringW;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.84, 0, Math.PI * 2);
  ctx.stroke();

  // Outer & inner brass trim rings
  ctx.strokeStyle = '#a87d4b';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.84 + ringW / 2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(232, 196, 136, 0.55)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.84 - ringW / 2, 0, Math.PI * 2);
  ctx.stroke();

  // Ring panel seams
  ctx.save();
  ctx.strokeStyle = 'rgba(10, 14, 22, 0.65)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI * 2) / 16;
    const r0 = radius * 0.84 - ringW / 2;
    const r1 = radius * 0.84 + ringW / 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.restore();

  // Warm lit porthole windows around the habitat ring
  for (let i = 0; i < 24; i++) {
    const a = (i * Math.PI * 2) / 24 + 0.08;
    const wr = radius * 0.84;
    const wx = Math.cos(a) * wr;
    const wy = Math.sin(a) * wr;
    const lit = (i * 7 + Math.floor(timeSec * 0.15)) % 5 !== 0;
    if (lit) {
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 224, 152, 0.88)' : 'rgba(164, 226, 218, 0.55)';
      ctx.beginPath();
      ctx.arc(wx, wy, Math.max(2.4, radius * 0.014), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Projecting docking collar & illuminated bay facing SS Marigold
  const dir = dockSide === 'right' ? 1 : -1;
  const armStart = dir * (radius * 0.72);
  const armLen = radius * 0.42;
  const armH = radius * 0.30;
  const armX = dir > 0 ? armStart : armStart - armLen;

  ctx.fillStyle = '#2c3547';
  ctx.strokeStyle = '#c29255';
  ctx.lineWidth = 3;
  roundedRect(armX, -armH / 2, armLen, armH, 6);
  ctx.fill();
  ctx.stroke();

  // Recessed dark bay opening with warm interior landing lights
  const bayX = dir > 0 ? armX + armLen - 22 : armX + 4;
  ctx.fillStyle = '#101620';
  ctx.fillRect(bayX, -armH * 0.34, 18, armH * 0.68);

  const pulse = 0.45 + 0.55 * Math.sin(timeSec * 3.8);
  ctx.fillStyle = accentColor;
  ctx.globalAlpha = pulse;
  for (const ly of [-armH * 0.40, armH * 0.40]) {
    ctx.beginPath();
    ctx.arc(bayX + 9, ly, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Central core hub dome
  const hubR = radius * 0.34;
  const hubGrad = ctx.createRadialGradient(-hubR * 0.25, -hubR * 0.25, hubR * 0.1, 0, 0, hubR);
  hubGrad.addColorStop(0, '#445066');
  hubGrad.addColorStop(0.55, '#2b3444');
  hubGrad.addColorStop(1, '#191f2b');
  ctx.fillStyle = hubGrad;
  ctx.beginPath();
  ctx.arc(0, 0, hubR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#c29255';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // Inner warm command dome
  ctx.fillStyle = 'rgba(255, 224, 160, 0.22)';
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, hubR * 0.48, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Rotating central beacon
  const blink = 0.45 + 0.55 * Math.sin(timeSec * 3.2);
  ctx.fillStyle = accentColor;
  ctx.globalAlpha = blink;
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(5, radius * 0.032), 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  // Station nameplate kept upright on screen in all camera modes
  if (label) {
    ctx.fillStyle = 'rgba(235, 224, 200, 0.86)';
    ctx.font = `700 ${Math.max(14, Math.round(radius * 0.065))}px ui-sans-serif, system-ui, sans-serif`;
    drawUprightText(label.toUpperCase(), 0, radius * 0.58, -getCameraRotation(), {
      color: 'rgba(235, 224, 200, 0.88)'
    });
  }

  ctx.restore();
}

function drawWorldStations(sx, sy, shipW, shipH) {
  const timeSec = performance.now() * 0.001;
  const radius = shipW * CONFIG.stationRingRadiusRatio * CONFIG.stationScaleMultiplier;
  const shipCx = sx + shipW * 0.5;
  const shipCy = sy + shipH * 0.52;
  const collarExtent = radius * 1.14;
  const dockGap = shipW * CONFIG.stationDockGapRatio;
  const span = CONFIG.stationTravelSpanRatio;

  // Departure: Oakhaven Station anchored at world (0,0) as a crisp square-grid orbital ring!
  const oakOffX = (0 - state.shipX) * shipW;
  const oakOffY = (0 - state.shipY) * shipW;
  const palSt = getStatusPalette();
  if ((!isDockedAtOakhaven() || getExteriorBlend() > 0.45) && Math.hypot(oakOffX, oakOffY) < shipW * 18) {
    drawOakhavenStation(sx + oakOffX, sy + oakOffY, shipW, shipH, isDockedAtOakhaven() && (Number(state.collarExtend) || 0) >= 0.98, -getCameraRotation());
  }

  // Arrival: Kestrel Station anchored at world (span, 0)
  const kesOffX = (span - state.shipX) * shipW + shipW * 0.5 + collarExtent + dockGap;
  const kesOffY = (0 - state.shipY) * shipW;
  if (Math.hypot(kesOffX, kesOffY) < shipW * 18) {
    drawWorldStation(shipCx + kesOffX, shipCy + kesOffY, radius, palSt.warn, CONFIG.destStation, 'left', timeSec);
  }
}

function getPlanetParallaxMetrics(W, H) {
  const span = CONFIG.stationTravelSpanRatio;
  const vMaxWorldPerSec = CONFIG.maxForwardSpeed * (span / CONFIG.totalJourneySecondsAtCruise);
  const brambleR = Math.min(W, H) * 0.34 * CONFIG.planetScaleMultiplier;
  const halcyonRatio = typeof CONFIG.halcyonScaleRelativeToBramble === 'number'
    ? CONFIG.halcyonScaleRelativeToBramble
    : (CONFIG.halcyonParallaxCrossSecAtMax / Math.max(0.01, CONFIG.brambleParallaxCrossSecAtMax));
  const halcyonR = brambleR * halcyonRatio;
  const crossSecB = Math.max(0.1, Number(CONFIG.brambleParallaxCrossSecAtMax) || 5.0);
  // Shared parallax layer rate so Bramble crosses edge-to-edge in 5.0s & Halcyon (0.8x) in 4.0s at maxForwardSpeed
  const parallaxPxPerWorldUnit = (2 * brambleR) / (vMaxWorldPerSec * crossSecB);
  return {
    vMaxWorldPerSec,
    brambleR,
    halcyonR,
    parallaxPxPerWorldUnit
  };
}

function drawVoyageLandmarks(W, H, camRot = 0) {
  const span = CONFIG.stationTravelSpanRatio;
  const sxW = Number(state.shipX) || 0;
  const syW = Number(state.shipY) || 0;
  const { brambleR, halcyonR, parallaxPxPerWorldUnit } = getPlanetParallaxMetrics(W, H);
  const diagHalf = Math.hypot(W, H) * 0.5;
  const vCx = W * 0.5;
  const vCy = H * 0.5;

  ctx.save();
  if (camRot !== 0) {
    ctx.translate(vCx, vCy);
    ctx.rotate(camRot);
    ctx.translate(-vCx, -vCy);
  }

  // West / departure planet: Bramble anchored at world (0, 0), 100% opaque disc
  {
    const pr = brambleR;
    const px = W * 0.10 + (0 - sxW) * parallaxPxPerWorldUnit;
    const py = H * 0.48 + (0 - syW) * parallaxPxPerWorldUnit;
    const margin = pr * 1.32;

    if (Math.hypot(px - vCx, py - vCy) <= diagHalf + margin) {
      ctx.save();
      ctx.globalAlpha = 1;
      // Soft atmospheric rim glow (behind planet edge)
      const atm = ctx.createRadialGradient(px, py, pr * 0.85, px, py, pr * 1.26);
      atm.addColorStop(0, 'rgba(88, 192, 174, 0.24)');
      atm.addColorStop(1, 'rgba(88, 192, 174, 0)');
      ctx.fillStyle = atm;
      ctx.beginPath();
      ctx.arc(px, py, pr * 1.26, 0, Math.PI * 2);
      ctx.fill();

      // 100% opaque solid base circle so background stars never bleed through
      ctx.fillStyle = '#122229';
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();

      // Planet spherical lighting gradient (muted teal-terracotta world: Bramble)
      const pg = ctx.createRadialGradient(px + pr * 0.28, py - pr * 0.22, pr * 0.08, px, py, pr);
      pg.addColorStop(0, '#5a9e95');
      pg.addColorStop(0.55, '#2b5558');
      pg.addColorStop(1, '#122229');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();

      // Soft planetary bands & terminator shadow clipped to solid disc
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = 'rgba(242, 200, 140, 0.14)';
      ctx.beginPath();
      ctx.ellipse(px, py - pr * 0.16, pr * 1.15, pr * 0.2, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(130, 210, 198, 0.11)';
      ctx.beginPath();
      ctx.ellipse(px, py + pr * 0.28, pr * 1.15, pr * 0.16, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.restore();
    }
  }

  // East / destination planet: Halcyon anchored at world (span, 0), 0.8x Bramble, 100% opaque disc
  {
    const pr = halcyonR;
    const px = W * 0.90 + (span - sxW) * parallaxPxPerWorldUnit;
    const py = H * 0.48 + (0 - syW) * parallaxPxPerWorldUnit;
    const ringRx = pr * 1.48;
    const ringRy = pr * 0.32;
    const ringRot = -0.26;
    const ringLw = Math.max(2, pr * 0.09);
    const margin = Math.max(pr * 1.32, ringRx + ringLw + 8);

    if (Math.hypot(px - vCx, py - vCy) <= diagHalf + margin) {
      ctx.save();
      ctx.globalAlpha = 1;
      // Warm amber atmospheric halo (behind ring & planet)
      const atm = ctx.createRadialGradient(px, py, pr * 0.86, px, py, pr * 1.30);
      atm.addColorStop(0, 'rgba(242, 180, 90, 0.26)');
      atm.addColorStop(1, 'rgba(242, 180, 90, 0)');
      ctx.fillStyle = atm;
      ctx.beginPath();
      ctx.arc(px, py, pr * 1.30, 0, Math.PI * 2);
      ctx.fill();

      // Back half of Halcyon's tilted ring (behind solid planet disc)
      ctx.strokeStyle = 'rgba(242, 204, 138, 0.22)';
      ctx.lineWidth = ringLw;
      ctx.beginPath();
      ctx.ellipse(px, py, ringRx, ringRy, ringRot, Math.PI, Math.PI * 2);
      ctx.stroke();

      // 100% opaque solid base circle so background stars never bleed through
      ctx.fillStyle = '#261a22';
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();

      // Planet spherical lighting gradient (warm amber-rose dusk world: Halcyon)
      const pg = ctx.createRadialGradient(px - pr * 0.32, py - pr * 0.22, pr * 0.08, px, py, pr);
      pg.addColorStop(0, '#e6b16a');
      pg.addColorStop(0.55, '#8a523c');
      pg.addColorStop(1, '#261a22');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();

      // Subtle warm atmospheric cloud bands clipped to solid disc
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = 'rgba(255, 224, 174, 0.10)';
      ctx.beginPath();
      ctx.ellipse(px, py - pr * 0.18, pr * 1.15, pr * 0.15, 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(64, 34, 38, 0.16)';
      ctx.beginPath();
      ctx.ellipse(px, py + pr * 0.26, pr * 1.15, pr * 0.18, 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Front half of Halcyon's tilted ring (sweeping gently across the front)
      ctx.strokeStyle = 'rgba(242, 204, 138, 0.30)';
      ctx.lineWidth = ringLw;
      ctx.beginPath();
      ctx.ellipse(px, py, ringRx, ringRy, ringRot, 0, Math.PI);
      ctx.stroke();

      ctx.restore();
    }
  }
  ctx.restore();
}

function traceShipHullPath(sx, sy, shipW, shipH) {
  ctx.beginPath();
  ctx.moveTo(sx + shipW * 0.08, sy + shipH * 0.14);
  ctx.lineTo(sx + shipW * 0.80, sy + shipH * 0.14);
  ctx.quadraticCurveTo(sx + shipW * 0.99, sy + shipH * 0.25, sx + shipW * 1.0, sy + shipH * 0.52);
  ctx.quadraticCurveTo(sx + shipW * 0.99, sy + shipH * 0.79, sx + shipW * 0.80, sy + shipH * 0.90);
  ctx.lineTo(sx + shipW * 0.08, sy + shipH * 0.90);
  ctx.lineTo(sx, sy + shipH * 0.76);
  ctx.lineTo(sx, sy + shipH * 0.28);
  ctx.closePath();
}

function drawExteriorHull(sx, sy, shipW, shipH, blend) {
  const timeSec = performance.now() * 0.001;
  ctx.save();
  ctx.globalAlpha = blend;

  // Clip to outer hull silhouette so plating seals cleanly over cutaway
  traceShipHullPath(sx, sy, shipW, shipH);
  ctx.save();
  ctx.clip();

  // Base slate-metal curved hull shading (warm-lit dorsal, shadowed ventral)
  const hullGrad = ctx.createLinearGradient(sx, sy + shipH * 0.12, sx, sy + shipH * 0.92);
  hullGrad.addColorStop(0, '#3a4457');
  hullGrad.addColorStop(0.28, '#2d3646');
  hullGrad.addColorStop(0.54, '#242b38');
  hullGrad.addColorStop(0.84, '#1b202b');
  hullGrad.addColorStop(1, '#141923');
  ctx.fillStyle = hullGrad;
  ctx.fillRect(sx - 4, sy - 4, shipW + 8, shipH + 8);

  // Subtle sunlit dorsal specular sheen
  const sheen = ctx.createLinearGradient(sx + shipW * 0.2, sy + shipH * 0.12, sx + shipW * 0.85, sy + shipH * 0.48);
  sheen.addColorStop(0, 'rgba(255, 224, 174, 0.09)');
  sheen.addColorStop(0.5, 'rgba(255, 224, 174, 0.03)');
  sheen.addColorStop(1, 'rgba(255, 224, 174, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(sx, sy + shipH * 0.1, shipW, shipH * 0.4);

  // Armor panel seam lines (horizontal + bulkhead ribs)
  ctx.strokeStyle = 'rgba(10, 14, 22, 0.62)';
  ctx.lineWidth = 1.6;
  for (const fy of [0.27, 0.41, 0.63, 0.77]) {
    ctx.beginPath();
    ctx.moveTo(sx, sy + shipH * fy);
    ctx.lineTo(sx + shipW, sy + shipH * fy);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(220, 230, 245, 0.06)';
    ctx.beginPath();
    ctx.moveTo(sx, sy + shipH * fy + 1.5);
    ctx.lineTo(sx + shipW, sy + shipH * fy + 1.5);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(10, 14, 22, 0.62)';
  }
  for (const fx of [0.16, 0.34, 0.54, 0.72, 0.85]) {
    ctx.beginPath();
    ctx.moveTo(sx + shipW * fx, sy + shipH * 0.12);
    ctx.lineTo(sx + shipW * fx, sy + shipH * 0.92);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(220, 230, 245, 0.05)';
    ctx.beginPath();
    ctx.moveTo(sx + shipW * fx + 1.5, sy + shipH * 0.12);
    ctx.lineTo(sx + shipW * fx + 1.5, sy + shipH * 0.92);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(10, 14, 22, 0.62)';
  }

  // Retro brass & warm-amber courier trim stripes along the flanks
  ctx.fillStyle = 'rgba(218, 162, 82, 0.78)';
  ctx.fillRect(sx + shipW * 0.06, sy + shipH * 0.24, shipW * 0.74, Math.max(4, shipH * 0.024));
  ctx.fillRect(sx + shipW * 0.06, sy + shipH * 0.78, shipW * 0.74, Math.max(4, shipH * 0.024));
  ctx.fillStyle = 'rgba(88, 192, 174, 0.38)';
  ctx.fillRect(sx + shipW * 0.14, sy + shipH * 0.272, shipW * 0.56, Math.max(2, shipH * 0.01));
  ctx.fillRect(sx + shipW * 0.14, sy + shipH * 0.764, shipW * 0.56, Math.max(2, shipH * 0.01));

  // Dorsal spine ridge with brass fastener rivets
  const spineH = shipH * 0.11;
  const spineY = sy + shipH * 0.52 - spineH / 2;
  const spineGrad = ctx.createLinearGradient(0, spineY, 0, spineY + spineH);
  spineGrad.addColorStop(0, '#445066');
  spineGrad.addColorStop(0.5, '#30394a');
  spineGrad.addColorStop(1, '#1e2430');
  ctx.fillStyle = spineGrad;
  roundedRect(sx + shipW * 0.08, spineY, shipW * 0.68, spineH, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(212, 165, 92, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Rivets along spine
  ctx.fillStyle = 'rgba(232, 196, 136, 0.55)';
  for (let i = 0; i < 8; i++) {
    const rx = sx + shipW * (0.12 + i * 0.082);
    ctx.beginPath();
    ctx.arc(rx, spineY + spineH * 0.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle exterior vent grilles / maintenance hatches
  const vents = [
    { x: 0.20, y: 0.34, w: 0.09, h: 0.07 },
    { x: 0.42, y: 0.69, w: 0.10, h: 0.065 },
    { x: 0.60, y: 0.32, w: 0.08, h: 0.065 }
  ];
  for (const v of vents) {
    ctx.fillStyle = '#141922';
    roundedRect(sx + shipW * v.x, sy + shipH * v.y, shipW * v.w, shipH * v.h, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(168, 125, 75, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // Stenciled hull markings derived live from custom Ship Name!
  const rawShipName = String((gameSettings && gameSettings.shipName) || 'SS Marigold').trim().toUpperCase();
  const shipWords = rawShipName.split(/\s+/).filter(Boolean);
  const shipInitials = shipWords.length >= 2
    ? (shipWords[0][0] + shipWords[1][0]).slice(0, 3)
    : rawShipName.slice(0, 2);
  const hullLabel = shipWords.length >= 2
    ? shipWords.slice(1).join(' ').slice(0, 14)
    : rawShipName.slice(0, 14);
  ctx.fillStyle = 'rgba(243, 224, 184, 0.52)';
  ctx.font = `800 ${Math.max(18, Math.round(shipH * 0.11))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(shipInitials, sx + shipW * 0.18, sy + shipH * 0.69);

  ctx.fillStyle = 'rgba(220, 200, 165, 0.34)';
  ctx.font = `700 ${Math.max(10, Math.round(shipH * 0.036))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText(hullLabel, sx + shipW * 0.55, sy + shipH * 0.69);

  // Warmly glowing forward bridge viewport at bow
  const viewGrad = ctx.createRadialGradient(
    sx + shipW * 0.90, sy + shipH * 0.52, 4,
    sx + shipW * 0.91, sy + shipH * 0.52, shipW * 0.09
  );
  viewGrad.addColorStop(0, 'rgba(255, 228, 166, 0.92)');
  viewGrad.addColorStop(0.55, 'rgba(154, 214, 216, 0.65)');
  viewGrad.addColorStop(1, 'rgba(42, 74, 96, 0.35)');
  ctx.fillStyle = viewGrad;
  ctx.beginPath();
  ctx.moveTo(sx + shipW * 0.89, sy + shipH * 0.30);
  ctx.quadraticCurveTo(sx + shipW * 0.975, sy + shipH * 0.52, sx + shipW * 0.89, sy + shipH * 0.74);
  ctx.lineTo(sx + shipW * 0.845, sy + shipH * 0.70);
  ctx.quadraticCurveTo(sx + shipW * 0.905, sy + shipH * 0.52, sx + shipW * 0.845, sy + shipH * 0.34);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#c89b5a';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Subtle exterior fault beacons (no interior rooms revealed!)
  if (state.systems.reactor.fault !== null) {
    const pulse = 0.45 + 0.55 * Math.sin(timeSec * 8.5);
    const bx = sx + shipW * 0.47, by = sy + shipH * 0.52;
    const g = ctx.createRadialGradient(bx, by, 2, bx, by, shipH * 0.22);
    g.addColorStop(0, `rgba(255, 160, 90, ${0.85 * pulse})`);
    g.addColorStop(0.5, `rgba(238, 111, 87, ${0.42 * pulse})`);
    g.addColorStop(1, 'rgba(238, 111, 87, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, shipH * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }
  if (state.systems.engines.fault !== null) {
    const pulse = 0.35 + 0.65 * Math.abs(Math.sin(timeSec * 11));
    const bx = sx + shipW * 0.08, by = sy + shipH * 0.52;
    const g = ctx.createRadialGradient(bx, by, 2, bx, by, shipH * 0.20);
    g.addColorStop(0, `rgba(255, 130, 80, ${0.8 * pulse})`);
    g.addColorStop(1, 'rgba(238, 111, 87, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, shipH * 0.20, 0, Math.PI * 2);
    ctx.fill();
  }
  if (state.systems.shields.fault !== null) {
    const pulse = Math.sin(timeSec * 7.2) > 0 ? 0.9 : 0.22;
    const bx = sx + shipW * 0.72, by = sy + shipH * 0.71;
    const g = ctx.createRadialGradient(bx, by, 1, bx, by, shipH * 0.16);
    g.addColorStop(0, `rgba(126, 232, 214, ${0.85 * pulse})`);
    g.addColorStop(1, 'rgba(88, 192, 174, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, shipH * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }
  if (state.systems.sensors.fault !== null) {
    const pulse = Math.sin(timeSec * 14) > 0.1 ? 0.95 : 0.15;
    const bx = sx + shipW * 0.70, by = sy + shipH * 0.24;
    const g = ctx.createRadialGradient(bx, by, 1, bx, by, shipH * 0.15);
    g.addColorStop(0, `rgba(108, 180, 238, ${0.9 * pulse})`);
    g.addColorStop(1, 'rgba(108, 180, 238, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, shipH * 0.15, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore(); // end clip

  // Dorsal Turret mount & twin rotating energy barrel (V82)
  {
    const tx = sx + shipW * TURRET_PIVOT_FRAC_X;
    const ty = sy + shipH * TURRET_PIVOT_FRAC_Y;
    const tAng = Number(state.turretAngleRad) || 0;
    const recoilPxL = (Number(state.turretRecoilL) || 0) * (shipH * 0.018);
    const recoilPxR = (Number(state.turretRecoilR) || 0) * (shipH * 0.018);
    const wSys = state.systems.weapons;
    const wOnline = wSys && wSys.power > 0 && !wSys.fault && !state.weaponsOverheated;
    ctx.save();
    ctx.translate(tx, ty);
    ctx.fillStyle = '#1d2431';
    ctx.strokeStyle = 'rgba(218, 162, 82, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, shipH * 0.075, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.rotate(tAng);
    ctx.fillStyle = '#333e52';
    ctx.strokeStyle = state.weaponsOverheated ? '#ff6b57' : (wOnline ? '#ffae7a' : '#6c768a');
    ctx.lineWidth = 1.6;
    const bOff = shipH * TURRET_BARREL_OFF_H;
    const bBaseStart = shipH * TURRET_BARREL_START_H;
    const bLen = shipH * TURRET_BARREL_LEN_H;
    const bStartL = bBaseStart - recoilPxL;
    const bStartR = bBaseStart - recoilPxR;
    ctx.fillRect(bStartL, -bOff - 2.4, bLen, 4.8);
    ctx.strokeRect(bStartL, -bOff - 2.4, bLen, 4.8);
    ctx.fillRect(bStartR, bOff - 2.4, bLen, 4.8);
    ctx.strokeRect(bStartR, bOff - 2.4, bLen, 4.8);
    ctx.beginPath();
    ctx.arc(0, 0, shipH * 0.052, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const mfL = Number(state.turretFlashL) || 0;
    const mfR = Number(state.turretFlashR) || 0;
    const drawShipMuzzleFlash = (mxF, myF, mf) => {
      const fLen = 10 + mf * 16;
      const fW = 4.2 + mf * 4.5;
      const fg = ctx.createLinearGradient(mxF, myF, mxF + fLen, myF);
      fg.addColorStop(0, `rgba(255, 248, 215, ${(0.95 * mf).toFixed(3)})`);
      fg.addColorStop(0.45, `rgba(255, 198, 118, ${(0.75 * mf).toFixed(3)})`);
      fg.addColorStop(1, 'rgba(255, 140, 80, 0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.moveTo(mxF, myF - 2.2);
      ctx.quadraticCurveTo(mxF + fLen * 0.38, myF - fW, mxF + fLen, myF);
      ctx.quadraticCurveTo(mxF + fLen * 0.38, myF + fW, mxF, myF + 2.2);
      ctx.closePath();
      ctx.fill();
    };
    // Anchor flashes right at the true un-recoiled muzzle tip so they stay clearly out front while barrels kick back!
    const muzzleXBase = bBaseStart + bLen + 2;
    if (mfL > 0.04) drawShipMuzzleFlash(muzzleXBase, -bOff, mfL);
    if (mfR > 0.04) drawShipMuzzleFlash(muzzleXBase,  bOff, mfR);
    ctx.restore();
  }

  // Re-stroke crisp outer hull brass border (or alert red pulse)
  traceShipHullPath(sx, sy, shipW, shipH);
  ctx.strokeStyle = state.alarmLevel > 0.05 && Math.sin(state.alarmBlink) > 0 ? '#ee6f57' : '#c29255';
  ctx.lineWidth = 3.5;
  ctx.stroke();

  // Port & Starboard navigation strobe lights
  const strobe = Math.sin(timeSec * 2.8) > 0.65 ? 1 : 0.35;
  // Port (top/upper shoulder) coral-red light
  ctx.fillStyle = `rgba(238, 111, 87, ${strobe})`;
  ctx.beginPath();
  ctx.arc(sx + shipW * 0.74, sy + shipH * 0.125, 4.2, 0, Math.PI * 2);
  ctx.fill();
  // Starboard (lower shoulder) teal-green light
  ctx.fillStyle = `rgba(88, 192, 174, ${strobe})`;
  ctx.beginPath();
  ctx.arc(sx + shipW * 0.74, sy + shipH * 0.915, 4.2, 0, Math.PI * 2);
  ctx.fill();
  // Aft amber tail beacon
  ctx.fillStyle = `rgba(242, 180, 90, ${0.45 + 0.5 * Math.sin(timeSec * 4.2)})`;
  ctx.beginPath();
  ctx.arc(sx + shipW * 0.02, sy + shipH * 0.52, 3.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawTacticalMap(W, H) {
  const timeSec = performance.now() * 0.001;
  const fillW = Math.ceil(W) + 2;
  const fillH = Math.ceil(H) + 2;

  ctx.save();
  // Deep nav-chart slate background
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.5, 40, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
  bg.addColorStop(0, '#121b2b');
  bg.addColorStop(1, '#090e18');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, fillW, fillH);

  // Blueprint / nav-chart coordinate grid
  const grid = 48;
  ctx.strokeStyle = 'rgba(122, 162, 198, 0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = grid; x < W; x += grid) {
    ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H);
  }
  for (let y = grid; y < H; y += grid) {
    ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5);
  }
  ctx.stroke();

  // Subtle background star specks
  for (let i = 0; i < stars.length; i += 2) {
    const s = stars[i];
    ctx.globalAlpha = s.alpha * 0.38;
    ctx.fillStyle = s.hue;
    ctx.fillRect(s.x * W, s.y * H, 1.5, 1.5);
  }
  ctx.globalAlpha = 1;

  // Brass-trimmed chart frame
  ctx.strokeStyle = 'rgba(218, 162, 82, 0.28)';
  ctx.lineWidth = 1.5;
  roundedRect(16, 16, Math.max(10, W - 32), Math.max(10, H - 32), 10);
  ctx.stroke();

  // Header label
  ctx.fillStyle = 'rgba(242, 180, 90, 0.85)';
  ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('NAV CHART · DEEP RIM CORRIDOR', 30, 26);

  ctx.fillStyle = 'rgba(195, 210, 228, 0.55)';
  ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
  ctx.fillText(`${CONFIG.originPlanet.toUpperCase()} (${CONFIG.originStation.toUpperCase()})  →  ${CONFIG.destPlanet.toUpperCase()} (${CONFIG.destStation.toUpperCase()})`, 30, 42);

  // Route geometry
  const x0 = Math.max(105, W * 0.14);
  const x1 = Math.min(W - 105, W * 0.86);
  const routeW = Math.max(120, x1 - x0);
  const cy = H * 0.52;

  // Compute 2D map coordinates for SS Marigold (isotropic scale centered vertically around route)
  const mapPxPerWorld = routeW / CONFIG.stationTravelSpanRatio;

  // Dense rough-circular asteroid ring surrounding Kestrel Station (x1, cy)
  {
    const segs = 48;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const { outer } = getKestrelBeltRadii(th);
      const px = x1 + Math.cos(th) * outer * mapPxPerWorld;
      const py = cy + Math.sin(th) * outer * mapPxPerWorld;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    for (let i = segs; i >= 0; i--) {
      const th = (i / segs) * Math.PI * 2;
      const { inner } = getKestrelBeltRadii(th);
      const px = x1 + Math.cos(th) * inner * mapPxPerWorld;
      const py = cy + Math.sin(th) * inner * mapPxPerWorld;
      if (i === segs) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(238, 111, 87, 0.10)';
    ctx.fill('evenodd');

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(242, 180, 90, 0.45)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const { outer } = getKestrelBeltRadii(th);
      const px = x1 + Math.cos(th) * outer * mapPxPerWorld;
      const py = cy + Math.sin(th) * outer * mapPxPerWorld;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(242, 180, 90, 0.28)';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const { inner } = getKestrelBeltRadii(th);
      const px = x1 + Math.cos(th) * inner * mapPxPerWorld;
      const py = cy + Math.sin(th) * inner * mapPxPerWorld;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Deterministic scattered rock specks inside ring
    ctx.fillStyle = 'rgba(218, 168, 128, 0.48)';
    for (let i = 0; i < 34; i++) {
      const th = (i * 2.39996) % (Math.PI * 2);
      const { inner, outer } = getKestrelBeltRadii(th);
      const frac = 0.16 + ((i * 37) % 100) / 145;
      const rr = (inner + frac * (outer - inner)) * mapPxPerWorld;
      ctx.beginPath();
      ctx.arc(x1 + Math.cos(th) * rr, cy + Math.sin(th) * rr, 1.4 + (i % 3) * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const labelY = cy - (CONFIG.kestrelBeltOuterRadiusWorld || 35.0) * mapPxPerWorld - 14;
    ctx.fillStyle = 'rgba(242, 180, 90, 0.84)';
    ctx.font = '700 9.5px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('DENSE BELT RING', x1, Math.max(66, labelY));
  }
  setLastMapMetrics({ W, H, x0, x1, cy, routeW, mapPxPerWorld });
  const mShipX = x0 + (Number(state.shipX) || 0) * mapPxPerWorld;
  const mShipY = cy + (Number(state.shipY) || 0) * mapPxPerWorld;
  const clampedMX = Math.max(26, Math.min(W - 26, mShipX));
  const clampedMY = Math.max(58, Math.min(H - 26, mShipY));

  // Active waypoint bearing line & diamond beacon (only when player sets a waypoint)
  const mapWp = getDistAndBearingToWaypoint();
  if (mapWp) {
    const mWpX = Math.max(26, Math.min(W - 26, x0 + mapWp.x * mapPxPerWorld));
    const mWpY = Math.max(58, Math.min(H - 26, cy + mapWp.y * mapPxPerWorld));
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = mapWp.arrived ? 'rgba(126, 232, 214, 0.55)' : 'rgba(242, 180, 90, 0.62)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(clampedMX, clampedMY);
    ctx.lineTo(mWpX, mWpY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Soft pulsing waypoint halo
    const haloR = 11 + Math.sin(timeSec * 3.2) * 2.5;
    ctx.fillStyle = mapWp.arrived ? 'rgba(126, 232, 214, 0.16)' : 'rgba(242, 180, 90, 0.18)';
    ctx.beginPath();
    ctx.arc(mWpX, mWpY, haloR, 0, Math.PI * 2);
    ctx.fill();

    // Gold/teal diamond beacon
    ctx.translate(mWpX, mWpY);
    ctx.fillStyle = mapWp.arrived ? '#7ee8d6' : '#f2b45a';
    ctx.strokeStyle = '#fff3d6';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(8, 0);
    ctx.lineTo(0, 8);
    ctx.lineTo(-8, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = mapWp.arrived ? '#9ef5e6' : '#ffd992';
    ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(mapWp.label, mWpX, Math.max(66, mWpY - 14));
    ctx.textAlign = 'left';
  }

  // Live velocity drift vector arrow
  const mVel = Math.hypot(Number(state.vx) || 0, Number(state.vy) || 0);
  if (mVel > 0.03) {
    const vecLen = 14 + (mVel / CONFIG.maxForwardSpeed) * 26;
    const vxEnd = clampedMX + ((state.vx || 0) / mVel) * vecLen;
    const vyEnd = clampedMY + ((state.vy || 0) / mVel) * vecLen;
    ctx.save();
    ctx.strokeStyle = '#7ee8d6';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(clampedMX, clampedMY);
    ctx.lineTo(vxEnd, vyEnd);
    ctx.stroke();
    ctx.restore();
  }

  // Ship 2D directional chevron marker rotated by state.heading
  ctx.save();
  ctx.translate(clampedMX, clampedMY);
  ctx.rotate(Number(state.heading) || 0);
  ctx.fillStyle = '#fff1cf';
  ctx.strokeStyle = '#f2b45a';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(10, 0);
  ctx.lineTo(-7, -6);
  ctx.lineTo(-4, 0);
  ctx.lineTo(-7, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Subtle interactive hint along bottom edge of chart
  ctx.fillStyle = 'rgba(195, 210, 228, 0.58)';
  ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Click map to set waypoint · Click station to snap', W * 0.5, H - 28);

  // Live 2D navigation readout in bottom-left / chart header area
  ctx.fillStyle = 'rgba(242, 180, 90, 0.88)';
  ctx.font = '700 10.5px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  const wpReadout = mapWp
    ? (mapWp.arrived ? `WP: ${mapWp.label} · ARRIVED` : `WP ${formatHeadingDeg(mapWp.bearingRad)} · ${Math.round(mapWp.dist)}u`)
    : 'No waypoint set';
  ctx.fillText(`HDG ${formatHeadingDeg(Number(state.heading) || 0)}  ·  ${wpReadout}`, 30, H - 28);

  // Departure miniature planet (Bramble) + Oakhaven Station marker
  ctx.fillStyle = '#2b5558';
  ctx.strokeStyle = '#58c0ae';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(x0 - 28, cy, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1b2636';
  ctx.strokeStyle = '#58c0ae';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x0, cy, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#e5eef8';
  ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(CONFIG.originStation, x0, cy + 36);
  ctx.fillStyle = 'rgba(130, 210, 198, 0.75)';
  ctx.font = '600 9px ui-sans-serif, system-ui, sans-serif';
  ctx.fillText(`Orbiting ${CONFIG.originPlanet}`, x0, cy + 49);

  // Destination miniature ringed planet (Halcyon) + Kestrel Station marker
  ctx.strokeStyle = 'rgba(242, 204, 138, 0.45)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.ellipse(x1 + 30, cy, 30, 7, -0.24, Math.PI, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#8a523c';
  ctx.strokeStyle = '#f2b45a';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(x1 + 30, cy, 21, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(242, 204, 138, 0.55)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.ellipse(x1 + 30, cy, 30, 7, -0.24, 0, Math.PI);
  ctx.stroke();

  ctx.fillStyle = '#1b2636';
  ctx.strokeStyle = '#f2b45a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x1, cy, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f3e4c3';
  ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(CONFIG.destStation, x1, cy + 36);
  ctx.fillStyle = 'rgba(242, 180, 90, 0.78)';
  ctx.font = '600 9px ui-sans-serif, system-ui, sans-serif';
  ctx.fillText(`Orbiting ${CONFIG.destPlanet}`, x1, cy + 49);

  // Forward Sensors scan cone rotated with 2D ship heading
  if (sensorsOnline()) {
    const coneLen = state.systems.sensors.power >= 2 ? 78 : 48;
    ctx.save();
    ctx.translate(clampedMX, clampedMY);
    ctx.rotate(Number(state.heading) || 0);
    const scanGrad = ctx.createLinearGradient(0, 0, coneLen, 0);
    scanGrad.addColorStop(0, 'rgba(108, 180, 238, 0.28)');
    scanGrad.addColorStop(1, 'rgba(108, 180, 238, 0)');
    ctx.fillStyle = scanGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(coneLen, -26);
    ctx.lineTo(coneLen, 26);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Subtle pulsing ring around live 2D ship position
  const pulse = 0.55 + 0.45 * Math.sin(timeSec * 4.5);
  ctx.strokeStyle = `rgba(242, 180, 90, ${0.45 * pulse})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(clampedMX, clampedMY, 13 + pulse * 5, 0, Math.PI * 2);
  ctx.stroke();

  // Active fault indicator dot above live 2D ship marker
  if (activeFaultCount() > 0) {
    const aPulse = Math.sin(timeSec * 9) > 0 ? 1 : 0.35;
    ctx.fillStyle = `rgba(238, 111, 87, ${aPulse})`;
    ctx.beginPath();
    ctx.arc(clampedMX, clampedMY - 20, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Live telemetry callout above live 2D ship marker
  const speedMult = getEffectiveSpeedMult();
  const mState = getMotionState();
  const unitsPerSec = (CONFIG.stationTravelSpanRatio / CONFIG.totalJourneySecondsAtCruise) * speedMult;
  const etaStr = mapWp
    ? (mapWp.arrived ? 'WP ARRIVED' : speedMult > 0.001 ? `WP ETA ${Math.ceil(mapWp.dist / unitsPerSec)}s` : 'HOLDING')
    : (speedMult > 0.001 ? 'OPEN SPACE' : 'HOLDING');
  const spdStr = `${speedMult.toFixed(2)}x · ${mState}`;

  const boxW = 198;
  const boxH = 42;
  const bx = Math.max(24, Math.min(W - boxW - 24, clampedMX - boxW / 2));
  const by = Math.max(54, clampedMY - 72);
  ctx.fillStyle = 'rgba(13, 19, 30, 0.90)';
  ctx.strokeStyle = 'rgba(242, 180, 90, 0.52)';
  ctx.lineWidth = 1.2;
  roundedRect(bx, by, boxW, boxH, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8ecd4';
  ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`SS MARIGOLD · ${mapWp ? (mapWp.arrived ? 'ARRIVED' : Math.round(mapWp.dist) + 'u') : 'FREE'}`, bx + boxW / 2, by + 11);
  ctx.fillStyle = mState === 'STOPPED' ? '#9ab0ca' : mState === 'BRAKING' ? '#8ac6f5' : mState === 'ACCEL' ? '#f6cb82' : '#7ee8d6';
  ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
  ctx.fillText(`${spdStr} · ${etaStr}`, bx + boxW / 2, by + 27);

  ctx.restore();
}

function render() {
  const W = viewportWrap.clientWidth;
  const H = viewportWrap.clientHeight;
  if (W <= 0 || H <= 0) return;

  // Reset transform and clear the ENTIRE backing store (prevents fractional-DPR edge residue)
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);

  const fillW = Math.ceil(W) + 2;
  const fillH = Math.ceil(H) + 2;

  if (state.mapMode) {
    drawTacticalMap(W, H);
    return;
  }

  ctx.save();
  // Deep warm-indigo sky gradient (oversized by 2px to cover any fractional CSS edge)
  const bgGrad = ctx.createLinearGradient(0, 0, fillW, fillH);
  bgGrad.addColorStop(0, '#0a0e16');
  bgGrad.addColorStop(0.55, '#121826');
  bgGrad.addColorStop(1, '#0c1019');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, fillW, fillH);

  // Subtle nebula clouds
  const neb1 = ctx.createRadialGradient(W * 0.2, H * 0.25, 10, W * 0.2, H * 0.25, W * 0.36);
  neb1.addColorStop(0, 'rgba(242, 180, 90, 0.08)');
  neb1.addColorStop(1, 'rgba(242, 180, 90, 0)');
  ctx.fillStyle = neb1;
  ctx.fillRect(0, 0, fillW, fillH);

  const neb2 = ctx.createRadialGradient(W * 0.82, H * 0.72, 10, W * 0.82, H * 0.72, W * 0.34);
  neb2.addColorStop(0, 'rgba(88, 192, 174, 0.08)');
  neb2.addColorStop(1, 'rgba(88, 192, 174, 0)');
  ctx.fillStyle = neb2;
  ctx.fillRect(0, 0, fillW, fillH);

  // Screen shake offset
  if (state.shake > 0.2) {
    ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
  }

  const camRot = getCameraRotation();

  // Drifting stars across full rotated viewport diagonal (zero empty corners in Fwd/Side modes)
  const starSpan = Math.ceil(Math.hypot(W, H)) + 48;
  const streak = state.mode === 'jump' ? 36 : state.systems.engines.power >= 3 ? 6 : 0;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  if (camRot !== 0) ctx.rotate(camRot);
  for (const s of stars) {
    const sx = (s.x - 0.5) * starSpan;
    const sy = (s.y - 0.5) * starSpan;
    ctx.globalAlpha = s.alpha;
    ctx.fillStyle = s.hue;
    if (streak > 0) {
      ctx.fillRect(sx, sy, streak * s.speed * 18, Math.max(1.2, s.size * 0.8));
    } else {
      ctx.beginPath();
      ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;

  // Living parallax voyage landmarks (departure Bramble/Oakhaven & destination Halcyon/Kestrel)
  drawVoyageLandmarks(W, H, camRot);

  // Zoom, pan, zoom-independent On-Deck Oakhaven camera follow & camera-rotation transform
  ctx.save();
  ctx.translate(
    W / 2 + state.panX + (Number(state.deckFollowX) || 0) * state.zoom + (Number(state.turretCamX) || 0),
    H / 2 + state.panY + (Number(state.deckFollowY) || 0) * state.zoom + (Number(state.turretCamY) || 0)
  );
  ctx.scale(state.zoom, state.zoom);
  if (camRot !== 0) ctx.rotate(camRot);
  ctx.translate(-W / 2, -H / 2);

  // Ship dimensions centered responsively (scales cleanly on widescreen viewports)
  const shipAspect = CONFIG.shipAspectRatio || (355 / 780);
  const shipW = Math.min(W * 0.72, 780, Math.min(H * 0.68, 355) / shipAspect);
  const shipH = shipW * shipAspect;
  if (shipW > 0 && shipH > 0) setShipWalkAspect(shipH / shipW);
  window.__shipMetrics = { shipW, shipH, aspect: shipW > 0 ? shipH / shipW : 0 };
  const sx = (W - shipW) / 2;
  const sy = (H - shipH) / 2 + Math.sin(performance.now() * 0.0014) * 3.5;
  setLastShipGeom({ sx, sy, shipW, shipH });

  // World-space stations (same scale, zoom, and pan plane as SS Marigold)
  drawWorldStations(sx, sy, shipW, shipH);

  const shipRotCx = sx + shipW * 0.5;
  const shipRotCy = sy + shipH * 0.52;

  // World-space counter-momentum inertial brake puffs pointing along velocity vector
  if (isBrakeActive() && getEffectiveEnginePower() > 0 && (Number(state.velocity) || 0) > 0.01 && !state.shipShattered) {
    const vxR = Number(state.vx) || 0;
    const vyR = Number(state.vy) || 0;
    const vMag = Math.hypot(vxR, vyR);
    if (vMag > 0.01) {
      const dirX = vxR / vMag;
      const dirY = vyR / vMag;
      const perpX = -dirY;
      const perpY = dirX;
      const startDist = shipH * 0.44;
      const puffLen = (24 + Math.min(1, vMag / CONFIG.maxForwardSpeed) * 28) * (0.85 + Math.random() * 0.28);
      for (const side of [-0.26, 0.26]) {
        const px0 = shipRotCx + dirX * startDist + perpX * (shipH * side);
        const py0 = shipRotCy + dirY * startDist + perpY * (shipH * side);
        const px1 = px0 + dirX * puffLen;
        const py1 = py0 + dirY * puffLen;
        const bGrad = ctx.createLinearGradient(px0, py0, px1, py1);
        bGrad.addColorStop(0, 'rgba(185, 232, 255, 0.88)');
        bGrad.addColorStop(0.45, 'rgba(108, 180, 238, 0.48)');
        bGrad.addColorStop(1, 'rgba(108, 180, 238, 0)');
        ctx.fillStyle = bGrad;
        ctx.beginPath();
        ctx.moveTo(px0 - perpX * 5, py0 - perpY * 5);
        ctx.lineTo(px1, py1);
        ctx.lineTo(px0 + perpX * 5, py0 + perpY * 5);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  ctx.save();
  ctx.translate(shipRotCx, shipRotCy);
  ctx.rotate(Number(state.heading) || 0);
  ctx.translate(-shipRotCx, -shipRotCy);

  if (!state.shipShattered) {
  // Subtle port/starboard RCS attitude thruster puffs while turning (matches smooth liveTurnRateDegPerSec!)
  const turnR = Number(state.liveTurnRateDegPerSec ?? state.turnRateDegPerSec) || 0;
  if (Math.abs(turnR) > 0.5) {
    const rcsLen = (8 + (Math.abs(turnR) / Math.max(1, CONFIG.maxTurnDegPerSec)) * 18) * (0.85 + Math.random() * 0.3);
    const puffY = turnR > 0 ? sy + shipH * 0.16 : sy + shipH * 0.88;
    const puffDir = turnR > 0 ? -1 : 1;
    const rcsGrad = ctx.createLinearGradient(sx + shipW * 0.82, puffY, sx + shipW * 0.82, puffY + puffDir * rcsLen);
    rcsGrad.addColorStop(0, 'rgba(185, 240, 232, 0.82)');
    rcsGrad.addColorStop(1, 'rgba(88, 192, 174, 0)');
    ctx.fillStyle = rcsGrad;
    ctx.beginPath();
    ctx.moveTo(sx + shipW * 0.82 - 4, puffY);
    ctx.lineTo(sx + shipW * 0.82, puffY + puffDir * rcsLen);
    ctx.lineTo(sx + shipW * 0.82 + 4, puffY);
    ctx.closePath();
    ctx.fill();
  }

  const engPower = state.systems.engines.fault === 'stall' ? 0 : state.systems.engines.power;
  // Active Brake [B]: bright 4-corner retro-thruster jets selling stopping weight!
  if (isBrakeActive() && engPower > 0 && (Number(state.velocity) || 0) > 0.005) {
    const bLen = 22 * (0.8 + Math.random() * 0.35);
    const drawBrakeJet = (x0, y0, dx, dy) => {
      const g = ctx.createLinearGradient(x0, y0, x0 + dx * bLen, y0 + dy * bLen);
      g.addColorStop(0, 'rgba(255, 224, 150, 0.94)');
      g.addColorStop(0.45, 'rgba(130, 210, 255, 0.65)');
      g.addColorStop(1, 'rgba(130, 210, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x0 - dy * 4.5, y0 + dx * 4.5);
      ctx.lineTo(x0 + dx * bLen, y0 + dy * bLen);
      ctx.lineTo(x0 + dy * 4.5, y0 - dx * 4.5);
      ctx.closePath();
      ctx.fill();
    };
    drawBrakeJet(sx + shipW * 0.08, sy + shipH * 0.14, -0.7, -0.7);
    drawBrakeJet(sx + shipW * 0.08, sy + shipH * 0.90, -0.7,  0.7);
    drawBrakeJet(sx + shipW * 0.86, sy + shipH * 0.18,  0.7, -0.7);
    drawBrakeJet(sx + shipW * 0.86, sy + shipH * 0.86,  0.7,  0.7);
  }

  // Cardinal Shift+WASD RCS nudge thruster puffs (fire from opposite side of hull!)
  const rcsFwd = Number(state.rcsNudgeFwd) || 0;
  const rcsSide = Number(state.rcsNudgeSide) || 0;
  if (rcsFwd !== 0 || rcsSide !== 0) {
    const jLen = 16 * (0.82 + Math.random() * 0.34);
    const drawRcsJet = (x0, y0, dx, dy) => {
      const g = ctx.createLinearGradient(x0, y0, x0 + dx * jLen, y0 + dy * jLen);
      g.addColorStop(0, 'rgba(170, 240, 255, 0.90)');
      g.addColorStop(1, 'rgba(88, 192, 224, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x0 - dy * 4, y0 + dx * 4);
      ctx.lineTo(x0 + dx * jLen, y0 + dy * jLen);
      ctx.lineTo(x0 + dy * 4, y0 - dx * 4);
      ctx.closePath();
      ctx.fill();
    };
    if (rcsFwd > 0) { drawRcsJet(sx + shipW * 0.04, sy + shipH * 0.34, -1, 0); drawRcsJet(sx + shipW * 0.04, sy + shipH * 0.70, -1, 0); }
    if (rcsFwd < 0) { drawRcsJet(sx + shipW * 0.96, sy + shipH * 0.34,  1, 0); drawRcsJet(sx + shipW * 0.96, sy + shipH * 0.70,  1, 0); }
    if (rcsSide > 0) { drawRcsJet(sx + shipW * 0.25, sy + shipH * 0.14, 0, -1); drawRcsJet(sx + shipW * 0.72, sy + shipH * 0.14, 0, -1); }
    if (rcsSide < 0) { drawRcsJet(sx + shipW * 0.25, sy + shipH * 0.90, 0,  1); drawRcsJet(sx + shipW * 0.72, sy + shipH * 0.90, 0,  1); }
  }

  // Engine thruster plumes: strictly from ACTIVE thrust (zero plumes while holding cruise speed or coasting!)
  const thrVal = Math.max(-100, Math.min(100, Number(state.throttle) || 0));
  const thrustDir = Number(state.engineThrustDir) || 0;
  const fwdFrac = thrustDir > 0 ? Math.max(0.35, Math.abs(thrVal) / 100) : (thrVal > 0 ? thrVal / 100 : 0);
  const retroFrac = thrustDir < 0 ? Math.max(0.35, Math.abs(thrVal) / 100) : (thrVal < 0 ? Math.abs(thrVal) / 100 : 0);
  const plumeEng = engPower * fwdFrac;
  if ((thrustDir > 0 && engPower > 0) || state.mode === 'jump') {
    const plumeLen = (state.mode === 'jump' ? 145 : 28 + plumeEng * 26) * (0.9 + Math.random() * 0.18);
    for (const frac of [0.38, 0.72]) {
      const py = sy + shipH * frac;
      const grad = ctx.createLinearGradient(sx, py, sx - plumeLen, py);
      grad.addColorStop(0, 'rgba(255, 226, 168, 0.92)');
      grad.addColorStop(0.35, 'rgba(240, 134, 78, 0.68)');
      grad.addColorStop(1, 'rgba(238, 111, 87, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(sx + 2, py - 10 - plumeEng * 2.5);
      ctx.lineTo(sx - plumeLen, py);
      ctx.lineTo(sx + 2, py + 10 + plumeEng * 2.5);
      ctx.closePath();
      ctx.fill();
    }
  } else if (thrustDir < 0 && engPower > 0) {
    // Subtle forward bow retro-thruster puffs when braking
    const retroEng = engPower * retroFrac;
    const retroLen = (14 + retroEng * 14) * (0.85 + Math.random() * 0.3);
    for (const frac of [0.27, 0.73]) {
      const py = sy + shipH * frac;
      const bx = sx + shipW * 0.94;
      const grad = ctx.createLinearGradient(bx, py, bx + retroLen, py);
      grad.addColorStop(0, 'rgba(185, 232, 255, 0.85)');
      grad.addColorStop(0.45, 'rgba(108, 180, 238, 0.45)');
      grad.addColorStop(1, 'rgba(108, 180, 238, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - 1, py - 4 - retroEng * 1.1);
      ctx.lineTo(bx + retroLen, py);
      ctx.lineTo(bx - 1, py + 4 + retroEng * 1.1);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Shield holographic dome: SINGLE seamless continuous ellipse path (zero dividing seams)
  const shPower = getEffectiveShieldPower();
  const shMaxDome = getMaxShieldHp();
  const shCurDome = Math.max(0, Number(state.shieldHp) || 0);
  if (shPower > 0 && shMaxDome > 0 && shCurDome > 0.25) {
    const chargeFrac = Math.max(0, Math.min(1, shCurDome / shMaxDome));
    const pulse = 0.72 + 0.28 * Math.sin(performance.now() * 0.003);
    const lowCharge = chargeFrac < 0.35;
    const dCx = sx + shipW * 0.51;
    const dCy = sy + shipH * 0.52;
    const dRx = shipW * 0.56;
    const dRy = shipH * 0.63;
    const maxS = Math.max(0.01, CONFIG.shieldBiasStrength || 0.5);
    const curS = Math.max(0, Number(state.shieldBiasStrengthCur) || 0);
    const bNorm = Math.min(1, curS / maxS);
    const biasAng = state.shieldBiasAngle || 0;
    const baseAlpha = (0.12 + chargeFrac * (0.22 + shPower * 0.12)) * pulse;
    const baseLw = 1.3 + chargeFrac * (1.3 + shPower * 1.25);
    const baseGlowAlpha = (0.04 + chargeFrac * (0.08 + shPower * 0.05)) * pulse;
    const baseGlowLw = 5 + chargeFrac * 6;
    const nr = lowCharge ? 242 : 88;
    const ng = lowCharge ? 180 : 192;
    const nb = lowCharge ? 90  : 174;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.ellipse(dCx, dCy, dRx, dRy, 0, 0, Math.PI * 2);

    if (bNorm > 0.01) {
      const px = dCx + Math.cos(biasAng) * dRx;
      const py = dCy + Math.sin(biasAng) * dRy;
      const ox = dCx - Math.cos(biasAng) * dRx;
      const oy = dCy - Math.sin(biasAng) * dRy;

      const weakR = Math.round(nr + bNorm * (72 - nr));
      const weakG = Math.round(ng + bNorm * (98 - ng));
      const weakB = Math.round(nb + bNorm * (120 - nb));
      const peakR = Math.round(nr + bNorm * (126 - nr));
      const peakG = Math.round(ng + bNorm * (250 - ng));
      const peakB = Math.round(nb + bNorm * (232 - nb));

      const glowGrad = ctx.createLinearGradient(ox, oy, px, py);
      glowGrad.addColorStop(0.0, `rgba(${weakR}, ${weakG}, ${weakB}, ${Math.max(0.02, baseGlowAlpha * (1 - bNorm * 0.85))})`);
      glowGrad.addColorStop(0.5, `rgba(${nr}, ${ng}, ${nb}, ${Math.min(0.45, baseGlowAlpha * 1.0)})`);
      glowGrad.addColorStop(1.0, `rgba(${Math.min(255, peakR + 30)}, ${Math.min(255, peakG + 15)}, ${Math.min(255, peakB + 15)}, ${Math.min(0.68, baseGlowAlpha * (1 + bNorm * 1.45))})`);
      ctx.strokeStyle = glowGrad;
      ctx.lineWidth = baseGlowLw * (1 + bNorm * 0.45);
      ctx.stroke();

      const coreGrad = ctx.createLinearGradient(ox, oy, px, py);
      coreGrad.addColorStop(0.0, `rgba(${weakR}, ${weakG}, ${weakB}, ${Math.max(0.08, baseAlpha * (1 - bNorm * 0.68))})`);
      coreGrad.addColorStop(0.5, `rgba(${nr}, ${ng}, ${nb}, ${Math.min(0.82, baseAlpha)})`);
      coreGrad.addColorStop(1.0, `rgba(${peakR}, ${peakG}, ${peakB}, ${Math.min(0.98, baseAlpha * (1 + bNorm * 0.62))})`);
      ctx.strokeStyle = coreGrad;
      ctx.lineWidth = baseLw * (1 + bNorm * 0.35);
      ctx.stroke();
    } else {
      ctx.strokeStyle = `rgba(${lowCharge ? '255, 214, 145' : '145, 238, 222'}, ${baseGlowAlpha})`;
      ctx.lineWidth = baseGlowLw;
      ctx.stroke();
      ctx.strokeStyle = `rgba(${nr}, ${ng}, ${nb}, ${baseAlpha})`;
      ctx.lineWidth = baseLw;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Outer brass-trimmed hull silhouette
  ctx.save();
  ctx.fillStyle = '#252b38';
  ctx.strokeStyle = state.alarmLevel > 0.05 && Math.sin(state.alarmBlink) > 0 ? '#ee6f57' : '#a87d4b';
  ctx.lineWidth = 3;
  traceShipHullPath(sx, sy, shipW, shipH);
  ctx.fill();
  ctx.stroke();

  // Deck room grid metrics (no dark recessed border plate so walls sit cleanly against hull!)
  const gridLeftX = sx + shipW * SHIP_GRID.originX;
  const gridTopY = sy + shipH * SHIP_GRID.originY;
  const tileW = shipW * SHIP_GRID.tileW;
  const tileH = shipH * SHIP_GRID.tileH;

  // Structural plating bay filling the empty 1x2 space beneath Nav's protruding bow tile (col 8, rows 2..3)
  // Cockpit observation glass at bow
  const glassGrad = ctx.createLinearGradient(sx + shipW * 0.88, sy + shipH * 0.3, sx + shipW * 0.97, sy + shipH * 0.7);
  glassGrad.addColorStop(0, 'rgba(122, 206, 212, 0.55)');
  glassGrad.addColorStop(1, 'rgba(42, 74, 96, 0.45)');
  ctx.fillStyle = glassGrad;
  ctx.beginPath();
  ctx.moveTo(sx + shipW * 0.89, sy + shipH * 0.28);
  ctx.quadraticCurveTo(sx + shipW * 0.97, sy + shipH * 0.52, sx + shipW * 0.89, sy + shipH * 0.76);
  ctx.lineTo(sx + shipW * 0.86, sy + shipH * 0.72);
  ctx.quadraticCurveTo(sx + shipW * 0.91, sy + shipH * 0.52, sx + shipW * 0.86, sy + shipH * 0.32);
  ctx.closePath();
  ctx.fill();

  // Define clickable room rectangles directly from the FTL-style 9x4 square tile grid
  const rects = {};
  for (const rk of Object.keys(ROOM_GRID)) {
    const gr = ROOM_GRID[rk];
    rects[rk] = {
      x: gridLeftX + gr.c * tileW,
      y: gridTopY + gr.r * tileH,
      w: gr.w * tileW,
      h: gr.h * tileH
    };
  }
  setRoomRects(rects);
  if (shipW > 0 && shipH > 0) {
    for (const rk of Object.keys(roomRects)) {
      const rr = roomRects[rk];
      lastRoomNorms[rk] = {
        x0: (rr.x - sx) / shipW,
        y0: (rr.y - sy) / shipH,
        x1: (rr.x + rr.w - sx) / shipW,
        y1: (rr.y + rr.h - sy) / shipH
      };
    }
  }

  // Draw cozy power conduit pipes linking Reactor to Engines & Shields
  ctx.strokeStyle = 'rgba(242, 180, 90, 0.28)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(roomRects.engines.x + roomRects.engines.w, roomRects.engines.y + roomRects.engines.h * 0.5);
  ctx.lineTo(roomRects.reactor.x, roomRects.reactor.y + roomRects.reactor.h * 0.5);
  ctx.moveTo(roomRects.reactor.x + roomRects.reactor.w, roomRects.reactor.y + roomRects.reactor.h * 0.5);
  ctx.lineTo(roomRects.shields.x, roomRects.shields.y + roomRects.shields.h * 0.5);
  ctx.moveTo(roomRects.reactor.x + roomRects.reactor.w * 0.5, roomRects.reactor.y);
  ctx.lineTo(roomRects.galley.x + roomRects.galley.w * 0.5, roomRects.galley.y + roomRects.galley.h);
  ctx.moveTo(roomRects.reactor.x + roomRects.reactor.w * 0.85, roomRects.reactor.y);
  ctx.lineTo(roomRects.sensors.x + roomRects.sensors.w * 0.45, roomRects.sensors.y + roomRects.sensors.h);
  ctx.stroke();

  // Draw Galley (matches standard ship floor; lighter than exterior hull #252b38 and doors #2f3746)
  const g = roomRects.galley;
  ctx.fillStyle = '#4e596e';
  ctx.strokeStyle = '#151a24';
  ctx.lineWidth = 2.2;
  roundedRect(g.x, g.y, g.w, g.h, 4);
  ctx.fill();
  ctx.stroke();
  drawRoomTileGrid(g, 'galley');
  const shipTextCounterRot = -(getCameraRotation() + (Number(state.heading) || 0));

  // Draw Navigation bay (open deck space; physical Helm console sits at bow window)
  const n = roomRects.nav;
  ctx.fillStyle = '#485368';
  ctx.strokeStyle = state.stationPropId === 'nav' ? '#f2b45a' : '#151a24';
  ctx.lineWidth = state.stationPropId === 'nav' ? 2.4 : 2.2;
  roundedRect(n.x, n.y, n.w, n.h, 4);
  ctx.fill();
  ctx.stroke();
  drawRoomTileGrid(n, 'nav');
  drawCornerRoomTag(n, 'NAV', shipTextCounterRot);

  // Draw the 1x2 bow AIRLOCK bay right under NAV (pressurized/vacuum tinted!)
  const al = roomRects.airlock;
  if (al) {
    const atmoVal = Number.isFinite(Number(state.airlockAtmo)) ? Number(state.airlockAtmo) : 1;
    const targetAtmo = Number.isFinite(Number(state.airlockTargetAtmo)) ? Number(state.airlockTargetAtmo) : 1;
    const cyclingAtmo = Math.abs(targetAtmo - atmoVal) > 0.01;
    ctx.fillStyle = atmoVal < 0.05 ? '#263144' : '#4a556a';
    ctx.strokeStyle = cyclingAtmo ? getStatusPalette().warn : (atmoVal < 0.05 ? '#6db9ff' : (isDockedAtOakhaven() ? getStatusPalette().good : '#151a24'));
    ctx.lineWidth = cyclingAtmo || atmoVal < 0.05 ? 2.4 : 2.2;
    roundedRect(al.x, al.y, al.w, al.h, 3);
    ctx.fill();
    ctx.stroke();
    drawRoomTileGrid(al, 'airlock');
    if (atmoVal < 0.99) {
      // Subtle frost/vacuum overlay darkening as air vents out!
      ctx.fillStyle = `rgba(18, 32, 54, ${((1 - atmoVal) * 0.42).toFixed(3)})`;
      roundedRect(al.x + 1, al.y + 1, al.w - 2, al.h - 2, 2);
      ctx.fill();
    }
    drawCornerRoomTag(al, cyclingAtmo ? (targetAtmo === 0 ? 'VENT…' : 'FILL…') : (atmoVal < 0.05 ? 'VAC' : 'ATMO'), shipTextCounterRot);
  }

  // Draw the 5 system rooms as clean open deck spaces
  for (const key of sysKeys) {
    drawRoom(key, roomRects[key]);
  }

  // Draw docked walkable square-grid Oakhaven Station (closed exterior cover when undocked/far!)
  const dockedOak = isDockedAtOakhaven();
  const oakhavenRects = (dockedOak && getExteriorBlend() <= 0.45)
    ? drawOakhavenStation(sx, sy, shipW, shipH, true, shipTextCounterRot)
    : null;

  // Draw automatic sliding bulkhead doors (ship + Oakhaven Station)
  drawShipDoors(sx, sy, shipW, shipH, oakhavenRects);

  // Draw physical interactive consoles & machinery attached to exact grid tiles
  drawShipProps(sx, sy, shipW, shipH);

  // Draw persistent race-matched carnage marks on floor from fallen crewmates
  if (Array.isArray(state.decals) && state.decals.length > 0) {
    const extHid = !isDockedAtOakhaven() || getExteriorBlend() > 0.45;
    ctx.save();
    for (let i = 0; i < state.decals.length; i++) {
      const dc = state.decals[i];
      if (extHid && isCrewInOakhaven(dc.x, dc.y)) continue;
      const dx = sx + shipW * dc.x;
      const dy = sy + shipH * dc.y;
      const col = dc.race === 'android' ? 'rgba(20, 26, 36, 0.78)'
        : dc.race === 'ooze' ? 'rgba(63, 217, 155, 0.58)'
        : dc.race === 'basalt' ? 'rgba(255, 132, 62, 0.62)'
        : dc.race === 'chitin' ? 'rgba(186, 98, 46, 0.68)'
        : dc.race === 'flora' ? 'rgba(79, 163, 70, 0.65)'
        : 'rgba(148, 28, 34, 0.68)';
      const accent = dc.race === 'android' ? '#88a0b8'
        : dc.race === 'ooze' ? '#a6ffd9'
        : dc.race === 'basalt' ? '#ffd08a'
        : dc.race === 'chitin' ? '#d98e54'
        : dc.race === 'flora' ? '#b9f08a'
        : '#5e1418';
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(dx, dy, 12, 9.5, dc.seed * Math.PI, 0, Math.PI * 2);
      ctx.fill();
      // Scattered droplets / metallic shards
      for (let k = 0; k < 5; k++) {
        const a = (k * 1.256) + dc.seed * 6.28;
        const dist = 10 + ((k * 3.7) % 8);
        ctx.fillStyle = k % 2 === 0 ? col : accent;
        ctx.beginPath();
        ctx.arc(dx + Math.cos(a) * dist, dy + Math.sin(a) * dist, k % 2 === 0 ? 3.2 : 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // Draw Oakhaven Station Security Bots (visible on open station OR whenever boarding SS Marigold!)
  if (Array.isArray(state.stationBots)) {
    const hostileBots = !!state.oakhavenHostile;
    const warnedBots = !hostileBots && (Number(state.oakhavenWarnLevel) || 0) >= 1;
    const extCover = !oakhavenRects;
    for (let i = 0; i < state.stationBots.length; i++) {
      const bt = state.stationBots[i];
      if (!bt || bt.dead) continue;
      if (extCover && isCrewInOakhaven(bt.x, bt.y)) continue;
      const bDraw = Math.max(0, Math.min(1, Number(bt.drawProg) || 0));
      const drawn = bDraw > 0.02;
      const bHandRet = !drawn ? Math.max(0, Math.min(1, bt.handReturnProg === undefined ? 1 : Number(bt.handReturnProg))) : 1;
      drawCrewmateSprite({
        x: bt.x,
        y: bt.y,
        facingRad: bt.facingRad,
        walkCycle: Number(bt.walkCycle) || 0,
        stationed: false,
        stationPropId: null,
        crewState: 'idle',
        raceId: 'android',
        equippedId: drawn ? 'blaster' : null,
        drawProg: bDraw,
        handReturnProg: bHandRet,
        recoil: 0,
        flash: 0,
        hp: bt.hp,
        maxHp: bt.maxHp,
        hurtFlash: Number(bt.hurtFlash) || 0,
        down: false,
        label: 'SEC-BOT',
        textCounterRot: shipTextCounterRot
      }, sx, sy, shipW, shipH);
      if (warnedBots) {
        const bxW = sx + bt.x * shipW;
        const byW = sy + bt.y * shipH;
        const pulse = 0.72 + Math.sin(performance.now() * 0.012 + i) * 0.28;
        ctx.save();
        ctx.translate(bxW, byW);
        if (shipTextCounterRot) ctx.rotate(shipTextCounterRot);
        ctx.globalAlpha = pulse;
        ctx.fillStyle = '#f2b45a';
        ctx.strokeStyle = '#151a24';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, -35, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#151a24';
        ctx.font = '800 9.5px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', 0, -34.5);
        ctx.restore();
      }
    }
  }

  // Draw remote co-op crewmates first, then local crewmate cleanly on top
  drawRemoteCrewmates(sx, sy, shipW, shipH, shipTextCounterRot);
  drawCrewmate(sx, sy, shipW, shipH);
  drawDeckPings(sx, sy, shipW, shipH, shipTextCounterRot);

  // Draw ship-local Pulse Blaster bolts inside cutaway frame
  if (Array.isArray(state.blasterBolts) && state.blasterBolts.length > 0) {
    ctx.save();
    for (let i = 0; i < state.blasterBolts.length; i++) {
      const b = state.blasterBolts[i];
      const bx = sx + b.nx * shipW;
      const by = sy + b.ny * shipH;
      const len = 14;
      const tx = bx - Math.cos(b.ang) * len;
      const ty = by - Math.sin(b.ang) * len;
      const alpha = Math.max(0.2, Math.min(1, b.life / 0.2));
      ctx.lineCap = 'round';
      ctx.strokeStyle = b.bot
        ? `rgba(238, 102, 85, ${(0.62 * alpha).toFixed(3)})`
        : `rgba(88, 192, 174, ${(0.55 * alpha).toFixed(3)})`;
      ctx.lineWidth = 6.2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.strokeStyle = b.bot
        ? `rgba(255, 224, 210, ${(0.95 * alpha).toFixed(3)})`
        : `rgba(210, 255, 248, ${(0.95 * alpha).toFixed(3)})`;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(tx + Math.cos(b.ang) * 4, ty + Math.sin(b.ang) * 4);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 252, 232, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Smoothly seal hull with exterior plating when zoomed out (zoom <= exteriorViewThreshold)
  const extBlend = getExteriorBlend();
  if (extBlend > 0.01) {
    drawExteriorHull(sx, sy, shipW, shipH, extBlend);
  }
  ctx.restore(); // end outer hull state
  }

  // Draw spinning hull debris shards after shatter
  for (const d of debris) {
    ctx.save();
    ctx.translate(d.x, d.y);
    ctx.rotate(d.rot);
    ctx.fillStyle = d.color;
    ctx.fillRect(-d.w / 2, -d.h / 2, d.w, d.h);
    if (d.trim) {
      ctx.strokeStyle = '#d49b54';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(-d.w / 2, -d.h / 2, d.w, d.h);
    }
    ctx.restore();
  }

  // Draw fiery explosion puffs
  for (const fb of fireballs) {
    const a = Math.max(0, fb.life / fb.maxLife);
    const grad = ctx.createRadialGradient(fb.x, fb.y, 1, fb.x, fb.y, fb.r);
    if (fb.hot) {
      grad.addColorStop(0, `rgba(255, 250, 224, ${a})`);
      grad.addColorStop(0.45, `rgba(247, 178, 79, ${a * 0.85})`);
      grad.addColorStop(1, 'rgba(238, 111, 87, 0)');
    } else {
      grad.addColorStop(0, `rgba(247, 178, 79, ${a * 0.85})`);
      grad.addColorStop(0.55, `rgba(220, 92, 68, ${a * 0.6})`);
      grad.addColorStop(1, 'rgba(40, 32, 34, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(fb.x, fb.y, fb.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Draw expanding shockwave rings
  for (const sw of shockwaves) {
    const a = Math.max(0, sw.life / sw.maxLife);
    ctx.save();
    ctx.strokeStyle = `rgba(255, 224, 166, ${a * 0.85})`;
    ctx.lineWidth = 2 + a * 5;
    ctx.beginPath();
    ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // End ship rotation so world-space asteroids & sensor reticles render north-up in 2D space
  ctx.restore();

  // Draw persistent world-space drifting asteroid field (culled cleanly to active viewport)
  const fShipCx = sx + shipW * 0.5;
  const fShipCy = sy + shipH * 0.52;
  const camDiag = Math.hypot(W / 2, H / 2) / Math.max(0.05, state.zoom) + 140;
  const vdx = state.panX / Math.max(0.05, state.zoom);
  const vdy = state.panY / Math.max(0.05, state.zoom);
  const crc = Math.cos(-camRot);
  const crs = Math.sin(-camRot);
  const viewCx = W / 2 - (vdx * crc - vdy * crs);
  const viewCy = H / 2 - (vdx * crs + vdy * crc);
  const shVis = getEffectiveShieldPower();

  for (let i = 0; i < asteroidField.length; i++) {
    const r = asteroidField[i];
    const ax = fShipCx + (r.wx - state.shipX) * shipW;
    const ay = fShipCy + (r.wy - state.shipY) * shipW;
    const cullR = camDiag + r.r;
    if (Math.abs(ax - viewCx) > cullR || Math.abs(ay - viewCy) > cullR) continue;
    if (Math.hypot(ax - viewCx, ay - viewCy) > cullR) continue;

    const sensTier = sensorsOnline() ? state.systems.sensors.power : 0;
    if (sensTier >= 2 && r.threat) {
      ctx.save();
      ctx.strokeStyle = 'rgba(238, 111, 87, 0.52)';
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(r.threatX, r.threatY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ee6f57';
      ctx.beginPath();
      ctx.arc(r.threatX, r.threatY, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Organic seeded rocky body (sensor-gated readability rim + min size only when Sensors >= 1!)
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(r.rot);
    const drawRadBase = sensTier >= 1 ? Math.max(r.r, 3.2 / Math.max(0.10, state.zoom)) : r.r;
    const baseR = Math.round(112 * r.shade);
    const baseG = Math.round(98 * r.shade);
    const baseB = Math.round(88 * r.shade);
    ctx.fillStyle = `rgb(${baseR}, ${baseG}, ${baseB})`;
    ctx.strokeStyle = sensTier >= 1 ? '#e2cbb4' : '#7a695c';
    ctx.lineWidth = Math.max(1.2, (sensTier >= 1 ? 2.4 : 1.5) / Math.max(0.35, Math.min(1, state.zoom * 1.4)));
    ctx.beginPath();
    for (let v = 0; v < 7; v++) {
      const ang = (v / 7) * Math.PI * 2;
      const rad = drawRadBase * r.shape[v];
      if (v === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Orange damage crack fissures when rock has taken hits!
    const maxRockHp = r.size === 1 ? 1 : r.size === 2 ? 2 : r.size === 3 ? 3 : 5;
    if (r.hp !== undefined && r.hp < maxRockHp) {
      const dmgFrac = 1 - Math.max(0, r.hp) / maxRockHp;
      ctx.strokeStyle = `rgba(255, 168, 92, ${(0.55 + dmgFrac * 0.45).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, 1.8 / Math.max(0.35, Math.min(1, state.zoom)));
      ctx.beginPath();
      ctx.moveTo(-drawRadBase * 0.45, -drawRadBase * 0.2);
      ctx.lineTo(0, drawRadBase * 0.12);
      ctx.lineTo(drawRadBase * 0.5, -drawRadBase * 0.35);
      if (dmgFrac > 0.45) {
        ctx.moveTo(0, drawRadBase * 0.12);
        ctx.lineTo(drawRadBase * 0.22, drawRadBase * 0.52);
      }
      ctx.stroke();
    }
    ctx.restore();

    // 1-pip PROXIMITY calm sky-blue/teal ring OR 2-pip PREDICTIVE urgent coral damage-threat reticle
    if (sensTier === 1 && r.prox) {
      ctx.save();
      ctx.strokeStyle = 'rgba(122, 198, 224, 0.68)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(ax, ay, r.r + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '700 9.5px ui-sans-serif, system-ui, sans-serif';
      drawUprightText(`S${r.size}`, ax, ay - r.r - 10, -camRot, {
        color: '#bfe8f5',
        bg: 'rgba(12, 18, 28, 0.68)',
        padX: 3,
        boxH: 12
      });
      ctx.restore();
    } else if (sensTier >= 2 && r.threat) {
      ctx.save();
      ctx.strokeStyle = 'rgba(238, 111, 87, 0.90)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(ax, ay, r.r + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '800 10px ui-sans-serif, system-ui, sans-serif';
      drawUprightText(`S${r.size}`, ax, ay - r.r - 11, -camRot, {
        color: '#ffd1c7',
        bg: 'rgba(28, 12, 12, 0.72)',
        padX: 3,
        boxH: 12
      });
      ctx.restore();
    }
  }

  // Draw Sensor GLITCH phantom/ghost contacts
  for (const a of asteroids) {
    if (!a.visible) continue;
    if (a.ghost && Math.random() < 0.14) continue; // subtle glitch flicker on phantom contacts
    const { ax, ay, tx, ty, willDeflect } = computeAsteroidWorldPath(a, lastShipGeom);

    // Faint approach trajectory line directly to contact point
    ctx.save();
    ctx.strokeStyle = willDeflect ? 'rgba(126, 232, 214, 0.42)' : 'rgba(238, 111, 87, 0.45)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    // Contact point marker on shield dome or hull perimeter
    const palDef = getStatusPalette();
    ctx.fillStyle = willDeflect ? palDef.deflect : palDef.bad;
    ctx.beginPath();
    ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Asteroid rock body
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(a.rot);
    ctx.fillStyle = '#75665d';
    ctx.strokeStyle = '#c4a68f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 7; i++) {
      const ang = (i / 7) * Math.PI * 2;
      const rad = a.r * (i % 2 === 0 ? 1 : 0.76);
      if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Warning reticle & S1/S2/S3 badge
    ctx.save();
    ctx.strokeStyle = willDeflect ? 'rgba(126, 232, 214, 0.85)' : 'rgba(238, 111, 87, 0.85)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(ax, ay, a.r + 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '800 10px ui-sans-serif, system-ui, sans-serif';
    drawUprightText(`S${a.size || 2}`, ax, ay - a.r - 11, -camRot, {
      color: willDeflect ? '#b7f5ea' : '#ffd1c7',
      bg: 'rgba(12, 18, 28, 0.72)',
      padX: 3,
      boxH: 12
    });
    ctx.restore();
  }

  // Draw floating Salvage Scrap chunks & hostile Oakhaven defense bolts in world space
  if (Array.isArray(state.scrapDrops) && state.scrapDrops.length > 0) {
    const sPulse = 0.72 + 0.28 * Math.sin(performance.now() * 0.007);
    ctx.save();
    for (let i = 0; i < state.scrapDrops.length; i++) {
      const sc = state.scrapDrops[i];
      const sxD = fShipCx + (sc.wx - state.shipX) * shipW;
      const syD = fShipCy + (sc.wy - state.shipY) * shipW;
      const sr = Math.max(5, 6.5 / Math.max(0.18, Math.min(1, state.zoom)));
      ctx.fillStyle = `rgba(242, 180, 90, ${sPulse.toFixed(3)})`;
      ctx.strokeStyle = '#ffeec2';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sxD, syD, sr, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
  if (Array.isArray(state.stationBolts) && state.stationBolts.length > 0) {
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < state.stationBolts.length; i++) {
      const b = state.stationBolts[i];
      const bx = fShipCx + (b.wx - state.shipX) * shipW;
      const by = fShipCy + (b.wy - state.shipY) * shipW;
      const len = Math.max(18, 22 / Math.max(0.22, Math.min(1, state.zoom)));
      ctx.strokeStyle = 'rgba(255, 110, 90, 0.85)';
      ctx.lineWidth = Math.max(3.5, 4.5 / Math.max(0.25, Math.min(1, state.zoom)));
      ctx.beginPath();
      ctx.moveTo(bx - Math.cos(b.ang) * len, by - Math.sin(b.ang) * len);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    ctx.restore();
  }
  // Detached floating translucent prograde momentum chevron in Helm view (direction + magnitude!)
  if (state.stationed && state.stationPropId === 'nav' && !isDockedAtOakhaven() && (Number(state.velocity) || 0) > 0.002) {
    const vel = Number(state.velocity) || 0;
    const frac = Math.max(0, Math.min(1, vel / Math.max(0.1, CONFIG.maxForwardSpeed || 1.55)));
    const vAng = Math.atan2(Number(state.vy) || 0, Number(state.vx) || 0);
    const orbitR = shipW * (0.58 + frac * 0.62); // extends outward with actual momentum magnitude!
    const ix = fShipCx + Math.cos(vAng) * orbitR;
    const iy = fShipCy + Math.sin(vAng) * orbitR;
    const invZ = 1 / Math.max(0.18, Math.min(1, state.zoom));
    const s = Math.max(7, (8 + frac * 6) * invZ);
    ctx.save();
    ctx.translate(ix, iy);
    ctx.rotate(vAng);
    ctx.fillStyle = `rgba(126, 232, 214, ${(0.28 + frac * 0.42).toFixed(3)})`;
    ctx.strokeStyle = `rgba(198, 255, 246, ${(0.55 + frac * 0.40).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.4, 1.8 * invZ);
    ctx.beginPath();
    ctx.moveTo(s * 1.15, 0);
    ctx.lineTo(-s * 0.75, -s * 0.72);
    ctx.lineTo(-s * 0.35, 0);
    ctx.lineTo(-s * 0.75, s * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    // Crisp upright speed readout beside the chevron
    ctx.save();
    ctx.font = `700 ${Math.max(10, Math.round(11 * invZ))}px ui-sans-serif, system-ui, sans-serif`;
    drawUprightText(`${vel.toFixed(2)}x`, ix + Math.cos(vAng) * (s * 2.1), iy + Math.sin(vAng) * (s * 2.1), -camRot, {
      color: 'rgba(198, 255, 246, 0.85)'
    });
    ctx.restore();
  }

  // Draw turret aim stub + snapping target reticle & rim highlight (Weapons station, online only)
  if (isWeaponsStationed() && !state.mapMode && getEffectiveWeaponPower() > 0) {
    const aim = computeTurretAimTarget();
    if (aim) {
      const aShipCx = lastShipGeom.sx + lastShipGeom.shipW * 0.5;
      const aShipCy = lastShipGeom.sy + lastShipGeom.shipH * 0.52;
      const aScale = lastShipGeom.shipW || 780;
      const mux = aShipCx + (aim.ox - state.shipX) * aScale;
      const muy = aShipCy + (aim.oy - state.shipY) * aScale;
      const endX = aShipCx + (aim.hitWx - state.shipX) * aScale;
      const endY = aShipCy + (aim.hitWy - state.shipY) * aScale;
      const wPwr = getEffectiveWeaponPower();
      const tPulse = 0.65 + 0.35 * Math.sin(performance.now() * 0.008);
      const lineCol = state.weaponsOverheated
        ? `rgba(238, 111, 87, ${(0.14 + 0.10 * tPulse).toFixed(3)})`
        : wPwr <= 0
          ? 'rgba(165, 168, 178, 0.12)'
          : wPwr >= 3
            ? 'rgba(255, 176, 118, 0.25)'
            : wPwr === 2
              ? 'rgba(126, 232, 214, 0.24)'
              : 'rgba(138, 198, 245, 0.22)';
      const accentHex = state.weaponsOverheated ? '#ee6f57' : wPwr <= 0 ? '#9aa0ad' : wPwr >= 3 ? '#ff9d6b' : wPwr === 2 ? '#7ee8d6' : '#8ac6f5';

      ctx.save();
      // Short subtle forward muzzle stub right off the turret barrels (grounding aim when Sensors < 2!)
      const stubLen = 52 / Math.max(0.18, Math.min(1, state.zoom));
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = Math.max(1.4, 1.8 / Math.max(0.25, Math.min(1, state.zoom)));
      ctx.beginPath();
      ctx.moveTo(mux, muy);
      ctx.lineTo(mux + aim.dirX * stubLen, muy + aim.dirY * stubLen);
      ctx.stroke();
      if (aim.hitRock) {
        const rk = aim.hitRock;
        const rx = aShipCx + (rk.wx - state.shipX) * aScale;
        const ry = aShipCy + (rk.wy - state.shipY) * aScale;
        const rr = (rk.r || 12);
        const invZHit = 1 / Math.max(0.14, Math.min(1, state.zoom));
        // Predicted impact dot
        ctx.fillStyle = accentHex;
        ctx.beginPath();
        ctx.arc(endX, endY, Math.max(3.5, 4.8 * invZHit), 0, Math.PI * 2);
        ctx.fill();
        // Rim highlight glow tracing target asteroid perimeter
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(rk.rot || 0);
        ctx.strokeStyle = accentHex;
        ctx.globalAlpha = 0.78 + 0.22 * tPulse;
        ctx.lineWidth = Math.max(2.0, 2.8 / Math.max(0.3, Math.min(1, state.zoom)));
        ctx.beginPath();
        const shp = rk.shape || [1, 1, 1, 1, 1, 1, 1];
        for (let v = 0; v < 7; v++) {
          const ang = (v / 7) * Math.PI * 2;
          const rad = (rr + 3) * (shp[v] || 1);
          if (v === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
          else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
        // Snapping corner-bracket target reticle
        const padB = rr + 11 + tPulse * 3;
        const brk = Math.max(8, Math.min(20, padB * 0.42));
        ctx.strokeStyle = accentHex;
        ctx.lineWidth = Math.max(1.8, 2.2 / Math.max(0.3, Math.min(1, state.zoom)));
        ctx.beginPath();
        // TL
        ctx.moveTo(rx - padB, ry - padB + brk); ctx.lineTo(rx - padB, ry - padB); ctx.lineTo(rx - padB + brk, ry - padB);
        // TR
        ctx.moveTo(rx + padB - brk, ry - padB); ctx.lineTo(rx + padB, ry - padB); ctx.lineTo(rx + padB, ry - padB + brk);
        // BR
        ctx.moveTo(rx + padB, ry + padB - brk); ctx.lineTo(rx + padB, ry + padB); ctx.lineTo(rx + padB - brk, ry + padB);
        // BL
        ctx.moveTo(rx - padB + brk, ry + padB); ctx.lineTo(rx - padB, ry + padB); ctx.lineTo(rx - padB, ry + padB - brk);
        ctx.stroke();
      }
      ctx.restore();

      // V86 Sticky Soft-Lock + Synergizing Interlocking Crosshair (Sensors >= 2 pips, not GLITCH/offline)
      const lead = computeFreelancerLeadPip(aim);
      if (lead && lead.rock) {
        const rk = lead.rock;
        const rkX = aShipCx + (rk.wx - state.shipX) * aScale;
        const rkY = aShipCy + (rk.wy - state.shipY) * aScale;
        const rr = (rk.r || 12);
        const lx = aShipCx + (lead.leadWx - state.shipX) * aScale;
        const ly = aShipCy + (lead.leadWy - state.shipY) * aScale;
        const ax = aShipCx + (lead.aimPtWx - state.shipX) * aScale;
        const ay = aShipCy + (lead.aimPtWy - state.shipY) * aScale;
        const zClamped = Math.max(0.14, Math.min(1, state.zoom)); // stays big & crisp even at far turret zoom!
        const invZ = 1 / zClamped;
        const aligned = !!lead.aligned;

        // Keep soft-locked asteroid rim-highlighted & bracketed even when cursor drags toward lead point
        if (rk !== aim.hitRock) {
          const lockCol = aligned ? '#ffe484' : '#7ee8d6';
          ctx.save();
          ctx.translate(rkX, rkY);
          ctx.rotate(rk.rot || 0);
          ctx.strokeStyle = lockCol;
          ctx.globalAlpha = 0.68 + 0.24 * tPulse;
          ctx.lineWidth = Math.max(1.8, 2.3 * invZ);
          ctx.beginPath();
          const shp = rk.shape || [1, 1, 1, 1, 1, 1, 1];
          for (let v = 0; v < 7; v++) {
            const ang = (v / 7) * Math.PI * 2;
            const rad = (rr + 3) * (shp[v] || 1);
            if (v === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
            else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
          }
          ctx.closePath();
          ctx.stroke();
          ctx.restore();

          const padL = rr + 11 + tPulse * 2.5;
          const brkL = Math.max(8, Math.min(20, padL * 0.42));
          ctx.save();
          ctx.strokeStyle = lockCol;
          ctx.globalAlpha = 0.85;
          ctx.lineWidth = Math.max(1.5, 1.9 * invZ);
          ctx.beginPath();
          ctx.moveTo(rkX - padL, rkY - padL + brkL); ctx.lineTo(rkX - padL, rkY - padL); ctx.lineTo(rkX - padL + brkL, rkY - padL);
          ctx.moveTo(rkX + padL - brkL, rkY - padL); ctx.lineTo(rkX + padL, rkY - padL); ctx.lineTo(rkX + padL, rkY - padL + brkL);
          ctx.moveTo(rkX + padL, rkY + padL - brkL); ctx.lineTo(rkX + padL, rkY + padL); ctx.lineTo(rkX + padL - brkL, rkY + padL);
          ctx.moveTo(rkX - padL + brkL, rkY + padL); ctx.lineTo(rkX - padL, rkY + padL); ctx.lineTo(rkX - padL, rkY + padL - brkL);
          ctx.stroke();
          ctx.restore();
        }

        // Predicted firing trajectory line from turret muzzle straight to the intercept point (Sensors >= 2 pips!)
        ctx.save();
        ctx.strokeStyle = aligned ? 'rgba(255, 228, 132, 0.72)' : 'rgba(126, 232, 214, 0.48)';
        ctx.lineWidth = Math.max(1.2, 1.6 * invZ);
        ctx.setLineDash([10 * invZ * 0.45, 7 * invZ * 0.45]);
        ctx.beginPath();
        ctx.moveTo(mux, muy);
        ctx.lineTo(lx, ly);
        ctx.stroke();
        ctx.setLineDash([]);
        // Subtle tether from asteroid center to predicted lead point
        ctx.strokeStyle = aligned ? 'rgba(255, 228, 132, 0.58)' : 'rgba(126, 232, 214, 0.36)';
        ctx.lineWidth = Math.max(0.9, 1.0 * invZ);
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(rkX, rkY);
        ctx.lineTo(lx, ly);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Keep crosshairs visually upright & comfortably sized on screen at any zoom!
        const counterRot = -(getCameraRotation() + (Number(state.heading) || 0));
        const innerGap = Math.max(5.0, 6.2 * invZ);
        const tickLen = Math.max(10, 13.5 * invZ);
        const outerR = innerGap + tickLen;
        const diag = 0.70710678;

        const drawLeadX = (cx, cy, color, lw, glow) => {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(counterRot);
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          if (glow) {
            ctx.shadowColor = '#ffe484';
            ctx.shadowBlur = 12;
          }
          ctx.beginPath();
          ctx.moveTo(-diag * outerR, -diag * outerR); ctx.lineTo(-diag * innerGap, -diag * innerGap);
          ctx.moveTo( diag * innerGap, -diag * innerGap); ctx.lineTo( diag * outerR, -diag * outerR);
          ctx.moveTo(-diag * innerGap,  diag * innerGap); ctx.lineTo(-diag * outerR,  diag * outerR);
          ctx.moveTo( diag * innerGap,  diag * innerGap); ctx.lineTo( diag * outerR,  diag * outerR);
          ctx.stroke();
          ctx.restore();
        };

        const drawAimPlus = (cx, cy, color, lw, glow) => {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(counterRot);
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          if (glow) {
            ctx.shadowColor = '#6ef7c8';
            ctx.shadowBlur = 12;
          }
          ctx.beginPath();
          ctx.moveTo(0, -outerR); ctx.lineTo(0, -innerGap);
          ctx.moveTo(0,  innerGap); ctx.lineTo(0,  outerR);
          ctx.moveTo(-outerR, 0); ctx.lineTo(-innerGap, 0);
          ctx.moveTo( innerGap, 0); ctx.lineTo( outerR, 0);
          ctx.stroke();
          ctx.restore();
        };

        if (aligned) {
          const starCol = '#ffe999';
          const plusCol = '#6ef7c8';
          drawLeadX(lx, ly, starCol, Math.max(2.0, 2.3 * invZ), true);
          drawAimPlus(lx, ly, plusCol, Math.max(2.0, 2.3 * invZ), true);
          ctx.save();
          ctx.fillStyle = '#fff9df';
          ctx.shadowColor = '#ffe484';
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.arc(lx, ly, Math.max(2.2, 2.8 * invZ), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          drawLeadX(lx, ly, '#7ee8d6', Math.max(1.5, 1.8 * invZ), false);
          drawAimPlus(ax, ay, accentHex, Math.max(1.4, 1.6 * invZ), false);
        }
      }
    }
  }

  // Draw active turret energy pulses (world-space)
  if (state.weaponPulses && state.weaponPulses.length > 0) {
    const pShipCx = lastShipGeom.sx + lastShipGeom.shipW * 0.5;
    const pShipCy = lastShipGeom.sy + lastShipGeom.shipH * 0.52;
    const pScale = lastShipGeom.shipW || 780;
    ctx.save();
    for (const p of state.weaponPulses) {
      const px = pShipCx + (p.wx - state.shipX) * pScale;
      const py = pShipCy + (p.wy - state.shipY) * pScale;
      const alpha = Math.max(0.2, Math.min(1, p.life / Math.max(0.1, p.maxLife)));
      const colCore = p.pwr >= 3 ? '#fff2d6' : p.pwr === 2 ? '#e6fffb' : '#d6f0ff';
      const colGlow = p.pwr >= 3 ? '#ff7c4d' : p.pwr === 2 ? '#58e0cb' : '#6cb4ee';
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(p.ang);
      ctx.globalAlpha = alpha * 0.55;
      ctx.fillStyle = colGlow;
      roundedRect(-20, -5, 32, 10, 5);
      ctx.fill();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colCore;
      roundedRect(-11, -2.2, 22, 4.4, 2.2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // Draw particles
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // End zoom & pan transform so viewport overlays stay cleanly screen-aligned
  ctx.restore();

  // Brief bright explosion core flash
  if (state.coreFlash > 0.01) {
    ctx.fillStyle = `rgba(255, 242, 212, ${state.coreFlash * 0.78})`;
    ctx.fillRect(0, 0, fillW, fillH);
  }

  // Jump flash overlay (covers full oversized canvas area)
  if (state.jumpFlash > 0.01) {
    ctx.fillStyle = `rgba(255, 240, 205, ${state.jumpFlash * 0.72})`;
    ctx.fillRect(0, 0, fillW, fillH);
  }

  // Short impact flash (inset rounded stroke, never leaks to edge)
  if (state.damageFlash > 0.01) {
    const dmgAlpha = state.damageFlash * 0.52;
    if (dmgAlpha > 0.01) {
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(238, 111, 87, ${dmgAlpha})`;
      ctx.lineWidth = 6;
      roundedRect(4, 4, Math.max(0, W - 8), Math.max(0, H - 8), 10);
      ctx.stroke();
    }
  }

  // Edge-of-screen waypoint compass pointer (strictly while stationed in Navigation)
  drawWaypointCompass(W, H, camRot);

  // Crisis red ambient edge pulse (inset rounded stroke, smoothly decays to 0)
  if (state.alarmLevel > 0.01 && state.mode === 'playing') {
    const pulse = 0.45 + 0.55 * Math.max(0, Math.sin(state.alarmBlink));
    const alpha = state.alarmLevel * pulse * 0.38;
    if (alpha > 0.01) {
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(238, 111, 87, ${alpha})`;
      ctx.lineWidth = 5;
      roundedRect(4, 4, Math.max(0, W - 8), Math.max(0, H - 8), 10);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawWaypointCompass(W, H, camRot) {
  if (!state || state.mode !== 'playing' || state.mapMode || !isCrewInNav()) return;
  const wp = getDistAndBearingToWaypoint();
  if (!wp) return;
  if (wp.dist <= (CONFIG.waypointArrivalRadiusWorld || 2.0)) return;

  const dxW = wp.x - (Number(state.shipX) || 0);
  const dyW = wp.y - (Number(state.shipY) || 0);
  const len = Math.hypot(dxW, dyW);
  if (len < 1e-4) return;

  // Rotate world vector into current camera screen frame (Free / Fwd / Side)
  const cc = Math.cos(camRot);
  const cs = Math.sin(camRot);
  const ux = (dxW * cc - dyW * cs) / len;
  const uy = (dxW * cs + dyW * cc) / len;
  const ang = Math.atan2(uy, ux);

  // Clamp onto inset rounded rectangle inside viewport
  const inset = 32;
  const halfW = Math.max(24, W * 0.5 - inset);
  const halfH = Math.max(24, H * 0.5 - inset);
  const tX = Math.abs(ux) > 1e-5 ? halfW / Math.abs(ux) : Infinity;
  const tY = Math.abs(uy) > 1e-5 ? halfH / Math.abs(uy) : Infinity;
  const t = Math.min(tX, tY);
  const px = W * 0.5 + ux * t;
  const py = H * 0.5 + uy * t;

  ctx.save();
  // Subtle dark backing badge for distance readout tucked just inward
  const labelText = `${Math.round(wp.dist)}u`;
  ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const textW = ctx.measureText(labelText).width;
  const lx = Math.max(28, Math.min(W - 28, px - ux * 24));
  const ly = Math.max(24, Math.min(H - 24, py - uy * 22));
  ctx.fillStyle = 'rgba(13, 18, 28, 0.86)';
  ctx.strokeStyle = 'rgba(242, 180, 90, 0.55)';
  ctx.lineWidth = 1;
  roundedRect(lx - textW * 0.5 - 5, ly - 8, textW + 10, 16, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffd992';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(labelText, lx, ly + 0.5);

  // Sleek glowing compass chevron pointing directly toward waypoint
  ctx.translate(px, py);
  ctx.rotate(ang);
  ctx.shadowColor = 'rgba(242, 180, 90, 0.65)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#f2b45a';
  ctx.strokeStyle = '#fff5dc';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(11, 0);
  ctx.lineTo(-7, -7);
  ctx.lineTo(-3, 0);
  ctx.lineTo(-7, 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawUprightText(text, x, y, counterRot, opts = null) {
  ctx.save();
  ctx.translate(x, y);
  if (counterRot) ctx.rotate(counterRot);
  if (opts && opts.bg) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width;
    const padX = opts.padX !== undefined ? opts.padX : 4;
    const h = opts.boxH !== undefined ? opts.boxH : 13;
    ctx.fillStyle = opts.bg;
    roundedRect(-w * 0.5 - padX, -h * 0.5, w + padX * 2, h, 3.5);
    ctx.fill();
  }
  ctx.textAlign = (opts && opts.align) || 'center';
  ctx.textBaseline = (opts && opts.baseline) || 'middle';
  if (opts && opts.color) ctx.fillStyle = opts.color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawRoomTileGrid(r, key) {
  const gr = ROOM_GRID[key];
  if (!gr) return;
  const cw = r.w / gr.w;
  const ch = r.h / gr.h;
  ctx.save();
  ctx.strokeStyle = 'rgba(243, 233, 216, 0.095)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 1; c < gr.w; c++) {
    const x = r.x + c * cw;
    ctx.moveTo(x, r.y + 1);
    ctx.lineTo(x, r.y + r.h - 1);
  }
  for (let row = 1; row < gr.h; row++) {
    const y = r.y + row * ch;
    ctx.moveTo(r.x + 1, y);
    ctx.lineTo(r.x + r.w - 1, y);
  }
  ctx.stroke();
  // Subtle brass intersection ticks for crisp FTL deck tile readability
  ctx.strokeStyle = 'rgba(242, 180, 90, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const tick = Math.min(4, cw * 0.08);
  for (let c = 1; c < gr.w; c++) {
    for (let row = 1; row < gr.h; row++) {
      const ix = r.x + c * cw;
      const iy = r.y + row * ch;
      ctx.moveTo(ix - tick, iy);
      ctx.lineTo(ix + tick, iy);
      ctx.moveTo(ix, iy - tick);
      ctx.lineTo(ix, iy + tick);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawCornerRoomTag(r, label, counterRot) {
  ctx.save();
  const tx = r.x + 7;
  const ty = r.y + 10;
  ctx.translate(tx, ty);
  if (counterRot) ctx.rotate(counterRot);
  ctx.font = '700 8px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(243, 233, 216, 0.36)';
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

function drawRoom(key, r) {
  const sys = state.systems[key];
  const hasFault = sys.fault !== null;
  const isStationedHere = state.stationed && state.stationPropId === key;
  const blinkOn = Math.sin(state.alarmBlink) > 0;

  ctx.save();
  ctx.fillStyle = hasFault
    ? (blinkOn ? 'rgba(84, 30, 28, 0.88)' : 'rgba(46, 22, 22, 0.88)')
    : '#4e596e';
  const isWorn = !hasFault && sys.maint <= CONFIG.acuteFailureThreshold;
  ctx.strokeStyle = hasFault
    ? '#ee6f57'
    : isStationedHere ? '#f2b45a' : isWorn ? 'rgba(242, 180, 90, 0.65)' : '#151a24';
  ctx.lineWidth = hasFault || isStationedHere ? 2.4 : 2.2;
  roundedRect(r.x, r.y, r.w, r.h, 4);
  ctx.fill();
  ctx.stroke();
  drawRoomTileGrid(r, key);

  const counterRot = -(getCameraRotation() + (Number(state.heading) || 0));
  drawCornerRoomTag(r, sys.name.toUpperCase(), counterRot);
  ctx.restore();
}

function drawShipProps(sx, sy, shipW, shipH) {
  if (!state) return;
  const tileW = shipW * SHIP_GRID.tileW;
  const tileH = shipH * SHIP_GRID.tileH;
  const counterRot = -(getCameraRotation() + (Number(state.heading) || 0));
  const blinkOn = Math.sin(state.alarmBlink) > 0;

  for (let i = 0; i < SHIP_PROPS.length; i++) {
    const p = SHIP_PROPS[i];
    const pw = p.w * tileW;
    const ph = p.h * tileH;
    const px = sx + shipW * (SHIP_GRID.originX + p.tx * SHIP_GRID.tileW) - pw * 0.5;
    const py = sy + shipH * (SHIP_GRID.originY + p.ty * SHIP_GRID.tileH) - ph * 0.5;
    const cx = px + pw * 0.5;
    const cy = py + ph * 0.5;
    const sys = (p.station !== 'nav' && p.station !== 'airlock' && p.station !== 'cargo' && p.station !== 'medbay') ? state.systems[p.station] : null;
    const hasFault = !!(sys && sys.fault !== null);
    const isNear = !state.stationed && state.nearbyPropId === p.id;
    const isActive = state.stationed && state.stationPropId === p.id;

    ctx.save();
    // Subtle grounded contact shadow beneath physical console
    ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
    roundedRect(px + 2, py + 3, pw, ph, 6);
    ctx.fill();

    // Warm proximity highlight halo when crew stands within interact range
    if (isNear || isActive) {
      ctx.strokeStyle = isActive ? 'rgba(242, 180, 90, 0.90)' : 'rgba(242, 180, 90, 0.65)';
      ctx.lineWidth = isActive ? 2.6 : 2.0;
      roundedRect(px - 3, py - 3, pw + 6, ph + 6, 8);
      ctx.stroke();
    }

    // Main machinery housing
    ctx.fillStyle = hasFault
      ? (blinkOn ? '#5d2422' : '#3a1b1b')
      : '#273041';
    ctx.strokeStyle = hasFault
      ? '#ee6f57'
      : (isNear || isActive) ? '#f2b45a' : '#8b6f47';
    ctx.lineWidth = (isNear || isActive || hasFault) ? 1.8 : 1.4;
    roundedRect(px, py, pw, ph, 5);
    ctx.fill();
    ctx.stroke();

    // Inner recessed control deck plate
    ctx.fillStyle = '#151b26';
    roundedRect(px + 3, py + 3, pw - 6, ph - 6, 3);
    ctx.fill();

    // Bespoke top-down console / machine art per station
    if (p.id === 'cargo_crate') {
      const cc = state.cargoCrate || { injector: 0, parts: 0 };
      const total = (cc.injector || 0) + (cc.parts || 0);
      // Riveted brass-and-steel storage chest
      ctx.fillStyle = '#3c4657';
      roundedRect(px + 5, py + 5, pw - 10, ph - 10, 4);
      ctx.fill();
      ctx.strokeStyle = '#d49b54';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px + 6, cy); ctx.lineTo(px + pw - 6, cy);
      ctx.stroke();
      ctx.fillStyle = '#f2b45a';
      ctx.fillRect(cx - 4, cy - 3, 8, 6);
      if (total > 0) {
        ctx.save();
        ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
        drawUprightText(`×${total}`, cx, py + ph + 8, counterRot, { color: '#ffe2a3' });
        ctx.restore();
      }
      if (isNear) {
        ctx.save();
        ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
        drawUprightText('[E] Crate', cx, py - 9, counterRot, { color: '#f2b45a' });
        ctx.restore();
      }
    } else if (p.id === 'medbay') {
      // Glowing emerald-cyan Clone Pod / Medbay capsule (shows red/offline wreck & HP bar when damaged!)
      const cbMax = Math.max(1, Number(state.cloneBayMaxHp) || 100);
      const cbHp = Math.max(0, Number(state.cloneBayHp) ?? cbMax);
      const cbOff = !!state.cloneBayDisabled || cbHp <= 0;
      const healing = !cbOff && !!(state.crew && !state.crew.eva && state.crew.hp < state.crew.maxHp &&
        Math.hypot((state.crew.x - (SHIP_GRID.originX + p.tx * SHIP_GRID.tileW)) / SHIP_GRID.tileW,
                   (state.crew.y - (SHIP_GRID.originY + p.ty * SHIP_GRID.tileH)) / SHIP_GRID.tileH) <= 1.25);
      if (!cbOff) {
        const medGlow = ctx.createRadialGradient(cx, cy, 2, cx, cy, healing ? 28 : 18);
        medGlow.addColorStop(0, healing ? 'rgba(75, 227, 166, 0.72)' : 'rgba(75, 227, 166, 0.35)');
        medGlow.addColorStop(1, 'rgba(75, 227, 166, 0)');
        ctx.fillStyle = medGlow;
        ctx.beginPath(); ctx.arc(cx, cy, healing ? 28 : 18, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = cbOff ? '#2e1d1e' : '#183635';
      roundedRect(px + 6, py + 5, pw - 12, ph - 10, 8);
      ctx.fill();
      ctx.strokeStyle = cbOff ? '#ee6f57' : '#4be3a6';
      ctx.lineWidth = healing ? 2.2 : 1.5;
      ctx.stroke();
      // Crisp white medical cross (dimmed red if offline)
      ctx.fillStyle = cbOff ? '#8a4848' : '#e8fff5';
      ctx.fillRect(cx - 2.5, cy - 8, 5, 16);
      ctx.fillRect(cx - 8, cy - 2.5, 16, 5);
      // Clone Bay HP bar whenever damaged or offline
      if (cbHp < cbMax || cbOff) {
        const bw = Math.max(26, pw - 10);
        ctx.fillStyle = 'rgba(10, 14, 22, 0.9)';
        ctx.fillRect(cx - bw * 0.5, py + ph + 3, bw, 4);
        ctx.fillStyle = cbOff ? '#6b3332' : (cbHp < 50 ? '#ee6f57' : '#f2b45a');
        ctx.fillRect(cx - bw * 0.5, py + ph + 3, bw * (cbHp / cbMax), 4);
      }
      if (isNear) {
        ctx.save();
        ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
        drawUprightText('Clone Bay', cx, py + ph + 9, counterRot, { color: '#4be3a6' });
        ctx.restore();
      }
    } else if (p.id === 'airlock_ctrl' || p.id === 'airlock_ctrl_ext') {
      const atmoV = Number.isFinite(Number(state.airlockAtmo)) ? Number(state.airlockAtmo) : 1;
      const tgtV = Number.isFinite(Number(state.airlockTargetAtmo)) ? Number(state.airlockTargetAtmo) : 1;
      const cyc = Math.abs(tgtV - atmoV) > 0.01;
      const col = cyc ? '#f2b45a' : (atmoV < 0.05 ? '#6db9ff' : '#58c0ae');
      ctx.fillStyle = col;
      ctx.fillRect(px + 5, py + 6, pw - 10, Math.max(4, ph * 0.28));
      // Vertical atmosphere bar inside the wall panel
      ctx.fillStyle = '#0e131d';
      ctx.fillRect(px + 5, py + ph * 0.44, pw - 10, ph * 0.42);
      const fillH = ph * 0.42 * atmoV;
      ctx.fillStyle = col;
      ctx.fillRect(px + 5, py + ph * 0.86 - fillH, pw - 10, fillH);
      if (isNear) {
        const dockedLock = isDockedAtOakhaven() && tgtV >= 0.5;
        ctx.save();
        ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
        drawUprightText(cyc ? '…' : (dockedLock ? 'DOCKED' : (tgtV >= 0.5 ? '[E] VAC' : '[E] ATMO')), cx, py - 10, counterRot, { color: dockedLock ? 'rgba(220, 210, 190, 0.55)' : col });
        ctx.restore();
      }
    } else if (p.id === 'nav') {
      // Helm console: curved brass steering wheel + glowing cyan nav screen facing bow window
      ctx.fillStyle = '#0e1b24';
      ctx.strokeStyle = '#58c0ae';
      ctx.lineWidth = 1.1;
      roundedRect(px + pw * 0.22, py + ph * 0.14, pw * 0.56, ph * 0.34, 3);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(242, 180, 90, 0.8)';
      ctx.beginPath();
      ctx.moveTo(px + pw * 0.32, py + ph * 0.31);
      ctx.lineTo(px + pw * 0.68, py + ph * 0.31);
      ctx.stroke();
      const hr = Math.min(pw, ph) * 0.28;
      const hy = py + ph * 0.68;
      ctx.strokeStyle = '#d49b54';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(cx, hy, hr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - hr - 2, hy); ctx.lineTo(cx + hr + 2, hy);
      ctx.moveTo(cx, hy - hr - 2); ctx.lineTo(cx, hy + hr + 2);
      ctx.stroke();
    } else if (p.id === 'sensors') {
      // Wide radar desk + live rotating sweep screen
      const online = sensorsOnline();
      ctx.strokeStyle = hasFault ? '#ff8b73' : (online ? '#6cb4ee' : '#485266');
      ctx.lineWidth = 1.5;
      const rad = Math.min(pw, ph) * 0.36;
      ctx.beginPath();
      ctx.arc(px + pw * 0.28, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      if (online) {
        const sweep = (performance.now() * 0.0022 * sys.power) % (Math.PI * 2);
        ctx.strokeStyle = 'rgba(138, 198, 245, 0.92)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(px + pw * 0.28, cy);
        ctx.lineTo(px + pw * 0.28 + Math.cos(sweep) * rad, cy + Math.sin(sweep) * rad);
        ctx.stroke();
      }
      // Side telemetry bars
      ctx.fillStyle = online ? '#6cb4ee' : '#485266';
      ctx.fillRect(px + pw * 0.52, py + ph * 0.28, pw * 0.34, 3);
      ctx.fillStyle = online ? '#58c0ae' : '#3a4254';
      ctx.fillRect(px + pw * 0.52, py + ph * 0.48, pw * 0.26, 3);
      ctx.fillRect(px + pw * 0.52, py + ph * 0.66, pw * 0.30, 3);
    } else if (p.id === 'engines') {
      // Twin warm orange thruster manifolds along aft wall
      ctx.fillStyle = hasFault ? '#ee6f57' : (sys.power > 0 ? '#e88d5b' : '#435066');
      roundedRect(cx - pw * 0.28, py + ph * 0.14, pw * 0.56, ph * 0.28, 3);
      ctx.fill();
      roundedRect(cx - pw * 0.28, py + ph * 0.54, pw * 0.56, ph * 0.28, 3);
      ctx.fill();
      ctx.fillStyle = '#ffd1a3';
      if (sys.power > 0 && !hasFault) {
        ctx.fillRect(cx - pw * 0.16, py + ph * 0.23, pw * 0.32, ph * 0.10);
        ctx.fillRect(cx - pw * 0.16, py + ph * 0.63, pw * 0.32, ph * 0.10);
      }
    } else if (p.id === 'reactor') {
      // Glowing round brass/amber Reactor Core housing
      const glowR = 14 + (state.overcharge ? 10 : 4);
      const grd = ctx.createRadialGradient(cx, cy, 2, cx, cy, glowR);
      grd.addColorStop(0, hasFault ? 'rgba(238, 111, 87, 0.90)' : state.overcharge ? 'rgba(255, 210, 110, 0.90)' : 'rgba(242, 180, 90, 0.72)');
      grd.addColorStop(1, 'rgba(242, 180, 90, 0)');
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
      ctx.fill();
      const coreR = Math.min(pw, ph) * 0.32;
      ctx.strokeStyle = hasFault ? '#ff8b73' : '#f2b45a';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = hasFault ? '#ff8b73' : '#ffe2a3';
      ctx.beginPath();
      ctx.arc(cx, cy, coreR * 0.45, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.id === 'weapons') {
      // Turret targeting console with live rotating miniature twin barrels
      const online = sys.power > 0 && !hasFault && !state.weaponsOverheated;
      const col = hasFault || state.weaponsOverheated ? '#ff8b73' : (online ? '#ff9d6b' : '#485266');
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.rotate(Number(state.turretAngleRad) || 0);
      ctx.beginPath();
      ctx.moveTo(0, -2.2); ctx.lineTo(11, -2.2);
      ctx.moveTo(0, 2.2);  ctx.lineTo(11, 2.2);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, 0, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (p.id === 'shields') {
      // Curved teal emitter dome/array console
      const col = hasFault ? '#ff8b73' : (sys.power > 0 ? '#58c0ae' : '#435066');
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.arc(cx, cy + 5, 13, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + 5, 7.5, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }

    // Integrated compact maintenance bar & power dots on system consoles
    if (sys) {
      const below = p.id === 'sensors';
      const barW = Math.max(22, pw - 10);
      const barY = below ? (py + ph + 4) : (py - 7);
      const maintFrac = Math.max(0, Math.min(1, sys.maint / 100));
      const palM = getStatusPalette();
      const maintColor = hasFault ? palM.bad : sys.maint <= CONFIG.acuteFailureThreshold ? palM.warn : palM.good;
      ctx.fillStyle = 'rgba(10, 14, 22, 0.90)';
      ctx.fillRect(cx - barW * 0.5, barY, barW, 3.5);
      ctx.fillStyle = maintColor;
      ctx.fillRect(cx - barW * 0.5, barY, barW * maintFrac, 3.5);

      if (sys.max > 0) {
        const dotGap = 8;
        const startX = cx - ((sys.max - 1) * dotGap) / 2;
        const dotY = below ? (py + ph + 11.5) : (py - 12);
        for (let di = 0; di < sys.max; di++) {
          ctx.fillStyle = di < sys.power
            ? (p.id === 'shields' ? '#58c0ae' : p.id === 'engines' ? '#ee8b60' : p.id === 'sensors' ? '#6cb4ee' : p.id === 'weapons' ? '#ff9d6b' : '#f2b45a')
            : '#2f3749';
          ctx.beginPath();
          ctx.arc(startX + di * dotGap, dotY, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (hasFault || sys.maint <= CONFIG.acuteFailureThreshold) {
        const badgeText = hasFault
          ? (sys.fault === 'surge' ? 'SURGE!' : sys.fault === 'offline' ? 'OFFLINE!' : sys.fault === 'glitch' ? 'GLITCH!' : sys.fault === 'leak' ? 'LEAK!' : 'STALL!')
          : `WORN ${Math.round(sys.maint)}%`;
        ctx.save();
        ctx.translate(cx, below ? (py + ph + 22) : (py - 21));
        if (counterRot) ctx.rotate(counterRot);
        ctx.font = '800 7px ui-sans-serif, system-ui, sans-serif';
        const bw = ctx.measureText(badgeText).width;
        ctx.fillStyle = hasFault ? 'rgba(60, 18, 18, 0.88)' : 'rgba(42, 30, 14, 0.85)';
        roundedRect(-bw * 0.5 - 3, -5, bw + 6, 10, 3);
        ctx.fill();
        ctx.fillStyle = hasFault ? '#ffd1c7' : '#f6cb82';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, 0, 0);
        ctx.restore();
      }

      if (hasFault && sys.repair > 0) {
        ctx.strokeStyle = '#f2b45a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(pw, ph) * 0.42, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * sys.repair);
        ctx.stroke();
      }
    }

    // Floating [E] prompt badge right above/beside the nearest interactable console
    if (isNear) {
      ctx.save();
      const bx = p.id === 'nav' ? px - 13 : p.id === 'engines' ? px + pw + 13 : cx;
      const by = (p.id === 'nav' || p.id === 'engines') ? cy : (p.id === 'sensors' ? py + ph + (sys && (hasFault || sys.maint <= CONFIG.acuteFailureThreshold) ? 35 : 24) : py - (sys && (hasFault || sys.maint <= CONFIG.acuteFailureThreshold) ? 33 : 22));
      ctx.translate(bx, by);
      if (counterRot) ctx.rotate(counterRot);
      ctx.fillStyle = 'rgba(18, 23, 34, 0.94)';
      ctx.strokeStyle = '#f2b45a';
      ctx.lineWidth = 1.3;
      roundedRect(-8, -8, 16, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f2b45a';
      ctx.font = '800 9px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('E', 0, 0.5);
      ctx.restore();
    }

    ctx.restore();
  }
}

function drawDeckPings(sx, sy, shipW, shipH, textCounterRot = 0) {
  const pings = getActiveDeckPings();
  if (!pings || pings.length === 0) return;
  const pal = getStatusPalette();
  const raceCols = pal.races;
  for (let i = 0; i < pings.length; i++) {
    const p = pings[i];
    const t = Math.max(0, Math.min(1, p.age / Math.max(0.1, p.maxAge)));
    const fade = 1 - t;
    const col = raceCols[p.race] || '#f2b45a';
    const px = sx + p.x * shipW;
    const py = sy + p.y * shipH;
    ctx.save();
    ctx.translate(px, py);
    // Expanding radar ripple rings
    const r1 = 6 + t * 34;
    const r2 = 3 + ((t * 1.6) % 1) * 26;
    ctx.strokeStyle = col;
    ctx.globalAlpha = fade * 0.9;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.arc(0, 0, r1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = fade * 0.55;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, r2, 0, Math.PI * 2);
    ctx.stroke();
    // Crisp center beacon diamond
    ctx.globalAlpha = Math.min(1, fade * 1.4);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(5, 0);
    ctx.lineTo(0, 5);
    ctx.lineTo(-5, 0);
    ctx.closePath();
    ctx.fill();
    // Upright sender label
    if (textCounterRot) ctx.rotate(textCounterRot);
    ctx.font = '700 8.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = `${p.name || 'Crew'} !`;
    const tw = ctx.measureText(label).width + 8;
    ctx.fillStyle = 'rgba(12, 16, 24, 0.85)';
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    roundedRect(-tw * 0.5, -24, tw, 13, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff8ec';
    ctx.fillText(label, 0, -17.2);
    ctx.restore();
  }
}

function drawRemoteCrewmates(sx, sy, shipW, shipH, textCounterRot = 0) {
  const peers = getRemoteCrewList();
  if (!peers || peers.length === 0) return;
  const stationCovered = !isDockedAtOakhaven() || getExteriorBlend() > 0.45;
  for (let i = 0; i < peers.length; i++) {
    const p = peers[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (stationCovered && !p.eva && isCrewInOakhaven(p.x, p.y)) continue;
    drawCrewmateSprite({
      x: p.x,
      y: p.y,
      facingRad: p.facingRad,
      walkCycle: p.walkCycle,
      stationed: !!p.stationed,
      stationPropId: p.stationPropId,
      crewState: p.crewState || 'idle',
      raceId: p.race || 'human',
      skin: Number(p.skin) || 0,
      handed: p.handed === 'left' ? 'left' : 'right',
      equippedId: p.equippedId || null,
      drawProg: p.drawProg === undefined ? 1 : Math.max(0, Math.min(1, Number(p.drawProg) || 0)),
      handReturnProg: p.handReturnProg === undefined ? 1 : Math.max(0, Math.min(1, Number(p.handReturnProg) || 0)),
      blasterAimOff: (p.equippedId === 'blaster') ? (Number(p.blasterAimOff) || 0) : 0,
      recoil: Number(p.blasterRecoil) || 0,
      flash: Number(p.blasterFlash) || 0,
      wrenchActive: !!p.wrenchActive,
      wrenchSwing: Number(p.wrenchSwing) || 0,
      hp: Number.isFinite(p.hp) ? p.hp : 100,
      maxHp: Math.max(1, Number(p.maxHp) || 100),
      hurtFlash: Number(p.hurtFlash) || 0,
      down: !!p.down,
      eva: !!p.eva,
      invuln: !!p.invuln,
      label: p.name || 'Crew',
      textCounterRot
    }, sx, sy, shipW, shipH);
  }
}

function drawCrewmate(sx, sy, shipW, shipH) {
  const stationCovered = !isDockedAtOakhaven() || getExteriorBlend() > 0.45;
  if (stationCovered && !state.crew.eva && isCrewInOakhaven(state.crew.x, state.crew.y)) return;
  const cx = sx + shipW * state.crew.x;
  const cy = sy + shipH * state.crew.y;
  window.__crewMetrics = {
    sx, sy, shipW, shipH, cx, cy,
    relX: cx - sx,
    relY: cy - sy,
    crewNormX: state.crew.x,
    crewNormY: state.crew.y,
    bob: state.crew.bob,
    crewState: state.crew.state,
    stationed: !!state.stationed,
    targetRoom: state.crew.targetRoom,
    throttle: Number(state.throttle) || 0,
    turnRate: Number(state.turnRateDegPerSec) || 0
  };
  const eq = getEquippedItem();
  const useUnifiedTool = state.shownToolId !== undefined;
  const shownEqId = useUnifiedTool ? (state.shownToolId || null) : (eq ? eq.id : null);
  const shownDrawProg = (shownEqId === 'blaster' || shownEqId === 'wrench' || shownEqId === 'injector')
    ? Math.max(0, Math.min(1, Number(useUnifiedTool ? state.toolDrawProg : state.blasterDrawProg) ?? 1))
    : 1;
  const returningHand = !shownEqId && !state.stationed && (Number(state.handReturnProg) ?? 1) < 0.999;
  drawCrewmateSprite({
    x: state.crew.x,
    y: state.crew.y,
    facingRad: Number(state.crew.facingRad) || 0,
    walkCycle: Number(state.crew.walkCycle) || 0,
    stationed: !!state.stationed,
    stationPropId: state.stationPropId || null,
    crewState: state.crew.state || 'idle',
    raceId: getCrewRace().id,
    skin: getRaceSkinIdx(getCrewRace().id),
    handed: gameSettings.handed === 'left' ? 'left' : 'right',
    equippedId: shownEqId,
    drawProg: shownDrawProg,
    handReturnProg: returningHand ? Math.max(0, Math.min(1, Number(state.handReturnProg) || 0)) : 1,
    blasterAimOff: (shownEqId === 'blaster') ? (Number(state.blasterAimOff) || 0) : 0,
    recoil: Math.max(0, Number(state.blasterRecoil) || 0),
    flash: Math.max(0, Number(state.blasterFlash) || 0),
    wrenchActive: !!state.wrenchActive,
    wrenchSwing: Number(state.wrenchSwing) || 0,
    hp: Number.isFinite(state.crew.hp) ? state.crew.hp : 100,
    maxHp: Math.max(1, Number(state.crew.maxHp) || 100),
    hurtFlash: Number(state.crew.hurtFlash) || 0,
    down: (Number(state.crew.respawnTimer) || 0) > 0,
    eva: !!state.crew.eva,
    invuln: (Number(state.crew.respawnGrace) || 0) > 0,
    label: null,
    textCounterRot: 0
  }, sx, sy, shipW, shipH);
}

function drawCrewmateSprite(actor, sx, sy, shipW, shipH) {
  if (actor.down) return; // dead players vanish immediately until Clone Bay finishes!
  const cx = sx + shipW * actor.x;
  const cy = sy + shipH * actor.y;
  ctx.save();
  ctx.translate(cx, cy);
  if (actor.invuln) ctx.globalAlpha = 0.62 + 0.32 * Math.sin(performance.now() * 0.018);
  ctx.scale(1.22, 1.22);

  const wc = Number(actor.walkCycle) || 0;
  const isWalkingAnim = wc > 0.001 && !actor.stationed;
  const isOperating = !!(actor.stationed && actor.stationPropId);
  const stride = isWalkingAnim ? Math.sin(wc) : 0;
  const nowSec = performance.now() * 0.001;
  const typeL = isOperating ? Math.sin(nowSec * 9.0) * 1.1 : 0;
  const typeR = isOperating ? Math.sin(nowSec * 9.0 + 2.1) * 1.1 : 0;
  const recoil = Math.max(0, Number(actor.recoil) || 0);
  const flash = Math.max(0, Number(actor.flash) || 0);

  // Soft overhead contact shadow directly beneath the crewmate (no outer halo ring)
  if (!actor.eva) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(1.2, 1.8, 10.6, 9.6, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Subtle cyan EVA suit micro-thruster backpack rim glow in open space
    ctx.strokeStyle = 'rgba(130, 224, 255, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, 12.2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Top-down facing rotation (+X = forward toward visor/hands; 0 = nose-right)
  ctx.rotate(Number(actor.facingRad) || 0);
  if (actor.handed === 'left') ctx.scale(1, -1); // Mirror entire rig cleanly for left-handed crew!

  const race = getCrewRace(actor.raceId);
  const raceId = race.id;
  const skinPool = (RACE_SKINS && RACE_SKINS[raceId]) || [];
  const skinIdx = Math.max(0, Math.min(Math.max(0, skinPool.length - 1), Math.floor(Number(actor.skin) || 0)));
  const skin = skinPool[skinIdx] || {};
  const outline = raceId === 'ooze' ? (skin.outline || '#0e3d2c') : raceId === 'flora' ? (skin.outline || '#142b14') : '#141922';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const equippedItem = actor.equippedId ? { id: actor.equippedId } : null;
  const holdingProp = !isOperating && (actor.crewState === 'repair' || actor.crewState === 'sip' || !!equippedItem);
  const rawDraw = actor.drawProg === undefined ? 1 : Math.max(0, Math.min(1, Number(actor.drawProg) || 0));
  const rawReturn = actor.handReturnProg === undefined ? 1 : Math.max(0, Math.min(1, Number(actor.handReturnProg) || 0));
  const eDraw = 1 - Math.pow(1 - rawDraw, 3); // snappy ease-out quick-draw curve!
  const isToolAnimable = !!(equippedItem && (equippedItem.id === 'blaster' || equippedItem.id === 'wrench' || equippedItem.id === 'injector'));
  const isBlasterDraw = !isOperating && isToolAnimable && rawDraw < 0.999;
  const isHandReturning = !isOperating && !equippedItem && rawReturn < 0.999;
  const aimOff = (!isOperating && equippedItem && equippedItem.id === 'blaster' && !isBlasterDraw)
    ? Math.max(-0.72, Math.min(0.32, Number(actor.blasterAimOff) || 0))
    : 0;
  const isBlasterAiming = !isBlasterDraw && !isHandReturning && Math.abs(aimOff) > 0.015;
  const isArmPivot = isBlasterDraw || isHandReturning || isBlasterAiming;
  const eReturn = 1 - Math.pow(1 - rawReturn, 2); // gentle ease-out empty-hand return!
  const crossInv = isBlasterDraw ? (1 - eDraw) : (isHandReturning ? (1 - eReturn) : 0);
  // Rigid-length hinged forearm pivot (~8.7 px constant length!) reused for draw, holster, AND close-range aim convergence!
  const crossPivotAng = isBlasterAiming ? (aimOff * 0.45) : (isArmPivot ? (-0.72 * crossInv) : 0);
  const armLen = 8.6;
  const drawGripX = 0.4 + Math.cos(crossPivotAng) * armLen;
  const drawGripY = 8.9 + Math.sin(crossPivotAng) * armLen;
  const drawRot = isBlasterDraw ? (crossInv * -0.78) : (isBlasterAiming ? aimOff : 0);
  const kickBack = (equippedItem && equippedItem.id === 'blaster' && !isOperating) ? recoil * 2.2 : 0;
  const reachLeft = isOperating ? (4.8 + typeL) : (isWalkingAnim ? (-stride * 2.6) : 0);
  const reachRight = isOperating ? (4.8 + typeR) : (holdingProp ? (2.2 - kickBack) : (isWalkingAnim ? (stride * 2.6) : 0));

  // Shared helper: renders the EXACT SAME roundedRect arm as static holding, hinged around the shoulder socket!
  // Guarantees 0.0 px jump in width, length, outline, or elbow position at eDraw = 1!
  const drawCrossDrawArm = (armCol, armH, strokeW, shX = 0.49, shY = 8.9, len = 8.41) => {
    const useShX = isHandReturning ? (shX + (-0.5 - shX) * eReturn) : shX;
    const useLen = isHandReturning ? (len - 1.21 * eReturn) : len;
    ctx.save();
    ctx.translate(useShX, shY);
    ctx.rotate(crossPivotAng);
    ctx.fillStyle = armCol;
    ctx.strokeStyle = outline;
    ctx.lineWidth = strokeW;
    roundedRect(0, -armH * 0.5, useLen, armH, armH * 0.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  if (raceId === 'ooze') {
    // Translucent bioluminescent gelatinous Ooze (skin-colored neon contour + nucleus + pseudopods)
    const wobbleAmp = isWalkingAnim ? 1.55 : 0.72;
    const wobbleFreq = isWalkingAnim ? 8.5 : 2.6;
    const blobPts = 14;
    ctx.fillStyle = skin.body || 'rgba(63, 217, 155, 0.80)';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i <= blobPts; i++) {
      const a = (i / blobPts) * Math.PI * 2;
      const rMod = 1 + Math.sin(a * 3 + nowSec * wobbleFreq) * 0.08 * wobbleAmp
                     + Math.cos(a * 2 - nowSec * (wobbleFreq * 0.7)) * 0.06 * wobbleAmp;
      const rx = (isWalkingAnim ? 9.6 : 9.0) * rMod;
      const ry = (isWalkingAnim ? 8.6 : 9.0) * rMod;
      const px = Math.cos(a) * rx;
      const py = Math.sin(a) * ry;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Squishy pseudopod "hands": ONLY sprout right hand when holding blaster (single-handed!)
    if (isOperating || holdingProp || isWalkingAnim) {
      ctx.fillStyle = skin.arm || 'rgba(92, 232, 174, 0.86)';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.1;
      const oozeBlasterOnly = !isOperating && equippedItem && equippedItem.id === 'blaster';
      if (!oozeBlasterOnly) {
        roundedRect(1.5 + reachLeft * 0.45, -10.2, 6.2 + Math.max(0, reachLeft * 0.5), 3.6, 1.8);
        ctx.fill(); ctx.stroke();
      }
      if (!isArmPivot) {
        roundedRect(1.5 + reachRight * 0.45, 6.6, 6.2 + Math.max(0, reachRight * 0.5), 3.6, 1.8);
        ctx.fill(); ctx.stroke();
      } else {
        drawCrossDrawArm(skin.arm || 'rgba(92, 232, 174, 0.86)', 3.6, 1.1, 2.49, 8.4, 7.3);
      }
    }

    // Inner glowing nucleus + floating micro-bubbles + glossy surface highlight
    const nucG = ctx.createRadialGradient(1.2, 0, 1, 0.5, 0, 6.5);
    nucG.addColorStop(0, skin.nuc || 'rgba(218, 255, 210, 0.92)');
    nucG.addColorStop(0.55, skin.glow || 'rgba(116, 240, 184, 0.55)');
    nucG.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = nucG;
    ctx.beginPath();
    ctx.arc(0.8, 0, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Tiny adorable glowing eyes/spots facing forward (+X) so facing direction reads instantly
    ctx.fillStyle = outline;
    ctx.beginPath();
    ctx.arc(4.6, -2.8, 1.35, 0, Math.PI * 2);
    ctx.arc(4.6, 2.8, 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(5.1, -3.1, 0.5, 0, Math.PI * 2);
    ctx.arc(5.1, 2.5, 0.5, 0, Math.PI * 2);
    ctx.fill();

    // Glossy jelly highlight arc
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(-0.5, -0.5, 6.2, -2.4, -1.35);
    ctx.stroke();

    // Subtle console interaction indicator when operating
    if (isOperating) {
      ctx.fillStyle = 'rgba(126, 232, 214, 0.58)';
      ctx.beginPath();
      ctx.arc(11.8 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (raceId === 'android') {
    // Top-down Android / Robot: brushed slate-steel chassis, servo shoulders, battery pack, glowing cyan slit visor
    if (isWalkingAnim) {
      ctx.fillStyle = '#2a3342';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.1;
      roundedRect(-2.0 + stride * 3.2, -7.8, 5.2, 3.4, 1.0);
      ctx.fill(); ctx.stroke();
      roundedRect(-2.0 - stride * 3.2, 4.4, 5.2, 3.4, 1.0);
      ctx.fill(); ctx.stroke();
    }
    const torsoTwist = isWalkingAnim ? stride * 0.06 : 0;
    ctx.save();
    ctx.rotate(torsoTwist);

    // Slate power-cell backpack with copper caps & blinking cyan LED
    ctx.fillStyle = '#334054';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.3;
    roundedRect(-10.0, -5.8, 5.2, 11.6, 1.4);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = skin.trim || '#c98a4a';
    ctx.fillRect(-9.2, -4.6, 3.6, 1.8);
    ctx.fillRect(-9.2, 2.8, 3.6, 1.8);
    ctx.fillStyle = (Math.sin(nowSec * 4.5) > 0) ? (skin.visor || '#7ee8ff') : '#3a4f66';
    ctx.beginPath();
    ctx.arc(-7.4, 0, 1.3, 0, Math.PI * 2);
    ctx.fill();

    // Articulated metallic arms & claws
    ctx.fillStyle = '#6b7a90';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.25;
    roundedRect(-0.5 + reachLeft * 0.45, -10.8, 7.2 + Math.max(0, reachLeft * 0.55), 3.6, 1.1);
    ctx.fill(); ctx.stroke();
    if (!isArmPivot) {
      roundedRect(-0.5 + reachRight * 0.45, 7.2, 7.2 + Math.max(0, reachRight * 0.55), 3.6, 1.1);
      ctx.fill(); ctx.stroke();
    } else {
      drawCrossDrawArm('#6b7a90', 3.6, 1.25, 0.49, 9.0, 8.41);
    }
    ctx.fillStyle = '#d49b54';
    roundedRect(5.8 + reachLeft, -10.4, 2.6, 2.8, 0.8);
    ctx.fill(); ctx.stroke();
    if (!isArmPivot) {
      roundedRect(5.8 + reachRight, 7.6, 2.6, 2.8, 0.8);
      ctx.fill(); ctx.stroke();
    }

    if (isOperating) {
      ctx.fillStyle = 'rgba(126, 232, 214, 0.55)';
      ctx.beginPath();
      ctx.arc(11.8 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(242, 180, 90, 0.42)';
      ctx.beginPath();
      ctx.arc(11.4, -4.4 + typeL * 0.6, 1.3, 0, Math.PI * 2);
      ctx.arc(11.4, 4.4 + typeR * 0.6, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Angular steel shoulder chassis + servo joints
    ctx.fillStyle = skin.body || '#8b9ab0';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.4;
    roundedRect(-5.6, -9.8, 10.6, 19.6, 3.0);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = skin.trim || '#c98a4a';
    ctx.beginPath();
    ctx.arc(-0.4, -8.4, 2.0, 0, Math.PI * 2);
    ctx.arc(-0.4, 8.4, 2.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2d3748';
    ctx.fillRect(-3.8, -5.2, 6.4, 10.4);
    ctx.restore();

    // Squared bevelled metallic head dome + glowing optic visor slit
    ctx.fillStyle = skin.head || '#b4c2d4';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.45;
    roundedRect(-5.2, -5.8, 11.4, 11.6, 2.6);
    ctx.fill(); ctx.stroke();
    // Side ear-bolts
    ctx.fillStyle = '#5c6b82';
    ctx.fillRect(-1.2, -7.2, 3.2, 1.6);
    ctx.fillRect(-1.2, 5.6, 3.2, 1.6);
    // Dark recessed visor slot + bright electric optic bar
    ctx.fillStyle = '#15202b';
    roundedRect(2.6, -4.4, 3.2, 8.8, 1.0);
    ctx.fill();
    ctx.fillStyle = skin.visor || '#7ee8ff';
    ctx.fillRect(3.8, -3.5, 1.6, 7.0);
    ctx.fillStyle = skin.core || '#e6fbff';
    ctx.fillRect(4.1, -2.0, 0.9, 2.6);
  } else if (raceId === 'basalt') {
    // Top-down Basalt (Rockfolk): chunky faceted slate-charcoal boulder shoulders + glowing magma seams
    if (isWalkingAnim) {
      ctx.fillStyle = '#2d2b30';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.25;
      roundedRect(-2.4 + stride * 2.8, -9.2, 6.2, 4.4, 1.2);
      ctx.fill(); ctx.stroke();
      roundedRect(-2.4 - stride * 2.8, 4.8, 6.2, 4.4, 1.2);
      ctx.fill(); ctx.stroke();
    }
    const torsoTwist = isWalkingAnim ? stride * 0.05 : 0;
    ctx.save();
    ctx.rotate(torsoTwist);

    // Thick rocky arms & stone fists
    ctx.fillStyle = skin.arm || '#534d52';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.35;
    roundedRect(-0.5 + reachLeft * 0.4, -12.0, 7.6 + Math.max(0, reachLeft * 0.5), 4.6, 1.4);
    ctx.fill(); ctx.stroke();
    if (!isArmPivot) {
      roundedRect(-0.5 + reachRight * 0.4, 7.4, 7.6 + Math.max(0, reachRight * 0.5), 4.6, 1.4);
      ctx.fill(); ctx.stroke();
    } else {
      drawCrossDrawArm(skin.arm || '#534d52', 4.6, 1.35, 0.38, 9.7, 8.7);
    }
    ctx.fillStyle = '#3b363c';
    ctx.beginPath();
    ctx.arc(7.0 + reachLeft, -9.7, 2.6, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    if (!isArmPivot) {
      ctx.beginPath();
      ctx.arc(7.0 + reachRight, 9.7, 2.6, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }

    if (isOperating) {
      ctx.fillStyle = 'rgba(126, 232, 214, 0.55)';
      ctx.beginPath();
      ctx.arc(11.8 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Faceted wide boulder shoulders (heavier silhouette than Human/Android)
    ctx.fillStyle = skin.body || '#4a454a';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-7.2, -9.8);
    ctx.lineTo(-1.8, -11.6);
    ctx.lineTo(5.0, -9.2);
    ctx.lineTo(6.4, -2.5);
    ctx.lineTo(6.4, 2.5);
    ctx.lineTo(5.0, 9.2);
    ctx.lineTo(-1.8, 11.6);
    ctx.lineTo(-7.2, 9.8);
    ctx.lineTo(-8.8, 3.8);
    ctx.lineTo(-8.8, -3.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Glowing magma fissure cracks across back/shoulders
    const emberA = 0.72 + Math.sin(nowSec * 3.0) * 0.22;
    ctx.strokeStyle = `rgba(${skin.seam || '255, 138, 66'}, ${emberA.toFixed(3)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-6.2, -6.2); ctx.lineTo(-2.8, -3.0); ctx.lineTo(-4.8, 2.2);
    ctx.moveTo(-2.8, -3.0); ctx.lineTo(2.0, -6.0);
    ctx.moveTo(-4.8, 2.2);  ctx.lineTo(1.8, 6.2);
    ctx.stroke();
    ctx.restore();

    // Angular faceted rock head plate + warm glowing ember eyes facing +X
    ctx.fillStyle = skin.head || '#625b61';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    ctx.moveTo(-5.0, -4.6);
    ctx.lineTo(1.4, -6.2);
    ctx.lineTo(6.2, -3.6);
    ctx.lineTo(6.8, 0);
    ctx.lineTo(6.2, 3.6);
    ctx.lineTo(1.4, 6.2);
    ctx.lineTo(-5.0, 4.6);
    ctx.lineTo(-6.0, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Glowing amber ember eyes
    ctx.fillStyle = skin.eye || '#ffb84d';
    ctx.beginPath();
    ctx.arc(3.8, -2.5, 1.3, 0, Math.PI * 2);
    ctx.arc(3.8, 2.5, 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff0b8';
    ctx.beginPath();
    ctx.arc(4.2, -2.5, 0.55, 0, Math.PI * 2);
    ctx.arc(4.2, 2.5, 0.55, 0, Math.PI * 2);
    ctx.fill();
  } else if (raceId === 'chitin') {
    // Wingless Copper Worker Chitin: alternating tripod 6-leg gait, pinched waist, segmented abdomen, menacing curved mandibles
    const chOutline = '#1e100a';
    const tripodA = isWalkingAnim ? stride * 3.0 : 0;   // front-L, mid-R, rear-L
    const tripodB = isWalkingAnim ? -stride * 3.0 : 0;  // front-R, mid-L, rear-R
    const abdSway = isWalkingAnim ? stride * 0.09 : 0;
    const thoraxTwist = isWalkingAnim ? stride * 0.05 : 0;
    const jawSnap = isWalkingAnim ? Math.abs(stride) * 0.14 : (Math.sin(nowSec * 2.2) * 0.04 + 0.04);

    // 6 jointed chitin legs (front pair also extends forward when operating a console or holding an item)
    const frontLReach = isOperating ? (3.4 + typeL * 0.7) : (isWalkingAnim ? tripodA * 0.9 : 0);
    const frontRReach = isOperating ? (3.4 + typeR * 0.7) : (holdingProp ? (2.2 - kickBack) : (isWalkingAnim ? tripodB * 0.9 : 0));
    const legs = [
      [-3.0, -4.0, -8.5, -9.8,  tripodA * 0.9],  // rear-left
      [-3.0,  4.0, -8.5,  9.8,  tripodB * 0.9],  // rear-right
      [-0.5, -4.6,  0.5, -11.4, tripodB * 0.9],  // mid-left
      [-0.5,  4.6,  0.5,  11.4, tripodA * 0.9],  // mid-right
      [ 2.0, -4.4,  6.8, -9.8,  frontLReach],    // front-left
      [ 2.0,  4.4,  6.8,  9.8,  frontRReach]     // front-right
    ];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [rx, ry, fx, fy, sw] of legs) {
      const kx = (rx + fx) * 0.5 + sw * 0.45;
      const ky = (ry + fy) * 0.5 + (ry < 0 ? -1.4 : 1.4);
      const tx = fx + sw;
      const ty = fy;
      ctx.strokeStyle = chOutline;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(rx, ry); ctx.lineTo(kx, ky); ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.strokeStyle = skin.leg || '#7a3e26';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    if (isOperating) {
      ctx.fillStyle = 'rgba(126, 232, 214, 0.55)';
      ctx.beginPath();
      ctx.arc(12.2 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pinched waist & segmented teardrop abdomen (gentle sway while walking)
    ctx.save();
    ctx.translate(-3.4, 0);
    ctx.rotate(abdSway);
    ctx.fillStyle = skin.abd || '#733822';
    ctx.strokeStyle = chOutline;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(-5.4, 0, 5.8, 4.4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = `rgba(${skin.stripe || '217, 148, 88'}, 0.72)`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-3.8, -3.9); ctx.quadraticCurveTo(-2.6, 0, -3.8, 3.9);
    ctx.moveTo(-6.8, -3.7); ctx.quadraticCurveTo(-5.6, 0, -6.8, 3.7);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 214, 172, 0.25)';
    ctx.beginPath();
    ctx.ellipse(-5.6, -1.7, 2.8, 1.0, -0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Waist node (petiole)
    ctx.fillStyle = skin.jaw || '#5e2d1a';
    ctx.strokeStyle = chOutline;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(-3.5, 0, 1.5, 1.9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Thorax
    ctx.save();
    ctx.rotate(thoraxTwist);
    ctx.fillStyle = skin.body || '#b36139';
    ctx.strokeStyle = chOutline;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.ellipse(-0.3, 0, 3.5, 4.3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 224, 186, 0.26)';
    ctx.beginPath();
    ctx.ellipse(-0.6, -1.5, 1.8, 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Menacing curved mandibles / jaws (subtle snap while skittering)
    ctx.save();
    ctx.translate(6.2, 0);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.rotate(side * jawSnap);
      ctx.fillStyle = skin.jaw || '#3b1d12';
      ctx.strokeStyle = chOutline;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(0, side * 3.0);
      ctx.quadraticCurveTo(5.2, side * 6.2, 7.6, side * 1.2);
      ctx.quadraticCurveTo(4.6, side * 3.1, 1.0, side * 1.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f0dec2';
      ctx.beginPath();
      ctx.moveTo(3.6, side * 3.2);
      ctx.lineTo(4.9, side * 1.8);
      ctx.lineTo(4.4, side * 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    // Head capsule + sheen + glossy compound eyes
    ctx.fillStyle = skin.head || '#c47244';
    ctx.strokeStyle = chOutline;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(4.4, 0, 4.2, 4.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 224, 186, 0.36)';
    ctx.beginPath();
    ctx.ellipse(3.1, -1.6, 1.9, 1.0, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#171216';
    ctx.beginPath();
    ctx.ellipse(6.2, -2.9, 1.5, 1.1, 0.3, 0, Math.PI * 2);
    ctx.ellipse(6.2,  2.9, 1.5, 1.1, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(242, 180, 90, 0.72)';
    ctx.beginPath();
    ctx.arc(6.5, -3.1, 0.48, 0, Math.PI * 2);
    ctx.arc(6.5,  2.7, 0.48, 0, Math.PI * 2);
    ctx.fill();
  } else if (raceId === 'flora') {
    // Vine-folk: braided curling tendrils, trailing swaying vines, leafy shoulders & bright bud eyes!
    const fOut = skin.outline || '#142b14';
    const sway = Math.sin(nowSec * (isWalkingAnim ? 7.5 : 2.2)) * (isWalkingAnim ? 2.4 : 1.0);
    // Trailing root-vines behind (-X)
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      ctx.strokeStyle = fOut;
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(-4, side * 3.5);
      ctx.quadraticCurveTo(-9.5, side * 6.5 + sway * 0.5, -12.0, side * 3.0 + sway);
      ctx.stroke();
      ctx.strokeStyle = skin.vine || '#2e6b2c';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.fillStyle = skin.leaf || '#7fd65c';
      ctx.strokeStyle = fOut;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(-11.5, side * 3.5 + sway, 2.8, 1.4, side * 0.5, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    // Braided vine arms reaching forward
    if (isArmPivot) {
      drawCrossDrawArm(skin.body || '#4fa346', 3.0, 1.1, 0.4, 8.9, 8.5);
    }
    for (const [side, rch] of [[-1, reachLeft], [1, reachRight]]) {
      if (side === 1 && isArmPivot) continue;
      ctx.strokeStyle = fOut;
      ctx.lineWidth = 5.2;
      ctx.beginPath();
      ctx.moveTo(-0.5, side * 8.2);
      ctx.quadraticCurveTo(3.2 + rch * 0.4, side * 10.6, 6.8 + rch, side * 8.9);
      ctx.stroke();
      ctx.strokeStyle = skin.body || '#4fa346';
      ctx.lineWidth = 3.0;
      ctx.stroke();
      ctx.fillStyle = skin.leaf || '#7fd65c';
      ctx.strokeStyle = fOut;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(6.8 + rch, side * 8.9, 2.0, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    if (isOperating) {
      ctx.fillStyle = 'rgba(126, 232, 214, 0.55)';
      ctx.beginPath();
      ctx.arc(11.8 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    // Woven leafy shoulder cluster (curled vine bundle)
    ctx.fillStyle = skin.vine || '#2e6b2c';
    ctx.strokeStyle = fOut;
    ctx.lineWidth = 1.4;
    roundedRect(-5.8, -9.6, 10.8, 19.2, 6.0);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = skin.body || '#4fa346';
    for (const [lx, ly, lr, angL] of [[-2.5, -6.5, 4.2, -0.5], [-2.5, 6.5, 4.2, 0.5], [1.5, -7.2, 3.8, -0.25], [1.5, 7.2, 3.8, 0.25], [-4.5, 0, 4.0, 0]]) {
      ctx.beginPath();
      ctx.ellipse(lx, ly, lr, lr * 0.62, angL, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    // Head bud wrapped in curling overlapping leaves
    ctx.fillStyle = skin.body || '#4fa346';
    ctx.strokeStyle = fOut;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.arc(1.2, 0, 6.0, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    // Leafy crest petals sweeping back (-X)
    ctx.fillStyle = skin.leaf || '#7fd65c';
    for (const [pa, pd] of [[-2.4, 4.8], [2.4, 4.8], [Math.PI, 5.2]]) {
      ctx.beginPath();
      ctx.ellipse(1.2 + Math.cos(pa) * pd, Math.sin(pa) * pd, 3.8, 1.9, pa, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    // Bright bioluminescent bud eyes facing +X
    ctx.fillStyle = fOut;
    ctx.beginPath();
    ctx.arc(4.2, -2.5, 1.6, 0, Math.PI * 2);
    ctx.arc(4.2, 2.5, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = skin.eye || '#f2ff9e';
    ctx.beginPath();
    ctx.arc(4.4, -2.5, 1.0, 0, Math.PI * 2);
    ctx.arc(4.4, 2.5, 1.0, 0, Math.PI * 2);
    ctx.fill();
  } else {
  // Human: top-down cream-helmet / mustard-jumpsuit astronaut
  // Subtle alternating boot toes peeking out beneath shoulders while walking
  if (isWalkingAnim) {
    ctx.fillStyle = '#262f40';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.05;
    roundedRect(-2.0 + stride * 3.4, -7.8, 5.4, 3.6, 1.6);
    ctx.fill();
    ctx.stroke();
    roundedRect(-2.0 - stride * 3.4, 4.2, 5.4, 3.6, 1.6);
    ctx.fill();
    ctx.stroke();
  }

  // Slight upper-body twist when walking (helmet stays crisp & centered!)
  const torsoTwist = isWalkingAnim ? stride * 0.08 : 0;
  ctx.save();
  ctx.rotate(torsoTwist);

  // Twin-cylinder life-support / O2 backpack peeking off the back (-X)
  ctx.fillStyle = '#3f4e66';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.3;
  roundedRect(-10.2, -6.2, 5.2, 5.4, 2.2);
  ctx.fill();
  ctx.stroke();
  roundedRect(-10.2, 0.8, 5.2, 5.4, 2.2);
  ctx.fill();
  ctx.stroke();
  // Pack bridge & tiny teal status indicator strip
  ctx.fillStyle = '#2d3748';
  ctx.fillRect(-8.8, -1.6, 3.0, 3.2);
  ctx.fillStyle = '#58c0ae';
  ctx.fillRect(-9.2, -4.4, 1.6, 2.0);
  ctx.fillRect(-9.2, 2.4, 1.6, 2.0);

  // Forearms & gloved hands (walk stride, station operating pose, or holding equipped item)
  ctx.fillStyle = skin.arm || '#e3a246';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.25;
  // Left arm & glove
  roundedRect(-0.5 + reachLeft * 0.45, -10.8, 7.2 + Math.max(0, reachLeft * 0.55), 3.8, 1.9);
  ctx.fill();
  ctx.stroke();
  // Right arm & glove (drawn right here UNDER shoulders/helmet so the elbow tucks cleanly inside the socket!)
  if (!isArmPivot) {
    roundedRect(-0.5 + reachRight * 0.45, 7.0, 7.2 + Math.max(0, reachRight * 0.55), 3.8, 1.9);
    ctx.fill();
    ctx.stroke();
  } else {
    drawCrossDrawArm(skin.arm || '#e3a246', 3.8, 1.25, 0.49, 8.9, 8.41);
  }

  // Dark-slate gloves
  ctx.fillStyle = '#2d3748';
  ctx.beginPath();
  ctx.arc(6.8 + reachLeft, -8.9, 2.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  if (!isArmPivot) {
    ctx.beginPath();
    ctx.arc(6.8 + reachRight, 8.9, 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Subtle glowing console interaction indicator between hands while operating a station
  if (isOperating) {
    ctx.fillStyle = 'rgba(126, 232, 214, 0.55)';
    ctx.beginPath();
    ctx.arc(11.8 + (typeL + typeR) * 0.3, 0, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(242, 180, 90, 0.42)';
    ctx.beginPath();
    ctx.arc(11.4, -4.4 + typeL * 0.6, 1.3, 0, Math.PI * 2);
    ctx.arc(11.4, 4.4 + typeR * 0.6, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Wide rounded overhead shoulders / spacesuit torso (iconic top-down figure silhouette)
  ctx.fillStyle = skin.body || '#f2b45a';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.4;
  roundedRect(-5.6, -9.8, 10.6, 19.6, 5.2);
  ctx.fill();
  ctx.stroke();
  // Teal shoulder stripes (subtle role/crew color accent)
  ctx.fillStyle = '#58c0ae';
  roundedRect(-3.6, -8.2, 5.8, 2.2, 1.0);
  ctx.fill();
  roundedRect(-3.6, 6.0, 5.8, 2.2, 1.0);
  ctx.fill();
  // Brass collar ring visible underneath helmet
  ctx.fillStyle = '#3a8c7e';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.arc(0.4, 0, 7.0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore(); // end torsoTwist so helmet stays crisp & steady

  // Overhead round cream helmet dome
  ctx.fillStyle = '#f7eedc';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.45;
  ctx.beginPath();
  ctx.arc(0.8, 0, 6.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Curved wrap-around dark-teal visor facing forward (+X)
  ctx.fillStyle = skin.visor || '#1b3140';
  ctx.strokeStyle = '#122029';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(1.2, 0, 5.3, -1.02, 1.02);
  ctx.quadraticCurveTo(3.2, 0, 1.2 + Math.cos(-1.02) * 5.3, Math.sin(-1.02) * 5.3);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Bright cyan glass glint arc on visor
  ctx.strokeStyle = 'rgba(158, 240, 228, 0.80)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(1.2, 0, 4.3, -0.78, -0.18);
  ctx.stroke();
  // Tiny subtle helmet crown seam + comms antenna nub
  ctx.strokeStyle = 'rgba(20, 25, 34, 0.22)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(-4.8, 0);
  ctx.lineTo(1.2, 0);
  ctx.stroke();
  ctx.fillStyle = '#f2b45a';
  ctx.strokeStyle = outline;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.arc(-3.6, -4.4, 1.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  } // end race switch (human / android / ooze)

  // Shared exact-shape animated hand helper (matches Android clamp & Chitin clawless leg pixel-for-pixel!)
  const drawAnimatedHand = (hx, hy) => {
    if (raceId === 'chitin') return; // Chitin's slim front leg ends directly at the grip (no big glove!)
    if (raceId === 'android') {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(crossPivotAng);
      ctx.fillStyle = '#d49b54';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.25;
      roundedRect(-1.3, -1.4, 2.6, 2.8, 0.8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }
    const handCol = raceId === 'ooze' ? (skin.arm || 'rgba(92, 232, 174, 0.90)')
      : raceId === 'basalt' ? '#3b363c'
      : raceId === 'flora' ? (skin.leaf || '#7fd65c')
      : '#2d3748';
    ctx.fillStyle = handCol;
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(hx, hy, raceId === 'basalt' ? 2.5 : 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  // Repair torch / coffee mug / equipped inventory item held cleanly ahead of the right glove
  if (isHandReturning) {
    // Phase 2 of holster: blaster is stowed — empty right hand swings smoothly back out to resting side!
    const retLen = armLen - 2.2 * eReturn;
    const rx = (0.4 * (1 - eReturn)) + Math.cos(crossPivotAng) * retLen;
    const ry = 8.9 + Math.sin(crossPivotAng) * retLen;
    drawAnimatedHand(rx, ry);
  }
  if (actor.crewState === 'repair' && !(equippedItem && equippedItem.id === 'wrench')) {
    ctx.fillStyle = '#fff0a6';
    ctx.strokeStyle = '#e09a38';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(11.6, 8.9, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (actor.crewState === 'sip') {
    ctx.fillStyle = '#f3e2c3';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.arc(10.8, 8.9, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#6e472b';
    ctx.beginPath();
    ctx.arc(10.8, 8.9, 1.3, 0, Math.PI * 2);
    ctx.fill();
  } else if (!isOperating && equippedItem && equippedItem.id === 'blaster') {
    // Compact brass-and-teal Pulse Blaster held forward (+X), smoothly tucked back at walls/closed doors!
    let wallTuck = 0;
    const swR = Math.max(1, shipW);
    const shR = Math.max(1, shipH);
    const cosF = Math.cos(Number(actor.facingRad) || 0);
    const sinF = Math.sin(Number(actor.facingRad) || 0);
    const sprScale = 1.22;
    let prevRx = actor.x;
    let prevRy = actor.y;
    const handSignR = actor.handed === 'left' ? -1 : 1;
    for (let ts = 1; ts <= 6; ts++) {
      const f = ts / 6;
      const lx = (17.0 * f) * sprScale;
      const ly = handSignR * (8.85 * f) * sprScale;
      const rx = actor.x + (cosF * lx - sinF * ly) / swR;
      const ry = actor.y + (sinF * lx + cosF * ly) / shR;
      if (checkBoltStepObstacle(prevRx, prevRy, rx, ry).hit) {
        wallTuck = Math.max(0, 17.0 * (1 - ((ts - 1) / 6)));
        break;
      }
      prevRx = rx;
      prevRy = ry;
    }
    const bxOff = -kickBack - Math.min(8.2, wallTuck);
    if (isBlasterDraw || isBlasterAiming) {
      // Forearm was already rendered UNDER the shoulder cap for exact Z-order & thickness!
      // Chitin renders its slim front leg here since it has no shoulder pad layer.
      if (raceId === 'chitin') {
        drawCrossDrawArm(skin.leg || '#7a3e26', 1.4, 0.7, 2.0, 4.4, 8.2);
      }

      // Hand/glove drawn UNDER the blaster (matches static holding shape & exact (9.0, 8.9) offset!)
      drawAnimatedHand(drawGripX, drawGripY);

      // Blaster drawn ON TOP of hand, rotated straight along the firing trajectory!
      ctx.save();
      ctx.translate(drawGripX, drawGripY);
      ctx.rotate(drawRot);
      if (isBlasterDraw) ctx.globalAlpha = Math.max(0.45, Math.min(1, 0.4 + eDraw * 0.75));
      const bShift = isBlasterDraw ? -0.6 : (-0.6 + bxOff);
      ctx.fillStyle = '#d49b54';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.0;
      roundedRect(bShift, -1.8, 7.8, 3.5, 1.1);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#58c0ae';
      ctx.fillRect(5.6 + bShift, -1.2, 2.5, 2.3);
      ctx.fillStyle = '#9ef0e4';
      ctx.beginPath();
      ctx.arc(8.4 + bShift, -0.05, 1.1, 0, Math.PI * 2);
      ctx.fill();
      if (!isBlasterDraw && flash > 0.04) {
        ctx.fillStyle = `rgba(158, 240, 228, ${(0.85 * flash).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(9.4 + bShift, -0.05, 2.8 + flash * 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 252, 232, ${flash.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(9.2 + bShift, -0.05, 1.5 + flash * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else {
      ctx.fillStyle = '#d49b54';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.0;
      roundedRect(8.4 + bxOff, 7.1, 7.8, 3.5, 1.1);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#58c0ae';
      ctx.fillRect(14.0 + bxOff, 7.7, 2.5, 2.3);
      ctx.fillStyle = '#9ef0e4';
      ctx.beginPath();
      ctx.arc(16.8 + bxOff, 8.85, 1.1, 0, Math.PI * 2);
      ctx.fill();
      if (flash > 0.04) {
        ctx.fillStyle = `rgba(158, 240, 228, ${(0.85 * flash).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(17.8 + bxOff, 8.85, 2.8 + flash * 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 252, 232, ${flash.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(17.6 + bxOff, 8.85, 1.5 + flash * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (!isOperating && equippedItem && equippedItem.id === 'injector') {
    // Emerald & cream Med Injector / Stimpack (supports cross-draw, holster & lefty mirror!)
    if (isBlasterDraw) {
      if (raceId === 'chitin') drawCrossDrawArm(skin.leg || '#7a3e26', 1.4, 0.7, 2.0, 4.4, 8.2);
      drawAnimatedHand(drawGripX, drawGripY);
      ctx.save();
      ctx.translate(drawGripX, drawGripY);
      ctx.rotate(drawRot);
      ctx.globalAlpha = Math.max(0.45, Math.min(1, 0.4 + eDraw * 0.75));
      ctx.fillStyle = '#e8edf5';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.0;
      roundedRect(-0.2, -1.7, 7.2, 3.3, 1.0);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#4be3a6';
      ctx.fillRect(1.8, -1.0, 3.6, 1.9);
      ctx.fillStyle = '#d49b54';
      ctx.fillRect(-1.6, -1.3, 1.8, 2.5);
      ctx.restore();
    } else {
      ctx.fillStyle = '#e8edf5';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.0;
      roundedRect(8.8, 7.2, 7.2, 3.3, 1.0);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#4be3a6';
      ctx.fillRect(10.8, 7.9, 3.6, 1.9);
      ctx.fillStyle = '#d49b54';
      ctx.fillRect(7.4, 7.6, 1.8, 2.5);
    }
  } else if (!isOperating && equippedItem && equippedItem.id === 'wrench') {
    // Brass Deck Wrench (supports cross-draw, holster & lefty mirror!)
    const swingAng = actor.wrenchActive ? Math.sin(Number(actor.wrenchSwing) || 0) * 0.55 : 0;
    if (isBlasterDraw) {
      if (raceId === 'chitin') drawCrossDrawArm(skin.leg || '#7a3e26', 1.4, 0.7, 2.0, 4.4, 8.2);
      drawAnimatedHand(drawGripX, drawGripY);
    }
    ctx.save();
    if (isBlasterDraw) {
      ctx.translate(drawGripX, drawGripY);
      ctx.rotate(drawRot);
      ctx.translate(-0.6, 0);
      ctx.globalAlpha = Math.max(0.45, Math.min(1, 0.4 + eDraw * 0.75));
    } else {
      ctx.translate(8.4, 8.9);
    }
    ctx.rotate(swingAng);
    ctx.strokeStyle = outline;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(0.4, 0);
    ctx.lineTo(6.8, 0);
    ctx.stroke();
    ctx.strokeStyle = '#d49b54';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = '#b8c2d4';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(7.2, 0, 2.0, 0.55, Math.PI * 2 - 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    if (actor.wrenchActive) {
      ctx.fillStyle = 'rgba(255, 240, 166, 0.75)';
      ctx.beginPath();
      ctx.arc(8.6, 0, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();

  // Hurt hit-flash ring & compact HP bar when injured (zero clutter at full HP)
  if ((Number(actor.hurtFlash) || 0) > 0.04) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = `rgba(255, 110, 90, ${Math.min(1, actor.hurtFlash).toFixed(3)})`;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, 14.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  const aMaxHp = Math.max(1, Number(actor.maxHp) || 100);
  const aHp = Number.isFinite(actor.hp) ? Math.max(0, actor.hp) : aMaxHp;
  if (aHp < aMaxHp - 0.1) {
    ctx.save();
    ctx.translate(cx, cy);
    if (actor.textCounterRot) ctx.rotate(actor.textCounterRot);
    const bw = 24;
    const bh = 3.5;
    const frac = Math.max(0, Math.min(1, aHp / aMaxHp));
    ctx.fillStyle = 'rgba(12, 16, 24, 0.85)';
    ctx.fillRect(-bw * 0.5, 15, bw, bh);
    const palHp = getStatusPalette();
    ctx.fillStyle = frac > 0.55 ? palHp.hpGood : frac > 28 / 100 ? palHp.warn : palHp.bad;
    ctx.fillRect(-bw * 0.5, 15, bw * frac, bh);
    ctx.restore();
  }

  // Floating upright callsign tag above remote co-op crewmates
  if (actor.label) {
    ctx.save();
    ctx.translate(cx, cy);
    if (actor.textCounterRot) ctx.rotate(actor.textCounterRot);
    ctx.font = '700 8.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = String(actor.label).slice(0, 16);
    const padX = 4;
    const tw = ctx.measureText(text).width;
    const bw = tw + padX * 2;
    const bh = 12;
    const by = -22;
    ctx.fillStyle = 'rgba(12, 16, 24, 0.80)';
    ctx.strokeStyle = actor.stationed ? 'rgba(126, 232, 214, 0.75)' : 'rgba(242, 180, 90, 0.58)';
    ctx.lineWidth = 1;
    roundedRect(-bw * 0.5, by - bh * 0.5, bw, bh, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f5efe6';
    ctx.fillText(text, 0, by + 0.4);
    ctx.restore();
  }
}


// Saved for future hive-ship / drone / queen encounters
function drawWingedChitinSprite(targetCtx, cx, cy, facingRad = 0, scale = 1.22, animTime = 0, walkStride = 0) {
  const chOutline = '#1e100a';
  const legSwing = walkStride * 2.8;
  const jawSnap = walkStride ? Math.abs(walkStride) * 0.14 : (Math.sin(animTime * 2.2) * 0.04 + 0.04);
  targetCtx.save();
  targetCtx.translate(cx, cy);
  targetCtx.scale(scale, scale);
  targetCtx.rotate(facingRad);
  targetCtx.lineCap = 'round';
  targetCtx.lineJoin = 'round';

  // Rear & mid legs
  targetCtx.strokeStyle = chOutline;
  targetCtx.lineWidth = 2.6;
  targetCtx.beginPath();
  targetCtx.moveTo(-4.5, -5.0); targetCtx.lineTo(-7.8 - legSwing * 0.7, -9.8);
  targetCtx.moveTo(-4.5,  5.0); targetCtx.lineTo(-7.8 + legSwing * 0.7,  9.8);
  targetCtx.moveTo(-0.5, -5.8); targetCtx.lineTo(0.8 + legSwing * 0.9, -11.4);
  targetCtx.moveTo(-0.5,  5.8); targetCtx.lineTo(0.8 - legSwing * 0.9,  11.4);
  targetCtx.stroke();
  targetCtx.strokeStyle = '#6e3722';
  targetCtx.lineWidth = 1.3;
  targetCtx.stroke();

  // Segmented abdomen
  targetCtx.fillStyle = '#733822';
  targetCtx.strokeStyle = chOutline;
  targetCtx.lineWidth = 1.35;
  targetCtx.beginPath();
  targetCtx.ellipse(-7.8, 0, 5.2, 4.1, 0, 0, Math.PI * 2);
  targetCtx.fill();
  targetCtx.stroke();
  targetCtx.strokeStyle = 'rgba(218, 148, 88, 0.55)';
  targetCtx.lineWidth = 1.1;
  targetCtx.beginPath();
  targetCtx.arc(-6.6, 0, 3.6, 2.2, Math.PI * 2 - 2.2);
  targetCtx.moveTo(-9.2, -3.4); targetCtx.quadraticCurveTo(-8.2, 0, -9.2, 3.4);
  targetCtx.stroke();

  // Swept translucent bronze-teal wings with eye-spots
  targetCtx.fillStyle = 'rgba(196, 178, 146, 0.50)';
  targetCtx.strokeStyle = chOutline;
  targetCtx.lineWidth = 1.1;
  for (const s of [-1, 1]) {
    targetCtx.beginPath();
    targetCtx.moveTo(-2.4, s * 3.2);
    targetCtx.bezierCurveTo(-7.5, s * 13.2, -13.8, s * 11.2, -12.4, s * 2.6);
    targetCtx.quadraticCurveTo(-8.0, s * 1.0, -2.4, s * 2.2);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.stroke();
  }
  targetCtx.fillStyle = 'rgba(88, 192, 174, 0.65)';
  targetCtx.beginPath();
  targetCtx.arc(-9.0, -6.2, 1.4, 0, Math.PI * 2);
  targetCtx.arc(-9.0,  6.2, 1.4, 0, Math.PI * 2);
  targetCtx.fill();

  // Thorax & raptorial front arms
  targetCtx.fillStyle = '#9c5232';
  targetCtx.strokeStyle = chOutline;
  targetCtx.lineWidth = 1.2;
  roundedRect(-0.2, -9.8, 7.2, 3.4, 1.6); targetCtx.fill(); targetCtx.stroke();
  roundedRect(-0.2,  6.4, 7.2, 3.4, 1.6); targetCtx.fill(); targetCtx.stroke();
  targetCtx.fillStyle = '#b36139';
  targetCtx.lineWidth = 1.35;
  targetCtx.beginPath();
  targetCtx.ellipse(-1.2, 0, 4.8, 6.4, 0, 0, Math.PI * 2);
  targetCtx.fill();
  targetCtx.stroke();

  // Curved mandibles
  targetCtx.save();
  targetCtx.translate(4.8, 0);
  for (const s of [-1, 1]) {
    targetCtx.save();
    targetCtx.rotate(s * jawSnap);
    targetCtx.fillStyle = '#3b1d12';
    targetCtx.strokeStyle = chOutline;
    targetCtx.lineWidth = 1.1;
    targetCtx.beginPath();
    targetCtx.moveTo(0, s * 3.2);
    targetCtx.quadraticCurveTo(4.8, s * 5.8, 6.8, s * 1.5);
    targetCtx.quadraticCurveTo(4.2, s * 3.0, 1.0, s * 1.6);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.stroke();
    targetCtx.fillStyle = '#e8d5ba';
    targetCtx.beginPath();
    targetCtx.moveTo(3.4, s * 3.2); targetCtx.lineTo(4.6, s * 2.0); targetCtx.lineTo(4.1, s * 3.5); targetCtx.closePath();
    targetCtx.fill();
    targetCtx.restore();
  }
  targetCtx.restore();

  // Head & eyes
  targetCtx.fillStyle = '#c47244';
  targetCtx.strokeStyle = chOutline;
  targetCtx.lineWidth = 1.4;
  targetCtx.beginPath();
  targetCtx.ellipse(3.0, 0, 4.4, 4.8, 0, 0, Math.PI * 2);
  targetCtx.fill();
  targetCtx.stroke();
  targetCtx.fillStyle = '#171216';
  targetCtx.beginPath();
  targetCtx.ellipse(4.8, -3.1, 1.7, 1.2, 0.35, 0, Math.PI * 2);
  targetCtx.ellipse(4.8,  3.1, 1.7, 1.2, -0.35, 0, Math.PI * 2);
  targetCtx.fill();
  targetCtx.restore();
}


export {
  drawShipDoors,
  drawShieldWheel,
  syncMobileContextHeight,
  resizeCanvas,
  roundedRect,
  drawWorldStation,
  drawWorldStations,
  getPlanetParallaxMetrics,
  drawVoyageLandmarks,
  traceShipHullPath,
  drawExteriorHull,
  drawTacticalMap,
  render,
  drawWaypointCompass,
  drawUprightText,
  drawRoom,
  drawCrewmate,
  drawCrewmateSprite,
  drawRemoteCrewmates,
  drawWingedChitinSprite
};
