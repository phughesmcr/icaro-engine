// The textures of the poses a program built (render/skeleton_draw.ts).

import { assertEquals } from "@std/assert";
import { rState } from "../../src/render/render_state.ts";
import { glSkelDynamicTexture } from "../../src/render/skeleton_draw.ts";

Deno.test("each pose of a pass has its own texture, and the next pass reuses them", () => {
  const pose = (x: number) => new Float32Array(12).fill(x);
  const passes = rState.viewPasses;
  try {
    rState.viewPasses++;
    const first = glSkelDynamicTexture(pose(1));
    const second = glSkelDynamicTexture(pose(2));
    assertEquals(first === second, false);
    assertEquals([first.image.data![0], second.image.data![0]], [1, 2]);
    rState.viewPasses++;
    assertEquals(glSkelDynamicTexture(pose(3)) === first, true);
    assertEquals(glSkelDynamicTexture(pose(4)) === second, true);
    assertEquals(first.image.data![0], 3);
  } finally {
    rState.viewPasses = passes;
  }
});
