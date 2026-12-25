/**
 * The figures of a picture compare (compare.ts): two PNGs, as a session's shot
 * writes them, pixel by pixel. Pure, so it needs no browser; runs under Deno
 * and Node. Web-only: no C counterpart.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

// the predictor of PNG filter 4
function paeth(left: number, up: number, corner: number): number {
  const p = left + up - corner;
  const a = Math.abs(p - left);
  const b = Math.abs(p - up);
  const c = Math.abs(p - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}

/** A decoded picture: 3 bytes a pixel, in rows from the top */
export interface DevPicture {
  width: number;
  height: number;
  rgb: Uint8Array;
}

/** How two pictures differ (Dev_DiffImages) */
export interface DevDiff {
  /** % of pixels that differ at all */
  any: number;
  /** % that differ by more than the threshold */
  over: number;
  /** the mean difference over every channel of every pixel */
  mean: number;
  /** the largest difference */
  max: number;
  /** around the pixels over the threshold, inclusive, or null */
  box: [left: number, top: number, right: number, bottom: number] | null;
  /**
   * RGB: a's picture dimmed to grey, with the pixels over the threshold in
   * magenta and the others that differ in yellow
   */
  image: Uint8Array;
}

/**
 * Decodes an 8-bit RGB or RGBA PNG, not interlaced (what Chromium's
 * screenshots and tools/formats/png.js are). Alpha is dropped: a shot is opaque. Throws on any other PNG.
 */
export async function Dev_DecodePng(bytes: Uint8Array): Promise<DevPicture> {
  if (SIGNATURE.some((byte, i) => bytes[i] !== byte)) {
    throw new Error("not a PNG");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let pos = SIGNATURE.length; pos + 8 <= bytes.length;) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const [depth, colour, , , interlace] = data.subarray(8);
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
        throw new Error("only 8-bit RGB or RGBA PNGs, not interlaced");
      }
      channels = colour === 2 ? 3 : 4;
    } else if (type === "IDAT") {
      parts.push(new Uint8Array(data));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + length;
  }
  if (channels === 0 || parts.length === 0) {
    throw new Error("a PNG with no picture");
  }

  const stream = new Blob(parts).stream().pipeThrough(
    new DecompressionStream("deflate"),
  );
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) {
    throw new Error("a PNG cut short");
  }

  // each row is a filter byte, then its bytes as differences from a predictor
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error("a PNG with filter " + filter);
    const from = y * (stride + 1) + 1;
    const at = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[at + x - channels] : 0;
      const up = y > 0 ? pixels[at + x - stride] : 0;
      const corner = x >= channels && y > 0 ?
        pixels[at + x - stride - channels] :
        0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, corner);
      pixels[at + x] = raw[from + x] + predicted; // wraps at 256
    }
  }

  if (channels === 3) return { width, height, rgb: pixels };
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < pixels.length; i += 4, o += 3) {
    rgb[o] = pixels[i];
    rgb[o + 1] = pixels[i + 1];
    rgb[o + 2] = pixels[i + 2];
  }
  return { width, height, rgb };
}

/**
 * Compares two decoded pictures of one size. A pixel's difference is its
 * largest in any channel, in levels (0 to 255).
 */
export function Dev_DiffImages(
  a: DevPicture,
  b: DevPicture,
  threshold = 0,
): DevDiff {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error("the pictures differ in size");
  }
  const count = a.width * a.height;
  const image = new Uint8Array(count * 3);
  let any = 0;
  let over = 0;
  let sum = 0;
  let max = 0;
  let left = a.width;
  let top = a.height;
  let right = -1;
  let bottom = -1;
  for (let i = 0, o = 0; i < count; i++, o += 3) {
    let most = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.rgb[o + c] - b.rgb[o + c]);
      sum += d;
      if (d > most) most = d;
    }
    if (most > max) max = most;
    if (most > 0) any++;
    if (most > threshold) {
      over++;
      const x = i % a.width;
      const y = (i - x) / a.width;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      image[o] = 255;
      image[o + 2] = 255;
    } else if (most > 0) {
      image[o] = 255;
      image[o + 1] = 255;
    } else {
      const grey = (a.rgb[o] + a.rgb[o + 1] + a.rgb[o + 2]) / 12;
      image[o] = image[o + 1] = image[o + 2] = grey;
    }
  }
  return {
    any: 100 * any / count,
    over: 100 * over / count,
    mean: sum / (count * 3),
    max,
    box: over === 0 ? null : [left, top, right, bottom],
    image,
  };
}

/**
 * Whether a compare's figures are no worse than the floor's, which are those
 * of one build captured twice
 */
export function Dev_WithinFloor(
  figures: Pick<DevDiff, "any" | "mean" | "max">,
  floor: Pick<DevDiff, "any" | "mean" | "max">,
): boolean {
  return figures.max <= floor.max && figures.any <= floor.any &&
    figures.mean <= floor.mean;
}
