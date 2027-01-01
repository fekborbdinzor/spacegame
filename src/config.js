// Game balance config and pure shared constants (zero DOM/Canvas deps; Node-compatible).

/* ---------- GAME BALANCE CONFIG (tweak these!) ---------- */
const CONFIG = {
  // Continuous voyage route (0% -> 100%, no discrete sector resets)
  originStation: 'Oakhaven Station',      // Starting orbiting station name
  originPlanet: 'Bramble',                // Starting planet name
  destStation: 'Kestrel Station',         // Destination orbiting station name
  destPlanet: 'Halcyon',                  // Destination planet name
  totalJourneySecondsAtCruise: 105,       // Full trip duration (sec) at 2 Engine pips (15x dist / 3x speed = 5x v23)
  journeySpeedByEnginePips: [0, 0.55, 1.0, 1.55], // Engine thrust/accel multiplier at 0 / 1 / 2 / 3 Engine pips
  startingThrottle: 0,                    // Initial Navigation throttle % (-100..+100)
  maxForwardSpeed: 1.55,                  // Top Newtonian forward velocity multiplier (matches v31 max)
  baseAccelPerSec: 0.22,                  // Base acceleration (x/s) at 100% throttle & 2 Engine pips (~7.0s to max; ~4.5s at 3 pips)
  maxTurnDegPerSec: 38,                   // Max helm turn rate (deg/s) at ±100% steering
  helmDetentPct: 8,                       // Center detent deadzone (±%): snaps cleanly to exact 0°/s
  throttleDetentPct: 8,                   // Throttle center detent deadzone (±%): snaps cleanly to exact 0%
  throttleDetentHoldSec: 0.16,            // Tactile catch pause (s) when holding W/S across 0% center detent
  throttleKeyStepPct: 10,                 // W/S quick-tap throttle nudge (%, clears ±8% detent from 0%)
  throttleKeyRatePerSec: 65,              // W/S continuous hold ramp rate (%/s)
  helmKeyStepPct: 10,                     // A/D quick-tap helm nudge (%, clears ±8% detent from 0)
  helmKeyRatePerSec: 95,                  // A/D continuous hold ramp rate (%/s)
  helmDetentHoldSec: 0.16,                // Tactile catch pause (s) when holding A/D across 0° center detent
  brakePowerRatioVsReverse: 0.75,         // Inertial hold-brake strength relative to full reverse throttle (25% weaker)
  rcsNudgeAccelPerSec: 0.14,              // Gentle cardinal Shift+WASD RCS nudge accel (shipW/s^2 at 1x engine mult)
  rcsNudgeMaxSpeed: 0.22,                 // Very tight max speed cap for fine RCS docking nudges
  lateralDampRatePerSec: 1.05,            // Sideways slide damping rate (1/s at 1x engine mult; upgradeable later!)
  helmTurnRampDegPerSec: 95,              // Steering angular inertia ramp up/down rate (deg/s^2)
  helmAutoReturnRatePerSec: 210,          // Steering lever auto-return speed to 0° when A/D released (%/s)
  stationDockRadiusWorld: 1.85,           // 2D proximity radius around stations (in shipW units)
  oakhavenShieldMax: 28,                  // Beefy regenerating station defense shield (HP)
  oakhavenShieldRegen: 3.4,               // Continuous shield regen (HP/s); shrugs off 1-2 pip fire
  oakhavenShieldDownSec: 8.0,             // Reboot cooldown (s) after max-power fire shatters shield
  oakhavenMaxPowerCannonDmg: 2,           // 3-pip max-power plasma pulse dmg vs station shield (1-2 pips = 1)
  oakhavenTurretMaxHp: 72,                // Armored hub dome defense turret HP (doubled from 36!)
  turretCtrlMaxHp: 12,                    // Interior Core Hub Turret Control Core HP (much softer boarding target!)
  oakhavenOuterRingDestructible: false,   // Disabled for now (set true to test shattering the outer ring!)
  oakhavenOuterRingMaxHp: 600,            // Very tough outer ring armor HP (~300 max-power hits if enabled)
  oakhavenTurretFireInterval: 1.65,       // Seconds between hostile station defense shots
  oakhavenTurretBoltDmg: 42,              // Damage per defense bolt (doubled from 21; absorbed by ship shields first)
  oakhavenTurretBoltSpeed: 6.2,           // Defense bolt speed (shipW/sec)
  oakhavenTurretTurnDegPerSec: 42,        // Choked turret slew speed (deg/s) so close orbiting buys breathing room!
  scrapDropChance: 0.72,                  // Probability a shattered asteroid drops floating Salvage Scrap
  scrapPickupRadiusWorld: 1.05,           // Ship magnet-scoop radius for Scrap (EVA uses 0.6)
  waypointArrivalRadiusWorld: 2.0,        // Soft arrival chime/label radius around custom waypoint
  mapStationSnapPx: 20,                   // Forgiving snap radius when clicking stations on Voyage Map
  asteroidFieldHalfHeightWorld: 16.0,     // 2D vertical asteroid corridor spread (±shipW units)
  denseBeltStartPct: 75,                  // Legacy ref kept unused for alerts; belt is now a 2D ring around Kestrel
  kestrelBeltInnerRadiusWorld: 6.5,       // Halved clear inner radius around Kestrel Station (shipW units)
  kestrelBeltOuterRadiusWorld: 35.0,      // Tighter, punchier outer radius of dense ring around Kestrel
  kestrelBeltJitterWorld: 2.8,            // Organic angular radius roughness for natural ring silhouette
  beltSensorWarnMarginWorld: 14.0,        // Sensors >= 1 alert margin outside outer ring edge
  beltSensorRearmMarginWorld: 24.0,       // Hysteresis distance outside ring edge to re-arm alert

  basePowerBudget: 7,                     // Allocatable ship power output (Shields + Engines + Sensors + Weapons)
  overchargePowerMult: 1.5,               // Reactor Overcharge power boost (+50%: 7 -> 11 pips)
  overchargeDecayMult: 3.0,               // Reactor maintenance decay multiplier while Overcharge is ON
  maxSysPips: 3,                          // Max pips for Shields / Engines / Weapons
  sensorsMaxPips: 2,                      // Max pips for Sensors (0=Blind, 1=Proximity, 2=Predictive damage-only)
  weaponMaxPips: 3,                       // Max pips for Weapons (0=Offline, 1=Safe 1.4/s, 2=Slow Heat 3.2/s, 3=Rapid 5.1/s)
  weaponFireRates: [0, 1.4, 3.2, 5.1],    // Shots/sec by Weapons power level (0..3)
  weaponHeatPerShot: 7.0,                 // Heat units added per pulse (0..100 gauge)
  weaponMaintDecayPerShot: 0.141,         // Maintenance % wear per pulse fired (with 0.1x passive, 3-pip 5.1/s matches old 0.798%/s)
  blasterFriendlyFireMaintDmg: 4.0,       // Maint % dmg per player Pulse Blaster bolt hitting a console when Friendly Fire is ON
  blasterCooldownSec: 0.42,               // Starter Pulse Blaster cooldown (~2.4 shots/s; tactical pace)
  machineBlasterCooldownSec: 0.18,        // Archived fast fire rate (~5.5 shots/s) for future Machine Blaster
  oakhavenBotMaxHp: 85,                   // Beefier station Security Bot HP (~5-6 blaster hits)
  turretCtrlBlasterDmg: 2,                // Dmg per player blaster hit to interior Turret Control Core (6 hits vs 12 HP)
  systemDestroyHullDmg: 12,               // Hull % chunk lost immediately when a system hits 0% maint
  medInjectorHeal: 45,                    // HP restored per Med Injector / Stimpack use
  medbayHealPerSec: 12,                   // Passive HP/s healed when standing beside the Clone Pod / Medbay
  weaponCoolingPerSec: 18.0,              // Passive cooling units/sec (1-pip: 9.8 <= 18.0 => never overheats!)
  weaponOverheatUnlockHeat: 25.0,         // Overheat clears once heat cools back down to <= 25%
  weaponPulseSpeedWorld: 14.5,            // Energy pulse speed in shipW/sec units
  weaponPulseLifetime: 1.75,              // Seconds before pulse dissipates
  weaponTurretTurnDegPerSec: 135,         // Turret rotation speed when holding A/D or ArrowLeft/Right
  weaponsZoom: 0.28,                      // Exterior camera zoom when stationed at Weapons turret (crisp & readable!)
  sensorProximityRadiusRatio: 2.3,        // 1-pip Proximity radius around ship (in shipW units)
  sensorPredictiveRangeRatio: 3.8,        // 2-pip Predictive forward scan range (in shipW units)

  // Repair Components economy (single persistent pool for entire voyage)
  startingComponents: 8,                  // Repair Components at run start
  repairCost: 1,                          // Components consumed per completed patch

  // Hull & damage tuning
  startingHull: 100,                      // Initial hull integrity (%)
  majorHitLogThresholdPct: 10,            // Only log individual hits > this % of startingHull
  shieldMaxByPips: [0, 20, 40, 65],       // max Shield HP at 0 / 1 / 2 / 3 Shield pips
  shieldRegenByPips: [0, 3.0, 6.0, 10.5], // continuous Shield HP/sec regen at 0 / 1 / 2 / 3 pips
  shieldBiasStrength: 0.5,                // 360° cosine bias peak (±50% => 0.5x at peak, 1.5x opposite)
  shieldBiasSlewDegPerSec: 75,            // Angular slew speed (deg/s) for shield bias (~2.4s for 180°)
  shieldBiasRampPerSec: 0.45,             // Strength ramp speed (per sec) when engaging/disengaging Neutral
  asteroidBaseDamage: { 1: 8, 2: 14, 3: 24, 4: 42 }, // raw impact damage by asteroid size S1 / S2 / S3 / S4
  // Collision momentum loss (hull takes 100%, full shield absorb takes 15%, partial bleed blends proportionally)
  hullMomentumLossFactor: 1.0,            // Full momentum loss multiplier on unshielded hull hit
  shieldMomentumLossFactor: 0.15,         // 15% of hull momentum loss when fully absorbed by Shields
  asteroidMomentumLossBySize: {           // Base fractional velocity loss on full hull hit by size S1-S4
    1: 0.12,                              // S1 Tiny:   12% hull / 1.8% shield
    2: 0.28,                              // S2 Medium: 28% hull / 4.2% shield
    3: 0.50,                              // S3 Large:  50% hull / 7.5% shield
    4: 0.80                               // S4 Massive: 80% hull / 12.0% shield
  },
  // Relative-speed & contact-angle collision physics (v47)
  nominalImpactSpeed: 2.63,               // Reference relative speed in shipW/s (cruise at 2 pips = 276/105)
  minRelativeSpeedDmgMult: 0.35,          // Min dmg multiplier for slow/stationary bumps
  maxRelativeSpeedDmgMult: 1.80,          // Max dmg multiplier for high-speed 3-pip impacts
  glancingDmgMultMin: 0.35,               // Dmg & momentum multiplier on pure glancing side-swipes
  headOnSplitThreshold: 0.55,             // headOn >= 0.55 => head-on (splits S2); < 0.55 => glancing (bounces S2)
  bounceCooldownSec: 0.45,                // Post-bounce immunity cooldown (prevents instant re-collision)
  fragmentGraceSec: 0.55,                 // Newly split fragment immunity timer (prevents spawn double-hit)
  maxDynamicAsteroids: 2750,              // Cap on total asteroidField entries (2020 ring + open + shatter headroom)
  asteroidSizes: [1, 2, 3, 4],            // Discrete asteroid sizes: 1=Tiny, 2=Medium, 3=Large, 4=Massive
  asteroidDamageTable: {                  // Hull damage indexed by [0, 1, 2, 3] Shield pips
    1: [8, 0, 0, 0],                      // Size 1 (Tiny): negated at 1+ Shield pips
    2: [14, 7, 0, 0],                     // Size 2 (Medium): negated at 2+ Shield pips
    3: [24, 15, 7, 0]                     // Size 3 (Large): bleed-through at 2 pips, negated at 3 pips
  },

  // Maintenance & passive crew presence upkeep (0–100% per system)
  startingMaintenance: 100,               // Initial maintenance % for all 4 systems
  acuteFailureThreshold: 50,              // Above this %, sudden system faults CANNOT occur
  maintenanceDecayPerSec: 0.42,           // Base gradual wear (% per sec) at 1 power pip
  idleDecayMultiplier: 0.12,              // Wear multiplier when a system is at 0 pips
  engineIdleThrottleDecayMult: 0.10,      // Engines wear rate multiplier when throttle is idle/coasting (0% active thrust)
  loadedDecayMultiplier: 0.45,            // Extra wear multiplier per pip above 1 (Reactor / Engines)
  sensorDecayMultByPips: [0.12, 1.0, 1.25], // Sensors wear multiplier at 0 / 1 / 2 pips (1 pip = v44, 2 pips = 1.25x)
  shieldRegenDecayShare: 0.50,            // Shields wear split: 50% sustained power, 50% active regeneration
  maintenanceDecayMultiplierBySystem: {   // Per-system wear rate multiplier (lower = slower wear)
    reactor: 0.25,                        // halved from v83's 0.5 (both normal & Overcharge decay = 0.5x)
    shields: 0.25,
    engines: 0.5,                         // halved from v17's 1.0
    sensors: 0.125,
    weapons: 0.1                          // 10x slower than default 1.0 fallback
  },
  presenceUpkeepPerSec: 0,                // Disabled — use Deck Wrench (slot 2) to actively repair consoles & doors
  wrenchRepairMaintPerSec: 20.0,          // Maint % restored per sec while holding left-click with Deck Wrench near a console
  wrenchRepairDoorHpPerSec: 34.0,         // Door HP restored per sec while holding left-click with Deck Wrench near a door
  doorMaxHp: 100,                         // Max integrity for each sliding bulkhead door
  blasterDoorDmg: 25,                     // Damage per Pulse Blaster bolt hitting a shut door (Friendly Fire ON)
  crewBaseMaxHp: 100,                     // Base crew HP before race maxHpMult (Basalt=150, Chitin=85)
  blasterCrewDmg: 16,                     // Base blaster damage vs crew (x target race blasterDmgMult)
  crewMeleeDmg: 14,                       // Base melee strike / bite damage (x attacker race meleeDmgMult)
  crewRespawnSec: 10.0,                   // Auto-respawn timer when a crewmate hits 0 HP
  ionCrewDmgMult: 1.5,                    // Bonus ion damage taken by ion-vulnerable races (Android)
  faultMaintBoost: 45,                    // Maintenance % restored when patching an acute fault
  asteroidMaintWear: 12,                  // Extra maintenance % lost on unblocked asteroid hit
  faultCheckCooldown: 12,                 // Seconds between fault checks for systems <= 50%
  sensorGhostIntervalMin: 4.5,            // Min seconds between phantom contacts while Sensors are glitched
  sensorGhostIntervalMax: 7.5,            // Max seconds between phantom contacts while Sensors are glitched
  flavorLogFirstDelay: 24,                // Seconds before first ambient cruise flavor log (was 6.5s)
  flavorLogCooldownMin: 40,               // Min seconds between ambient cruise flavor logs (was 11s)
  flavorLogCooldownMax: 65,               // Max seconds between ambient cruise flavor logs (was 17s)

  // Asteroid hazard pacing (seconds between incoming asteroids before dense belt)
  firstCrisisDelay: 14,                   // Seconds before the first asteroid hazard
  crisisBaseCooldown: 22,                 // Base seconds between asteroid hazards (0%–74%)
  crisisSectorStep: 1.8,                  // Pacing trim across early/mid cruise
  crisisMinCooldown: 16,                  // Minimum cooldown floor before dense belt
  crisisRandomRange: 7,                   // Extra random variance added to cooldown

  // Persistent world-space drifting asteroid field (no homing/aiming!)
  openSpaceAsteroidCount: 165,            // Sparse scenic rocks across open space (~4%–75%)
  beltAsteroidCount: 2020,                // 1.5x ring density across r=6.5..35.0 annulus around Kestrel
  asteroidSafeZonePct: 4,                 // Clear buffer % around Oakhaven (start) & Kestrel (end)
  asteroidDriftSpeedMin: 0.025,           // Min gentle drift speed (shipW/sec equivalent)
  asteroidDriftSpeedMax: 0.085,           // Max gentle drift speed (shipW/sec equivalent)
  asteroidFastChance: 0.15,               // Chance a rock is a brisker meandering rover
  asteroidFastSpeedMult: 2.3,             // Speed multiplier for brisk rovers
  asteroidFieldHalfHeight: 6.2,           // Vertical world spread (multiples of shipH from center)
  openSpaceSizeWeights: [0.46, 0.32, 0.17, 0.05], // [S1 Tiny, S2 Medium, S3 Large, S4 Massive] in open space
  denseBeltSizeWeights: [0.18, 0.34, 0.32, 0.16], // [S1 Tiny, S2 Medium, S3 Large, S4 Massive] in dense belt
  // Legacy compatibility knobs kept documented for reference
  denseBeltFirstRockDelay: 1.4,
  denseBeltAsteroidCooldownMin: 1.5,
  denseBeltAsteroidCooldownMax: 2.8,
  denseBeltBurstChance: 0.70,
  denseBeltTripleBurstChance: 0.30,
  denseBeltBurstDelay: 0.65,
  asteroidRateByEnginePips: [0, 0.55, 1.0, 1.65],

  // Camera zoom & exterior hull view
  zoomMin: 0.1,                           // Minimum zoom out before entering live tactical map mode
  zoomMax: 4.0,                           // Maximum zoom in
  zoomStep: 0.15,                         // Zoom step per button click / hotkey
  onDeckZoom: 2.0,                        // Standard On Deck zoomed-in nose-right view (200%)
  helmZoom: 0.24,                         // Stationed Helm exterior view (clear ship & asteroid readability!)
  cameraSlerpRate: 10.0,                  // Smooth camera rotation slerp speed (rad factor/s)
  crewWalkSpeed: 0.22,                    // Constant crew walk speed (uniform shipW-units/s; no distance scaling)
  shipAspectRatio: 355 / 780,             // Locked uniform shipH/shipW aspect ratio across desktop & mobile
  zoomLerpRate: 8.5,                      // Smooth zoom lerp speed entering/leaving Helm
  exteriorViewThreshold: 0.6,             // Zoom <= threshold closes exterior hull & locks room clicks

  // Background parallax planets (Bramble west & Halcyon east)
  planetScaleMultiplier: 2.0,             // 2.0 = twice v21's base planet radii
  brambleParallaxCrossSecAtMax: 5.0,      // Seconds at maxForwardSpeed to cross Bramble edge-to-edge
  halcyonParallaxCrossSecAtMax: 4.0,      // Seconds at maxForwardSpeed to cross Halcyon edge-to-edge
  halcyonScaleRelativeToBramble: 0.8,     // Halcyon radius = 0.8x Bramble (matches 8s / 10s cross ratio)

  // World-space orbital stations (Oakhaven & Kestrel)
  stationRingRadiusRatio: 0.56,           // Base station radius relative to shipW (1.12x diameter)
  stationScaleMultiplier: 2.0,            // 2.0 = ~2.24x ship length ring diameter
  stationTravelSpanRatio: 276,            // World-space travel span relative to shipW (15x v23's 18.4)
  stationDockGapRatio: 0.08,
  dockMaxDistWorld: 1.8,                  // Max distance (shipW) from station to engage Docking Autopilot
  dockMaxSpeed: 0.45,                     // Max speed to engage Docking Autopilot
  dockMaxAngleDeg: 25,                    // Max heading error (deg) from 0 deg bow-right to dock
  collarAnimSec: 1.1,                     // Seconds for docking collar to extend/retract
  dockUndockGraceSec: 1.0                 // Grace window after docking completes before WASD can auto-undock
};

