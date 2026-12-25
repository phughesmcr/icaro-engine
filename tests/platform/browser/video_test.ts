// video.ts: pixel ratio, render scale and palette resizes.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { fakeRenderer, fakeXr } from "../../support/render_fakes.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { assertEquals, assertRejects } from "@std/assert";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const {
  vidParsePixelRatio,
  vidComputePixelRatio,
  vidCheckSize,
  vidGetPixelRatio,
  vidResetPixelRatio,
  vidParseRenderScale,
  vidResize,
  vidRecreateRenderer,
  vidSetTestCanvas,
  vidShutdown,
  vidChooseWebGL,
} = await import("../../../src/platform/browser/video.ts");
const {
  vidSetPalette,
  vid,
  vid_viewlimit,
  vidState,
  vidViewHardPixels,
  vidViewScale,
  d8to24table,
} = await import(
  "../../../src/platform/vid_state.ts"
);
const { rVrectToViewport } = await import(
  "../../../src/render/scene_passes.ts"
);
const { rInitSky } = await import("../../../src/render/frontend/warp.ts");

// vidGetPixelRatio: the touch-device DPR cap and the web-only ?dpr= override.
Deno.test("VID_ParsePixelRatio reads ?dpr=", () => {
  assertEqual(vidParsePixelRatio(""), null, "none");
  assertEqual(vidParsePixelRatio("?scale=0.5"), null, "other param");
  assertEqual(vidParsePixelRatio("?dpr=1.5"), 1.5, "number");
  assertEqual(vidParsePixelRatio("?dpr=native"), "native", "native");
  assertEqual(vidParsePixelRatio("?dpr=NATIVE"), "native", "native case");
  assertEqual(vidParsePixelRatio("?dpr=9"), 4, "clamped high");
  assertEqual(vidParsePixelRatio("?dpr=0.1"), 0.5, "clamped low");
  assertEqual(vidParsePixelRatio("?dpr=abc"), null, "invalid");
  assertEqual(vidParsePixelRatio("?dpr="), null, "empty");
  assertEqual(vidParsePixelRatio("?dpr=0"), null, "zero");
  assertEqual(vidParsePixelRatio("?dpr=-2"), null, "negative");
});

Deno.test("VID_ComputePixelRatio caps touch devices at 2", () => {
  for (
    const [dpr, param, touch, want, message] of [
      [3, null, true, 2, "phone capped"],
      [1.5, null, true, 1.5, "under the cap"],
      [3, null, false, 3, "desktop uncapped"],
      [3, "native", true, 3, "native lifts the cap"],
      [3, 1, true, 1, "explicit number"],
      [1, 3, false, 3, "explicit number above device"],
      [NaN, null, true, 1, "missing dpr"],
    ] satisfies [
      dpr: number,
      param: number | "native" | null,
      touch: boolean,
      want: number,
      message: string,
    ][]
  ) {
    assertEqual(vidComputePixelRatio(dpr, param, touch), want, message);
  }
});

function withWindow(win: object, fn: () => void) {
  using _window = stubGlobal("window", win);
  vidResetPixelRatio();
  try {
    fn();
  } finally {
    vidResetPixelRatio();
  }
}

function media(coarse: boolean, fine: boolean, hover = false) {
  const matches: Record<string, boolean> = {
    "(pointer: coarse)": coarse,
    "(any-pointer: fine)": fine,
    "(any-hover: hover)": hover,
  };
  return (q: string) => ({ matches: matches[q] === true });
}

Deno.test("VID_GetPixelRatio detects touch-primary devices", () => {
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(vidGetPixelRatio(), 2, "phone");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(false, true),
  }, () => {
    assertEqual(vidGetPixelRatio(), 3, "desktop");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, true, true),
  }, () => {
    assertEqual(vidGetPixelRatio(), 3, "touch laptop with a mouse");
  });
  // hover alone, with no fine pointer, is still a phone
  withWindow({
    devicePixelRatio: 3,
    location: { search: "" },
    matchMedia: media(true, false, true),
  }, () => {
    assertEqual(vidGetPixelRatio(), 2, "coarse and hover only");
  });
  // measured on a Galaxy S25 Ultra: the stylus is fine but can't hover
  withWindow({
    devicePixelRatio: 3.5,
    location: { search: "" },
    matchMedia: media(true, true, false),
  }, () => {
    assertEqual(vidGetPixelRatio(), 2, "phone with a stylus");
  });
  withWindow({ devicePixelRatio: 3 }, () => {
    assertEqual(vidGetPixelRatio(), 3, "no matchMedia or location");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "?dpr=native" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(vidGetPixelRatio(), 3, "?dpr=native");
  });
  withWindow({
    devicePixelRatio: 3,
    location: { search: "?dpr=1" },
    matchMedia: media(true, false),
  }, () => {
    assertEqual(vidGetPixelRatio(), 1, "?dpr=1");
  });
});

