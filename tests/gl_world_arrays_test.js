// World texture arrays (src/render/gl_world_arrays.ts) and the merged world
// batches built on them (R_MergeWorldBatchGroups, step 6.6b).

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../src/render/gl_rsurf.ts");
await import("../src/render/gl_rmain.ts");
const arrays = await import("../src/render/gl_world_arrays.ts");
const THREE = await import("three");
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function makeGlTexture(w, h, fill) {
  const t = new THREE.DataTexture(
    new Uint8Array(w * h * 4).fill(fill),
    w,
    h,
    THREE.RGBAFormat,
  );
  t.generateMipmaps = true;
  return t;
}

function makeTexture(name, w, h, fill) {
  return {
    name,
    anim_total: 0,
    anim_min: 0,
    anim_max: 0,
    anim_next: null,
    alternate_anims: null,
    gl_texture: makeGlTexture(w, h, fill),
  };
}

function makeAnim(prefix, w, h, fills) {
  const frames = fills.map((f, i) => {
    const t = makeTexture("+" + i + prefix, w, h, f);
    t.anim_total = fills.length;
    t.anim_min = i;
    t.anim_max = i + 1;
    return t;
  });
  frames.forEach((t, i) => t.anim_next = frames[(i + 1) % frames.length]);
  return frames;
}

Deno.test("WorldArrays: textures of one size share an array, one layer each", () => {
  arrays.WorldArrays_Reset();
  const a = makeTexture("a", 8, 8, 10);
  const b = makeTexture("b", 8, 8, 20);
  const c = makeTexture("c", 16, 8, 30);
  const ra = arrays.WorldArrays_Add(a);
  const rb = arrays.WorldArrays_Add(b);
  const rc = arrays.WorldArrays_Add(c);
  assertEqual(ra.cls, rb.cls, "same size shares a class");
  if (rc.cls === ra.cls) throw new Error("another size needs another array");
  assertEqual(ra.code, 0, "first layer");
  assertEqual(rb.code, 1, "second layer");
  assertEqual(arrays.WorldArrays_Add(a), ra, "a texture is added once");

  const bare = { ...a, name: "bare", gl_texture: { image: null } };
  assertEqual(arrays.WorldArrays_Add(bare), null, "no pixels: no array");
  arrays.WorldArrays_Reset();
});

Deno.test("WorldArrays_Build holds the pixels once, as views of the array", () => {
  arrays.WorldArrays_Reset();
  const a = makeTexture("a", 8, 8, 10);
  const b = makeTexture("b", 8, 8, 20);
  const ra = arrays.WorldArrays_Add(a);
  arrays.WorldArrays_Add(b);
  arrays.WorldArrays_Build();
  const arr = ra.cls.diffuseArray;
  assertEqual(arr.image.depth, 2, "two layers");
  assertEqual(arr.image.data.length, 8 * 8 * 4 * 2, "array bytes");
  const src = b.gl_texture.image.data;
  assertEqual(src.buffer, arr.image.data.buffer, "the source is a view");
  assertEqual(src.byteOffset, 8 * 8 * 4, "of its own layer");
  assertEqual(src[0], 20, "with its pixels");
  assertEqual(arr.image.data[8 * 8 * 4], 20, "the array has them too");
  arrays.WorldArrays_Reset();
});

Deno.test("WorldArrays: an animation takes a slot and WorldArrays_Animate moves it", () => {
  arrays.WorldArrays_Reset();
  const frames = makeAnim("water", 8, 8, [1, 2, 3]);
  const still = makeTexture("still", 8, 8, 9);
  const rs = arrays.WorldArrays_Add(still);
  const ra = arrays.WorldArrays_Add(frames[0]);
  assertEqual(rs.code, 0, "still texture: its layer");
  assertEqual(ra.code, -1, "animation: -1 - slot");
  assertEqual(ra.cls.layers.length, 4, "every frame is a layer");
  arrays.WorldArrays_Build();
  const map = ra.cls.layerMap;
  for (let i = 0; i < 3; i++) {
    arrays.WorldArrays_Animate(() => frames[i].gl_texture);
    assertEqual(
      map.array[0],
      ra.cls.layerOf.get(frames[i].gl_texture),
      "slot follows the frame " + i,
    );
  }
  arrays.WorldArrays_Reset();
});

Deno.test("WorldArrays: a frame of another size keeps the animation out of the array", () => {
  arrays.WorldArrays_Reset();
  const frames = makeAnim("odd", 8, 8, [1, 2]);
  frames[1].gl_texture = makeGlTexture(16, 16, 5);
  assertEqual(arrays.WorldArrays_Add(frames[0]), null, "mixed sizes");
  arrays.WorldArrays_Reset();
});

Deno.test("WorldArrays: a full array starts another", () => {
  arrays.WorldArrays_Reset();
  const n = arrays.WORLD_ARRAY_MAX_LAYERS;
  let first = null;
  let last = null;
  for (let i = 0; i <= n; i++) {
    const r = arrays.WorldArrays_Add(makeTexture("t" + i, 4, 4, i & 255));
    if (i === 0) first = r;
    last = r;
  }
  if (first.cls === last.cls) throw new Error("layer cap not enforced");
  assertEqual(first.cls.layers.length, n, "the first array is full");
  assertEqual(last.code, 0, "the extra one starts a new array");
  arrays.WorldArrays_Reset();
});

