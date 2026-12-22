// The sky pass (src/render/sky_chain.ts): what rBuildWorldSky builds at load
// from the world descriptor is EmitSkyPolys's triangles of the polygons, in
// one batch a draw a layer, and the sky's materials.

import { assertEquals, assertStrictEquals } from "@std/assert";
import * as THREE from "three";
import { SURF_DRAWSKY } from "../../src/sim/model/types_brush.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
import { glPolyForUnlitSurface } from "../../src/render/frontend/warp.ts";
import { makeBrushModel, square } from "../support/brush_model.ts";
import { skyPolyTriangles } from "../support/gl_polys.ts";

await import("../../src/render/world_surfaces.ts");
const { rEnsureWorldGroup } = await import(
  "../../src/render/surface_state.ts"
);
const { threeTables } = await import("../../src/render/scene_tables.ts");
const sky = await import("../../src/render/sky_chain.ts");
const { rTexture, rTextureDispose } = await import(
  "../../src/render/texture_handles.ts"
);
const { threeResources } = await import("../../src/render/model_upload.ts");

function skySurface(verts: number[][], flags = SURF_DRAWSKY) {
  const texture = { name: "sky1", width: 128, height: 128 };
  return { flags, verts, texinfo: { texture }, lightmaptexturenum: -1 };
}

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

Deno.test("a world sky's batch from the WorldDesc has its polygons' triangles", () => {
  const surfaces = [
    skySurface([...square(200), [100, -50, 0]]),
    skySurface(square(16, 90)),
    skySurface(square(16, 120)), // in no leaf: a brush model's, its entities' to draw
    skySurface(square(16, 150), 0), // a wall, in the world batches
  ];
  const worldmodel = makeBrushModel({
    surfaces,
    leafs: [null, {
      contents: -1,
      surfaces: [surfaces[0], surfaces[1], surfaces[3]],
    }],
  });
  sky.rBuildWorldSky(worldDescBuild(worldmodel));
  try {
    const geometry = sky.rWorldSkyGeometry()!;
    const position = geometry.attributes.position.array;
    for (let k = 0; k < 2; k++) {
      const slot = sky.worldSkySlot[k];
      const first = sky.worldSkyFirst[slot] * 3;
      const end = sky.worldSkyFirst[slot + 1] * 3;
      const want = skyPolyTriangles(glPolyForUnlitSurface(worldmodel, k));
      assertEquals(
        Array.from(position.slice(first, end)),
        want,
        `surface ${k}`,
      );
      assertEquals(want.length, [27, 18][k]);
    }
    assertEquals(position.length, 27 + 18);
    assertEquals(geometry.attributes.uv.count, (27 + 18) / 3);
    assertEquals(sky.worldSkySlot[2], -1, "in no leaf: its entities' to draw");
    assertEquals(sky.worldSkySlot[3], -1, "not a sky");
    assertEquals(geometry.drawRange.count, 0, "nothing listed yet");
  } finally {
    sky.rDisposeSkyMaterials();
  }
});

// QuakeSpasm R_BatchSurface: one draw a layer holds the listed surfaces
Deno.test("the world's sky is a mesh a layer whose index holds the listed surfaces", () => {
  const surfaces = [0, 30, 60].map((z) => skySurface(square(16, z)));
  const worldmodel = makeBrushModel({
    surfaces,
    leafs: [null, { contents: -1, surfaces }],
  });
  const [solid, alpha] = [skyLayer(), skyLayer()];
  const group = rEnsureWorldGroup();
  group.clear();
  sky.rBuildWorldSky(worldDescBuild(worldmodel));
  const geometry = sky.rWorldSkyGeometry()!;
  const index = geometry.index!;
  /** The vertices of `k` in the batch. */
  const verts = (k: number) => {
    const slot = sky.worldSkySlot[k];
    const out = [];
    for (
      let v = sky.worldSkyFirst[slot];
      v < sky.worldSkyFirst[slot + 1];
      v++
    ) {
      out.push(v);
    }
    return out;
  };
  const drawn = () =>
    Array.from(index.array.slice(0, geometry.drawRange.count));
  try {
    threeResources.setSkyLayers(solid, alpha, [0, 0, 0]);
    const list = { index: Int32Array.of(2, 0, 1), count: 2 };
    sky.rDrawWorldSky(list);
    assertEquals(drawn(), [...verts(2), ...verts(0)], "past the list's count");
    const meshes = group.children as THREE.Mesh[];
    assertEquals(meshes.length, 2, "a mesh a layer");
    assertStrictEquals(meshes[0].geometry, meshes[1].geometry);
    assertEquals(
      meshes.map((m): unknown => m.material),
      [sky.solidSkyMaterial, sky.alphaSkyMaterial],
    );

    // the same list again uploads nothing
    const version = index.version;
    sky.rDrawWorldSky(list);
    assertEquals(index.version, version, "the same list rewrote the index");
    list.index[0] = 1;
    sky.rDrawWorldSky(list);
    assertEquals(drawn(), [...verts(1), ...verts(0)]);
    assertEquals(index.version, version + 1);

    // a list with no sky takes the batch out of this frame, and one with some
    // puts it back
    list.count = 0;
    sky.rDrawWorldSky(list);
    assertEquals(geometry.drawRange.count, 0);
    assertEquals(group.children.length, 0, "an empty batch isn't drawn");
    list.count = 2;
    sky.rDrawWorldSky(list);
    assertEquals(group.children.length, 2, "back in the scene");
  } finally {
    threeResources.setSkyLayers(-1, -1, [0, 0, 0]);
    sky.rDisposeSkyMaterials();
    assertEquals(group.children.length, 0, "the batch left the world");
    for (const h of [solid, alpha]) rTextureDispose(h);
  }
});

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
    threeResources.setSkyLayers(solid, alpha, [0, 0, 0]);
    sky.rEnsureSkyMaterials();
    assertStrictEquals(sky.solidSkyMaterial!.map, rTexture(solid));
    assertStrictEquals(sky.alphaSkyMaterial!.map, rTexture(alpha));

    // a model with a sky of its own, loaded during the map
    threeResources.setSkyLayers(later, later, [0, 0, 0]);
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
    threeResources.setSkyLayers(-1, -1, [0, 0, 0]);
    sky.rDisposeSkyMaterials();
    for (const h of [solid, alpha, later]) rTextureDispose(h);
  }
});

