// Origin: Icaro
//
// Where the game data on this machine lives (web-only, no C counterpart): one
// folder outside the repository, shared by every checkout and worktree, laid
// out as a Quake install:
//
//   <data>/librequake/id1/pak0.pak   LibreQuake (`deno task fetch-data`)
//   <data>/id1/PAK0.PAK              id's data, if you own it
//   <data>/hipnotic/, rogue/, quoth/, ad/, ...   mission packs and mods
//   <data>/rerelease/{id1,mg1,...}   the 2021 rerelease
//
// The folder is $ICARO_DATA, else ~/.quake (%USERPROFILE%\.quake on Windows).
// Under WSL, ~ is the Linux home; to share Windows' copy, set ICARO_DATA to
// its /mnt/c/Users/<you>/.quake. CI and the Docker image set ICARO_DATA.
// There is no fallback to the repository's static/: a copy there would hide
// data that is missing from the folder the checks are meant to read.
//
// The browser's URLs are unchanged (/static/<game>/...). The Vite dev and
// preview servers answer them from this folder (data_files.ts), so
// src/fs/game_files.ts, sw.js and the Cloudflare Workers don't know it exists.
//
// This file runs under Deno (servers, tools, tests) and Node (vite.config.ts,
// tools/browser/), imports nothing of the engine and no three.

import { isAbsolute, resolve } from "node:path";

/** The environment variable that names the data folder. */
export const DATA_ENV = "ICARO_DATA";

/** The data folder's name under the user's home directory. */
export const DATA_HOME_NAME = ".quake";

/**
 * The data folder from an environment lookup: ICARO_DATA (made absolute
 * against cwd), else <HOME or USERPROFILE>/.quake. Returns a path with forward
 * slashes and a trailing slash, or null when none of them is set.
 */
export function DataDir_Resolve(
  get: (name: string) => string | undefined,
  cwd: string,
): string | null {
  const named = get(DATA_ENV);
  let dir: string | null = null;
  if (named !== undefined && named !== "") {
    dir = isAbsolute(named) ? named : resolve(cwd, named);
  } else {
    const home = nonEmpty(get("HOME")) ?? nonEmpty(get("USERPROFILE"));
    if (home !== null) dir = resolve(home, DATA_HOME_NAME);
  }
  if (dir === null) return null;
  dir = dir.replaceAll("\\", "/");
  return dir.endsWith("/") ? dir : dir + "/";
}

function nonEmpty(value: string | undefined): string | null {
  return value !== undefined && value !== "" ? value : null;
}

/**
 * The data folder of this process, as DataDir_Resolve. Under Deno it needs
 * --allow-env for ICARO_DATA, HOME and USERPROFILE; throws when no folder can
 * be named.
 */
export function DataDir_Get() {
  const deno = globalThis.Deno;
  const get = deno !== undefined ?
    (name: string) => deno.env.get(name) :
    (name: string) => globalThis.process.env[name];
  const cwd = deno !== undefined ? deno.cwd() : globalThis.process.cwd();
  const dir = DataDir_Resolve(get, cwd);
  if (dir === null) {
    throw new Error(
      "No game data folder: set " + DATA_ENV + " or HOME (default ~/.quake)",
    );
  }
  return dir;
}