function makeSurf(texture, x, flags) {
  return {
    flags: flags ?? 0,
    plane: { normal: new Float32Array([0, 0, 1]) },
    texinfo: { texture },
    lightmaptexturenum: -1,
    polys: {
      numverts: 3,
      verts: new Float32Array([
        x,
        0,
        0,
        0,
        0,
        0,
        0,
        x + 8,
        0,
        0,
        1,
        0,
        0,
        0,
        x,
        8,
        0,
        1,
        1,
        0,
        0,
      ]),
    },
  };
}

/**
 * The world's batch groups for surfs; leafOf[i] is the number (from 1) of the
 * leaf that holds surface i (default: leaf 1 for all).
 */
function groupsOf(surfs, leafOf = surfs.map(() => 1)) {
  const numleafs = Math.max(...leafOf);
  const leafs = [null];
  for (let i = 1; i <= numleafs; i++) leafs.push({ contents: -1 });
  const model = {
    firstmodelsurface: 0,
    nummodelsurfaces: surfs.length,
    numsurfaces: surfs.length,
    numleafs,
    leafs,
    surfaces: surfs,
  };
  return gl_rsurf.R_CollectWorldBatchGroups(
    model,
    new Map(surfs.map((s, i) => [s, [leafs[leafOf[i]]]])),
  );
}

Deno.test("R_MergeWorldBatchGroups merges textures, splits far-apart regions, and is deterministic", () => {
  const run = () => {
    arrays.WorldArrays_Reset();
    const a = makeTexture("brick", 8, 8, 10);
    const b = makeTexture("metal", 8, 8, 20);
    const odd = makeTexture("odd", 8, 8, 30);
    odd.gl_texture = { image: null };
    const far = gl_rsurf.WORLD_REGION_MIN_EDGE * 4;
    const surfs = [
      makeSurf(a, 0),
      makeSurf(b, 16),
      makeSurf(a, far),
      makeSurf(odd, 0),
    ];
    const { merged, rest } = gl_rsurf.R_MergeWorldBatchGroups(
      groupsOf(surfs),
    );
    return {
      merged: merged.map((m) => [m.ref.cls.id, m.cell, m.items.length]),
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
    JSON.stringify(run()),
    JSON.stringify(first),
    "the same input gives the same batches",
  );
  arrays.WorldArrays_Reset();
});

Deno.test("R_MergeWorldBatchGroups orders a batch's surfaces by leaf, then surface", () => {
  arrays.WorldArrays_Reset();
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
  const { merged, rest } = gl_rsurf.R_MergeWorldBatchGroups(
    groupsOf(surfs, [3, 1, 2, 1, 3]),
  );
  assertEqual(rest.length, 0, "every texture fits an array");
  assertEqual(merged.length, 1, "one region, one array");
  assertEqual(
    merged[0].items.map((i) => surfs.indexOf(i.sd.surf)).join(),
    "1,3,2,0,4",
    "leaf 1's surfaces (1, 3), then leaf 2's (2), then leaf 3's (0, 4)",
  );
  arrays.WorldArrays_Reset();
});

// R_MergeBatchDraws (src/render/gl_world_batch.ts).
const { R_MergeBatchDraws } = await import("../src/render/gl_world_batch.ts");

/** A batch of n one-triangle instances, ids 0..n-1, in vertex order. */
function triangleBatch(n, sortObjects) {
  const batch = new THREE.BatchedMesh(n, n * 3, 0);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  for (let i = 0; i < n; i++) {
    const id = batch.addInstance(batch.addGeometry(geometry));
    batch.setMatrixAt(id, new THREE.Matrix4());
  }
  batch.sortObjects = sortObjects;
  batch.perObjectFrustumCulled = false;
  R_MergeBatchDraws(batch);
  return batch;
}

/** The draws a frame would make, as "start+count@id" strings. */
function drawsOf(batch, format) {
  batch._updateDrawParameters(
    new THREE.PerspectiveCamera(),
    batch.geometry,
    new THREE.MeshBasicMaterial(),
    format,
  );
  const merged = format === "merged";
  const n = merged ? batch._mergedDrawCount : batch._multiDrawCount;
  const starts = merged ? batch._mergedDrawStarts : batch._multiDrawStarts;
  const counts = merged ? batch._mergedDrawCounts : batch._multiDrawCounts;
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(
      starts[i] + "+" + counts[i] + "@" +
        batch._indirectTexture.image.data[i] +
        (merged ? "x" + batch._mergedDrawInstanceCounts[i] : ""),
    );
  }
  return out.join(" ");
}

