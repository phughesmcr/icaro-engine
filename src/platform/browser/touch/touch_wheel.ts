/// <reference lib="dom" />
// Origin: Icaro
// The weapon wheel on WPN▶

import { HINT_WEAPONS, hintDid } from "./touch_hints.ts";
import type { TouchControl } from "./touch_state.ts";
import { touchArea, touchPort } from "../../ports/touch_port.ts";
import { touch_size } from "./touch_cvars.ts";
import { haptic, touchEls } from "./touch_dom.ts";
import { weaponNextButton } from "./touch_controls.ts";

const WHEEL_HOLD_MS = 300; // a press shorter than this is a tap
const WHEEL_OPEN_MS = 3000; // a wheel a tap left open closes after this
const WHEEL_SLIDE_MIN = 12; // px a finger travels before it picks by sliding
const WHEEL_RING = 92; // px from the wheel centre to a slot centre, at touch_size 1
const WHEEL_SLOT = 54; // px, slot diameter
const WHEEL_INNER = 30; // px, no slot selected closer to the centre than this
const WHEEL_OUTER = 190; // px, nor farther than this
const WHEEL_REACH = WHEEL_RING + WHEEL_SLOT / 2 + 4; // px the ring takes
/** A weapon wheel slot: whether the player has it, and ammo for it */
interface WheelWeapon {
  owned: boolean;
  ammo: boolean;
}
export const WHEEL_NAMES = ["AXE", "SG", "SSG", "NG", "SNG", "GL", "RL", "LG"];
// Slots 1-8: each weapon's item bit (quakedef.h IT_*), and the cl.stats index
// of its ammo (STAT_*), or -1 for none
const WHEEL_ITEM_BITS = [4096, 1, 2, 4, 8, 16, 32, 64];
const WHEEL_AMMO_STATS = [-1, 6, 6, 7, 7, 8, 8, 9];
const wheelWeapons: WheelWeapon[] = [];
for (let i = 0; i < 8; i++) wheelWeapons.push({ owned: false, ammo: false });
export const wheelSlotEls: HTMLElement[] = [];

let wheelTouch = -1; // identifier of the finger on the wheel or WPN▶, or -1
let holdTimer: ReturnType<typeof setTimeout> | 0 = 0;
let openTimer: ReturnType<typeof setTimeout> | 0 = 0;
let wheelOpen = false;
let wheelSelected: number | null = null; // 1-8 or null
let covered = false; // the wheel holds all of this game's weapons
let latched = false; // a tap left it open, no finger on it
let pressedOpen = false; // this press began on a wheel left open
let held = false; // this press has outlasted a tap
let slid = false; // this press has moved far enough to pick
let wheelScale = 1;
const wheelCentre = { x: 0, y: 0 };
const downAt = { x: 0, y: 0 };
// What each slot shows, so the page is written only when it changes
const shownCount = [NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN];
const shownActive: (boolean | null)[] = new Array(8).fill(null);

// WEAPON WHEEL
//
// Web-only: the C has no on-screen weapon picker. Where the wheel holds all the
// game's weapons (GameClient.wheelCoversWeapons), touching WPN▶ opens a
// ring of the ones the player has: sliding to a slot and lifting picks it, and
// a tap leaves the ring open to tap a slot. Elsewhere a tap on WPN▶ sends
// impulse 10 (cycle) and holding it opens the ring, so weapons the ring lacks
// are no harder to reach. A slot sends impulse 1-8 (the C weapon impulses).

/**
 * dx, dy: finger position relative to the wheel centre, in px (y down).
 * Slot 1 is straight up and the slots follow clockwise, 45 degrees apart.
 * Returns 1-8, or null inside the dead zone or beyond outer.
 */
export function touchWheelSlotAt(
  dx: number,
  dy: number,
  inner: number,
  outer: number,
): number | null {
  const d = Math.hypot(dx, dy);
  if (d < inner || d > outer) return null;

  const a = Math.atan2(dx, -dy); // 0 = up, + = clockwise
  let sector = Math.round(a / (Math.PI / 4));
  if (sector < 0) sector += 8;
  return (sector % 8) + 1;
}

/**
 * Fill out[ 0..7 ] (slot - 1) with { owned, ammo } from cl.items and cl.stats.
 * The axe needs no ammo. Mission-pack weapons are not covered.
 */
