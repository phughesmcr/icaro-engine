// The front-end's Renderer port (render/frontend/renderer.ts): what renderView
// and endFrame write to the view record before the backend reads it, and what
// each call asks of the Scene under it.

import { assertEquals } from "@std/assert";
import { makeBrushModel } from "../../support/brush_model.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { rCreateBrowserRenderer } = await import(
  "../../../apps/web/src/render_browser.ts"
);
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const { clWorld, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
const { clFrame } = await import("../../../src/client/frame.ts");
const { cl } = await import("../../../src/client/session.ts");
const { frontState } = await import("../../../src/render/frontend/state.ts");

TR_BindClient();
const { renderer } = rCreateBrowserRenderer();
renderer.bind(clFrame, clWorld);

Deno.test("renderView fills the view record for a target's view and a later one", () => {
  const view = threeTables.view;
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const oldTarget = clFrame.viewtarget;
  const oldDrawn = clFrame.viewsdrawn;
  const oldGamma = clFrame.v_gamma;
  try {
    cl.worldmodel = null; // the view is refused
    // deno-lint-ignore no-explicit-any
    frontState.rWorldEntity = { model: null } as any; // frontInit's, before a map
    // deno-lint-ignore no-explicit-any
    clFrame.viewtarget = { id: 5 } as any;
    clFrame.v_gamma = 0.6;
    view.viewtarget = -1;
    renderer.renderView(clFrame);
    assertEquals(view.viewtarget, 5, "the target's page");
    assertEquals(view.gamma, 0.6);

    clFrame.viewtarget = null;
    clFrame.viewsdrawn = 1;
    clFrame.v_gamma = 0.9;
    renderer.renderView(clFrame);
    assertEquals(view.viewtarget, -1, "the screen");
    assertEquals(view.viewsdrawn, 1, "a later view");
    assertEquals(view.gamma, 0.9);
  } finally {
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
    clFrame.viewtarget = oldTarget;
    clFrame.viewsdrawn = oldDrawn;
    clFrame.v_gamma = oldGamma;
  }
});

Deno.test("endFrame gives the view record the signon before the scene presents", async () => {
  const { backendScene } = await import("../../../src/render/scene.ts");
  const { present } = backendScene;
  const calls: string[] = [];
  try {
    backendScene.present = () => {
      calls.push(`present, signon ${threeTables.view.signon}`);
    };
    threeTables.view.signon = !clFrame.signon;
    renderer.endFrame(clFrame);
    assertEquals(calls, [`present, signon ${clFrame.signon}`]);
  } finally {
    backendScene.present = present;
  }
});

Deno.test("textureModeChanged has the coloured skins rebuilt", async () => {
  const { customSkinHandle, playerSkinsBind } = await import(
    "../../../src/render/frontend/player_skin.ts"
  );
  const { threeResources } = await import(
    "../../../src/render/model_upload.ts"
  );
  const { rTexture } = await import("../../../src/render/texture_handles.ts");
  const { AliasHdr } = await import("../../../src/sim/model/types_alias.ts");
  const hdr = new AliasHdr();
  hdr.numskins = 1;
  hdr.skinwidth = 1;
  hdr.skinheight = 1;
  hdr.texels = [new Uint8Array(1)];
  const skin = { image: "", upper: 4, lower: 12 };
  playerSkinsBind(threeResources);
  try {
    const handle = customSkinHandle(skin, hdr, 0);
    const first = rTexture(handle);
    renderer.textureModeChanged();
    assertEquals(customSkinHandle(skin, hdr, 0), handle);
    assertEquals(rTexture(handle) === first, false, "a new texture");
    threeResources.disposeTexture(handle);
  } finally {
    playerSkinsBind(null);
  }
});

// Over a Scene that only records its calls

const { backendScene } = await import("../../../src/render/scene.ts");
const { createRenderer } = await import(
  "../../../src/render/frontend/renderer.ts"
);
const { cvarFindVar, cvarSet } = await import("../../../src/console/cvar.ts");
const { cmdExecuteString, cmdServerMayRun } = await import(
  "../../../src/console/cmd.ts"
);
const { cmdState, srcCommand } = await import(
  "../../../src/console/cmd_state.ts"
);
const { vidXRDefaults, vidXRInstall } = await import(
  "../../../src/platform/vid_state.ts"
);
const { newViewRecord } = await import("../../../src/render/shared/tables.ts");
const { skyClearAll, skyLoadSkyBox } = await import(
  "../../../src/render/frontend/sky.ts"
);
const { modelState } = await import(
  "../../../src/sim/model/model_state.ts"
);
const { r_norefresh, rRefdef } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { timeRefresh } = await import(
  "../../../src/render/frontend/startup.ts"
);
const { dlightState } = await import(
  "../../../src/render/frontend/dynamic_light.ts"
);
const { r_part_adaptive } = await import(
  "../../../src/fx/particle_cap.ts"
);
const { skyroom } = await import(
  "../../../src/render/frontend/sky_room.ts"
);
const { r_showbboxes } = await import(
  "../../../src/render/frontend/debug_view.ts"
);
type Scene = import("../../../src/platform/ports/scene_port.ts").Scene;
type RenderFrame =
  import("../../../src/platform/ports/view_port.ts").RenderFrame;
type DebugServerView =
  import("../../../src/platform/ports/view_port.ts").DebugServerView;

function recorder() {
  const calls: string[] = [];
  const view = newViewRecord();
  const note = (name: string) => (...args: unknown[]) =>
    void calls.push([name, ...args].join(" "));
  const warm: (() => void)[] = [];
  const buffers = Promise.resolve({} as never);
  const scene: Scene = {
    resources: {
      ...backendScene.resources,
      textureModeChanged: note("textureMode"),
      setSkyLayers: () => {},
      setSkyBox: note("skybox"),
    },
    tables: { ...backendScene.tables, view },
    init: note("init"),
    beginFrame: note("begin"),
    draw: (pass) => void calls.push(`draw ${pass} ${view.viewsdrawn}`),
    present: () => void calls.push("present " + view.signon),
    draw2D: note("draw2D"),
    warmup: () => void calls.push("warmup " + view.fogDensity),
    whenWarm: (callback) => void warm.push(callback),
    cancelWarmup: note("cancel"),
    readViewBuffers: (w, h) => (calls.push(`read ${w} ${h}`), buffers),
    finish: note("finish"),
    readHeadPose: () => -1,
    gpuStatus: 1,
    gpuSamples: 7,
    gpuTotalMs: 21,
  };
  return { calls, scene, view, warm, buffers, port: createRenderer(scene) };
}

/** A world of one leaf, with no surfaces or textures. */
function tinyWorld(entities = "") {
  return makeBrushModel({
    name: "maps/tiny.bsp",
    root: { contents: -1 },
    surfaces: [],
    textures: [],
    entities,
  });
}

/** Runs `fn` with no world: every view is refused, but still passed on. */
function withoutWorld(fn: () => void): void {
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const { viewtarget, viewsdrawn } = clFrame;
  try {
    cl.worldmodel = null;
    // deno-lint-ignore no-explicit-any
    frontState.rWorldEntity = { model: null } as any;
    clFrame.viewtarget = null;
    clFrame.viewsdrawn = 0;
    fn();
  } finally {
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
    Object.assign(clFrame, { viewtarget, viewsdrawn });
  }
}

Deno.test("the warm-up starts with the first frame's fog in the record", () => {
  const { calls, view, port } = recorder();
  port.session.warmup({
    fog: { density: 0.25, color: [0.5, 0.25, 1, 1], skyfog: 0.75 },
  } as unknown as RenderFrame);
  assertEquals(calls, ["warmup 0.25"]);
  assertEquals([...view.fogColor], [0.5, 0.25, 1, 1]);
  assertEquals(view.skyfog, 0.75);
});

Deno.test("WebXR draws the first view on the screen alone", () => {
  const { calls, port } = recorder();
  port.bind(clFrame, clWorld);
  withoutWorld(() => {
    const draws = () => {
      calls.length = 0;
      for (const drawn of [0, 1]) {
        clFrame.viewsdrawn = drawn;
        clFrame.viewtarget = null;
        port.renderView(clFrame);
        // deno-lint-ignore no-explicit-any
        clFrame.viewtarget = { id: 2 } as any;
        port.renderView(clFrame);
      }
      return calls.length;
    };
    assertEquals(draws(), 4, "outside it, every view");
    vidXRInstall({ ...vidXRDefaults, isXRActive: () => true });
    try {
      assertEquals(draws(), 1);
      assertEquals(calls, ["draw view 0"]);
    } finally {
      vidXRInstall(vidXRDefaults);
    }
  });
});

Deno.test("init gives model loading its uploader and registers the cvars and the commands", () => {
  const { calls, port } = recorder();
  port.bind(clFrame, clWorld);
  modelState.uploader = null;
  port.init();
  assertEquals(modelState.uploader === port.models, true, "the uploader");
  for (
    const name of [
      "r_norefresh",
      "gl_overbright",
      "r_mirroralpha",
      "gl_dlightcap",
      "r_part_rain",
      "r_part_adaptive",
      "vid_quality",
    ]
  ) {
    assertEquals(cvarFindVar(name) !== null, true, name);
  }
  assertEquals(cmdState.cmdFunctions.has("pointfile"), true);
  assertEquals(cmdState.cmdFunctions.has("r_bench"), true);
  assertEquals(cmdServerMayRun("r_bench"), false, "not by stuffcmd");

  // timerefresh draws through this scene, what is bound now
  calls.length = 0;
  withoutWorld(() => cmdExecuteString("timerefresh", srcCommand));
  assertEquals(calls, [], "no map");
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const log = console.log;
  try {
    // deno-lint-ignore no-explicit-any
    cl.worldmodel = {} as any;
    // deno-lint-ignore no-explicit-any
    frontState.rWorldEntity = { model: null } as any;
    console.log = () => {};
    cmdExecuteString("timerefresh", srcCommand);
  } finally {
    console.log = log;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
  }
  assertEquals(calls.length, 130);
  assertEquals([calls[0], calls[1], calls[129]], [
    "finish",
    "draw view 0",
    "finish",
  ]);
});

Deno.test("a changed vid_quality is applied before the scene's frame", () => {
  const { calls, scene, port } = recorder(); // after init: they are registered
  const names = ["vid_quality", "r_particlecap", "gl_dlightcap"];
  const old = names.map((name) => cvarFindVar(name)!.string);
  try {
    port.beginFrame(72, false, 1); // the value at the first frame is applied
    calls.length = 0;
    cvarSet("vid_quality", "0");
    scene.beginFrame = (...args) =>
      void calls.push([...args, cvarFindVar("gl_dlightcap")!.value].join(" "));
    port.beginFrame(60, true, 2);
    assertEquals(calls, ["60 true 2 4"]);
  } finally {
    names.forEach((name, i) => cvarSet(name, old[i]));
    port.beginFrame(72, false, 3);
  }
});

Deno.test("a new map turns the last one's sky off, and takes its own", async () => {
  const { calls, port } = recorder();
  port.bind(clFrame, clWorld);
  try {
    await skyLoadSkyBox("");
    calls.length = 0;
    const oldWorld = cl.worldmodel;
    try {
      cl.worldmodel = tinyWorld('{"_skyroom" "1 2 3"}');
      port.session.newMap(clWorld);
    } finally {
      cl.worldmodel = oldWorld;
    }
    assertEquals(skyroom.enabled, true, "worldspawn's skyroom");
    assertEquals(calls[0], "skybox -1", "the last map's box is off");
  } finally {
    skyClearAll();
  }
});

Deno.test("a new map loads at the bound frame's clock", () => {
  const { view, port } = recorder();
  port.bind(clFrame, clWorld);
  const { worldmodel, time } = cl;
  try {
    cl.worldmodel = tinyWorld();
    cl.time = 4.5;
    view.time = -1;
    port.session.newMap(clWorld);
    assertEquals(view.time, 4.5);
  } finally {
    cl.worldmodel = worldmodel;
    cl.time = time;
    skyClearAll();
  }
});

Deno.test("the debug server's boxes are drawn once it is set, until it is not", () => {
  const { port } = recorder();
  port.bind(clFrame, clWorld);
  let asked = 0;
  const server = {
    active: () => (asked++, false),
  } as unknown as DebugServerView;
  const oldEntity = frontState.rWorldEntity;
  const oldWorld = cl.worldmodel;
  const boxes = r_showbboxes.value;
  const { drawworld } = clFrame;
  try {
    r_showbboxes.value = 1;
    // deno-lint-ignore no-explicit-any
    frontState.rWorldEntity = { model: {} } as any;
    cl.worldmodel = tinyWorld();
    clFrame.drawworld = false;
    port.renderView(clFrame);
    assertEquals(asked, 0);
    port.session.setDebugServer(server);
    port.renderView(clFrame);
    assertEquals(asked, 1);
    port.session.setDebugServer(null);
    port.renderView(clFrame);
    assertEquals(asked, 1);
  } finally {
    r_showbboxes.value = boxes;
    clFrame.drawworld = drawworld;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
  }
});

Deno.test("a colour change rebuilds the player's own skin at once, through the scene", async () => {
  const { playerSkinsBind } = await import(
    "../../../src/render/frontend/player_skin.ts"
  );
  const { AliasHdr } = await import("../../../src/sim/model/types_alias.ts");
  const { mod_alias } = await import("../../../src/sim/model/types.ts");
  const { scene } = recorder();
  const made: number[][] = [];
  const port = createRenderer({
    ...scene,
    resources: {
      ...scene.resources,
      createTexture: (desc) => made.push([desc.width, desc.height]),
    },
  });
  const hdr = new AliasHdr();
  hdr.numskins = 1;
  hdr.skinwidth = 1;
  hdr.skinheight = 1;
  hdr.texels = [new Uint8Array(1)];
  const player = {
    model: { name: "", type: mod_alias, cache: { data: hdr }, md5state: 1 },
    skinnum: 0,
  };
  const entities = [null, null, player];
  try {
    port.session.translatePlayerSkin(1, 0x4c);
    assertEquals(made, [], "no world bound");
    port.bind(clFrame, { ...clWorld, entities } as unknown as typeof clWorld);
    port.session.translatePlayerSkin(0, 0x4c);
    assertEquals(made, [], "no such player");
    port.session.translatePlayerSkin(1, 0x4c);
    assertEquals(made.length, 1);
  } finally {
    playerSkinsBind(null);
  }
});

/** Runs `fn` in a map with one leaf, whose world is not drawn. */
function inTinyWorld(fn: (world: ReturnType<typeof tinyWorld>) => void): void {
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const oldLeaf = frontState.rViewLeaf;
  const { drawworld } = clFrame;
  const { log } = console;
  try {
    const world = cl.worldmodel = tinyWorld();
    // deno-lint-ignore no-explicit-any
    frontState.rWorldEntity = { model: world } as any;
    clFrame.drawworld = false;
    console.log = () => {};
    fn(world);
  } finally {
    console.log = log;
    clFrame.drawworld = drawworld;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
    frontState.rViewLeaf = oldLeaf;
  }
}

Deno.test("beginView finds the view's leaf in the bound world", () => {
  const { port } = recorder();
  port.bind(clFrame, clWorld);
  inTinyWorld((world) => {
    world.leafs!.contents[1] = -3;
    frontState.rViewLeaf = -1;
    assertEquals(port.beginView(new Float32Array([1, 2, 3])), -3);
    assertEquals(frontState.rViewLeaf, 1);
    assertEquals([...port.feedback.rOrigin], [1, 2, 3]);
  });
});

Deno.test("timerefresh sets each of its views up, and r_norefresh stops it", () => {
  const { calls, scene, port } = recorder();
  port.bind(clFrame, clWorld);
  const vieworg = Float32Array.from(rRefdef.vieworg);
  const yaw = rRefdef.viewangles[1];
  const { value } = r_norefresh;
  try {
    inTinyWorld(() => {
      rRefdef.vieworg.set([7, 8, 9]);
      port.beginView(new Float32Array(3));
      calls.length = 0;
      r_norefresh.value = 1;
      timeRefresh(scene, clFrame, clWorld, null);
      assertEquals(calls, []);
      r_norefresh.value = 0;
      timeRefresh(scene, clFrame, clWorld, null);
      assertEquals(calls.length, 130);
      assertEquals([...port.feedback.rOrigin], [7, 8, 9]);
    });
  } finally {
    r_norefresh.value = value;
    rRefdef.vieworg.set(vieworg);
    rRefdef.viewangles[1] = yaw;
  }
});

Deno.test("renderView marks the dynamic lights for the frame it is about to count", () => {
  const { port } = recorder();
  port.bind(clFrame, clWorld);
  withoutWorld(() => {
    dlightState.dlightFrameCount = -1;
    port.renderView(clFrame);
    assertEquals(dlightState.dlightFrameCount, port.feedback.rFrameCount + 1);
  });
});

Deno.test("beginFrame paces the particle cap", () => {
  const { port } = recorder();
  const value = Object.getOwnPropertyDescriptor(r_part_adaptive, "value")!;
  let frames = 0;
  Object.defineProperty(r_part_adaptive, "value", {
    configurable: true,
    get: () => (frames++, 0), // off
  });
  try {
    port.beginFrame(72, false, 1);
  } finally {
    Object.defineProperty(r_part_adaptive, "value", value);
  }
  assertEquals(frames, 1);
});

Deno.test("a changed r_dlightpixel builds the map again for the other way, and nothing else does", () => {
  const { calls, view, scene, port } = recorder();
  port.init();
  port.bind(clFrame, clWorld);
  const { worldmodel } = cl;
  const old = cvarFindVar("r_dlightpixel")!.string;
  try {
    cl.worldmodel = tinyWorld();
    cvarSet("r_dlightpixel", "0");
    port.session.newMap(clWorld);
    assertEquals(view.dlightPixel, false, "off by default: the old way");

    scene.resources.clearWorld = () => void calls.push("clearWorld");
    calls.length = 0;
    port.beginFrame(72, false, 1);
    assertEquals(calls.includes("clearWorld"), false, "unchanged: no rebuild");

    cvarSet("r_dlightpixel", "1");
    calls.length = 0;
    frontState.rFrameCount = 77; // the live models' stamps are in it
    port.beginFrame(72, false, 2);
    assertEquals(frontState.rFrameCount, 77, "the frame count is kept");
    assertEquals(calls.filter((c) => c === "clearWorld").length, 1, "rebuilt");
    assertEquals(
      calls.some((c) => c.startsWith("skybox")),
      false,
      "the sky is left as it is",
    );
    assertEquals(view.dlightPixel, true, "per pixel");
    calls.length = 0;
    port.beginFrame(72, false, 3);
    assertEquals(calls.includes("clearWorld"), false, "once");

    cvarSet("r_dlightpixel", "0");
    port.beginFrame(72, false, 4);
    assertEquals(view.dlightPixel, false, "and back");
  } finally {
    cvarSet("r_dlightpixel", old);
    cl.worldmodel = worldmodel;
    skyClearAll();
  }
});