// vidParseRenderScale: the web-only ?scale= option for weak GPUs.

// video.ts alone hits a pre-existing import cycle (refdef.ts VRect TDZ);
// load the renderer graph in its safe order first.
Deno.test("VID_ParseRenderScale reads ?scale=, clamps it, and defaults to full resolution", () => {
  assertEqual(vidParseRenderScale(""), 1, "no query");
  assertEqual(vidParseRenderScale("?game=rogue"), 1, "no scale");
  assertEqual(vidParseRenderScale("?scale=0.5"), 0.5, "half");
  assertEqual(
    vidParseRenderScale("?game=hipnotic&scale=0.75"),
    0.75,
    "with another param",
  );
  assertEqual(vidParseRenderScale("?scale=0.1"), 0.25, "clamped low");
  assertEqual(vidParseRenderScale("?scale=2"), 1, "clamped high");
  assertEqual(vidParseRenderScale("?scale=abc"), 1, "invalid");
  assertEqual(vidParseRenderScale("?scale="), 1, "empty");
  assertEqual(vidParseRenderScale("?scale=Infinity"), 1, "infinite");
});

// id's R_SetupGL measures y from the bottom for glViewport; three.js
// setViewport measures it from the top.
Deno.test("vid_viewlimit caps the 3D view's pixels, under r_scale and over vid_dynres", () => {
  const old = { ...vidState };
  const oldLimit = vid_viewlimit.value;
  try {
    for (
      const [lines, w, h, div, dyn, want, hard, message] of [
        [1440, 2560, 1440, 1, 1, 1, false, "at the limit"],
        [1440, 3840, 2160, 1, 1, 2 / 3, false, "4K is stretched smoothly"],
        [1440, 2160, 3840, 1, 1, 2 / 3, false, "the same pixels, upright"],
        [1440, 824, 1830, 1, 1, 1, false, "a phone is under it"],
        [0, 7680, 4320, 1, 1, 1, false, "no limit"],
        [
          1440,
          3840,
          2160,
          1,
          0.5,
          1 / 3,
          false,
          "a vid_dynres step shrinks it",
        ],
        [1440, 1440, 900, 1, 0.5, 0.5, true, "a step with no limit in force"],
        [1440, 3840, 2160, 4, 1, 1 / 4, true, "r_scale is already below it"],
        [1440, 7680, 4320, 2, 1, 1 / 3, true, "r_scale keeps hard pixels"],
      ] satisfies [
        lines: number,
        w: number,
        h: number,
        div: number,
        dyn: number,
        want: number,
        hard: boolean,
        message: string,
      ][]
    ) {
      vid_viewlimit.value = lines;
      vidState.vidScaleDiv = div;
      vidState.vidDynScale = dyn;
      vidState.vidRenderScale = dyn / div;
      const scale = vidViewScale(w * h);
      assertEqual(Math.abs(scale - want) < 1e-9, true, `${message}: ${scale}`);
      assertEqual(vidViewHardPixels(w * h), hard, message);
    }
  } finally {
    Object.assign(vidState, old);
    vid_viewlimit.value = oldLimit;
  }
});

Deno.test("R_VrectToViewport measures y from the top of the canvas", () => {
  // 760x473 overlay, UI scale 2, drawing buffer 1520x946 at pixel ratio 2
  const viewport = (vrect: Int32Array) =>
    rVrectToViewport(new Float64Array(4), vrect, 2, 1520, 946, 2);

  // viewsize 100 above an opaque status bar: the view starts at the top
  const full = viewport(Int32Array.of(0, 0, 760, 425));
  assertEqual(full[1], 0, "full width view's top");
  assertEqual(full[3], 425, "full width view's height");

  // viewsize 60: screen/view_size.ts centres the view above the status bar. GLQuake's
  // one-pixel expansion is half a CSS pixel here, and only on the top edge.
  const small = viewport(Int32Array.of(152, 71, 456, 283));
  assertEqual(small[1], 70.5, "small view's top");
  assertEqual(small[1] + small[3], 71 + 283, "small view's bottom");
});