/* ---------- CONSTANTS & FLAVOR ---------- */
const BASE_POWER_BUDGET = CONFIG.basePowerBudget;
const MAX_SYS_PIPS = CONFIG.maxSysPips;

const CRUISE_LINES = [
  'Bulkheads creak softly as the hull cools.',
  'Dust motes turn slowly in the galley lamp.',
  'A distant lighthouse ping fades off the starboard bow.',
  'The potted fern leaned toward the reactor light again.',
  'Auto-helm humming along in steady B-flat.',
  'Passing a quiet cluster of ice pebbles.',
  'Tea kettle ticked once and settled back down.'
];

const RELIEF_LINES = [
  'Alarms quiet. Just the soft hum again.',
  'All green across the board. Coffee’s still warm.',
  'Crisis cleared. Hull settling back to baseline.'
];

/* ---------- SYSTEM KEYS ---------- */
const sysKeys = ['reactor', 'shields', 'engines', 'sensors', 'weapons'];

/* ---------- V69 INTERIOR BULKHEAD DOORS & PERPENDICULAR DOORWAY PATHFINDING ---------- */
const DOOR_APRON = 0.048; // orthogonal clearance inside each room along the door centerline

/* ---------- FTL-STYLE DECK GRID (9 cols x 4 rows, square tiles) ---------- */
// Top row: 3 rooms of 2 rows x 3 cols (9 tiles wide total)
// Bottom row: 4 rooms of 2 rows x 2 cols (8 tiles wide total, left-aligned so nav protrudes 1 tile forward)
const SHIP_ASPECT = 355 / 780;
const SHIP_GRID = {
  cols: 9,
  rows: 4,
  originX: 0.115,
  originY: 0.18,
  tileH: 0.17,
  tileW: 0.17 * SHIP_ASPECT
};

