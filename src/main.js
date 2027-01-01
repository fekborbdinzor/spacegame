// Entry point: event listeners, pointer/keyboard controls, animation loop, and boot.
import { CONFIG, ROOM_STAND_NORM, RACES, TURRET_PIVOT_FRAC_X, TURRET_BARREL_START_H, TURRET_BARREL_LEN_H, TURRET_ASPECT_FALLBACK, ZOOM_MIN, ZOOM_MAX } from './config.js';
import { AudioEngine } from './audio.js';
import { canvas, ui } from './dom.js';
import { state, setState, setAsteroids, asteroids, particles, asteroidField, roomRects, shipDoors, setWasManualWalking, lastAimClientX, lastAimClientY, aimByKeyboard, setLastAimClientX, setLastAimClientY, setAimByKeyboard, lastShipGeom, rafId, setRafId, lastTime, setLastTime, activePointers, pinchState, setPinchState, pinchSuppressTap, setPinchSuppressTap, dragState, setDragState, keysHeld, rcsKeys, walkKeys, weaponKeys, uiAccum, setUiAccum, booted, setBooted, gameSettings, setColorblindMode, setAutoStopAtZeroThrottle, setShipName, setRaceSkinIdx, setHanded } from './state.js';
import { findRoomContainingNorm, getNearbyInteractable, isNearOakhavenKiosk, registerHarmlessShotWarning, isBlasterActiveOnDeck, isWrenchActiveOnDeck, isInsideShipDeckNorm, toggleDock, toggleAirlockAtmo, toggleCargoCrate, toggleKiosk, applySystemBlasterDamage, syncCrewRaceHp, applyCrewDamage, activeFaultCount, clearAlertState, bfsRoomPath, worldCoordsToClient, makeInitialState, toggleOvercharge, isCrewInNav, setStationed, normalizeAngleRad, setWaypointFromMapClick, clearWaypoint, setHelmSteer, setThrottle, setShieldBiasPreset, isHelmStationed, isWeaponsStationed, isExteriorView, setMapMode, toggleMapMode, stepZoomOut, stepZoomIn, clampPan, setZoom, resetZoom, screenToWorld, clearHeldKeys } from './ship.js';
import { getTurretGeomWorld, computeTurretAimTarget, getShipWorldVelocity, computeFreelancerLeadPip, aimTurretAtClientPoint, getEffectiveWeaponPower, fireSingleWeaponPulse, sensorsCanLead, lockAsteroidAtClientPoint } from './weapons.js';
import { initStars, update, fireBlasterBolt, performCrewMelee, applyAsteroidSync, spawnRoomBurst, spawnAsteroidFragments, spawnScrapDrop } from './physics.js';
import { resizeCanvas, render } from './render.js';
import { toggleLogExpanded, addLog, startNewGame, continueNextSector, togglePause, showGameOverModal, syncSettingsUI, syncCoopUI, adjustPower, setPowerExact, sendCrewTo, startRepair, repairMostUrgent, updateShieldLiveUI, syncUI } from './ui.js';
import { toggleInventoryOpen, selectHotbarSlot, quickSwapHolster, addItemToInventory, removeItemFromInventory, countItemInInventory, isInjectorActiveOnDeck, useEquippedInjector } from './inventory.js';
import { netState, isGuest, setConnMode, setCustomServerUrl, registerNetCallbacks, hostRoom, joinRoom, leaveRoom, saveCallsign, rollCallsignForRace, notifyProfileChanged, sendShipCmd, sendCrewChat, sendDeckPing, tickMultiplayer } from './net.js';

/* ---------- EVENT LISTENERS ---------- */
document.querySelectorAll('.bias-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    setShieldBiasPreset(btn.dataset.bias);
  });
});

const shieldWheelWrap = document.getElementById('shieldWheelWrap');
if (shieldWheelWrap) {
  let wheelDragging = false;
  let wheelStartedCenter = false;
  const applyWheelPointer = (e, isDown) => {
    const rect = shieldWheelWrap.getBoundingClientRect();
    const wheelR = Math.min(rect.width, rect.height) * 0.5;
    const dx = e.clientX - (rect.left + rect.width * 0.5);
    const dy = e.clientY - (rect.top + rect.height * 0.5);
    const dist = Math.hypot(dx, dy);
    if (isDown && dist <= wheelR * 0.34) {
      wheelStartedCenter = true;
      setShieldBiasPreset('neutral');
      return;
    }
    if (wheelStartedCenter) return;
    state.shieldBiasTargetActive = true;
    state.shieldBiasTargetAngle = Math.atan2(dy, dx);
    if ((state.shieldBiasStrengthCur || 0) < 0.02) {
      state.shieldBiasAngle = state.shieldBiasTargetAngle;
    }
    sendShipCmd('set_shield_bias', { active: true, angle: state.shieldBiasTargetAngle });
    updateShieldLiveUI();
  };
  shieldWheelWrap.addEventListener('pointerdown', (e) => {
    wheelDragging = true;
    wheelStartedCenter = false;
    try { shieldWheelWrap.setPointerCapture(e.pointerId); } catch (_) {}
    applyWheelPointer(e, true);
  });
  shieldWheelWrap.addEventListener('pointermove', (e) => {
    if (!wheelDragging) return;
    applyWheelPointer(e, false);
  });
  const endWheelDrag = (e) => {
    if (!wheelDragging) return;
    wheelDragging = false;
    wheelStartedCenter = false;
    try { shieldWheelWrap.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  shieldWheelWrap.addEventListener('pointerup', endWheelDrag);
  shieldWheelWrap.addEventListener('pointercancel', endWheelDrag);
}

const throttleLeverWrap = document.getElementById('throttleLeverWrap');
if (throttleLeverWrap) {
  let thrDragging = false;
  const applyThrottlePointer = (e) => {
    const rect = throttleLeverWrap.getBoundingClientRect();
    const topPx = rect.top + rect.height * (18 / 124);
    const botPx = rect.top + rect.height * (106 / 124);
    const frac = Math.max(0, Math.min(1, (e.clientY - topPx) / Math.max(1, botPx - topPx)));
    // UP (frac=0) => +100%, DOWN (frac=1) => -100%
    const rawPct = Math.round(100 - frac * 200);
    setThrottle(rawPct);
  };
  throttleLeverWrap.addEventListener('pointerdown', (e) => {
    thrDragging = true;
    if (e.cancelable) e.preventDefault();
    try { throttleLeverWrap.setPointerCapture(e.pointerId); } catch (_) {}
    applyThrottlePointer(e);
  });
  throttleLeverWrap.addEventListener('pointermove', (e) => {
    if (!thrDragging) return;
    applyThrottlePointer(e);
  });
  const endThrDrag = (e) => {
    if (!thrDragging) return;
    thrDragging = false;
    try { throttleLeverWrap.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  throttleLeverWrap.addEventListener('pointerup', endThrDrag);
  throttleLeverWrap.addEventListener('pointercancel', endThrDrag);
  throttleLeverWrap.addEventListener('dblclick', () => setThrottle(0, true));
}

const helmWheelArcWrap = document.getElementById('helmWheelArcWrap');
if (helmWheelArcWrap) {
  let helmDragging = false;
  const applyHelmPointer = (e) => {
    const rect = helmWheelArcWrap.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * (128 / 108);
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    let degFromTop = Math.atan2(dx, -dy) * (180 / Math.PI);
    degFromTop = Math.max(-54, Math.min(54, degFromTop));
    const rawSteer = Math.round((degFromTop / 54) * 100);
    setHelmSteer(rawSteer);
  };
  helmWheelArcWrap.addEventListener('pointerdown', (e) => {
    helmDragging = true;
    if (state) { state.helmPointerHeld = true; state.turnLockDir = 0; }
    if (e.cancelable) e.preventDefault();
    try { helmWheelArcWrap.setPointerCapture(e.pointerId); } catch (_) {}
    applyHelmPointer(e);
  });
  helmWheelArcWrap.addEventListener('pointermove', (e) => {
    if (!helmDragging) return;
    applyHelmPointer(e);
  });
  const endHelmDrag = (e) => {
    if (!helmDragging) return;
    helmDragging = false;
    if (state) state.helmPointerHeld = false;
    try { helmWheelArcWrap.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  helmWheelArcWrap.addEventListener('pointerup', endHelmDrag);
  helmWheelArcWrap.addEventListener('pointercancel', endHelmDrag);
  helmWheelArcWrap.addEventListener('dblclick', () => { if (state) state.turnLockDir = 0; setHelmSteer(0, true); });
}
const navDockBtn = document.getElementById('navDockBtn');
if (navDockBtn) {
  navDockBtn.addEventListener('click', () => {
    toggleDock();
  });
}
const helmCenterBtn = document.getElementById('helmCenterBtn');
if (helmCenterBtn) {
  helmCenterBtn.addEventListener('click', () => {
    setHelmSteer(0, true);
  });
}
document.querySelectorAll('.throttle-preset').forEach(btn => {
  btn.addEventListener('click', () => {
    setThrottle(btn.dataset.throttle);
    AudioEngine.playTone(420, 0.045, 'triangle', 0.06);
  });
});

ui.modalPrimaryBtn.addEventListener('click', () => {
  AudioEngine.unlock();
  if (state.mode === 'paused') {
    togglePause();
  } else if (state.mode === 'victory') {
    continueNextSector();
  } else if (state.mode === 'title') {
    if (isGuest()) return;
    const typedCode = coopCodeInput ? String(coopCodeInput.value || '').trim().toUpperCase() : '';
    if (netState.role === 'solo' && typedCode.length >= 4) {
      joinRoom(typedCode, coopNameInput ? coopNameInput.value : netState.callsign, gameSettings.race);
      return;
    }
    startNewGame();
  } else {
    startNewGame();
  }
});

const unlockAudioOnFirstGesture = (e) => {
  if (e.target && e.target.closest && e.target.closest('#audioBtn')) return;
  if (e.type === 'keydown' && e.key && e.key.toLowerCase() === 'm') return;
  AudioEngine.unlock();
  window.removeEventListener('pointerdown', unlockAudioOnFirstGesture, true);
  window.removeEventListener('keydown', unlockAudioOnFirstGesture, true);
};
window.addEventListener('pointerdown', unlockAudioOnFirstGesture, true);
window.addEventListener('keydown', unlockAudioOnFirstGesture, true);

ui.audioBtn.addEventListener('click', () => {
  const on = AudioEngine.toggle();
  ui.audioBtn.textContent = on ? '🔊 Sound On' : '🔇 Sound Off';
  ui.audioBtn.classList.toggle('active', on);
  syncSettingsUI();
});

const friendlyFireToggle = document.getElementById('friendlyFireToggle');
if (friendlyFireToggle) {
  friendlyFireToggle.addEventListener('click', () => {
    if ((state && state.mode !== 'title') || isGuest()) return;
    gameSettings.friendlyFire = !gameSettings.friendlyFire;
    AudioEngine.playClick();
    syncSettingsUI();
  });
}
const modalAudioToggle = document.getElementById('modalAudioToggle');
if (modalAudioToggle) {
  modalAudioToggle.addEventListener('click', () => {
    ui.audioBtn.click();
  });
}
const colorblindToggle = document.getElementById('colorblindToggle');
if (colorblindToggle) {
  colorblindToggle.addEventListener('click', () => {
    setColorblindMode(!gameSettings.colorblind);
    AudioEngine.playClick();
    syncSettingsUI();
    if (state) syncUI();
  });
}
const autoStopToggle = document.getElementById('autoStopToggle');
if (autoStopToggle) {
  autoStopToggle.addEventListener('click', () => {
    setAutoStopAtZeroThrottle(!(gameSettings.autoStopAtZeroThrottle !== false));
    AudioEngine.playClick();
    syncSettingsUI();
  });
}
document.querySelectorAll('.race-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const rId = btn.dataset.race;
    if (!RACES[rId]) return;
    gameSettings.race = rId;
    if (state && state.crew) syncCrewRaceHp(rId);
    // Roll a matching random name ONLY if the player hasn't typed their own custom name!
    if (!netState.hasCustomCallsign) {
      const nextName = rollCallsignForRace(rId, false);
      const nameEl = document.getElementById('coopNameInput');
      if (nameEl) nameEl.value = nextName;
    }
    AudioEngine.playClick();
    notifyProfileChanged();
    syncSettingsUI();
  });
});
const skinSwatchesEl = document.getElementById('skinSwatches');
if (skinSwatchesEl) {
  skinSwatchesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.skin-swatch');
    if (!btn) return;
    const idx = Number(btn.dataset.skinIdx);
    if (!Number.isFinite(idx)) return;
    setRaceSkinIdx(gameSettings.race, idx);
    AudioEngine.playClick();
    notifyProfileChanged();
    syncSettingsUI();
  });
}
document.querySelectorAll('#handedTabs [data-handed]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setHanded(btn.dataset.handed);
    AudioEngine.playClick();
    notifyProfileChanged();
    syncSettingsUI();
  });
});

