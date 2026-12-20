// Origin: Icaro
//
// The game data the repository's own code runs on when nobody names other
// data (web-only, no C counterpart): the tests, the benchmarks in
// tools/bench/, the headless host (apps/headless/host.ts) and the agent MCP
// server, the servers' default -pak and the room benchmarks. One place, so a change of data is one edit here
// and in the tests' expectations. A player's own data (id1, the mission
// packs, the rerelease) is chosen with -pak, -game, ?base= or the Game data
// panel, as before, and nothing here changes how it loads.
//
// Icaro's own base is named here too (GD_BASE_PAK); nothing runs on it unless
// it asks.
//
// The data is LibreQuake (docs/wiki/games.md#librequake), the full release
// pinned in src/platform/librequake_release.ts: its id1 paks and loose
// maps, unpacked into <data>/librequake/id1/ by `deno task fetch-data`,
// where <data> is the game data folder outside the repository (data_dir.ts:
// $ICARO_DATA, else ~/.quake).
// Running anything here needs --allow-env=ICARO_DATA,HOME,USERPROFILE.

import { DataDir_Get } from "./data_dir.ts";

/** What the data is, for text that names it (the agent MCP server's). */
export const GD_TITLE = "LibreQuake";

/**
 * The game data folder (data_dir.ts), a file system path ending in a slash:
 * LibreQuake is <data>/librequake/, id's own data <data>/id1/, and so on.
 */
export const GD_DATA_DIR = DataDir_Get();

/** The id1 pak, a file system path (the servers' -pak). */
export const GD_PAK = GD_DATA_DIR + "librequake/id1/pak0.pak";

/**
 * True when pak1.pak, pak2.pak... beside GD_PAK belong to the data and are
 * mounted too (headless_init's pak_sequence). The servers always mount the
 * sequence.
 */
export const GD_PAK_SEQUENCE = true;

/**
 * The repository root, as a file system path ending in a slash. Not where
 * game data is: that is GD_DATA_DIR.
 */
export const GD_ROOT = decodeURIComponent(
  new URL("../../../", import.meta.url).pathname,
);

/** GD_PAK, under the name the tests and benchmarks use. */
export const GD_PAK_PATH = GD_PAK;

/** The directory holding GD_PAK (id1's), a file system path with a slash. */
export const GD_ID1_DIR = GD_PAK_PATH.slice(
  0,
  GD_PAK_PATH.lastIndexOf("/") + 1,
);

/**
 * The basedir holding the data (common.c's basedir, which id1/ is in), as a
 * file system path ending in a slash.
 */
export const GD_BASE_DIR = GD_DATA_DIR + "librequake/";

/**
 * Icaro's own base (docs/wiki/base-content.md), built from content/base/ by
 * `deno task base-build`: its basedir (not GD_BASE_DIR, which is LibreQuake's
 * basedir in common.c's sense). content/base/gen/build.js owns the layout
 * (BASE_PAK_PATH); it is not imported because nothing in src/ imports
 * content/base/; content/base/tests/wiring_test.js checks that the two agree.
 */
export const GD_ICARO_DIR = GD_DATA_DIR + "icaro/";

/**
 * The base's one pak, headless_init's and the servers' -pak. The base is a
 * game directory of its own, icaro/icaro/, with no id1 below it.
 */
export const GD_BASE_PAK = GD_ICARO_DIR + "icaro/pak0.pak";

/**
 * A basedir's own game directory, a file system path without a slash:
 * <basedir>/icaro for Icaro's base (GD_ICARO_DIR), else <basedir>/id1.
 */
export function GD_BaseGameDirectory(basedir: string): string {
  const dir = basedir.replace(/[\\/]$/, "");
  return dir + (dir + "/" === GD_ICARO_DIR ? "/icaro" : "/id1");
}

/**
 * The base's maps by role (see GD_MAPS): it has no level with monsters.
 * - hub: the start map, a course whose finish starts it again.
 * - next: a room for the tests, whose exit leads to hub.
 */
export const GD_BASE_MAPS = Object.freeze({ hub: "start", next: "next" });

/**
 * Maps by role, for code that needs a level of some kind rather than a
 * particular one:
 * - hub: the start map, where a new game begins (servers' default map).
 * - level: a single-player level with monsters, doors and an exit, the one
 *   tests and agent tools load by default.
 * - next: the level that level's exit leads to.
 */
export const GD_MAPS = Object.freeze({
  hub: "start",
  level: "lq_e1m1",
  next: "lq_e1m2",
});

/**
 * The benchmarks' default map lists (tools/bench/*.js, -maps overrides).
 * Their checksums are recorded per map, so a list changes only with the data.
 */
export const GD_BENCH_MAPS = Object.freeze({
  server: Object.freeze(["start", "lq_e1m1", "lq_e1m3", "lq_e0m1"]),
  build: Object.freeze(["start", "lq_e1m1", "lq_e1m3", "lq_e0m1", "lq_e2m3"]),
  world: Object.freeze(["start", "lq_e1m1", "lq_e1m3", "lq_e0m1", "lq_e2m3"]),
  net: Object.freeze(["lq_e1m3", "lq_e0m1", "lqdm1:dm", "lq_e1m2:coop"]),
});

/**
 * The directory holding path (a file), or "." when it has none. Either
 * separator is accepted, so a Windows-style path works too.
 */
export function GD_PakDirectory(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut) : ".";
}

/**
 * common.c's basedir for a -pak file: the directory holding it, or that
 * directory's parent when it is named id1 (as in C, and the rerelease's
 * rerelease/id1/pak0.pak; LibreQuake's <data>/librequake/id1/pak0.pak gives
 * <data>/librequake) or is Icaro's, icaro/ in an icaro/
 * (<data>/icaro/icaro/pak0.pak gives <data>/icaro; src/fs/virtual_fs.ts
 * baseGameDir). Game directories (rogue, -game ...) are found in it.
 * The dedicated server, the lobby's --allow-read list for a room and the
 * headless host all use this, so they agree on which directories exist.
 */
export function GD_GameBaseDirectory(pakPath: string): string {
  const dir = GD_PakDirectory(pakPath);
  const parent = GD_PakDirectory(dir);
  const name = gdName(dir);
  return name === "id1" || (name === "icaro" && gdName(parent) === "icaro") ?
    parent :
    dir;
}

// A path's last part in lower case, after either separator
function gdName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
    .toLowerCase();
}