const ROOM_GRID = {
  galley:  { c: 0, r: 0, w: 3, h: 2 },
  sensors: { c: 3, r: 0, w: 3, h: 2 },
  nav:     { c: 6, r: 0, w: 3, h: 2 },
  engines: { c: 0, r: 2, w: 2, h: 2 },
  reactor: { c: 2, r: 2, w: 2, h: 2 },
  weapons: { c: 4, r: 2, w: 2, h: 2 },
  shields: { c: 6, r: 2, w: 2, h: 2 },
  airlock: { c: 8, r: 2, w: 1, h: 2 } // 1x2 bow airlock bay right under NAV
};

function gridRectToNorm(g) {
  const x0 = SHIP_GRID.originX + g.c * SHIP_GRID.tileW;
  const y0 = SHIP_GRID.originY + g.r * SHIP_GRID.tileH;
  return {
    x0,
    y0,
    x1: x0 + g.w * SHIP_GRID.tileW,
    y1: y0 + g.h * SHIP_GRID.tileH
  };
}

// Single source of truth for normalized room bounds & stand centers
const ROOM_NORM_BOUNDS = Object.fromEntries(
  Object.entries(ROOM_GRID).map(([k, g]) => [k, gridRectToNorm(g)])
);

const ROOM_STAND_NORM = Object.fromEntries(
  Object.entries(ROOM_NORM_BOUNDS).map(([k, r]) => [k, { x: (r.x0 + r.x1) * 0.5, y: (r.y0 + r.y1) * 0.5 }])
);

