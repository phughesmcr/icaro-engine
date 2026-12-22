// sim/limits.ts: the entity tint's encoding (colormodEncode, colormodChannel)

import { assertEquals } from "@std/assert";
import {
  colormodChannel,
  colormodEncode,
  colormodFromBytes,
} from "../../src/sim/limits.ts";

Deno.test("colormodEncode packs value * 32 in a byte each, and 0 is no tint", () => {
  assertEquals(colormodEncode(0, 0, 0), 0, "a zero vector is untinted");
  assertEquals(colormodEncode(1, 1, 1), 0, "1 1 1 is untinted");
  assertEquals(
    colormodEncode(0.001, 0.001, 0.001),
    1,
    "near black is not untinted",
  );
  assertEquals(colormodEncode(0.02, 0.02, 0.02), 1);
  assertEquals(colormodEncode(1, 0.5, 0), 32 | (16 << 8));
  assertEquals(colormodEncode(0, 0, 2), 64 << 16);
  assertEquals(
    colormodEncode(100, -4, NaN),
    255,
    "clamped; negatives and NaN are 0",
  );
});

Deno.test("colormodChannel is the multiplier of a packed tint, 1 for none", () => {
  assertEquals(colormodChannel(0, 1), 1);
  const tint = colormodEncode(0.5, 2, 1.5);
  assertEquals(
    [0, 1, 2].map((k) => colormodChannel(tint, k)),
    [0.5, 2, 1.5],
  );
});

Deno.test("colormodFromBytes drops the neutral 32 32 32 of Quakespasm-Spiked", () => {
  assertEquals(colormodFromBytes(32, 32, 32), 0);
  assertEquals(colormodFromBytes(0, 0, 0), 1, "black stays tinted");
  assertEquals(colormodFromBytes(32, 16, 0), colormodEncode(1, 0.5, 0));
});
