// deno task base-qc: recompiles the base's QuakeC programs (QC_PROGRAMS in qc.js)
// and records the hash of each one's sources beside it (web-only tooling). One whose
// sources haven't changed is left alone, because the compiler writes the date into its
// output. Run it after any change to the QuakeC and commit the compiled file and the
// hash with the change. Needs a QuakeC compiler: $FTEQCC, else <data folder>/fteqcc.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import {
  QC_BASE_DIR,
  Qc_Compile,
  Qc_FindCompiler,
  Qc_MissingMessage,
  QC_PROGRAMS,
  Qc_SourcesHash,
} from "./qc.js";
import { Base_ReadSources } from "./sources.js";

const compiler = Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get());
if (compiler === null) {
  console.error("base-qc: " + Qc_MissingMessage());
  Deno.exit(1);
}

// hashed before the compile, so a source saved while it runs leaves a stale
// hash and not a stale program that passes
const sources = Base_ReadSources(QC_BASE_DIR);
for (const program of QC_PROGRAMS) {
  const { prefix, output } = program;
  const hash = Qc_SourcesHash(sources, prefix);
  const recorded = sources.get(prefix + program.hash);
  if (
    sources.has(prefix + output) && recorded !== undefined &&
    new TextDecoder().decode(recorded).trim() === hash
  ) {
    console.log(prefix + output + ": its sources haven't changed");
    continue;
  }
  const { bytes, log } = Qc_Compile(compiler, program);
  writeFileSync(join(QC_BASE_DIR, prefix, output), bytes);
  writeFileSync(join(QC_BASE_DIR, prefix, program.hash), hash + "\n");
  console.log(log.trimEnd());
  console.log(
    "Wrote content/base/" + prefix + output + " (" + bytes.length +
      " bytes) and " + program.hash,
  );
}