/* ---------- OAKHAVEN STATION WALKABLE SQUARE-GRID RING (5x5 HUB, THIN RING, 4 DOCKS) ---------- */
// Classic circular orbital-ring silhouette (~2.25x SS Marigold length) with 100% pure square-grid interior:
// - 5x5 CORE HUB centered at tile (8, 19) => center (8.5, 19.5)
// - 4 axial 1x9 spoke walkways (N, S, W, E)
// - Thin 1-tile-wide curved arcs + 2x3 cardinal docking bays (zero 3-wide chunks!)
// - 4 symmetric docking ports (north, east, south, west) with retractable 1x2 collars
const OAKHAVEN_DOCK_RADIUS_WORLD = 0.45;
const OAKHAVEN_HUB_CENTER = { c: 8, r: 19 };
const OAKHAVEN_CENTER_TILE = { cx: 8.5, cy: 19.5 };
const OAKHAVEN_RING_OUTER_TILES = 13.95;
const OAKHAVEN_RING_INNER_TILES = 11.15;

const OAKHAVEN_TILES = [];
const OAKHAVEN_TILE_MAP = new Map(); // 'c,r' -> { c, r, zone }
const OAKHAVEN_TILE_SET = new Set();

function addOakhavenTile(c, r, zone) {
  const key = `${c},${r}`;
  if (OAKHAVEN_TILE_SET.has(key)) return;
  OAKHAVEN_TILE_SET.add(key);
  const t = { c, r, zone };
  OAKHAVEN_TILES.push(t);
  OAKHAVEN_TILE_MAP.set(key, t);
}

// 1x2 retractable boarding collar (active on whichever dock port the ship attaches to)
addOakhavenTile(8, 4, 'st_collar');
addOakhavenTile(8, 5, 'st_collar');

// 5x5 CORE HUB
for (let dy = -2; dy <= 2; dy++) {
  for (let dx = -2; dx <= 2; dx++) {
    addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, 'st_hub');
  }
}

// 4 axial 1x9 spoke walkways (N, S, W, E)
for (let d = 3; d <= 11; d++) {
  addOakhavenTile(OAKHAVEN_HUB_CENTER.c, OAKHAVEN_HUB_CENTER.r - d, 'st_spoke_n');
  addOakhavenTile(OAKHAVEN_HUB_CENTER.c, OAKHAVEN_HUB_CENTER.r + d, 'st_spoke_s');
  addOakhavenTile(OAKHAVEN_HUB_CENTER.c - d, OAKHAVEN_HUB_CENTER.r, 'st_spoke_w');
  addOakhavenTile(OAKHAVEN_HUB_CENTER.c + d, OAKHAVEN_HUB_CENTER.r, 'st_spoke_e');
}

