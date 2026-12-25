// Icaro's map textures (web-only tooling): the base maps' floor and wall grid,
// and the rest of the set that only icaro.wad carries (texture_wad.ts), for
// maps made in an editor: more surfaces, liquids, a sky and the tool textures.
// Each has Quake's four mip levels, drawn in palette indices of Quake's palette
// in the console's look (docs/wiki/base-content.md): the blue-grey ramp 32-47 and
// the brown-orange ramp 80-95 first, other ramps where a surface has to read
// differently. Every mip level is drawn at its own size, not averaged down from
// the first, so the grid's lines stay one pixel wide at 8x8. Plain TypeScript
// with no Deno or Node API; only + - * / and integer hashing (raster.ts), so
// the pak's SHA-256 holds everywhere.
//
// Names that start with `*`, `sky` or `+` are the ones the engine and qbsp
// treat specially, and indices from 224 up are fullbright: only the lava, the
// teleporter, the light panel and the pressed button use those.

import { Dither, Hash2, Image, type Shade } from "./raster.ts";

export const MAPTEX_SIZE = 64;
export const MAPTEX_MIPLEVELS = 4;

/** A texture with its four mip levels: as images, and one after the other */
export interface MapTexture {
  name: string;
  width: number;
  height: number;
  /** Its texinfo flags in a map */
  flags: number;
  pixels: Uint8Array;
  mips: Image[];
}

/** The floor's name in the maps; the ceiling uses it too */
export const MAPTEX_FLOOR = "icaro_floor";

/** The wall grid's name in the maps */
export const MAPTEX_WALL = "icaro_wall";

/** A light speckle: 1 for one pixel in six, else 0, from a hash of (x, y) */
function speckle(x: number, y: number, seed: number): number {
  return Hash2(x, y, seed) % 6 === 0 ? 1 : 0;
}

/** The floor at one size: 2x2 slabs in two shades, dark seams, a lit top edge */
function floorImage(size: number): Image {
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
function wallImage(size: number): Image {
  const image = new Image(size, size, 34);
  const half = size / 2;
  const line = size >= 32 ? 2 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lx = x % half;
      const ly = y % half;
      const onX = lx < line;
      const onY = ly < line;
      let c: number;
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
function stripesImage(size: number, colour: number): Image {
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

/** A level from 0 to 1 as an index between from and to (either way), dithered */
function shade(
  x: number,
  y: number,
  level: number,
  from: number,
  to: number,
): number {
  const steps = Math.abs(to - from);
  const at = Math.min(Math.max(level, 0), 1) * steps;
  const whole = Math.min(Math.floor(at), steps - 1);
  const dir = to > from ? 1 : -1;
  const lo = from + whole * dir;
  return Dither(x, y, lo, lo + dir, Math.floor((at - whole) * 16));
}

/**
 * Smooth noise, 0 to 1, at pixel (x, y) of a square of size pixels, from a
 * grid of cells x cells hashed values that wraps, so the square tiles
 */
function noise(
  x: number,
  y: number,
  size: number,
  cells: number,
  seed: number,
): number {
  const gx = x * cells / size;
  const gy = y * cells / size;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (cx: number, cy: number) =>
    Hash2(cx % cells, cy % cells, seed) % 1024 / 1023;
  const top = at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx;
  const low = at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx;
  return top * (1 - sy) + low * sy;
}

/** Two octaves of noise, 0 to 1 */
function clouds(
  x: number,
  y: number,
  size: number,
  cells: number,
  seed: number,
): number {
  return noise(x, y, size, cells, seed) * 0.65 +
    noise(x, y, size, cells * 2, seed + 1) * 0.35;
}

/** Bright, thin, wandering lines where clouds crosses its middle, 0 to 1 */
function veins(
  x: number,
  y: number,
  size: number,
  cells: number,
  seed: number,
): number {
  return 1 - Math.min(Math.abs(clouds(x, y, size, cells, seed) - 0.5) * 5, 1);
}

/** A square image whose pixels pick(x, y) gives */
function paint(size: number, pick: Shade): Image {
  const image = new Image(size, size, 0);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) image.set(x, y, pick(x, y));
  }
  return image;
}

/** Water: dark blue under a net of lighter lines */
function waterImage(size: number): Image {
  return paint(size, (x, y) => {
    const v = veins(x, y, size, 4, 31);
    return v > 0.85 ? 41 : shade(x, y, v, 221, 216);
  });
}

/** Slime: olive, in soft blobs with a paler scum on some */
function slimeImage(size: number): Image {
  return paint(size, (x, y) => {
    const v = clouds(x, y, size, 5, 41);
    return v > 0.74 ? 178 : shade(x, y, (v - 0.2) * 1.8, 51, 62);
  });
}

/** Lava: dark crust with glowing cracks, all fullbright */
function lavaImage(size: number): Image {
  return paint(size, (x, y) => {
    const v = veins(x, y, size, 4, 53);
    return shade(x, y, v * v * 0.8 + noise(x, y, size, 8, 54) * 0.2, 225, 237);
  });
}

/** Teleporter: a purple haze with pale blue sparks */
function teleImage(size: number): Image {
  return paint(size, (x, y) => {
    if (Hash2(x, y, 61) % 90 === 0) return 245;
    return shade(x, y, veins(x, y, size, 3, 62), 157, 147);
  });
}

/**
 * The sky: two squares side by side, as the engine scrolls them. On the left
 * the near clouds, where index 0 is clear; on the right the far sky, a dark
 * blue-grey with a few stars.
 */
function skyImage(size: number): Image {
  const image = new Image(size * 2, size, 0);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const near = clouds(x, y, size, 4, 71) - 0.5;
      if (near > 0) image.set(x, y, shade(x, y, near * 3, 35, 41));
      const star = Hash2(x, y, 72) % 300 === 0;
      const far = shade(x, y, clouds(x, y, size, 3, 73), 32, 36);
      image.set(size + x, y, star ? 44 : far);
    }
  }
  return image;
}

