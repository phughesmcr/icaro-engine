// How the engine finds Icaro's own base (docs/wiki/base-content.md): the
// names src/platform/deno/game_data.ts, url_config.ts and the Vite dev server give it,
// TD_MountBase, headless_init's opts.base, and the dev server's in-memory pak.

import { assert } from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import {
  agent_mcp_headless_options,
  agent_mcp_parse_args,
} from "../../../apps/headless/mcp/content.ts";
import { DataDir_Candidates } from "../../../src/platform/deno/data_files.ts";
import {
  GD_BASE_MAPS,
  GD_BASE_PAK,
  GD_DATA_DIR,
  GD_ICARO_DIR,
} from "../../../src/platform/deno/game_data.ts";
import { headlessSearchPaths } from "../../../apps/headless/host.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { comCheckRegistered } from "../../../src/host/content_check.ts";
import { comSetContent } from "../../../src/console/args.ts";
import { quakeContent } from "../../../src/games/quake/content.ts";
import {
  comAddPack,
  comBaseIsOwnData,
  comFindFile,
  comLoadPackFile,
} from "../../../src/fs/game_files.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { BASE_PAK_PATH } from "../gen/build.ts";
import { Base_DevPak } from "../gen/dev_pak.ts";
import { Source_Get } from "../gen/lump.ts";
import { BASE_MAP_NAMES } from "../gen/map.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { serverGame } from "../../../src/games/server_games.ts";
import { TD_MountBase } from "../../../tests/support/test_data.ts";

comSetContent(quakeContent);

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

function same(actual: unknown, expected: unknown, what: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    what + ": " + JSON.stringify(actual),
  );
}

Deno.test("base wiring: the servers and the builder name one pak", () => {
  same(GD_BASE_PAK, GD_DATA_DIR + BASE_PAK_PATH, "GD_BASE_PAK");
  same(GD_ICARO_DIR + "icaro/pak0.pak", GD_BASE_PAK, "GD_ICARO_DIR");
  same(
    [GD_BASE_MAPS.hub, GD_BASE_MAPS.next].map((m) => "maps/" + m + ".bsp"),
    BASE_MAP_NAMES,
    "map roles",
  );
  same(
    DataDir_Candidates(BASE_PAK_PATH, "/data/"),
    ["/data/" + BASE_PAK_PATH],
    "the data folder's copy, with no id1 fallback",
  );
});

Deno.test("base wiring: headless_init's opts.base finds the base", async () => {
  const content = await agent_mcp_parse_args(["-base", "icaro"]);
  const paths = headlessSearchPaths(agent_mcp_headless_options(content));
  same(paths.pak, GD_BASE_PAK, "pak");
  same(paths.pakSequence, true, "sequence");
  same(paths.looseDirs[0], GD_ICARO_DIR + "icaro/", "loose files");
});

Deno.test("base wiring: TD_MountBase mounts the base, which names its module", async () => {
  const pack = await TD_MountBase();
  assert(pack.files.length > 0, "files");
  for (const map of BASE_MAP_NAMES) {
    assert(await comFindFile(map) !== null, map);
  }
  assert(await comFindFile("progs.dat") !== null, "the committed progs.dat");
  same(serverGame(null).manifest.name, "icaro", "the game");
  assert(comBaseIsOwnData(), "not id's data");
});

Deno.test("base wiring: a game's pak over the base passes the registered check", async () => {
  await TD_MountBase();
  const modified = comArgsState.comModified;
  try {
    const game = Pak_Write([
      { name: "maps/mine.bsp", data: new Uint8Array(4) },
    ]);
    comAddPack(comLoadPackFile("mygame/pak0.pak", game.slice().buffer));
    same(comArgsState.comModified, true, "the game's pak is modified");
    same(serverGame(null).manifest.name, "icaro", "the base's game");
    comCheckRegistered(); // a Sys_Error over id's shareware
    same(comArgsState.staticRegistered, 0, "still shareware");

    const quake = Pak_Write([{
      name: "icaro-module.txt",
      data: new TextEncoder().encode("quake\n"),
    }]);
    comAddPack(comLoadPackFile("other/pak0.pak", quake.slice().buffer));
    same(serverGame(null).manifest.name, "quake", "the game's own choice");
    comCheckRegistered();
  } finally {
    comArgsState.comModified = modified;
  }
});

Deno.test("base wiring: the dev server's pak is built once until base/ changes", async () => {
  const pak = Base_DevPak(BASE_DIR);
  const [a, b] = await Promise.all([pak.get(), pak.get()]);
  assert(a === b, "one build for both");
  const progs = Source_Get(Base_ReadSources(BASE_DIR), "qc/progs.dat");
  assert(
    comLoadPackFile("base.pak", a.buffer.slice(0)).files.some((f) =>
      f.name === "progs.dat" && f.filelen === progs.length
    ),
    "the committed progs.dat",
  );
  pak.invalidate();
  assert(await pak.get() !== a, "rebuilt");

  const broken = Base_DevPak(BASE_DIR + "/no-such-folder");
  const first = broken.get();
  let rejected = false;
  await first.catch(() => rejected = true);
  assert(rejected, "a build error reaches the caller");
  const second = broken.get();
  assert(second !== first, "the failed build wasn't kept");
  await second.catch(() => {});
});
