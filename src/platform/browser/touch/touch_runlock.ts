/// <reference lib="dom" />
// Origin: Icaro
// Run lock (touch_runlock): hold the stick fully forward, lift on the lock
// target above it, and the player keeps running until the stick is touched

import { touchArea, touchPort } from "../../ports/touch_port.ts";
import { ca_connected } from "../../key_codes.ts";
import { touch_runlock, touchLayoutScale } from "./touch_cvars.ts";
import { makeDiv, touchEls } from "./touch_dom.ts";

/** How long the stick is held fully forward before the target shows */
export const RUNLOCK_HOLD_MS = 500;
const TARGET_SIZE = 44; // px, at touch_size 1
const FORWARD = Math.cos(Math.PI / 6); // within 30 degrees of straight ahead

// null until runLockCreate
let target: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | 0 = 0;
let shown = false;
let locked = false;
let aimX = 0; // where the target goes when the timer ends
let aimY = 0;
let targetX = 0; // where it is
let targetY = 0;
let world: unknown = null; // cl.worldmodel when the thumb went forward

/** Builds the lock target (touchCreateUI) */
export function runLockCreate(): void {
  target = makeDiv(
    "touch-runlock",
    `
		position: absolute;
		left: 0;
		top: 0;
		display: none;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		box-sizing: border-box;
		pointer-events: none;
		border: 2px solid rgba(255, 255, 255, 0.85);
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.75);
		color: white;
		font-family: sans-serif;
		text-shadow: 0 0 2px black;
	`,
  );
  target.textContent = "▲";
  touchEls.overlay.appendChild(target);
}

/** Is (x, y) on the lock target */
function onTarget(x: number, y: number): boolean {
  const reach = TARGET_SIZE * touchLayoutScale() / 2 + 8;
  return Math.hypot(x - targetX, y - targetY) <= reach;
}

function show(radius: number): void {
  timer = 0;
  if (target === null) return;
  const size = TARGET_SIZE * touchLayoutScale();
  targetX = aimX;
  targetY = Math.max(aimY - 2 * radius, size / 2 + touchArea.insetTop);
  target.style.width = size + "px";
  target.style.height = size + "px";
  target.style.fontSize = Math.round(size * 0.4) + "px";
  target.style.background = "rgba(0, 0, 0, 0.35)";
  target.style.transform = "translate(" + (targetX - size / 2) + "px," +
    (targetY - size / 2) + "px)";
  target.style.display = "flex";
  shown = true;
}

/** Ends a lock, or a hold towards one */
export function runLockEnd(): void {
  if (timer !== 0) clearTimeout(timer);
  timer = 0;
  shown = false;
  locked = false;
  if (target !== null) target.style.display = "none";
}

/**
 * The stick moved: full, forward its input; (x, y) the thumb; (centreX,
 * centreY) and radius the base
 */
export function runLockTrack(
  full: boolean,
  forward: number,
  x: number,
  y: number,
  centreX: number,
  centreY: number,
  radius: number,
): void {
  if (touch_runlock.value === 0) return runLockEnd();
  if (shown && onTarget(x, y)) return;
  if (!full || forward < FORWARD) return runLockEnd();
  aimX = centreX;
  aimY = centreY;
  if (!shown && timer === 0) {
    world = touchPort.cl?.worldmodel ?? null;
    timer = setTimeout(() => show(radius), RUNLOCK_HOLD_MS);
  }
}

/** The thumb lifted at (x, y): true if that locks */
export function runLockLift(x: number, y: number): boolean {
  if (!shown || !onTarget(x, y)) {
    runLockEnd();
    return false;
  }
  locked = true;
  if (target !== null) target.style.background = "rgba(255, 200, 60, 0.75)";
  return true;
}

/**
 * Should a lock end: the option went off, or the player is no longer in the
 * same level, alive and playing
 */
export function runLockStale(): boolean {
  if (!locked) return false;
  const cl = touchPort.cl;
  const cls = touchPort.cls;
  return touch_runlock.value === 0 || cl === null || cls === null ||
    cls.state !== ca_connected || cls.demoplayback !== false ||
    cl.worldmodel !== world || cl.intermission !== 0 ||
    cl.stats[0] <= 0; // STAT_HEALTH
}
