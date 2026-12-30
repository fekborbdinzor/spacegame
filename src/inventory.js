// Player inventory state helpers, inline SVG item icons, and DOM sync.
import { CONFIG, INVENTORY_CONFIG, ITEM_DEFS } from './config.js';
import { AudioEngine } from './audio.js';
import { state } from './state.js';

const ITEM_SVGS = {
  blaster: `<svg viewBox="0 0 28 28" aria-hidden="true">
    <path d="M5 12 H21 V16 H13 L11 22 H7.5 L9.2 16 H5 Z" fill="#d49b54" stroke="#141922" stroke-width="1.6" stroke-linejoin="round"/>
    <rect x="19" y="12.6" width="5" height="2.8" rx="1" fill="#58c0ae" stroke="#141922" stroke-width="1.1"/>
    <rect x="7" y="13.2" width="8" height="1.8" rx="0.8" fill="#f7e2b5"/>
    <circle cx="24" cy="14" r="1.4" fill="#9ef0e4"/>
  </svg>`,
  wrench: `<svg viewBox="0 0 28 28" aria-hidden="true">
    <path d="M9.5 19.5 L18.5 10.5" stroke="#d49b54" stroke-width="4" stroke-linecap="round"/>
    <path d="M16.5 8.5 A4.5 4.5 0 1 1 21 13 L19 11 L17 13 L15 11 Z" fill="#b8c2d4" stroke="#141922" stroke-width="1.2" stroke-linejoin="round"/>
    <circle cx="8.5" cy="20.5" r="3" fill="#b8c2d4" stroke="#141922" stroke-width="1.2"/>
    <circle cx="8.5" cy="20.5" r="1.1" fill="#161b26"/>
  </svg>`,
  parts: `<svg viewBox="0 0 28 28" aria-hidden="true">
    <rect x="6" y="9" width="16" height="13" rx="2.5" fill="#4f5f78" stroke="#141922" stroke-width="1.5"/>
    <path d="M10 9 V6.8 A1.8 1.8 0 0 1 11.8 5 H16.2 A1.8 1.8 0 0 1 18 6.8 V9" fill="none" stroke="#d49b54" stroke-width="1.8"/>
    <rect x="6" y="14" width="16" height="2" fill="#d49b54"/>
    <circle cx="14" cy="15" r="2.1" fill="#58c0ae" stroke="#141922" stroke-width="1"/>
  </svg>`,
  injector: `<svg viewBox="0 0 28 28" aria-hidden="true">
    <line x1="7" y1="21" x2="11" y2="17" stroke="#b8c2d4" stroke-width="2" stroke-linecap="round"/>
    <rect x="10.5" y="10" width="9" height="8" rx="2" transform="rotate(-45 15 14)" fill="#e8edf5" stroke="#141922" stroke-width="1.4"/>
    <rect x="12.2" y="11.6" width="5.5" height="4.8" rx="1" transform="rotate(-45 15 14)" fill="#4be3a6"/>
    <rect x="18.5" y="6.8" width="3.5" height="5" rx="1" transform="rotate(-45 20 9)" fill="#d49b54" stroke="#141922" stroke-width="1.1"/>
  </svg>`
};

function makeInitialInventory() {
  const bagSize = INVENTORY_CONFIG.bagCols * INVENTORY_CONFIG.bagRows;
  const hotbar = Array(INVENTORY_CONFIG.hotbarSize).fill(null);
  const bag = Array(bagSize).fill(null);
  hotbar[0] = { id: 'blaster', qty: 1 };
  hotbar[1] = { id: 'wrench', qty: 1 };
  hotbar[2] = { id: 'injector', qty: 1 };
  bag[0] = { id: 'parts', qty: CONFIG.startingComponents };
  return {
    open: false,
    activeHotbarIndex: null,
    lastHotbarIndex: 0,
    selected: null, // { area: 'hotbar' | 'bag', index: number }
    hotbar,
    bag
  };
}

function getSlotArray(area) {
  if (!state || !state.inventory) return null;
  return area === 'hotbar' ? state.inventory.hotbar : state.inventory.bag;
}

