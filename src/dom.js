// Cached DOM element references for the UI layer.

/* ---------- DOM REFERENCES ---------- */
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
const viewportWrap = document.getElementById('viewportWrap');

const ui = {
  hullVal: document.getElementById('hullVal'),
  hullFill: document.getElementById('hullFill'),
  calmVal: document.getElementById('calmVal'),
  calmFill: document.getElementById('calmFill'),
  compChip: document.getElementById('compChip'),
  compVal: document.getElementById('compVal'),
  tempChip: document.getElementById('tempChip'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomResetBtn: document.getElementById('zoomResetBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  mapCloseBtn: document.getElementById('mapCloseBtn'),
  mapClearWpBtn: document.getElementById('mapClearWpBtn'),
  navMapBtn: document.getElementById('navMapBtn'),
  walkingText: document.getElementById('walkingText'),
  audioBtn: document.getElementById('audioBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  restartTopBtn: document.getElementById('restartTopBtn'),
  poolPips: document.getElementById('poolPips'),
  poolText: document.getElementById('poolText'),
  coffeeBtn: document.getElementById('coffeeBtn'),
  commsBtn: document.getElementById('commsBtn'),
  logList: document.getElementById('logList'),
  logCount: document.getElementById('logCount'),
  logOverlay: document.getElementById('logOverlay'),
  logToggleBtn: document.getElementById('logToggleBtn'),
  logCloseBtn: document.getElementById('logCloseBtn'),
  logUnreadBadge: document.getElementById('logUnreadBadge'),
  stationToggleBtn: document.getElementById('stationToggleBtn'),
  stationOverlay: document.getElementById('stationOverlay'),
  overlay: document.getElementById('overlay'),
  modalKicker: document.getElementById('modalKicker'),
  modalTitle: document.getElementById('modalTitle'),
  modalBody: document.getElementById('modalBody'),
  modalStats: document.getElementById('modalStats'),
  statSectors: document.getElementById('statSectors'),
  statRepairs: document.getElementById('statRepairs'),
  statCoffees: document.getElementById('statCoffees'),
  modalPrimaryBtn: document.getElementById('modalPrimaryBtn')
};

export { canvas, ctx, viewportWrap, ui };
