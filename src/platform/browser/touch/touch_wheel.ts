/// <reference lib="dom" />
// Origin: Icaro
// The weapon picker on WPN▶: a ring to slide on, a row to tap

import { HINT_WEAPONS, hintDid } from "./touch_hints.ts";
import type { TouchControl } from "./touch_state.ts";
import { touchArea, touchPort } from "../../ports/touch_port.ts";
import { touch_size, touchLayoutScale, touchUpright } from "./touch_cvars.ts";
import { haptic, touchEls } from "./touch_dom.ts";
import {
  customButtons,
  gameButtons,
  holdButtons,
  touchButtonById,
  weaponNextButton,
} from "./touch_controls.ts";

const WHEEL_HOLD_MS = 300; // a press shorter than this is a tap
const WHEEL_SHOW_MS = 120; // a still finger sees the ring after this
const WHEEL_OPEN_MS = 3000; // a row a tap left open closes after this
const WHEEL_SLIDE_MIN = 12; // px a finger travels before the ring shows for it
const WHEEL_PICK_MIN = 24; // and before it picks, past what a tap drifts
const WHEEL_RING = 92; // px from the wheel centre to a slot centre, at touch_size 1
const WHEEL_SLOT = 54; // px, slot diameter
const WHEEL_INNER = 30; // px, no slot selected closer to the centre than this
const WHEEL_OUTER = 190; // px, nor farther than this
const WHEEL_REACH = WHEEL_RING + WHEEL_SLOT / 2 + 4; // px the ring takes
// The row, in px: its slots at touch_size 1, the least height they shrink to,
// the gap between them and from a button, and the gap above the crosshair
const WHEEL_ROW_SLOT = 48;
const WHEEL_ROW_MIN = 32;
const WHEEL_ROW_GAP = 4;
const WHEEL_ROW_CLEAR = 12;
const WHEEL_ROW_TOUCH = 44; // the least height a finger has to hit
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
let showTimer: ReturnType<typeof setTimeout> | 0 = 0;
let view: "none" | "ring" | "row" = "none";
let wheelSelected: number | null = null; // 1-8 or null
let covered = false; // the wheel holds all of this game's weapons
let latched = false; // a tap left the row open, no finger on it
let pressedOpen = false; // this press began on a row left open
let onRow = false; // this press began on a slot of the row
let held = false; // this press has outlasted a tap
let slid = false; // this press has moved far enough to pick
let wheelScale = 1;
const wheelCentre = { x: 0, y: 0 };
const downAt = { x: 0, y: 0 };
const wpnDrawn = { x: 0, y: 0, r: 0 }; // WPN▶'s circle, as the ring opened
// The row as laid out: each owned slot's left edge, and the box they share
const rowLeft = [0, 0, 0, 0, 0, 0, 0, 0];
const row = { top: 0, width: 0, height: 0, owned: 0 }; // owned: a bit a slot
// What each slot shows, so the page is written only when it changes
const shownCount = [NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN];
const shownActive: (boolean | null)[] = new Array(8).fill(null);

// WEAPON WHEEL
//
// Web-only: the C has no on-screen weapon picker. Where the wheel holds all the
// game's weapons (GameClient.wheelCoversWeapons), a finger on WPN▶ gets a
// ring of the ones the player has: sliding to a slot and lifting picks it. A
// tap leaves them in a row instead (touchWheelRow), to tap one, clear of FIRE
// and JUMP. Elsewhere a tap on WPN▶ sends impulse 10 (cycle) and holding
// it opens the ring, so weapons the ring lacks are no harder to reach. A slot
// sends impulse 1-8 (the C weapon impulses).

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
  let owns = 0;
  for (let i = 0; i < 8; i++) if (wheelWeapons[i].owned) owns |= 1 << i;
  if (view === "row" && owns !== row.owned) touchWheelRow(owns);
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

// Lays the slots out as a ring around WPN▶
function touchWheelRing(): void {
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

  wpnDrawn.x = r.left + r.width / 2;
  wpnDrawn.y = r.top + r.height / 2;
  wpnDrawn.r = r.width / 2;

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
    el.style.borderRadius = "50%";
    el.style.fontSize = Math.round(14 * wheelScale) + "px";
  }
}

// The top of the button el, or top if that is higher or el isn't shown
function higher(el: HTMLElement | undefined, top: number): number {
  if (el === undefined || el.style.display === "none") return top;
  return Math.min(top, el.getBoundingClientRect().top);
}

// The top of the highest button by the thumbs (the bar's are along the top)
function buttonsTop(): number {
  let top = window.innerHeight;
  for (const b of holdButtons) top = higher(b.el, top);
  for (const b of customButtons) top = higher(b.el, top);
  for (const b of gameButtons) top = higher(b.el, top);
  top = higher(weaponNextButton.el, top);
  return higher(touchButtonById("touch-weapon-prev")?.el, top);
}

