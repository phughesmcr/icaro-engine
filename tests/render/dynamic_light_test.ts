// dynamic_light.ts: lightmaps, light styles and dynamic lights.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import { rState } from "../../src/render/render_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_rsurf = await import("../../src/render/world_surfaces.ts");
const gl_brush = await import("../../src/render/brush_draw.ts");
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { instanceKey } = await import("../../src/render/frontend/instances.ts");
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e) => drawCache(instanceKey(e));
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
const { rBound } = await import("../../src/render/bound.ts");
const glquake = await import("../../src/render/definitions.ts");
await import("../../src/render/scene_passes.ts");
const mod_types = await import("../../src/sim/model/types.ts");
const gl_rlight = await import("../../src/render/dynamic_light.ts");
const gl_rlight_fe = await import(
  "../../src/render/frontend/dynamic_light.ts"
);
const engine_defs = await import("../../src/sim/limits.ts");
const cl_frame = await import("../../src/client/frame.ts");
const THREE = await import("three");
const { cl, clDlights } = await import("../../src/client/session.ts");
const { rOrigin } = await import("../../src/render/frontend/refdef.ts");
const { TR_BindClient, clFrame, clWorld } = await import(
  "../support/render_bind.ts"
);
const { TL_PlaneData } = await import("../support/lightmap_sample.ts");
TR_BindClient();
const { r_dynamic } = await import("../../src/render/definitions.ts");
const { cvarRegisterVariable, cvarWriteVariables } = await import(
  "../../src/console/cvar.ts"
);
const { cmdExecuteString } = await import("../../src/console/cmd.ts");
const { srcCommand } = await import("../../src/console/cmd_state.ts");

// A 256x256 surface on the node plane x = planeDist, centred on the x axis, with
// s along y and t along z: the fields rMarkLights reads.
function nodeSurface(planeDist, fields) {
  return {
    plane: { normal: new Float32Array([1, 0, 0]), dist: planeDist },
    texinfo: {
      vecs: [
        new Float32Array([0, 1, 0, 0]),
        new Float32Array([0, 0, 1, 0]),
      ],
    },
    texturemins: new Int32Array([-128, -128]),
    lmshift: 4,
    extents: new Int16Array([256, 256]),
    ...fields,
  };
}

Deno.test("dynamic lights add their proximity blend to the displayed overlay", () => {
  const oldBlend = new Float32Array(clFrame.vBlend);
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(rOrigin);
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    assertEqual(cl_frame.vBlend, clFrame.vBlend, "view blend is the frame's");

    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    rOrigin.fill(0);
    clFrame.vBlend.fill(0);
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    const light = clDlights[clDlights.length - 1];
    light.die = 11;
    light.radius = 100;
    light.origin.fill(0);

    // the coronas take this frame's mark (GLQuake R_RenderDlights), so the
    // surfaces last frame's rPushDlights lit read as unlit
    const oldCount = rState.rFrameCount;
    rState.rFrameCount = 70;
    gl_rlight_fe.dlightState.dlightFrameCount = 0;
    gl_rlight.rRenderDlights(clFrame, scene);
    rState.rFrameCount = oldCount;
    assertEqual(
      gl_rlight_fe.dlightState.dlightFrameCount,
      71,
      "coronas stamp the dynamic-light frame",
    );

    assertNear(clFrame.vBlend[0], 1, 1e-6, "inside-light red blend");
    assertNear(clFrame.vBlend[1], 0.5, 1e-6, "inside-light green blend");
    assertNear(clFrame.vBlend[2], 0, 1e-6, "inside-light blue blend");
    assertNear(clFrame.vBlend[3], 0.03, 1e-6, "inside-light alpha blend");
    assertEqual(scene.children.length, 0, "no corona around the view");

    clFrame.vBlend.fill(0);
    light.origin.set([50, 0, 0]);
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 1, "pooled light attached once");
    const pointLight = scene.children[0];

    clFrame.vBlend.fill(0);
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 1, "pooled light not duplicated");
    assertEqual(scene.children[0], pointLight, "pooled light reused");

    clFrame.vBlend.fill(0);
    light.origin.set([0, 0, 0]);
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 0, "view entered: corona removed");

    clFrame.vBlend.fill(0);
    light.origin.set([35, 0, 0]);
    gl_rlight.rRenderDlights(clFrame, scene);
    assertNear(clFrame.vBlend[3], 0, 1e-6, "radius boundary has no blend");

    light.die = 9;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 0, "expired pooled light detached");
  } finally {
    clDlights[clDlights.length - 1].die = 0;
    clDlights[clDlights.length - 1].radius = 0;
    gl_rlight.rRenderDlights(clFrame, scene);
    clFrame.vBlend.set(oldBlend);
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    rOrigin.set(oldOrigin);
    for (let i = 0; i < clDlights.length; i++) {
      clDlights[i].die = oldLights[i].die;
      clDlights[i].radius = oldLights[i].radius;
      clDlights[i].origin.set(oldLights[i].origin);
    }
  }
});

