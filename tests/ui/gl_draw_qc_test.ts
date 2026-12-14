// The CSQC drawing functions (text.ts, pics.ts and primitives.ts, after Ironwail's gl_draw.c and
// pr_cmds.c), against the 2D command list they append to.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertJson } from "../support/assert.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { TD_MountBase } from "../support/test_data.ts";

await import("../../src/render/world_surfaces.ts");

const {
  drawBeginFrame,
  drawGetAlpha,
  drawGetUIScale,
  drawResetClipping,
  drawSetCanvasScale,
  drawSetClipRect,
  drawSetExternals,
} = await import("../../src/ui/canvas.ts");

const {
  drawCharacter,
  drawCharacterEx,
  drawColorCodedLength,
  drawColorCodedStringEx,
  drawGetStringWidth,
  drawMarkupStringEx,
  drawRawStringEx,
} = await import("../../src/ui/text.ts");

const {
  drawCachePicQC,
  drawClearCachePicQC,
  drawPicFromWad,
  drawSubPicScaled,
} = await import("../../src/ui/pics.ts");

const { drawFillEx } = await import("../../src/ui/primitives.ts");

const { drawInit } = await import("../../src/ui/draw_init.ts");
const { PICFLAG_NOLOAD, PICFLAG_WAD } = await import(
  "../../src/platform/ports/draw_flags.ts"
);
const {
  D2D_B_CLIP,
  D2D_B_COUNT,
  D2D_B_START,
  D2D_B_TEX,
  D2D_BATCH_INTS,
  d2dGetTexture,
  d2dList,
} = await import("../../src/ui/draw2d.ts");
const pak = await import("../../src/fs/game_files.ts");
const { COM_LAZY_PAK_SIZE } = await import(
  "../../src/fs/readers.ts"
);
const wad = await import("../../src/fs/wad.ts");
const { vidSetPalette, d8to24table } = await import(
  "../../src/platform/vid_state.ts"
);

globalThis.window ??= { devicePixelRatio: 1 }; // canvas.ts sizes the UI from it

await TD_MountBase();
wad.wLoadWadFile(pak.comFindFile("gfx.wad").data.slice().buffer);

const palette = new Uint8Array(768);
for (let i = 0; i < 768; i++) palette[i] = i % 251;
vidSetPalette(palette);
drawSetExternals({ d8to24table });

drawInit();

const round = (v) => Math.round(v * 1000) / 1000;

/** The page a quad of the list is drawn from */
function pageOf(q) {
  for (let b = 0; b < d2dList.batchCount; b++) {
    const o = b * D2D_BATCH_INTS;
    const start = d2dList.batches[o + D2D_B_START];
    if (q >= start && q < start + d2dList.batches[o + D2D_B_COUNT]) {
      return d2dGetTexture(d2dList.batches[o + D2D_B_TEX]);
    }
  }
  throw new Error("quad " + q + " is in no batch");
}

/**
 * The quads the list holds: the box in virtual pixels, the source rectangle in
 * texels of the page, the colour of the first vertex and the page
 */
function listed() {
  const scale = drawGetUIScale();
  const { pos, uv, color } = d2dList;
  const out = [];
  for (let q = 0; q < d2dList.quads; q++) {
    const page = pageOf(q);
    out.push({
      box: [
        pos[q * 8] / scale,
        pos[q * 8 + 1] / scale,
        (pos[q * 8 + 4] - pos[q * 8]) / scale,
        (pos[q * 8 + 5] - pos[q * 8 + 1]) / scale,
      ].map(round),
      texels: [
        uv[q * 8] * page.width,
        uv[q * 8 + 1] * page.height,
        (uv[q * 8 + 4] - uv[q * 8]) * page.width,
        (uv[q * 8 + 5] - uv[q * 8 + 1]) * page.height,
      ].map(round),
      rgba: Array.from(color.subarray(q * 16, q * 16 + 4)),
      page,
    });
  }
  return out;
}

/** What the list holds after fn drew a frame */
function drawn(fn) {
  drawBeginFrame();
  fn();
  return listed();
}

/** A quad's source rectangle in the picture's own texels */
function within(quad, image) {
  const [x, y, w, h] = quad.texels;
  return [round(x - image.x), round(y - image.y), w, h];
}

/** A picture's RGBA bytes, row by row */
function pixelsOf(image) {
  const out = [];
  const page = image.tex;
  for (let y = 0; y < image.height; y++) {
    const from = ((image.y + y) * page.width + image.x) * 4;
    out.push(...page.pixels.subarray(from, from + image.width * 4));
  }
  return out;
}

// The charset is in a page too: its origin is found from the glyph 'A', which
// sits at column 1, row 4 of the 16 x 16 grid
const charsetAt = (() => {
  const [x, y] = drawn(() => drawCharacter(0, 0, 65))[0].texels;
  return [x - 8, y - 32];
})();

