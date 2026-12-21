// Origin: Icaro
// Touch HUD layouts: saved profiles of where the touch buttons sit, how big
// they are, which are hidden, and the player's own command buttons.
//
// Web-only. touch.ts places its buttons from the active
// profile, and touch_editor.ts edits it. Profiles live in localStorage as
// JSON; whatever is read back is checked and clamped, and a bad copy falls
// back to the defaults instead of throwing.
//
// Positions use touch.ts's layout units: px at touch_size 1, the centre
// measured from the bottom edge and from the action-side edge (the right, or
// the left when touch_lefthanded mirrors the layout). touch_size and the
// mirror still apply on top. Each button has one place for an upright screen
// and one for a screen on its side, so moving it one way up leaves the other.

import {
  storageGetSetting,
  storageSetSetting,
} from "../../ports/storage_port.ts";

interface TLState {
  /** bumped on every layout change, so touch.ts lays the buttons out again */
  tlVersion: number;
}

/** The touch layout state. */
export const tlState: TLState = {
  tlVersion: 0,
};

/**
 * Where the player put a button one way up: cx and cy are set together, and a
 * field left out is at its default
 */
interface TLPlace {
  cx?: number;
  cy?: number;
  size?: number;
}

/** A button's places: on an upright screen, and on one on its side */
interface TLPlaces {
  up: TLPlace;
  side: TLPlace;
}

/** A built-in button's override in a profile; hidden counts both ways up */
interface TLButtonState extends TLPlaces {
  hidden: boolean;
}

/** A player-made command button */
interface TLCustomButton extends TLPlaces {
  label: string;
  command: string;
  hidden: boolean;
  /** which of the default places for custom buttons it has (tlCustomDefault) */
  slot: number;
}

interface TLProfile {
  name: string;
  buttons: Record<string, TLButtonState>;
  custom: TLCustomButton[];
}

interface TLStore {
  active: string;
  profiles: TLProfile[];
}

/** A built-in button's default centre and size */
interface TLMovable {
  id: string;
  label: string;
  cx: number;
  cy: number;
  size: number;
  /** the centre instead on an upright screen */
  up: readonly [cx: number, cy: number];
  /** cx is from the stick's side, not the action side */
  stickSide?: boolean;
  /** starts hidden */
  hidden?: boolean;
}

/** A button as tlButton and tlCustom report it */
export interface TLButtonOut {
  cx: number;
  cy: number;
  size: number;
  hidden: boolean;
  /**
   * its centre is the default one, which touchLayout lifts clear of the
   * status bar: a centre the player dragged stays where they put it
   */
  atDefault: boolean;
}

/** A HUD footprint rectangle from the top left of the screen (Sbar footprint) */
interface TLRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A HUD rectangle as distances from the action-side and bottom edges */
interface TLHudEdge {
  near: number;
  far: number;
  bottom: number;
  top: number;
}

/** A button circle as tlHudOverlap takes it */
interface TLHudButton {
  x: number;
  y: number;
  size: number;
}

/** The fields tlSetCustom may change */
interface TLCustomFields {
  label?: string;
  command?: string;
  hidden?: boolean;
}

/** The localStorage subset tlSetStorage swaps in (tests) */
interface TLStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// Stored JSON before TL_Check* has looked at it: any field may be anything
// deno-lint-ignore no-explicit-any
type TLUntrusted = Record<string, any>;

const STORAGE_KEY = "icaro_touch_layouts";

export const TL_MAX_PROFILES = 8;
export const TL_MAX_CUSTOM = 8;
export const TL_MAX_LABEL = 6;
export const TL_MAX_COMMAND = 128;
export const TL_MAX_NAME = 16;
export const TL_MIN_SIZE = 32;
export const TL_MAX_SIZE = 160;
const TL_MAX_POS = 4000;

// The custom buttons' key numbers for +commands ("+attack 1001"), as
// keys.c passes a key number, so each button holds its kbutton on its own.
// Above every real key (keys.ts), and never 0 or -1, which keyUp treats as
// "release all".
export const TL_CUSTOM_KEY_BASE = 1000;

