/// <reference lib="dom" />
// Origin: Icaro
// Touch controls for mobile devices
//
// In game: a floating move stick on the left (nipplejs), drag-to-look on the
// right, FIRE and JUMP buttons that also aim while held, DOWN (swim down),
// weapon next/prev (hold WPN▶ for a weapon wheel) and a menu button, with a
// row of SAVE, LOAD, CON and CHAT beside it. Optional gyro aiming. Mirrored
// with touch_lefthanded.
// In menus and the console: tap-to-select, drag for arrow keys, and a small
// bar with Back and an on-screen keyboard button.

// @ts-types="./nipplejs.d.ts"
import type { JoystickManager, NippleJS } from "nipplejs";
import type { CvarDesc } from "../../vid_state.ts";
import { type InputDriver } from "../../ports/input_port.ts";
import {
  type KButtonLike,
  touchArea,
  touchPort,
} from "../../ports/touch_port.ts";
import {
  ca_connected,
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
} from "../../key_codes.ts";
import { storageHasSetting } from "../../ports/storage_port.ts";
import { vidIsTouchPrimary } from "../video.ts";
import {
  TL_CUSTOM_KEY_BASE,
  TL_MOVABLE,
  tlActive,
  tlAtDefault,
  tlBindDown,
  tlBindUp,
  tlButton,
  tlHidden,
  tlHudEdges,
  tlHudLift,
  tlState,
} from "./touch_layout.ts";
import { wakeLockHold, wakeLockRelease } from "../wake_lock.ts";
import {
  touchAimAssistCone,
  touchAimAssistLevel,
} from "../../ports/aim_assist.ts";

/** Helper to create a plain cvar descriptor compatible with cvarRegisterVariable. */
function makeCvarDesc(
  name: string,
  string: string,
  archive = false,
): CvarDesc {
  return {
    name,
    string,
    value: parseFloat(string) || 0,
    archive,
  };
}

// CVARS (archived, set from the Touch Controls menu)

// Web-only: how wide the server's autoaim cone is, 0 (off) to 4. See
// touchAimAssistFrame.
export const touch_aimassist = makeCvarDesc("touch_aimassist", "0", true);
export const touch_sensitivity = makeCvarDesc("touch_sensitivity", "1", true); // drag look speed
// gyro aiming: 0 off, 1 always, 2 while a finger is aiming (the look area or a
// hold button, so lifting it ratchets the view), 3 while FIRE is held
export const touch_gyro = makeCvarDesc("touch_gyro", "0", true);
export const touch_gyro_sensitivity = makeCvarDesc(
  "touch_gyro_sensitivity",
  "1",
  true,
); // 1 = real-world degrees
// Degrees per second below which gyro input is scaled down (tightened) towards
// zero, so hand tremor and sensor drift don't move the view; 0 = off
export const touch_gyro_deadzone = makeCvarDesc(
  "touch_gyro_deadzone",
  "0",
  true,
);
// Gyro smoothing time constant in seconds; 0 = off
export const touch_gyro_smooth = makeCvarDesc("touch_gyro_smooth", "0", true);
export const touch_size = makeCvarDesc("touch_size", "1", true); // button scale
export const touch_opacity = makeCvarDesc("touch_opacity", "0.6", true);
export const touch_lefthanded = makeCvarDesc("touch_lefthanded", "0", true); // mirror the layout
export const touch_haptics = makeCvarDesc("touch_haptics", "1", true); // vibrate on button press (Android)
// 1: drag look turns as far per screen fraction on a tablet as on a phone
// (see touchLookScreenScale); 0: per pixel, the same on every screen
export const touch_look_screen = makeCvarDesc("touch_look_screen", "1", true);
// Drag look acceleration: fast flicks turn further than slow drags; 0 = off
export const touch_look_accel = makeCvarDesc("touch_look_accel", "0", true);

export function touchRegisterCvars(): void {
  touchPort.cvarRegisterVariable(touch_aimassist);
  touchPort.cvarRegisterVariable(touch_sensitivity);
  touchPort.cvarRegisterVariable(touch_gyro);
  touchPort.cvarRegisterVariable(touch_gyro_sensitivity);
  touchPort.cvarRegisterVariable(touch_gyro_deadzone);
  touchPort.cvarRegisterVariable(touch_gyro_smooth);
  touchPort.cvarRegisterVariable(touch_size);
  touchPort.cvarRegisterVariable(touch_opacity);
  touchPort.cvarRegisterVariable(touch_lefthanded);
  touchPort.cvarRegisterVariable(touch_haptics);
  touchPort.cvarRegisterVariable(touch_look_screen);
  touchPort.cvarRegisterVariable(touch_look_accel);
}

// Degrees of view rotation per CSS pixel of drag at touch_sensitivity 1
// (the same speed as before touch_sensitivity existed)
const LOOK_DEGREES_PER_PX = 0.4;
// Short side, in CSS pixels, of the largest phone screens: on a touch-first
// device with a bigger screen (a tablet), drag look is scaled up by short
// side / this, at most LOOK_SCREEN_MAX (the largest tablets), and never down.
// Touchscreen laptops and desktops (a fine pointer too) aren't scaled.
export const LOOK_SCREEN_REF = 430;
export const LOOK_SCREEN_MAX = 2.5;
// Drag speed (reference pixels per second) at which touch_look_accel 1
// doubles the turn, and the largest gain it can reach
export const LOOK_ACCEL_SPEED = 1000;
export const LOOK_ACCEL_MAX = 4;
const LOOK_MIN_DT = 0.004; // seconds: touch events closer than this are batched

// STATE

// UI elements. Each is null until touchCreateUI (touchInit) makes it, and
// every use is behind touchInit's `initialized` (or its own null check), so
// they are typed as present: `null!` is C's unchecked pointer (NO_EL).
const NO_EL: HTMLElement = null!;

let enabled = false;
let initialized = false;
let menuOverlay: HTMLElement = NO_EL;
let menuShown = false; // the menu overlay takes taps (touchShowMenu)
/** (x, y, surface width, surface height, fromTouch) */
type MenuTouchCallback = (
  x: number,
  y: number,
  w: number,
  h: number,
  fromTouch: boolean,
) => void;
let menuTouchCallback: MenuTouchCallback | null = null;
let menuSurfaceGetter: (() => HTMLElement | null) | null = null; // returns the element the menu is drawn into
let fullscreenActivated = false;
let fullscreenPending = false;

// Movement stick (nipplejs, loaded on demand from the import map)
const JOYSTICK_SIZE = 120; // px, at touch_size 1
const JOYSTICK_DEADZONE = 0.15; // fraction of the radius
const JOYSTICK_FULL = 0.9; // deflection that gives full speed (the thumb rarely reaches the rim)
let nipplejs: NippleJS | null = null;
let nippleLoad: Promise<void> | null = null;
let stickManager: JoystickManager | null = null;

// Look area (drag to look)
let lookTouch: number | null = null;
const lastLookPos = { x: 0, y: 0, t: 0 };
let lookScale = 1; // touchLookScreenScale, set when an aiming touch starts

// Menu touch (tap to select, drag to send arrow keys)
const MENU_DRAG_STEP = 24; // px of drag per arrow key
let menuTouch: number | null = null;
let menuDragging = false;
let menuDragAxis = 0; // 0 = undecided, 1 = horizontal, 2 = vertical
const menuTouchStart = { x: 0, y: 0 };
const menuTouchStep = { x: 0, y: 0 };

// "Rotate your device" prompt (portrait, in game). Dismissed for the session.
let portraitPrompt: HTMLElement = NO_EL;
let portraitDismissed = false;

// Accumulated values for inMove
let moveForward = 0;
let moveRight = 0;
let moveRun = false;
let lookYaw = 0; // degrees, + = turn left
let lookPitch = 0; // degrees, + = look down

// Returned by the getters (no per-frame allocation)
const _moveInput = { forward: 0, right: 0, run: false };
const _lookDelta = { yaw: 0, pitch: 0 };

// Gyroscope state
let gyroListening = false;
let gyroPermission = "unknown"; // 'unknown' | 'pending' | 'granted' | 'denied'
let gyroLastTime = -1;
/** gyroFilter's state and result */
interface GyroFilter {
  x: number;
  y: number;
  outX: number;
  outY: number;
}
const gyroState: GyroFilter = { x: 0, y: 0, outX: 0, outY: 0 }; // gyroFilter state

// Layout inputs last applied (re-laid out when a cvar changes)
let layoutKey = "";
let layoutVersion = -1; // touch_layout.ts's tlVersion last applied
let stickScale = -1; // touch_size the stick was built for
let stickMirror = false; // touch_lefthanded the stick was built for
let editing = false; // touch_editor.ts is open: show every button, take no input
/** A button's centre, size and hidden flag (tlButton's out) */
export interface ButtonState {
  cx: number;
  cy: number;
  size: number;
  hidden: boolean;
}
const _tlButton: ButtonState = { cx: 0, cy: 0, size: 0, hidden: false }; // tlButton's out

/** A button the layout editor can pick (touchEditTargets) */
export interface EditTarget {
  id: string;
  el: HTMLElement;
  custom: number;
}

// The HUD the layout was fitted to (touchMeasureHud): the screen size and
// sbarGetFootprint's rectangles, as numbers to compare each frame
const HUD_RECTS = 4;
const hudSeen = new Float64Array(2 + HUD_RECTS * 4);
const hudEdges: { near: number; far: number; bottom: number; top: number }[] =
  []; // tlHudEdges of each rectangle
for (let i = 0; i < HUD_RECTS; i++) {
  hudEdges.push({ near: 0, far: 0, bottom: 0, top: 0 });
}
const liftButtons: { x: number; y: number; size: number }[] = []; // the default buttons, as tlHudLift takes them
for (let i = 0; i < TL_MOVABLE.length; i++) {
  liftButtons.push({ x: 0, y: 0, size: 0 });
}
// How far the HUD lifted the buttons still at their default centre (px)
let defaultLift = 0;
const _hudRect = { x: 0, y: 0, w: 0, h: 0 }; // a footprint rectangle
let insetProbe: HTMLElement = NO_EL; // reads the safe-area insets for the lift