/* ---------- CO-OP LOBBY CONTROLS ---------- */
registerNetCallbacks({
  onLobbyChange: () => syncSettingsUI(),
  onSettingsSync: () => syncSettingsUI(),
  onLog: (msg, kind) => addLog(msg, kind),
  onRemoteStart: (seed) => {
    if (state && state.mode !== 'playing') startNewGame(seed);
  },
  onRemoteReset: (seed) => {
    startNewGame(seed);
  },
  onRemoteGameOver: () => {
    showGameOverModal();
    syncUI();
  },
  onHostLog: (msg, kind) => {
    addLog(msg, kind, true);
  },
  onCrewDamage: (amount, kind, senderName) => {
    applyCrewDamage(amount, kind, senderName);
  },
  onAsteroidSync: (data) => {
    applyAsteroidSync(data);
  },
  onRemoteBolt: (b) => {
    if (!state || !b) return;
    if (!Array.isArray(state.blasterBolts)) state.blasterBolts = [];
    state.blasterBolts.push({
      nx: Number(b.nx) || 0,
      ny: Number(b.ny) || 0,
      vx: Number(b.vx) || 0,
      vy: Number(b.vy) || 0,
      ang: Number(b.ang) || 0,
      life: Math.min(1.2, Number(b.life) || 1.0),
      maxLife: 1.15,
      remote: true,
      eva: !!b.eva,
      bot: !!b.bot
    });
    AudioEngine.playBlaster();
  },
  onChat: (senderName, text) => {
    addLog(`${senderName}: ${text}`, 'chat');
    AudioEngine.playTone(620, 0.04, 'sine', 0.04, 760);
  },
  onDeckPing: (senderName, roomName) => {
    const tag = roomName ? ` (${roomName.toUpperCase()})` : '';
    addLog(`${senderName} pinged deck${tag}.`, 'ping');
    AudioEngine.playTone(880, 0.14, 'sine', 0.06, 520);
  },
  onShipCmd: (cmd, payload, senderName) => {
    if (!state || state.mode !== 'playing' || !payload) return;
    switch (cmd) {
      case 'set_throttle':
        setThrottle(payload.val, !!payload.snap, true);
        break;
      case 'set_helm_steer':
        state.turnLockDir = 0;
        setHelmSteer(payload.val, !!payload.snap, true);
        break;
      case 'set_turn_lock':
        state.turnLockDir = payload.dir ? (payload.dir > 0 ? 1 : -1) : 0;
        break;
      case 'set_brake':
        state.remoteBrakeHeld = !!payload.active;
        break;
      case 'set_rcs':
        state.remoteRcsFwd = Math.max(-1, Math.min(1, Math.round(Number(payload.fwd) || 0)));
        state.remoteRcsSide = Math.max(-1, Math.min(1, Math.round(Number(payload.side) || 0)));
        break;
      case 'set_waypoint':
        if (Number.isFinite(payload.x) && Number.isFinite(payload.y)) {
          state.waypoint = { x: payload.x, y: payload.y, label: String(payload.label || 'WP').slice(0, 28), arrived: false };
          syncUI();
        }
        break;
      case 'clear_waypoint':
        state.waypoint = null;
        syncUI();
        break;
      case 'set_shield_bias':
        if (payload.preset) setShieldBiasPreset(payload.preset);
        else {
          state.shieldBiasTargetActive = !!payload.active;
          if (Number.isFinite(payload.angle)) {
            state.shieldBiasTargetAngle = payload.angle;
            if ((state.shieldBiasStrengthCur || 0) < 0.02) state.shieldBiasAngle = payload.angle;
          }
          updateShieldLiveUI();
        }
        break;
      case 'toggle_overcharge':
        toggleOvercharge(typeof payload.next === 'boolean' ? payload.next : undefined, true);
        break;
      case 'toggle_dock':
        toggleDock(true);
        break;
      case 'toggle_airlock':
        toggleAirlockAtmo(true);
        break;
      case 'adjust_power':
        adjustPower(payload.key, Number(payload.delta) || 0, true);
        break;
      case 'set_power_exact':
        setPowerExact(payload.key, Number(payload.level) || 0, true);
        break;
      case 'turret_aim':
        if (Number.isFinite(payload.angle)) state.turretAngleRad = normalizeAngleRad(payload.angle);
        break;
      case 'turret_fire':
        if (Number.isFinite(payload.angle)) state.turretAngleRad = normalizeAngleRad(payload.angle);
        fireSingleWeaponPulse(true);
        break;
      case 'blaster_hit': {
        if (payload.kind === 'door') {
          const d = shipDoors.find((ld) => ld.id === payload.id);
          // Station-faction doors ignore ship Friendly Fire protection!
          if (d && (d.faction === 'station' || gameSettings.friendlyFire)) {
            const dmg = Math.max(0, Math.min(50, Number(payload.dmg) || 25));
            d.hp = Math.max(0, d.hp - dmg);
            if (d.faction === 'station' && !state.oakhavenHostile) {
              state.oakhavenHostile = true;
              addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
              AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
            }
            if (d.hp <= 0 && !d.broken) {
              d.broken = true;
              d.open = 1;
              AudioEngine.playAsteroidCrack();
              addLog(`${senderName} blasted a ${d.faction === 'station' ? 'station' : 'bulkhead'} door — jammed open!`, 'warn');
            }
          }
        } else if (payload.kind === 'station_shield') {
          const oakShMax = Math.max(1, Number(state.oakhavenShieldMax) || Number(CONFIG.oakhavenShieldMax) || 28);
          if (!state.oakhavenHostile) {
            state.oakhavenHostile = true;
            addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
            AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
          }
          const dmg = Math.max(0, Math.min(5, Number.isFinite(Number(payload.dmg)) ? Number(payload.dmg) : 0.5));
          if (dmg > 0 && (Number(state.oakhavenShieldDownTimer) || 0) <= 0) {
            state.oakhavenShieldHp = Math.max(0, (Number(state.oakhavenShieldHp) ?? oakShMax) - dmg);
            state.oakhavenShieldFlash = 0.85;
            if (Number.isFinite(Number(payload.ang))) state.oakhavenShieldHitAngle = Number(payload.ang);
            if (state.oakhavenShieldHp <= 0) {
              state.oakhavenShieldDownTimer = Number(CONFIG.oakhavenShieldDownSec) || 8.0;
              addLog(`${CONFIG.originStation} shields DOWN! (${state.oakhavenShieldDownTimer.toFixed(0)}s reboot)`, 'warn');
            }
          }
        } else if (payload.kind === 'asteroid') {
          const wx = Number(payload.wx);
          const wy = Number(payload.wy);
          const dmg = Math.max(0.1, Math.min(2, Number(payload.dmg) || 0.5));
          if (Number.isFinite(wx) && Number.isFinite(wy)) {
            const swRef = Math.max(1, lastShipGeom.shipW || 780);
            for (let j = asteroidField.length - 1; j >= 0; j--) {
              const rock = asteroidField[j];
              const hitR = Math.max(0.028, (rock.r || 12) / swRef) + 0.05;
              if (Math.hypot(wx - rock.wx, wy - rock.wy) <= hitR) {
                const sz = rock.size || 2;
                if (rock.hp === undefined) rock.hp = sz === 1 ? 1 : sz === 2 ? 2 : sz === 3 ? 3 : 5;
                rock.hp -= dmg;
                AudioEngine.playAsteroidCrack();
                if (rock.hp <= 0) {
                  const pLen = Math.hypot(Number(payload.vx) || 1, Number(payload.vy) || 0) || 1;
                  const fnx = (Number(payload.vx) || 1) / pLen;
                  const fny = (Number(payload.vy) || 0) / pLen;
                  asteroidField.splice(j, 1);
                  if (sz === 2) spawnAsteroidFragments(rock, [1, 1], fnx, fny);
                  else if (sz === 3) spawnAsteroidFragments(rock, [2, 1], fnx, fny);
                  else if (sz >= 4) spawnAsteroidFragments(rock, [2, 2], fnx, fny);
                  spawnScrapDrop(rock.wx, rock.wy, sz);
                }
                break;
              }
            }
          }
        } else if (payload.kind === 'turret_ctrl') {
          if ((Number(state.turretCtrlHp) || 0) > 0 && (Number(state.oakhavenTurretHp) || 0) > 0) {
            if (!state.oakhavenHostile) {
              state.oakhavenHostile = true;
              addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
              AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
            }
            state.turretCtrlHp = Math.max(0, (Number(state.turretCtrlHp) ?? 12) - Math.max(0, Math.min(8, Number(payload.dmg) || 2)));
            if (state.turretCtrlHp <= 0) {
              state.oakhavenTurretHp = 0;
              AudioEngine.playAsteroidCrack();
              addLog(`${senderName} destroyed Turret Control — dome turret DISABLED!`, 'ok');
              syncUI();
            }
          }
        } else if (payload.kind === 'bot') {
          const bot = Array.isArray(state.stationBots) ? state.stationBots.find((bt) => bt.id === payload.id) : null;
          if (bot && !bot.dead) {
            if (!state.oakhavenHostile) {
              state.oakhavenHostile = true;
              addLog(`${CONFIG.originStation} has turned HOSTILE — station bulkheads locked!`, 'warn');
              AudioEngine.playTone(150, 0.24, 'sawtooth', 0.08, 95);
            }
            bot.hp = Math.max(0, bot.hp - Math.max(0, Math.min(40, Number(payload.dmg) || 16)));
            bot.hurtFlash = 1.0;
            if (bot.hp <= 0) {
              bot.dead = true;
              state.scrap = (Number(state.scrap) || 0) + 2;
              AudioEngine.playAsteroidCrack();
              addLog(`${senderName} destroyed a Station Security Bot (+2 Scrap)!`, 'ok');
              syncUI();
            }
          }
        } else if (payload.kind === 'sys' && gameSettings.friendlyFire) {
          const dmg = Math.max(0, Math.min(20, Number(payload.dmg) || 4));
          const res = applySystemBlasterDamage(payload.id, dmg);
          if (res.destroyed) spawnRoomBurst(payload.id, 16, '#ff8b73');
        } else if (payload.kind === 'warn_shot') {
          const wx = Number(payload.x);
          const wy = Number(payload.y);
          if (Number.isFinite(wx) && Number.isFinite(wy)) {
            registerHarmlessShotWarning(wx, wy, senderName);
          }
        }
        break;
      }
      case 'cargo_transfer': {
        if (!state.cargoCrate) state.cargoCrate = { injector: 0, parts: 0 };
        const id = payload.itemId === 'parts' ? 'parts' : 'injector';
        if (payload.dir === 'take' && (state.cargoCrate[id] || 0) > 0) {
          state.cargoCrate[id] -= 1;
          syncUI();
        } else if (payload.dir === 'store') {
          state.cargoCrate[id] = (state.cargoCrate[id] || 0) + 1;
          syncUI();
        }
        break;
      }
      case 'kiosk_buy': {
        if (state.oakhavenHostile) break;
        const item = payload.item;
        const curScrap = Math.max(0, Number(state.scrap) || 0);
        if (item === 'hull' && curScrap >= 4) {
          state.scrap = curScrap - 4;
          state.hull = Math.min(100, (Number(state.hull) || 0) + 25);
          addLog(`${senderName} bought Hull Repair (+25%) at Oakhaven Kiosk.`, 'ok');
          syncUI();
        } else if (item === 'parts' && curScrap >= 3) {
          state.scrap = curScrap - 3;
          state.components = (Number(state.components) || 0) + 2;
          addLog(`${senderName} bought Repair Parts (×2) at Oakhaven Kiosk.`, 'ok');
          syncUI();
        } else if (item === 'med' && curScrap >= 2) {
          state.scrap = curScrap - 2;
          addLog(`${senderName} bought a Med Injector at Oakhaven Kiosk.`, 'ok');
          syncUI();
        }
        break;
      }
      case 'wrench_repair': {
        const dt = Math.max(0.001, Math.min(0.1, Number(payload.dt) || 0.016));
        if (payload.kind === 'door') {
          const d = shipDoors.find((ld) => ld.id === payload.id);
          if (d) {
            d.hp = Math.min(d.maxHp, d.hp + (Number(CONFIG.wrenchRepairDoorHpPerSec) || 34) * dt);
            if (d.broken && d.hp >= d.maxHp * 0.5) {
              d.broken = false;
              AudioEngine.playChime([440, 587.3], 0.10, 0.06);
              addLog(`${senderName} repaired a bulkhead door.`, 'ok');
            }
          }
        } else if (payload.kind === 'maint') {
          const sys = state.systems[payload.id];
          if (sys && sys.fault === null) {
            sys.maint = Math.min(100, sys.maint + (Number(CONFIG.wrenchRepairMaintPerSec) || 20) * dt);
          }
        } else if (payload.kind === 'fault') {
          const sys = state.systems[payload.id];
          if (sys && sys.fault !== null && state.components >= CONFIG.repairCost) {
            const repairSpeed = 0.40 + (state.systems.reactor.fault === null ? 0.16 : 0);
            sys.repair = Math.min(1, sys.repair + repairSpeed * dt);
            if (sys.repair >= 1) {
              const oldFault = sys.fault;
              state.components = Math.max(0, state.components - CONFIG.repairCost);
              sys.fault = null;
              sys.repair = 0;
              sys.maint = Math.min(100, sys.maint + CONFIG.faultMaintBoost);
              state.repairsDone++;
              spawnRoomBurst(payload.id, 14, '#79e0ce');
              addLog(`${senderName} patched ${sys.name} (${oldFault}) with Deck Wrench.`, 'ok');
              if (payload.id === 'sensors') setAsteroids(asteroids.filter(a => !a.ghost));
              if (activeFaultCount() === 0 && !state.incomingAsteroid) clearAlertState();
              syncUI();
            }
          }
        }
        break;
      }
    }
  }
});