/**
 * The buttons a profile can move and resize, with their default centre and
 * size (what touchLayout used before profiles). FIRE is 88 px across, its
 * centre 100 px in from the action edge and 112 px up.
 *
 * Only JUMP sits low in the corner: a phone's status bar (about 480 x 72 px
 * in landscape) leaves just 93 px beside it on a 667 px screen. The rest
 * start above that bar; touchLayout lifts them further where the HUD is in
 * the way (tablets, scr_sbarscale, deathmatch, the modern HUD's corners).
 */
// deno-fmt-ignore -- a table reads better in rows
export const TL_MOVABLE: TLMovable[] = [
  { id: "touch-fire",        label: "FIRE", cx: 100, cy: 112, size: 88, up: [60, 140] },
  // A second FIRE above the stick, measured from the stick side; inward of
  // where the run lock target shows over the fixed stick (upright: over it)
  { id: "touch-fire2",       label: "FIRE", cx: 180, cy: 240, size: 64, up: [48, 308], stickSide: true, hidden: true },
  { id: "touch-jump",        label: "JUMP", cx: 48,  cy: 48,  size: 64, up: [48, 48] },
  { id: "touch-weapon-next", label: "WPN▶", cx: 96,  cy: 206, size: 56, up: [48, 220] },
  { id: "touch-weapon-prev", label: "◀",    cx: 168, cy: 176, size: 44, up: [116, 210] },
  { id: "touch-movedown",    label: "DOWN", cx: 176, cy: 100, size: 44, up: [136, 60] }, // beside FIRE, over the status bar (was 148, 40: on it)
];

/**
 * The game's own buttons (icaro.json's "touch", in that order): moved, sized
 * and hidden as the built-in ones, by id, so a profile keeps their places;
 * the game sets their labels. A little smaller than a custom button, and
 * kept as low as WPN▶, so the HUD lift has as much room as before. On its
 * side, the first two go inward of WPN▶ and ◀, over where custom buttons
 * start, and the next two on those places; upright, two abreast over the
 * first two custom buttons. The rest find what room is left, and may cover a
 * player's custom button or, on a small screen, the stick.
 */
// deno-fmt-ignore -- a table reads better in rows
export const TL_GAME: TLMovable[] = [
  { id: "touch-game-1", label: "", cx: 236, cy: 186, size: 48, up: [48, 352] },
  { id: "touch-game-2", label: "", cx: 292, cy: 186, size: 48, up: [108, 352] },
  { id: "touch-game-3", label: "", cx: 236, cy: 130, size: 48, up: [48, 412] },
  { id: "touch-game-4", label: "", cx: 292, cy: 130, size: 48, up: [108, 412] },
  { id: "touch-game-5", label: "", cx: 236, cy: 54, size: 48, up: [48, 472] },
  { id: "touch-game-6", label: "", cx: 292, cy: 54, size: 48, up: [108, 472] },
  { id: "touch-game-7", label: "", cx: 348, cy: 130, size: 48, up: [168, 150] },
  { id: "touch-game-8", label: "", cx: 348, cy: 186, size: 48, up: [168, 210] },
];

/**
 * The top bar's buttons: these can only be hidden (the bar lays them out).
 * Those with `hidden` start hidden, to leave the top of the screen to the HUD:
 * the menu has what they do, and the layout editor brings them back.
 */
export const TL_HIDE_ONLY: { id: string; label: string; hidden: boolean }[] = [
  { id: "touch-quicksave", label: "SAVE", hidden: true },
  { id: "touch-quickload", label: "LOAD", hidden: true },
  { id: "touch-console", label: "CON", hidden: true },
  { id: "touch-chat", label: "CHAT", hidden: false },
];

/** Is button id placed from the stick's side, not the action side */
export function tlStickSide(id: string): boolean {
  return tlDefault(id)?.stickSide === true;
}

// Whether a button the player hasn't changed is hidden
function tlHiddenByDefault(id: string): boolean {
  if (tlDefault(id)?.hidden === true) return true;
  for (const b of TL_HIDE_ONLY) if (b.id === id) return b.hidden;
  return false;
}