// Thin 1-tile-wide curved circular ring + guaranteed 4-way corner stepping
const _ringPts = new Set();
const _ringR = 12.5;
for (let a = 0; a < 3600; a++) {
  const rad = (a * Math.PI) / 1800;
  _ringPts.add(`${Math.round(Math.cos(rad) * _ringR)},${Math.round(Math.sin(rad) * _ringR)}`);
}
const _ringSnap = Array.from(_ringPts, (k) => k.split(',').map(Number));
for (const [rx, ry] of _ringSnap) {
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    if (_ringPts.has(`${rx + dx},${ry + dy}`) && !_ringPts.has(`${rx + dx},${ry}`) && !_ringPts.has(`${rx},${ry + dy}`)) {
      const d1 = Math.abs(Math.hypot(rx + dx, ry) - _ringR);
      const d2 = Math.abs(Math.hypot(rx, ry + dy) - _ringR);
      _ringPts.add(d1 < d2 ? `${rx + dx},${ry}` : `${rx},${ry + dy}`);
    }
  }
}
for (const k of _ringPts) {
  const [dx, dy] = k.split(',').map(Number);
  let zone = 'st_ring';
  if (Math.abs(dy) >= Math.abs(dx) * 2.2) zone = dy < 0 ? 'st_north' : 'st_south';
  else if (Math.abs(dx) >= Math.abs(dy) * 2.2) zone = dx < 0 ? 'st_west' : 'st_east';
  else if (dx < 0 && dy < 0) zone = 'st_nw';
  else if (dx > 0 && dy < 0) zone = 'st_ne';
  else if (dx < 0 && dy > 0) zone = 'st_sw';
  else zone = 'st_se';
  addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, zone);
}

// 2x5 (max 2 tiles deep, 5 wide) cardinal docking bays at all 4 axes
for (let dx = -2; dx <= 2; dx++) {
  for (let dy = -13; dy <= -12; dy++) addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, 'st_north');
  for (let dy =  12; dy <=  13; dy++) addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, 'st_south');
}
for (let dy = -2; dy <= 2; dy++) {
  for (let dx = -13; dx <= -12; dx++) addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, 'st_west');
  for (let dx =  12; dx <=  13; dx++) addOakhavenTile(OAKHAVEN_HUB_CENTER.c + dx, OAKHAVEN_HUB_CENTER.r + dy, 'st_east');
}

// Named zone rects for door rendering & room labels
const OAKHAVEN_GRID = {
  st_collar:  { c: 8,  r:  4, w: 1, h: 2, label: 'COLLAR' },
  st_north:   { c: 6,  r:  6, w: 5, h: 2, label: 'NORTH DOCK' },
  st_hub:     { c: 6,  r: 17, w: 5, h: 5, label: 'CORE HUB' },
  st_spoke_n: { c: 8,  r:  8, w: 1, h: 9, label: '' },
  st_spoke_s: { c: 8,  r: 22, w: 1, h: 9, label: '' },
  st_spoke_w: { c: -3, r: 19, w: 9, h: 1, label: '' },
  st_spoke_e: { c: 11, r: 19, w: 9, h: 1, label: '' },
  st_west:    { c: -5, r: 17, w: 2, h: 5, label: 'WEST DOCK' },
  st_east:    { c: 20, r: 17, w: 2, h: 5, label: 'EAST DOCK' },
  st_south:   { c: 6,  r: 31, w: 5, h: 2, label: 'SOUTH DOCK' }
};
const OAKHAVEN_ATRIUMS = [];
const OAKHAVEN_NORM_BOUNDS = Object.fromEntries(
  Object.entries(OAKHAVEN_GRID).map(([k, g]) => [k, gridRectToNorm(g)])
);
const OAKHAVEN_DOORS = [
  // Ship-faction airlock seam doors
  { id: 'shields_airlock', a: 'shields',    b: 'airlock',    dir: 'v', tx: 8,    ty: 2.5,  faction: 'ship' },
  { id: 'nav_airlock',     a: 'nav',        b: 'airlock',    dir: 'h', tx: 8.5,  ty: 2,    faction: 'ship' },
  { id: 'airlock_collar',  a: 'airlock',    b: 'st_collar',  dir: 'h', tx: 8.5,  ty: 4,    faction: 'ship', isAirlock: true },
  // Station-faction bulkhead doors (NOT protected by ship Friendly Fire toggle!)
  { id: 'collar_ring',     a: 'st_collar',  b: 'st_north',   dir: 'h', tx: 8.5,  ty: 6,    faction: 'station', isCollarInner: true },
  { id: 'bay_spoke_n',     a: 'st_north',   b: 'st_spoke_n', dir: 'h', tx: 8.5,  ty: 8,    faction: 'station' },
  { id: 'bay_spoke_s',     a: 'st_spoke_s', b: 'st_south',   dir: 'h', tx: 8.5,  ty: 31,   faction: 'station' },
  { id: 'bay_spoke_w',     a: 'st_west',    b: 'st_spoke_w', dir: 'v', tx: -3,   ty: 19.5, faction: 'station' },
  { id: 'bay_spoke_e',     a: 'st_spoke_e', b: 'st_east',    dir: 'v', tx: 20,   ty: 19.5, faction: 'station' },
  { id: 'hub_north',       a: 'st_spoke_n', b: 'st_hub',     dir: 'h', tx: 8.5,  ty: 17,   faction: 'station' },
  { id: 'hub_south',       a: 'st_hub',     b: 'st_spoke_s', dir: 'h', tx: 8.5,  ty: 22,   faction: 'station' },
  { id: 'hub_west',        a: 'st_spoke_w', b: 'st_hub',     dir: 'v', tx: 6,    ty: 19.5, faction: 'station' },
  { id: 'hub_east',        a: 'st_hub',     b: 'st_spoke_e', dir: 'v', tx: 11,   ty: 19.5, faction: 'station' },
  // Station bay-to-ring side doors flanking all four 2x5 docking bays
  { id: 'north_ring_w',    a: 'st_nw',      b: 'st_north',   dir: 'v', tx: 6,    ty: 7.5,  faction: 'station', standalone: true },
  { id: 'north_ring_e',    a: 'st_north',   b: 'st_ne',      dir: 'v', tx: 11,   ty: 7.5,  faction: 'station', standalone: true },
  { id: 'south_ring_w',    a: 'st_sw',      b: 'st_south',   dir: 'v', tx: 6,    ty: 31.5, faction: 'station', standalone: true },
  { id: 'south_ring_e',    a: 'st_south',   b: 'st_se',      dir: 'v', tx: 11,   ty: 31.5, faction: 'station', standalone: true },
  { id: 'west_ring_n',     a: 'st_nw',      b: 'st_west',    dir: 'h', tx: -3.5, ty: 17,   faction: 'station', standalone: true },
  { id: 'west_ring_s',     a: 'st_west',    b: 'st_sw',      dir: 'h', tx: -3.5, ty: 22,   faction: 'station', standalone: true },
  { id: 'east_ring_n',     a: 'st_ne',      b: 'st_east',    dir: 'h', tx: 20.5, ty: 17,   faction: 'station', standalone: true },
  { id: 'east_ring_s',     a: 'st_east',    b: 'st_se',      dir: 'h', tx: 20.5, ty: 22,   faction: 'station', standalone: true }
];

