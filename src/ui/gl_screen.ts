/// <reference lib="dom" />
// Origin: WinQuake/gl_screen.c; QW/client/gl_ngraph.c; QW/client/gl_rmain.c; QuakeSpasm Quake/gl_screen.c; QuakeSpasm Quake/console.c; Ironwail Quake/gl_screen.c; Ironwail Quake/in_sdl.c
// GL screen management
// Master for refresh, status bar, console, chat, notify, etc
//
// The engine's half of gl_screen.c: the refdef, console, centre print,
// loading plaque and modal prompts. The game draws the HUD, intermission and
// menus through its GameClient (Quake: client.ts, with the HUD's half of
// gl_screen.c in status_hud.ts).

import { SERVER_OK, URL_SAFE } from "../platform/trust.ts";
import {
  conCheckResize,
  conClearNotify,
  conDrawConsole,
  conDrawNotify,
  conPrintf,
  conSetExternals,
} from "../console/console.ts";
import { GAME_DEATHMATCH } from "../net/protocol/protocol_defs.ts";
import { comWordWrap } from "./wordwrap.ts";
import { comErrorMessage } from "../fs/pak_format.ts";
import {
  NET_COLUMN_CHOKED,
  NET_COLUMN_DROPPED,
  NET_COLUMN_INVALID,
  NET_TIMINGS,
  netDiagChoke,
  netDiagGet,
  netDiagGraph,
  netDiagLoss,
} from "../net/diagnostics.ts";