// Where a new custom button starts: inside FIRE and DOWN, towards the middle
const CUSTOM_CX = 240;
const CUSTOM_CY = 110;
const CUSTOM_SIZE = 52;
// Each further slot is CUSTOM_STEP on; upright they go two abreast over the
// action buttons instead
const CUSTOM_STEP = 24;
const CUSTOM_UP_CX = 48;
const CUSTOM_UP_CY = 292;
const CUSTOM_UP_GAP = 60;

let store: TLStore | null = null;

function tlClamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : (v > hi ? hi : v);
}

function tlText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  // One line: a newline in a command would end it early in the buffer
  return v.replace(/[\r\n]+/g, " ").slice(0, max);
}

/** A profile with every button where touchLayout always put it */
function tlNewProfile(name: string): TLProfile {
  return { name, buttons: {}, custom: [] };
}

function tlValidId(id: string): boolean {
  if (tlDefault(id) !== null) return true;
  for (const b of TL_HIDE_ONLY) if (b.id === id) return true;
  return false;
}

function tlDefault(id: string): TLMovable | null {
  for (const b of TL_MOVABLE) if (b.id === id) return b;
  for (const b of TL_GAME) if (b.id === id) return b;
  return null;
}

/** Can button id move and resize (a built-in or game one, not the bar's) */
export function tlMovable(id: string): boolean {
  return tlDefault(id) !== null;
}

function tlCheckPlace(o: TLUntrusted | null | undefined): TLPlace {
  const out: TLPlace = {};
  if (o === null || typeof o !== "object") return out;
  if (Number.isFinite(o.cx) && Number.isFinite(o.cy)) {
    out.cx = tlClamp(o.cx, 0, TL_MAX_POS);
    out.cy = tlClamp(o.cy, 0, TL_MAX_POS);
  }
  if (Number.isFinite(o.size)) {
    out.size = tlClamp(o.size, TL_MIN_SIZE, TL_MAX_SIZE);
  }
  return out;
}

function tlCheckButton(id: string, o: TLUntrusted | null): TLButtonState {
  const checked = o !== null && typeof o === "object" ? o : {};
  const movable = tlDefault(id) !== null;
  return {
    hidden: typeof checked.hidden === "boolean" ?
      checked.hidden :
      tlHiddenByDefault(id),
    up: movable ? tlCheckPlace(checked.up) : {},
    side: movable ? tlCheckPlace(checked.side) : {},
  };
}

// The first slot none of buttons has (there are as many as buttons allowed)
function tlFreeSlot(buttons: TLCustomButton[]): number {
  let slot = 0;
  while (buttons.some((c) => c.slot === slot)) slot++;
  return slot;
}

// others: the profile's custom buttons read so far
function tlCheckCustom(
  o: TLUntrusted | null,
  others: TLCustomButton[],
): TLCustomButton | null {
  if (o === null || typeof o !== "object") return null;
  const free = Number.isInteger(o.slot) && o.slot >= 0 &&
    o.slot < TL_MAX_CUSTOM && !others.some((c) => c.slot === o.slot);
  return {
    label: tlText(o.label, TL_MAX_LABEL),
    command: tlText(o.command, TL_MAX_COMMAND),
    hidden: o.hidden === true,
    slot: free ? o.slot : tlFreeSlot(others),
    up: tlCheckPlace(o.up),
    side: tlCheckPlace(o.side),
  };
}

function tlCheckProfile(p: TLUntrusted, fallbackName: string): TLProfile;
function tlCheckProfile(
  p: TLUntrusted | null,
  fallbackName: string,
): TLProfile | null;
function tlCheckProfile(
  p: TLUntrusted | null,
  fallbackName: string,
): TLProfile | null {
  if (p === null || typeof p !== "object") return null;
  const name = tlText(p.name, TL_MAX_NAME).trim();
  const out = tlNewProfile(name !== "" ? name : fallbackName);
  if (p.buttons !== null && typeof p.buttons === "object") {
    for (const id of Object.keys(p.buttons)) {
      if (tlValidId(id)) out.buttons[id] = tlCheckButton(id, p.buttons[id]);
    }
  }
  if (Array.isArray(p.custom)) {
    for (const c of p.custom) {
      if (out.custom.length >= TL_MAX_CUSTOM) break;
      const checked = tlCheckCustom(c, out.custom);
      if (checked !== null) out.custom.push(checked);
    }
  }
  return out;
}

