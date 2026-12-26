// Small deterministic drawing helpers for the base's generated art (web-only
// tooling). Everything is integer or plain IEEE arithmetic (+, -, *, /): no
// sin, cos, pow, exp or sqrt, whose results may differ
// between platforms and V8 versions, so the pak's SHA-256 holds
// everywhere. Images are 8-bit palette indices.

/** Whether a point is inside a shape */
export type Inside = (x: number, y: number) => boolean;

/** The palette index of a pixel */
export type Shade = (x: number, y: number) => number;

/** The index qpics treat as transparent (Quake's 255) */
export const TRANSPARENT = 255;

/** A width x height image of palette indices, filled with one index */
export class Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, fill: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height).fill(fill);
  }

  /** Sets a pixel; coordinates outside the image are ignored */
  set(x: number, y: number, c: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.data[y * this.width + x] = c;
  }

  get(x: number, y: number): number {
    return this.data[y * this.width + x];
  }

  /** Fills x0 <= x < x1, y0 <= y < y1 */
  rect(x0: number, y0: number, x1: number, y1: number, c: number): void {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) this.set(x, y, c);
    }
  }

  /** Fills the w x h rectangle whose top left pixel is (x, y) */
  fill(x: number, y: number, w: number, h: number, c: number): void {
    this.rect(x, y, x + w, y + h, c);
  }

  /**
   * Calls pick(x, y) for every pixel whose centre is inside the shape that
   * inside(px, py) describes (px, py are the pixel centre); pick returns an
   * index, or -1 to leave the pixel alone.
   */
  shape(inside: Inside, pick: Shade): void {
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (inside(x + 0.5, y + 0.5) === false) continue;
        const c = pick(x, y);
        if (c >= 0) this.data[y * this.width + x] = c;
      }
    }
  }
}

/**
 * Draws a mask (one byte per pixel of image, 0 empty): outlines it in 8
 * directions with outline, then colours its pixels shade(x, y).
 */
export function paintMask(
  image: Image,
  mask: Uint8Array,
  outline: number,
  shade: Shade,
): void {
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (mask[y * image.width + x] === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height) {
            continue;
          }
          if (mask[ny * image.width + nx] === 0) image.set(nx, ny, outline);
        }
      }
    }
  }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (mask[y * image.width + x] !== 0) image.set(x, y, shade(x, y));
    }
  }
}

/** True when (x, y) is inside the circle at (cx, cy) of radius r */
export function inCircle(
  x: number,
  y: number,
  cx: number,
  cy: number,
  r: number,
): boolean {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Even-odd point in polygon; pts is [x0, y0, x1, y1, ...]. Uses only
 * comparisons, subtraction, multiplication and division.
 */
export function inPolygon(
  x: number,
  y: number,
  pts: readonly number[],
): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1];
    const xj = pts[j * 2], yj = pts[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** An integer hash of a position and a seed, 0 to 2^32 - 1 */
export function Hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^
    Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 4x4 ordered-dither thresholds, 0 to 15 */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Picks between two palette indices lo and hi for a fraction t16 (0 to 16) of
 * hi, with ordered dithering at (x, y).
 */
export function Dither(
  x: number,
  y: number,
  lo: number,
  hi: number,
  t16: number,
): number {
  return BAYER4[(y & 3) * 4 + (x & 3)] < t16 ? hi : lo;
}

/** A qpic lump: int32 width, int32 height (little-endian), then the indices */
export function Qpic_Make(image: Image): Uint8Array {
  const out = new Uint8Array(8 + image.data.length);
  const view = new DataView(out.buffer);
  view.setInt32(0, image.width, true);
  view.setInt32(4, image.height, true);
  out.set(image.data, 8);
  return out;
}
