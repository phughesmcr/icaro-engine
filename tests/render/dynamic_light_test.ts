// dynamic_light.ts: lightmaps, light styles and dynamic lights.

import * as THREE from "three";
import { assertEqual, assertExists, assertNear } from "../support/assert.ts";
import {
  type LeafFixture,
  makeBrushModel,
  type NodeFixture,
  type SurfaceFixture,
} from "../support/brush_model.ts";
import type { PlaneFixture } from "../support/hull.ts";
import { assertBrush, type BrushModel } from "../support/model_parts.ts";
import { makeEntity, makeLight } from "../support/render_fakes.ts";
import type { Entity } from "../../src/sim/entity_types.ts";
import type { Model } from "../../src/sim/model/types.ts";
import { frontState } from "../../src/render/frontend/state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const { BLOCK_WIDTH } = await import("../../src/platform/ports/scene_port.ts");
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
const { dLightStyleValue } = await import("../../src/render/shared/tables.ts");
const { gl_flashblend, r_novis } = await import(
  "../../src/render/frontend/refdef.ts"
);
await import("../../src/render/scene_passes.ts");
const mod_types = await import("../../src/sim/model/types_brush.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
const gl_rlight_fe = await import(
  "../../src/render/frontend/dynamic_light.ts"
);
const engine_defs = await import("../../src/sim/limits.ts");
await import("../../src/client/frame.ts");
const { cl, clDlights } = await import("../../src/client/session.ts");
const { dlightsFill } = await import(
  "../../src/render/frontend/dynamic_light.ts"
);
const { newDlightList } = await import("../../src/render/shared/tables.ts");
const { rOrigin } = await import("../../src/render/frontend/refdef.ts");
const { brushEntityFill } = await import(
  "../../src/render/frontend/brush_entity.ts"
);
const { clFrame, clWorld, TR_BindClient, TR_BuildLightmaps, TR_RenderDlights } =
  await import(
    "../support/render_bind.ts"
  );
const { TL_PlaneData } = await import("../support/lightmap_sample.ts");
TR_BindClient();
const { r_dynamic } = await import("../../src/render/frontend/refdef.ts");
const { cvarRegisterVariable, cvarWriteVariables } = await import(
  "../../src/console/cvar.ts"
);
const { cmdExecuteString } = await import("../../src/console/cmd.ts");
const { srcCommand } = await import("../../src/console/cmd_state.ts");

interface NodeSurface extends SurfaceFixture {
  plane: PlaneFixture;
}

// A 256x256 surface on the node plane x = planeDist, centred on the x axis, with
// s along y and t along z: the fields rMarkLights reads.
function nodeSurface(
  planeDist: number,
  fields: Omit<SurfaceFixture, "plane"> = {},
): NodeSurface {
  return {
    plane: { normal: [1, 0, 0], dist: planeDist },
    texinfo: { vecs: [[0, 1, 0, 0], [0, 0, 1, 0]] },
    texturemins: [-128, -128],
    extents: [256, 256],
    styles: [255, 255, 255, 255],
    dlightframe: -1,
    ...fields,
  };
}

// A world of surfaces on the plane of the first, all on its one node.
function oneNodeWorld(surfaces: NodeSurface[]): BrushModel {
  const leaf = { contents: -1 };
  const world = makeBrushModel({
    root: {
      plane: surfaces[0].plane,
      numsurfaces: surfaces.length,
      children: [leaf, leaf],
    },
    surfaces,
  });
  assertBrush(world);
  return world;
}

// An entity at the origin whose inline model is surface 1 of its tables, a sky
// face on x = 0 with a stale mark. Its tree has `root`'s plane.
function brushEntity(root: NodeFixture): Entity {
  const model = makeBrushModel({
    root: { ...root, firstsurface: 1, numsurfaces: 1 },
    surfaces: [
      nodeSurface(0),
      nodeSurface(0, {
        flags: mod_types.SURF_DRAWSKY,
        dlightframe: -7,
        dlightbits: [0x80, 0],
      }),
    ],
    mins: new Float32Array([-1, -1, -1]),
    maxs: new Float32Array([1, 1, 1]),
    radius: 2,
    firstmodelsurface: 1,
    nummodelsurfaces: 1,
    hulls: [new mod_types.Hull()],
  });
  return makeEntity({ model });
}

Deno.test("dynamic lights add their proximity blend to the displayed overlay", () => {
  const oldBlend = new Float32Array(clFrame.vBlend);
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(rOrigin);
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    gl_flashblend.value = 1;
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
    const oldCount = frontState.rFrameCount;
    frontState.rFrameCount = 70;
    gl_rlight_fe.dlightState.dlightFrameCount = 0;
    TR_RenderDlights(scene);
    frontState.rFrameCount = oldCount;
    assertEqual(
      gl_rlight_fe.dlightState.dlightFrameCount,
      71,
      "coronas stamp the dynamic-light frame",
    );

    assertNear(threeTables.view.vBlend[0], 1, 1e-6, "inside-light red blend");
    assertNear(
      threeTables.view.vBlend[1],
      0.5,
      1e-6,
      "inside-light green blend",
    );
    assertNear(threeTables.view.vBlend[2], 0, 1e-6, "inside-light blue blend");
    assertNear(
      threeTables.view.vBlend[3],
      0.03,
      1e-6,
      "inside-light alpha blend",
    );
    assertEqual(scene.children.length, 0, "no corona around the view");

    clFrame.vBlend.fill(0);
    light.origin.set([50, 0, 0]);
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "pooled light attached once");
    const pointLight = scene.children[0];

    clFrame.vBlend.fill(0);
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "pooled light not duplicated");
    assertEqual(scene.children[0], pointLight, "pooled light reused");

    clFrame.vBlend.fill(0);
    light.origin.set([0, 0, 0]);
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 0, "view entered: corona removed");

    clFrame.vBlend.fill(0);
    light.origin.set([35, 0, 0]);
    TR_RenderDlights(scene);
    assertNear(
      threeTables.view.vBlend[3],
      0,
      1e-6,
      "radius boundary has no blend",
    );

    light.die = 9;
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 0, "expired pooled light detached");
  } finally {
    clDlights[clDlights.length - 1].die = 0;
    clDlights[clDlights.length - 1].radius = 0;
    TR_RenderDlights(scene);
    clFrame.vBlend.set(oldBlend);
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    rOrigin.set(oldOrigin);
    for (let i = 0; i < clDlights.length; i++) {
      clDlights[i].die = oldLights[i].die;
      clDlights[i].radius = oldLights[i].radius;
      clDlights[i].origin.set(oldLights[i].origin);
    }
  }
});

