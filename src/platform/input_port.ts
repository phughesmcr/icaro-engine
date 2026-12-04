// Target-neutral input constants and driver/engine port
// (docs/archive/architecture-plan-2026-11.md step 11, P2).
// Owns the K_* keycodes and key destination constants (re-exported by keys.ts),
// the engine hooks called by browser input/touch/editor modules, and the driver
// functions called by game modules (agent.ts, cl_input.ts, cl_main.ts, menu.ts).

import { Sys_Printf } from "./sys.ts";
import type { CvarDesc } from "./vid_state.ts";

export interface CvarValueRef {
  value: number;
}

export interface KButtonLike {
  down: ArrayLike<number>;
  state: number;
}

/** The slice of client_state_t the browser input modules read and write */
export interface InputClientLike {
  viewangles: Float32Array;
  items: number;
  stats: ArrayLike<number>;
  intermission: number;
  worldmodel: unknown;
}

/** The slice of client_static_t they read */
export interface InputClientStaticLike {
  state: number;
  demoplayback: boolean;
}

/** The slice of server_t they read */
export interface InputServerLike {
  active: boolean;
}

/** The slice of server_static_t they read */
export interface InputServerStaticLike {
  maxclients: number;
}

/** A rectangle of the HUD's footprint, in CSS pixels from the canvas top left */
export interface FootprintRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InputPort {
  // keys
  keyEvent: (key: number, down: boolean) => void;
  keyClearStates: () => void;
  keyModalActive: () => boolean;
  getKeyDest: () => number;
  getKeybindings: () => (string | null)[];
  // cmd & cvar & console
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  cmdArgc: () => number;
  cmdArgv: (i: number) => string;
  cvarFindVar: (name: string) => unknown;
  cvarRegisterVariable: (v: CvarDesc) => void;
  cvarSetValue: (name: string, val: number) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conSetNotifyTop: (top: number) => void;
  // sound
  sBlockSound: () => void;
  sUnblockSound: () => void;
  sUnlockAudio: () => void;
  sUpdateLevels: () => void;
  sGetHiFreqLevel: () => number;
  sGetLoFreqLevel: () => number;
  // client / server / host
  cl: InputClientLike | null;
  cls: InputClientStaticLike | null;
  ca_connected: number;
  sv: InputServerLike | null;
  svs: InputServerStaticLike | null;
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
  in_mlook: { state: number };
  in_strafe: { state: number };
  in_attack: KButtonLike;
  in_down: KButtonLike;
  in_jump: KButtonLike;
  // cl_main
  freelook: CvarValueRef;
  lookstrafe: CvarValueRef;
  m_forward: CvarValueRef;
  m_pitch: CvarValueRef;
  m_side: CvarValueRef;
  m_yaw: CvarValueRef;
  sensitivity: CvarValueRef;
  // weapon wheel descriptors (Quake defaults; overridden by game layer)
  wheelItemBits: number[];
  wheelAmmoStats: number[];
}

export interface InputDriver {
  // a method, so IN_Move can take the usercmd fields it reads
  move(cmd: unknown): void;
  setAgentDriven: (flag: boolean) => void;
  touchExitFullscreen: () => void;
  touchMenuShown: () => boolean;
  turnstileCancel: () => void;
}

// KEY CONSTANTS (WinQuake/keys.h + QuakeSpasm/Ironwail extensions)

export const K_TAB = 9;
export const K_ENTER = 13;
export const K_ESCAPE = 27;
export const K_SPACE = 32;

export const K_BACKSPACE = 127;
export const K_UPARROW = 128;
export const K_DOWNARROW = 129;
export const K_LEFTARROW = 130;
export const K_RIGHTARROW = 131;

export const K_ALT = 132;
export const K_CTRL = 133;
export const K_SHIFT = 134;
export const K_F1 = 135;
export const K_F2 = 136;
export const K_F3 = 137;
export const K_F4 = 138;
export const K_F5 = 139;
export const K_F6 = 140;
export const K_F7 = 141;
export const K_F8 = 142;
export const K_F9 = 143;
export const K_F10 = 144;
export const K_F11 = 145;
export const K_F12 = 146;
export const K_INS = 147;
export const K_DEL = 148;
export const K_PGDN = 149;
export const K_PGUP = 150;
export const K_HOME = 151;
export const K_END = 152;
export const K_PRINTSCREEN = 173;
export const K_PAUSE = 255;

export const K_MOUSE1 = 200;
export const K_MOUSE2 = 201;
export const K_MOUSE3 = 202;

export const K_JOY1 = 203;
export const K_JOY2 = 204;
export const K_JOY3 = 205;
export const K_JOY4 = 206;

