import { host_timing } from "../src/core/host_state.ts";
import { r_state } from "../src/render/r_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../src/render/gl_rsurf.ts");

const gl_rmain = await import("../src/render/gl_rmain.ts");
const { cl } = await import("../src/core/client/client.ts");
const gl_materials = await import("../src/render/gl_materials.ts");
const THREE = await import("three");
const { SURF_DRAWWATER } = await import("../src/core/gl_model.ts");
const mod_types = await import("../src/core/mod_types.ts");
const { SURF_DRAWTURB } = mod_types;
const { frustum } = await import("../src/render/gl_frustum.ts");
const { ENTALPHA_DEFAULT, ENTSCALE_DEFAULT, ENTSCALE_ENCODE } = await import(
  "../src/core/engine_defs.ts"
);
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function makeFrame(name, animMin, animMax, diffuse) {
  return {
    name: name,
    anim_total: 2,
    anim_min: animMin,
    anim_max: animMax,
    anim_next: null,
    alternate_anims: null,
    gl_texture: diffuse,
  };
}

Deno.test("cached world materials advance animated textures", () => {
  const oldTime = cl.time;
  const oldCurrentEntity = r_state.currententity;
  const fullbright = { name: "fullbright" };
  const diffuse0 = { name: "primary 0", _fullbright: null };
  const diffuse1 = { name: "primary 1", _fullbright: fullbright };
  const diffuseA = { name: "alternate 0", _fullbright: null };
  const diffuseB = { name: "alternate 1", _fullbright: null };
  const primary0 = makeFrame("+0", 0, 1, diffuse0);
  const primary1 = makeFrame("+1", 1, 2, diffuse1);
  const alternate0 = makeFrame("+A", 0, 1, diffuseA);
  const alternate1 = makeFrame("+B", 1, 2, diffuseB);

  primary0.anim_next = primary1;
  primary1.anim_next = primary0;
  alternate0.anim_next = alternate1;
  alternate1.anim_next = alternate0;
  primary0.alternate_anims = alternate0;

  const emissive = {
    r: 0,
    g: 0,
    b: 0,
    setRGB(r, g, b) {
      this.r = r;
      this.g = g;
      this.b = b;
    },
  };
  const material = {
    map: diffuse0,
    emissiveMap: null,
    emissive: emissive,
    needsUpdate: false,
  };

  try {
    cl.time = 0.11;
    assertEqual(
      gl_rsurf.R_TextureAnimation(primary0, 0),
      primary1,
      "primary animation frame",
    );
    assertEqual(
      gl_rsurf.R_TextureAnimation(primary0, 1),
      alternate1,
      "alternate animation frame",
    );

    r_state.currententity = { frame: 1 };
    assertEqual(
      gl_rsurf.R_TextureAnimation(primary0),
      alternate1,
      "current entity alternate frame",
    );
    assertEqual(
      gl_rsurf.R_TextureAnimation(primary0, 0),
      primary1,
      "explicit world frame override",
    );

    assertEqual(
      gl_rsurf.R_UpdateAnimatedMaterial(material, primary0, 0),
      true,
      "primary material update",
    );
    assertEqual(material.map, diffuse1, "advanced diffuse map");
    assertEqual(material.emissiveMap, fullbright, "advanced fullbright map");
    assertEqual(material.emissive.r, 1, "fullbright emissive red");
    assertEqual(material.emissive.g, 1, "fullbright emissive green");
    assertEqual(material.emissive.b, 1, "fullbright emissive blue");
    assertEqual(material.needsUpdate, true, "fullbright shader update");

    material.needsUpdate = false;
    assertEqual(
      gl_rsurf.R_UpdateAnimatedMaterial(material, primary0, 0),
      false,
      "unchanged material update",
    );
    assertEqual(material.needsUpdate, false, "unchanged shader state");

    cl.time = 0.01;
    assertEqual(
      gl_rsurf.R_UpdateAnimatedMaterial(material, primary0, 0),
      true,
      "wrapped material update",
    );
    assertEqual(material.map, diffuse0, "wrapped diffuse map");
    assertEqual(material.emissiveMap, null, "cleared fullbright map");
    assertEqual(material.emissive.r, 0, "cleared emissive red");
    assertEqual(material.emissive.g, 0, "cleared emissive green");
    assertEqual(material.emissive.b, 0, "cleared emissive blue");
    assertEqual(material.needsUpdate, true, "cleared fullbright shader update");
  } finally {
    cl.time = oldTime;
    r_state.currententity = oldCurrentEntity;
  }
});

Deno.test("rebuilding lightmaps disposes old Three textures", () => {
  const oldFrame = r_state.r_framecount;
  const textures = gl_rsurf.lightmapTextures;
  let firstDisposals = 0;
  let secondDisposals = 0;

  try {
    assertEqual(textures.length, 0, "initial lightmap texture count");
    textures.push(
      {
        dispose() {
          firstDisposals++;
        },
      },
      null,
      {
        dispose() {
          secondDisposals++;
        },
      },
    );

    gl_rsurf.GL_BuildLightmaps();
    assertEqual(gl_rsurf.lightmapTextures, textures, "lightmap array identity");
    assertEqual(textures.length, 0, "cleared lightmap textures");
    assertEqual(firstDisposals, 1, "first texture disposal count");
    assertEqual(secondDisposals, 1, "second texture disposal count");

    gl_rsurf.GL_BuildLightmaps();
    assertEqual(firstDisposals, 1, "idempotent first texture disposal");
    assertEqual(secondDisposals, 1, "idempotent second texture disposal");
  } finally {
    textures.length = 0;
    r_state.r_framecount = oldFrame;
  }
});

