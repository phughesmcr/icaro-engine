/**
 * External image decoding (`.tga` and `.pcx` in JS, `.png`/`.jpg`/`.jpeg` via
 * browser bitmap decoding or an injected decoder) and transparent-edge colour
 * bleeding (`TexMgr_AlphaEdgeFix`). External textures, skyboxes and particle
 * textures are found with `Image_FindExternal` and read with
 * `Image_LoadExternal`. `.dds` and `.lmp` are not looked for.
 *
 * Origin: QuakeSpasm Quake/image.c; Ironwail Quake/image.c; QuakeSpasm Quake/gl_texmgr.c; Ironwail Quake/gl_texmgr.c
 *
 * @module
 */

import { conPrintf } from "../common/common.ts";
import { COM_EnsureFile, COM_FileExists, COM_FindFile } from "../pak/pak.ts";
import { COM_ErrorMessage } from "../pak/pak_format.ts";

/**
 * The part of a browser's `OffscreenCanvasRenderingContext2D` used here.
 * Deno's lib types `OffscreenCanvas`'s `"2d"` context as `null` (Deno has none).
 */
interface ImageCtx2D {
  drawImage(image: ImageBitmap, dx: number, dy: number): void;
  getImageData(
    sx: number,
    sy: number,
    sw: number,
    sh: number,
  ): { data: Uint8ClampedArray };
}

/** Whether `ctx` is a browser's 2D context (see `ImageCtx2D`). */
function isCtx2D(ctx: unknown): ctx is ImageCtx2D {
  return typeof ctx === "object" && ctx !== null && "drawImage" in ctx &&
    "getImageData" in ctx;
}

/** Supported TGA image type codes decoded by `Image_LoadTGA`. */
type TgaImageType = 1 | 2 | 3 | 10;

/** A decoded image with top-row-first RGBA pixel data. */
export interface image_t {
  /** Tightly packed RGBA bytes (`width * height * 4`), top row first. */
  data: Uint8Array;
  /** Image width in pixels. */
  width: number;
  /** Image height in pixels. */
  height: number;
}

/**
 * Async decoder for non-TGA external images (`.png`, `.jpg`), returning
 * decoded top-down RGBA pixel data or `null` when decoding fails or is
 * unavailable in the current runtime.
 */
export type ImageDecoderFn = (
  buf: Uint8Array,
  mimeType: string,
  filename: string,
) => Promise<image_t | null>;

// External textures (mod_brush.ts Mod_LoadTextures, mod_alias.ts skins,
// through gl_model_upload.ts glLoadExternalTexture)

/**
 * Ironwail's search order (`.png`, `.tga`, `.jpg`, then `.pcx`; QuakeSpasm has
 * only `.tga` then `.pcx`), with Quakespasm-Spiked's `.jpeg`.
 * @see Ironwail Quake/image.c Image_LoadImage
 */
export const IMAGE_EXTENSIONS: readonly string[] = [
  ".png",
  ".tga",
  ".jpg",
  ".jpeg",
  ".pcx",
];

/**
 * Quakespasm-Spiked's order, for what only it loads (particle textures). It
 * has `.dds` first, which is not read here.
 * @see Quakespasm-Spiked Quake/image.c Image_LoadImage
 */
export const QSS_IMAGE_EXTENSIONS: readonly string[] = [
  ".tga",
  ".png",
  ".jpeg",
  ".jpg",
  ".pcx",
];

/**
 * Returns the first of `<name>` with one of `extensions` present in the
 * pak/virtual search path, or `null` if none exists.
 *
 * Deliberate deviation: Ironwail opens each name in turn; this asks only what
 * the search path already knows (`COM_FileExists`): the paks' directories
 * (the player's own paks too), the game directories' loose files on disk, in
 * the player's storage or in the web server's listing, and the virtual files.
 * It never asks the server for a name, so a map whose textures have no
 * replacement costs no request, and a loose image on a server that gives no
 * listing is not found.
 */