Deno.test("dynamic light marks use the renderer frame counter", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));

  try {
    const surface = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array([0x80, 0x80]),
    });
    const leaf0 = { contents: -1 };
    const leaf1 = { contents: -1 };
    const root = {
      contents: 0,
      plane: {
        normal: new Float32Array([1, 0, 0]),
        dist: 0,
      },
      firstsurface: 0,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: [surface] };
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    clDlights[0].die = 11;
    clDlights[0].radius = 64;
    clDlights[0].origin.fill(0);

    rState.rFrameCount = 41;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);

    assertEqual(rState.rFrameCount, 41, "shared pre-frame count");
    assertEqual(
      gl_rlight_fe.dlightState.dlightFrameCount,
      42,
      "dynamic-light frame",
    );
    assertEqual(surface.dlightframe, 42, "marked surface frame");
    assertEqual(surface.dlightbits[0], 1, "marked surface bits");
    assertEqual(surface.dlightbits[1], 0, "stale high word cleared");

    assertEqual(++rState.rFrameCount, 42, "advanced renderer frame");
    assertEqual(
      surface.dlightframe,
      rState.rFrameCount,
      "mark consumed by the rendered frame",
    );
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < clDlights.length; i++) {
      clDlights[i].die = oldLights[i].die;
      clDlights[i].radius = oldLights[i].radius;
      clDlights[i].origin.set(oldLights[i].origin);
    }
  }
});

Deno.test("inline brush models receive dynamic light marks", () => {
  const oldFrame = rState.rFrameCount;
  const oldBrushPolys = rState.cBrushPolys;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));

  try {
    const leaf0 = { contents: -1 };
    const leaf1 = { contents: -1 };
    const plane = {
      normal: new Float32Array([1, 0, 0]),
      dist: 0,
    };
    const worldSurface = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const worldRoot = {
      contents: 0,
      plane: plane,
      firstsurface: 0,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };
    const brushSurface = nodeSurface(0, {
      flags: mod_types.SURF_DRAWSKY,
      dlightframe: -7,
      dlightbits: new Uint32Array([0x80, 0]),
    });
    const brushRoot = {
      contents: 0,
      plane: plane,
      firstsurface: 1,
      numsurfaces: 1,
      children: [leaf0, leaf1],
    };
    const brushGroup = {
      children: [],
      parent: { remove() {} },
      position: { set() {} },
      scale: { setScalar() {} },
      quaternion: { identity() {}, setFromEuler() {} },
    };
    const model = {
      mins: new Float32Array([-1, -1, -1]),
      maxs: new Float32Array([1, 1, 1]),
      radius: 2,
      firstmodelsurface: 1,
      nummodelsurfaces: 1,
      nodes: [brushRoot],
      hulls: [{ firstclipnode: 0 }],
      surfaces: [null, brushSurface],
    };
    const entity = {
      origin: new Float32Array(3),
      angles: new Float32Array(3),
      frame: 0,
      scale: 16, // ENTSCALE_DEFAULT
      model: model,
    };
    const cache = brushCache(entity);
    cache.brushGroup = brushGroup;
    cache.brushGroupFrame = 0;

    cl.time = 10;
    cl.worldmodel = { nodes: [worldRoot], surfaces: [worldSurface] };
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    clDlights[0].die = 11;
    clDlights[0].radius = 64;
    clDlights[0].origin.fill(0);

    rState.rFrameCount = 41;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
    ++rState.rFrameCount;
    gl_brush.rDrawBrushModel(entity, cache);

    assertEqual(brushSurface.dlightframe, 42, "brush surface frame");
    assertEqual(brushSurface.dlightbits[0], 1, "brush surface bits");
  } finally {
    rState.rFrameCount = oldFrame;
    rState.cBrushPolys = oldBrushPolys;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < clDlights.length; i++) {
      clDlights[i].die = oldLights[i].die;
      clDlights[i].radius = oldLights[i].radius;
      clDlights[i].origin.set(oldLights[i].origin);
    }
  }
});

