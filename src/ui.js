// DOM HUD synchronization, overlays, Ship Log, modals, and player UI actions.
import { CONFIG, BASE_POWER_BUDGET, sysKeys, ROOM_STAND_NORM, RACES, RACE_SKINS, ZOOM_MIN, ZOOM_MAX } from './config.js';
import { AudioEngine } from './audio.js';
import { canvas, ui } from './dom.js';
import { state, setState, setParticles, setAsteroids, setShockwaves, setFireballs, setDebris, setShipDoors, weaponKeys, gameSettings, getStatusPalette, getRaceSkinIdx } from './state.js';
import { findRoomContainingNorm, getPropById, getNearbyInteractable, isBlasterActiveOnDeck, getOakhavenDockStatus, makeShipDoors, buildCrewDoorwayPath, makeInitialState, getPowerBudget, getUsedPower, sensorsOnline, getEffectiveShieldPower, getEffectiveSpeedMult, getEngineThrottleDecayMult, setStationed, isBrakeActive, getMotionState, formatHeadingDeg, getDistAndBearingToWaypoint, getMaxShieldHp, getShieldRegenRate, getShieldDecayInfo, shortestAngleDiff, formatBiasDeg, getActiveBiasPreset, clearAlertState, isExteriorView } from './ship.js';
import { getEffectiveWeaponPower } from './weapons.js';
import { spawnRoomBurst, getKestrelBeltProximity, generateAsteroidField } from './physics.js';
import { drawShieldWheel } from './render.js';
import { syncInventoryUI, countItemInInventory } from './inventory.js';
import { netState, isMultiplayer, isHost, notifyHostGameStarted, notifyHostReset, broadcastHostLog, getStationOccupant, isGuest, sendShipCmd } from './net.js';

const RACE_DOT_COLORS = {
  human: '#f2b45a',
  android: '#7ee8ff',
  ooze: '#4be3a6',
  basalt: '#ff9d57',
  chitin: '#e08d58',
  flora: '#72d65a'
};

function syncCoopUI() {
  const statusEl = document.getElementById('coopStatus');
  const activeBox = document.getElementById('coopActiveBox');
  const roomCodeEl = document.getElementById('coopRoomCode');
  const rosterEl = document.getElementById('coopRoster');
  const errEl = document.getElementById('coopError');
  const hostBtn = document.getElementById('coopHostBtn');
  const joinBtn = document.getElementById('coopJoinBtn');
  const codeInput = document.getElementById('coopCodeInput');
  const nameInput = document.getElementById('coopNameInput');
  const customUrlInput = document.getElementById('coopCustomUrlInput');
  const modeTabs = document.getElementById('coopModeTabs');
  const hudBtn = document.getElementById('coopHudBtn');
  const hudText = document.getElementById('coopHudText');

  if (nameInput && document.activeElement !== nameInput && nameInput.value !== netState.callsign) {
    nameInput.value = netState.callsign;
  }
  if (customUrlInput && document.activeElement !== customUrlInput && customUrlInput.value !== (netState.customServerUrl || '')) {
    customUrlInput.value = netState.customServerUrl || '';
  }

  const inRoom = isMultiplayer();
  const activeMode = netState.connMode || 'local';
  if (modeTabs) {
    modeTabs.querySelectorAll('.coop-mode-btn').forEach((btn) => {
      const on = btn.dataset.connMode === activeMode;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.disabled = inRoom;
    });
  }
  if (customUrlInput) {
    customUrlInput.style.display = (!inRoom && activeMode === 'custom') ? '' : 'none';
  }
  const count = inRoom ? Math.max(1, netState.peers.length) : 0;

  if (statusEl) {
    const pingTag = (inRoom && Number.isFinite(netState.pingMs)) ? ` · ${netState.pingMs}ms` : '';
    if (inRoom) {
      statusEl.textContent = netState.role === 'host'
        ? `Hosting · ${count} aboard${pingTag}`
        : `Guest · ${count} aboard${pingTag}`;
      statusEl.classList.add('online');
    } else if (netState.connecting) {
      statusEl.textContent = 'Connecting…';
      statusEl.classList.remove('online');
    } else {
      statusEl.textContent = 'Solo mode';
      statusEl.classList.remove('online');
    }
  }

  if (activeBox) activeBox.style.display = inRoom ? '' : 'none';
  if (roomCodeEl) roomCodeEl.textContent = netState.code || '----';
  const typedCode = codeInput ? String(codeInput.value || '').trim().toUpperCase() : '';
  const hasJoinCode = !inRoom && typedCode.length >= 4;
  if (hostBtn) {
    hostBtn.style.display = inRoom ? 'none' : '';
    hostBtn.classList.toggle('primary', !hasJoinCode);
  }
  if (joinBtn) {
    joinBtn.style.display = inRoom ? 'none' : '';
    joinBtn.classList.toggle('primary', hasJoinCode);
  }
  if (codeInput) codeInput.style.display = inRoom ? 'none' : '';

  // Smart primary menu button: prevents typing a room code and accidentally clicking Start Solo!
  if (ui.modalPrimaryBtn && state && state.mode === 'title') {
    ui.modalPrimaryBtn.classList.remove('join-mode');
    if (isGuest()) {
      ui.modalPrimaryBtn.textContent = 'Waiting for host…';
      ui.modalPrimaryBtn.disabled = true;
    } else if (isHost()) {
      ui.modalPrimaryBtn.textContent = 'Start Co-op';
      ui.modalPrimaryBtn.disabled = false;
    } else if (hasJoinCode) {
      ui.modalPrimaryBtn.textContent = `Join Room ${typedCode}`;
      ui.modalPrimaryBtn.classList.add('join-mode');
      ui.modalPrimaryBtn.disabled = false;
    } else {
      ui.modalPrimaryBtn.textContent = 'Start Solo';
      ui.modalPrimaryBtn.disabled = false;
    }
  }

  if (rosterEl && inRoom) {
    rosterEl.innerHTML = '';
    for (const p of netState.peers) {
      const chip = document.createElement('span');
      chip.className = 'coop-peer-chip' + (p.isHost ? ' host' : '');
      const dot = document.createElement('span');
      dot.className = 'coop-race-dot';
      const pal = getStatusPalette();
      dot.style.background = pal.races[p.race] || pal.warn;
      const txt = document.createElement('span');
      const isMe = p.id === netState.playerId;
      txt.textContent = `${p.name}${isMe ? ' (You)' : ''}${p.isHost ? ' ★' : ''}`;
      chip.append(dot, txt);
      rosterEl.appendChild(chip);
    }
  }

  if (errEl) {
    if (netState.error) {
      errEl.textContent = netState.error;
      errEl.style.display = '';
    } else {
      errEl.style.display = 'none';
    }
  }

  if (hudBtn) {
    hudBtn.style.display = inRoom ? '' : 'none';
    const pingTag = Number.isFinite(netState.pingMs) ? ` · ${netState.pingMs}ms` : '';
    if (hudText && inRoom) hudText.textContent = `${count} · ${netState.code}${pingTag}`;
  }
  if (ui.restartTopBtn) {
    const lockReset = isGuest();
    ui.restartTopBtn.disabled = lockReset;
    ui.restartTopBtn.title = lockReset ? 'Only the host can reset the run' : 'Restart run';
  }
}

function toggleLogExpanded(forceState) {
  if (!state) return;
  state.logExpanded = typeof forceState === 'boolean' ? forceState : !state.logExpanded;
  if (state.logExpanded) state.logUnread = 0;
  updateLogOverlayUI();
}

function updateLogOverlayUI() {
  if (!state) return;
  if (ui.logOverlay) ui.logOverlay.classList.toggle('expanded', !!state.logExpanded);
  if (ui.logToggleBtn) ui.logToggleBtn.setAttribute('aria-expanded', state.logExpanded ? 'true' : 'false');
  if (ui.logUnreadBadge) {
    const n = Math.min(99, Number(state.logUnread) || 0);
    ui.logUnreadBadge.textContent = n > 0 ? String(n) : '0';
    ui.logUnreadBadge.classList.toggle('show', n > 0 && !state.logExpanded);
  }
}


