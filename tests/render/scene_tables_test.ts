// Origin: Icaro
// The storage of the scene's tables (src/render/scene_tables.ts).

import { assertEquals } from "@std/assert";
import type { MaterialFrames } from "../../src/platform/ports/scene_port.ts";
import {
  rSceneAddMaterials,
  threeTables,
} from "../../src/render/scene_tables.ts";

const frames = (...handles: number[]): MaterialFrames => ({
  texture: new Int32Array(handles),
  alternate: new Int32Array(handles.map((h) => h + 100)),
  alpha: new Float64Array(handles.map((h) => h / 100)),
  refracts: new Uint8Array(handles.length),
});

Deno.test("a later model's materials follow the map's, whose rows stay as the table grows", () => {
  const old = threeTables.materials;
  threeTables.materials = frames();
  try {
    const rows = () => {
      const { texture, alternate, alpha } = threeTables.materials;
      return [Array.from(texture), Array.from(alternate), Array.from(alpha)];
    };
    rSceneAddMaterials(0, frames(1, 2));
    rSceneAddMaterials(2, frames(3));
    const three = [[1, 2, 3], [101, 102, 103], [0.01, 0.02, 0.03]];
    assertEquals(rows(), three);

    // a smaller map keeps the storage, and its next model goes after its own
    const { texture } = threeTables.materials;
    rSceneAddMaterials(0, frames(7));
    rSceneAddMaterials(1, frames(8));
    assertEquals(Array.from(texture.slice(0, 2)), [7, 8]);
    assertEquals(threeTables.materials.texture === texture, true);
  } finally {
    threeTables.materials = old;
  }
});
