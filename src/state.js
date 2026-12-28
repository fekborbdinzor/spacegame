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
export const walkKeys = { w: false, a: false, s: false, d: false };
export const weaponKeys = { a: false, d: false, space: false };

export let uiAccum = 0;
export function setUiAccum(next) { uiAccum = next; }

export let booted = false;
export function setBooted(next) { booted = next; }

// Persistent session/host settings (synced across restarts; ready for multiplayer lobby sync)
export const gameSettings = {
  friendlyFire: false,
  race: 'human'
};