/**
 * Reads a stored layout set from JSON text, checking and clamping every
 * field. Anything unreadable gives the default set (one default profile).
 */
export function tlParse(text: string | null): TLStore {
  let data = null;
  try {
    data = typeof text === "string" ? JSON.parse(text) : null;
  } catch (_e) {
    data = null;
  }

  const out: TLStore = { active: "", profiles: [] };
  if (
    data !== null && typeof data === "object" && Array.isArray(data.profiles)
  ) {
    for (const p of data.profiles) {
      if (out.profiles.length >= TL_MAX_PROFILES) break;
      const checked = tlCheckProfile(p, "Layout " + (out.profiles.length + 1));
      if (checked === null) continue;
      checked.name = tlUniqueName(out.profiles, checked.name, null);
      out.profiles.push(checked);
    }
  }
  if (out.profiles.length === 0) out.profiles.push(tlNewProfile("Layout 1"));

  out.active = out.profiles[0].name;
  if (data !== null && typeof data === "object") {
    for (const p of out.profiles) {
      if (p.name === data.active) out.active = p.name;
    }
  }
  return out;
}

// name, or name 2, name 3... so no two profiles share one (skip: a profile
// that may keep its own name)
function tlUniqueName(
  profiles: TLProfile[],
  name: string,
  skip: TLProfile | null,
): string {
  const taken = (n: string): boolean =>
    profiles.some((p) => p !== skip && p.name === n);
  if (!taken(name)) return name;
  for (let i = 2;; i++) {
    const suffix = " " + i;
    const n = name.slice(0, TL_MAX_NAME - suffix.length) + suffix;
    if (!taken(n)) return n;
  }
}

let storageOverride: TLStorageLike | null | undefined = undefined; // set by tests (tlSetStorage)

/** Uses s ({getItem, setItem}, or null for none) instead of Storage_*Setting */
export function tlSetStorage(s: TLStorageLike | null | undefined): void {
  storageOverride = s;
}

/** The layout set, read from storage the first time */
export function tlStore(): TLStore {
  if (store === null) {
    let text = null;
    if (storageOverride !== undefined) {
      try {
        text = storageOverride !== null ?
          storageOverride.getItem(STORAGE_KEY) :
          null;
      } catch (_e) {
        text = null;
      }
    } else {
      text = storageGetSetting(STORAGE_KEY);
    }
    store = tlParse(text);
  }
  return store;
}

/** Replaces the layout set (tests, and tlParse results) */
export function tlSetStore(s: TLStore | null): void {
  store = s;
  tlState.tlVersion++;
}

/** Writes the layout set to storage */
export function tlSave(): void {
  if (store === null) return;
  const serialized = JSON.stringify(store);
  if (storageOverride !== undefined) {
    if (storageOverride === null) return;
    try {
      storageOverride.setItem(STORAGE_KEY, serialized);
    } catch (e) {
      console.log(
        "Touch layouts: could not save:",
        e instanceof Error ? e.message : String(e),
      );
    }
    return;
  }
  storageSetSetting(STORAGE_KEY, serialized);
}

function tlChanged(): void {
  tlState.tlVersion++;
  tlSave();
}

/** The profile in use */
export function tlActive(): TLProfile {
  const s = tlStore();
  for (const p of s.profiles) if (p.name === s.active) return p;
  s.active = s.profiles[0].name;
  return s.profiles[0];
}

// Puts the player's place over the default in out
function tlOver(place: TLPlace, out: TLButtonOut): void {
  out.atDefault = place.cx === undefined || place.cy === undefined;
  if (place.cx !== undefined) out.cx = place.cx;
  if (place.cy !== undefined) out.cy = place.cy;
  if (place.size !== undefined) out.size = place.size;
}

/**
 * Fills out with button id's centre, size and hidden flag in the active
 * profile (its defaults where the profile doesn't move it), on an upright
 * screen or on one on its side. Returns out.
 */
