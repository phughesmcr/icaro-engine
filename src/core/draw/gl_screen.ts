/// <reference lib="dom" />
// Origin: WinQuake/gl_screen.c; QW/client/gl_ngraph.c; QW/client/gl_rmain.c; QuakeSpasm Quake/gl_screen.c; Ironwail Quake/gl_screen.c; Ironwail Quake/in_sdl.c
// GL screen management
// Master for refresh, status bar, console, chat, notify, etc
//
// The engine's half of gl_screen.c: the refdef, console, centre print,
// loading plaque and modal prompts. The game draws the HUD, intermission and
// menus through its GameClient (Quake: cl_game.ts, with the HUD's half of
// gl_screen.c in gl_screen_hud.ts).

import { SERVER_OK, URL_SAFE } from "../../platform/trust.ts";
import {
  Con_CheckResize,
  Con_ClearNotify,
  Con_DrawConsole,
  Con_DrawNotify,
  Con_Printf,
  Con_SetExternals,
} from "../console/console.ts";
import { GAME_DEATHMATCH } from "../common/protocol_defs.ts";
import { COM_WordWrap } from "../common/wordwrap.ts";
import { COM_ErrorMessage } from "../pak/pak_format.ts";
import {
  NET_COLUMN_CHOKED,
  NET_COLUMN_DROPPED,
  NET_COLUMN_INVALID,
  NET_DiagChoke,
  NET_DiagGet,
  NET_DiagGraph,
  NET_DiagLoss,
  NET_TIMINGS,
} from "../net/net_diag.ts";

import {
  Draw_BeginFrame,
  Draw_CachePic,
  Draw_Character,
  Draw_FadeScreen,
  Draw_Fill,
  Draw_GetCanvasScale,
  Draw_GetUIScale,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_Pic,
  Draw_PicFromWad,
  Draw_SetCanvasScale,
  Draw_TileClear,
  GL_Set2D,
  type qpic_t,
  scr_conalpha,
} from "./gl_draw.ts";
import {
  Cvar_RegisterVariable,
  Cvar_Set,
  Cvar_SetValue,
  cvar_t,
  Cvar_VariableValue,
} from "../console/cvar.ts";
import { Cmd_AddCommand } from "../console/cmd.ts";
import {
  key_console,
  key_game,
  key_message,
  keyBeginModal,
  keyModalYes,
  keySetExternals,
} from "../keys/keys.ts";
import { host_timescale } from "../host/host.ts";
import {
  GL_ContextLoss_Init,
  GL_ContextLost,
  vid,
  vid_state,
} from "../../platform/vid_state.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  r_refdef as _r_refdef,
  r_waterwarp,
} from "./render.ts";
import { S_StopAllSounds } from "../sound/snd_dma.ts";
import { cl, cls } from "../client/client.ts";
import { V_RenderView, V_UpdatePalette } from "../client/view.ts";
import { game_client_state } from "../game/game_client.ts";
import { cl_frame } from "../client/cl_frame.ts";
import { cl_state } from "../client/cl_state.ts";
import { scr_state, scr_viewsize } from "./scr_state.ts";
import { host_timing } from "../host/host_state.ts";
import { con_state } from "../console/con_state.ts";
import { keyState } from "../keys/key_state.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";

export { scr_viewsize };

// GL SCREEN STATE

let scr_conlines = 0; // lines of console to display