/**
 * Lays the owned slots (a bit each in owns) out in a row, below the HUD.
 * Upright: on top of the buttons, by the thumb, where that is below the
 * crosshair. Else from beside WPN▶ inwards, above the crosshair and ◀.
 */
function touchWheelRow(owns: number): void {
  const vw = window.innerWidth;
  const middle = window.innerHeight / 2; // the crosshair
  const { insetTop, insetRight, insetLeft, leftHanded } = touchArea;
  let n = 0;
  for (let i = 0; i < 8; i++) if ((owns & (1 << i)) !== 0) n++;
  row.owned = owns;
  if (n === 0) return;

  const size = WHEEL_ROW_SLOT * touchLayoutScale();
  const gaps = (n - 1) * WHEEL_ROW_GAP;
  const across = vw - insetLeft - insetRight;

  let thumbBottom = 0;
  let thumbHeight = 0;
  if (touchUpright()) {
    thumbBottom = buttonsTop() - WHEEL_ROW_GAP;
    thumbHeight = Math.min(size, thumbBottom - middle - WHEEL_ROW_CLEAR);
  }

  let left: number;
  if (thumbHeight >= WHEEL_ROW_MIN) {
    row.width = Math.min(size, (across - 2 * WHEEL_ROW_GAP - gaps) / n);
    left = leftHanded ?
      insetLeft + WHEEL_ROW_GAP :
      vw - insetRight - WHEEL_ROW_GAP - n * row.width - gaps;
    row.height = thumbHeight;
    row.top = thumbBottom - thumbHeight;
  } else {
    const wpn = weaponNextButton.el.getBoundingClientRect();
    // Inward of WPN▶; the whole width where a custom place leaves no room there
    let room = leftHanded ?
      vw - insetRight - wpn.left - wpn.width - WHEEL_ROW_GAP :
      wpn.left - WHEEL_ROW_GAP - insetLeft;
    if (room < n * WHEEL_ROW_MIN + gaps) room = across;
    row.width = Math.min(size, (room - gaps) / n);
    const total = n * row.width + gaps;
    left = leftHanded ?
      wpn.left + wpn.width + WHEEL_ROW_GAP :
      wpn.left - WHEEL_ROW_GAP - total;
    left = Math.max(insetLeft, Math.min(left, vw - insetRight - total));

    // Clear of the crosshair, and of ◀ where that leaves room
    let bottom = middle - WHEEL_ROW_CLEAR;
    const prev = touchButtonById("touch-weapon-prev")?.el;
    if (prev !== undefined && prev.style.display !== "none") {
      const r = prev.getBoundingClientRect();
      const above = r.top - WHEEL_ROW_GAP;
      if (
        r.left < left + total && r.left + r.width > left &&
        above - WHEEL_ROW_MIN >= insetTop
      ) {
        bottom = Math.min(bottom, above);
      }
    }
    const hud = Math.max(insetTop, touchPort.hudBottom());
    row.height = Math.max(WHEEL_ROW_MIN, Math.min(size, bottom - hud));
    row.top = bottom - row.height;
  }

  const font = Math.floor(Math.min(row.height, row.width, size) * 0.34);
  for (let i = 0; i < 8; i++) {
    if ((owns & (1 << i)) === 0) continue;
    const el = wheelSlotEls[i];
    rowLeft[i] = left;
    left += row.width + WHEEL_ROW_GAP;
    el.style.width = row.width + "px";
    el.style.height = row.height + "px";
    el.style.left = rowLeft[i] + "px";
    el.style.top = row.top + "px";
    el.style.borderRadius = "8px";
    el.style.fontSize = font + "px";
  }
}

// Puts the slots up as a ring or a row
function touchWheelShow(as: "ring" | "row"): void {
  if (touchEls.wheel === null || weaponNextButton.el === null) return;
  clearTimeout(showTimer);
  showTimer = 0;
  view = as;
  for (let i = 0; i < 8; i++) {
    const style = wheelSlotEls[i].style;
    style.lineHeight = "1.15";
    style.textAlign = "center";
    style.whiteSpace = "pre";
    shownCount[i] = NaN;
    shownActive[i] = null; // the first draw writes every slot
  }
  if (as === "ring") touchWheelRing();
  else row.owned = -1; // the draw lays it out

  touchWheelDraw();
  wheelSelected = null;
  touchWheelHighlight();
  touchEls.wheel.style.display = "block";
}

function touchWheelOpen(): void {
  touchWheelShow("ring");
  haptic(15);
}

function touchWheelHighlight() {
  for (let i = 0; i < 8; i++) {
    wheelSlotEls[i].style.background = wheelSelected === i + 1 ?
      "rgba(255, 200, 60, 0.75)" :
      "rgba(0, 0, 0, 0.55)";
  }
}