export function tlButton(
  id: string,
  upright: boolean,
  out: TLButtonOut,
): TLButtonOut {
  const d = tlDefault(id);
  const o = tlActive().buttons[id];
  out.cx = d !== null ? (upright ? d.up[0] : d.cx) : 0;
  out.cy = d !== null ? (upright ? d.up[1] : d.cy) : 0;
  out.size = d !== null ? d.size : 0;
  out.hidden = tlHidden(id);
  out.atDefault = true;
  if (o !== undefined) tlOver(upright ? o.up : o.side, out);
  return out;
}

/** tlButton for custom button i of the active profile, which must have it */
export function tlCustom(
  i: number,
  upright: boolean,
  out: TLButtonOut,
): TLButtonOut {
  const c = tlActive().custom[i];
  if (upright) {
    out.cx = CUSTOM_UP_CX + CUSTOM_UP_GAP * (c.slot % 2);
    out.cy = CUSTOM_UP_CY + CUSTOM_UP_GAP * Math.floor(c.slot / 2);
  } else {
    out.cx = CUSTOM_CX + CUSTOM_STEP * (c.slot % 4);
    out.cy = CUSTOM_CY + CUSTOM_STEP * Math.floor(c.slot / 4);
  }
  out.size = CUSTOM_SIZE;
  out.hidden = c.hidden;
  tlOver(upright ? c.up : c.side, out);
  return out;
}

/** Is button id hidden in the active profile */
export function tlHidden(id: string): boolean {
  const o = tlActive().buttons[id];
  return o !== undefined ? o.hidden : tlHiddenByDefault(id);
}

// The HUD
//
// touchLayout keeps the default buttons off the HUD (the status bar and its
// numbers, or the modern HUD's corners), from status_bar.ts's sbarGetFootprint.
// These work in CSS px on the screen, measured from the action-side edge (the
// right, or the left when mirrored) and up from the bottom edge.

/** Gap kept between a button and the HUD, px */
export const TL_HUD_MARGIN = 4;

/**
 * Fills out with a footprint rectangle ({ x, y, w, h } from the top left of
 * a vw x vh screen) as { near, far, bottom, top }: its distances from the
 * action-side edge and from the bottom edge. Returns out.
 */
export function tlHudEdges(
  rect: TLRect,
  vw: number,
  vh: number,
  mirror: boolean,
  out: TLHudEdge,
): TLHudEdge {
  out.near = mirror ? rect.x : vw - rect.x - rect.w;
  out.far = mirror ? rect.x + rect.w : vw - rect.x;
  out.bottom = vh - rect.y - rect.h;
  out.top = vh - rect.y;
  return out;
}

/**
 * Does a button, a circle (centre x px in from the action-side edge and y px
 * up, safe-area insets included; size: its diameter), come within margin px
 * (TL_HUD_MARGIN if left out) of HUD rectangle e (tlHudEdges)? An empty
 * rectangle covers nothing.
 */
export function tlHudOverlap(
  x: number,
  y: number,
  size: number,
  e: TLHudEdge,
  margin: number = TL_HUD_MARGIN,
): boolean {
  if (!(e.far > e.near) || !(e.top > e.bottom)) return false;
  const dx = Math.max(e.near - x, 0, x - e.far);
  const dy = Math.max(e.bottom - y, 0, y - e.top);
  const reach = size / 2 + margin;
  // (less a hair: a button lifted to exactly the margin must not round into it)
  return dx * dx + dy * dy < reach * reach - 1e-6;
}

// Is HUD rectangle e along the bottom edge: nearer it than half its own
// height (the status bar, the modern HUD's corners and ammo strip; not its
// weapon column)
function tlAlongBottom(e: TLHudEdge): boolean {
  return e.bottom < (e.top - e.bottom) / 2;
}

