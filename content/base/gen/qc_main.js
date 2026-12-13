// deno task base-qc: recompiles content/base/qc/ into content/base/qc/progs.dat and records the
// sources' hash in content/base/qc/progs.sha256 (web-only tooling). Run it after any
// change to the QuakeC and commit both files with the change. Needs a QuakeC
// compiler: $FTEQCC, else <data folder>/fteqcc (content/base/gen/qc.js).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import {
  Qc_Compile,
  Qc_FindCompiler,
  QC_HASH_NAME,
  Qc_MissingMessage,
  QC_SOURCE_DIR,
  Qc_SourcesHash,
} from "./qc.js";
import { Base_ReadSources } from "./sources.js";

const compiler = Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get());
if (compiler === null) {
  console.error("base-qc: " + Qc_MissingMessage());
  Deno.exit(1);
}

// hashed before the compile, so a source saved while it runs leaves a stale
// hash and not a stale progs.dat that passes
const hash = Qc_SourcesHash(
  Base_ReadSources(fileURLToPath(new URL("../", import.meta.url))),
);
const { bytes, log } = Qc_Compile(compiler);

writeFileSync(join(QC_SOURCE_DIR, "progs.dat"), bytes);
writeFileSync(join(QC_SOURCE_DIR, QC_HASH_NAME), hash + "\n");
console.log(log.trimEnd());
console.log(
  "Wrote " + join(QC_SOURCE_DIR, "progs.dat") + " (" + bytes.length +
    " bytes) and " + QC_HASH_NAME,
);