/** A glyph's source rectangle in the charset's grid, from a quad's */
function glyphOf(quad) {
  return [
    round(quad.texels[0] - charsetAt[0]),
    round(quad.texels[1] - charsetAt[1]),
  ];
}

/** A .lmp of w x h in the loose files */
function addPic(name, w, h) {
  const data = new Uint8Array(8 + w * h);
  const view = new DataView(data.buffer);
  view.setInt32(0, w, true);
  view.setInt32(4, h, true);
  pak.comAddVirtualFile(name, data);
}

const white = [1, 1, 1];
const red = [1, 0, 0];

Deno.test("Draw_SubPicScaled draws a fraction of the pic into a box with alpha", () => {
  addPic("gfx/sub.lmp", 16, 8);
  const pic = drawCachePicQC("gfx/sub.lmp");

  const [quad] = drawn(() =>
    drawSubPicScaled(10, 20, 64, 32, pic, 0.25, 0.5, 0.5, 0.5, white, 0.5)
  );
  assertJson(quad.box, [10, 20, 64, 32], "box");
  assertJson(within(quad, pic.image), [4, 4, 8, 4], "source");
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
  const frame = (rgb) => () =>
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
  assertJson(last.rgba, [43, 0, 0, 255], "the last colour"); // 299 % 256 = 43
});

Deno.test("Draw_CharacterEx draws a glyph at any size and skips spaces", () => {
  const [a] = drawn(() => drawCharacterEx(5, 6, 16, 24, 0x41, white, 1));
  assertJson(a.box, [5, 6, 16, 24], "A's box");
  assertJson(glyphOf(a), [8, 32], "A");
  assertJson(a.texels.slice(2), [8, 8], "an 8 x 8 glyph");
  assertJson(a.rgba, [255, 255, 255, 255], "white");

  assertJson(
    drawn(() => {
      drawCharacterEx(0, 0, 8, 8, 32, white, 1);
      drawCharacterEx(0, 0, 8, 8, 160, white, 1); // the alternate space
      drawCharacterEx(0, -16, 16, 16, 65, white, 1); // off the top
      drawCharacterEx(0, 0, 8, 8, 65, white, 0);
    }),
    [],
    "nothing drawn",
  );
  const high = drawn(() => drawCharacterEx(0, -8, 16, 16, 256 + 65, red, 1));
  assertJson(high.length, 1, "partly on screen");
  assertJson(glyphOf(high[0]), [8, 32], "the code's low byte");
  assertJson(high[0].rgba, [255, 0, 0, 255], "red");
});

Deno.test("strings: raw bytes, drawstring's gold prefix, and stringwidth", () => {
  const glyphs = (quads) => quads.map((q) => [...glyphOf(q), q.box[0]]);

  assertJson(
    glyphs(drawn(() => drawRawStringEx(10, 0, 12, 12, "A B", white, 1))),
    [[8, 32, 10], [16, 32, 34]],
    "raw: a space only advances",
  );
  assertJson(
    glyphs(
      drawn(() => drawMarkupStringEx(0, 0, 8, 8, "\u0002A", white, 1)),
    ),
    [[8, 96, 0]], // 'A' | 128
    "drawstring: the prefix is not drawn",
  );
  assertJson(
    drawn(() => drawRawStringEx(0, 0, 8, 8, "\u0002A", white, 1)).length,
    2,
    "drawrawstring draws it",
  );
  assertJson(
    drawn(() => drawMarkupStringEx(0, 0, 8, 8, "^1", white, 1)).length,
    2,
    "^ codes are text",
  );

  assertJson(drawGetStringWidth("\u0001ab", false, 8), 24, "raw width");
  assertJson(drawGetStringWidth("\u0001ab", true, 8), 16, "marked up");
  assertJson(drawGetStringWidth("", true, 8), 0, "empty");
});

Deno.test("drawcolorcodedstring: ^ codes change the colour and are not drawn", () => {
  const quads = drawn(() =>
    drawColorCodedStringEx(0, 0, 8, 8, "A^1B^^C^x0f0D", white, 1)
  );
  // A B ^ C D, the codes and the second ^ of ^^ leave no glyph
  assertJson(quads.map((q) => glyphOf(q)[0]), [8, 16, 112, 24, 32]);
  assertJson(quads.map((q) => q.box[0]), [0, 8, 16, 24, 32]);
  assertJson(drawColorCodedLength("A^1B^^C^x0f0D"), 5);
  assertJson(drawColorCodedLength("^7^9"), 0);
  assertJson(drawColorCodedLength("^"), 1, "a lone ^ is a character");
  assertJson(drawColorCodedLength("^xzz1"), 5, "not a code: drawn");
});