// Exact world-space coordinates for ALL 4 symmetric docking ports (north/east/south/west)
const _airLocalX = (SHIP_GRID.originX + 8.5 * SHIP_GRID.tileW) - 0.50;
const _airLocalY = ((SHIP_GRID.originY + 4.0 * SHIP_GRID.tileH) - 0.52) * SHIP_ASPECT;
const _portDistFromHub = 15.5 * SHIP_GRID.tileW;
const OAKHAVEN_WORLD_CENTER = {
  x: _airLocalX,
  y: _airLocalY + _portDistFromHub
};
const OAKHAVEN_DOCK_PORTS = [
  { id: 'north', heading: 0 },
  { id: 'east',  heading: Math.PI * 0.5 },
  { id: 'south', heading: Math.PI },
  { id: 'west',  heading: -Math.PI * 0.5 }
].map(({ id, heading }) => {
  const cH = Math.cos(heading);
  const sH = Math.sin(heading);
  const portX = OAKHAVEN_WORLD_CENTER.x + sH * _portDistFromHub;
  const portY = OAKHAVEN_WORLD_CENTER.y - cH * _portDistFromHub;
  const rAx = _airLocalX * cH - _airLocalY * sH;
  const rAy = _airLocalX * sH + _airLocalY * cH;
  return {
    id,
    heading,
    portX,
    portY,
    shipX: portX - rAx,
    shipY: portY - rAy
  };
});

// 9 bulkhead doors each centered within a single shared tile edge (non-integer .5 along the wall)
const DOOR_GRID_DEFS = [
  { id: 'galley_sensors',  a: 'galley',  b: 'sensors', dir: 'v', tx: 3,   ty: 1.5 },
  { id: 'sensors_nav',     a: 'sensors', b: 'nav',     dir: 'v', tx: 6,   ty: 1.5 },
  { id: 'engines_reactor', a: 'engines', b: 'reactor', dir: 'v', tx: 2,   ty: 2.5 },
  { id: 'reactor_weapons', a: 'reactor', b: 'weapons', dir: 'v', tx: 4,   ty: 2.5 },
  { id: 'weapons_shields', a: 'weapons', b: 'shields', dir: 'v', tx: 6,   ty: 2.5 },
  { id: 'galley_engines',  a: 'galley',  b: 'engines', dir: 'h', tx: 1.5, ty: 2 },
  { id: 'sensors_reactor', a: 'sensors', b: 'reactor', dir: 'h', tx: 3.5, ty: 2 },
  { id: 'sensors_weapons', a: 'sensors', b: 'weapons', dir: 'h', tx: 4.5, ty: 2 },
  { id: 'nav_shields',     a: 'nav',     b: 'shields', dir: 'h', tx: 6.5, ty: 2 }
];

/* ---------- INTERACTABLE PHYSICAL SHIP PROPS (stations & machinery on the 9x4 grid) ---------- */
// Rooms are pure open space; systems attach to physical solid objects placed against outer walls
// so central corridors and all 9 doorways remain completely unobstructed.
const CREW_COLLISION_RADIUS_TILES = 0.14;
const SHIP_PROPS = [
  { id: 'nav',     room: 'nav',     station: 'nav',     label: 'Helm',    tx: 8.58, ty: 0.72, w: 0.64, h: 0.92, solid: true, interactRadius: 1.05 },
  { id: 'sensors', room: 'sensors', station: 'sensors', label: 'Sensors', tx: 4.50, ty: 0.34, w: 1.50, h: 0.52, solid: true, interactRadius: 1.05 },
  { id: 'engines', room: 'engines', station: 'engines', label: 'Engines', tx: 0.38, ty: 3.12, w: 0.58, h: 1.18, solid: true, interactRadius: 1.05 },
  { id: 'reactor', room: 'reactor', station: 'reactor', label: 'Reactor', tx: 3.00, ty: 3.52, w: 0.96, h: 0.76, solid: true, interactRadius: 1.05 },
  { id: 'weapons', room: 'weapons', station: 'weapons', label: 'Weapons', tx: 5.00, ty: 3.54, w: 1.06, h: 0.68, solid: true, interactRadius: 1.05 },
  { id: 'shields',      room: 'shields', station: 'shields', label: 'Shields', tx: 7.05, ty: 3.54, w: 1.06, h: 0.68, solid: true, interactRadius: 1.05 },
  { id: 'cargo_crate',  room: 'galley',  station: 'cargo',   label: 'Storage', tx: 0.58, ty: 0.48, w: 0.88, h: 0.62, solid: true, interactRadius: 1.05 },
  { id: 'medbay',       room: 'galley',  station: 'medbay',  label: 'Clone Bay', tx: 1.96, ty: 0.44, w: 1.16, h: 0.62, solid: true, interactRadius: 1.10 },
  { id: 'airlock_ctrl',     room: 'airlock', station: 'airlock', label: 'Airlock', tx: 8.82, ty: 3.10, w: 0.30, h: 0.54, solid: false, interactRadius: 1.15 },
  { id: 'airlock_ctrl_ext', room: 'shields', station: 'airlock', label: 'Airlock', tx: 7.78, ty: 3.00, w: 0.30, h: 0.54, solid: false, interactRadius: 1.05 }
];

// Solid interior props inside Oakhaven Station's 5x5 Core Hub (exact visual tile sizes)
const OAKHAVEN_PROPS = [
  { id: 'oakhaven_kiosk',       label: 'Kiosk',          tx: 8.5, ty: 19.5, w: 0.53, h: 0.53, solid: true, isStationProp: true },
  { id: 'oakhaven_turret_ctrl', label: 'Turret Control', tx: 7.1, ty: 18.1, w: 0.50, h: 0.50, solid: true, isStationProp: true }
];

/* ---------- PARTICLE CAP ---------- */
const MAX_PARTICLES = 400;

/* ---------- TURRET GEOMETRY CONSTANTS ---------- */
const TURRET_PIVOT_FRAC_X = 0.56;     // sx + shipW * 0.56 (+0.06 shipW forward of shipCx)
const TURRET_PIVOT_FRAC_Y = 0.52;     // sy + shipH * 0.52 (aligned with shipCy)
const TURRET_BARREL_START_H = 0.01;   // barrel root offset from pivot in shipH units
const TURRET_BARREL_LEN_H = 0.145;    // unrecoiled barrel length in shipH units
const TURRET_BARREL_OFF_H = 0.022;    // half-spacing of twin barrels in shipH units
const TURRET_ASPECT_FALLBACK = 0.455128; // 355 / 780 uniform ship aspect ratio

