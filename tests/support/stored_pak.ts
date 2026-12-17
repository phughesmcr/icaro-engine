// A pak the player's browser has stored, opened as the page opens one: it
// holds no sound, model or map until something asks for it.

import {
  comAddPack,
  comOpenBlobPak,
  comSetOnDemandBlobs,
} from "../../src/fs/game_files.ts";

/** Mounts a stored pak of `entries`, each [name, bytes] */
export async function addStoredPak(
  entries: [string, Uint8Array][],
): Promise<void> {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B]); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], n) => {
    const entry = dirofs + n * 64;
    bytes.set(body, pos);
    bytes.set(new TextEncoder().encode(name), entry);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, body.length, true);
    pos += body.length;
  });
  comSetOnDemandBlobs(true);
  try {
    const pack = await comOpenBlobPak(new Blob([bytes]), "stored.pak");
    if (pack === null) throw new Error("stored.pak didn't open");
    // path id 0: a fresh search path would make this the base, for later tests
    comAddPack(pack, 0);
  } finally {
    comSetOnDemandBlobs(false);
  }
}
