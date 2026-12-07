// How the engine finds Icaro's own base (docs/base-content.md, step 7): the
// names gamedata/game_data.ts, url_config.ts and the Vite dev server give it,
// TD_MountBase, headless_init's opts.base, and the dev server's in-memory pak.

import { assert } from "../../tests/support/assert.js";
import { fileURLToPath } from "node:url";
import {
  agent_mcp_headless_options,
  agent_mcp_parse_args,
} from "../../server/agent_mcp.ts";
import { DataDir_Candidates } from "../../gamedata/data_files.ts";
import {
  GD_BASE_MAPS,
  GD_BASE_PAK,
  GD_DATA_DIR,
  GD_ICARO_DIR,
} from "../../gamedata/game_data.ts";
import { headless_search_paths } from "../../src/app/headless_host.ts";
import { com_args_state } from "../../src/core/common/com_args_state.ts";
import {
  COM_CheckRegistered,
  COM_SetContent,
} from "../../src/core/common/common.ts";
import { quakeContent } from "../../src/games/quake/content.ts";
import {
  COM_AddPack,
  COM_BaseIsOwnData,
  COM_FindFile,
  COM_LoadPackFile,
} from "../../src/core/pak/pak.ts";
import { Pak_Write } from "../../tools/formats/pak.js";
import { BASE_PAK_PATH } from "../gen/build.js";
import { Base_DevPak } from "../gen/dev_pak.js";
import { BASE_MAP_NAMES } from "../gen/map.js";
import { Base_ReadSources } from "../gen/sources.js";
import { chooseGame } from "../../src/app/games.ts";
import { TD_MountBase } from "../../tests/support/test_data.js";

COM_SetContent(quakeContent);

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

function same(actual, expected, what) {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    what + ": " + JSON.stringify(actual),
  );
}

Deno.test("base wiring: the servers and the builder name one pak", () => {
  same(GD_BASE_PAK, GD_DATA_DIR + BASE_PAK_PATH, "GD_BASE_PAK");
  same(GD_ICARO_DIR + "id1/pak0.pak", GD_BASE_PAK, "GD_ICARO_DIR");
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
  const paths = headless_search_paths(agent_mcp_headless_options(content));
  same(paths.pak, GD_BASE_PAK, "pak");
  same(paths.pak_sequence, true, "sequence");
  same(paths.loose_dirs[0], GD_ICARO_DIR + "id1/", "loose files");
});

Deno.test("base wiring: TD_MountBase mounts the base, which names its module", async () => {
  const pack = await TD_MountBase();
  assert(pack.files.length > 0, "files");
  for (const map of BASE_MAP_NAMES) {
    assert(await COM_FindFile(map) !== null, map);
  }
  assert(await COM_FindFile("progs.dat") !== null, "the committed progs.dat");
  same(chooseGame(), "icaro", "the game");
  assert(COM_BaseIsOwnData(), "not id's data");
});

Deno.test("base wiring: a game's pak over the base passes the registered check", async () => {
  await TD_MountBase();
  const modified = com_args_state.com_modified;
  try {
    const game = Pak_Write([
      { name: "maps/mine.bsp", data: new Uint8Array(4) },
    ]);
    COM_AddPack(COM_LoadPackFile("mygame/pak0.pak", game.slice().buffer));
    same(com_args_state.com_modified, true, "the game's pak is modified");
    same(chooseGame(), "icaro", "the base's game");
    COM_CheckRegistered(); // a Sys_Error over id's shareware
    same(com_args_state.static_registered, 0, "still shareware");

    const quake = Pak_Write([{
      name: "icaro-module.txt",
      data: new TextEncoder().encode("quake\n"),
    }]);
    COM_AddPack(COM_LoadPackFile("other/pak0.pak", quake.slice().buffer));
    same(chooseGame(), "quake", "the game's own choice");
    COM_CheckRegistered();
  } finally {
    com_args_state.com_modified = modified;
  }
});

Deno.test("base wiring: the dev server's pak is built once until base/ changes", async () => {
  const pak = Base_DevPak(BASE_DIR);
  const [a, b] = await Promise.all([pak.get(), pak.get()]);
  assert(a === b, "one build for both");
  const progs = Base_ReadSources(BASE_DIR).get("qc/progs.dat");
  assert(
    COM_LoadPackFile("base.pak", a.buffer.slice(0)).files.some((f) =>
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
