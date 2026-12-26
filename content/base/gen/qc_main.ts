// deno task base-qc: recompiles the base's QuakeC programs and the portal
// game's (QC_PROGRAMS in qc.ts) and records the hash of each one's sources
// beside it (web-only tooling). One whose
// sources haven't changed is left alone, because the compiler writes the date into its
// output. Run it after any change to the QuakeC and commit the compiled file and the
// hash with the change. Needs a QuakeC compiler: $FTEQCC, else <data folder>/fteqcc.

import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import {
  QC_BASE_DIR,
  Qc_Compile,
  Qc_FindCompiler,
  Qc_MissingMessage,
  Qc_ProgramHash,
  QC_PROGRAMS,
} from "./qc.ts";
import { Base_ReadSources, type Sources } from "./sources.ts";

const compiler = Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get());
if (compiler === null) {
  console.error("base-qc: " + Qc_MissingMessage());
  Deno.exit(1);
}

// hashed before the compile, so a source saved while it runs leaves a stale
// hash and not a stale program that passes
const read = new Map<string, Sources>();
const sourcesOf = (dir: string): Sources => {
  const known = read.get(dir);
  if (known !== undefined) return known;
  const sources = Base_ReadSources(dir);
  read.set(dir, sources);
  return sources;
};
const baseSources = sourcesOf(QC_BASE_DIR);
for (const program of QC_PROGRAMS) {
  const { dir, prefix, output } = program;
  const sources = sourcesOf(dir);
  const name = relative(join(QC_BASE_DIR, ".."), join(dir, prefix)) + "/";
  const hash = Qc_ProgramHash(program, sources, baseSources);
  const recorded = sources.get(prefix + program.hash);
  if (
    sources.has(prefix + output) && recorded !== undefined &&
    new TextDecoder().decode(recorded).trim() === hash
  ) {
    console.log("content/" + name + output + ": its sources haven't changed");
    continue;
  }
  const { bytes, log } = Qc_Compile(compiler, program);
  writeFileSync(join(dir, prefix, output), bytes);
  writeFileSync(join(dir, prefix, program.hash), hash + "\n");
  console.log(log.trimEnd());
  console.log(
    "Wrote content/" + name + output + " (" + bytes.length + " bytes) and " +
      program.hash,
  );
}
