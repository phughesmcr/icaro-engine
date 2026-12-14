// Origin: Icaro
// The core and game hooks platform/browser/touch/ reads. The realm's wiring
// (src/wire/client.ts) installs them, all but the HUD's footprint, which the
// game's HUD sets as it starts.

import { sysPrintf } from "../sys.ts";
import type { CvarDesc } from "../vid_state.ts";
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
