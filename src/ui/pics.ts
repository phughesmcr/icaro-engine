/// <reference lib="dom" />
// Origin: WinQuake/gl_draw.c; WinQuake/wad.h; Ironwail Quake/gl_draw.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/gl_draw.c
// Pics: drawing them, the console background, and the cache of named pics
// (the HUD's and menus', and the CSQC program's)
// The CSQC functions follow Ironwail (3fa96fe) Quake/gl_draw.c and pr_cmds.c

import type { D2DImage, GLPic } from "../platform/ports/draw2d_port.ts";
import { conPrintf } from "../console/console.ts";
import { TYP_QPIC, wFindLumpinfo, wGetLumpName } from "../fs/wad.ts";
import { d8to24table as vidD8to24table } from "../platform/vid_state.ts";
import { comEnsureFile, comFindFile } from "../fs/game_files.ts";
import { GLQUAKE_VERSION, MAX_QPATH, VERSION } from "../sim/limits.ts";
import { conState } from "../console/console_state.ts";
import {
  D2D_WHITE,
  d2dCreateImage,
  d2dDrawImage,
  d2dFillRect,
  d2dRGBA,
  d2dSetAlpha,
  d2dWriteImage,
} from "./draw2d.ts";
import { gameClientState } from "../host/game_client.ts";
import {
  type DecodedImage,
  imageFindExternal,
  imageLoadExternal,
  imageLoadTGA,
} from "../fs/image.ts";
import {
  PICFLAG_AUTO,
  PICFLAG_NOLOAD,
  PICFLAG_WAD,
} from "../platform/ports/draw_flags.ts";
import { _curAlpha, _exColor, _vid, d8to24table } from "./canvas.ts";
import { drawChars } from "./text.ts";

// Cached pics, by name. A Map: CSQC names the pics, and "constructor" must not
// find Object's
const cachepics = new Map<string, GLPic>();

let conback: GLPic | null = null;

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
export function _loadConback() {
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
 * Draws the part of a pic at (srcX, srcY); its whole width unless srcX and srcW
 * are given. The main menu takes rows, and letters, from gfx/mainmenu.lmp.
 * @see Ironwail Quake/gl_draw.c Draw_SubPic
 */
export function drawSubPic(
  x: number,
  y: number,
  pic: GLPic | null,
  srcY: number,
  srcH: number,
  srcX = 0,
  srcW: number = pic !== null ? pic.width : 0,
): void {
  if (x < 0 || y < 0 || pic == null || pic.image === undefined) return;

  d2dDrawImage(
    pic.image,
    srcX,
    srcY,
    srcW,
    srcH,
    x,
    y,
    srcW,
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
 * single alpha reproduces. Registered in screen/screen.ts scrInit.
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
 * Ironwail gl_draw.c Draw_SubPic (the port's Draw_SubPic is the main menu's):
 * the part of the pic at (s1, t1) of size (sw, th), all in fractions of the
 * pic, scaled to (x, y, w, h). drawpic is the whole pic: 0, 0, 1, 1.
 * A negative size mirrors the picture.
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
  if (offset < 0 || size < 8 || offset + size > data.byteLength) return false;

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

  // W_GetLumpName and Draw_PicFromWad take a lump's filepos and size on trust
  // (WinQuake wad.c, QuakeSpasm wad.c), so a damaged gfx.wad reads out of
  // bounds there. Here a lump that doesn't hold a whole qpic is not found,
  // like a missing one, as Draw_CachePic's qpic check does for CSQC.
  if (!_isQPic(lump.data, lump.offset, lump.size)) {
    conPrintf("Draw_PicFromWad: " + name + " is not a valid pic\n");
    return null;
  }

  // Parse GLPic header from WAD lump data
  const view = new DataView(
    lump.data.buffer,
    lump.data.byteOffset + lump.offset,
    8,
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
