// A minimal PNG writer (web-only tooling). Png_Encode, for
// looking at the base's art (not part of a pak), takes its zlib stream from
// CompressionStream("deflate"), which Deno, Node and browsers have.
// Png_EncodeStored, for the engine pak's pictures, writes it itself, stored,
// so the bytes are the same on every platform; Png_EncodeIndexed, for the
// launcher's art, compresses with deflate.ts, which is too.

import { Deflate_Zlib } from "./deflate.ts";

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** The chunks written here */
type ChunkType = "IHDR" | "PLTE" | "IDAT" | "IEND";

/** The colour types written here: RGB, palette indices and RGBA */
type ColourType = 2 | 3 | 6;

function chunk(type: ChunkType, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(
    new CompressionStream("deflate"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A zlib stream of bytes in stored (uncompressed) deflate blocks */
function store(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const blocks = Math.max(1, Math.ceil(bytes.length / 0xffff));
  const out = new Uint8Array(2 + blocks * 5 + bytes.length + 4);
  const view = new DataView(out.buffer);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  for (let i = 0; i < blocks; i++) {
    const part = bytes.subarray(i * 0xffff, (i + 1) * 0xffff);
    out[pos] = i === blocks - 1 ? 1 : 0; // BFINAL, BTYPE 0
    view.setUint16(pos + 1, part.length, true);
    view.setUint16(pos + 3, ~part.length & 0xffff, true);
    out.set(part, pos + 5);
    pos += 5 + part.length;
  }
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  view.setUint32(pos, ((b << 16) | a) >>> 0); // Adler-32
  return out;
}

/** The pixel rows, each after a filter byte: none */
function scanlines(
  height: number,
  rowBytes: number,
  pixels: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(
      pixels.subarray(y * rowBytes, (y + 1) * rowBytes),
      y * (rowBytes + 1) + 1,
    );
  }
  return raw;
}

/**
 * An 8-bit PNG of colour type, its image data the zlib stream idat; plte is
 * colour type 3's palette.
 */
function png(
  width: number,
  height: number,
  colourType: ColourType,
  idat: Uint8Array,
  plte: Uint8Array | null = null,
): Uint8Array<ArrayBuffer> {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colourType;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    ...(plte === null ? [] : [chunk("PLTE", plte)]),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Encodes width x height 8-bit RGBA pixels (4 bytes each) as an uncompressed
 * PNG, deterministically.
 */
export function Png_EncodeStored(
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return png(width, height, 6, store(scanlines(height, width * 4, rgba)));
}

/**
 * Encodes width x height palette indices (a byte each) as a compressed PNG,
 * deterministically. palette is 3 bytes of RGB for each index used.
 */
export function Png_EncodeIndexed(
  width: number,
  height: number,
  indices: Uint8Array,
  palette: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const idat = Deflate_Zlib(scanlines(height, width, indices));
  return png(width, height, 3, idat, palette);
}

/** Encodes width x height 8-bit RGB pixels (3 bytes each) as a PNG */
export async function Png_Encode(
  width: number,
  height: number,
  rgb: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const idat = await deflate(scanlines(height, width * 3, rgb));
  return png(width, height, 2, idat); // colour type: RGB
}

/**
 * Turns palette indices into RGB, each pixel repeated scale x scale times.
 * palette is the 768-byte lump. Pixels equal to transparent (an index, or -1
 * for none) show as the background colour bg (red, green and blue).
 */
export function Png_Expand(
  width: number,
  height: number,
  indices: Uint8Array,
  palette: Uint8Array,
  scale: number,
  transparent: number,
  bg: readonly [number, number, number],
): Uint8Array<ArrayBuffer> {
  const w = width * scale;
  const out = new Uint8Array(w * height * scale * 3);
  for (let y = 0; y < height * scale; y++) {
    for (let x = 0; x < w; x++) {
      const i = indices[Math.floor(y / scale) * width + Math.floor(x / scale)];
      const o = (y * w + x) * 3;
      if (i === transparent) {
        out[o] = bg[0];
        out[o + 1] = bg[1];
        out[o + 2] = bg[2];
      } else {
        out[o] = palette[i * 3];
        out[o + 1] = palette[i * 3 + 1];
        out[o + 2] = palette[i * 3 + 2];
      }
    }
  }
  return out;
}
