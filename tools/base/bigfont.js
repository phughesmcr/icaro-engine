// The base's large font (web-only tooling): the menu titles, menu rows,
// screen pics, intermission pics and HUD digits are text set from the console
// font's own glyphs (base/fonts/small.glyphs) scaled by an integer, with a
// proportional advance, a one-pixel outline and a top-to-bottom colour ramp.
// There is no large-font lump: the engine draws these as pics, so the text is
// baked into them here. Plain JavaScript with no Deno or Node API; integer
// arithmetic only, so the pak's pinned SHA-256 holds on every platform.

import { Image, TRANSPARENT } from "./raster.js";

/** The space's width, in glyph columns, and the gap between glyphs */
const SPACE_COLUMNS = 3;
const GAP_COLUMNS = 1;

const boundsCache = new WeakMap();

/** [first, last] columns that hold ink, or null for a blank glyph */
function glyphBounds(glyphs, code) {
  let cache = boundsCache.get(glyphs);
  if (cache === undefined) {
    cache = new Map();
    boundsCache.set(glyphs, cache);
  }
  let bounds = cache.get(code);
  if (bounds !== undefined) return bounds;
  const bits = glyphs.get(code);
  if (bits === undefined) {
    throw new Error("bigfont: no glyph for character code " + code);
  }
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
export function Text_Width(glyphs, text, scale) {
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
  image,
  glyphs,
  text,
  x,
  y,
  scale,
  ramp,
  outline,
  bold,
) {
  const mask = new Uint8Array(image.width * image.height);
  const mark = (px, py) => {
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
    const bits = glyphs.get(code);
    for (let gy = 0; gy < 8; gy++) {
      for (let gx = b[0]; gx <= b[1]; gx++) {
        if (bits[gy * 8 + gx] === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = cx + (gx - b[0]) * scale + sx;
            const py = y + gy * scale + sy;
            mark(px, py);
            if (bold === true) mark(px + 1, py);
          }
        }
      }
    }
    cx += (b[1] - b[0] + 1 + GAP_COLUMNS) * scale;
  }

  for (let py = 0; py < image.height; py++) {
    for (let px = 0; px < image.width; px++) {
      if (mask[py * image.width + px] === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          const ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height) {
            continue;
          }
          if (mask[ny * image.width + nx] === 0) image.set(nx, ny, outline);
        }
      }
    }
  }
  for (let py = 0; py < image.height; py++) {
    for (let px = 0; px < image.width; px++) {
      if (mask[py * image.width + px] === 0) continue;
      let row = Math.floor((py - y) * ramp.length / (8 * scale));
      if (row < 0) row = 0;
      if (row >= ramp.length) row = ramp.length - 1;
      image.set(px, py, ramp[row]);
    }
  }
  return Text_Width(glyphs, text, scale);
}

/**
 * A transparent width x height picture of lines of text, one per pitch pixels
 * down from the top (the first line's ink starts y0 down). o: { scale, ramp,
 * outline, center (true to centre each line, else x0 from the left), x0, y0,
 * bold }.
 */
export function Text_Pic(glyphs, lines, width, height, pitch, o) {
  const image = new Image(width, height, TRANSPARENT);
  for (let i = 0; i < lines.length; i++) {
    const w = Text_Width(glyphs, lines[i], o.scale);
    const x = o.center === true ? Math.floor((width - w) / 2) : o.x0;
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
