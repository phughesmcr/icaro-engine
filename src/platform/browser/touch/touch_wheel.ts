/// <reference lib="dom" />
// Origin: Icaro
// The weapon wheel on WPN▶

import { touchPort } from "../../ports/touch_port.ts";
import { touch_size } from "./touch_cvars.ts";
import { findTouch, haptic, touchEls } from "./touch_dom.ts";
import { weaponNextButton } from "./touch_controls.ts";
import { onGameTouchEnd } from "./touch_gesture.ts";

// C ones, impulse 1-8)
const WHEEL_HOLD_MS = 300; // hold time that opens the wheel; a shorter press cycles
const WHEEL_RING = 92; // px from the wheel centre to a slot centre, at touch_size 1
const WHEEL_SLOT = 54; // px, slot diameter
const WHEEL_INNER = 30; // px, no slot selected closer to the centre than this
const WHEEL_OUTER = 190; // px, nor farther than this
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

let wheelTouch = -1; // identifier of the finger on WPN▶, or -1
let wheelTimer: ReturnType<typeof setTimeout> | 0 = 0;
let wheelOpen = false;
let wheelSelected: number | null = null; // 1-8 or null
const wheelCentre = { x: 0, y: 0 };

// WEAPON WHEEL
//
// Web-only: the C has no on-screen weapon picker. A quick tap on WPN▶ still
// sends impulse 10 (cycle), now on release; holding it for WHEEL_HOLD_MS opens a
// ring of the weapons the player has. Sliding to a slot and lifting sends
// impulse 1-8 (the C weapon impulses); lifting elsewhere cancels.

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

function touchWheelScale(): number {
  return Math.min(Math.max(touch_size.value || 1, 0.5), 2);
}

function touchWheelOpen() {
  if (touchEls.wheel === null || weaponNextButton.el === null) return;

  const scale = touchWheelScale();
  const cl = touchPort.cl;
  if (cl !== null) touchWheelWeapons(cl.items, cl.stats, wheelWeapons);

  // Centre on the button, pushed inwards so the whole ring is on screen
  const r = weaponNextButton.el.getBoundingClientRect();
  const margin = (WHEEL_RING + WHEEL_SLOT / 2 + 4) * scale;
  const vw = typeof innerWidth === "number" ? innerWidth : 640;
  const vh = typeof innerHeight === "number" ? innerHeight : 480;
  wheelCentre.x = Math.min(
    Math.max(r.left + r.width / 2, margin),
    Math.max(vw - margin, margin),
  );
  wheelCentre.y = Math.min(
    Math.max(r.top + r.height / 2, margin),
    Math.max(vh - margin, margin),
  );

  const size = WHEEL_SLOT * scale;

  for (let i = 0; i < 8; i++) {
    const el = wheelSlotEls[i];
    const a = i * Math.PI / 4;
    el.style.display = wheelWeapons[i].owned ? "flex" : "none";
    el.style.width = size + "px";
    el.style.height = size + "px";
    el.style.left =
      (wheelCentre.x + Math.sin(a) * WHEEL_RING * scale - size / 2) + "px";
    el.style.top =
      (wheelCentre.y - Math.cos(a) * WHEEL_RING * scale - size / 2) + "px";
    el.style.opacity = wheelWeapons[i].ammo ? "1" : "0.4"; // dim: no ammo
    el.style.fontSize = Math.round(14 * scale) + "px";
  }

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

// Close without sending anything
export function touchWheelClose() {
  if (wheelTimer !== 0) {
    clearTimeout(wheelTimer);
    wheelTimer = 0;
  }

  wheelTouch = -1;
  wheelOpen = false;
  wheelSelected = null;
  if (touchEls.wheel !== null) touchEls.wheel.style.display = "none";
  if (weaponNextButton.el !== null) {
    weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
}

export function onWheelTouchStart(e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();
  if (wheelTouch !== -1) return; // one finger at a time

  wheelTouch = e.changedTouches[0].identifier;
  haptic(8);
  weaponNextButton.el.style.background = "rgba(255, 255, 255, 0.3)";
  wheelTimer = setTimeout(() => {
    wheelTimer = 0;
    touchWheelOpen();
  }, WHEEL_HOLD_MS);
}

export function onWheelTouchMove(e: TouchEvent): void {
  e.preventDefault();
  if (wheelOpen === false) return;

  const touch = findTouch(e.changedTouches, wheelTouch);
  if (touch === null) return;

  const scale = touchWheelScale();
  const slot = touchWheelSelect(
    touch.clientX - wheelCentre.x,
    touch.clientY - wheelCentre.y,
    WHEEL_INNER * scale,
    WHEEL_OUTER * scale,
    wheelWeapons,
  );

  if (slot !== wheelSelected) {
    wheelSelected = slot;
    touchWheelHighlight();
    if (slot !== null) haptic(6);
  }
}

export function onWheelTouchEnd(e: TouchEvent): void {
  e.preventDefault();
  if (findTouch(e.changedTouches, wheelTouch) === null) return;

  if (wheelOpen) {
    if (wheelSelected !== null) {
      touchPort.cbufAddText("impulse " + wheelSelected + "\n");
    }
  } else {
    touchPort.cbufAddText(weaponNextButton.command); // a quick tap cycles, as before
  }

  touchWheelClose();
  onGameTouchEnd(e);
}

export function onWheelTouchCancel(e: TouchEvent): void {
  e.preventDefault();
  if (findTouch(e.changedTouches, wheelTouch) === null) return;
  touchWheelClose();
}
