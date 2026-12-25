// pics.ts: the CSQC pics (drawSubPicScaled, drawCachePicQC, after Ironwail's
// gl_draw.c and pr_cmds.c) against the 2D command list they append to, and the
// conback's version stamp (port-inventory gap G7: Draw_CharToConback).

import type { D2DImage, GLPic } from "../../src/platform/ports/draw2d_port.ts";
import {
  assertEqual,
  assertExists,
  assertJson,
  assertThrows,
} from "../support/assert.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import {
  addPic,
  drawn,
  listed,
  pixelsOf,
  red,
  white,
  within,
} from "../support/csqc_draw.ts";
import { stubGlobal } from "../support/stub_global.ts";

const { drawBeginFrame, drawGetAlpha } = await import(
  "../../src/ui/canvas.ts"
);
const { drawCharacterEx, drawMarkupStringEx } = await import(
  "../../src/ui/text.ts"
);
const {
  drawCachePicQC,
  drawCharToConback,
  drawClearCachePicQC,
  drawConbackVersion,
  drawPicFromWad,
  drawSubPicScaled,
} = await import("../../src/ui/pics.ts");
const { drawFillEx } = await import("../../src/ui/primitives.ts");
const { PICFLAG_NOLOAD, PICFLAG_WAD } = await import(
  "../../src/platform/ports/draw_flags.ts"
);
const { d2dList } = await import("../../src/ui/draw2d.ts");
const pak = await import("../../src/fs/game_files.ts");
const wad = await import("../../src/fs/wad.ts");
const { COM_LAZY_PAK_SIZE } = await import("../../src/fs/readers.ts");

/** Where a pic's texels are */
function imageOf(pic: GLPic | null): D2DImage {
  assertExists(pic?.image);
  return pic.image;
}

Deno.test("Draw_SubPicScaled draws a fraction of the pic into a box with alpha", () => {
  addPic("gfx/sub.lmp", 16, 8);
  const pic = drawCachePicQC("gfx/sub.lmp");

  const [quad] = drawn(() =>
    drawSubPicScaled(10, 20, 64, 32, pic, 0.25, 0.5, 0.5, 0.5, white, 0.5)
  );
  assertJson(quad.box, [10, 20, 64, 32], "box");
  assertJson(within(quad, imageOf(pic)), [4, 4, 8, 4], "source");
  // GL_SetCanvasColor rounds to a byte
  assertJson(quad.rgba, [255, 255, 255, 128], "white at half alpha");

  assertJson(
    drawn(() => drawSubPicScaled(0, 0, 16, 8, pic, 0, 0, 1, 1, null, 7))[0]
      .rgba,
    [255, 255, 255, 255],
    "alpha is clamped",
  );
  for (const alpha of [0, -1, NaN]) {
    assertJson(
      drawn(() => drawSubPicScaled(0, 0, 16, 8, pic, 0, 0, 1, 1, red, alpha)),
      [],
      "alpha " + alpha,
    );
  }
  assertJson(
    drawn(() => drawSubPicScaled(0, 0, 1, 1, null, 0, 0, 1, 1, white, 1)),
    [],
    "no pic",
  );
  assertJson(drawGetAlpha(), 1, "alpha put back");
});

Deno.test("a colour is the vertex colour: the pic's texels are not copied", () => {
  addPic("gfx/tint.lmp", 4, 4);
  const pic = drawCachePicQC("gfx/tint.lmp");
  const frame = (rgb: number[] | null) => () =>
    drawSubPicScaled(0, 0, 4, 4, pic, 0, 0, 1, 1, rgb, 1);

  const [plain] = drawn(frame(null));
  const [tinted] = drawn(frame([1, 0.5, 0]));
  assertJson(tinted.rgba, [255, 128, 0, 255], "multiplied, alpha kept");
  assertJson(tinted.page === plain.page, true, "the same page");
  assertJson(tinted.texels, plain.texels, "the same texels");
});

Deno.test("animating a colour adds nothing but quads", () => {
  drawClearCachePicQC();
  addPic("gfx/many.lmp", 2, 2);
  const pic = drawCachePicQC("gfx/many.lmp");
  const rgb = [0, 0, 0];

  drawBeginFrame();
  for (let i = 0; i < 300; i++) {
    rgb[0] = (i % 256) / 255;
    drawSubPicScaled(0, 0, 2, 2, pic, 0, 0, 1, 1, rgb, 1);
  }
  assertJson(d2dList.quads, 300, "a quad each");
  assertJson(d2dList.batchCount, 1, "one batch");
  const last = listed().at(-1);
  assertJson(last?.rgba, [43, 0, 0, 255], "the last colour"); // 299 % 256 = 43
});