// Would raising every button by lift clear every rectangle? (only those
// along the bottom edge when bottomOnly)
function tlLiftClears(
  buttons: TLHudButton[],
  n: number,
  edges: TLHudEdge[],
  m: number,
  lift: number,
  bottomOnly: boolean,
): boolean {
  for (let j = 0; j < m; j++) {
    const e = edges[j];
    if (bottomOnly && !tlAlongBottom(e)) continue;
    for (let i = 0; i < n; i++) {
      const b = buttons[i];
      if (tlHudOverlap(b.x, b.y + lift, b.size, e)) return false;
    }
  }
  return true;
}

// The smallest of 0 and the lifts that set a button just over a rectangle
// that clears them all, up to maxLift; -1 if none does
function tlLeastLift(
  buttons: TLHudButton[],
  n: number,
  edges: TLHudEdge[],
  m: number,
  maxLift: number,
  bottomOnly: boolean,
): number {
  if (tlLiftClears(buttons, n, edges, m, 0, bottomOnly)) return 0;
  let best = -1;
  for (let j = 0; j < m; j++) {
    const e = edges[j];
    if (!(e.far > e.near) || !(e.top > e.bottom)) continue;
    if (bottomOnly && !tlAlongBottom(e)) continue;
    for (let i = 0; i < n; i++) {
      const b = buttons[i];
      const lift = e.top + TL_HUD_MARGIN - (b.y - b.size / 2);
      if (lift <= 0 || lift > maxLift || (best >= 0 && lift >= best)) continue;
      if (tlLiftClears(buttons, n, edges, m, lift, bottomOnly)) best = lift;
    }
  }
  return best;
}

/**
 * How far to raise the default buttons, all together so they keep their
 * spacing, to clear the HUD: the least lift up to maxLift that takes every
 * button (the first n of buttons, { x, y, size } as tlHudOverlap takes them)
 * off every rectangle (the first m of edges, from tlHudEdges). Where none
 * does (a rectangle part way up the screen, like the modern HUD's weapon
 * column, in the way at every height), the least lift that clears those
 * along the bottom edge, and on a screen too short for that, the least up to
 * mostLift, where the buttons only just stay on it; failing that, 0.
 */
export function tlHudLift(
  buttons: TLHudButton[],
  n: number,
  edges: TLHudEdge[],
  m: number,
  maxLift: number,
  mostLift: number = maxLift,
): number {
  let lift = tlLeastLift(buttons, n, edges, m, maxLift, false);
  if (lift < 0) lift = tlLeastLift(buttons, n, edges, m, maxLift, true);
  if (lift < 0) lift = tlLeastLift(buttons, n, edges, m, mostLift, true);
  return lift < 0 ? 0 : lift;
}

// Button id's override in the active profile, made if it has none
function tlOverride(id: string): TLButtonState {
  const buttons = tlActive().buttons;
  return buttons[id] ??= tlCheckButton(id, null);
}

/** Hides a built-in button or shows it again, both ways up */
export function tlHideButton(id: string, hidden: boolean): void {
  if (!tlValidId(id)) return;
  tlOverride(id).hidden = hidden;
  tlChanged();
}

// Changes one way up of a button. Not saved, for a drag or the size slider;
// tlSave does that when it ends.
function tlMove(
  o: TLPlaces,
  upright: boolean,
  cx: number,
  cy: number,
): void {
  const place = upright ? o.up : o.side;
  place.cx = tlClamp(cx, 0, TL_MAX_POS);
  place.cy = tlClamp(cy, 0, TL_MAX_POS);
  tlState.tlVersion++;
}

function tlSize(o: TLPlaces, upright: boolean, size: number): void {
  const place = upright ? o.up : o.side;
  place.size = tlClamp(size, TL_MIN_SIZE, TL_MAX_SIZE);
  tlState.tlVersion++;
}

/** Moves a built-in button on an upright screen or one on its side; not saved */
export function tlMoveButton(
  id: string,
  upright: boolean,
  cx: number,
  cy: number,
): void {
  if (tlDefault(id) !== null) tlMove(tlOverride(id), upright, cx, cy);
}

/** Resizes a built-in button one way up; not saved */
export function tlSizeButton(id: string, upright: boolean, size: number): void {
  if (tlDefault(id) !== null) tlSize(tlOverride(id), upright, size);
}