export function Image_FindExternal(
  name: string,
  extensions: readonly string[] = IMAGE_EXTENSIONS,
): string | null {
  for (let i = 0; i < extensions.length; i++) {
    const filename = name + extensions[i];
    if (COM_FileExists(filename) >= 0) {
      return filename;
    }
  }

  return null;
}

/**
 * Fetches (from its pak, if deferred) and decodes `filename`, one returned by
 * `Image_FindExternal`. Resolves to `{ data, width, height }` (RGBA, top row
 * first) or `null`. A `.tga` or `.pcx` is decoded here by `Image_LoadTGA` or
 * `Image_LoadPCX`; `.png` and `.jpg` are passed to `decoder` (defaulting to
 * `Image_DecodeBrowser`, which returns `null` under Deno).
 */
export async function Image_LoadExternal(
  filename: string,
  decoder: ImageDecoderFn = Image_DecodeBrowser,
): Promise<image_t | null> {
  if (await COM_EnsureFile(filename) === false) {
    return null;
  }

  const file = COM_FindFile(filename);
  if (file === null) {
    return null;
  }

  const buf = file.data.subarray(0, file.size);
  if (filename.endsWith(".tga")) {
    return Image_LoadTGA(buf, filename);
  }
  if (filename.endsWith(".pcx")) return Image_LoadPCX(buf, filename);

  return await decoder(
    buf,
    filename.endsWith(".png") ? "image/png" : "image/jpeg",
    filename,
  );
}

/**
 * Not in the C: decodes a `.png` or `.jpg` with `createImageBitmap` and reads
 * its pixels back through an `OffscreenCanvas`. Resolves to
 * `{ data, width, height }` or `null` (with a console message on error), and
 * returns `null` where `createImageBitmap` or `OffscreenCanvas` is absent
 * (Deno). The canvas stores premultiplied colour, so a half-transparent
 * texel's colour may come back off by a step.
 */
