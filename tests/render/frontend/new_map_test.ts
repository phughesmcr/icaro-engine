// A new map (src/render/frontend/new_map.ts) over a scene that only records:
// what it asks of the backend, in which order, and what starts again.

import { assertEquals, assertNotStrictEquals } from "@std/assert";
import {
  newMap,
  type NewMapState,
} from "../../../src/render/frontend/new_map.ts";
import { newInstanceTable } from "../../../src/render/shared/tables.ts";
import { instanceKey } from "../../../src/render/frontend/instances.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import {
  partInitParticles,
  partState,
  rClearParticles,
  rLoadPointFile,
} from "../../../src/fx/particles.ts";
import type {
  Scene,
  WorldDesc,
} from "../../../src/platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../../src/platform/ports/render_port.ts";
import { stainChangedSurfaces } from "../../../src/fx/stain.ts";
import type { Model, MSurface } from "../../../src/sim/model/types.ts";

/** A scene that records what it is asked. */
function fakeScene() {
  const calls: string[] = [];
  const descs: WorldDesc[] = [];
  const seen: { time: number; visibleChanged: boolean; unlit: boolean }[] = [];
  const tables = {
    styles: new Int32Array(256),
    instances: newInstanceTable(4),
    world: { visibleChanged: false },
    view: { time: 0, waterTime: 0, litWater: true, fullLight: 0 },
    lightmaps: { rects: new Int32Array(0), dirty: new Uint8Array(0) },
  };
  const resources = {
    clearWorld: () => calls.push("clear"),
    loadWorld: (desc: WorldDesc) => {
      calls.push("load");
      descs.push(desc);
      seen.push({
        time: tables.view.time,
        visibleChanged: tables.world.visibleChanged,
        unlit: tables.view.fullLight > 0,
      });
    },
  };
  const scene = { resources, tables } as unknown as Scene;
  return { scene, tables, calls, descs, seen };
}

function newState(): NewMapState {
  return {
    rWorldEntity: null,
    // deno-lint-ignore no-explicit-any
    rViewLeaf: {} as any,
    // deno-lint-ignore no-explicit-any
    rOldViewLeaf: {} as any,
    rFrameCount: 99,
    rVisFrameCount: 12,
    skytexturenum: 40,
    mirrortexturenum: 41,
  };
}

function worldOf(names: (string | null)[]): RenderWorld {
  const worldmodel = {
    numsurfaces: 0,
    surfaces: [],
    numleafs: 1,
    leafs: [{ efrags: {} }, { contents: -1, nummarksurfaces: 0 }],
    numsubmodels: 0,
    submodels: null,
    numtextures: names.length,
    textures: names.map((name) =>
      name === null ? null : { name, glTexture: -1 }
    ),
  } as unknown as Model;
  return {
    worldmodel,
    modelPrecache: [null, worldmodel],
    entities: [],
    staticEntities: [],
    tempEntities: [],
  };
}

const frame = { time: 4.5, realtime: 9 } as RenderFrame;

Deno.test("a new map frees the last one before it loads, at the client's clock", () => {
  const { scene, tables, calls, descs, seen } = fakeScene();
  newMap(scene, newState(), worldOf([]), frame);
  assertEquals(calls, ["clear", "load"]);
  assertEquals(descs[0].numSurfaces, 0);
  assertEquals(seen, [
    { time: 4.5, visibleChanged: true, unlit: true }, // no lightdata
  ]);
  assertEquals(tables.view.waterTime, 9);
  assertEquals(tables.view.litWater, false);
  assertEquals(tables.styles[0], 264);
  assertEquals(tables.styles[255], 264);
});

Deno.test("a new map keeps the view's clock when the client has no frame", () => {
  const { scene, tables, seen } = fakeScene();
  tables.view.time = 2;
  newMap(scene, newState(), worldOf([]), null);
  assertEquals(seen[0].time, 2);
});

Deno.test("a new map without a world frees the last one and loads nothing", () => {
  const { scene, calls } = fakeScene();
  const state = newState();
  const none = { ...worldOf([]), worldmodel: null, modelPrecache: [] };
  newMap(scene, state, none, frame);
  assertEquals(calls, ["clear"]);
  assertEquals(state.rWorldEntity!.model, null);
  assertEquals([state.skytexturenum, state.mirrortexturenum], [-1, -1]);
});

Deno.test("a new map starts the renderer's state and the render keys again", () => {
  const { scene, tables } = fakeScene();
  const state = newState();
  const first = worldOf([]);
  newMap(scene, state, first, frame);
  assertEquals([state.rViewLeaf, state.rOldViewLeaf], [null, null]);
  assertEquals([state.rFrameCount, state.rVisFrameCount], [1, 0]);

  const entity = state.rWorldEntity!;
  assertEquals(entity.model, first.worldmodel);
  entity.frame = 7;
  Object.assign(entity, { stray: 1 }); // not one of Entity's fields
  const other = new Entity();
  const key = instanceKey(other);
  tables.instances.bones[0] = new Float32Array(12);
  const second = worldOf([]);
  assertNotStrictEquals(second.worldmodel, first.worldmodel);
  newMap(scene, state, second, frame);
  assertEquals(state.rWorldEntity === entity, true, "the same object");
  assertEquals([entity.frame, entity.model === second.worldmodel], [0, true]);
  assertEquals("stray" in entity, false, "C zeroes the whole struct");
  assertEquals(other.renderKey, 0);
  assertEquals(instanceKey(other), 1, "from 1, whatever it was: " + key);
  assertEquals(tables.instances.bones[0], null);
  assertEquals(second.worldmodel!.leafs![0].efrags, null);
});

Deno.test("a new map finds its last sky and mirror textures", () => {
  const { scene } = fakeScene();
  const state = newState();
  const names = [null, "sky1", "window02_1", "wall", "sky4", "window02_1b"];
  newMap(scene, state, worldOf(names), frame);
  assertEquals([state.skytexturenum, state.mirrortexturenum], [4, 5]);
  newMap(scene, state, worldOf(["wall"]), frame);
  assertEquals([state.skytexturenum, state.mirrortexturenum], [-1, -1]);
});

Deno.test("a new map clears the last one's particles", () => {
  const { scene } = fakeScene();
  partInitParticles();
  try {
    rLoadPointFile(new Array(partState.numParticles * 3).fill(0));
    const two = [0, 0, 0, 1, 1, 1];
    assertEquals(rLoadPointFile(two), 1, "full: stops at the first");
    newMap(scene, newState(), worldOf([]), frame);
    assertEquals(rLoadPointFile(two), 2);
  } finally {
    rClearParticles();
  }
});

Deno.test("a new map takes the last one's stains away", () => {
  const { scene } = fakeScene();
  const surf = { stainChanged: true } as MSurface;
  stainChangedSurfaces.push(surf);
  newMap(scene, newState(), worldOf([]), frame);
  assertEquals([surf.stainChanged, stainChangedSurfaces.length], [false, 0]);
});

// its surfaces are the world's, built with them
Deno.test("a new map doesn't build an inline model's surfaces again", () => {
  const { scene, descs } = fakeScene();
  const world = worldOf([]);
  const inline = {
    name: "*1",
    surfaces: world.worldmodel!.surfaces,
    get numsurfaces(): number {
      throw new Error("built twice");
    },
  } as unknown as Model;
  const modelPrecache = [null, world.worldmodel, inline];
  newMap(scene, newState(), { ...world, modelPrecache }, frame);
  assertEquals(descs.length, 1);
});
