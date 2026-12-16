// Compiles the base's two QuakeC programs: content/base/qc/ into progs.dat, for
// the server, and content/base/csqc/ into csprogs.dat, for each player's screen
// (docs/wiki/base-content.md; web-only tooling). Each compiled file is committed
// beside its sources, with their hash. Only `deno task base-qc` (qc_main.js) runs
// a compiler, after a QuakeC change: $FTEQCC, else <data folder>/fteqcc. The
// pak build, the dev server and the tests take the committed files. Nothing
// pins the compiler's version; content/base/qc/README.md says which one built
// them.

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import { BASE_CSQC_PREFIX, BASE_QC_PREFIX } from "./build.js";

/**
 * The command line, run inside a folder holding progs.src and the .qc files:
 * -Tid targets id's progs format (v6, CRC 5927), -O1 is the optimisation level.
 */
export const QC_COMPILER_ARGS = ["-Tid", "-O1"];

/**
 * The programs: prefix is the folder under content/base/, output the compiled
 * file in it, and hash the file holding the hash of the sources it came from.
 */
export const QC_PROGRAMS = [
  { prefix: BASE_QC_PREFIX, output: "progs.dat", hash: "progs.sha256" },
  { prefix: BASE_CSQC_PREFIX, output: "csprogs.dat", hash: "csprogs.sha256" },
];

/** content/base/ */
export const QC_BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

// what the compiler reads
const QC_SOURCE_FILE = /\.(qc|src)$/;

/**
 * sources: the Map Base_ReadSources returns for content/base/; prefix: the
 * program's folder. Returns the SHA-256, in hex, of every .qc and .src file
 * under it, by name and bytes. `base-qc`
 * records it, and content/base/tests/qc_test.js compares it, so that a QuakeC edit
 * without a recompile fails without needing a compiler.
 */
export function Qc_SourcesHash(sources, prefix) {
  const names = [...sources.keys()].filter((name) =>
    name.startsWith(prefix) && QC_SOURCE_FILE.test(name)
  ).sort();
  const hash = createHash("sha256");
  for (const name of names) {
    const data = sources.get(name);
    // the length keeps one file's end from reading as the next one's start
    hash.update(name + "\n" + data.byteLength + "\n");
    hash.update(data);
  }
  return hash.digest("hex");
}

/**
 * env: the value of $FTEQCC (or undefined); dataDir: the data folder
 * (src/platform/deno/data_dir.ts), with its trailing slash. Returns the path of the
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

// Copies the sources in dir into src, a fresh folder, and returns the path to
// run the compiler from
function Qc_Prepare(compilerPath, dir, src) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() === false) continue;
    if (QC_SOURCE_FILE.test(entry.name) === false) continue;
    copyFileSync(join(dir, entry.name), join(src, entry.name));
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
 * Compiles program (one of QC_PROGRAMS) with the compiler at compilerPath and
 * returns { bytes, log }: the compiled file, and the compiler's output. FTEQCC writes
 * progs.lno and other files beside the sources, so the sources go to a fresh
 * temporary folder (removed afterwards) and the compile runs there; content/base/ is
 * not touched. Throws when the compiler fails.
 */
export function Qc_Compile(compilerPath, program) {
  const src = Deno.makeTempDirSync({ prefix: "icaro-qc-" });
  try {
    const exe = Qc_Prepare(
      compilerPath,
      join(QC_BASE_DIR, program.prefix),
      src,
    );
    // no environment: the compiler needs none, and reading all of it would
    // need --allow-env
    // Seen on macOS: a fresh copy of the compiler sometimes stalls for about
    // 13 s and is killed (status 137), once even twice running; the next try
    // works. The cause is not known. Try three times before failing.
    const decoder = new TextDecoder();
    const out = join(src, program.output);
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
    "fteqcc (content/base/qc/README.md)";
}