// The slot of the row at (x, y), or null. A short slot is touchable a little
// above what is drawn, into the HUD.
function slotUnder(x: number, y: number): number | null {
  if (view !== "row") return null;
  const bottom = row.top + row.height;
  if (y > bottom || y < bottom - Math.max(row.height, WHEEL_ROW_TOUCH)) {
    return null;
  }
  const half = WHEEL_ROW_GAP / 2;
  for (let i = 0; i < 8; i++) {
    if (
      wheelWeapons[i].owned && x >= rowLeft[i] - half &&
      x < rowLeft[i] + row.width + half
    ) {
      return i + 1;
    }
  }
  return null;
}

// Whether (x, y) is still on WPN▶ and no slot of the ring is drawn there. The
// ring is pushed in from the screen edge, so a tap that drifts on the button
// would otherwise be in one of its sectors.
function onWpn(x: number, y: number): boolean {
  if (Math.hypot(x - wpnDrawn.x, y - wpnDrawn.y) > wpnDrawn.r) return false;
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const d = Math.hypot(
      x - wheelCentre.x - Math.sin(a) * WHEEL_RING * wheelScale,
      y - wheelCentre.y + Math.cos(a) * WHEEL_RING * wheelScale,
    );
    if (wheelWeapons[i].owned && d <= WHEEL_SLOT * wheelScale / 2) return false;
  }
  return true;
}

/** Whether a touch at (x, y) is on a slot of a row left open */
export function touchWheelTakes(x: number, y: number): boolean {
  return latched && slotUnder(x, y) !== null;
}

/** A touch somewhere else: a row left open closes */
export function touchWheelLeave(): void {
  if (latched) touchWheelClose();
}

/** Every frame: an open wheel follows the player's weapons and ammo */
export function touchWheelFrame(): void {
  if (view === "none") return;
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
  clearTimeout(showTimer);
  holdTimer = openTimer = showTimer = 0;
  wheelTouch = -1;
  view = "none";
  latched = false;
  wheelSelected = null;
  if (touchEls.wheel !== null) touchEls.wheel.style.display = "none";
  if (weaponNextButton.el !== null) {
    weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
}

// A tap leaves the row open for a while
function latch(): void {
  clearTimeout(holdTimer);
  holdTimer = 0;
  wheelTouch = -1;
  touchWheelShow("row");
  latched = true;
  openTimer = setTimeout(touchWheelClose, WHEEL_OPEN_MS);
  weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
}

/** WPN▶, and the slots of a row left open */
export const wheelControl: TouchControl = {
  down(e) {
    if (wheelTouch !== -1) return; // one pointer at a time
    wheelTouch = e.pointerId;
    haptic(8);
    hintDid(HINT_WEAPONS);
    downAt.x = e.clientX;
    downAt.y = e.clientY;
    held = slid = onRow = false;
    pressedOpen = latched;
    if (latched) {
      const slot = slotUnder(e.clientX, e.clientY);
      latched = false;
      clearTimeout(openTimer);
      openTimer = 0;
      if (slot !== null) { // lifting here, or on another, picks it
        wheelSelected = slot;
        onRow = true;
        touchWheelHighlight();
        return;
      }
    } else {
      covered = touchPort.wheelCovers();
      if (covered) showTimer = setTimeout(touchWheelOpen, WHEEL_SHOW_MS);
    }
    weaponNextButton.el.style.background = "rgba(255, 255, 255, 0.3)";
    holdTimer = setTimeout(() => {
      holdTimer = 0;
      held = true;
      if (view !== "ring") touchWheelOpen();
    }, WHEEL_HOLD_MS);
  },
  move(e) {
    if (e.pointerId !== wheelTouch) return;
    let slot: number | null;
    if (onRow) {
      slot = slotUnder(e.clientX, e.clientY);
    } else {
      const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
      if (!slid && moved < WHEEL_SLIDE_MIN) return;
      if (!covered && view === "none") return; // opens only by holding
      if (view !== "ring") touchWheelOpen();
      // Slots are close to WPN▶, upright over it: a tap's drift must not pick
      if (moved >= WHEEL_PICK_MIN) slid = true;
      slot = !slid || onWpn(e.clientX, e.clientY) ? null : touchWheelSelect(
        e.clientX - wheelCentre.x,
        e.clientY - wheelCentre.y,
        WHEEL_INNER * wheelScale,
        WHEEL_OUTER * wheelScale,
        wheelWeapons,
      );
    }

    if (slot !== wheelSelected) {
      wheelSelected = slot;
      touchWheelHighlight();
      if (slot !== null) haptic(6);
    }
  },
  up(id, e) {
    if (id !== wheelTouch) return;

    if (e !== null) { // cancelled sends nothing
      // a slide too quick for a pointermove
      if (covered && !onRow && !slid) this.move(e);
      if (!covered && view === "none") {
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
