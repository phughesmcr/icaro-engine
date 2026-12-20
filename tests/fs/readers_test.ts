// Pak readers: which entries a lazy HTTP pak fetches up front.

import { assert, assertEquals } from "@std/assert";
import type { PakReader } from "../../src/fs/pak_format.ts";
import { openLazyPack } from "../../src/fs/readers.ts";

/** A pack of files, a map of name to bytes. */
function makePak(files: Record<string, Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const entries = Object.entries(files);
  const dirofs = entries.reduce((size, [, data]) => size + data.length, 12);
  const out = new Uint8Array(dirofs + entries.length * 64);
  const view = new DataView(out.buffer);
  out.set(enc.encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, entries.length * 64, true);
  let pos = 12;
  entries.forEach(([name, data], i) => {
    const entry = dirofs + i * 64;
    out.set(data, pos);
    out.set(enc.encode(name), entry);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.length, true);
    pos += data.length;
  });
  return out;
}

/** An async-only reader over `bytes`, as a pak fetched over HTTP has. */
function asyncReader(bytes: Uint8Array): PakReader {
  return {
    read: (pos, len) => Promise.resolve(bytes.slice(pos, pos + len)),
    readSync: null,
  };
}

Deno.test("deferSounds leaves every sound format and demos unfetched", async () => {
  const names = [
    "sound/a.wav",
    "sound/a.ogg",
    "sound/a.opus",
    "sound/a.mp3",
    "sound/a.flac",
    "demo1.dem",
  ];
  const files: Record<string, Uint8Array> = {
    "progs.dat": new Uint8Array(8).fill(1),
  };
  for (const name of names) files[name] = new Uint8Array(8).fill(2);
  const bytes = makePak(files);
  const pack = await openLazyPack(
    "https://pak.test/pak0.pak",
    "pak0.pak",
    asyncReader(bytes),
    bytes.subarray(0, 12),
    { deferSounds: true },
  );
  const byName = new Map(pack.files.map((f) => [f.name, f]));
  assert(byName.get("progs.dat")!.data !== null, "progs.dat fetched");
  for (const name of names) {
    assertEquals(byName.get(name)!.data, null, `${name} left unfetched`);
  }
});

Deno.test("without deferSounds an .opus sound is fetched with the rest", async () => {
  const bytes = makePak({ "sound/a.opus": new Uint8Array(8).fill(2) });
  const pack = await openLazyPack(
    "https://pak.test/pak0.pak",
    "pak0.pak",
    asyncReader(bytes),
    bytes.subarray(0, 12),
  );
  assertEquals(pack.files[0].data, new Uint8Array(8).fill(2));
});