/* ---------- CREW RACES (pure data, Node/multiplayer-compatible) ---------- */
const RACES = {
  human: {
    id: 'human',
    name: 'Human',
    speedMult: 1.0,
    ignorePropCollisions: false,
    ionVulnerable: false,
    contactDamagePerSec: 0,
    blasterDmgMult: 1.0,
    tagline: 'Balanced crew'
  },
  android: {
    id: 'android',
    name: 'Android',
    speedMult: 1.0,
    ignorePropCollisions: false,
    ionVulnerable: true,
    contactDamagePerSec: 0,
    blasterDmgMult: 1.0,
    tagline: 'Takes damage from ion weapons'
  },
  ooze: {
    id: 'ooze',
    name: 'Ooze',
    speedMult: 0.62,
    ignorePropCollisions: true,
    ionVulnerable: false,
    contactDamagePerSec: 18,
    blasterDmgMult: 1.0,
    tagline: 'Passes through consoles · slower · passive contact dmg'
  },
  basalt: {
    id: 'basalt',
    name: 'Basalt',
    speedMult: 0.78,
    ignorePropCollisions: false,
    ionVulnerable: false,
    contactDamagePerSec: 0,
    blasterDmgMult: 0.5,
    maxHpMult: 1.5,
    tagline: 'Heavy rock tank · slower · halves blaster dmg'
  },
  chitin: {
    id: 'chitin',
    name: 'Chitin',
    speedMult: 1.25,
    ignorePropCollisions: false,
    ionVulnerable: false,
    contactDamagePerSec: 0,
    blasterDmgMult: 1.15,
    maxHpMult: 0.85,
    meleeDmgMult: 1.5,
    tagline: 'Fast bug · menacing jaws · stronger melee'
  },
  flora: {
    id: 'flora',
    name: 'Flora',
    speedMult: 1.0,
    ignorePropCollisions: false,
    ionVulnerable: false,
    fireVulnerable: true,
    fireDmgMult: 1.5,
    contactDamagePerSec: 0,
    blasterDmgMult: 1.0,
    tagline: 'Vine-woven · takes +50% fire dmg'
  }
};

/* ---------- RACE SKIN SWATCHES (pure data, Node-compatible) ---------- */
const RACE_SKINS = {
  human: [
    { name: 'Amber',   body: '#f2b45a', arm: '#e3a246', visor: '#1b3140' },
    { name: 'Crimson', body: '#d94848', arm: '#be3a3a', visor: '#1f2838' },
    { name: 'Cobalt',  body: '#3b82d6', arm: '#2f6cb8', visor: '#102438' },
    { name: 'Emerald', body: '#3ca36e', arm: '#2e8a59', visor: '#102b24' },
    { name: 'Gold',    body: '#e6c84f', arm: '#ccb03a', visor: '#242938' },
    { name: 'Violet',  body: '#8b5cd6', arm: '#7247ba', visor: '#1a1630' },
    { name: 'Black',   body: '#2c3038', arm: '#20242b', visor: '#101d28' }
  ],
  android: [
    { name: 'Cyan',     body: '#8b9ab0', head: '#b4c2d4', visor: '#7ee8ff', core: '#e6fbff', trim: '#c98a4a' },
    { name: 'Volt Blue',body: '#6e84ad', head: '#9eb6db', visor: '#3fa9ff', core: '#d9f0ff', trim: '#7fa7d9' },
    { name: 'Lime',     body: '#768f84', head: '#a4bfb2', visor: '#8cff47', core: '#efffd6', trim: '#8cc468' },
    { name: 'Plasma',   body: '#8f7d99', head: '#baa7c4', visor: '#ff5ed2', core: '#ffe0f6', trim: '#cf7db8' },
    { name: 'Arc',      body: '#8c8378', head: '#bfb3a4', visor: '#ff9638', core: '#ffebd6', trim: '#d98f4a' },
    { name: 'White-Gold',body: '#aeb5bf', head: '#d8dde6', visor: '#ffe07d', core: '#fff9e0', trim: '#e0be6e' }
  ],
  ooze: [
    { name: 'Neon Mint',    body: 'rgba(63, 217, 155, 0.80)',  arm: 'rgba(92, 232, 174, 0.86)',  nuc: 'rgba(218, 255, 210, 0.92)', glow: 'rgba(116, 240, 184, 0.55)', outline: '#0e3d2c', swatch: '#3fd99b' },
    { name: 'Neon Lime',    body: 'rgba(148, 255, 66, 0.82)',  arm: 'rgba(176, 255, 107, 0.86)', nuc: 'rgba(240, 255, 204, 0.92)', glow: 'rgba(166, 255, 92, 0.55)',  outline: '#233d0c', swatch: '#94ff42' },
    { name: 'Hot Magenta',  body: 'rgba(255, 72, 196, 0.82)',  arm: 'rgba(255, 118, 212, 0.86)', nuc: 'rgba(255, 224, 245, 0.92)', glow: 'rgba(255, 102, 208, 0.55)', outline: '#450f34', swatch: '#ff48c4' },
    { name: 'Electric Cyan',body: 'rgba(46, 228, 255, 0.82)',  arm: 'rgba(102, 238, 255, 0.86)', nuc: 'rgba(220, 252, 255, 0.92)', glow: 'rgba(80, 232, 255, 0.55)',  outline: '#0d3642', swatch: '#2ee4ff' },
    { name: 'Acid Yellow',  body: 'rgba(255, 232, 56, 0.84)',  arm: 'rgba(255, 240, 107, 0.88)', nuc: 'rgba(255, 252, 220, 0.92)', glow: 'rgba(255, 234, 82, 0.55)',  outline: '#423808', swatch: '#ffe838' },
    { name: 'Neon Violet',  body: 'rgba(172, 84, 255, 0.82)',  arm: 'rgba(196, 128, 255, 0.86)', nuc: 'rgba(238, 220, 255, 0.92)', glow: 'rgba(184, 108, 255, 0.55)', outline: '#2c1147', swatch: '#ac54ff' }
  ],
  basalt: [
    { name: 'Obsidian',  body: '#4a454a', head: '#625b61', arm: '#534d52', seam: '255, 138, 66', eye: '#ffb84d' },
    { name: 'Granite',   body: '#73767d', head: '#92969e', arm: '#64676e', seam: '255, 194, 112', eye: '#ffe08a' },
    { name: 'Sandstone', body: '#8c6f52', head: '#ab8c6d', arm: '#785d44', seam: '255, 174, 82', eye: '#ffd278' },
    { name: 'Slate Blue',body: '#44546b', head: '#5d708c', arm: '#3a485c', seam: '112, 212, 255', eye: '#9ee6ff' },
    { name: 'Copper Ore',body: '#594a44', head: '#756159', arm: '#4c3f3a', seam: '110, 224, 190', eye: '#8cf0d4' },
    { name: 'Ruby Magma',body: '#4f383c', head: '#6b4d52', arm: '#422e31', seam: '255, 92, 112', eye: '#ff96a3' }
  ],
  chitin: [
    { name: 'Russet',    body: '#b36139', head: '#c47244', abd: '#733822', leg: '#7a3e26', jaw: '#3b1d12', stripe: '217, 148, 88' },
    { name: 'Black Ant', body: '#363338', head: '#48444a', abd: '#242226', leg: '#2e2b30', jaw: '#19171a', stripe: '122, 116, 128' },
    { name: 'Amber Ant', body: '#bf8736', head: '#d49d4a', abd: '#875b1f', leg: '#916424', jaw: '#4f320e', stripe: '240, 200, 120' },
    { name: 'Fire Red',  body: '#b53a30', head: '#cc4b41', abd: '#78211a', leg: '#852820', jaw: '#40100c', stripe: '242, 128, 104' },
    { name: 'Ochre',     body: '#9c7d3c', head: '#b5944e', abd: '#695222', leg: '#735a28', jaw: '#382a10', stripe: '222, 196, 126' },
    { name: 'Deep Plum', body: '#6e3a59', head: '#874c6e', abd: '#472137', leg: '#522941', jaw: '#2b1020', stripe: '186, 118, 158' }
  ],
  flora: [
    { name: 'Moss Vine',    body: '#4fa346', vine: '#2e6b2c', leaf: '#7fd65c', eye: '#f2ff9e', outline: '#142b14' },
    { name: 'Emerald Fern', body: '#2ea86f', vine: '#1a6644', leaf: '#6ee8a8', eye: '#e2ffcf', outline: '#0e291d' },
    { name: 'Jade Creeper', body: '#3c9178', vine: '#215948', leaf: '#78cfb4', eye: '#e0fff6', outline: '#0f2620' },
    { name: 'Autumn Ivy',   body: '#b87635', vine: '#734219', leaf: '#e8a84a', eye: '#fff0a6', outline: '#2e1a0a' },
    { name: 'Teal Kelp',    body: '#2c8a91', vine: '#175257', leaf: '#63d0d9', eye: '#d6fcff', outline: '#0c2629' },
    { name: 'Blossom Vine', body: '#5a9c4b', vine: '#34612b', leaf: '#ff96c2', eye: '#fff0f7', outline: '#182b15' }
  ]
};

