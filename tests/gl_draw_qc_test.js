// The CSQC drawing functions (gl_draw.ts, after Ironwail's gl_draw.c and
// pr_cmds.c), against canvases that record what is drawn on them.

import { com_args_state } from "../src/core/com_args_state.ts";
import { TD_MountBase } from "./test_data.js";

await import("../src/render/gl_rsurf.ts");

const draw = await import("../src/core/gl_draw.ts");
const { TINT_SLOTS } = await import("../src/core/draw_tint.ts");
const pak = await import("../src/core/pak.ts");
const wad = await import("../src/core/wad.ts");
const { VID_SetPalette, d_8to24table } = await import(
  "../src/platform/browser/vid.ts"
);

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`);
}

// Every canvas the document made, in order; "source" arguments are logged as
// their ids
const made = [];
let nextId = 0;

function recordingCanvas() {
  const id = "c" + nextId++;
  const log = [];
  const listeners = [];
  const state = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "#000000",
  };
  const stack = [];
  const ctx = {
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v) {
      state.globalAlpha = v;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v) {
      state.globalCompositeOperation = v;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v) {
      state.fillStyle = v;
    },
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createPattern: () => ({}),
    putImageData(image) {
      canvas.pixels = Array.from(image.data);
    },
    setTransform: (a) => log.push(["setTransform", a]),
    clearRect: () => log.push(["clearRect"]),
    save() {
      stack.push({ ...state });
      log.push(["save"]);
    },
    restore() {
      Object.assign(state, stack.pop());
      log.push(["restore"]);
    },
    beginPath() {},
    rect: (...args) => log.push(["rect", ...args]),
    clip: () => log.push(["clip"]),
    drawImage(source, ...args) {
      log.push([
        "drawImage",
        source.id,
        args,
        state.globalAlpha,
        state.globalCompositeOperation,
      ]);
    },
    fillRect(...args) {
      log.push([
        "fillRect",
        args,
        state.fillStyle,
        state.globalAlpha,
        state.globalCompositeOperation,
      ]);
    },
  };
  const canvas = {
    id,
    log,
    pixels: null, // the last putImageData
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
    addEventListener: (_type, fn) => listeners.push(fn),
    restoreContext: () => listeners.forEach((fn) => fn()),
  };
  return canvas;
}

globalThis.window ??= { devicePixelRatio: 1 }; // gl_draw.ts sizes the UI from it
globalThis.document = {
  createElement() {
    const canvas = recordingCanvas();
    made.push(canvas);
    return canvas;
  },
};

await TD_MountBase();
wad.W_LoadWadFile(pak.COM_FindFile("gfx.wad").data.slice().buffer);

const palette = new Uint8Array(768);
for (let i = 0; i < 768; i++) palette[i] = i % 251;
VID_SetPalette(palette);
draw.Draw_SetExternals({ d_8to24table });

const overlay = recordingCanvas();
draw.Draw_Init(overlay);
const charset = made[0]; // _loadCharset makes the first canvas

/** A .lmp of w x h in the loose files */
function addPic(name, w, h) {
  const data = new Uint8Array(8 + w * h);
  const view = new DataView(data.buffer);
  view.setInt32(0, w, true);
  view.setInt32(4, h, true);
  pak.COM_AddVirtualFile(name, data);
}

/** What the overlay recorded while fn ran */
function drawn(fn) {
  overlay.log.length = 0;
  fn();
  return overlay.log.slice();
}

const white = [1, 1, 1];
const red = [1, 0, 0];

Deno.test("Draw_SubPicScaled draws a fraction of the pic into a box with alpha", () => {
  addPic("gfx/sub.lmp", 16, 8);
  const pic = draw.Draw_CachePicQC("gfx/sub.lmp");
  const before = made.length;

  assertEqual(
    drawn(() =>
      draw.Draw_SubPicScaled(
        10,
        20,
        64,
        32,
        pic,
        0.25,
        0.5,
        0.5,
        0.5,
        white,
        0.5,
      )
    ),
    [[
      "drawImage",
      pic.canvas.id,
      [4, 4, 8, 4, 10, 20, 64, 32],
      128 / 255, // GL_SetCanvasColor rounds to a byte
      "source-over",
    ]],
    "white",
  );
  assertEqual(
    drawn(() =>
      draw.Draw_SubPicScaled(0, 0, 16, 8, pic, 0, 0, 1, 1, null, 7)
    )[0][3],
    1,
    "alpha is clamped",
  );
  for (const alpha of [0, -1, NaN]) {
    assertEqual(
      drawn(() =>
        draw.Draw_SubPicScaled(0, 0, 16, 8, pic, 0, 0, 1, 1, red, alpha)
      ),
      [],
      "alpha " + alpha,
    );
  }
  assertEqual(
    drawn(() => draw.Draw_SubPicScaled(0, 0, 1, 1, null, 0, 0, 1, 1, white, 1)),
    [],
    "no pic",
  );
  assertEqual(overlay.getContext().globalAlpha, 1, "globalAlpha put back");
  assertEqual(made.length, before, "no canvas made for white");
});

Deno.test("a colour draws from a tinted copy, made once", () => {
  addPic("gfx/tint.lmp", 4, 4);
  const pic = draw.Draw_CachePicQC("gfx/tint.lmp");
  const before = made.length;
  const frame = () =>
    draw.Draw_SubPicScaled(
      0,
      0,
      4,
      4,
      pic,
      0,
      0,
      1,
      1,
      [1, 0.5, 0],
      1,
    );

  const first = drawn(frame);
  assertEqual(made.length, before + 1, "one copy");
  const copy = made[before];
  assertEqual(first[0][1], copy.id, "drawn from the copy");
  assertEqual([copy.width, copy.height], [4, 4], "the pic's size");
  assertEqual(
    copy.log,
    [
      ["drawImage", pic.canvas.id, [0, 0], 1, "copy"],
      ["fillRect", [0, 0, 4, 4], "rgb(255,128,0)", 1, "multiply"],
      ["drawImage", pic.canvas.id, [0, 0], 1, "destination-in"],
    ],
    "multiplied, alpha kept",
  );

  copy.log.length = 0;
  drawn(frame);
  drawn(frame);
  assertEqual(made.length, before + 1, "no new canvas");
  assertEqual(copy.log, [], "not painted again");

  copy.restoreContext(); // the copy was lost
  drawn(frame);
  assertEqual(copy.log.length, 3, "painted again");

  copy.log.length = 0;
  pic.canvas.restoreContext(); // the source was lost
  drawn(frame);
  assertEqual(copy.log.length, 3, "painted again from the restored source");
  assertEqual(made.length, before + 1, "still one canvas");
});

Deno.test("animating a colour never makes more than TINT_SLOTS canvases", () => {
  draw.Draw_ClearCachePicQC();
  addPic("gfx/many.lmp", 2, 2);
  const pic = draw.Draw_CachePicQC("gfx/many.lmp");
  const rgb = [0, 0, 0];
  const frame = (i) => {
    rgb[0] = i / 255;
    draw.Draw_SubPicScaled(0, 0, 2, 2, pic, 0, 0, 1, 1, rgb, 1);
  };

  for (let i = 0; i < TINT_SLOTS; i++) frame(i);
  const count = made.length;
  for (let i = 0; i < 255; i++) frame(i);
  for (let i = 0; i < 255; i++) frame(i);
  assertEqual(made.length, count, "slots are reused");

  // a reused slot holds the colour it was given
  const last = drawn(() => frame(3))[0][1];
  const copy = made.find((c) => c.id === last);
  assertEqual(copy.log.at(-2)[2], "rgb(3,0,0)", "its colour");
});

Deno.test("Draw_CharacterEx draws a glyph at any size and skips spaces", () => {
  assertEqual(
    drawn(() => draw.Draw_CharacterEx(5, 6, 16, 24, 0x41, white, 1)),
    [["drawImage", charset.id, [8, 32, 8, 8, 5, 6, 16, 24], 1, "source-over"]],
    "A",
  );
  assertEqual(
    drawn(() => {
      draw.Draw_CharacterEx(0, 0, 8, 8, 32, white, 1);
      draw.Draw_CharacterEx(0, 0, 8, 8, 160, white, 1); // the alternate space
      draw.Draw_CharacterEx(0, -16, 16, 16, 65, white, 1); // off the top
      draw.Draw_CharacterEx(0, 0, 8, 8, 65, white, 0);
    }),
    [],
    "nothing drawn",
  );
  const high = drawn(() =>
    draw.Draw_CharacterEx(0, -8, 16, 16, 256 + 65, red, 1)
  );
  assertEqual(high.length, 1, "partly on screen");
  assertEqual(high[0][2].slice(0, 4), [8, 32, 8, 8], "the code's low byte");
  assertEqual(high[0][1] === charset.id, false, "a tinted charset");
});

Deno.test("strings: raw bytes, drawstring's gold prefix, and stringwidth", () => {
  const glyphs = (log) => log.map((op) => [op[2][0], op[2][1], op[2][4]]);

  assertEqual(
    glyphs(drawn(() => draw.Draw_RawStringEx(10, 0, 12, 12, "A B", white, 1))),
    [[8, 32, 10], [16, 32, 34]],
    "raw: a space only advances",
  );
  assertEqual(
    glyphs(
      drawn(() => draw.Draw_MarkupStringEx(0, 0, 8, 8, "\u0002A", white, 1)),
    ),
    [[8, 96, 0]], // 'A' | 128
    "drawstring: the prefix is not drawn",
  );
  assertEqual(
    drawn(() => draw.Draw_RawStringEx(0, 0, 8, 8, "\u0002A", white, 1)).length,
    2,
    "drawrawstring draws it",
  );
  assertEqual(
    drawn(() => draw.Draw_MarkupStringEx(0, 0, 8, 8, "^1", white, 1)).length,
    2,
    "^ codes are text",
  );

  assertEqual(draw.Draw_GetStringWidth("\u0001ab", false, 8), 24, "raw width");
  assertEqual(draw.Draw_GetStringWidth("\u0001ab", true, 8), 16, "marked up");
  assertEqual(draw.Draw_GetStringWidth("", true, 8), 0, "empty");
});

Deno.test("Draw_FillEx fills in a colour with alpha", () => {
  assertEqual(
    drawn(() => draw.Draw_FillEx(1, 2, 3, 4, [0.5, 2, -1], 0.25)),
    [["fillRect", [1, 2, 3, 4], "rgb(128,255,0)", 64 / 255, "source-over"]],
    "fill",
  );
  assertEqual(
    drawn(() => draw.Draw_FillEx(0, 0, 1, 1, red, 0)),
    [],
    "alpha 0",
  );
  assertEqual(overlay.getContext().globalAlpha, 1, "globalAlpha put back");
});

Deno.test("a repeated frame of CSQC draws makes no canvas", () => {
  addPic("gfx/frame.lmp", 8, 8);
  const frame = () => {
    const pic = draw.Draw_CachePicQC("gfx/frame.lmp");
    const disc = draw.Draw_CachePicQC("gfx/disc");
    draw.Draw_SubPicScaled(0, 0, 8, 8, pic, 0, 0, 1, 1, red, 1);
    draw.Draw_SubPicScaled(0, 0, 24, 24, disc, 0, 0, 1, 1, white, 0.5);
    draw.Draw_CharacterEx(0, 0, 8, 8, 65, red, 1);
    draw.Draw_MarkupStringEx(0, 0, 8, 8, "health", [0, 1, 0], 1);
    draw.Draw_FillEx(0, 0, 8, 8, red, 0.5);
  };
  drawn(frame);
  const count = made.length;
  drawn(frame);
  drawn(frame);
  assertEqual(made.length, count, "canvases");
});

Deno.test("Draw_CachePicQC: wad pics, flags, and a miss looked up once", () => {
  draw.Draw_ClearCachePicQC();

  const disc = draw.Draw_CachePicQC("gfx/disc");
  assertEqual(disc !== null && disc.width > 0, true, "gfx/name is a lump");
  const count = made.length;
  assertEqual(
    draw.Draw_CachePicQC("gfx/disc").canvas === disc.canvas,
    true,
    "cached",
  );
  assertEqual(made.length, count, "loaded once");

  // Draw_Init loaded the disc, so its bare name finds it; no one loaded "num_0"
  assertEqual(
    draw.Draw_CachePicQC("disc").canvas,
    draw.Draw_PicFromWad("disc").canvas,
    "a wad pic already loaded, by its lump name",
  );
  assertEqual(draw.Draw_CachePicQC("num_0"), null, "no such file");
  assertEqual(
    draw.Draw_CachePicQC("num_0", draw.PICFLAG_WAD) !== null,
    true,
    "a missed name is still looked for in the wad",
  );
  assertEqual(
    draw.Draw_CachePicQC("gfx/net", draw.PICFLAG_WAD) !== null,
    true,
    "the wad flag drops gfx/",
  );

  assertEqual(
    draw.Draw_CachePicQC("gfx/query.lmp", draw.PICFLAG_NOLOAD),
    null,
    "a query",
  );
  addPic("gfx/query.lmp", 2, 2);
  assertEqual(
    draw.Draw_CachePicQC("gfx/query.lmp", draw.PICFLAG_NOLOAD),
    null,
    "a query loads nothing",
  );
  assertEqual(draw.Draw_CachePicQC("gfx/query.lmp").width, 2, "loaded");
  assertEqual(
    draw.Draw_CachePicQC("gfx/query.lmp", draw.PICFLAG_NOLOAD).width,
    2,
    "now cached",
  );

  assertEqual(draw.Draw_CachePicQC("gfx/late.lmp"), null, "missing");
  addPic("gfx/late.lmp", 2, 2);
  assertEqual(draw.Draw_CachePicQC("gfx/late.lmp"), null, "remembered");
  draw.Draw_ClearCachePicQC();
  assertEqual(draw.Draw_CachePicQC("gfx/late.lmp").width, 2, "until cleared");
});

Deno.test("Draw_CachePicQC refuses what is not a pic", () => {
  // conchars is not a qpic lump; the others would read past their end
  assertEqual(draw.Draw_CachePicQC("gfx/conchars"), null, "conchars");
  assertEqual(draw.Draw_CachePicQC("gfx/nothing"), null, "no lump");
  assertEqual(draw.Draw_CachePicQC("constructor"), null, "a property name");
  assertEqual(draw.Draw_CachePicQC("gfx/" + "x".repeat(70)), null, "long");

  const short = new Uint8Array(12);
  new DataView(short.buffer).setInt32(0, 640, true);
  new DataView(short.buffer).setInt32(4, 480, true);
  pak.COM_AddVirtualFile("gfx/short.lmp", short);
  pak.COM_AddVirtualFile("gfx/tiny.lmp", new Uint8Array(4));
  // a .png cut short before its size
  pak.COM_AddVirtualFile(
    "gfx/image.png",
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]),
  );
  for (const name of ["gfx/short.lmp", "gfx/tiny.lmp", "gfx/image.png"]) {
    assertEqual(draw.Draw_CachePicQC(name), null, name);
  }
});

Deno.test("a clip rectangle ends with the frame and with its canvas", () => {
  const log = drawn(() => {
    draw.Draw_SetClipRect(1, 2, 3, 4);
    draw.Draw_BeginFrame();
  });
  assertEqual(
    log.map((op) => op[0]),
    [
      "save",
      "rect",
      "clip",
      "restore",
      "setTransform",
      "clearRect",
      "setTransform",
    ],
    "unclipped before the clear",
  );

  const scaled = drawn(() => {
    draw.Draw_SetClipRect(1, 2, 3, 4);
    draw.Draw_SetCanvasScale(0);
    draw.Draw_ResetClipping(); // already reset
  });
  assertEqual(
    scaled.map((op) => op[0]),
    ["save", "rect", "clip", "restore", "setTransform"],
    "unclipped before the new transform",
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
  draw.Draw_ClearCachePicQC();
  const pixels = [[255, 0, 0, 255], [0, 255, 0, 128]];
  pak.COM_AddVirtualFile("gfx/ext.tga", tga(2, 1, pixels));

  for (const name of ["gfx/ext.tga", "gfx/ext", "gfx/ext.png"]) {
    const pic = draw.Draw_CachePicQC(name);
    assertEqual([pic?.width, pic?.height], [2, 1], name + ": size");
    assertEqual(pic.canvas.pixels, pixels.flat(), name + ": pixels");
  }
  // a name that asks for a .lmp gets no image
  assertEqual(draw.Draw_CachePicQC("gfx/ext.lmp"), null, "gfx/ext.lmp");
});

Deno.test("Draw_CachePicQC: a .png has its size at once and is painted when decoded", async () => {
  draw.Draw_ClearCachePicQC();
  pak.COM_AddVirtualFile("gfx/shot.png", pngHeader(3, 2));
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
    const pic = draw.Draw_CachePicQC("gfx/shot.png");
    assertEqual([pic?.width, pic?.height], [3, 2], "size");
    assertEqual(pic.canvas.pixels, null, "blank until decoded");
    await until(() => pic.canvas.pixels !== null);
    assertEqual(pic.canvas.pixels, Array.from(decoded), "painted");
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
  draw.Draw_ClearCachePicQC();
  const bytes = makePak("gfx/lazy.tga", tga(1, 1, [[1, 2, 3, 4]]));
  const realFetch = globalThis.fetch;
  const modified = com_args_state.com_modified;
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
  pak.COM_SetLazyPakSize(0);
  try {
    assertEqual(
      await pak.COM_AddPakSequence("http://pak.test/pics/pak0.pak"),
      1,
      "pak added",
    );
    assertEqual(draw.Draw_CachePicQC("gfx/lazy.tga"), null, "not here yet");
    assertEqual(draw.Draw_CachePicQC("gfx/lazy.tga"), null, "still not");
    await until(() => draw.Draw_CachePicQC("gfx/lazy.tga") !== null);
    assertEqual(
      draw.Draw_CachePicQC("gfx/lazy.tga")?.canvas.pixels,
      [1, 2, 3, 4],
      "loaded",
    );
  } finally {
    pak.COM_SetLazyPakSize(pak.COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    com_args_state.com_modified = modified;
  }
});