Deno.test("the sky surfaces take the layers, a box, or r_fastsky's flat colour", () => {
  const [solid, alpha] = [skyLayer(), skyLayer()];
  const box = threeResources.createCubeTexture(1, new Array(6).fill(null));
  const view = threeTables.view;
  const { fastSky, fogDensity } = view;
  const group = rEnsureWorldGroup();
  const surface = {
    _skyGeoCache: { geometry: new THREE.BufferGeometry(), vertexCount: 0 },
    _skyGeoCache2: { geometry: new THREE.BufferGeometry(), vertexCount: 0 },
  };
  /** The materials in the world after a draw, with what the last one left. */
  const redrawn = (): unknown[] => {
    // deno-lint-ignore no-explicit-any
    sky.rDrawSkySurfaces([surface as any], 1);
    return group.children.map((mesh) => (mesh as THREE.Mesh).material);
  };
  /** The materials of the meshes a draw puts in the world. */
  const drawn = (): unknown[] => {
    group.clear();
    return redrawn();
  };
  sky.rDisposeSkyMaterials();
  try {
    view.fastSky = false;
    threeResources.setSkyLayers(solid, alpha, [1, 0, 0]);
    assertEquals(drawn(), [sky.solidSkyMaterial, sky.alphaSkyMaterial]);
    view.fastSky = true;
    assertEquals(drawn(), [sky.rFastSkyMaterial()], "no cloud layer");
    threeResources.setSkyBox(box);
    assertEquals(drawn(), [sky.rFastSkyMaterial()], "over a box too");
    view.fastSky = false;
    assertEquals(drawn(), [sky.rSkyBoxMaterial(sky.rSkyBox()!)]);

    // the scene is retained: a frame without the clouds takes last frame's out
    threeResources.setSkyBox(-1);
    const layers = drawn();
    threeResources.setSkyBox(box);
    assertEquals(redrawn(), [sky.rSkyBoxMaterial(sky.rSkyBox()!)], "a box");
    threeResources.setSkyBox(-1);
    assertEquals(redrawn(), layers, "the clouds come back");
    view.fastSky = true;
    assertEquals(redrawn(), [sky.rFastSkyMaterial()], "r_fastsky");
    view.fastSky = false;
    assertEquals(redrawn(), layers);
    sky.rSetSkyMask(true);
    assertEquals(redrawn(), [], "a skyroom's mask is in a scene of its own");
  } finally {
    sky.rSetSkyMask(false).clear();
    view.fastSky = fastSky;
    view.fogDensity = fogDensity;
    threeResources.setSkyBox(-1);
    threeResources.setSkyLayers(-1, -1, [0, 0, 0]);
    sky.rDisposeSkyMaterials();
    group.clear();
    for (const h of [solid, alpha, box]) rTextureDispose(h);
  }
});

Deno.test("a box with wind has a material of its own, whose samples all take the box", () => {
  const boxes = [0, 1].map(() =>
    threeResources.createCubeTexture(1, new Array(6).fill(null))
  );
  const view = threeTables.view;
  const group = rEnsureWorldGroup();
  const surface = {
    _skyGeoCache: { geometry: new THREE.BufferGeometry(), vertexCount: 0 },
  };
  const drawn = () => {
    group.clear();
    // deno-lint-ignore no-explicit-any
    sky.rDrawSkySurfaces([surface as any], 1);
    // deno-lint-ignore no-explicit-any
    return (group.children[0] as THREE.Mesh).material as any;
  };
  sky.rDisposeSkyMaterials();
  try {
    threeResources.setSkyBox(boxes[0]);
    view.skyWind.fill(0);
    const still = drawn();
    assertEquals(still.userData.cubeTexNodes.length, 1);

    view.skyWind.set([1, 0, 0, -0.25]);
    const windy = drawn();
    assertEquals(windy.userData.cubeTexNodes.length, 3);

    threeResources.setSkyBox(boxes[1]);
    const cube = sky.rSkyBox();
    assertStrictEquals(drawn(), windy, "the same material");
    for (const node of windy.userData.cubeTexNodes) {
      assertStrictEquals(node.value, cube);
    }

    view.skyWind.fill(0);
    assertStrictEquals(drawn(), still);
  } finally {
    view.skyWind.fill(0);
    threeResources.setSkyBox(-1);
    sky.rDisposeSkyMaterials();
    group.clear();
    for (const h of boxes) rTextureDispose(h);
  }
});
