// render/debug_view.ts: the debug lines' buffers, against a renderer that only
// records the draw.

import { assertAlmostEquals, assertEquals } from "@std/assert";
import type * as THREE from "three";
import { vidState } from "../../src/platform/vid_state.ts";

await import("../../src/render/world_surfaces.ts");
const { rDrawDebugLines } = await import("../../src/render/debug_view.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");

Deno.test("debug lines: the draw follows the table, also once it has grown", () => {
  const { lines } = threeTables;
  const draws: number[] = [];
  let mesh: THREE.LineSegments | null = null;
  const oldRenderer = vidState.renderer;
  const oldCount = lines.count;
  vidState.renderer = {
    render: (scene: THREE.Scene) => {
      mesh = scene.children[0] as THREE.LineSegments;
      draws.push(mesh.geometry.drawRange.count);
    },
  } as unknown as typeof vidState.renderer;
  const camera = {} as THREE.Camera;
  const color = () => mesh!.geometry.attributes.color.array;
  try {
    lines.count = 0;
    rDrawDebugLines(lines, camera);
    assertEquals(draws, [], "nothing to draw");

    lines.reserve(2);
    const small = lines.position;
    lines.position.set([1, 2, 3, 4, 5, 6]);
    lines.color[0] = 0x80ff00ff; // alpha, blue, green, red
    lines.count = 1;
    rDrawDebugLines(lines, camera);
    assertEquals(draws, [2]);
    assertEquals(mesh!.geometry.attributes.position.array, small);
    assertEquals([...color().slice(4, 7)], [1, 0, 1], "the segment's end too");
    assertAlmostEquals(color()[3], 0x80 / 255, 1e-6);

    lines.reserve(1);
    assertEquals(lines.position === small, true, "still large enough");
    lines.reserve(lines.color.length + 1);
    assertEquals(lines.position === small, false, "grown");
    assertEquals([...lines.position.subarray(0, 6)], [1, 2, 3, 4, 5, 6]);
    assertEquals(lines.color[0], 0x80ff00ff);
    rDrawDebugLines(lines, camera);
    assertEquals(draws, [2, 2]);
    assertEquals(
      mesh!.geometry.attributes.position.array === lines.position,
      true,
      "the grown table is drawn",
    );
  } finally {
    vidState.renderer = oldRenderer;
    lines.count = oldCount;
  }
});