// UI elements
let overlay: HTMLElement = NO_EL;
let moveZone: HTMLElement = NO_EL;
let lookArea: HTMLElement = NO_EL;
let pauseButton: HTMLElement = NO_EL;
let sysBar: HTMLElement = NO_EL;
let backButton: HTMLElement = NO_EL;
let keyboardButton: HTMLElement = NO_EL;
let keyboardInput: HTMLInputElement = null!; // (see NO_EL)

/**
 * Hold buttons write kbutton state directly (not via keyEvent) and aim while
 * held: dragging a finger that started on FIRE or JUMP turns the view, so the
 * player can shoot and look with one thumb. Each tracks the touches on it.
 */
interface HoldButton {
  id: string;
  label: string;
  getButton: () => KButtonLike;
  color: string;
  el: HTMLElement;
  touches: Set<number>;
  lastPos: Map<number, { x: number; y: number; t: number }>;
}
const holdButtons: HoldButton[] = [];

/** The bar buttons' names in barVisible */
type BarKey = "save" | "load" | "console" | "chat";

interface TapButton {
  id: string;
  label: string;
  command: string;
  el: HTMLElement;
  touches?: undefined; // (touchLayout tells a hold button by its touches)
}

/** A tap button in the row beside the menu button */
interface BarButton extends TapButton {
  bar: BarKey;
}

// Tap buttons send a console command
const tapButtons: TapButton[] = [];

// getButton returns the kbutton: input.ts is part of an import cycle with
// this module, so its exports can't be read while this module loads
function makeHoldButton(
  id: string,
  label: string,
  getButton: () => KButtonLike,
  color: string,
): HoldButton {
  const b: HoldButton = {
    id,
    label,
    getButton,
    color,
    el: NO_EL,
    touches: new Set(),
    lastPos: new Map(),
  };
  holdButtons.push(b);
  return b;
}

const fireButton = makeHoldButton(
  "touch-fire",
  "FIRE",
  () => touchPort.inAttack,
  "255, 90, 90",
);
const jumpButton = makeHoldButton(
  "touch-jump",
  "JUMP",
  () => touchPort.inJump,
  "110, 160, 255",
);
const weaponNextButton: TapButton = {
  id: "touch-weapon-next",
  label: "WPN▶",
  command: "impulse 10\n",
  el: NO_EL,
};
const weaponPrevButton: TapButton = {
  id: "touch-weapon-prev",
  label: "◀",
  command: "impulse 12\n",
  el: NO_EL,
};
tapButtons.push(weaponNextButton, weaponPrevButton);

// Shown only while the game says the player has weapons
function touchIsWeaponButton(id: string): boolean {
  return id === weaponNextButton.id || id === weaponPrevButton.id;
}

// Swim down: +movedown / -movedown, held like JUMP
const downButton = makeHoldButton(
  "touch-movedown",
  "DOWN",
  () => touchPort.inDown,
  "110, 220, 200",
);

// The menu button's side in px at touch_size 1
const PAUSE_SIZE = 32;

// Small buttons in a row beside the menu button. They are shown only when
// touchButtonsVisible says so. The commands are the C ones (save, load,
// toggleconsole, messagemode); the buttons are a web-only addition.
const saveButton: BarButton = {
  id: "touch-quicksave",
  label: "SAVE",
  command: "save quick\n",
  el: NO_EL,
  bar: "save",
};
const loadButton: BarButton = {
  id: "touch-quickload",
  label: "LOAD",
  command: "load quick\n",
  el: NO_EL,
  bar: "load",
};
const consoleButton: BarButton = {
  id: "touch-console",
  label: "CON",
  command: "toggleconsole\n",
  el: NO_EL,
  bar: "console",
};
const chatButton: BarButton = {
  id: "touch-chat",
  label: "CHAT",
  command: "messagemode\n",
  el: NO_EL,
  bar: "chat",
};
const barButtons: BarButton[] = [
  saveButton,
  loadButton,
  consoleButton,
  chatButton,
];
tapButtons.push(...barButtons);

// The player's own buttons (touch_layout.ts profiles), web-only: each runs a
// command like a key binding, a +command held while the finger stays on it.
// Rebuilt by touchSyncCustom when the profile changes.
interface CustomButton {
  id: string;
  el: HTMLElement;
  key: number;
  command: string;
  down: string;
  up: string;
  held: boolean;
  touches: Set<number>;
}
const customButtons: CustomButton[] = [];

// Weapon wheel (web-only: held WPN▶ opens it, the impulses it sends are the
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
const WHEEL_NAMES = ["AXE", "SG", "SSG", "NG", "SNG", "GL", "RL", "LG"];
// Slots 1-8: each weapon's item bit (quakedef.h IT_*), and the cl.stats index
// of its ammo (STAT_*), or -1 for none
const WHEEL_ITEM_BITS = [4096, 1, 2, 4, 8, 16, 32, 64];
const WHEEL_AMMO_STATS = [-1, 6, 6, 7, 7, 8, 8, 9];
const wheelWeapons: WheelWeapon[] = [];
for (let i = 0; i < 8; i++) wheelWeapons.push({ owned: false, ammo: false });
const wheelSlotEls: HTMLElement[] = [];
let wheelEl: HTMLElement = NO_EL;
let wheelTouch = -1; // identifier of the finger on WPN▶, or -1
let wheelTimer: ReturnType<typeof setTimeout> | 0 = 0;
let wheelOpen = false;
let wheelSelected: number | null = null; // 1-8 or null
const wheelCentre = { x: 0, y: 0 };

// Whether the last layout showed the weapon buttons (touchPort.hasWeapons)
let weaponsShown = true;

// What the quick buttons need (set by touchFrame)
const QUICK_SAVE_KEY = "quake_save_quick"; // host/commands/save.ts: SAVE_STORAGE_PREFIX + 'quick'
const barVisible: Record<BarKey, boolean> = {
  save: false,
  load: false,
  console: false,
  chat: false,
};
let barKey = -1;
let quickSaveExists = false;
let quickSaveChecked = 0;

/**
 * True on touch-first devices (vidIsTouchPrimary). Touchscreen laptops and
 * tablets with a trackpad return false; web_input.ts switches to touch controls
 * when they are actually touched.
 */
export function touchIsMobile(): boolean {
  if (typeof matchMedia === "function") {
    return vidIsTouchPrimary((query) => matchMedia(query));
  }

  if (typeof navigator === "undefined") return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent ?? "",
  );
}

/** True if the device has a touchscreen at all */
export function touchIsTouchCapable(): boolean {
  if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) {
    return true;
  }
  return typeof window !== "undefined" && "ontouchstart" in window;
}

// UI CREATION

function makeDiv(id: string | null, css: string): HTMLElement {
  const el = document.createElement("div");
  if (id !== null && id !== "") el.id = id;
  el.style.cssText = css;
  return el;
}

const BUTTON_CSS = `
	position: absolute;
	border-radius: 50%;
	pointer-events: auto;
	touch-action: none;
	user-select: none;
	-webkit-user-select: none;
	-webkit-touch-callout: none;
	display: flex;
	align-items: center;
	justify-content: center;
	font-family: sans-serif;
	font-weight: bold;
	color: rgba(255, 255, 255, 0.85);
	box-sizing: border-box;
`;

const SYS_BUTTON_CSS = `
	pointer-events: auto;
	touch-action: manipulation;
	user-select: none;
	-webkit-user-select: none;
	min-width: 48px;
	height: 40px;
	padding: 0 12px;
	border-radius: 8px;
	background: rgba(0, 0, 0, 0.45);
	border: 1px solid rgba(255, 255, 255, 0.35);
	color: rgba(255, 255, 255, 0.85);
	font-family: sans-serif;
	font-size: 15px;
	display: flex;
	align-items: center;
	justify-content: center;
`;

// Hover and pressed for the DOM buttons, which inline styles can't say
const TOUCH_STYLE = `
@media (hover: hover) {
  #touch-sysbar button:hover, #touch-portrait button:hover {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#touch-sysbar button:active, #touch-portrait button:active {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
`;

function touchCreateUI(container: HTMLElement): void {
  overlay = makeDiv(
    "touch-controls",
    `
		position: fixed;
		inset: 0;
		pointer-events: none;
		z-index: 200;
		display: none;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	`,
  );

  // Move stick zone (the stick appears where the thumb lands). Its z-index
  // keeps the stick, which nipplejs puts at 999, under the buttons at any
  // touch_opacity
  moveZone = makeDiv(
    "touch-move",
    `
		position: absolute;
		top: 0;
		width: 45%;
		height: 100%;
		pointer-events: auto;
		touch-action: none;
		z-index: 0;
	`,
  );

  // Look area (the rest of the screen, under the buttons)
  lookArea = makeDiv(
    "touch-look",
    `
		position: absolute;
		top: 0;
		width: 55%;
		height: 100%;
		pointer-events: auto;
		touch-action: none;
	`,
  );

  overlay.appendChild(moveZone);
  overlay.appendChild(lookArea);

  for (const b of holdButtons) {
    b.el = makeDiv(b.id, BUTTON_CSS);
    b.el.textContent = b.label;
    overlay.appendChild(b.el);
  }

  for (const b of tapButtons) {
    b.el = makeDiv(b.id, BUTTON_CSS);
    b.el.textContent = b.label;
    overlay.appendChild(b.el);
  }

  wheelEl = makeDiv(
    "touch-weapon-wheel",
    `
		position: fixed;
		left: 0;
		top: 0;
		width: 0;
		height: 0;
		pointer-events: none;
		display: none;
	`,
  );

  for (let i = 0; i < 8; i++) {
    const el = makeDiv(
      "touch-wheel-" + (i + 1),
      BUTTON_CSS + `
			background: rgba(0, 0, 0, 0.55);
			border: 2px solid rgba(255, 255, 255, 0.6);
			font-size: 14px;
		`,
    );
    el.textContent = WHEEL_NAMES[i];
    wheelEl.appendChild(el);
    wheelSlotEls.push(el);
  }

  overlay.appendChild(wheelEl);

  pauseButton = makeDiv(
    "touch-pause",
    BUTTON_CSS + `
		border-radius: 8px;
	`,
  );
  pauseButton.textContent = "❙❙";
  overlay.appendChild(pauseButton);

  // Never shown: its padding is the safe-area insets, which only CSS can read
  insetProbe = makeDiv(
    "touch-inset-probe",
    `
		position: absolute;
		visibility: hidden;
		pointer-events: none;
		padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
	`,
  );
  overlay.appendChild(insetProbe);

  container.appendChild(overlay);

  touchCreateMenuUI(container);
  touchCreateSysBar(container);
  touchCreatePortraitPrompt(container);

  touchLayout();
}

