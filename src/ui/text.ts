// Origin: WinQuake/gl_draw.c; QW/client/draw.c; Ironwail Quake/gl_draw.c; Ironwail Quake/pr_cmds.c; DarkPlaces gl_draw.c
// Text: the conchars charset, the console's characters and strings, and the
// CSQC program's strings in a size and colour
// The CSQC functions follow Ironwail (3fa96fe) Quake/gl_draw.c and pr_cmds.c

import type { D2DImage } from "../platform/ports/draw2d_port.ts";
import { wGetLumpName } from "../fs/wad.ts";
import { comHostError } from "../net/sizebuf.ts";
import { d8to24table as vidD8to24table } from "../platform/vid_state.ts";
import {
  D2D_WHITE,
  d2dCreateImage,
  d2dDrawImage,
  d2dSetAlpha,
} from "./draw2d.ts";
import { _curAlpha, _exColor, d8to24table } from "./canvas.ts";

// Charset
let charImage: D2DImage | null = null;

// gl_draw.c draw_chars: the conchars lump's palette indices, kept for
// Draw_CharToConback. C turns its 0s into 255 in place; this copy is left
// as loaded, and drawCharToConback skips both.
/** @see WinQuake/gl_draw.c draw_chars */
export let drawChars: Uint8Array | null = null;

/**
 * Loads the "conchars" lump from gfx.wad and puts the charset in a 2D page.
 * conchars is 128x128 pixels, 8-bit indexed (16x16 grid of 8x8 characters).
 */
export function _loadCharset() {
  const pal = d8to24table ?? vidD8to24table;

  const lump = wGetLumpName("conchars");

  // Draw_Init reads 128x128 bytes from the lump's position whatever its size
  // (WinQuake gl_draw.c Draw_Init, QuakeSpasm gl_draw.c Draw_LoadPics), which
  // runs past a short lump. Icaro raises a host error instead of drawing
  // undefined palette indices.
  if (
    lump.offset < 0 || lump.size < 128 * 128 ||
    lump.offset + lump.size > lump.data.byteLength
  ) {
    comHostError("Draw_Init: the conchars lump of gfx.wad is damaged");
  }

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

/**
 * The runs of str that drawColorCodedStringEx draws in one colour: emit gets
 * each run's text without its codes, and the rgb and alpha it is drawn with
 * (valid during the call only). For a font that draws a run at a time.
 */
export function drawColorCodedRuns(
  str: string,
  rgb: ArrayLike<number>,
  alpha: number,
  emit: (run: string, rgb: ArrayLike<number>, alpha: number) => void,
): void {
  let curRgb: ArrayLike<number> = rgb;
  let curAlpha = alpha;
  // the text since the last code, as slices of str: a run with no `^^` in it
  // is one slice
  let run = "";
  let seg = 0;
  for (let i = 0; i < str.length; i++) {
    const length = _colourCodeLength(str, i);
    if (length === 2 || length === 5) {
      run += str.slice(seg, i);
      if (run !== "") emit(run, curRgb, curAlpha);
      run = "";
      seg = i + length;
      if (length === 2) {
        const k = str.charCodeAt(i + 1) - 48;
        if (k === 7) {
          curRgb = rgb;
          curAlpha = alpha;
        } else {
          _runRgb[0] = COLOUR_CODES[k * 4];
          _runRgb[1] = COLOUR_CODES[k * 4 + 1];
          _runRgb[2] = COLOUR_CODES[k * 4 + 2];
          curRgb = _runRgb;
          curAlpha = alpha * COLOUR_CODES[k * 4 + 3];
        }
      } else {
        for (let c = 0; c < 3; c++) {
          _runRgb[c] = _hexDigit(str.charCodeAt(i + 2 + c)) / 15;
        }
        curRgb = _runRgb;
        curAlpha = alpha;
      }
      i += length - 1;
      continue;
    }
    if (str.charCodeAt(i) === 94 && str.charCodeAt(i + 1) === 94) {
      run += str.slice(seg, i + 1);
      seg = i + 2;
      i++;
    }
  }
  run += str.slice(seg);
  if (run !== "") emit(run, curRgb, curAlpha);
}

/** The colour of a run a code set, for drawColorCodedRuns */
const _runRgb = new Float32Array(3);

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