// rSetupGL's viewport is the view's rectangle on the canvas, whatever the
// render scale: a render scale shrinks the view's target (post_process.ts),
// and not the canvas.
Deno.test("R_VrectToViewport scales the view rectangle to the canvas's pixels", () => {
  // 760x473 CSS page at devicePixelRatio 2, UI scale 2, status bar visible
  const vrect = Int32Array.of(0, 0, 760, 402); // x, y, width, height
  const full = rVrectToViewport(new Float64Array(4), vrect, 2, 1520, 946, 2);
  assertEqual(full[2], 760, "the page's width in CSS pixels");
  assertEqual(full[3], 402, "the view's height");
});

// TEX-2: vidSetPalette clears only the alpha of index 255, as gl_vidnt.c
// does. XR-3: the resize handler leaves the drawing buffer alone while an XR
// session is presenting.

// video.ts alone hits a pre-existing import cycle; load the renderer graph first.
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

  vidSetPalette(palette);

  assertEqual(d8to24table[255], (83 << 16) | (91 << 8) | 159, "index 255");
  assertEqual(d8to24table[255] >>> 24, 0, "index 255 alpha");
  assertEqual(d8to24table[254] >>> 24, 255, "index 254 alpha");
  assertEqual(d8to24table[0] >>> 24, 255, "index 0 alpha");

  // rInitSky reads alpha from the table: the front layer's 255 texels are
  // still transparent, now with the palette colour under them. The back
  // layer is forced opaque.
  const width = 256, height = 128;
  const data = new Uint8Array(width * height);
  data.fill(255);
  const sky = rInitSky({ data, offsets: [0], width, height }, d8to24table);
  assertExists(sky);
  assertEqual(
    sky.alpha[3],
    0,
    "front 255 texel stays transparent",
  );
  assertEqual(sky.alpha[0], 159, "front 255 texel keeps red");
  assertEqual(sky.alpha[2], 83, "front 255 texel keeps blue");
  assertEqual(
    sky.solid[0],
    159,
    "back 255 texel has the palette colour",
  );
  assertEqual(sky.solid[3], 255, "back layer is opaque");
});

/** A canvas with only `parts`, which is all video.ts reads of it */
const fakeCanvas = (parts: Partial<HTMLCanvasElement> = {}) =>
  parts as HTMLCanvasElement;

Deno.test("the resize handler skips a presenting session and resyncs afterwards", async () => {
  const calls: [name: string, ...sizes: number[]][] = [];
  const xr = { isPresenting: true };
  const renderer = fakeRenderer({
    xr: fakeXr(xr),
    setSize(w, h) {
      calls.push(["size", w, h]);
    },
    setPixelRatio(r) {
      calls.push(["ratio", r]);
    },
  });
  const canvas = fakeCanvas({ width: 640, height: 480 });
  const savedWidth = vid.width;
  const savedHeight = vid.height;

  using _window = stubGlobal("window", {
    innerWidth: 1000,
    innerHeight: 500,
    devicePixelRatio: 2,
  });

  try {
    vidResize(renderer, canvas);
    assertEqual(calls.length, 0, "renderer untouched while presenting");
    assertEqual(canvas.width, 640, "canvas untouched while presenting");
    assertEqual(vid.width, savedWidth, "vid untouched while presenting");

    // The sessionend listener calls vidResize again
    xr.isPresenting = false;
    vidResize(renderer, canvas);
    assertEqual(canvas.width, 1000, "canvas width");
    assertEqual(canvas.height, 500, "canvas height");
    assertEqual(vid.width, 1000, "vid.width");
    assertEqual(vid.height, 500, "vid.height");
    assertEqual(calls.length, 2, "setSize and setPixelRatio");
    assertEqual(calls[0][1], 1000, "setSize width");
    assertEqual(calls[1][1], vidGetPixelRatio(), "setPixelRatio");

    // The render scale sizes the 3D target only, not the canvas
    const { vidState } = await import("../../../src/platform/vid_state.ts");
    const savedScale = vidState.vidRenderScale;
    try {
      vidState.vidRenderScale = 0.5;
      calls.length = 0;
      vidResize(renderer, canvas);
      assertEqual(calls[1][1], vidGetPixelRatio(), "ratio ignores the scale");
    } finally {
      vidState.vidRenderScale = savedScale;
    }

    // A renderer without WebXR resizes as before
    calls.length = 0;
    const plain = fakeRenderer({
      setSize(w, h) {
        calls.push(["size", w, h]);
      },
      setPixelRatio() {},
    });
    vidResize(plain, canvas);
    assertEqual(calls.length, 1, "renderer without xr resizes");
  } finally {
    vid.width = savedWidth;
    vid.height = savedHeight;
  }
});

