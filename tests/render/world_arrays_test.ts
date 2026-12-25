// World texture arrays (src/render/world_arrays.ts) and the merged world
// batches built on them (rMergeWorldBatchGroups, step 6.6b).

import type { DataArrayTexture, Texture as ThreeTexture } from "three";
import type { QuakeTexture } from "../../src/render/definitions.ts";
import type { WorldTextureRef } from "../../src/render/world_arrays.ts";
import { Texture } from "../../src/sim/model/types_brush.ts";
import { assert, assertEqual, assertExists } from "../support/assert.ts";
import type { LeafFixture, SurfaceFixture } from "../support/brush_model.ts";
import { handPack } from "../support/hand_pack.ts";
import { texelsOf } from "../support/model_parts.ts";
import { fakeRenderer, makeQuakeTexture } from "../support/render_fakes.ts";
import type { SyntheticMap } from "../../tools/formats/synthetic_bsp.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_lightmap = await import("../../src/render/lightmap.ts");
const gl_world_meshes = await import("../../src/render/world_meshes.ts");
await import("../../src/render/scene_passes.ts");
const { worldBatchedMeshes } = await import(
  "../../src/render/surface_state.ts"
);
const arrays = await import("../../src/render/world_arrays.ts");
const THREE = await import("three");
const { rTexture, rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../support/render_bind.ts"
);
TR_BindClient();

function makeGlTexture(w: number, h: number, fill: number) {
  const t = new THREE.DataTexture(
    new Uint8Array(w * h * 4).fill(fill),
    w,
    h,
    THREE.RGBAFormat,
  );
  t.generateMipmaps = true;
  return t;
}

function makeTexture(
  name: string,
  w: number,
  h: number,
  fill: number,
): Texture {
  return Object.assign(new Texture(), {
    name,
    glTexture: rTextureAdd(makeGlTexture(w, h, fill)),
  });
}

/** The renderer's texture behind `t`'s handle. */
function glOf(t: Texture): QuakeTexture {
  const texture = rTexture(t.glTexture);
  assertExists(texture, t.name);
  return texture;
}

function makeAnim(prefix: string, w: number, h: number, fills: number[]) {
  const frames = fills.map((f, i) => {
    const t = makeTexture("+" + i + prefix, w, h, f);
    t.animTotal = fills.length;
    t.animMin = i;
    t.animMax = i + 1;
    return t;
  });
  frames.forEach((t, i) => t.animNext = frames[(i + 1) % frames.length]);
  return frames;
}

/** Adds `t` and the cycle it starts as material `material`. */
function add(t: Texture, material: number): WorldTextureRef | null {
  const cycle = [t.glTexture];
  for (let f = t.animNext; f && f !== t; f = f.animNext) {
    cycle.push(f.glTexture);
  }
  return arrays.worldarraysAdd(
    material,
    new Int32Array(cycle),
    t.animTotal > 0,
  );
}

/** `add` for a texture that an array takes. */
function added(t: Texture, material: number): WorldTextureRef {
  const ref = add(t, material);
  assertExists(ref, `${t.name} is in an array`);
  return ref;
}

/** What three does once it has uploaded `array` for the first time. */
function firstUpload(array: DataArrayTexture | null): void {
  assertExists(array);
  assertExists(array.onUpdate);
  array.onUpdate(array);
}

Deno.test("WorldArrays: an external image of unknown size, alone or in an animation, is in no array", () => {
  arrays.worldarraysReset();
  const plain = makeTexture("plain", 16, 16, 1);
  const replaced = makeTexture("replaced", 16, 16, 2);
  glOf(replaced)._external = true; // not here yet
  const frames = makeAnim("x", 16, 16, [3, 4, 5]);
  glOf(frames[1])._external = true;
  // the image is in place, but its header wasn't read (a .jpg)
  const arrived = makeTexture("arrived", 16, 16, 6);
  glOf(arrived)._external = true;

  const ref = added(plain, 0);
  assertEqual(add(replaced, 1), null, "a batch of its own");
  assertEqual(add(frames[0], 2), null, "one replaced frame takes the cycle");
  assertEqual(add(arrived, 3), null, "in place or on its way alike");
  arrays.worldarraysBuild();
  assertEqual(ref.cls.layers.length, 1, "the others keep the array");
  assertEqual(ref.cls.diffuseArray?.image.depth, 1, "with no layer spare");
  arrays.worldarraysReset();
});