Deno.test("cached water materials track fractional opacity changes", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldWaterAlpha = gl_rmain.r_wateralpha.value;
  const oldFrame = r_state.r_framecount;
  const geometry = {
    attributes: { uv: { needsUpdate: false } },
    morphAttributes: {},
    dispose() {},
  };
  const surface = {
    flags: gl_rmain.SURF_DRAWTURB | gl_rmain.SURF_DRAWTILED, // unlit (TEX_SPECIAL)
    polys: {},
    texinfo: {
      texture: { anim_total: 0, gl_texture: { id: 987654 } },
    },
    _waterGeoCache: {
      geometry: geometry,
      origUvs: new Float32Array(0),
      turbUvs: new Float32Array(0),
      vertexCount: 0,
    },
  };

  try {
    cl.worldmodel = {
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
      contentstransparent: SURF_DRAWWATER, // water-vised, so r_wateralpha applies
    };
    cl.model_precache.fill(null);
    gl_rsurf.GL_BuildLightmaps();

    gl_rmain.r_wateralpha.value = 0.25;
    gl_rsurf.R_DrawSequentialPoly(surface);
    const material = surface._waterMesh.material;
    assertEqual(material.opacity, 0.25, "initial fractional opacity");

    gl_rmain.r_wateralpha.value = 0.65;
    gl_rsurf.R_DrawSequentialPoly(surface);
    assertEqual(
      surface._waterMesh.material,
      material,
      "cached material identity",
    );
    assertEqual(material.opacity, 0.65, "updated fractional opacity");
  } finally {
    gl_rsurf.GL_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.model_precache.splice(0, cl.model_precache.length, ...oldModels);
    gl_rmain.r_wateralpha.value = oldWaterAlpha;
    r_state.r_framecount = oldFrame;
  }
});

function makeLightmapTexture() {
  const w = gl_rsurf.BLOCK_WIDTH;
  const h = gl_rsurf.BLOCK_HEIGHT;
  return {
    image: { data: new Uint8Array(w * h * 4).fill(7), width: w, height: h },
    needsUpdate: false,
  };
}

function rowTouched(tex, row) {
  const w = gl_rsurf.BLOCK_WIDTH;
  for (let p = row * w * 4; p < (row + 1) * w * 4; p++) {
    if (tex.image.data[p] !== 7) return true;
  }
  return false;
}

Deno.test("lightmap upload sends only the changed rows", () => {
  const textures = gl_rsurf.lightmapTextures;
  const tex = makeLightmapTexture();
  const calls = [];
  const inits = [];
  // A WebGL2 renderer. Its own copyTextureToTexture registers the source with
  // a storage-less placeholder, which makes the backend copy through a
  // zero-size framebuffer, so the upload must go to the backend directly.
  const fakeRenderer = {
    backend: {
      isWebGLBackend: true,
      copyTextureToTexture(src, dst, region, position) {
        calls.push({
          src,
          dst,
          inits: inits.length,
          minX: region.min.x,
          minY: region.min.y,
          maxX: region.max.x,
          maxY: region.max.y,
          x: position.x,
          y: position.y,
        });
      },
    },
    initTexture(texture) {
      inits.push(texture);
    },
    copyTextureToTexture() {
      throw new Error("renderer.copyTextureToTexture registers the source");
    },
  };

  try {
    textures.length = 0;
    textures.push(tex);

    gl_rsurf.R_UploadLightmapRect(0, { l: 5, t: 10, w: 3, h: 3 }, fakeRenderer);

    // GLQuake uploads full-width rows t..t+h (glTexSubImage2D in R_BlendLightmaps)
    assertEqual(calls.length, 1, "copy calls");
    const c = calls[0];
    assertEqual(c.dst, tex, "destination texture");
    assertEqual(c.src === tex, false, "source is not the destination texture");
    assertEqual(c.src.image, tex.image, "source shares the block image");
    assertEqual(inits.length, 1, "initTexture calls");
    assertEqual(inits[0], tex, "only the destination is initialised");
    assertEqual(c.inits, 1, "destination initialised before the copy");
    assertEqual(c.minX, 0, "region min x");
    assertEqual(c.maxX, gl_rsurf.BLOCK_WIDTH, "region max x");
    assertEqual(c.minY, 10, "region min y");
    assertEqual(c.maxY, 13, "region max y");
    assertEqual(c.x, 0, "destination x");
    assertEqual(c.y, 10, "destination y");
    assertEqual(tex.needsUpdate, false, "no full re-upload");

    assertEqual(rowTouched(tex, 9), false, "row above the rect untouched");
    for (let row = 10; row < 13; row++) {
      assertEqual(rowTouched(tex, row), true, `row ${row} converted`);
    }
    assertEqual(rowTouched(tex, 13), false, "row below the rect untouched");
    assertEqual(
      tex.image.data[10 * gl_rsurf.BLOCK_WIDTH * 4 + 3],
      255,
      "opaque alpha",
    );

    gl_rsurf.R_UploadLightmapRect(0, {
      l: gl_rsurf.BLOCK_WIDTH,
      t: gl_rsurf.BLOCK_HEIGHT,
      w: 0,
      h: 0,
    }, fakeRenderer);
    assertEqual(calls.length, 1, "empty rect uploads nothing");
  } finally {
    textures.length = 0;
  }
});

Deno.test("lightmap upload without a renderer falls back to a full update", () => {
  const textures = gl_rsurf.lightmapTextures;
  const tex = makeLightmapTexture();

  try {
    textures.length = 0;
    textures.push(tex);

    gl_rsurf.R_UploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 1 }, null);
    assertEqual(tex.needsUpdate, true, "needsUpdate set");
    assertEqual(rowTouched(tex, 4), true, "changed row converted");
    assertEqual(rowTouched(tex, 5), false, "other rows untouched");
  } finally {
    textures.length = 0;
  }
});