function saveLights() {
  return clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
}

function restoreLights(saved) {
  for (let i = 0; i < clDlights.length; i++) {
    clDlights[i].die = saved[i].die;
    clDlights[i].radius = saved[i].radius;
    clDlights[i].minlight = saved[i].minlight;
    clDlights[i].origin.set(saved[i].origin);
  }
}

Deno.test("light 40 marks only its own surfaces and bit", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    assertEqual(engine_defs.MAX_DLIGHTS > 40, true, "MAX_DLIGHTS above 40");

    // root (plane x = 0) holds surface A; its front child (plane
    // x = 1000) holds surface B.
    const surfaceA = nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const surfaceB = nodeSurface(1000, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
    });
    const leaf = { contents: -1 };
    const front = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 1000 },
      firstsurface: 1,
      numsurfaces: 1,
      children: [leaf, leaf],
    };
    const root = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 0 },
      firstsurface: 0,
      numsurfaces: 1,
      children: [front, leaf],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: [surfaceA, surfaceB] };
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    // Frame 1: light 40 at A, light 3 at B.
    clDlights[40].die = 11;
    clDlights[40].radius = 64;
    clDlights[40].origin.fill(0);
    clDlights[3].die = 11;
    clDlights[3].radius = 64;
    clDlights[3].origin.set([1000, 0, 0]);

    rState.rFrameCount = 10;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);

    assertEqual(surfaceA.dlightbits[0], 0, "A: no alias onto light 8");
    assertEqual(surfaceA.dlightbits[1], 1 << 8, "A: light 40 bit");
    assertEqual(surfaceB.dlightbits[0], 1 << 3, "B: light 3 bit");
    assertEqual(surfaceB.dlightbits[1], 0, "B: not lit by light 40");

    // Frame 2: light 3 is gone and light 40 moves to B. B's stale
    // light 3 bit must not survive.
    clDlights[3].radius = 0;
    clDlights[40].origin.set([1000, 0, 0]);
    rState.rFrameCount = 11;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);

    assertEqual(surfaceB.dlightframe, 12, "B marked this frame");
    assertEqual(surfaceB.dlightbits[0], 0, "B: stale light 3 bit cleared");
    assertEqual(surfaceB.dlightbits[1], 1 << 8, "B: light 40 bit");
    assertEqual(surfaceA.dlightframe, 11, "A not marked this frame");
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// A one-block map, so rBuildDynamicLightmap has a dlight plane to write.
function buildDynamicBlock() {
  const oldModel = cl.modelPrecache[1];
  const oldWorld = cl.worldmodel;
  const oldFrame = rState.rFrameCount;
  try {
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/__dlight.bsp",
      numsurfaces: 1,
      surfaces: [nodeSurface(0, {
        lmshift: 4,
        extents: new Int16Array([0, 0]),
        styles: new Uint8Array([255, 255, 255, 255]),
        samples: null,
        polys: null,
        numedges: 0,
        firstedge: 0,
      })],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    gl_rsurf.glBuildLightmaps();
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.worldmodel = oldWorld;
    rState.rFrameCount = oldFrame;
  }
}

// The surface's dynamic light (red), luxel by luxel, built at the block's corner
function dynamicLight(surface) {
  surface.lightmaptexturenum = 0;
  surface.lightS = 0;
  surface.lightT = 0;
  gl_lightmap_fe.rBuildDynamicLightmap(
    surface,
    rBound.rFrame,
    rState.rFrameCount,
  );
  const data = TL_PlaneData(0, 3);
  const smax = (surface.extents[0] >> 4) + 1;
  const tmax = (surface.extents[1] >> 4) + 1;
  const out = [];
  for (let t = 0; t < tmax; t++) {
    for (let s = 0; s < smax; s++) {
      out.push(data[(t * gl_lightmap_fe.BLOCK_WIDTH + s) * 4]);
    }
  }
  return out;
}

