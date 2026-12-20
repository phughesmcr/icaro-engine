// render/frontend/view_setup.ts: what a pass is set up with. The view leaf
// and the WebXR head are in tests/platform/browser/webxr_test.ts, with the
// driver; the passes' order is in view_passes_test.ts.

import { assertAlmostEquals, assertEquals } from "@std/assert";
import type { Texture } from "../../../src/sim/model/types_brush.ts";
import type { Scene } from "../../../src/platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../../src/platform/ports/view_port.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LAVA,
  CONTENTS_SKY,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import { angleVectors } from "../../../src/sim/mathlib.ts";
import {
  contentsLiquid,
  viewBegin,
  viewRefused,
  viewSetup,
  type ViewState,
  waterWarpFovActive,
  waterWarpFovScaleX,
  waterWarpFovScaleY,
} from "../../../src/render/frontend/view_setup.ts";
import {
  dLightStyleValue,
  newViewRecord,
} from "../../../src/render/shared/tables.ts";
import {
  frustum,
  rCullBox,
  viewSetupXRFrusta,
} from "../../../src/render/frontend/view_frustum.ts";
import { worldDescBuild } from "../../../src/render/frontend/world_desc.ts";
import {
  r_norefresh,
  rOrigin,
  vpn,
  vright,
  vup,
} from "../../../src/render/frontend/refdef.ts";
import { r_fullbright, r_waterwarp } from "../../../src/render/shared/cvars.ts";
import { makeBrushModel } from "../../support/brush_model.ts";

// leafs 1 (the root), 2 and 3
const EMPTY = 1, WATER = 2;
const worldmodel = makeBrushModel({
  root: { contents: CONTENTS_EMPTY },
  leafs: [null, { contents: CONTENTS_EMPTY }, { contents: CONTENTS_WATER }],
});
const world = { worldmodel } as unknown as RenderWorld;

function newState(): ViewState {
  return {
    rWorldEntity: { model: worldmodel } as ViewState["rWorldEntity"],
    rFrameCount: 10,
    rViewLeaf: EMPTY,
    rOldViewLeaf: -1,
  };
}

function newFrame(maxclients = 1): RenderFrame {
  return { maxclients, lightstyles: [], time: 0.5 } as unknown as RenderFrame;
}

function newScene(): Scene {
  const view = newViewRecord();
  view.fovX = 100; // 90 takes R_SetFrustum's short cut, 90 by 90
  view.fovY = 70;
  view.time = 0.5;
  return {
    tables: {
      view,
      materials: { texture: new Int32Array(4), alternate: new Int32Array(4) },
    },
    readHeadPose: () => -1, // outside WebXR
  } as unknown as Scene;
}

Deno.test("viewRefused: r_norefresh, or no world model", () => {
  const ready = newState();
  assertEquals(viewRefused(ready, world), false);
  assertEquals(viewRefused(ready, null), false);
  const none = { worldmodel: null } as unknown as RenderWorld;
  assertEquals(viewRefused(ready, none), true);
  r_norefresh.value = 1;
  try {
    assertEquals(viewRefused(ready, world), true);
    assertEquals(viewBegin(ready, [1, 2, 3], world), 0, "won't draw");
  } finally {
    r_norefresh.value = 0;
  }
});

Deno.test("viewBegin finds the eye's leaf and keeps the last view's", () => {
  const state = newState();
  state.rViewLeaf = 7;
  const lava = makeBrushModel({ root: { contents: CONTENTS_LAVA } });
  state.rWorldEntity!.model = lava; // as newMap leaves it
  const map = { worldmodel: lava } as unknown as RenderWorld;
  try {
    assertEquals(viewBegin(state, [1, 2, 3], map), CONTENTS_LAVA);
    assertEquals([...rOrigin], [1, 2, 3]);
    assertEquals(state.rViewLeaf, 1);
    assertEquals(state.rOldViewLeaf, 7, "the leaves to mark again");
  } finally {
    rOrigin.fill(0);
  }
});