export function touchWheelWeapons(
  items: number,
  stats: ArrayLike<number>,
  out: WheelWeapon[],
): WheelWeapon[] {
  for (let i = 0; i < 8; i++) {
    out[i].owned = (items & WHEEL_ITEM_BITS[i]) !== 0;
    out[i].ammo = WHEEL_AMMO_STATS[i] < 0 || stats[WHEEL_AMMO_STATS[i]] > 0;
  }

  return out;
}

/**
 * The slot (1-8) under the finger, or null when it is off the ring or the
 * weapon there isn't owned (so releasing there cancels).
 */
export function touchWheelSelect(
  dx: number,
  dy: number,
  inner: number,
  outer: number,
  weapons: readonly WheelWeapon[],
): number | null {
  const slot = touchWheelSlotAt(dx, dy, inner, outer);
  if (slot === null || weapons[slot - 1].owned === false) return null;
  return slot;
}

// Writes what changed since the slots were last drawn
function touchWheelDraw(): void {
  const cl = touchPort.cl;
  if (cl === null) return;
  touchWheelWeapons(cl.items, cl.stats, wheelWeapons);
  const active = cl.stats[10]; // STAT_ACTIVEWEAPON
  for (let i = 0; i < 8; i++) {
    const el = wheelSlotEls[i];
    const { owned, ammo } = wheelWeapons[i];
    const display = owned ? "flex" : "none";
    if (el.style.display !== display) el.style.display = display;
    const opacity = ammo ? "1" : "0.4"; // dim: no ammo
    if (el.style.opacity !== opacity) el.style.opacity = opacity;
    const stat = WHEEL_AMMO_STATS[i];
    const count = stat < 0 ? -1 : cl.stats[stat];
    if (count !== shownCount[i]) {
      shownCount[i] = count;
      el.textContent = count < 0 ?
        WHEEL_NAMES[i] :
        WHEEL_NAMES[i] + "\n" + count;
    }
    // the server sends it as a byte, where the axe's 4096 is 0
    const current = active === WHEEL_ITEM_BITS[i] || (i === 0 && active === 0);
    if (current !== shownActive[i]) {
      shownActive[i] = current;
      el.style.borderColor = current ? "#ffc83c" : "rgba(255, 255, 255, 0.6)";
      el.style.borderWidth = current ? "4px" : "2px";
    }
  }
}

function touchWheelOpen() {
  if (touchEls.wheel === null || weaponNextButton.el === null) return;

  // At touch_size, shrunk if the ring would not fit inside the safe area
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const { insetTop, insetRight, insetBottom, insetLeft } = touchArea;
  const fit = Math.min(
    vw - insetLeft - insetRight,
    vh - insetTop - insetBottom,
  ) / (2 * WHEEL_REACH);
  wheelScale = Math.min(Math.max(touch_size.value || 1, 0.5), 2, fit);

  // Centre on the button, pushed inwards so the whole ring is on screen
  const r = weaponNextButton.el.getBoundingClientRect();
  const margin = WHEEL_REACH * wheelScale;
  wheelCentre.x = Math.min(
    Math.max(r.left + r.width / 2, insetLeft + margin),
    vw - insetRight - margin,
  );
  wheelCentre.y = Math.min(
    Math.max(r.top + r.height / 2, insetTop + margin),
    vh - insetBottom - margin,
  );

  const size = WHEEL_SLOT * wheelScale;

  for (let i = 0; i < 8; i++) {
    const el = wheelSlotEls[i];
    const a = i * Math.PI / 4;
    el.style.width = size + "px";
    el.style.height = size + "px";
    el.style.left =
      (wheelCentre.x + Math.sin(a) * WHEEL_RING * wheelScale - size / 2) + "px";
    el.style.top =
      (wheelCentre.y - Math.cos(a) * WHEEL_RING * wheelScale - size / 2) + "px";
    el.style.fontSize = Math.round(14 * wheelScale) + "px";
    el.style.lineHeight = "1.15";
    el.style.textAlign = "center";
    el.style.whiteSpace = "pre";
    shownCount[i] = NaN;
    shownActive[i] = null; // the first draw writes every slot
  }

  touchWheelDraw();
  wheelSelected = null;
  touchWheelHighlight();
  touchEls.wheel.style.display = "block";
  wheelOpen = true;
  haptic(15);
}

