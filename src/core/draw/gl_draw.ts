/// <reference lib="dom" />
// Origin: WinQuake/gl_draw.c; Ironwail Quake/gl_draw.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/gl_draw.c
// GL 2D drawing functions
// In browser port: uses a canvas 2D overlay context for HUD/menu/console drawing
// The CSQC drawing functions follow Ironwail (3fa96fe) Quake/gl_draw.c and the
// drawing builtins of Quake/pr_cmds.c

import { conPrintf } from "../console/console.ts";
import { TYP_QPIC, W_FindLumpinfo, W_GetLumpName } from "./wad.ts";
import {
  d_8to24table as vid_d_8to24table,
  VID_GetPixelRatio,
  VID_SetOverlayCanvasGetter,
} from "../../platform/vid_state.ts";
import { COM_EnsureFile, COM_FindFile } from "../pak/pak.ts";
import { Canvas2D_DrawRestorable } from "./canvas2d.ts";
import {
  DrawTint_Byte,
  DrawTint_Clear,
  DrawTint_Get,
  DrawTint_Invalidate,
  DrawTint_Pack,
  DrawTint_Style,
} from "./draw_tint.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { GLQUAKE_VERSION, VERSION } from "../common/engine_defs.ts";
import {
  GL_LINEAR,
  GL_LINEAR_MIPMAP_LINEAR,
  GL_LINEAR_MIPMAP_NEAREST,
  GL_NEAREST,
  GL_NEAREST_MIPMAP_LINEAR,
  GL_NEAREST_MIPMAP_NEAREST,
  gl_texfilter,
} from "./gl_texfilter.ts";
import { conState } from "../console/con_state.ts";
import { game_client_state } from "../game/game_client.ts";
import { Image_FindExternal, Image_LoadExternal } from "./image.ts";
import { Image_LoadTGA, type image_t } from "./image.ts";

/**
 * gl_draw.c qpic_t as the port keeps it: the pic's size and the canvas its
 * pixels were drawn to (null when there was no palette to draw them with).
 */
export interface qpic_t {
  width: number;
  height: number;
  canvas: HTMLCanvasElement | null;
  /** No loader sets it; Draw_Pic draws it for a pic that has one */
  imageData?: ImageData;
}

// Cached pics, by name. A Map: CSQC names the pics, and "constructor" must not
// find Object's
const cachepics = new Map<string, qpic_t>();

// 2D overlay canvas
let overlayCanvas: HTMLCanvasElement | null = null;
let overlayCtx: CanvasRenderingContext2D | null = null;

// Charset
let char_canvas: HTMLCanvasElement | null = null;
// gl_draw.c draw_chars: the conchars lump's palette indices, kept for
// Draw_CharToConback. C turns its 0s into 255 in place; this copy is left
// as loaded, and Draw_CharToConback skips both.
let draw_chars: Uint8Array | null = null;
let conback: qpic_t | null = null;
let draw_disc: qpic_t | null = null;
let draw_backtile: qpic_t | null = null;

// Quake palette (256 colors, initialized externally)
/** @see WinQuake/host.c host_basepal */
let hostBasepal: Uint8Array | null = null;

// d_8to24table for palette conversion
let d_8to24table: Uint32Array | null = null;

// Renderer.textureModeChanged (GL_UpdateTextureFiltering): re-filters the
// loaded textures after gl_texturemode. Null until the client sets it.
let _textureModeChanged: (() => void) | null = null;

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
let scr_conheight = 240;

// Calculated scale factor (physical pixels per virtual pixel)
let _uiScale = 1;

// Cached virtual dimensions
let _virtualWidth = 640;
let _virtualHeight = 480;

// Physical (CSS * VID_GetPixelRatio) size, from _calculateUIScale
let _physicalWidth = 640;
let _physicalHeight = 480;

// Ironwail GL_SetCanvas: the scale of the canvas being drawn (scr_sbarscale,
// scr_conscale). 0 means the automatic _uiScale.
let _canvasScale = 0;

/**
 * Calculate the UI scale factor based on physical pixel count and target
 * virtual height. Uses physical pixels (CSS * VID_GetPixelRatio, capped on touch devices) so that
 * screens with the same physical resolution get the same UI size regardless
 * of OS DPI settings. Also ensures the overlay canvas is crisp on HiDPI.
 *
 * Sets _uiScale, _virtualWidth and _virtualHeight. It runs several times a
 * frame (the virtual size getters call it), so it returns nothing rather than
 * allocating a result object.
 */
function _calculateUIScale() {
  const dpr = VID_GetPixelRatio();
  const physicalWidth = Math.floor(_realVid.width * dpr);
  const physicalHeight = Math.floor(_realVid.height * dpr);
  _physicalWidth = physicalWidth;
  _physicalHeight = physicalHeight;

  // Calculate scale from physical pixels
  // Use floor to avoid fractional scaling (sharper pixels)
  _uiScale = Math.max(1, Math.floor(physicalHeight / scr_conheight));

  // Ensure minimum 320px virtual width so Quake's menus fit
  while (_uiScale > 1 && Math.floor(physicalWidth / _uiScale) < 320) {
    _uiScale--;
  }

  // A canvas scale (Draw_SetCanvasScale) sizes the virtual screen while it is set
  const scale = _canvasScale > 0 ? _canvasScale : _uiScale;
  _virtualWidth = Math.ceil(physicalWidth / scale);
  _virtualHeight = Math.ceil(physicalHeight / scale);
}

/**
 * Set the target virtual height for UI scaling.
 * Lower values = larger UI, higher values = smaller UI.
 * Minimum: 200, Maximum: physical screen height.
 */
export function SCR_SetConHeight(height: number): void {
  const dpr = VID_GetPixelRatio();
  const physicalHeight = Math.floor(_realVid.height * dpr);

  // Clamp to reasonable range
  scr_conheight = Math.max(200, Math.min(height, physicalHeight));
  _calculateUIScale();
  _realVid.recalc_refdef = 1;
}

/** Get the current target virtual height. */
export function SCR_GetConHeight(): number {
  return scr_conheight;
}

/** Get the current UI scale factor. */
export function Draw_GetUIScale(): number {
  _calculateUIScale();
  return _uiScale;
}

