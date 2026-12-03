// Ported from: WinQuake/gl_screen.c, Ironwail Quake/gl_screen.c -- the HUD's
// part of the screen: how many lines the status bar takes from the view, the
// HUD cvars' registration, and the status bar's canvas. The rest of
// gl_screen.c (the console, centre print, loading plaque and modal prompts)
// is the engine's, in gl_screen.ts. The engine reaches these through Quake's
// GameClient (cl_game.ts).

import { CL_HasCSQCHud } from "../../core/client/cl_csqc.ts";
import { Cvar_RegisterVariable } from "../../core/cvar.ts";
import {
  Draw_GetCanvasScale,
  Draw_SetCanvasScale,
} from "../../core/gl_draw.ts";
import {
  Sbar_Draw,
  scr_hudstyle,
  SCR_ModernHud,
  scr_sbaralpha,
  scr_sbarscale,
} from "./sbar.ts";
import { sbar_state } from "./sbar_state.ts";

// The HUD cvars' values when the refdef was last sized (SCR_UpdateScreen)
let oldsbaralpha = 1;
let oldsbarscale = 0;
let oldhudstyle = 0;
let oldcsqchud = false;

/** SCR_Init's HUD cvars, registered where gl_screen.c registered them */
export function SCR_InitHud() {
  Cvar_RegisterVariable(scr_sbaralpha);
  Cvar_RegisterVariable(scr_sbarscale);
  Cvar_RegisterVariable(scr_hudstyle);
}

/**
 * SCR_UpdateScreen's checks of the HUD cvars: whether one that sizes the view
 * changed since the last call, or a client program's HUD (CSQC) was loaded or
 * unloaded, so the refdef must be recalculated.
 */
export function SCR_HudLayoutChanged() {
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

  const csqchud = CL_HasCSQCHud();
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
export function SCR_HudLines(size: number, vrectScale: number) {
  let sb_lines;
  // Ironwail: with CSQC_DrawHud the view is full height
  if (size >= 120 || CL_HasCSQCHud()) {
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
  return Math.floor(
    sb_lines * Draw_GetCanvasScale(scr_sbarscale.value) / vrectScale,
  );
}

/** Sbar_Draw on the status bar canvas (Ironwail CANVAS_SBAR, scr_sbarscale) */
export function SCR_DrawSbar() {
  Draw_SetCanvasScale(scr_sbarscale.value);
  try {
    Sbar_Draw();
  } finally {
    Draw_SetCanvasScale(0);
  }
}