Deno.test("viewSetup wobbles the FOV with r_waterwarp 2 in a liquid and resets it after", () => {
  const oldWarp = r_waterwarp.value;
  const scene = newScene();
  const view = scene.tables.view;
  const state = newState();
  try {
    r_waterwarp.value = 2;
    state.rViewLeaf = WATER;
    viewSetup(scene, state, newFrame());
    const swing = Math.sin(0.5 * 1.5) * 0.03;
    assertAlmostEquals(view.fovScaleX, 0.97 + swing, 1e-12);
    assertAlmostEquals(view.fovScaleY, 1.03 - swing, 1e-12);

    // the pass's own leaf counts, not what the view's eye is in
    view.inLiquid = true;
    state.rViewLeaf = EMPTY;
    viewSetup(scene, state, newFrame());
    assertEquals([view.fovScaleX, view.fovScaleY], [1, 1], "out of it");

    // a portal's pass takes the view's leaf: its image goes where the view
    // sees the hole
    viewSetup(scene, state, newFrame(), WATER);
    assertAlmostEquals(view.fovScaleX, 0.97 + swing, 1e-12, "view in water");
    state.rViewLeaf = WATER;
    viewSetup(scene, state, newFrame(), EMPTY);
    assertEquals([view.fovScaleX, view.fovScaleY], [1, 1], "view in air");
    state.rViewLeaf = EMPTY;

    view.forceunderwater = true;
    viewSetup(scene, state, newFrame());
    assertEquals(view.fovScaleX !== 1, true, "forced underwater in air");

    state.rViewLeaf = -1;
    viewSetup(scene, state, newFrame());
    assertEquals(view.fovScaleX, 1, "no leaf yet");

    state.rViewLeaf = WATER;
    r_waterwarp.value = 1;
    viewSetup(scene, state, newFrame());
    assertEquals(view.fovScaleX, 1, "r_waterwarp 1 is the screen warp");
  } finally {
    r_waterwarp.value = oldWarp;
  }
});

Deno.test("viewSetup builds the pass's vectors and frustum, wobble and all", () => {
  const oldWarp = r_waterwarp.value;
  const scene = newScene();
  const view = scene.tables.view;
  const state = newState();
  try {
    r_waterwarp.value = 2;
    view.angles.set([-20, 35, 5]);
    rOrigin.set([100, -50, 20]);
    const forward = new Float32Array(3);
    const right = new Float32Array(3);
    const up = new Float32Array(3);
    angleVectors(view.angles, forward, right, up);

    for (const leaf of [EMPTY, WATER]) {
      state.rViewLeaf = leaf;
      viewSetup(scene, state, newFrame());
      assertEquals([...vpn], [...forward]);
      assertEquals([...vright], [...right]);
      assertEquals([...vup], [...up]);
      // each plane holds the eye and half the wobbled field of view
      const tans = [
        Math.tan(100 * Math.PI / 360) * view.fovScaleX,
        Math.tan(70 * Math.PI / 360) * view.fovScaleY,
      ];
      for (let i = 0; i < 4; i++) {
        const { normal: n, dist } = frustum[i];
        const len = Math.hypot(n[0], n[1], n[2]);
        const f = n[0] * vpn[0] + n[1] * vpn[1] + n[2] * vpn[2];
        assertAlmostEquals(
          Math.tan(Math.asin(f / len)),
          tans[i >> 1],
          1e-5,
          `plane ${i}`,
        );
        const at = n[0] * rOrigin[0] + n[1] * rOrigin[1] + n[2] * rOrigin[2];
        assertAlmostEquals(dist, at, 1e-4, `plane ${i} dist`);
      }
    }
  } finally {
    r_waterwarp.value = oldWarp;
    rOrigin.fill(0);
  }
});

Deno.test("viewSetup culls with the headset's eyes", () => {
  const scene = newScene();
  const inXR = { ...scene, readHeadPose: () => 0 } as unknown as Scene;
  const mins = new Float32Array([-200, -8, -8]); // behind the body
  const maxs = new Float32Array([-184, 8, 8]);
  rOrigin.fill(0);
  try {
    viewSetup(scene, newState(), newFrame());
    assertEquals(rCullBox(mins, maxs), true, "the view's own frustum");
    viewSetup(inXR, newState(), newFrame());
    assertEquals(rCullBox(mins, maxs), false, "no pose yet: nothing culled");
  } finally {
    viewSetupXRFrusta(scene);
  }
});

