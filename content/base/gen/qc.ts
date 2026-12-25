// Compiles the base's two QuakeC programs: content/base/qc/ into progs.dat, for
// the server, and content/base/csqc/ into csprogs.dat, for each player's screen
// (docs/wiki/base-content.md; web-only tooling); and the portal game's
// content/portal/qc/ with the base's QuakeC into its own progs.dat. Each compiled file is committed
// beside its sources, with their hash. Only `deno task base-qc` (qc_main.ts) runs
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
import { BASE_CSQC_PREFIX, BASE_QC_PREFIX } from "./build.ts";
import { Source_Get } from "./lump.ts";
import type { Sources } from "./sources.ts";

/**
 * The command line, run inside a folder holding progs.src and the .qc files:
 * -Tid targets id's progs format (v6, CRC 5927), -O1 is the optimisation level.
 */
export const QC_COMPILER_ARGS = ["-Tid", "-O1"];

/** content/base/ */
export const QC_BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

/** content/portal/, the portal game's folder (content/portal/README.md) */
export const QC_PORTAL_DIR = fileURLToPath(
  new URL("../../portal/", import.meta.url),
);

/** A QuakeC program */
export interface QcProgram {
  /** The content folder */
  dir: string;
  /** The program's folder under dir */
  prefix: string;
  /** The compiled file in prefix */
  output: string;
  /** The file in prefix holding the hash of the sources output came from */
  hash: string;
  /**
   * A folder of content/base/ whose .qc files compile with the program's own
   * (its progs.src names them), or null
   */
  base: string | null;
}

/** The programs. The portal game's is the base's QuakeC and portal.qc. */
export const QC_PROGRAMS: readonly QcProgram[] = [
  {
    dir: QC_BASE_DIR,
    prefix: BASE_QC_PREFIX,
    output: "progs.dat",
    hash: "progs.sha256",
    base: null,
  },
  {
    dir: QC_BASE_DIR,
    prefix: BASE_CSQC_PREFIX,
    output: "csprogs.dat",
    hash: "csprogs.sha256",
    base: null,
  },
  {
    dir: QC_PORTAL_DIR,
    prefix: "qc/",
    output: "progs.dat",
    hash: "progs.sha256",
    base: BASE_QC_PREFIX,
  },
];

// what the compiler reads
const QC_SOURCE_FILE = /\.(qc|src)$/;

/**
 * sources: what Base_ReadSources returns for content/base/; prefix: the
 * program's folder. Returns the SHA-256, in hex, of every .qc and .src file
 * under it, by name and bytes. `base-qc`
 * records it, and content/base/tests/qc_test.js compares it, so that a QuakeC edit
 * without a recompile fails without needing a compiler.
 */
export function Qc_SourcesHash(sources: Sources, prefix: string): string {
  const names = [...sources.keys()].filter((name) =>
    name.startsWith(prefix) && QC_SOURCE_FILE.test(name)
  ).sort();
  const hash = createHash("sha256");
  for (const name of names) {
    const data = Source_Get(sources, name);
    // the length keeps one file's end from reading as the next one's start
    hash.update(name + "\n" + data.byteLength + "\n");
    hash.update(data);
  }
  return hash.digest("hex");
}

/**
 * The hash program's .sha256 records: sources is what Base_ReadSources
 * returns for program.dir, baseSources the one for content/base/. A program
 * with a base folder hashes that folder's sources too, so that a change to
 * the base's QuakeC also asks for the program to be compiled again.
 */
export function Qc_ProgramHash(
  program: QcProgram,
  sources: Sources,
  baseSources: Sources,
): string {
  const own = Qc_SourcesHash(sources, program.prefix);
  if (program.base === null) return own;
  return createHash("sha256")
    .update(Qc_SourcesHash(baseSources, program.base) + "\n" + own + "\n")
    .digest("hex");
}

/**
 * env: the value of $FTEQCC (or undefined); dataDir: the data folder
 * (src/platform/deno/data_dir.ts), with its trailing slash. Returns the path of the
 * compiler to use, or null when there is none.
 */
export function Qc_FindCompiler(
  env: string | undefined,
  dataDir: string,
): string | null {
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
function Qc_Executable(compilerPath: string): string | null {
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

// Copies the sources of program into src, a fresh folder, and returns the path
// to run the compiler from: its base folder's .qc files first (not their
// progs.src), then its own. Throws when two of them share a name.
function Qc_Prepare(
  compilerPath: string,
  program: QcProgram,
  src: string,
): string {
  const copy = (dir: string, only: RegExp) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() === false) continue;
      if (only.test(entry.name) === false) continue;
      const to = join(src, entry.name);
      if (existsSync(to)) {
        throw new Error("Qc_Prepare: " + entry.name + " is in the base too");
      }
      copyFileSync(join(dir, entry.name), to);
    }
  };
  if (program.base !== null) copy(join(QC_BASE_DIR, program.base), /\.qc$/);
  copy(join(program.dir, program.prefix), QC_SOURCE_FILE);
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
 * temporary folder (removed afterwards) and the compile runs there; content/ is
 * not touched. Throws when the compiler fails.
 */
export function Qc_Compile(
  compilerPath: string,
  program: QcProgram,
): { bytes: Uint8Array; log: string } {
  const src = Deno.makeTempDirSync({ prefix: "icaro-qc-" });
  try {
    const exe = Qc_Prepare(compilerPath, program, src);
    // no environment: the compiler needs none, and reading all of it would
    // need --allow-env
    // Seen on macOS: a fresh copy of the compiler sometimes stalls for about
    // 13 s and is killed (status 137), once even twice running; the next try
    // works. The cause is not known. Try three times before failing.
    const decoder = new TextDecoder();
    const out = join(src, program.output);
    let log = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const run = new Deno.Command(exe, {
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
export function Qc_MissingMessage(): string {
  return "no QuakeC compiler: set $FTEQCC or put one at " + DataDir_Get() +
    "fteqcc (content/base/qc/README.md)";
}