function external(
  name: string,
  w: number,
  h: number,
  fill: number,
  glow = false,
): Texture {
  const t = makeTexture(name, w, h, fill);
  const g = glOf(t);
  g._external = true;
  g._extSize = { width: 2 * w, height: 2 * h, glow };
  if (glow) g._fullbright = makeGlTexture(w, h, 0);
  return t;
}

const image = (w: number, h: number, fill: number) => ({
  data: new Uint8Array(w * h * 4).fill(fill),
  width: w,
  height: h,
});

Deno.test("WorldArrays: an external image has a layer in the array of its own size, the 8-bit texture resampled until it arrives", () => {
  arrays.worldarraysReset();
  const plain = makeTexture("plain", 16, 16, 1);
  const replaced = external("replaced", 8, 8, 7);
  const rp = added(plain, 0);
  const rr = added(replaced, 1);
  assertEqual(rr.cls, rp.cls, "with the textures that are 16x16 already");
  const same = external("same", 8, 8, 9);
  assertEqual(added(same, 2).cls, rr.cls, "and with other replacements");
  arrays.worldarraysBuild();
  const data = texelsOf(rr.cls.diffuseArray);
  assertEqual(rr.cls.diffuseArray?.image.width, 16, "the image's size");
  assertEqual(data.length, 16 * 16 * 4 * 3, "a layer each");
  assertEqual(data[0], 1, "the plain one's pixels");
  assertEqual(data[16 * 16 * 4], 7, "the 8-bit pixels, enlarged");
  assertEqual(data[2 * 16 * 16 * 4 - 1], 7, "to the last texel");
  assertEqual(data[2 * 16 * 16 * 4], 9, "in each layer");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays_Arrive writes the layer, and uploads it once the array has been", () => {
  arrays.worldarraysReset();
  const a = external("a", 8, 8, 7);
  const b = external("b", 8, 8, 8);
  const ra = added(a, 1);
  add(b, 2);
  arrays.worldarraysBuild();
  const arr = ra.cls.diffuseArray;
  assertExists(arr);
  const early = image(16, 16, 50);
  arrays.worldarraysArrive(glOf(a), early, null);
  assertEqual(texelsOf(arr)[0], 50, "the image is in the layer");
  assertEqual(early.data.buffer, texelsOf(arr).buffer, "which it views");
  assertEqual(arr.layerUpdates.size, 0, "the first upload takes it whole");

  firstUpload(arr);
  const later = image(16, 16, 60);
  arrays.worldarraysArrive(glOf(b), later, null);
  assertEqual(texelsOf(arr)[16 * 16 * 4], 60, "second layer");
  assertEqual([...arr.layerUpdates].join(), "1", "after it, a layer update");
  const version = arr.version;
  arrays.worldarraysFlush();
  assert(arr.version > version, "uploaded at the next flush");

  arr.dispatchEvent({ type: "dispose" });
  arrays.worldarraysArrive(
    glOf(a),
    image(16, 16, 70),
    null,
  );
  assertEqual(arr.layerUpdates.size, 0, "a new GPU texture is filled whole");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays_Arrive leaves the layer alone for an image of another size, and zeroes a glow layer with no glow image", () => {
  arrays.worldarraysReset();
  const a = external("a", 8, 8, 7, true);
  const ra = added(a, 1);
  arrays.worldarraysBuild();
  assert(ra.cls.fullbrightArray !== null, "a glow is on its way");
  const glow = image(16, 16, 90);
  arrays.worldarraysArrive(
    glOf(a),
    image(16, 16, 50),
    glow,
  );
  assertEqual(texelsOf(ra.cls.fullbrightArray)[0], 90, "the glow layer");
  assertEqual(
    glow.data.buffer,
    texelsOf(ra.cls.fullbrightArray).buffer,
    "viewed",
  );
  const other = image(32, 32, 60);
  arrays.worldarraysArrive(glOf(a), other, null);
  assertEqual(texelsOf(ra.cls.diffuseArray)[0], 50, "not 32x32");
  assertEqual(texelsOf(ra.cls.fullbrightArray)[0], 90, "nor its glow");
  arrays.worldarraysArrive(
    glOf(a),
    image(16, 16, 40),
    null,
  );
  assertEqual(texelsOf(ra.cls.fullbrightArray)[0], 0, "no glow image: none");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays_Flush uploads one array each interval, the next dirty one", async () => {
  arrays.worldarraysReset();
  const a = external("a", 8, 8, 7);
  const b = external("b", 16, 16, 8);
  const ra = added(a, 1);
  const rb = added(b, 2);
  assertEqual(ra.cls !== rb.cls, true, "two arrays");
  arrays.worldarraysBuild();
  for (const r of [ra, rb]) firstUpload(r.cls.diffuseArray);
  arrays.worldarraysArrive(
    glOf(a),
    image(16, 16, 50),
    null,
  );
  arrays.worldarraysArrive(
    glOf(b),
    image(32, 32, 60),
    null,
  );
  const versions = () =>
    [ra, rb].map(({ cls }) => {
      assertExists(cls.diffuseArray);
      return cls.diffuseArray.version;
    });
  const before = versions();
  await new Promise((resolve) => setTimeout(resolve, 260));
  arrays.worldarraysFlush();
  const once = versions().map((v, i) => v - before[i]);
  assertEqual(once.reduce((x, y) => x + y), 1, "one array: " + once);
  await new Promise((resolve) => setTimeout(resolve, 260));
  arrays.worldarraysFlush();
  const twice = versions().map((v, i) => v - before[i]);
  assertEqual(twice.join(), "1,1", "then the other: " + twice);
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: an image the cache keeps has its own pixels, built into the array or arriving", () => {
  arrays.worldarraysReset();
  const a = external("a", 8, 8, 7);
  const b = external("b", 8, 8, 7);
  const early = image(16, 16, 40);
  const ownEarly = early.data;
  glOf(a).image = early; // an image in place before the build
  arrays.worldarraysKept.add(early);
  const ra = added(a, 1);
  add(b, 2);
  arrays.worldarraysBuild();
  assertEqual(texelsOf(ra.cls.diffuseArray)[0], 40, "built into the layer");
  assertEqual(early.data, ownEarly, "not a view of it");

  const kept = image(16, 16, 50);
  const own = kept.data;
  arrays.worldarraysKept.add(kept);
  arrays.worldarraysArrive(glOf(b), kept, null);
  assertEqual(texelsOf(ra.cls.diffuseArray)[16 * 16 * 4], 50, "arrived");
  assertEqual(kept.data, own, "not a view of it either");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: an array holds at most WORLD_ARRAY_MAX_BYTES, and a layer over it stays out", () => {
  arrays.worldarraysReset();
  const per = Math.floor(
    arrays.WORLD_ARRAY_MAX_BYTES / (2048 * 2048 * 4),
  );
  const refs: WorldTextureRef[] = [];
  for (let i = 0; i < per + 1; i++) {
    const t = external("big" + i, 1024, 1024, 1);
    refs.push(added(t, i));
  }
  assertEqual(refs[0].cls, refs[per - 1].cls, "the first " + per + " share");
  assertEqual(refs[per].cls !== refs[0].cls, true, "the next another array");
  assertEqual(refs[per].cls.layers.length, 1, "of its own");

  const huge = external("huge", 4096, 4096, 1); // 2x: 8192x8192, 256 MB a layer
  assertEqual(add(huge, 99), null, "a layer over the cap has no array");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: textures of one size share an array, one layer each", () => {
  arrays.worldarraysReset();
  const a = makeTexture("a", 8, 8, 10);
  const b = makeTexture("b", 8, 8, 20);
  const c = makeTexture("c", 16, 8, 30);
  const ra = added(a, 1);
  const rb = added(b, 2);
  const rc = added(c, 3);
  assertEqual(ra.cls, rb.cls, "same size shares a class");
  if (rc.cls === ra.cls) throw new Error("another size needs another array");
  assertEqual(ra.code, 0, "first layer");
  assertEqual(rb.code, 1, "second layer");
  assertEqual(add(a, 1), ra, "a texture is added once");

  const bare = {
    ...a,
    name: "bare",
    glTexture: rTextureAdd(makeQuakeTexture()),
  };
  assertEqual(add(bare, 5), null, "no pixels: no array");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays_Build holds the pixels once, as views of the array", () => {
  arrays.worldarraysReset();
  const a = makeTexture("a", 8, 8, 10);
  const b = makeTexture("b", 8, 8, 20);
  const ra = added(a, 6);
  add(b, 7);
  arrays.worldarraysBuild();
  const arr = ra.cls.diffuseArray;
  assertExists(arr);
  assertEqual(arr.image.depth, 2, "two layers");
  assertEqual(texelsOf(arr).length, 8 * 8 * 4 * 2, "array bytes");
  const src = texelsOf(glOf(b));
  assertEqual(src.buffer, texelsOf(arr).buffer, "the source is a view");
  assertEqual(src.byteOffset, 8 * 8 * 4, "of its own layer");
  assertEqual(src[0], 20, "with its pixels");
  assertEqual(texelsOf(arr)[8 * 8 * 4], 20, "the array has them too");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: an animation takes a slot and WorldArrays_Animate moves it", () => {
  arrays.worldarraysReset();
  const frames = makeAnim("water", 8, 8, [1, 2, 3]);
  const still = makeTexture("still", 8, 8, 9);
  const rs = added(still, 8);
  const ra = added(frames[0], 9);
  assertEqual(rs.code, 0, "still texture: its layer");
  assertEqual(ra.code, -1, "animation: -1 - slot");
  assertEqual(ra.cls.layers.length, 4, "every frame is a layer");
  arrays.worldarraysBuild();
  const map = ra.cls.layerMap;
  assertExists(map);
  for (let i = 0; i < 3; i++) {
    arrays.worldarraysAnimate(() => glOf(frames[i]));
    assertEqual(
      map.array[0],
      ra.cls.layerOf.get(glOf(frames[i])),
      "slot follows the frame " + i,
    );
  }
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: a frame of another size keeps the animation out of the array", () => {
  arrays.worldarraysReset();
  const frames = makeAnim("odd", 8, 8, [1, 2]);
  frames[1].glTexture = rTextureAdd(makeGlTexture(16, 16, 5));
  assertEqual(add(frames[0], 10), null, "mixed sizes");
  arrays.worldarraysReset();
});

