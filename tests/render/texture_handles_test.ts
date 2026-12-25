// The backend's texture handles (src/render/texture_handles.ts) and the
// readers that look them up. Each test file runs in its own isolate, so the
// first handle minted here is 0, the C's "no texture": the readers must take
// it as a texture.

import { assertEquals, assertNotEquals } from "@std/assert";
import * as THREE from "three";
import { handPack } from "../support/hand_pack.ts";

const handles = await import("../../src/render/texture_handles.ts");
const { rTexture, rTextureAdd, rTextureDispose, rTextureFullbright } = handles;
type QuakeTexture = import("../../src/render/definitions.ts").QuakeTexture;
type Model = import("../../src/sim/model/types.ts").Model;

function texture(name: string): QuakeTexture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1) as QuakeTexture;
  t.name = name;
  return t;
}

/** Counts a texture's dispose() calls. */
function disposals(t: THREE.Texture): { count: number } {
  const seen = { count: 0 };
  t.addEventListener("dispose", () => seen.count++);
  return seen;
}

// Minted before anything else can mint one
const skin = texture("handle 0");
const handle0 = rTextureAdd(skin);

// The renderer's module cycle, in its safe order (gl_model_test.ts)
await import("../../src/render/world_surfaces.ts");
const glquake = await import("../../src/render/definitions.ts");
const { aliasMaterial } = await import("../support/alias_row.ts");
const { glWorldMaterialDiffuse } = await import(
  "../../src/render/materials/surfaces.ts"
);
const { DrawCache } = await import("../../src/render/draw_cache.ts");
const { rSetAnimatedMaterialDiffuse } = await import(
  "../../src/render/surface_anim.ts"
);
const { drawBrush } = await import("../support/brush_draw.ts");
const sky = await import("../../src/render/sky_chain.ts");
const { Entity } = await import("../../src/sim/entity_types.ts");
const {
  glTexFilter,
  GL_LINEAR,
  GL_LINEAR_MIPMAP_LINEAR,
  GL_NEAREST,
  GL_NEAREST_MIPMAP_LINEAR,
} = await import("../../src/render/shared/texture_filter.ts");
const { TR_BindClient, TR_BuildLightmaps, TR_FillView } = await import(
  "../support/render_bind.ts"
);
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { instanceKey } = await import("../../src/render/frontend/instances.ts");
/** The render key record scene_passes.ts draws a brush entity with. */
// deno-lint-ignore no-explicit-any
const brushCache = (e: any) => drawCache(instanceKey(e));
const { rWarmupMeshes } = await import(
  "../../src/render/world_surfaces.ts"
);
const { rState } = await import("../../src/render/render_state.ts");
const { cl } = await import("../../src/client/session.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { modForName } = await import("../../src/sim/model/load.ts");
const { writeMap, smallMap } = await import(
  "../../tools/formats/synthetic_bsp.js"
);
await import("../support/model_bind.ts");
TR_BindClient();

Deno.test("handle 0 is a texture to the alias, brush and sky readers", () => {
  assertEquals(handle0, 0, "the first handle");
  assertEquals(rTexture(0), skin);

  // mesh.ts rGetAliasSkinTexture: a skin whose four frame slots are handle 0
  const hdr = { glTextureNum: [[0, 0, 0, 0]] };
  const material = aliasMaterial(
    // deno-lint-ignore no-explicit-any
    hdr as any,
    0,
    true,
    null,
    new DrawCache(),
  );
  assertEquals(material.map, skin, "alias skin");

  // surface_anim.ts: a world or brush texture
  const world = { map: null, needsUpdate: false };
  // deno-lint-ignore no-explicit-any
  assertEquals(rSetAnimatedMaterialDiffuse(world as any, rTexture(0)), true);
  assertEquals(world.map, skin, "brush texture");

  // sky_chain.ts: both sky layers
  try {
    sky.rSetSkyLayers(0, 0, [0, 0, 0]);
    sky.rEnsureSkyMaterials();
    // not the fallback colour, which has no map
    assertEquals(sky.solidSkyMaterial?.map, skin, "solid sky layer");
    assertEquals(sky.alphaSkyMaterial?.map, skin, "alpha sky layer");
  } finally {
    sky.rSetSkyLayers(-1, -1, [0, 0, 0]);
    sky.rDisposeSkyMaterials();
  }
});

Deno.test("rTexture is null for -1, an unknown handle and a freed one", () => {
  assertEquals(rTexture(-1), null);
  assertEquals(rTexture(handles.rTextureCount()), null, "past the end");
  const h = rTextureAdd(texture("freed"));
  rTextureDispose(h);
  assertEquals(rTexture(h), null);
  assertEquals(rTextureFullbright(h), null);
  // never reused: a late external image for h still finds nothing
  const next = rTextureAdd(texture("next"));
  assertNotEquals(next, h);
  assertEquals(rTexture(h), null);
});

Deno.test("disposing a handle frees its base and fullbright layer once", () => {
  const base = texture("base");
  const fullbright = texture("base:fullbright");
  base._fullbright = fullbright;
  glquake.glRegisterTexture(base);
  glquake.glRegisterTexture(fullbright);
  const baseFreed = disposals(base);
  const fullbrightFreed = disposals(fullbright);
  const h = rTextureAdd(base);
  assertEquals(rTextureFullbright(h), fullbright);

  rTextureDispose(h);
  rTextureDispose(h); // a second free (two models naming one handle) is a no-op
  rTextureDispose(-1);
  assertEquals(baseFreed.count, 1, "base disposed once");
  assertEquals(fullbrightFreed.count, 1, "fullbright disposed once");
  assertEquals(glquake._allGameTextures.includes(base), false);
  assertEquals(glquake._allGameTextures.includes(fullbright), false);
  assertEquals(base._fullbright, null);
});

Deno.test("replacing a handle's texture keeps the handle and frees the old one", () => {
  const old = texture("old");
  const oldGlow = texture("old:fullbright");
  old._fullbright = oldGlow;
  glquake.glRegisterTexture(old);
  glquake.glRegisterTexture(oldGlow);
  const oldFreed = disposals(old);
  const glowFreed = disposals(oldGlow);
  const h = rTextureAdd(old);
  const count = handles.rTextureCount();

  const next = texture("next");
  assertEquals(handles.rTextureReplace(h, next), true);
  assertEquals(rTexture(h), next, "the handle names the new texture");
  assertEquals(handles.rTextureCount(), count, "no handle minted");
  assertEquals([oldFreed.count, glowFreed.count], [1, 1], "the old one freed");
  assertEquals(glquake._allGameTextures.includes(old), false);
  assertEquals(glquake._allGameTextures.includes(oldGlow), false);
  const nextFreed = disposals(next);
  assertEquals(handles.rTextureReplace(h, next), true);
  assertEquals(nextFreed.count, 0, "itself: kept");

  // a freed handle, or -1: the new texture has nowhere to go
  rTextureDispose(h);
  for (const gone of [h, -1]) {
    const late = texture("late");
    const lateFreed = disposals(late);
    assertEquals(handles.rTextureReplace(gone, late), false);
    assertEquals(lateFreed.count, 1, "freed instead");
    assertEquals(rTexture(gone), null, "the handle stays freed");
  }
});

Deno.test("the resources' replaceTexture rebuilds a skin at its handle, size and all", async () => {
  const { threeResources } = await import("../../src/render/model_upload.ts");
  const desc = (width: number, height: number) => ({
    name: "playerskin",
    width,
    height,
    pixels: new Uint8Array(width * height * 4),
    mipmap: false,
  });
  const h = threeResources.createTexture(desc(4, 2));
  const first = rTexture(h)!;
  threeResources.replaceTexture(h, desc(2, 1));
  const second = rTexture(h)!;
  assertNotEquals(second, first, "a new texture");
  const image = second.image as { width: number; height: number };
  assertEquals([image.width, image.height], [2, 1]);
  assertEquals(glquake._allGameTextures.includes(first), false, "old let go");
  assertEquals(glquake._allGameTextures.includes(second), true);

  threeResources.disposeTexture(h);
  const registered = glquake._allGameTextures.length;
  threeResources.replaceTexture(h, desc(2, 1));
  assertEquals(rTexture(h), null, "a freed handle stays freed");
  assertEquals(
    glquake._allGameTextures.length,
    registered,
    "and nothing it was given is kept",
  );
});

Deno.test("a texture without mipmaps is never nearest both ways, which WebGPU compiles with no sampler", async () => {
  const { threeResources } = await import("../../src/render/model_upload.ts");
  const { glFilterMin, glFilterMax } = glTexFilter;
  const filters = (min: number, max: number, mipmap: boolean) => {
    glTexFilter.glFilterMin = min;
    glTexFilter.glFilterMax = max;
    const h = threeResources.createTexture({
      name: "skin",
      width: 1,
      height: 1,
      pixels: new Uint8Array(4),
      mipmap,
    });
    const { minFilter, magFilter } = rTexture(h)!;
    threeResources.disposeTexture(h);
    return [minFilter, magFilter];
  };
  try {
    assertEquals(filters(GL_NEAREST_MIPMAP_LINEAR, GL_NEAREST, false), [
      THREE.NearestMipmapNearestFilter,
      THREE.NearestFilter,
    ]);
    assertEquals(filters(GL_LINEAR_MIPMAP_LINEAR, GL_LINEAR, false), [
      THREE.LinearFilter,
      THREE.LinearFilter,
    ]);
    assertEquals(
      filters(GL_NEAREST, GL_NEAREST, true),
      [THREE.NearestFilter, THREE.NearestFilter],
      "mipmapped: GL_NEAREST reads the full-size level only",
    );
  } finally {
    glTexFilter.glFilterMin = glFilterMin;
    glTexFilter.glFilterMax = glFilterMax;
  }
});

Deno.test("a texture with a filter of its own keeps it, and no sweep reaches it", async () => {
  const { glCheckAnisotropy, threeResources } = await import(
    "../../src/render/model_upload.ts"
  );
  const { gl_texture_anisotropy } = await import(
    "../../src/platform/vid_state.ts"
  );
  const { glFilterMin, glFilterMax } = glTexFilter;
  const anisotropy = gl_texture_anisotropy.value;
  const registered = glquake._allGameTextures.length;
  const desc = (name: string) => ({
    name,
    width: 2,
    height: 1,
    pixels: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    mipmap: false,
  });
  const board = threeResources.createTexture({
    ...desc("board"),
    filter: "nearest",
    raw: true,
  });
  const layer = threeResources.createTexture({
    ...desc("layer"),
    filter: "linear",
  });
  const cube = threeResources.createCubeTexture(1, new Array(6).fill(null));
  const state = (handle: number) => {
    const t = rTexture(handle)!;
    return {
      name: t.name,
      min: t.minFilter,
      mag: t.magFilter,
      wrap: [t.wrapS, t.wrapT],
      colorSpace: t.colorSpace,
      mipmaps: t.generateMipmaps,
      anisotropy: t.anisotropy,
      version: t.version,
    };
  };
  const want = {
    name: "board",
    min: THREE.NearestFilter,
    mag: THREE.NearestFilter,
    wrap: [THREE.RepeatWrapping, THREE.RepeatWrapping],
    colorSpace: THREE.NoColorSpace,
    mipmaps: false,
    anisotropy: 1,
    version: 1,
  };
  const wantLayer = {
    ...want,
    name: "layer",
    min: THREE.LinearFilter,
    mag: THREE.LinearFilter,
    colorSpace: THREE.SRGBColorSpace,
  };
  const wantCube = state(cube);
  try {
    assertEquals(state(board), want);
    assertEquals(state(layer), wantLayer);
    assertEquals(glquake._allGameTextures.length, registered, "registered");
    for (
      const [min, mag] of [
        [GL_NEAREST, GL_NEAREST],
        [GL_LINEAR_MIPMAP_LINEAR, GL_LINEAR],
      ]
    ) {
      glTexFilter.glFilterMin = min;
      glTexFilter.glFilterMax = mag;
      glquake.glUpdateTextureFiltering();
      gl_texture_anisotropy.value = 8;
      glCheckAnisotropy(16);
      assertEquals(state(board), want, "the checkerboard after a sweep");
      assertEquals(state(layer), wantLayer, "a sky layer after a sweep");
      assertEquals(state(cube), wantCube, "a box after a sweep");
      gl_texture_anisotropy.value = 1;
      glCheckAnisotropy(16);
    }
    const image = rTexture(layer)!.image as { data: Uint8Array };
    assertEquals([...image.data], [1, 2, 3, 4, 5, 6, 7, 8]);
  } finally {
    gl_texture_anisotropy.value = anisotropy;
    glCheckAnisotropy(16);
    glTexFilter.glFilterMin = glFilterMin;
    glTexFilter.glFilterMax = glFilterMax;
    for (const h of [board, layer, cube]) threeResources.disposeTexture(h);
  }
});

let brushSerial = 0;

/**
 * Loads a synthetic map whose surfaces show `textures[0]` (its texinfo's
 * miptex 0), then runs `fn` with the map as the world and as a brush model.
 */
function withBrushMap(
  textures: string[],
  fn: (mod: Model) => void,
): void {
  // synthetic_bsp.js is untyped JavaScript; its maps take these fields
  // deno-lint-ignore no-explicit-any
  const map: any = smallMap();
  map.textures = textures.map((name) => ({ name, flags: 0 }));
  map.lighting = new Uint8Array(128).fill(100);
  map.faces[0].lightofs = 0;
  const bytes = writeMap(false, map);
  const name = "maps/__handle0_brush" + (brushSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
    // deno-lint-ignore no-explicit-any
  }) as any);
  const mod = modForName(name, true)!;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldScene = rState.scene;
  const oldTime = cl.time;
  try {
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    rState.scene = new THREE.Scene();
    fn(mod);
  } finally {
    cl.time = oldTime;
    TR_BuildLightmaps(); // drops the brush groups and materials
    rState.scene = oldScene;
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
  }
}

