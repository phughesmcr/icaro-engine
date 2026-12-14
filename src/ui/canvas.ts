// Origin: WinQuake/host.c; Ironwail Quake/gl_draw.c
// The 2D canvas: the UI scale and virtual size, the vid and palette the
// client hands over (drawSetExternals), and the alpha, colour and clip of
// the drawing that follows

import { conPrintf } from "../console/console.ts";
import { vidGetPixelRatio } from "../platform/vid_state.ts";
import { cmdArgc, cmdArgv } from "../console/cmd.ts";
import {
  d2dBeginFrame,
  d2dResetClip,
  d2dRGBA,
  d2dSetAlpha,
  d2dSetClip,
  d2dSetScale,
} from "./draw2d.ts";

// Quake palette (256 colors, initialized externally)
/** @see WinQuake/host.c host_basepal */
export let hostBasepal: Uint8Array | null = null;

// d8to24table for palette conversion
export let d8to24table: Uint32Array | null = null;

// Renderer.textureModeChanged (glUpdateTextureFiltering): re-filters the
// loaded textures after gl_texturemode. Null until the client sets it.
export let _textureModeChanged: (() => void) | null = null;

// The alpha of the 2D drawing that follows (drawSetAlpha)
export let _curAlpha = 1;

// UI SCALING
//
// GLQuake used vid.conwidth/conheight to define a virtual resolution for 2D
// content. We implement this via canvas transforms - all 2D drawing happens
// in a virtual coordinate space that scales to fill the actual screen.
//
// Default virtual height is 240 pixels (close to Quake's original 200).
// This gives menus/HUD a classic look while scaling to any screen size.

// Target virtual height for 2D content (adjustable)
// 240 gives a classic Quake feel, 480 gives smaller/more modern UI
let scrConHeight = 240;

// Calculated scale factor (physical pixels per virtual pixel)
export let _uiScale = 1;

// Cached virtual dimensions
let _virtualWidth = 640;
let _virtualHeight = 480;

// Physical (CSS * vidGetPixelRatio) size, from _calculateUIScale
let _physicalWidth = 640;
let _physicalHeight = 480;

// Ironwail GL_SetCanvas: the scale of the canvas being drawn (scr_sbarscale,
// scr_conscale). 0 means the automatic _uiScale.
let _canvasScale = 0;

/**
 * Calculate the UI scale factor based on physical pixel count and target
 * virtual height. Uses physical pixels (CSS * vidGetPixelRatio, capped on touch devices) so that
 * screens with the same physical resolution get the same UI size regardless
 * of OS DPI settings.
 *
 * Sets _uiScale, _virtualWidth and _virtualHeight. It runs several times a
 * frame (the virtual size getters call it), so it returns nothing rather than
 * allocating a result object.
 */
export function _calculateUIScale() {
  const dpr = vidGetPixelRatio();
  const physicalWidth = Math.floor(_realVid.width * dpr);
  const physicalHeight = Math.floor(_realVid.height * dpr);
  _physicalWidth = physicalWidth;
  _physicalHeight = physicalHeight;

  // Calculate scale from physical pixels
  // Use floor to avoid fractional scaling (sharper pixels)
  _uiScale = Math.max(1, Math.floor(physicalHeight / scrConHeight));

  // Ensure minimum 320px virtual width so Quake's menus fit
  while (_uiScale > 1 && Math.floor(physicalWidth / _uiScale) < 320) {
    _uiScale--;
  }

  // A canvas scale (drawSetCanvasScale) sizes the virtual screen while it is set
  const scale = _canvasScale > 0 ? _canvasScale : _uiScale;
  _virtualWidth = Math.ceil(physicalWidth / scale);
  _virtualHeight = Math.ceil(physicalHeight / scale);
}

/**
 * Set the target virtual height for UI scaling.
 * Lower values = larger UI, higher values = smaller UI.
 * Minimum: 200, Maximum: physical screen height.
 */
export function scrSetConHeight(height: number): void {
  const dpr = vidGetPixelRatio();
  const physicalHeight = Math.floor(_realVid.height * dpr);

  // Clamp to reasonable range
  scrConHeight = Math.max(200, Math.min(height, physicalHeight));
  _calculateUIScale();
  _realVid.recalcRefdef = 1;
}

/** Get the current target virtual height. */
export function scrGetConHeight(): number {
  return scrConHeight;
}

/** Get the current UI scale factor. */
export function drawGetUIScale(): number {
  _calculateUIScale();
  return _uiScale;
}

/**
 * The scale, in physical pixels per virtual pixel, for an Ironwail canvas
 * scale cvar (scr_sbarscale, scr_conscale): CLAMP( 1, value, width / 320 ), as
 * in Ironwail Draw_GetCanvasTransform. Deviation: Ironwail defaults those cvars
 * to 1; here a value of 0 or less (the default) keeps the automatic _uiScale.
 */
export function drawGetCanvasScale(value: number): number {
  const saved = _canvasScale;
  _canvasScale = 0;
  _calculateUIScale();
  _canvasScale = saved;

  if (!(value > 0)) {
    return _uiScale;
  }

  const max = _physicalWidth / 320;
  return value < 1 ? 1 : (value > max ? max : value); // CLAMP( 1, value, max )
}

/**
 * Draws with a canvas scale until reset with 0. drawGetVirtualWidth/Height
 * and the list's scale follow it, so code laid out from the virtual size
 * (status_bar.ts, console.ts) needs no changes.
 */
export function drawSetCanvasScale(value: number): void {
  // a clip rectangle ends with its canvas
  drawResetClipping();

  _canvasScale = value > 0 ? drawGetCanvasScale(value) : 0;
  _calculateUIScale();

  const scale = _canvasScale > 0 ? _canvasScale : _uiScale;
  d2dSetScale(scale);
}

