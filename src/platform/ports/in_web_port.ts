// Origin: Icaro
// The core and game hooks browser input reads (platform/browser/web_input.ts and
// input/). The realm's wiring (src/wire/client.ts) installs them; until then they
// are the defaults.

import { sysPrintf } from "../sys.ts";
import type { CvarDesc } from "../cvar_desc.ts";
import type { Model } from "../../sim/model/types.ts";
import { key_game, type KeyDest } from "../key_codes.ts";

interface CvarValueRef {
  value: number;
}

/** The slice of ClientState the browser input modules read and write */
export interface InputClientLike {
  viewangles: Float32Array;
  /** svc_setpause's byte: the game is paused */
  paused: number;
  items: number;
  stats: ArrayLike<number>;
  intermission: number;
  worldmodel: Model | null;
}

/** The slice of ClientStatic they read */
export interface InputClientStaticLike {
  state: number;
  demoplayback: boolean;
}

/**
 * The slice of the tab's local server they read (src/host/local_server.ts
 * LocalServer): sv.active and svs.maxclients
 */
export interface InputServerLike {
  readonly active: boolean;
  readonly maxClients: number;
}

export interface InWebPort {
  keyEvent: (key: number, down: boolean, text?: number) => void;
  keyClearStates: () => void;
  keyModalActive: () => boolean;
  /** True while the keys menu waits for the key to bind. */
  menuBindGrab: () => boolean;
  /** Returns the current keyboard input destination (`keyState.keyDest`). */
  getKeyDest: () => KeyDest;
  getKeybindings: () => (string | null)[];
  /** `comCheckParm`: the 1-based index of a command line parameter, or 0. */
  checkParm: (parm: string) => number;
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  cmdArgc: () => number;
  cmdArgv: (i: number) => string;
  cvarRegisterVariable: (v: CvarDesc) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  sBlockSound: () => void;
  sUnblockSound: () => void;
  sUnlockAudio: () => void;
  cl: InputClientLike | null;
  cls: InputClientStaticLike | null;
  server: InputServerLike | null;
  getHostFrametime: () => number;
  hostAutoSave: () => void;
  hostAutosaveVisible: () => void;
  mMouseButton: (x: number, y: number, w: number, h: number) => void;
  mMousemove: (x: number, y: number, w: number, h: number) => void;
  mTouchInput: (
    x: number,
    y: number,
    w: number,
    h: number,
  ) => void;
  vStopPitchDrift: () => void;
  /**
   * CSQC_InputEvent for the mouse: (CSIE_MOUSEDELTA, dx, dy) or
   * (CSIE_MOUSEABS, x, y, width, height), the latter the cursor's CSS pixels
   * on the 2D surface of that size. True when the program swallowed it.
   */
  csqcMouse: (
    type: number,
    a: number,
    b: number,
    width?: number,
    height?: number,
  ) => boolean;
  /** `cl.csqc_sensitivity`: what the program scales the look by (1 = not) */
  csqcSensitivity: () => number;
  /** The program asked for the cursor (`setcursormode`), and is running */
  csqcCursor: () => boolean;
  /**
   * What the program last asked of `setpause`: 1 (a pause), 0 (none), or -1
   * (nothing since it loaded, or the server's pause since contradicted it)
   */
  csqcPauseWish: () => number;
  /** gl_screen: how much slower the mouse looks while zoomed (1 unzoomed) */
  scrFovScale: () => number;
  movevars: { maxspeed: number };
  cl_backspeed: CvarValueRef;
  cl_forwardspeed: CvarValueRef;
  cl_movespeedkey: CvarValueRef;
  cl_sidespeed: CvarValueRef;
  cl_alwaysrun: CvarValueRef;
  clClampPitch: () => void;
  inMlook: { state: number };
  inStrafe: { state: number };
  inSpeed: { state: number };
  /** The view player is in noclip (C's `noclip_anglehack`) */
  noclipAngleHack: () => boolean;
  freelook: CvarValueRef;
  lookstrafe: CvarValueRef;
  m_forward: CvarValueRef;
  m_pitch: CvarValueRef;
  m_side: CvarValueRef;
  m_yaw: CvarValueRef;
  sensitivity: CvarValueRef;
}

/** The members from the menu (ui/menu/join.ts joinMenuPorts) */
export type InWebMenuPort = Pick<
  InWebPort,
  "menuBindGrab" | "mMouseButton" | "mMousemove" | "mTouchInput"
>;

export const inWebDefaults: Readonly<InWebPort> = Object.freeze({
  keyEvent: (_key: number, _down: boolean, _text?: number) => {},
  keyClearStates: () => {},
  keyModalActive: () => false,
  menuBindGrab: () => false,
  getKeyDest: () => key_game,
  getKeybindings: () => [],
  checkParm: (_parm: string) => 0,
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  cmdArgc: () => 0,
  cmdArgv: (_i: number) => "",
  cvarRegisterVariable: (_v: CvarDesc) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  sBlockSound: () => {},
  sUnblockSound: () => {},
  sUnlockAudio: () => {},
  cl: null,
  cls: null,
  server: null,
  getHostFrametime: () => 0,
  hostAutoSave: () => {},
  hostAutosaveVisible: () => false,
  mMouseButton: (_x: number, _y: number, _w: number, _h: number) => {},
  mMousemove: (_x: number, _y: number, _w: number, _h: number) => {},
  mTouchInput: (
    _x: number,
    _y: number,
    _w: number,
    _h: number,
  ) => {},
  vStopPitchDrift: () => {},
  csqcMouse: () => false,
  csqcSensitivity: () => 1,
  csqcCursor: () => false,
  csqcPauseWish: () => -1,
  scrFovScale: () => 1,
  movevars: { maxspeed: 320 },
  cl_backspeed: { value: 400 },
  cl_forwardspeed: { value: 200 },
  cl_movespeedkey: { value: 2.0 },
  cl_sidespeed: { value: 350 },
  cl_alwaysrun: { value: 0 },
  clClampPitch: () => {},
  inMlook: { state: 0 },
  inStrafe: { state: 0 },
  inSpeed: { state: 0 },
  noclipAngleHack: () => false,
  freelook: { value: 1 },
  lookstrafe: { value: 0 },
  m_forward: { value: 1 },
  m_pitch: { value: 0.022 },
  m_side: { value: 0.8 },
  m_yaw: { value: 0.022 },
  sensitivity: { value: 3 },
});

export const inWebPort: InWebPort = { ...inWebDefaults };

/** Installs the whole port. */
export function inWebInstall(port: InWebPort): void {
  Object.assign(inWebPort, port);
}
