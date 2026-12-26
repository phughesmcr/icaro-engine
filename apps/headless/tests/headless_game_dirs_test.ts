// apps/headless/host.ts with game directories: opts.base, -game in
// opts.argv and opts.gameDirs mount before Host_Init, in common.c's order,
// over Icaro's base (docs/wiki/base-content.md). The fixture game directories are
// built in a temp directory at run time: no pak may be tracked.

import {
  assert,
  assertExists,
  assertThrows,
} from "../../../tests/support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessSearchPaths,
  headlessServerWorker,
} from "../host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import {
  comEnsureFile,
  comLoadFile,
  comLoadFileAsString,
} from "../../../src/fs/game_files.ts";
import "../../../src/host/startup.ts";
import { localServer } from "../../../src/host/local_server.ts";
import {
  GD_BASE_MAPS,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
  GD_PAK_SEQUENCE,
} from "../../../src/platform/deno/game_data.ts";
import { hostState } from "../../../src/host/host_state.ts";
import { crcInit, crcProcessByte, crcValue } from "../../../src/util/crc.ts";
import { TD_BasePakBytes } from "../../../tests/support/test_data.ts";

function same(actual: unknown, expected: unknown, what: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    what + ": " + JSON.stringify(actual),
  );
}

// the browser's static/ (id1's loose files) is the data folder's id1/
const STATIC = GD_DATA_DIR + "id1/";

Deno.test("headless search paths: the default is the repository's data", () => {
  const paths = headlessSearchPaths();
  same(paths.pak, GD_PAK_PATH, "pak");
  same(paths.pakSequence, GD_PAK_SEQUENCE, "pak_sequence");
  same(paths.argv, ["quake"], "argv");
  same(paths.gameDirs, [], "game_dirs");
  same(paths.looseDirs, [GD_ID1_DIR], "loose_dirs");
});

Deno.test("headless search paths: common.c's order, then game_dirs", () => {
  const paths = headlessSearchPaths({
    pak: "/q/id1/pak0.pak",
    argv: ["-game", "mod", "-hipnotic", "-rogue"],
    gameDirs: ["/x/a/", "/y/b"],
  });
  // id1's parent is the basedir, as in C
  same(
    paths.gameDirs,
    ["/q/rogue", "/q/hipnotic", "/q/mod", "/x/a", "/y/b"],
    "game_dirs",
  );
  same(
    paths.looseDirs,
    ["/y/b/", "/x/a/", "/q/mod/", "/q/hipnotic/", "/q/rogue/", "/q/id1/"],
    "loose_dirs",
  );
  same(paths.pakSequence, false, "pak_sequence");
  same(
    paths.argv,
    ["quake", "-game", "mod", "-hipnotic", "-rogue"],
    "argv",
  );
});

Deno.test("headless search paths: a pak outside id1 is its own basedir", () => {
  const paths = headlessSearchPaths({
    pak: "/q/pak0.pak",
    argv: ["-hipnotic"],
  });
  same(paths.gameDirs, ["/q/hipnotic"], "game_dirs");
  same(paths.looseDirs, ["/q/hipnotic/", "/q/"], "loose_dirs");
});

Deno.test("headless search paths: base sets the id1 pak sequence", () => {
  const paths = headlessSearchPaths({
    base: "/r/",
    argv: ["-game", "mg1"],
  });
  same(paths.pak, "/r/id1/pak0.pak", "pak");
  same(paths.pakSequence, true, "pak_sequence");
  same(paths.gameDirs, ["/r/mg1"], "game_dirs");
  same(paths.looseDirs, ["/r/mg1/", "/r/id1/", STATIC], "loose_dirs");
});

Deno.test("headless search paths: a -game name must be one component", () => {
  for (const argv of [["-game"], ["-game", "../x"], ["-game", "a/b"]]) {
    assertThrows(
      () => headlessSearchPaths({ argv }),
      /-game/,
      "accepted " + JSON.stringify(argv),
    );
  }
});

/** A pak holding files, a map of name to Uint8Array or string */
function makePak(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map((
    [name, data],
  ): [string, Uint8Array] => [
    name,
    typeof data === "string" ? enc.encode(data) : data,
  ]);
  let size = 12;
  for (const [, data] of entries) size += data.length;
  const dirofs = size;
  size += entries.length * 64;

  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(enc.encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, entries.length * 64, true);
  let pos = 12;
  entries.forEach(([name, data], i) => {
    out.set(data, pos);
    const entry = dirofs + i * 64;
    out.set(enc.encode(name), entry);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.length, true);
    pos += data.length;
  });

  return out;
}

// A colormap no Quake pak ships, so finding it in host_colormap shows the
// fixture's gfx/colormap.lmp was mounted when hostInit loaded it. (Not the
// palette: vidInit applies gamma to hostBasepal in place.)
const FIXTURE_COLORMAP = new Uint8Array(64 * 256 + 1);
for (let i = 0; i < FIXTURE_COLORMAP.length; i++) {
  FIXTURE_COLORMAP[i] = (i * 7 + 3) & 255;
}