function updateZoomUI() {
  if (!ui.zoomResetBtn || !state) return;
  const pct = Math.round(state.zoom * 100);
  if (state.mapMode) {
    ui.zoomResetBtn.textContent = 'MAP ▾';
    ui.zoomResetBtn.title = 'Voyage Map open — click for zoom presets';
    ui.zoomOutBtn.disabled = true;
    ui.zoomInBtn.disabled = true;
  } else {
    ui.zoomResetBtn.textContent = `${pct}% ▾`;
    ui.zoomResetBtn.title = isExteriorView()
      ? 'Exterior Hull View — click for zoom presets (0 to reset)'
      : 'Click for zoom presets (0 to reset)';
    ui.zoomOutBtn.disabled = state.zoom <= ZOOM_MIN + 0.001;
    ui.zoomInBtn.disabled = state.zoom >= ZOOM_MAX - 0.001;
  }
  if (ui.zoomMenu) {
    ui.zoomMenu.querySelectorAll('.zoom-menu-item').forEach((btn) => {
      const target = Number(btn.dataset.zoom);
      const isActive = !state.mapMode && Number.isFinite(target) && Math.abs(state.zoom - target) <= 0.025;
      btn.classList.toggle('active', isActive);
    });
  }
  if (ui.navMapBtn) {
    ui.navMapBtn.classList.toggle('active', !!state.mapMode);
    const compactMap = window.innerWidth <= 768;
    ui.navMapBtn.textContent = state.mapMode ? (compactMap ? '✕ Map' : '✕ Close Map') : (compactMap ? '🗺 Map' : '🗺 Open Voyage Map');
    ui.navMapBtn.setAttribute('aria-pressed', state.mapMode ? 'true' : 'false');
  }
  if (ui.mapCloseBtn) ui.mapCloseBtn.classList.toggle('show', !!state.mapMode);
  if (ui.mapClearWpBtn) {
    ui.mapClearWpBtn.classList.toggle('show', !!state.mapMode);
    ui.mapClearWpBtn.disabled = !state.waypoint;
  }
  if (canvas) canvas.classList.toggle('map-cursor', !!state.mapMode);
  document.body.classList.toggle('map-open', !!state.mapMode);
  updateCameraModeUI();
}


function updateCameraModeUI() {
  const mode = (state && state.cameraMode) || 'free';
  document.querySelectorAll('.cam-btn').forEach(btn => {
    const isAct = btn.dataset.camMode === mode;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
  });
}