Deno.test("WorldArrays: a full array starts another", () => {
  arrays.worldarraysReset();
  const n = arrays.WORLD_ARRAY_MAX_LAYERS;
  const refs = Array.from(
    { length: n + 1 },
    (_, i) => added(makeTexture("t" + i, 4, 4, i & 255), i),
  );
  const first = refs[0];
  const last = refs[n];
  if (first.cls === last.cls) throw new Error("layer cap not enforced");
  assertEqual(first.cls.layers.length, n, "the first array is full");
  assertEqual(last.code, 0, "the extra one starts a new array");
  arrays.worldarraysReset();
});

const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);
const { makeBrushModel } = await import("../support/brush_model.ts");

function makeSurf(texture: Texture, x: number): SurfaceFixture {
  return {
    texinfo: { texture },
    lightmaptexturenum: -1,
    styles: [0, 255, 255, 255],
    verts: [[x, 0, 0], [x + 8, 0, 0], [x, 8, 0]],
  };
}

/**
 * The world's batch groups for surfs and their WorldDesc, rMergeWorldBatchGroups'
 * arguments; leafOf[i] is the number (from 1) of the leaf that holds surface i
 * (default: leaf 1 for all).
 */
function groupsOf(
  surfs: SurfaceFixture[],
  leafOf = surfs.map(() => 1),
): Parameters<typeof gl_world_meshes.rMergeWorldBatchGroups> {
  const leafs: (LeafFixture | null)[] = [null];
  for (let i = 1; i <= Math.max(...leafOf); i++) {
    const surfaces = surfs.filter((_, k) => leafOf[k] === i);
    leafs.push({ contents: -1, surfaces });
  }
  const desc = worldDescBuild(makeBrushModel({ surfaces: surfs, leafs }));
  return [gl_world_meshes.rCollectWorldBatchGroups(desc), desc];
}