export const K_AUX1 = 207;
export const K_AUX2 = 208;
export const K_AUX3 = 209;
export const K_AUX4 = 210;
export const K_AUX5 = 211;
export const K_AUX6 = 212;
export const K_AUX7 = 213;
export const K_AUX8 = 214;
export const K_AUX9 = 215;
export const K_AUX10 = 216;
export const K_AUX11 = 217;
export const K_AUX12 = 218;
export const K_AUX13 = 219;
export const K_AUX14 = 220;
export const K_AUX15 = 221;
export const K_AUX16 = 222;
export const K_AUX17 = 223;
export const K_AUX18 = 224;
export const K_AUX19 = 225;
export const K_AUX20 = 226;
export const K_AUX21 = 227;
export const K_AUX22 = 228;
export const K_AUX23 = 229;
export const K_AUX24 = 230;
export const K_AUX25 = 231;
export const K_AUX26 = 232;
export const K_AUX27 = 233;
export const K_AUX28 = 234;
export const K_AUX29 = 235;
export const K_AUX30 = 236;
export const K_AUX31 = 237;
export const K_AUX32 = 238;

export const K_MWHEELUP = 239;
export const K_MWHEELDOWN = 240;

export const K_MOUSE4 = 241;
export const K_MOUSE5 = 242;

export const K_LTHUMB = 243;
export const K_RTHUMB = 244;
export const K_LSHOULDER = 245;
export const K_RSHOULDER = 246;
export const K_ABUTTON = 247;
export const K_BBUTTON = 248;
export const K_XBUTTON = 249;
export const K_YBUTTON = 250;
export const K_LTRIGGER = 251;
export const K_RTRIGGER = 252;

// KEY DESTINATION MODES
export const key_game = 0;
export const key_console = 1;
export const key_message = 2;
export const key_menu = 3;

/** Helper to create a plain cvar descriptor compatible with Cvar_RegisterVariable. */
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
export const input_port: InputPort = {
  // keys
  keyEvent: (_key: number, _down: boolean) => {},
  keyClearStates: () => {},
  keyModalActive: () => false,
  getKeyDest: () => key_game,
  getKeybindings: () => [],
  // cmd & cvar & console
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  cmdArgc: () => 0,
  cmdArgv: (_i: number) => "",
  cvarFindVar: (_name: string) => null,
  cvarRegisterVariable: (_v: CvarDesc) => {},
  cvarSetValue: (_name: string, _val: number) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  conSetNotifyTop: (_top: number) => {},
  // sound
  sBlockSound: () => {},
  sUnblockSound: () => {},
  sUnlockAudio: () => {},
  sUpdateLevels: () => {},
  sGetHiFreqLevel: () => 0,
  sGetLoFreqLevel: () => 0,
  // client / server / host
  cl: null,
  cls: null,
  ca_connected: 2,
  sv: null,
  svs: null,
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
  in_mlook: { state: 0 },
  in_strafe: { state: 0 },
  in_attack: { down: [0, 0], state: 0 },
  in_down: { down: [0, 0], state: 0 },
  in_jump: { down: [0, 0], state: 0 },
  // cl_main
  freelook: { value: 1 },
  lookstrafe: { value: 0 },
  m_forward: { value: 1 },
  m_pitch: { value: 0.022 },
  m_side: { value: 0.8 },
  m_yaw: { value: 0.022 },
  sensitivity: { value: 3 },
  // weapon wheel descriptors (Quake defaults; overridden by game layer)
  wheelItemBits: [4096, 1, 2, 4, 8, 16, 32, 64],
  wheelAmmoStats: [-1, 6, 6, 7, 7, 8, 8, 9],
};

/** Registers core/game callbacks for platform input drivers. */
export function INPUT_RegisterPort(hooks: Partial<InputPort>): void {
  const target = input_port as unknown as Record<string, unknown>;
  for (const key of Object.keys(hooks)) {
    const val = (hooks as Record<string, unknown>)[key];
    if (Object.hasOwn(input_port, key) && val !== undefined) {
      target[key] = val;
    }
  }
}

// Driver callbacks registered by browser in_web.ts, touch.ts, turnstile.ts
const _driver: InputDriver = {
  move: (_cmd: unknown) => {},
  setAgentDriven: (_flag: boolean) => {},
  touchExitFullscreen: () => {},
  touchMenuShown: () => false, // no touch driver: no menu overlay
  turnstileCancel: () => {},
};

export function INPUT_RegisterDriver(driver: Partial<InputDriver>): void {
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

export function IN_Move(cmd: unknown): void {
  _driver.move(cmd);
}

export function IN_SetAgentDriven(flag: boolean): void {
  _driver.setAgentDriven(flag);
}

export function Touch_ExitFullscreen(): void {
  _driver.touchExitFullscreen();
}

/** True while the touch menu overlay is up (menu.ts touch-fit scale). */
export function Touch_MenuShown(): boolean {
  return _driver.touchMenuShown();
}

export function Turnstile_Cancel(): void {
  _driver.turnstileCancel();
}
