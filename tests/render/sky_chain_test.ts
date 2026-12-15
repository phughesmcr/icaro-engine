// The sky pass's geometry (src/render/sky_chain.ts): what rBuildWorldSky
// builds at load from the world descriptor is EmitSkyPolys's
// triangles of the polygons.

import { assertEquals } from "@std/assert";
import { VERTEXSIZE } from "../../src/sim/model/types.ts";
import type { Model } from "../../src/sim/model/types.ts";
import { SURF_DRAWSKY } from "../../src/sim/model/types.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
import { skyPolyTriangles } from "../support/gl_polys.ts";

await import("../../src/render/world_surfaces.ts");
const sky = await import("../../src/render/sky_chain.ts");

function poly(n: number, base: number) {
  const verts = new Float32Array(n * VERTEXSIZE);
  for (let i = 0; i < verts.length; i++) verts[i] = base + i * 0.25;
  return { numverts: n, verts, next: null, flags: 0, chain: null };
}

// deno-lint-ignore no-explicit-any
function skySurface(polys: any) {
  return {
    flags: SURF_DRAWSKY,
    polys,
    texinfo: { texture: { name: "sky1" } },
    lightmaptexturenum: -1,
    styles: new Uint8Array([0, 255, 255, 255]),
  };
}

Deno.test("a world sky's geometry from the WorldDesc has its polygons' triangles", () => {
  const made = () => [
    skySurface({ ...poly(5, 0), next: poly(3, 40) }),
    skySurface(poly(4, 90)),
    skySurface(poly(4, 120)), // in no leaf: a brush model's, its entities' to draw
    { ...skySurface(poly(4, 150)), flags: 0 }, // a wall, in the world batches
  ];
  const surfaces = made();
  const leaf = {
    contents: -1,
    firstmarksurface: [surfaces[0], surfaces[1], surfaces[3]],
    nummarksurfaces: 3,
  };
  const worldmodel = {
    numsurfaces: 4,
    surfaces,
    numleafs: 1,
    leafs: [null, leaf],
  } as unknown as Model;
  sky.rBuildWorldSky(worldDescBuild(worldmodel));

  const fresh = made();
  for (let k = 0; k < 2; k++) {
    // deno-lint-ignore no-explicit-any
    const built = sky.worldSky[k] as any;
    for (const layer of [0, 1]) {
      const cache = layer === 0 ? built._skyGeoCache : built._skyGeoCache2;
      const want = skyPolyTriangles(fresh[k]);
      assertEquals(
        Array.from(cache.geometry.attributes.position.array),
        want,
        `surface ${k} layer ${layer}`,
      );
      assertEquals(cache.geometry.attributes.uv.count, want.length / 3);
    }
    assertEquals(
      built._skyGeoCache.geometry !== built._skyGeoCache2.geometry,
      true,
      "a geometry each layer",
    );
  }
  assertEquals(sky.worldSky[2], undefined, "in no leaf: its entities' to draw");
  assertEquals(sky.worldSky[3], undefined, "not a sky");
});