/* ---------- PLAYER INVENTORY & ITEM DEFINITIONS (Node-compatible) ---------- */
const INVENTORY_CONFIG = {
  hotbarSize: 4,
  bagCols: 4,
  bagRows: 3
};

const ITEM_DEFS = {
  blaster: {
    id: 'blaster',
    name: 'Pulse Blaster',
    kind: 'Weapon',
    stackable: false,
    maxStack: 1,
    desc: 'Compact sidearm for close-quarters defense. Press Q or 1 to draw/holster.'
  },
  wrench: {
    id: 'wrench',
    name: 'Deck Wrench',
    kind: 'Tool',
    stackable: false,
    maxStack: 1,
    desc: 'Hold left-click near worn consoles or damaged doors to repair them.'
  },
  parts: {
    id: 'parts',
    name: 'Repair Parts',
    kind: 'Material',
    stackable: true,
    maxStack: 99,
    desc: 'Spare relays and bulkhead patches. Live-synced with the ship repair reserve.'
  },
  injector: {
    id: 'injector',
    name: 'Med Injector',
    kind: 'Consumable',
    stackable: true,
    maxStack: 5,
    desc: 'Emergency stimpack. Left-click while equipped to restore +45 HP.'
  }
};

/* ---------- CAMERA ZOOM CONSTANTS ---------- */
const ZOOM_MIN = CONFIG.zoomMin;
const ZOOM_MAX = CONFIG.zoomMax;
const ZOOM_STEP = CONFIG.zoomStep;

/* ---------- MULTIPLAYER SERVER CONFIG (Node-compatible) ---------- */
// Once deployed to Render/Railway/Fly.io, paste your permanent https:// URL here.
// Leave empty ('') until then; players can also pick "Custom" in the Co-op panel.
const ONLINE_SERVER_URL = 'https://spacegame-sj7r.onrender.com';
const PROTOCOL_VERSION = 1; // Bump when network messages/simulation change incompatibly

export {
  ONLINE_SERVER_URL,
  PROTOCOL_VERSION,
  CONFIG,
  BASE_POWER_BUDGET,
  MAX_SYS_PIPS,
  CRUISE_LINES,
  RELIEF_LINES,
  sysKeys,
  DOOR_APRON,
  SHIP_ASPECT,
  SHIP_GRID,
  ROOM_GRID,
  OAKHAVEN_DOCK_RADIUS_WORLD,
  OAKHAVEN_CENTER_TILE,
  OAKHAVEN_RING_OUTER_TILES,
  OAKHAVEN_RING_INNER_TILES,
  OAKHAVEN_HUB_CENTER,
  OAKHAVEN_TILES,
  OAKHAVEN_TILE_MAP,
  OAKHAVEN_TILE_SET,
  OAKHAVEN_WORLD_CENTER,
  OAKHAVEN_DOCK_PORTS,
  OAKHAVEN_GRID,
  OAKHAVEN_ATRIUMS,
  OAKHAVEN_NORM_BOUNDS,
  OAKHAVEN_DOORS,
  ROOM_NORM_BOUNDS,
  ROOM_STAND_NORM,
  DOOR_GRID_DEFS,
  CREW_COLLISION_RADIUS_TILES,
  SHIP_PROPS,
  OAKHAVEN_PROPS,
  MAX_PARTICLES,
  TURRET_PIVOT_FRAC_X,
  TURRET_PIVOT_FRAC_Y,
  TURRET_BARREL_START_H,
  TURRET_BARREL_LEN_H,
  TURRET_BARREL_OFF_H,
  TURRET_ASPECT_FALLBACK,
  RACES,
  RACE_SKINS,
  INVENTORY_CONFIG,
  ITEM_DEFS,
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEP
};