function getDisplayQty(slot) {
  if (!slot) return 0;
  if (slot.id === 'parts' && state) return Math.max(0, Number(state.components) || 0);
  return Math.max(1, Number(slot.qty) || 1);
}

function getEquippedItem() {
  if (!state || !state.inventory) return null;
  const idx = state.inventory.activeHotbarIndex;
  if (idx === null || idx === undefined) return null;
  const slot = state.inventory.hotbar[idx];
  if (!slot || !ITEM_DEFS[slot.id]) return null;
  return { id: slot.id, qty: getDisplayQty(slot), index: idx, def: ITEM_DEFS[slot.id] };
}

function toggleInventoryOpen(forceState) {
  if (!state || !state.inventory) return;
  const next = typeof forceState === 'boolean' ? forceState : !state.inventory.open;
  if (state.inventory.open === next) return;
  state.inventory.open = next;
  if (!next) state.inventory.selected = null;
  AudioEngine.playClick();
  syncInventoryUI();
}

function selectHotbarSlot(idx) {
  if (!state || !state.inventory) return;
  if (idx < 0 || idx >= state.inventory.hotbar.length) return;
  const inv = state.inventory;
  if (inv.activeHotbarIndex === idx) {
    inv.activeHotbarIndex = null;
    AudioEngine.playTone(250, 0.055, 'triangle', 0.05, 190);
  } else {
    inv.activeHotbarIndex = idx;
    if (inv.hotbar[idx]) inv.lastHotbarIndex = idx;
    const item = inv.hotbar[idx];
    if (item && item.id === 'blaster') {
      AudioEngine.playTone(360, 0.07, 'triangle', 0.07, 540);
    } else {
      AudioEngine.playTone(320, 0.055, 'triangle', 0.05, 410);
    }
  }
  syncInventoryUI();
}

function quickSwapHolster() {
  if (!state || !state.inventory) return;
  const inv = state.inventory;
  if (inv.activeHotbarIndex !== null && inv.activeHotbarIndex !== undefined) {
    if (inv.hotbar[inv.activeHotbarIndex]) {
      inv.lastHotbarIndex = inv.activeHotbarIndex;
    }
    inv.activeHotbarIndex = null;
    AudioEngine.playTone(240, 0.055, 'triangle', 0.05, 175);
  } else {
    let target = inv.lastHotbarIndex ?? 0;
    if (!inv.hotbar[target]) {
      const firstFilled = inv.hotbar.findIndex(s => !!s);
      if (firstFilled >= 0) target = firstFilled;
    }
    if (!inv.hotbar[target]) return;
    inv.activeHotbarIndex = target;
    inv.lastHotbarIndex = target;
    const item = inv.hotbar[target];
    if (item && item.id === 'blaster') {
      AudioEngine.playTone(360, 0.07, 'triangle', 0.07, 540);
    } else {
      AudioEngine.playTone(320, 0.055, 'triangle', 0.05, 410);
    }
  }
  syncInventoryUI();
}

function handleInventorySlotClick(area, index) {
  if (!state || !state.inventory) return;
  const inv = state.inventory;
  const arr = getSlotArray(area);
  if (!arr || index < 0 || index >= arr.length) return;

  if (!inv.selected) {
    if (!arr[index]) return;
    inv.selected = { area, index };
    AudioEngine.playClick();
    syncInventoryUI();
    return;
  }

  // Clicking the already-selected slot deselects it
  if (inv.selected.area === area && inv.selected.index === index) {
    inv.selected = null;
    AudioEngine.playClick();
    syncInventoryUI();
    return;
  }

  // Swap selected slot with clicked slot
  const srcArr = getSlotArray(inv.selected.area);
  const srcIdx = inv.selected.index;
  const srcItem = srcArr[srcIdx];
  const dstItem = arr[index];
  srcArr[srcIdx] = dstItem;
  arr[index] = srcItem;

  // Keep equipped slot tracking the active item cleanly
  if (inv.selected.area === 'hotbar' && inv.activeHotbarIndex === srcIdx && area === 'hotbar') {
    inv.activeHotbarIndex = index;
    inv.lastHotbarIndex = index;
  } else if (area === 'hotbar' && inv.activeHotbarIndex === index && inv.selected.area === 'hotbar') {
    inv.activeHotbarIndex = srcIdx;
    inv.lastHotbarIndex = srcIdx;
  } else if (inv.selected.area === 'hotbar' && inv.activeHotbarIndex === srcIdx && !srcArr[srcIdx]) {
    inv.activeHotbarIndex = null;
  } else if (area === 'hotbar' && inv.activeHotbarIndex === index && !arr[index]) {
    inv.activeHotbarIndex = null;
  }

  inv.selected = arr[index] ? { area, index } : null;
  AudioEngine.playTone(430, 0.05, 'triangle', 0.05, 510);
  syncInventoryUI();
}

