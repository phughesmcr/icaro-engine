// Headless benchmark of the CPU side of world rendering: rMarkLeaves, the
// BSP walk (rRecursiveWorldNode) and the PVS-to-batch visibility pass, on
// the repository's data (src/platform/deno/game_data.ts). No GPU: BatchedMesh is replaced by a stub that counts
// setVisibleAt calls.
//
//   deno run --allow-read tools/bench/world_bench.js [-iters N] [-runs N] [-maps a,b] [-json]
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
import { angleVectors } from "../../src/sim/mathlib.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { rState } from "../../src/render/render_state.ts";
import { arg, median } from "./args.js";
import { bench_mount } from "./mount.js";

const args = Deno.args;
const ITERS = Number(arg("-iters", "300"));
const RUNS = Number(arg("-runs", "7"));
const MAPS = arg("-maps", GD_BENCH_MAPS.world.join(",")).split(",");
const JSON_OUT = args.includes("-json");

const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};

const gl_rsurf = await import("../../src/render/world_surfaces.ts");
const gl_water = await import("../../src/render/water.ts");
const gl_world_meshes = await import("../../src/render/world_meshes.ts");
await import("../../src/render/scene_passes.ts");
const gl_frustum = await import("../../src/render/frontend/view_frustum.ts");
const { rSceneSizeWorld } = await import(
  "../../src/render/scene_tables.ts"
);
const { threeScene } = await import("../../src/render/three_scene.ts");
const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);
// What clHostRegister and Renderer.init do (docs/design/engine-interfaces.md 2.1,
// 2.2): bind the client's frame and world, register the model uploader
const { rBindScene } = await import("../../src/render/bound.ts");
const { clFrame, clWorld } = await import(
  "../../src/client/frame.ts"
);
const { glModelUploader } = await import(
  "../../src/render/model_upload.ts"
);
const { modRegisterUploader } = await import("../../src/sim/model/load.ts");
rBindScene(clFrame, clWorld);
modRegisterUploader(glModelUploader);

await bench_mount([], () => {
  cmdInit();
  modInit();
  rInitTextures();
});

function time(fn) {
  const t = performance.now();
  for (let i = 0; i < ITERS; i++) fn(i);
  return (performance.now() - t) * 1000 / ITERS;
}

const results = {};
for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) continue;
  const world = modForName("maps/" + map + ".bsp", true);
  cl.worldmodel = world;
  rSceneSizeWorld(world.numsurfaces); // as glBuildLightmaps

  // Instances like rBuildWorldMeshes: one per drawn surface with all its leaves
  const surfaceToLeaves = new Map();
  for (let li = 1; li <= world.numleafs; li++) {
    const leaf = world.leafs[li];
    if (leaf.contents === -2 || !leaf.firstmarksurface) continue;
    for (let j = 0; j < leaf.nummarksurfaces; j++) {
      const s = leaf.firstmarksurface[j];
      let a = surfaceToLeaves.get(s);
      if (a === undefined) surfaceToLeaves.set(s, a = []);
      a.push(leaf);
    }
  }

  let sets = 0;
  const stub = {
    setVisibleAt() {
      sets++;
    },
  };
  const visInfo = [];
  const surfaceIndex = new Map(world.surfaces.map((s, k) => [s, k]));
  for (const [s] of surfaceToLeaves) {
    visInfo.push({
      batch: stub,
      batchIndex: visInfo.length % 40,
      instanceId: visInfo.length,
      surface: surfaceIndex.get(s),
    });
  }
  const batches = Array.from({ length: 40 }, () => ({ visible: true }));
  const counts = new Uint32Array(40);

  // Viewpoints: a spread of leaves
  const spots = [];
  const step = Math.max(1, (world.numleafs / 24) | 0);
  for (let li = 1; li <= world.numleafs && spots.length < 24; li += step) {
    if (world.leafs[li].contents !== -2) spots.push(world.leafs[li]);
  }

  // The world's liquids as rBuildWaterBatches groups them: one draw call a
  // group with a surface in the PVS
  const waterBatches = [
    ...gl_water.rCollectWaterBatchGroups(world, worldDescBuild(world)).values(),
  ];

  // open frustum so the walk is not cut by the (unset) view planes
  // Draw-call estimate: one view per leaf spot and yaw, a 90 degree frustum.
  // water_now: one Mesh per visible water surface (before 6.5); water_groups:
  // one per water texture with a visible surface (the walk's chains);
  // water_batched: the water batches with a surface in the PVS (a draw call
  // each, as rUpdateWaterBatches leaves them). sky_now: two per visible sky surface; sky_groups: 2.
  const angles = new Float32Array(3);
  let views = 0, waterNow = 0, waterGroups = 0, skyNow = 0, skyGroups = 0;
  let waterBatched = 0;
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  for (const leaf of spots) {
    const mm = leaf.minmaxs;
    for (let k = 0; k < 3; k++) {
      rOrigin[k] = rRefdef.vieworg[k] = (mm[k] + mm[k + 3]) / 2;
    }
    for (let yaw = 0; yaw < 360; yaw += 90) {
      angles[1] = yaw;
      angleVectors(angles, vpn, vright, vup);
      gl_frustum.rSetFrustum(threeScene.tables.view);
      rState.rViewLeaf = leaf;
      rState.rOldViewLeaf = null;
      gl_rsurf.rMarkLeaves();
      gl_frustum.modelorg.set(rOrigin);
      ++rState.rFrameCount;
      gl_rsurf.rRecursiveWorldNode(world.nodes[0]);
      views++;
      for (const group of waterBatches) {
        const hit = group.surfaceData.some((d) =>
          threeScene.tables.world.surfaceVisible[d.surface] !== 0
        );
        if (hit) waterBatched++;
      }
      for (let i = 0; i < world.numtextures; i++) {
        const t = world.textures[i];
        if (
          t === null || t === undefined || t.texturechain === null ||
          t.texturechain === undefined
        ) continue;
        let n = 0;
        for (let f = t.texturechain; f; f = f.texturechain) n++;
        if ((t.texturechain.flags & 0x10) !== 0) {
          waterNow += n;
          waterGroups++;
        } else if ((t.texturechain.flags & 4) !== 0) {
          skyNow += 2 * n;
          skyGroups += 2;
        }
        t.texturechain = null;
      }
    }
  }

  const mark = [], walk = [], vis = [];
  for (let run = 0; run < RUNS; run++) {
    mark.push(time((i) => {
      rState.rViewLeaf = spots[i % spots.length];
      rState.rOldViewLeaf = null;
      gl_rsurf.rMarkLeaves();
    }));
    rState.rViewLeaf = spots[0];
    rState.rOldViewLeaf = null;
    gl_rsurf.rMarkLeaves();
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
      ++rState.rFrameCount;
      gl_rsurf.rRecursiveWorldNode(world.nodes[0]);
    }));
  }

  let sky = 0, turb = 0;
  for (let i = 0; i < world.numsurfaces; i++) {
    const f = world.surfaces[i].flags;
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