/* ---------- CHAT & DECK PING CONTROLS ---------- */
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
if (chatForm && chatInput) {
  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const sent = sendCrewChat(chatInput.value);
    if (sent) {
      addLog(`${netState.callsign}: ${sent}`, 'chat');
      chatInput.value = '';
    }
    chatInput.blur();
  });
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      chatInput.blur();
    }
  });
}

function triggerDeckPingAt(clientX = null, clientY = null) {
  if (!state || state.mode !== 'playing' || state.mapMode || isExteriorView()) return;
  let nx = state.crew.x;
  let ny = state.crew.y;
  if (clientX !== null && clientY !== null) {
    const pt = screenToWorld(clientX, clientY);
    const sw = Math.max(1, lastShipGeom.shipW || 780);
    const sh = Math.max(1, lastShipGeom.shipH || 355);
    const tryNx = (pt.x - lastShipGeom.sx) / sw;
    const tryNy = (pt.y - lastShipGeom.sy) / sh;
    if (isInsideShipDeckNorm(tryNx, tryNy)) {
      nx = tryNx;
      ny = tryNy;
    }
  }
  const room = findRoomContainingNorm(nx, ny) || '';
  sendDeckPing(nx, ny, room);
  AudioEngine.playTone(880, 0.14, 'sine', 0.06, 520);
}

