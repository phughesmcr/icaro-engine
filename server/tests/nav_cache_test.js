// server/nav_cache.ts: graphs kept as files, and a folder that can't be
// written is a cache that never hits.

import { assert, assertEqual } from "../../tests/support/assert.js";
import { fileNavCache } from "../nav_cache.ts";

Deno.test("a saved graph is read back by key, a missing one is null", () => {
  const dir = Deno.makeTempDirSync({ prefix: "icaro_navcache_" });
  try {
    const cache = fileNavCache(dir + "/sub");
    assertEqual(cache.load("a"), null, "nothing yet");
    cache.save("a", new Uint8Array([1, 2, 3]));
    assertEqual(cache.load("a").join(","), "1,2,3", "read back");
    assertEqual(cache.load("b"), null, "another key");
    assert(
      ![...Deno.readDirSync(dir + "/sub")].some((e) => e.name.endsWith(".tmp")),
      "no temporary file left",
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("saving into a folder that cannot be made does not throw", () => {
  const dir = Deno.makeTempDirSync({ prefix: "icaro_navcache_" });
  try {
    Deno.writeTextFileSync(dir + "/file", "x");
    const cache = fileNavCache(dir + "/file/inside");
    cache.save("a", new Uint8Array([1]));
    assertEqual(cache.load("a"), null);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