Deno.test("lightmap dynamic lighting reads light 40, not light 8", () => {
  const oldFrame = rState.rFrameCount;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const surface = {
      lmshift: 4,
      extents: new Int16Array([0, 0]),
      texturemins: new Int16Array([0, 0]),
      styles: new Uint8Array([255, 255, 255, 255]),
      cachedDlight: false,
      samples: null,
      plane: { normal: new Float32Array([0, 0, 1]), dist: 0 },
      texinfo: {
        vecs: [
          new Float32Array([1, 0, 0, 0]),
          new Float32Array([0, 1, 0, 0]),
        ],
      },
      dlightframe: 5,
      dlightbits: new Uint32Array(2),
    };
    cl.worldmodel = null;
    buildDynamicBlock();
    for (const light of clDlights) {
      light.radius = 0;
      light.minlight = 0;
    }

    rState.rFrameCount = 5;

    // Only light 40's bit is set. A bright light 8 must not be read.
    surface.dlightbits[1] = 1 << 8;
    clDlights[8].radius = 200;
    clDlights[8].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(surface)[0], 0, "light 8 ignored");

    // Light 40 itself lights the surface.
    clDlights[40].radius = 200;
    clDlights[40].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(surface)[0] > 0, true, "light 40 adds light");
  } finally {
    rState.rFrameCount = oldFrame;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// QuakeSpasm R_MarkLights (LordHavoc's speedup)
Deno.test("R_PushDlights marks only the node surfaces a light can reach", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    // four 64x64 surfaces on the plane x = 0; the light is 30 in front of it
    // at y = 0, z = 0, radius 50, so it reaches 40 across the plane
    const at = (s, t) =>
      nodeSurface(0, {
        texturemins: new Int32Array([s, t]),
        lmshift: 4,
        extents: new Int16Array([64, 64]),
        dlightframe: -1,
        dlightbits: new Uint32Array(2),
      });
    const under = at(-32, -32);
    const near = at(39, -32); // nearest edge 39 away along s
    const far = at(40, -32); // 40 along s: 30^2 + 40^2 is not under 50^2
    const corner = at(32, 32); // 32 along s and t: past 40 diagonally
    const surfaces = [under, near, far, corner];
    const leaf = { contents: -1 };
    const root = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 0 },
      firstsurface: 0,
      numsurfaces: surfaces.length,
      children: [leaf, leaf],
    };

    cl.time = 10;
    cl.worldmodel = { nodes: [root], surfaces: surfaces };
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([30, 0, 0]);

    rState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);

    assertEqual(under.dlightframe, 21, "surface under the light");
    assertEqual(near.dlightframe, 21, "surface inside the radius");
    assertEqual(far.dlightframe, -1, "surface at the radius");
    assertEqual(corner.dlightframe, -1, "surface past the corner distance");
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("surfaces R_PushDlights skips would not have been lit", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    let seed = 12345;
    const random = (min, max) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return min + (seed / 2147483648) * (max - min);
    };
    cl.time = 10;
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
      light.minlight = 0;
    }
    const light = clDlights[0];
    const leaf = { contents: -1 };
    let marked = 0;
    let skipped = 0;
    cl.worldmodel = null;
    buildDynamicBlock();

    for (let n = 0; n < 2000; n++) {
      const surface = nodeSurface(0, {
        texturemins: new Int32Array([
          16 * Math.floor(random(-20, 20)),
          16 * Math.floor(random(-20, 20)),
        ]),
        lmshift: 4,
        extents: new Int16Array([
          16 * Math.floor(random(1, 17)),
          16 * Math.floor(random(1, 17)),
        ]),
        styles: new Uint8Array([255, 255, 255, 255]),
        cachedDlight: false,
        samples: null,
        dlightframe: -1,
        dlightbits: new Uint32Array(2),
      });
      const root = {
        contents: 0,
        plane: surface.plane,
        firstsurface: 0,
        numsurfaces: 1,
        children: [leaf, leaf],
      };
      light.die = 11;
      light.radius = random(20, 350);
      light.origin.set([
        random(-1, 1) * light.radius,
        random(-500, 500),
        random(-500, 500),
      ]);

      cl.worldmodel = { nodes: [root], surfaces: [surface] };
      rState.rFrameCount = 30;
      gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
      if (surface.dlightframe === 31) {
        marked++;
        continue;
      }
      skipped++;

      // build it as if it had been marked: no luxel changes by more than the
      // one step that rAddDynamicLights' integer distances allow at the rim
      cl.worldmodel = null;
      surface.dlightframe = 30;
      rState.rFrameCount = 30;
      surface.dlightbits[0] = 1;
      for (const value of dynamicLight(surface)) {
        assertEqual(value <= 1, true, `case ${n}: skipped surface lit`);
      }
    }

    assertEqual(marked > 100, true, "cases that are marked");
    assertEqual(skipped > 100, true, "cases that are skipped");
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// Runs rAnimateLight on one style per map (style 0 onwards) and returns their
// dLightStyleValue entries. cvars: [lerp, flat, dynamic].
function animate(time, maps, [lerp, flat, dynamic] = [1, 0, 1]) {
  const cvars = [
    gl_rlight_fe.r_lerplightstyles,
    gl_rlight_fe.r_flatlightstyles,
    glquake.r_dynamic,
  ];
  const oldCvars = cvars.map((cvar) => cvar.value);
  const oldValues = glquake.dLightStyleValue.slice();
  try {
    cvars[0].value = lerp;
    cvars[1].value = flat;
    cvars[2].value = dynamic;
    const styles = maps.map((map) => ({ map, length: map.length }));
    for (let i = styles.length; i < 64; i++) {
      styles.push({ map: "", length: 0 });
    }
    gl_rlight_fe.rAnimateLight({ time }, styles);
    return Array.from(glquake.dLightStyleValue.subarray(0, maps.length));
  } finally {
    cvars.forEach((cvar, i) => cvar.value = oldCvars[i]);
    glquake.dLightStyleValue.set(oldValues);
  }
}

