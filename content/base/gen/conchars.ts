// The base's `conchars` lump (web-only tooling): the console's 128x128 font, 16
// by 16 cells of 8x8, character c at column c & 15, row c >> 4, raw palette
// indices with no header (text.ts _loadCharset reads it so). Index 0 is
// transparent.
//
// The first half (0-127) is Icaro's own printable ASCII, drawn as text bitmaps
// (content/base/fonts/small.glyphs, parsed by glyphs.ts), plus the glyphs Quake's
// code draws by number, which are drawn here:
//   10, 11   the text cursor's two blink states (blank, block)
//   12, 13   the menu cursor's two animation states (arrows)
//   16, 17   brackets
//   18-27    gold digits (the scoreboard)
//   29-31    the console's separator bar (left cap, middle, right cap)
// The second half (128-255) is the first half recoloured (menu text, the
// console's highlighted text), except 128-131, the menu slider's left cap,
// bar, right cap and handle (menu.ts M_DrawSlider).
//
// Ink indices: Draw_ConbackVersion stamps the version text into the console
// background as 0x60 + index, so the plain ink must stay within 1-15 (grey
// ramp). The palette is Quake's, pinned by the base build's tests.

import { type Glyphs, Glyphs_Get } from "./glyphs.ts";

/** Plain text: white ink and a grey shadow (palette indices, grey ramp) */
export const INK = 15;
export const SHADOW = 5;

/** Recoloured text (orange ramp) */
export const COLOUR_INK = 95;
export const COLOUR_SHADOW = 21;

/** Gold digits (yellow) */
export const GOLD_INK = 111;
export const GOLD_SHADOW = 101;

/** The codes the source must define: printable ASCII */
export const GLYPH_FIRST = 0x20;
export const GLYPH_LAST = 0x7e;

const CELL = 8;
const SIDE = 128;

/** Throws unless the source holds exactly the printable ASCII glyphs */
function checkGlyphs(glyphs: Glyphs): void {
  for (const code of glyphs.keys()) {
    if (code < GLYPH_FIRST || code > GLYPH_LAST) {
      throw new Error(
        "Conchars_Build: glyph " + code +
          " is not printable ASCII (the other codes are drawn by conchars.ts)",
      );
    }
  }
  for (let code = GLYPH_FIRST; code <= GLYPH_LAST; code++) {
    if (glyphs.has(code) === false) {
      throw new Error("Conchars_Build: missing glyph " + code);
    }
  }
}

/** A cell: 64 values, 0 transparent, 1 ink, 2 shadow */
function inked(bits: Uint8Array): Uint8Array {
  const cell = new Uint8Array(CELL * CELL);
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      if (bits[y * CELL + x] === 0) continue;
      cell[y * CELL + x] = 1;
    }
  }
  // the shadow falls one pixel down and right of the ink, where there is room
  for (let y = 0; y < CELL - 1; y++) {
    for (let x = 0; x < CELL - 1; x++) {
      if (
        cell[y * CELL + x] === 1 && cell[(y + 1) * CELL + x + 1] === 0
      ) {
        cell[(y + 1) * CELL + x + 1] = 2;
      }
    }
  }
  return cell;
}

/** Builds a cell from rows of text ('#' ink) */
function drawn(rows: readonly string[]): Uint8Array {
  const bits = new Uint8Array(CELL * CELL);
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      bits[y * CELL + x] = rows[y][x] === "#" ? 1 : 0;
    }
  }
  return bits;
}

/** The glyphs Quake's code draws by number, as bit grids (no shadow) */
function specials(): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  out.set(
    11,
    drawn([
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
    ]),
  );
  out.set(
    12,
    drawn([
      "........",
      ".#......",
      ".###....",
      ".#####..",
      ".#####..",
      ".###....",
      ".#......",
      "........",
    ]),
  );
  out.set(
    13,
    drawn([
      "........",
      "..#.....",
      "..###...",
      "..#####.",
      "..#####.",
      "..###...",
      "..#.....",
      "........",
    ]),
  );
  out.set(
    29,
    drawn([
      "........",
      "....#...",
      "....#...",
      "....####",
      "....####",
      "....#...",
      "....#...",
      "........",
    ]),
  );
  out.set(
    30,
    drawn([
      "........",
      "........",
      "........",
      "########",
      "########",
      "........",
      "........",
      "........",
    ]),
  );
  out.set(
    31,
    drawn([
      "........",
      "...#....",
      "...#....",
      "####....",
      "####....",
      "...#....",
      "...#....",
      "........",
    ]),
  );
  return out;
}

/** The menu slider's four pieces, 128-131 */
function slider(): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  out.set(
    128,
    drawn([
      "........",
      ".....#..",
      ".....#..",
      ".....###",
      ".....###",
      ".....#..",
      ".....#..",
      "........",
    ]),
  );
  out.set(
    129,
    drawn([
      "........",
      "........",
      "........",
      "########",
      "########",
      "........",
      "........",
      "........",
    ]),
  );
  out.set(
    130,
    drawn([
      "........",
      "..#.....",
      "..#.....",
      "###.....",
      "###.....",
      "..#.....",
      "..#.....",
      "........",
    ]),
  );
  out.set(
    131,
    drawn([
      "........",
      "..####..",
      ".######.",
      ".######.",
      ".######.",
      ".######.",
      "..####..",
      "........",
    ]),
  );
  return out;
}

/**
 * Builds the 16384-byte conchars lump from parsed glyph source
 * (Glyphs_Parse): exactly the printable ASCII codes 0x20-0x7e. Throws on a
 * missing or extra code.
 */
export function Conchars_Build(glyphs: Glyphs): Uint8Array {
  checkGlyphs(glyphs);

  // bit grids of the first half
  const first = new Map<number, Uint8Array>(glyphs);
  const drawnSpecials = specials();
  for (const [code, bits] of drawnSpecials) first.set(code, bits);
  first.set(10, new Uint8Array(CELL * CELL)); // the cursor's off state
  first.set(16, Glyphs_Get(glyphs, 0x5b)); // brackets
  first.set(17, Glyphs_Get(glyphs, 0x5d));
  for (let d = 0; d < 10; d++) first.set(18 + d, Glyphs_Get(glyphs, 0x30 + d));

  const out = new Uint8Array(SIDE * SIDE);
  const put = (code: number, cell: Uint8Array, ink: number, shadow: number) => {
    const ox = (code & 15) * CELL;
    const oy = (code >> 4) * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const v = cell[y * CELL + x];
        if (v === 0) continue;
        out[(oy + y) * SIDE + ox + x] = v === 1 ? ink : shadow;
      }
    }
  };

  for (const [code, bits] of first) {
    // the block and the separator bar stand on their own, with no shadow
    const flat = code === 11 || (code >= 29 && code <= 31);
    const cell = flat ? bits : inked(bits);
    if (code >= 18 && code <= 27) put(code, cell, GOLD_INK, GOLD_SHADOW);
    else put(code, cell, INK, SHADOW);
    // the coloured half: the same glyph, 128 up (the gold digits too)
    if (code >= 4) {
      if (code >= 18 && code <= 27) {
        put(code + 128, cell, GOLD_INK, GOLD_SHADOW);
      } else put(code + 128, cell, COLOUR_INK, COLOUR_SHADOW);
    }
  }

  for (const [code, bits] of slider()) {
    put(code, bits, COLOUR_INK, COLOUR_SHADOW);
  }

  return out;
}
