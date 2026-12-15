// The sky pass's geometry (src/render/sky_chain.ts): what rBuildWorldSky
// builds at load from the world descriptor is EmitSkyPolys's
// triangles of the polygons.

import { assertEquals, assertStrictEquals } from "@std/assert";
import * as THREE from "three";
import { VERTEXSIZE } from "../../src/sim/model/types.ts";
import type { Model } from "../../src/sim/model/types.ts";
import { SURF_DRAWSKY } from "../../src/sim/model/types.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
import { skyPolyTriangles } from "../support/gl_polys.ts";

await import("../../src/render/world_surfaces.ts");
const sky = await import("../../src/render/sky_chain.ts");
const { rTexture, rTextureDispose } = await import(
  "../../src/render/texture_handles.ts"
);
const { threeResources } = await import("../../src/render/model_upload.ts");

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

/** A 1x1 sky layer's handle. */
function skyLayer(): number {
  return threeResources.createTexture({
    name: "",
    width: 1,
    height: 1,
    pixels: new Uint8Array(4),
    mipmap: false,
    filter: "linear",
  });
}

Deno.test("a box's cube has its faces in order, a null one black, mipmapped and linear", () => {
  const faces = Array.from(
    { length: 6 },
    (_, i) => i === 2 ? null : new Uint8Array(4).fill(i + 1),
  );
  const handle = threeResources.createCubeTexture(1, faces);
  const cube = rTexture(handle) as unknown as THREE.CubeTexture;
  const images = cube.image as unknown as THREE.DataTexture[];
  assertEquals(
    images.map((face) => [...(face.image.data as Uint8Array)]),
    [1, 2, 0, 4, 5, 6].map((v) => [v, v, v, v]),
  );
  assertEquals(images.map((face) => face.image.width), [1, 1, 1, 1, 1, 1]);
  assertEquals({
    format: cube.format,
    colorSpace: cube.colorSpace,
    mag: cube.magFilter,
    min: cube.minFilter,
    mipmaps: cube.generateMipmaps,
    anisotropy: cube.anisotropy,
    flipY: cube.flipY,
    version: cube.version,
  }, {
    format: THREE.RGBAFormat,
    colorSpace: THREE.SRGBColorSpace,
    mag: THREE.LinearFilter,
    min: THREE.LinearMipmapLinearFilter,
    mipmaps: true,
    anisotropy: 1,
    flipY: false,
    version: 1,
  });
  threeResources.disposeTexture(handle);
});

Deno.test("setSkyBox shows a cube until it is turned off or freed", () => {
  const handle = threeResources.createCubeTexture(1, new Array(6).fill(null));
  const layer = skyLayer();
  try {
    assertEquals(sky.rSkyBox(), null, "none at first");
    threeResources.setSkyBox(handle);
    assertStrictEquals(sky.rSkyBox(), rTexture(handle));
    threeResources.setSkyBox(-1);
    assertEquals(sky.rSkyBox(), null, "off");
    threeResources.setSkyBox(layer);
    assertEquals(sky.rSkyBox(), null, "a flat texture is no box");
    threeResources.setSkyBox(handle);
    rTextureDispose(handle);
    assertEquals(sky.rSkyBox(), null, "freed");
  } finally {
    threeResources.setSkyBox(-1);
    rTextureDispose(layer);
    rTextureDispose(handle);
  }
});

Deno.test("setSkyLayers is read when the sky's materials are next made", () => {
  const [solid, alpha, later] = [skyLayer(), skyLayer(), skyLayer()];
  sky.rDisposeSkyMaterials();
  try {
    threeResources.setSkyLayers(solid, alpha);
    sky.rEnsureSkyMaterials();
    assertStrictEquals(sky.solidSkyMaterial!.map, rTexture(solid));
    assertStrictEquals(sky.alphaSkyMaterial!.map, rTexture(alpha));

    // a model with a sky of its own, loaded during the map
    threeResources.setSkyLayers(later, later);
    sky.rEnsureSkyMaterials();
    assertStrictEquals(sky.solidSkyMaterial!.map, rTexture(solid));

    sky.rDisposeSkyMaterials();
    sky.rEnsureSkyMaterials();
    assertStrictEquals(sky.solidSkyMaterial!.map, rTexture(later));

    // the next map has no sky: its layers went with the last one's models
    sky.rDisposeSkyMaterials();
    rTextureDispose(later);
    sky.rEnsureSkyMaterials();
    assertEquals(sky.solidSkyMaterial!.map, null, "the plain blue sky");
    assertEquals(sky.alphaSkyMaterial, null);
  } finally {
    threeResources.setSkyLayers(-1, -1);
    sky.rDisposeSkyMaterials();
    for (const h of [solid, alpha, later]) rTextureDispose(h);
  }
});