interface GPUCalls {
  requests: number;
  /** the timers set, in ms */
  delays: number[];
}

// navigator.gpu giving these adapters in turn, and a setTimeout that runs at
// once and records the delay
async function withGPU(
  adapters: (ReturnType<typeof fakeAdapter> | null)[],
  run: (gpu: GPUCalls, state: typeof vidState) => Promise<void>,
) {
  const had = Object.getOwnPropertyDescriptor(navigator, "gpu");
  const gpu: GPUCalls = { requests: 0, delays: [] };
  Object.defineProperty(navigator, "gpu", {
    configurable: true,
    value: {
      requestAdapter: () => Promise.resolve(adapters[gpu.requests++] ?? null),
    },
  });
  using _timeout = stubGlobal("setTimeout", (done: () => void, ms: number) => {
    gpu.delays.push(ms);
    queueMicrotask(done);
    return 0;
  });
  const { vidState } = await import("../../../src/platform/vid_state.ts");
  const saved = vidState.renderer;
  try {
    await run(gpu, vidState);
  } finally {
    if (had === undefined) Reflect.deleteProperty(navigator, "gpu");
    else Object.defineProperty(navigator, "gpu", had);
    vidSetTestCanvas(null);
    vidState.renderer = saved;
  }
}

interface FakeDevice extends GPUDevice {
  descriptor?: GPUDeviceDescriptor;
  /** the calls that free it or its renderer */
  log: string[];
}

function fakeDevice(descriptor?: GPUDeviceDescriptor): FakeDevice {
  const log: string[] = [];
  const parts: Partial<FakeDevice> = {
    descriptor,
    log,
    destroy() {
      log.push("destroy");
    },
  };
  // only the parts that vidRecreateRenderer and the tests read
  return parts as FakeDevice;
}

function fakeAdapter(
  requestDevice = (descriptor?: GPUDeviceDescriptor) =>
    Promise.resolve(fakeDevice(descriptor)),
) {
  return {
    features: new Set(["timestamp-query", "not-one-of-threes"]),
    requestDevice,
  };
}

interface Made {
  target: HTMLCanvasElement;
  useWebGL: boolean;
  device?: FakeDevice;
}

// A factory for vidSetTestCanvas that records what it was asked for
function recorder(made: Made[]): Parameters<typeof vidSetTestCanvas>[1] {
  return (target, useWebGL, gpuDevice) => {
    // fakeAdapter's, the only one there is
    const device = gpuDevice as FakeDevice | undefined;
    made.push({ target, useWebGL, device });
    const log = device?.log ?? [];
    return Promise.resolve(fakeRenderer({
      dispose: async () => {
        await Promise.resolve();
        log.push("dispose");
      },
    }));
  };
}

Deno.test("a window that grows after its last resize event fires one more", () => {
  const { renderer } = vidState;
  const { width, height } = vid;
  const canvas = fakeCanvas({ width: 896, height: 304 });
  const r = fakeRenderer({ setSize() {}, setPixelRatio() {} });
  let events = 0;
  const page = {
    innerWidth: 896,
    innerHeight: 304,
    devicePixelRatio: 2,
    // the page's listener, as vidInit adds it
    dispatchEvent: (e: Event) => {
      assertEqual(e.type, "resize");
      events++;
      vidResize(r, canvas);
      return true;
    },
  };
  using _window = stubGlobal("window", page);
  try {
    vidState.renderer = r;
    vidSetTestCanvas(canvas);
    vidResize(r, canvas);
    events = 0;
    vidCheckSize();
    assertEqual(events, 0, "the size the event gave");

    page.innerHeight = 350; // 50 ms later, with no event
    vidCheckSize();
    assertEqual([events, vid.height, canvas.height].join(), "1,350,350");
    vidCheckSize();
    assertEqual(events, 1, "once");

    // a headset owns the size: sessionend resizes
    r.xr = fakeXr({ isPresenting: true });
    page.innerHeight = 304;
    vidCheckSize();
    assertEqual(events, 1, "presenting");

    // lost: there is nothing to resize until the new one is made
    vidState.renderer = null;
    vidCheckSize();
    assertEqual(events, 1, "no renderer");
  } finally {
    vidSetTestCanvas(null);
    vidState.renderer = renderer;
    vid.width = width;
    vid.height = height;
  }
});

