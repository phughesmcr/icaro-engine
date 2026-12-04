// Headless benchmark of alias and MD5 model loading: Mod_ForName on every
// progs/*.mdl in a pak (with its .md5mesh/.md5anim when the pak has them, as
// in the rerelease), forcing a reload each run. Hashes the built pose data
// and cull spheres so a change can be checked byte for byte.
//
//   deno run --allow-read tools/bench/model_bench.js [-base rerelease] [-runs N] [-json]
//
// Not part of the engine or the test suite.

import {
  COM_AddPakSequence,
  COM_SetLooseFileBasePaths,
} from "../../src/core/pak.ts";
import { COM_InitArgv, LOC_Init } from "../../src/core/common.ts";
import { Cbuf_Init, Cmd_Init } from "../../src/core/cmd.ts";
import { Memory_Init } from "../../src/core/zone.ts";
import {
  Mod_FindName,
  Mod_ForName,
  Mod_Init,
  R_InitTextures,
} from "../../src/core/gl_model.ts";
import {
  GD_BASE_DIR,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
} from "../../server/game_data.ts";

const args = Deno.args;
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
}

const RUNS = Number(arg("-runs", "5"));
const BASE = arg("-base", null);
const JSON_OUT = args.includes("-json");
// the game data folder (server/data_dir.ts), which -base names a folder of
const root = GD_DATA_DIR;
// id1's loose files, which static/ itself was in the browser's layout
const looseRoot = GD_DATA_DIR + "id1/";
// without -base, the repository's data (server/game_data.ts)
const basedir = BASE !== null ? root + BASE + "/" : GD_BASE_DIR;
const pakPath = BASE !== null ? basedir + "id1/pak0.pak" : GD_PAK_PATH;
const id1dir = BASE !== null ? basedir + "id1/" : GD_ID1_DIR;

const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
globalThis.window = globalThis.window ?? { devicePixelRatio: 1 };
const { MD5_SkinPose } = await import("../../src/render/gl_md5.ts");
// Renderer.init registers the model uploader (docs/design/engine-interfaces.md 2.2)
const { GL_ModelUploader } = await import(
  "../../src/render/gl_model_upload.ts"
);
const { Mod_RegisterUploader } = await import("../../src/core/model.ts");
Mod_RegisterUploader(GL_ModelUploader);

COM_InitArgv(["bench"]);
Memory_Init();
Cbuf_Init();
Cmd_Init();
Mod_Init();
R_InitTextures();
if (await COM_AddPakSequence(pakPath) === 0) {
  throw new Error(pakPath + " missing");
}
LOC_Init();
COM_SetLooseFileBasePaths([
  ...(id1dir !== looseRoot ? [id1dir] : []),
  looseRoot,
]);

// model names from the pak directory
const pak = await Deno.readFile(pakPath);
const dv = new DataView(pak.buffer);
const dirofs = dv.getInt32(4, true), dirlen = dv.getInt32(8, true);
const names = [];
for (let o = dirofs; o < dirofs + dirlen; o += 64) {
  let n = "";
  for (let k = 0; k < 56 && pak[o + k] !== 0; k++) {
    n += String.fromCharCode(pak[o + k]);
  }
  if (n.startsWith("progs/") && n.endsWith(".mdl")) names.push(n);
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

function hashNum(h, v) {
  const f = new Float64Array([v]);
  const u = new Uint8Array(f.buffer);
  for (let i = 0; i < 8; i++) h = Math.imul(h ^ u[i], 16777619) >>> 0;
  return h;
}

function hashBytes(h, u8) {
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

function hashModel(h, mod) {
  if (mod.md5hdr !== undefined && mod.md5hdr !== null) {
    h = hashHdr(h, mod.md5hdr);
  }
  return hashHdr(
    h,
    mod.cache !== undefined && mod.cache !== null ? mod.cache.data : null,
  );
}

function hashHdr(h, hdr) {
  if (hdr === null || hdr === undefined) return h;
  for (const c of hdr._cullCenter ?? []) h = hashNum(h, c);
  h = hashNum(h, hdr._cullRadius ?? -1);
  h = hashNum(h, hdr.numposes ?? -1);
  h = hashNum(h, hdr.poseverts_count ?? -1);
  if (hdr.md5 !== undefined && hdr.md5 !== null) {
    // every pose skinned with normals and light normal indices
    const n = hdr.md5.numverts;
    const pos = new Float32Array(n * 3),
      nrm = new Float32Array(n * 3),
      ln = new Int32Array(n);
    for (let p = 0; p < hdr.md5.numposes; p++) {
      MD5_SkinPose(hdr.md5, p, pos, nrm, ln);
      h = hashBytes(
        hashBytes(
          hashBytes(h, new Uint8Array(pos.buffer)),
          new Uint8Array(nrm.buffer),
        ),
        new Uint8Array(ln.buffer),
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

const times = [];
let hash = 0, count = 0;
for (let r = 0; r < RUNS + 1; r++) {
  let h = 2166136261;
  count = 0;
  let dt = 0;
  for (const n of names) {
    const mod = Mod_FindName(n);
    mod.needload = true;
    if (mod.cache !== undefined && mod.cache !== null) mod.cache.data = null;
    const t0 = performance.now();
    const m = Mod_ForName(n, false);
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