Deno.test("lightmap upload on WebGPUBackend uses needsUpdate instead of copyTextureToTexture", () => {
  const textures = gl_rsurf.lightmapTextures;
  const tex = makeLightmapTexture();
  let copyCalled = false;
  const fakeWebGPURenderer = {
    backend: { isWebGPUBackend: true },
    copyTextureToTexture() {
      copyCalled = true;
    },
  };

  try {
    textures.length = 0;
    textures.push(tex);

    gl_rsurf.R_UploadLightmapRect(
      0,
      { l: 0, t: 4, w: 1, h: 2 },
      fakeWebGPURenderer,
    );
    assertEqual(
      copyCalled,
      false,
      "must not call GPU-to-GPU copyTextureToTexture",
    );
    assertEqual(tex.needsUpdate, true, "needsUpdate set for WebGPU upload");
    assertEqual(rowTouched(tex, 4), true, "changed row 4 converted");
    assertEqual(rowTouched(tex, 5), true, "changed row 5 converted");
    assertEqual(rowTouched(tex, 6), false, "other rows untouched");
  } finally {
    textures.length = 0;
  }
});

// A surface whose lightmap fills a whole 128x128 block (2000-unit extents give
// 126x126 luxels), so each one needs a block of its own.
function makeBlockSizedSurface() {
  return {
    flags: 0,
    numedges: 0,
    firstedge: 0,
    polys: null,
    extents: new Int16Array([2000, 2000]),
    styles: new Uint8Array([255, 255, 255, 255]),
    cached_light: new Int32Array(4),
    cached_dlight: false,
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    samples: null,
    lightmaptexturenum: 0,
    light_s: 0,
    light_t: 0,
  };
}