function assertValues(actual, expected, message) {
  assertEqual(actual.join(), expected.join(), message);
}

// Letters count from 'a' = 0 in steps of 22. time 0.025 is a quarter of the
// way from the first letter to the second, 0.175 three quarters from the
// second to the third.
Deno.test("r_lerplightstyles 0 steps lightstyles at 10 Hz", () => {
  assertValues(animate(0.025, ["ce", "az"], [0, 0, 1]), [44, 0], "first");
  assertValues(animate(0.175, ["ce", "az"], [0, 0, 1]), [88, 550], "second");
});

Deno.test("r_lerplightstyles 1 interpolates all but abrupt steps", () => {
  // c -> e: 44 + 44 / 4
  assertValues(animate(0.025, ["ce"]), [55], "smooth step up");
  // e -> c, back to the start of the map: 88 - 44 * 3 / 4
  assertValues(animate(0.175, ["ce"]), [55], "wraps to the first letter");
  // a difference of 5 letters interpolates, 6 is held, up or down
  assertValues(
    animate(0.05, ["af", "ag", "fa", "ga"]),
    [55, 0, 55, 132],
    "abrupt threshold",
  );
  // (int) truncates: 22 / 4 = 5.5
  assertValues(animate(0.025, ["ab"]), [5], "truncated");
});

Deno.test("r_lerplightstyles 2 interpolates abrupt steps too", () => {
  assertValues(animate(0.05, ["az", "za"], [2, 0, 1]), [275, 275], "halfway");
});

Deno.test("r_flatlightstyles holds the average or the peak", () => {
  // a + b + e = 5 letters over 3: the average truncates to b
  for (const time of [0.025, 0.175, 0.25]) {
    assertValues(animate(time, ["abe", "az"], [2, 1, 1]), [22, 264], "average");
    assertValues(animate(time, ["abe", "az"], [2, 2, 1]), [88, 550], "peak");
  }
});

Deno.test("r_dynamic 0 holds the average, and r_flatlightstyles 2 wins", () => {
  assertValues(animate(0.025, ["abe"], [1, 0, 0]), [22], "average");
  assertValues(animate(0.025, ["abe"], [1, 2, 0]), [88], "peak");
});

Deno.test("empty lightstyles are 256 and a changed map is read at once", () => {
  assertValues(animate(0.025, [""]), [256], "empty");
  assertValues(animate(0.025, ["m"], [1, 1, 1]), [264], "switched on");
  assertValues(animate(0.025, ["a"], [1, 1, 1]), [0], "switched off");
});

Deno.test("lightstyles past the first 64 animate", () => {
  const maps = new Array(255).fill("m");
  maps[64] = "a";
  maps[254] = "z";
  const values = animate(0.025, maps, [1, 1, 1]);
  assertValues([values[64], values[254]], [0, 550], "styles 64 and 254");
});

