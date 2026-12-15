// Origin: Icaro
// The material table's Quake side (src/render/frontend/world_materials.ts).

import { assertEquals } from "@std/assert";
import type { Model, Texture } from "../../../src/sim/model/types.ts";
import {
  r_lavaalpha,
  SURF_DRAWLAVA,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
} from "../../../src/sim/model/types.ts";
import {
  WORLD_MATERIAL_ALTERNATE,
  WORLD_MATERIAL_CYCLE,
  WORLD_MATERIAL_MIRROR,
} from "../../../src/platform/ports/scene_port.ts";
import { worldDescBuild } from "../../../src/render/frontend/world_desc.ts";
import {
  worldMaterialsCount,
  worldMaterialsFill,
} from "../../../src/render/frontend/world_materials.ts";
import { liquidAlphaLoad } from "../../../src/render/frontend/liquid_alpha.ts";
import {
  r_litwater,
  r_wateralpha,
} from "../../../src/render/frontend/refdef.ts";
import { newViewRecord } from "../../../src/render/shared/tables.ts";

/** A `+` cycle of `n` frames, handles from `first` on; [frames]. */
function cycle(name: string, n: number, first: number): Texture[] {
  const frames = Array.from({ length: n }, (_, i) => ({
    name: "+" + i + name,
    glTexture: first + i,
    animTotal: n,
    animMin: i,
    animMax: i + 1,
    animNext: null as unknown,
    alternateAnims: null as unknown,
  }));
  for (let i = 0; i < n; i++) frames[i].animNext = frames[(i + 1) % n];
  return frames as unknown as Texture[];
}

function still(name: string, glTexture: number): Texture {
  return {
    name,
    glTexture,
    animTotal: 0,
    animNext: null,
    alternateAnims: null,
  } as unknown as Texture;
}

function mapOf(textures: Texture[], flags: number[] = []): Model {
  const surfaces = textures.map((texture, i) => ({
    flags: flags[i] ?? 0,
    polys: null,
    texinfo: { texture, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]], flags: 0 },
  }));
  return {
    name: "maps/anim.bsp",
    numsurfaces: surfaces.length,
    surfaces,
    firstmodelsurface: 0,
    nummodelsurfaces: surfaces.length,
    numleafs: 0,
    leafs: [],
    numsubmodels: 0,
    submodels: null,
    entities: null,
    contentstransparent: -1, // every liquid is see-through
    haslitwater: true,
  } as unknown as Model;
}

Deno.test("the material frames: every material at load, the animated ones each view", () => {
  const button = cycle("button", 2, 40);
  const lit = still("+abutton", 50); // an alternate that doesn't cycle
  (button[0] as { alternateAnims: Texture | null }).alternateAnims = lit;
  const door = still("door", 6);
  (door as { alternateAnims: Texture | null }).alternateAnims = still(
    "door_a",
    7,
  );
  const wall = still("window02_1", 5);
  const desc = worldDescBuild(
    mapOf([wall, cycle("lava", 2, 30)[0], button[0], door, wall]),
    [],
    1,
  );
  assertEquals(Array.from(desc.materialFlags), [
    WORLD_MATERIAL_MIRROR,
    WORLD_MATERIAL_CYCLE,
    WORLD_MATERIAL_CYCLE | WORLD_MATERIAL_ALTERNATE,
    WORLD_MATERIAL_ALTERNATE,
  ]);
  assertEquals(
    desc.materialCycle.map((c) => Array.from(c)),
    [[5], [30, 31], [40, 41], [6]],
    "its own first",
  );
  assertEquals(worldMaterialsCount(), 4);
  const frames = desc.materialFrames;
  assertEquals(Array.from(frames.texture), [5, 31, 41, 6]);
  assertEquals(Array.from(frames.alternate), [5, 31, 50, 7]);

  frames.texture[0] = -9; // the fill leaves a material that doesn't animate
  worldMaterialsFill(frames, newViewRecord(), 2);
  assertEquals(Array.from(frames.texture), [-9, 30, 40, 6]);
  assertEquals(Array.from(frames.alternate), [5, 30, 50, 7]);
});

Deno.test("a cycle that never comes back to its first frame ends", () => {
  const [first, second] = cycle("broken", 2, 60);
  (second as { animNext: Texture }).animNext = second;
  const desc = worldDescBuild(mapOf([first]));
  assertEquals(Array.from(desc.materialCycle[0].slice(0, 3)), [60, 61, 61]);
});

Deno.test("a view gives each liquid material its opacity, and says if liquids are lit", () => {
  const old = [r_wateralpha.value, r_lavaalpha.value, r_litwater.value];
  const turb = SURF_DRAWTURB;
  const map = mapOf(
    [still("wall", 5), still("*lava1", 6), still("*water1", 7)],
    [0, turb | SURF_DRAWTILED | SURF_DRAWLAVA, turb | SURF_DRAWWATER],
  );
  const view = newViewRecord();
  try {
    r_wateralpha.value = 1;
    r_lavaalpha.value = 0;
    liquidAlphaLoad(map);
    const { materialFrames: frames } = worldDescBuild(map);
    worldMaterialsFill(frames, view, 0);
    assertEquals(Array.from(frames.alpha), [1, 1, 1]);
    r_wateralpha.value = 0.5;
    r_lavaalpha.value = 0.25;
    worldMaterialsFill(frames, view, 0);
    assertEquals(Array.from(frames.alpha), [1, 0.25, 0.5]);
    // a model loaded in the middle of a view has them from the start
    assertEquals(
      Array.from(worldDescBuild(map).materialFrames.alpha),
      [1, 0.25, 0.5],
    );

    r_litwater.value = 1;
    worldMaterialsFill(frames, view, 0);
    const lit = view.litWater;
    r_litwater.value = 0;
    worldMaterialsFill(frames, view, 0);
    assertEquals([lit, view.litWater], [true, false]);
  } finally {
    [r_wateralpha.value, r_lavaalpha.value, r_litwater.value] = old;
    liquidAlphaLoad(null);
  }
});
