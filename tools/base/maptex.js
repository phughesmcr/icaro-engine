// Icaro's map textures (web-only tooling): the base maps' floor and wall grid,
// and two tool textures only icaro.wad carries (texture_wad.js), the trigger
// and qbsp's skip. All are 64x64 with Quake's four mip levels, drawn in
// palette indices of LibreQuake's palette in the console's look
// (docs/base-content.md): the blue-grey ramp 32-47, with the brown-orange ramp
// 80-95 for the grid and the trigger's stripes. Every mip level is drawn at its
// own size, not averaged down from the first, so the grid's lines stay one
// pixel wide at 8x8. Plain JavaScript with no Deno or Node API; only + - * /
// and integer hashing (raster.js), so the pak's SHA-256 holds everywhere. None
// of the indices is a fullbright one (224 and up), and the names start with
// none of the characters the engine treats specially (`sky`, `*`, `{`, `+`).

import { Hash2, Image } from "./raster.js";

export const MAPTEX_SIZE = 64;
export const MAPTEX_MIPLEVELS = 4;

/** The floor's name in the maps; the ceiling uses it too */
export const MAPTEX_FLOOR = "icaro_floor";

/** The wall grid's name in the maps */
export const MAPTEX_WALL = "icaro_wall";

/**
 * The trigger texture's name: id's, so maps made for Quake's tools find it.
 * The base maps have no trigger brush, so only icaro.wad has it.
 */
export const MAPTEX_TRIGGER = "trigger";

/**
 * The skip texture's name: qbsp drops faces that have it, and ericw-tools'
 * qbsp warns when no WAD holds it. Only icaro.wad has it.
 */
export const MAPTEX_SKIP = "skip";

/** A light speckle: 1 for one pixel in six, else 0, from a hash of (x, y) */
function speckle(x, y, seed) {
  return Hash2(x, y, seed) % 6 === 0 ? 1 : 0;
}

/** The floor at one size: 2x2 slabs in two shades, dark seams, a lit top edge */
function floorImage(size) {
  const image = new Image(size, size, 36);
  const half = size / 2;
  const seam = size >= 32 ? 2 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const slab = (x >= half ? 1 : 0) + (y >= half ? 1 : 0);
      let c = slab === 1 ? 37 : 35;
      c += speckle(x, y, 11);
      const lx = x % half;
      const ly = y % half;
      if (lx < seam || ly < seam) c = 33; // the seam, on each slab's top left
      else if (lx < seam * 2 || ly < seam * 2) c = 40; // the lit edge inside it
      image.set(x, y, c);
    }
  }
  return image;
}

/** The wall at one size: dark blue-grey panels, an orange-brown grid on them */
function wallImage(size) {
  const image = new Image(size, size, 34);
  const half = size / 2;
  const line = size >= 32 ? 2 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lx = x % half;
      const ly = y % half;
      const onX = lx < line;
      const onY = ly < line;
      let c;
      if (onX && onY) c = 95; // the crossings
      else if (onX || onY) c = 87; // the grid
      else {
        c = 34 + speckle(x, y, 23);
        // a faint inner bevel, one pixel under the grid, on the larger sizes
        if (size >= 32 && (lx === line || ly === line)) c = 38;
      }
      image.set(x, y, c);
    }
  }
  return image;
}

/**
 * A tool texture at one size: diagonal stripes of colour on dark blue-grey, so
 * a tool brush stands out in an editor (the game never draws one)
 */
function stripesImage(size, colour) {
  const image = new Image(size, size, 34);
  const period = size / 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = (x + y) % period;
      let c = 34;
      if (d < period / 2) c = colour; // the stripe
      else if (d === period / 2) c = 33; // its dark edge
      image.set(x, y, c);
    }
  }
  return image;
}

/** The trigger at one size: orange-brown stripes */
function triggerImage(size) {
  return stripesImage(size, 87);
}

/** Skip at one size: light blue-grey stripes */
function skipImage(size) {
  return stripesImage(size, 42);
}

/** The pixels of one texture: its four mip levels, one after the other */
function build(name, draw) {
  const mips = [];
  for (let level = 0; level < MAPTEX_MIPLEVELS; level++) {
    mips.push(draw(MAPTEX_SIZE >> level));
  }
  const pixels = new Uint8Array(
    mips.reduce((n, image) => n + image.data.length, 0),
  );
  let ofs = 0;
  for (const image of mips) {
    pixels.set(image.data, ofs);
    ofs += image.data.length;
  }
  return {
    name: name,
    width: MAPTEX_SIZE,
    height: MAPTEX_SIZE,
    flags: 0,
    pixels: pixels,
    mips: mips,
  };
}

/** The floor texture: { name, width, height, flags, pixels, mips: [ Image ] } */
export function Maptex_Floor() {
  return build(MAPTEX_FLOOR, floorImage);
}

/** The wall grid texture, in the same shape */
export function Maptex_Wall() {
  return build(MAPTEX_WALL, wallImage);
}

/** The trigger texture, in the same shape */
export function Maptex_Trigger() {
  return build(MAPTEX_TRIGGER, triggerImage);
}

/** The skip texture, in the same shape */
export function Maptex_Skip() {
  return build(MAPTEX_SKIP, skipImage);
}