canvas.addEventListener('contextmenu', (e) => {
  if (!state || state.mode !== 'playing' || state.mapMode) return;
  if (isWeaponsStationed()) {
    e.preventDefault(); // never show browser Copy Image / Inspect menu in turret!
    if (sensorsCanLead()) lockAsteroidAtClientPoint(e.clientX, e.clientY);
    return;
  }
  if (isHelmStationed()) {
    e.preventDefault(); // suppress browser context menu on Helm view too!
    return;
  }
  if (isExteriorView()) return;
  e.preventDefault();
  triggerDeckPingAt(e.clientX, e.clientY);
});

const coopNameInput = document.getElementById('coopNameInput');
const coopCustomUrlInput = document.getElementById('coopCustomUrlInput');
const coopCodeInput = document.getElementById('coopCodeInput');
const coopHostBtn = document.getElementById('coopHostBtn');
const coopJoinBtn = document.getElementById('coopJoinBtn');
const coopCopyBtn = document.getElementById('coopCopyBtn');
const coopLeaveBtn = document.getElementById('coopLeaveBtn');
const coopHudBtn = document.getElementById('coopHudBtn');

document.querySelectorAll('.coop-mode-btn[data-conn-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.connMode;
    AudioEngine.playClick();
    setConnMode(mode);
  });
});
if (coopCustomUrlInput) {
  coopCustomUrlInput.value = netState.customServerUrl || '';
  coopCustomUrlInput.addEventListener('input', () => setCustomServerUrl(coopCustomUrlInput.value));
}

if (coopNameInput) {
  coopNameInput.value = netState.callsign;
  coopNameInput.addEventListener('change', () => {
    const val = coopNameInput.value.trim();
    if (!val) {
      // Clearing the input re-enables random race names and rolls a fresh one!
      coopNameInput.value = rollCallsignForRace(gameSettings.race, true);
    } else {
      saveCallsign(val, true);
    }
  });
}
const coopNameRollBtn = document.getElementById('coopNameRollBtn');
if (coopNameRollBtn) {
  coopNameRollBtn.addEventListener('click', () => {
    AudioEngine.playClick();
    const nextName = rollCallsignForRace(gameSettings.race, true);
    if (coopNameInput) coopNameInput.value = nextName;
  });
}
if (coopHostBtn) {
  coopHostBtn.addEventListener('click', () => {
    AudioEngine.unlock();
    AudioEngine.playClick();
    hostRoom(coopNameInput ? coopNameInput.value : netState.callsign, gameSettings.race);
  });
}
if (coopJoinBtn) {
  coopJoinBtn.addEventListener('click', () => {
    AudioEngine.unlock();
    AudioEngine.playClick();
    joinRoom(
      coopCodeInput ? coopCodeInput.value : '',
      coopNameInput ? coopNameInput.value : netState.callsign,
      gameSettings.race
    );
  });
}
const cargoCloseBtn = document.getElementById('cargoCloseBtn');
if (cargoCloseBtn) {
  cargoCloseBtn.addEventListener('click', () => toggleCargoCrate(false));
}
const cargoRowsEl = document.getElementById('cargoRows');
if (cargoRowsEl) {
  cargoRowsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cargo-action]');
    if (!btn || !state || !state.cargoCrate) return;
    const action = btn.dataset.cargoAction;
    const itemId = btn.dataset.cargoItem;
    if (action === 'take' && (state.cargoCrate[itemId] || 0) > 0) {
      if (addItemToInventory(itemId, 1)) {
        if (isGuest()) sendShipCmd('cargo_transfer', { dir: 'take', itemId });
        else state.cargoCrate[itemId] -= 1;
        AudioEngine.playTone(460, 0.06, 'triangle', 0.06, 620);
        syncUI();
      }
    } else if (action === 'store' && countItemInInventory(itemId) > 0) {
      if (removeItemFromInventory(itemId, 1)) {
        if (isGuest()) sendShipCmd('cargo_transfer', { dir: 'store', itemId });
        else state.cargoCrate[itemId] = (state.cargoCrate[itemId] || 0) + 1;
        AudioEngine.playTone(340, 0.06, 'triangle', 0.05, 250);
        syncUI();
      }
    }
  });
}

const kioskCloseBtn = document.getElementById('kioskCloseBtn');
if (kioskCloseBtn) kioskCloseBtn.addEventListener('click', () => toggleKiosk(false));
const buyKiosk = (item, cost) => {
  if (!state || state.oakhavenHostile) return;
  if ((Number(state.scrap) || 0) < cost) return;
  if (item === 'med') addItemToInventory('injector', 1);
  if (isGuest()) {
    sendShipCmd('kiosk_buy', { item });
    AudioEngine.playChime([440, 554.37], 0.08, 0.06);
  } else {
    state.scrap -= cost;
    if (item === 'hull') {
      state.hull = Math.min(100, (Number(state.hull) || 0) + 25);
      addLog('Bought Hull Repair (+25% HULL).', 'ok');
    } else if (item === 'parts') {
      state.components = (Number(state.components) || 0) + 2;
      addLog('Bought Repair Parts (×2).', 'ok');
    } else if (item === 'med') {
      addLog('Bought Med Injector (×1).', 'ok');
    }
    AudioEngine.playChime([440, 554.37], 0.08, 0.06);
    syncUI();
  }
};
const kbHull = document.getElementById('kioskBuyHull');
const kbParts = document.getElementById('kioskBuyParts');
const kbMed = document.getElementById('kioskBuyMed');
if (kbHull) kbHull.addEventListener('click', () => buyKiosk('hull', 4));
if (kbParts) kbParts.addEventListener('click', () => buyKiosk('parts', 3));
if (kbMed) kbMed.addEventListener('click', () => buyKiosk('med', 2));

const shipNameInput = document.getElementById('shipNameInput');
if (shipNameInput) {
  shipNameInput.addEventListener('input', () => {
    if ((state && state.mode !== 'title') || isGuest()) return;
    const nm = setShipName(shipNameInput.value);
    if (ui.modalTitle && state && state.mode === 'title') ui.modalTitle.textContent = nm;
  });
  shipNameInput.addEventListener('blur', () => {
    shipNameInput.value = gameSettings.shipName || 'SS Marigold';
  });
}
if (coopCodeInput) {
  coopCodeInput.addEventListener('input', () => {
    syncCoopUI();
  });
  coopCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (coopJoinBtn) coopJoinBtn.click();
    }
  });
}
if (coopCopyBtn) {
  coopCopyBtn.addEventListener('click', () => {
    if (!netState.code) return;
    const orig = coopCopyBtn.textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(netState.code).then(() => {
        coopCopyBtn.textContent = 'Copied!';
        setTimeout(() => { coopCopyBtn.textContent = orig; }, 1200);
      }).catch(() => {});
    }
  });
}
if (coopLeaveBtn) {
  coopLeaveBtn.addEventListener('click', () => {
    AudioEngine.playClick();
    leaveRoom();
  });
}
if (coopHudBtn) {
  coopHudBtn.addEventListener('click', () => {
    if (state && state.mode === 'playing') togglePause();
  });
}

