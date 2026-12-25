// Headless benchmark of alias and MD5 model loading: modForName on every
// progs/*.mdl in a pak (with its .md5mesh/.md5anim when the pak has them, as
// in the rerelease), forcing a reload each run. Hashes the built pose data
// and cull spheres so a change can be checked byte for byte.
//
//   deno run --allow-read tools/bench/model_bench.ts [-base rerelease] [-runs N] [-json]
//
// Not part of the engine or the test suite.

import { cmdInit } from "../../src/console/cmd.ts";
import { modFindName } from "../../src/sim/model/known.ts";
import {
  modForName,
  modInit,
  rInitTextures,
} from "../../src/sim/model/load.ts";
import type { Model } from "../../src/sim/model/types.ts";
import { MSprite } from "../../src/sim/model/types_sprite.ts";
import type { AliasHdr } from "../../src/sim/model/types_alias.ts";
import { arg, median } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const RUNS = Number(arg("-runs", "5"));
const BASE = arg("-base", "");
const JSON_OUT = args.includes("-json");
// without -base, the repository's data (src/platform/deno/game_data.ts)

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};
if (!("window" in globalThis)) {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
}
const { md5SkinPose } = await import("../../src/render/shared/skel_pose.ts");
const { rMesh } = await import("../../src/render/mesh_handles.ts");
// Renderer.init registers the model uploader
const { glModelUploader, modelUploadBind } = await import(
  "../../src/render/frontend/model_upload.ts"
);
const { modRegisterUploader } = await import("../../src/sim/model/load.ts");
const { threeScene } = await import("../../src/render/three_scene.ts");
modelUploadBind(threeScene.resources); // as createRenderer does
modRegisterUploader(glModelUploader);

const pakPath = await bench_mount(BASE === "" ? [] : ["-base", BASE], () => {
  cmdInit();
  modInit();
  rInitTextures();
});

// model names from the pak directory
const pak = await Deno.readFile(pakPath);
const dv = new DataView(pak.buffer);
const dirofs = dv.getInt32(4, true), dirlen = dv.getInt32(8, true);
const names: string[] = [];
for (let o = dirofs; o < dirofs + dirlen; o += 64) {
  let n = "";
  for (let k = 0; k < 56 && pak[o + k] !== 0; k++) {
    n += String.fromCharCode(pak[o + k]);
  }
  if (n.startsWith("progs/") && n.endsWith(".mdl")) names.push(n);
}

function hashNum(h: number, v: number): number {
  const f = new Float64Array([v]);
  const u = new Uint8Array(f.buffer);
  for (let i = 0; i < 8; i++) h = Math.imul(h ^ u[i], 16777619) >>> 0;
  return h;
}

function hashBytes(h: number, u8: Uint8Array): number {
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

function hashModel(h: number, mod: Model): number {
  if (mod.md5hdr !== null) h = hashHdr(h, mod.md5hdr);
  const { data } = mod.cache;
  if (data instanceof MSprite) throw new Error(mod.name + " is a sprite");
  return hashHdr(h, data);
}

function hashHdr(h: number, hdr: AliasHdr | null): number {
  if (hdr === null) return h;
  // the cull sphere, on the header's mesh (mesh_handles.ts)
  const mesh = rMesh(hdr.mesh ?? -1);
  const culled = mesh !== null && mesh.cullRadius >= 0;
  if (culled) { for (const c of mesh.cullCenter) h = hashNum(h, c); }
  h = hashNum(h, culled ? mesh.cullRadius : -1);
  h = hashNum(h, hdr.numposes ?? -1);
  // an .mdl's vertexes in command-list order (frontend/alias_mesh.ts)
  h = hashNum(h, mesh?.mdl?.numVerts ?? -1);
  if (hdr.md5 !== undefined && hdr.md5 !== null) {
    // every pose skinned with normals and light normal indices
    const n = hdr.md5.numverts;
    const pos = new Float32Array(n * 3),
      nrm = new Float32Array(n * 3),
      ln = new Uint8Array(n);
    for (let p = 0; p < hdr.md5.numposes; p++) {
      md5SkinPose(hdr.md5, p, pos, nrm, ln);
      h = hashBytes(
        hashBytes(
          hashBytes(h, new Uint8Array(pos.buffer)),
          new Uint8Array(nrm.buffer),
        ),
        new Uint8Array(Int32Array.from(ln).buffer), // as 32-bit words, which the checksums were taken with
      );
    }
  }

  if (hdr.commands != null) {
    for (let i = 0; i < hdr.commands.length; i++) {
      h = hashNum(h, hdr.commands[i]);
    }
  }
  return h;
}

const times: number[] = [];
let hash = 0, count = 0;
for (let r = 0; r < RUNS + 1; r++) {
  let h = 2166136261;
  count = 0;
  let dt = 0;
  for (const n of names) {
    const mod = modFindName(n);
    mod.needload = true;
    if (mod.cache !== undefined && mod.cache !== null) mod.cache.data = null;
    const t0 = performance.now();
    const m = modForName(n, false);
    dt += performance.now() - t0;
    if (m !== null) {
      count++;
      h = hashModel(h, m);
    }
  }

  if (r > 0) times.push(dt);
  hash = h;
}

console.log = realLog;
const out = {
  models: count,
  total_ms: +median(times).toFixed(2),
  hash: hash.toString(16),
};
console.log(JSON_OUT ? JSON.stringify(out) : out);