// r_dynamic is archived, as in QuakeSpasm. Its own file: it registers the
// cvar, which can happen only once per module instance.
Deno.test("r_dynamic defaults to 1 and keeps a saved 0", () => {
  assertEqual(r_dynamic.string, "1", "default string");

  const store = new Map([["quake_cvar_r_dynamic", "0"]]);
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
    },
  });

  try {
    cvarRegisterVariable(r_dynamic);
    assertEqual(r_dynamic.value, 0, "saved 0 honoured");
    assertEqual(
      cvarWriteVariables().includes('r_dynamic "0"\n'),
      true,
      "written to the config",
    );

    // a config line, the console or the menu sets and saves it
    cmdExecuteString("r_dynamic 1", srcCommand);
    assertEqual(r_dynamic.value, 1, "set by a config line");
    assertEqual(store.get("quake_cvar_r_dynamic"), "1", "saved");
  } finally {
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

// A world of two rooms split by x = 0: leaf 1 on the +x side, leaf 2 on the
// -x side, with the PVS of leaf 1 seeing only itself. Each room has a wall
// face on the plane (surfaces[0] faces +x, surfaces[1] faces -x).
function twoRoomWorld(visible) {
  const front = { normal: new Float32Array([1, 0, 0]), dist: 0 };
  const surfaces = [0, 1].map(() =>
    nodeSurface(0, {
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
      dlightpvs: 0,
    })
  );
  const leaf0 = new mod_types.MLeaf();
  leaf0.contents = -2;
  const leafA = new mod_types.MLeaf();
  leafA.contents = -1;
  leafA._leafIndex = 1;
  leafA.firstmarksurface = [surfaces[0]];
  leafA.nummarksurfaces = 1;
  // bit 0 is leaf 1, bit 1 is leaf 2
  leafA.compressedVis = new Uint8Array([visible]);
  const leafB = new mod_types.MLeaf();
  leafB.contents = -1;
  leafB._leafIndex = 2;
  leafB.firstmarksurface = [surfaces[1]];
  leafB.nummarksurfaces = 1;
  leafB.compressedVis = new Uint8Array([0b10]);
  const root = new mod_types.MNode();
  root.contents = 0;
  root.plane = front;
  root.firstsurface = 0;
  root.numsurfaces = 2;
  root.children = [leafA, leafB];
  const world = {
    nodes: [root],
    surfaces,
    leafs: [leaf0, leafA, leafB],
    numleafs: 2,
  };
  return { world, surfaces, root };
}

Deno.test("r_dlightpvs keeps a light off the face behind a wall", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    cl.time = 10;
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]); // in leaf 1, whose PVS is itself

    for (const [pvsOn, front, back] of [[1, 21, -1], [0, 21, 21]]) {
      gl_rlight_fe.r_dlightpvs.value = pvsOn;
      const { world, surfaces } = twoRoomWorld(0b01);
      cl.worldmodel = world;
      rState.rFrameCount = 20;
      gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
      assertEqual(surfaces[0].dlightframe, front, `front, pvs ${pvsOn}`);
      assertEqual(surfaces[1].dlightframe, back, `back, pvs ${pvsOn}`);
    }

    // with the other room in the light's PVS, both faces are lit
    gl_rlight_fe.r_dlightpvs.value = 1;
    const seen = twoRoomWorld(0b11);
    cl.worldmodel = seen.world;
    rState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
    assertEqual(seen.surfaces[0].dlightframe, 21, "front, both rooms visible");
    assertEqual(seen.surfaces[1].dlightframe, 21, "back, both rooms visible");

    // a light inside solid is not filtered
    clDlights[0].origin.set([20, 0, 0]);
    const solid = twoRoomWorld(0b01);
    solid.root.children = [solid.world.leafs[0], solid.world.leafs[2]];
    assertEqual(
      gl_rlight_fe.rDlightPvs(0, clDlights[0], solid.world) === null,
      true,
      "solid leaf sees everything",
    );
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs decides which entities a light reaches", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    const { world } = twoRoomWorld(0b01);
    const light = { origin: new Float32Array([20, 0, 0]), radius: 50 };
    const here = gl_rlight_fe.rDlightLeafBit([10, 0, 0], world);
    const there = gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world);
    gl_rlight_fe.r_dlightpvs.value = 1;
    assertEqual(here, 0, "leaf 1 is bit 0");
    assertEqual(there, 1, "leaf 2 is bit 1");
    assertEqual(
      gl_rlight_fe.rDlightSeesLeaf(1, light, world, here),
      true,
      "same room",
    );
    assertEqual(
      gl_rlight_fe.rDlightSeesLeaf(1, light, world, there),
      false,
      "next room",
    );
    // the cache follows the light
    light.origin.set([-20, 0, 0]);
    assertEqual(
      gl_rlight_fe.rDlightSeesLeaf(1, light, world, there),
      true,
      "moved light",
    );
    gl_rlight_fe.r_dlightpvs.value = 0;
    assertEqual(
      gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world),
      -1,
      "cvar off",
    );
    assertEqual(
      gl_rlight_fe.rDlightSeesLeaf(1, light, world, -1),
      true,
      "unfiltered",
    );
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
  }
});