ui.pauseBtn.addEventListener('click', togglePause);
ui.restartTopBtn.addEventListener('click', () => {
  if (isGuest()) return;
  startNewGame(null, true);
});

document.querySelectorAll('.step-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    adjustPower(btn.dataset.sys, Number(btn.dataset.delta));
  });
});

document.querySelectorAll('.repair-btn').forEach(btn => {
  btn.addEventListener('click', () => startRepair(btn.dataset.sys));
});

const closeZoomMenu = () => {
  if (ui.zoomMenu) ui.zoomMenu.classList.remove('open');
  if (ui.zoomResetBtn) ui.zoomResetBtn.setAttribute('aria-expanded', 'false');
};
ui.zoomInBtn.addEventListener('click', () => { closeZoomMenu(); stepZoomIn(); });
ui.zoomOutBtn.addEventListener('click', () => { closeZoomMenu(); stepZoomOut(); });
ui.zoomResetBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!ui.zoomMenu) { resetZoom(); return; }
  const open = ui.zoomMenu.classList.toggle('open');
  ui.zoomResetBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
});
if (ui.zoomMenu) {
  ui.zoomMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.zoom-menu-item');
    if (!item) return;
    const val = Number(item.dataset.zoom);
    if (!Number.isFinite(val)) return;
    if (state && state.mapMode) setMapMode(false);
    setZoom(val);
    closeZoomMenu();
  });
  document.addEventListener('click', (e) => {
    if (!ui.zoomMenu.classList.contains('open')) return;
    if (ui.zoomWrap && ui.zoomWrap.contains(e.target)) return;
    closeZoomMenu();
  });
}
if (ui.stationToggleBtn) {
  ui.stationToggleBtn.addEventListener('click', () => {
    if (!state || state.mode !== 'playing' || (state.crewPath && state.crewPath.length > 0)) return;
    if (state.stationed) {
      setStationed(false);
    } else if (isNearOakhavenKiosk(state.crew.x, state.crew.y)) {
      toggleKiosk();
    } else if (getNearbyInteractable(state.crew.x, state.crew.y)) {
      setStationed(true);
    }
  });
}
if (ui.logToggleBtn) {
  ui.logToggleBtn.addEventListener('click', () => toggleLogExpanded());
}
if (ui.logCloseBtn) {
  ui.logCloseBtn.addEventListener('click', () => toggleLogExpanded(false));
}
const invToggleBtn = document.getElementById('invToggleBtn');
if (invToggleBtn) {
  invToggleBtn.addEventListener('click', () => toggleInventoryOpen());
}
const invCloseBtn = document.getElementById('invCloseBtn');
if (invCloseBtn) {
  invCloseBtn.addEventListener('click', () => toggleInventoryOpen(false));
}
const weaponAimSlider = document.getElementById('weaponAimSlider');
if (weaponAimSlider) {
  weaponAimSlider.addEventListener('input', () => {
    if (!state || getEffectiveWeaponPower() <= 0) return;
    setAimByKeyboard(true);
    state.turretAngleRad = normalizeAngleRad((Number(weaponAimSlider.value) || 0) * Math.PI / 180);
    syncUI();
  });
}
const weaponFireBtn = document.getElementById('weaponFireBtn');
if (weaponFireBtn) {
  const startFire = (e) => {
    if (e.cancelable) e.preventDefault();
    if (!state || !isWeaponsStationed()) return;
    AudioEngine.init();
    state.weaponFireHeld = true;
    syncUI();
  };
  const stopFire = () => {
    if (!state) return;
    state.weaponFireHeld = false;
    syncUI();
  };
  weaponFireBtn.addEventListener('pointerdown', startFire);
  window.addEventListener('pointerup', stopFire);
  window.addEventListener('pointercancel', stopFire);
  weaponFireBtn.addEventListener('mouseleave', stopFire);
}
window.__getWeaponsTelemetry = () => !state ? null : ({
  turretAngleDeg: ((Math.round((Number(state.turretAngleRad) || 0) * 180 / Math.PI) % 360) + 360) % 360,
  turretAngleRad: Number(state.turretAngleRad) || 0,
  weaponHeat: Number(state.weaponHeat) || 0,
  weaponsOverheated: !!state.weaponsOverheated,
  weaponPower: getEffectiveWeaponPower(),
  pulseCount: state.weaponPulses ? state.weaponPulses.length : 0,
  asteroidCount: asteroidField.length,
  stationed: !!state.stationed,
  targetRoom: state.crew.targetRoom,
  zoom: Number(state.zoom) || 1,
  aimLock: (() => {
    const a = isWeaponsStationed() ? computeTurretAimTarget() : null;
    return a && a.hitRock ? { hitDist: +a.hitDist.toFixed(3), size: a.hitRock.size || 2, wx: +a.hitRock.wx.toFixed(3), wy: +a.hitRock.wy.toFixed(3) } : null;
  })(),
  sightlineActive: isWeaponsStationed() && !state.mapMode,
  particleCount: particles.length,
  turretGeom: (() => {
    const g = getTurretGeomWorld(0);
    const pivC = worldCoordsToClient(g.pivotWx, g.pivotWy);
    const muzC = worldCoordsToClient(g.muzzleWx, g.muzzleWy);
    const shipWRef = lastShipGeom.shipW || 780;
    const shipHRef = lastShipGeom.shipH || (shipWRef * TURRET_ASPECT_FALLBACK);
    const tipPxLocal = shipHRef * (TURRET_BARREL_START_H + TURRET_BARREL_LEN_H);
    const rTipWx = state.shipX + Math.cos(g.heading) * (TURRET_PIVOT_FRAC_X - 0.5) + Math.cos(g.hAng) * (tipPxLocal / shipWRef);
    const rTipWy = state.shipY + Math.sin(g.heading) * (TURRET_PIVOT_FRAC_X - 0.5) + Math.sin(g.hAng) * (tipPxLocal / shipWRef);
    const rTipC = worldCoordsToClient(rTipWx, rTipWy);
    return {
      pivotWx: g.pivotWx, pivotWy: g.pivotWy,
      muzzleWx: g.muzzleWx, muzzleWy: g.muzzleWy,
      pivotClient: { x: +pivC.x.toFixed(3), y: +pivC.y.toFixed(3) },
      muzzleClient: { x: +muzC.x.toFixed(3), y: +muzC.y.toFixed(3) },
      renderedTipClient: { x: +rTipC.x.toFixed(3), y: +rTipC.y.toFixed(3) },
      mismatchPx: +Math.hypot(muzC.x - rTipC.x, muzC.y - rTipC.y).toFixed(4)
    };
  })(),
  softLocked: state.softLockedAsteroid ? {
    wx: +state.softLockedAsteroid.wx.toFixed(5),
    wy: +state.softLockedAsteroid.wy.toFixed(5),
    size: state.softLockedAsteroid.size || 2
  } : null,
  leadPip: (() => {
    const l = computeFreelancerLeadPip();
    if (!l) return null;
    const lc = worldCoordsToClient(l.leadWx, l.leadWy);
    const rc = worldCoordsToClient(l.rock.wx, l.rock.wy);
    return {
      t: +l.t.toFixed(4),
      leadWx: +l.leadWx.toFixed(5), leadWy: +l.leadWy.toFixed(5),
      leadClient: { x: +lc.x.toFixed(2), y: +lc.y.toFixed(2) },
      rockClient: { x: +rc.x.toFixed(2), y: +rc.y.toFixed(2) },
      angOffDeg: l.angOffDeg,
      leadAngErrDeg: l.leadAngErrDeg,
      aligned: l.aligned,
      softLocked: !!l.softLocked,
      crosshairStyle: 'interlocking_x_plus',
      rockWx: +l.rock.wx.toFixed(5), rockWy: +l.rock.wy.toFixed(5),
      rockVx: +(l.rock.driftVx || 0).toFixed(5), rockVy: +(l.rock.driftVy || 0).toFixed(5)
    };
  })(),
  shipWorldVel: getShipWorldVelocity(),
  lastPulse: (state.weaponPulses && state.weaponPulses.length) ? (() => {
    const p = state.weaponPulses[state.weaponPulses.length - 1];
    const sc = (typeof p.spawnCenterWx === 'number') ? worldCoordsToClient(p.spawnCenterWx, p.spawnCenterWy) : null;
    return {
      vx: p.vx, vy: p.vy, muzzleVx: p.muzzleVx, muzzleVy: p.muzzleVy, ang: p.ang,
      spawnCenterClient: sc ? { x: +sc.x.toFixed(3), y: +sc.y.toFixed(3) } : null
    };
  })() : null,
  reactorDecayNormal: +(CONFIG.maintenanceDecayPerSec * 1.0 * CONFIG.maintenanceDecayMultiplierBySystem.reactor).toFixed(4),
  reactorDecayOvercharge: +(CONFIG.maintenanceDecayPerSec * CONFIG.overchargeDecayMult * CONFIG.maintenanceDecayMultiplierBySystem.reactor).toFixed(4)
});
window.__setShipTestState = (opts = {}) => {
  if (!state) return null;
  if (typeof opts.vx === 'number') state.vx = opts.vx;
  if (typeof opts.vy === 'number') state.vy = opts.vy;
  if (typeof opts.sensorPower === 'number') state.systems.sensors.power = opts.sensorPower;
  if ('sensorFault' in opts) state.systems.sensors.fault = opts.sensorFault;
  if (typeof opts.heading === 'number') state.heading = opts.heading;
  if (typeof opts.turretAngleRad === 'number') state.turretAngleRad = opts.turretAngleRad;
  syncUI();
  return getShipWorldVelocity();
};
window.__spawnMovingTestAsteroid = (wxOff, wyOff, driftVx, driftVy, size = 2) => {
  if (!state) return null;
  const rock = {
    wx: state.shipX + wxOff, wy: state.shipY + wyOff,
    r: size === 1 ? 10 : 18, size, rot: 0, vrot: 0,
    driftVx, driftVy, shade: 1, shape: [1,1,1,1,1,1,1],
    threat: false, proxSeen: false, grace: 0, hp: size === 1 ? 1 : 2
  };
  asteroidField.push(rock);
  return { wx: rock.wx, wy: rock.wy, driftVx, driftVy };
};
window.__firePulseNow = () => fireSingleWeaponPulse();
window.__simulateWeaponFire = (pips, seconds, dt = 0.02) => {
  const fireRates = CONFIG.weaponFireRates || [0, 1.4, 3.2, 5.1];
  const rate = fireRates[pips] || 0;
  const hShot = CONFIG.weaponHeatPerShot || 7.0;
  const cool = CONFIG.weaponCoolingPerSec || 18.0;
  const unlock = CONFIG.weaponOverheatUnlockHeat || 25.0;
  let heat = 0, cd = 0, over = false, maxHeat = 0, overheatAt = null, shots = 0;
  for (let t = 0; t <= seconds; t += dt) {
    cd = Math.max(0, cd - dt);
    heat = Math.max(0, heat - cool * dt);
    if (over && heat <= unlock) over = false;
    if (rate > 0 && !over && cd <= 0) {
      heat = Math.min(100, heat + hShot);
      shots++;
      cd = 1 / rate;
      if (heat >= 100) {
        over = true;
        if (overheatAt === null) overheatAt = +t.toFixed(2);
      }
    }
    if (heat > maxHeat) maxHeat = heat;
  }
  return { pips, rate, seconds, shots, maxHeat: +maxHeat.toFixed(2), overheatAt, finalHeat: +heat.toFixed(2), overheatedEnd: over };
};
window.__bfsAllPairsReachable = () => {
  const rooms = Object.keys(ROOM_STAND_NORM);
  for (const a of rooms) {
    for (const b of rooms) {
      const p = bfsRoomPath(a, b);
      if (!p || p[0] !== a || p[p.length - 1] !== b) return { ok: false, a, b, p };
    }
  }
  return { ok: true, rooms, doorCount: shipDoors.length };
};
window.__testWeaponsRoomFlow = (opts = {}) => {
  if (!state) return null;
  if (opts.goTo === 'weapons') {
    state.crew.x = ROOM_STAND_NORM.weapons.x;
    state.crew.y = ROOM_STAND_NORM.weapons.y;
    state.crew.tx = state.crew.x;
    state.crew.ty = state.crew.y;
    state.crew.state = 'idle';
    state.crew.targetRoom = 'weapons';
    setStationed(true);
  } else if (opts.goTo) {
    state.crew.x = ROOM_STAND_NORM[opts.goTo].x;
    state.crew.y = ROOM_STAND_NORM[opts.goTo].y;
    state.crew.tx = state.crew.x;
    state.crew.ty = state.crew.y;
    state.crew.state = 'idle';
    state.crew.targetRoom = opts.goTo;
    setStationed(true);
  }
  if (typeof opts.maint === 'number' && state.systems[opts.goTo]) {
    state.systems[opts.goTo].maint = opts.maint;
  }
  if (typeof opts.weaponPower === 'number') {
    state.systems.weapons.power = opts.weaponPower;
  }
  syncUI();
  return {
    room: state.crew.targetRoom,
    stationed: !!state.stationed,
    statusReactor: document.getElementById('status-reactor')?.textContent,
    ctxStatusSensors: document.getElementById('ctxStatus-sensors')?.textContent,
    statusSensors: document.getElementById('status-sensors')?.textContent
  };
};
window.__clearTestAsteroids = () => { asteroidField.length = 0; return asteroidField.length; };
window.__spawnTestAsteroidAt = (distWorld, size = 1) => {
  if (!state) return null;
  const hAng = (Number(state.heading) || 0) + (Number(state.turretAngleRad) || 0);
  const wx = state.shipX + Math.cos(hAng) * distWorld;
  const wy = state.shipY + Math.sin(hAng) * distWorld;
  const rock = {
    wx, wy, r: size === 1 ? 10 : 18, size, rot: 0, vrot: 0, driftVx: 0, driftVy: 0,
    shade: 1, shape: [1,1,1,1,1,1,1], threat: false, proxSeen: false, grace: 0, hp: size === 1 ? 1 : 2
  };
  asteroidField.push(rock);
  return { wx, wy, beforeCount: asteroidField.length };
};
const navBrakeBtn = document.getElementById('navBrakeBtn');
if (navBrakeBtn) {
  const startBrake = (e) => {
    if (!isCrewInNav()) return;
    if (e.cancelable) e.preventDefault();
    state.brakingHeld = true;
    if (isGuest()) sendShipCmd('set_brake', { active: true });
    navBrakeBtn.classList.add('active');
    syncUI();
  };
  const endBrake = () => {
    if (!state) return;
    const was = !!state.brakingHeld;
    state.brakingHeld = false;
    if (was && isGuest()) sendShipCmd('set_brake', { active: false });
    navBrakeBtn.classList.remove('active');
    syncUI();
  };
  navBrakeBtn.addEventListener('pointerdown', startBrake);
  navBrakeBtn.addEventListener('pointerup', endBrake);
  navBrakeBtn.addEventListener('pointercancel', endBrake);
  navBrakeBtn.addEventListener('pointerleave', endBrake);
}
const overchargeToggleBtn = document.getElementById('overchargeToggleBtn');
if (overchargeToggleBtn) {
  overchargeToggleBtn.addEventListener('click', () => toggleOvercharge());
}
if (ui.navMapBtn) ui.navMapBtn.addEventListener('click', toggleMapMode);
if (ui.mapCloseBtn) ui.mapCloseBtn.addEventListener('click', () => setMapMode(false));
if (ui.mapClearWpBtn) ui.mapClearWpBtn.addEventListener('click', clearWaypoint);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.mapMode) return;
  if (isWeaponsStationed()) {
    state.lastAimClientX = e.clientX;
    state.lastAimClientY = e.clientY;
  }
  const step = state.zoom <= 0.22 ? 0.025 : state.zoom <= 0.4 ? 0.04 : state.zoom <= 0.7 ? 0.06 : 0.1;
  if (e.deltaY > 0) {
    if (state.zoom <= ZOOM_MIN + 0.001) return;
    setZoom(state.zoom - step);
  } else {
    if (state.zoom >= ZOOM_MAX - 0.001) return;
    setZoom(state.zoom + step);
  }
}, { passive: false });