/**
 * A box with a one pixel bevel, in 64ths of the image: light on its top and
 * left, dark on its bottom and right. Swap the two for a sunken one.
 */
function box(
  image: Image,
  left: number,
  top: number,
  right: number,
  bottom: number,
  face: number,
  light: number,
  dark: number,
): void {
  const at = (n: number) => Math.floor(n * image.width / 64);
  const x0 = at(left), y0 = at(top), x1 = at(right), y1 = at(bottom);
  if (x1 - x0 < 3) { // no room for a bevel, in the smallest mips
    image.rect(x0, y0, x1, y1, face);
    return;
  }
  image.rect(x0, y0, x1, y1, dark);
  image.rect(x0, y0, x1 - 1, y1 - 1, light);
  image.rect(x0 + 1, y0 + 1, x1 - 1, y1 - 1, face);
}

/** The second wall: brown bricks, each course set half a brick along */
function wall2Image(size: number): Image {
  const course = size / 4;
  const brick = size / 2;
  return paint(size, (x, y) => {
    const row = Math.floor(y / course);
    const along = (x + (row % 2) * (brick / 2)) % size;
    const lx = along % brick;
    const ly = y % course;
    if (lx === 0 || ly === 0) return 113; // the mortar
    if (size >= 32 && (lx === 1 || ly === 1)) return 118; // the lit edge
    const tone = Hash2(Math.floor(along / brick), row, 81) % 2;
    return 115 + tone + speckle(x, y, 82);
  });
}

/** The second floor: small brown tiles in two shades, like a chessboard */
function floor2Image(size: number): Image {
  const tile = size / 4;
  return paint(size, (x, y) => {
    if (x % tile === 0 || y % tile === 0) return 113;
    const odd = (Math.floor(x / tile) + Math.floor(y / tile)) % 2;
    return (odd === 1 ? 118 : 115) + speckle(x, y, 83);
  });
}

/** Grey metal for lifts and trims: a streaked plate with a rivet per corner */
function metalImage(size: number): Image {
  const image = new Image(size, size, 5);
  box(image, 0, 0, 64, 64, 5, 8, 2);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      image.set(x, y, 5 + Hash2(x >> 3, y, 91) % 2);
    }
  }
  if (size >= 32) {
    for (const x of [6, 54]) {
      for (const y of [6, 54]) box(image, x, y, x + 4, y + 4, 9, 11, 2);
    }
  }
  return image;
}

