/** The engine boot and game data mount shared by the benchmarks. */

import {
  comAddGameDirectory,
  comAddPakSequence,
  comGameDirPathExists,
  comSetLooseFileBasePaths,
} from "../../src/fs/game_files.ts";
import { comInitArgv, comSetContent } from "../../src/console/args.ts";
import { locInit } from "../../src/console/loc.ts";
import { gameContent } from "../../src/games/registry.ts";
import { cbufInit } from "../../src/console/cmd.ts";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import { memoryInit } from "../../src/console/flush_command.ts";
import {
  GD_BASE_DIR,
  GD_BaseGameDirectory,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
} from "../../src/platform/deno/game_data.ts";

/**
 * Starts the engine and mounts the content args ask for. -base names a folder
 * of the data folder (src/platform/deno/data_dir.ts), else the repository's data is used;
 * -rogue, -hipnotic and -game <dir> mount game directories on top. setup runs
 * after cbufInit, before any pak is added: cmdInit, modInit and whatever
 * else the benchmark needs. Returns the base's own pak0.pak (id1's, or icaro's).
 */
export async function bench_mount(
  args: readonly string[],
  setup: () => void,
): Promise<string> {
  const value = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  };
  const base = value("-base");
  const game = value("-game");
  const basedir = base !== null ? GD_DATA_DIR + base + "/" : GD_BASE_DIR;
  const id1dir = base !== null ?
    GD_BaseGameDirectory(basedir) + "/" :
    GD_ID1_DIR;
  const pak0 = base !== null ? id1dir + "pak0.pak" : GD_PAK_PATH;
  // id1's loose files, which static/ itself was in the browser's layout
  const looseRoot = GD_DATA_DIR + "id1/";
  const flags: string[] = [];
  const dirs: string[] = [];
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

  comSetContent(gameContent);
  comInitArgv(["bench", ...flags]);
  wireServerPorts(noClientPorts);
  memoryInit();
  cbufInit();
  setup();
  if (await comAddPakSequence(pak0) === 0) {
    throw new Error(pak0 + " missing");
  }
  for (const dir of dirs) {
    if (
      await comAddGameDirectory(dir) === 0 &&
      await comGameDirPathExists(dir) === false
    ) {
      throw new Error(dir + " missing");
    }
  }
  locInit();
  comSetLooseFileBasePaths([
    ...dirs.toReversed().map((d) => d + "/"),
    ...(id1dir !== looseRoot ? [id1dir] : []),
    looseRoot,
  ]);
  return pak0;
}