/**
 * The scale, in physical pixels per virtual pixel, for an Ironwail canvas
 * scale cvar (scr_sbarscale, scr_conscale): CLAMP( 1, value, width / 320 ), as
 * in Ironwail Draw_GetCanvasTransform. Deviation: Ironwail defaults those cvars
 * to 1; here a value of 0 or less (the default) keeps the automatic _uiScale.
 */
export function Draw_GetCanvasScale(value: number): number {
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
 * Draws with a canvas scale until reset with 0. Draw_GetVirtualWidth/Height
 * and the overlay transform follow it, so code laid out from the virtual size
 * (sbar.ts, console.ts) needs no changes.
 */
export function Draw_SetCanvasScale(value: number): void {
  // a clip rectangle ends with its canvas: restoring it later would bring that
  // canvas's transform back too
  Draw_ResetClipping();

  _canvasScale = value > 0 ? Draw_GetCanvasScale(value) : 0;
  _calculateUIScale();

  if (overlayCtx !== null) {
    const scale = _canvasScale > 0 ? _canvasScale : _uiScale;
    overlayCtx.setTransform(scale, 0, 0, scale, 0, 0);
  }
}

// Draw_GetVirtualWidth / Draw_GetVirtualHeight
//
// Get the current virtual dimensions for 2D drawing.
// Used by other modules instead of computing locally.
export function Draw_GetVirtualWidth(): number {
  _calculateUIScale();
  return _virtualWidth;
}

export function Draw_GetVirtualHeight(): number {
  _calculateUIScale();
  return _virtualHeight;
}

/**
 * Console command to set the virtual UI height.
 * Usage: scr_conheight [height]
 * Lower values = larger UI (240 = classic Quake size)
 * Higher values = smaller UI (480 = modern size)
 */
function SCR_ConHeight_f() {
  if (cmdArgc() === 1) {
    // No argument - print current value
    _calculateUIScale();
    conPrintf(
      "scr_conheight is %d (virtual: %dx%d, scale: %dx)\n",
      scr_conheight,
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

  SCR_SetConHeight(val);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

/** Increase UI size (decrease scr_conheight). */
function SCR_UIScaleUp_f() {
  // Decrease conheight by ~40 (makes UI bigger)
  SCR_SetConHeight(scr_conheight - 40);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

/** Decrease UI size (increase scr_conheight). */
function SCR_UIScaleDown_f() {
  // Increase conheight by ~40 (makes UI smaller)
  SCR_SetConHeight(scr_conheight + 40);
  _calculateUIScale();
  conPrintf(
    "UI scale: %dx (virtual: %dx%d)\n",
    _uiScale,
    _virtualWidth,
    _virtualHeight,
  );
}

// gl_draw.c glmode_t modes[]
const modes = [
  { name: "GL_NEAREST", minimize: GL_NEAREST, maximize: GL_NEAREST },
  { name: "GL_LINEAR", minimize: GL_LINEAR, maximize: GL_LINEAR },
  {
    name: "GL_NEAREST_MIPMAP_NEAREST",
    minimize: GL_NEAREST_MIPMAP_NEAREST,
    maximize: GL_NEAREST,
  },
  {
    name: "GL_LINEAR_MIPMAP_NEAREST",
    minimize: GL_LINEAR_MIPMAP_NEAREST,
    maximize: GL_LINEAR,
  },
  {
    name: "GL_NEAREST_MIPMAP_LINEAR",
    minimize: GL_NEAREST_MIPMAP_LINEAR,
    maximize: GL_NEAREST,
  },
  {
    name: "GL_LINEAR_MIPMAP_LINEAR",
    minimize: GL_LINEAR_MIPMAP_LINEAR,
    maximize: GL_LINEAR,
  },
];

export function Draw_TextureMode_f(): void {
  let i;

  if (cmdArgc() === 1) {
    for (i = 0; i < 6; i++) {
      if (gl_texfilter.gl_filter_min === modes[i].minimize) {
        conPrintf("%s\n", modes[i].name);
        return;
      }
    }

    conPrintf("current filter is unknown???\n");
    return;
  }

  const arg = cmdArgv(1).toLowerCase(); // Q_strcasecmp
  for (i = 0; i < 6; i++) {
    if (modes[i].name.toLowerCase() === arg) {
      break;
    }
  }

  if (i === 6) {
    conPrintf("bad filter name\n");
    return;
  }

  gl_texfilter.gl_filter_min = modes[i].minimize;
  gl_texfilter.gl_filter_max = modes[i].maximize;

  // change all the existing mipmap texture objects (Renderer
  // .textureModeChanged, set by the client through Draw_SetExternals)
  if (_textureModeChanged !== null) _textureModeChanged();
}

/**
 * Register the 2D drawing console commands. gl_draw.c Draw_Init adds
 * gl_texturemode; the UI scale commands are the port's own.
 * Called from Draw_Init.
 */
function Draw_InitCommands() {
  cmdAddCommand("gl_texturemode", Draw_TextureMode_f);
  cmdAddCommand("scr_conheight", SCR_ConHeight_f);
  cmdAddCommand("uiscale+", SCR_UIScaleUp_f);
  cmdAddCommand("uiscale-", SCR_UIScaleDown_f);
}

// EXTERNAL REFERENCES

/**
 * The parts of vid gl_draw reads: its CSS size and page count, and the flag
 * SCR_SetConHeight raises. A host's default vid has only the size.
 */
export interface DrawVid {
  width: number;
  height: number;
  numpages?: number;
  recalc_refdef?: number | boolean;
}

/** What Draw_SetExternals takes; each field it is given replaces the default */
export interface DrawExternals {
  vid?: DrawVid;
  /** @see WinQuake/host.c host_basepal */
  hostBasepal?: Uint8Array | null;
  d_8to24table?: Uint32Array | null;
  Sbar_Changed?: (() => void) | null;
  textureModeChanged?: (() => void) | null;
}

let _realVid: DrawVid = { width: 640, height: 480 };
const _vid = {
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

let _Sbar_Changed: (() => void) | null = null;

export function Draw_SetExternals(externals: DrawExternals): void {
  if (externals.textureModeChanged !== undefined) {
    _textureModeChanged = externals.textureModeChanged;
  }
  // A null palette or Sbar_Changed keeps the one already set
  const { vid, hostBasepal: pal, d_8to24table: table, Sbar_Changed } =
    externals;
  if (vid !== undefined) _realVid = vid;
  if (pal !== undefined && pal !== null) hostBasepal = pal;
  if (table !== undefined && table !== null) d_8to24table = table;
  if (Sbar_Changed !== undefined && Sbar_Changed !== null) {
    _Sbar_Changed = Sbar_Changed;
  }
}

/**
 * Loads the "conchars" lump from gfx.wad and creates a canvas with the charset.
 * conchars is 128x128 pixels, 8-bit indexed (16x16 grid of 8x8 characters).
 */
function _loadCharset() {
  const pal = d_8to24table || vid_d_8to24table;
  if (!pal) return;

  const lump = W_GetLumpName("conchars");
  if (!lump) return;

  let data;
  if (lump.data instanceof Uint8Array) {
    data = lump.data.subarray(lump.offset, lump.offset + lump.size);
  } else {
    data = new Uint8Array(lump.data, lump.offset, lump.size);
  }

  const charWidth = 128;
  const charHeight = 128;
  const cs = document.createElement("canvas");
  cs.width = charWidth;
  cs.height = charHeight;
  const ctx = cs.getContext("2d")!; // a new canvas has a 2D context
  const imageData = ctx.createImageData(charWidth, charHeight);
  const pixels = imageData.data;

  for (let i = 0; i < charWidth * charHeight; i++) {
    // C turns index 0 into 255 (Draw_Init) and uploads through GL_Upload8,
    // so the transparent texels carry the palette RGB with alpha 0.
    const palIdx = data[i] === 0 ? 255 : data[i];
    const rgba = pal[palIdx];
    pixels[i * 4] = rgba & 0xff;
    pixels[i * 4 + 1] = (rgba >> 8) & 0xff;
    pixels[i * 4 + 2] = (rgba >> 16) & 0xff;
    pixels[i * 4 + 3] = palIdx === 255 ? 0 : 255;
  }

  _putPixels(cs, imageData);
  char_canvas = cs;
  draw_chars = data;
}

/**
 * gl_draw.c. C's dest is a byte pointer into the conback; here it is the
 * conback's pixels and an offset into them, and chars is draw_chars.
 */
export function Draw_CharToConback(
  num: number,
  dest: Uint8Array,
  destofs: number,
  chars: Uint8Array,
): void {
  const row = num >> 4;
  const col = num & 15;
  let source = (row << 10) + (col << 3);

  let drawline = 8;

  while (drawline--) {
    for (let x = 0; x < 8; x++) {
      // C tests != 255 after Draw_Init's 0 -> 255 pass
      const c = chars[source + x];
      if (c !== 0 && c !== 255) {
        dest[destofs + x] = 0x60 + c; // Uint8Array wraps like C's byte
      }
    }

    source += 128;
    destofs += 320;
  }
}

/**
 * The "hack the version number directly into the pic" block of gl_draw.c
 * Draw_Init: stamps "(gl 1.00) 1.09" into the bottom-right corner of the
 * 320x200 conback's palette indices. C assumes that size; a conback of any
 * other size is left alone.
 */
export function Draw_ConbackVersion(
  pixels: Uint8Array,
  width: number,
  height: number,
  chars: Uint8Array | null,
): void {
  if (width !== 320 || height !== 200 || chars === null) {
    return;
  }

  const ver = "(gl " + GLQUAKE_VERSION.toFixed(2).padStart(4) + ") " +
    VERSION.toFixed(2).padStart(4);
  const dest = 320 * 186 + 320 - 11 - 8 * ver.length;
  for (let x = 0; x < ver.length; x++) {
    Draw_CharToConback(ver.charCodeAt(x), pixels, dest + (x << 3), chars);
  }
}

/**
 * Loads the console background image from gfx/conback.lmp in the PAK file.
 * conback.lmp is a qpic_t: int32 width (320), int32 height (200), then 320*200 palette indices.
 */
function _loadConback() {
  const pal = d_8to24table || vid_d_8to24table;
  if (!pal) return;

  const result = COM_FindFile("gfx/conback.lmp");
  if (result === null) {
    conPrintf("Couldn't load gfx/conback.lmp\n");
    return;
  }

  const view = new DataView(
    result.data.buffer,
    result.data.byteOffset,
    result.size,
  );
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);

  // A copy: the version is stamped into it, and the PAK's buffer must stay
  // as loaded (C stamps a temp-file copy)
  const pixels = new Uint8Array(
    result.data.buffer,
    result.data.byteOffset + 8,
    width * height,
  ).slice();
  Draw_ConbackVersion(pixels, width, height, draw_chars);

  const cs = _qpicToCanvas(width, height, pixels, false);
  if (cs === null) return;

  conback = {
    width: _vid.width,
    height: _vid.height,
    canvas: cs,
  };
}

export function Draw_Init(canvas?: HTMLCanvasElement): void {
  if (canvas !== undefined) {
    overlayCanvas = canvas;
    overlayCtx = canvas.getContext("2d");
  } else {
    // Create an overlay canvas positioned on top of the WebGL canvas
    // Size to physical pixels (CSS * dpr) for crisp HiDPI rendering
    const dpr = VID_GetPixelRatio();
    overlayCanvas = document.createElement("canvas");
    overlayCanvas.width = Math.floor((_realVid.width || 640) * dpr);
    overlayCanvas.height = Math.floor((_realVid.height || 480) * dpr);
    overlayCanvas.style.cssText =
      "position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;";
    overlayCtx = overlayCanvas.getContext("2d");
    document.body.appendChild(overlayCanvas);

    // Resize overlay when window resizes (use physical pixels)
    window.addEventListener("resize", function () {
      const dpr = VID_GetPixelRatio();
      // set above, and Draw_Init runs once
      overlayCanvas!.width = Math.floor(_realVid.width * dpr);
      overlayCanvas!.height = Math.floor(_realVid.height * dpr);
      // Scale is applied per-frame in Draw_BeginFrame
    });
  }

  // Initial scale calculation
  _calculateUIScale();

  // Register console commands
  Draw_InitCommands();

  // Load charset from WAD for character drawing
  _loadCharset();

  // Load conback from PAK (gfx/conback.lmp)
  _loadConback();

  // Load disc and backtile from WAD
  draw_disc = Draw_PicFromWad("disc");
  draw_backtile = Draw_PicFromWad("backtile");

  conPrintf(
    "GL_Draw initialized (canvas 2D overlay, scale=" + _uiScale + "x)\n",
  );
}

/** Returns the overlay canvas for compositing */
export function Draw_GetOverlayCanvas(): HTMLCanvasElement | null {
  return overlayCanvas;
}

VID_SetOverlayCanvasGetter(Draw_GetOverlayCanvas);

/**
 * Clear the overlay for a new frame of 2D drawing.
 * Applies UI scaling transform so all drawing happens in virtual coordinates.
 */
export function Draw_BeginFrame(): void {
  // a clip rectangle left set (a CSQC program's drawsetcliparea) would clip the
  // clear below
  Draw_ResetClipping();

  if (overlayCtx !== null) {
    // Reset transform and clear
    overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    // set with overlayCtx by Draw_Init
    overlayCtx.clearRect(0, 0, overlayCanvas!.width, overlayCanvas!.height);

    // Apply UI scale transform
    // This maps virtual coordinates to canvas pixels
    _canvasScale = 0;
    _calculateUIScale();
    overlayCtx.setTransform(_uiScale, 0, 0, _uiScale, 0, 0);

    // Disable image smoothing for crisp pixels
    overlayCtx.imageSmoothingEnabled = false;
  }
}

/**
 * Draws one 8*8 graphics character with 0 being transparent.
 * It can be clipped to the top of the screen to allow the console to be
 * smoothly scrolled off.
 */
export function Draw_Character(x: number, y: number, num: number): void {
  if (overlayCtx === null) return;

  num &= 255;

  if (num === 32) return; // space

  if (y <= -8) {
    return; // totally off screen
  }

  // Draw character using the charset texture
  // The charset is a 16x16 grid of 8x8 characters (256 total)
  // Characters 0-127 are normal, 128-255 are the alternate (brown/gold) set
  if (char_canvas !== null) {
    // Character sheet is 16x16 grid of 8x8 chars
    const row = num >> 4; // num is 0..255
    const col = num & 15;

    overlayCtx.drawImage(
      char_canvas,
      col * 8,
      row * 8,
      8,
      8,
      x,
      y,
      8,
      8,
    );
  } else {
    // Fallback: render as text
    const charCode = num & 127;
    const isAlt = num > 127;
    overlayCtx.fillStyle = isAlt ? "#ff8800" : "#ffffff";
    overlayCtx.font = "8px monospace";
    overlayCtx.textBaseline = "top";

    if (charCode >= 32 && charCode < 127) {
      overlayCtx.fillText(String.fromCharCode(charCode), x, y);
    }
  }
}

export function Draw_String(x: number, y: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    Draw_Character(x, y, str.charCodeAt(i));
    x += 8;
  }
}

/** Draw string with alternate (gold) coloring */
export function Draw_Alt_String(x: number, y: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    Draw_Character(x, y, str.charCodeAt(i) | 128);
    x += 8;
  }
}

export function Draw_Pic(x: number, y: number, pic: qpic_t | null): void {
  if (overlayCtx === null || pic === null) return;

  if (pic.canvas !== null) {
    overlayCtx.drawImage(pic.canvas, x, y);
  } else if (pic.imageData !== undefined) {
    overlayCtx.putImageData(pic.imageData, x, y);
  }
}

/**
 * Same as Draw_Pic but with transparency (index 255 = transparent)
 * In GL mode this is the same as Draw_Pic since alpha is handled by texture
 */
export function Draw_TransPic(x: number, y: number, pic: qpic_t | null): void {
  if (x < 0 || y < 0) return;

  Draw_Pic(x, y, pic);
}

/**
 * Draws a vertical sub-region of a pic. Used for the extended main menu image
 * where we sometimes need to skip the "Continue" row at the top.
 */
export function Draw_SubPic(
  x: number,
  y: number,
  pic: qpic_t | null,
  srcY: number,
  srcH: number,
): void {
  if (x < 0 || y < 0 || pic == null) return;

  if (pic.canvas !== null) {
    // read unchecked: menus draw only after Draw_Init
    overlayCtx!.drawImage(
      pic.canvas,
      0,
      srcY,
      pic.width,
      srcH,
      x,
      y,
      pic.width,
      srcH,
    );
  }
}

// Draw_TransPicTranslate
//
// Only used for the player color selection menu.
// Remaps the pic's palette indices through the translation table,
// then draws the result. Ported from WinQuake/gl_draw.c:658-699

// Raw pixels (8-bit palette indices) of the game's translatedPic, C's
// menuplyr_pixels
let menuplyr_pixels: Uint8Array | null = null;
let menuplyr_width = 0;
let menuplyr_height = 0;

// Cached canvas/context/imagedata for Draw_TransPicTranslate (Golden Rule #4)
let _transCanvas: HTMLCanvasElement | null = null;
let _transCtx: CanvasRenderingContext2D | null = null;
let _transImageData: ImageData | null = null;

export function Draw_TransPicTranslate(
  x: number,
  y: number,
  pic: qpic_t | null,
  translation: Uint8Array,
): void {
  if (menuplyr_pixels == null || pic == null) return;
  if (overlayCtx == null) return;

  const pal = d_8to24table || vid_d_8to24table;
  if (pal == null) return;

  // Create or reuse cached canvas
  if (_transCanvas == null) {
    _transCanvas = document.createElement("canvas");
    _transCanvas.width = 64;
    _transCanvas.height = 64;
    _transCtx = _transCanvas.getContext("2d")!; // a new canvas has a 2D context
    _transImageData = _transCtx.createImageData(64, 64);
  }

  // The original C code resamples the menuplyr pic to 64x64.
  // menuplyr.lmp is typically larger, so we scale down.
  const srcW = menuplyr_width;
  const srcH = menuplyr_height;
  // _transCtx and _transImageData are made with _transCanvas above
  const dest = _transImageData!.data;

  for (let v = 0; v < 64; v++) {
    const srcRow = ((v * srcH) >> 6) * srcW;

    for (let u = 0; u < 64; u++) {
      const srcCol = (u * srcW) >> 6;
      const p = menuplyr_pixels[srcRow + srcCol];

      // C tests the source pixel before translating (gl_draw.c
      // Draw_TransPicTranslate): dest[u] = p for 255, i.e. the bytes
      // ( 255, 0, 0, 0 ), alpha 0; otherwise d_8to24table[ translation[ p ] ]
      if (p === 255) {
        dest[(v * 64 + u) * 4] = 255;
        dest[(v * 64 + u) * 4 + 1] = 0;
        dest[(v * 64 + u) * 4 + 2] = 0;
        dest[(v * 64 + u) * 4 + 3] = 0;
      } else {
        const rgba = pal[translation[p]];
        dest[(v * 64 + u) * 4] = rgba & 0xff;
        dest[(v * 64 + u) * 4 + 1] = (rgba >> 8) & 0xff;
        dest[(v * 64 + u) * 4 + 2] = (rgba >> 16) & 0xff;
        dest[(v * 64 + u) * 4 + 3] = 255;
      }
    }
  }

  _transCtx!.putImageData(_transImageData!, 0, 0);

  // Draw at (x, y) stretched to pic dimensions, matching original GL quad
  overlayCtx.drawImage(_transCanvas, x, y, pic.width, pic.height);
}

/**
 * FitzQuake/Ironwail (johnfitz): the console background's alpha, 1 while the
 * console is forced up. Deviation: Ironwail defaults it to 0.5; the default
 * here, -1 (any value below 0), keeps id's fade by console height, which no
 * single alpha reproduces. Registered in gl_screen.ts SCR_Init.
 */
export const scr_conalpha = {
  name: "scr_conalpha",
  string: "-1",
  value: -1,
  archive: true,
};

/**
 * gl_draw.c: opaque below three quarters of the screen, otherwise blended
 * with alpha 1.2 * lines / y (GL clamps it to 1). scr_conalpha 0 or more
 * uses Ironwail's alpha instead.
 */
export function Draw_ConsoleBackground(lines: number): void {
  if (overlayCtx === null) return;

  let alpha;
  if (scr_conalpha.value < 0) {
    // id's gl_draw.c: opaque below three quarters of the screen, else a fade
    const y = (_vid.height * 3) >> 2;
    alpha = lines > y ? 1 : Math.min(1, (1.2 * lines) / y);
  } else {
    // Ironwail Draw_ConsoleBackground
    alpha = conState.conForcedUp ? 1 : Math.min(1, scr_conalpha.value);
    if (!(alpha > 0)) return;
  }

  const oldAlpha = overlayCtx.globalAlpha;
  overlayCtx.globalAlpha = alpha;

  if (conback !== null && conback.canvas !== null) {
    overlayCtx.drawImage(
      conback.canvas,
      0,
      lines - _vid.height,
      _vid.width,
      _vid.height,
    );
  } else {
    // Fallback: solid black background
    overlayCtx.fillStyle = "rgb(0, 0, 0)";
    overlayCtx.fillRect(0, 0, _vid.width, lines);
  }

  overlayCtx.globalAlpha = oldAlpha;
}

let _tile_pattern: CanvasPattern | null = null; // of draw_backtile (Draw_TileClear)
let _tile_pattern_ctx: CanvasRenderingContext2D | null = null;
let _tile_pattern_canvas: HTMLCanvasElement | null = null;

/**
 * Puts imageData on a canvas that is drawn once, and again after a lost
 * context. imageData is kept for that: the lumps it was made from may not be
 * there later, and VID_ShiftPalette rewrites the palette in place.
 */
function _putPixels(canvas: HTMLCanvasElement, imageData: ImageData) {
  Canvas2D_DrawRestorable<CanvasRenderingContext2D>(canvas, function (ctx) {
    ctx.putImageData(imageData, 0, 0);
    // a pattern copies its source, so one made while a canvas was blank
    // would stay blank; so would a tinted copy
    _tile_pattern = null;
    DrawTint_Invalidate();
  });
}

/**
 * This repeats a 64*64 tile graphic to fill the screen around a sized down
 * refresh window.
 */
export function Draw_TileClear(
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (overlayCtx === null) return;

  if (draw_backtile !== null && draw_backtile.canvas !== null) {
    // the pattern only changes with the context or the tile canvas
    if (
      _tile_pattern === null || _tile_pattern_ctx !== overlayCtx ||
      _tile_pattern_canvas !== draw_backtile.canvas
    ) {
      _tile_pattern = overlayCtx.createPattern(draw_backtile.canvas, "repeat");
      _tile_pattern_ctx = overlayCtx;
      _tile_pattern_canvas = draw_backtile.canvas;
    }

    // null only for a 0x0 tile; the canvas ignores a null fill style
    overlayCtx.fillStyle = _tile_pattern!;
    overlayCtx.fillRect(x, y, w, h);
  } else {
    overlayCtx.fillStyle = "#202020";
    overlayCtx.fillRect(x, y, w, h);
  }
}

const _fill_keys = new Int32Array(256); // 0 = not built yet
const _fill_styles = new Array(256).fill("");

/** Fills a box of pixels with a single color */
export function Draw_Fill(
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  if (overlayCtx === null) return;

  if (hostBasepal !== null && c >= 0 && c < 256) {
    const r = hostBasepal[c * 3];
    const g = hostBasepal[c * 3 + 1];
    const b = hostBasepal[c * 3 + 2];
    // colour strings cached per palette index. The palette is rewritten in
    // place (VID_ShiftPalette), so the rgb values are the cache key.
    const key = (r << 16 | g << 8 | b) + 1;
    if (_fill_keys[c] !== key) {
      _fill_keys[c] = key;
      _fill_styles[c] = "rgb(" + r + "," + g + "," + b + ")";
    }

    overlayCtx.fillStyle = _fill_styles[c];
  } else {
    overlayCtx.fillStyle = "#ffffff";
  }

  overlayCtx.fillRect(x, y, w, h);
}

export function Draw_FadeScreen(): void {
  if (overlayCtx === null) return;

  overlayCtx.fillStyle = "rgba(0, 0, 0, 0.8)";
  overlayCtx.fillRect(0, 0, _vid.width, _vid.height);

  if (_Sbar_Changed !== null) _Sbar_Changed();
}

/**
 * Draws the little blue disc in the corner of the screen.
 * Call before beginning any disc IO.
 */
export function Draw_BeginDisc(): void {
  if (draw_disc === null) return;
  Draw_Pic(_vid.width - 24, 0, draw_disc);
}

/**
 * Erases the disc icon.
 * Call after completing any disc IO
 */
export function Draw_EndDisc(): void {
  // Nothing to do in GL mode
}

/**
 * Sets the alpha of the 2D drawing that follows (the console's fading notify
 * lines); the caller puts 1 back.
 * @see Ironwail Quake/gl_draw.c GL_SetCanvasColor
 */
export function Draw_SetAlpha(alpha: number): void {
  if (overlayCtx !== null) overlayCtx.globalAlpha = alpha;
}

// Draw_SetClipRect -- Ironwail
//
// Restricts 2D drawing to a rectangle in virtual coordinates. Ironwail sets a GL
// scissor; the overlay canvas clips its 2D context instead.
let _clipping = false;

export function Draw_SetClipRect(
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  if (overlayCtx === null) return;

  if (_clipping) overlayCtx.restore(); // a scissor replaces the last one; keep save/restore balanced
  overlayCtx.save();
  overlayCtx.beginPath();
  overlayCtx.rect(x, y, width, height);
  overlayCtx.clip();
  _clipping = true;
}

// Draw_ResetClipping -- Ironwail
export function Draw_ResetClipping(): void {
  if (overlayCtx === null || !_clipping) return;

  overlayCtx.restore();
  _clipping = false;
}

// CSQC drawing -- Ironwail
//
// What the client's drawing builtins call. Positions and sizes are in the
// current canvas's virtual pixels (Draw_SetCanvasScale). Colours are three
// floats of 0..1 and alpha one, rounded to bytes as GL_SetCanvasColor does.
// Ironwail ignores the builtins' drawflag, and so do these. The classic HUD and
// menus keep their own functions above.

/**
 * Draws a source rectangle of a canvas into (x, y, w, h), multiplied by rgb
 * (null is white) and alpha.
 */
function _drawTinted(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha: number,
) {
  const oldAlpha = ctx.globalAlpha;
  ctx.globalAlpha = DrawTint_Byte(alpha) / 255;
  ctx.drawImage(source, sx, sy, sw, sh, x, y, w, h);
  ctx.globalAlpha = oldAlpha;
}

/**
 * Ironwail gl_draw.c Draw_SubPic (the port's Draw_SubPic is the main menu's):
 * the part of the pic at (s1, t1) of size (sw, th), all in fractions of the
 * pic, scaled to (x, y, w, h). drawpic is the whole pic: 0, 0, 1, 1.
 *
 * Deviations: GL clamps to the edge texels outside 0..1, where a canvas draws
 * nothing; and a negative size does not mirror the picture.
 */
export function Draw_SubPicScaled(
  x: number,
  y: number,
  w: number,
  h: number,
  pic: qpic_t | null,
  s1: number,
  t1: number,
  sw: number,
  th: number,
  rgb: ArrayLike<number> | null,
  alpha: number,
): void {
  if (overlayCtx === null || pic === null || pic.canvas === null) return;
  if (!(alpha > 0)) return;

  const source = rgb === null ?
    pic.canvas :
    DrawTint_Get(pic.canvas, DrawTint_Pack(rgb));

  _drawTinted(
    overlayCtx,
    source,
    s1 * pic.canvas.width,
    t1 * pic.canvas.height,
    sw * pic.canvas.width,
    th * pic.canvas.height,
    x,
    y,
    w,
    h,
    alpha,
  );
}

/**
 * Ironwail gl_draw.c Draw_CharacterEx's quad, from the charset or a tinted copy
 * of it. A space, plain (32) or alternate (160), draws nothing.
 */
function _drawGlyph(
  ctx: CanvasRenderingContext2D,
  chars: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  num: number,
  alpha: number,
) {
  num &= 255;
  if ((num & 0x7f) === 32) return;

  // the 16x16 grid of 8x8 characters
  const sx = (num & 15) * 8;
  const sy = (num >> 4) * 8;
  _drawTinted(ctx, chars, sx, sy, 8, 8, x, y, w, h, alpha);
}

/** drawcharacter: a character at any size in a colour */
export function Draw_CharacterEx(
  x: number,
  y: number,
  w: number,
  h: number,
  num: number,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (overlayCtx === null || char_canvas === null) return;
  if (!(alpha > 0) || y <= -h) return; // y: totally off screen

  const chars = DrawTint_Get(char_canvas, DrawTint_Pack(rgb));
  _drawGlyph(overlayCtx, chars, x, y, w, h, num, alpha);
}

/** str from its index start, each character ORed with mask, w apart */
function _drawStringFrom(
  x: number,
  y: number,
  w: number,
  h: number,
  str: string,
  start: number,
  mask: number,
  rgb: ArrayLike<number>,
  alpha: number,
) {
  if (overlayCtx === null || char_canvas === null) return;
  if (!(alpha > 0) || y <= -h) return;

  const chars = DrawTint_Get(char_canvas, DrawTint_Pack(rgb));
  for (let i = start; i < str.length; i++) {
    _drawGlyph(overlayCtx, chars, x, y, w, h, str.charCodeAt(i) | mask, alpha);
    x += w;
  }
}

/** drawrawstring (pr_cmds.c PF_cl_drawrawstring): every byte as it is */
export function Draw_RawStringEx(
  x: number,
  y: number,
  w: number,
  h: number,
  str: string,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  _drawStringFrom(x, y, w, h, str, 0, 0, rgb, alpha);
}

/** The length of the \1 or \2 prefix that asks for the alternate characters */
function _markupPrefix(str: string): number {
  const c = str.charCodeAt(0); // NaN when empty
  return c === 1 || c === 2 ? 1 : 0;
}

/**
 * drawstring (pr_cmds.c PF_cl_drawstring, PR_Markup_Parse): a leading \1 or \2
 * draws the rest in the alternate (gold) characters. Ironwail compiles the ^
 * codes of FTE's markup out, so they are drawn as written.
 */
export function Draw_MarkupStringEx(
  x: number,
  y: number,
  w: number,
  h: number,
  str: string,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  const start = _markupPrefix(str);
  _drawStringFrom(x, y, w, h, str, start, start * 128, rgb, alpha);
}

/**
 * stringwidth (pr_cmds.c PF_cl_stringwidth): charWidth for each character;
 * usecolours leaves out drawstring's prefix.
 */
export function Draw_GetStringWidth(
  str: string,
  usecolours: boolean,
  charWidth: number,
): number {
  return charWidth * (str.length - (usecolours ? _markupPrefix(str) : 0));
}

/** drawfill (gl_draw.c Draw_FillEx): a box in a colour */
export function Draw_FillEx(
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (overlayCtx === null || !(alpha > 0)) return;

  const oldAlpha = overlayCtx.globalAlpha;
  overlayCtx.globalAlpha = DrawTint_Byte(alpha) / 255;
  overlayCtx.fillStyle = DrawTint_Style(DrawTint_Pack(rgb));
  overlayCtx.fillRect(x, y, w, h);
  overlayCtx.globalAlpha = oldAlpha;
}

// pr_cmds.c PICFLAG_*
export const PICFLAG_AUTO = 0;
export const PICFLAG_WAD = 1; // name matches that of a wad lump
export const PICFLAG_WRAP = 4; // accepted; the port does not wrap
export const PICFLAG_MIPMAP = 8; // accepted; the port has no mipmaps
export const PICFLAG_BLOCK = 512; // loading is synchronous: for the caller
export const PICFLAG_NOLOAD = 0x80000000;

const MAX_QPATH = 64; // quakedef.h
/** The most names remembered; past it, a new name draws nothing */
const MAX_QC_PICS = 1024;

interface qcpic_t {
  pic: qpic_t | null;
  /** the lookup that missed was PICFLAG_WAD's */
  wad: boolean;
  /** its file is being fetched from a lazily opened pak */
  pending: boolean;
}

// pr_cmds.c qcpics
const _qcpics = new Map<string, qcpic_t>();

/** Whether the bytes hold a whole qpic: int32 width, height, then pixels */
function _isQPic(data: Uint8Array, offset: number, size: number): boolean {
  if (size < 8 || offset + size > data.byteLength) return false;

  const view = new DataView(data.buffer, data.byteOffset + offset, 8);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  return width > 0 && height > 0 && 8 + width * height <= size;
}

// External images (Quakespasm-Spiked gl_draw.c Draw_TryCachePic: a name that
// doesn't end in .lmp is an image file, found by its name without extension).
// Ironwail's reads qpics only.

/** The largest side of an external pic */
const MAX_EXTERNAL_PIC = 4096;

/** The size in a .png's IHDR or a .tga's header, or null */
function _externalPicSize(
  data: Uint8Array,
  png: boolean,
): { width: number; height: number } | null {
  if (data.length < (png ? 24 : 18)) return null;
  // png: "\x89PNG", then IHDR's big-endian width and height at 16 and 20
  if (png && (data[0] !== 0x89 || data[1] !== 0x50)) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const width = png ? view.getUint32(16) : view.getUint16(12, true);
  const height = png ? view.getUint32(20) : view.getUint16(14, true);
  if (
    width === 0 || height === 0 || width > MAX_EXTERNAL_PIC ||
    height > MAX_EXTERNAL_PIC
  ) {
    return null;
  }
  return { width, height };
}

/** Draws a decoded image on a pic's canvas */
function _putImage(canvas: HTMLCanvasElement, image: image_t) {
  const ctx = canvas.getContext("2d")!; // a new canvas has a 2D context
  const imageData = ctx.createImageData(image.width, image.height);
  imageData.data.set(image.data);
  _putPixels(canvas, imageData);
}

/**
 * The pic of filename, a .tga or .png that Image_FindExternal returned. A
 * .tga is read at once. A browser decodes a .png only later: its pic has the
 * header's size and stays blank until then. Returns null for a file that can't
 * be read, and undefined while it is fetched from a lazily opened pak: such an
 * entry's size isn't known, so until it is here there is no pic (where C
 * blocks: precache_pic and drawgetimagesize see none).
 */
function _loadExternalPic(
  name: string,
  filename: string,
  entry: qcpic_t,
): qpic_t | null | undefined {
  const png = filename.endsWith(".png");
  if (png === false && filename.endsWith(".tga") === false) return null;

  const file = COM_FindFile(filename);
  if (file === null) {
    entry.pending = true;
    COM_EnsureFile(filename).then((found) => {
      // not if the pics were cleared meanwhile
      if (_qcpics.get(name) !== entry) return;
      entry.pending = false;
      if (found) {
        _qcpics.delete(name); // the next lookup loads it
      } else {
        conPrintf("Draw_CachePicQC: no pic %s\n", name);
      }
    });
    return undefined;
  }

  const data = file.data.subarray(0, file.size);
  const size = _externalPicSize(data, png);
  if (size === null) return null;

  const image = png ? null : Image_LoadTGA(data, filename);
  if (png === false && image === null) return null;

  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  if (image !== null) {
    _putImage(canvas, image);
  } else {
    Image_LoadExternal(filename).then((decoded) => {
      if (decoded !== null && _qcpics.get(name) === entry) {
        _putImage(canvas, decoded);
      }
    });
  }

  return { width: size.width, height: size.height, canvas };
}

/**
 * pr_cmds.c DrawQC_CachePic's loading: a gfx.wad lump, an external image, or a
 * .lmp. Undefined while an external image is being fetched.
 */
function _loadQCPic(
  name: string,
  wad: boolean,
  entry: qcpic_t,
): qpic_t | null | undefined {
  const gfx = name.startsWith("gfx/");
  const dot = name.indexOf(".", name.lastIndexOf("/") + 1);
  const ext = dot < 0 ? "" : name.slice(name.lastIndexOf(".")).toLowerCase();

  // "gfx/name" with no extension is a wad lump (DarkPlaces' quirk)
  if (wad || (gfx && !name.includes(".", 4))) {
    const lumpname = gfx ? name.slice(4) : name;
    const info = W_FindLumpinfo(lumpname);
    if (info !== null && info.type === TYP_QPIC) {
      const lump = W_GetLumpName(lumpname);
      if (_isQPic(lump.data, lump.offset, lump.size)) {
        return Draw_PicFromWad(lumpname);
      }
    }
  }

  // not a wad pic: an image file, or a .lmp (C tries both whatever the flags)
  if (ext === "" || ext === ".tga" || ext === ".png") {
    const stem = ext === "" ? name : name.slice(0, -ext.length);
    const filename = Image_FindExternal(stem);
    if (filename !== null) {
      const pic = _loadExternalPic(name, filename, entry);
      if (pic !== null) return pic;
    }
  }

  const cached = cachepics.get(name);
  if (cached !== undefined) return cached;

  // checked first: Draw_CachePic trusts the header
  const file = COM_FindFile(name);
  if (file !== null && _isQPic(file.data, 0, file.size)) {
    return Draw_CachePic(name);
  }

  conPrintf("Draw_CachePicQC: no pic %s\n", name);
  return null;
}

/**
 * pr_cmds.c DrawQC_CachePic: the pic a CSQC program names, loaded once. With
 * PICFLAG_NOLOAD (iscachedpic) only a pic already loaded.
 *
 * Deviations: a missing pic is remembered, so it is looked up and reported
 * once, not on every draw; it is null, where Ironwail draws pic_nul for a
 * missing wad lump. A .jpg is not read, and a .lmp is not replaced by an image
 * of its name, as Quakespasm-Spiked does.
 */
export function Draw_CachePicQC(
  name: string,
  flags: number = PICFLAG_AUTO,
): qpic_t | null {
  const wad = (flags & PICFLAG_WAD) !== 0;
  const cached = _qcpics.get(name);
  if (cached !== undefined) {
    if (cached.pic !== null) return cached.pic;
    // a miss is retried only to look in the wad, which it has not
    if (cached.pending || !wad || cached.wad) return null;
  }

  if (name.length >= MAX_QPATH) return null;
  if ((flags & PICFLAG_NOLOAD) !== 0) return null; // only a query
  if (cached === undefined && _qcpics.size >= MAX_QC_PICS) return null;

  const entry: qcpic_t = { pic: null, wad, pending: false };
  _qcpics.set(name, entry);
  entry.pic = _loadQCPic(name, wad, entry) ?? null;
  return entry.pic;
}

/**
 * pr_cmds.c PR_ReloadPics(true): forgets the CSQC pics and the tinted copies,
 * when the client program is loaded or unloaded.
 */
export function Draw_ClearCachePicQC(): void {
  _qcpics.clear();
  DrawTint_Clear();
}

/**
 * Setup as if the screen was 320*200
 * In canvas 2D overlay mode, this is implicit.
 */
export function GL_Set2D(): void {
  // Canvas 2D context is always in 2D mode
}

/**
 * Convert palette-indexed qpic_t pixel data to a canvas.
 * If alpha is true, palette index 255 is treated as transparent.
 */
function _qpicToCanvas(
  width: number,
  height: number,
  data: Uint8Array,
  alpha: boolean,
) {
  const pal = d_8to24table || vid_d_8to24table;
  if (!pal) return null;

  const cs = document.createElement("canvas");
  cs.width = width;
  cs.height = height;
  const ctx = cs.getContext("2d")!; // a new canvas has a 2D context
  const imageData = ctx.createImageData(width, height);
  const pixels = imageData.data;

  for (let i = 0; i < width * height; i++) {
    // GL_Upload8 copies d_8to24table[ p ] for every texel: index 255
    // keeps its palette RGB and has alpha 0 (alpha textures only)
    const palIdx = data[i];
    const rgba = pal[palIdx];
    pixels[i * 4] = rgba & 0xff;
    pixels[i * 4 + 1] = (rgba >> 8) & 0xff;
    pixels[i * 4 + 2] = (rgba >> 16) & 0xff;
    pixels[i * 4 + 3] = alpha && palIdx === 255 ? 0 : 255;
  }

  _putPixels(cs, imageData);
  return cs;
}

/**
 * Preloads a PNG image from a URL and caches it as a pic.
 * Call this during initialization to make custom images available via Draw_CachePic.
 * Returns a Promise that resolves when the image is loaded.
 */
export function Draw_CachePicFromPNG(
  path: string,
  url: string,
): Promise<qpic_t> {
  return new Promise<qpic_t>((resolve, reject) => {
    const img = new Image();
    img.onload = function () {
      const cs = document.createElement("canvas");
      cs.width = img.width;
      cs.height = img.height;
      Canvas2D_DrawRestorable<CanvasRenderingContext2D>(cs, function (ctx) {
        ctx.drawImage(img, 0, 0);
        DrawTint_Invalidate();
      });

      const pic: qpic_t = {
        width: img.width,
        height: img.height,
        canvas: cs,
      };

      cachepics.set(path, pic);
      resolve(pic);
    };

    img.onerror = function () {
      conPrintf("Draw_CachePicFromPNG: failed to load " + url + "\n");
      reject(new Error("Failed to load " + url));
    };

    img.src = url;
  });
}

/**
 * Loads and caches a pic from the game data (PAK files).
 * qpic_t format: int32 width, int32 height, then width*height palette indices.
 */
export function Draw_CachePic(path: string): qpic_t | null {
  const cached = cachepics.get(path);
  if (cached !== undefined) return cached;

  const result = COM_FindFile(path);
  if (result === null) {
    conPrintf("Draw_CachePic: failed to load " + path + "\n");
    return null;
  }

  // COM_FindFile returns { data: Uint8Array view into pak buffer, size }
  // qpic_t: first 8 bytes are width + height (int32 LE), then pixel data
  const view = new DataView(
    result.data.buffer,
    result.data.byteOffset,
    result.size,
  );
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  const pixels = new Uint8Array(
    result.data.buffer,
    result.data.byteOffset + 8,
    width * height,
  );

  // Save the raw pixels Draw_TransPicTranslate recolours (C: menuplyr.lmp)
  if (path === game_client_state.assets.translatedPic) {
    menuplyr_pixels = new Uint8Array(width * height);
    menuplyr_pixels.set(pixels);
    menuplyr_width = width;
    menuplyr_height = height;
  }

  const cs = _qpicToCanvas(width, height, pixels, true);

  const pic: qpic_t = {
    width: width,
    height: height,
    canvas: cs,
  };

  cachepics.set(path, pic);
  return pic;
}

/**
 * Loads a pic from the gfx.wad file.
 * WAD lumps for qpic_t: int32 width, int32 height, then width*height palette indices.
 *
 * As Ironwail's Draw_PicFromWad2, the pic joins the cached pics under its lump
 * name, so a CSQC program finds the status bar's pics by that name (Copper's
 * "ibar").
 */
export function Draw_PicFromWad(name: string): qpic_t | null {
  const cached = cachepics.get(name);
  if (cached !== undefined) return cached;

  let lump;
  try {
    lump = W_GetLumpName(name);
  } catch {
    conPrintf("Draw_PicFromWad: " + name + " not found\n");
    return null;
  }

  if (!lump) return null;

  // Parse qpic_t header from WAD lump data
  const view = new DataView(
    lump.data.buffer,
    lump.data.byteOffset + lump.offset,
  );
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);

  const pixels = new Uint8Array(
    lump.data.buffer,
    lump.data.byteOffset + lump.offset + 8,
    width * height,
  );

  const cs = _qpicToCanvas(width, height, pixels, true);

  const pic: qpic_t = {
    width: width,
    height: height,
    canvas: cs,
  };

  cachepics.set(name, pic);
  return pic;
}
