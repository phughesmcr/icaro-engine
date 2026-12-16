// Origin: WinQuake/gl_screen.c; QuakeSpasm Quake/console.c; Ironwail Quake/gl_screen.c
// The centre print: its text, timer, word-wrap and drawing, the
// accessibility hook and centerprint logging

import { conClearNotify, conPrintf } from "../../console/console.ts";
import { GAME_DEATHMATCH } from "../../net/protocol/protocol_defs.ts";
import { comWordWrap } from "../wordwrap.ts";
import { drawCharacter } from "../text.ts";
import { cl } from "../../client/session.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { conState } from "../../console/console_state.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { key_game } from "../../platform/key_codes.ts";
import { vid } from "../../platform/vid_state.ts";
import {
  con_logcenterprint,
  scr_centertime,
  scr_printspeed,
  scr_usekfont,
} from "./cvars.ts";
import { _vid } from "./view_size.ts";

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

/** scrBeginLoadingPlaque (screen.ts) clears the centre print's timer */
export function scrSetCentertimeOff(v: number): void {
  scrCentertimeOff = v;
}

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
export let scrA11yHook: A11yHook | null = null;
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
  // Deviation from the C: below a client program's HUD along the top
  if (conState.conHudTop > 0) {
    const top = Math.ceil(conState.conHudTop * _vid.height / vid.height);
    if (top > y) y = top;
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
export function scrCheckDrawCenterString() {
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
