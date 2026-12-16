// Origin: Icaro; Quakespasm-Spiked Quake/sbar.c
// Icaro's HUD is QuakeC: content/base/csqc/hud.qc, which a game replaces with
// its own csprogs.dat. This calls it, and has a line of text for when no client
// program runs (cl_nocsqc 1, or the program stopped with an error).

import {
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clCSQCConsoleCommand,
  clDrawCSQCHud,
  clDrawCSQCIntermission,
  clHasCSQCHud,
} from "../../client/csqc/program.ts";
import { cl } from "../../client/session.ts";
import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../../ui/canvas.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { cmdAddCommand, cmdArgv } from "../../console/cmd.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { STAT_HEALTH } from "../../sim/limits.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { key_menu } from "../../platform/key_codes.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import { qcServices } from "../shared/qc_services.ts";

let showscores = false;

// the fallback's line, made again only when the health changes
let lineHealth = -1;
let line = "";

/** GameClient.initScreen */
export function hudInitScreen(): void {
  cvarRegisterVariable(scr_sbarscale);
}

/** GameClient.initHud */
export function hudInit(): void {
  // Quakespasm-Spiked Sbar_ShowScores: the program is told; the answer is not
  cmdAddCommand("+showscores", () => {
    clCSQCConsoleCommand(cmdArgv(0));
    showscores = true;
  });
  cmdAddCommand("-showscores", () => {
    clCSQCConsoleCommand(cmdArgv(0));
    showscores = false;
  });
}

/** GameClient.hudLines: the HUD is drawn over the view. */
export function hudLines(_size: number, _vrectScale: number): number {
  return 0;
}

// Centred near the bottom, where no touch control is
function hudDrawLine(text: string) {
  const x = (drawGetVirtualWidth() - text.length * 8) >> 1;
  qcServices.drawString(x, drawGetVirtualHeight() - 24, text);
}

function hudDrawContents() {
  // before the intermission test: the program draws at a cutscene too
  if (clCanDrawCSQCHud()) {
    clDrawCSQCHud(showscores, keyState.keyDest === key_menu);
    return;
  }
  if (clHasCSQCHud() || cl.intermission !== 0 || scr_viewsize.value >= 120) {
    return;
  }
  const health = Math.max(cl.stats[STAT_HEALTH], 0);
  if (health !== lineHealth) {
    lineHealth = health;
    line = "HEALTH " + health;
  }
  hudDrawLine(line);
}

/** GameClient.drawHud, on the HUD's own canvas (scr_sbarscale) */
export function hudDraw(): void {
  drawSetCanvasScale(scr_sbarscale.value);
  try {
    hudDrawContents();
  } finally {
    drawSetCanvasScale(0);
  }
}

/**
 * GameClient.drawIntermission and drawFinale: the level is over. The program
 * tells them apart by its `intermission`; the engine prints the finale's text.
 */
export function hudDrawIntermission(): void {
  drawSetCanvasScale(scr_sbarscale.value);
  try {
    if (clCanDrawCSQCScores()) clDrawCSQCIntermission(showscores);
    else if (cl.intermission === 1) hudDrawLine("LEVEL COMPLETE");
  } finally {
    drawSetCanvasScale(0);
  }
}