function quickTransferSlot(area, index) {
  if (!state || !state.inventory) return;
  const inv = state.inventory;
  const srcArr = getSlotArray(area);
  if (!srcArr || !srcArr[index]) return;
  const dstArea = area === 'hotbar' ? 'bag' : 'hotbar';
  const dstArr = getSlotArray(dstArea);
  const emptyIdx = dstArr.findIndex(s => !s);
  if (emptyIdx < 0) return;
  dstArr[emptyIdx] = srcArr[index];
  srcArr[index] = null;
  if (area === 'hotbar' && inv.activeHotbarIndex === index) {
    inv.activeHotbarIndex = null;
  }
  inv.selected = { area: dstArea, index: emptyIdx };
  AudioEngine.playTone(430, 0.05, 'triangle', 0.05, 520);
  syncInventoryUI();
}

function renderSlotMarkup(slot, opts = {}) {
  const { keyHint = '', showQty = true } = opts;
  const hintHtml = keyHint ? `<span class="inv-key">${keyHint}</span>` : '';
  if (!slot || !ITEM_DEFS[slot.id]) {
    return `${hintHtml}<span class="inv-empty-dot"></span>`;
  }
  const def = ITEM_DEFS[slot.id];
  const qty = getDisplayQty(slot);
  const qtyHtml = (showQty && (def.stackable || qty > 1))
    ? `<span class="inv-qty">${qty}</span>`
    : '';
  const icon = ITEM_SVGS[slot.id] || '';
  return `${hintHtml}<span class="inv-icon">${icon}</span>${qtyHtml}`;
}

let lastHudSig = '';
let lastDrawerSig = '';
let lastDetailSig = '';

function buildSlotSignature(slots, activeIdx, selectedArea, selectedIdx) {
  let sig = `a:${activeIdx ?? -1}|s:${selectedArea || ''}:${selectedIdx ?? -1}|`;
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    sig += sl ? `${sl.id}:${getDisplayQty(sl)},` : '-,';
  }
  return sig;
}

function countItemInInventory(id) {
  if (!state || !state.inventory) return 0;
  if (id === 'parts') return Math.max(0, Number(state.components) || 0);
  let total = 0;
  for (const arr of [state.inventory.hotbar, state.inventory.bag]) {
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].id === id) total += Math.max(1, Number(arr[i].qty) || 1);
    }
  }
  return total;
}

function addItemToInventory(id, qty = 1) {
  if (!state || !state.inventory || !ITEM_DEFS[id] || qty <= 0) return false;
  if (id === 'parts') {
    state.components = Math.max(0, (Number(state.components) || 0) + qty);
    syncInventoryUI();
    return true;
  }
  const def = ITEM_DEFS[id];
  const maxS = Number(def.maxStack) || 1;
  let remaining = qty;
  for (const arr of [state.inventory.hotbar, state.inventory.bag]) {
    for (let i = 0; i < arr.length && remaining > 0; i++) {
      if (arr[i] && arr[i].id === id && arr[i].qty < maxS) {
        const take = Math.min(remaining, maxS - arr[i].qty);
        arr[i].qty += take;
        remaining -= take;
      }
    }
  }
  for (const arr of [state.inventory.hotbar, state.inventory.bag]) {
    for (let i = 0; i < arr.length && remaining > 0; i++) {
      if (!arr[i]) {
        const take = Math.min(remaining, maxS);
        arr[i] = { id, qty: take };
        remaining -= take;
      }
    }
  }
  syncInventoryUI();
  return remaining < qty;
}