Deno.test("inline brush models receive dynamic light marks", () => {
  const oldFrame = frontState.rFrameCount;
  const oldBrushPolys = frontState.cBrushPolys;
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    origin: new Float32Array(light.origin),
  }));

  try {
    const leaf = { contents: -1 };
    const entity = brushEntity({
      plane: { normal: [1, 0, 0] },
      children: [leaf, leaf],
    });

    cl.time = 10;
    cl.worldmodel = oneNodeWorld([nodeSurface(0)]);
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    clDlights[0].die = 11;
    clDlights[0].radius = 64;
    clDlights[0].origin.fill(0);
    clDlights[1].die = 9; // burnt out
    clDlights[1].radius = 64;
    clDlights[1].origin.fill(0);

    frontState.rFrameCount = 41;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
    ++frontState.rFrameCount;
    brushEntityFill(entity, clFrame, clWorld.worldmodel, frontState, rOrigin);

    assertExists(entity.model?.surfaces);
    const { dlightframe, dlightbits } = entity.model.surfaces;
    assertEqual(dlightframe[1], 42, "brush surface frame");
    assertEqual(dlightbits[2], 1, "brush surface bits");
    assertEqual(dlightframe[0], -1, "not another model's");
  } finally {
    frontState.rFrameCount = oldFrame;
    frontState.cBrushPolys = oldBrushPolys;
    gl_flashblend.value = oldFlashblend;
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

function restoreLights(saved: ReturnType<typeof saveLights>): void {
  for (let i = 0; i < clDlights.length; i++) {
    clDlights[i].die = saved[i].die;
    clDlights[i].radius = saved[i].radius;
    clDlights[i].minlight = saved[i].minlight;
    clDlights[i].origin.set(saved[i].origin);
  }
}

Deno.test("light 40 marks only its own surfaces and bit", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    assertEqual(engine_defs.MAX_DLIGHTS > 40, true, "MAX_DLIGHTS above 40");

    // root (plane x = 0) holds surface A; its front child (plane
    // x = 1000) holds surface B.
    const surfaces = [nodeSurface(0), nodeSurface(1000)];
    const leaf = { contents: -1 };
    const front: NodeFixture = {
      plane: surfaces[1].plane,
      firstsurface: 1,
      numsurfaces: 1,
      children: [leaf, leaf],
    };
    const root: NodeFixture = {
      plane: surfaces[0].plane,
      numsurfaces: 1,
      children: [front, leaf],
    };
    const world = makeBrushModel({ root, surfaces });
    assertBrush(world);
    const { dlightframe, dlightbits } = world.surfaces; // two words a surface

    cl.time = 10;
    cl.worldmodel = world;
    gl_flashblend.value = 0;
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

    frontState.rFrameCount = 10;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);

    assertEqual(dlightbits[0], 0, "A: no alias onto light 8");
    assertEqual(dlightbits[1], 1 << 8, "A: light 40 bit");
    assertEqual(dlightbits[2], 1 << 3, "B: light 3 bit");
    assertEqual(dlightbits[3], 0, "B: not lit by light 40");

    // Frame 2: light 3 is gone and light 40 moves to B. B's stale
    // light 3 bit must not survive.
    clDlights[3].radius = 0;
    clDlights[40].origin.set([1000, 0, 0]);
    frontState.rFrameCount = 11;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);

    assertEqual(dlightframe[1], 12, "B marked this frame");
    assertEqual(dlightbits[2], 0, "B: stale light 3 bit cleared");
    assertEqual(dlightbits[3], 1 << 8, "B: light 40 bit");
    assertEqual(dlightframe[0], 11, "A not marked this frame");
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// A one-block map, so rBuildDynamicLightmap has a dlight plane to write.
function buildDynamicBlock() {
  const oldModel = cl.modelPrecache[1];
  const oldWorld = cl.worldmodel;
  const oldFrame = frontState.rFrameCount;
  try {
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = makeBrushModel({
      name: "maps/__dlight.bsp",
      surfaces: [nodeSurface(0, { extents: [0, 0] })],
    });
    TR_BuildLightmaps();
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.worldmodel = oldWorld;
    frontState.rFrameCount = oldFrame;
  }
}

