// The sky pass's geometry (src/render/sky_chain.ts): what rBuildWorldSky
// builds at load from the world descriptor is what emitSkyPolysQuake builds
// from the polygons on a surface's first draw.

import { assertEquals } from "@std/assert";
import { VERTEXSIZE } from "../../src/sim/model/types.ts";
import type { Model, MSurface } from "../../src/sim/model/types.ts";
import { SURF_DRAWSKY } from "../../src/sim/model/types.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";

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

/** geometry's triangles as a flat list of positions, indexed or not. */
// deno-lint-ignore no-explicit-any
function triangles(geometry: any): number[] {
  const pos = geometry.attributes.position.array;
  const index = geometry.index;
  if (index === null) return Array.from(pos);
  const out: number[] = [];
  for (const i of index.array) {
    out.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  }
  return out;
}

Deno.test("a world sky's geometry from the WorldDesc has the triangles of its first draw", () => {
  const made = () => [
    skySurface({ ...poly(5, 0), next: poly(3, 40) }),
    skySurface(poly(4, 90)),
    skySurface(poly(4, 120)), // in no leaf: a brush model's, drawn as before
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
  sky.rBuildWorldSky(worldmodel, worldDescBuild(worldmodel));

  const fresh = made() as unknown as MSurface[];
  for (let k = 0; k < 2; k++) {
    // deno-lint-ignore no-explicit-any
    const built = surfaces[k] as any;
    for (const layer of [0, 1]) {
      const cache = layer === 0 ? built._skyGeoCache : built._skyGeoCache2;
      const want = triangles(sky.emitSkyPolysQuake(fresh[k], layer));
      assertEquals(
        triangles(cache.geometry),
        want,
        `surface ${k} layer ${layer}`,
      );
      assertEquals(cache.geometry.attributes.uv.count, want.length / 3);
    }
    assertEquals(
      built._skyGeoCache.geometry !== built._skyGeoCache2.geometry,
      true,
      "a geometry each layer, as emitSkyPolysQuake makes",
    );
  }
  assertEquals(
    // deno-lint-ignore no-explicit-any
    (surfaces[2] as any)._skyGeoCache,
    undefined,
    "built when drawn",
  );
  // deno-lint-ignore no-explicit-any
  assertEquals((surfaces[3] as any)._skyGeoCache, undefined, "not a sky");
});