function removeItemFromInventory(id, qty = 1) {
  if (!state || !state.inventory || qty <= 0) return false;
  if (id === 'parts') {
    if ((Number(state.components) || 0) < qty) return false;
    state.components -= qty;
    syncInventoryUI();
    return true;
  }
  if (countItemInInventory(id) < qty) return false;
  let rem = qty;
  const inv = state.inventory;
  for (const arr of [inv.hotbar, inv.bag]) {
    for (let i = 0; i < arr.length && rem > 0; i++) {
      if (arr[i] && arr[i].id === id) {
        const take = Math.min(rem, arr[i].qty || 1);
        arr[i].qty = (arr[i].qty || 1) - take;
        rem -= take;
        if (arr[i].qty <= 0) {
          arr[i] = null;
          if (arr === inv.hotbar && inv.activeHotbarIndex === i) inv.activeHotbarIndex = null;
        }
      }
    }
  }
  syncInventoryUI();
  return true;
}

function isInjectorActiveOnDeck() {
  if (!state || state.mode !== 'playing' || state.stationed || state.mapMode) return false;
  const eq = getEquippedItem();
  return !!(eq && eq.id === 'injector');
}

function useEquippedInjector() {
  if (!isInjectorActiveOnDeck() || !state || !state.crew) return false;
  const c = state.crew;
  if ((Number(c.respawnTimer) || 0) > 0) return false;
  const maxHp = Math.max(1, Number(c.maxHp) || 100);
  if ((Number(c.hp) ?? maxHp) >= maxHp - 0.1) {
    AudioEngine.playTone(180, 0.06, 'triangle', 0.06, 150);
    return false;
  }
  if (!removeItemFromInventory('injector', 1)) return false;
  const heal = Number(CONFIG.medInjectorHeal) || 45;
  c.hp = Math.min(maxHp, (Number(c.hp) ?? 0) + heal);
  AudioEngine.playChime([440, 659.25], 0.10, 0.07);
  return true;
}