/** Moves custom button i one way up; not saved */
export function tlMoveCustom(
  i: number,
  upright: boolean,
  cx: number,
  cy: number,
): void {
  const c = tlActive().custom[i];
  if (c !== undefined) tlMove(c, upright, cx, cy);
}

/** Resizes custom button i one way up; not saved */
export function tlSizeCustom(i: number, upright: boolean, size: number): void {
  const c = tlActive().custom[i];
  if (c !== undefined) tlSize(c, upright, size);
}

/** Changes custom button i of the active profile; undefined fields stay */
export function tlSetCustom(i: number, fields: TLCustomFields): void {
  const c = tlActive().custom[i];
  if (c === undefined) return;
  if (fields.label !== undefined) c.label = tlText(fields.label, TL_MAX_LABEL);
  if (fields.command !== undefined) {
    c.command = tlText(fields.command, TL_MAX_COMMAND);
  }
  if (fields.hidden !== undefined) c.hidden = fields.hidden;
  tlChanged();
}

/** Adds a custom button to the active profile; its index, or -1 when full */
export function tlAddCustom(label: string, command: string): number {
  const custom = tlActive().custom;
  if (custom.length >= TL_MAX_CUSTOM) return -1;
  custom.push({
    label: tlText(label, TL_MAX_LABEL),
    command: tlText(command, TL_MAX_COMMAND),
    hidden: false,
    slot: tlFreeSlot(custom),
    up: {},
    side: {},
  });
  tlChanged();
  return custom.length - 1;
}

export function tlRemoveCustom(i: number): void {
  const p = tlActive();
  if (i < 0 || i >= p.custom.length) return;
  p.custom.splice(i, 1);
  tlChanged();
}

/**
 * Puts the built-in buttons back where they started, at their first size, one
 * way up. Custom ones stay, and so does what is hidden: that counts the other
 * way up too.
 */
export function tlResetButtons(upright: boolean): void {
  for (const o of Object.values(tlActive().buttons)) {
    if (upright) o.up = {};
    else o.side = {};
  }
  tlChanged();
}

/** Switches profile by name; false if there is none */
export function tlSetActive(name: string): boolean {
  const s = tlStore();
  for (const p of s.profiles) {
    if (p.name === name) {
      s.active = name;
      tlChanged();
      return true;
    }
  }
  return false;
}

/**
 * Adds a profile copied from the active one and switches to it. Returns its
 * name, or null when there are TL_MAX_PROFILES already.
 */
export function tlAddProfile(): string | null {
  const s = tlStore();
  if (s.profiles.length >= TL_MAX_PROFILES) return null;
  const copy = tlCheckProfile(structuredClone(tlActive()), "");
  copy.name = tlUniqueName(
    s.profiles,
    "Layout " + (s.profiles.length + 1),
    null,
  );
  s.profiles.push(copy);
  s.active = copy.name;
  tlChanged();
  return copy.name;
}

/** Renames the active profile; returns the name it got (made unique) */
export function tlRenameActive(name: string): string {
  const s = tlStore();
  const p = tlActive();
  const n = tlText(name, TL_MAX_NAME).trim();
  if (n === "") return p.name;
  p.name = tlUniqueName(s.profiles, n, p);
  s.active = p.name;
  tlChanged();
  return p.name;
}

/** Deletes the active profile (never the last); the first one takes over */
export function tlDeleteActive(): boolean {
  const s = tlStore();
  if (s.profiles.length <= 1) return false;
  s.profiles.splice(s.profiles.indexOf(tlActive()), 1);
  s.active = s.profiles[0].name;
  tlChanged();
  return true;
}

/**
 * What a custom button runs when pressed, as keys.c's Key_Event runs a
 * binding: a +command gets the key number so its release can match it.
 */
export function tlBindDown(command: string, key: number): string {
  if (command === "") return "";
  if (command[0] === "+") return command + " " + key + "\n";
  return command + "\n";
}

/** What it runs on release: the -command for a +command, else nothing */
export function tlBindUp(command: string, key: number): string {
  if (command === "" || command[0] !== "+") return "";
  return "-" + command.slice(1) + " " + key + "\n";
}
