// Origin: Icaro
// Target-neutral input driver/engine port
// (docs/archive/architecture-plan-2026-11.md step 11, P2).
// Owns the engine hooks called by browser input/touch/editor modules, and the
// driver functions called by game modules (api.ts, input.ts, cl_main.ts,
// menu.ts). The key codes are in platform/key_codes.ts.

import { sysPrintf } from "../sys.ts";
import type { CvarDesc } from "../vid_state.ts";
import type { Usercmd } from "../../client/session.ts";
import type { Cvar } from "../../console/cvar_registry.ts";
import type { Model } from "../../sim/model/types.ts";
import { portRegister } from "./port_register.ts";
import { key_game, type KeyDest } from "../key_codes.ts";

interface CvarValueRef {
  value: number;
}

export interface KButtonLike {
  down: ArrayLike<number>;
  state: number;
}

/** The slice of ClientState the browser input modules read and write */
interface InputClientLike {
  viewangles: Float32Array;
  items: number;
  stats: ArrayLike<number>;
  intermission: number;
  worldmodel: Model | null;
}

/** The slice of ClientStatic they read */
interface InputClientStaticLike {
  state: number;
  demoplayback: boolean;
}

/**
 * The slice of the tab's local server they read (src/host/local_server.ts
 * LocalServer): sv.active and svs.maxclients
 */
interface InputServerLike {
  readonly active: boolean;
  readonly maxClients: number;
}

/** A rectangle of the HUD's footprint, in CSS pixels from the canvas top left */
export interface FootprintRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface InputPort {
  // keys
  keyEvent: (key: number, down: boolean) => void;
  keyClearStates: () => void;
  keyModalActive: () => boolean;
  /** True while the keys menu waits for the key to bind. */
  menuBindGrab: () => boolean;
  /** Returns the current keyboard input destination (`keyState.keyDest`). */
  getKeyDest: () => KeyDest;
  getKeybindings: () => (string | null)[];
  // cmd & cvar & console
  /** `comCheckParm`: the 1-based index of a command line parameter, or 0. */
  checkParm: (parm: string) => number;
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  cmdArgc: () => number;
  cmdArgv: (i: number) => string;
  cvarFindVar: (name: string) => Cvar | null;
  cvarRegisterVariable: (v: CvarDesc) => void;
  cvarSetValue: (name: string, val: number) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conSetNotifyTop: (top: number) => void;
  // sound
  sBlockSound: () => void;
  sUnblockSound: () => void;
  sUnlockAudio: () => void;
  // client / server / host
  cl: InputClientLike | null;
  cls: InputClientStaticLike | null;
  ca_connected: number;
  server: InputServerLike | null;
  getHostFrametime: () => number;
  hostAutoSave: () => void;
  hostAutosaveVisible: () => void;
  // menu / sbar / view / pmove
  mMouseButton: (x: number, y: number, w: number, h: number) => void;
  mMousemove: (x: number, y: number, w: number, h: number) => void;
  mTouchInput: (
    x: number,
    y: number,
    w: number,
    h: number,
    fromTouch?: boolean,
  ) => void;
  sbarGetFootprint: () => FootprintRect[];
  vStopPitchDrift: () => void;
  // the client's program (src/client/csqc/input.ts)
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
  /** gl_screen: how much slower the mouse looks while zoomed (1 unzoomed) */
  scrFovScale: () => number;
  movevars: { maxspeed: number };
  // cl_input
  cl_backspeed: CvarValueRef;
  cl_forwardspeed: CvarValueRef;
  cl_movespeedkey: CvarValueRef;
  cl_pitchspeed: CvarValueRef;
  cl_sidespeed: CvarValueRef;
  cl_yawspeed: CvarValueRef;
  clClampPitch: () => void;
  inMlook: { state: number };
  inStrafe: { state: number };
  /** The view player is in noclip (C's `noclip_anglehack`) */
  noclipAngleHack: () => boolean;
  inAttack: KButtonLike;
  inDown: KButtonLike;
  inJump: KButtonLike;
  // cl_main
  freelook: CvarValueRef;
  lookstrafe: CvarValueRef;
  m_forward: CvarValueRef;
  m_pitch: CvarValueRef;
  m_side: CvarValueRef;
  m_yaw: CvarValueRef;
  sensitivity: CvarValueRef;
}

interface InputDriver {
  move: (cmd: Usercmd) => void;
  setAgentDriven: (flag: boolean) => void;
  touchExitFullscreen: () => void;
  touchMenuShown: () => boolean;
  turnstileCancel: () => void;
}