/**
 * Size and place the game controls from touch_size, touch_opacity and
 * touch_lefthanded. Positions keep clear of notches and the home indicator
 * (safe-area insets) and sit where the thumbs rest in landscape.
 */
function touchLayout() {
  if (overlay === null) return;

  const scale = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  const opacity = Math.min(Math.max(touch_opacity.value, 0.1), 1);
  const mirror = touch_lefthanded.value !== 0;
  layoutKey = touch_size.string + "|" + touch_opacity.string + "|" +
    touch_lefthanded.string;

  // The action side is the right side unless mirrored
  const near = mirror ? "left" : "right";
  const far = mirror ? "right" : "left";
  const inset = (side: string) => `env(safe-area-inset-${side}, 0px)`;

  moveZone.style[far] = "0";
  moveZone.style[near] = "";
  // nipplejs shows a held stick at opacity 1: fade its zone instead
  moveZone.style.opacity = String(opacity);
  lookArea.style[near] = "0";
  lookArea.style[far] = "";

  // The viewport, to keep every button on screen whatever size of screen the
  // profile was made on
  const vw = typeof window !== "undefined" && window.innerWidth > 0 ?
    window.innerWidth :
    0;
  const vh = typeof window !== "undefined" && window.innerHeight > 0 ?
    window.innerHeight :
    0;

  // Lift the buttons still at their default centre clear of the status bar
  // and its numbers. All by the same amount, so they keep their spacing (one
  // lifted alone could land on its neighbour); buttons the player moved stay
  // where they put them, and nothing is saved.
  touchMeasureHud();
  touchReadInsets();
  const insetNear = mirror ? touchArea.insetLeft : touchArea.insetRight;
  let m = 0;
  for (let i = 0; i < HUD_RECTS; i++) {
    const k = 2 + i * 4;
    _hudRect.x = hudSeen[k];
    _hudRect.y = hudSeen[k + 1];
    _hudRect.w = hudSeen[k + 2];
    _hudRect.h = hudSeen[k + 3];
    if (!(_hudRect.w > 0) || !(_hudRect.h > 0)) continue;
    tlHudEdges(_hudRect, vw, vh, mirror, hudEdges[m++]);
  }
  let n = 0;
  let highest = 0; // the top of the highest default button
  weaponsShown = touchPort.hasWeapons();
  for (const d of TL_MOVABLE) {
    if (!weaponsShown && touchIsWeaponButton(d.id)) continue;
    tlButton(d.id, _tlButton);
    if (_tlButton.hidden) continue;
    if (!tlAtDefault(d.id, _tlButton.cx, _tlButton.cy)) continue;
    const b = liftButtons[n++];
    b.x = insetNear + _tlButton.cx * scale;
    b.y = touchArea.insetBottom + _tlButton.cy * scale;
    b.size = _tlButton.size * scale;
    highest = Math.max(highest, b.y + b.size / 2);
  }
  // No higher than the top bar's row (12 + 32 px down), unless nothing else
  // clears the HUD: an iPhone's Safari leaves about 350 px of height, and 304
  // with two tabs. The bar's buttons are on the other side.
  const room = Math.max(vh - highest, 0);
  const maxLift = Math.max(room - 56, 0);
  defaultLift = m > 0 ?
    tlHudLift(liftButtons, n, hudEdges, m, maxLift, room) :
    0;

  // Circle centred (cx, cy) px from the near and bottom edges, raised lift
  // px. Hidden ones show faintly while the layout editor is open, so they can
  // be brought back.
  const place = (
    el: HTMLElement,
    cx: number,
    cy: number,
    size: number,
    hidden: boolean,
    lift: number,
  ) => {
    const s = size * scale;
    let x = cx * scale;
    let y = cy * scale + lift;
    if (vw > 0) x = Math.min(Math.max(x, s / 2), Math.max(vw - s / 2, s / 2));
    if (vh > 0) y = Math.min(Math.max(y, s / 2), Math.max(vh - s / 2, s / 2));
    el.style.display = hidden && !editing ? "none" : "flex";
    el.style.width = s + "px";
    el.style.height = s + "px";
    el.style[near] = `calc(${inset(near)} + ${x - s / 2}px)`;
    el.style[far] = "";
    el.style.bottom = `calc(${inset("bottom")} + ${y - s / 2}px)`;
    el.style.fontSize = Math.round(13 * scale * Math.min(size / 56, 1.5)) +
      "px";
    el.style.opacity = String(hidden ? opacity * 0.35 : opacity);
    el.style.borderStyle = hidden ? "dashed" : "solid";
  };

  // Set the border before place() picks its style
  for (const b of holdButtons) {
    b.el.style.border = `2px solid rgba(${b.color}, 0.8)`;
    touchSetButtonPressed(b, b.touches.size > 0);
  }

  for (const b of tapButtons) {
    b.el.style.border = "2px solid rgba(255, 255, 255, 0.5)";
    b.el.style.background = "rgba(0, 0, 0, 0.25)";
  }

  // The built-in buttons, from the active layout profile (touch_layout.ts)
  layoutVersion = tlState.tlVersion;
  for (const d of TL_MOVABLE) {
    const b = touchButtonById(d.id);
    if (b === null) continue;
    tlButton(d.id, _tlButton);
    place(
      b.el,
      _tlButton.cx,
      _tlButton.cy,
      _tlButton.size,
      _tlButton.hidden,
      tlAtDefault(d.id, _tlButton.cx, _tlButton.cy) ? defaultLift : 0,
    );
    // A game without weapons has no weapon buttons, in the layout editor
    // either (it picks only buttons on screen); the profile keeps their place
    if (!weaponsShown && touchIsWeaponButton(d.id)) {
      b.el.style.display = "none";
    }
    // A hold button hidden while held lets go (no touchend will come)
    if (
      _tlButton.hidden && !editing && b.touches !== undefined &&
      b.touches.size > 0
    ) {
      touchReleaseHold(b);
    }
  }

  touchSyncCustom();
  const custom = tlActive().custom;
  for (let i = 0; i < customButtons.length; i++) {
    const b = customButtons[i];
    const c = custom[i];
    b.el.style.border = "2px solid rgba(255, 210, 110, 0.7)";
    if (b.touches.size === 0) b.el.style.background = "rgba(0, 0, 0, 0.25)";
    place(b.el, c.cx, c.cy, c.size, c.hidden, 0);
    // A button hidden while held lets go
    if (c.hidden && !editing) touchReleaseCustom(b);
  }

  touchLayoutBar();

  // Menu button: top corner on the stick side, small
  const p = PAUSE_SIZE * scale;
  pauseButton.style.width = p + "px";
  pauseButton.style.height = p + "px";
  pauseButton.style[far] = `calc(${inset(far)} + 12px)`;
  pauseButton.style[near] = "";
  pauseButton.style.top = `calc(${inset("top")} + 12px)`;
  pauseButton.style.fontSize = Math.round(12 * scale) + "px";
  pauseButton.style.background = "rgba(0, 0, 0, 0.3)";
  pauseButton.style.border = "1px solid rgba(255, 255, 255, 0.5)";
  pauseButton.style.opacity = String(opacity);
  touchUpdateNotifyTop();

  // The stick size is a nipplejs option, and its zone moved if the layout
  // was mirrored: rebuild it when either changes
  if (
    stickManager !== null &&
    (scale !== stickScale || mirror !== stickMirror)
  ) {
    stickDestroy();
    stickCreate();
  }
}

// Copies the screen size and the HUD's footprint (status_bar.ts
// sbarGetFootprint, CSS px from the canvas's top left, which is the
// screen's) into hudSeen; true if any changed since the last call: the
// screen resized or turned, the HUD style, viewsize or scr_sbarscale
// changed, a deathmatch began or ended, the scoreboard opened. Runs every
// frame, so it allocates nothing.
function touchMeasureHud(): boolean {
  if (typeof window === "undefined") return false;
  const vw = window.innerWidth > 0 ? window.innerWidth : 0;
  const vh = window.innerHeight > 0 ? window.innerHeight : 0;
  let changed = touchSeenSet(0, vw);
  changed = touchSeenSet(1, vh) || changed;
  const rects = touchPort.sbarGetFootprint();
  for (let i = 0; i < HUD_RECTS; i++) {
    const k = 2 + i * 4;
    const r = i < rects.length ? rects[i] : null;
    changed = touchSeenSet(k, r !== null ? r.x : 0) || changed;
    changed = touchSeenSet(k + 1, r !== null ? r.y : 0) || changed;
    changed = touchSeenSet(k + 2, r !== null ? r.w : 0) || changed;
    changed = touchSeenSet(k + 3, r !== null ? r.h : 0) || changed;
  }
  return changed;
}

// Stores v in hudSeen[i]; true if it differed
function touchSeenSet(i: number, v: number): boolean {
  if (hudSeen[i] === v) return false;
  hudSeen[i] = v;
  return true;
}

// Reads the safe-area insets (px) from insetProbe's padding
function touchReadInsets() {
  const s = touchArea;
  s.insetTop =
    s.insetRight =
    s.insetBottom =
    s.insetLeft =
      0;
  if (insetProbe === null || typeof getComputedStyle !== "function") return;
  const cs = getComputedStyle(insetProbe);
  s.insetTop = parseFloat(cs.paddingTop) || 0;
  s.insetRight = parseFloat(cs.paddingRight) || 0;
  s.insetBottom = parseFloat(cs.paddingBottom) || 0;
  s.insetLeft = parseFloat(cs.paddingLeft) || 0;
}

// touchLayoutBar
//
// The row of small buttons (SAVE, LOAD, CON, CHAT) to the inside of the menu
// button, in the top corner on the stick side. Hidden ones leave no gap. The
// row shrinks below touch_size when it would run off a narrow screen.

