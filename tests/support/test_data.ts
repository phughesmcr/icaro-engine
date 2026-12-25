// The repository's game data (src/platform/deno/game_data.ts), and Icaro's own base, for
// tests that set up the engine's modules themselves rather than through
// headlessInit.

import { fileURLToPath } from "node:url";
import {
  GD_PAK_PATH,
  GD_PAK_SEQUENCE,
} from "../../src/platform/deno/game_data.ts";
import { Base_Build, Base_Progs } from "../../content/base/gen/build.js";
import { Base_ReadSources } from "../../content/base/gen/sources.js";

/**
 * Icaro's base pak, built from content/base/ in memory, so it needs no data folder and
 * no task run first. It holds the committed progs.dat.
 */
export function TD_BasePakBytes(): Uint8Array<ArrayBuffer> {
  const sources = Base_ReadSources(
    fileURLToPath(new URL("../../content/base", import.meta.url)),
  );
  return Base_Build(sources, Base_Progs(sources));
}

/**
 * Calls fn with the path of the base pak written to a temporary folder, which
 * is removed afterwards: headlessInit mounts a file
 * (`TD_WithBasePak((pak) => headlessInit(contentGame, { pak, menuPorts: null }))`)
 * and reads one this small whole.
 */
export async function TD_WithBasePak<T>(
  fn: (pak: string) => T | Promise<T>,
): Promise<T> {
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
  const pak = await import("../../src/fs/game_files.ts");
  const pack = await pak.comOpenBlobPak(
    new Blob([TD_BasePakBytes()]),
    "pak0.pak",
  );
  if (pack === null) throw new Error("TD_MountBase: the base pak didn't open");
  pak.comAddPack(pack);
  return pack;
}

/**
 * Mounts GD_PAK, and the paks after it when GD_PAK_SEQUENCE is set, as
 * headlessInit does by default. Without the sequence a local pak1.pak beside
 * the pak isn't mounted, so it can't change what a test sees. Returns the
 * number of paks mounted; throws when there is none.
 */
export async function TD_Mount(): Promise<number> {
  const pak = await import("../../src/fs/game_files.ts");
  if (GD_PAK_SEQUENCE === true) {
    const count = await pak.comAddPakSequence(GD_PAK_PATH);
    if (count === 0) {
      throw new Error(GD_PAK_PATH + " missing: run deno task fetch-data");
    }
    return count;
  }
  const name = GD_PAK_PATH.slice(GD_PAK_PATH.lastIndexOf("/") + 1);
  const pack = await pak.comFetchPak(GD_PAK_PATH, name);
  if (pack === null) {
    throw new Error(GD_PAK_PATH + " missing: run deno task fetch-data");
  }
  pak.comAddPack(pack);
  return 1;
}