let oldfov = 0;
let oldbasefov = 0;
let oldscreensize = 0;
let oldconscale = 0; // console canvas scale scr_con_current was last measured in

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
  string: "300",
  value: 300,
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
  flags: URL_SAFE,
};
export const scr_clock = {
  name: "scr_clock",
  string: "0",
  value: 0,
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

let scr_net: qpic_t | null = null;
let scr_turtle: qpic_t | null = null;

let clearconsole = 0;
let clearnotify = 0;

let sb_lines = 0;

const scr_vrect = { x: 0, y: 0, width: 0, height: 0 };

let scr_disabled_time = 0;

const block_drawing = false;

// Center print
let scr_centerstring = "";
let scr_centertime_start = 0;
let scr_centertime_off = 0;
let scr_center_lines = 0;
// Widest line SCR_DrawCenterString draws: id's 40, or the wrap limit when the
// string was word-wrapped (Ironwail draws every line whole)
let scr_center_linewidth = 40;
let scr_erase_lines = 0;

// Modal dialog
let scr_notifystring = "";
let scr_drawdialog = false;

// SIGNONS constant
const SIGNONS = 4;

// The virtual screen the console and HUD are laid out on (the UI canvas), with
// vid's page count and refdef flag
const _vid = {
  get width() {
    return Draw_GetVirtualWidth();
  },
  get height() {
    return Draw_GetVirtualHeight();
  },
  get numpages() {
    return vid.numpages;
  },
  set numpages(v) {
    vid.numpages = v;
  },
  get recalc_refdef() {
    return vid.recalc_refdef;
  },
  set recalc_refdef(v) {
    vid.recalc_refdef = v;
  },
};
const _r_cache_thrash = false;

// SCR_CenterPrint
//
// Called for important messages that should stay in the center of the screen
// for a few moments

// Web-only: src/core/agent/agent_core.ts sees centerprints (null when no
// agent is attached)
let scr_agent_hook: ((str: string) => void) | null = null;
export function SCR_SetAgentHook(fn: ((str: string) => void) | null): void {
  scr_agent_hook = fn;
}

// Web-only: the accessibility mirror's listener, for centerprints and for
// SCR_ModalMessage's questions (prompt). The agent's hook above is set and
// cleared by Agent_Attach and Agent_Detach, so it can't be shared
type A11yHook = (str: string, prompt: boolean) => void;
let scr_a11y_hook: A11yHook | null = null;
export function SCR_SetA11yHook(fn: A11yHook | null): void {
  scr_a11y_hook = fn;
}

/**
 * Ironwail SCR_GetCenterPrintWrapLimit: the maximum number of chars to be
 * printed on a single line. Ironwail measures the CANVAS_MENU width; the port
 * draws centerprints on the default UI canvas, so its virtual width is used.
 */
export function SCR_GetCenterPrintWrapLimit(): number {
  let width = _vid.width;

  // avoid overlong lines
  width = 320 + (width - 320) * 0.25; // LERP (320.0f, width, 0.25f)
  width = Math.min(Math.max(width, 320), 400); // CLAMP (320.0f, width, 400.0f)

  return Math.trunc(width) >> 3;
}

export function SCR_CenterPrint(str: string): void {
  if (scr_agent_hook !== null) scr_agent_hook(str);
  if (scr_a11y_hook !== null) scr_a11y_hook(str, false);

  // 2021 rerelease (Ironwail): word-wrap when scr_usekfont is set
  const cols = scr_usekfont.value !== 0 ? SCR_GetCenterPrintWrapLimit() : 0;
  scr_centerstring = COM_WordWrap(str, 1024, cols);
  scr_center_linewidth = cols > 40 ? cols : 40;
  scr_centertime_off = scr_centertime.value;
  scr_centertime_start = cl.time;

  // count the number of lines for centering
  scr_center_lines = 1;
  for (let i = 0; i < scr_centerstring.length; i++) {
    if (scr_centerstring[i] === "\n") {
      scr_center_lines++;
    }
  }
}

/** The centerprint as last stored and its line count, for tests */
export function SCR_GetCenterString(): { text: string; lines: number } {
  return { text: scr_centerstring, lines: scr_center_lines };
}

// CENTERPRINT LOGGING (johnfitz)
//
// Ironwail keeps these in console.c; they live here because console.ts is
// outside this change.

let con_lastcenterstring = ""; //johnfitz

// Con_Quakebar -- johnfitz -- returns a bar of the desired length, but never
// wider than the console. Includes a newline, unless len >= con_linewidth.
export function Con_Quakebar(len: number): string {
  len = Math.min(len, 40);
  len = Math.min(len, con_state.con_linewidth);

  let bar = "\x1d";
  for (let i = 1; i < len - 1; i++) {
    bar += "\x1e";
  }
  bar += "\x1f";

  if (len < con_state.con_linewidth) {
    bar += "\n";
  }

  return bar;
}

// Con_CenterPrintf -- pad each line with spaces to make it appear centered
function Con_CenterPrintf(linewidth: number, msg: string) {
  linewidth = Math.min(linewidth, con_state.con_linewidth);
  for (let src = 0; src < msg.length;) {
    let end = msg.indexOf("\n", src);
    if (end === -1) end = msg.length;
    const line = msg.substring(src, end);
    src = end < msg.length ? end + 1 : end;

    if (line.length < linewidth) {
      Con_Printf("%s%s\n", " ".repeat((linewidth - line.length) >> 1), line);
    } else {
      Con_Printf("%s\n", line);
    }
  }
}

// Con_LogCenterPrint -- johnfitz -- echo centerprint message to the console
export function Con_LogCenterPrint(str: string): void {
  if (str === con_lastcenterstring) {
    return; // ignore duplicates
  }

  if (cl.gametype === GAME_DEATHMATCH && con_logcenterprint.value !== 2) {
    return; // don't log in deathmatch
  }

  con_lastcenterstring = str;

  if (con_logcenterprint.value !== 0) {
    const trailing_newline = str.length > 0 && str[str.length - 1] === "\n";
    Con_Printf("%s", Con_Quakebar(40));
    Con_CenterPrintf(40, trailing_newline ? str : str + "\n");
    Con_Printf("%s", Con_Quakebar(40));
    Con_ClearNotify();
  }
}

// Ironwail CL_ParseServerInfo: con_lastcenterstring[0] = 0
export function Con_ClearLastCenterString(): void {
  con_lastcenterstring = "";
}

function SCR_DrawCenterString() {
  let remaining;

  // the finale prints the characters one at a time
  if (cl.intermission !== 0) {
    remaining = Math.floor(
      scr_printspeed.value * (cl.time - scr_centertime_start),
    );
  } else {
    remaining = 9999;
  }

  let start = 0;
  let y;

  if (scr_center_lines <= 4) {
    y = Math.floor(_vid.height * 0.35);
  } else {
    y = 48;
  }

  while (start < scr_centerstring.length) {
    // scan the width of the line
    let l;
    for (l = 0; l < scr_center_linewidth; l++) {
      if (
        start + l >= scr_centerstring.length ||
        scr_centerstring[start + l] === "\n"
      ) {
        break;
      }
    }

    const x = Math.floor((_vid.width - l * 8) / 2);

    for (let j = 0; j < l; j++) {
      Draw_Character(x + j * 8, y, scr_centerstring.charCodeAt(start + j));
      if (remaining-- === 0) {
        return;
      }
    }

    y += 8;

    // skip past the line
    while (
      start < scr_centerstring.length && scr_centerstring[start] !== "\n"
    ) {
      start++;
    }

    if (start >= scr_centerstring.length) {
      break;
    }

    start++; // skip the \n
  }
}

function SCR_CheckDrawCenterString() {
  if (scr_center_lines > scr_erase_lines) {
    scr_erase_lines = scr_center_lines;
  }

  scr_centertime_off -= host_timing.host_frametime;

  if (scr_centertime_off <= 0 && cl.intermission === 0) {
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

  SCR_DrawCenterString();
}

function CalcFov(fov_x: number, width: number, height: number) {
  if (fov_x < 1 || fov_x > 179) {
    fov_x = 90;
  }

  const x = width / Math.tan(fov_x / 360 * Math.PI);
  let a = Math.atan(height / x);
  a = a * 360 / Math.PI;
  return a;
}

/** Inverse of CalcFov - given vertical FOV, calculate horizontal FOV */
function CalcFovX(fov_y: number, width: number, height: number) {
  if (fov_y < 1 || fov_y > 179) {
    fov_y = 90;
  }

  const y = height / Math.tan(fov_y / 360 * Math.PI);
  let a = Math.atan(width / y);
  a = a * 360 / Math.PI;
  return a;
}

/** Ironwail gl_screen.c SCR_ToggleZoom_f */
function SCR_ToggleZoom_f() {
  if (cl.zoomdir !== 0) {
    cl.zoomdir = -cl.zoomdir;
  } else {
    cl.zoomdir = cl.zoom > 0.5 ? -1 : 1;
  }
}

/** Ironwail gl_screen.c SCR_ZoomDown_f */
function SCR_ZoomDown_f() {
  cl.zoomdir = 1;
}

/** Ironwail gl_screen.c SCR_ZoomUp_f */
function SCR_ZoomUp_f() {
  cl.zoomdir = -1;
}

/** Ironwail gl_screen.c SCR_UpdateZoom, run by CL_RelinkEntities */
export function SCR_UpdateZoom(): void {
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
  _vid.recalc_refdef = true;
}

/** Ironwail SCR_CalcRefdef's r_refdef.basefov: fov, eased towards zoom_fov */
function SCR_BaseFov(): number {
  const zoom = cl.zoom * cl.zoom * (3 - 2 * cl.zoom); // smoothstep
  return scr_fov.value + (scr_zoomfov.value - scr_fov.value) * zoom;
}

/** Ironwail in_sdl.c IN_FovScale: look speed while zoomed, 1 unzoomed */
function SCR_FovScale(): number {
  if (cl.zoom === 0) return 1;
  return Math.tan(SCR_BaseFov() * Math.PI / 360) /
    Math.tan(scr_fov.value * Math.PI / 360);
}

INPUT_RegisterPort({ scrFovScale: SCR_FovScale });

/**
 * Must be called whenever vid changes
 * Internal use only (exported for tests)
 */
export function SCR_CalcRefdef(): void {
  _vid.recalc_refdef = false;
  _r_refdef.vrectScale = Draw_GetUIScale();

  // force the status bar to redraw
  const client = game_client_state.client;
  if (client !== null) client.hudChanged();

  // bound viewsize
  if (scr_viewsize.value < 30) {
    Cvar_Set("viewsize", "30");
  }
  if (scr_viewsize.value > 120) {
    Cvar_Set("viewsize", "120");
  }

  // bound field of view
  if (scr_fov.value < 10) {
    Cvar_Set("fov", "10");
  }
  if (scr_fov.value > 170) {
    Cvar_Set("fov", "170");
  }
  if (scr_zoomfov.value < 10) {
    Cvar_Set("zoom_fov", "10");
  }
  if (scr_zoomfov.value > 170) {
    Cvar_Set("zoom_fov", "170");
  }

  // intermission is always full screen
  let size;
  if (cl.intermission !== 0) {
    size = 120;
  } else {
    size = scr_viewsize.value;
  }

  // The game's status bar lines (Quake: gl_screen_hud.ts SCR_HudLines)
  sb_lines = client !== null ? client.hudLines(size, _r_refdef.vrectScale) : 0;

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
    sb_lines = 0;
  }

  size /= 100.0;

  const h = _vid.height - sb_lines;

  _r_refdef.vrect.width = Math.floor(_vid.width * size);
  if (_r_refdef.vrect.width < 96) {
    size = 96.0 / _r_refdef.vrect.width;
    _r_refdef.vrect.width = 96; // min for icons
  }

  _r_refdef.vrect.height = Math.floor(_vid.height * size);
  if (_r_refdef.vrect.height > _vid.height - sb_lines) {
    _r_refdef.vrect.height = _vid.height - sb_lines;
  }
  if (_r_refdef.vrect.height > _vid.height) {
    _r_refdef.vrect.height = _vid.height;
  }

  _r_refdef.vrect.x = Math.floor((_vid.width - _r_refdef.vrect.width) / 2);

  if (full) {
    _r_refdef.vrect.y = 0;
  } else {
    _r_refdef.vrect.y = Math.floor((h - _r_refdef.vrect.height) / 2);
  }

  // Hor+ FOV: lock vertical FOV to what the fov cvar (eased towards zoom_fov
  // by +zoom) gives at 4:3, then expand horizontal FOV for the actual aspect
  // ratio.
  _r_refdef.fov_y = CalcFov(SCR_BaseFov(), 4, 3);
  _r_refdef.fov_x = CalcFovX(
    _r_refdef.fov_y,
    _r_refdef.vrect.width,
    _r_refdef.vrect.height,
  );

  scr_vrect.x = _r_refdef.vrect.x;
  scr_vrect.y = _r_refdef.vrect.y;
  scr_vrect.width = _r_refdef.vrect.width;
  scr_vrect.height = _r_refdef.vrect.height;
}

/** Keybinding command */
function SCR_SizeUp_f() {
  Cvar_SetValue("viewsize", scr_viewsize.value + 10);
  _vid.recalc_refdef = true;
}

/** Keybinding command */
function SCR_SizeDown_f() {
  Cvar_SetValue("viewsize", scr_viewsize.value - 10);
  _vid.recalc_refdef = true;
}

export function SCR_Init(): void {
  keySetExternals({
    scr_conscale,
    Draw_GetVirtualHeight,
    Draw_SetCanvasScale,
  });
  Con_SetExternals({ Draw_GetVirtualWidth, Draw_GetVirtualHeight });

  GL_ContextLoss_Init(vid_state.renderer); // web-only: context loss and restore

  Cvar_RegisterVariable(scr_fov);
  Cvar_RegisterVariable(scr_zoomfov);
  Cvar_RegisterVariable(scr_zoomspeed);
  Cvar_RegisterVariable(scr_viewsize);
  Cvar_RegisterVariable(scr_conspeed);
  Cvar_RegisterVariable(scr_showram);
  Cvar_RegisterVariable(scr_showturtle);
  Cvar_RegisterVariable(con_logcenterprint); //johnfitz
  Cvar_RegisterVariable(scr_showpause);
  Cvar_RegisterVariable(scr_centertime);
  Cvar_RegisterVariable(scr_printspeed);
  Cvar_RegisterVariable(gl_triplebuffer);
  Cvar_RegisterVariable(scr_showfps);
  Cvar_RegisterVariable(scr_clock);
  Cvar_RegisterVariable(r_netgraph);
  // The game's HUD cvars (Quake: scr_sbaralpha, scr_sbarscale, hudstyle)
  const client = game_client_state.client;
  if (client !== null) client.initScreen();
  Cvar_RegisterVariable(scr_conscale);
  Cvar_RegisterVariable(scr_crosshairscale);
  Cvar_RegisterVariable(scr_conalpha); // Ironwail registers it in Draw_Init
  Cvar_RegisterVariable(scr_usekfont); // 2021 re-release
  Cvar_RegisterVariable(r_waterwarp);
  Cvar_RegisterVariable(cl_gun_fovscale); // Ironwail: SCR_Init
  Cvar_RegisterVariable(cl_gun_x);
  Cvar_RegisterVariable(cl_gun_y);
  Cvar_RegisterVariable(cl_gun_z);

  // register our commands
  Cmd_AddCommand("screenshot", SCR_ScreenShot_f);
  // SERVER_OK: progs_dump cutscene.qc
  Cmd_AddCommand("sizeup", SCR_SizeUp_f, SERVER_OK);
  Cmd_AddCommand("sizedown", SCR_SizeDown_f, SERVER_OK);
  // Ironwail. Not SERVER_OK: a remote server's stufftext can't zoom the view
  Cmd_AddCommand("togglezoom", SCR_ToggleZoom_f);
  Cmd_AddCommand("+zoom", SCR_ZoomDown_f);
  Cmd_AddCommand("-zoom", SCR_ZoomUp_f);

  scr_net = Draw_PicFromWad("net");
  scr_turtle = Draw_PicFromWad("turtle");

  scr_state.scr_initialized = true;
}

function SCR_DrawRam() {
  if (scr_showram.value === 0) {
    return;
  }

  // r_cache_thrash is not applicable in Three.js port
}

// SCR_DrawTurtle
let turtle_count = 0;

function SCR_DrawTurtle() {
  if (scr_showturtle.value === 0) {
    return;
  }

  if (host_timing.host_frametime < 0.1) {
    turtle_count = 0;
    return;
  }

  turtle_count++;
  if (turtle_count < 3) {
    return;
  }

  Draw_Pic(scr_vrect.x, scr_vrect.y, scr_turtle);
}

function SCR_DrawNet() {
  if (host_timing.realtime - cl.last_received_message < 0.3) {
    return;
  }
  if (cls.demoplayback) {
    return;
  }

  Draw_Pic(scr_vrect.x + 64, scr_vrect.y, scr_net);
}

/** QW/client/gl_rmain.c r_netgraph */
export const r_netgraph = new cvar_t("r_netgraph", "0");

const NET_GRAPHHEIGHT = 32;
// QW/client/gl_ngraph.c R_LineGraph's palette colours
const NET_COLOR_CHOKED = 0x6f; // yellow
const NET_COLOR_OK = 0xfe; // white
const NET_COLOR_DROPPED = 0x4f; // red
const NET_COLOR_INVALID = 0xd0; // blue

// the label is rebuilt only when a figure changes (Golden Rule #4)
let netgraph_loss = -1;
let netgraph_choke = -1;
let netgraph_label = "";
const netgraph_states = new Uint8Array(NET_TIMINGS);
const netgraph_latencies = new Float32Array(NET_TIMINGS);

/**
 * QW/client/gl_ngraph.c R_NetGraph: the last NET_TIMINGS incoming packets,
 * newest on the right, 1 pixel per 50 ms of round trip, full height in red
 * for one that never arrived and in yellow for one the server held back, and
 * the loss percentage above, then the held back one if any (net_diag.ts says
 * how the columns differ from QW's). Deviations: columns are solid, not
 * stippled, drawn as runs of equal ones, on a plain box rather than a menu
 * text box.
 */
function SCR_DrawNetGraph() {
  if (r_netgraph.value === 0 || cls.demoplayback) return;

  const diag = NET_DiagGet(cls.netcon);
  const loss = Math.max(NET_DiagLoss(cls.netcon), 0);
  const choke = Math.max(NET_DiagChoke(cls.netcon), 0);
  if (loss !== netgraph_loss || choke !== netgraph_choke) {
    netgraph_loss = loss;
    netgraph_choke = choke;
    netgraph_label = String(loss).padStart(3, " ") + "% packet loss" +
      (choke > 0 ? "  " + choke + "% choke" : "");
  }

  const x = 8;
  const y = _vid.height - sb_lines - 24 - NET_GRAPHHEIGHT - 1;
  Draw_Fill(x - 4, y - 4, NET_TIMINGS + 8, NET_GRAPHHEIGHT + 16, 0);
  for (let i = 0; i < netgraph_label.length; i++) {
    Draw_Character(x + i * 8, y, netgraph_label.charCodeAt(i));
  }
  if (diag === null) return;
  NET_DiagGraph(diag, netgraph_states, netgraph_latencies);

  const bottom = y + 8 + NET_GRAPHHEIGHT;
  let runStart = 0;
  let runHeight = 0;
  let runColor = 0;
  // one past the end flushes the last run
  for (let column = 0; column <= NET_TIMINGS; column++) {
    let height = 0;
    let color = 0;
    if (column < NET_TIMINGS && netgraph_states[column] !== 0) {
      const state = netgraph_states[column];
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
          (netgraph_latencies[column] * 20) | 0,
          NET_GRAPHHEIGHT,
        );
        color = NET_COLOR_OK;
      }
    }
    if (height === runHeight && color === runColor) continue;
    if (runHeight > 0) {
      Draw_Fill(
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
 */
export function SCR_DrawCrosshair(): void {
  if (Cvar_VariableValue("crosshair") === 0 || cl.intermission !== 0) {
    return;
  }

  const cx = scr_vrect.x + Math.floor(scr_vrect.width / 2);
  const cy = scr_vrect.y + Math.floor(scr_vrect.height / 2);

  if (!(scr_crosshairscale.value > 0)) {
    Draw_Character(cx - 4, cy - 4, 43); // '+'
    return;
  }

  // Ironwail GL_SetCanvas (CANVAS_CROSSHAIR): the same centre, drawn on a
  // canvas of scr_crosshairscale physical pixels per pixel. Deviation: the
  // scale is clamped to width / 320, as the other canvas scales are here,
  // not to Ironwail's 10.
  const ui = Draw_GetUIScale();
  const scale = Draw_GetCanvasScale(scr_crosshairscale.value);
  Draw_SetCanvasScale(scr_crosshairscale.value);
  try {
    Draw_Character(cx * ui / scale - 4, cy * ui / scale - 4, 43);
  } finally {
    Draw_SetCanvasScale(0);
  }
}

function SCR_DrawPause() {
  if (scr_showpause.value === 0) {
    return;
  }

  if (cl.paused === 0) {
    return;
  }

  const pic = Draw_CachePic("gfx/pause.lmp");
  if (pic !== null) {
    Draw_Pic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

export function SCR_DrawLoading(): void {
  if (!scr_state.scr_drawloading) {
    return;
  }

  const pic = Draw_CachePic("gfx/loading.lmp");
  if (pic !== null) {
    Draw_Pic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

/** (exported for tests) */
export function SCR_SetUpToDrawConsole(): void {
  Con_CheckResize();

  if (scr_state.scr_drawloading) {
    return; // never a console with loading plaque
  }

  // decide on the height of the console
  const forcedup = !cl.worldmodel || cls.signon !== SIGNONS;
  con_state.con_forcedup = forcedup;

  if (forcedup) {
    scr_conlines = _vid.height; // full screen
    scr_state.scr_con_current = scr_conlines;
  } else if (keyState.keyDest === key_console) {
    scr_conlines = _vid.height / 2; // half screen
  } else {
    scr_conlines = 0; // none visible
  }

  // johnfitz -- host_frametime is scaled by host_timescale; undo that so the
  // console slides at the same speed at any timescale
  const timescale = host_timescale.value > 0 ? host_timescale.value : 1;

  if (scr_conlines < scr_state.scr_con_current) {
    scr_state.scr_con_current -= scr_conspeed.value *
      host_timing.host_frametime /
      timescale; //johnfitz -- timescale
    if (scr_conlines > scr_state.scr_con_current) {
      scr_state.scr_con_current = scr_conlines;
    }
  } else if (scr_conlines > scr_state.scr_con_current) {
    scr_state.scr_con_current += scr_conspeed.value *
      host_timing.host_frametime /
      timescale; //johnfitz -- timescale
    if (scr_conlines < scr_state.scr_con_current) {
      scr_state.scr_con_current = scr_conlines;
    }
  }

  if (clearconsole++ < _vid.numpages) {
    const client = game_client_state.client;
    if (client !== null) client.hudChanged();
  } else if (clearnotify++ < _vid.numpages) {
    // nothing
  } else {
    // con_notifylines = 0; -- handled via console module
  }
}

function SCR_DrawConsole() {
  if (scr_state.scr_con_current !== 0) {
    Con_DrawConsole(scr_state.scr_con_current, true);
    clearconsole = 0;
  } else {
    if (keyState.keyDest === key_game || keyState.keyDest === key_message) {
      Con_DrawNotify(); // only draw notify in game
    }
  }
}

/**
 * Displays a text string in the center of the screen and waits for a Y or N
 * keypress. C blocks and returns the answer; here the answer goes to callback
 * once Key_Event sees 'y', 'n' or escape.
 */
export function SCR_ModalMessage(
  text: string,
  callback: (yes: boolean) => void,
): void {
  if (cls.state === 0) { // ca_dedicated
    callback(true);
    return;
  }

  if (scr_a11y_hook !== null) scr_a11y_hook(text, true);
  scr_notifystring = text;

  // draw a fresh screen
  scr_drawdialog = true;

  keyBeginModal(function (yes) {
    if (scr_a11y_hook !== null) scr_a11y_hook("", true); // answered
    scr_drawdialog = false;
    callback(yes);
  });
}

function SCR_DrawNotifyString() {
  let start = 0;
  let y = Math.floor(_vid.height * 0.35);

  while (start < scr_notifystring.length) {
    let l;
    for (l = 0; l < 40; l++) {
      if (
        start + l >= scr_notifystring.length ||
        scr_notifystring[start + l] === "\n"
      ) {
        break;
      }
    }

    const x = Math.floor((_vid.width - l * 8) / 2);
    for (let j = 0; j < l; j++) {
      Draw_Character(x + j * 8, y, scr_notifystring.charCodeAt(start + j));
    }

    y += 8;

    while (
      start < scr_notifystring.length && scr_notifystring[start] !== "\n"
    ) {
      start++;
    }

    if (start >= scr_notifystring.length) {
      break;
    }

    start++; // skip the \n
  }

  SCR_DrawYesNo(_vid.width >> 1, SCR_ModalYesNoTop(), keyModalYes());
}

// Top of SCR_DrawNotifyString's YES / NO row: a blank line under the text
function SCR_ModalYesNoTop() {
  const text = scr_notifystring;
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
 * Which choice of SCR_ModalMessage's YES / NO row is at a point in _vid
 * pixels: 1 for YES, 0 for NO, -1 for neither
 */
export function SCR_ModalYesNoAt(x: number, y: number): 1 | 0 | -1 {
  return SCR_YesNoHit(x, y, _vid.width >> 1, SCR_ModalYesNoTop());
}

const YESNO_HIT_WIDTH = 64; // each choice's tap box, either side of x

function SCR_DrawYesNoLabel(
  x: number,
  y: number,
  label: string,
  selected: boolean,
) {
  if (selected) {
    Draw_Character(x - 12, y, 12 + (Math.floor(host_timing.realtime * 4) & 1));
  }

  for (let i = 0; i < label.length; i++) {
    Draw_Character(x + i * 8, y, label.charCodeAt(i) + (selected ? 0 : 128));
  }
}

/**
 * Deliberate deviation (web-only input): draws the YES / NO choice under a
 * yes/no prompt (SCR_ModalMessage, the quit menu), with the blinking menu
 * cursor and white text on the selected one. x is the centre of the row and
 * y its top, in _vid pixels.
 */
export function SCR_DrawYesNo(x: number, y: number, yes: boolean): void {
  SCR_DrawYesNoLabel(x - 44, y, "YES", yes);
  SCR_DrawYesNoLabel(x + 24, y, "NO", !yes);
}

/**
 * Which choice of a YES / NO row drawn by SCR_DrawYesNo( rowx, rowy ) is at
 * the point x, y (same units): 1 for YES, 0 for NO, -1 for neither. Each
 * choice's tap box is a little larger than its text.
 */
export function SCR_YesNoHit(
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

// SCR_FormatFPS, SCR_FormatClock
//
// The strings QS's SCR_DrawFPS ("%4.0f fps") and SCR_DrawClock ("%i:%i%i")
// print
export function SCR_FormatFPS(fps: number): string {
  return String(Math.round(fps)).padStart(4, " ") + " fps";
}

/** "%5.2f ms gpu"; "gpu n/a" when the device can't time, "gpu ..." at first */
export function SCR_FormatGPU(status: number, ms: number): string {
  if (status === 2) {
    return "gpu n/a";
  }
  if (ms < 0) {
    return "gpu ...";
  }
  return ms.toFixed(2).padStart(5, " ") + " ms gpu";
}

export function SCR_FormatClock(time: number): string {
  const minutes = Math.trunc(time / 60);
  const seconds = Math.trunc(time) % 60;
  return minutes + ":" + Math.trunc(seconds / 10) + (seconds % 10);
}

// Draws str right-aligned against the bottom-right corner of the screen,
// line lines up from the bottom (QS draws on CANVAS_BOTTOMRIGHT)
function SCR_DrawBottomRight(str: string, line: number) {
  const x = _vid.width - str.length * 8;
  const y = _vid.height - 8 - line * 8;
  for (let i = 0; i < str.length; i++) {
    Draw_Character(x + i * 8, y, str.charCodeAt(i));
  }
}

// SCR_DrawFPS -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c. Frames are counted with
// r_framecount, so the rate is of 3D frames, as in QS.
let fps_oldtime = 0;
let fps_lastfps = 0;
let fps_oldframecount = 0;
let fps_string = "";
let fps_string_value = -1;

function SCR_DrawFPS() {
  const r_framecount = cl_state.cl_renderer !== null ?
    cl_state.cl_renderer.feedback.r_framecount :
    0;
  const elapsed_time = host_timing.realtime - fps_oldtime;
  const frames = r_framecount - fps_oldframecount;

  if (elapsed_time < 0 || frames < 0) {
    fps_oldtime = host_timing.realtime;
    fps_oldframecount = r_framecount;
    return;
  }

  // update value every 3/4 second
  if (elapsed_time > 0.75) {
    fps_lastfps = frames / elapsed_time;
    fps_oldtime = host_timing.realtime;
    fps_oldframecount = r_framecount;
  }

  if (scr_showfps.value !== 0) {
    // The string only changes every 0.75 s: build it then
    if (fps_string_value !== fps_lastfps) {
      fps_string_value = fps_lastfps;
      fps_string = SCR_FormatFPS(fps_lastfps);
    }

    SCR_DrawBottomRight(fps_string, scr_clock.value !== 0 ? 1 : 0); // make room for clock
  }
}

// SCR_DrawGPU
//
// Not in QS. With r_gputime on, the GPU's time for a frame, averaged over the
// same 3/4 s window as the fps, on the line above scr_showfps and scr_clock.
// It is the time inside the render passes (render/gl_gputime.ts).
let gpu_oldtime = 0;
let gpu_oldsamples = 0;
let gpu_oldtotal = 0;
let gpu_ms = -1; // the window's mean; -1 until the first one has samples
let gpu_string = "";
let gpu_string_value = -2;
let gpu_string_status = -1;

function SCR_DrawGPU() {
  if (cl_state.cl_renderer === null) {
    return;
  }
  const fb = cl_state.cl_renderer.feedback;
  const status = fb.gpu_status;
  if (status === 0) {
    gpu_oldtime = 0; // the next time it is turned on starts a new window
    gpu_ms = -1;
    return;
  }

  const samples = fb.gpu_samples;
  const total = fb.gpu_total_ms;
  const elapsed_time = host_timing.realtime - gpu_oldtime;
  if (gpu_oldtime === 0 || elapsed_time < 0 || samples < gpu_oldsamples) {
    gpu_oldtime = host_timing.realtime;
    gpu_oldsamples = samples;
    gpu_oldtotal = total;
  } else if (elapsed_time > 0.75) {
    // a window with no samples keeps the last mean
    if (samples > gpu_oldsamples) {
      gpu_ms = (total - gpu_oldtotal) / (samples - gpu_oldsamples);
    }
    gpu_oldtime = host_timing.realtime;
    gpu_oldsamples = samples;
    gpu_oldtotal = total;
  }

  if (gpu_string_value !== gpu_ms || gpu_string_status !== status) {
    gpu_string_value = gpu_ms;
    gpu_string_status = status;
    gpu_string = SCR_FormatGPU(status, gpu_ms);
  }
  SCR_DrawBottomRight(
    gpu_string,
    (scr_showfps.value !== 0 ? 1 : 0) + (scr_clock.value !== 0 ? 1 : 0),
  );
}

// SCR_DrawClock -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c
let clock_string = "";
let clock_seconds = -1;

function SCR_DrawClock() {
  if (scr_clock.value !== 1) {
    return;
  }

  const seconds = Math.trunc(cl.time);
  if (seconds !== clock_seconds) {
    clock_seconds = seconds;
    clock_string = SCR_FormatClock(cl.time);
  }

  SCR_DrawBottomRight(clock_string, 0);
}

function SCR_TileClear() {
  if (_r_refdef.vrect.x > 0) {
    // left
    Draw_TileClear(0, 0, _r_refdef.vrect.x, _vid.height - sb_lines);
    // right
    Draw_TileClear(
      _r_refdef.vrect.x + _r_refdef.vrect.width,
      0,
      _vid.width - _r_refdef.vrect.x + _r_refdef.vrect.width,
      _vid.height - sb_lines,
    );
  }

  if (_r_refdef.vrect.y > 0) {
    // top
    Draw_TileClear(
      _r_refdef.vrect.x,
      0,
      _r_refdef.vrect.x + _r_refdef.vrect.width,
      _r_refdef.vrect.y,
    );
    // bottom
    Draw_TileClear(
      _r_refdef.vrect.x,
      _r_refdef.vrect.y + _r_refdef.vrect.height,
      _r_refdef.vrect.width,
      _vid.height - sb_lines -
        (_r_refdef.vrect.height + _r_refdef.vrect.y),
    );
  }
}

// SCR_ScreenShot_f
let _screenshotPending = false;

function SCR_ScreenShot_f() {
  _screenshotPending = true;
  Con_Printf("Capturing screenshot...\n");
}

function SCR_DoScreenShot() {
  if (vid_state.renderer == null) {
    Con_Printf("Screenshot: renderer not initialized\n");
    return;
  }

  const canvas = vid_state.renderer.domElement;

  try {
    // toDataURL is synchronous — reads the buffer before it's cleared
    // unchecked as before: a renderer without a canvas lands in the catch
    const dataURL = canvas!.toDataURL!("image/png");

    const link = document.createElement("a");
    link.download = "quake_screenshot.png";
    link.href = dataURL;
    link.click();

    Con_Printf("Screenshot saved\n");
  } catch (e) {
    Con_Printf("Screenshot failed: " + COM_ErrorMessage(e) + "\n");
  }
}

export function SCR_BeginLoadingPlaque(): void {
  S_StopAllSounds();

  if (cls.state !== 2) { // ca_connected
    return;
  }
  if (cls.signon !== SIGNONS) {
    return;
  }

  // redraw with no console and the loading plaque
  Con_ClearNotify();
  scr_centertime_off = 0;
  scr_state.scr_con_current = 0;

  scr_state.scr_drawloading = true;
  const client = game_client_state.client;
  if (client !== null) client.hudChanged();
  SCR_UpdateScreen();
  scr_state.scr_drawloading = false;

  scr_state.scr_disabled_for_loading = true;
  scr_disabled_time = host_timing.realtime;
}

export function SCR_EndLoadingPlaque(): void {
  scr_state.scr_disabled_for_loading = false;
  Con_ClearNotify();
}

/**
 * This is called every frame, and can also be called explicitly to flush
 * text to the screen.
 *
 * WARNING: be very careful calling this from elsewhere, because the refresh
 * needs almost the entire 256k of stack space!
 */
export function SCR_UpdateScreen(): void {
  // scr_skipdraw is web-only: an agent step that draws nothing
  if (block_drawing || scr_state.scr_skipdraw === true) {
    return;
  }

  _vid.numpages = 2 + gl_triplebuffer.value;

  if (scr_state.scr_disabled_for_loading) {
    if (host_timing.realtime - scr_disabled_time > 60) {
      scr_state.scr_disabled_for_loading = false;
      Con_Printf("load failed.\n");
    } else {
      return;
    }
  }

  if (!scr_state.scr_initialized || !con_state.con_initialized) {
    return; // not initialized yet
  }

  // Web-only: no drawing while the WebGL context is lost (gl_contextloss.ts)
  if (GL_ContextLost()) {
    return;
  }

  // GL_BeginRendering (gl_vidnt.c): clear the colour buffer so no earlier
  // frame shows through
  const device = vid_state.renderer;
  if (device !== null) device.clear(true, false, false);

  // Clear 2D overlay
  Draw_BeginFrame();

  // determine size of refresh window
  if (oldfov !== scr_fov.value) {
    oldfov = scr_fov.value;
    _vid.recalc_refdef = true;
  }

  // zoom_fov changed, or CL_ClearState dropped a zoom
  const basefov = SCR_BaseFov();
  if (oldbasefov !== basefov) {
    oldbasefov = basefov;
    _vid.recalc_refdef = true;
  }

  if (oldscreensize !== scr_viewsize.value) {
    oldscreensize = scr_viewsize.value;
    _vid.recalc_refdef = true;
  }

  // The game's HUD settings that size the view (Quake: scr_sbaralpha,
  // scr_sbarscale, hudstyle)
  const client = game_client_state.client;
  if (client !== null && client.hudLayoutChanged()) {
    _vid.recalc_refdef = true;
  }

  if (_vid.recalc_refdef) {
    SCR_CalcRefdef();
  }

  // do 3D refresh drawing, and then update the screen
  //
  // The console is laid out on its own canvas (scr_conscale). scr_con_current
  // is kept in its units, so rescale it when that scale changes.
  const conscale = Draw_GetCanvasScale(scr_conscale.value);
  if (oldconscale > 0 && conscale !== oldconscale) {
    scr_state.scr_con_current = scr_state.scr_con_current * oldconscale /
      conscale;
  }
  oldconscale = conscale;

  Draw_SetCanvasScale(scr_conscale.value);
  try {
    SCR_SetUpToDrawConsole();
  } finally {
    Draw_SetCanvasScale(0);
  }

  // With no renderer (the headless host, decision 4) the view is not
  // computed at all: V_CalcRefdef writes client state (cl.viewent, the pitch
  // drift) that would change what agents send.
  if (cl_state.cl_renderer !== null) {
    V_RenderView();

    // R_WarpScreen (Fitz/QS r_waterwarp 1), then R_GammaCorrect (QuakeSpasm
    // GLSLGamma_GammaCorrect) on the finished view
    cl_state.cl_renderer.endFrame(cl_frame);
  }

  GL_Set2D();

  // draw any areas not covered by the refresh
  SCR_TileClear();

  if (scr_drawdialog) {
    if (client !== null) client.drawHud();
    Draw_FadeScreen();
    SCR_DrawNotifyString();
  } else if (scr_state.scr_drawloading) {
    SCR_DrawLoading();
    if (client !== null) client.drawHud();
  } else if (cl.intermission === 1 && keyState.keyDest === key_game) {
    if (client !== null) client.drawIntermission();
  } else if (cl.intermission === 2 && keyState.keyDest === key_game) {
    if (client !== null) client.drawFinale();
    SCR_CheckDrawCenterString();
  } else {
    SCR_DrawCrosshair();

    SCR_DrawRam();
    SCR_DrawNet();
    SCR_DrawTurtle();
    SCR_DrawPause();
    SCR_CheckDrawCenterString();
    if (client !== null) client.drawHud();
    SCR_DrawNetGraph();
    SCR_DrawFPS(); //johnfitz
    SCR_DrawGPU();
    SCR_DrawClock(); //johnfitz
    Draw_SetCanvasScale(scr_conscale.value);
    try {
      SCR_DrawConsole();
    } finally {
      Draw_SetCanvasScale(0);
    }
    if (client !== null) client.drawMenu();
  }

  V_UpdatePalette();

  // GL_EndRendering: three.js presents at the end of the frame

  // Capture screenshot after render, while draw buffer is still valid
  if (_screenshotPending) {
    _screenshotPending = false;
    SCR_DoScreenShot();
  }
}
