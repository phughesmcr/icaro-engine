// vid.ts: pixel ratio, render scale and palette resizes.
import { assertEqual } from "../../support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const {
  VID_ParsePixelRatio,
  VID_ComputePixelRatio,
  VID_GetPixelRatio,
  VID_ResetPixelRatio,
  VID_ParseRenderScale,
  VID_Resize,
} = await import("../../../src/platform/browser/vid.ts");
const { VID_SetPalette, vid, d_8to24table } = await import(
  "../../../src/platform/vid_state.ts"
);
const { R_VrectToViewport } = await import("../../../src/render/gl_rmain.ts");
const { R_InitSky } = await import("../../../src/render/gl_warp.ts");

// VID_GetPixelRatio: the touch-device DPR cap and the web-only ?dpr= override.
Deno.test("VID_ParsePixelRatio reads ?dpr=", () => {
  assertEqual(VID_ParsePixelRatio(""), null, "none");
  assertEqual(VID_ParsePixelRatio("?scale=0.5"), null, "other param");
  assertEqual(VID_ParsePixelRatio("?dpr=1.5"), 1.5, "number");
  assertEqual(VID_ParsePixelRatio("?dpr=native"), "native", "native");
  assertEqual(VID_ParsePixelRatio("?dpr=NATIVE"), "native", "native case");
  assertEqual(VID_ParsePixelRatio("?dpr=9"), 4, "clamped high");
  assertEqual(VID_ParsePixelRatio("?dpr=0.1"), 0.5, "clamped low");
  assertEqual(VID_ParsePixelRatio("?dpr=abc"), null, "invalid");
  assertEqual(VID_ParsePixelRatio("?dpr="), null, "empty");
  assertEqual(VID_ParsePixelRatio("?dpr=0"), null, "zero");
  assertEqual(VID_ParsePixelRatio("?dpr=-2"), null, "negative");
});

Deno.test("VID_ComputePixelRatio caps touch devices at 2, and vid_dprcap caps any", () => {
  for (
    const [dpr, param, touch, cap, want, message] of [
      [3, null, true, 0, 2, "phone capped"],
      [1.5, null, true, 0, 1.5, "under the cap"],
      [3, null, false, 0, 3, "desktop uncapped"],
      [3, "native", true, 0, 3, "native lifts the cap"],
      [3, 1, true, 0, 1, "explicit number"],
      [1, 3, false, 0, 3, "explicit number above device"],
      [undefined, null, true, 0, 1, "missing dpr"],
      [3, null, true, 1, 1, "vid_dprcap 1 on a phone"],
      [3, null, false, 1.5, 1.5, "vid_dprcap applies on desktop"],
      [1, null, true, 2, 1, "vid_dprcap does not raise the ratio"],
      [3, null, true, 3, 3, "vid_dprcap above 2 lifts the touch cap"],
      [3, 2.5, true, 1, 2.5, "?dpr= number beats vid_dprcap"],
      [3, "native", true, 1, 3, "?dpr=native beats vid_dprcap"],
    ]
  ) {
    assertEqual(VID_ComputePixelRatio(dpr, param, touch, cap), want, message);
  }
});

function withWindow(win, fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    value: win,
    configurable: true,
    writable: true,
  });
  VID_ResetPixelRatio();
  try {
    fn();
  } finally {
    if (had !== undefined) Object.defineProperty(globalThis, "window", had);
    else delete globalThis.window;
    VID_ResetPixelRatio();
  }
}

function media(coarse, fine, hover = false) {
  const matches = {
    "(pointer: coarse)": coarse,
    "(any-pointer: fine)": fine,
    "(any-hover: hover)": hover,
  };
  return (q) => ({ matches: matches[q] === true });
}