Deno.test("R_MergeWorldBatchGroups merges textures, splits far-apart regions, and is deterministic", () => {
  const run = () => {
    arrays.worldarraysReset();
    const a = makeTexture("brick", 8, 8, 10);
    const b = makeTexture("metal", 8, 8, 20);
    const odd = makeTexture("odd", 8, 8, 30);
    odd.glTexture = rTextureAdd(makeQuakeTexture());
    const far = gl_world_meshes.WORLD_REGION_MIN_EDGE * 4;
    const surfs = [
      makeSurf(a, 0),
      makeSurf(b, 16),
      makeSurf(a, far),
      makeSurf(odd, 0),
    ];
    const { merged, rest } = gl_world_meshes.rMergeWorldBatchGroups(
      ...groupsOf(surfs),
    );
    return {
      merged: merged.map((m) => [
        m.ref.cls.id,
        m.cell,
        m.items.length,
        m.totalVerts,
      ]),
      rest: rest.length,
    };
  };
  const first = run();
  assertEqual(first.rest, 1, "the texture with no pixels keeps its group");
  assertEqual(first.merged.length, 2, "one batch per occupied region");
  assertEqual(
    first.merged.map((m) => m[2]).sort().join(),
    "1,2",
    "the near region holds two textures' surfaces, the far one holds one",
  );
  assertEqual(
    first.merged.map((m) => m[3]).sort().join(),
    "3,6",
    "a batch's vertices: three a surface",
  );
  assertEqual(
    JSON.stringify(run()),
    JSON.stringify(first),
    "the same input gives the same batches",
  );
  arrays.worldarraysReset();
});