Deno.test("Draw_FillEx fills in a colour with alpha", () => {
  const [fill] = drawn(() => drawFillEx(1, 2, 3, 4, [0.5, 2, -1], 0.25));
  assertJson(fill.box, [1, 2, 3, 4], "box");
  assertJson(fill.rgba, [128, 255, 0, 64], "colour and alpha as bytes");
  assertJson(
    drawn(() => drawFillEx(0, 0, 1, 1, red, 0)),
    [],
    "alpha 0",
  );
  assertJson(drawGetAlpha(), 1, "alpha put back");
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
    drawCachePicQC("disc").image,
    drawPicFromWad("disc").image,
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
  assertJson(drawCachePicQC("gfx/query.lmp").width, 2, "loaded");
  assertJson(
    drawCachePicQC("gfx/query.lmp", PICFLAG_NOLOAD).width,
    2,
    "now cached",
  );

  assertJson(drawCachePicQC("gfx/late.lmp"), null, "missing");
  addPic("gfx/late.lmp", 2, 2);
  assertJson(drawCachePicQC("gfx/late.lmp"), null, "remembered");
  drawClearCachePicQC();
  assertJson(drawCachePicQC("gfx/late.lmp").width, 2, "until cleared");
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

/** Whether the batches of the list after fn are clipped, in order */
function clips(fn) {
  drawBeginFrame();
  fn();
  const out = [];
  for (let b = 0; b < d2dList.batchCount; b++) {
    out.push(d2dList.batches[b * D2D_BATCH_INTS + D2D_B_CLIP] === 1);
  }
  return out;
}

Deno.test("a clip rectangle ends with the frame and with its canvas", () => {
  assertJson(
    clips(() => {
      drawSetClipRect(1, 2, 3, 4);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawBeginFrame();
      drawFillEx(0, 0, 1, 1, red, 1);
    }),
    [false],
    "unclipped after the new frame",
  );

  assertJson(
    clips(() => {
      drawSetClipRect(1, 2, 3, 4);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawSetCanvasScale(0);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawResetClipping(); // already reset
      drawFillEx(0, 0, 1, 1, red, 1);
    }),
    [true, false],
    "unclipped by the new canvas scale",
  );
});

/** An uncompressed 32-bit .tga, its rows from the top; pixels are RGBA */
function tga(width, height, pixels) {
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
function pngHeader(width, height) {
  const data = new Uint8Array(33);
  data.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);
  data.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(data.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return data;
}

/** Lets pending promises run until done() is true */
async function until(done) {
  for (let i = 0; i < 100 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

Deno.test("Draw_CachePicQC reads a .tga, by its name or without extension", () => {
  drawClearCachePicQC();
  const pixels = [[255, 0, 0, 255], [0, 255, 0, 128]];
  pak.comAddVirtualFile("gfx/ext.tga", tga(2, 1, pixels));

  for (const name of ["gfx/ext.tga", "gfx/ext", "gfx/ext.png"]) {
    const pic = drawCachePicQC(name);
    assertJson([pic?.width, pic?.height], [2, 1], name + ": size");
    assertJson(pixelsOf(pic.image), pixels.flat(), name + ": pixels");
  }
  // a name that asks for a .lmp gets no image
  assertJson(drawCachePicQC("gfx/ext.lmp"), null, "gfx/ext.lmp");
});

Deno.test("Draw_CachePicQC: a .png has its size at once and is painted when decoded", async () => {
  drawClearCachePicQC();
  pak.comAddVirtualFile("gfx/shot.png", pngHeader(3, 2));
  const decoded = new Uint8ClampedArray(3 * 2 * 4).fill(9);
  const saved = [globalThis.createImageBitmap, globalThis.OffscreenCanvas];
  globalThis.createImageBitmap = () =>
    Promise.resolve({ width: 3, height: 2, close() {} });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return {
        drawImage() {},
        getImageData: () => ({ data: decoded }),
      };
    }
  };
  try {
    const pic = drawCachePicQC("gfx/shot.png");
    assertJson([pic?.width, pic?.height], [3, 2], "size");
    assertJson(
      pixelsOf(pic.image).every((v) => v === 0),
      true,
      "blank until decoded",
    );
    await until(() => pixelsOf(pic.image).some((v) => v !== 0));
    assertJson(pixelsOf(pic.image), Array.from(decoded), "painted");
  } finally {
    [globalThis.createImageBitmap, globalThis.OffscreenCanvas] = saved;
  }
});

// A pack of one entry: header, body, then the directory
function makePak(name, body) {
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
    const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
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
      pixelsOf(drawCachePicQC("gfx/lazy.tga").image),
      [1, 2, 3, 4],
      "loaded",
    );
  } finally {
    pak.comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    comArgsState.comModified = modified;
  }
});