Deno.test("viewSetup picks the world materials' frames for the view's time", () => {
  const lava = [30, 31].map((glTexture, i) => ({
    name: `+${i}lava`,
    glTexture,
    animTotal: 2,
    animMin: i,
    animMax: i + 1,
    animNext: null as unknown,
    alternateAnims: null,
  }));
  lava[0].animNext = lava[1];
  lava[1].animNext = lava[0];
  worldDescBuild(makeBrushModel({
    name: "maps/anim.bsp",
    surfaces: [{ texinfo: { texture: lava[0] as unknown as Texture } }],
    leafs: [null],
  }));
  const scene = newScene();
  const texture = new Int32Array(1);
  const materials = { texture, alternate: new Int32Array(1) };
  Object.assign(scene.tables, { materials });
  scene.tables.view.time = 0.2;
  viewSetup(scene, newState(), newFrame());
  assertEquals(texture[0], 30);
  scene.tables.view.time = 0.3;
  viewSetup(scene, newState(), newFrame());
  assertEquals(texture[0], 31);
});

Deno.test("viewSetup starts a new frame for the surfaces and the light styles", () => {
  const state = newState();
  dLightStyleValue[0] = 7;
  viewSetup(newScene(), state, newFrame());
  assertEquals(state.rFrameCount, 11);
  assertEquals(dLightStyleValue[0], 256, "an empty style is normal light");
});

Deno.test("viewSetup holds r_fullbright at 0 in multiplayer", () => {
  const old = [r_fullbright.value, r_fullbright.string] as const;
  try {
    r_fullbright.value = 1;
    r_fullbright.string = "1";
    viewSetup(newScene(), newState(), newFrame(1));
    assertEquals(r_fullbright.value, 1, "single player may");
    viewSetup(newScene(), newState(), newFrame(2));
    assertEquals([r_fullbright.value, r_fullbright.string], [0, "0"]);
  } finally {
    [r_fullbright.value, r_fullbright.string] = old;
  }
});

Deno.test("viewSetup gives the renderer the pass's eye and axes", () => {
  const scene = newScene();
  const view = scene.tables.view;
  view.angles.set([10, 20, 30]);
  try {
    rOrigin.set([1, 2, 3]); // the head's, or the skyroom camera's
    viewSetup(scene, newState(), newFrame());
    const [forward, right, up] = [0, 1, 2].map(() => new Float32Array(3));
    angleVectors(view.angles, forward, right, up);
    assertEquals(view.eye, new Float32Array([1, 2, 3]));
    assertEquals(view.forward, forward);
    assertEquals(view.right, right);
    assertEquals(view.up, up);
  } finally {
    rOrigin.fill(0);
  }
});

Deno.test("the liquids are water, slime and lava", () => {
  assertEquals(
    [
      CONTENTS_WATER,
      CONTENTS_SLIME,
      CONTENTS_LAVA,
      CONTENTS_EMPTY,
      CONTENTS_SOLID,
      CONTENTS_SKY,
    ].map(contentsLiquid),
    [true, true, true, false, false, false],
  );
});

Deno.test("r_waterwarp above 1 is the FOV warp, in a liquid or forced", () => {
  assertEquals(waterWarpFovActive(2, CONTENTS_WATER, false), true);
  assertEquals(waterWarpFovActive(2, CONTENTS_LAVA, false), true);
  assertEquals(waterWarpFovActive(2, CONTENTS_EMPTY, false), false);
  assertEquals(waterWarpFovActive(2, CONTENTS_EMPTY, true), true, "forced");
  assertEquals(waterWarpFovActive(1, CONTENTS_WATER, false), false);
  assertEquals(waterWarpFovActive(0, CONTENTS_WATER, false), false);
  // Ironwail's 0.97 + sin( t * 1.5 ) * 0.03 across, the reverse up
  assertEquals(waterWarpFovScaleX(0), 0.97);
  assertEquals(waterWarpFovScaleY(0), 1.03);
  const t = Math.PI / 3; // sin( 1.5 t ) = 1
  assertAlmostEquals(waterWarpFovScaleX(t), 1, 1e-12);
  assertAlmostEquals(waterWarpFovScaleY(t), 1, 1e-12);
});
