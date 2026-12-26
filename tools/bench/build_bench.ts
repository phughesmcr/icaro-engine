// Headless benchmark of the client's map build: buildLightmaps (lightmap
// blocks, surface display lists, .lit lightmaps, and rBuildWorldMeshes into
// the shim's BatchedMesh stub). Also hashes the produced buffers (lightmap
// texels, the world's and the liquids' per-batch vertex arrays) so a change
// can be checked byte for byte.
//
//   deno run --allow-read tools/bench/build_bench.ts [-runs N] [-maps a,b] [-base rerelease]
//       [-hipnotic | -rogue | -game <dir>] [-json] [-nohash]
//
// Not part of the engine or the test suite. Needs the gitignored game data
// for the rerelease, mission packs and -game dirs (see server_bench.ts).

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
import { arg, median } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const RUNS = Number(arg("-runs", "5"));
const MAPS = arg("-maps", GD_BENCH_MAPS.build.join(",")).split(",");
const NOHASH = args.includes("-nohash"); // skip hashing in the timed loop (for profiling)
const JSON_OUT = args.includes("-json");

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};
if (!("window" in globalThis)) {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
}

const { buildLightmaps } = await import("../../src/render/frontend/new_map.ts");
const { threeScene } = await import("../../src/render/three_scene.ts");
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { cl } = await import("../../src/client/session.ts");
const gl_rmain = await import("../../src/render/scene_passes.ts");
const { WorldBatch } = await import("../../src/render/world_batch.ts");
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
function hashBytes(h: number, u8: Uint8Array): number {
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

function hashArray(h: number, a: ArrayBufferView): number {
  return hashBytes(h, new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
}

const enc = new TextEncoder();

interface BuildHash {
  hash: string;
  verts: number;
  batches: number;
}

function hashBuild(): BuildHash {
  const { scene } = rState;
  if (scene === null) throw new Error("no scene: rInit has not run");
  let h = 2166136261;
  for (const { image } of gl_lightmap.lightmapTextures) {
    if (image.data === null) throw new Error("a lightmap has no texels");
    h = hashArray(h, image.data);
  }
  let verts = 0;
  let batches = 0;
  // the world's batches, then the liquids' (rBuildWaterBatches)
  const groups = ["quake_world", "quake_water"].map((name) =>
    scene.children.find((c) => c.name === name)
  );
  for (
    const b of groups.flatMap((g) => g !== undefined ? g.children : [])
  ) {
    if (!(b instanceof WorldBatch)) throw new Error(b.name + " is no batch");
    batches++;
    h = hashBytes(h, enc.encode(b.name));
    const attrNames = Object.keys(b.geometry.attributes).sort();
    const { index } = b.geometry;
    if (index === null) throw new Error(b.name + " has no index");
    // a batch (WorldBatch, walls and liquids alike) keeps no per-surface
    // ranges: its whole vertex arrays and its index, which a built batch
    // draws in full
    for (const name of attrNames) {
      h = hashBytes(h, enc.encode(name));
      h = hashArray(h, b.geometry.attributes[name].array);
    }
    h = hashArray(h, index.array);
    verts += b.geometry.attributes.position.count;
  }

  return { hash: h.toString(16), verts, batches };
}

interface BuildResult extends Partial<BuildHash> {
  cold_ms: number;
  build_ms: number;
  lightmaps: number;
  lit: boolean;
}

const results: Record<string, BuildResult> = {};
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

  const times: number[] = [];
  let res: BuildHash | null = null;
  let cold = 0;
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
