// deno task base-build: builds Icaro's base pak from base/ and writes it to
// <data folder>/icaro/id1/pak0.pak (the data folder is server/data_dir.js's:
// $ICARO_DATA, else ~/.quake). No network. The game's progs.dat is compiled
// from base/qc/ on the way, with a QuakeC compiler ($FTEQCC, else <data
// folder>/fteqcc; tools/base/qc.js); without one the build fails. Prints the
// path and size.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../server/data_dir.js";
import { Base_Build, BASE_PAK_PATH } from "./build.js";
import { Qc_Compile, Qc_FindCompiler, Qc_MissingMessage } from "./qc.js";
import { Base_ReadSources } from "./sources.js";

const compiler = Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get());
if (compiler === null) {
  console.error("base-build: " + Qc_MissingMessage());
  Deno.exit(1);
}
const progs = Qc_Compile(compiler).bytes;

const sources = Base_ReadSources(
  fileURLToPath(new URL("../../base", import.meta.url)),
);
const pak = Base_Build(sources, progs);

const out = DataDir_Get() + BASE_PAK_PATH;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, pak);
console.log("Wrote " + out + " (" + pak.byteLength + " bytes)");
