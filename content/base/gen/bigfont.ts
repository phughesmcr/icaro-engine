// The base's large font (web-only tooling): the menu titles, menu rows,
// screen pics, intermission pics and HUD digits are text set from the console
// font's own glyphs (content/base/fonts/small.glyphs) scaled by an integer, with a
// proportional advance, a one-pixel outline and a top-to-bottom colour ramp.
// There is no large-font lump: the engine draws these as pics, so the text is
// baked into them here. Plain TypeScript with no Deno or Node API; integer
// arithmetic only, so the pak's SHA-256 holds on every platform.

import { type Glyphs, Glyphs_Get } from "./glyphs.ts";
import { Image, paintMask, TRANSPARENT } from "./raster.ts";

/** How Text_Pic sets its lines */
type TextStyle =
  & {
    scale: number;
    ramp: readonly number[];
    outline: number;
    /** How far down the first line's ink starts */
    y0: number;
    /** Widens the ink by one pixel to the right */
    bold?: boolean;
  }
  & (
    | { center: true }
    | {
      center: false;
      /** Where each line starts, from the left */
      x0: number;
    }
  );

/** The space's width, in glyph columns, and the gap between glyphs */
const SPACE_COLUMNS = 3;
const GAP_COLUMNS = 1;

/** A glyph's first and last inked columns; null when it has no ink */
type Bounds = readonly [first: number, last: number] | null;

const boundsCache = new WeakMap<Glyphs, Map<number, Bounds>>();

function glyphBounds(glyphs: Glyphs, code: number): Bounds {
  let cache = boundsCache.get(glyphs);
  if (cache === undefined) {
    cache = new Map();
    boundsCache.set(glyphs, cache);
  }
  let bounds = cache.get(code);
  if (bounds !== undefined) return bounds;
  const bits = Glyphs_Get(glyphs, code);
  let first = 8;
  let last = -1;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (bits[y * 8 + x] === 0) continue;
      if (x < first) first = x;
      if (x > last) last = x;
    }
  }
  bounds = last < 0 ? null : [first, last];
  cache.set(code, bounds);
  return bounds;
}

/** The width in pixels of text at a scale, without the outline */
export function Text_Width(
  glyphs: Glyphs,
  text: string,
  scale: number,
): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const b = glyphBounds(glyphs, text.charCodeAt(i));
    const columns = b === null ? SPACE_COLUMNS : b[1] - b[0] + 1;
    w += (columns + GAP_COLUMNS) * scale;
  }
  return w === 0 ? 0 : w - GAP_COLUMNS * scale;
}

/**
 * Draws text with its top left ink corner at (x, y): scale pixels per glyph
 * pixel, a ramp of palette indices from the top of the glyph cell (8 rows) to
 * its bottom, and an outline colour one pixel around the ink. bold widens the
 * ink by one pixel to the right. Returns the width drawn.
 */
export function Text_Draw(
  image: Image,
  glyphs: Glyphs,
  text: string,
  x: number,
  y: number,
  scale: number,
  ramp: readonly number[],
  outline: number,
  bold = false,
): number {
  const mask = new Uint8Array(image.width * image.height);
  const mark = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= image.width || py >= image.height) return;
    mask[py * image.width + px] = 1;
  };
  let cx = x;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const b = glyphBounds(glyphs, code);
    if (b === null) {
      cx += (SPACE_COLUMNS + GAP_COLUMNS) * scale;
      continue;
    }
    const bits = Glyphs_Get(glyphs, code);
    for (let gy = 0; gy < 8; gy++) {
      for (let gx = b[0]; gx <= b[1]; gx++) {
        if (bits[gy * 8 + gx] === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = cx + (gx - b[0]) * scale + sx;
            const py = y + gy * scale + sy;
            mark(px, py);
            if (bold) mark(px + 1, py);
          }
        }
      }
    }
    cx += (b[1] - b[0] + 1 + GAP_COLUMNS) * scale;
  }

  paintMask(image, mask, outline, (_px, py) => {
    let row = Math.floor((py - y) * ramp.length / (8 * scale));
    if (row < 0) row = 0;
    if (row >= ramp.length) row = ramp.length - 1;
    return ramp[row];
  });
  return Text_Width(glyphs, text, scale);
}

/**
 * A transparent width x height picture of lines of text, one per pitch pixels
 * down from the top.
 */
export function Text_Pic(
  glyphs: Glyphs,
  lines: readonly string[],
  width: number,
  height: number,
  pitch: number,
  o: TextStyle,
): Image {
  const image = new Image(width, height, TRANSPARENT);
  for (let i = 0; i < lines.length; i++) {
    const w = Text_Width(glyphs, lines[i], o.scale);
    const x = o.center ? Math.floor((width - w) / 2) : o.x0;
    Text_Draw(
      image,
      glyphs,
      lines[i],
      x,
      o.y0 + i * pitch,
      o.scale,
      o.ramp,
      o.outline,
      o.bold,
    );
  }
  return image;
}