// The bar's button scale: touch_size, shrunk so `count` buttons starting
// `start` px in fit `width` with a 12 px margin, but never below 0.5
export function touchBarScale(
  size: number,
  start: number,
  width: number,
  count: number,
): number {
  if (count <= 0 || width <= 0) return size;
  const fit = (width - start - 12 - 6 * (count - 1)) / (44 * count);
  return Math.max(Math.min(size, fit), 0.5);
}

function touchLayoutBar() {
  if (overlay === null) return;

  const size = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  const opacity = Math.min(Math.max(touch_opacity.value, 0.1), 1);
  const far = touch_lefthanded.value !== 0 ? "right" : "left";
  let x = 12 + PAUSE_SIZE * size + 8; // past the menu button
  let shown = 0;
  for (const b of barButtons) if (touchBarShown(b)) shown++;
  const width =
    typeof window !== "undefined" && typeof window.innerWidth === "number" ?
      window.innerWidth :
      0;
  const scale = touchBarScale(size, x, width, shown);
  const w = 44 * scale;
  const h = 32 * scale;

  for (const b of barButtons) {
    if (!touchBarShown(b)) {
      b.el.style.display = "none";
      continue;
    }

    b.el.style.display = "flex";
    b.el.style.borderStyle = tlHidden(b.id) ? "dashed" : "solid";
    b.el.style.borderRadius = "8px";
    b.el.style.width = w + "px";
    b.el.style.height = h + "px";
    b.el.style.top = "calc(env(safe-area-inset-top, 0px) + 12px)";
    b.el.style[far] = `calc(env(safe-area-inset-${far}, 0px) + ${x}px)`;
    b.el.style[far === "left" ? "right" : "left"] = "";
    b.el.style.bottom = "";
    b.el.style.fontSize = Math.round(11 * scale) + "px";
    b.el.style.opacity = String(tlHidden(b.id) ? opacity * 0.35 : opacity);
    x += w + 6;
  }
  touchUpdateNotifyTop();
}

// A bar button shows when the game wants it and the layout doesn't hide it.
// The layout editor shows all four, so each can be hidden or brought back.
function touchBarShown(b: BarButton): boolean {
  if (editing) return true;
  return barVisible[b.bar] !== false && !tlHidden(b.id);
}

// Measure the top buttons for a client program's HUD (touchArea), and tell the
// console how far down they reach, so the notify lines (pickup messages) start
// below them. Nothing covers the top when the game controls are hidden.
function touchUpdateNotifyTop() {
  const s = touchArea;
  s.barLeft =
    s.barTop =
    s.barRight =
    s.barBottom =
      0;
  if (
    enabled === false || pauseButton === null ||
    typeof pauseButton.getBoundingClientRect !== "function"
  ) {
    touchPort.conSetNotifyTop(0);
    return;
  }
  const pause = pauseButton.getBoundingClientRect();
  s.barLeft = pause.left;
  s.barTop = pause.top;
  s.barRight = pause.right;
  s.barBottom = pause.bottom;
  for (const b of barButtons) {
    if (b.el.style.display === "none") continue;
    const r = b.el.getBoundingClientRect();
    s.barLeft = Math.min(s.barLeft, r.left);
    s.barRight = Math.max(s.barRight, r.right);
    s.barBottom = Math.max(s.barBottom, r.bottom);
  }
  touchPort.conSetNotifyTop(s.barBottom > 0 ? s.barBottom + 4 : 0);
}

function touchSetButtonPressed(b: HoldButton, pressed: boolean): void {
  if (b.el === null) return;
  b.el.style.background = pressed ?
    `rgba(${b.color}, 0.35)` :
    "rgba(0, 0, 0, 0.2)";
}

/** Create fullscreen touch area for menu tap-to-select */
function touchCreateMenuUI(container: HTMLElement): void {
  menuOverlay = makeDiv(
    "touch-menu-controls",
    `
		position: fixed;
		inset: 0;
		display: none;
		z-index: 199;
		pointer-events: auto;
		touch-action: none;
	`,
  );

  menuOverlay.addEventListener("touchstart", onMenuTouchStart, {
    passive: false,
  });
  menuOverlay.addEventListener("touchmove", onMenuTouchMove, {
    passive: false,
  });
  menuOverlay.addEventListener("touchend", onMenuTouchEnd, { passive: false });
  menuOverlay.addEventListener("touchcancel", onMenuTouchEnd, {
    passive: false,
  });

  container.appendChild(menuOverlay);
}

/**
 * A full-screen "Rotate your device" card for portrait. The view keeps the
 * vertical FOV of the 4:3 default (fov 90 at 4:3 is about 74 degrees
 * vertically), so a portrait screen shows only about 38 degrees across. Tap to
 * dismiss; it stays dismissed for the session, since foldables and tablets
 * near square may never leave "portrait" by the innerHeight > innerWidth test.
 */
function touchCreatePortraitPrompt(container: HTMLElement): void {
  portraitPrompt = makeDiv(
    "touch-portrait",
    `
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: none;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
		background: rgba(0, 0, 0, 0.8);
		color: rgba(255, 255, 255, 0.9);
		font-family: sans-serif;
		text-align: center;
		z-index: 202;
		pointer-events: auto;
		touch-action: manipulation;
		user-select: none;
		-webkit-user-select: none;
		cursor: pointer;
	`,
  );

  const icon = makeDiv(null, "font-size: 56px; line-height: 1.2;");
  icon.textContent = "\u21BB";
  const title = makeDiv(
    null,
    "font-size: 22px; font-weight: bold; margin: 8px 16px;",
  );
  title.textContent = "Rotate your device";
  const hint = makeDiv(null, "font-size: 14px; opacity: 0.7; margin: 0 16px;");
  hint.textContent = "Landscape gives a wider view. Tap to continue.";
  portraitPrompt.appendChild(icon);
  portraitPrompt.appendChild(title);
  portraitPrompt.appendChild(hint);
  // its click reaches the card's listener; this is for keys and screen readers
  const proceed = document.createElement("button");
  proceed.type = "button";
  proceed.textContent = "Continue";
  proceed.style.cssText = SYS_BUTTON_CSS + "margin-top: 16px;";
  portraitPrompt.appendChild(proceed);

  keepPressFromGame(portraitPrompt);
  portraitPrompt.addEventListener("click", () => {
    portraitDismissed = true;
    touchUpdatePortraitPrompt();
  });

  container.appendChild(portraitPrompt);
}

/**
 * Show the prompt while the game controls are up (touch mode, in game),
 * the window is portrait and it has not been dismissed. Menus, the console
 * and landscape hide it. Called on enable, disable, resize and rotation.
 */
function touchUpdatePortraitPrompt() {
  if (portraitPrompt === null) return;

  const portrait = typeof window !== "undefined" &&
    window.innerHeight > window.innerWidth;
  portraitPrompt.style.display =
    (enabled === true && portrait === true && portraitDismissed === false) ?
      "flex" :
      "none";
}

// The portrait prompt and the button bar depend on the window size
function touchOnResize() {
  touchUpdatePortraitPrompt();
  touchReadInsets(); // a phone turned end for end keeps its size, not its notch
  touchLayoutBar();
}

/**
 * Back (Escape) and keyboard buttons, shown in menus, the console and chat,
 * where there is no keyboard to press Escape or type with. The keyboard button
 * focuses an off-screen text field, whose input is forwarded as Quake keys.
 */
function touchCreateSysBar(container: HTMLElement): void {
  sysBar = makeDiv(
    "touch-sysbar",
    `
		position: fixed;
		top: calc(env(safe-area-inset-top, 0px) + 10px);
		right: calc(env(safe-area-inset-right, 0px) + 10px);
		display: none;
		gap: 8px;
		z-index: 201;
		pointer-events: none;
	`,
  );

  backButton = makeSysButton("touch-back", "← Back");
  keyboardButton = makeSysButton("touch-keyboard", "⌨");
  typeof keyboardButton.setAttribute === "function" &&
    keyboardButton.setAttribute("aria-label", "Keyboard");
  sysBar.appendChild(backButton);
  sysBar.appendChild(keyboardButton);

  // No preventDefault: the tap must stay a click, which is what lets
  // focus() open the soft keyboard on iOS
  backButton.addEventListener("click", () => {
    touchPort.sUnlockAudio();
    touchHideKeyboard();
    pressKey(K_ESCAPE);
  });
  keyboardButton.addEventListener("click", touchToggleKeyboard);

  keyboardInput = document.createElement("input");
  keyboardInput.id = "touch-keyboard-input";
  keyboardInput.type = "text";
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("aria-label", "Text to send to the game");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocapitalize", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocomplete", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocorrect", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("spellcheck", "false");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("enterkeyhint", "send");
  // 16px stops iOS zooming in on focus; off-screen but focusable
  keyboardInput.style.cssText = `
		position: fixed;
		left: -1000px;
		top: 0;
		width: 10px;
		height: 10px;
		font-size: 16px;
		opacity: 0;
	`;
  keyboardInput.addEventListener("input", onKeyboardInput);
  keyboardInput.addEventListener("keydown", onKeyboardKeyDown);

  container.appendChild(sysBar);
  container.appendChild(keyboardInput);

  const style = document.createElement("style");
  style.textContent = TOUCH_STYLE;
  document.head?.appendChild(style);
}

// Browsers send a mousedown before a tap's click, and web_input.ts listens for
// it on the body. Without this a tap on a page button is also a MOUSE1 press:
// in a menu it counts as a tap outside the rows, which is Escape.
function keepPressFromGame(el: HTMLElement): void {
  el.addEventListener("mousedown", (e) => e.stopPropagation());
}

// A button that leaves the focus where it is: one that took it on a tap would
// close the soft keyboard before its click could see the field focused
function makeSysButton(id: string, text: string): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.id = id;
  el.style.cssText = SYS_BUTTON_CSS + "margin: 0;";
  el.textContent = text;
  el.addEventListener("mousedown", (e) => e.preventDefault());
  keepPressFromGame(el);
  return el;
}

// ON-SCREEN KEYBOARD
//
// Mobile keyboards often send keydown with key "Unidentified", so text comes
// from the input event and the field is emptied after each one. Enter and
// Backspace on an empty field only arrive as keydown.

