// Origin: Icaro; Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_screen.c
// Dynamic resolution (web-only): the cvars and the page's once-a-frame call.
// The controller that decides when to step is src/util/dynres.ts.

import { URL_SAFE } from "../platform/trust.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import {
  vid,
  vidMaxScale,
  vidPhysicalHeight,
  vidSetDynamicScale,
  vidSetScaleDivisor,
  vidState,
} from "../platform/vid_state.ts";
import { type HostHiddenDynres } from "../platform/ports/host_hidden_port.ts";
import {
  DYNRES_STEPS,
  DYNRES_TOUCH_REFRESH,
  dynresNewState,
  dynresResetTiming,
  dynresSample,
} from "../util/dynres.ts";

/** vid_dynres: 0 off (the default), 1 on. Archived. */
export const vid_dynres = {
  name: "vid_dynres",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Ironwail r_scale (gl_rmain.c, registered in gl_rmisc.c R_Init): draws the
 * 3D view at 1/2, 1/3 or 1/4 (up to vid.maxscale) of the screen's resolution
 * for a pixelated look. Archived. Defined here because it sets the same
 * drawing buffer scale as vid_dynres (see vidSetScaleDivisor).
 */
export const r_scale = {
  name: "r_scale",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * Ironwail SCR_UpdateScreen: r_refdef.scale = CLAMP (1, (int)r_scale.value,
 * vid.maxscale).
 */
export function rScaleDivisor(value: number, maxscale: number): number {
  const n = Math.trunc(value);
  if (!(n > 1)) return 1;
  return n < maxscale ? n : maxscale;
}

/** The page's controller state (exported for tests). */
export const dynresState = dynresNewState();
/** hostHiddenPort's members from here, for a page's wiring. */
export const dynresHiddenPorts: HostHiddenDynres = {
  dynresResetTiming,
  dynresState,
  dynresSteps: DYNRES_STEPS,
};
let dynresWidth = 0;
let dynresHeight = 0;

/** Registers vid_dynres and r_scale (rInit). */
export function vidDynResInit(): void {
  cvarRegisterVariable(vid_dynres);
  cvarRegisterVariable(r_scale);
}

/**
 * Once a frame, before the screen is drawn (hostFrame), so a new buffer size
 * never clears a drawn frame. Does nothing without a renderer (the server and
 * the headless host); hold (dynresHeld) puts the full scale back. now is
 * hostTiming.realtime (see the file header).
 */
export function vidDynResFrame(
  maxfps: number,
  hold: boolean,
  now: number,
): void {
  if (vidState.renderer === null) return;

  vidSetScaleDivisor(
    rScaleDivisor(r_scale.value, vidMaxScale(vidPhysicalHeight())),
  );

  // r_bench measures at the step the player was on
  if (vidState.holdAdaptive) {
    dynresState.last = 0;
    return;
  }

  if (vid_dynres.value === 0 || hold === true) {
    if (dynresState.level !== 0) {
      dynresState.level = 0;
      vidSetDynamicScale(1);
    }
    dynresState.last = 0;
    return;
  }

  // a resize (rotation, a new window size) changes the work and maybe the
  // screen: start the timing again, keeping the current step
  if (vid.width !== dynresWidth || vid.height !== dynresHeight) {
    dynresWidth = vid.width;
    dynresHeight = vid.height;
    dynresResetTiming(dynresState);
  }

  const level = dynresSample(
    dynresState,
    now,
    maxfps,
    vidState.touchPrimary === true ? DYNRES_TOUCH_REFRESH : 0,
  );
  if (level !== -1) vidSetDynamicScale(DYNRES_STEPS[level]);
}