Deno.test("r_dlightpvs is off with r_novis or a map without vis data", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldNovis = glquake.r_novis.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const light = { origin: new Float32Array([20, 0, 0]), radius: 50 };
    const { world } = twoRoomWorld(0b01);
    assertEqual(
      gl_rlight_fe.rDlightPvs(2, light, world) !== null,
      true,
      "filters",
    );
    glquake.r_novis.value = 1;
    assertEqual(gl_rlight_fe.rDlightPvs(2, light, world), null, "r_novis");
    assertEqual(gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world), -1, "r_novis");
    glquake.r_novis.value = 0;
    world.visdata = null;
    assertEqual(gl_rlight_fe.rDlightPvs(2, light, world), null, "no vis data");
    assertEqual(gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world), -1, "no vis");
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    glquake.r_novis.value = oldNovis;
  }
});

Deno.test("r_dlightpvs finds an entity standing on the floor plane", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const { world, root } = twoRoomWorld(0b01);
    // leaf 1 above z = 0, solid leaf 0 below it
    root.plane = { normal: new Float32Array([0, 0, 1]), dist: 0 };
    root.children = [world.leafs[1], world.leafs[0]];
    assertEqual(
      gl_rlight_fe.rDlightLeafBit([0, 0, 0], world),
      -1,
      "on the plane",
    );
    assertEqual(gl_rlight_fe.rDlightLeafBit([0, 0, 0], world, 12), 0, "lifted");
    assertEqual(
      gl_rlight_fe.rDlightLeafBit([0, 0, -50], world, 12),
      -1,
      "still solid",
    );
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
  }
});

// twoRoomWorld with a water surface in each room's leaf: leaf 1 (+x) is air
// and leaf 2 (-x) is water, and neither sees the other (a map that wasn't
// vised for transparent water).
function waterRoomWorld() {
  const made = twoRoomWorld(0b01);
  const { world, surfaces } = made;
  const water = nodeSurface(0, {
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    dlightpvs: 0,
    flags: mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWWATER,
  });
  for (const leaf of [world.leafs[1], world.leafs[2]]) {
    leaf.firstmarksurface = [...leaf.firstmarksurface, water];
    leaf.nummarksurfaces = 2;
  }
  world.leafs[2].contents = -3;
  surfaces.forEach((s) => s.flags = 0);
  return made;
}

Deno.test("r_dlightpvs leaves a light and an entity unfiltered at a water surface", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const { world } = waterRoomWorld();
    // well over 8 units from the surface: a quad glow 16 units under it, a
    // rocket bursting 20 above
    for (const x of [40, 16, -16]) {
      const light = { origin: new Float32Array([x, 0, 0]), radius: 50 };
      assertEqual(
        gl_rlight_fe.rDlightPvs(3, light, world),
        null,
        `light at ${x}`,
      );
    }
    assertEqual(
      gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world),
      -1,
      "entity in the water leaf",
    );
    assertEqual(
      gl_rlight_fe.rDlightLeafBit([10, 0, 0], world),
      -1,
      "entity in the air leaf",
    );
    // no water: the same rooms filter
    const dry = twoRoomWorld(0b01).world;
    assertEqual(
      gl_rlight_fe.rDlightPvs(
        3,
        { origin: new Float32Array([40, 0, 0]), radius: 50 },
        dry,
      ) !== null,
      true,
      "dry rooms filter",
    );
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
  }
});

Deno.test("r_dlightpvs filters a brush box only when it lies in one leaf", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const { world } = twoRoomWorld(0b01);
    const box = (x0, x1) => [[x0, -5, -5], [x1, -5 + 10, 5]];
    const [aMin, aMax] = box(10, 20);
    assertEqual(gl_rlight_fe.rDlightBoxLeafBit(aMin, aMax, world), 0, "leaf 1");
    const [bMin, bMax] = box(-20, -10);
    assertEqual(gl_rlight_fe.rDlightBoxLeafBit(bMin, bMax, world), 1, "leaf 2");
    const [sMin, sMax] = box(-10, 10);
    assertEqual(
      gl_rlight_fe.rDlightBoxLeafBit(sMin, sMax, world),
      -1,
      "spans both rooms",
    );
    const water = waterRoomWorld().world;
    assertEqual(
      gl_rlight_fe.rDlightBoxLeafBit(aMin, aMax, water),
      -1,
      "leaf with water",
    );
    gl_rlight_fe.r_dlightpvs.value = 0;
    assertEqual(
      gl_rlight_fe.rDlightBoxLeafBit(aMin, aMax, world),
      -1,
      "cvar off",
    );
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
  }
});