Deno.test("VID_GetPixelRatio detects touch-primary devices", () => {
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 2, "phone");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(false, true),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 3, "desktop");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, true, true),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 3, "touch laptop with a mouse");
  });
  // hover alone, with no fine pointer, is still a phone
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, false, true),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 2, "coarse and hover only");
  });
  // measured on a Galaxy S25 Ultra: the stylus is fine but can't hover
  withWindow({
    devicePixelRatio: 3.5,
    location: { search: "" },
    matchMedia: media(true, true, false),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 2, "phone with a stylus");
  });
  withWindow({ devicePixelRatio: 3 }, () => {
    assertEqual(VID_GetPixelRatio(), 3, "no matchMedia or location");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "?dpr=native" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 3, "?dpr=native");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "?dpr=1" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(VID_GetPixelRatio(), 1, "?dpr=1");
  });
});

// VID_ParseRenderScale: the web-only ?scale= option for weak GPUs.

// vid.ts alone hits a pre-existing import cycle (render.ts vrect_t TDZ);
// load the renderer graph in its safe order first.
Deno.test("VID_ParseRenderScale reads ?scale=, clamps it, and defaults to full resolution", () => {
  assertEqual(VID_ParseRenderScale(""), 1, "no query");
  assertEqual(VID_ParseRenderScale("?game=rogue"), 1, "no scale");
  assertEqual(VID_ParseRenderScale("?scale=0.5"), 0.5, "half");
  assertEqual(
    VID_ParseRenderScale("?game=hipnotic&scale=0.75"),
    0.75,
    "with another param",
  );
  assertEqual(VID_ParseRenderScale("?scale=0.1"), 0.25, "clamped low");
  assertEqual(VID_ParseRenderScale("?scale=2"), 1, "clamped high");
  assertEqual(VID_ParseRenderScale("?scale=abc"), 1, "invalid");
  assertEqual(VID_ParseRenderScale("?scale="), 1, "empty");
  assertEqual(VID_ParseRenderScale("?scale=Infinity"), 1, "infinite");
});

// id's R_SetupGL measures y from the bottom for glViewport; three.js
// setViewport measures it from the top.
Deno.test("R_VrectToViewport measures y from the top of the canvas", () => {
  // 760x473 overlay, UI scale 2, drawing buffer 1520x946 at pixel ratio 2
  const viewport = (vrect) =>
    R_VrectToViewport(new Float64Array(4), vrect, 2, 1, 1520, 946, 2);

  // viewsize 100 above an opaque status bar: the view starts at the top
  const full = viewport({ x: 0, y: 0, width: 760, height: 425 });
  assertEqual(full[1], 0, "full width view's top");
  assertEqual(full[3], 425, "full width view's height");

  // viewsize 60: gl_screen.ts centres the view above the status bar. GLQuake's
  // one-pixel expansion is half a CSS pixel here, and only on the top edge.
  const small = viewport({ x: 152, y: 71, width: 456, height: 283 });
  assertEqual(small[1], 70.5, "small view's top");
  assertEqual(small[1] + small[3], 71 + 283, "small view's bottom");
});

// R_SetupGL's viewport must not depend on ?scale=: the view rectangle is in
// 2D overlay pixels, and only the WebGL buffer shrinks.
Deno.test("R_VrectToViewport gives the same viewport at every render scale", () => {
  // 760x473 CSS page at devicePixelRatio 2, UI scale 2, status bar visible
  const vrect = { x: 0, y: 0, width: 760, height: 402 };
  const uiScale = 2;
  const full = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    1,
    1520,
    946,
    2,
  );
  const half = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    0.5,
    760,
    473,
    1,
  );
  const quarter = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    0.25,
    380,
    236.5,
    0.5,
  );

  for (let i = 0; i < 4; i++) {
    // GLQuake's one-pixel expansion is in buffer pixels, so it may differ by under one CSS pixel
    if (Math.abs(full[i] - half[i]) > 1) {
      throw new Error(`scale 0.5 component ${i}: ${full[i]} vs ${half[i]}`);
    }
    if (Math.abs(full[i] - quarter[i]) > 2) {
      throw new Error(`scale 0.25 component ${i}: ${full[i]} vs ${quarter[i]}`);
    }
  }

  // Without the render scale the view would come out twice as big
  const wrong = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    1,
    760,
    473,
    1,
  );
  if (Math.abs(wrong[2] - full[2]) < 100) {
    throw new Error("test does not detect a missing render scale");
  }
});