/** The "input" event as the on-screen keyboard fires it (an InputEvent) */
type KeyboardInputEvent = Event & { inputType?: string; data?: string | null };

function onKeyboardInput(e: KeyboardInputEvent): void {
  const type = e.inputType ?? "";
  if (type.startsWith("delete")) {
    pressKey(K_BACKSPACE);
  } else if (type === "insertLineBreak") {
    pressKey(K_ENTER);
  } else {
    const text = e.data != null ? e.data : keyboardInput.value;
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code >= 32 && code < 127) pressKey(code);
    }
  }

  keyboardInput.value = "";
}

function onKeyboardKeyDown(e: KeyboardEvent): void {
  if (e.key === "Enter") {
    // an input method's Enter ends the composition, not the line
    if (e.isComposing) return;
    e.preventDefault();
    pressKey(K_ENTER);
  } else if (e.key === "Backspace" && keyboardInput.value === "") {
    e.preventDefault();
    pressKey(K_BACKSPACE);
  } else if (e.key === "Escape") {
    e.preventDefault();
    touchHideKeyboard();
    pressKey(K_ESCAPE);
  }
}

function touchToggleKeyboard() {
  if (keyboardInput === null) return;
  touchPort.sUnlockAudio();

  if (
    typeof document !== "undefined" && document.activeElement === keyboardInput
  ) {
    keyboardInput.blur();
  } else {
    keyboardInput.value = "";
    keyboardInput.focus();
  }
}

function touchHideKeyboard() {
  if (
    keyboardInput !== null && typeof document !== "undefined" &&
    document.activeElement === keyboardInput
  ) keyboardInput.blur();
}

// Menu touch handlers
//
// A tap (released without dragging) selects the menu item under the finger.
// Dragging sends arrow keys, one per MENU_DRAG_STEP pixels along the first
// axis moved: up/down moves the cursor, left/right adjusts sliders and
// options. The menus only take taps, so drags go through keyEvent.

function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }

  return null;
}

function pressKey(key: number): void {
  touchPort.keyEvent(key, true);
  touchPort.keyEvent(key, false);
}

function onMenuTouchStart(e: TouchEvent): void {
  e.preventDefault();

  // Unlock audio on first user gesture
  touchPort.sUnlockAudio();

  if (menuTouch !== null || e.changedTouches.length === 0) return;

  const touch = e.changedTouches[0];
  menuTouch = touch.identifier;
  menuDragging = false;
  menuDragAxis = 0;
  menuTouchStart.x = touch.clientX;
  menuTouchStart.y = touch.clientY;
  menuTouchStep.x = touch.clientX;
  menuTouchStep.y = touch.clientY;
}

function onMenuTouchMove(e: TouchEvent): void {
  e.preventDefault();

  if (menuTouch === null) return;
  const touch = findTouch(e.changedTouches, menuTouch);
  if (touch === null) return;

  if (menuDragAxis === 0) {
    const dx = Math.abs(touch.clientX - menuTouchStart.x);
    const dy = Math.abs(touch.clientY - menuTouchStart.y);
    if (dx < MENU_DRAG_STEP && dy < MENU_DRAG_STEP) return;
    menuDragAxis = dx >= dy ? 1 : 2;
    menuDragging = true;
  }

  if (menuDragAxis === 1) {
    while (touch.clientX - menuTouchStep.x >= MENU_DRAG_STEP) {
      pressKey(K_RIGHTARROW);
      menuTouchStep.x += MENU_DRAG_STEP;
    }

    while (menuTouchStep.x - touch.clientX >= MENU_DRAG_STEP) {
      pressKey(K_LEFTARROW);
      menuTouchStep.x -= MENU_DRAG_STEP;
    }
  } else {
    while (touch.clientY - menuTouchStep.y >= MENU_DRAG_STEP) {
      pressKey(K_DOWNARROW);
      menuTouchStep.y += MENU_DRAG_STEP;
    }

    while (menuTouchStep.y - touch.clientY >= MENU_DRAG_STEP) {
      pressKey(K_UPARROW);
      menuTouchStep.y -= MENU_DRAG_STEP;
    }
  }
}

function onMenuTouchEnd(e: TouchEvent): void {
  e.preventDefault();

  menuHandleTouchEnd(e);

  // touchend is a user activation: if the tap just switched gyro aiming on,
  // iOS can show its motion permission prompt now
  if (e.type === "touchend") gyroRequestPermission();
}

function menuHandleTouchEnd(e: TouchEvent): void {
  if (menuTouch === null) return;
  const touch = findTouch(e.changedTouches, menuTouch);
  if (touch === null) return;

  menuTouch = null;

  if (menuDragging || e.type === "touchcancel" || menuTouchCallback == null) {
    return;
  }

  // Tap: pass coordinates relative to the surface the menu is drawn into
  const surface = menuSurfaceGetter !== null ? menuSurfaceGetter() : null;
  if (
    surface != null &&
    typeof surface.getBoundingClientRect === "function"
  ) {
    const rect = surface.getBoundingClientRect();
    menuTouchCallback(
      touch.clientX - rect.left,
      touch.clientY - rect.top,
      rect.width,
      rect.height,
      true,
    );
  } else {
    menuTouchCallback(
      touch.clientX,
      touch.clientY,
      window.innerWidth,
      window.innerHeight,
      true,
    );
  }
}

// GAME TOUCH HANDLERS

function haptic(ms: number): void {
  if (touch_haptics.value === 0 || typeof navigator === "undefined") return;
  if (typeof navigator.vibrate !== "function") return; // iOS has none
  // Chrome logs an error for vibrate before the first real tap
  if (
    navigator.userActivation !== undefined &&
    !navigator.userActivation.hasBeenActive
  ) {
    return;
  }
  navigator.vibrate(ms);
}

/**
 * How much more each pixel of drag turns on this screen: 1 on a phone, more
 * on a tablet, so the same fraction of the screen turns as far.
 */
export function touchLookScreenScale(width: number, height: number): number {
  const side = Math.min(width, height);
  if (!(side > LOOK_SCREEN_REF)) return 1;
  return Math.min(side / LOOK_SCREEN_REF, LOOK_SCREEN_MAX);
}

/** Sets lookScale for a new aiming touch (not per move: matchMedia allocates). */
function touchUpdateLookScale() {
  lookScale = touch_look_screen.value !== 0 && typeof window !== "undefined" &&
      touchIsMobile() ?
    touchLookScreenScale(window.innerWidth, window.innerHeight) :
    1;
}

/**
 * The acceleration gain for a drag of (dx, dy) reference pixels over dt
 * seconds: 1 + accel * speed / LOOK_ACCEL_SPEED, at most LOOK_ACCEL_MAX.
 */
export function touchLookGain(
  dx: number,
  dy: number,
  dt: number,
  accel: number,
): number {
  if (accel <= 0) return 1;
  // (a missing timestamp counts as the shortest gap)
  const speed = Math.hypot(dx, dy) / (dt > LOOK_MIN_DT ? dt : LOOK_MIN_DT);
  return Math.min(1 + accel * speed / LOOK_ACCEL_SPEED, LOOK_ACCEL_MAX);
}

/** Turns the view for a drag of (dx, dy) CSS pixels over dt seconds. */
function addLook(dx: number, dy: number, dt: number): void {
  dx *= lookScale;
  dy *= lookScale;
  const k = LOOK_DEGREES_PER_PX * touch_sensitivity.value *
    touchLookGain(dx, dy, dt, touch_look_accel.value);
  lookYaw -= dx * k;
  lookPitch += dy * k;
}

function onLookTouchStart(e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();

  for (const touch of e.changedTouches) {
    if (lookTouch !== null) break;
    lookTouch = touch.identifier;
    lastLookPos.x = touch.clientX;
    lastLookPos.y = touch.clientY;
    lastLookPos.t = e.timeStamp;
    touchUpdateLookScale();
  }
}

function onLookTouchMove(e: TouchEvent): void {
  e.preventDefault();

  const touch = lookTouch !== null ?
    findTouch(e.changedTouches, lookTouch) :
    null;
  if (touch === null) return;

  addLook(
    touch.clientX - lastLookPos.x,
    touch.clientY - lastLookPos.y,
    (e.timeStamp - lastLookPos.t) / 1000,
  );
  lastLookPos.x = touch.clientX;
  lastLookPos.y = touch.clientY;
  lastLookPos.t = e.timeStamp;
}

function onLookTouchEnd(e: TouchEvent): void {
  e.preventDefault();

  if (lookTouch !== null && findTouch(e.changedTouches, lookTouch) !== null) {
    lookTouch = null;
  }
  onGameTouchEnd(e);
}

// touchend is a user activation (touchstart is not in Chrome): fullscreen
// and the iOS motion permission prompt can only be requested from it
function onGameTouchEnd(e: TouchEvent): void {
  if (e.type !== "touchend") return;
  touchRequestFullscreen();
  gyroUpdate(true);
}

function onHoldTouchStart(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();

  for (const touch of e.changedTouches) {
    if (b.touches.size === 0) {
      b.getButton().state |= 1 + 2; // down + impulse down
      touchSetButtonPressed(b, true);
      haptic(12);
    }

    b.touches.add(touch.identifier);
    b.lastPos.set(touch.identifier, {
      x: touch.clientX,
      y: touch.clientY,
      t: e.timeStamp,
    });
    touchUpdateLookScale();
  }
}

function onHoldTouchMove(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();

  for (const touch of e.changedTouches) {
    const last = b.lastPos.get(touch.identifier);
    if (last === undefined) continue;
    addLook(
      touch.clientX - last.x,
      touch.clientY - last.y,
      (e.timeStamp - last.t) / 1000,
    );
    last.x = touch.clientX;
    last.y = touch.clientY;
    last.t = e.timeStamp;
  }
}

function onHoldTouchEnd(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();

  for (const touch of e.changedTouches) {
    b.touches.delete(touch.identifier);
    b.lastPos.delete(touch.identifier);
  }

  if (b.touches.size === 0) touchReleaseHold(b);
  onGameTouchEnd(e);
}

function touchReleaseHold(b: HoldButton): void {
  const kbutton = b.getButton();
  if (kbutton.state & 1) {
    kbutton.state &= ~1; // up
    kbutton.state |= 4; // impulse up
  }

  b.touches.clear();
  b.lastPos.clear();
  touchSetButtonPressed(b, false);
}

