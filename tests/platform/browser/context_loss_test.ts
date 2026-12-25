import { assertEquals } from "@std/assert";
import { assert, assertEqual } from "../../support/assert.ts";
import { fakeRenderer } from "../../support/render_fakes.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { frontState } from "../../../src/render/frontend/state.ts";
import type { RendererLike } from "../../../src/platform/vid_state.ts";
import type {
  LossPage,
  LossResume,
  RendererRebuild,
} from "../../../src/platform/browser/context_loss.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_lightmap = await import("../../../src/render/lightmap.ts");
await import("../../../src/render/scene_passes.ts");
const { cl } = await import("../../../src/client/session.ts");
const loss = await import("../../../src/platform/browser/context_loss.ts");
const postprocess = await import("../../../src/render/post_process.ts");
const { scrInit, scrUpdateScreen } = await import(
  "../../../src/ui/screen/screen.ts"
);
const { vidState } = await import("../../../src/platform/vid_state.ts");
import { TC_Set } from "../../support/client_bind.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
const console_ = await import("../../../src/console/console.ts");
const cmd = await import("../../../src/console/cmd.ts");
const { TR_BindClient, TR_BlendLightmaps, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
// The drivers this file loads, as a root's compose installs them
const { sysErrorDisplayHook, sysSetErrorDisplay } = await import(
  "../../../src/platform/sys.ts"
);
const { vidShutdown } = await import(
  "../../../src/platform/browser/video.ts"
);
const { vidContextLossInstall } = await import(
  "../../../src/platform/vid_state.ts"
);
const { contextLossDriver } = await import(
  "../../../src/platform/browser/context_loss.ts"
);
// The restore hooks, in the order the page's wiring registers them
const { vidRegisterContextRestoredHook } = await import(
  "../../../src/platform/vid_state.ts"
);
const { csqcRendererRestarted } = await import(
  "../../../src/client/csqc/info.ts"
);
const { rPostprocessContextRestored } = await import(
  "../../../src/render/post_process.ts"
);
const { rGammaContextRestored } = await import("../../../src/render/gamma.ts");
const { rLightmapsContextRestored } = await import(
  "../../../src/render/lightmap.ts"
);
const { rDraw2DContextRestored } = await import(
  "../../../src/render/draw2d_pass.ts"
);
const { rScenePolyContextRestored } = await import(
  "../../../src/render/scene_poly_draw.ts"
);
for (
  const hook of [
    csqcRendererRestarted,
    rPostprocessContextRestored,
    rGammaContextRestored,
    rLightmapsContextRestored,
    rDraw2DContextRestored,
    rScenePolyContextRestored,
  ]
) vidRegisterContextRestoredHook(hook);
vidContextLossInstall(contextLossDriver);
TR_BindClient();

type CanvasListener = (event: { preventDefault: () => void }) => void;

function makeCanvas() {
  const listeners: Record<string, CanvasListener> = {};
  return {
    addEventListener(type: string, fn: CanvasListener) {
      listeners[type] = fn;
    },
    fire(type: string) {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      listeners[type](event);
      return event;
    },
  };
}

Deno.test("context loss pauses drawing; restore re-sends the lightmaps", () => {
  const warn = console.warn;
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  console.warn = () => {};

  try {
    const world = makeBrushModel({
      name: "maps/__ctxloss_world.bsp",
      surfaces: [{
        extents: [16, 16],
        styles: [0, 255, 255, 255],
        samples: [30, 0, 0, 0],
        texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
      }],
    });
    cl.worldmodel = world;
    cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = null;
    TR_BuildLightmaps();

    const tex = gl_lightmap.lightmapTextures[0];
    const dlight = gl_lightmap.lightmapDlightTextures[0];
    assertEqual(tex !== undefined, true, "a lightmap block exists");

    // nothing pending: a blend pass uploads nothing
    const idle = dlight.version;
    TR_BlendLightmaps();
    assertEqual(dlight.version, idle, "no pending rows before the loss");

    loss.glContextLossReset();
    const canvas = makeCanvas();
    const depthCalls: string[] = [];
    loss.glContextLossInit(fakeRenderer({
      domElement: canvas,
      getContext() {
        return {
          depthRange(n: number, f: number) {
            depthCalls.push(n + "," + f);
          },
        };
      },
    }));

    assertEqual(loss.glContextLost(), false, "not lost at start");
    const lostEvent = canvas.fire("webglcontextlost");
    assertEqual(lostEvent.prevented, true, "preventDefault on lost");
    assertEqual(loss.glContextLost(), true, "lost flag set");

    const versionBeforeRestore = tex.version;
    canvas.fire("webglcontextrestored");
    assertEqual(loss.glContextLost(), false, "lost flag cleared");
    assertEqual(depthCalls.join(" "), "0,1", "depthRange reset to 0..1");
    assertEqual(
      tex.version > versionBeforeRestore,
      true,
      "lightmap texture queued for a full upload",
    );

    // and the next blend pass sends the whole dlight block
    const queued = dlight.version;
    TR_BlendLightmaps();
    assertEqual(
      dlight.version > queued,
      true,
      "dlight block uploaded after restore",
    );
  } finally {
    console.warn = warn;
    loss.glContextLossReset();
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

Deno.test("GL_ContextLoss_Init ignores a missing renderer and a canvas without listeners", () => {
  loss.glContextLossReset();
  loss.glContextLossInit(null);
  loss.glContextLossInit(
    Object.assign(fakeRenderer({}), { domElement: null }),
  );
  loss.glContextLossInit(fakeRenderer({ domElement: {} }));
  assertEqual(loss.glContextLost(), false, "still not lost");
});

Deno.test("R_PostprocessContextRestored is safe before a target exists", () => {
  postprocess.rPostprocessContextRestored();
  assertEqual(postprocess.rPostprocessPending(), false, "nothing pending");
  assertEqual(postprocess.rPostprocessSource(), null, "no source");
});

Deno.test("SCR_UpdateScreen draws nothing while the context is lost", () => {
  using _window = stubGlobal("window", {
    location: { search: "" },
    innerWidth: 640,
    innerHeight: 480,
    devicePixelRatio: 1,
  });

  cmd.cbufInit();
  cmd.cmdInit();
  console_.conInit();
  scrInit();

  // scrUpdateScreen's GL_BeginRendering clears the renderer's colour buffer
  let begun = 0;
  const restoreRenderer = TC_Set(vidState, {
    renderer: fakeRenderer({
      clear() {
        begun++;
      },
    }),
  });

  const warn = console.warn;
  console.warn = () => {};

  try {
    const canvas = makeCanvas();
    loss.glContextLossReset();
    loss.glContextLossInit(fakeRenderer({
      domElement: canvas,
      getContext() {
        return null;
      },
    }));

    canvas.fire("webglcontextlost");
    scrUpdateScreen();
    assertEqual(begun, 0, "no GL_BeginRendering while lost");

    canvas.fire("webglcontextrestored");
    try {
      scrUpdateScreen();
    } catch (_e) {
      // the rest of the frame may need a full engine; only the gate matters
    }

    assertEqual(begun, 1, "the frame starts again once restored");
  } finally {
    console.warn = warn;
    restoreRenderer();
    loss.glContextLossReset();
  }
});

Deno.test("a WebGL2 renderer is released on loss and replaced on restore, every time", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const canvas = makeCanvas();
    const calls: string[] = [];
    const names = new Map<RendererLike, string>();
    const make = (name: string) => {
      const r = fakeRenderer({
        domElement: canvas,
        backend: { isWebGLBackend: true },
        onDeviceLost() {},
        getContext: () => null,
      });
      names.set(r, name);
      return r;
    };
    let made = 0;
    const rebuild: RendererRebuild = {
      release: (r) => {
        calls.push(`release ${names.get(r)}`);
      },
      recreate: () => {
        const r = make(`r${++made}`);
        calls.push(`recreate ${names.get(r)}`);
        return Promise.resolve(r);
      },
    };

    loss.glContextLossReset();
    loss.glContextLossInit(make("r0"), rebuild);

    for (let cycle = 0; cycle < 2; cycle++) {
      canvas.fire("webglcontextlost");
      canvas.fire("webglcontextrestored");
      assertEqual(loss.glContextLost(), true, "lost until the renderer exists");
      await Promise.resolve();
      assertEqual(loss.glContextLost(), false, "drawing again");
    }
    assertEqual(
      calls.join(", "),
      "release r0, recreate r1, release r1, recreate r2",
    );

    // lost again while the next renderer is being made: that one goes too
    calls.length = 0;
    canvas.fire("webglcontextlost");
    canvas.fire("webglcontextrestored");
    canvas.fire("webglcontextlost");
    await Promise.resolve();
    assertEqual(loss.glContextLost(), true, "still lost");
    canvas.fire("webglcontextrestored");
    await Promise.resolve();
    assertEqual(loss.glContextLost(), false, "restored by the second event");
    assertEqual(
      calls.join(", "),
      "release r2, recreate r3, release r3, recreate r4",
    );
  } finally {
    console.warn = warn;
    loss.glContextLossReset();
  }
});

/** A WebGPU renderer whose device the test loses */
function makeGpuRenderer(
  name: string,
  domElement: ReturnType<typeof makeCanvas>,
) {
  const { promise: lost, resolve } = Promise.withResolvers<
    { reason: string; message: string }
  >();
  const lose = () => resolve({ reason: "destroyed", message: "test" });
  /** the losses three's own handler was told of */
  const told: string[] = [];
  return fakeRenderer({
    name,
    told,
    domElement,
    backend: { isWebGPUBackend: true, device: { lost, lose } },
    onDeviceLost(info: { message: string }) {
      told.push(info.message);
    },
    getContext: () => null,
  });
}
type GpuRenderer = ReturnType<typeof makeGpuRenderer>;

interface WebGPURig {
  /** the rebuild's, in order */
  calls: string[];
  /** every renderer made */
  all: GpuRenderer[];
  /** whether no new renderer can be made */
  fail: boolean;
  errors: string[];
  reloads: number;
  /** whether the browser keeps the WebGL2 choice */
  keeps: boolean;
  address: string;
  fallbacks: number;
  /** sessionStorage, which outlives the page */
  marks: Map<string, string>;
  page: LossPage;
  /** the next page of the tab, with a device that will be lost for good */
  nextPage(): GpuRenderer;
  rebuild: RendererRebuild;
  lose(r: GpuRenderer): Promise<void>;
}

// A WebGPU renderer whose device the test loses, and a rebuild that makes the
// next one, as video.ts does: it becomes vidState.renderer
function webgpuRig() {
  const canvas = makeCanvas();
  const calls: string[] = [];
  const all: GpuRenderer[] = [];
  const make = () => {
    const r = makeGpuRenderer(`r${all.length}`, canvas);
    all.push(r);
    return r;
  };
  const nameOf = (r: RendererLike) => all.find((made) => made === r)?.name;
  const rig: WebGPURig = {
    calls,
    all,
    fail: false,
    errors: [],
    reloads: 0,
    keeps: false,
    address: "/?room=ABC",
    fallbacks: 0,
    marks: new Map(),
    page: {
      storage: {
        getItem: (k) => rig.marks.get(k) ?? null,
        setItem: (k, v) => rig.marks.set(k, v),
        removeItem: (k) => rig.marks.delete(k),
      },
      reload: () => rig.reloads++,
      fallBack() {
        if (rig.keeps) rig.fallbacks++;
        return rig.keeps;
      },
      address: () => rig.address,
    },
    nextPage() {
      loss.glContextLossReset();
      const r = make();
      vidState.renderer = r;
      loss.glContextLossInit(r, rig.rebuild, rig.page);
      return r;
    },
    rebuild: {
      release: (r) => {
        calls.push(`release ${nameOf(r)}`);
        return Promise.resolve();
      },
      recreate: (webgl) => {
        assertEqual(webgl, false, "the same backend");
        if (rig.fail) return Promise.reject(new Error("no adapter"));
        const r = make();
        calls.push(`recreate ${r.name}`);
        vidState.renderer = r;
        return Promise.resolve(r);
      },
    },
    async lose(r) {
      r.backend.device.lose();
      await new Promise((done) => setTimeout(done, 0));
    },
  };
  vidState.renderer = make();
  return rig;
}

async function withWebGPU(run: (rig: WebGPURig) => Promise<void>) {
  const { warn, error } = console;
  const display = sysErrorDisplayHook();
  const renderer = vidState.renderer;
  console.warn = console.error = () => {};
  try {
    loss.glContextLossReset();
    const rig = webgpuRig();
    sysSetErrorDisplay((message) => rig.errors.push(message));
    loss.glContextLossInit(rig.all[0], rig.rebuild, rig.page);
    await run(rig);
  } finally {
    console.warn = warn;
    console.error = error;
    sysSetErrorDisplay(display);
    vidState.renderer = renderer;
    loss.glContextLossReset();
  }
}

Deno.test("WebGPU devices lost long after their restore are all replaced", async () => {
  let now = 0;
  const realNow = performance.now;
  performance.now = () => now;
  try {
    await withWebGPU(async (rig) => {
      for (let i = 0; i < 8; i++) {
        now += 6000;
        await rig.lose(rig.all[i]);
      }
      assertEqual(rig.all.length, 9);
      assertEqual(loss.glContextLost(), false, "drawing");
      assertEqual(rig.errors.length, 0);
    });
  } finally {
    performance.now = realNow;
  }
});

Deno.test("a real device loss, told to three first, is replaced once", async () => {
  await withWebGPU(async (rig) => {
    const r0 = rig.all[0];
    r0.onDeviceLost({
      api: "WebGPU",
      message: "gone",
      reason: "unknown",
      originalEvent: null,
    });
    assertEqual(loss.glContextLost(), true, "paused at once");
    assertEqual(r0.told.join(), "gone", "three's own handler still runs");
    await rig.lose(r0);
    assertEqual(rig.calls.join(", "), "release r0, recreate r1");
    assertEqual(loss.glContextLost(), false, "drawing again");
  });
});

Deno.test("vidShutdown during a replacement stops it quietly", async () => {
  await withWebGPU(async (rig) => {
    const next = Promise.withResolvers<RendererLike>();
    rig.rebuild.recreate = () => {
      rig.calls.push("recreate");
      return next.promise;
    };
    await rig.lose(rig.all[0]);
    vidState.renderer = null;
    vidShutdown();
    next.reject(new Error("video was shut down"));
    await new Promise((done) => setTimeout(done, 0));
    assertEqual(rig.errors.length, 0, "no reload error");

    // and before it, while the old renderer is being disposed
    loss.glContextLossReset();
    const disposal = Promise.withResolvers<void>();
    rig.rebuild.release = () => disposal.promise;
    const lost = Promise.resolve({ reason: "unknown", message: "gone" });
    const r: RendererLike = { ...rig.all[0] };
    r.backend = { isWebGPUBackend: true, device: { lost } };
    vidState.renderer = r;
    rig.calls.length = 0;
    loss.glContextLossInit(r, rig.rebuild);
    await new Promise((done) => setTimeout(done, 0));
    vidState.renderer = null;
    vidShutdown();
    disposal.resolve();
    await new Promise((done) => setTimeout(done, 0));
    assertEqual(rig.calls.length, 0, "nothing is made");
    assertEqual(rig.errors.length, 0);
  });
});

Deno.test("a device the engine disposed of itself is not replaced", async () => {
  await withWebGPU(async (rig) => {
    vidState.renderer = null; // vidShutdown
    await rig.lose(rig.all[0]);
    assertEqual(rig.calls.length, 0);
    assertEqual(loss.glContextLost(), false);
  });
});

Deno.test("a WebGPU device that keeps being lost asks for a reload", async () => {
  await withWebGPU(async (rig) => {
    for (let i = 0; i < 4; i++) await rig.lose(rig.all[i]);
    assertEqual(rig.all.length, 4, "three new renderers, then no more");
    assertEqual(rig.calls.at(-1), "release r3");
    assertEqual(loss.glContextLost(), true, "drawing stays paused");
    assertEqual(rig.errors.length, 1);
  });
});

Deno.test("a WebGPU device lost for good while loading reloads the page, once", async () => {
  await withWebGPU(async (rig) => {
    rig.fail = true;
    await rig.lose(rig.all[0]);
    assertEqual(rig.reloads, 1, "reloaded");
    assertEqual(rig.errors.length, 0, "and the player isn't asked to");

    // the page that gave is lost too: it asks
    await rig.lose(rig.nextPage());
    assertEqual(rig.reloads, 1, "no loop");
    assertEqual(rig.errors.length, 1, "the player is asked");

    // the player's own reload starts over
    await rig.lose(rig.nextPage());
    assertEqual(rig.reloads, 2, "reloaded again");
  });
});

Deno.test("no new WebGPU device mid-game asks for a reload", async () => {
  let now = 0;
  const realNow = performance.now;
  performance.now = () => now;
  try {
    await withWebGPU(async (rig) => {
      rig.fail = true;
      now = 10_000;
      await rig.lose(rig.all[0]);
      assertEqual(loss.glContextLost(), true, "drawing stays paused");
      assertEqual(rig.reloads, 0, "the game carries on");
      assertEqual(rig.errors.length, 1, "the player is asked");
    });
  } finally {
    performance.now = realNow;
  }
});

Deno.test("no reload where its mark can't be kept, or a new device was had", async () => {
  await withWebGPU(async (rig) => {
    await rig.lose(rig.all[0]);
    assertEqual(rig.reloads, 0, "replaced");

    Object.defineProperty(rig.page, "storage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
    rig.fail = true;
    await rig.lose(rig.nextPage());
    assertEqual(rig.reloads, 0, "it could go round for ever");
    assertEqual(rig.errors.length, 1, "the player is asked");
  });
});

// The leave and the reload run after the loss is handled
const left = () => new Promise((done) => setTimeout(done, 0));

Deno.test("a WebGPU device lost for good reloads into WebGL2, marking the game to carry on", async () => {
  await withWebGPU(async (rig) => {
    const game: LossResume = {
      kind: "single",
      map: "e1m1",
      skill: 2,
      slot: "autosave",
    };
    loss.glContextLossOnLeave(() => Promise.resolve(game));
    rig.fail = true;
    rig.keeps = true;

    // while the page loads, the same backend is tried again first
    await rig.lose(rig.all[0]);
    assertEqual(rig.reloads, 1, "reloaded");
    assertEqual(rig.fallbacks, 0, "with WebGPU still");

    const next = rig.nextPage();
    loss.glContextLossOnLeave(() => Promise.resolve(game));
    await rig.lose(next);
    await left();
    assertEqual(rig.fallbacks, 1, "WebGL2 from now on");
    assertEqual(rig.reloads, 2, "reloaded into it");
    assertEqual(rig.errors.length, 0, "the player isn't asked to");
    const read = () => JSON.stringify(loss.glReadLossResume(rig.page));
    assertEqual(read(), JSON.stringify(game));
    assertEqual(read(), JSON.stringify(game), "kept while the page starts");
    const realNow = Date.now;
    Date.now = () => realNow() + 60 * 60 * 1000;
    try {
      assertEqual(read(), "null", "too old to revive");
    } finally {
      Date.now = realNow;
    }
    assertEqual(rig.marks.size, 0, "and removed");
    const mark = () =>
      rig.marks.set(
        "icaro_gpu_resume",
        JSON.stringify({
          at: realNow(),
          address: rig.address,
          resume: game,
        }),
      );
    mark();
    rig.address = "/?room=OTHER";
    assertEqual(read(), "null", "another link isn't this page's to carry on");
    assertEqual(rig.marks.size, 0);
    rig.address = "/?room=ABC";
    mark();
    loss.glDropLossResume(rig.page);
    assertEqual(read(), "null", "spent once carried on");
  });
});

Deno.test("a mark that can't be read is removed, and nothing carries on", () => {
  const marks = new Map<string, string>();
  const page: LossPage = {
    storage: {
      getItem: (key) => marks.get(key) ?? null,
      setItem: (key, value) => marks.set(key, value),
      removeItem: (key) => marks.delete(key),
    },
    reload() {},
    fallBack: () => false,
    address: () => "/",
  };
  const read = (mark: unknown) => {
    marks.set("icaro_gpu_resume", JSON.stringify(mark));
    return loss.glReadLossResume(page);
  };
  const whole = (resume: unknown) => ({ at: Date.now(), address: "/", resume });
  const single = { kind: "single", map: "e1m1", skill: 1, slot: null };
  const host = {
    kind: "host",
    code: "ABCD",
    ticket: "t",
    map: "dm4",
    maxPlayers: 4,
    hostName: "Host",
    public: true,
    options: { coop: true },
    cvars: { coop: "1" },
  };
  for (const good of [{ kind: "none" }, single, host]) {
    assertEquals(read(whole(good)), good);
    assertEquals(marks.size, 1, "kept while the page starts");
  }
  for (
    const bad of [
      null,
      [],
      { ...whole(single), at: "now" },
      whole(undefined),
      whole({ kind: "other", map: "e1m1" }),
      whole({ ...single, map: 1 }),
      whole({ ...single, skill: "1" }),
      whole({ ...single, slot: 1 }),
      whole({ ...host, ticket: null }),
      whole({ ...host, cvars: null }),
      whole({ ...host, cvars: { coop: 1 } }),
    ]
  ) {
    assertEquals(read(bad), null, JSON.stringify(bad));
    assertEquals(marks.size, 0, "removed: " + JSON.stringify(bad));
  }
});

Deno.test("a WebGPU device that keeps being lost falls back too, even when saving fails", async () => {
  await withWebGPU(async (rig) => {
    loss.glContextLossOnLeave(() => Promise.reject(new Error("no Worker")));
    rig.keeps = true;
    for (let i = 0; i < 4; i++) await rig.lose(rig.all[i]);
    await left();
    assertEqual(rig.fallbacks, 1);
    assertEqual(rig.reloads, 1, "the reload matters more than the save");
    assertEqual(rig.errors.length, 0);
    assertEqual(loss.glReadLossResume(rig.page), null);
  });
});

Deno.test("a WebGL2 renderer that can't be made again asks for a reload, and never takes one", async () => {
  const { warn, error } = console;
  const display = sysErrorDisplayHook();
  console.warn = console.error = () => {};
  try {
    const canvas = makeCanvas();
    const errors: string[] = [];
    let reloads = 0;
    sysSetErrorDisplay((message) => errors.push(message));
    loss.glContextLossReset();
    loss.glContextLossInit(
      fakeRenderer({ domElement: canvas, backend: { isWebGLBackend: true } }),
      {
        release: () => {},
        recreate: () => Promise.reject(new Error("no context")),
      },
      {
        storage: { getItem: () => null, setItem() {}, removeItem() {} },
        reload: () => reloads++,
        fallBack: () => true,
        address: () => "/",
      },
    );
    canvas.fire("webglcontextlost");
    canvas.fire("webglcontextrestored");
    await left();
    assertEqual(reloads, 0, "there is nothing left to fall back to");
    assertEqual(errors.length, 1, "the player is asked");
  } finally {
    console.warn = warn;
    console.error = error;
    sysSetErrorDisplay(display);
    loss.glContextLossReset();
  }
});

Deno.test("the reloaded page's commands bring back a save, a level or a room", () => {
  const single = { kind: "single" as const, map: "e1m1", skill: 2 };
  assertEqual(
    loss.glResumeCommands({ ...single, slot: "autosave/e1m1" }),
    'load "autosave/e1m1"\n',
  );
  assertEqual(
    loss.glResumeCommands({ ...single, slot: null }),
    'skill 2\nmap "e1m1"\n',
    "nothing saved: the level starts again",
  );
  assertEqual(
    loss.glResumeCommands({
      kind: "host",
      code: "ABCD",
      ticket: "t",
      map: "e1m2",
      maxPlayers: 4,
      hostName: "Host",
      public: true,
      options: {},
      cvars: { coop: "1" },
    }),
    'maxplayers 4\nlisten 1\ncoop "1"\nmap "e1m2"\n',
  );
  assertEqual(loss.glResumeCommands({ kind: "none" }), "");
  let threw = false;
  try {
    loss.glResumeCommands({ ...single, slot: 'a";quit' });
  } catch {
    threw = true;
  }
  assert(threw, "a name can't end its quotes");
});

Deno.test("the reloaded page waits for a browser that refuses WebGL2 for a while", async () => {
  let notices = 0;
  let asked = 0;
  const after = (n: number) => () => ++asked > n;
  const pause = () => Promise.resolve();
  const notice = () => notices++;

  assert(await loss.glAwaitWebGL2(notice, after(0), pause), "there at once");
  assertEqual(notices, 0, "nothing to say");
  asked = 0;
  assert(await loss.glAwaitWebGL2(notice, after(20), pause), "there later");
  assertEqual(notices, 1, "said once");
  asked = 0;
  assertEqual(
    await loss.glAwaitWebGL2(notice, after(Infinity), pause),
    false,
    "gives up",
  );
});