Deno.test("R_MergeBatchDraws joins neighbouring visible instances into one draw", () => {
  for (const format of ["merged", "multiDraw"]) {
    const x = format === "merged" ? "x1" : "";
    const batch = triangleBatch(8, false);
    // visible: 0 1 2 . 4 . 6 7
    for (const hidden of [3, 5]) batch.setVisibleAt(hidden, false);
    assertEqual(
      drawsOf(batch, format),
      `0+9@0${x} 12+3@4${x} 18+6@6${x}`,
      format + " runs",
    );
    assertEqual(
      format === "merged" ? batch._multiDrawCount : batch._mergedDrawCount,
      0,
      "the other format's count is cleared",
    );

    // all visible: one draw; none: no draw
    for (let i = 0; i < 8; i++) batch.setVisibleAt(i, true);
    assertEqual(drawsOf(batch, format), `0+24@0${x}`, format + " all");
    for (let i = 0; i < 8; i++) batch.setVisibleAt(i, false);
    assertEqual(drawsOf(batch, format), "", format + " none");
  }
});

Deno.test("R_MergeBatchDraws leaves a batch that sorts to Three.js", () => {
  const batch = triangleBatch(4, true);
  batch.setVisibleAt(1, false);
  // one draw a visible instance, whatever the geometry's neighbours
  assertEqual(
    drawsOf(batch, "multiDraw").split(" ").length,
    3,
    "a sorted batch draws every instance on its own",
  );
});

Deno.test("R_MergeBatchDraws skips the walk when nothing changed", () => {
  const batch = triangleBatch(3, false);
  assertEqual(drawsOf(batch, "merged"), "0+9@0x1", "first frame");
  batch._mergedDrawCount = 99;
  batch._updateDrawParameters(
    new THREE.PerspectiveCamera(),
    batch.geometry,
    new THREE.MeshBasicMaterial(),
    "merged",
  );
  assertEqual(batch._mergedDrawCount, 99, "same visibility, same draws");
});

// The lightmap array's uploads (R_UploadLightmapRect) on a built world.
const gl_model = await import("../src/core/gl_model.ts");
const { cl } = await import("../src/core/client/client.ts");
const { COM_AddPack } = await import("../src/core/pak.ts");
const { writeMap, smallMap } = await import("../tools/base/synthetic_bsp.js");
const { r_state } = await import("../src/render/r_state.ts");

let mapSerial = 0;

function litWorld() {
  const map = smallMap();
  map.lighting = new Uint8Array(128).fill(100);
  map.textures = [{ name: "brick", flags: 0, offset: [0, 0] }];
  map.faces[0].lightofs = 0;
  const name = "maps/__world_arrays_" + (mapSerial++) + ".bsp";
  const bytes = writeMap(false, map);
  COM_AddPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  return gl_model.Mod_ForName(name, true);
}

function withWorld(fn) {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldFrame = r_state.r_framecount;
  const mod = litWorld();
  try {
    cl.worldmodel = mod;
    cl.model_precache.fill(null);
    cl.model_precache[1] = mod;
    gl_rsurf.GL_BuildLightmaps();
    fn(mod);
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.model_precache[i] = oldModels[i];
    }
    r_state.r_framecount = oldFrame;
  }
}

Deno.test("the lightmap array shares the blocks' data and WebGL2 sends it rows", () => {
  withWorld(() => {
    const arr = gl_rsurf.R_LightmapArray(0, 3);
    if (arr === null) throw new Error("a lit world has a lightmap array");
    const block = gl_rsurf.lightmapDlightTextures[0];
    assertEqual(
      block.image.data.buffer,
      arr.image.data.buffer,
      "one buffer for the array and the block",
    );
    const versionBefore = block.version;
    const calls = [];
    const r = {
      backend: {
        isWebGLBackend: true,
        copyTextureToTexture(_src, dst, region, position) {
          calls.push({
            dst,
            minY: region.min.y,
            maxY: region.max.y,
            z: position.z,
          });
        },
      },
      initTexture() {},
    };
    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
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

Deno.test("WebGPU: the first array upload carries no layer update, later ones do", () => {
  withWorld(() => {
    const arr = gl_rsurf.R_LightmapArray(0, 3);
    const inits = [];
    const r = {
      backend: { isWebGPUBackend: true },
      initTexture(t) {
        inits.push(t);
      },
    };
    // as after the renderer has drawn it: only a new version is sent
    const drawn = arr.version;
    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(arr.version > drawn, true, "a new version to send");
    assertEqual(inits[0], arr, "the first upload initialises the array");
    assertEqual(arr.layerUpdates.size, 0, "with no layer update");
    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(arr.layerUpdates.has(0), true, "the next one updates layer 0");

    gl_rsurf.R_LightmapsContextRestored();
    arr.clearLayerUpdates();
    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(
      arr.layerUpdates.size,
      0,
      "after a context restore the array is sent whole again",
    );
  });
});

Deno.test("the block texture is uploaded only when something else samples it", () => {
  withWorld(() => {
    const block = gl_rsurf.lightmapDlightTextures[0];
    const r = {
      backend: { isWebGPUBackend: true },
      initTexture() {},
    };
    const before = block.version;
    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 2 }, r);
    assertEqual(block.version, before, "the array alone shows the block");
  });
});
