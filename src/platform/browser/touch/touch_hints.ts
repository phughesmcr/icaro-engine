// Origin: Icaro
//
// First-run hints: a short label beside each control, one at a time, on the
// first game played by touch (touch_hints). A label takes no touches, and
// stays clear of the middle of the screen.

import { touchArea, touchPort } from "../../ports/touch_port.ts";
import { ca_connected } from "../../key_codes.ts";
import { touchButtonById } from "./touch_controls.ts";
import { touch_hints, touchUpright } from "./touch_cvars.ts";
import { makeDiv, touchEls } from "./touch_dom.ts";
import { touchState } from "./touch_state.ts";

/** The hints, in the order they show */
export const HINT_MOVE = 0;
export const HINT_LOOK = 1;
export const HINT_FIRE = 2;
export const HINT_WEAPONS = 3;
const HINT_TEXT = [
  "Drag here to move",
  "Drag here to look around",
  "Hold FIRE to shoot. Drag on it to aim",
  "Tap WPN▶ for the next weapon, or hold it to pick one",
];
// The weapons one where a touch opens the wheel (TouchPort.wheelCovers)
const WHEEL_HINT = "Tap WPN▶ to pick a weapon";

const HINT_MS = 6000; // on screen this long at most
const HINT_GAP = 8; // px between a label and its control
// touch_hints: 0 seen, 1 show them, 2 only the weapons one is still to show
const WEAPONS_OWED = 2;

let label: HTMLElement | null = null;
let stick: HTMLElement | null = null;
let step = 0; // the hint being shown
let done = 0; // bit per hint the player has made use of
let shownMs = 0; // how long this one has been up
let lastTime = 0;
let placedStep = -1; // what the label was placed for
let placedWidth = 0;
let placedHeight = 0;
let lastValue = 1; // touch_hints: set back to 1, the hints start over

/** Builds the label (touchCreateUI) */
export function hintsCreate(moveStick: HTMLElement): void {
  stick = moveStick;
  label = makeDiv(
    "touch-hint",
    `
		position: absolute;
		display: none;
		box-sizing: border-box;
		padding: 6px 10px;
		border-radius: 8px;
		background: rgba(0, 0, 0, 0.7);
		border: 1px solid rgba(255, 255, 255, 0.35);
		color: white;
		font-family: sans-serif;
		font-size: 14px;
		line-height: 1.3;
		text-align: center;
		width: max-content;
		pointer-events: none;
		z-index: 2;
	`,
  );
  touchEls.overlay.appendChild(label);
}

/** The player did what hint `which` asks, whether or not it has shown yet */
export function hintDid(which: number): void {
  done |= 1 << which;
}

function hide(): void {
  placedStep = -1;
  if (label !== null) label.style.display = "none";
}

/** In a level, alive, playing by touch with the controls in view */
export function hintsPlaying(): boolean {
  const cl = touchPort.cl;
  const cls = touchPort.cls;
  return touchState.enabled && !touchState.editing && !touchArea.gamepad &&
    cl !== null && cls !== null && cls.state === ca_connected &&
    cls.demoplayback === false && cl.intermission === 0 &&
    cl.stats[0] > 0; // STAT_HEALTH: the level has started
}

// The control hint `which` is about, null when the layout hides it
function anchor(which: number): HTMLElement | null {
  if (which === HINT_MOVE) return stick;
  const first = which === HINT_FIRE ? "touch-fire" : "touch-weapon-next";
  const second = which === HINT_FIRE ? "touch-fire2" : "touch-weapon-prev";
  for (let id = first;; id = second) {
    const el = touchButtonById(id)?.el;
    if (el !== undefined && el.style.display !== "none") return el;
    if (id === second) return null;
  }
}

// The controls an upright label goes over
const UPRIGHT_MOVE = ["touch-fire2"];
const UPRIGHT_ACTION = [
  "touch-fire",
  "touch-weapon-next",
  "touch-weapon-prev",
  "touch-custom-1",
  "touch-custom-2",
];