// Block native browser pinch-zoom everywhere (iOS Safari gestures + multi-touch move)
['gesturestart', 'gesturechange', 'gestureend'].forEach((evt) => {
  document.addEventListener(evt, (e) => { e.preventDefault(); }, { passive: false });
});
document.addEventListener('touchmove', (e) => {
  if (e.touches && e.touches.length >= 2) e.preventDefault();
}, { passive: false });

// Canvas-only 2-finger pinch-to-zoom + single-finger pan / tap

function getPinchDistance() {
  const pts = Array.from(activePointers.values());
  if (pts.length < 2) return 0;
  return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
}

canvas.addEventListener('pointerdown', (e) => {
  if (isWeaponsStationed() && !state.mapMode && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.init();
    setLastAimClientX(e.clientX);
    setLastAimClientY(e.clientY);
    setAimByKeyboard(false);
    aimTurretAtClientPoint(e.clientX, e.clientY);
    state.weaponFireHeld = true;
    syncUI();
    return;
  }
  if (isBlasterActiveOnDeck() && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.unlock();
    state.crew.aimClientX = e.clientX;
    state.crew.aimClientY = e.clientY;
    const pt = screenToWorld(e.clientX, e.clientY);
    const crewPx = lastShipGeom.sx + lastShipGeom.shipW * state.crew.x;
    const crewPy = lastShipGeom.sy + lastShipGeom.shipH * state.crew.y;
    if (Math.hypot(pt.x - crewPx, pt.y - crewPy) > 2) {
      state.crew.facingRad = Math.atan2(pt.y - crewPy, pt.x - crewPx);
    }
    state.blasterFireHeld = true;
    fireBlasterBolt();
    return;
  }
  if (isWrenchActiveOnDeck() && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.unlock();
    state.wrenchActive = true;
    return;
  }
  if (isInjectorActiveOnDeck() && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.unlock();
    if (useEquippedInjector()) {
      addLog(`Used Med Injector (+${CONFIG.medInjectorHeal || 45} HP).`, 'ok');
      syncUI();
    }
    return;
  }
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}

  if (activePointers.size >= 2) {
    const dist = getPinchDistance();
    setPinchState({
      startDist: Math.max(10, dist),
      startZoom: state ? state.zoom : 1
    });
    setPinchSuppressTap(true);
    setDragState(null);
    return;
  }

  setPinchSuppressTap(false);
  setDragState({
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    origPanX: state.panX,
    origPanY: state.panY,
    moved: false
  });
});

