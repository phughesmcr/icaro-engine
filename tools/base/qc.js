// Compiles base/qc/ into progs.dat with FTEQCC (docs/base-content.md, step 6;
// web-only tooling). The compiler is not in the repository and CI never
// fetches it: tests/base_qc_test.js and `deno task base-qc` look for it in
// $FTEQCC, else <data folder>/fteqcc, and refuse any binary whose SHA-256 is
// not QC_COMPILER_SHA256, because a different build may emit different bytes.
// base/qc/README.md says where it came from and how to regenerate progs.dat.

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** FTEQCC's own version line, "FTEQCC: Mar 28 2022" */
export const QC_COMPILER_VERSION = "Mar 28 2022";

/**
 * SHA-256 of the macOS arm64 FTEQCC binary that built the committed
 * progs.dat. Other builds (Linux, Windows, other dates) are untested.
 */
export const QC_COMPILER_SHA256 =
  "511c47a6ba37ac30aa9b252c2df6afe9589a75ed2a568fa949c7e15255e1aa80";

/**
 * The command line, run inside a folder holding progs.src and the .qc files:
 * -Tid targets id's progs format (v6, CRC 5927), -O1 is the optimisation level.
 */
export const QC_COMPILER_ARGS = ["-Tid", "-O1"];

/** The QuakeC sources: base/qc/ */
export const QC_SOURCE_DIR = fileURLToPath(
  new URL("../../base/qc", import.meta.url),
);

/** The committed binary, base/progs.dat */
export const QC_PROGS_PATH = fileURLToPath(
  new URL("../../base/progs.dat", import.meta.url),
);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * dataDir: the data folder (server/data_dir.js), with its trailing slash.
 * Returns the path of the compiler to use, or null when there is none.
 */
export function Qc_FindCompiler(env, dataDir) {
  const path = env !== undefined && env !== "" ? env : dataDir + "fteqcc";
  return existsSync(path) ? path : null;
}

/** SHA-256 of the file at path */
export function Qc_FileHash(path) {
  return sha256(readFileSync(path));
}

/**
 * Compiles base/qc/ with the compiler at compilerPath and returns
 * { bytes, log }: the new progs.dat, and the compiler's output. FTEQCC writes
 * progs.lno and other files beside the sources, so the sources go to a fresh
 * temporary folder (removed afterwards) and the compile runs there; base/ is
 * not touched. Throws when the compiler fails.
 */
export function Qc_Compile(compilerPath) {
  const src = Deno.makeTempDirSync({ prefix: "icaro-qc-" });
  try {
    for (const entry of readdirSync(QC_SOURCE_DIR, { withFileTypes: true })) {
      if (entry.isFile() === false) continue;
      if (/\.(qc|src)$/.test(entry.name) === false) continue;
      copyFileSync(join(QC_SOURCE_DIR, entry.name), join(src, entry.name));
    }
    // no environment: the compiler needs none, and reading all of it would
    // need --allow-env
    // a downloaded compiler may not be executable: run a copy that is
    const exe = join(src, "fteqcc");
    copyFileSync(compilerPath, exe);
    chmodSync(exe, 0o755);
    const run = new Deno.Command(exe, {
      args: QC_COMPILER_ARGS,
      cwd: src,
      clearEnv: true,
    }).outputSync();
    const decoder = new TextDecoder();
    const log = decoder.decode(run.stdout) + decoder.decode(run.stderr);
    const out = join(src, "progs.dat");
    if (run.code !== 0 || existsSync(out) === false) {
      throw new Error("FTEQCC failed (status " + run.code + "):\n" + log);
    }
    return { bytes: new Uint8Array(readFileSync(out)), log };
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
}

/** Writes bytes to base/progs.dat */
export function Qc_WriteProgs(bytes) {
  writeFileSync(QC_PROGS_PATH, bytes);
}