// Surface 0's dynamic light (red), luxel by luxel, built at the block's corner
function dynamicLight(model: Model): number[] {
  assertExists(model.surfaces);
  gl_lightmap_fe.rBuildDynamicLightmap(
    model,
    0,
    clFrame,
    frontState.rFrameCount,
  );
  const data = TL_PlaneData(0, 3);
  assertExists(data);
  const smax = (model.surfaces.extents[0] >> 4) + 1;
  const tmax = (model.surfaces.extents[1] >> 4) + 1;
  const out: number[] = [];
  for (let t = 0; t < tmax; t++) {
    for (let s = 0; s < smax; s++) {
      out.push(data[(t * BLOCK_WIDTH + s) * 4]);
    }
  }
  return out;
}

Deno.test("lightmap dynamic lighting reads light 40, not light 8", () => {
  const oldFrame = frontState.rFrameCount;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const model = makeBrushModel({
      surfaces: [{
        extents: [0, 0],
        styles: [255, 255, 255, 255],
        texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
        dlightframe: 5,
        dlightbits: [0, 1 << 8],
      }],
    });
    cl.worldmodel = null;
    buildDynamicBlock();
    for (const light of clDlights) {
      light.radius = 0;
      light.minlight = 0;
    }

    frontState.rFrameCount = 5;

    // Only light 40's bit is set. A bright light 8 must not be read.
    clDlights[8].radius = 200;
    clDlights[8].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(model)[0], 0, "light 8 ignored");

    // Light 40 itself lights the surface.
    clDlights[40].radius = 200;
    clDlights[40].origin.set([0, 0, 16]);
    assertEqual(dynamicLight(model)[0] > 0, true, "light 40 adds light");
  } finally {
    frontState.rFrameCount = oldFrame;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// Its texinfo is the model's second, whose number is the other face's
Deno.test("a DECOUPLED_LM face is marked and lit by its own vectors", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const plane = { normal: [1, 0, 0] };
    const unused = {}, texinfo = {};
    const leaf = { contents: -1 };
    const face = (offset: number): SurfaceFixture => ({
      plane,
      texinfo,
      texturemins: [0, 0],
      extents: [16, 16],
      styles: [255, 255, 255, 255],
      dlightframe: -1,
      lmvecs: [[0, 1, 0, offset], [0, 0, 1, offset]],
    });
    const model = makeBrushModel({
      root: { plane, numsurfaces: 2, children: [leaf, leaf] },
      texinfo: [unused, texinfo],
      surfaces: [face(0), face(5000)],
    });
    assertBrush(model);
    assertEqual(model.surfaces.texinfo[0], 1, "the second texinfo");
    buildDynamicBlock();
    cl.worldmodel = model;

    cl.time = 10;
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
      light.minlight = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 200;
    clDlights[0].origin.set([16, 0, 0]);

    frontState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
    assertEqual(model.surfaces.dlightframe[0], 21, "the face at the light");
    assertEqual(model.surfaces.dlightframe[1], -1, "the face 5000 away");

    frontState.rFrameCount = 21;
    const [near, , , far] = dynamicLight(model);
    assertEqual(near > far && far > 0, true, `light falls off: ${near} ${far}`);
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// QuakeSpasm R_MarkLights (LordHavoc's speedup)
Deno.test("R_PushDlights marks only the node surfaces a light can reach", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    // four 64x64 surfaces on the plane x = 0; the light is 30 in front of it
    // at y = 0, z = 0, radius 50, so it reaches 40 across the plane
    const at = (s: number, t: number) =>
      nodeSurface(0, { texturemins: [s, t], extents: [64, 64] });
    const under = at(-32, -32);
    const near = at(39, -32); // nearest edge 39 away along s
    const far = at(40, -32); // 40 along s: 30^2 + 40^2 is not under 50^2
    const corner = at(32, 32); // 32 along s and t: past 40 diagonally
    const world = oneNodeWorld([under, near, far, corner]);
    cl.worldmodel = world;
    const { dlightframe } = world.surfaces;

    cl.time = 10;
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([30, 0, 0]);

    frontState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);

    assertEqual(dlightframe[0], 21, "surface under the light");
    assertEqual(dlightframe[1], 21, "surface inside the radius");
    assertEqual(dlightframe[2], -1, "surface at the radius");
    assertEqual(dlightframe[3], -1, "surface past the corner distance");
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("surfaces R_PushDlights skips would not have been lit", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    let seed = 12345;
    const random = (min: number, max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return min + (seed / 2147483648) * (max - min);
    };
    cl.time = 10;
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
      light.minlight = 0;
    }
    const light = clDlights[0];
    let marked = 0;
    let skipped = 0;
    cl.worldmodel = null;
    buildDynamicBlock();

    for (let n = 0; n < 2000; n++) {
      const world = oneNodeWorld([nodeSurface(0, {
        texturemins: [
          16 * Math.floor(random(-20, 20)),
          16 * Math.floor(random(-20, 20)),
        ],
        extents: [
          16 * Math.floor(random(1, 17)),
          16 * Math.floor(random(1, 17)),
        ],
      })]);
      const { dlightframe, dlightbits } = world.surfaces;
      light.die = 11;
      light.radius = random(20, 350);
      light.origin.set([
        random(-1, 1) * light.radius,
        random(-500, 500),
        random(-500, 500),
      ]);

      cl.worldmodel = world;
      frontState.rFrameCount = 30;
      gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
      if (dlightframe[0] === 31) {
        marked++;
        continue;
      }
      skipped++;

      // build it as if it had been marked: no luxel changes by more than the
      // one step that rAddDynamicLights' integer distances allow at the rim
      cl.worldmodel = null;
      dlightframe[0] = 30;
      frontState.rFrameCount = 30;
      dlightbits[0] = 1;
      for (const value of dynamicLight(world)) {
        assertEqual(value <= 1, true, `case ${n}: skipped surface lit`);
      }
    }

    assertEqual(marked > 100, true, "cases that are marked");
    assertEqual(skipped > 100, true, "cases that are skipped");
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// Runs rAnimateLight on one style per map (style 0 onwards) and returns their
// dLightStyleValue entries. cvars: [lerp, flat, dynamic].
function animate(
  time: number,
  maps: string[],
  [lerp, flat, dynamic]: [lerp: number, flat: number, dynamic: number] = [
    1,
    0,
    1,
  ],
): number[] {
  const cvars = [
    gl_rlight_fe.r_lerplightstyles,
    gl_rlight_fe.r_flatlightstyles,
    r_dynamic,
  ];
  const oldCvars = cvars.map((cvar) => cvar.value);
  const oldValues = dLightStyleValue.slice();
  try {
    cvars[0].value = lerp;
    cvars[1].value = flat;
    cvars[2].value = dynamic;
    const styles = maps.map((map) => ({ map, length: map.length }));
    for (let i = styles.length; i < 64; i++) {
      styles.push({ map: "", length: 0 });
    }
    gl_rlight_fe.rAnimateLight({ time }, styles);
    return Array.from(dLightStyleValue.subarray(0, maps.length));
  } finally {
    cvars.forEach((cvar, i) => cvar.value = oldCvars[i]);
    dLightStyleValue.set(oldValues);
  }
}

function assertValues(
  actual: number[],
  expected: number[],
  message: string,
): void {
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
  const maps = new Array<string>(255).fill("m");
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
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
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
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

// A world of two rooms split by x = 0: leaf 1 on the +x side, leaf 2 on the
// -x side, with the PVS of leaf 1 seeing only itself. Each room has a wall
// face on the plane (surface 0 faces +x, surface 1 faces -x). With `water`, the
// leafs it numbers list a water surface too, and leaf 2 is water.
function twoRoomWorld(visible: number, water: number[] = []): BrushModel {
  const surfaces = [0, 1].map(() => nodeSurface(0));
  if (water.length > 0) {
    surfaces.push(nodeSurface(0, {
      flags: mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWWATER,
    }));
  }
  const room = (num: number): LeafFixture => {
    const wall = surfaces[num - 1];
    return {
      contents: num === 2 && water.length > 0 ? -3 : -1,
      visofs: num - 1,
      surfaces: water.includes(num) ? [wall, surfaces[2]] : [wall],
    };
  };
  const rooms: [LeafFixture, LeafFixture] = [room(1), room(2)];
  const world = makeBrushModel({
    root: { plane: surfaces[0].plane, numsurfaces: 2, children: rooms },
    leafs: [null, ...rooms],
    surfaces,
    // bit 0 is leaf 1, bit 1 is leaf 2
    visdata: new Uint8Array([visible, 0b10]),
  });
  assertBrush(world);
  return world;
}

// Gives the root of a twoRoomWorld another plane.
function moveRoot(world: BrushModel, normal: number[], dist: number): void {
  world.planes.normal.set(normal);
  world.planes.dist[0] = dist;
  world.nodes.setPlane(0, world.planes, 0);
}

Deno.test("r_dlightpvs keeps a light off the face behind a wall", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    cl.time = 10;
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]); // in leaf 1, whose PVS is itself

    for (const [pvsOn, front, back] of [[1, 21, -1], [0, 21, 21]]) {
      gl_rlight_fe.r_dlightpvs.value = pvsOn;
      const world = twoRoomWorld(0b01);
      cl.worldmodel = world;
      const { dlightframe } = world.surfaces;
      frontState.rFrameCount = 20;
      gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
      assertEqual(dlightframe[0], front, `front, pvs ${pvsOn}`);
      assertEqual(dlightframe[1], back, `back, pvs ${pvsOn}`);
    }

    // with the other room in the light's PVS, both faces are lit
    gl_rlight_fe.r_dlightpvs.value = 1;
    const seen = twoRoomWorld(0b11);
    cl.worldmodel = seen;
    frontState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
    assertEqual(seen.surfaces.dlightframe[0], 21, "front, both rooms visible");
    assertEqual(seen.surfaces.dlightframe[1], 21, "back, both rooms visible");

    // a light inside solid is not filtered
    clDlights[0].origin.set([20, 0, 0]);
    const solid = twoRoomWorld(0b01);
    solid.nodes.children.set([~0, ~2]);
    assertEqual(
      gl_rlight_fe.rDlightPvs(0, clDlights[0], solid) === null,
      true,
      "solid leaf sees everything",
    );
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs decides which entities a light reaches", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    const world = twoRoomWorld(0b01);
    const light = makeLight({
      origin: new Float32Array([20, 0, 0]),
      radius: 50,
    });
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
  const oldNovis = r_novis.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const light = makeLight({
      origin: new Float32Array([20, 0, 0]),
      radius: 50,
    });
    const world = twoRoomWorld(0b01);
    assertEqual(
      gl_rlight_fe.rDlightPvs(2, light, world) !== null,
      true,
      "filters",
    );
    r_novis.value = 1;
    assertEqual(gl_rlight_fe.rDlightPvs(2, light, world), null, "r_novis");
    assertEqual(gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world), -1, "r_novis");
    r_novis.value = 0;
    world.visdata = null;
    assertEqual(gl_rlight_fe.rDlightPvs(2, light, world), null, "no vis data");
    assertEqual(gl_rlight_fe.rDlightLeafBit([-10, 0, 0], world), -1, "no vis");
  } finally {
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    r_novis.value = oldNovis;
  }
});

