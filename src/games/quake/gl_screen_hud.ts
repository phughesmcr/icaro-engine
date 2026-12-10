// Origin: WinQuake/gl_screen.c; Ironwail Quake/gl_screen.c; Ironwail Quake/sbar.c
// The HUD's part of the screen: how many lines the status bar takes from the view, the
// HUD cvars' registration, the status bar's canvas and the tiles beside it
// (Ironwail Quake/sbar.c Sbar_Draw, as in QuakeSpasm). The rest of
// gl_screen.c (the console, centre print, loading plaque and modal prompts)
// is the engine's, in gl_screen.ts. The engine reaches these through Quake's
// GameClient (cl_game.ts).

import { cl } from "../../core/client/client.ts";
import { clHasCSQCHud } from "../../core/client/cl_csqc.ts";
import { cvarRegisterVariable } from "../../core/console/cvar.ts";
import {
  Draw_GetCanvasScale,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_SetCanvasScale,
  Draw_TileClear,
} from "../../core/draw/gl_draw.ts";
import { GAME_DEATHMATCH } from "../../core/common/protocol_defs.ts";
import { Sbar_Draw } from "./sbar.ts";
import { scr_hudstyle, SCR_ModernHud, scr_sbaralpha } from "./sbar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import { sbar_state } from "./sbar_state.ts";

// The HUD cvars' values when the refdef was last sized (SCR_UpdateScreen)
let oldsbaralpha = 1;
let oldsbarscale = 0;
let oldhudstyle = 0;
let oldcsqchud = false;

// SCR_HudLines' last result: the status bar's rows that the view leaves
// free, in the default canvas's units (C's sb_lines)
let hud_lines = 0;

/** SCR_SbarStrips' result: x and width of each strip beside the status bar */
export const sbar_strips = new Float64Array(4);

/** SCR_Init's HUD cvars, registered where gl_screen.c registered them */
export function SCR_InitHud(): void {
  cvarRegisterVariable(scr_sbaralpha);
  cvarRegisterVariable(scr_sbarscale);
  cvarRegisterVariable(scr_hudstyle);
}

/**
 * SCR_UpdateScreen's checks of the HUD cvars: whether one that sizes the view
 * changed since the last call, or a client program's HUD (CSQC) was loaded or
 * unloaded, so the refdef must be recalculated.
 */
export function SCR_HudLayoutChanged(): boolean {
  let changed = false;

  // QS: scr_sbaralpha has a callback that recalculates the refdef
  if (oldsbaralpha !== scr_sbaralpha.value) {
    oldsbaralpha = scr_sbaralpha.value;
    changed = true;
  }

  if (oldsbarscale !== scr_sbarscale.value) {
    oldsbarscale = scr_sbarscale.value;
    changed = true;
  }

  // Ironwail: SCR_HUDStyle_f invalidates the refdef
  if (oldhudstyle !== scr_hudstyle.value) {
    oldhudstyle = scr_hudstyle.value;
    changed = true;
  }

  const csqchud = clHasCSQCHud();
  if (oldcsqchud !== csqchud) {
    oldcsqchud = csqchud;
    changed = true;
  }

  return changed;
}

/**
 * SCR_CalcRefdef's sb_lines: the lines the status bar takes from the view at
 * viewsize `size` (120 for intermission), in the UI-scale units of
 * vrectScale. Sets sbar_state.sb_lines, which chooses what Sbar_Draw draws.
 */
export function SCR_HudLines(size: number, vrectScale: number): number {
  let sb_lines;
  // Ironwail: with CSQC_DrawHud the view is full height
  if (size >= 120 || clHasCSQCHud()) {
    sb_lines = 0; // no status bar at all
  } else if (size >= 110) {
    sb_lines = 24; // no inventory
  } else {
    sb_lines = 24 + 16 + 8;
  }
  sbar_state.sb_lines = sb_lines;

  // QS SCR_CalcRefdef: a translucent status bar takes no lines from the
  // view, which extends under it. The status bar keeps its own lines
  // (sbar.ts still needs them to choose what to draw); this copy sizes the
  // view and SCR_TileClear.
  if (scr_sbaralpha.value < 1) {
    sb_lines = 0;
  }
  // Ironwail SCR_CalcRefdef: the modern HUD is drawn over the view
  if (SCR_ModernHud()) {
    sb_lines = 0;
  }

  // Ironwail SCR_CalcRefdef: the status bar is sb_lines * scr_sbarscale
  // physical pixels tall; convert that to the UI-scale units used here
  hud_lines = Math.floor(
    sb_lines * Draw_GetCanvasScale(scr_sbarscale.value) / vrectScale,
  );
  return hud_lines;
}

/**
 * Sbar_Draw's Draw_TileClear calls: the parts of the status bar's rows that
 * the 320-wide bar leaves uncovered, one either side of it, or one to its
 * right in deathmatch. Writes them to sbar_strips in the default canvas's
 * units and returns how many there are. There are none when the view takes
 * those rows (scr_sbaralpha below 1, the modern or CSQC HUD, viewsize 120).
 * Sbar_Draw's other call, the whole row when scr_sbaralpha is below 1, never
 * runs: sb_lines is 0 then. Leaves the default canvas current, with no
 * clipping.
 */
export function SCR_SbarStrips(): number {
  if (hud_lines === 0 || cl.intermission !== 0) return 0;

  // the bar's canvas, to place its edges as Sbar_DrawPic does
  Draw_SetCanvasScale(scr_sbarscale.value);
  const canvasWidth = Draw_GetVirtualWidth();
  Draw_SetCanvasScale(0);
  if (canvasWidth <= 320) return 0;

  const deathmatch = cl.gametype === GAME_DEATHMATCH;
  const left = deathmatch ? 0 : (canvasWidth - 320) >> 1;
  const ratio = Draw_GetCanvasScale(scr_sbarscale.value) /
    Draw_GetCanvasScale(0);
  const barEnd = (left + 320) * ratio;

  let n = 0;
  if (!deathmatch) {
    sbar_strips[n++] = 0;
    sbar_strips[n++] = left * ratio;
  }
  sbar_strips[n++] = barEnd;
  sbar_strips[n++] = Draw_GetVirtualWidth() - barEnd;
  return n >> 1;
}

/**
 * Sbar_Draw: the tiles beside the status bar on the default canvas, then the
 * bar on its own (Ironwail CANVAS_SBAR, scr_sbarscale)
 */
export function SCR_DrawSbar(): void {
  const strips = SCR_SbarStrips();
  if (strips > 0) {
    // the same canvas, so the same tile pattern, as SCR_TileClear's borders
    const y = Draw_GetVirtualHeight() - hud_lines;
    for (let i = 0; i < strips * 2; i += 2) {
      Draw_TileClear(sbar_strips[i], y, sbar_strips[i + 1], hud_lines);
    }
  }
  Draw_SetCanvasScale(scr_sbarscale.value);
  try {
    Sbar_Draw();
  } finally {
    Draw_SetCanvasScale(0);
  }
}