// TEX-2: VID_SetPalette clears only the alpha of index 255, as gl_vidnt.c
// does. XR-3: the resize handler leaves the drawing buffer alone while an XR
// session is presenting.

// vid.ts alone hits a pre-existing import cycle; load the renderer graph first.
Deno.test("palette index 255 keeps its colour and loses only its alpha", () => {
  const palette = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    palette[i * 3] = i;
    palette[i * 3 + 1] = 255 - i;
    palette[i * 3 + 2] = 7;
  }

  // Quake's index 255 colour
  palette[765] = 159;
  palette[766] = 91;
  palette[767] = 83;

  VID_SetPalette(palette);

  assertEqual(d_8to24table[255], (83 << 16) | (91 << 8) | 159, "index 255");
  assertEqual(d_8to24table[255] >>> 24, 0, "index 255 alpha");
  assertEqual(d_8to24table[254] >>> 24, 255, "index 254 alpha");
  assertEqual(d_8to24table[0] >>> 24, 255, "index 0 alpha");

  // R_InitSky reads alpha from the table: the front layer's 255 texels are
  // still transparent, now with the palette colour under them. The back
  // layer is forced opaque.
  const width = 256, height = 128;
  const data = new Uint8Array(width * height);
  data.fill(255);
  const sky = R_InitSky({ data, offsets: [0], width, height }, d_8to24table);
  assertEqual(
    sky.alphaTexture.image.data[3],
    0,
    "front 255 texel stays transparent",
  );
  assertEqual(sky.alphaTexture.image.data[0], 159, "front 255 texel keeps red");
  assertEqual(sky.alphaTexture.image.data[2], 83, "front 255 texel keeps blue");
  assertEqual(
    sky.solidTexture.image.data[0],
    159,
    "back 255 texel has the palette colour",
  );
  assertEqual(sky.solidTexture.image.data[3], 255, "back layer is opaque");
});

Deno.test("the resize handler skips a presenting session and resyncs afterwards", () => {
  const calls = [];
  const renderer = {
    xr: { isPresenting: true },
    setSize(w, h) {
      calls.push(["size", w, h]);
    },
    setPixelRatio(r) {
      calls.push(["ratio", r]);
    },
  };
  const canvas = { width: 640, height: 480 };
  const savedWidth = vid.width;
  const savedHeight = vid.height;

  globalThis.window = {
    innerWidth: 1000,
    innerHeight: 500,
    devicePixelRatio: 2,
  };

  try {
    VID_Resize(renderer, canvas);
    assertEqual(calls.length, 0, "renderer untouched while presenting");
    assertEqual(canvas.width, 640, "canvas untouched while presenting");
    assertEqual(vid.width, savedWidth, "vid untouched while presenting");

    // The sessionend listener calls VID_Resize again
    renderer.xr.isPresenting = false;
    VID_Resize(renderer, canvas);
    assertEqual(canvas.width, 1000, "canvas width");
    assertEqual(canvas.height, 500, "canvas height");
    assertEqual(vid.width, 1000, "vid.width");
    assertEqual(vid.height, 500, "vid.height");
    assertEqual(calls.length, 2, "setSize and setPixelRatio");
    assertEqual(calls[0][1], 1000, "setSize width");

    // A renderer without WebXR resizes as before
    calls.length = 0;
    VID_Resize({
      setSize() {
        calls.push(1);
      },
      setPixelRatio() {},
    }, canvas);
    assertEqual(calls.length, 1, "renderer without xr resizes");
  } finally {
    delete globalThis.window;
    vid.width = savedWidth;
    vid.height = savedHeight;
  }
});
