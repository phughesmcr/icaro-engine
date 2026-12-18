// The backend's loadWorld and clearWorld (src/render/world_load.ts): the
// tables' size and the warm-up's textures. What they free is in
// startup_test.ts and world_surfaces_test.ts.

import { assertEquals } from "@std/assert";
import * as THREE from "three";
import {
  rClearWorld,
  rLoadWorld,
  rWorldWarmup,
} from "../../src/render/world_load.ts";
import {
  glGetDynamicLightmaps,
  glGetFullLight,
  glSetDynamicLightmaps,
  glSetFullLight,
} from "../../src/render/materials.ts";
import { threeTables } from "../../src/render/scene_tables.ts";
import { rState } from "../../src/render/render_state.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
import type { Texture } from "../../src/sim/model/types.ts";
import { makeBrushModel } from "../support/brush_model.ts";

Deno.test("loadWorld sizes the world's surfaces and keeps the warm-up's textures until clearWorld", () => {
  const surfaces = Array.from(
    { length: threeTables.world.surfaceVisible.length + 3 },
    () => ({}),
  );
  const desc = worldDescBuild(makeBrushModel({
    surfaces,
    leafs: [null],
    numtextures: 2,
    textures: [
      { name: "*water1", glTexture: 0 },
      { name: "sky1", glTexture: -1 },
    ] as Texture[],
  }));
  const oldScene = rState.scene;
  const { view } = threeTables;
  const { fullLight, dynamicLightmaps } = view;
  rState.scene = new THREE.Scene();
  try {
    glSetFullLight(0);
    glSetDynamicLightmaps(false);
    view.fullLight = 1;
    view.dynamicLightmaps = true;
    threeTables.dlights.count = 1; // the plane is sampled with a light listed
    rLoadWorld(desc);
    const { world } = threeTables;
    assertEquals(world.surfaceVisible.length, surfaces.length);
    assertEquals(world.visibleChanged, true);
    assertEquals(
      [glGetFullLight(), glGetDynamicLightmaps()],
      [1, true],
      "the warm-up compiles with the record's light",
    );
    assertEquals(rWorldWarmup(), { waterTexture: 0, hasSky: true });
    rLoadWorld(desc);
    assertEquals(threeTables.world === world, true, "big enough");
    rClearWorld();
    assertEquals(rWorldWarmup(), null);
  } finally {
    rClearWorld();
    threeTables.dlights.count = 0;
    rState.scene = oldScene;
    view.fullLight = fullLight;
    view.dynamicLightmaps = dynamicLightmaps;
    glSetFullLight(fullLight);
    glSetDynamicLightmaps(dynamicLightmaps);
  }
});
