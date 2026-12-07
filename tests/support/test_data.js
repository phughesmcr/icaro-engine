// The repository's game data (gamedata/game_data.ts), and Icaro's own base, for
// tests that set up the engine's modules themselves rather than through
// headless_init.

import { fileURLToPath } from "node:url";
import { GD_PAK_PATH, GD_PAK_SEQUENCE } from "../../gamedata/game_data.ts";
import { Base_Build, Base_Progs } from "../../base/gen/build.js";
import { Base_ReadSources } from "../../base/gen/sources.js";

/**
 * Icaro's base pak, built from base/ in memory, so it needs no data folder and
 * no task run first. It holds the committed progs.dat.
 */
export function TD_BasePakBytes() {
  const sources = Base_ReadSources(
    fileURLToPath(new URL("../../base", import.meta.url)),
  );
  return Base_Build(sources, Base_Progs(sources));
}

/** The base pak with its file `name` under another name, so without it. */
export function TD_BasePakWithout(name) {
  const pak = TD_BasePakBytes().slice();
  const dir = new DataView(pak.buffer).getInt32(4, true);
  for (let entry = dir; entry < pak.length; entry += 64) {
    const end = pak.indexOf(0, entry);
    if (new TextDecoder().decode(pak.subarray(entry, end)) !== name) continue;
    pak[entry] = 95; // '_'
    return pak;
  }
  throw new Error("TD_BasePakWithout: no " + name);
}

/**
 * Calls fn with the path of the base pak written to a temporary folder, which
 * is removed afterwards: headless_init mounts a file
 * (`TD_WithBasePak((pak) => headless_init(contentGame, { pak }))`) and reads one this small
 * whole.
 */
export async function TD_WithBasePak(fn) {
  const dir = await Deno.makeTempDir({ prefix: "icaro-base-test-" });
  try {
    await Deno.writeFile(dir + "/pak0.pak", TD_BasePakBytes());
    return await fn(dir + "/pak0.pak");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** Mounts the base pak (TD_BasePakBytes) and returns the mounted pack. */
export async function TD_MountBase() {
  const pak = await import("../../src/core/pak.ts");
  const pack = await pak.COM_OpenBlobPak(
    new Blob([TD_BasePakBytes()]),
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
  const pak = await import("../../src/core/pak.ts");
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
