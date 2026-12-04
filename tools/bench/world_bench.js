// Headless benchmark of the CPU side of world rendering: R_MarkLeaves, the
// BSP walk (R_RecursiveWorldNode) and the PVS-to-batch visibility pass, on
// the repository's data (server/game_data.ts). No GPU: BatchedMesh is replaced by a stub that counts
// setVisibleAt calls.
//
//   deno run --allow-read tools/bench/world_bench.js [-iters N] [-runs N] [-maps a,b] [-json]
//
// Not part of the engine or the test suite. Prints median microseconds per
// call so changes can be compared before and after on the same machine.

import {
  COM_AddPakSequence,
  COM_EnsureFile,
  COM_SetLooseFileBasePaths,
} from "../../src/core/pak.ts";
import { COM_InitArgv, LOC_Init } from "../../src/core/common.ts";
import { Cbuf_Init, Cmd_Init } from "../../src/core/cmd.ts";
import { Memory_Init } from "../../src/core/zone.ts";
import {
  Mod_ForName,
  Mod_Init,
  R_InitTextures,
} from "../../src/core/gl_model.ts";
import { cl } from "../../src/core/client/client.ts";
import { r_origin, r_refdef, vpn, vright, vup } from "../../src/core/render.ts";
import { AngleVectors } from "../../src/core/mathlib.ts";
import {
  GD_BENCH_MAPS,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
} from "../../server/game_data.ts";
import { r_state } from "../../src/render/r_state.ts";

const args = Deno.args;
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
}

const ITERS = Number(arg("-iters", "300"));
const RUNS = Number(arg("-runs", "7"));
const MAPS = arg("-maps", GD_BENCH_MAPS.world.join(",")).split(",");
const JSON_OUT = args.includes("-json");

// id1's loose files, which static/ itself was in the browser's layout
const looseRoot = GD_DATA_DIR + "id1/";
const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};

const gl_rsurf = await import("../../src/render/gl_rsurf.ts");
const gl_water = await import("../../src/render/gl_water.ts");
const gl_world_meshes = await import("../../src/render/gl_world_meshes.ts");
const gl_rmain = await import("../../src/render/gl_rmain.ts");
// What CL_Host_Register and Renderer.init do (docs/design/engine-interfaces.md 2.1,
// 2.2): bind the client's frame and world, register the model uploader
const { R_BindScene } = await import("../../src/core/r_bind.ts");
const { cl_frame, cl_world } = await import(
  "../../src/core/client/cl_frame.ts"
);
const { GL_ModelUploader } = await import(
  "../../src/render/gl_model_upload.ts"
);
const { Mod_RegisterUploader } = await import("../../src/core/model.ts");
R_BindScene(cl_frame, cl_world);
Mod_RegisterUploader(GL_ModelUploader);

COM_InitArgv(["bench"]);
Memory_Init();
Cbuf_Init();
Cmd_Init();
Mod_Init();
R_InitTextures();
if (await COM_AddPakSequence(GD_PAK_PATH) === 0) {
  throw new Error(GD_PAK_PATH + " missing");
}
LOC_Init();
COM_SetLooseFileBasePaths([
  ...(GD_ID1_DIR !== looseRoot ? [GD_ID1_DIR] : []),
  looseRoot,
]);

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

function time(fn) {
  const t = performance.now();
  for (let i = 0; i < ITERS; i++) fn(i);
  return (performance.now() - t) * 1000 / ITERS;
}

const results = {};
for (const map of MAPS) {
  if (await COM_EnsureFile("maps/" + map + ".bsp") !== true) continue;
  const world = Mod_ForName("maps/" + map + ".bsp", true);
  cl.worldmodel = world;

  // Instances like R_BuildWorldMeshes: one per drawn surface with all its leaves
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
  for (const [, leaves] of surfaceToLeaves) {
    visInfo.push({
      batch: stub,
      batchIndex: visInfo.length % 40,
      instanceId: visInfo.length,
      leaves,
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

  // The world's liquids as R_BuildWaterBatches groups them: one draw call a
  // group with a surface in the PVS
  const waterBatches = [
    ...gl_water.R_CollectWaterBatchGroups(world, surfaceToLeaves).values(),
  ];

  // open frustum so the walk is not cut by the (unset) view planes
  // Draw-call estimate: one view per leaf spot and yaw, a 90 degree frustum.
  // water_now: one Mesh per visible water surface (before 6.5); water_groups:
  // one per water texture with a visible surface (the walk's chains);
  // water_batched: the water batches with a surface in the PVS (a draw call
  // each, as R_UpdateWaterBatches leaves them). sky_now: two per visible sky surface; sky_groups: 2.
  const angles = new Float32Array(3);
  let views = 0, waterNow = 0, waterGroups = 0, skyNow = 0, skyGroups = 0;
  let waterBatched = 0;
  r_refdef.fov_x = 90;
  r_refdef.fov_y = 90;
  for (const leaf of spots) {
    const mm = leaf.minmaxs;
    for (let k = 0; k < 3; k++) {
      r_origin[k] = r_refdef.vieworg[k] = (mm[k] + mm[k + 3]) / 2;
    }
    for (let yaw = 0; yaw < 360; yaw += 90) {
      angles[1] = yaw;
      AngleVectors(angles, vpn, vright, vup);
      gl_rmain.R_SetFrustum();
      r_state.r_viewleaf = leaf;
      r_state.r_oldviewleaf = null;
      gl_rsurf.R_MarkLeaves();
      gl_rmain.modelorg.set(r_origin);
      ++r_state.r_framecount;
      gl_rsurf.R_RecursiveWorldNode(world.nodes[0]);
      views++;
      for (const group of waterBatches) {
        const hit = group.surfaceData.some((d) =>
          d.leaves.some((l) => l.visframe === r_state.r_visframecount)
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
      r_state.r_viewleaf = spots[i % spots.length];
      r_state.r_oldviewleaf = null;
      gl_rsurf.R_MarkLeaves();
    }));
    r_state.r_viewleaf = spots[0];
    r_state.r_oldviewleaf = null;
    gl_rsurf.R_MarkLeaves();
    vis.push(
      time(() =>
        gl_world_meshes.R_SetWorldBatchVisibility(
          visInfo,
          batches,
          counts,
          r_state.r_visframecount,
        )
      ),
    );

    walk.push(time(() => {
      ++r_state.r_framecount;
      gl_rsurf.R_RecursiveWorldNode(world.nodes[0]);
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
