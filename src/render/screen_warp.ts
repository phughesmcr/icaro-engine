// Origin: Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen), or while
// cl.forceunderwater is set (Ironwail, "//v_water"). Above 1 the view's FOV
// wobbles instead (frontend/view_setup.ts; QuakeSpasm's only mode).
//
// The warp is Ironwail's R_WarpScaleView, one pass with gamma, contrast and
// the palette: gamma.ts draws it (materials/passes.ts glCreateGammaMaterial "warp").

import { r_waterwarp } from "./shared/cvars.ts";

/**
 * Ironwail R_SetupView: the screen warp is on when r_waterwarp is nonzero and
 * not above 1 (above 1 is the FOV warp, waterWarpFovActive), and the eye is
 * in a liquid or the server forces the underwater state
 */
export function rWaterWarpActive(
  value: number,
  inLiquid: boolean,
  forceunderwater: boolean,
): boolean {
  if (rWaterWarpEnabled(value) === false) {
    return false;
  }

  return inLiquid || forceunderwater;
}

/**
 * r_waterwarp asks for the screen warp (value in (0, 1]). While the eye is in
 * a liquid, the view pass draws the view off-screen (post_process.ts); the
 * liquid is read from view.inLiquid, set before the view is drawn.
 */
function rWaterWarpEnabled(value: number): boolean {
  return value !== 0 && value <= 1;
}

// Whether the waiting view is under a liquid: its record is filled for the
// next view before this one is presented
let _underLiquid = false;

/** A screen view begins (rGammaBeginView): keeps whether it is under a liquid. */
export function rWarpBeginView(underLiquid: boolean): void {
  _underLiquid = underLiquid;
}

/** Whether the view rWarpBeginView was last given is to be warped. */
export function rWarpWanted(): boolean {
  return rWaterWarpActive(r_waterwarp.value, _underLiquid, false);
}
