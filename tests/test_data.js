// The repository's game data (server/game_data.js), and Icaro's own base, for
// tests that set up the engine's modules themselves rather than through
// headless_init.

import { fileURLToPath } from "node:url";
import { GD_PAK_PATH, GD_PAK_SEQUENCE } from "../server/game_data.js";
import { Base_Build } from "../tools/base/build.js";
import { Base_ReadSources } from "../tools/base/sources.js";

/**
 * Builds Icaro's base pak from base/ in memory and mounts it, so it needs no
 * data folder and no task run first. The pak has no progs.dat (no compiler is
 * run), so it boots and draws but starts no map. Returns the mounted pack.
 */
export async function TD_MountBase() {
  const pak = await import("../src/core/pak.ts");
  const sources = Base_ReadSources(
    fileURLToPath(new URL("../base", import.meta.url)),
  );
  const pack = await pak.COM_OpenBlobPak(
    new Blob([Base_Build(sources)]),
    "pak0.pak",
  );
  if (pack === null) throw new Error("TD_MountBase: the base pak didn't open");
  pak.COM_AddPack(pack);
  return pack;
}

/**
 * Mounts GD_PAK, and the paks after it when GD_PAK_SEQUENCE is set, as
 * headless_init does by default. Without the sequence a local pak1.pak beside
 * the pak isn't mounted, so it can't change what a test sees. Returns the
 * number of paks mounted; throws when there is none.
 */
export async function TD_Mount() {
  const pak = await import("../src/core/pak.ts");
  if (GD_PAK_SEQUENCE === true) {
    const count = await pak.COM_AddPakSequence(GD_PAK_PATH);
    if (count === 0) {
      throw new Error(GD_PAK_PATH + " missing: run deno task fetch-data");
    }
    return count;
  }
  const name = GD_PAK_PATH.slice(GD_PAK_PATH.lastIndexOf("/") + 1);
  const pack = await pak.COM_FetchPak(GD_PAK_PATH, name);
  if (pack === null) {
    throw new Error(GD_PAK_PATH + " missing: run deno task fetch-data");
  }
  pak.COM_AddPack(pack);
  return 1;
}
