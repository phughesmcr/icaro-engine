// The backend's draw caches by render key (src/render/draw_cache.ts)

import { assertEquals, assertThrows } from "@std/assert";
import {
  DrawCache,
  drawCache,
  drawCachePeek,
  drawCaches,
  drawCachesClear,
} from "../../src/render/draw_cache.ts";

Deno.test("drawCache makes one record per key, from key 1", () => {
  drawCachesClear();
  try {
    assertEquals(drawCachePeek(3), null, "not drawn yet");
    const c3 = drawCache(3);
    assertEquals(drawCache(3), c3, "the same record");
    assertEquals(drawCachePeek(3), c3, "peeked");
    assertEquals(drawCachePeek(2), null, "a key between has none");
    assertEquals(drawCache(1) !== c3, true, "another key, another record");
    assertEquals(drawCaches().length, 4, "indexed by key");
    assertEquals(drawCaches()[0], null, "key 0 has none");
    assertEquals(c3.aliasPosenum, -1, "no pose before the first draw");
    assertEquals(c3.aliasShadowVertCount, -1, "no shadow either");
    assertThrows(() => drawCache(0), RangeError, "no render key");
    assertThrows(() => drawCache(-1), RangeError);
    assertEquals(drawCachePeek(0), null, "no key peeks null");
    assertEquals(drawCachePeek(-1), null, "nor a negative one");
    assertEquals(drawCachePeek(99), null, "past the end");

    drawCachesClear();
    assertEquals(drawCachePeek(3), null, "a new map clears them");
    assertEquals(drawCaches().length, 1, "back to key 0's slot");
    assertEquals(drawCache(3) !== c3, true, "a fresh record");
  } finally {
    drawCachesClear();
  }
});

Deno.test("a DrawCache starts empty", () => {
  const c = new DrawCache();
  assertEquals(
    [c.aliasMesh, c.aliasGeo, c.aliasPaliashdr, c.aliasLerpMaterial],
    [null, null, null, null],
  );
  assertEquals(
    [c.playerMaterial, c.playerSkinTexture, c.viewmodelMaterials, c.spriteMesh],
    [null, null, null, null],
  );
  assertEquals(
    [c.aliasShadowMesh, c.aliasShadowGeo, c.aliasShadowPosArray],
    [null, null, null],
  );
});