function onTapTouchStart(b: TapButton, e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();
  touchPort.cbufAddText(b.command);
  haptic(8);
  b.el.style.background = "rgba(255, 255, 255, 0.3)";
}

function onTapTouchEnd(b: TapButton, e: TouchEvent): void {
  e.preventDefault();
  if (e.targetTouches == null || e.targetTouches.length === 0) {
    b.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
  onGameTouchEnd(e);
}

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
  if (wheelEl === null || weaponNextButton.el === null) return;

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
  wheelEl.style.display = "block";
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
function touchWheelClose() {
  if (wheelTimer !== 0) {
    clearTimeout(wheelTimer);
    wheelTimer = 0;
  }

  wheelTouch = -1;
  wheelOpen = false;
  wheelSelected = null;
  if (wheelEl !== null) wheelEl.style.display = "none";
  if (weaponNextButton.el !== null) {
    weaponNextButton.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
}

function onWheelTouchStart(e: TouchEvent): void {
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

function onWheelTouchMove(e: TouchEvent): void {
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

function onWheelTouchEnd(e: TouchEvent): void {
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

function onWheelTouchCancel(e: TouchEvent): void {
  e.preventDefault();
  if (findTouch(e.changedTouches, wheelTouch) === null) return;
  touchWheelClose();
}

function onPauseTouchStart(e: TouchEvent): void {
  e.preventDefault();
  pressKey(K_ESCAPE);
}

// Listener table, so Enable/Disable add and remove the same functions
interface GameListener {
  el: HTMLElement;
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel";
  fn: (e: TouchEvent) => void;
}
const gameListeners: GameListener[] = [];

function touchBuildListeners(): void {
  const add = (
    el: HTMLElement,
    type: GameListener["type"],
    fn: (e: TouchEvent) => void,
  ) => gameListeners.push({ el, type, fn });

  add(lookArea, "touchstart", onLookTouchStart);
  add(lookArea, "touchmove", onLookTouchMove);
  add(lookArea, "touchend", onLookTouchEnd);
  add(lookArea, "touchcancel", onLookTouchEnd);

  // The stick itself uses pointer events (nipplejs). Its touch events are
  // cancelled so no compatibility mousedown reaches the canvas (that would
  // be +attack), and touchend asks for fullscreen and the gyro permission.
  const cancel = (e: TouchEvent) => e.preventDefault();
  add(moveZone, "touchstart", (e) => {
    cancel(e);
    touchPort.sUnlockAudio();
  });
  add(moveZone, "touchmove", cancel);
  add(moveZone, "touchend", (e) => {
    cancel(e);
    onGameTouchEnd(e);
  });
  add(moveZone, "touchcancel", cancel);

  for (const b of holdButtons) {
    add(b.el, "touchstart", (e) => onHoldTouchStart(b, e));
    add(b.el, "touchmove", (e) => onHoldTouchMove(b, e));
    add(b.el, "touchend", (e) => onHoldTouchEnd(b, e));
    add(b.el, "touchcancel", (e) => onHoldTouchEnd(b, e));
  }

  for (const b of tapButtons) {
    if (b === weaponNextButton) {
      add(b.el, "touchstart", onWheelTouchStart);
      add(b.el, "touchmove", onWheelTouchMove);
      add(b.el, "touchend", onWheelTouchEnd);
      add(b.el, "touchcancel", onWheelTouchCancel);
      continue;
    }

    add(b.el, "touchstart", (e) => onTapTouchStart(b, e));
    add(b.el, "touchend", (e) => onTapTouchEnd(b, e));
    add(b.el, "touchcancel", (e) => onTapTouchEnd(b, e));
  }

  add(pauseButton, "touchstart", onPauseTouchStart);
}

// MOVE STICK (nipplejs)

// Load nipplejs on demand (bundled as a separate chunk by Vite, or resolved
// through the page's import map in unbundled dev).
function stickLoad(): Promise<void> {
  if (nippleLoad !== null) return nippleLoad;

  nippleLoad = import("nipplejs").then((mod) => {
    nipplejs = mod.default ?? mod;
    if (enabled && stickManager === null) stickCreate();
  }).catch((err) => {
    // Try again on the next touchEnable (e.g. back online)
    nippleLoad = null;
    console.warn(
      "Touch: could not load the move stick (nipplejs):",
      err.message,
    );
  });

  return nippleLoad;
}

function stickCreate(): void {
  if (nipplejs === null || moveZone === null || stickManager !== null) return;

  const scale = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  stickScale = scale;
  stickMirror = touch_lefthanded.value !== 0;
  stickManager = nipplejs.create({
    zone: moveZone,
    mode: "dynamic",
    size: Math.round(JOYSTICK_SIZE * scale),
    // A see-through base, so it doesn't hide the game, under a solid knob
    // (nipplejs draws the knob at half opacity)
    color: { front: "white", back: "rgba(255, 255, 255, 0.25)" },
    fadeTime: 120,
    multitouch: false,
  });

  // nipplejs 1.x passes one event object; 0.x passed ( event, data )
  stickManager.on("start", () => {
    touchPort.sUnlockAudio();
  });
  stickManager.on("move", (evt, data) => {
    const d = data ?? evt?.data;
    if (d != null && d.vector != null) {
      touchSetJoystick(d.vector.x, -d.vector.y);
    }
  });
  stickManager.on("end", () => {
    touchResetJoystick();
  });
}

function stickDestroy(): void {
  if (stickManager === null) return;
  stickManager.destroy(); // emits no 'end' for a stick still held
  stickManager = null;
  touchResetJoystick();
}

/**
 * x, y: knob offset as a fraction of the radius (screen axes, y down).
 * Applies the deadzone, then ramps the magnitude linearly from 0 at the
 * deadzone edge to 1 at JOYSTICK_FULL. inMove multiplies it by
 * cl_movespeedkey, so the response is continuous: walk speed (1x
 * cl_forwardspeed) lands mid-throw and run speed (cl_movespeedkey x) at full
 * deflection, with no jump between them. `run` only flags full deflection.
 */
export function touchSetJoystick(x: number, y: number): void {
  const mag = Math.sqrt(x * x + y * y);

  if (mag < JOYSTICK_DEADZONE) {
    moveRight = 0;
    moveForward = 0;
    moveRun = false;
    return;
  }

  const t = Math.min(
    (mag - JOYSTICK_DEADZONE) / (JOYSTICK_FULL - JOYSTICK_DEADZONE),
    1,
  );
  moveRun = t >= 1;
  const scale = t / mag;

  // Note: Y is inverted (up = forward = positive)
  moveRight = x * scale;
  moveForward = -y * scale;
}

function touchResetJoystick(): void {
  moveForward = 0;
  moveRight = 0;
  moveRun = false;
}

/**
 * Release FIRE/JUMP if touch is holding them, reset the stick and look
 * tracking. Called by touchDisable and on focus loss.
 */
export function touchReleaseButtons(): void {
  for (const b of holdButtons) touchReleaseHold(b);
  for (const b of customButtons) touchReleaseCustom(b);
  touchWheelClose();
  touchResetJoystick();
  lookTouch = null;
  lookYaw = 0;
  lookPitch = 0;
  menuTouch = null;
}

// GYRO AIMING
//
// devicemotion rotationRate is angular velocity in degrees per second about the
// device axes (alpha: x, short edge; beta: y, long edge; gamma: z, out of the
// screen). That is the order Chromium and WebKit fill in and the spec's getters
// describe, though one worked example in the spec still shows the order of
// deviceorientation's angles. It is rotated into screen axes for the current orientation, then
// integrated over the time between events: rotation about the screen's
// vertical axis turns, about its horizontal axis pitches. Rotation about the
// screen normal (roll) is added to yaw ("local space" gyro), so turning while
// the phone is tilted back still turns. touch_gyro_sensitivity 1 maps a real
// degree to a view degree.

function onDeviceMotion(e: DeviceMotionEvent): void {
  if (!enabled) return;

  const r = e.rotationRate;
  const t = typeof e.timeStamp === "number" ? e.timeStamp : performance.now();
  const last = gyroLastTime;
  gyroLastTime = t;

  if (
    r == null || r.alpha == null || r.beta == null || r.gamma == null ||
    last < 0
  ) return;

  // Skip the first event after a pause instead of integrating the gap
  const dt = (t - last) / 1000;
  if (dt > 0.25) {
    gyroState.x = 0; // and start smoothing afresh
    gyroState.y = 0;
    return;
  }
  if (dt <= 0) return;

  const angle = gyroScreenAngle() * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);

  // Device axes to screen axes (x right, y up, z towards the viewer)
  const wx = r.alpha * c - r.beta * s;
  const wy = r.alpha * s + r.beta * c;
  const wz = r.gamma;

  if (
    !gyroModeActive(
      touch_gyro.value,
      touchAiming(),
      fireButton.touches.size > 0,
    )
  ) {
    gyroState.x = 0;
    gyroState.y = 0;
    return;
  }

  gyroFilter(
    gyroState,
    wy + wz,
    wx,
    dt,
    touch_gyro_deadzone.value,
    touch_gyro_smooth.value,
  );
  const k = touch_gyro_sensitivity.value * dt;
  lookYaw += gyroState.outX * k; // counter-clockwise from above = turn left
  lookPitch -= gyroState.outY * k; // top edge towards the viewer (camera tilts up) = look up
}

/** A finger is aiming: on the look area or on a hold button (they aim too). */
function touchAiming(): boolean {
  if (lookTouch !== null) return true;
  for (const b of holdButtons) {
    if (b.touches.size > 0) return true;
  }
  return false;
}

/**
 * Whether touch_gyro's mode turns the view now: 1 always, 2 while a finger is
 * aiming, 3 while FIRE is held.
 */
export function gyroModeActive(
  mode: number,
  aiming: boolean,
  firing: boolean,
): boolean {
  if (mode === 1) return true;
  if (mode === 2) return aiming;
  if (mode === 3) return firing;
  return false;
}

/**
 * Smooths and tightens one gyro sample (degrees per second, yaw and pitch
 * rates) into f.outX / f.outY. Smoothing is an exponential moving average
 * with time constant smooth (seconds). Below deadzone degrees per second the
 * rate is scaled by speed / deadzone (JoyShockMapper's "tightening"), so slow
 * drift fades out without a jump at the edge.
 */
export function gyroFilter(
  f: GyroFilter,
  yaw: number,
  pitch: number,
  dt: number,
  deadzone: number,
  smooth: number,
): void {
  if (smooth > 0) {
    const a = 1 - Math.exp(-dt / smooth);
    f.x += (yaw - f.x) * a;
    f.y += (pitch - f.y) * a;
  } else {
    f.x = yaw;
    f.y = pitch;
  }

  let k = 1;
  if (deadzone > 0) {
    const speed = Math.hypot(f.x, f.y);
    if (speed < deadzone) k = speed / deadzone;
  }
  f.outX = f.x * k;
  f.outY = f.y * k;
}

/** DeviceMotionEvent, with the permission request only iOS Safari adds */
interface MotionEventClass {
  prototype: DeviceMotionEvent;
  requestPermission?: () => Promise<string>;
}

function gyroMotionEvent(): MotionEventClass | null {
  return typeof DeviceMotionEvent !== "undefined" ? DeviceMotionEvent : null;
}

function gyroScreenAngle(): number {
  if (
    typeof screen !== "undefined" && screen.orientation !== undefined &&
    typeof screen.orientation.angle === "number"
  ) {
    return screen.orientation.angle;
  }
  if (typeof window !== "undefined" && typeof window.orientation === "number") {
    return (window.orientation + 360) % 360;
  }
  return 0;
}

/**
 * Start or stop listening to match touch_gyro while the game controls are up.
 * fromGesture: we are inside a user activation, so iOS may show its motion
 * permission prompt now (it refuses outside one).
 */
function gyroUpdate(fromGesture: boolean): void {
  const want = enabled && touch_gyro.value !== 0;

  if (!want) {
    gyroStop();
    return;
  }

  if (gyroListening || typeof window === "undefined") return;

  const DME = gyroMotionEvent();
  if (DME === null) return;

  if (
    typeof DME.requestPermission !== "function" || gyroPermission === "granted"
  ) {
    gyroStart();
    return;
  }

  if (fromGesture) gyroRequestPermission();
}

/**
 * iOS only: ask for motion sensor access while touch_gyro is on. Must run
 * inside a user activation (touchend). gyroUpdate starts listening once it is
 * granted and the game controls are up.
 */
function gyroRequestPermission(): void {
  if (touch_gyro.value === 0 || gyroPermission !== "unknown") return;

  const DME = gyroMotionEvent();
  if (DME === null || typeof DME.requestPermission !== "function") return;

  gyroPermission = "pending";
  DME.requestPermission().then((result) => {
    gyroPermission = result === "granted" ? "granted" : "denied";
    if (gyroPermission === "granted") gyroUpdate(false);
    else {console.log(
        "Touch: motion sensor permission denied, gyro aiming is off",
      );}
  }).catch((err) => {
    // Not from a gesture after all: ask again on the next tap
    gyroPermission = "unknown";
    console.log("Touch: motion sensor permission error:", err.message);
  });
}

function gyroStart(): void {
  if (gyroListening) return;
  gyroListening = true;
  gyroLastTime = -1;
  gyroState.x = 0;
  gyroState.y = 0;
  window.addEventListener("devicemotion", onDeviceMotion);
}

function gyroStop(): void {
  if (!gyroListening) return;
  gyroListening = false;
  window.removeEventListener("devicemotion", onDeviceMotion);
}

/**
 * Called every frame: re-lays out the controls and starts or stops the gyro
 * when the touch cvars change (from the menu or the console)
 */
export function touchFrame(): void {
  if (!initialized) return;

  const key = touch_size.string + "|" + touch_opacity.string + "|" +
    touch_lefthanded.string;
  if (
    touchMeasureHud() || key !== layoutKey ||
    tlState.tlVersion !== layoutVersion ||
    touchPort.hasWeapons() !== weaponsShown
  ) {
    touchLayout();
  }

  if ((touch_gyro.value !== 0) !== gyroListening) gyroUpdate(false);

  touchUpdateBar();
}

// AIM ASSIST
//
// Web-only, no C counterpart. Touch aiming is coarse, so touch_aimassist
// widens or narrows the cone pfAim searches for a target, by setting the
// server's sv_aim (the cosine of the cone's half-angle). pfAim is unchanged:
// it keeps the view's heading and only takes the target's height, so a wider
// cone helps with vertical aim. Only the browser's own server reads sv_aim
// (single player and games this browser hosts, where it applies to every
// player); an online room runs its own.

// The level last written to sv_aim. Level 0, the default, matches sv_aim's
// default of 1, so nothing is written until the slider or a config says
// otherwise; a saved level is applied on the first frame.
// The Local game page's Autoaim row (cvars.ts) writes sv_aim too; the
// one changed last wins, as with a console sv_aim. The slider shows sv_aim.
let aimAssistApplied = 0;

/**
 * Writes sv_aim when touch_aimassist changes (from the menu or the console).
 * Called every client frame, in touch mode or not: the menu row is on every
 * device, and any mouse movement leaves touch mode.
 */
export function touchAimAssistFrame(): void {
  const level = touchAimAssistLevel(touch_aimassist.value);
  if (level === aimAssistApplied) return;
  if (touchPort.cvarFindVar("sv_aim") === null) return;
  aimAssistApplied = level;
  touchPort.cvarSetValue("sv_aim", touchAimAssistCone(level));
}

/**
 * Which of the small buttons show. Quick save and load need a local
 * single-player game (the C's save refuses anything else), and load needs the
 * slot to exist; chat is for games with other players. Fills out and returns it.
 */
export function touchButtonsVisible(
  singleplayer: boolean,
  multiplayer: boolean,
  quickSave: boolean,
  out: Record<BarKey, boolean>,
): Record<BarKey, boolean> {
  out.save = singleplayer;
  out.load = singleplayer && quickSave;
  out.console = singleplayer || multiplayer;
  out.chat = multiplayer;
  return out;
}

// Whether the quick slot is in persistent settings. Checks presence rather
// than reading the (large) save, and only twice a second.
function touchCheckQuickSave(): void {
  const now = Date.now();
  if (now - quickSaveChecked < 500 && now >= quickSaveChecked) return;
  quickSaveChecked = now;
  quickSaveExists = storageHasSetting(QUICK_SAVE_KEY);
}

function touchUpdateBar(): void {
  const cl = touchPort.cl;
  const cls = touchPort.cls;
  const server = touchPort.server;
  if (
    overlay === null || cls === null || cl === null ||
    cls.state !== ca_connected || cl.worldmodel === null
  ) return;

  const playing = cls.demoplayback === false;
  const singleplayer = playing && server !== null &&
    server.active === true && server.maxClients === 1 &&
    cl.intermission === 0;
  const multiplayer = playing && singleplayer === false &&
    cl.intermission === 0;
  if (singleplayer) touchCheckQuickSave();

  touchButtonsVisible(singleplayer, multiplayer, quickSaveExists, barVisible);
  const key = (barVisible.save ? 1 : 0) | (barVisible.load ? 2 : 0) |
    (barVisible.console ? 4 : 0) | (barVisible.chat ? 8 : 0);

  if (key !== barKey) {
    barKey = key;
    touchLayoutBar();
  }
}

/** Safari's prefixed fullscreen API, which lib.dom no longer declares */
interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void>;
}

interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void>;
}

function touchWebkitDoc(): WebkitDocument {
  return document;
}

// The fullscreen element, standard or webkit-prefixed; null when there is none
// (the prefixed field is undefined where the browser lacks it)
function touchFullscreenElement(): Element | null {
  return document.fullscreenElement ??
    touchWebkitDoc().webkitFullscreenElement ?? null;
}

// Reset when the user leaves fullscreen, so the next tap can enter it again
function onFullscreenChange(): void {
  if (touchFullscreenElement() === null) {
    fullscreenActivated = false;
  }
}

/** Request fullscreen and lock to landscape orientation on mobile */
export async function touchRequestFullscreen(): Promise<void> {
  if (fullscreenActivated || fullscreenPending) return;

  // Meta Quest browser has no page fullscreen (as in web_input.ts)
  if (
    typeof navigator !== "undefined" &&
    /OculusBrowser|Quest/i.test(navigator.userAgent ?? "")
  ) return;

  if (touchFullscreenElement() !== null) {
    fullscreenActivated = true;
    return;
  }

  fullscreenPending = true;

  try {
    // Request fullscreen
    const container: WebkitElement = document.documentElement;
    if (typeof container.requestFullscreen === "function") {
      await container.requestFullscreen();
    } else if (container.webkitRequestFullscreen !== undefined) {
      await container.webkitRequestFullscreen();
    }

    // Lock to landscape orientation
    if (
      screen.orientation !== undefined &&
      typeof screen.orientation.lock === "function"
    ) {
      try {
        await screen.orientation.lock("landscape");
      } catch (e) {
        // Orientation lock may not be supported or allowed
        console.log(
          "Could not lock orientation:",
          e instanceof Error ? e.message : e,
        );
      }
    }

    // The user may have left fullscreen while the awaits above were pending
    // (fullscreenchange already ran): only latch the state that is true now
    fullscreenActivated = typeof container.requestFullscreen !== "function" &&
        typeof container.webkitRequestFullscreen !== "function" ||
      touchFullscreenElement() !== null;
  } catch (e) {
    console.log(
      "Could not enter fullscreen:",
      e instanceof Error ? e.message : e,
    );
  } finally {
    fullscreenPending = false;
  }
}

/** Exit fullscreen mode */
export async function touchExitFullscreen(): Promise<void> {
  const webkit = touchWebkitDoc();
  if (touchFullscreenElement() === null) return;

  try {
    if (typeof document.exitFullscreen === "function") {
      await document.exitFullscreen();
    } else if (webkit.webkitExitFullscreen !== undefined) {
      await webkit.webkitExitFullscreen();
    }

    // Unlock orientation
    if (
      screen.orientation !== undefined &&
      typeof screen.orientation.unlock === "function"
    ) {
      screen.orientation.unlock();
    }

    fullscreenActivated = false;
  } catch (e) {
    console.log(
      "Could not exit fullscreen:",
      e instanceof Error ? e.message : e,
    );
  }
}

/** Initialize touch controls */
export function touchInit(container?: HTMLElement | null): void {
  if (initialized) return;

  touchCreateUI(container ?? document.body);
  touchBuildListeners();

  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  if (typeof window !== "undefined") {
    window.addEventListener("resize", touchOnResize);
    window.addEventListener("orientationchange", touchOnResize);
  }

  initialized = true;

  // Fetch the stick library now, so it is ready by the first map
  stickLoad();
}

/** Enable touch controls (show UI, add listeners) */
export function touchEnable(): void {
  if (!initialized) return;
  if (enabled) return;

  enabled = true;
  overlay.style.display = "block";
  touchSetPlayingClass(true);
  touchUpdateNotifyTop();
  touchHideSysBar();
  touchUpdatePortraitPrompt();

  for (const l of gameListeners) {
    l.el.addEventListener(l.type, l.fn, { passive: false });
  }

  if (nipplejs === null) stickLoad();
  stickCreate();

  // Gyro if switched on and already allowed (the iOS prompt waits for a tap)
  gyroUpdate(false);

  // Keep screen on while playing (wake_lock.ts takes it back when the page
  // is shown again)
  wakeLockHold("touch");
}

/** Disable touch controls (hide UI, remove listeners) */
export function touchDisable(): void {
  if (!initialized || !enabled) return;

  enabled = false;
  overlay.style.display = editing ? "block" : "none";
  touchSetPlayingClass(false);
  touchUpdateNotifyTop();
  touchUpdatePortraitPrompt();

  for (const l of gameListeners) l.el.removeEventListener(l.type, l.fn);

  // A stick held now would never see its pointerup
  stickDestroy();

  gyroStop();

  // Release wake lock when not playing
  wakeLockRelease("touch");

  // Release FIRE/JUMP (their touchend will never arrive), reset the stick
  touchReleaseButtons();
}

// body.touch-playing hides the ENTER VR button (index.html), which would
// cover the status bar in portrait
function touchSetPlayingClass(on: boolean): void {
  if (typeof document === "undefined") return;
  const body = document.body;
  // Tests stub document.body without classList
  if (body === null || body === undefined || body.classList === undefined) {
    return;
  }
  body.classList.toggle("touch-playing", on);
}

export function touchIsEnabled(): boolean {
  return enabled;
}

/** Returns normalized movement input from joystick */
export function touchGetMoveInput(): {
  forward: number;
  right: number;
  run: boolean;
} {
  _moveInput.forward = moveForward;
  _moveInput.right = moveRight;
  _moveInput.run = moveRun;
  return _moveInput;
}

/**
 * Returns the view change from drag look and gyro since the last call, in
 * degrees (yaw: + turns left, pitch: + looks down), and clears it
 */
export function touchGetLookDelta(): { yaw: number; pitch: number } {
  _lookDelta.yaw = lookYaw;
  _lookDelta.pitch = lookPitch;
  lookYaw = 0;
  lookPitch = 0;
  return _lookDelta;
}

/** Show menu touch overlay (and the Back / keyboard bar) */
export function touchShowMenu(): void {
  if (!initialized || menuOverlay === NO_EL) return;

  menuOverlay.style.display = "block";
  menuShown = true;
  touchShowSysBar();
}

/** Hide menu touch overlay */
export function touchHideMenu(): void {
  if (!initialized || menuOverlay === NO_EL) return;

  menuOverlay.style.display = "none";
  menuShown = false;
}

/**
 * True while the menu overlay is up, so menu input comes from taps
 * (the menus size and confirm their rows for fingers then)
 */
export function touchMenuShown(): boolean {
  return menuShown;
}

// touchShowSysBar / touchHideSysBar
//
// The Back / keyboard bar on its own, for the console and chat
export function touchShowSysBar(): void {
  if (!initialized || sysBar === NO_EL) return;
  sysBar.style.display = "flex";
}

export function touchHideSysBar(): void {
  if (!initialized || sysBar === NO_EL) return;
  sysBar.style.display = "none";
  touchHideKeyboard();
}

/**
 * Set the callback function for menu touch events
 * Callback receives (touchX, touchY, surfaceWidth, surfaceHeight, true),
 * relative to the element returned by getSurface (the canvas the menu is drawn
 * into); the last argument says the tap came from a finger
 */
export function touchSetMenuCallback(
  callback: MenuTouchCallback | null,
  getSurface?: (() => HTMLElement | null) | null,
): void {
  menuTouchCallback = callback;
  menuSurfaceGetter = getSurface ?? null;
}

// LAYOUT PROFILES AND CUSTOM BUTTONS
//
// Web-only. touch_layout.ts keeps the profiles; touch_editor.ts edits them
// through the functions below.

/** The built-in button (hold or tap) with element id id, or null */
function touchButtonById(id: string): HoldButton | TapButton | null {
  switch (id) {
    case "touch-fire":
      return fireButton;
    case "touch-jump":
      return jumpButton;
    case "touch-weapon-next":
      return weaponNextButton;
    case "touch-weapon-prev":
      return weaponPrevButton;
    case "touch-movedown":
      return downButton;
  }
  return null;
}

function onCustomTouchStart(b: CustomButton, e: TouchEvent): void {
  e.preventDefault();
  if (!enabled || editing) return;
  touchPort.sUnlockAudio();

  for (const touch of e.changedTouches) {
    if (b.touches.size === 0) {
      b.held = true;
      if (b.down !== "") touchPort.cbufAddText(b.down);
      b.el.style.background = "rgba(255, 210, 110, 0.35)";
      haptic(8);
    }
    b.touches.add(touch.identifier);
  }
}

function onCustomTouchEnd(b: CustomButton, e: TouchEvent): void {
  e.preventDefault();
  for (const touch of e.changedTouches) b.touches.delete(touch.identifier);
  if (b.touches.size === 0) touchReleaseCustom(b);
  onGameTouchEnd(e);
}

/** Lets go of a custom button: runs its -command if it was held */
function touchReleaseCustom(b: CustomButton): void {
  b.touches.clear();
  if (b.el !== null) b.el.style.background = "rgba(0, 0, 0, 0.25)";
  if (!b.held) return;
  b.held = false;
  if (b.up !== "") touchPort.cbufAddText(b.up);
}

/**
 * Makes customButtons match the active profile: one element each, with its
 * label and the commands it runs. A button whose command changed lets go
 * first, so a +command is never left down.
 */
function touchSyncCustom(): void {
  if (overlay === null) return;
  const custom = tlActive().custom;

  while (customButtons.length > custom.length) {
    const b = customButtons.pop()!; // (the loop condition: not empty)
    touchReleaseCustom(b);
    b.el.remove();
  }

  while (customButtons.length < custom.length) {
    const i = customButtons.length;
    const b: CustomButton = {
      id: "touch-custom-" + (i + 1),
      el: makeDiv("touch-custom-" + (i + 1), BUTTON_CSS),
      key: TL_CUSTOM_KEY_BASE + i + 1,
      command: "",
      down: "",
      up: "",
      held: false,
      touches: new Set(),
    };
    b.el.addEventListener("touchstart", (e) => onCustomTouchStart(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchend", (e) => onCustomTouchEnd(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchcancel", (e) => onCustomTouchEnd(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchmove", (e) => e.preventDefault(), {
      passive: false,
    });
    overlay.insertBefore(b.el, wheelEl);
    customButtons.push(b);
  }

  for (let i = 0; i < custom.length; i++) {
    const b = customButtons[i];
    const c = custom[i];
    if (b.command !== c.command) {
      touchReleaseCustom(b);
      b.command = c.command;
      b.down = tlBindDown(c.command, b.key);
      b.up = tlBindUp(c.command, b.key);
    }
    const label = c.label !== "" ? c.label : String(i + 1);
    if (b.el.textContent !== label) b.el.textContent = label;
  }
}

/** Lays the controls out again now (the layout editor, after a change) */
export function touchRelayout(): void {
  touchLayout();
}

/** True once the touch controls exist (the layout editor needs them) */
export function touchIsInitialized(): boolean {
  return initialized;
}

/** touch_size as touchLayout uses it, and whether the layout is mirrored */
export function touchLayoutScale(): number {
  return Math.min(Math.max(touch_size.value || 1, 0.5), 2);
}

export function touchLayoutMirrored(): boolean {
  return touch_lefthanded.value !== 0;
}

/**
 * Fills out with built-in button id's centre, size and hidden flag as it is
 * shown: tlButton's, with touchLayout's lift off the status bar added to
 * cy. The layout editor drags from here, so a lifted button doesn't jump
 * down when picked up. Returns out.
 */
export function touchShownButton(
  id: string,
  out: ButtonState,
): ButtonState {
  tlButton(id, out);
  if (tlAtDefault(id, out.cx, out.cy)) {
    out.cy += defaultLift / touchLayoutScale();
  }
  return out;
}

/**
 * The layout editor is open (or closed): show the controls, every button
 * included, and let go of anything held. The controls take no input while it
 * is open. On close the overlay goes back to what touchEnable/Disable set.
 */
export function touchSetEditing(on: boolean): void {
  if (!initialized || editing === on) return;
  editing = on;
  touchReleaseButtons();
  overlay.style.display = editing || enabled ? "block" : "none";
  touchLayout();
}

/**
 * The buttons the layout editor can pick, as { id, el, custom } (custom: the
 * index in the profile's custom list, or -1). Fills and returns out.
 */
export function touchEditTargets(out: EditTarget[]): EditTarget[] {
  out.length = 0;
  for (const b of barButtons) out.push({ id: b.id, el: b.el, custom: -1 });
  for (const d of TL_MOVABLE) {
    const b = touchButtonById(d.id);
    if (b !== null) out.push({ id: d.id, el: b.el, custom: -1 });
  }
  for (let i = 0; i < customButtons.length; i++) {
    out.push({ id: customButtons[i].id, el: customButtons[i].el, custom: i });
  }
  return out;
}

export const touchDriver: Pick<
  InputDriver,
  "touchExitFullscreen" | "touchMenuShown"
> = {
  touchExitFullscreen,
  touchMenuShown,
};