import {
  drawBeginFrame,
  drawGetCanvasScale,
  drawGetUIScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "./canvas.ts";
import { drawCharacter } from "./text.ts";
import {
  drawCachePic,
  drawPic,
  drawPicFromWad,
  glSet2D,
  scr_conalpha,
} from "./pics.ts";
import { drawFadeScreen, drawFill, drawTileClear } from "./primitives.ts";
import type { GLPic } from "../platform/ports/render_port.ts";
import {
  cvarRegisterVariable,
  cvarSet,
  cvarSetValue,
  cvarVariableValue,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { cmdAddCommand } from "../console/cmd.ts";
import {
  keyBeginModal,
  keyModalYes,
  keySetExternals,
} from "../console/keys/keys.ts";
import { host_timescale } from "../host/frame_cvars.ts";
import {
  glContextLossInit,
  glContextLost,
  vid,
  vidState,
} from "../platform/vid_state.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  r_waterwarp,
  rRefdef as _rRefdef,
} from "../render/frontend/refresh.ts";
import { sStopAllSounds } from "../audio/output.ts";
import { cl, cls } from "../client/session.ts";
import { vRenderView, vUpdatePalette } from "../client/view/view.ts";
import { gameClientState } from "../host/game_client.ts";
import { clFrame } from "../client/frame.ts";
import { clState } from "../client/client_state.ts";
import { scrState } from "./screen_state.ts";
import { scr_viewsize } from "../client/cvars.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { conState } from "../console/console_state.ts";
import { keyState } from "../console/keys/key_state.ts";
import { key_console, key_game, key_message } from "../platform/key_codes.ts";
import { SIGNONS } from "../host/client_port.ts";

// GL SCREEN STATE

/** @see WinQuake/gl_screen.c scr_conlines */
let scrConlines = 0; // lines of console to display

let oldfov = 0;
let oldbasefov = 0;
let oldscreensize = 0;
let oldconscale = 0; // console canvas scale scrConCurrent was last measured in

const scr_fov = {
  name: "fov",
  string: "90",
  value: 90,
  archive: true,
  flags: URL_SAFE,
};
// Ironwail gl_screen.c: the +zoom fov (10 to 170) and how much of the way
// there a second takes (0 or less: at once)
const scr_zoomfov = {
  name: "zoom_fov",
  string: "30",
  value: 30,
  archive: true,
};
const scr_zoomspeed = {
  name: "zoom_speed",
  string: "8",
  value: 8,
  archive: true,
};
const scr_conspeed = {
  name: "scr_conspeed",
  string: "500",
  value: 500,
  archive: true,
  flags: URL_SAFE,
};
const scr_centertime = {
  name: "scr_centertime",
  string: "2",
  value: 2,
  flags: URL_SAFE,
};
const scr_showram = { name: "showram", string: "1", value: 1 };
const scr_showturtle = {
  name: "showturtle",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
const scr_showpause = {
  name: "showpause",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
const scr_printspeed = {
  name: "scr_printspeed",
  string: "8",
  value: 8,
  flags: URL_SAFE,
};
const gl_triplebuffer = {
  name: "gl_triplebuffer",
  string: "1",
  value: 1,
  archive: true,
};
// FitzQuake/QuakeSpasm cvars (QS gl_screen.c)
export const scr_showfps = {
  name: "scr_showfps",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const scr_clock = {
  name: "scr_clock",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const scr_conscale = {
  name: "scr_conscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// FitzQuake/Ironwail CANVAS_CROSSHAIR scale. Deviation as for scr_conscale:
// Ironwail defaults it to 1; 0 here draws the crosshair at the UI scale.
export const scr_crosshairscale = {
  name: "scr_crosshairscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// FitzQuake/Ironwail (console.c): 1 logs centerprints to the console, 2 also
// in deathmatch. Deviation: QuakeSpasm and Ironwail default to 1; the default
// here is 0, which keeps id's behaviour.
export const con_logcenterprint = {
  name: "con_logcenterprint",
  string: "0",
  value: 0,
  flags: URL_SAFE,
}; //johnfitz
// 2021 re-release (Ironwail gl_screen.c); its quake.rc sets it to 1. In
// Ironwail it word-wraps centerprints (SCR_CenterPrint).
export const scr_usekfont = { name: "scr_usekfont", string: "0", value: 0 };

/** @see WinQuake/gl_screen.c scr_net */
let scrNet: GLPic | null = null;
/** @see WinQuake/gl_screen.c scr_turtle */
let scrTurtle: GLPic | null = null;

let clearconsole = 0;
let clearnotify = 0;

/** @see WinQuake/gl_screen.c sb_lines */
let sbLines = 0;

/** @see WinQuake/gl_screen.c scr_vrect */
const scrVrect = { x: 0, y: 0, width: 0, height: 0 };

/** @see WinQuake/gl_screen.c scr_disabled_time */
let scrDisabledTime = 0;

/** @see WinQuake/gl_screen.c block_drawing */
const blockDrawing = false;

// Center print
/** @see WinQuake/gl_screen.c scr_centerstring */
let scrCenterstring = "";
/** @see WinQuake/gl_screen.c scr_centertime_start */
let scrCentertimeStart = 0;
/** @see WinQuake/gl_screen.c scr_centertime_off */
let scrCentertimeOff = 0;
/** @see WinQuake/gl_screen.c scr_center_lines */
let scrCenterLines = 0;
// Widest line SCR_DrawCenterString draws: id's 40, or the wrap limit when the
// string was word-wrapped (Ironwail draws every line whole)
let scrCenterLinewidth = 40;
/** @see WinQuake/gl_screen.c scr_erase_lines */
let scrEraseLines = 0;

// Modal dialog
/** @see WinQuake/gl_screen.c scr_notifystring */
let scrNotifystring = "";
/** @see WinQuake/gl_screen.c scr_drawdialog */
let scrDrawdialog = false;

// The virtual screen the console and HUD are laid out on (the UI canvas), with
// vid's page count and refdef flag
const _vid = {
  get width() {
    return drawGetVirtualWidth();
  },
  get height() {
    return drawGetVirtualHeight();
  },
  get numpages() {
    return vid.numpages;
  },
  set numpages(v) {
    vid.numpages = v;
  },
  get recalcRefdef() {
    return vid.recalcRefdef;
  },
  set recalcRefdef(v) {
    vid.recalcRefdef = v;
  },
};
const _rCacheThrash = false;

// scrCenterPrint
//
// Called for important messages that should stay in the center of the screen
// for a few moments

// Web-only: apps/headless/agent/types.ts sees centerprints (null when no
// agent is attached)
let scrAgentHook: ((str: string) => void) | null = null;
export function scrSetAgentHook(fn: ((str: string) => void) | null): void {
  scrAgentHook = fn;
}

// Web-only: the accessibility mirror's listener, for centerprints and for
// scrModalMessage's questions (prompt). The agent's hook above is set and
// cleared by agentAttach and agentDetach, so it can't be shared
type A11yHook = (str: string, prompt: boolean) => void;
let scrA11yHook: A11yHook | null = null;
export function scrSetA11yHook(fn: A11yHook | null): void {
  scrA11yHook = fn;
}

/**
 * Ironwail SCR_GetCenterPrintWrapLimit: the maximum number of chars to be
 * printed on a single line. Ironwail measures the CANVAS_MENU width; the port
 * draws centerprints on the default UI canvas, so its virtual width is used.
 * @see Ironwail Quake/gl_screen.c SCR_GetCenterPrintWrapLimit
 */
export function scrGetCenterPrintWrapLimit(): number {
  let width = _vid.width;

  // avoid overlong lines
  width = 320 + (width - 320) * 0.25; // LERP (320.0f, width, 0.25f)
  width = Math.min(Math.max(width, 320), 400); // CLAMP (320.0f, width, 400.0f)

  return Math.trunc(width) >> 3;
}

/** @see WinQuake/gl_screen.c SCR_CenterPrint */
export function scrCenterPrint(str: string): void {
  if (scrAgentHook !== null) scrAgentHook(str);
  if (scrA11yHook !== null) scrA11yHook(str, false);

  // 2021 rerelease (Ironwail): word-wrap when scr_usekfont is set
  const cols = scr_usekfont.value !== 0 ? scrGetCenterPrintWrapLimit() : 0;
  scrCenterstring = comWordWrap(str, 1024, cols);
  scrCenterLinewidth = cols > 40 ? cols : 40;
  scrCentertimeOff = scr_centertime.value;
  scrCentertimeStart = cl.time;

  // count the number of lines for centering
  scrCenterLines = 1;
  for (let i = 0; i < scrCenterstring.length; i++) {
    if (scrCenterstring[i] === "\n") {
      scrCenterLines++;
    }
  }
}

/** The centerprint as last stored and its line count, for tests */
export function scrGetCenterString(): { text: string; lines: number } {
  return { text: scrCenterstring, lines: scrCenterLines };
}

// CENTERPRINT LOGGING (johnfitz)
//
// Ironwail keeps these in console.c; they live here because console.ts is
// outside this change.

/** @see QuakeSpasm Quake/console.c con_lastcenterstring */
let conLastcenterstring = ""; //johnfitz

// conQuakebar -- johnfitz -- returns a bar of the desired length, but never
// wider than the console. Includes a newline, unless len >= conLineWidth.
/** @see QuakeSpasm Quake/console.c Con_Quakebar */
export function conQuakebar(len: number): string {
  len = Math.min(len, 40);
  len = Math.min(len, conState.conLineWidth);

  let bar = "\x1d";
  for (let i = 1; i < len - 1; i++) {
    bar += "\x1e";
  }
  bar += "\x1f";

  if (len < conState.conLineWidth) {
    bar += "\n";
  }

  return bar;
}

// conCenterPrintf -- pad each line with spaces to make it appear centered
/** @see QuakeSpasm Quake/console.c Con_CenterPrintf */
function conCenterPrintf(linewidth: number, msg: string) {
  linewidth = Math.min(linewidth, conState.conLineWidth);
  for (let src = 0; src < msg.length;) {
    let end = msg.indexOf("\n", src);
    if (end === -1) end = msg.length;
    const line = msg.substring(src, end);
    src = end < msg.length ? end + 1 : end;

    if (line.length < linewidth) {
      conPrintf("%s%s\n", " ".repeat((linewidth - line.length) >> 1), line);
    } else {
      conPrintf("%s\n", line);
    }
  }
}

// conLogCenterPrint -- johnfitz -- echo centerprint message to the console
/** @see QuakeSpasm Quake/console.c Con_LogCenterPrint */
export function conLogCenterPrint(str: string): void {
  if (str === conLastcenterstring) {
    return; // ignore duplicates
  }

  if (cl.gametype === GAME_DEATHMATCH && con_logcenterprint.value !== 2) {
    return; // don't log in deathmatch
  }

  conLastcenterstring = str;

  if (con_logcenterprint.value !== 0) {
    const trailingNewline = str.length > 0 && str[str.length - 1] === "\n";
    conPrintf("%s", conQuakebar(40));
    conCenterPrintf(40, trailingNewline ? str : str + "\n");
    conPrintf("%s", conQuakebar(40));
    conClearNotify();
  }
}

// Ironwail CL_ParseServerInfo: con_lastcenterstring[0] = 0
export function conClearLastCenterString(): void {
  conLastcenterstring = "";
}

/** @see WinQuake/gl_screen.c SCR_DrawCenterString */
function scrDrawCenterString() {
  let remaining;

  // the finale prints the characters one at a time
  if (cl.intermission !== 0) {
    remaining = Math.floor(
      scr_printspeed.value * (cl.time - scrCentertimeStart),
    );
  } else {
    remaining = 9999;
  }

  let start = 0;
  let y;

  if (scrCenterLines <= 4) {
    y = Math.floor(_vid.height * 0.35);
  } else {
    y = 48;
  }

  while (start < scrCenterstring.length) {
    // scan the width of the line
    let l;
    for (l = 0; l < scrCenterLinewidth; l++) {
      if (
        start + l >= scrCenterstring.length ||
        scrCenterstring[start + l] === "\n"
      ) {
        break;
      }
    }

    const x = Math.floor((_vid.width - l * 8) / 2);

    for (let j = 0; j < l; j++) {
      drawCharacter(x + j * 8, y, scrCenterstring.charCodeAt(start + j));
      if (remaining-- === 0) {
        return;
      }
    }

    y += 8;

    // skip past the line
    while (
      start < scrCenterstring.length && scrCenterstring[start] !== "\n"
    ) {
      start++;
    }

    if (start >= scrCenterstring.length) {
      break;
    }

    start++; // skip the \n
  }
}

/** @see WinQuake/gl_screen.c SCR_CheckDrawCenterString */
function scrCheckDrawCenterString() {
  if (scrCenterLines > scrEraseLines) {
    scrEraseLines = scrCenterLines;
  }

  scrCentertimeOff -= hostTiming.hostFrametime;

  if (scrCentertimeOff <= 0 && cl.intermission === 0) {
    return;
  }
  if (keyState.keyDest !== key_game) {
    return;
  }
  // Deviation (FitzQuake/Ironwail): not in id's C. The timer above keeps
  // running while paused, as in Ironwail; only the drawing stops.
  if (cl.paused !== 0) { //johnfitz -- don't show centerprint during a pause
    return;
  }

  scrDrawCenterString();
}

/** @see WinQuake/gl_screen.c CalcFov */
function calcFov(fovX: number, width: number, height: number) {
  if (fovX < 1 || fovX > 179) {
    fovX = 90;
  }

  const x = width / Math.tan(fovX / 360 * Math.PI);
  let a = Math.atan(height / x);
  a = a * 360 / Math.PI;
  return a;
}

/** Inverse of CalcFov - given vertical FOV, calculate horizontal FOV */
function calcFovX(fovY: number, width: number, height: number) {
  if (fovY < 1 || fovY > 179) {
    fovY = 90;
  }

  const y = height / Math.tan(fovY / 360 * Math.PI);
  let a = Math.atan(width / y);
  a = a * 360 / Math.PI;
  return a;
}

/**
 * Ironwail gl_screen.c SCR_ToggleZoom_f
 * @see Ironwail Quake/gl_screen.c SCR_ToggleZoom_f
 */
function scrToggleZoomF() {
  if (cl.zoomdir !== 0) {
    cl.zoomdir = -cl.zoomdir;
  } else {
    cl.zoomdir = cl.zoom > 0.5 ? -1 : 1;
  }
}

/**
 * Ironwail gl_screen.c SCR_ZoomDown_f
 * @see Ironwail Quake/gl_screen.c SCR_ZoomDown_f
 */
function scrZoomDownF() {
  cl.zoomdir = 1;
}

/**
 * Ironwail gl_screen.c SCR_ZoomUp_f
 * @see Ironwail Quake/gl_screen.c SCR_ZoomUp_f
 */
function scrZoomUpF() {
  cl.zoomdir = -1;
}

/**
 * Ironwail gl_screen.c SCR_UpdateZoom, run by CL_RelinkEntities
 * @see Ironwail Quake/gl_screen.c SCR_UpdateZoom
 */
export function scrUpdateZoom(): void {
  const speed = scr_zoomspeed.value > 0 ? scr_zoomspeed.value : 1e6;
  const delta = cl.zoomdir * speed * (cl.time - cl.oldtime);
  if (delta === 0) return;
  cl.zoom += delta;
  if (cl.zoom >= 1) {
    cl.zoom = 1;
    cl.zoomdir = 0;
  } else if (cl.zoom <= 0) {
    cl.zoom = 0;
    cl.zoomdir = 0;
  }
  _vid.recalcRefdef = true;
}

/** Ironwail SCR_CalcRefdef's r_refdef.basefov: fov, eased towards zoom_fov */
function scrBaseFov(): number {
  const zoom = cl.zoom * cl.zoom * (3 - 2 * cl.zoom); // smoothstep
  return scr_fov.value + (scr_zoomfov.value - scr_fov.value) * zoom;
}

/** Ironwail in_sdl.c IN_FovScale: look speed while zoomed, 1 unzoomed */
export function scrFovScale(): number {
  if (cl.zoom === 0) return 1;
  return Math.tan(scrBaseFov() * Math.PI / 360) /
    Math.tan(scr_fov.value * Math.PI / 360);
}

/**
 * Must be called whenever vid changes
 * Internal use only (exported for tests)
 * @see WinQuake/gl_screen.c SCR_CalcRefdef
 */
export function scrCalcRefdef(): void {
  _vid.recalcRefdef = false;
  _rRefdef.vrectScale = drawGetUIScale();

  // force the status bar to redraw
  const client = gameClientState.client;
  if (client !== null) client.hudChanged();

  // bound viewsize
  if (scr_viewsize.value < 30) {
    cvarSet("viewsize", "30");
  }
  if (scr_viewsize.value > 120) {
    cvarSet("viewsize", "120");
  }

  // bound field of view
  if (scr_fov.value < 10) {
    cvarSet("fov", "10");
  }
  if (scr_fov.value > 170) {
    cvarSet("fov", "170");
  }
  if (scr_zoomfov.value < 10) {
    cvarSet("zoom_fov", "10");
  }
  if (scr_zoomfov.value > 170) {
    cvarSet("zoom_fov", "170");
  }

  // intermission is always full screen
  let size;
  if (cl.intermission !== 0) {
    size = 120;
  } else {
    size = scr_viewsize.value;
  }

  // The game's status bar lines (Quake: status_hud.ts scrHudLines)
  sbLines = client !== null ? client.hudLines(size, _rRefdef.vrectScale) : 0;

  let full = false;
  if (scr_viewsize.value >= 100.0) {
    full = true;
    size = 100.0;
  } else {
    size = scr_viewsize.value;
  }

  if (cl.intermission !== 0) {
    full = true;
    size = 100;
    sbLines = 0;
  }

  size /= 100.0;

  const h = _vid.height - sbLines;

  _rRefdef.vrect.width = Math.floor(_vid.width * size);
  if (_rRefdef.vrect.width < 96) {
    size = 96.0 / _rRefdef.vrect.width;
    _rRefdef.vrect.width = 96; // min for icons
  }

  _rRefdef.vrect.height = Math.floor(_vid.height * size);
  if (_rRefdef.vrect.height > _vid.height - sbLines) {
    _rRefdef.vrect.height = _vid.height - sbLines;
  }
  if (_rRefdef.vrect.height > _vid.height) {
    _rRefdef.vrect.height = _vid.height;
  }

  _rRefdef.vrect.x = Math.floor((_vid.width - _rRefdef.vrect.width) / 2);

  if (full) {
    _rRefdef.vrect.y = 0;
  } else {
    _rRefdef.vrect.y = Math.floor((h - _rRefdef.vrect.height) / 2);
  }

  // Hor+ FOV: lock vertical FOV to what the fov cvar (eased towards zoom_fov
  // by +zoom) gives at 4:3, then expand horizontal FOV for the actual aspect
  // ratio.
  _rRefdef.fovY = calcFov(scrBaseFov(), 4, 3);
  _rRefdef.fovX = calcFovX(
    _rRefdef.fovY,
    _rRefdef.vrect.width,
    _rRefdef.vrect.height,
  );

  scrVrect.x = _rRefdef.vrect.x;
  scrVrect.y = _rRefdef.vrect.y;
  scrVrect.width = _rRefdef.vrect.width;
  scrVrect.height = _rRefdef.vrect.height;
}

/**
 * Keybinding command
 * @see WinQuake/gl_screen.c SCR_SizeUp_f
 */
function scrSizeUpF() {
  cvarSetValue("viewsize", scr_viewsize.value + 10);
  _vid.recalcRefdef = true;
}

/**
 * Keybinding command
 * @see WinQuake/gl_screen.c SCR_SizeDown_f
 */
function scrSizeDownF() {
  cvarSetValue("viewsize", scr_viewsize.value - 10);
  _vid.recalcRefdef = true;
}

/** @see WinQuake/gl_screen.c SCR_Init */
export function scrInit(): void {
  keySetExternals({
    scr_conscale,
    drawGetVirtualHeight,
    drawSetCanvasScale,
  });
  conSetExternals({ drawGetVirtualWidth, drawGetVirtualHeight });

  glContextLossInit(vidState.renderer); // web-only: context loss and restore

  cvarRegisterVariable(scr_fov);
  cvarRegisterVariable(scr_zoomfov);
  cvarRegisterVariable(scr_zoomspeed);
  cvarRegisterVariable(scr_viewsize);
  cvarRegisterVariable(scr_conspeed);
  cvarRegisterVariable(scr_showram);
  cvarRegisterVariable(scr_showturtle);
  cvarRegisterVariable(con_logcenterprint); //johnfitz
  cvarRegisterVariable(scr_showpause);
  cvarRegisterVariable(scr_centertime);
  cvarRegisterVariable(scr_printspeed);
  cvarRegisterVariable(gl_triplebuffer);
  cvarRegisterVariable(scr_showfps);
  cvarRegisterVariable(scr_clock);
  cvarRegisterVariable(r_netgraph);
  // The game's HUD cvars (Quake: scr_sbaralpha, scr_sbarscale, hudstyle)
  const client = gameClientState.client;
  if (client !== null) client.initScreen();
  cvarRegisterVariable(scr_conscale);
  cvarRegisterVariable(scr_crosshairscale);
  cvarRegisterVariable(scr_conalpha); // Ironwail registers it in Draw_Init
  cvarRegisterVariable(scr_usekfont); // 2021 re-release
  cvarRegisterVariable(r_waterwarp);
  cvarRegisterVariable(cl_gun_fovscale); // Ironwail: SCR_Init
  cvarRegisterVariable(cl_gun_x);
  cvarRegisterVariable(cl_gun_y);
  cvarRegisterVariable(cl_gun_z);

  // register our commands
  cmdAddCommand("screenshot", scrScreenShotF);
  // SERVER_OK: progs_dump cutscene.qc
  cmdAddCommand("sizeup", scrSizeUpF, SERVER_OK);
  cmdAddCommand("sizedown", scrSizeDownF, SERVER_OK);
  // Ironwail. Not SERVER_OK: a remote server's stufftext can't zoom the view
  cmdAddCommand("togglezoom", scrToggleZoomF);
  cmdAddCommand("+zoom", scrZoomDownF);
  cmdAddCommand("-zoom", scrZoomUpF);

  scrNet = drawPicFromWad("net");
  scrTurtle = drawPicFromWad("turtle");

  scrState.scrInitialized = true;
}

/** @see WinQuake/gl_screen.c SCR_DrawRam */
function scrDrawRam() {
  if (scr_showram.value === 0) {
    return;
  }

  // rCacheThrash is not applicable in Three.js port
}

// scrDrawTurtle
let turtleCount = 0;

/** @see WinQuake/gl_screen.c SCR_DrawTurtle */
function scrDrawTurtle() {
  if (scr_showturtle.value === 0) {
    return;
  }

  if (hostTiming.hostFrametime < 0.1) {
    turtleCount = 0;
    return;
  }

  turtleCount++;
  if (turtleCount < 3) {
    return;
  }

  drawPic(scrVrect.x, scrVrect.y, scrTurtle);
}

/** @see WinQuake/gl_screen.c SCR_DrawNet */
function scrDrawNet() {
  if (hostTiming.realtime - cl.lastReceivedMessage < 0.3) {
    return;
  }
  if (cls.demoplayback) {
    return;
  }

  drawPic(scrVrect.x + 64, scrVrect.y, scrNet);
}

/** QW/client/gl_rmain.c r_netgraph */
export const r_netgraph = new Cvar("r_netgraph", "0");

const NET_GRAPHHEIGHT = 32;
// QW/client/gl_ngraph.c R_LineGraph's palette colours
const NET_COLOR_CHOKED = 0x6f; // yellow
const NET_COLOR_OK = 0xfe; // white
const NET_COLOR_DROPPED = 0x4f; // red
const NET_COLOR_INVALID = 0xd0; // blue

// the label is rebuilt only when a figure changes (Golden Rule #4)
let netgraphLoss = -1;
let netgraphChoke = -1;
let netgraphLabel = "";
const netgraphStates = new Uint8Array(NET_TIMINGS);
const netgraphLatencies = new Float32Array(NET_TIMINGS);

/**
 * QW/client/gl_ngraph.c R_NetGraph: the last NET_TIMINGS incoming packets,
 * newest on the right, 1 pixel per 50 ms of round trip, full height in red
 * for one that never arrived and in yellow for one the server held back, and
 * the loss percentage above, then the held back one if any (diagnostics.ts says
 * how the columns differ from QW's). Deviations: columns are solid, not
 * stippled, drawn as runs of equal ones, on a plain box rather than a menu
 * text box.
 */
function scrDrawNetGraph() {
  if (r_netgraph.value === 0 || cls.demoplayback) return;

  const diag = netDiagGet(cls.netcon);
  const loss = Math.max(netDiagLoss(cls.netcon), 0);
  const choke = Math.max(netDiagChoke(cls.netcon), 0);
  if (loss !== netgraphLoss || choke !== netgraphChoke) {
    netgraphLoss = loss;
    netgraphChoke = choke;
    netgraphLabel = String(loss).padStart(3, " ") + "% packet loss" +
      (choke > 0 ? "  " + choke + "% choke" : "");
  }

  const x = 8;
  const y = _vid.height - sbLines - 24 - NET_GRAPHHEIGHT - 1;
  drawFill(x - 4, y - 4, NET_TIMINGS + 8, NET_GRAPHHEIGHT + 16, 0);
  for (let i = 0; i < netgraphLabel.length; i++) {
    drawCharacter(x + i * 8, y, netgraphLabel.charCodeAt(i));
  }
  if (diag === null) return;
  netDiagGraph(diag, netgraphStates, netgraphLatencies);

  const bottom = y + 8 + NET_GRAPHHEIGHT;
  let runStart = 0;
  let runHeight = 0;
  let runColor = 0;
  // one past the end flushes the last run
  for (let column = 0; column <= NET_TIMINGS; column++) {
    let height = 0;
    let color = 0;
    if (column < NET_TIMINGS && netgraphStates[column] !== 0) {
      const state = netgraphStates[column];
      if (state === NET_COLUMN_CHOKED) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_CHOKED;
      } else if (state === NET_COLUMN_DROPPED) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_DROPPED;
      } else if (state === NET_COLUMN_INVALID) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_INVALID;
      } else {
        height = Math.min(
          (netgraphLatencies[column] * 20) | 0,
          NET_GRAPHHEIGHT,
        );
        color = NET_COLOR_OK;
      }
    }
    if (height === runHeight && color === runColor) continue;
    if (runHeight > 0) {
      drawFill(
        x + runStart,
        bottom - runHeight,
        column - runStart,
        runHeight,
        runColor,
      );
    }
    runStart = column;
    runHeight = height;
    runColor = color;
  }
}

/**
 * The crosshair draw from gl_screen.c SCR_UpdateScreen, split out under
 * FitzQuake's name. GLQuake draws '+' at the centre of scr_vrect, during demo
 * playback too. cl_crossx and cl_crossy are registered but, as in GLQuake,
 * not read: only the software renderer's view.c V_RenderView (#ifndef
 * GLQUAKE) offsets the crosshair by them.
 *
 * Deviations, both from FitzQuake/Ironwail SCR_DrawCrosshair:
 * - The glyph is centred (- 4). id's C puts its top-left corner at the
 *   centre, half a character down and right of the aim point.
 * - No crosshair during intermission. In id's C intermission 3
 *   (svc_cutscene) reaches this branch and drew it over the cutscene.
 * @see QuakeSpasm Quake/gl_screen.c SCR_DrawCrosshair
 */
export function scrDrawCrosshair(): void {
  if (cvarVariableValue("crosshair") === 0 || cl.intermission !== 0) {
    return;
  }

  const cx = scrVrect.x + Math.floor(scrVrect.width / 2);
  const cy = scrVrect.y + Math.floor(scrVrect.height / 2);

  if (!(scr_crosshairscale.value > 0)) {
    drawCharacter(cx - 4, cy - 4, 43); // '+'
    return;
  }

  // Ironwail GL_SetCanvas (CANVAS_CROSSHAIR): the same centre, drawn on a
  // canvas of scr_crosshairscale physical pixels per pixel. Deviation: the
  // scale is clamped to width / 320, as the other canvas scales are here,
  // not to Ironwail's 10.
  const ui = drawGetUIScale();
  const scale = drawGetCanvasScale(scr_crosshairscale.value);
  drawSetCanvasScale(scr_crosshairscale.value);
  try {
    drawCharacter(cx * ui / scale - 4, cy * ui / scale - 4, 43);
  } finally {
    drawSetCanvasScale(0);
  }
}

/** @see WinQuake/gl_screen.c SCR_DrawPause */
function scrDrawPause() {
  if (scr_showpause.value === 0) {
    return;
  }

  if (cl.paused === 0) {
    return;
  }

  const pic = drawCachePic("gfx/pause.lmp");
  if (pic !== null) {
    drawPic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

/** @see WinQuake/gl_screen.c SCR_DrawLoading */
function scrDrawLoading(): void {
  if (!scrState.scrDrawloading) {
    return;
  }

  const pic = drawCachePic("gfx/loading.lmp");
  if (pic !== null) {
    drawPic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

/**
 * (exported for tests)
 * @see WinQuake/gl_screen.c SCR_SetUpToDrawConsole
 */
export function scrSetUpToDrawConsole(): void {
  conCheckResize();

  if (scrState.scrDrawloading) {
    return; // never a console with loading plaque
  }

  // decide on the height of the console
  const forcedup = !cl.worldmodel || cls.signon !== SIGNONS;
  conState.conForcedUp = forcedup;

  if (forcedup) {
    scrConlines = _vid.height; // full screen
    scrState.scrConCurrent = scrConlines;
  } else if (keyState.keyDest === key_console) {
    scrConlines = _vid.height / 2; // half screen
  } else {
    scrConlines = 0; // none visible
  }

  // johnfitz -- hostFrametime is scaled by host_timescale; undo that so the
  // console slides at the same speed at any timescale
  const timescale = host_timescale.value > 0 ? host_timescale.value : 1;

  if (scrConlines < scrState.scrConCurrent) {
    scrState.scrConCurrent -= scr_conspeed.value *
      hostTiming.hostFrametime /
      timescale; //johnfitz -- timescale
    if (scrConlines > scrState.scrConCurrent) {
      scrState.scrConCurrent = scrConlines;
    }
  } else if (scrConlines > scrState.scrConCurrent) {
    scrState.scrConCurrent += scr_conspeed.value *
      hostTiming.hostFrametime /
      timescale; //johnfitz -- timescale
    if (scrConlines < scrState.scrConCurrent) {
      scrState.scrConCurrent = scrConlines;
    }
  }

  if (clearconsole++ < _vid.numpages) {
    const client = gameClientState.client;
    if (client !== null) client.hudChanged();
  } else if (clearnotify++ < _vid.numpages) {
    // nothing
  } else {
    // con_notifylines = 0; -- handled via console module
  }
}

/** @see WinQuake/gl_screen.c SCR_DrawConsole */
function scrDrawConsole() {
  if (scrState.scrConCurrent !== 0) {
    conDrawConsole(scrState.scrConCurrent, true);
    clearconsole = 0;
  } else {
    if (keyState.keyDest === key_game || keyState.keyDest === key_message) {
      conDrawNotify(); // only draw notify in game
    }
  }
}

/**
 * Displays a text string in the center of the screen and waits for a Y or N
 * keypress. C blocks and returns the answer; here the answer goes to callback
 * once keyEvent sees 'y', 'n' or escape.
 * @see WinQuake/gl_screen.c SCR_ModalMessage
 */
export function scrModalMessage(
  text: string,
  callback: (yes: boolean) => void,
): void {
  if (cls.state === 0) { // ca_dedicated
    callback(true);
    return;
  }

  if (scrA11yHook !== null) scrA11yHook(text, true);
  scrNotifystring = text;

  // draw a fresh screen
  scrDrawdialog = true;

  keyBeginModal(function (yes) {
    if (scrA11yHook !== null) scrA11yHook("", true); // answered
    scrDrawdialog = false;
    callback(yes);
  });
}

/** @see WinQuake/gl_screen.c SCR_DrawNotifyString */
function scrDrawNotifyString() {
  let start = 0;
  let y = Math.floor(_vid.height * 0.35);

  while (start < scrNotifystring.length) {
    let l;
    for (l = 0; l < 40; l++) {
      if (
        start + l >= scrNotifystring.length ||
        scrNotifystring[start + l] === "\n"
      ) {
        break;
      }
    }

    const x = Math.floor((_vid.width - l * 8) / 2);
    for (let j = 0; j < l; j++) {
      drawCharacter(x + j * 8, y, scrNotifystring.charCodeAt(start + j));
    }

    y += 8;

    while (
      start < scrNotifystring.length && scrNotifystring[start] !== "\n"
    ) {
      start++;
    }

    if (start >= scrNotifystring.length) {
      break;
    }

    start++; // skip the \n
  }

  scrDrawYesNo(_vid.width >> 1, scrModalYesNoTop(), keyModalYes());
}

// Top of scrDrawNotifyString's YES / NO row: a blank line under the text
function scrModalYesNoTop() {
  const text = scrNotifystring;
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++; // '\n'
  }
  if (text.length > 0 && text.charCodeAt(text.length - 1) !== 10) {
    lines++;
  }

  return Math.floor(_vid.height * 0.35) + lines * 8 + 8;
}

/**
 * Which choice of scrModalMessage's YES / NO row is at a point in _vid
 * pixels: 1 for YES, 0 for NO, -1 for neither
 */
export function scrModalYesNoAt(x: number, y: number): 1 | 0 | -1 {
  return scrYesNoHit(x, y, _vid.width >> 1, scrModalYesNoTop());
}

const YESNO_HIT_WIDTH = 64; // each choice's tap box, either side of x

function scrDrawYesNoLabel(
  x: number,
  y: number,
  label: string,
  selected: boolean,
) {
  if (selected) {
    drawCharacter(x - 12, y, 12 + (Math.floor(hostTiming.realtime * 4) & 1));
  }

  for (let i = 0; i < label.length; i++) {
    drawCharacter(x + i * 8, y, label.charCodeAt(i) + (selected ? 0 : 128));
  }
}

/**
 * Deliberate deviation (web-only input): draws the YES / NO choice under a
 * yes/no prompt (scrModalMessage, the quit menu), with the blinking menu
 * cursor and white text on the selected one. x is the centre of the row and
 * y its top, in _vid pixels.
 */
export function scrDrawYesNo(x: number, y: number, yes: boolean): void {
  scrDrawYesNoLabel(x - 44, y, "YES", yes);
  scrDrawYesNoLabel(x + 24, y, "NO", !yes);
}

/**
 * Which choice of a YES / NO row drawn by scrDrawYesNo( rowx, rowy ) is at
 * the point x, y (same units): 1 for YES, 0 for NO, -1 for neither. Each
 * choice's tap box is a little larger than its text.
 */
export function scrYesNoHit(
  x: number,
  y: number,
  rowx: number,
  rowy: number,
): 1 | 0 | -1 {
  if (y < rowy - 8 || y >= rowy + 16) {
    return -1;
  }
  if (x >= rowx - YESNO_HIT_WIDTH && x < rowx) {
    return 1;
  }
  if (x >= rowx && x < rowx + YESNO_HIT_WIDTH) {
    return 0;
  }
  return -1;
}

// scrFormatFPS, scrFormatClock
//
// The strings QS's SCR_DrawFPS ("%4.0f fps") and SCR_DrawClock ("%i:%i%i")
// print
export function scrFormatFPS(fps: number): string {
  return String(Math.round(fps)).padStart(4, " ") + " fps";
}

/** "%5.2f ms gpu"; "gpu n/a" when the device can't time, "gpu ..." at first */
export function scrFormatGPU(status: number, ms: number): string {
  if (status === 2) {
    return "gpu n/a";
  }
  if (ms < 0) {
    return "gpu ...";
  }
  return ms.toFixed(2).padStart(5, " ") + " ms gpu";
}

export function scrFormatClock(time: number): string {
  const minutes = Math.trunc(time / 60);
  const seconds = Math.trunc(time) % 60;
  return minutes + ":" + Math.trunc(seconds / 10) + (seconds % 10);
}

// Draws str right-aligned against the bottom-right corner of the screen,
// line lines up from the bottom (QS draws on CANVAS_BOTTOMRIGHT)
function scrDrawBottomRight(str: string, line: number) {
  const x = _vid.width - str.length * 8;
  const y = _vid.height - 8 - line * 8;
  for (let i = 0; i < str.length; i++) {
    drawCharacter(x + i * 8, y, str.charCodeAt(i));
  }
}

// scrDrawFPS -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c. Frames are counted with
// rFrameCount, so the rate is of 3D frames, as in QS.
let fpsOldtime = 0;
let fpsLastfps = 0;
let fpsOldframecount = 0;
let fpsString = "";
let fpsStringValue = -1;

/** @see QuakeSpasm Quake/gl_screen.c SCR_DrawFPS */
function scrDrawFPS() {
  const rFrameCount = clState.clRenderer !== null ?
    clState.clRenderer.feedback.rFrameCount :
    0;
  const elapsedTime = hostTiming.realtime - fpsOldtime;
  const frames = rFrameCount - fpsOldframecount;

  if (elapsedTime < 0 || frames < 0) {
    fpsOldtime = hostTiming.realtime;
    fpsOldframecount = rFrameCount;
    return;
  }

  // update value every 3/4 second
  if (elapsedTime > 0.75) {
    fpsLastfps = frames / elapsedTime;
    fpsOldtime = hostTiming.realtime;
    fpsOldframecount = rFrameCount;
  }

  if (scr_showfps.value !== 0) {
    // The string only changes every 0.75 s: build it then
    if (fpsStringValue !== fpsLastfps) {
      fpsStringValue = fpsLastfps;
      fpsString = scrFormatFPS(fpsLastfps);
    }

    scrDrawBottomRight(fpsString, scr_clock.value !== 0 ? 1 : 0); // make room for clock
  }
}

// scrDrawGPU
//
// Not in QS. With r_gputime on, the GPU's time for a frame, averaged over the
// same 3/4 s window as the fps, on the line above scr_showfps and scr_clock.
// It is the time inside the render passes (src/render/gpu_time.ts).
let gpuOldtime = 0;
let gpuOldsamples = 0;
let gpuOldtotal = 0;
let gpuMs = -1; // the window's mean; -1 until the first one has samples
let gpuString = "";
let gpuStringValue = -2;
let gpuStringStatus = -1;

function scrDrawGPU() {
  if (clState.clRenderer === null) {
    return;
  }
  const fb = clState.clRenderer.feedback;
  const status = fb.gpuStatus;
  if (status === 0) {
    gpuOldtime = 0; // the next time it is turned on starts a new window
    gpuMs = -1;
    return;
  }

  const samples = fb.gpuSamples;
  const total = fb.gpuTotalMs;
  const elapsedTime = hostTiming.realtime - gpuOldtime;
  if (gpuOldtime === 0 || elapsedTime < 0 || samples < gpuOldsamples) {
    gpuOldtime = hostTiming.realtime;
    gpuOldsamples = samples;
    gpuOldtotal = total;
  } else if (elapsedTime > 0.75) {
    // a window with no samples keeps the last mean
    if (samples > gpuOldsamples) {
      gpuMs = (total - gpuOldtotal) / (samples - gpuOldsamples);
    }
    gpuOldtime = hostTiming.realtime;
    gpuOldsamples = samples;
    gpuOldtotal = total;
  }

  if (gpuStringValue !== gpuMs || gpuStringStatus !== status) {
    gpuStringValue = gpuMs;
    gpuStringStatus = status;
    gpuString = scrFormatGPU(status, gpuMs);
  }
  scrDrawBottomRight(
    gpuString,
    (scr_showfps.value !== 0 ? 1 : 0) + (scr_clock.value !== 0 ? 1 : 0),
  );
}

// scrDrawClock -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c
let clockString = "";
let clockSeconds = -1;

/** @see QuakeSpasm Quake/gl_screen.c SCR_DrawClock */
function scrDrawClock() {
  if (scr_clock.value !== 1) {
    return;
  }

  const seconds = Math.trunc(cl.time);
  if (seconds !== clockSeconds) {
    clockSeconds = seconds;
    clockString = scrFormatClock(cl.time);
  }

  scrDrawBottomRight(clockString, 0);
}

/** @see WinQuake/gl_screen.c SCR_TileClear */
function scrTileClear() {
  if (_rRefdef.vrect.x > 0) {
    // left
    drawTileClear(0, 0, _rRefdef.vrect.x, _vid.height - sbLines);
    // right
    drawTileClear(
      _rRefdef.vrect.x + _rRefdef.vrect.width,
      0,
      _vid.width - _rRefdef.vrect.x + _rRefdef.vrect.width,
      _vid.height - sbLines,
    );
  }

  if (_rRefdef.vrect.y > 0) {
    // top
    drawTileClear(
      _rRefdef.vrect.x,
      0,
      _rRefdef.vrect.x + _rRefdef.vrect.width,
      _rRefdef.vrect.y,
    );
    // bottom
    drawTileClear(
      _rRefdef.vrect.x,
      _rRefdef.vrect.y + _rRefdef.vrect.height,
      _rRefdef.vrect.width,
      _vid.height - sbLines -
        (_rRefdef.vrect.height + _rRefdef.vrect.y),
    );
  }
}

// scrScreenShotF
let _screenshotPending = false;

/** @see WinQuake/gl_screen.c SCR_ScreenShot_f */
function scrScreenShotF() {
  _screenshotPending = true;
  conPrintf("Capturing screenshot...\n");
}

function scrDoScreenShot() {
  if (vidState.renderer == null) {
    conPrintf("Screenshot: renderer not initialized\n");
    return;
  }

  const canvas = vidState.renderer.domElement;

  try {
    // toDataURL is synchronous — reads the buffer before it's cleared
    // unchecked as before: a renderer without a canvas lands in the catch
    const dataURL = canvas!.toDataURL!("image/png");

    const link = document.createElement("a");
    link.download = "quake_screenshot.png";
    link.href = dataURL;
    link.click();

    conPrintf("Screenshot saved\n");
  } catch (e) {
    conPrintf("Screenshot failed: " + comErrorMessage(e) + "\n");
  }
}

/** @see WinQuake/gl_screen.c SCR_BeginLoadingPlaque */
export function scrBeginLoadingPlaque(): void {
  sStopAllSounds();

  if (cls.state !== 2) { // ca_connected
    return;
  }
  if (cls.signon !== SIGNONS) {
    return;
  }

  // redraw with no console and the loading plaque
  conClearNotify();
  scrCentertimeOff = 0;
  scrState.scrConCurrent = 0;

  scrState.scrDrawloading = true;
  const client = gameClientState.client;
  if (client !== null) client.hudChanged();
  scrUpdateScreen();
  scrState.scrDrawloading = false;

  scrState.scrDisabledForLoading = true;
  scrDisabledTime = hostTiming.realtime;
}

/** @see WinQuake/gl_screen.c SCR_EndLoadingPlaque */
export function scrEndLoadingPlaque(): void {
  scrState.scrDisabledForLoading = false;
  conClearNotify();
}

/**
 * This is called every frame, and can also be called explicitly to flush
 * text to the screen.
 *
 * WARNING: be very careful calling this from elsewhere, because the refresh
 * needs almost the entire 256k of stack space!
 * @see WinQuake/gl_screen.c SCR_UpdateScreen
 */
export function scrUpdateScreen(): void {
  // scrSkipdraw is web-only: an agent step that draws nothing
  if (blockDrawing || scrState.scrSkipdraw === true) {
    return;
  }

  _vid.numpages = 2 + gl_triplebuffer.value;

  if (scrState.scrDisabledForLoading) {
    if (hostTiming.realtime - scrDisabledTime > 60) {
      scrState.scrDisabledForLoading = false;
      conPrintf("load failed.\n");
    } else {
      return;
    }
  }

  if (!scrState.scrInitialized || !conState.conInitialized) {
    return; // not initialized yet
  }

  // Web-only: no drawing while the WebGL context is lost (context_loss.ts)
  if (glContextLost()) {
    return;
  }

  // GL_BeginRendering (gl_vidnt.c): clear the colour buffer so no earlier
  // frame shows through
  const device = vidState.renderer;
  if (device !== null) device.clear(true, false, false);

  // Clear 2D overlay
  drawBeginFrame();

  // determine size of refresh window
  if (oldfov !== scr_fov.value) {
    oldfov = scr_fov.value;
    _vid.recalcRefdef = true;
  }

  // zoom_fov changed, or clClearState dropped a zoom
  const basefov = scrBaseFov();
  if (oldbasefov !== basefov) {
    oldbasefov = basefov;
    _vid.recalcRefdef = true;
  }

  if (oldscreensize !== scr_viewsize.value) {
    oldscreensize = scr_viewsize.value;
    _vid.recalcRefdef = true;
  }

  // The game's HUD settings that size the view (Quake: scr_sbaralpha,
  // scr_sbarscale, hudstyle)
  const client = gameClientState.client;
  if (client !== null && client.hudLayoutChanged()) {
    _vid.recalcRefdef = true;
  }

  if (_vid.recalcRefdef) {
    scrCalcRefdef();
  }

  // do 3D refresh drawing, and then update the screen
  //
  // The console is laid out on its own canvas (scr_conscale). scrConCurrent
  // is kept in its units, so rescale it when that scale changes.
  const conscale = drawGetCanvasScale(scr_conscale.value);
  if (oldconscale > 0 && conscale !== oldconscale) {
    scrState.scrConCurrent = scrState.scrConCurrent * oldconscale /
      conscale;
  }
  oldconscale = conscale;

  drawSetCanvasScale(scr_conscale.value);
  try {
    scrSetUpToDrawConsole();
  } finally {
    drawSetCanvasScale(0);
  }

  // With no renderer (the headless host, decision 4) the view is not
  // computed at all: vCalcRefdef writes client state (cl.viewent, the pitch
  // drift) that would change what agents send.
  let csqcDrewView = false;
  if (clState.clRenderer !== null) {
    // A client program with CSQC_UpdateView draws the view and its HUD itself
    // (Quakespasm-Spiked SCR_UpdateScreen); endFrame follows either way
    csqcDrewView = clState.csqcUpdateView !== null && clState.csqcUpdateView();
    if (csqcDrewView === false) vRenderView();

    // R_WarpScaleView (Ironwail r_waterwarp 1), then R_GammaCorrect
    // (QuakeSpasm GLSLGamma_GammaCorrect) on the finished view
    clState.clRenderer.endFrame(clFrame);
  }

  glSet2D();

  // draw any areas not covered by the refresh
  if (csqcDrewView === false) scrTileClear();

  if (scrDrawdialog) {
    if (client !== null && csqcDrewView === false) client.drawHud();
    drawFadeScreen();
    scrDrawNotifyString();
  } else if (scrState.scrDrawloading) {
    scrDrawLoading();
    if (client !== null && csqcDrewView === false) client.drawHud();
  } else if (cl.intermission === 1 && keyState.keyDest === key_game) {
    if (client !== null) client.drawIntermission();
  } else if (cl.intermission === 2 && keyState.keyDest === key_game) {
    if (client !== null) client.drawFinale();
    scrCheckDrawCenterString();
  } else {
    // the program draws its own, or asks the engine for them (VF_DRAWENGINESBAR,
    // VF_DRAWCROSSHAIR)
    if (csqcDrewView === false) scrDrawCrosshair();

    scrDrawRam();
    scrDrawNet();
    scrDrawTurtle();
    scrDrawPause();
    scrCheckDrawCenterString();
    if (client !== null && csqcDrewView === false) client.drawHud();
    scrDrawNetGraph();
    scrDrawFPS(); //johnfitz
    scrDrawGPU();
    scrDrawClock(); //johnfitz
    drawSetCanvasScale(scr_conscale.value);
    try {
      scrDrawConsole();
    } finally {
      drawSetCanvasScale(0);
    }
    if (client !== null) client.drawMenu();
  }

  vUpdatePalette();

  // The 2D drawing above is a command list: draw it over the finished view
  if (clState.clRenderer !== null) clState.clRenderer.draw2D();

  // GL_EndRendering: three.js presents at the end of the frame

  // Capture screenshot after render, while draw buffer is still valid
  if (_screenshotPending) {
    _screenshotPending = false;
    scrDoScreenShot();
  }
}
