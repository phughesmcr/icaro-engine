// deno task base-qc: recompiles base/qc/ into base/progs.dat with FTEQCC (see
// tools/base/qc.js for how the compiler is found and pinned). Run it after
// changing the QuakeC, then `deno task base-build` and update the pak pin in
// src/core/pak.ts.

import { DataDir_Get } from "../../server/data_dir.js";
import {
  Qc_Compile,
  QC_COMPILER_SHA256,
  Qc_FileHash,
  Qc_FindCompiler,
  Qc_WriteProgs,
} from "./qc.js";

const compiler = Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get());
if (compiler === null) {
  console.error(
    "No FTEQCC: set $FTEQCC or put it at " + DataDir_Get() +
      "fteqcc (base/qc/README.md says which build)",
  );
  Deno.exit(1);
}
const hash = Qc_FileHash(compiler);
if (hash !== QC_COMPILER_SHA256) {
  console.error(
    "Warning: " + compiler + " has SHA-256 " + hash + ", not the pinned " +
      QC_COMPILER_SHA256 + "; the bytes may differ from the committed ones",
  );
}
const { bytes, log } = Qc_Compile(compiler);
Qc_WriteProgs(bytes);
console.log(log.trim());
console.log("Wrote base/progs.dat (" + bytes.byteLength + " bytes)");