canvas.addEventListener('pointermove', (e) => {
  if (state && state.crew && state.mode === 'playing' && !state.stationed && !state.mapMode && e.pointerType !== 'touch') {
    state.crew.aimClientX = e.clientX;
    state.crew.aimClientY = e.clientY;
  }
  if (isBlasterActiveOnDeck() && e.pointerType !== 'touch') {
    if (state.blasterFireHeld) return;
  }
  if (isWeaponsStationed() && !state.mapMode && e.pointerType !== 'touch') {
    state.lastAimClientX = e.clientX;
    state.lastAimClientY = e.clientY;
    const distMoved = (lastAimClientX === null || lastAimClientY === null)
      ? Infinity
      : Math.hypot(e.clientX - lastAimClientX, e.clientY - lastAimClientY);
    if (!aimByKeyboard || distMoved >= 2.0) {
      if (distMoved >= 2.0 || lastAimClientX === null) {
        setLastAimClientX(e.clientX);
        setLastAimClientY(e.clientY);
        setAimByKeyboard(false);
        aimTurretAtClientPoint(e.clientX, e.clientY);
      }
    }
    if (state.weaponFireHeld) return;
  }
  if (activePointers.has(e.pointerId)) {
    if (isWrenchActiveOnDeck() && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.unlock();
    state.wrenchActive = true;
    return;
  }
  if (isInjectorActiveOnDeck() && e.pointerType !== 'touch' && e.button === 0) {
    AudioEngine.unlock();
    if (useEquippedInjector()) {
      addLog(`Used Med Injector (+${CONFIG.medInjectorHeal || 45} HP).`, 'ok');
      syncUI();
    }
    return;
  }
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  if (activePointers.size >= 2 && pinchState && state && !state.mapMode) {
    const dist = getPinchDistance();
    if (dist > 0) {
      setZoom(pinchState.startZoom * (dist / pinchState.startDist));
    }
    return;
  }

  if (!dragState || e.pointerId !== dragState.pointerId || !state) return;
  const dx = e.clientX - dragState.startX;
  const dy = e.clientY - dragState.startY;
  if (Math.hypot(dx, dy) > 5) dragState.moved = true;
  // Standard On Deck view (not stationed at Helm) stays centered — ignore single-pointer pan drags
  if (!isHelmStationed() || state.zoom <= 1) {
    state.panX = 0;
    state.panY = 0;
    return;
  }
  if (dragState.moved) {
    state.panX = dragState.origPanX + dx;
    state.panY = dragState.origPanY + dy;
    clampPan();
  }
});

function endCanvasPointer(e, isCancel) {
  activePointers.delete(e.pointerId);
  try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}

  if (pinchState) {
    if (activePointers.size < 2) {
      setPinchState(null);
      setDragState(null);
    }
    if (activePointers.size === 0) {
      setPinchSuppressTap(false);
    }
    return;
  }

  const wasDrag = dragState && dragState.moved;
  const wasSuppressed = pinchSuppressTap;
  if (activePointers.size === 0) {
    setDragState(null);
    setPinchSuppressTap(false);
  }
  if (isCancel || wasDrag || wasSuppressed || activePointers.size > 0) return;
  if (state.mode !== 'playing') return;
  if (state.mapMode) {
    setWaypointFromMapClick(e.clientX, e.clientY);
    return;
  }
  if (isExteriorView()) return;
  // Click-to-walk On Deck retired so left-click is free for player weapon/tool actions.
}

canvas.addEventListener('pointerup', (e) => { if (state) { state.blasterFireHeld = false; state.wrenchActive = false; } endCanvasPointer(e, false); });
canvas.addEventListener('pointercancel', (e) => { if (state) { state.blasterFireHeld = false; state.wrenchActive = false; } endCanvasPointer(e, true); });


window.addEventListener('blur', () => { clearHeldKeys(); if (state) { state.weaponFireHeld = false; state.blasterFireHeld = false; state.wrenchActive = false; } });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearHeldKeys();
});
window.addEventListener('pagehide', () => {
  try {
    if (navigator.sendBeacon) navigator.sendBeacon('/tab-close');
  } catch {}
});