function formatStamp() {
  const totalSec = Math.floor(state.elapsed);
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function addLog(msg, kind = '', fromRemote = false) {
  state.logs.push({ time: formatStamp(), msg, kind });
  if (state.logs.length > 36) state.logs.shift();
  if (!state.logExpanded && state.mode === 'playing') {
    state.logUnread = Math.min(99, (Number(state.logUnread) || 0) + 1);
  }
  if (!fromRemote && isHost() && (kind === 'ok' || kind === 'warn' || kind === 'bad')) {
    broadcastHostLog(msg, kind);
  }
  renderLog();
  updateLogOverlayUI();
}

function renderLog() {
  ui.logList.innerHTML = '';
  for (let i = state.logs.length - 1; i >= 0; i--) {
    const e = state.logs[i];
    const row = document.createElement('div');
    row.className = 'log-entry' + (e.kind ? ' ' + e.kind : '');
    const t = document.createElement('span');
    t.className = 'log-time';
    t.textContent = e.time;
    const m = document.createElement('span');
    m.className = 'log-msg';
    m.textContent = e.msg;
    row.append(t, m);
    ui.logList.appendChild(row);
  }
  ui.logCount.textContent = `${state.logs.length} ${state.logs.length === 1 ? 'entry' : 'entries'}`;
}


/* ---------- GAME ACTIONS ---------- */
function startNewGame(overrideSeed = null, isHostReset = false) {
  setState(makeInitialState(false));
  if (Number.isFinite(overrideSeed)) state.asteroidSeed = overrideSeed;
  setShipDoors(makeShipDoors());
  setParticles([]);
  setAsteroids([]);
  generateAsteroidField(state.asteroidSeed);
  setShockwaves([]);
  setFireballs([]);
  setDebris([]);
  state.mode = 'playing';
  clearAlertState();
  ui.overlay.classList.add('hidden');
  ui.pauseBtn.textContent = '⏸ Pause';
  addLog(`Docked at ${CONFIG.originStation} (${CONFIG.originPlanet}) — push Throttle forward to accelerate and depart.`, 'ok', true);
  addLog('All systems nominal.', 'cozy');
  AudioEngine.playChime([330, 440, 523.25], 0.14, 0.08);
  if (isHostReset) notifyHostReset(state.asteroidSeed);
  else notifyHostGameStarted();
  syncUI();
}

function continueNextSector() {
  const prevJumps = state.jumpsCompleted;
  const prevRepairs = state.repairsDone;
  const prevHull = Math.min(100, state.hull + 20);
  setState(makeInitialState(false));
  state.jumpsCompleted = prevJumps;
  state.repairsDone = prevRepairs;
  state.hull = prevHull;
  state.mode = 'playing';
  setShipDoors(makeShipDoors());
  setParticles([]);
  setAsteroids([]);
  generateAsteroidField();
  setShockwaves([]);
  setFireballs([]);
  setDebris([]);
  ui.overlay.classList.add('hidden');
  addLog(`Docked at ${CONFIG.originStation} (${CONFIG.originPlanet}) — push Throttle forward to accelerate and depart.`, 'ok', true);
  AudioEngine.playJump();
  syncUI();
}

function syncSettingsUI() {
  const activeRaceId = (gameSettings && RACES[gameSettings.race]) ? gameSettings.race : 'human';
  const raceDef = RACES[activeRaceId];
  const shipNameInput = document.getElementById('shipNameInput');
  const shipNameDesc = document.getElementById('shipNameDesc');
  const effShipName = (gameSettings && gameSettings.shipName) || 'SS Marigold';
  const lockedShipName = !!(state && state.mode !== 'title') || isGuest();
  if (shipNameInput) {
    if (document.activeElement !== shipNameInput && shipNameInput.value !== effShipName) {
      shipNameInput.value = effShipName;
    }
    shipNameInput.disabled = lockedShipName;
    shipNameInput.title = isGuest() ? 'Set by host before launch' : lockedShipName ? 'Locked while in game' : 'Custom ship name';
  }
  if (shipNameDesc) {
    shipNameDesc.textContent = isGuest() ? 'Set by host before launch' : 'Stenciled onto your hull & logs';
  }
  if (ui.modalTitle && state && state.mode === 'title') {
    ui.modalTitle.textContent = effShipName;
  }
  document.querySelectorAll('.race-btn').forEach((btn) => {
    const rId = btn.dataset.race;
    const on = rId === activeRaceId;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    // Live skin-color preview directly on every race selector SVG!
    const rPool = (RACE_SKINS && RACE_SKINS[rId]) || [];
    const rIdx = Math.max(0, Math.min(Math.max(0, rPool.length - 1), getRaceSkinIdx(rId)));
    const rSkin = rPool[rIdx];
    if (rSkin) {
      btn.querySelectorAll('[data-sk-fill]').forEach((el) => {
        const key = el.dataset.skFill;
        if (rSkin[key]) el.setAttribute('fill', rSkin[key]);
      });
      btn.querySelectorAll('[data-sk-stroke]').forEach((el) => {
        const key = el.dataset.skStroke;
        if (key === 'seamRgb' && rSkin.seam) el.setAttribute('stroke', `rgb(${rSkin.seam})`);
        else if (key === 'stripeRgb' && rSkin.stripe) el.setAttribute('stroke', `rgb(${rSkin.stripe})`);
        else if (rSkin[key]) el.setAttribute('stroke', rSkin[key]);
      });
    }
  });
  const rt = document.getElementById('raceTagline');
  if (rt && raceDef) rt.textContent = raceDef.tagline;
  document.querySelectorAll('#handedTabs [data-handed]').forEach((btn) => {
    const on = btn.dataset.handed === (gameSettings.handed === 'left' ? 'left' : 'right');
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const skinRow = document.getElementById('skinSwatches');
  const skinLabel = document.getElementById('skinNameLabel');
  if (skinRow) {
    const pool = (RACE_SKINS && RACE_SKINS[activeRaceId]) || [];
    const curIdx = Math.max(0, Math.min(Math.max(0, pool.length - 1), getRaceSkinIdx(activeRaceId)));
    const curDef = pool[curIdx];
    if (skinLabel) skinLabel.textContent = curDef ? curDef.name : 'Default';
    const sig = `${activeRaceId}:${curIdx}`;
    if (skinRow.dataset.sig !== sig) {
      skinRow.dataset.sig = sig;
      skinRow.innerHTML = pool.map((s, idx) => {
        const sw = s.swatch || (activeRaceId === 'android' ? s.visor : s.body);
        const on = idx === curIdx;
        return `<button type="button" class="skin-swatch${on ? ' active' : ''}" data-skin-idx="${idx}" title="${s.name}" aria-label="${s.name} color" aria-checked="${on ? 'true' : 'false'}" style="background:${sw};"></button>`;
      }).join('');
    }
  }

  const ffBtn = document.getElementById('friendlyFireToggle');
  if (ffBtn) {
    const on = !!gameSettings.friendlyFire;
    const lockedInGame = !!(state && state.mode !== 'title');
    const guestLocked = isGuest();
    const disabled = lockedInGame || guestLocked;
    ffBtn.textContent = on ? 'ON' : 'OFF';
    ffBtn.classList.toggle('active', on);
    ffBtn.disabled = disabled;
    ffBtn.setAttribute('aria-checked', on ? 'true' : 'false');
    ffBtn.title = guestLocked
      ? 'Set by host before launch'
      : lockedInGame
        ? 'Locked once the game starts'
        : 'Toggle Friendly Fire before starting';
    const ffDesc = ffBtn.closest('.setting-row')?.querySelector('.setting-desc');
    if (ffDesc) {
      ffDesc.textContent = guestLocked
        ? 'Set by host before launch (cannot be changed in game)'
        : lockedInGame
          ? 'Locked while in game — blaster bolts damage ship systems & crew'
          : 'Blaster bolts damage ship systems (and crew on the same ship)';
    }
  }
  const audBtn = document.getElementById('modalAudioToggle');
  if (audBtn) {
    const on = !!AudioEngine.enabled;
    audBtn.textContent = on ? 'ON' : 'OFF';
    audBtn.classList.toggle('active', on);
    audBtn.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const cbBtn = document.getElementById('colorblindToggle');
  if (cbBtn) {
    const on = !!gameSettings.colorblind;
    cbBtn.textContent = on ? 'R-G' : 'OFF';
    cbBtn.classList.toggle('active', on);
    cbBtn.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const asBtn = document.getElementById('autoStopToggle');
  if (asBtn) {
    const on = gameSettings.autoStopAtZeroThrottle !== false;
    asBtn.textContent = on ? 'ON' : 'OFF';
    asBtn.classList.toggle('active', on);
    asBtn.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  syncCoopUI();
}

function togglePause() {
  if (state.mode === 'playing') {
    state.mode = 'paused';
    AudioEngine.silenceBoosters(0.06);
    ui.pauseBtn.textContent = '▶ Resume';
    syncSettingsUI();
    showModal('', 'Paused', '', 'Resume', false, true);
  } else if (state.mode === 'paused') {
    state.mode = 'playing';
    ui.pauseBtn.textContent = '⏸ Pause';
    ui.overlay.classList.add('hidden');
  }
}

function showModal(kicker, title, body, btnLabel, showStats = false, showSettings = false) {
  ui.modalKicker.textContent = kicker || '';
  ui.modalKicker.style.display = kicker ? '' : 'none';
  ui.modalTitle.textContent = title;
  ui.modalBody.textContent = body || '';
  ui.modalBody.style.display = body ? '' : 'none';
  ui.modalPrimaryBtn.textContent = btnLabel;
  ui.modalStats.style.display = showStats ? 'grid' : 'none';
  const settingsEl = document.getElementById('modalSettings');
  if (settingsEl) {
    settingsEl.style.display = showSettings ? 'flex' : 'none';
    if (showSettings) syncSettingsUI();
  }
  if (showStats) {
    ui.statSectors.textContent = `${Math.round(state.jump)}%`;
    ui.statRepairs.textContent = String(state.repairsDone);
  }
  ui.overlay.classList.remove('hidden');
}

function adjustPower(key, delta, fromRemote = false) {
  if (state.mode !== 'playing') return;
  const sys = state.systems[key];
  if (!sys) return;
  const target = Math.max(0, Math.min(sys.max, sys.power + delta));
  if (target === sys.power) return;
  if (delta > 0 && getUsedPower() >= getPowerBudget()) {
    // Friendly auto-hint flash via log if needed
    AudioEngine.playTone(190, 0.08, 'triangle', 0.12);
    return;
  }
  if (!fromRemote && isGuest()) {
    sendShipCmd('adjust_power', { key, delta });
    AudioEngine.playClick();
    return;
  }
  sys.power = target;
  state.selectedSys = key;
  if (key === 'engines' && state.elapsed - state.lastThrottleLog > 2.0) {
    if (target === 0) {
      state.lastThrottleLog = state.elapsed;
      addLog('All stop — holding position; asteroid intake paused.', 'cozy');
    }
  }
  AudioEngine.playClick();
  syncUI();
}

function setPowerExact(key, level, fromRemote = false) {
  if (state.mode !== 'playing') return;
  const sys = state.systems[key];
  if (!sys) return;
  const current = sys.power;
  const budget = getPowerBudget();
  const otherUsed = getUsedPower() - current;
  const clamped = Math.max(0, Math.min(sys.max, Math.min(level, budget - otherUsed)));
  if (clamped === current) {
    AudioEngine.playTone(190, 0.07, 'triangle', 0.1);
    return;
  }
  if (!fromRemote && isGuest()) {
    sendShipCmd('set_power_exact', { key, level: clamped });
    AudioEngine.playClick();
    return;
  }
  sys.power = clamped;
  state.selectedSys = key;
  if (key === 'engines' && state.elapsed - state.lastThrottleLog > 2.0) {
    if (clamped === 0) {
      state.lastThrottleLog = state.elapsed;
      addLog('All stop — holding position; asteroid intake paused.', 'cozy');
    }
  }
  AudioEngine.playClick();
  syncUI();
}

function cyclePower(key) {
  if (state.mode !== 'playing') return;
  const sys = state.systems[key];
  if (sys.power < sys.max && getUsedPower() < getPowerBudget()) {
    adjustPower(key, 1);
  } else if (sys.power > 0) {
    setPowerExact(key, 0);
  }
}

function sendCrewTo(roomKey) {
  const dest = ROOM_STAND_NORM[roomKey];
  if (!dest) return;
  if (state.stationed && roomKey !== state.crew.targetRoom) {
    setStationed(false);
  }
  const path = buildCrewDoorwayPath(state.crew.x, state.crew.y, roomKey);
  state.crewPath = path;
  state.crew.tx = path[0].x;
  state.crew.ty = path[0].y;
  state.crew.targetRoom = roomKey;
  state.crew.state = 'walk';
}

function flashNoComponents() {
  if (ui.compChip) {
    ui.compChip.classList.remove('flash');
    void ui.compChip.offsetWidth;
    ui.compChip.classList.add('flash');
  }
  AudioEngine.playTone(170, 0.11, 'sawtooth', 0.12, 130);
  if (state.elapsed - state.lastNoCompLog > 1.8) {
    state.lastNoCompLog = state.elapsed;
    addLog('No repair components left! Hold Shields or jump for salvage.', 'warn');
  }
}

function startRepair(key) {
  if (state.mode !== 'playing') return;
  const sys = state.systems[key];
  state.selectedSys = key;
  if (!sys.fault) {
    // Send crewmate to stand in room for passive upkeep (halts decay & gently restores maint)
    sendCrewTo(key);
    AudioEngine.playClick();
    syncUI();
    return;
  }
  if (state.components < CONFIG.repairCost) {
    flashNoComponents();
    syncUI();
    return;
  }
  sendCrewTo(key);
  AudioEngine.playClick();
  syncUI();
}

function repairMostUrgent() {
  if (state.mode !== 'playing') return;
  const urgent = sysKeys.find(k => state.systems[k].fault !== null);
  if (urgent) {
    startRepair(urgent);
    return;
  }
  // Otherwise pick the most worn system for a free checkup
  let lowestKey = state.selectedSys;
  let lowestMaint = 101;
  for (const k of sysKeys) {
    if (state.systems[k].maint < lowestMaint) {
      lowestMaint = state.systems[k].maint;
      lowestKey = k;
    }
  }
  startRepair(lowestKey);
}

function showGameOverModal() {
  const sn = (gameSettings && gameSettings.shipName) || 'SS Marigold';
  if (state && state.gameOverReason === 'crew') {
    showModal(
      'Crew Lost',
      'Clone Bay Destroyed',
      `All crew aboard the ${sn} were lost after the Clone Bay went offline. Ready for another run?`,
      'Restart Run',
      false
    );
    return;
  }
  showModal(
    'Hull Integrity Lost',
    'Ship Destroyed',
    `The ${sn} was destroyed. Ready for another run?`,
    'Restart Run',
    false
  );
}


/* ---------- UI SYNC ---------- */
function syncKioskUI() {
  const panel = document.getElementById('kioskPanel');
  const scrapEl = document.getElementById('kioskScrapVal');
  if (!panel || !state) return;
  const open = !!(state.kioskOpen && state.mode === 'playing' && !state.stationed && !state.oakhavenHostile);
  panel.style.display = open ? '' : 'none';
  if (!open) return;
  const sc = Math.max(0, Math.floor(Number(state.scrap) || 0));
  if (scrapEl) scrapEl.textContent = `${sc} Scrap`;
  const bh = document.getElementById('kioskBuyHull');
  const bp = document.getElementById('kioskBuyParts');
  const bm = document.getElementById('kioskBuyMed');
  if (bh) bh.disabled = sc < 4 || state.hull >= 99.9;
  if (bp) bp.disabled = sc < 3;
  if (bm) bm.disabled = sc < 2;
}

function syncCargoCrateUI() {
  const panel = document.getElementById('cargoCratePanel');
  const rowsEl = document.getElementById('cargoRows');
  if (!panel || !rowsEl || !state) return;
  const open = !!(state.cargoOpen && state.mode === 'playing' && !state.stationed);
  panel.style.display = open ? '' : 'none';
  if (!open) return;
  const cc = state.cargoCrate || { injector: 0, parts: 0 };
  const items = [
    { id: 'injector', label: 'Med Injector (+45 HP)', crateQty: Math.max(0, cc.injector || 0), bagQty: countItemInInventory('injector') },
    { id: 'parts', label: 'Repair Parts', crateQty: Math.max(0, cc.parts || 0), bagQty: countItemInInventory('parts') }
  ];
  rowsEl.innerHTML = '';
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'cargo-row';
    const meta = document.createElement('div');
    meta.className = 'cargo-item-meta';
    const nm = document.createElement('div');
    nm.className = 'cargo-item-name';
    nm.textContent = it.label;
    const qt = document.createElement('div');
    qt.className = 'cargo-item-qty';
    qt.textContent = `Crate: ${it.crateQty} · Bag: ${it.bagQty}`;
    meta.append(nm, qt);
    const btns = document.createElement('div');
    btns.className = 'cargo-item-btns';
    const takeBtn = document.createElement('button');
    takeBtn.type = 'button';
    takeBtn.className = 'coop-btn small primary';
    takeBtn.textContent = 'Take';
    takeBtn.disabled = it.crateQty <= 0;
    takeBtn.dataset.cargoAction = 'take';
    takeBtn.dataset.cargoItem = it.id;
    const storeBtn = document.createElement('button');
    storeBtn.type = 'button';
    storeBtn.className = 'coop-btn small';
    storeBtn.textContent = 'Store';
    storeBtn.disabled = it.bagQty <= 0;
    storeBtn.dataset.cargoAction = 'store';
    storeBtn.dataset.cargoItem = it.id;
    btns.append(takeBtn, storeBtn);
    row.append(meta, btns);
    rowsEl.appendChild(row);
  }
}

function updateShieldLiveUI() {
  if (!state) return;
  const effLvl = getEffectiveShieldPower();
  const maxHp = getMaxShieldHp();
  const curHp = effLvl <= 0 || maxHp <= 0 ? 0 : Math.min(maxHp, Math.max(0, Number(state.shieldHp) || 0));
  const hpInt = Math.floor(curHp + 0.001);
  const pct = maxHp > 0 ? Math.round((curHp / maxHp) * 100) : 0;
  const regen = getShieldRegenRate();

  const shdValEl = document.getElementById('shdVal');
  const shdFillEl = document.getElementById('shdFill');
  if (shdValEl) shdValEl.textContent = `${hpInt}/${maxHp}`;
  if (shdFillEl) {
    shdFillEl.style.width = `${pct}%`;
    const palShd = getStatusPalette();
    shdFillEl.style.backgroundColor = maxHp <= 0 ? '#3a4254' : pct > 50 ? '#6cb4ee' : pct > 25 ? palShd.warn : palShd.bad;
  }

  const ctxShdHp = document.getElementById('ctxShdHp');
  const ctxShdRegen = document.getElementById('ctxShdRegen');
  const ctxShdLvl = document.getElementById('ctxShdLvl');
  if (ctxShdHp) {
    ctxShdHp.textContent = `Shield: ${hpInt} / ${maxHp} HP`;
    ctxShdHp.className = 'ctx-pill ' + (maxHp <= 0 || curHp <= 0 ? 'dmg' : 'block');
  }
  if (ctxShdRegen) ctxShdRegen.textContent = `Regen: +${regen.toFixed(1)}/s`;
  if (ctxShdLvl) ctxShdLvl.textContent = effLvl === 0 && state.systems.shields.fault ? 'Level 0 (OFFLINE)' : `Level ${effLvl}`;
  const ctxShdWear = document.getElementById('ctxShdWear');
  if (ctxShdWear) {
    if (effLvl <= 0) {
      ctxShdWear.textContent = 'Wear: idle';
    } else {
      const dInfo = getShieldDecayInfo();
      ctxShdWear.textContent = dInfo.isRegen ? `Wear: ${dInfo.sharePct}% (regen)` : `Wear: ${dInfo.sharePct}% (full)`;
    }
  }
  const activePreset = getActiveBiasPreset();
  document.querySelectorAll('.bias-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.bias === activePreset);
  });
  const biasNoteEl = document.getElementById('biasNote');
  if (biasNoteEl) {
    const maxS = Math.max(0.01, CONFIG.shieldBiasStrength || 0.5);
    const curS = Math.max(0, Number(state.shieldBiasStrengthCur) || 0);
    const pctCur = Math.round(curS * 100);
    if (!state.shieldBiasTargetActive && curS <= 0.005) {
      biasNoteEl.textContent = 'Neutral (100% all)';
    } else if (!state.shieldBiasTargetActive) {
      biasNoteEl.textContent = `SLEWING → Neutral (±${pctCur}%)`;
    } else {
      const angErr = Math.abs(shortestAngleDiff(state.shieldBiasAngle, state.shieldBiasTargetAngle));
      if (angErr > 0.03 || curS < maxS - 0.01) {
        biasNoteEl.textContent = `SLEWING ${formatBiasDeg(state.shieldBiasAngle)} → ${formatBiasDeg(state.shieldBiasTargetAngle)}`;
      } else {
        const pct = Math.round(maxS * 100);
        biasNoteEl.textContent = `${formatBiasDeg(state.shieldBiasAngle)} · +${pct}% peak / −${pct}% opp`;
      }
    }
  }
  drawShieldWheel();
}

function syncStationBarOffset() {
  const bar = document.getElementById('stationBar');
  if (bar) {
    const h = Math.ceil(bar.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--sbar-h', `${h}px`);
  }
}
window.addEventListener('resize', syncStationBarOffset);

function syncUI() {
  syncStationBarOffset();
  syncCargoCrateUI();
  syncKioskUI();
  const beltProxUI = getKestrelBeltProximity(Number(state.shipX) || 0, Number(state.shipY) || 0);

  const pal = getStatusPalette();
  const hullPct = Math.round(state.hull);
  ui.hullVal.textContent = `${hullPct}%`;
  ui.hullFill.style.width = `${hullPct}%`;
  ui.hullFill.style.backgroundColor = hullPct > 55 ? pal.good : hullPct > 28 ? pal.warn : pal.bad;

  const crewHpVal = document.getElementById('crewHpVal');
  const crewHpFill = document.getElementById('crewHpFill');
  if (crewHpVal && crewHpFill && state.crew) {
    const maxHp = Math.max(1, Number(state.crew.maxHp) || 100);
    const hp = Math.max(0, Math.round(Number(state.crew.hp) ?? maxHp));
    const downSec = Number(state.crew.respawnTimer) || 0;
    crewHpVal.textContent = downSec > 0 ? `DOWN ${Math.ceil(downSec)}s` : `${hp}/${maxHp}`;
    const frac = downSec > 0 ? 0 : Math.max(0, Math.min(100, (hp / maxHp) * 100));
    crewHpFill.style.width = `${frac}%`;
    crewHpFill.style.backgroundColor = frac > 55 ? pal.hpGood : frac > 28 ? pal.warn : pal.bad;
    const roEl = document.getElementById('respawnOverlay');
    const rcEl = document.getElementById('respawnCountdown');
    if (roEl) roEl.style.display = (downSec > 0 && state.mode === 'playing') ? '' : 'none';
    if (rcEl && downSec > 0) {
      rcEl.textContent = state.cloneBayDisabled
        ? 'Cloning paused — Clone Bay offline!'
        : `Cloning at Clone Bay in ${Math.ceil(downSec)}s…`;
    }
  }

  const jumpPct = Math.min(100, Math.max(0, Math.round(state.jump)));

  ui.compVal.textContent = `${state.components}`;
  ui.compChip.classList.toggle('low', state.components > 0 && state.components <= 2);
  ui.compChip.classList.toggle('empty', state.components < CONFIG.repairCost);

  const tempVal = Math.round(state.temp);
  ui.tempChip.textContent = `${tempVal}°C`;
  ui.tempChip.classList.toggle('hot', tempVal >= 48);
  updateZoomUI();

  // Power pool pips
  const budget = getPowerBudget();
  const used = getUsedPower();
  const free = Math.max(0, budget - used);
  ui.poolText.textContent = `${used} / ${budget}`;
  ui.poolPips.innerHTML = '';
  const maxPoolVisual = Math.max(BASE_POWER_BUDGET, budget);
  for (let i = 0; i < maxPoolVisual; i++) {
    const pip = document.createElement('span');
    pip.className = 'pool-pip';
    if (i >= budget) pip.classList.add('offline');
    else if (i < free) pip.classList.add('free');
    else pip.classList.add('used');
    ui.poolPips.appendChild(pip);
  }

  // System cards
  for (const key of sysKeys) {
    const sys = state.systems[key];
    const card = document.getElementById(`card-${key}`);
    const statusEl = document.getElementById(`status-${key}`);
    const pipsEl = document.getElementById(`pips-${key}`);
    card.classList.toggle('selected', state.selectedSys === key);
    card.classList.toggle('fault', sys.fault !== null);

    const crewHere = state.crew.state !== 'walk' && state.crew.targetRoom === key && sys.fault === null;
    const tendingHere = crewHere && sys.maint < 100;
    const repairingHere = state.crew.targetRoom === key && sys.fault !== null;
    const outOfParts = state.components < CONFIG.repairCost;
    const isWorn = !sys.fault && sys.maint <= CONFIG.acuteFailureThreshold;

    if (sys.fault) {
      statusEl.textContent = repairingHere ? `Patch ${Math.round(sys.repair * 100)}%` : (outOfParts ? 'No Parts' : sys.fault.toUpperCase());
      statusEl.className = repairingHere ? 'sys-status repair' : 'sys-status fault';
    } else {
      if (key === 'weapons' && state.weaponsOverheated) {
        statusEl.textContent = 'Overheated';
        statusEl.className = 'sys-status fault';
      } else if (tendingHere && isWorn) {
        statusEl.textContent = 'Tending';
        statusEl.className = 'sys-status repair';
      } else if (isWorn) {
        statusEl.textContent = 'Worn';
        statusEl.className = 'sys-status worn';
      } else if (key === 'reactor') {
        statusEl.textContent = state.overcharge ? 'Overcharged' : 'Nominal';
        statusEl.className = state.overcharge ? 'sys-status worn' : 'sys-status';
      } else if (key === 'sensors') {
        statusEl.textContent = sys.power === 0 ? 'Blind' : (sys.power >= 2 ? 'Predictive' : 'Proximity');
        statusEl.className = sys.power === 0 ? 'sys-status fault' : 'sys-status';
      } else {
        statusEl.textContent = sys.power === 0 ? 'Offline' : 'Nominal';
        statusEl.className = 'sys-status';
      }
    }

    if (key === 'reactor') {
      const ocBtn = document.getElementById('overchargeToggleBtn');
      if (ocBtn) {
        ocBtn.classList.toggle('active', !!state.overcharge);
        ocBtn.setAttribute('aria-pressed', state.overcharge ? 'true' : 'false');
        ocBtn.disabled = state.mode !== 'playing';
        ocBtn.textContent = state.overcharge
          ? '⚡ Overcharge: ON · +50% · 3×'
          : '⚡ Overcharge: OFF';
      }
    } else {
      if (pipsEl) {
        pipsEl.innerHTML = '';
        for (let i = 1; i <= sys.max; i++) {
          const pip = document.createElement('button');
          pip.type = 'button';
          pip.className = 'sys-pip' + (i <= sys.power ? ` on-${key}` : '');
          pip.setAttribute('aria-label', `Set ${sys.name} power to ${i}`);
          pip.addEventListener('click', () => setPowerExact(key, i === sys.power ? i - 1 : i));
          pipsEl.appendChild(pip);
        }
      }
      const dec = card.querySelector('.step-btn[data-delta="-1"]');
      const inc = card.querySelector('.step-btn[data-delta="1"]');
      if (dec) dec.disabled = state.mode !== 'playing' || sys.power <= 0;
      if (inc) inc.disabled = state.mode !== 'playing' || sys.power >= sys.max || used >= budget;

      const badge = document.getElementById(`ctxPwrBadge-${key}`);
      const dotsEl = document.getElementById(`ctxPwrDots-${key}`);
      const txtEl = document.getElementById(`ctxPwrTxt-${key}`);
      if (badge) badge.classList.toggle('fault', sys.fault !== null || sys.power === 0);
      if (txtEl) txtEl.textContent = sys.fault !== null ? 'OFF' : `${sys.power} / ${sys.max}`;
      if (dotsEl) {
        dotsEl.innerHTML = '';
        for (let i = 1; i <= sys.max; i++) {
          const d = document.createElement('span');
          d.className = 'ctx-pdot' + (sys.fault !== null ? ' fault' : (i <= sys.power ? ` on-${key}` : ''));
          dotsEl.appendChild(d);
        }
      }
    }

    if (key === 'sensors') {
      const activeTier = (sys.fault !== null || sys.power === 0) ? 0 : (sys.power >= 2 ? 2 : 1);
      for (const t of [0, 1, 2]) {
        const el = document.getElementById(`sensTier-${t}`);
        if (el) {
          el.classList.toggle('active', t === activeTier);
          el.classList.toggle('blind', t === 0 && activeTier === 0);
        }
      }
    }
  }

  // Room-walk strip tabs & status dots
  const roomNames = { reactor: 'Reactor', shields: 'Shields', engines: 'Engines', sensors: 'Sensors', weapons: 'Weapons', nav: 'Navigation', galley: 'Galley' };
  const isWalking = state.crew.state === 'walk';
  const currentRoom = isWalking ? null : (state.crew.targetRoom || 'reactor');

  // Sync floating Station Gateway Button & Context Overlay (strictly tied to nearby physical console/object)
  const activeStationProp = state.stationed ? getPropById(state.stationPropId) : null;
  const nearProp = state.stationed ? activeStationProp : (getPropById(state.nearbyPropId) || getNearbyInteractable(state.crew.x, state.crew.y));
  const inHelmStation = !!(state.stationed && !isWalking && activeStationProp && activeStationProp.station === 'nav');
  const inWeaponsStation = !!(state.stationed && !isWalking && activeStationProp && activeStationProp.station === 'weapons');
  if (ui.stationToggleBtn) {
    const lblEl = document.getElementById('stationToggleLabel');
    const setLbl = (txt) => {
      if (lblEl) lblEl.textContent = txt;
      else ui.stationToggleBtn.textContent = txt;
    };
    if (state.stationed && !isWalking && activeStationProp) {
      setLbl(inHelmStation ? 'Leave Helm' : inWeaponsStation ? 'Leave Turret' : `Leave ${activeStationProp.label}`);
      ui.stationToggleBtn.disabled = state.mode !== 'playing';
      ui.stationToggleBtn.classList.add('stationed');
      ui.stationToggleBtn.classList.remove('unavailable');
      ui.stationToggleBtn.style.opacity = '';
      ui.stationToggleBtn.style.pointerEvents = '';
    } else if (nearProp) {
      const occ = getStationOccupant(nearProp.id);
      if (occ) {
        setLbl(`In Use · ${occ.name}`);
        ui.stationToggleBtn.disabled = true;
        ui.stationToggleBtn.classList.remove('stationed');
        ui.stationToggleBtn.classList.add('unavailable');
        ui.stationToggleBtn.style.opacity = '0.78';
        ui.stationToggleBtn.style.pointerEvents = 'none';
      } else {
        setLbl(`Use ${nearProp.label}`);
        ui.stationToggleBtn.disabled = state.mode !== 'playing';
        ui.stationToggleBtn.classList.remove('stationed');
        ui.stationToggleBtn.classList.remove('unavailable');
        ui.stationToggleBtn.style.opacity = '';
        ui.stationToggleBtn.style.pointerEvents = '';
      }
    } else {
      setLbl('No Console Nearby');
      ui.stationToggleBtn.disabled = true;
      ui.stationToggleBtn.classList.remove('stationed');
      ui.stationToggleBtn.classList.add('unavailable');
      ui.stationToggleBtn.style.opacity = '0';
      ui.stationToggleBtn.style.pointerEvents = 'none';
    }
  }
  if (ui.stationOverlay) {
    const showOverlay = !!(state.stationed && !isWalking && activeStationProp && !state.mapMode && state.mode === 'playing');
    ui.stationOverlay.classList.toggle('open', showOverlay);
    ui.stationOverlay.classList.toggle('helm-mode', inHelmStation);
    ui.stationOverlay.classList.toggle('weapons-mode', inWeaponsStation);
  }
  if (canvas) {
    const showTurretCrosshair = inWeaponsStation && !state.mapMode && getEffectiveWeaponPower() > 0;
    canvas.style.cursor = (showTurretCrosshair || isBlasterActiveOnDeck()) ? 'crosshair' : '';
  }
  updateLogOverlayUI();

  // Toggle visible Context Console pane based on active stationed console object
  const activePaneId = isWalking ? 'pane-walking' : `pane-${activeStationProp ? activeStationProp.station : currentRoom}`;
  for (const pid of ['pane-walking', 'pane-reactor', 'pane-nav', 'pane-shields', 'pane-engines', 'pane-sensors', 'pane-weapons', 'pane-galley']) {
    const el = document.getElementById(pid);
    if (el) el.classList.toggle('active', pid === activePaneId);
  }

  if (isWalking && ui.walkingText) {
    ui.walkingText.textContent = `Walking to ${roomNames[state.crew.targetRoom] || 'room'}…`;
  }

  // Populate Navigation console (Newtonian velocity & coasting)
  const thrNav = Math.round(state.throttle);
  const spdMultNav = getEffectiveSpeedMult();
  const mStateNav = getMotionState();
  const pctPerSecNav = (100 / CONFIG.totalJourneySecondsAtCruise) * spdMultNav;
  const etaStrNav = jumpPct >= 100 ? 'DOCKED' : spdMultNav > 0.001 ? `ETA ${Math.ceil((100 - jumpPct) / pctPerSecNav)}s` : 'HOLDING';
  const spdLabelNav = `${spdMultNav.toFixed(2)}x / ${CONFIG.maxForwardSpeed.toFixed(2)}x`;

  const throttleBarEl = document.getElementById('throttleBar');
  const throttleLeverWrapEl = document.getElementById('throttleLeverWrap');
  const throttleHandleGroupEl = document.getElementById('throttleHandleGroup');
  const throttleFillRectEl = document.getElementById('throttleFillRect');
  const throttleValEl = document.getElementById('throttleVal');
  if (throttleBarEl) throttleBarEl.classList.toggle('detent', thrNav === 0);
  if (throttleLeverWrapEl) throttleLeverWrapEl.setAttribute('aria-valuenow', String(thrNav));
  if (throttleHandleGroupEl) {
    // +100% => y=18 (UP), 0% => y=62 (center), -100% => y=106 (DOWN)
    const handleY = 62 - (thrNav / 100) * 44;
    throttleHandleGroupEl.setAttribute('transform', `translate(0, ${handleY.toFixed(1)})`);
    if (throttleFillRectEl) {
      const fh = Math.abs(handleY - 62);
      throttleFillRectEl.setAttribute('y', (thrNav >= 0 ? handleY : 62).toFixed(1));
      throttleFillRectEl.setAttribute('height', fh.toFixed(1));
      throttleFillRectEl.setAttribute('fill', thrNav > 0 ? pal.good : pal.bad);
    }
  }
  if (throttleValEl) throttleValEl.textContent = thrNav > 0 ? `+${thrNav}%` : `${thrNav}%`;
  document.querySelectorAll('.throttle-preset').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.throttle) === thrNav);
  });

  const navProgPill = document.getElementById('navProgPill');
  const navSpeedPill = document.getElementById('navSpeedPill');
  const navStatePill = document.getElementById('navStatePill');
  const navEtaPill = document.getElementById('navEtaPill');
  const navBeltPill = document.getElementById('navBeltPill');
  const wpNavPill = getDistAndBearingToWaypoint();
  if (navProgPill) navProgPill.textContent = wpNavPill ? (wpNavPill.arrived ? 'WP 0u' : `WP ${Math.round(wpNavPill.dist)}u`) : 'WP —';
  if (navSpeedPill) navSpeedPill.textContent = spdLabelNav;
  if (navStatePill) {
    navStatePill.textContent = mStateNav;
    navStatePill.className = 'ctx-pill' + (mStateNav === 'COASTING' ? ' block' : mStateNav === 'BRAKING' ? '' : '');
  }
  if (navEtaPill) {
    if (!wpNavPill) {
      navEtaPill.style.display = 'none';
      navEtaPill.textContent = '';
    } else {
      navEtaPill.style.display = '';
      const wpUnitsPerSec = (CONFIG.stationTravelSpanRatio / CONFIG.totalJourneySecondsAtCruise) * spdMultNav;
      navEtaPill.textContent = wpNavPill.arrived ? 'WP ARRIVED' : wpUnitsPerSec > 0.001 ? `WP ETA ${Math.ceil(wpNavPill.dist / wpUnitsPerSec)}s` : 'HOLDING';
    }
  }
  if (navBeltPill) {
    if (beltProxUI.inRing) navBeltPill.textContent = 'IN BELT RING';
    else if (beltProxUI.distOutsideOuter <= (CONFIG.beltSensorWarnMarginWorld || 14.0) && sensorsOnline() && state.systems.sensors.power >= 1 && state.systems.sensors.fault !== 'glitch') navBeltPill.textContent = 'RING NEARBY';
    else navBeltPill.textContent = 'Clear Space';
  }

  // Sync 2D Helm heading, bearing, distance & steering detent UI
  const wpInfo = getDistAndBearingToWaypoint();
  const navHeadingPill = document.getElementById('navHeadingPill');
  const navRouteText = document.getElementById('navRouteText');
  const navRouteMeta = document.getElementById('navRouteMeta');
  const helmBarEl = document.getElementById('helmBar');
  const helmWheelArcWrapEl = document.getElementById('helmWheelArcWrap');
  const helmWheelSpokesEl = document.getElementById('helmWheelSpokes');
  const helmGripDotEl = document.getElementById('helmGripDot');
  const helmValEl = document.getElementById('helmVal');
  const helmCenterBtnEl = document.getElementById('helmCenterBtn');
  const hSteer = Math.round(Number(state.helmSteer) || 0);
  const tRate = Number(state.liveTurnRateDegPerSec ?? state.turnRateDegPerSec) || 0;
  const maxTurnU = Math.max(1, Number(CONFIG.maxTurnDegPerSec) || 38);
  if (navHeadingPill) navHeadingPill.textContent = `HDG ${formatHeadingDeg(Number(state.heading) || 0)}`;
  if (navProgPill) navProgPill.textContent = wpInfo ? (wpInfo.arrived ? 'WP 0u' : `WP ${Math.round(wpInfo.dist)}u`) : 'WP —';
  if (navRouteText) {
    if (!wpInfo) {
      navRouteText.textContent = 'Route: No waypoint';
      navRouteText.className = 'nav-route-lbl';
    } else {
      navRouteText.textContent = `Route: ${wpInfo.label}`;
      navRouteText.className = 'nav-route-lbl has-wp';
    }
  }
  if (navRouteMeta) {
    if (!wpInfo) {
      navRouteMeta.textContent = 'Open Map';
      navRouteMeta.className = 'nav-route-meta muted';
    } else if (wpInfo.arrived) {
      navRouteMeta.textContent = '0u · Arrived';
      navRouteMeta.className = 'nav-route-meta arrived';
    } else {
      navRouteMeta.textContent = `BRG ${formatHeadingDeg(wpInfo.bearingRad)} · ${Math.round(wpInfo.dist)}u`;
      navRouteMeta.className = 'nav-route-meta';
    }
  }
  if (helmWheelArcWrapEl) helmWheelArcWrapEl.setAttribute('aria-valuenow', String(hSteer));
  const maxArcDeg = 54;
  const wheelDeg = Math.max(-1, Math.min(1, tRate / maxTurnU)) * maxArcDeg;
  if (helmWheelSpokesEl) helmWheelSpokesEl.setAttribute('transform', `rotate(${wheelDeg.toFixed(1)} 105 128)`);
  if (helmGripDotEl) {
    const angRad = (-90 + wheelDeg) * (Math.PI / 180);
    const gx = 105 + Math.cos(angRad) * 96;
    const gy = 128 + Math.sin(angRad) * 96;
    helmGripDotEl.setAttribute('transform', `translate(${gx.toFixed(1)}, ${gy.toFixed(1)})`);
  }
  if (helmValEl) {
    if (Math.abs(tRate) < 0.2) helmValEl.textContent = '0°/s';
    else helmValEl.textContent = `${tRate < 0 ? 'L' : 'R'} ${Math.abs(tRate).toFixed(0)}°/s`;
  }
  if (helmBarEl) helmBarEl.classList.toggle('detent', hSteer === 0);
  if (helmCenterBtnEl) helmCenterBtnEl.classList.toggle('active', hSteer === 0);
  const navBrakeBtnEl = document.getElementById('navBrakeBtn');
  if (navBrakeBtnEl) navBrakeBtnEl.classList.toggle('active', isBrakeActive());

  const navDockBtnEl = document.getElementById('navDockBtn');
  const navDockPillEl = document.getElementById('navDockPill');
  if (navDockBtnEl || navDockPillEl) {
    const dp = state.dockPhase || 'docked';
    const ds = getOakhavenDockStatus();
    if (navDockBtnEl) {
      navDockBtnEl.classList.remove('docked', 'ready');
      if (dp === 'docked') {
        navDockBtnEl.textContent = '⚓ Undock';
        navDockBtnEl.classList.add('docked');
        navDockBtnEl.disabled = false;
        navDockBtnEl.title = 'Retract docking collar and unlock Helm (U)';
      } else if (dp === 'undocking') {
        navDockBtnEl.textContent = 'Retracting…';
        navDockBtnEl.disabled = true;
      } else if (dp === 'docking') {
        navDockBtnEl.textContent = 'Docking…';
        navDockBtnEl.disabled = true;
      } else {
        navDockBtnEl.textContent = ds.hostile ? '⛔ Denied' : '⚓ Dock';
        navDockBtnEl.disabled = !ds.canDock;
        if (ds.canDock) navDockBtnEl.classList.add('ready');
        navDockBtnEl.title = ds.hostile
          ? `Docking refused — ${CONFIG.originStation} is HOSTILE`
          : ds.canDock
            ? `Engage Docking Autopilot with Oakhaven ${ds.port.id.toUpperCase()} port (U)`
            : `${ds.port.id.toUpperCase()} port: need dist ≤ ${ds.maxD.toFixed(1)} (${ds.dist.toFixed(1)}), spd ≤ ${ds.maxS.toFixed(2)} (${ds.speed.toFixed(2)}), hdg ±${ds.maxA}° (${ds.angErrDeg.toFixed(0)}°)`;
      }
    }
    if (navDockPillEl) {
      const palD = getStatusPalette();
      const actPortLabel = (state.dockPort || 'north').toUpperCase();
      if (dp === 'docked') {
        navDockPillEl.textContent = `DOCKED · ${actPortLabel}`;
        navDockPillEl.style.color = ds.hostile ? palD.bad : palD.warn;
      } else if (dp === 'undocking') {
        navDockPillEl.textContent = `UNDOCK · ${actPortLabel}`;
        navDockPillEl.style.color = palD.warn;
      } else if (dp === 'docking') {
        navDockPillEl.textContent = `AUTO · ${actPortLabel}`;
        navDockPillEl.style.color = palD.good;
      } else if (ds.hostile) {
        navDockPillEl.textContent = 'HOSTILE';
        navDockPillEl.style.color = palD.bad;
      } else if (ds.canDock) {
        navDockPillEl.textContent = `READY · ${ds.port.id.toUpperCase()}`;
        navDockPillEl.style.color = palD.good;
      } else {
        navDockPillEl.textContent = ds.dist <= ds.maxD ? `ALIGN · ${ds.port.id.toUpperCase()}` : 'IN FLIGHT';
        navDockPillEl.style.color = '';
      }
    }
  }

  // Populate focused Shields, Engines, Sensors context consoles
  for (const sk of ['shields', 'engines', 'sensors']) {
    const s = state.systems[sk];
    const stEl = document.getElementById(`ctxStatus-${sk}`);
    const mFill = document.getElementById(`ctxMaintFill-${sk}`);
    const mVal = document.getElementById(`ctxMaintVal-${sk}`);
    const rBtn = document.getElementById(`ctxRepair-${sk}`);
    const tending = !isWalking && currentRoom === sk && !s.fault && s.maint < 100;
    const pct = Math.round(s.maint);
    if (mFill) {
      mFill.style.width = `${pct}%`;
      mFill.style.backgroundColor = s.fault ? pal.bad : tending ? pal.deflect : pct <= CONFIG.acuteFailureThreshold ? pal.warn : pal.good;
      mFill.classList.toggle('tending', tending);
    }
    if (mVal) mVal.textContent = `${pct}%`;
    if (stEl) {
      if (s.fault) {
        stEl.textContent = s.fault.toUpperCase();
        stEl.className = 'sys-status fault';
      } else if (sk === 'weapons' && state.weaponsOverheated) {
        stEl.textContent = 'Overheated';
        stEl.className = 'sys-status fault';
      } else if (tending && pct <= CONFIG.acuteFailureThreshold) {
        stEl.textContent = 'Tending';
        stEl.className = 'sys-status repair';
      } else if (sk === 'reactor') {
        stEl.textContent = state.overcharge ? 'Overcharged' : 'Nominal';
        stEl.className = state.overcharge ? 'sys-status worn' : 'sys-status';
      } else if (sk === 'sensors') {
        stEl.textContent = s.power === 0 ? 'Blind' : (s.power >= 2 ? 'Predictive' : 'Proximity');
        stEl.className = s.power === 0 ? 'sys-status fault' : 'sys-status';
      } else {
        stEl.textContent = s.power === 0 ? 'Offline' : 'Nominal';
        stEl.className = 'sys-status';
      }
    }
    if (rBtn) {
      if (s.fault) {
        const outOfParts = state.components < CONFIG.repairCost;
        rBtn.textContent = state.crew.targetRoom === sk && !isWalking ? `Patching… ${Math.round(s.repair * 100)}%` : outOfParts ? 'No Parts (0)' : `Patch Now [R] (−${CONFIG.repairCost})`;
        rBtn.className = state.crew.targetRoom === sk && !isWalking ? 'repair-btn active' : outOfParts ? 'repair-btn depleted' : 'repair-btn urgent';
        rBtn.disabled = outOfParts;
      } else {
        rBtn.textContent = tending ? 'Tending (No Decay)' : 'Standing By';
        rBtn.className = 'repair-btn maintain';
        rBtn.disabled = true;
      }
    }
  }

  updateShieldLiveUI();
  const ctxEngSpeed = document.getElementById('ctxEngSpeed');
  const ctxEngEta = document.getElementById('ctxEngEta');
  if (ctxEngSpeed) ctxEngSpeed.textContent = `Velocity: ${spdLabelNav} · ${mStateNav}`;
  if (ctxEngEta) ctxEngEta.textContent = etaStrNav;

  // Populate live Weapons turret UI
  const wHeatVal = document.getElementById('weaponHeatVal');
  const wHeatFill = document.getElementById('weaponHeatFill');
  const wRateTxt = document.getElementById('weaponRateTxt');
  const wAimVal = document.getElementById('weaponAimVal');
  const wAimSlider = document.getElementById('weaponAimSlider');
  const wFireBtn = document.getElementById('weaponFireBtn');
  const wPwr = getEffectiveWeaponPower();
  const wHeatPct = Math.round(Math.max(0, Math.min(100, Number(state.weaponHeat) || 0)));
  if (wHeatVal) wHeatVal.textContent = state.weaponsOverheated ? `OVERHEATED (${wHeatPct}%)` : `${wHeatPct}%`;
  if (wHeatFill) {
    wHeatFill.style.width = `${wHeatPct}%`;
    wHeatFill.classList.toggle('overheated', !!state.weaponsOverheated);
    wHeatFill.classList.toggle('warm', !state.weaponsOverheated && wHeatPct >= 55);
  }
  if (wRateTxt) {
    const rates = CONFIG.weaponFireRates || [0, 1.4, 3.2, 5.1];
    wRateTxt.textContent = wPwr === 0 ? 'Offline — allocate power in Reactor'
      : state.weaponsOverheated ? `Cooling down… ready at ${Math.round(CONFIG.weaponOverheatUnlockHeat || 25)}%`
      : wPwr === 1 ? `${rates[1].toFixed(1)} shots/s · Safe (No Overheat)`
      : wPwr === 2 ? `${rates[2].toFixed(1)} shots/s · Slow Heat (~23s)`
      : `${rates[3].toFixed(1)} shots/s · Rapid Heat (~6s)`;
  }
  const aimDeg = ((Math.round((Number(state.turretAngleRad) || 0) * 180 / Math.PI) % 360) + 360) % 360;
  if (wAimVal) wAimVal.textContent = `${String(aimDeg).padStart(3, '0')}°`;
  if (wAimSlider) {
    wAimSlider.disabled = wPwr <= 0;
    if (document.activeElement !== wAimSlider) wAimSlider.value = String(aimDeg);
  }
  if (wFireBtn) {
    wFireBtn.disabled = wPwr <= 0 || !!state.weaponsOverheated;
    wFireBtn.classList.toggle('firing', !!(state.weaponFireHeld || (typeof weaponKeys !== 'undefined' && weaponKeys.space)) && !wFireBtn.disabled);
  }
  const ctxEngLoad = document.getElementById('ctxEngLoad');
  if (ctxEngLoad) {
    const dm = getEngineThrottleDecayMult();
    const loadPct = Math.round(dm * 100);
    const thrE = Number(state.throttle) || 0;
    const label = dm <= (CONFIG.engineIdleThrottleDecayMult + 0.005)
      ? 'idle/coast'
      : dm >= 0.995
        ? 'full burn'
        : (thrE < 0 ? 'retro burn' : 'active burn');
    ctxEngLoad.textContent = `Load: ${loadPct}% (${label})`;
  }
  syncInventoryUI();

}


function updateHelmWheelLiveUI() {
  if (!state) return;
  const helmWheelSpokesEl = document.getElementById('helmWheelSpokes');
  const helmGripDotEl = document.getElementById('helmGripDot');
  const helmValEl = document.getElementById('helmVal');
  const maxTurnU = Math.max(1, Number(CONFIG.maxTurnDegPerSec) || 38);
  const tRate = Number(state.liveTurnRateDegPerSec ?? state.turnRateDegPerSec) || 0;
  const wheelDeg = Math.max(-1, Math.min(1, tRate / maxTurnU)) * 54;
  if (helmWheelSpokesEl) helmWheelSpokesEl.setAttribute('transform', `rotate(${wheelDeg.toFixed(2)} 105 128)`);
  if (helmGripDotEl) {
    const angRad = (-90 + wheelDeg) * (Math.PI / 180);
    helmGripDotEl.setAttribute('cx', (105 + Math.cos(angRad) * 96).toFixed(2));
    helmGripDotEl.setAttribute('cy', (128 + Math.sin(angRad) * 96).toFixed(2));
  }
  if (helmValEl) {
    if (Math.abs(tRate) < 0.2) helmValEl.textContent = '0°/s';
    else helmValEl.textContent = `${tRate < 0 ? 'L' : 'R'} ${Math.abs(tRate).toFixed(0)}°/s`;
  }
}

export {
  updateHelmWheelLiveUI,
  toggleLogExpanded,
  updateLogOverlayUI,
  updateZoomUI,
  updateCameraModeUI,
  formatStamp,
  addLog,
  renderLog,
  startNewGame,
  continueNextSector,
  togglePause,
  showModal,
  syncSettingsUI,
  syncCoopUI,
  adjustPower,
  setPowerExact,
  cyclePower,
  sendCrewTo,
  flashNoComponents,
  startRepair,
  repairMostUrgent,
  showGameOverModal,
  updateShieldLiveUI,
  syncStationBarOffset,
  syncCargoCrateUI,
  syncUI
};