/** A door: a light blue-grey slab, two sunken panels, an orange band between */
function doorImage(size: number): Image {
  const image = new Image(size, size, 39);
  box(image, 0, 0, 64, 64, 39, 43, 33);
  box(image, 8, 6, 56, 24, 36, 33, 42);
  box(image, 8, 40, 56, 58, 36, 33, 42);
  const band = Math.floor(size * 28 / 64);
  for (let y = band; y < band + size / 8; y++) {
    for (let x = 1; x < size - 1; x++) {
      image.set(x, y, (x + y) % (size / 4) < size / 8 ? 93 : 33);
    }
  }
  return image;
}

/** A button: an orange square raised from a metal plate */
function buttonImage(size: number): Image {
  const image = new Image(size, size, 5);
  box(image, 0, 0, 64, 64, 5, 8, 2);
  box(image, 14, 14, 50, 50, 93, 95, 85);
  return image;
}

/** The same button pressed: sunken, and lit pale blue */
function buttonPressedImage(size: number): Image {
  const image = new Image(size, size, 5);
  box(image, 0, 0, 64, 64, 5, 8, 2);
  box(image, 14, 14, 50, 50, 244, 2, 8);
  return image;
}

/** A light panel: two pale tubes that glow in the dark, in a blue-grey frame */
function lightImage(size: number): Image {
  const image = new Image(size, size, 37);
  box(image, 0, 0, 64, 64, 37, 41, 33);
  for (const top of [8, 36]) {
    box(image, 8, top, 56, top + 20, 245, 244, 244);
    if (size >= 32) box(image, 12, top + 6, 52, top + 14, 254, 246, 246);
  }
  return image;
}

/** The sign for a trigger_invite: a person, and an orange plus */
function inviteImage(size: number): Image {
  const image = new Image(size, size, 36);
  box(image, 0, 0, 64, 64, 36, 43, 33);
  box(image, 14, 12, 26, 24, 43, 46, 39); // the head
  box(image, 8, 28, 32, 54, 43, 46, 39); // and shoulders
  const at = (n: number) => Math.floor(n * size / 64);
  image.rect(at(36), at(30), at(58), at(36), 93);
  image.rect(at(44), at(22), at(50), at(44), 93);
  return image;
}

/** The pixels of one texture: its four mip levels, one after the other */
function build(
  name: string,
  draw: (size: number) => Image,
  height = MAPTEX_SIZE,
): MapTexture {
  const mips: Image[] = [];
  for (let level = 0; level < MAPTEX_MIPLEVELS; level++) {
    mips.push(draw(height >> level));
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
    width: mips[0].width,
    height: mips[0].height,
    flags: 0,
    pixels: pixels,
    mips: mips,
  };
}

/** The floor texture */
export function Maptex_Floor(): MapTexture {
  return build(MAPTEX_FLOOR, floorImage);
}

/** The wall grid texture */
export function Maptex_Wall(): MapTexture {
  return build(MAPTEX_WALL, wallImage);
}

/**
 * Every texture. The liquids are 64x64 because the engine
 * repeats them every 64 units whatever their size. The tool textures have id's
 * names, so maps made for Quake's tools find them: qbsp drops the faces that
 * have skip or clip, and the game hides a trigger.
 */
export function Maptex_All(): MapTexture[] {
  return [
    Maptex_Floor(),
    build("icaro_floor2", floor2Image),
    Maptex_Wall(),
    build("icaro_wall2", wall2Image),
    build("icaro_metal", metalImage),
    build("icaro_door", doorImage),
    build("icaro_light", lightImage),
    build("icaro_invite", inviteImage),
    // a button's two looks: the engine shows +a while its frame is 1
    build("+0icaro_button", buttonImage, 32),
    build("+aicaro_button", buttonPressedImage, 32),
    build("*water", waterImage),
    build("*slime", slimeImage),
    build("*lava", lavaImage),
    build("*tele", teleImage),
    build("sky_icaro", skyImage, 128),
    build("trigger", (size) => stripesImage(size, 87)), // orange-brown
    build("skip", (size) => stripesImage(size, 42)), // light blue-grey
    build("clip", (size) => stripesImage(size, 74)), // red
  ];
}