Deno.test("a repeated frame of CSQC draws gives the same list", () => {
  addPic("gfx/frame.lmp", 8, 8);
  const frame = () => {
    const pic = drawCachePicQC("gfx/frame.lmp");
    const disc = drawCachePicQC("gfx/disc");
    drawSubPicScaled(0, 0, 8, 8, pic, 0, 0, 1, 1, red, 1);
    drawSubPicScaled(0, 0, 24, 24, disc, 0, 0, 1, 1, white, 0.5);
    drawCharacterEx(0, 0, 8, 8, 65, red, 1);
    drawMarkupStringEx(0, 0, 8, 8, "health", [0, 1, 0], 1);
    drawFillEx(0, 0, 8, 8, red, 0.5);
  };
  const first = drawn(frame);
  assertJson(first.length, 1 + 1 + 1 + 6 + 1, "a quad a draw and glyph");
  assertJson(drawn(frame), first, "the same again");
});

Deno.test("Draw_CachePicQC: wad pics, flags, and a miss looked up once", () => {
  drawClearCachePicQC();

  const disc = drawCachePicQC("gfx/disc");
  assertJson(disc !== null && disc.width > 0, true, "gfx/name is a lump");
  assertJson(drawCachePicQC("gfx/disc") === disc, true, "cached");

  // drawInit loaded the disc, so its bare name finds it; no one loaded "num_0"
  assertJson(
    imageOf(drawCachePicQC("disc")),
    imageOf(drawPicFromWad("disc")),
    "a wad pic already loaded, by its lump name",
  );
  assertJson(drawCachePicQC("num_0"), null, "no such file");
  assertJson(
    drawCachePicQC("num_0", PICFLAG_WAD) !== null,
    true,
    "a missed name is still looked for in the wad",
  );
  assertJson(
    drawCachePicQC("gfx/net", PICFLAG_WAD) !== null,
    true,
    "the wad flag drops gfx/",
  );

  assertJson(
    drawCachePicQC("gfx/query.lmp", PICFLAG_NOLOAD),
    null,
    "a query",
  );
  addPic("gfx/query.lmp", 2, 2);
  assertJson(
    drawCachePicQC("gfx/query.lmp", PICFLAG_NOLOAD),
    null,
    "a query loads nothing",
  );
  assertJson(drawCachePicQC("gfx/query.lmp")?.width, 2, "loaded");
  assertJson(
    drawCachePicQC("gfx/query.lmp", PICFLAG_NOLOAD)?.width,
    2,
    "now cached",
  );

  assertJson(drawCachePicQC("gfx/late.lmp"), null, "missing");
  addPic("gfx/late.lmp", 2, 2);
  assertJson(drawCachePicQC("gfx/late.lmp"), null, "remembered");
  drawClearCachePicQC();
  assertJson(drawCachePicQC("gfx/late.lmp")?.width, 2, "until cleared");
});

Deno.test("Draw_CachePicQC refuses what is not a pic", () => {
  // conchars is not a qpic lump; the others would read past their end
  assertJson(drawCachePicQC("gfx/conchars"), null, "conchars");
  assertJson(drawCachePicQC("gfx/nothing"), null, "no lump");
  assertJson(drawCachePicQC("constructor"), null, "a property name");
  assertJson(drawCachePicQC("gfx/" + "x".repeat(70)), null, "long");

  const short = new Uint8Array(12);
  new DataView(short.buffer).setInt32(0, 640, true);
  new DataView(short.buffer).setInt32(4, 480, true);
  pak.comAddVirtualFile("gfx/short.lmp", short);
  pak.comAddVirtualFile("gfx/tiny.lmp", new Uint8Array(4));
  // a .png cut short before its size
  pak.comAddVirtualFile(
    "gfx/image.png",
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]),
  );
  for (const name of ["gfx/short.lmp", "gfx/tiny.lmp", "gfx/image.png"]) {
    assertJson(drawCachePicQC(name), null, name);
  }
});

type Rgba = [r: number, g: number, b: number, a: number];

/** An uncompressed 32-bit .tga, its rows from the top */
function tga(width: number, height: number, pixels: Rgba[]): Uint8Array {
  const data = new Uint8Array(18 + pixels.length * 4);
  const view = new DataView(data.buffer);
  data[2] = 2;
  view.setUint16(12, width, true);
  view.setUint16(14, height, true);
  data[16] = 32;
  data[17] = 0x28;
  pixels.forEach(([r, g, b, a], i) => data.set([b, g, r, a], 18 + i * 4));
  return data;
}