Deno.test("vidRecreateRenderer keeps the canvas and the backend", async () => {
  await withGPU([fakeAdapter()], async (gpu, vidState) => {
    const canvas = fakeCanvas();
    const made: Made[] = [];
    vidSetTestCanvas(null);
    await assertRejects(() => vidRecreateRenderer(false), Error, "no canvas");

    vidSetTestCanvas(canvas, recorder(made));
    for (const webgl of [false, true]) {
      const r = await vidRecreateRenderer(webgl);
      assertEqual(vidState.renderer, r, "it is the renderer");
      assertEqual(made.at(-1)?.target, canvas, "on the same canvas");
      assertEqual(made.at(-1)?.useWebGL, webgl, "with the same backend");
    }
    assertEqual(gpu.requests, 1, "WebGL2 asks for no adapter");
    assertEqual(made[1].device, undefined);
    assertEqual(
      [...made[0].device?.descriptor?.requiredFeatures ?? []].join(),
      "timestamp-query",
      "the features three asks for",
    );

    vidSetTestCanvas(canvas, () => Promise.reject(new Error("no renderer")));
    const before = vidState.renderer;
    await assertRejects(() => vidRecreateRenderer(true), Error, "no renderer");
    assertEqual(vidState.renderer, before, "a failure changes nothing");
  });
});

Deno.test("the device given to three is destroyed with its renderer", async () => {
  const device = fakeDevice();
  const adapter = fakeAdapter(() => Promise.resolve(device));
  await withGPU([adapter, adapter], async (_gpu, vidState) => {
    vidSetTestCanvas(fakeCanvas(), recorder([]));
    const r = await vidRecreateRenderer(false);
    assertEqual(device.log.length, 0, "kept while it draws");
    await r.dispose();
    assertEqual(device.log.join(), "dispose,destroy", "after three's dispose");

    device.log.length = 0;
    vidSetTestCanvas(
      fakeCanvas(),
      () => Promise.reject(new Error("no renderer")),
    );
    const before = vidState.renderer;
    await assertRejects(() => vidRecreateRenderer(false), Error, "no renderer");
    assertEqual(device.log.join(), "destroy", "a failed one leaves no device");
    assertEqual(vidState.renderer, before, "a failure changes nothing");
  });
});

// A canvas vidShutdown leaves alone
const detached = () => fakeCanvas({ parentNode: null });

Deno.test("vidShutdown ends the adapter retry", async () => {
  await withGPU([null, fakeAdapter()], async (gpu, vidState) => {
    const made: Made[] = [];
    vidSetTestCanvas(detached(), recorder(made));
    const { promise: atRetry, resolve: waiting } = Promise.withResolvers<
      void
    >();
    using _timeout = stubGlobal("setTimeout", () => {
      waiting(); // and never fires
      return 0;
    });
    const rejected = assertRejects(
      () => vidRecreateRenderer(false),
      Error,
      "shut down",
    );
    await atRetry;
    vidState.renderer = null;
    vidShutdown();
    await rejected;
    assertEqual(gpu.requests, 1, "no second request");
    assertEqual(made.length, 0);
  });
});

Deno.test("a device or renderer made after vidShutdown is dropped", async () => {
  const device = fakeDevice();
  const late = fakeAdapter(() => {
    vidShutdown();
    return Promise.resolve(device);
  });
  await withGPU([late, fakeAdapter()], async (_gpu, vidState) => {
    vidState.renderer = null;
    const made: Made[] = [];
    vidSetTestCanvas(detached(), recorder(made));
    await assertRejects(() => vidRecreateRenderer(false), Error, "shut down");
    assertEqual(device.log.join(), "destroy");
    assertEqual(made.length, 0);

    // while three initializes it
    const log: string[] = [];
    vidSetTestCanvas(detached(), () => {
      vidShutdown();
      return Promise.resolve(fakeRenderer({
        dispose() {
          log.push("dispose");
          return Promise.resolve();
        },
      }));
    });
    await assertRejects(() => vidRecreateRenderer(true), Error, "shut down");
    assertEqual(log.join(), "dispose");
    assertEqual(vidState.renderer, null);
  });
});

