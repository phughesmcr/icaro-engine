/// <reference lib="dom" />
// Origin: WinQuake/gl_draw.c; WinQuake/wad.h; QW/client/draw.c; Ironwail Quake/gl_draw.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/gl_draw.c
// GL 2D drawing functions
// In the port: records the HUD, menu and console into the 2D command list
// (draw2d.ts), which the renderer draws in one pass (gl_draw2d.ts)
// The CSQC drawing functions follow Ironwail (3fa96fe) Quake/gl_draw.c and the
// drawing builtins of Quake/pr_cmds.c

import { conPrintf } from "../console/console.ts";
import { TYP_QPIC, wFindLumpinfo, wGetLumpName } from "../fs/wad.ts";
import {
  d8to24table as vidD8to24table,
  vidGetPixelRatio,
} from "../platform/vid_state.ts";
import { comEnsureFile, comFindFile } from "../fs/game_files.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { GLQUAKE_VERSION, MAX_QPATH, VERSION } from "../sim/engine_defs.ts";
import {
  GL_LINEAR,
  GL_LINEAR_MIPMAP_LINEAR,
  GL_LINEAR_MIPMAP_NEAREST,
  GL_NEAREST,
  GL_NEAREST_MIPMAP_LINEAR,
  GL_NEAREST_MIPMAP_NEAREST,
  glTexFilter,
} from "../render/frontend/texture_filter.ts";
import { conState } from "../console/console_state.ts";
import {
  D2D_BLEND_ALPHA,
  D2D_WHITE,
  d2dBeginFrame,
  d2dCreateImage,
  d2dDrawFan,
  d2dDrawImage,
  d2dDrawLine,
  d2dDrawRotImage,
  d2dFillRect,
  type D2DImage,
  d2dResetClip,
  d2dRGBA,
  d2dSetAlpha,
  d2dSetBlend,
  d2dSetClip,
  d2dSetScale,
  d2dWriteImage,
} from "./draw2d.ts";
import { gameClientState } from "../host/game_client.ts";
import { imageFindExternal, imageLoadExternal } from "../sim/model/image.ts";
import { type DecodedImage, imageLoadTGA } from "../sim/model/image.ts";

/**
 * gl_draw.c qpic_t as the port keeps it: the pic's size and its texels in the
 * 2D command list's pages (draw2d.ts).
 * @see WinQuake/wad.h qpic_t
 */
export interface GLPic {
  width: number;
  height: number;
  image?: D2DImage;
}

// Cached pics, by name. A Map: CSQC names the pics, and "constructor" must not
// find Object's
const cachepics = new Map<string, GLPic>();

// Charset
let charImage: D2DImage | null = null;
// gl_draw.c draw_chars: the conchars lump's palette indices, kept for
// Draw_CharToConback. C turns its 0s into 255 in place; this copy is left
// as loaded, and drawCharToConback skips both.
/** @see WinQuake/gl_draw.c draw_chars */
let drawChars: Uint8Array | null = null;
let conback: GLPic | null = null;
/** @see WinQuake/gl_draw.c draw_disc */
let drawDisc: GLPic | null = null;
/** @see WinQuake/gl_draw.c draw_backtile */
let drawBacktile: GLPic | null = null;

// Quake palette (256 colors, initialized externally)
/** @see WinQuake/host.c host_basepal */
let hostBasepal: Uint8Array | null = null;

// d8to24table for palette conversion
let d8to24table: Uint32Array | null = null;

// Renderer.textureModeChanged (glUpdateTextureFiltering): re-filters the
// loaded textures after gl_texturemode. Null until the client sets it.
let _textureModeChanged: (() => void) | null = null;

