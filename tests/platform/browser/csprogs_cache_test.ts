// csprogs_cache.ts: the IndexedDB cache of downloaded programs. Deno has no
// IndexedDB, so this covers the key and that a missing database is only a miss;
// the real database is checked in a browser (icaro-browser-check).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";

const { csprogsCacheKey } = await import(
  "../../../src/platform/browser/csprogs_cache.ts"
);
const { csprogsCachePort, CSPROGS_CACHE_KEEP } = await import(
  "../../../src/platform/ports/csprogs_cache_port.ts"
);
// The drivers this file loads, as a root's compose installs them
const { csprogsCacheInstall } = await import(
  "../../../src/platform/ports/csprogs_cache_port.ts"
);
const { csprogsCacheDriver } = await import(
  "../../../src/platform/browser/csprogs_cache.ts"
);
csprogsCacheInstall(csprogsCacheDriver);

Deno.test("csprogs cache: a program is keyed by its hash and size", () => {
  assertEqual(csprogsCacheKey(0xdeadbeef, 1234), "deadbeef-1234", "unsigned");
  assertEqual(csprogsCacheKey(0xdeadbeef | 0, 1234), "deadbeef-1234", "signed");
  assertEqual(csprogsCacheKey(0x1f, 7), "0000001f-7", "padded");
  assertEqual(CSPROGS_CACHE_KEEP, 8, "the design's eight");
});

Deno.test("csprogs cache: with no IndexedDB a read misses and a write is dropped", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  try {
    Object.defineProperty(globalThis, "indexedDB", {
      value: undefined,
      configurable: true,
    });
    assertEqual(await csprogsCachePort.get(1, 2), null, "a miss");
    await csprogsCachePort.put(1, 2, new Uint8Array(2));
  } finally {
    if (had !== undefined) Object.defineProperty(globalThis, "indexedDB", had);
    else delete globalThis.indexedDB;
  }
});