/** The world materials' maps of a brush entity's meshes. */
// deno-lint-ignore no-explicit-any
function brushMaps(e: any): unknown[] {
  const children = brushCache(e).brushGroup!.children as THREE.Mesh[];
  return children.map((child) =>
    glWorldMaterialDiffuse(child.material as THREE.Material)
  );
}

Deno.test("a brush entity draws a texture at handle 0", () => {
  // a missing texture draws the checkerboard, whose handle may be 0
  withBrushMap(["wall"], (mod) => {
    for (const t of mod.textures!) if (t !== null) t.glTexture = 0;
    TR_BuildLightmaps(); // reads the textures' handles
    const e = new Entity();
    e.model = mod;
    drawBrush(e, brushCache(e));
    const maps = brushMaps(e);
    assertNotEquals(maps.length, 0, "surfaces drawn");
    for (const map of maps) assertEquals(map, skin, "handle 0's texture");
  });
});

Deno.test("a brush entity's animation reaches a frame at handle 0", () => {
  withBrushMap(["+0wall", "+1wall"], (mod) => {
    const first = texture("+0wall");
    for (const t of mod.textures!) {
      if (t === null) continue;
      t.glTexture = t.name === "+0wall" ? rTextureAdd(first) : 0;
    }
    TR_BuildLightmaps(); // reads the textures' handles
    const e = new Entity();
    e.model = mod;
    cl.time = 0; // frame +0 (rReadFrameClock reads the view record's time)
    TR_FillView();
    drawBrush(e, brushCache(e));
    const maps = brushMaps(e);
    assertNotEquals(maps.length, 0, "surfaces drawn");
    for (const map of maps) assertEquals(map, first, "frame +0");

    cl.time = 0.2; // frame +1 (two tenths a frame), swapped in place
    TR_FillView();
    drawBrush(e, brushCache(e));
    for (const map of brushMaps(e)) {
      assertEquals(map, skin, "frame +1, handle 0");
    }
  });
});

