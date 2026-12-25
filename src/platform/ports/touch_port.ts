// Origin: Icaro
// The core and game hooks platform/browser/touch/ reads. The realm's wiring
// (src/wire/client.ts) installs them, all but the HUD's footprint, which the
// game's HUD sets as it starts.

import { sysPrintf } from "../sys.ts";
import type { CvarDesc } from "../cvar_desc.ts";
import type { GameTouchButton } from "../game_settings.ts";
import type { Cvar } from "../../console/cvar_registry.ts";
import type {
  InputClientLike,
  InputClientStaticLike,
  InputServerLike,
} from "./in_web_port.ts";

export interface KButtonLike {
  down: ArrayLike<number>;
  state: number;
}

/** A rectangle of the HUD's footprint, in CSS pixels from the canvas top left */
export interface FootprintRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * What the touch controls know of the screen, in CSS pixels, for a HUD to keep
 * clear of: the touch controls write it, csqc/screen_area.ts reads it. The insets are
 * the safe area's, from each edge. The bar is the row of small buttons along
 * the top, measured from the top left: all 0 while the controls are away.
 * `active` is whether the player is playing by touch, in menus too: false once
 * a gamepad takes over, and `leftHanded` is touch_lefthanded, which the bar
 * can't say while it is away; `editingLayout` is that the layout editor is over
 * the game (browser input writes all of them). `dragLookScale` is the part of a
 * finger drag's turn that is left: under 1 near an enemy (client/view/
 * aim_slow.ts writes it).
 */
export const touchArea = {
  active: false,
  leftHanded: false,
  editingLayout: false,
  dragLookScale: 1,
  /** A gamepad is connected and enabled */
  gamepad: false,
  insetTop: 0,
  insetRight: 0,
  insetBottom: 0,
  insetLeft: 0,
  barLeft: 0,
  barTop: 0,
  barRight: 0,
  barBottom: 0,
};

export interface TouchPort {
  keyEvent: (key: number, down: boolean) => void;
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  cmdArgc: () => number;
  cmdArgv: (i: number) => string;
  cvarFindVar: (name: string) => Cvar | null;
  cvarRegisterVariable: (v: CvarDesc) => void;
  cvarSetValue: (name: string, val: number) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conSetNotifyTop: (top: number) => void;
  sUnlockAudio: () => void;
  cl: InputClientLike | null;
  cls: InputClientStaticLike | null;
  server: InputServerLike | null;
  sbarGetFootprint: () => FootprintRect[];
  /** GameClient.hasWeapons of the running game */
  hasWeapons: () => boolean;
  /** Whether the DOWN button does anything now (or might, in a mod) */
  canDescend: () => boolean;
  /** The game's own buttons (icaro.json "touch"); read on each layout */
  gameButtons: () => readonly GameTouchButton[];
  /** Whether the weapon wheel holds all of the running game's weapons */
  wheelCovers: () => boolean;
  /** How far down the HUD along the top reaches, in CSS pixels; 0 if none */
  hudBottom: () => number;
  /** Client QuakeC holds the cursor, so fingers are offered to it */
  csqcCursor: () => boolean;
  /**
   * CSQC_InputEvent's CSIE_MOUSEABS for a finger: its device number (from 1)
   * and its CSS pixels on the 2D surface of that size
   */
  csqcPointer: (
    device: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => void;
  /** Its K_MOUSE1, down or up. True when the program swallowed it */
  csqcPress: (down: boolean, device: number) => boolean;
  inAttack: KButtonLike;
  inDown: KButtonLike;
  inJump: KButtonLike;
}

export const touchDefaults: Readonly<TouchPort> = Object.freeze({
  keyEvent: (_key: number, _down: boolean) => {},
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  cmdArgc: () => 0,
  cmdArgv: (_i: number) => "",
  cvarFindVar: (_name: string) => null,
  cvarRegisterVariable: (_v: CvarDesc) => {},
  cvarSetValue: (_name: string, _val: number) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  conSetNotifyTop: (_top: number) => {},
  sUnlockAudio: () => {},
  cl: null,
  cls: null,
  server: null,
  sbarGetFootprint: () => [],
  hasWeapons: () => true,
  canDescend: () => true,
  gameButtons: () => [],
  wheelCovers: () => false,
  hudBottom: () => 0,
  csqcCursor: () => false,
  csqcPointer: () => {},
  csqcPress: () => false,
  inAttack: { down: [0, 0], state: 0 },
  inDown: { down: [0, 0], state: 0 },
  inJump: { down: [0, 0], state: 0 },
});

export const touchPort: TouchPort = { ...touchDefaults };

/** Installs the port, all but `sbarGetFootprint` (touchSetFootprint). */
export function touchInstall(port: Omit<TouchPort, "sbarGetFootprint">): void {
  Object.assign(touchPort, port);
}

/** The running HUD's footprint; the game last started wins. */
export function touchSetFootprint(
  footprint: TouchPort["sbarGetFootprint"],
): void {
  touchPort.sbarGetFootprint = footprint;
}