window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k in walkKeys) {
    walkKeys[k] = false;
  }
  if (k === 'a' || k === 'arrowleft') weaponKeys.a = false;
  if (k === 'd' || k === 'arrowright') weaponKeys.d = false;
  if (k === ' ' || e.code === 'Space') weaponKeys.space = false;
  if (k === 'shift') {
    const hadRcs = !!(rcsKeys.w || rcsKeys.a || rcsKeys.s || rcsKeys.d);
    rcsKeys.w = false; rcsKeys.a = false; rcsKeys.s = false; rcsKeys.d = false;
    if (hadRcs && isGuest()) sendShipCmd('set_rcs', { fwd: 0, side: 0 });
  }
  if (k in rcsKeys) {
    const wasR = !!rcsKeys[k];
    rcsKeys[k] = false;
    if (wasR && isGuest()) {
      sendShipCmd('set_rcs', {
        fwd: (rcsKeys.w ? 1 : 0) - (rcsKeys.s ? 1 : 0),
        side: (rcsKeys.d ? 1 : 0) - (rcsKeys.a ? 1 : 0)
      });
    }
  }
  if (k in keysHeld) {
    const wasK = !!keysHeld[k];
    keysHeld[k] = false;
    if (k === 'a' || k === 'd') {
      if (state) state.helmDetentPause = 0;
    } else if (k === 'w' || k === 's') {
      if (state) state.throttleDetentPause = 0;
    } else if (k === 'b') {
      if (wasK && isGuest()) sendShipCmd('set_brake', { active: false });
      syncUI();
    }
  }
});

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey) return;
  const kRaw = e.key.toLowerCase();
  if (kRaw === 'alt' && state && state.mode === 'playing') {
    e.preventDefault(); // Prevent Windows browser menu bar from stealing focus on Alt!
    if (!e.repeat && isCrewInNav()) {
      if (state.turnLockDir) {
        // Unlock steering wheel (auto-returns smoothly to 0°!)
        state.turnLockDir = 0;
        if (isGuest()) sendShipCmd('set_turn_lock', { dir: 0 });
        addLog('Steering wheel unlocked.', 'cozy');
        syncUI();
      } else if (Math.abs(Number(state.helmSteer) || 0) > 0) {
        // Lock steering wheel at its EXACT current angle — clear held A/D so they don't overwrite the lock!
        state.turnLockDir = state.helmSteer > 0 ? 1 : -1;
        keysHeld.a = false;
        keysHeld.d = false;
        state.helmDetentPause = 0;
        if (isGuest()) sendShipCmd('set_turn_lock', { dir: state.turnLockDir });
        addLog(`Steering locked at ${Math.round(Math.abs(Number(state.turnRateDegPerSec) || 0))}°/s ${state.turnLockDir > 0 ? 'STBD' : 'PORT'} (Alt or A/D to unlock).`, 'cozy');
        syncUI();
      }
    }
    return;
  }
  if (e.altKey) return;
  const ae = document.activeElement;
  if (ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && ae.type !== 'range' && ae.type !== 'button'))) {
    return;
  }
  const k = e.key.toLowerCase();
  if (k === 'tab' && state && state.mode === 'playing') {
    e.preventDefault();
    if (!e.repeat) toggleInventoryOpen();
    return;
  }
  // Weapons turret controls: A/D/Arrows rotate turret, Space fires (W/S do NOT destation)
  if (isWeaponsStationed() && state && state.mode === 'playing' && !state.mapMode) {
    if (k === 'a' || k === 'arrowleft') { weaponKeys.a = true; e.preventDefault(); return; }
    if (k === 'd' || k === 'arrowright') { weaponKeys.d = true; e.preventDefault(); return; }
    if (k === ' ' || e.code === 'Space') { weaponKeys.space = true; e.preventDefault(); return; }
    if (k === 'w' || k === 's') { return; }
  }
  if (k in walkKeys && state && state.mode === 'playing' && !state.mapMode) {
    if (state.stationed && state.stationPropId !== 'nav' && state.stationPropId !== 'weapons') {
      if (!e.repeat) {
        setStationed(false);
        walkKeys[k] = true;
        if (state.crewPath && state.crewPath.length > 0) state.crewPath.length = 0;
        state.crew.tx = state.crew.x;
        state.crew.ty = state.crew.y;
      }
      return;
    }
    if (!state.stationed) {
      if (!e.repeat) {
        walkKeys[k] = true;
        if (state.crewPath && state.crewPath.length > 0) state.crewPath.length = 0;
        state.crew.tx = state.crew.x;
        state.crew.ty = state.crew.y;
      }
      return;
    }
  }
  if (k === 'x' && isCrewInNav() && !e.repeat) {
    // All-stop & center helm!
    state.turnLockDir = 0;
    setThrottle(0, true);
    setHelmSteer(0, true);
    addLog('All stop — helm centered.', 'cozy');
    syncUI();
    return;
  }
  if (k in keysHeld) {
    if (!isCrewInNav()) return;
    const isMoveKey = (k === 'w' || k === 'a' || k === 's' || k === 'd');
    // Auto-undock on a fresh WASD (or Shift+WASD) press while docked, once the post-dock grace period clears
    if (isMoveKey && state.dockPhase === 'docked') {
      if (!e.repeat && (Number(state.dockUndockGrace) || 0) <= 0) {
        toggleDock();
        if (e.shiftKey && k in rcsKeys) {
          rcsKeys[k] = true;
          keysHeld[k] = false;
          if (isGuest()) {
            sendShipCmd('set_rcs', {
              fwd: (rcsKeys.w ? 1 : 0) - (rcsKeys.s ? 1 : 0),
              side: (rcsKeys.d ? 1 : 0) - (rcsKeys.a ? 1 : 0)
            });
          }
        } else {
          keysHeld[k] = true;
        }
      }
      return;
    }
    // Shift + W/A/S/D fires cardinal RCS nudge thrusters WITHOUT changing throttle or helm steering!
    if (e.shiftKey && k in rcsKeys) {
      const wasR = !!rcsKeys[k];
      rcsKeys[k] = true;
      keysHeld[k] = false;
      if (!wasR && isGuest()) {
        sendShipCmd('set_rcs', {
          fwd: (rcsKeys.w ? 1 : 0) - (rcsKeys.s ? 1 : 0),
          side: (rcsKeys.d ? 1 : 0) - (rcsKeys.a ? 1 : 0)
        });
      }
      return;
    }
    if (!e.repeat) {
      keysHeld[k] = true;
      if (k === 'a' || k === 'd') state.turnLockDir = 0;
      if (k === 'b') {
        if (isGuest()) sendShipCmd('set_brake', { active: true });
        syncUI();
        return;
      }
      if (state.dockPhase && state.dockPhase !== 'free') return;
      // Immediate crisp single-tap nudge (holding then ramps smoothly via update(dt))
      if (k === 'w' || k === 's') {
        const dir = k === 'w' ? 1 : -1;
        const step = CONFIG.throttleKeyStepPct || 10;
        const detent = Math.max(0, Number(CONFIG.throttleDetentPct) || 8);
        const cur = Number(state.throttle) || 0;
        let next = cur + dir * step;
        if (cur === 0) next = dir * Math.max(step, detent + 2);
        else if (Math.abs(next) <= detent || (Math.sign(cur) === -dir && Math.sign(next) === dir && Math.abs(cur) <= step * 1.5)) {
          next = 0;
        }
        setThrottle(next, true);
        state.throttleDetentPause = CONFIG.throttleDetentHoldSec || 0.16;
      } else if (k === 'a' || k === 'd') {
        const dir = k === 'd' ? 1 : -1;
        const step = CONFIG.helmKeyStepPct || 10;
        const detent = Math.max(0, Number(CONFIG.helmDetentPct) || 8);
        const cur = Number(state.helmSteer) || 0;
        let next = cur + dir * step;
        if (cur === 0) next = dir * Math.max(step, detent + 2);
        else if (Math.abs(next) <= detent || (Math.sign(cur) === -dir && Math.sign(next) === dir && Math.abs(cur) <= step * 1.5)) {
          next = 0;
        }
        setHelmSteer(next, true);
        state.helmDetentPause = CONFIG.helmDetentHoldSec || 0.16;
      }
    }
    return;
  }
  if (e.repeat) return;
  if (k === 'm') {
    ui.audioBtn.click();
    return;
  }
  if (k === '+' || k === '=') {
    stepZoomIn();
    return;
  }
  if (k === '-' || k === '_') {
    stepZoomOut();
    return;
  }
  if (k === '0') {
    resetZoom();
    return;
  }
  if (k === 'escape') {
    if (ui.zoomMenu && ui.zoomMenu.classList.contains('open')) { closeZoomMenu(); return; }
    if (state && state.inventory && state.inventory.open) { toggleInventoryOpen(false); return; }
    if (state && state.mapMode) { setMapMode(false); return; }
    if (state && state.stationed) { setStationed(false); return; }
    if (state && state.logExpanded) { toggleLogExpanded(false); return; }
    return;
  }
  if (k === 'p') {
    togglePause();
    return;
  }
  if (state.mode !== 'playing') {
    if (k === 'enter' || k === ' ') {
      e.preventDefault();
      ui.modalPrimaryBtn.click();
    }
    return;
  }
  if (k === 'e') {
    if (!state || state.mode !== 'playing' || state.mapMode) return;
    if (state.stationed) {
      setStationed(false);
    } else {
      // Stop any manual WASD hold cleanly so E can station immediately in the current room
      walkKeys.w = false; walkKeys.a = false; walkKeys.s = false; walkKeys.d = false;
      setWasManualWalking(false);
      if (state.crewPath && state.crewPath.length > 0) return; // wait if auto-walking via click
      state.crew.state = 'idle';
      state.crew.tx = state.crew.x;
      state.crew.ty = state.crew.y;
      if (isNearOakhavenKiosk(state.crew.x, state.crew.y)) {
        toggleKiosk();
        return;
      }
      const near = getNearbyInteractable(state.crew.x, state.crew.y);
      if (!near) return; // strictly require standing near an interactable console/object
      state.nearbyPropId = near.id;
      state.crew.targetRoom = near.room;
      setStationed(true);
    }
    return;
  }
  if (k === 'q') {
    quickSwapHolster();
    return;
  }
  if (k === '1' || k === '2' || k === '3' || k === '4') {
    selectHotbarSlot(Number(k) - 1);
    return;
  }
  if (k === 'r') repairMostUrgent();
  if ((k === 't' || k === '/') && chatInput) {
    e.preventDefault();
    toggleLogExpanded(true);
    setTimeout(() => chatInput.focus(), 0);
    return;
  }
  if (k === 'g') {
    triggerDeckPingAt(lastAimClientX, lastAimClientY);
    return;
  }
  if (k === 'f') {
    performCrewMelee();
    return;
  }
  if (k === 'u' && isCrewInNav()) {
    toggleDock();
    return;
  }
});

window.addEventListener('resize', resizeCanvas);

/* ---------- MAIN LOOP ---------- */

function frame(now) {
  if (!lastTime) setLastTime(now);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  setLastTime(now);

  update(dt);
  tickMultiplayer(dt);
  render();

  setUiAccum(uiAccum + dt);
  if (uiAccum >= 0.12) {
    setUiAccum(0);
    if (state.mode === 'playing' || state.mode === 'jump') syncUI();
  }

  setRafId(requestAnimationFrame(frame));
}


function boot() {
  if (booted) return;
  setBooted(true);
  setColorblindMode(gameSettings.colorblind);
  setState(makeInitialState(false));
  initStars();
  resizeCanvas();
  addLog('Ready to depart. Press Start to begin.', 'cozy');
  syncSettingsUI();
  syncUI();
  if (rafId) cancelAnimationFrame(rafId);
  setRafId(requestAnimationFrame(frame));
}

if (document.readyState === 'loading') {
  window.addEventListener('load', boot);
} else {
  boot();
}