// Upright, the controls fill the bottom: a label sits on top of those on its
// side, or above the crosshair where there's no room under it
function placeUpright(vw: number, vh: number): void {
  const style = label!.style;
  style.left =
    style.right =
    style.top =
    style.bottom =
    style.transform =
      "";
  style.maxWidth = Math.round(Math.min(220, vw * 0.6)) + "px";
  const above = vh / 2 + 3 * HINT_GAP; // past the middle, from the bottom
  if (step === HINT_LOOK) { // looking has no control of its own
    style.left = "50%";
    style.transform = "translateX(-50%)";
    style.bottom = Math.round(above) + "px";
    return;
  }
  const own = anchor(step);
  let top = own !== null ? own.getBoundingClientRect().top : vh;
  for (const id of step === HINT_MOVE ? UPRIGHT_MOVE : UPRIGHT_ACTION) {
    const el = touchButtonById(id)?.el;
    if (el === undefined || el.style.display === "none") continue;
    top = Math.min(top, el.getBoundingClientRect().top);
  }
  const onRight = (step === HINT_MOVE) === touchArea.leftHanded;
  if (onRight) style.right = HINT_GAP + "px";
  else style.left = HINT_GAP + "px";
  const bottom = vh - top + HINT_GAP;
  const fits = bottom + label!.offsetHeight <= vh / 2 - 3 * HINT_GAP;
  style.bottom = Math.round(fits ? bottom : above) + "px";
}

// Every label is wholly above or wholly below the middle of the screen, so
// none covers the crosshair
function place(): void {
  if (label === null) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clear = vh / 2 + 3 * HINT_GAP; // px from an edge to past the middle
  const style = label.style;
  style.left =
    style.right =
    style.top =
    style.bottom =
    style.transform =
      "";
  style.display = "block";
  style.maxWidth = Math.round(Math.min(200, vw * 0.32)) + "px";
  const r = step === HINT_LOOK ?
    undefined :
    anchor(step)?.getBoundingClientRect();
  if (r === undefined) { // looking has no control of its own
    style.left = Math.round(vw * (touchArea.leftHanded ? 0.35 : 0.65)) + "px";
    style.transform = "translateX(-50%)";
    style.bottom = Math.round(clear) + "px";
  } else {
    const onRight = r.left + r.width / 2 > vw / 2;
    if (step === HINT_FIRE) {
      // inward of FIRE, level with it
      if (onRight) style.right = Math.round(vw - r.left + HINT_GAP) + "px";
      else style.left = Math.round(r.right + HINT_GAP) + "px";
      const y = r.top + r.height / 2;
      if (y >= vh / 2) {
        style.top = Math.round(Math.max(clear, y - 20)) + "px";
      } else {
        style.bottom = Math.round(Math.max(clear, vh - y - 20)) + "px";
      }
    } else {
      // over the stick or WPN, lined up with its outer side
      if (onRight) {
        style.right = Math.round(Math.max(HINT_GAP, vw - r.right)) + "px";
      } else style.left = Math.round(Math.max(HINT_GAP, r.left)) + "px";
      style.bottom = Math.round(Math.max(clear, vh - r.top + HINT_GAP)) + "px";
    }
  }
  label.textContent = step === HINT_WEAPONS && touchPort.wheelCovers() ?
    WHEEL_HINT :
    HINT_TEXT[step];
  placedStep = step;
  placedWidth = vw;
  placedHeight = vh;
}

/** Every frame: shows the next hint, and drops one done or seen long enough */
export function hintsFrame(): void {
  const now = performance.now();
  // A gap (a menu, a hidden page) doesn't count against the hint
  const dt = Math.min(now - lastTime, 100);
  lastTime = now;
  const value = touch_hints.value;
  // this module only writes 0 and WEAPONS_OWED, so 1 again is the player's
  if (value === 1 && lastValue !== 1) step = done = shownMs = 0;
  lastValue = value;
  if (value === 0) {
    if (placedStep !== -1) hide();
    return;
  }
  if (!hintsPlaying()) {
    if (placedStep !== -1) hide();
    return;
  }
  if (touch_hints.value === WEAPONS_OWED && step < HINT_WEAPONS) {
    step = HINT_WEAPONS;
  }
  if (placedStep === step) shownMs += dt;
  if (shownMs >= HINT_MS) done |= 1 << step;
  // past the ones done, and those about a button the layout hides
  while (
    step <= HINT_WEAPONS &&
    ((done & (1 << step)) !== 0 ||
      (step >= HINT_FIRE && anchor(step) === null &&
        (step !== HINT_WEAPONS || touchPort.hasWeapons())))
  ) {
    step++;
    shownMs = 0;
  }
  if (step > HINT_WEAPONS) {
    hide();
    touchPort.cvarSetValue("touch_hints", 0); // seen
    return;
  }
  // No weapons yet: the weapons hint waits for the first one, in a later
  // level or session if need be
  if (step === HINT_WEAPONS && !touchPort.hasWeapons()) {
    hide();
    if (touch_hints.value !== WEAPONS_OWED) {
      touchPort.cvarSetValue("touch_hints", WEAPONS_OWED);
    }
    return;
  }
  if (
    placedStep !== step || placedWidth !== window.innerWidth ||
    placedHeight !== window.innerHeight
  ) {
    place();
    if (touchUpright()) placeUpright(window.innerWidth, window.innerHeight);
  }
}
