// deno task base-build: builds Icaro's base pak and engine pak from content/base/ and
// writes them to <data folder>/icaro/icaro/pak0.pak and
// <data folder>/icaro/engine.pak (the data folder is src/platform/deno/data_dir.ts's:
// $ICARO_DATA, else ~/.quake). No network and no compiler: progs.dat is the
// committed content/base/qc/progs.dat (deno task base-qc recompiles it). Prints the
// path and size.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import { Base_Build, BASE_PAK_PATH, Base_Progs } from "./build.js";
import { ENGINE_PAK_PATH, EnginePak_Build } from "./engine_pak.js";
import { Base_ReadSources } from "./sources.js";

const sources = Base_ReadSources(
  fileURLToPath(new URL("../", import.meta.url)),
);
const paks = [
  [BASE_PAK_PATH, Base_Build(sources, Base_Progs(sources))],
  [ENGINE_PAK_PATH, EnginePak_Build(sources)],
];

for (const [path, pak] of paks) {
  const out = DataDir_Get() + path;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, pak);
  console.log("Wrote " + out + " (" + pak.byteLength + " bytes)");
}
