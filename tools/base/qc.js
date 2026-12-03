// Compiles base/qc/ into progs.dat (docs/base-content.md, step 6; web-only
// tooling). No compiled file is committed: `deno task base-build` and the tests
// that need the game's progs compile the QuakeC each time, with whatever QuakeC
// compiler is at hand: $FTEQCC, else <data folder>/fteqcc. Nothing pins the
// compiler's version; base/qc/README.md says which one the QuakeC was written
// with.

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../server/data_dir.js";

/**
 * The command line, run inside a folder holding progs.src and the .qc files:
 * -Tid targets id's progs format (v6, CRC 5927), -O1 is the optimisation level.
 */
export const QC_COMPILER_ARGS = ["-Tid", "-O1"];

/** The QuakeC sources: base/qc/ */
export const QC_SOURCE_DIR = fileURLToPath(
  new URL("../../base/qc", import.meta.url),
);

/**
 * env: the value of $FTEQCC (or undefined); dataDir: the data folder
 * (server/data_dir.js), with its trailing slash. Returns the path of the
 * compiler to use, or null when there is none.
 */
export function Qc_FindCompiler(env, dataDir) {
  const path = env !== undefined && env !== "" ? env : dataDir + "fteqcc";
  return existsSync(path) ? path : null;
}

/**
 * The path to run the compiler at compilerPath from. One that is executable
 * runs in place. Otherwise (a download is often not) a copy that is, kept at
 * <data folder>/tools/fteqcc-<size>-<mtime> and made once: macOS stalls the
 * first run of each new executable, so a fresh copy per compile would pay for
 * it every time. Returns null when that folder can't be written, and the
 * caller then copies to a temporary folder.
 */
function Qc_Executable(compilerPath) {
  const st = statSync(compilerPath);
  if ((st.mode & 0o111) !== 0) return compilerPath;
  const dest = join(
    DataDir_Get(),
    "tools",
    "fteqcc-" + st.size + "-" + Math.floor(st.mtimeMs),
  );
  if (existsSync(dest)) return dest;
  try {
    mkdirSync(dirname(dest), { recursive: true });
    // beside the destination, then renamed into place, so that a compile
    // started at the same moment never runs a half-written file
    const part = dest + "." + Math.random().toString(36).slice(2) + ".part";
    copyFileSync(compilerPath, part);
    chmodSync(part, 0o755);
    renameSync(part, dest);
    return dest;
  } catch {
    return null;
  }
}

// Copies the sources into src, a fresh folder, and returns the path to run the
// compiler from
function Qc_Prepare(compilerPath, src) {
  for (const entry of readdirSync(QC_SOURCE_DIR, { withFileTypes: true })) {
    if (entry.isFile() === false) continue;
    if (/\.(qc|src)$/.test(entry.name) === false) continue;
    copyFileSync(join(QC_SOURCE_DIR, entry.name), join(src, entry.name));
  }
  let exe = Qc_Executable(compilerPath);
  if (exe === null) {
    exe = join(src, "fteqcc");
    copyFileSync(compilerPath, exe);
    chmodSync(exe, 0o755);
  }
  return exe;
}

/**
 * Qc_Compile for Node (the Vite dev server, which has no Deno), without
 * blocking: resolves to progs.dat's bytes, rejects when the compiler fails.
 */
export async function Qc_CompileAsync(compilerPath) {
  const src = mkdtempSync(join(tmpdir(), "icaro-qc-"));
  try {
    const exe = Qc_Prepare(compilerPath, src);
    const out = join(src, "progs.dat");
    // three tries, as in Qc_Compile
    for (let attempt = 0;; attempt++) {
      const run = await new Promise((resolve) => {
        execFile(
          exe,
          QC_COMPILER_ARGS,
          { cwd: src, env: {} },
          (error, stdout, stderr) => resolve({ error, log: stdout + stderr }),
        );
      });
      if (run.error === null && existsSync(out)) {
        return new Uint8Array(readFileSync(out));
      }
      if (attempt === 2) {
        throw new Error(
          "FTEQCC failed: " + (run.error ?? "no progs.dat") + "\n" + run.log,
        );
      }
    }
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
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
    const exe = Qc_Prepare(compilerPath, src);
    // no environment: the compiler needs none, and reading all of it would
    // need --allow-env
    // Seen on macOS: a fresh copy of the compiler sometimes stalls for about
    // 13 s and is killed (status 137), once even twice running; the next try
    // works. The cause is not known, and `deno test` compiles from several
    // files at once. Try three times before failing.
    const decoder = new TextDecoder();
    const out = join(src, "progs.dat");
    let log = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      let run = null;
      try {
        run = new Deno.Command(exe, {
          args: QC_COMPILER_ARGS,
          cwd: src,
          clearEnv: true,
        }).outputSync();
        log = decoder.decode(run.stdout) + decoder.decode(run.stderr);
        if (run.code === 0 && existsSync(out)) break;
        log = "status " + run.code + "\n" + log;
      } catch (e) {
        log = String(e);
      }
      if (attempt === 2) throw new Error("FTEQCC failed: " + log);
    }
    return { bytes: new Uint8Array(readFileSync(out)), log };
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
}

/** What to tell someone who has no compiler */
export function Qc_MissingMessage() {
  return "no QuakeC compiler: set $FTEQCC or put one at " + DataDir_Get() +
    "fteqcc (base/qc/README.md)";
}

/**
 * For the tests that need the game's progs: compiles base/qc/ and returns
 * { bytes }, or { skipped } with the reason when this run can't (no --allow-run
 * or --allow-env=FTEQCC, as `deno task test` has, or no compiler). A test file
 * logs the reason and ignores its tests.
 */
export function Qc_ProgsForTest() {
  const granted = (desc) =>
    Deno.permissions.querySync(desc).state === "granted";
  if (granted({ name: "run" }) === false) {
    return {
      skipped: "no permission to run a compiler (deno task base-test has it)",
    };
  }
  const env = granted({ name: "env", variable: "FTEQCC" }) ?
    Deno.env.get("FTEQCC") :
    undefined;
  const path = Qc_FindCompiler(env, DataDir_Get());
  if (path === null) return { skipped: Qc_MissingMessage() };
  return { bytes: Qc_Compile(path).bytes };
}
