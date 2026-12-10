/** The engine boot and game data mount shared by the benchmarks. */

import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_GameDirPathExists,
  COM_SetLooseFileBasePaths,
} from "../../src/core/pak/pak.ts";
import { COM_InitArgv, COM_SetContent } from "../../src/core/common/common.ts";
import { LOC_Init } from "../../src/core/common/loc.ts";
import { gameContent } from "../../src/app/games.ts";
import { Cbuf_Init } from "../../src/core/console/cmd.ts";
import { Memory_Init } from "../../src/core/common/zone.ts";
import {
  GD_BASE_DIR,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
} from "../../gamedata/game_data.ts";

/**
 * Starts the engine and mounts the content args ask for. -base names a folder
 * of the data folder (gamedata/data_dir.ts), else the repository's data is used;
 * -rogue, -hipnotic and -game <dir> mount game directories on top. setup runs
 * after Cbuf_Init, before any pak is added: Cmd_Init, Mod_Init and whatever
 * else the benchmark needs. Returns id1's pak0.pak.
 */
export async function bench_mount(args, setup) {
  const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  };
  const base = value("-base");
  const game = value("-game");
  const basedir = base !== null ? GD_DATA_DIR + base + "/" : GD_BASE_DIR;
  const pak0 = base !== null ? basedir + "id1/pak0.pak" : GD_PAK_PATH;
  const id1dir = base !== null ? basedir + "id1/" : GD_ID1_DIR;
  // id1's loose files, which static/ itself was in the browser's layout
  const looseRoot = GD_DATA_DIR + "id1/";
  const flags = [];
  const dirs = [];
  for (const flag of ["-rogue", "-hipnotic"]) {
    if (args.includes(flag)) {
      flags.push(flag);
      dirs.push(basedir + flag.slice(1));
    }
  }
  if (game !== null) {
    flags.push("-game", game);
    dirs.push(basedir + game);
  }

  COM_SetContent(gameContent);
  COM_InitArgv(["bench", ...flags]);
  Memory_Init();
  Cbuf_Init();
  setup();
  if (await COM_AddPakSequence(pak0) === 0) {
    throw new Error(pak0 + " missing");
  }
  for (const dir of dirs) {
    if (
      await COM_AddGameDirectory(dir) === 0 &&
      await COM_GameDirPathExists(dir) === false
    ) {
      throw new Error(dir + " missing");
    }
  }
  LOC_Init();
  COM_SetLooseFileBasePaths([
    ...dirs.toReversed().map((d) => d + "/"),
    ...(id1dir !== looseRoot ? [id1dir] : []),
    looseRoot,
  ]);
  return pak0;
}