Deno.test("R_BuildWorldMeshes shares a material across a key's regions and one texture pair across the batches", () => {
  arrays.worldarraysReset();
  const a = makeTexture("brick", 8, 8, 10);
  const far = gl_world_meshes.WORLD_REGION_MIN_EDGE * 4;
  const [, desc] = groupsOf([
    makeSurf(a, 0),
    makeSurf(a, 16),
    makeSurf(a, far),
  ]);
  gl_world_meshes.rBuildWorldMeshes(desc);
  try {
    const [near, away] = worldBatchedMeshes;
    assertEqual(worldBatchedMeshes.length, 2, "one batch a region");
    assert(near.material === away.material, "one material");
    // every surface shown: one range over the whole index
    const { index } = near.geometry;
    assertExists(index);
    const all = index.count;
    assertEqual(near.geometry.drawRange.count, all, "every surface is drawn");
    const half = near.geometry.attributes.position.count / 2;
    near.setVisibleAt(0, false);
    near.onBeforeRender();
    assertEqual(near.getVisibleAt(0), false, "the surface is hidden");
    assertEqual(near.geometry.drawRange.count, all / 2, "one surface is left");
    for (let i = 0; i < all / 2; i++) {
      assert(index.array[i] >= half, "the indices are the second surface's");
    }
    assertEqual(index.updateRanges.length, 1, "the change is uploaded");
    assertEqual(index.updateRanges[0].count, all / 2, "as far as it reaches");
    // another change before the upload reuses the pending range
    near.setVisibleAt(0, true);
    near.onBeforeRender();
    assertEqual(near.geometry.drawRange.count, all, "shown again");
    assertEqual(index.updateRanges.length, 1, "one range stays pending");
    assertEqual(index.updateRanges[0].count, all, "and covers the new draw");
    const { version } = index;
    near.onBeforeRender();
    assertEqual(index.version, version, "nothing changed, nothing to upload");
    const before = index.array.slice();
    // nothing visible: an empty draw
    for (let i = 0; i < 2; i++) near.setVisibleAt(i, false);
    near.onBeforeRender();
    assertEqual(near.geometry.drawRange.count, 0, "no surface, no draw");
    // hide-all then show-all comes back to the full draw, same indices
    for (let i = 0; i < 2; i++) near.setVisibleAt(i, true);
    near.onBeforeRender();
    assertEqual(near.geometry.drawRange.count, all, "all shown again");
    assertEqual(
      index.array.every((v, i) => v === before[i]),
      true,
      "the same index as before",
    );
  } finally {
    gl_world_meshes.rDisposeWorldBatches();
  }
});

Deno.test("R_MergeWorldBatchGroups orders a batch's surfaces by leaf, then surface", () => {
  arrays.worldarraysReset();
  const a = makeTexture("brick", 8, 8, 10);
  const b = makeTexture("metal", 8, 8, 20);
  // surfaces 0..4 sit in leaves 3, 1, 2, 1, 3; surface 1 and 4 use texture b
  const surfs = [
    makeSurf(a, 0),
    makeSurf(b, 8),
    makeSurf(a, 16),
    makeSurf(a, 24),
    makeSurf(b, 32),
  ];
  const { merged, rest } = gl_world_meshes.rMergeWorldBatchGroups(
    ...groupsOf(surfs, [3, 1, 2, 1, 3]),
  );
  assertEqual(rest.length, 0, "every texture fits an array");
  assertEqual(merged.length, 1, "one region, one array");
  assertEqual(
    merged[0].items.map((i) => i.sd.surface).join(),
    "1,3,2,0,4",
    "leaf 1's surfaces (1, 3), then leaf 2's (2), then leaf 3's (0, 4)",
  );
  arrays.worldarraysReset();
});