/** Helper to create a plain cvar descriptor compatible with cvarRegisterVariable. */
export function makeCvarDesc(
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

/**
 * Core/game callbacks registered for browser input, touch, and layout editor
 * modules (P2). Populated by keys, cmd, cvar, console, snd_dma, and game
 * client/server modules at load time.
 */
export const inputPort: InputPort = {
  // keys
  keyEvent: (_key: number, _down: boolean) => {},
  keyClearStates: () => {},
  keyModalActive: () => false,
  menuBindGrab: () => false,
  getKeyDest: () => key_game,
  getKeybindings: () => [],
  // cmd & cvar & console
  checkParm: (_parm: string) => 0,
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  cmdArgc: () => 0,
  cmdArgv: (_i: number) => "",
  cvarFindVar: (_name: string) => null,
  cvarRegisterVariable: (_v: CvarDesc) => {},
  cvarSetValue: (_name: string, _val: number) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  conSetNotifyTop: (_top: number) => {},
  // sound
  sBlockSound: () => {},
  sUnblockSound: () => {},
  sUnlockAudio: () => {},
  // client / server / host
  cl: null,
  cls: null,
  ca_connected: 2,
  server: null,
  getHostFrametime: () => 0,
  hostAutoSave: () => {},
  hostAutosaveVisible: () => false,
  // menu / sbar / view / pmove
  mMouseButton: (_x: number, _y: number, _w: number, _h: number) => {},
  mMousemove: (_x: number, _y: number, _w: number, _h: number) => {},
  mTouchInput: (
    _x: number,
    _y: number,
    _w: number,
    _h: number,
    _fromTouch?: boolean,
  ) => {},
  sbarGetFootprint: () => [],
  vStopPitchDrift: () => {},
  csqcMouse: () => false,
  csqcSensitivity: () => 1,
  csqcCursor: () => false,
  scrFovScale: () => 1,
  movevars: { maxspeed: 320 },
  // cl_input
  cl_backspeed: { value: 400 },
  cl_forwardspeed: { value: 200 },
  cl_movespeedkey: { value: 2.0 },
  cl_pitchspeed: { value: 150 },
  cl_sidespeed: { value: 350 },
  cl_yawspeed: { value: 140 },
  clClampPitch: () => {},
  inMlook: { state: 0 },
  inStrafe: { state: 0 },
  noclipAngleHack: () => false,
  inAttack: { down: [0, 0], state: 0 },
  inDown: { down: [0, 0], state: 0 },
  inJump: { down: [0, 0], state: 0 },
  // cl_main
  freelook: { value: 1 },
  lookstrafe: { value: 0 },
  m_forward: { value: 1 },
  m_pitch: { value: 0.022 },
  m_side: { value: 0.8 },
  m_yaw: { value: 0.022 },
  sensitivity: { value: 3 },
};

/** Registers core/game callbacks for platform input drivers. */
export function inputRegisterPort(hooks: Partial<InputPort>): void {
  portRegister(inputPort, hooks);
}

// Driver callbacks registered by browser in_web.ts, touch.ts, turnstile.ts
const _driver: InputDriver = {
  move: (_cmd: Usercmd) => {},
  setAgentDriven: (_flag: boolean) => {},
  touchExitFullscreen: () => {},
  touchMenuShown: () => false, // no touch driver: no menu overlay
  turnstileCancel: () => {},
};

/** The driver callbacks, for tools/wiring_snapshot.ts. */
export function inputDriverRecord(): Readonly<InputDriver> {
  return _driver;
}

export function inputRegisterDriver(driver: Partial<InputDriver>): void {
  if (driver.move !== undefined) _driver.move = driver.move;
  if (driver.setAgentDriven !== undefined) {
    _driver.setAgentDriven = driver.setAgentDriven;
  }
  if (driver.touchExitFullscreen !== undefined) {
    _driver.touchExitFullscreen = driver.touchExitFullscreen;
  }
  if (driver.touchMenuShown !== undefined) {
    _driver.touchMenuShown = driver.touchMenuShown;
  }
  if (driver.turnstileCancel !== undefined) {
    _driver.turnstileCancel = driver.turnstileCancel;
  }
}

export function inMove(cmd: Usercmd): void {
  _driver.move(cmd);
}

export function inSetAgentDriven(flag: boolean): void {
  _driver.setAgentDriven(flag);
}

export function touchExitFullscreen(): void {
  _driver.touchExitFullscreen();
}

/** True while the touch menu overlay is up (draw.ts touch-fit scale). */
export function touchMenuShown(): boolean {
  return _driver.touchMenuShown();
}

export function turnstileCancel(): void {
  _driver.turnstileCancel();
}
