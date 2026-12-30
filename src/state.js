// Shared mutable simulation & runtime state containers with explicit setters for ES modules.
import { ROOM_NORM_BOUNDS } from './config.js';

export let state = null;
export function setState(next) { state = next; }

export let stars = [];
export function setStars(next) { stars = next; }

export let particles = [];
export function setParticles(next) { particles = next; }

export let asteroids = [];      // Sensor GLITCH phantom/ghost contacts
export function setAsteroids(next) { asteroids = next; }

export let asteroidField = [];  // Persistent world-space drifting real asteroids
export function setAsteroidField(next) { asteroidField = next; }

export let shockwaves = [];
export function setShockwaves(next) { shockwaves = next; }

export let fireballs = [];
export function setFireballs(next) { fireballs = next; }

export let debris = [];
export function setDebris(next) { debris = next; }

export let roomRects = {}; // updated each draw for click hit-testing
export function setRoomRects(next) { roomRects = next; }

export let shipDoors = [];
export function setShipDoors(next) { shipDoors = next; }

export let shipWalkAspect = 355 / 780; // updated live from shipH/shipW for constant visual walk speed
export function setShipWalkAspect(next) { shipWalkAspect = next; }

export let lastRoomNorms = Object.fromEntries(
  Object.entries(ROOM_NORM_BOUNDS).map(([k, r]) => [k, { ...r }])
);

export let wasManualWalking = false;
export function setWasManualWalking(next) { wasManualWalking = next; }

export let lastAimClientX = null;
export let lastAimClientY = null;
export let aimByKeyboard = false;
export function setLastAimClientX(next) { lastAimClientX = next; }
export function setLastAimClientY(next) { lastAimClientY = next; }
export function setAimByKeyboard(next) { aimByKeyboard = next; }

export let lastShipGeom = { sx: 100, sy: 100, shipW: 600, shipH: 280 };
export function setLastShipGeom(next) { lastShipGeom = next; }

export let rafId = null;
export function setRafId(next) { rafId = next; }

export let lastTime = 0;
export function setLastTime(next) { lastTime = next; }

export let lastMapMetrics = null;
export function setLastMapMetrics(next) { lastMapMetrics = next; }

export let currentDpr = 1;
export function setCurrentDpr(next) { currentDpr = next; }

export const activePointers = new Map();
export let pinchState = null;
export function setPinchState(next) { pinchState = next; }
export let pinchSuppressTap = false;
export function setPinchSuppressTap(next) { pinchSuppressTap = next; }
export let dragState = null;
export function setDragState(next) { dragState = next; }

export const keysHeld = { w: false, a: false, s: false, d: false, b: false };
export const rcsKeys = { w: false, a: false, s: false, d: false };
export const walkKeys = { w: false, a: false, s: false, d: false };
export const weaponKeys = { a: false, d: false, space: false };

export let uiAccum = 0;
export function setUiAccum(next) { uiAccum = next; }

export let booted = false;
export function setBooted(next) { booted = next; }

function loadColorblindPref() {
  try { return localStorage.getItem('ss_marigold_colorblind') === '1'; } catch { return false; }
}

function loadShipNamePref() {
  try {
    const s = String(localStorage.getItem('ss_marigold_ship_name') || '').trim();
    if (s) return s.slice(0, 20);
  } catch {}
  return 'SS Marigold';
}

function loadSkinsPref() {
  try {
    const raw = JSON.parse(localStorage.getItem('ss_marigold_skins') || '{}');
    if (raw && typeof raw === 'object') return raw;
  } catch {}
  return {};
}

function loadHandedPref() {
  try {
    return localStorage.getItem('ss_marigold_handed') === 'left' ? 'left' : 'right';
  } catch {}
  return 'right';
}

function loadAutoStopPref() {
  try {
    const v = localStorage.getItem('ss_marigold_auto_stop');
    if (v === '0') return false;
  } catch {}
  return true;
}

// Persistent session/host settings (synced across restarts; colorblind is per-player local preference)
export const gameSettings = {
  friendlyFire: false,
  autoStopAtZeroThrottle: loadAutoStopPref(),
  race: 'human',
  skins: loadSkinsPref(),
  handed: loadHandedPref(),
  colorblind: loadColorblindPref(),
  shipName: loadShipNamePref()
};

export function setAutoStopAtZeroThrottle(on) {
  gameSettings.autoStopAtZeroThrottle = !!on;
  try { localStorage.setItem('ss_marigold_auto_stop', gameSettings.autoStopAtZeroThrottle ? '1' : '0'); } catch {}
  return gameSettings.autoStopAtZeroThrottle;
}

export function setHanded(side) {
  gameSettings.handed = side === 'left' ? 'left' : 'right';
  try { localStorage.setItem('ss_marigold_handed', gameSettings.handed); } catch {}
  return gameSettings.handed;
}

export function getRaceSkinIdx(raceId) {
  const r = raceId || gameSettings.race || 'human';
  const v = Number(gameSettings.skins && gameSettings.skins[r]);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

export function setRaceSkinIdx(raceId, idx) {
  const r = raceId || gameSettings.race || 'human';
  if (!gameSettings.skins || typeof gameSettings.skins !== 'object') gameSettings.skins = {};
  const clean = Math.max(0, Math.floor(Number(idx) || 0));
  gameSettings.skins[r] = clean;
  try { localStorage.setItem('ss_marigold_skins', JSON.stringify(gameSettings.skins)); } catch {}
  return clean;
}

export function setShipName(raw) {
  const clean = String(raw || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 20);
  gameSettings.shipName = clean || 'SS Marigold';
  try { localStorage.setItem('ss_marigold_ship_name', gameSettings.shipName); } catch {}
  return gameSettings.shipName;
}

export function setColorblindMode(on) {
  gameSettings.colorblind = !!on;
  try { localStorage.setItem('ss_marigold_colorblind', gameSettings.colorblind ? '1' : '0'); } catch {}
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('colorblind', gameSettings.colorblind);
  }
}

export function getStatusPalette() {
  if (gameSettings.colorblind) {
    // Deuteranopia / protanopia-safe Okabe-Ito-inspired palette (Blue / Yellow / Magenta)
    return {
      good: '#56b4e9',
      hpGood: '#56b4e9',
      warn: '#f5e050',
      bad: '#e04fa3',
      deflect: '#7dd8ff',
      races: {
        human: '#f5e050',
        android: '#7ee8ff',
        ooze: '#2b8fff',
        basalt: '#d9d9d9',
        chitin: '#e04fa3',
        flora: '#56b4e9'
      }
    };
  }
  return {
    good: '#58c0ae',
    hpGood: '#78d99c',
    warn: '#f2b45a',
    bad: '#ee6f57',
    deflect: '#7ee8d6',
    races: {
      human: '#f2b45a',
      android: '#7ee8ff',
      ooze: '#4be3a6',
      basalt: '#ff9d57',
      chitin: '#e08d58',
      flora: '#72d65a'
    }
  };
}