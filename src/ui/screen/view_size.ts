// Origin: WinQuake/gl_screen.c; Ironwail Quake/gl_screen.c; Ironwail Quake/in_sdl.c
// The view rectangle and refdef: viewsize, sizeup/sizedown, fov and the
// +zoom easing

import {
  drawGetUIScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
} from "../canvas.ts";
import { cvarSet, cvarSetValue } from "../../console/cvar.ts";
import { vid } from "../../platform/vid_state.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { rRefdef as _rRefdef } from "../../render/frontend/refdef.ts";
import { cl } from "../../client/session.ts";
import { gameClientState } from "../../host/game_client.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { scr_fov, scr_zoomfov, scr_zoomspeed } from "./cvars.ts";

/** @see WinQuake/gl_screen.c sb_lines */
export let sbLines = 0;

/** @see WinQuake/gl_screen.c scr_vrect */
export const scrVrect = { x: 0, y: 0, width: 0, height: 0 };

// The virtual screen the console and HUD are laid out on (the UI canvas), with
// vid's page count and refdef flag
export const _vid = {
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

// The least angle across a view played by touch, at fov 90, and the most up
// and down that reaching it may take
const UPRIGHT_FOV_X = 60;
const UPRIGHT_MAX_FOV_Y = 105;

/**
 * Deliberate deviation from the reference's view: Hor+ on an upright phone
 * leaves about 38 degrees across, so while playing by touch a narrow view
 * grows, both ways, until it is UPRIGHT_FOV_X across at fov 90 (other fovs in
 * proportion), or UPRIGHT_MAX_FOV_Y up and down. Returns how much to scale
 * tan(fov_y / 2) by: 1, the reference's view, for a width / height of about
 * 0.77 and up, so every landscape view, and it grows smoothly below that.
 * Taken from the fov cvar, not the zoom's, so +zoom magnifies as it did.
 */
export function scrViewWiden(width: number, height: number): number {
  if (!touchArea.active || height <= 0 || width <= 0) return 1;
  const half = Math.PI / 360;
  const tanY = Math.tan(scr_fov.value * half) * 3 / 4;
  const wanted = Math.tan(UPRIGHT_FOV_X * half) / (3 / 4) * height / width;
  const most = Math.tan(UPRIGHT_MAX_FOV_Y * half) / tanY;
  return Math.max(Math.min(wanted, most), 1);
}

/**
 * Ironwail gl_screen.c SCR_ToggleZoom_f
 * @see Ironwail Quake/gl_screen.c SCR_ToggleZoom_f
 */
export function scrToggleZoomF() {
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
export function scrZoomDownF() {
  cl.zoomdir = 1;
}

/**
 * Ironwail gl_screen.c SCR_ZoomUp_f
 * @see Ironwail Quake/gl_screen.c SCR_ZoomUp_f
 */
export function scrZoomUpF() {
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
export function scrBaseFov(): number {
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
  // ...but for an upright phone's (scrViewWiden)
  const widen = scrViewWiden(_rRefdef.vrect.width, _rRefdef.vrect.height);
  if (widen !== 1) {
    _rRefdef.fovY =
      Math.atan(Math.tan(_rRefdef.fovY * Math.PI / 360) * widen) * 360 /
      Math.PI;
  }
  _rRefdef.viewWiden = widen;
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
export function scrSizeUpF() {
  cvarSetValue("viewsize", scr_viewsize.value + 10);
  _vid.recalcRefdef = true;
}

/**
 * Keybinding command
 * @see WinQuake/gl_screen.c SCR_SizeDown_f
 */
export function scrSizeDownF() {
  cvarSetValue("viewsize", scr_viewsize.value - 10);
  _vid.recalcRefdef = true;
}
