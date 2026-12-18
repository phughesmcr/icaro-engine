// Headless benchmark of the client's map build: buildLightmaps (lightmap
// blocks, surface display lists, .lit lightmaps, and rBuildWorldMeshes into
// the shim's BatchedMesh stub). Also hashes the produced buffers (lightmap
// texels, the world's and the liquids' per-batch vertex arrays) so a change
// can be checked byte for byte.
//
//   deno run --allow-read tools/bench/build_bench.js [-runs N] [-maps a,b] [-base rerelease]
//       [-hipnotic | -rogue | -game <dir>] [-json] [-nohash]
//
// Not part of the engine or the test suite. Needs the gitignored game data
// for the rerelease, mission packs and -game dirs (see server_bench.js).

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import {
  modForName,
  modInit,
  rInitTextures,
} from "../../src/sim/model/load.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { rState } from "../../src/render/render_state.ts";
import { frontState } from "../../src/render/frontend/state.ts";
import { arg, median } from "./args.js";
import { bench_mount } from "./mount.js";

const args = Deno.args;
const RUNS = Number(arg("-runs", "5"));
const MAPS = arg("-maps", GD_BENCH_MAPS.build.join(",")).split(",");
const NOHASH = args.includes("-nohash"); // skip hashing in the timed loop (for profiling)
const JSON_OUT = args.includes("-json");

const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
globalThis.window = globalThis.window ?? { devicePixelRatio: 1 };

const { buildLightmaps } = await import("../../src/render/frontend/new_map.ts");
const { threeScene } = await import("../../src/render/three_scene.ts");
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { cl } = await import("../../src/client/session.ts");
const gl_rmain = await import("../../src/render/scene_passes.ts");
// What clHostRegister and Renderer.init do:
// bind the client's frame and world, register the model uploader
const { clFrame, clWorld } = await import(
  "../../src/client/frame.ts"
);
const { glModelUploader, modelUploadBind } = await import(
  "../../src/render/frontend/model_upload.ts"
);
const { modRegisterUploader } = await import("../../src/sim/model/load.ts");
modelUploadBind(threeScene.resources); // as createRenderer does
modRegisterUploader(glModelUploader);

await bench_mount(args, () => {
  cmdInit();
  modInit();
  rInitTextures();
});
gl_rmain.rInit();

// FNV-1a over bytes
function hashBytes(h, u8) {
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

function hashArray(h, a) {
  return hashBytes(h, new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
}

const enc = new TextEncoder();

function hashBuild() {
  let h = 2166136261;
  for (const t of gl_lightmap.lightmapTextures) h = hashArray(h, t.image.data);
  let verts = 0;
  let batches = 0;
  // the world's batches, then the liquids' (rBuildWaterBatches)
  const groups = ["quake_world", "quake_water"].map((name) =>
    rState.scene.children.find((c) => c.name === name)
  );
  for (
    const b of groups.flatMap((g) => g !== undefined ? g.children : [])
  ) {
    batches++;
    h = hashBytes(h, enc.encode(b.name));
    const attrNames = Object.keys(b.geometry.attributes).sort();
    const indexArr = b.geometry.index !== null ? b.geometry.index.array : null;
    if (b.isBatchedMesh !== true) {
      // a world batch (WorldBatch) keeps no per-geometry ranges: its whole
      // vertex arrays and its index, which a built batch draws in full
      for (const name of attrNames) {
        h = hashBytes(h, enc.encode(name));
        h = hashArray(h, b.geometry.attributes[name].array);
      }
      h = hashArray(h, indexArr);
      verts += b.geometry.attributes.position.count;
      continue;
    }
    for (const info of b._geometryInfo) {
      for (const name of attrNames) {
        const attr = b.geometry.attributes[name];
        const slice = attr.array.subarray(
          info.vertexStart * attr.itemSize,
          (info.vertexStart + info.vertexCount) * attr.itemSize,
        );
        h = hashBytes(h, enc.encode(name));
        h = hashArray(h, slice);
      }

      if (indexArr !== null && info.indexCount > 0) {
        const rel = info.vertexCount > 65535 ?
          new Uint32Array(info.indexCount) :
          new Uint16Array(info.indexCount);
        for (let i = 0; i < info.indexCount; i++) {
          rel[i] = indexArr[info.indexStart + i] - info.vertexStart;
        }
        h = hashArray(h, rel);
      }
      verts += info.vertexCount;
    }
  }

  return { hash: h.toString(16), verts, batches };
}

const results = {};
for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const world = modForName("maps/" + map + ".bsp", true);
  cl.worldmodel = world;
  cl.modelPrecache = [null, world];
  for (let i = 1; i < world.numsubmodels; i++) {
    cl.modelPrecache.push(modForName("*" + i, true));
  }

  const times = [];
  let res = null, cold = 0;
  for (let r = 0; r < RUNS + 1; r++) {
    const t0 = performance.now();
    buildLightmaps(threeScene, frontState, clWorld, clFrame);
    const dt = performance.now() - t0;
    if (r === 0) cold = dt;
    else times.push(dt); // the first run is cold (JIT, first allocations)
    if (r === RUNS || !NOHASH) res = hashBuild();
  }

  results[map] = {
    cold_ms: +cold.toFixed(2),
    build_ms: times.length > 0 ? +median(times).toFixed(2) : 0,
    lightmaps: gl_lightmap.lightmapTextures.length,
    lit: world.litfile === true,
    ...(res ?? {}),
  };
}

console.log = realLog;
if (JSON_OUT) {
  console.log(JSON.stringify(results, null, "\t"));
} else {
  console.log(
    "map".padEnd(12) + "cold_ms".padStart(9) + "build_ms".padStart(10) +
      "lms".padStart(5) + " lit" + "verts".padStart(9) +
      "batches".padStart(9) + "  hash",
  );
  for (const [map, r] of Object.entries(results)) {
    console.log(
      map.padEnd(12) + String(r.cold_ms).padStart(9) +
        String(r.build_ms).padStart(10) + String(r.lightmaps).padStart(5) +
        " " + (r.lit ? "y  " : "n  ") + String(r.verts).padStart(9) +
        String(r.batches).padStart(9) + "  " +
        r.hash,
    );
  }
}
