// Origin: Icaro
import { assertEquals } from "@std/assert";
import {
  textureAnimation,
  textureAnimationTenths,
} from "../../../src/render/frontend/texture_anim.ts";
import type { Texture } from "../../../src/sim/model/types_brush.ts";

/** A `+` cycle of `n` frames, handles from `first` on; [frames]. */
function cycle(name: string, n: number, first: number): Texture[] {
  const frames = Array.from({ length: n }, (_, i) => ({
    name: "+" + i + name,
    glTexture: first + i,
    animTotal: n,
    animMin: i,
    animMax: i + 1,
    animNext: null as unknown,
    alternateAnims: null as unknown,
  }));
  for (let i = 0; i < n; i++) frames[i].animNext = frames[(i + 1) % n];
  return frames as unknown as Texture[];
}

function still(name: string, handle: number): Texture {
  return {
    name,
    glTexture: handle,
    animTotal: 0,
    animMin: 0,
    animMax: 0,
    animNext: null,
    alternateAnims: null,
  } as unknown as Texture;
}

Deno.test("textureAnimation picks the frame for the time and the alternate for a nonzero frame", () => {
  const frames = cycle("slip", 3, 10);
  const alt = cycle("slip_a", 2, 20);
  (frames[0] as { alternateAnims: Texture | null }).alternateAnims = alt[0];
  assertEquals(textureAnimation(frames[0], 0, 0), frames[0]);
  assertEquals(textureAnimation(frames[0], 0, 4), frames[1], "4 % 3");
  assertEquals(textureAnimation(frames[0], 0, 5), frames[2]);
  assertEquals(textureAnimation(frames[0], 1, 0), alt[0], "the alternate");
  assertEquals(textureAnimation(frames[0], 2, 3), alt[1], "3 % 2");
  const plain = still("wall", 5);
  assertEquals(textureAnimation(plain, 1, 7), plain, "no alternate, no cycle");
  assertEquals(textureAnimationTenths(1.29), 12);
});

Deno.test("textureAnimation shows the base texture of a broken or endless cycle", () => {
  const frames = cycle("gap", 2, 1);
  (frames[0] as { animNext: Texture | null }).animNext = null;
  assertEquals(textureAnimation(frames[0], 0, 1), frames[0], "broken");
  const loop = cycle("loop", 2, 1);
  (loop[0] as { animNext: Texture | null }).animNext = loop[0];
  assertEquals(textureAnimation(loop[0], 0, 1), loop[0], "endless");
});