Deno.test("r_dlightpvs marks the far side of a water surface from a light well above it", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();
  try {
    cl.time = 10;
    glquake.gl_flashblend.value = 0;
    gl_rlight_fe.r_dlightpvs.value = 1;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]);
    const { world, surfaces } = waterRoomWorld();
    cl.worldmodel = world;
    rState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
    assertEqual(surfaces[0].dlightframe, 21, "air side");
    assertEqual(surfaces[1].dlightframe, 21, "water side");
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs leaves a light unfiltered when its radius reaches a water leaf", () => {
  const oldFrame = rState.rFrameCount;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    // the water surface is only in leaf 2 (-x), which dry leaf 1 doesn't see
    const { world, surfaces } = waterRoomWorld();
    const dryLeaf = world.leafs[1];
    dryLeaf.firstmarksurface = [surfaces[0]];
    dryLeaf.nummarksurfaces = 1;
    dryLeaf.contents = -1;
    const light = { origin: new Float32Array([20, 0, 0]), radius: 10 };
    assertEqual(
      gl_rlight_fe.rDlightPvs(4, light, world) !== null,
      true,
      "short of the water leaf",
    );
    // the same slot and origin: a light that grows is judged again
    light.radius = 50;
    assertEqual(gl_rlight_fe.rDlightPvs(4, light, world), null, "reaches it");
    assertEqual(
      gl_rlight_fe.rDlightSeesLeaf(4, light, world, 1),
      true,
      "entity in the water leaf",
    );

    cl.time = 10;
    glquake.gl_flashblend.value = 0;
    for (const l of clDlights) {
      l.die = 0;
      l.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]);
    cl.worldmodel = world;
    rState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, rState.rFrameCount);
    assertEqual(surfaces[0].dlightframe, 21, "dry side");
    assertEqual(surfaces[1].dlightframe, 21, "water side");
  } finally {
    rState.rFrameCount = oldFrame;
    glquake.gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs keeps a light off a brush model in the next room", () => {
  const oldFrame = rState.rFrameCount;
  const oldBrushPolys = rState.cBrushPolys;
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const { world } = twoRoomWorld(0b01);
    // the rooms split at x = 5, so the model's box (x -1 to 1) lies in leaf 2
    world.nodes[0].plane = { normal: new Float32Array([1, 0, 0]), dist: 5 };
    const brushSurface = nodeSurface(0, {
      flags: mod_types.SURF_DRAWSKY,
      dlightframe: -7,
      dlightbits: new Uint32Array([0x80, 0]),
    });
    const brushRoot = {
      contents: 0,
      plane: world.nodes[0].plane,
      firstsurface: 1,
      numsurfaces: 1,
      children: world.nodes[0].children,
    };
    const model = {
      mins: new Float32Array([-1, -1, -1]),
      maxs: new Float32Array([1, 1, 1]),
      radius: 2,
      firstmodelsurface: 1,
      nummodelsurfaces: 1,
      nodes: [brushRoot],
      hulls: [{ firstclipnode: 0 }],
      surfaces: [null, brushSurface],
    };
    const entity = {
      origin: new Float32Array(3), // in leaf 2, the next room
      angles: new Float32Array(3),
      frame: 0,
      scale: 16, // ENTSCALE_DEFAULT
      model,
    };
    const cache = brushCache(entity);
    cache.brushGroup = {
      children: [],
      parent: { remove() {} },
      position: { set() {} },
      scale: { setScalar() {} },
      quaternion: { identity() {}, setFromEuler() {} },
    };
    cache.brushGroupFrame = 0;

    cl.time = 10;
    cl.worldmodel = world;
    glquake.gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 64;
    clDlights[0].origin.set([20, 0, 0]); // in leaf 1

    for (const [pvsOn, frame] of [[1, -7], [0, 42]]) {
      gl_rlight_fe.r_dlightpvs.value = pvsOn;
      brushSurface.dlightframe = -7;
      rState.rFrameCount = 41;
      gl_rlight_fe.dlightState.dlightFrameCount = 42;
      gl_brush.rDrawBrushModel(entity, cache);
      assertEqual(brushSurface.dlightframe, frame, `pvs ${pvsOn}`);
    }
  } finally {
    rState.rFrameCount = oldFrame;
    rState.cBrushPolys = oldBrushPolys;
    glquake.gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});