/** A .png's signature and IHDR size; the decoder is stubbed */
function pngHeader(width: number, height: number): Uint8Array {
  const data = new Uint8Array(33);
  data.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);
  data.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(data.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return data;
}

/** Lets pending promises run until done() is true */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

Deno.test("Draw_CachePicQC reads a .tga, by its name or without extension", () => {
  drawClearCachePicQC();
  const pixels: Rgba[] = [[255, 0, 0, 255], [0, 255, 0, 128]];
  pak.comAddVirtualFile("gfx/ext.tga", tga(2, 1, pixels));

  for (const name of ["gfx/ext.tga", "gfx/ext", "gfx/ext.png"]) {
    const pic = drawCachePicQC(name);
    assertJson([pic?.width, pic?.height], [2, 1], name + ": size");
    assertJson(pixelsOf(imageOf(pic)), pixels.flat(), name + ": pixels");
  }
  // a name that asks for a .lmp gets no image
  assertJson(drawCachePicQC("gfx/ext.lmp"), null, "gfx/ext.lmp");
});

Deno.test("Draw_CachePicQC: a .png has its size at once and is painted when decoded", async () => {
  drawClearCachePicQC();
  pak.comAddVirtualFile("gfx/shot.png", pngHeader(3, 2));
  const decoded = new Uint8ClampedArray(3 * 2 * 4).fill(9);
  using _createImageBitmap = stubGlobal(
    "createImageBitmap",
    () => Promise.resolve({ width: 3, height: 2, close() {} }),
  );
  using _OffscreenCanvas = stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return {
          drawImage() {},
          getImageData: () => ({ data: decoded }),
        };
      }
    },
  );
  const pic = drawCachePicQC("gfx/shot.png");
  assertJson([pic?.width, pic?.height], [3, 2], "size");
  const image = imageOf(pic);
  assertJson(
    pixelsOf(image).every((v) => v === 0),
    true,
    "blank until decoded",
  );
  await until(() => pixelsOf(image).some((v) => v !== 0));
  assertJson(pixelsOf(image), Array.from(decoded), "painted");
});

// A pack of one entry: header, body, then the directory
function makePak(name: string, body: Uint8Array) {
  const dirofs = 12 + body.length;
  const bytes = new Uint8Array(dirofs + 64);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64, true);
  bytes.set(body, 12);
  bytes.set(new TextEncoder().encode(name), dirofs);
  view.setInt32(dirofs + 56, 12, true);
  view.setInt32(dirofs + 60, body.length, true);
  return bytes;
}