Deno.test("r_dlightpvs finds an entity standing on the floor plane", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const world = twoRoomWorld(0b01);
    // leaf 1 above z = 0, solid leaf 0 below it
    moveRoot(world, [0, 0, 1], 0);
    world.nodes.children.set([~1, ~0]);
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

// Both rooms list the water surface: leaf 1 (+x) is air and leaf 2 (-x) water,
// and neither sees the other (a map that was not vised for transparent water).
const waterRoomWorld = () => twoRoomWorld(0b01, [1, 2]);

Deno.test("r_dlightpvs leaves a light and an entity unfiltered at a water surface", () => {
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    const world = waterRoomWorld();
    // well over 8 units from the surface: a quad glow 16 units under it, a
    // rocket bursting 20 above
    for (const x of [40, 16, -16]) {
      const light = makeLight({
        origin: new Float32Array([x, 0, 0]),
        radius: 50,
      });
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
    const dry = twoRoomWorld(0b01);
    assertEqual(
      gl_rlight_fe.rDlightPvs(
        3,
        makeLight({ origin: new Float32Array([40, 0, 0]), radius: 50 }),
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
    const world = twoRoomWorld(0b01);
    const box = (x0: number, x1: number) => [[x0, -5, -5], [x1, -5 + 10, 5]];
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
    const water = waterRoomWorld();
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
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();
  try {
    cl.time = 10;
    gl_flashblend.value = 0;
    gl_rlight_fe.r_dlightpvs.value = 1;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]);
    const world = waterRoomWorld();
    cl.worldmodel = world;
    frontState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
    assertEqual(world.surfaces.dlightframe[0], 21, "air side");
    assertEqual(world.surfaces.dlightframe[1], 21, "water side");
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs leaves a light unfiltered when its radius reaches a water leaf", () => {
  const oldFrame = frontState.rFrameCount;
  const oldFlashblend = gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();
  try {
    gl_rlight_fe.r_dlightpvs.value = 1;
    // the water surface is only in leaf 2 (-x), which dry leaf 1 doesn't see
    const world = twoRoomWorld(0b01, [2]);
    const light = makeLight({
      origin: new Float32Array([20, 0, 0]),
      radius: 10,
    });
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
    gl_flashblend.value = 0;
    for (const l of clDlights) {
      l.die = 0;
      l.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 50;
    clDlights[0].origin.set([20, 0, 0]);
    cl.worldmodel = world;
    frontState.rFrameCount = 20;
    gl_rlight_fe.rPushDlights(clFrame, clWorld, frontState.rFrameCount);
    assertEqual(world.surfaces.dlightframe[0], 21, "dry side");
    assertEqual(world.surfaces.dlightframe[1], 21, "water side");
  } finally {
    frontState.rFrameCount = oldFrame;
    gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

Deno.test("r_dlightpvs keeps a light off a brush model in the next room", () => {
  const oldFrame = frontState.rFrameCount;
  const oldBrushPolys = frontState.cBrushPolys;
  const oldFlashblend = gl_flashblend.value;
  const oldPvs = gl_rlight_fe.r_dlightpvs.value;
  const oldTime = cl.time;
  const oldWorldmodel = cl.worldmodel;
  const oldLights = saveLights();

  try {
    const world = twoRoomWorld(0b01);
    // the rooms split at x = 5, so the model's box (x -1 to 1) lies in leaf 2
    moveRoot(world, [1, 0, 0], 5);
    const entity = brushEntity({
      plane: { normal: [1, 0, 0], dist: 5 },
      children: [{ contents: -1 }, { contents: -1 }],
    });
    assertExists(entity.model?.surfaces);
    const { dlightframe } = entity.model.surfaces;

    cl.time = 10;
    cl.worldmodel = world;
    gl_flashblend.value = 0;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }
    clDlights[0].die = 11;
    clDlights[0].radius = 64;
    clDlights[0].origin.set([20, 0, 0]); // in leaf 1

    for (const [pvsOn, frame] of [[1, -7], [0, 42]]) {
      gl_rlight_fe.r_dlightpvs.value = pvsOn;
      dlightframe[1] = -7;
      frontState.rFrameCount = 41;
      gl_rlight_fe.dlightState.dlightFrameCount = 42;
      brushEntityFill(entity, clFrame, clWorld.worldmodel, frontState, rOrigin);
      assertEqual(dlightframe[1], frame, `pvs ${pvsOn}`);
    }
  } finally {
    frontState.rFrameCount = oldFrame;
    frontState.cBrushPolys = oldBrushPolys;
    gl_flashblend.value = oldFlashblend;
    gl_rlight_fe.r_dlightpvs.value = oldPvs;
    cl.time = oldTime;
    cl.worldmodel = oldWorldmodel;
    restoreLights(oldLights);
  }
});

// Ironwail R_PushDlights: the lights the shader loops over (r_dlightpixel)
Deno.test("dlightsFill packs the live lights, and none with r_dynamic 0 or gl_flashblend", () => {
  const oldFlashblend = gl_flashblend.value;
  const oldDynamic = r_dynamic.value;
  const oldTime = cl.time;
  const oldLights = saveLights();
  try {
    cl.time = 10;
    gl_flashblend.value = 0;
    r_dynamic.value = 1;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
      light.minlight = 0;
    }
    clDlights[2].die = 11;
    clDlights[2].radius = 100;
    clDlights[2].minlight = 20;
    clDlights[2].origin.set([1, 2, 3]);
    clDlights[2].color.set([0.5, 0.25, 1]);
    clDlights[5].die = 11;
    clDlights[5].radius = 50;
    clDlights[5].minlight = 50; // nothing left over the minimum
    clDlights[7].die = 9; // burnt out
    clDlights[7].radius = 50;
    clDlights[63].die = 11; // a lone light in the last slot
    clDlights[63].radius = 70;
    clDlights[63].origin.set([4, 5, 6]);

    const list = newDlightList();
    dlightsFill(list, clFrame);
    assertEqual(list.count, 2, "two lights, not 64 slots");
    assertEqual(
      list.data.subarray(0, 8).join(),
      "1,2,3,100,0.5,0.25,1,20",
      "slot 2 first: origin, radius, colour, minlight",
    );
    assertEqual(list.data.subarray(8, 12).join(), "4,5,6,70", "then slot 63");
    assertEqual(list.data[2 * 8 + 3], 0, "the places after reach nothing");
    const index = gl_lightmap_fe.lightmapState.dlightIndex;
    assertEqual(
      [index[2], index[63], index[5], index[7]].join(),
      "0,1,-1,-1",
      "the place of each slot's light, for the surface marks",
    );

    clDlights[2].die = 9;
    clDlights[63].die = 9;
    dlightsFill(list, clFrame);
    assertEqual(list.count, 0, "none live");
    assertEqual(list.data[3], 0, "the place is cleared");

    clDlights[2].die = 11;
    r_dynamic.value = 0;
    dlightsFill(list, clFrame);
    assertEqual(list.count, 0, "r_dynamic 0");
    r_dynamic.value = 1;
    gl_flashblend.value = 1;
    dlightsFill(list, clFrame);
    assertEqual(list.count, 0, "gl_flashblend draws coronas instead");
  } finally {
    gl_flashblend.value = oldFlashblend;
    r_dynamic.value = oldDynamic;
    cl.time = oldTime;
    restoreLights(oldLights);
  }
});

Deno.test("with no light listed (r_dlightpixel 0) the view's clusters are not built or sent", async () => {
  const { rSetDynamicLights } = await import(
    "../../src/render/dynamic_light.ts"
  );
  const { glDlightGrid } = await import(
    "../../src/render/materials/lightmap_nodes.ts"
  );
  const list = newDlightList();
  const camera = new THREE.PerspectiveCamera(90, 1, 4, 4096);
  camera.updateMatrixWorld();
  rSetDynamicLights(list, camera, true);
  assertEqual(list.clusters.length, 0, "no grid made");
  assertEqual(glDlightGrid(), false, "none sent");

  list.count = 1;
  list.data[3] = 100;
  rSetDynamicLights(list, camera, true);
  assertEqual(list.clusters.length > 0, true, "a light: the grid is made");
  assertEqual(glDlightGrid(), true, "and sent");
  list.count = 0;
});
