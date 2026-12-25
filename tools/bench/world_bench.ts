// Headless benchmark of the CPU side of world rendering: worldMarkLeaves, the
// BSP walk (worldWalk) and the PVS-to-batch visibility pass, on
// the repository's data (src/platform/deno/game_data.ts). No GPU: BatchedMesh is replaced by a stub that counts
// setVisibleAt calls.
//
//   deno run --allow-read tools/bench/world_bench.ts [-iters N] [-runs N] [-maps a,b] [-json]
//
// Not part of the engine or the test suite. Prints median microseconds per
// call so changes can be compared before and after on the same machine.

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import {
  modForName,
  modInit,
  rInitTextures,
} from "../../src/sim/model/load.ts";
import { cl } from "../../src/client/session.ts";
import {
  rOrigin,
  rRefdef,
  vpn,
  vright,
  vup,
} from "../../src/render/frontend/refdef.ts";
import type { WorldInstanceVis } from "../../src/render/surface_state.ts";
import { angleVectors, dotProduct } from "../../src/sim/mathlib.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { frontState } from "../../src/render/frontend/state.ts";
import { arg, median } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const ITERS = Number(arg("-iters", "300"));
const RUNS = Number(arg("-runs", "7"));
const MAPS = arg("-maps", GD_BENCH_MAPS.world.join(",")).split(",");
const JSON_OUT = args.includes("-json");

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};

await import("../../src/render/world_surfaces.ts");
const gl_water = await import("../../src/render/water.ts");
const gl_world_meshes = await import("../../src/render/world_meshes.ts");
await import("../../src/render/scene_passes.ts");
const { worldMarkLeaves, worldWalk } = await import(
  "../../src/render/frontend/world_vis.ts"
);
const gl_frustum = await import("../../src/render/frontend/view_frustum.ts");
const { rSceneSizeWorld } = await import(
  "../../src/render/scene_tables.ts"
);
const { threeScene } = await import("../../src/render/three_scene.ts");
const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);
// What clHostRegister and Renderer.init do:
// bind the client's frame and world, register the model uploader
const { clFrame } = await import("../../src/client/frame.ts");
const { glModelUploader, modelUploadBind } = await import(
  "../../src/render/frontend/model_upload.ts"
);
const { modRegisterUploader } = await import("../../src/sim/model/load.ts");
modelUploadBind(threeScene.resources); // as createRenderer does
modRegisterUploader(glModelUploader);

await bench_mount([], () => {
  cmdInit();
  modInit();
  rInitTextures();
});

/** Microseconds per call */
function time(fn: (i: number) => void): number {
  const t = performance.now();
  for (let i = 0; i < ITERS; i++) fn(i);
  return (performance.now() - t) * 1000 / ITERS;
}