// The lightmap array's uploads (rUploadLightmapRect) on a built world.
const model_mod = await import("../../src/sim/model/load.ts");
const { cl } = await import("../../src/client/session.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { writeMap, smallMap } = await import(
  "../../tools/formats/synthetic_bsp.ts"
);
const { frontState } = await import("../../src/render/frontend/state.ts");
await import("../support/model_bind.ts");

let mapSerial = 0;

function litWorld() {
  const map: SyntheticMap = {
    ...smallMap(),
    lighting: new Uint8Array(128).fill(100),
    textures: [{ name: "brick", flags: 0, offset: [0, 0] }],
  };
  map.faces[0].lightofs = 0;
  const name = "maps/__world_arrays_" + (mapSerial++) + ".bsp";
  const bytes = writeMap(false, map);
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return model_mod.modForName(name, true);
}

function withWorld(fn: () => void) {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldFrame = frontState.rFrameCount;
  const mod = litWorld();
  try {
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    fn();
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    frontState.rFrameCount = oldFrame;
  }
}

Deno.test("the lightmap array shares the blocks' data and WebGL2 sends it rows", () => {
  withWorld(() => {
    const arr = gl_lightmap.rLightmapArray(0, 3);
    assertExists(arr, "a lit world has a lightmap array");
    const block = gl_lightmap.lightmapDlightTextures[0];
    assertEqual(
      texelsOf(block).buffer,
      texelsOf(arr).buffer,
      "one buffer for the array and the block",
    );
    const versionBefore = block.version;
    const calls: {
      dst: ThreeTexture;
      minY: number;
      maxY: number;
      z: number;
    }[] = [];
    const r = fakeRenderer({
      backend: {
        isWebGLBackend: true,
        copyTextureToTexture(
          _src: ThreeTexture,
          dst: ThreeTexture,
          region: { min: { y: number }; max: { y: number } },
          position: { z: number },
        ) {
          calls.push({
            dst,
            minY: region.min.y,
            maxY: region.max.y,
            z: position.z,
          });
        },
      },
      initTexture() {},
    });
    gl_lightmap.rUploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(calls.length, 1, "the array's layer is sent once");
    assertEqual(calls[0].dst, arr, "to the array");
    assertEqual(calls[0].z, 0, "layer 0");
    assertEqual(calls[0].minY, 4, "from row 4");
    assertEqual(calls[0].maxY, 6, "to row 6");
    assertEqual(
      block.version,
      versionBefore,
      "the block texture is not re-sent",
    );
  });
});

Deno.test("WebGPU: a changed block's rows are written, not marked for upload", () => {
  withWorld(() => {
    const arr = gl_lightmap.rLightmapArray(0, 3);
    assertExists(arr);
    const block = gl_lightmap.lightmapDlightTextures[0];
    const inits: ThreeTexture[] = [];
    const writes: [ThreeTexture, number, number][] = [];
    const r = fakeRenderer({
      backend: {
        isWebGPUBackend: true,
        get: (texture: ThreeTexture) => ({ texture }),
        device: {
          lost: new Promise<never>(() => {}), // it isn't
          queue: {
            writeTexture(
              dst: { texture: ThreeTexture; origin: { y: number } },
              _data: Uint8Array,
              _layout: unknown,
              size: { height: number },
            ) {
              writes.push([dst.texture, dst.origin.y, size.height]);
            },
          },
        },
      },
      initTexture(t: ThreeTexture) {
        inits.push(t);
      },
    });
    const versions = [arr.version, block.version].join();
    gl_lightmap.rUploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(writes.length, 1, "the array alone shows the block");
    assertEqual(writes[0][0], arr, "written into the array");
    assertEqual(writes[0].slice(1).join(), "4,2", "rows 4 and 5");
    assertEqual(inits[0], arr, "which the renderer has uploaded first");
    assertEqual([arr.version, block.version].join(), versions, "no re-upload");
  });
});