function syncInventoryUI() {
  const hotbarEl = document.getElementById('hotbar');
  const hotbarSlotsEl = document.getElementById('hotbarSlots');
  const drawerEl = document.getElementById('inventoryDrawer');
  const bagHotbarEl = document.getElementById('invHotbarGrid');
  const bagGridEl = document.getElementById('invBagGrid');
  const detailEl = document.getElementById('invItemDetail');
  const invBtnEl = document.getElementById('invToggleBtn');
  if (!state || !state.inventory) return;
  const inv = state.inventory;

  const showHotbar = state.mode === 'playing' && !state.stationed && !state.mapMode;
  if (hotbarEl) {
    hotbarEl.classList.toggle('hidden', !showHotbar);
  }
  if (invBtnEl) {
    invBtnEl.classList.toggle('active', !!inv.open);
  }
  if (drawerEl) {
    drawerEl.classList.toggle('open', !!inv.open && state.mode === 'playing');
  }

  const selArea = inv.selected ? inv.selected.area : '';
  const selIdx = inv.selected ? inv.selected.index : -1;

  // Render compact HUD hotbar only when its state signature changes (preserves DOM nodes so clicks never drop)
  if (hotbarSlotsEl) {
    const hudSig = buildSlotSignature(inv.hotbar, inv.activeHotbarIndex, '', -1);
    if (hudSig !== lastHudSig || hotbarSlotsEl.childElementCount !== inv.hotbar.length) {
      lastHudSig = hudSig;
      hotbarSlotsEl.innerHTML = '';
      inv.hotbar.forEach((slot, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'inv-slot hud-slot';
        if (inv.activeHotbarIndex === i) btn.classList.add('equipped');
        if (slot && ITEM_DEFS[slot.id]) {
          btn.title = `${ITEM_DEFS[slot.id].name} (${i + 1})`;
          btn.setAttribute('aria-label', `${ITEM_DEFS[slot.id].name}, slot ${i + 1}`);
        } else {
          btn.title = `Empty slot (${i + 1})`;
          btn.setAttribute('aria-label', `Empty slot ${i + 1}`);
        }
        btn.innerHTML = renderSlotMarkup(slot, { keyHint: String(i + 1) });
        btn.addEventListener('click', () => selectHotbarSlot(i));
        hotbarSlotsEl.appendChild(btn);
      });
    }
  }

  if (!inv.open) return;

  const drawerSig = buildSlotSignature(inv.hotbar, inv.activeHotbarIndex, selArea, selIdx) + '|' +
                    buildSlotSignature(inv.bag, -1, selArea, selIdx);
  if (drawerSig !== lastDrawerSig || (bagHotbarEl && bagHotbarEl.childElementCount !== inv.hotbar.length) || (bagGridEl && bagGridEl.childElementCount !== inv.bag.length)) {
    lastDrawerSig = drawerSig;

    // Render expandable drawer hotbar row
    if (bagHotbarEl) {
      bagHotbarEl.innerHTML = '';
      inv.hotbar.forEach((slot, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'inv-slot';
        if (inv.activeHotbarIndex === i) btn.classList.add('equipped');
        if (inv.selected && inv.selected.area === 'hotbar' && inv.selected.index === i) btn.classList.add('selected');
        btn.innerHTML = renderSlotMarkup(slot, { keyHint: String(i + 1) });
        btn.addEventListener('click', () => handleInventorySlotClick('hotbar', i));
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          quickTransferSlot('hotbar', i);
        });
        bagHotbarEl.appendChild(btn);
      });
    }

    // Render backpack grid (4x3 = 12 slots)
    if (bagGridEl) {
      bagGridEl.innerHTML = '';
      inv.bag.forEach((slot, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'inv-slot';
        if (inv.selected && inv.selected.area === 'bag' && inv.selected.index === i) btn.classList.add('selected');
        btn.innerHTML = renderSlotMarkup(slot);
        btn.addEventListener('click', () => handleInventorySlotClick('bag', i));
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          quickTransferSlot('bag', i);
        });
        bagGridEl.appendChild(btn);
      });
    }
  }

  // Render item detail bar only when selection/equipped/qty changes
  if (detailEl) {
    const sel = inv.selected;
    const slot = sel ? getSlotArray(sel.area)?.[sel.index] : (inv.activeHotbarIndex !== null ? inv.hotbar[inv.activeHotbarIndex] : null);
    const detailSig = slot ? `${slot.id}:${getDisplayQty(slot)}` : 'none';
    if (detailSig !== lastDetailSig || !detailEl.innerHTML) {
      lastDetailSig = detailSig;
      if (slot && ITEM_DEFS[slot.id]) {
        const def = ITEM_DEFS[slot.id];
        const qty = getDisplayQty(slot);
        detailEl.innerHTML = `
          <div class="inv-detail-head">
            <span class="inv-detail-name">${def.name}</span>
            <span class="inv-detail-kind">${def.kind}${def.stackable ? ` · ×${qty}` : ''}</span>
          </div>
          <div class="inv-detail-desc">${def.desc}</div>
          <div class="inv-detail-tip">Click another slot to swap · Right-click to move between Hotbar &amp; Bag</div>
        `;
      } else {
        detailEl.innerHTML = `
          <div class="inv-detail-desc muted">Select an item to inspect or swap between your Hotbar and Bag.</div>
          <div class="inv-detail-tip">Tab: Bag · Q: Draw/Holster · 1–4: Quick-Equip</div>
        `;
      }
    }
  }
}

export {
  ITEM_SVGS,
  makeInitialInventory,
  getEquippedItem,
  countItemInInventory,
  addItemToInventory,
  removeItemFromInventory,
  isInjectorActiveOnDeck,
  useEquippedInjector,
  toggleInventoryOpen,
  selectHotbarSlot,
  quickSwapHolster,
  handleInventorySlotClick,
  quickTransferSlot,
  syncInventoryUI
};