/** By map, then by measure */
const results: Record<string, Record<string, number>> = {};
for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) continue;
  const world = modForName("maps/" + map + ".bsp", true);
  cl.worldmodel = world;
  rSceneSizeWorld(world.numsurfaces); // as loadWorld

  const { leafs, marksurfaces, planes, surfaces, texinfo } = world;
  if (
    leafs === null || marksurfaces === null || planes === null ||
    surfaces === null || texinfo === null
  ) throw new Error(map + " is not a map");
  const { texture } = texinfo;

  // Instances like rBuildWorldMeshes: one per surface a leaf lists
  const drawn = new Set<number>();
  for (let li = 1; li <= world.numleafs; li++) {
    if (leafs.contents[li] === -2) continue;
    const first = leafs.firstmarksurface[li];
    for (let j = first; j < first + leafs.nummarksurfaces[li]; j++) {
      drawn.add(marksurfaces[j]);
    }
  }

  let sets = 0;
  const stub = {
    setVisibleAt() {
      sets++;
    },
  };
  const visInfo: WorldInstanceVis[] = [];
  for (const surface of drawn) {
    visInfo.push({
      batch: stub,
      batchIndex: visInfo.length % 40,
      instanceId: visInfo.length,
      surface,
    });
  }
  const batches = Array.from({ length: 40 }, () => ({ visible: true }));
  const counts = new Uint32Array(40);

  // Viewpoints: a spread of leaves
  const spots: number[] = [];
  const step = Math.max(1, (world.numleafs / 24) | 0);
  for (let li = 1; li <= world.numleafs && spots.length < 24; li += step) {
    if (leafs.contents[li] !== -2) spots.push(li);
  }

  // The world's liquids as rBuildWaterBatches groups them: one draw call a
  // group with a surface in the PVS
  const waterBatches = [
    ...gl_water.rCollectWaterBatchGroups(worldDescBuild(world)).values(),
  ];

  const table = threeScene.tables.world;
  const markLeaves = () =>
    worldMarkLeaves(world, frontState, rOrigin, false, table.surfaceVisible);
  const walkWorld = () => {
    table.sky.count = 0;
    worldWalk(world, frontState, clFrame, table, null, false);
  };

  // open frustum so the walk is not cut by the (unset) view planes
  // Draw-call estimate: one view per leaf spot and yaw, a 90 degree frustum.
  // water_now: one Mesh per visible water surface (before 6.5); water_groups:
  // one per water texture with a visible surface;
  // water_batched: the water batches with a surface in the PVS (a draw call
  // each, as rUpdateWaterBatches leaves them). sky_now: two per visible sky surface; sky_groups: 2.
  const angles = new Float32Array(3);
  let views = 0, waterNow = 0, waterGroups = 0, skyNow = 0, skyGroups = 0;
  let waterBatched = 0;
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  for (const leaf of spots) {
    const mm = leafs.minmaxs.subarray(leaf * 6, leaf * 6 + 6);
    for (let k = 0; k < 3; k++) {
      rOrigin[k] = rRefdef.vieworg[k] = (mm[k] + mm[k + 3]) / 2;
    }
    for (let yaw = 0; yaw < 360; yaw += 90) {
      angles[1] = yaw;
      angleVectors(angles, vpn, vright, vup);
      gl_frustum.rSetFrustum(threeScene.tables.view);
      frontState.rViewLeaf = leaf;
      frontState.rOldViewLeaf = -1;
      markLeaves();
      gl_frustum.modelorg.set(rOrigin);
      ++frontState.rFrameCount;
      walkWorld();
      views++;
      for (const group of waterBatches) {
        const hit = group.surfaceData.some((d) =>
          threeScene.tables.world.surfaceVisible[d.surface] !== 0
        );
        if (hit) waterBatched++;
      }
      // what GLQuake's texture chains would hold: the surfaces of the reached
      // leaves that face the view
      const waterTextures = new Set(), skyTextures = new Set();
      for (let i = 0; i < world.nummodelsurfaces; i++) {
        if (surfaces.visframe[i] !== frontState.rFrameCount) continue;
        const flags = surfaces.flags[i];
        const p = surfaces.plane[i];
        const normal = planes.normal.subarray(p * 3, p * 3 + 3);
        const behind = dotProduct(rOrigin, normal) < planes.dist[p];
        if (behind !== ((flags & 2) !== 0)) continue;
        if ((flags & 4) !== 0) {
          skyNow += 2;
          skyTextures.add(texture[surfaces.texinfo[i]]);
        } else if ((flags & 0x10) !== 0) {
          waterNow++;
          waterTextures.add(texture[surfaces.texinfo[i]]);
        }
      }
      waterGroups += waterTextures.size;
      skyGroups += 2 * skyTextures.size;
    }
  }

  const mark: number[] = [];
  const walk: number[] = [];
  const vis: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    mark.push(time((i) => {
      frontState.rViewLeaf = spots[i % spots.length];
      frontState.rOldViewLeaf = -1;
      markLeaves();
    }));
    frontState.rViewLeaf = spots[0];
    frontState.rOldViewLeaf = -1;
    markLeaves();
    vis.push(
      time(() =>
        gl_world_meshes.rSetWorldBatchVisibility(
          visInfo,
          batches,
          counts,
          threeScene.tables.world.surfaceVisible,
        )
      ),
    );

    walk.push(time(() => {
      ++frontState.rFrameCount;
      walkWorld();
    }));
  }

  let sky = 0, turb = 0;
  for (let i = 0; i < world.numsurfaces; i++) {
    const f = surfaces.flags[i];
    if ((f & 4) !== 0) sky++;
    else if ((f & 0x10) !== 0) turb++;
  }

  results[map] = {
    views,
    water_calls_now: +(waterNow / views).toFixed(1),
    water_calls_grouped: +(waterGroups / views).toFixed(1),
    water_calls_batched: +(waterBatched / views).toFixed(1),
    water_batches: waterBatches.length,
    sky_calls_now: +(skyNow / views).toFixed(1),
    sky_calls_grouped: +(skyGroups / views).toFixed(1),
    sky_surfaces: sky,
    turb_surfaces: turb,
    leaves: world.numleafs,
    surfaces: visInfo.length,
    markleaves_us: +median(mark).toFixed(1),
    walk_us: +median(walk).toFixed(1),
    visibility_us: +median(vis).toFixed(1),
  };
}

console.log = realLog;
if (JSON_OUT) console.log(JSON.stringify(results, null, "\t"));
else {
  console.log(`iters=${ITERS} runs=${RUNS} (median us per call)`);
  for (const [m, r] of Object.entries(results)) {
    console.log(m.padEnd(8), JSON.stringify(r));
  }
}