// gl_rsurf.c R_DrawSequentialPoly uploads a changed lightmap block itself
// when gl_texsort is 0 (R_BlendLightmaps returns early then), so light styles
// keep animating on the world.
Deno.test("gl_texsort 0 still uploads changed lightmaps", async () => {
  const { gl_texsort } = await import("../src/render/glquake.ts");
  const oldTexsort = gl_texsort.value;
  const oldFrame = r_state.r_framecount;
  const oldModel = cl.model_precache[1];
  const oldNext = cl.model_precache[2];
  const oldWorldmodel = cl.worldmodel;

  try {
    const surf = makeBlockSizedSurface();
    cl.worldmodel = null;
    cl.model_precache[1] = {
      name: "maps/styles.bsp",
      numsurfaces: 1,
      surfaces: [surf],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.model_precache[2] = null;
    gl_rsurf.GL_BuildLightmaps();
    gl_texsort.value = 0;
    gl_texsort.string = "0";

    const tex = gl_rsurf.lightmapTextures[surf.lightmaptexturenum];
    gl_rsurf.R_BlendLightmaps(); // flush anything the build left marked
    tex.image.data.fill(7);
    let version = tex.version;
    gl_rsurf.R_BlendLightmaps();
    assertEqual(tex.version, version, "nothing to upload yet");

    // light style 0 changed since the surface was last built
    surf.styles[0] = 0;
    surf.cached_light[0] = gl_rmain.d_lightstylevalue[0] + 1;
    gl_rsurf.R_DrawSequentialPoly(surf);
    gl_rsurf.R_BlendLightmaps();
    assertEqual(tex.version > version, true, "changed block uploaded");
    assertEqual(rowTouched(tex, 0), true, "changed rows converted");

    // the upload clears the block's change rect, as C does
    version = tex.version;
    gl_rsurf.R_BlendLightmaps();
    assertEqual(tex.version, version, "uploaded once");
  } finally {
    gl_texsort.value = oldTexsort;
    gl_texsort.string = String(oldTexsort);
    cl.model_precache[1] = oldModel;
    cl.model_precache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.GL_BuildLightmaps();
    r_state.r_framecount = oldFrame;
  }
});

Deno.test("lightmap blocks grow past MAX_LIGHTMAPS at map load", () => {
  const oldFrame = r_state.r_framecount;
  const oldModel = cl.model_precache[1];
  const oldNext = cl.model_precache[2];
  const oldWorldmodel = cl.worldmodel;
  const count = gl_rsurf.MAX_LIGHTMAPS + 6;

  try {
    const surfaces = [];
    for (let i = 0; i < count; i++) surfaces.push(makeBlockSizedSurface());
    cl.worldmodel = null;
    cl.model_precache[1] = {
      name: "maps/big.bsp",
      numsurfaces: count,
      surfaces: surfaces,
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.model_precache[2] = null;

    gl_rsurf.GL_BuildLightmaps();

    assertEqual(r_state.lightmap_count, count, "blocks in use");
    assertEqual(
      gl_rsurf.lightmapTextures.length,
      count,
      "one texture per block",
    );
    const last = surfaces[count - 1];
    assertEqual(last.lightmaptexturenum, count - 1, "last surface block");
    assertEqual(last.light_s, 0, "last surface s");
    assertEqual(last.light_t, 0, "last surface t");

    // The unlit surface writes 255 (no light) into its own 126x126 rect;
    // the upload inverts that to 0. Texels outside it stay cleared (255).
    const data = gl_rsurf.lightmapTextures[count - 1].image.data;
    const BW = gl_rsurf.BLOCK_WIDTH;
    assertEqual(data[0], 0, "surface texel in the grown block");
    assertEqual(data[(125 * BW + 125) * 4], 0, "last surface texel");
    assertEqual(data[126 * 4], 255, "texel right of the surface");
    assertEqual(data[(126 * BW) * 4], 255, "texel below the surface");

    // The next map starts again from block 0 and reuses the grown blocks.
    cl.model_precache[1].numsurfaces = 1;
    cl.model_precache[1].surfaces = [makeBlockSizedSurface()];
    gl_rsurf.GL_BuildLightmaps();
    assertEqual(r_state.lightmap_count, 1, "blocks in use on the next map");
    assertEqual(
      gl_rsurf.lightmapTextures.length,
      1,
      "textures on the next map",
    );
  } finally {
    cl.model_precache[1] = oldModel;
    cl.model_precache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.GL_BuildLightmaps();
    r_state.r_framecount = oldFrame;
  }
});

Deno.test("grown lightmap blocks upload changed rows and r_fullbright rebuilds", async () => {
  const { r_fullbright } = await import("../src/render/glquake.ts");
  const oldFrame = r_state.r_framecount;
  const oldModel = cl.model_precache[1];
  const oldNext = cl.model_precache[2];
  const oldWorldmodel = cl.worldmodel;
  const oldFullbright = r_fullbright.value;
  const count = gl_rsurf.MAX_LIGHTMAPS + 2;
  const last = count - 1;
  const BW = gl_rsurf.BLOCK_WIDTH;
  const calls = [];
  const fakeRenderer = {
    backend: {
      isWebGLBackend: true,
      copyTextureToTexture(src, dst, region, position) {
        calls.push({
          src,
          dst,
          minY: region.min.y,
          maxY: region.max.y,
          y: position.y,
        });
      },
    },
    initTexture() {},
  };

  try {
    const surfaces = [];
    for (let i = 0; i < count; i++) surfaces.push(makeBlockSizedSurface());
    cl.worldmodel = null;
    cl.model_precache[1] = {
      name: "maps/big.bsp",
      numsurfaces: count,
      surfaces: surfaces,
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.model_precache[2] = null;

    gl_rsurf.GL_BuildLightmaps();
    assertEqual(r_state.lightmap_count, count, "blocks in use");
    const tex = gl_rsurf.lightmapTextures[last];

    // Row upload from a block added after start-up reads that block's own
    // buffer: the unlit surface stores 255 (no light), which converts to 0.
    tex.image.data.fill(7);
    gl_rsurf.R_UploadLightmapRect(
      last,
      { l: 0, t: 120, w: BW, h: 8 },
      fakeRenderer,
    );
    assertEqual(calls.length, 1, "copy calls");
    assertEqual(calls[0].dst, tex, "grown block texture");
    assertEqual(
      calls[0].src.image,
      tex.image,
      "source shares the grown block image",
    );
    assertEqual(calls[0].minY, 120, "region min y");
    assertEqual(calls[0].maxY, 128, "region max y");
    assertEqual(calls[0].y, 120, "destination y");
    assertEqual(rowTouched(tex, 119), false, "row above the rect untouched");
    assertEqual(tex.image.data[(120 * BW) * 4], 0, "surface texel converted");
    assertEqual(tex.image.data[(127 * BW) * 4], 255, "cleared texel converted");

    // r_fullbright rebuilds every surface and must re-send whole blocks,
    // including grown ones (no renderer here, so a full update).
    tex.image.data.fill(7);
    const fullbrightVersion = tex.version;
    r_fullbright.value = 1;
    gl_rsurf.R_BlendLightmaps();
    assertEqual(
      tex.version > fullbrightVersion,
      true,
      "grown block re-uploaded",
    );
    assertEqual(rowTouched(tex, 0), true, "first row converted");
    assertEqual(
      rowTouched(tex, gl_rsurf.BLOCK_HEIGHT - 1),
      true,
      "last row converted (outside the rebuilt surface)",
    );
  } finally {
    r_fullbright.value = oldFullbright;
    gl_rsurf.R_BlendLightmaps(); // restore the module's r_fullbright state
    cl.model_precache[1] = oldModel;
    cl.model_precache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.GL_BuildLightmaps();
    r_state.r_framecount = oldFrame;
  }
});

// gl_rsurf.c DrawGLWaterPoly: SURF_UNDERWATER vertices move by
// 8*sin(other*0.05+realtime)*sin(z*0.05+realtime) in x and y, z unchanged.
Deno.test("underwater world materials warp vertices via TSL positionNode", () => {
  const diffuse = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  diffuse._fullbright = null;
  const lmTex = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );

  const underwater = gl_rsurf.R_CreateWorldMaterial(diffuse, lmTex, true);
  const dry = gl_rsurf.R_CreateWorldMaterial(diffuse, lmTex, false);

  assertEqual(
    underwater.isMeshBasicNodeMaterial,
    true,
    "underwater NodeMaterial",
  );
  assertEqual(dry.isMeshBasicNodeMaterial, true, "dry NodeMaterial");
  assertEqual(
    underwater.positionNode !== null,
    true,
    "underwater sets TSL positionNode",
  );
  assertEqual(dry.positionNode, null, "dry surface has no vertex warp");
  assertEqual(
    underwater.userData.quakeWorld.underwater,
    true,
    "underwater state flag",
  );
  assertEqual(dry.userData.quakeWorld.underwater, false, "dry state flag");

  // no lightmap block: the unlit underwater material still warps
  const basic = gl_rsurf.R_CreateWorldMaterial(diffuse, null, true);
  assertEqual(
    basic.positionNode !== null,
    true,
    "unlit underwater sets positionNode",
  );
});

Deno.test("R_WaterWarpTime wraps realtime without changing the sines", () => {
  const period = Math.PI * 2;
  for (const t of [0, 1.25, period, 1000.5, 86400.123]) {
    const wrapped = gl_rsurf.R_WaterWarpTime(t);
    if (wrapped < 0 || wrapped >= period) {
      throw new Error(
        `R_WaterWarpTime(${t}) = ${wrapped} is outside [0, 2*PI)`,
      );
    }
    const diff = Math.abs(Math.sin(3.7 + wrapped) - Math.sin(3.7 + t));
    if (diff > 1e-9) {
      throw new Error(`sin differs by ${diff} at realtime ${t}`);
    }
  }
});

Deno.test("DrawGLWaterPoly keeps DrawGLPoly's geometry for the shader warp", () => {
  const p = {
    numverts: 4,
    verts: new Float32Array([
      0,
      0,
      0,
      0,
      0,
      0.1,
      0.1,
      64,
      0,
      0,
      1,
      0,
      0.9,
      0.1,
      64,
      64,
      0,
      1,
      1,
      0.9,
      0.9,
      0,
      64,
      0,
      0,
      1,
      0.1,
      0.9,
    ]),
  };
  const normal = [0, 0, 1];
  const water = gl_rsurf.DrawGLWaterPoly(p, normal);
  const plain = gl_rsurf.DrawGLPoly(p, normal);
  for (const name of ["position", "normal", "uv", "uv1"]) {
    const a = water.getAttribute(name).array;
    const b = plain.getAttribute(name).array;
    assertEqual(a.length, b.length, `${name} length`);
    for (let i = 0; i < a.length; i++) {
      assertEqual(a[i], b[i], `${name}[${i}]`);
    }
  }

  assertEqual(gl_rsurf.DrawGLWaterPoly(null, normal), undefined, "no poly");
});

// R_BuildWorldMeshes feeds BatchedMesh a reused scratch geometry per
// triangle count instead of a DrawGLPoly geometry per surface; the vertices
// must stay the same, with SURF_PLANEBACK flipping the normal.
Deno.test("R_WorldSurfaceGeometry matches DrawGLPoly", () => {
  const verts = new Float32Array(5 * 7);
  for (let i = 0; i < verts.length; i++) verts[i] = i * 0.25 - 3;
  const p = { numverts: 5, verts: verts };
  const pn = new Float32Array([0.6, -0.8, 0]);
  const plane = { normal: pn };
  for (const flags of [0, gl_rmain.SURF_PLANEBACK]) {
    const surf = { flags: flags, polys: p, plane: plane };
    const flipped = flags !== 0 ? [-pn[0], -pn[1], -pn[2]] : pn;
    const want = gl_rsurf.DrawGLPoly(p, flipped);
    const got = gl_rsurf.R_WorldSurfaceGeometry({ surf: surf });
    for (const name of ["position", "normal", "uv", "uv1"]) {
      const a = got.getAttribute(name).array;
      const b = want.getAttribute(name).array;
      assertEqual(a.length, b.length, `${name} length (flags ${flags})`);
      for (let i = 0; i < a.length; i++) {
        assertEqual(a[i], b[i], `${name}[${i}] (flags ${flags})`);
      }
    }
  }

  const noPlane = gl_rsurf.R_WorldSurfaceGeometry({
    surf: { flags: 0, polys: p, plane: null },
  });
  assertEqual(noPlane.getAttribute("normal").array[2], 1, "default normal z");
  const again = gl_rsurf.R_WorldSurfaceGeometry({
    surf: { flags: 0, polys: p, plane: plane },
  });
  assertEqual(again, noPlane, "one scratch geometry per triangle count");
});

// gl_rsurf.c DrawGLWaterPoly reads realtime each frame; R_DrawWorld feeds it
// to the TSL uniform.
Deno.test("R_DrawWorld advances the underwater warp time from realtime", async () => {
  const host = await import("../src/core/host.ts");
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = r_state.r_worldentity;
  const oldValue = gl_materials.GL_GetWaterWarpTime();

  try {
    r_state.r_worldentity = { model: null, frame: 0 }; // R_Init's entity_t

    // realtime += 7.25, which stays for the rest of the file; no other test
    // here reads the clock.
    host._Host_FilterTime(7.25);
    const expected = gl_rsurf.R_WaterWarpTime(host_timing.realtime);
    if (expected === oldValue) {
      throw new Error(
        "realtime did not move the warp time; the test proves nothing",
      );
    }

    cl.worldmodel = {
      nodes: [{ contents: -2 }], // CONTENTS_SOLID: nothing to recurse into
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
      numtextures: 0,
      textures: [],
    };
    gl_rsurf.R_DrawWorld();
    assertEqual(
      gl_materials.GL_GetWaterWarpTime(),
      expected,
      "warp time after R_DrawWorld",
    );
  } finally {
    gl_materials.GL_SetWaterWarpTime(oldValue);
    cl.worldmodel = oldWorldmodel;
    r_state.r_worldentity = oldWorldentity;
  }
});

// gl_rsurf.c R_RenderBrushPoly: only SURF_UNDERWATER surfaces take
// DrawGLWaterPoly, so they need batches of their own with the warping material.
Deno.test("underwater surfaces get their own unculled world batches", () => {
  const p = {
    numverts: 3,
    verts: new Float32Array([
      0,
      0,
      0,
      0,
      0,
      0.1,
      0.1,
      64,
      0,
      0,
      1,
      0,
      0.9,
      0.1,
      64,
      64,
      0,
      1,
      1,
      0.9,
      0.9,
    ]),
  };
  const texture = { name: "wbrick1_5", anim_total: 0, gl_texture: { id: 1 } };
  const plane = { normal: new Float32Array([0, 0, 1]) };
  const makeSurf = (flags) => ({
    flags: flags,
    polys: p,
    plane: plane,
    texinfo: { texture: texture },
    lightmaptexturenum: 3,
  });
  const dry = makeSurf(0);
  const wet = makeSurf(gl_rmain.SURF_UNDERWATER);
  const wet2 = makeSurf(gl_rmain.SURF_UNDERWATER);
  const leaf = { contents: -3 };
  const worldmodel = {
    firstmodelsurface: 0,
    nummodelsurfaces: 3,
    numsurfaces: 3,
    surfaces: [dry, wet, wet2],
  };
  const surfaceToLeaves = new Map([[dry, [leaf]], [wet, [leaf]], [wet2, [
    leaf,
  ]]]);

  const groups = [
    ...gl_rsurf.R_CollectWorldBatchGroups(worldmodel, surfaceToLeaves).values(),
  ];
  assertEqual(
    groups.length,
    2,
    "same texture and lightmap split by SURF_UNDERWATER",
  );
  const dryGroup = groups.find((g) => g.underwater === false);
  const wetGroup = groups.find((g) => g.underwater === true);
  assertEqual(dryGroup.surfaceData.length, 1, "dry group surfaces");
  assertEqual(
    dryGroup.surfaceData[0].surf,
    dry,
    "dry group holds the dry surface",
  );
  assertEqual(wetGroup.surfaceData.length, 2, "underwater group surfaces");
  assertEqual(wetGroup.totalVerts, 6, "underwater group vertex count");
  assertEqual(wetGroup.lmNum, 3, "underwater group lightmap");

  const makeBatch = () => ({
    name: "",
    frustumCulled: true,
    perObjectFrustumCulled: true,
    sortObjects: true,
  });
  const dryBatch = makeBatch();
  const wetBatch = makeBatch();
  gl_rsurf.R_InitWorldBatch(dryBatch, dryGroup);
  gl_rsurf.R_InitWorldBatch(wetBatch, wetGroup);
  assertEqual(dryBatch.frustumCulled, true, "dry batch frustum culled");
  assertEqual(
    dryBatch.perObjectFrustumCulled,
    false,
    "dry batch per-object culled",
  );
  assertEqual(dryBatch.sortObjects, false, "dry batch sorted");
  assertEqual(wetBatch.sortObjects, false, "underwater batch sorted");
  assertEqual(wetBatch.frustumCulled, false, "underwater batch frustum culled");
  assertEqual(
    wetBatch.perObjectFrustumCulled,
    false,
    "underwater batch per-object culled",
  );
  assertEqual(
    wetBatch.name,
    "world_wbrick1_5_lm3_underwater",
    "underwater batch name",
  );
});

// Three.js still binds the program and textures of a visible BatchedMesh whose
// instances are all hidden, so a world batch with nothing in the PVS is hidden.
Deno.test("world batches with no instance in the PVS are hidden", () => {
  const makeBatch = () => ({
    visible: true,
    shown: [],
    setVisibleAt(id, v) {
      this.shown[id] = v;
    },
  });
  const a = makeBatch();
  const b = makeBatch();
  const leaf1 = { visframe: 0 };
  const leaf2 = { visframe: 0 };
  const leaf3 = { visframe: 0 };
  const visInfo = [
    { batch: a, batchIndex: 0, instanceId: 0, leaves: [leaf1] },
    { batch: a, batchIndex: 0, instanceId: 1, leaves: [leaf1, leaf2] },
    { batch: b, batchIndex: 1, instanceId: 0, leaves: [leaf3] },
  ];
  const batches = [a, b];
  const counts = new Uint32Array(2);

  // a surface in two leaves counts once when only its second leaf is visible
  leaf2.visframe = 1;
  gl_rsurf.R_SetWorldBatchVisibility(visInfo, batches, counts, 1);
  assertEqual(a.shown[0], false, "frame 1 instance a0");
  assertEqual(a.shown[1], true, "frame 1 instance a1 (second leaf)");
  assertEqual(b.shown[0], false, "frame 1 instance b0");
  assertEqual(counts[0], 1, "frame 1 batch a count");
  assertEqual(a.visible, true, "frame 1 batch a visible");
  assertEqual(b.visible, false, "frame 1 empty batch b hidden");

  // new PVS: a goes empty and b comes back; counts restart from zero
  leaf3.visframe = 2;
  gl_rsurf.R_SetWorldBatchVisibility(visInfo, batches, counts, 2);
  assertEqual(a.visible, false, "frame 2 empty batch a hidden");
  assertEqual(b.visible, true, "frame 2 batch b visible");
  assertEqual(counts[0], 0, "frame 2 batch a count");

  leaf1.visframe = 3;
  gl_rsurf.R_SetWorldBatchVisibility(visInfo, batches, counts, 3);
  assertEqual(a.visible, true, "frame 3 batch a visible again");
  assertEqual(counts[0], 2, "frame 3 batch a count");
  assertEqual(b.visible, false, "frame 3 batch b hidden again");
});

Deno.test("rebuilding lightmaps disposes water geometry no longer in the scene", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldFrame = r_state.r_framecount;
  const surface = {
    flags: gl_rmain.SURF_DRAWTURB | gl_rmain.SURF_DRAWTILED, // unlit (TEX_SPECIAL)
    polys: {
      next: null,
      numverts: 3,
      verts: [[0, 0, 0, 0, 0], [64, 0, 0, 1, 0], [0, 64, 0, 0, 1]],
    },
    texinfo: {
      texture: { anim_total: 0, gl_texture: { id: 987655 } },
    },
  };

  try {
    cl.worldmodel = {
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
    };
    cl.model_precache.fill(null);
    gl_rsurf.GL_BuildLightmaps();

    gl_rsurf.R_DrawSequentialPoly(surface);
    const geometry = surface._waterGeoCache.geometry;
    let disposed = 0;
    geometry.dispose = () => disposed++;

    // Off screen at the map change: R_CleanupWaterMeshes took it out
    const mesh = surface._waterMesh;
    mesh.parent.remove(mesh);
    let materialDisposed = 0;
    mesh.material.dispose = () => materialDisposed++;

    gl_rsurf.GL_BuildLightmaps();
    assertEqual(disposed, 1, "geometry disposed once");
    assertEqual(materialDisposed, 1, "cached water material disposed");
    assertEqual(surface._waterGeoCache, null, "geometry cache dropped");
  } finally {
    gl_rsurf.GL_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.model_precache.splice(0, cl.model_precache.length, ...oldModels);
    r_state.r_framecount = oldFrame;
  }
});

// 6.5: the world's liquids are batched by texture, not one Mesh per surface.
function waterBatchWorld(count, flagsOf) {
  const texture = (name, id) => ({
    name: name,
    anim_total: 0,
    gl_texture: { id: id },
  });
  const textures = [texture("*water1", 880001), texture("*lava1", 880002)];
  const leaf = { contents: -1, visframe: 0 };
  const surfaces = [];
  for (let i = 0; i < count; i++) {
    const tex = textures[i % 2];
    surfaces.push({
      flags: flagsOf(i),
      polys: {
        numverts: 4,
        next: null,
        verts: [
          [0, 0, i, 0, 0],
          [64, 0, i, 64, 0],
          [64, 64, i, 64, 64],
          [0, 64, i, 0, 64],
        ],
      },
      texinfo: { texture: tex, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
      texturemins: [0, 0],
      light_s: 0,
      light_t: 0,
      lightmaptexturenum: 0,
    });
  }
  const worldmodel = {
    firstmodelsurface: 0,
    nummodelsurfaces: count,
    numsurfaces: count,
    surfaces: surfaces,
  };
  const surfaceToLeaves = new Map(surfaces.map((s) => [s, [leaf]]));
  return { worldmodel, surfaceToLeaves, surfaces, leaf };
}

Deno.test("R_CollectWaterBatchGroups groups liquids by texture, skipping the rest", () => {
  const { worldmodel, surfaceToLeaves, surfaces } = waterBatchWorld(
    6,
    (i) => i === 5 ? 0 : gl_rmain.SURF_DRAWTURB | gl_rmain.SURF_DRAWTILED,
  );
  const groups = [
    ...gl_rsurf.R_CollectWaterBatchGroups(worldmodel, surfaceToLeaves).values(),
  ];
  assertEqual(groups.length, 2, "one group a liquid texture");
  const water = groups.find((g) => g.texture.name === "*water1");
  const lava = groups.find((g) => g.texture.name === "*lava1");
  assertEqual(water.surfaceData.length, 3, "water surfaces (0, 2, 4)");
  assertEqual(
    lava.surfaceData.length,
    2,
    "lava surfaces (1, 3); 5 is not turb",
  );
  assertEqual(water.totalVerts, 3 * 2 * 3, "two triangles a quad");
  assertEqual(water.lmNum, -1, "TEX_SPECIAL liquid is an unlit group");
  assertEqual(surfaces[5].polys !== null, true, "sanity");

  // lit liquids split by lightmap block
  const lit = waterBatchWorld(4, () => gl_rmain.SURF_DRAWTURB);
  lit.surfaces[2].lightmaptexturenum = 1;
  lit.surfaces[3].lightmaptexturenum = 1;
  const litGroups = gl_rsurf.R_CollectWaterBatchGroups(
    lit.worldmodel,
    lit.surfaceToLeaves,
  );
  assertEqual(litGroups.size, 4, "two textures by two lightmap blocks");
  for (const g of litGroups.values()) {
    assertEqual(g.lmNum >= 0, true, "lit group has its block");
  }
});

Deno.test("R_WaterSurfaceGeometry uses DrawGLPoly's winding and the unwarped s/t", () => {
  const { surfaces } = waterBatchWorld(
    1,
    () => gl_rmain.SURF_DRAWTURB | gl_rmain.SURF_DRAWTILED,
  );
  const g = gl_rsurf.R_WaterSurfaceGeometry(surfaces[0], false);
  const pos = g.attributes.position.array;
  const uv = g.attributes.uv.array;
  assertEqual(pos.length, 2 * 3 * 3, "two triangles");
  assertEqual(g.attributes.uv1, undefined, "no lightmap coordinates unlit");
  // fan 0, i+2, i+1: (0,0) (64,64) (64,0), then (0,0) (0,64) (64,64)
  const xy = [0, 0, 64, 64, 64, 0, 0, 0, 0, 64, 64, 64];
  for (let i = 0; i < 6; i++) {
    assertEqual(pos[i * 3], xy[i * 2], "x " + i);
    assertEqual(pos[i * 3 + 1], xy[i * 2 + 1], "y " + i);
    assertEqual(uv[i * 2], xy[i * 2], "s " + i);
    assertEqual(uv[i * 2 + 1], xy[i * 2 + 1], "t " + i);
  }
  // front facing for three.js: counter-clockwise seen from +z
  const cross = (pos[3] - pos[0]) * (pos[7] - pos[1]) -
    (pos[4] - pos[1]) * (pos[6] - pos[0]);
  assertEqual(cross < 0, true, "this fan's face looks down, as the poly's");
});

Deno.test("world liquids draw as batches whose material follows the alpha cvars", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.model_precache.slice();
  const oldWaterAlpha = gl_rmain.r_wateralpha.value;
  const oldLavaAlpha = mod_types.r_lavaalpha.value;
  const oldFrame = r_state.r_framecount;
  const { worldmodel, surfaces, leaf } = waterBatchWorld(
    4,
    (i) =>
      SURF_DRAWTURB | gl_rmain.SURF_DRAWTILED |
      (i % 2 === 0 ? SURF_DRAWWATER : mod_types.SURF_DRAWLAVA),
  );
  leaf.firstmarksurface = surfaces;
  leaf.nummarksurfaces = surfaces.length;
  worldmodel.numleafs = 1;
  worldmodel.leafs = [null, leaf];
  // water- and lava-vised, so the alpha cvars apply
  worldmodel.contentstransparent = SURF_DRAWWATER | mod_types.SURF_DRAWLAVA;

  try {
    cl.worldmodel = worldmodel;
    cl.model_precache.fill(null);
    gl_rsurf.GL_BuildLightmaps();
    const batches = gl_rsurf.R_WaterBatchMeshes();
    assertEqual(batches.length, 2, "a batch a liquid texture");
    for (const s of surfaces) assertEqual(s._waterBatched, true, "batched");
    const water = batches.find((b) => b.name === "water_*water1");
    const lava = batches.find((b) => b.name === "water_*lava1");
    assertEqual(water.material.side, THREE.FrontSide, "front faces only");
    assertEqual(water.material.transparent, false, "opaque by default");
    assertEqual(water.parent.name, "quake_water", "not in the hashed group");
    assertEqual(water.sortObjects, false, "no sort");

    gl_rmain.r_wateralpha.value = 0.5;
    mod_types.r_lavaalpha.value = 0.25;
    gl_rsurf.R_UpdateWaterBatches();
    assertEqual(water.material.transparent, true, "r_wateralpha 0.5");
    assertEqual(water.material.opacity, 0.5, "water opacity");
    assertEqual(water.sortObjects, true, "translucent layers sort");
    assertEqual(lava.material.opacity, 0.25, "r_lavaalpha 0.25");
    const translucent = water.material;

    gl_rmain.r_wateralpha.value = 1;
    gl_rsurf.R_UpdateWaterBatches();
    assertEqual(water.material.transparent, false, "r_wateralpha 1");
    assertEqual(water.sortObjects, false, "opaque batch skips the sort");
    gl_rmain.r_wateralpha.value = 0.5;
    gl_rsurf.R_UpdateWaterBatches();
    assertEqual(water.material, translucent, "the cached material is reused");

    // the PVS shows or hides a batch whole
    leaf.visframe = 7;
    gl_rsurf.R_SetWorldBatchVisibility(
      [],
      batches,
      new Uint32Array(batches.length),
      7,
    );
    assertEqual(water.visible, false, "no instance in the PVS");

    // the surface's draw call leaves no Mesh of its own
    gl_rsurf.R_DrawSequentialPoly(surfaces[0]);
    assertEqual(surfaces[0]._waterMesh, undefined, "no per-surface mesh");
  } finally {
    gl_rsurf.GL_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.model_precache.splice(0, cl.model_precache.length, ...oldModels);
    gl_rmain.r_wateralpha.value = oldWaterAlpha;
    mod_types.r_lavaalpha.value = oldLavaAlpha;
    r_state.r_framecount = oldFrame;
  }
});

// QuakeSpasm gl_rmain.c R_CullModelForEntity and R_RotateForEntity, as
// r_brush.c R_DrawBrushModel calls them: the entity's scale poses the model
// and grows or shrinks the box it is culled by.
Deno.test("a brush entity is posed and culled with its scale", () => {
  const model = {
    mins: new Float32Array([0, 0, 0]),
    maxs: new Float32Array([64, 64, 64]),
    radius: 64,
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    surfaces: [],
  };
  const oldFrustum = frustum.map((p) => ({
    normal: Array.from(p.normal),
    dist: p.dist,
    type: p.type,
    signbits: p.signbits,
  }));
  const oldScene = r_state.scene;

  // only what reaches past x = minX is in view
  const viewFrom = (minX) => {
    for (const plane of frustum) {
      plane.normal.set([1, 0, 0]);
      plane.dist = -1e9;
      plane.type = 0; // PLANE_X
      plane.signbits = 0;
    }
    frustum[0].dist = minX;
  };
  const makeEntity = (scale, yaw = 0) => ({
    origin: new Float32Array(3),
    angles: new Float32Array([0, yaw, 0]),
    frame: 0,
    alpha: ENTALPHA_DEFAULT,
    scale,
    model,
  });
  const drawn = (entity) => {
    gl_rsurf.R_DrawBrushModel(entity);
    return entity._brushGroup != null;
  };

  try {
    r_state.scene = new THREE.Scene();

    // a yawed model is culled by its radius: 64, as its maxs here
    for (const yaw of [0, 90]) {
      viewFrom(100);
      assertEqual(
        drawn(makeEntity(ENTSCALE_DEFAULT, yaw)),
        false,
        `yaw ${yaw}: unscaled box is out of view`,
      );
      assertEqual(
        drawn(makeEntity(ENTSCALE_ENCODE(2), yaw)),
        true,
        `yaw ${yaw}: doubled box is in view`,
      );
      viewFrom(40);
      assertEqual(
        drawn(makeEntity(ENTSCALE_ENCODE(0.5), yaw)),
        false,
        `yaw ${yaw}: halved box is out of view`,
      );
    }

    // the other end of the box: only what reaches below x = maxX is in view
    const viewBelow = (maxX) => {
      viewFrom(-1e9);
      frustum[0].normal.set([-1, 0, 0]);
      frustum[0].dist = -maxX;
      frustum[0].type = 3; // PLANE_ANYX
      frustum[0].signbits = 1;
    };
    model.mins[0] = 32;
    viewBelow(24);
    assertEqual(drawn(makeEntity(ENTSCALE_DEFAULT)), false, "mins 32");
    assertEqual(drawn(makeEntity(ENTSCALE_ENCODE(0.5))), true, "mins 16");
    viewBelow(40);
    assertEqual(drawn(makeEntity(ENTSCALE_ENCODE(2))), false, "mins 64");
    viewBelow(-100);
    assertEqual(drawn(makeEntity(ENTSCALE_DEFAULT, 90)), false, "radius 64");
    assertEqual(drawn(makeEntity(ENTSCALE_ENCODE(2), 90)), true, "radius 128");

    viewFrom(-1e8);
    const entity = makeEntity(ENTSCALE_DEFAULT);
    drawn(entity);
    const group = entity._brushGroup;
    assertEqual(group.scale.toArray().join(), "1,1,1", "default scale");

    entity.scale = ENTSCALE_ENCODE(2);
    drawn(entity);
    assertEqual(entity._brushGroup, group, "the group is kept");
    assertEqual(group.scale.toArray().join(), "2,2,2", "scaled");

    entity.scale = ENTSCALE_DEFAULT;
    drawn(entity);
    assertEqual(group.scale.toArray().join(), "1,1,1", "back to 1");
  } finally {
    gl_rsurf.GL_BuildLightmaps(); // drops the brush groups
    r_state.scene = oldScene;
    oldFrustum.forEach((old, i) => {
      frustum[i].normal.set(old.normal);
      frustum[i].dist = old.dist;
      frustum[i].type = old.type;
      frustum[i].signbits = old.signbits;
    });
  }
});