function touchWheelHighlight() {
  for (let i = 0; i < 8; i++) {
    wheelSlotEls[i].style.background = wheelSelected === i + 1 ?
      "rgba(255, 200, 60, 0.75)" :
      "rgba(0, 0, 0, 0.55)";
  }
}

// The slot drawn under (x, y) on a wheel left open, or null
function slotUnder(x: number, y: number): number | null {
  if (!latched) return null;
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const d = Math.hypot(
      x - wheelCentre.x - Math.sin(a) * WHEEL_RING * wheelScale,
      y - wheelCentre.y + Math.cos(a) * WHEEL_RING * wheelScale,
    );
    if (wheelWeapons[i].owned && d <= WHEEL_SLOT * wheelScale / 2) return i + 1;
  }
  return null;
}

/** Whether a touch at (x, y) is on a slot of a wheel left open */
export function touchWheelTakes(x: number, y: number): boolean {
  return slotUnder(x, y) !== null;
}

/** A touch somewhere else: a wheel left open closes */
export function touchWheelLeave(): void {
  if (latched) touchWheelClose();
}

/** Every frame: an open wheel follows the player's weapons and ammo */
export function touchWheelFrame(): void {
  if (!wheelOpen) return;
  const cl = touchPort.cl;
  // dead (STAT_HEALTH), or the level is over
  if (cl !== null && (cl.stats[0] <= 0 || cl.intermission !== 0)) {
    touchWheelClose();
    return;
  }
  touchWheelDraw();
}

// Close without sending anything
export function touchWheelClose() {
  clearTimeout(holdTimer);
  clearTimeout(openTimer);
  holdTimer = openTimer = 0;
  wheelTouch = -1;
  wheelOpen = false;
  latched = false;
  wheelSelected = null;
  if (touchEls.wheel !== null) touchEls.wheel.style.display = "none";
  if (weaponNextButton.el !== null) {
    weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
}

// A tap leaves the wheel open for a while
function latch(): void {
  clearTimeout(holdTimer);
  holdTimer = 0;
  wheelTouch = -1;
  latched = true;
  openTimer = setTimeout(touchWheelClose, WHEEL_OPEN_MS);
  weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
}

/** WPN▶, and the slots of a wheel left open */
export const wheelControl: TouchControl = {
  down(e) {
    if (wheelTouch !== -1) return; // one pointer at a time
    wheelTouch = e.pointerId;
    haptic(8);
    hintDid(HINT_WEAPONS);
    downAt.x = e.clientX;
    downAt.y = e.clientY;
    held = slid = false;
    pressedOpen = latched;
    if (latched) {
      const slot = slotUnder(e.clientX, e.clientY);
      latched = false;
      clearTimeout(openTimer);
      openTimer = 0;
      if (slot !== null) { // lifting here, or on another, picks it
        wheelSelected = slot;
        slid = true;
        touchWheelHighlight();
        return;
      }
    } else {
      covered = touchPort.wheelCovers();
      if (covered) touchWheelOpen();
    }
    weaponNextButton.el.style.background = "rgba(255, 255, 255, 0.3)";
    holdTimer = setTimeout(() => {
      holdTimer = 0;
      held = true;
      if (!covered) touchWheelOpen();
    }, WHEEL_HOLD_MS);
  },
  move(e) {
    if (e.pointerId !== wheelTouch || wheelOpen === false) return;
    // WPN▶ is near the middle: a tap's drift must not pick
    if (
      !slid &&
      Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < WHEEL_SLIDE_MIN
    ) {
      return;
    }
    slid = true;

    const slot = touchWheelSelect(
      e.clientX - wheelCentre.x,
      e.clientY - wheelCentre.y,
      WHEEL_INNER * wheelScale,
      WHEEL_OUTER * wheelScale,
      wheelWeapons,
    );

    if (slot !== wheelSelected) {
      wheelSelected = slot;
      touchWheelHighlight();
      if (slot !== null) haptic(6);
    }
  },
  up(id, e) {
    if (id !== wheelTouch) return;

    if (e !== null) { // cancelled sends nothing
      if (!wheelOpen) {
        touchPort.cbufAddText(weaponNextButton.command); // a quick tap cycles
      } else if (wheelSelected !== null) {
        touchPort.cbufAddText("impulse " + wheelSelected + "\n");
      } else if (covered && !held && !pressedOpen) {
        latch();
        return;
      }
    }

    touchWheelClose();
  },
};
