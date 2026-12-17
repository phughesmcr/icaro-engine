// Origin: WinQuake/gl_screen.c; QuakeSpasm Quake/gl_screen.c; Ironwail Quake/gl_screen.c

import {
  drawGetCanvasScale,
  drawGetUIScale,
  drawSetCanvasScale,
} from "../canvas.ts";
import { drawCharacter } from "../text.ts";
import { cvarVariableValue } from "../../console/cvar.ts";
import { cl } from "../../client/session.ts";
import { scr_crosshairscale } from "./cvars.ts";
import { scrVrect } from "./view_size.ts";

/**
 * The crosshair draw from gl_screen.c SCR_UpdateScreen, split out under
 * FitzQuake's name. GLQuake draws '+' at the centre of scr_vrect, during demo
 * playback too. Icaro has no cl_crossx or cl_crossy: GLQuake
 * registers them but reads neither, only the software renderer's view.c
 * V_RenderView (#ifndef GLQUAKE) offsets the crosshair by them.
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