Deno.test("vidRecreateRenderer asks for an adapter once more", async () => {
  await withGPU([null, fakeAdapter()], async (gpu) => {
    const made: Made[] = [];
    vidSetTestCanvas(fakeCanvas(), recorder(made));
    await vidRecreateRenderer(false);
    assertEqual(gpu.requests, 2);
    assertEqual(gpu.delays.join(), "1000", "after a short wait");
    assertEqual(made.length, 1);
  });
});

Deno.test("vidRecreateRenderer makes no renderer without an adapter", async () => {
  await withGPU([null, null, fakeAdapter()], async (gpu) => {
    const made: Made[] = [];
    vidSetTestCanvas(fakeCanvas(), recorder(made));
    await assertRejects(
      () => vidRecreateRenderer(false),
      Error,
      "no WebGPU adapter",
    );
    assertEqual(gpu.requests, 2, "one retry, no more");
    assertEqual(made.length, 0, "three is not asked, so it can't fall back");
  });
});

Deno.test("automatic picks WebGL2 only where there is immersive VR", async () => {
  const asked: XRSessionMode[] = [];
  const xr = (answer: Promise<boolean>) => ({
    isSessionSupported(mode: XRSessionMode) {
      asked.push(mode);
      return answer;
    },
  });
  const headset = xr(Promise.resolve(true));
  const agent = (platform: string, end: string) =>
    `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/138.0.0.0 ${end}/537.36`;
  const quest = agent("X11; Linux x86_64; Quest 3", "VR Safari");
  const questMobile = agent("Linux; Android 12; Quest 3", "Mobile VR Safari");
  const phone = agent("Linux; Android 10; K", "Mobile Safari");

  // a choice stands, and nothing is asked
  assertEquals(await vidChooseWebGL(null, "webgpu", headset, quest), false);
  assertEquals(await vidChooseWebGL(null, "webgl", headset, quest), true);
  assertEquals(await vidChooseWebGL("webgpu", "webgl", headset, quest), false);
  assertEquals(await vidChooseWebGL("webgl", "auto", headset, quest), true);
  // an Android phone's yes is its Cardboard support, so it isn't asked
  assertEquals(await vidChooseWebGL(null, "auto", headset, phone), false);
  assertEquals(await vidChooseWebGL(null, "webgl", headset, phone), true);
  assertEquals(asked, []);

  assertEquals(await vidChooseWebGL(null, "auto", headset, quest), true);
  assertEquals(asked, ["immersive-vr"]);
  assertEquals(await vidChooseWebGL(null, "auto", headset, questMobile), true);
  const no = xr(Promise.resolve(false));
  assertEquals(await vidChooseWebGL(null, "auto", no, quest), false);
  assertEquals(await vidChooseWebGL(null, "auto", undefined, quest), false);
  const refused = xr(Promise.reject(new Error("SecurityError")));
  assertEquals(await vidChooseWebGL(null, "auto", refused, quest), false);
  const silent = xr(new Promise(() => {}));
  assertEquals(await vidChooseWebGL(null, "auto", silent, quest, 1), false);
});

Deno.test("rInitSky's flat colour is the front layer's opaque average", () => {
  const table = new Uint32Array(256);
  table[1] = 0xff000000 | 200; // red
  table[2] = 0xff000000 | (100 << 16); // blue
  // a 4x1 sky: the front layer (index 0 is see-through), then the back
  const data = new Uint8Array([1, 2, 5, 5]);
  const flat = (front: number[]) => {
    data.set(front);
    const sky = rInitSky({ data, offsets: [0], width: 4, height: 1 }, table);
    assertExists(sky);
    return sky.flat;
  };
  assertEqual(String(flat([1, 2])), String([100 / 255, 0, 50 / 255]), "both");
  assertEqual(String(flat([0, 2])), String([0, 0, 100 / 255]), "one opaque");
  assertEqual(String(flat([0, 0])), "0,0,0", "none opaque");
});