Deno.test("Draw_CachePicQC: no pic until a lazy pak's image is fetched", async () => {
  drawClearCachePicQC();
  const bytes = makePak("gfx/lazy.tga", tga(1, 1, [[1, 2, 3, 4]]));
  const realFetch = globalThis.fetch;
  const modified = comArgsState.comModified;
  // honours Range requests, as a lazily opened pak needs
  globalThis.fetch = (url, init) => {
    if (url !== "http://pak.test/pics/pak0.pak") {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    const range = new Headers(init?.headers).get("range");
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    assertExists(m, "not a Range request");
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), bytes.length - 1);
    return Promise.resolve(
      new Response(bytes.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${bytes.length}` },
      }),
    );
  };
  pak.comSetLazyPakSize(0);
  try {
    assertJson(
      await pak.comAddPakSequence("http://pak.test/pics/pak0.pak"),
      1,
      "pak added",
    );
    assertJson(drawCachePicQC("gfx/lazy.tga"), null, "not here yet");
    assertJson(drawCachePicQC("gfx/lazy.tga"), null, "still not");
    await until(() => drawCachePicQC("gfx/lazy.tga") !== null);
    assertJson(
      pixelsOf(imageOf(drawCachePicQC("gfx/lazy.tga"))),
      [1, 2, 3, 4],
      "loaded",
    );
  } finally {
    pak.comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    comArgsState.comModified = modified;
  }
});

// A 128x128 conchars sheet where every glyph is solid colour 1, except
// pixel ( 0, 0 ) of each, which is 0 (transparent), and pixel ( 1, 0 ),
// which is 255 (transparent in C after Draw_Init's 0 -> 255 pass)
function solidChars() {
  const chars = new Uint8Array(128 * 128).fill(1);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      chars[y * 128 + x] = 0;
      chars[y * 128 + x + 1] = 255;
    }
  }

  return chars;
}

Deno.test("Draw_CharToConback copies a glyph as 0x60 + index, skipping 0 and 255", () => {
  const chars = new Uint8Array(128 * 128);
  // glyph 'A' (65): row 4, col 1. Mark its ( 2, 3 ) pixel with 5.
  const glyph = (4 << 10) + (1 << 3);
  chars[glyph + 3 * 128 + 2] = 5;
  chars[glyph + 7 * 128 + 7] = 0xa0; // 0x60 + 0xa0 wraps to 0

  const dest = new Uint8Array(320 * 16).fill(7);
  drawCharToConback(65, dest, 320 + 10, chars);

  assertEqual(dest[320 + 10 + 3 * 320 + 2], 0x65, "opaque pixel");
  assertEqual(dest[320 + 10 + 7 * 320 + 7], 0, "byte wrap");
  let changed = 0;
  for (let i = 0; i < dest.length; i++) if (dest[i] !== 7) changed++;
  assertEqual(changed, 2, "transparent pixels are left alone");
});

Deno.test("the version string lands in the conback's bottom-right corner", () => {
  const pixels = new Uint8Array(320 * 200);
  drawConbackVersion(pixels, 320, 200, solidChars());

  // "(gl 1.00) 1.09" is 14 characters: columns 197-308, rows 186-193
  const left = 320 - 11 - 8 * 14;
  let minx = 320, maxx = -1, miny = 200, maxy = -1;
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 320; x++) {
      if (pixels[y * 320 + x] !== 0) {
        assertEqual(pixels[y * 320 + x], 0x61, `pixel ( ${x}, ${y} )`);
        minx = Math.min(minx, x);
        maxx = Math.max(maxx, x);
        miny = Math.min(miny, y);
        maxy = Math.max(maxy, y);
      }
    }
  }

  assertEqual(
    [minx, maxx, miny, maxy].join(","),
    [left, 308, 186, 193].join(","),
    "stamped box",
  );
  assertEqual(pixels[186 * 320 + left], 0, "glyph pixel 0 is transparent");
  assertEqual(
    pixels[186 * 320 + left + 1],
    0,
    "glyph pixel 255 is transparent",
  );

  // C assumes a 320x200 conback; any other size is left alone
  const other = new Uint8Array(640 * 400);
  drawConbackVersion(other, 640, 400, solidChars());
  assertEqual(other.some((v) => v !== 0), false, "640x400 conback untouched");
});

interface DamagedLump {
  name: string;
  filepos: number;
  size: number;
  /** TYP_QPIC without it */
  type?: number;
}

// A WAD2 of 64 bytes of pic data (width 2, height 2) followed by a directory
// whose lumps carry the given filepos and size
function damagedWad(lumps: DamagedLump[]): ArrayBuffer {
  const infotableofs = 12 + 64;
  const bytes = new Uint8Array(infotableofs + lumps.length * 32);
  const view = new DataView(bytes.buffer);
  bytes.set([0x57, 0x41, 0x44, 0x32], 0);
  view.setInt32(4, lumps.length, true);
  view.setInt32(8, infotableofs, true);
  view.setInt32(12, 2, true);
  view.setInt32(16, 2, true);
  lumps.forEach(({ name, filepos, size, type }, i) => {
    const dir = infotableofs + i * 32;
    view.setInt32(dir, filepos, true);
    view.setInt32(dir + 4, size, true);
    view.setInt32(dir + 8, size, true);
    bytes[dir + 12] = type ?? wad.TYP_QPIC;
    for (let j = 0; j < name.length; j++) {
      bytes[dir + 16 + j] = name.charCodeAt(j);
    }
  });
  return bytes.buffer;
}

Deno.test("a damaged gfx.wad lump is no pic, and does not throw", async () => {
  const gfxWad = pak.comFindFile("gfx.wad");
  assertExists(gfxWad);
  const original = gfxWad.data.slice().buffer;
  const { _loadCharset } = await import("../../src/ui/text.ts");
  try {
    wad.wLoadWadFile(damagedWad([
      { name: "good", filepos: 12, size: 12 },
      { name: "negative", filepos: -8, size: 12 },
      { name: "past", filepos: 1000, size: 12 },
      { name: "long", filepos: 12, size: 1 << 20 },
      { name: "short", filepos: 12, size: 7 },
      { name: "pixels", filepos: 12, size: 11 },
      { name: "conchars", filepos: 12, size: 12, type: 68 },
    ]));
    assertEqual(drawPicFromWad("good")?.width, 2, "a whole qpic");
    for (const name of ["negative", "past", "long", "short", "pixels"]) {
      assertEqual(drawPicFromWad(name), null, name);
      assertEqual(drawCachePicQC(name, PICFLAG_WAD), null, "QC " + name);
    }
    assertThrows(() => _loadCharset(), /conchars/, "a short conchars");
  } finally {
    wad.wLoadWadFile(original);
    drawClearCachePicQC();
  }
});