async function Image_DecodeBrowser(
  buf: Uint8Array,
  type: string,
  filename: string,
): Promise<image_t | null> {
  if (
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas !== "function"
  ) {
    return null;
  }

  // a Blob takes a view of an ArrayBuffer (a pak's or a fetched file's,
  // never shared memory)
  const ab = buf.buffer;
  if (!(ab instanceof ArrayBuffer)) {
    conPrintf("Couldn't decode " + filename + ": shared memory\n");
    return null;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    const view = new Uint8Array(ab, buf.byteOffset, buf.byteLength);
    bitmap = await createImageBitmap(new Blob([view], { type }), {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none",
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx: unknown = canvas.getContext("2d", { willReadFrequently: true });
    if (!isCtx2D(ctx)) {
      conPrintf("Couldn't decode " + filename + ": no 2d context\n");
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      data: new Uint8Array(pixels.data.buffer),
      width: bitmap.width,
      height: bitmap.height,
    };
  } catch (e) {
    conPrintf(
      "Couldn't decode " + filename + ": " +
        COM_ErrorMessage(e) + "\n",
    );
    return null;
  } finally {
    if (bitmap !== null) bitmap.close();
  }
}

// PCX

const PCX_HEADER_SIZE = 128;
const PCX_PALETTE_SIZE = 768;

/**
 * Reads a version 5, run-length encoded, 8 bit paletted PCX, its palette the
 * file's last 768 bytes. Returns RGBA data top row first, or `null`.
 *
 * Deliberate deviations: C calls `Sys_Error` for a bad file; this warns and
 * returns `null`, as for a targa. A header that asks for more pixels than the
 * file could encode is refused.
 * @see QuakeSpasm Quake/image.c Image_LoadPCX
 */
export function Image_LoadPCX(
  buf: Uint8Array,
  loadfilename = "",
): image_t | null {
  const word = (at: number) => buf[at]! | (buf[at + 1]! << 8);
  if (
    buf.length < PCX_HEADER_SIZE + PCX_PALETTE_SIZE || buf[0] !== 0x0a ||
    buf[1] !== 5 || buf[2] !== 1 || buf[3] !== 8 || buf[65] !== 1
  ) {
    conPrintf(
      "Image_LoadPCX: " + loadfilename + " is not an 8 bit version 5 PCX\n",
    );
    return null;
  }

  const width = word(8) - word(4) + 1;
  const height = word(10) - word(6) + 1;
  const bytesPerLine = word(66);
  // two bytes encode at most 63 pixels
  const most = buf.length * 63;
  if (
    width <= 0 || height <= 0 || width * height > most ||
    bytesPerLine * height > most
  ) {
    conPrintf("Image_LoadPCX: " + loadfilename + " has a bad size\n");
    return null;
  }

  const data = new Uint8Array(width * height * 4);
  const palette = buf.length - PCX_PALETTE_SIZE;
  let at = PCX_HEADER_SIZE;
  for (let y = 0; y < height; y++) {
    // a line may end in a padding byte
    for (let x = 0; x < bytesPerLine;) {
      let readbyte = buf[at++] ?? 0;
      let runlength = 1;
      if (readbyte >= 0xc0) {
        runlength = readbyte & 0x3f;
        readbyte = buf[at++] ?? 0;
      }
      const color = palette + readbyte * 3;
      for (; runlength > 0; runlength--, x++) {
        if (x >= width) continue;
        const p = (y * width + x) * 4;
        data[p] = buf[color]!;
        data[p + 1] = buf[color + 1]!;
        data[p + 2] = buf[color + 2]!;
        data[p + 3] = 255;
      }
    }
  }

  return { data, width, height };
}

// Targa

/**
 * Reads an uncompressed paletted (type 1), truecolor (2), or grayscale (3)
 * targa, or a run-length encoded truecolor targa (10), at 24 or 32 bits per
 * pixel (8-bit for types 1 and 3). Returns `{ data, width, height }` with RGBA
 * data top row first, or `null` on unsupported/malformed headers.
 *
 * Deliberate deviation: QuakeSpasm calls `Sys_Error` for an unsupported targa,
 * which ends the game for a bad skybox face. This warns and returns `null`, as
 * Ironwail (`stb_image`) does. Reads past the end of the file yield `0` rather
 * than C's `EOF`.
 */
export function Image_LoadTGA(
  buf: Uint8Array,
  loadfilename = "",
): image_t | null {
  if (buf.length < 18) {
    conPrintf("Image_LoadTGA: " + loadfilename + " is too short\n");
    return null;
  }

  const id_length = buf[0];
  const colormap_type = buf[1];
  const image_type = buf[2];
  // colormap_index (buf[ 3 ], buf[ 4 ]) is unused, as in QuakeSpasm
  const colormap_length = buf[5] | (buf[6] << 8);
  const colormap_size = buf[7];
  // x_origin, y_origin (buf[ 8 ] to buf[ 11 ]) are unused, as in QuakeSpasm
  const width = buf[12] | (buf[13] << 8);
  const height = buf[14] | (buf[15] << 8);
  const pixel_size = buf[16];
  const attributes = buf[17];

  if (width === 0 || height === 0) {
    conPrintf("Image_LoadTGA: " + loadfilename + " has zero dimensions\n");
    return null;
  }

  let tgaType: TgaImageType;
  if (image_type === 1) {
    if (
      colormap_type !== 1 || pixel_size !== 8 || colormap_size !== 24 ||
      colormap_length > 256
    ) {
      conPrintf(
        "Image_LoadTGA: " + loadfilename + " has an " + colormap_size +
          "bit palette\n",
      );
      return null;
    }
    tgaType = 1;
  } else if (image_type === 2 || image_type === 10) {
    if (colormap_type !== 0 || (pixel_size !== 32 && pixel_size !== 24)) {
      conPrintf(
        "Image_LoadTGA: " + loadfilename + " is not a 24bit or 32bit targa\n",
      );
      return null;
    }
    tgaType = image_type;
  } else if (image_type === 3) {
    if (colormap_type !== 0 || pixel_size !== 8) {
      conPrintf(
        "Image_LoadTGA: " + loadfilename + " is not a 8bit grayscale targa\n",
      );
      return null;
    }
    tgaType = 3;
  } else {
    conPrintf(
      "Image_LoadTGA: " + loadfilename +
        " is not a type 2, 3, or 10 targa (" + image_type + ")\n",
    );
    return null;
  }

  const columns = width;
  const rows = height;

  // Deliberate deviation: QuakeSpasm reads past the end (as here, padding
  // with 0) and allocates whatever the header says. Before sizing the buffer
  // from the header, refuse a file shorter than its pixels would be even as
  // run-length packets of 128 (a header byte and one pixel each), or, for a
  // tiny image, as raw pixels. A truncated file longer than that still loads.
  const bytesPerPixel = tgaType === 2 || tgaType === 10 ? pixel_size >> 3 : 1;
  const numPixels = columns * rows;
  const minBytes = Math.min(
    numPixels * bytesPerPixel,
    Math.ceil(numPixels / 128) * (1 + bytesPerPixel),
  );
  if (buf.length - (18 + id_length) < minBytes) {
    conPrintf(
      "Image_LoadTGA: " + loadfilename + " is too short for " + columns +
        "x" + rows + "\n",
    );
    return null;
  }

  const upside_down = (attributes & 0x20) === 0; //johnfitz -- fix for upside-down targas
  const targa_rgba = new Uint8Array(columns * rows * 4);

  let pos = 18 + id_length; // skip TARGA image comment
  const end = buf.length;

  switch (tgaType) {
    case 1: { // Uncompressed, paletted images
      const palette = new Uint8Array(256 * 4);
      // palette data comes first
      for (let i = 0; i < colormap_length; i++) {
        // this palette data is bgr.
        palette[i * 4 + 2] = pos < end ? buf[pos++] : 0;
        palette[i * 4 + 1] = pos < end ? buf[pos++] : 0;
        palette[i * 4 + 0] = pos < end ? buf[pos++] : 0;
        palette[i * 4 + 3] = 255;
      }

      for (let row = rows - 1; row >= 0; row--) {
        const realrow = upside_down ? row : rows - 1 - row;
        let pixbuf = realrow * columns * 4;

        for (let column = 0; column < columns; column++) {
          const i = pos < end ? buf[pos++] : 0;
          targa_rgba[pixbuf++] = palette[i * 4 + 0];
          targa_rgba[pixbuf++] = palette[i * 4 + 1];
          targa_rgba[pixbuf++] = palette[i * 4 + 2];
          targa_rgba[pixbuf++] = palette[i * 4 + 3];
        }
      }
      break;
    }

    case 2: { // Uncompressed, RGB images
      const hasAlpha = pixel_size === 32;
      for (let row = rows - 1; row >= 0; row--) {
        //johnfitz -- fix for upside-down targas
        const realrow = upside_down ? row : rows - 1 - row;
        let pixbuf = realrow * columns * 4;
        //johnfitz
        for (let column = 0; column < columns; column++) {
          const blue = pos < end ? buf[pos++] : 0;
          const green = pos < end ? buf[pos++] : 0;
          const red = pos < end ? buf[pos++] : 0;
          const alphabyte = hasAlpha ? (pos < end ? buf[pos++] : 0) : 255;
          targa_rgba[pixbuf++] = red;
          targa_rgba[pixbuf++] = green;
          targa_rgba[pixbuf++] = blue;
          targa_rgba[pixbuf++] = alphabyte;
        }
      }
      break;
    }

    case 3: { // Uncompressed grayscale images
      for (let row = rows - 1; row >= 0; row--) {
        const realrow = upside_down ? row : rows - 1 - row;
        let pixbuf = realrow * columns * 4;

        for (let column = 0; column < columns; column++) {
          const gray = pos < end ? buf[pos++] : 0;
          targa_rgba[pixbuf++] = gray; // R
          targa_rgba[pixbuf++] = gray; // G
          targa_rgba[pixbuf++] = gray; // B
          targa_rgba[pixbuf++] = 255; // A
        }
      }
      break;
    }

    case 10: { // Runlength encoded RGB images
      const hasAlpha = pixel_size === 32;
      let red = 0;
      let green = 0;
      let blue = 0;
      let alphabyte = 0;
      breakOut:
      for (let row = rows - 1; row >= 0; row--) {
        //johnfitz -- fix for upside-down targas
        let realrow = upside_down ? row : rows - 1 - row;
        let pixbuf = realrow * columns * 4;
        //johnfitz
        for (let column = 0; column < columns;) {
          const packetHeader = pos < end ? buf[pos++] : 0;
          const packetSize = 1 + (packetHeader & 0x7f);
          if ((packetHeader & 0x80) !== 0) { // run-length packet
            blue = pos < end ? buf[pos++] : 0;
            green = pos < end ? buf[pos++] : 0;
            red = pos < end ? buf[pos++] : 0;
            alphabyte = hasAlpha ? (pos < end ? buf[pos++] : 0) : 255;

            for (let j = 0; j < packetSize; j++) {
              targa_rgba[pixbuf++] = red;
              targa_rgba[pixbuf++] = green;
              targa_rgba[pixbuf++] = blue;
              targa_rgba[pixbuf++] = alphabyte;
              column++;
              if (column === columns) { // run spans across rows
                column = 0;
                if (row > 0) {
                  row--;
                } else {
                  break breakOut;
                }
                //johnfitz -- fix for upside-down targas
                realrow = upside_down ? row : rows - 1 - row;
                pixbuf = realrow * columns * 4;
                //johnfitz
              }
            }
          } else { // non run-length packet
            for (let j = 0; j < packetSize; j++) {
              blue = pos < end ? buf[pos++] : 0;
              green = pos < end ? buf[pos++] : 0;
              red = pos < end ? buf[pos++] : 0;
              alphabyte = hasAlpha ? (pos < end ? buf[pos++] : 0) : 255;
              targa_rgba[pixbuf++] = red;
              targa_rgba[pixbuf++] = green;
              targa_rgba[pixbuf++] = blue;
              targa_rgba[pixbuf++] = alphabyte;
              column++;
              if (column === columns) { // pixel packet run spans across rows
                column = 0;
                if (row > 0) {
                  row--;
                } else {
                  break breakOut;
                }
                //johnfitz -- fix for upside-down targas
                realrow = upside_down ? row : rows - 1 - row;
                pixbuf = realrow * columns * 4;
                //johnfitz
              }
            }
          }
        }
      }
      break;
    }

    default: {
      const exhaustive: never = tgaType;
      return exhaustive;
    }
  }

  return { data: targa_rgba, width, height };
}

/**
 * Recolours fully transparent RGBA texels (`alpha === 0`) to the average RGB
 * of their opaque 8-connected neighbours (wrapping at edges) to eliminate
 * pink/fringe borders under linear filtering (`gl_texmgr.c`).
 */
export function TexMgr_AlphaEdgeFix(
  data: Uint8Array,
  width: number,
  height: number,
): void {
  let n = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let dest = 0;

  for (let i = 0; i < height; i++) {
    const lastrow = width * 4 * ((i === 0) ? height - 1 : i - 1);
    const thisrow = width * 4 * i;
    const nextrow = width * 4 * ((i === height - 1) ? 0 : i + 1);

    for (let j = 0; j < width; j++, dest += 4) {
      if (data[dest + 3] !== 0) continue; // not transparent

      const lastpix = 4 * ((j === 0) ? width - 1 : j - 1);
      const thispix = 4 * j;
      const nextpix = 4 * ((j === width - 1) ? 0 : j + 1);

      // the eight neighbours: three rows by three columns, less this texel
      for (let r = 0; r < 3; r++) {
        const row = r === 0 ? lastrow : (r === 1 ? thisrow : nextrow);
        for (let p = 0; p < 3; p++) {
          if (r === 1 && p === 1) continue;
          const b = row + (p === 0 ? lastpix : (p === 1 ? thispix : nextpix));
          if (data[b + 3] !== 0) {
            c0 += data[b];
            c1 += data[b + 1];
            c2 += data[b + 2];
            n++;
          }
        }
      }

      // average all non-transparent neighbors
      if (n !== 0) {
        data[dest] = (c0 / n) | 0;
        data[dest + 1] = (c1 / n) | 0;
        data[dest + 2] = (c2 / n) | 0;
        n =
          c0 =
          c1 =
          c2 =
            0;
      }
    }
  }
}