// the models' stand-ins are in every warm-up, whatever the level
function isAliasStandIn(mesh: THREE.Mesh): boolean {
  return (mesh.material as THREE.Material).userData.quakeKind === "alias";
}

Deno.test("the world's warm-up takes a water texture at handle 0", () => {
  const meshes = rWarmupMeshes({ waterTexture: 0, hasSky: false });
  assertNotEquals(meshes.length, 0, "water warmed up");
  for (const mesh of meshes) {
    if (isAliasStandIn(mesh)) continue;
    // deno-lint-ignore no-explicit-any
    assertEquals((mesh.material as any).map, skin, "handle 0's water");
  }
});

Deno.test("the world's warm-up takes the sky's materials for a map with a sky", () => {
  sky.rDisposeSkyMaterials();
  sky.rSetSkyLayers(0, 0, [0, 0, 0]);
  try {
    // the models' stand-ins are always there
    const aliasOnly = (meshes: THREE.Mesh[]) =>
      meshes.filter((mesh) => !isAliasStandIn(mesh));
    const without = aliasOnly(
      rWarmupMeshes({ waterTexture: -1, hasSky: false }),
    );
    assertEquals(without.length, 0);
    const materials = aliasOnly(
      rWarmupMeshes({ waterTexture: -1, hasSky: true }),
    ).map((mesh) => mesh.material);
    assertEquals(materials.length, 3);
    assertEquals(materials[2] === sky.rFastSkyMaterial(), true);
    assertEquals(materials[0] === sky.solidSkyMaterial, true);
    assertEquals(materials[1] === sky.alphaSkyMaterial, true);
  } finally {
    sky.rSetSkyLayers(-1, -1, [0, 0, 0]);
    sky.rDisposeSkyMaterials();
  }
});
