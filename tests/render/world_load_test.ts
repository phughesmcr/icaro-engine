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
import { threeTables } from "../../src/render/scene_tables.ts";
import { rState } from "../../src/render/render_state.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
import type { Model } from "../../src/sim/model/types.ts";

Deno.test("loadWorld sizes the world's surfaces and keeps the warm-up's textures until clearWorld", () => {
  const surfaces = new Array(threeTables.world.surfaceVisible.length + 3)
    .fill(null);
  const desc = worldDescBuild(
    {
      numsurfaces: surfaces.length,
      surfaces,
      numleafs: 0,
      leafs: [null],
      numsubmodels: 0,
      submodels: null,
      numtextures: 2,
      textures: [{ name: "*water1", glTexture: 0 }, {
        name: "sky1",
        glTexture: -1,
      }],
    } as unknown as Model,
  );
  const oldScene = rState.scene;
  rState.scene = new THREE.Scene();
  try {
    rLoadWorld(desc);
    const { world } = threeTables;
    assertEquals(world.surfaceVisible.length, surfaces.length);
    assertEquals(world.visibleChanged, true);
    assertEquals(rWorldWarmup(), { waterTexture: 0, hasSky: true });
    rLoadWorld(desc);
    assertEquals(threeTables.world === world, true, "big enough");
    rClearWorld();
    assertEquals(rWorldWarmup(), null);
  } finally {
    rClearWorld();
    rState.scene = oldScene;
  }
});