// <tmp>/id1/pak0.pak is the base pak (opts.base), made a base of a game's own:
// only icaro-module.txt says that it and the game directories need no
// registered version (no pak here has gfx/pop.lmp).
// <tmp>/fixa is the -game
// directory, and <tmp>/elsewhere/fixb, outside the basedir, is in
// opts.gameDirs
const tmp = await Deno.makeTempDir({ prefix: "headless_game_dirs_" });
// removed when the file's tests end, whichever of them ran
globalThis.addEventListener(
  "unload",
  () => Deno.removeSync(tmp, { recursive: true }),
);
await Deno.mkdir(tmp + "/id1");
const basePak = TD_BasePakBytes();
await Deno.writeFile(tmp + "/id1/pak0.pak", basePak);
await Deno.mkdir(tmp + "/fixa/fixture", { recursive: true });
await Deno.writeFile(
  tmp + "/fixa/pak0.pak",
  makePak({
    "gfx/colormap.lmp": FIXTURE_COLORMAP,
    "fixture/a.txt": "fixa",
    "fixture/shared.txt": "fixa",
  }),
);
await Deno.writeTextFile(tmp + "/fixa/fixture/loose_a.txt", "fixa loose");
// A loose progs.dat, as Copper ships beside its pak: id1's, with bytes after
// it that change its CRC and nothing else
function pakEntry(pak: Uint8Array, wanted: string): Uint8Array {
  const view = new DataView(pak.buffer, pak.byteOffset);
  const dirofs = view.getInt32(4, true);
  for (let e = dirofs; e < dirofs + view.getInt32(8, true); e += 64) {
    const name = new TextDecoder().decode(pak.subarray(e, e + 56));
    if (name.replace(/\0.*$/, "") !== wanted) continue;
    const pos = view.getInt32(e + 56, true);
    return pak.slice(pos, pos + view.getInt32(e + 60, true));
  }
  throw new Error("the pak has no " + wanted);
}
const base_progs = pakEntry(basePak, "progs.dat");
const FIXTURE_PROGS = new Uint8Array(base_progs.length + 4);
FIXTURE_PROGS.set(base_progs);
FIXTURE_PROGS.set([1, 2, 3, 4], base_progs.length);
await Deno.writeFile(tmp + "/fixa/progs.dat", FIXTURE_PROGS);
await Deno.writeTextFile(tmp + "/fixa/fixture/loose.txt", "fixa loose");
await Deno.mkdir(tmp + "/elsewhere/fixb/fixture", { recursive: true });
await Deno.writeFile(
  tmp + "/elsewhere/fixb/pak0.pak",
  makePak({ "fixture/shared.txt": "fixb" }),
);
await Deno.writeTextFile(
  tmp + "/elsewhere/fixb/fixture/loose.txt",
  "fixb loose",
);

// hostInit runs once per process, so every test shares this host and they
// run in order
await headlessInit(contentGame, {
  base: tmp,
  argv: ["-game", "fixa"],
  gameDirs: [tmp + "/elsewhere/fixb/"],
  serverWorker: true,
  serverWorkerEntry: new URL(
    "../agent/server_worker_entry.ts",
    import.meta.url,
  ),
  menuPorts: null,
});
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());

Deno.test("headless game dirs: mounted before Host_Init", () => {
  const colormap = hostState.hostColormap;
  assertExists(colormap, "no colormap loaded");
  assert(
    colormap.length === FIXTURE_COLORMAP.length &&
      colormap.every((v, i) => v === FIXTURE_COLORMAP[i]),
    "Host_Init loaded id1's colormap, not the -game directory's",
  );
});

Deno.test("headless game dirs: files found in search-path order", () => {
  assert(
    comLoadFileAsString("fixture/a.txt") === "fixa",
    "fixture-only file not found",
  );
  assert(
    comLoadFileAsString("fixture/shared.txt") === "fixb",
    "a later game_dirs entry does not override the -game directory",
  );
  const quakerc = comLoadFileAsString("quake.rc");
  assert(
    quakerc !== null && quakerc.includes("exec default.cfg"),
    "id1's quake.rc not found under the game directories",
  );
});

Deno.test("headless game dirs: loose files, last game directory first", async () => {
  assert(
    await comEnsureFile("fixture/loose.txt") === true &&
      comLoadFileAsString("fixture/loose.txt") === "fixb loose",
    "loose file not taken from the last game directory",
  );
  assert(
    await comEnsureFile("fixture/loose_a.txt") === true &&
      comLoadFileAsString("fixture/loose_a.txt") === "fixa loose",
    "loose file in the -game directory not found",
  );
  assert(
    await comEnsureFile("fixture/missing.txt") === false,
    "a missing loose file was found",
  );
});

Deno.test("headless game dirs: an id1 map still loads", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const server = localServer();
  assert(
    server.active === true && server.name === GD_BASE_MAPS.hub,
    "server map " + server.name,
  );
});

Deno.test("headless game dirs: the server ran the -game directory's loose progs.dat", async () => {
  assert(
    comLoadFile("progs.dat")?.byteLength === FIXTURE_PROGS.length,
    "id1's pak copy won over the loose progs.dat",
  );
  assert(
    (await serverWorker.probe("serverInfo") as { progsCrc: number })
      .progsCrc ===
      crcValue(FIXTURE_PROGS.reduce(crcProcessByte, crcInit())),
    "the server loaded another progs.dat",
  );
});