// drawGetVirtualWidth / drawGetVirtualHeight
//
// Get the current virtual dimensions for 2D drawing.
// Used by other modules instead of computing locally.
export function drawGetVirtualWidth(): number {
  _calculateUIScale();
  return _virtualWidth;
}

export function drawGetVirtualHeight(): number {
  _calculateUIScale();
  return _virtualHeight;
}

/**
 * Console command to set the virtual UI height.
 * Usage: scrConHeight [height]
 * Lower values = larger UI (240 = classic Quake size)
 * Higher values = smaller UI (480 = modern size)
 */
export function scrConHeightF() {
  if (cmdArgc() === 1) {
    // No argument - print current value
    _calculateUIScale();
    conPrintf(
      "scr_conheight is %d (virtual: %dx%d, scale: %dx)\n",
      scrConHeight,
      _virtualWidth,
      _virtualHeight,
      _uiScale,
    );
    return;
  }

  const val = parseInt(cmdArgv(1), 10);
  if (isNaN(val) || val < 200) {
    conPrintf("scr_conheight must be at least 200\n");
    return;
  }

  scrSetConHeight(val);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

/** Increase UI size (decrease scrConHeight). */
export function scrUIScaleUpF() {
  // Decrease conheight by ~40 (makes UI bigger)
  scrSetConHeight(scrConHeight - 40);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

/** Decrease UI size (increase scrConHeight). */
export function scrUIScaleDownF() {
  // Increase conheight by ~40 (makes UI smaller)
  scrSetConHeight(scrConHeight + 40);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

// EXTERNAL REFERENCES

/**
 * The parts of vid gl_draw reads: its CSS size and page count, and the flag
 * scrSetConHeight raises. A host's default vid has only the size.
 */
export interface DrawVid {
  width: number;
  height: number;
  numpages?: number;
  recalcRefdef?: number | boolean;
}

/** What drawSetExternals takes; each field it is given replaces the default */
interface DrawExternals {
  vid?: DrawVid;
  /** @see WinQuake/host.c host_basepal */
  hostBasepal?: Uint8Array | null;
  d8to24table?: Uint32Array | null;
  sbarChanged?: (() => void) | null;
  textureModeChanged?: (() => void) | null;
}

let _realVid: DrawVid = { width: 640, height: 480 };
export const _vid = {
  get width() {
    return _virtualWidth;
  },
  get height() {
    return _virtualHeight;
  },
  get numpages() {
    return _realVid.numpages;
  },
};

export let _sbarChanged: (() => void) | null = null;

export function drawSetExternals(externals: DrawExternals): void {
  if (externals.textureModeChanged !== undefined) {
    _textureModeChanged = externals.textureModeChanged;
  }
  // A null palette or sbarChanged keeps the one already set
  const { vid, hostBasepal: pal, d8to24table: table, sbarChanged } = externals;
  if (vid !== undefined) _realVid = vid;
  if (pal !== undefined && pal !== null) hostBasepal = pal;
  if (table !== undefined && table !== null) d8to24table = table;
  if (sbarChanged !== undefined && sbarChanged !== null) {
    _sbarChanged = sbarChanged;
  }
}

/**
 * Starts the frame's 2D command list, in virtual coordinates at the UI scale.
 * The renderer draws it after the 3D view (draw2d_pass.ts).
 */
export function drawBeginFrame(): void {
  // a clip rectangle left set (a CSQC program's drawsetcliparea) would clip the
  // next frame's list
  drawResetClipping();

  _canvasScale = 0;
  _calculateUIScale();
  d2dBeginFrame(_physicalWidth, _physicalHeight);
  d2dSetScale(_uiScale);
  _curAlpha = 1;
}

/** The alpha drawSetAlpha set last */
export function drawGetAlpha(): number {
  return _curAlpha;
}

/**
 * Sets the alpha of the 2D drawing that follows (the console's fading notify
 * lines); the caller puts 1 back.
 * @see Ironwail Quake/gl_draw.c GL_SetCanvasColor
 */
export function drawSetAlpha(alpha: number): void {
  _curAlpha = alpha;
  d2dSetAlpha(alpha);
}

// Draw_SetClipRect -- Ironwail
//
// Restricts 2D drawing to a rectangle in virtual coordinates, as Ironwail's GL
// scissor does: the command list clips its batches to it.
let _clipping = false;

/** @see Ironwail Quake/gl_draw.c Draw_SetClipRect */
export function drawSetClipRect(
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  d2dSetClip(x, y, width, height);
  _clipping = true;
}

// Draw_ResetClipping -- Ironwail
/** @see Ironwail Quake/gl_draw.c Draw_ResetClipping */
export function drawResetClipping(): void {
  if (!_clipping) return;

  d2dResetClip();
  _clipping = false;
}

/** Ironwail GL_SetCanvasColor: CLAMP( 0.f, v * 255.f + 0.5f, 255.f ) */
function _colorByte(v: number): number {
  const b = v * 255 + 0.5;
  if (!(b > 0)) return 0;
  return b < 255 ? Math.trunc(b) : 255;
}

/** The vertex colour of a CSQC colour (0..1 floats, or null for white) and alpha */
export function _exColor(rgb: ArrayLike<number> | null, alpha: number): number {
  return rgb === null ? d2dRGBA(255, 255, 255, _colorByte(alpha)) : d2dRGBA(
    _colorByte(rgb[0]),
    _colorByte(rgb[1]),
    _colorByte(rgb[2]),
    _colorByte(alpha),
  );
}
