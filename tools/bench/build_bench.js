// Headless benchmark of the client's map build: GL_BuildLightmaps (lightmap
// blocks, surface display lists, .lit lightmaps, and R_BuildWorldMeshes into
// the shim's BatchedMesh stub). Also hashes the produced buffers (lightmap
// texels, per-batch vertex arrays) so a change can be checked byte for byte.
//
//   deno run --allow-read tools/bench/build_bench.js [-runs N] [-maps a,b] [-base rerelease]
//       [-hipnotic | -rogue | -game <dir>] [-json] [-nohash]
//
// Not part of the engine or the test suite. Needs the gitignored game data
// for the rerelease, mission packs and -game dirs (see server_bench.js).

import { COM_EnsureFile } from "../../src/core/pak/pak.ts";
import { Cmd_Init } from "../../src/core/console/cmd.ts";
import {
  Mod_ForName,
  Mod_Init,
  R_InitTextures,
} from "../../src/core/model/model.ts";
import { GD_BENCH_MAPS } from "../../gamedata/game_data.ts";
import { r_state } from "../../src/render/r_state.ts";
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

const gl_rsurf = await import("../../src/render/gl_rsurf.ts");
const gl_lightmap = await import("../../src/render/gl_lightmap.ts");
const { cl } = await import("../../src/core/client/client.ts");
const gl_rmain = await import("../../src/render/gl_rmain.ts");
// What CL_Host_Register and Renderer.init do (docs/design/engine-interfaces.md 2.1,
// 2.2): bind the client's frame and world, register the model uploader
const { R_BindScene } = await import("../../src/core/draw/r_bind.ts");
const { cl_frame, cl_world } = await import(
  "../../src/core/client/cl_frame.ts"
);
const { GL_ModelUploader } = await import(
  "../../src/render/gl_model_upload.ts"
);
const { Mod_RegisterUploader } = await import("../../src/core/model/model.ts");
R_BindScene(cl_frame, cl_world);
Mod_RegisterUploader(GL_ModelUploader);

await bench_mount(args, () => {
  Cmd_Init();
  Mod_Init();
  R_InitTextures();
});
gl_rmain.R_Init();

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
  for (
    const b of r_state.scene.children.find((c) => c.name === "quake_world")
      .children
  ) {
    batches++;
    h = hashBytes(h, enc.encode(b.name));
    const attrNames = Object.keys(b.geometry.attributes).sort();
    const indexArr = b.geometry.index !== null ? b.geometry.index.array : null;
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
  if (await COM_EnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const world = Mod_ForName("maps/" + map + ".bsp", true);
  cl.worldmodel = world;
  cl.model_precache = [null, world];
  for (let i = 1; i < world.numsubmodels; i++) {
    cl.model_precache.push(Mod_ForName("*" + i, true));
  }

  const times = [];
  let res = null, cold = 0;
  for (let r = 0; r < RUNS + 1; r++) {
    const t0 = performance.now();
    gl_rsurf.GL_BuildLightmaps();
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
