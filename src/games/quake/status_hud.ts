// Origin: WinQuake/gl_screen.c; Ironwail Quake/gl_screen.c; Ironwail Quake/sbar.c
// The HUD's part of the screen: how many lines the status bar takes from the view, the
// HUD cvars' registration, the status bar's canvas and the tiles beside it
// (Ironwail Quake/sbar.c Sbar_Draw, as in QuakeSpasm). The rest of
// gl_screen.c (the console, centre print, loading plaque and modal prompts)
// is the engine's, in ui/screen/. The engine reaches these through Quake's
// GameClient (client.ts).

import { cl } from "../../client/session.ts";
import { clHasCSQCHud } from "../../client/csqc/program.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import {
  drawGetCanvasScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../../ui/canvas.ts";
import { drawTileClear } from "../../ui/primitives.ts";
import { GAME_DEATHMATCH } from "../../net/protocol/protocol_defs.ts";
import { sbarDraw } from "./status_bar.ts";
import {
  sbarTouchHud,
  scr_hudstyle,
  scr_sbaralpha,
  scrModernHud,
  touch_hud,
} from "./status_bar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import { sbarState } from "./status_bar_state.ts";

// The HUD cvars' values when the refdef was last sized (scrUpdateScreen)
let oldsbaralpha = 1;
let oldsbarscale = 0;
let oldhudstyle = 0;
let oldcsqchud = false;
let oldtouchhud = false;

// scrHudLines' last result: the status bar's rows that the view leaves
// free, in the default canvas's units (C's sb_lines)
let hudLines = 0;

/** scrSbarStrips' result: x and width of each strip beside the status bar */
export const sbarStrips = new Float64Array(4);

/** SCR_Init's HUD cvars, registered where gl_screen.c registered them */
export function scrInitHud(): void {
  cvarRegisterVariable(scr_sbaralpha);
  cvarRegisterVariable(scr_sbarscale);
  cvarRegisterVariable(scr_hudstyle);
  cvarRegisterVariable(touch_hud);
}

/**
 * scrUpdateScreen's checks of the HUD cvars: whether one that sizes the view
 * changed since the last call, or a client program's HUD (CSQC) was loaded or
 * unloaded, so the refdef must be recalculated.
 */
export function scrHudLayoutChanged(): boolean {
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

  // Icaro: the touch HUD came or went
  const touchhud = sbarTouchHud();
  if (oldtouchhud !== touchhud) {
    oldtouchhud = touchhud;
    changed = true;
  }

  return changed;
}

/**
 * scrCalcRefdef's sbLines: the lines the status bar takes from the view at
 * viewsize `size` (120 for intermission), in the UI-scale units of
 * vrectScale. Sets sbarState.sbLines, which chooses what sbarDraw draws.
 */
export function scrHudLines(size: number, vrectScale: number): number {
  let sbLines;
  // Ironwail: with CSQC_DrawHud the view is full height
  if (size >= 120 || clHasCSQCHud()) {
    sbLines = 0; // no status bar at all
  } else if (size >= 110) {
    sbLines = 24; // no inventory
  } else {
    sbLines = 24 + 16 + 8;
  }
  sbarState.sbLines = sbLines;

  // QS SCR_CalcRefdef: a translucent status bar takes no lines from the
  // view, which extends under it. The status bar keeps its own lines
  // (status_bar.ts still needs them to choose what to draw); this copy sizes the
  // view and scrTileClear.
  if (scr_sbaralpha.value < 1) {
    sbLines = 0;
  }
  // Ironwail SCR_CalcRefdef: the modern HUD is drawn over the view, and so is
  // Icaro's touch HUD
  if (scrModernHud() || sbarTouchHud()) {
    sbLines = 0;
  }

  // Ironwail SCR_CalcRefdef: the status bar is sb_lines * scr_sbarscale
  // physical pixels tall; convert that to the UI-scale units used here
  hudLines = Math.floor(
    sbLines * drawGetCanvasScale(scr_sbarscale.value) / vrectScale,
  );
  return hudLines;
}

/**
 * sbarDraw's drawTileClear calls: the parts of the status bar's rows that
 * the 320-wide bar leaves uncovered, one either side of it, or one to its
 * right in deathmatch. Writes them to sbarStrips in the default canvas's
 * units and returns how many there are. There are none when the view takes
 * those rows (scr_sbaralpha below 1, the modern or CSQC HUD, viewsize 120).
 * sbarDraw's other call, the whole row when scr_sbaralpha is below 1, never
 * runs: sbLines is 0 then. Leaves the default canvas current, with no
 * clipping.
 */
export function scrSbarStrips(): number {
  if (hudLines === 0 || cl.intermission !== 0) return 0;

  // the bar's canvas, to place its edges as sbarDrawPic does
  drawSetCanvasScale(scr_sbarscale.value);
  const canvasWidth = drawGetVirtualWidth();
  drawSetCanvasScale(0);
  if (canvasWidth <= 320) return 0;

  const deathmatch = cl.gametype === GAME_DEATHMATCH;
  const left = deathmatch ? 0 : (canvasWidth - 320) >> 1;
  const ratio = drawGetCanvasScale(scr_sbarscale.value) /
    drawGetCanvasScale(0);
  const barEnd = (left + 320) * ratio;

  let n = 0;
  if (!deathmatch) {
    sbarStrips[n++] = 0;
    sbarStrips[n++] = left * ratio;
  }
  sbarStrips[n++] = barEnd;
  sbarStrips[n++] = drawGetVirtualWidth() - barEnd;
  return n >> 1;
}

/**
 * sbarDraw: the tiles beside the status bar on the default canvas, then the
 * bar on its own (Ironwail CANVAS_SBAR, scr_sbarscale)
 */
export function scrDrawSbar(): void {
  const strips = scrSbarStrips();
  if (strips > 0) {
    // the same canvas, so the same tile pattern, as scrTileClear's borders
    const y = drawGetVirtualHeight() - hudLines;
    for (let i = 0; i < strips * 2; i += 2) {
      drawTileClear(sbarStrips[i], y, sbarStrips[i + 1], hudLines);
    }
  }
  drawSetCanvasScale(scr_sbarscale.value);
  try {
    sbarDraw();
  } finally {
    drawSetCanvasScale(0);
  }
}