// The alpha of the 2D drawing that follows (drawSetAlpha)
let _curAlpha = 1;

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
let _uiScale = 1;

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
function _calculateUIScale() {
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
 * (sbar.ts, console.ts) needs no changes.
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
function scrConHeightF() {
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
function scrUIScaleUpF() {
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
function scrUIScaleDownF() {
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

/** @see WinQuake/gl_draw.c Draw_TextureMode_f */
export function drawTextureModeF(): void {
  let i;

  if (cmdArgc() === 1) {
    for (i = 0; i < 6; i++) {
      if (glTexFilter.glFilterMin === modes[i].minimize) {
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

  glTexFilter.glFilterMin = modes[i].minimize;
  glTexFilter.glFilterMax = modes[i].maximize;

  // change all the existing mipmap texture objects (Renderer
  // .textureModeChanged, set by the client through drawSetExternals)
  if (_textureModeChanged !== null) _textureModeChanged();
}

/**
 * Register the 2D drawing console commands. gl_draw.c Draw_Init adds
 * gl_texturemode; the UI scale commands are the port's own.
 * Called from drawInit.
 */
function drawInitCommands() {
  cmdAddCommand("gl_texturemode", drawTextureModeF);
  cmdAddCommand("scr_conheight", scrConHeightF);
  cmdAddCommand("uiscale+", scrUIScaleUpF);
  cmdAddCommand("uiscale-", scrUIScaleDownF);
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

let _sbarChanged: (() => void) | null = null;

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
 * Loads the "conchars" lump from gfx.wad and puts the charset in a 2D page.
 * conchars is 128x128 pixels, 8-bit indexed (16x16 grid of 8x8 characters).
 */
function _loadCharset() {
  const pal = d8to24table ?? vidD8to24table;

  const lump = wGetLumpName("conchars");

  let data;
  if (lump.data instanceof Uint8Array) {
    data = lump.data.subarray(lump.offset, lump.offset + lump.size);
  } else {
    data = new Uint8Array(lump.data, lump.offset, lump.size);
  }

  const charWidth = 128;
  const charHeight = 128;
  const pixels = new Uint8Array(charWidth * charHeight * 4);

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

  charImage = d2dCreateImage(charWidth, charHeight, pixels);
  drawChars = data;
}

/**
 * gl_draw.c. C's dest is a byte pointer into the conback; here it is the
 * conback's pixels and an offset into them, and chars is drawChars.
 * @see WinQuake/gl_draw.c Draw_CharToConback
 */
export function drawCharToConback(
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
export function drawConbackVersion(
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
    drawCharToConback(ver.charCodeAt(x), pixels, dest + (x << 3), chars);
  }
}

/**
 * Loads the console background image from gfx/conback.lmp in the PAK file.
 * conback.lmp is a GLPic: int32 width (320), int32 height (200), then 320*200 palette indices.
 */
function _loadConback() {
  const result = comFindFile("gfx/conback.lmp");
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
  drawConbackVersion(pixels, width, height, drawChars);

  const pic = _qpic(width, height, pixels, false);

  conback = {
    width: _vid.width,
    height: _vid.height,
    image: pic.image,
  };
}

/** @see WinQuake/gl_draw.c Draw_Init */
export function drawInit(): void {
  // Initial scale calculation
  _calculateUIScale();

  // Register console commands
  drawInitCommands();

  // Load charset from WAD for character drawing
  _loadCharset();

  // Load conback from PAK (gfx/conback.lmp)
  _loadConback();

  // Load disc and backtile from WAD
  drawDisc = drawPicFromWad("disc");
  drawBacktile = drawPicFromWad("backtile");

  conPrintf(
    "GL_Draw initialized (2D command list, scale=" + _uiScale + "x)\n",
  );
}

/**
 * Starts the frame's 2D command list, in virtual coordinates at the UI scale.
 * The renderer draws it after the 3D view (gl_draw2d.ts).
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

/**
 * Draws one 8*8 graphics character with 0 being transparent.
 * It can be clipped to the top of the screen to allow the console to be
 * smoothly scrolled off.
 * @see WinQuake/gl_draw.c Draw_Character
 */
export function drawCharacter(x: number, y: number, num: number): void {
  num &= 255;

  if (num === 32) return; // space

  if (y <= -8) {
    return; // totally off screen
  }

  // The charset is a 16x16 grid of 8x8 characters (256 total): 0-127 are the
  // normal set, 128-255 the alternate (gold) one
  if (charImage !== null) {
    d2dDrawImage(
      charImage,
      (num & 15) * 8,
      (num >> 4) * 8,
      8,
      8,
      x,
      y,
      8,
      8,
      D2D_WHITE,
    );
  }
}

/** @see WinQuake/gl_draw.c Draw_String */
export function drawString(x: number, y: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    drawCharacter(x, y, str.charCodeAt(i));
    x += 8;
  }
}

/**
 * Draw string with alternate (gold) coloring
 * @see QW/client/draw.c Draw_Alt_String
 */
export function drawAltString(x: number, y: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    drawCharacter(x, y, str.charCodeAt(i) | 128);
    x += 8;
  }
}

/** @see WinQuake/gl_draw.c Draw_Pic */
export function drawPic(x: number, y: number, pic: GLPic | null): void {
  if (pic === null || pic.image === undefined) return;

  d2dDrawImage(
    pic.image,
    0,
    0,
    pic.width,
    pic.height,
    x,
    y,
    pic.width,
    pic.height,
    D2D_WHITE,
  );
}

/**
 * Same as drawPic but with transparency (index 255 = transparent)
 * In GL mode this is the same as drawPic since alpha is handled by texture
 * @see WinQuake/gl_draw.c Draw_TransPic
 */
export function drawTransPic(x: number, y: number, pic: GLPic | null): void {
  if (x < 0 || y < 0) return;

  drawPic(x, y, pic);
}

/**
 * Draws a vertical sub-region of a pic. Used for the extended main menu image
 * where we sometimes need to skip the "Continue" row at the top.
 * @see Ironwail Quake/gl_draw.c Draw_SubPic
 */
export function drawSubPic(
  x: number,
  y: number,
  pic: GLPic | null,
  srcY: number,
  srcH: number,
): void {
  if (x < 0 || y < 0 || pic == null || pic.image === undefined) return;

  d2dDrawImage(
    pic.image,
    0,
    srcY,
    pic.width,
    srcH,
    x,
    y,
    pic.width,
    srcH,
    D2D_WHITE,
  );
}

// drawTransPicTranslate
//
// Only used for the player color selection menu.
// Remaps the pic's palette indices through the translation table,
// then draws the result. Ported from WinQuake/gl_draw.c:658-699

// Raw pixels (8-bit palette indices) of the game's translatedPic, C's
// menuplyr_pixels
/** @see WinQuake/gl_draw.c menuplyr_pixels */
let menuplyrPixels: Uint8Array | null = null;
let menuplyrWidth = 0;
let menuplyrHeight = 0;

// Cached pixels and 2D page for drawTransPicTranslate (Golden Rule #4)
const _transPixels = new Uint8Array(64 * 64 * 4);
let _transImage: D2DImage | null = null;

/** @see WinQuake/gl_draw.c Draw_TransPicTranslate */
export function drawTransPicTranslate(
  x: number,
  y: number,
  pic: GLPic | null,
  translation: Uint8Array,
): void {
  if (menuplyrPixels == null || pic == null) return;

  const pal = d8to24table || vidD8to24table;
  if (pal == null) return;

  // The original C code resamples the menuplyr pic to 64x64.
  // menuplyr.lmp is typically larger, so we scale down.
  const srcW = menuplyrWidth;
  const srcH = menuplyrHeight;
  const dest = _transPixels;

  for (let v = 0; v < 64; v++) {
    const srcRow = ((v * srcH) >> 6) * srcW;

    for (let u = 0; u < 64; u++) {
      const srcCol = (u * srcW) >> 6;
      const p = menuplyrPixels[srcRow + srcCol];

      // C tests the source pixel before translating (gl_draw.c
      // Draw_TransPicTranslate): dest[u] = p for 255, i.e. the bytes
      // ( 255, 0, 0, 0 ), alpha 0; otherwise d8to24table[ translation[ p ] ]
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

  if (_transImage === null) _transImage = d2dCreateImage(64, 64, null, true);
  d2dWriteImage(_transImage, dest);
  // stretched to the pic's size, matching the original GL quad
  d2dDrawImage(
    _transImage,
    0,
    0,
    64,
    64,
    x,
    y,
    pic.width,
    pic.height,
    D2D_WHITE,
  );
}

/**
 * FitzQuake/Ironwail (johnfitz): the console background's alpha, 1 while the
 * console is forced up. Deviation: Ironwail defaults it to 0.5; the default
 * here, -1 (any value below 0), keeps id's fade by console height, which no
 * single alpha reproduces. Registered in gl_screen.ts scrInit.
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
 * @see WinQuake/gl_draw.c Draw_ConsoleBackground
 */
export function drawConsoleBackground(lines: number): void {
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

  d2dSetAlpha(alpha);
  if (conback !== null && conback.image !== undefined) {
    d2dDrawImage(
      conback.image,
      0,
      0,
      conback.image.width,
      conback.image.height,
      0,
      lines - _vid.height,
      _vid.width,
      _vid.height,
      D2D_WHITE,
    );
  } else {
    // Fallback: solid black background
    d2dFillRect(0, 0, _vid.width, lines, d2dRGBA(0, 0, 0, 255));
  }
  d2dSetAlpha(_curAlpha);
}

/**
 * This repeats a 64*64 tile graphic to fill the screen around a sized down
 * refresh window. The tile starts at the screen's top left, and its quads are
 * cut at the rectangle's edges.
 * @see WinQuake/gl_draw.c Draw_TileClear
 */
export function drawTileClear(
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const tile = drawBacktile !== null ? drawBacktile.image : undefined;
  if (tile === undefined) {
    d2dFillRect(x, y, w, h, d2dRGBA(0x20, 0x20, 0x20, 255));
    return;
  }

  const tw = tile.width;
  const th = tile.height;
  if (!(w > 0 && h > 0 && tw > 0 && th > 0)) return;

  const x1 = x + w;
  const y1 = y + h;
  for (let ty = Math.floor(y / th) * th; ty < y1; ty += th) {
    const top = ty < y ? y : ty;
    const bottom = ty + th > y1 ? y1 : ty + th;
    for (let tx = Math.floor(x / tw) * tw; tx < x1; tx += tw) {
      const left = tx < x ? x : tx;
      const right = tx + tw > x1 ? x1 : tx + tw;
      d2dDrawImage(
        tile,
        left - tx,
        top - ty,
        right - left,
        bottom - top,
        left,
        top,
        right - left,
        bottom - top,
        D2D_WHITE,
      );
    }
  }
}

/**
 * Fills a box of pixels with a single color
 * @see WinQuake/gl_draw.c Draw_Fill
 */
export function drawFill(
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  if (hostBasepal !== null && c >= 0 && c < 256) {
    d2dFillRect(
      x,
      y,
      w,
      h,
      d2dRGBA(
        hostBasepal[c * 3],
        hostBasepal[c * 3 + 1],
        hostBasepal[c * 3 + 2],
        255,
      ),
    );
  } else {
    d2dFillRect(x, y, w, h, D2D_WHITE);
  }
}

/** @see WinQuake/gl_draw.c Draw_FadeScreen */
export function drawFadeScreen(): void {
  d2dFillRect(0, 0, _vid.width, _vid.height, d2dRGBA(0, 0, 0, 204));

  if (_sbarChanged !== null) _sbarChanged();
}

/**
 * Draws the little blue disc in the corner of the screen.
 * Call before beginning any disc IO.
 * @see WinQuake/gl_draw.c Draw_BeginDisc
 */
export function drawBeginDisc(): void {
  if (drawDisc === null) return;
  drawPic(_vid.width - 24, 0, drawDisc);
}

/**
 * Erases the disc icon.
 * Call after completing any disc IO
 * @see WinQuake/gl_draw.c Draw_EndDisc
 */
export function drawEndDisc(): void {
  // Nothing to do in GL mode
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

// CSQC drawing -- Ironwail
//
// What the client's drawing builtins call. Positions and sizes are in the
// current canvas's virtual pixels (drawSetCanvasScale). Colours are three
// floats of 0..1 and alpha one, rounded to bytes as GL_SetCanvasColor does.
// Ironwail ignores the builtins' drawflag, and so do these. The classic HUD and
// menus keep their own functions above.

/** Ironwail GL_SetCanvasColor: CLAMP( 0.f, v * 255.f + 0.5f, 255.f ) */
function _colorByte(v: number): number {
  const b = v * 255 + 0.5;
  if (!(b > 0)) return 0;
  return b < 255 ? Math.trunc(b) : 255;
}

/** The vertex colour of a CSQC colour (0..1 floats, or null for white) and alpha */
function _exColor(rgb: ArrayLike<number> | null, alpha: number): number {
  return rgb === null ? d2dRGBA(255, 255, 255, _colorByte(alpha)) : d2dRGBA(
    _colorByte(rgb[0]),
    _colorByte(rgb[1]),
    _colorByte(rgb[2]),
    _colorByte(alpha),
  );
}

/**
 * Ironwail gl_draw.c Draw_SubPic (the port's Draw_SubPic is the main menu's):
 * the part of the pic at (s1, t1) of size (sw, th), all in fractions of the
 * pic, scaled to (x, y, w, h). drawpic is the whole pic: 0, 0, 1, 1.
 *
 * Deviation: a negative size does not mirror the picture.
 */
export function drawSubPicScaled(
  x: number,
  y: number,
  w: number,
  h: number,
  pic: GLPic | null,
  s1: number,
  t1: number,
  sw: number,
  th: number,
  rgb: ArrayLike<number> | null,
  alpha: number,
): void {
  if (pic === null || pic.image === undefined || !(alpha > 0)) return;
  d2dSetAlpha(1); // the colour's alpha replaces the list's
  d2dDrawImage(
    pic.image,
    s1 * pic.width,
    t1 * pic.height,
    sw * pic.width,
    th * pic.height,
    x,
    y,
    w,
    h,
    _exColor(rgb, alpha),
  );
  d2dSetAlpha(_curAlpha);
}

/**
 * drawcharacter: a character at any size in a colour
 * @see Ironwail Quake/gl_draw.c Draw_CharacterEx
 */
export function drawCharacterEx(
  x: number,
  y: number,
  w: number,
  h: number,
  num: number,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (charImage === null || !(alpha > 0) || y <= -h) return;
  _glyph(charImage, x, y, w, h, num, _exColor(rgb, alpha));
}

/**
 * Ironwail gl_draw.c Draw_CharacterEx's quad, in a colour. A space, plain (32)
 * or alternate (160), draws nothing.
 */
function _glyph(
  chars: D2DImage,
  x: number,
  y: number,
  w: number,
  h: number,
  num: number,
  rgba: number,
) {
  num &= 255;
  if ((num & 0x7f) === 32) return;

  d2dSetAlpha(1); // the colour's alpha replaces the list's
  d2dDrawImage(chars, (num & 15) * 8, (num >> 4) * 8, 8, 8, x, y, w, h, rgba);
  d2dSetAlpha(_curAlpha);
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
  if (charImage === null || !(alpha > 0) || y <= -h) return;
  const rgba = _exColor(rgb, alpha);
  for (let i = start; i < str.length; i++) {
    _glyph(charImage, x, y, w, h, str.charCodeAt(i) | mask, rgba);
    x += w;
  }
}

/** drawrawstring (pr_cmds.c PF_cl_drawrawstring): every byte as it is */
export function drawRawStringEx(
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
export function drawMarkupStringEx(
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
 * DarkPlaces' text colours: `^0` to `^9` pick from this table, which `^7`, the
 * default, replaces with the program's own colour (alpha last).
 * @see DarkPlaces gl_draw.c string_colors
 */
const COLOUR_CODES = new Float32Array([
  0,
  0,
  0,
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  0,
  1,
  1,
  1,
  0,
  1,
  0.05,
  0.15,
  1,
  1,
  0,
  1,
  1,
  1,
  1,
  0,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  0.5,
  0.5,
  0.5,
  0.5,
  1,
]);
const _codeRgb = new Float32Array(3);

/** The value of a hexadecimal digit's code, or -1 */
function _hexDigit(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 102) return c - 87;
  if (c >= 65 && c <= 70) return c - 55;
  return -1;
}

/**
 * The length of the colour code at index i of str: `^0` to `^9`, or `^x`
 * and three hexadecimal digits; 0 if there is none. `^^` is not one: it is a
 * single `^` that DarkPlaces draws, and the width counts, once.
 * @see DarkPlaces gl_draw.c DrawQ_String_Scale
 */
function _colourCodeLength(str: string, i: number): number {
  if (str.charCodeAt(i) !== 94 || i + 1 >= str.length) return 0;
  const d = str.charCodeAt(i + 1);
  if (d >= 48 && d <= 57) return 2;
  if (
    d === 120 && i + 4 < str.length && _hexDigit(str.charCodeAt(i + 2)) >= 0 &&
    _hexDigit(str.charCodeAt(i + 3)) >= 0 &&
    _hexDigit(str.charCodeAt(i + 4)) >= 0
  ) return 5;
  return 0;
}

/**
 * drawcolorcodedstring (DarkPlaces VM_drawcolorcodedstring, FTE's
 * PF_CL_drawcolouredstring): rgb and alpha for the text until a `^0` to `^9`
 * or `^xRGB` code changes the colour; `^^` draws a `^`.
 * @see DarkPlaces gl_draw.c DrawQ_String_Scale
 */
export function drawColorCodedStringEx(
  x: number,
  y: number,
  w: number,
  h: number,
  str: string,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (charImage === null || !(alpha > 0) || y <= -h) return;
  let rgba = _exColor(rgb, alpha);
  for (let i = 0; i < str.length; i++) {
    const length = _colourCodeLength(str, i);
    if (length === 2) {
      const k = str.charCodeAt(i + 1) - 48;
      if (k === 7) {
        rgba = _exColor(rgb, alpha);
      } else {
        _codeRgb[0] = COLOUR_CODES[k * 4];
        _codeRgb[1] = COLOUR_CODES[k * 4 + 1];
        _codeRgb[2] = COLOUR_CODES[k * 4 + 2];
        rgba = _exColor(_codeRgb, alpha * COLOUR_CODES[k * 4 + 3]);
      }
      i += 1;
      continue;
    }
    if (length === 5) {
      for (let c = 0; c < 3; c++) {
        _codeRgb[c] = _hexDigit(str.charCodeAt(i + 2 + c)) / 15;
      }
      rgba = _exColor(_codeRgb, alpha);
      i += 4;
      continue;
    }
    if (str.charCodeAt(i) === 94 && str.charCodeAt(i + 1) === 94) i++;
    _glyph(charImage, x, y, w, h, str.charCodeAt(i), rgba);
    x += w;
  }
}

/** The characters of str that drawColorCodedStringEx draws */
export function drawColorCodedLength(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const length = _colourCodeLength(str, i);
    if (length !== 0) {
      i += length - 1;
      continue;
    }
    if (str.charCodeAt(i) === 94 && str.charCodeAt(i + 1) === 94) i++;
    count++;
  }
  return count;
}

/**
 * stringwidth (pr_cmds.c PF_cl_stringwidth): charWidth for each character;
 * usecolours leaves out drawstring's prefix.
 */
export function drawGetStringWidth(
  str: string,
  usecolours: boolean,
  charWidth: number,
): number {
  return charWidth * (str.length - (usecolours ? _markupPrefix(str) : 0));
}

/**
 * drawfill (gl_draw.c Draw_FillEx): a box in a colour
 * @see Ironwail Quake/gl_draw.c Draw_FillEx
 */
export function drawFillEx(
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (!(alpha > 0)) return;
  d2dSetAlpha(1); // the colour's alpha replaces the list's
  d2dFillRect(x, y, w, h, _exColor(rgb, alpha));
  d2dSetAlpha(_curAlpha);
}

/** The vertex colour of a CSQC colour (0..1 floats) and alpha, as drawfill's */
export function drawPackColor(rgb: ArrayLike<number>, alpha: number): number {
  return _exColor(rgb, alpha);
}

/**
 * Blends what the next drawing builtins append (D2D_BLEND_*) until
 * drawSetBlend(D2D_BLEND_ALPHA): FTE's drawflag argument.
 */
export function drawSetBlend(mode: number): void {
  d2dSetBlend(mode);
}

/**
 * R_BeginPolygon with is2d (FTE): a polygon of n vertices, each x, y, s, t in
 * verts and a colour from drawPackColor in colors, as a triangle fan. A null
 * pic is a flat colour. The colours' alpha replaces the list's.
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonEnd
 */
export function drawPolygonEx(
  pic: GLPic | null,
  verts: Float32Array,
  colors: Uint32Array,
  n: number,
  blend: number,
): void {
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawFan(pic === null ? null : pic.image ?? null, verts, colors, n);
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

/**
 * drawline: a line of a width between two points, in virtual pixels
 * @see FTEQW engine/client/pr_csqc.c PF_cl_drawline
 */
export function drawLineEx(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  rgb: ArrayLike<number>,
  alpha: number,
  blend: number,
): void {
  if (!(alpha > 0)) return;
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawLine(x0, y0, x1, y1, width, _exColor(rgb, alpha));
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

/**
 * drawrotpic and drawrotsubpic: the part of the pic at (s1, t1) of size
 * (sw, th), in fractions of the pic, in the rectangle (minX, minY) to (maxX,
 * maxY) from the pivot, turned about it by an angle in degrees.
 * @see FTEQW engine/client/pr_csqc.c PF_CL_drawrotpic
 */
export function drawRotPicEx(
  pic: GLPic | null,
  s1: number,
  t1: number,
  sw: number,
  th: number,
  pivotX: number,
  pivotY: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  degrees: number,
  rgb: ArrayLike<number>,
  alpha: number,
  blend: number,
): void {
  if (pic === null || pic.image === undefined || !(alpha > 0)) return;
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawRotImage(
    pic.image,
    s1 * pic.width,
    t1 * pic.height,
    sw * pic.width,
    th * pic.height,
    pivotX,
    pivotY,
    minX,
    minY,
    maxX,
    maxY,
    degrees,
    _exColor(rgb, alpha),
  );
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

// pr_cmds.c PICFLAG_*
export const PICFLAG_AUTO = 0;
export const PICFLAG_WAD = 1; // name matches that of a wad lump
export const PICFLAG_WRAP = 4; // accepted; the port does not wrap
export const PICFLAG_MIPMAP = 8; // accepted; the port has no mipmaps
export const PICFLAG_BLOCK = 512; // loading is synchronous: for the caller
export const PICFLAG_NOLOAD = 0x80000000;

/** The most names remembered; past it, a new name draws nothing */
const MAX_QC_PICS = 1024;

interface QCPic {
  pic: GLPic | null;
  /** the lookup that missed was PICFLAG_WAD's */
  wad: boolean;
  /** its file is being fetched from a lazily opened pak */
  pending: boolean;
}

// pr_cmds.c qcpics
const _qcpics = new Map<string, QCPic>();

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

/** Writes a decoded image to a pic's 2D page */
function _putImage(pic: GLPic, image: DecodedImage) {
  if (pic.image !== undefined) d2dWriteImage(pic.image, image.data);
}

/**
 * The pic of filename, a .tga or .png that imageFindExternal returned. A
 * .tga is read at once. A browser decodes a .png only later: its pic has the
 * header's size and stays blank until then. Returns null for a file that can't
 * be read, and undefined while it is fetched from a lazily opened pak: such an
 * entry's size isn't known, so until it is here there is no pic (where C
 * blocks: precache_pic and drawgetimagesize see none).
 */
function _loadExternalPic(
  name: string,
  filename: string,
  entry: QCPic,
): GLPic | null | undefined {
  const png = filename.endsWith(".png");
  if (png === false && filename.endsWith(".tga") === false) return null;

  const file = comFindFile(filename);
  if (file === null) {
    entry.pending = true;
    comEnsureFile(filename).then((found) => {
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

  const image = png ? null : imageLoadTGA(data, filename);
  if (png === false && image === null) return null;

  const pic: GLPic = {
    width: size.width,
    height: size.height,
    image: d2dCreateImage(size.width, size.height),
  };
  if (image !== null) {
    _putImage(pic, image);
  } else {
    imageLoadExternal(filename).then((decoded) => {
      if (decoded !== null && _qcpics.get(name) === entry) {
        _putImage(pic, decoded);
      }
    });
  }

  return pic;
}

/**
 * pr_cmds.c DrawQC_CachePic's loading: a gfx.wad lump, an external image, or a
 * .lmp. Undefined while an external image is being fetched.
 */
function _loadQCPic(
  name: string,
  wad: boolean,
  entry: QCPic,
): GLPic | null | undefined {
  const gfx = name.startsWith("gfx/");
  const dot = name.indexOf(".", name.lastIndexOf("/") + 1);
  const ext = dot < 0 ? "" : name.slice(name.lastIndexOf(".")).toLowerCase();

  // "gfx/name" with no extension is a wad lump (DarkPlaces' quirk)
  if (wad || (gfx && !name.includes(".", 4))) {
    const lumpname = gfx ? name.slice(4) : name;
    const info = wFindLumpinfo(lumpname);
    if (info !== null && info.type === TYP_QPIC) {
      const lump = wGetLumpName(lumpname);
      if (_isQPic(lump.data, lump.offset, lump.size)) {
        return drawPicFromWad(lumpname);
      }
    }
  }

  // not a wad pic: an image file, or a .lmp (C tries both whatever the flags)
  if (ext === "" || ext === ".tga" || ext === ".png") {
    const stem = ext === "" ? name : name.slice(0, -ext.length);
    const filename = imageFindExternal(stem);
    if (filename !== null) {
      const pic = _loadExternalPic(name, filename, entry);
      if (pic !== null) return pic;
    }
  }

  const cached = cachepics.get(name);
  if (cached !== undefined) return cached;

  // checked first: drawCachePic trusts the header
  const file = comFindFile(name);
  if (file !== null && _isQPic(file.data, 0, file.size)) {
    return drawCachePic(name);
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
export function drawCachePicQC(
  name: string,
  flags: number = PICFLAG_AUTO,
): GLPic | null {
  const target = _targetPics.get(name);
  if (target !== undefined) return target;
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

  const entry: QCPic = { pic: null, wad, pending: false };
  _qcpics.set(name, entry);
  entry.pic = _loadQCPic(name, wad, entry) ?? null;
  return entry.pic;
}

// The CSQC program's render targets by name (VF_RT_DESTCOLOUR0): drawn as any
// pic, and found before the files
const _targetPics = new Map<string, GLPic>();

/** Makes a render target's pic findable by name (null removes it) */
export function drawSetTargetPic(name: string, pic: GLPic | null): void {
  if (pic === null) _targetPics.delete(name);
  else _targetPics.set(name, pic);
}

/**
 * pr_cmds.c PR_ReloadPics(true): forgets the CSQC pics and the tinted copies,
 * when the client program is loaded or unloaded.
 */
export function drawClearCachePicQC(): void {
  _qcpics.clear();
}

/**
 * Setup as if the screen was 320*200
 * The 2D command list is always in 2D mode.
 * @see WinQuake/gl_draw.c GL_Set2D
 */
export function glSet2D(): void {
  // the command list is always in 2D mode
}

/**
 * Convert palette-indexed GLPic pixel data to RGBA texels.
 * If alpha is true, palette index 255 is treated as transparent.
 */
function _qpicToRGBA(
  width: number,
  height: number,
  data: Uint8Array,
  alpha: boolean,
): Uint8Array {
  const pal = d8to24table ?? vidD8to24table;
  const pixels = new Uint8Array(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    // GL_Upload8 copies d8to24table[ p ] for every texel: index 255
    // keeps its palette RGB and has alpha 0 (alpha textures only)
    const palIdx = data[i];
    const rgba = pal[palIdx];
    pixels[i * 4] = rgba & 0xff;
    pixels[i * 4 + 1] = (rgba >> 8) & 0xff;
    pixels[i * 4 + 2] = (rgba >> 16) & 0xff;
    pixels[i * 4 + 3] = alpha && palIdx === 255 ? 0 : 255;
  }

  return pixels;
}

/** A pic of palette-indexed pixels, in the 2D pages */
function _qpic(
  width: number,
  height: number,
  data: Uint8Array,
  alpha: boolean,
): GLPic {
  const rgba = _qpicToRGBA(width, height, data, alpha);
  return {
    width,
    height,
    image: d2dCreateImage(width, height, rgba),
  };
}

/**
 * Preloads a PNG image from a URL and caches it as a pic.
 * Call this during initialization to make custom images available via drawCachePic.
 * Returns a Promise that resolves when the image is loaded.
 */
export function drawCachePicFromPNG(
  path: string,
  url: string,
): Promise<GLPic> {
  return new Promise<GLPic>((resolve, reject) => {
    const img = new Image();
    img.onload = function () {
      // a canvas only to read the texels the browser decoded
      const cs = document.createElement("canvas");
      cs.width = img.width;
      cs.height = img.height;
      const ctx = cs.getContext("2d", { willReadFrequently: true })!; // a new canvas has a 2D context
      ctx.drawImage(img, 0, 0);
      const texels = ctx.getImageData(0, 0, img.width, img.height).data;
      const pic: GLPic = {
        width: img.width,
        height: img.height,
        image: d2dCreateImage(
          img.width,
          img.height,
          new Uint8Array(texels.buffer, texels.byteOffset, texels.length),
        ),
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
 * GLPic format: int32 width, int32 height, then width*height palette indices.
 * @see WinQuake/gl_draw.c Draw_CachePic
 */
export function drawCachePic(path: string): GLPic | null {
  const cached = cachepics.get(path);
  if (cached !== undefined) return cached;

  const result = comFindFile(path);
  if (result === null) {
    conPrintf("Draw_CachePic: failed to load " + path + "\n");
    return null;
  }

  // comFindFile returns { data: Uint8Array view into pak buffer, size }
  // GLPic: first 8 bytes are width + height (int32 LE), then pixel data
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
  if (path === gameClientState.assets.translatedPic) {
    menuplyrPixels = new Uint8Array(width * height);
    menuplyrPixels.set(pixels);
    menuplyrWidth = width;
    menuplyrHeight = height;
  }

  const pic = _qpic(width, height, pixels, true);

  cachepics.set(path, pic);
  return pic;
}

/**
 * Loads a pic from the gfx.wad file.
 * WAD lumps for GLPic: int32 width, int32 height, then width*height palette indices.
 *
 * As Ironwail's Draw_PicFromWad2, the pic joins the cached pics under its lump
 * name, so a CSQC program finds the status bar's pics by that name (Copper's
 * "ibar").
 * @see WinQuake/gl_draw.c Draw_PicFromWad
 */
export function drawPicFromWad(name: string): GLPic | null {
  const cached = cachepics.get(name);
  if (cached !== undefined) return cached;

  let lump;
  try {
    lump = wGetLumpName(name);
  } catch {
    conPrintf("Draw_PicFromWad: " + name + " not found\n");
    return null;
  }

  // Parse GLPic header from WAD lump data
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

  const pic = _qpic(width, height, pixels, true);

  cachepics.set(name, pic);
  return pic;
}
