// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { rState } from "../../src/render/render_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../../src/render/world_surfaces.ts");
const gl_brush = await import("../../src/render/brush_draw.ts");
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { instanceKey } = await import("../../src/render/frontend/instances.ts");
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e) => drawCache(instanceKey(e));
const { drawBrush, fillMaterials, loadBrushModels } = await import(
  "../support/brush_draw.ts"
);
const { textureAnimation, textureAnimationTenths } = await import(
  "../../src/render/frontend/texture_anim.ts"
);
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { BLOCK_BYTES, BLOCK_HEIGHT, BLOCK_WIDTH, LM_DLIGHT } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
const gl_scene_tables = await import("../../src/render/scene_tables.ts");
const { worldFill } = await import("../../src/render/frontend/world_fill.ts");
const { worldMarkLeaves } = await import(
  "../../src/render/frontend/world_vis.ts"
);
const mod_stain = await import("../../src/fx/stain.ts");
const gl_surf_anim = await import("../../src/render/surface_anim.ts");
const gl_polys = await import("../support/gl_polys.ts");
const gl_water = await import("../../src/render/water.ts");
const gl_world_meshes = await import("../../src/render/world_meshes.ts");
const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);
/** rWorldSurfaceGeometry of a lone surface, through the front-end's WorldDesc. */
function surfaceGeometry(surf) {
  surf.texinfo ??= { texture: {} };
  const model = { numsurfaces: 1, surfaces: [surf], numleafs: 0, leafs: null };
  return gl_world_meshes.rWorldSurfaceGeometry(worldDescBuild(model), 0);
}

const glquake = await import("../../src/render/definitions.ts");
const { cl } = await import("../../src/client/session.ts");
const gl_materials = await import("../../src/render/materials.ts");
const THREE = await import("three");
const { SURF_DRAWWATER } = await import(
  "../../src/sim/model/types.ts"
);
const mod_types = await import("../../src/sim/model/types.ts");
const { SURF_DRAWTURB } = mod_types;
const { frustum } = await import("../../src/render/frontend/view_frustum.ts");
const { ENTALPHA_DEFAULT, ENTSCALE_DEFAULT, entScaleEncode } = await import(
  "../../src/sim/limits.ts"
);
const { clFrame, clWorld, TR_BindClient, TR_FillView } = await import(
  "../support/render_bind.ts"
);
const { rTexture, rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
TR_BindClient();

/** The texture a world surface of `base` shows at the record's time. */
const textureAt = (base, frame) =>
  textureAnimation(
    base,
    frame,
    textureAnimationTenths(gl_scene_tables.threeTables.view.time),
  );

function makeFrame(name, animMin, animMax, diffuse) {
  return {
    name: name,
    animTotal: 2,
    animMin,
    animMax,
    animNext: null,
    alternateAnims: null,
    glTexture: rTextureAdd(diffuse),
  };
}

Deno.test("cached world materials advance animated textures", () => {
  const oldTime = cl.time;
  const fullbright = { name: "fullbright" };
  const diffuse0 = { name: "primary 0", _fullbright: null };
  const diffuse1 = { name: "primary 1", _fullbright: fullbright };
  const diffuseA = { name: "alternate 0", _fullbright: null };
  const diffuseB = { name: "alternate 1", _fullbright: null };
  const primary0 = makeFrame("+0", 0, 1, diffuse0);
  const primary1 = makeFrame("+1", 1, 2, diffuse1);
  const alternate0 = makeFrame("+A", 0, 1, diffuseA);
  const alternate1 = makeFrame("+B", 1, 2, diffuseB);

  primary0.animNext = primary1;
  primary1.animNext = primary0;
  alternate0.animNext = alternate1;
  alternate1.animNext = alternate0;
  primary0.alternateAnims = alternate0;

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
    TR_FillView();
    assertEqual(
      textureAt(primary0, 0),
      primary1,
      "primary animation frame",
    );
    assertEqual(
      textureAt(primary0, 1),
      alternate1,
      "alternate animation frame",
    );

    assertEqual(
      gl_surf_anim.rSetAnimatedMaterialDiffuse(
        material,
        rTexture(textureAt(primary0, 0).glTexture),
      ),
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
      gl_surf_anim.rSetAnimatedMaterialDiffuse(
        material,
        rTexture(textureAt(primary0, 0).glTexture),
      ),
      false,
      "unchanged material update",
    );
    assertEqual(material.needsUpdate, false, "unchanged shader state");

    cl.time = 0.01;
    TR_FillView();
    assertEqual(
      gl_surf_anim.rSetAnimatedMaterialDiffuse(
        material,
        rTexture(textureAt(primary0, 0).glTexture),
      ),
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
  }
});

Deno.test("rebuilding lightmaps disposes old Three textures", () => {
  const oldFrame = rState.rFrameCount;
  const textures = gl_lightmap.lightmapTextures;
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

    gl_rsurf.glBuildLightmaps();
    assertEqual(
      gl_lightmap.lightmapTextures,
      textures,
      "lightmap array identity",
    );
    assertEqual(textures.length, 0, "cleared lightmap textures");
    assertEqual(firstDisposals, 1, "first texture disposal count");
    assertEqual(secondDisposals, 1, "second texture disposal count");

    gl_rsurf.glBuildLightmaps();
    assertEqual(firstDisposals, 1, "idempotent first texture disposal");
    assertEqual(secondDisposals, 1, "idempotent second texture disposal");
  } finally {
    textures.length = 0;
    rState.rFrameCount = oldFrame;
  }
});

function makeLightmapTexture() {
  const w = BLOCK_WIDTH;
  const h = BLOCK_HEIGHT;
  return {
    image: { data: new Uint8Array(w * h * 4).fill(7), width: w, height: h },
    needsUpdate: false,
  };
}

Deno.test("lightmap upload sends only the changed rows", () => {
  const textures = gl_lightmap.lightmapDlightTextures;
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

    gl_lightmap.rUploadLightmapRect(
      0,
      { l: 5, t: 10, w: 3, h: 3 },
      fakeRenderer,
    );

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
    assertEqual(c.maxX, BLOCK_WIDTH, "region max x");
    assertEqual(c.minY, 10, "region min y");
    assertEqual(c.maxY, 13, "region max y");
    assertEqual(c.x, 0, "destination x");
    assertEqual(c.y, 10, "destination y");
    assertEqual(tex.needsUpdate, false, "no full re-upload");

    gl_lightmap.rUploadLightmapRect(0, {
      l: BLOCK_WIDTH,
      t: BLOCK_HEIGHT,
      w: 0,
      h: 0,
    }, fakeRenderer);
    assertEqual(calls.length, 1, "empty rect uploads nothing");
  } finally {
    textures.length = 0;
  }
});

Deno.test("lightmap upload without a renderer falls back to a full update", () => {
  const textures = gl_lightmap.lightmapDlightTextures;
  const tex = makeLightmapTexture();

  try {
    textures.length = 0;
    textures.push(tex);

    gl_lightmap.rUploadLightmapRect(0, { l: 0, t: 4, w: 1, h: 1 }, null);
    assertEqual(tex.needsUpdate, true, "needsUpdate set");
  } finally {
    textures.length = 0;
  }
});

Deno.test("lightmap upload on WebGPUBackend uses needsUpdate instead of copyTextureToTexture", () => {
  const textures = gl_lightmap.lightmapDlightTextures;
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

    gl_lightmap.rUploadLightmapRect(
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
  } finally {
    textures.length = 0;
  }
});

// A surface whose lightmap nearly fills a whole block, so each one needs a
// block of its own. Real extents stop at 2000 (126 luxels); this one is
// fabricated at the block's size less 5 luxels.
const FULL_LUXELS = BLOCK_WIDTH - 5;
function makeBlockSizedSurface() {
  return {
    flags: 0,
    numedges: 0,
    firstedge: 0,
    polys: null,
    lmshift: 4,
    extents: new Int16Array([(FULL_LUXELS - 1) * 16, (FULL_LUXELS - 1) * 16]),
    styles: new Uint8Array([255, 255, 255, 255]),
    cachedDlight: false,
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    samples: null,
    lightmaptexturenum: 0,
    lightS: 0,
    lightT: 0,
  };
}

// gl_rsurf.c R_DrawSequentialPoly uploads a changed lightmap block itself
// when gl_texsort is 0 (R_BlendLightmaps returns early then), so dynamic lights
// still show on the world.
Deno.test("gl_texsort 0 still uploads changed lightmaps", async () => {
  const { gl_texsort } = await import("../../src/render/definitions.ts");
  const oldTexsort = gl_texsort.value;
  const oldFrame = rState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;

  try {
    const surf = makeBlockSizedSurface();
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/styles.bsp",
      numsurfaces: 1,
      surfaces: [surf],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.modelPrecache[2] = null;
    gl_rsurf.glBuildLightmaps();
    gl_texsort.value = 0;
    gl_texsort.string = "0";

    const tex = gl_lightmap.lightmapDlightTextures[surf.lightmaptexturenum];
    gl_lightmap.rBlendLightmaps(); // flush anything the build left marked
    tex.image.data.fill(7);
    let version = tex.version;
    gl_lightmap.rBlendLightmaps();
    assertEqual(tex.version, version, "nothing to upload yet");

    // a dynamic light is on the surface this frame
    surf.dlightframe = rState.rFrameCount;
    gl_lightmap_fe.rUpdateSurfaceLightmap(surf, clFrame, rState.rFrameCount);
    gl_lightmap.rBlendLightmaps();
    assertEqual(tex.version > version, true, "changed block uploaded");
    assertEqual(tex.image.data[0], 0, "changed rows written");

    // the upload clears the block's change rect, as C does
    version = tex.version;
    gl_lightmap.rBlendLightmaps();
    assertEqual(tex.version, version, "uploaded once");
  } finally {
    gl_texsort.value = oldTexsort;
    gl_texsort.string = String(oldTexsort);
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.glBuildLightmaps();
    rState.rFrameCount = oldFrame;
  }
});

// A dynamic light uploads the dlight plane alone, and a stain its block's style
// planes, not the dlight plane: the planes the front-end marked in Scene.tables.lightmaps.
Deno.test("a dynamic light uploads the dlight plane; a stain uploads the style planes", () => {
  const oldFrame = rState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const { stainChangedSurfaces } = mod_stain;

  try {
    const surf = Object.assign(makeBlockSizedSurface(), {
      styles: new Uint8Array([0, 255, 255, 255]),
      texinfo: { texture: { name: "wall", animTotal: 0 } },
    });
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/stains.bsp",
      numsurfaces: 1,
      surfaces: [surf],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.modelPrecache[2] = null;
    gl_rsurf.glBuildLightmaps();

    const i = surf.lightmaptexturenum;
    const style = gl_lightmap.lightmapTextures[i];
    const dlight = gl_lightmap.lightmapDlightTextures[i];
    gl_lightmap.rBlendLightmaps(); // flush anything the build left marked
    let styleVersion = style.version;
    let dlightVersion = dlight.version;

    surf.dlightframe = rState.rFrameCount;
    gl_lightmap_fe.rUpdateSurfaceLightmap(surf, clFrame, rState.rFrameCount);
    gl_lightmap.rBlendLightmaps();
    assertEqual(dlight.version > dlightVersion, true, "dlight plane uploaded");
    assertEqual(style.version, styleVersion, "style plane left alone");

    rState.rFrameCount++; // the light has gone
    gl_lightmap_fe.rUpdateSurfaceLightmap(surf, clFrame, rState.rFrameCount);
    gl_lightmap.rBlendLightmaps();
    dlightVersion = dlight.version;
    styleVersion = style.version;

    surf.stain = new Uint8Array(FULL_LUXELS * FULL_LUXELS * 3).fill(128);
    surf.stained = true;
    surf.stainChanged = true;
    stainChangedSurfaces.push(surf);
    gl_lightmap.rBlendLightmaps();
    assertEqual(style.version > styleVersion, true, "style plane uploaded");
    assertEqual(dlight.version, dlightVersion, "dlight plane left alone");
    const changes = gl_scene_tables.threeTables.lightmaps;
    assertEqual(changes.dirty[i], 0, "the upload empties the page's change");
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.glBuildLightmaps();
    rState.rFrameCount = oldFrame;
  }
});

Deno.test("loadWorld's page textures share the front-end's planes, which it marks after the load", () => {
  const oldFrame = rState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;

  try {
    // two styles of coloured light: two style planes
    const surf = Object.assign(makeBlockSizedSurface(), {
      styles: new Uint8Array([0, 1, 255, 255]),
    });
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/planes.bsp",
      litfile: true,
      numsurfaces: 1,
      surfaces: [surf],
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.modelPrecache[2] = null;
    gl_rsurf.glBuildLightmaps();

    const i = surf.lightmaptexturenum;
    const block = gl_lightmap.rBlockLightmap(i);
    assertEqual(gl_lightmap_fe.lightmapPlanes, 2, "the map's style planes");
    assertEqual(block.styles.length, 2, "a texture a style plane");
    assertEqual(gl_lightmap.rLightmapPages(), 1, "the descriptor's pages");
    // written after the load: the textures see it (no copy was taken)
    const at = i * BLOCK_BYTES + 4 * 17;
    const planes = gl_lightmap_fe.lightmapShared;
    planes[1][at] = 77;
    planes[LM_DLIGHT][at] = 99;
    assertEqual(block.styles[1].image.data[4 * 17], 77, "the second plane");
    assertEqual(block.dlight.image.data[4 * 17], 99, "the dlight plane");
    assertEqual(block.styles[0].image.data[4 * 17] !== 77, true, "not plane 0");

    const changes = gl_scene_tables.threeTables.lightmaps;
    assertEqual(changes.dirty[i], 0, "the load leaves the page clean");
    gl_lightmap_fe.rMarkAllLightmapsChanged();
    assertEqual(changes.dirty[i] !== 0, true, "the scene's table is marked");
    gl_lightmap.rBlendLightmaps();
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.glBuildLightmaps();
    rState.rFrameCount = oldFrame;
  }
});

Deno.test("lightmap blocks grow past MAX_LIGHTMAPS at map load", () => {
  const oldFrame = rState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const count = gl_lightmap_fe.MAX_LIGHTMAPS + 6;

  try {
    const surfaces = [];
    for (let i = 0; i < count; i++) surfaces.push(makeBlockSizedSurface());
    surfaces[count - 1].styles[0] = 0;
    surfaces[count - 1].samples = new Uint8Array(FULL_LUXELS * FULL_LUXELS)
      .fill(200);
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/big.bsp",
      numsurfaces: count,
      surfaces: surfaces,
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.modelPrecache[2] = null;

    gl_rsurf.glBuildLightmaps();

    assertEqual(gl_lightmap_fe.lightmapState.count, count, "blocks in use");
    assertEqual(
      gl_lightmap.lightmapTextures.length,
      count,
      "one texture per block",
    );
    const last = surfaces[count - 1];
    assertEqual(last.lightmaptexturenum, count - 1, "last surface block");
    assertEqual(last.lightS, 0, "last surface s");
    assertEqual(last.lightT, 0, "last surface t");

    // The surface's samples are in its own rect of the first style
    // plane; texels outside it stay cleared.
    const data = gl_lightmap.lightmapTextures[count - 1].image.data;
    const BW = BLOCK_WIDTH;
    assertEqual(data[0], 200, "surface texel in the grown block");
    assertEqual(
      data[((FULL_LUXELS - 1) * BW + FULL_LUXELS - 1) * 4],
      200,
      "last surface texel",
    );
    assertEqual(data[FULL_LUXELS * 4], 0, "texel right of the surface");
    assertEqual(data[(FULL_LUXELS * BW) * 4], 0, "texel below the surface");

    // The next map starts again from block 0 and reuses the grown blocks.
    cl.modelPrecache[1].numsurfaces = 1;
    cl.modelPrecache[1].surfaces = [makeBlockSizedSurface()];
    gl_rsurf.glBuildLightmaps();
    assertEqual(
      gl_lightmap_fe.lightmapState.count,
      1,
      "blocks in use on the next map",
    );
    assertEqual(
      gl_lightmap.lightmapTextures.length,
      1,
      "textures on the next map",
    );
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.glBuildLightmaps();
    rState.rFrameCount = oldFrame;
  }
});

Deno.test("grown lightmap blocks upload changed rows, not for r_fullbright", async () => {
  const { r_fullbright } = await import("../../src/render/shared/cvars.ts");
  const oldFrame = rState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const oldFullbright = r_fullbright.value;
  const count = gl_lightmap_fe.MAX_LIGHTMAPS + 2;
  const last = count - 1;
  const BW = BLOCK_WIDTH;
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
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = {
      name: "maps/big.bsp",
      numsurfaces: count,
      surfaces: surfaces,
      vertexes: [],
      edges: [],
      surfedges: [],
    };
    cl.modelPrecache[2] = null;

    gl_rsurf.glBuildLightmaps();
    assertEqual(gl_lightmap_fe.lightmapState.count, count, "blocks in use");
    const tex = gl_lightmap.lightmapDlightTextures[last];

    // Row upload from a block added after start-up reads that block's own
    // buffer.
    gl_lightmap.rUploadLightmapRect(
      last,
      { l: 0, t: BW - 8, w: BW, h: 8 },
      fakeRenderer,
    );
    assertEqual(calls.length, 1, "copy calls");
    assertEqual(calls[0].dst, tex, "grown block texture");
    assertEqual(
      calls[0].src.image,
      tex.image,
      "source shares the grown block image",
    );
    assertEqual(calls[0].minY, BW - 8, "region min y");
    assertEqual(calls[0].maxY, BW, "region max y");
    assertEqual(calls[0].y, BW - 8, "destination y");

    // r_fullbright is a shader uniform: no block is written or sent again
    gl_lightmap.rBlendLightmaps(); // flush anything the build left marked
    const version = tex.version;
    r_fullbright.value = 1;
    gl_lightmap.rBlendLightmaps();
    assertEqual(tex.version, version, "nothing uploaded");
    assertEqual(gl_materials.glGetFullLight() > 0, true, "full light uniform");
  } finally {
    r_fullbright.value = oldFullbright;
    gl_lightmap.rBlendLightmaps(); // restore the module's r_fullbright state
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    gl_rsurf.glBuildLightmaps();
    rState.rFrameCount = oldFrame;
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

  const underwater = gl_world_meshes.rCreateWorldMaterial(
    diffuse,
    lmTex,
    true,
  );
  const dry = gl_world_meshes.rCreateWorldMaterial(diffuse, lmTex, false);

  assertEqual(
    underwater.isMeshBasicNodeMaterial,
    true,
    "underwater NodeMaterial",
  );
  assertEqual(dry.isMeshBasicNodeMaterial, true, "dry NodeMaterial");
  assertEqual(
    underwater.positionNode?.isNode,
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
  const basic = gl_world_meshes.rCreateWorldMaterial(diffuse, null, true);
  assertEqual(
    basic.positionNode?.isNode,
    true,
    "unlit underwater sets positionNode",
  );
});

Deno.test("R_WaterWarpTime wraps realtime without changing the sines", () => {
  const period = Math.PI * 2;
  for (const t of [0, 1.25, period, 1000.5, 86400.123]) {
    const wrapped = gl_surf_anim.rWaterWarpTime(t);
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

// rBuildWorldMeshes feeds BatchedMesh a reused scratch geometry per
// triangle count instead of a drawGLPoly geometry per surface; the vertices
// must stay the same, with SURF_PLANEBACK flipping the normal.
Deno.test("R_WorldSurfaceGeometry matches DrawGLPoly", () => {
  const verts = new Float32Array(5 * 7);
  for (let i = 0; i < verts.length; i++) verts[i] = i * 0.25 - 3;
  const p = { numverts: 5, verts: verts };
  const pn = new Float32Array([0.6, -0.8, 0]);
  const plane = { normal: pn };
  const styles = new Uint8Array([0, 5, 255, 3]);
  for (const flags of [0, mod_types.SURF_PLANEBACK]) {
    const surf = { flags, polys: p, plane, styles };
    const flipped = flags !== 0 ? [-pn[0], -pn[1], -pn[2]] : pn;
    const want = gl_polys.drawGLPoly(p, flipped);
    const got = surfaceGeometry(surf);
    for (const name of ["position", "normal", "uv", "uv1"]) {
      const a = got.getAttribute(name).array;
      const b = want.getAttribute(name).array;
      assertEqual(a.length, b.length, `${name} length (flags ${flags})`);
      for (let i = 0; i < a.length; i++) {
        assertEqual(a[i], b[i], `${name}[${i}] (flags ${flags})`);
      }
    }
    // the surface's styles on every vertex, 255 from the first 255 on
    const lm = got.getAttribute("lmStyles").array;
    assertEqual(lm.length, got.getAttribute("position").count * 4, "lmStyles");
    for (let i = 0; i < lm.length; i++) {
      assertEqual(lm[i], [0, 5, 255, 255][i % 4], `lmStyles[${i}]`);
    }
  }

  const noPlane = surfaceGeometry({ flags: 0, polys: p, plane: null, styles });
  assertEqual(noPlane.getAttribute("normal").array[2], 1, "default normal z");
  const again = surfaceGeometry({ flags: 0, polys: p, plane, styles });
  assertEqual(again, noPlane, "one scratch geometry per triangle count");
});

// gl_rsurf.c DrawGLWaterPoly reads realtime each frame; R_DrawWorld feeds it
// to the TSL uniform.
Deno.test("R_DrawWorld advances the underwater warp time from realtime", async () => {
  await import("../../src/host/startup.ts");
  const { _hostFilterTime } = await import("../../src/host/frame.ts");
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = rState.rWorldEntity;
  const oldValue = gl_materials.glGetWaterWarpTime();
  const { realtime } = hostTiming;

  try {
    rState.rWorldEntity = { model: null, frame: 0 }; // rInit's Entity

    _hostFilterTime(7.25); // realtime += 7.25
    const expected = gl_surf_anim.rWaterWarpTime(hostTiming.realtime);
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
    TR_FillView(); // the record's clock, from realtime
    gl_rsurf.rDrawWorld();
    assertEqual(
      gl_materials.glGetWaterWarpTime(),
      expected,
      "warp time after R_DrawWorld",
    );
  } finally {
    gl_materials.glSetWaterWarpTime(oldValue);
    hostTiming.realtime = realtime;
    cl.worldmodel = oldWorldmodel;
    rState.rWorldEntity = oldWorldentity;
  }
});

Deno.test("R_DrawWorld shows the batches once for each change of the marks", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    cl.worldmodel = waterBatchWorld(2, () =>
      SURF_DRAWTURB | mod_types.SURF_DRAWTILED).worldmodel;
    cl.modelPrecache.fill(null);
    gl_rsurf.glBuildLightmaps();
    const { surfaceVisible } = gl_scene_tables.threeTables.world;
    const [water] = gl_water.rWaterBatchMeshes();

    for (const shown of [0, 1]) {
      surfaceVisible.fill(shown);
      gl_scene_tables.threeTables.world.visibleChanged = true;
      gl_rsurf.rDrawWorld();
      assertEqual(water.visible, shown === 1, `marks of ${shown}`);
      assertEqual(
        gl_scene_tables.threeTables.world.visibleChanged,
        false,
        "shown",
      );
    }
    surfaceVisible.fill(0); // no change said
    gl_rsurf.rDrawWorld();
    assertEqual(water.visible, true, "the batches are left alone");
  } finally {
    gl_rsurf.glBuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
  }
});

// The world's walk sorts front to back from modelorg, the view's eye
Deno.test("the world's fill walks from the view record's origin", async () => {
  const { modelorg } = await import(
    "../../src/render/frontend/view_frustum.ts"
  );
  const view = gl_scene_tables.threeTables.view;
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = rState.rWorldEntity;
  const oldOrigin = Float32Array.from(view.origin);
  try {
    rState.rWorldEntity = { model: null, frame: 0 }; // rInit's Entity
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
    view.origin.set([96, -48, 24]);
    worldFill(
      { tables: gl_scene_tables.threeTables },
      rState,
      clFrame,
      clWorld,
    );
    assertEqual(Array.from(modelorg).join(), "96,-48,24", "modelorg");
  } finally {
    view.origin.set(oldOrigin);
    cl.worldmodel = oldWorldmodel;
    rState.rWorldEntity = oldWorldentity;
  }
});

// A mirror surface keeps a geometry of its own (mirror_chain.ts), built from
// the WorldDesc: drawGLPoly's, with its plane's normal flipped for PLANEBACK.
Deno.test("a world mirror's geometry matches drawGLPoly", () => {
  const verts = new Float32Array(4 * 7);
  for (let i = 0; i < verts.length; i++) verts[i] = (i * 7) % 13 + i * 0.25;
  const p = { numverts: 4, verts, next: null, chain: null };
  const plane = { normal: new Float32Array([0, 0.6, 0.8]) };
  const surf = {
    flags: mod_types.SURF_PLANEBACK,
    polys: p,
    plane,
    texinfo: {
      texture: {
        name: "window02_1",
        animTotal: 0,
        glTexture: rTextureAdd({ id: 1 }),
      },
    },
    lightmaptexturenum: 0,
    styles: new Uint8Array([0, 255, 255, 255]),
  };
  const leaf = { contents: -1, firstmarksurface: [surf], nummarksurfaces: 1 };
  const worldmodel = {
    firstmodelsurface: 0,
    nummodelsurfaces: 1,
    numsurfaces: 1,
    surfaces: [surf],
    numleafs: 1,
    leafs: [null, leaf],
  };
  const [group] = gl_world_meshes.rCollectWorldBatchGroups(
    worldDescBuild(worldmodel),
  ).values();
  const got = group.surfaceData[0].mirrorGeom;
  const want = gl_polys.drawGLPoly(p, new Float32Array([-0, -0.6, -0.8]));
  for (const name of ["position", "normal", "uv", "uv1"]) {
    assertEqual(
      Array.from(got.attributes[name].array).join(),
      Array.from(want.attributes[name].array).join(),
      name,
    );
  }
});

// gl_rsurf.c R_RenderBrushPoly: only SURF_UNDERWATER surfaces take
// drawGLWaterPoly, so they need batches of their own with the warping material.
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
  const texture = {
    name: "wbrick1_5",
    animTotal: 0,
    glTexture: rTextureAdd({ id: 1 }),
  };
  const plane = { normal: new Float32Array([0, 0, 1]) };
  const makeSurf = (flags) => ({
    flags: flags,
    polys: p,
    plane: plane,
    texinfo: { texture: texture },
    lightmaptexturenum: 3,
    styles: new Uint8Array([0, 255, 255, 255]),
  });
  const dry = makeSurf(0);
  const wet = makeSurf(mod_types.SURF_UNDERWATER);
  const wet2 = makeSurf(mod_types.SURF_UNDERWATER);
  // in no leaf (a brush model's), a sky and a liquid: none is world-batched
  const loose = makeSurf(0);
  const sky = {
    ...makeSurf(mod_types.SURF_DRAWSKY),
    polys: { ...p, next: null },
  };
  const lava = {
    ...makeSurf(mod_types.SURF_DRAWTURB),
    polys: { ...p, next: null },
    texinfo: { texture: texture, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [0, 0],
    lightS: 0,
    lightT: 0,
  };
  // a texture with no GPU texture behind its handle: nothing to draw with
  const unloaded = {
    ...makeSurf(0),
    texinfo: { texture: { name: "gone", animTotal: 0, glTexture: -1 } },
  };
  const leaf = {
    contents: -3,
    firstmarksurface: [dry, wet, wet2, sky, lava, unloaded],
    nummarksurfaces: 6,
  };
  const worldmodel = {
    firstmodelsurface: 0,
    nummodelsurfaces: 7,
    numsurfaces: 7,
    surfaces: [dry, wet, wet2, loose, sky, lava, unloaded],
    numleafs: 1,
    leafs: [null, leaf],
  };

  const groups = [
    ...gl_world_meshes.rCollectWorldBatchGroups(worldDescBuild(worldmodel))
      .values(),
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
    dryGroup.surfaceData[0].surface,
    0,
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
  gl_world_meshes.rInitWorldBatch(dryBatch, "wbrick1_5", dryGroup);
  gl_world_meshes.rInitWorldBatch(wetBatch, "wbrick1_5", wetGroup);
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
  // surfaceVisible's bytes (frontend/world_vis.ts) for surfaces 0..2
  const visInfo = [
    { batch: a, batchIndex: 0, instanceId: 0, surface: 0 },
    { batch: a, batchIndex: 0, instanceId: 1, surface: 1 },
    { batch: b, batchIndex: 1, instanceId: 0, surface: 2 },
  ];
  const batches = [a, b];
  const counts = new Uint32Array(2);
  const shown = new Uint8Array(3);

  shown.set([0, 1, 0]);
  gl_world_meshes.rSetWorldBatchVisibility(visInfo, batches, counts, shown);
  assertEqual(a.shown[0], false, "frame 1 instance a0");
  assertEqual(a.shown[1], true, "frame 1 instance a1");
  assertEqual(b.shown[0], false, "frame 1 instance b0");
  assertEqual(counts[0], 1, "frame 1 batch a count");
  assertEqual(a.visible, true, "frame 1 batch a visible");
  assertEqual(b.visible, false, "frame 1 empty batch b hidden");

  // new PVS: a goes empty and b comes back; counts restart from zero
  shown.set([0, 0, 1]);
  gl_world_meshes.rSetWorldBatchVisibility(visInfo, batches, counts, shown);
  assertEqual(a.visible, false, "frame 2 empty batch a hidden");
  assertEqual(b.visible, true, "frame 2 batch b visible");
  assertEqual(counts[0], 0, "frame 2 batch a count");

  shown.set([1, 1, 0]);
  gl_world_meshes.rSetWorldBatchVisibility(visInfo, batches, counts, shown);
  assertEqual(a.visible, true, "frame 3 batch a visible again");
  assertEqual(counts[0], 2, "frame 3 batch a count");
  assertEqual(b.visible, false, "frame 3 batch b hidden again");
});

Deno.test("rebuilding lightmaps disposes sky geometry no longer in the scene", async () => {
  const gl_sky_chain = await import("../../src/render/sky_chain.ts");
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldFrame = rState.rFrameCount;
  const { _skySurfaces } = await import("../../src/render/surface_state.ts");
  const layer = () => ({
    geometry: gl_sky_chain.rSkyGeometry(
      new Float32Array([0, 0, 0, 64, 0, 0, 0, 64, 0]),
    ),
    vertexCount: 3,
  });
  const surface = { _skyGeoCache: layer(), _skyGeoCache2: layer() };

  try {
    cl.worldmodel = {
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
    };
    cl.modelPrecache.fill(null);
    gl_rsurf.glBuildLightmaps();

    _skySurfaces.add(surface);
    gl_sky_chain.rDrawSkySurfaces([surface], 1);
    const geometry = surface._skyGeoCache.geometry;
    let disposed = 0;
    geometry.dispose = () => disposed++;

    // Off screen at the map change: rCleanupSkyMeshes took it out
    const mesh = surface._skyMesh;
    mesh.parent.remove(mesh);
    let materialDisposed = 0;
    mesh.material.dispose = () => materialDisposed++;

    gl_rsurf.glBuildLightmaps();
    assertEqual(disposed, 1, "geometry disposed once");
    assertEqual(materialDisposed, 1, "cached sky material disposed");
    assertEqual(surface._skyGeoCache, null, "geometry cache dropped");
  } finally {
    gl_rsurf.glBuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    rState.rFrameCount = oldFrame;
  }
});

// 6.5: the world's liquids are batched by texture, not one Mesh per surface.
function waterBatchWorld(count, flagsOf) {
  const texture = (name, id) => ({
    name: name,
    animTotal: 0,
    glTexture: rTextureAdd({ id: id }),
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
      lightS: 0,
      lightT: 0,
      lightmaptexturenum: 0,
      styles: new Uint8Array([0, 255, 255, 255]),
    });
  }
  leaf.firstmarksurface = surfaces;
  leaf.nummarksurfaces = count;
  const worldmodel = {
    firstmodelsurface: 0,
    nummodelsurfaces: count,
    numsurfaces: count,
    surfaces: surfaces,
    numleafs: 1,
    leafs: [null, leaf],
  };
  return { worldmodel, surfaces, leaf };
}

Deno.test("R_CollectWaterBatchGroups groups liquids by texture, skipping the rest", () => {
  const { worldmodel, surfaces } = waterBatchWorld(
    6,
    (i) => i === 5 ? 0 : mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWTILED,
  );
  // surface 4 is in no leaf (a brush model's): the PVS never shows it
  const leaf = worldmodel.leafs[1];
  leaf.firstmarksurface = surfaces.filter((_, i) => i !== 4);
  leaf.nummarksurfaces = 5;
  let desc = worldDescBuild(worldmodel);
  const materialName = (g) => desc.materialName[g.material];
  const groups = [...gl_water.rCollectWaterBatchGroups(desc).values()];
  assertEqual(groups.length, 2, "one group a liquid texture");
  const water = groups.find((g) => materialName(g) === "*water1");
  const lava = groups.find((g) => materialName(g) === "*lava1");
  assertEqual(
    water.surfaceData.length,
    2,
    "water surfaces (0, 2; 4 in no leaf)",
  );
  assertEqual(
    lava.surfaceData.length,
    2,
    "lava surfaces (1, 3); 5 is not turb",
  );
  assertEqual(water.totalVerts, 2 * 2 * 3, "two triangles a quad");
  assertEqual(water.lmNum, -1, "TEX_SPECIAL liquid is an unlit group");

  // a group's surfaces in the order of the first leaf that lists them,
  // then by number (WorldSurfaceData.order)
  const ordered = waterBatchWorld(
    6,
    () => mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWTILED,
  );
  const [s0, , s2, , s4] = ordered.surfaces;
  const leaf2 = { contents: -1, firstmarksurface: [s0], nummarksurfaces: 1 };
  ordered.worldmodel.leafs[1].firstmarksurface = [s4, s2];
  ordered.worldmodel.leafs[1].nummarksurfaces = 2;
  ordered.worldmodel.leafs.push(leaf2);
  ordered.worldmodel.numleafs = 2;
  desc = worldDescBuild(ordered.worldmodel);
  const orderedWater = [
    ...gl_water.rCollectWaterBatchGroups(desc).values(),
  ].find((g) => materialName(g) === "*water1");
  assertEqual(
    orderedWater.surfaceData.map((d) => d.surface).join(),
    "2,4,0",
    "leaf 1's (2, 4) before leaf 2's (0)",
  );
  assertEqual(surfaces[5].polys !== null, true, "sanity");

  // lit liquids split by lightmap block
  const lit = waterBatchWorld(4, () => mod_types.SURF_DRAWTURB);
  lit.surfaces[2].lightmaptexturenum = 1;
  lit.surfaces[3].lightmaptexturenum = 1;
  const litGroups = gl_water.rCollectWaterBatchGroups(
    worldDescBuild(lit.worldmodel),
  );
  assertEqual(litGroups.size, 4, "two textures by two lightmap blocks");
  for (const g of litGroups.values()) {
    assertEqual(g.lmNum >= 0, true, "lit group has its block");
  }
});

Deno.test("a world liquid's geometry uses DrawGLPoly's winding and the unwarped s/t", () => {
  const { worldmodel } = waterBatchWorld(
    1,
    () => mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWTILED,
  );
  const g = gl_water.rWorldWaterGeometry(
    worldDescBuild(worldmodel),
    0,
    false,
  );
  const pos = g.attributes.position.array;
  const uv = g.attributes.uv.array;
  assertEqual(pos.length, 2 * 3 * 3, "two triangles");
  assertEqual(g.attributes.uv1, undefined, "no lightmap coordinates unlit");
  // BatchedMesh's shader transforms the normal, and warns without one
  assertEqual(g.attributes.normal.array.length, pos.length, "normals");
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

Deno.test("a world liquid's geometry from the WorldDesc is its warp polygons'", () => {
  for (
    const flags of [
      mod_types.SURF_DRAWTURB,
      mod_types.SURF_DRAWTURB | mod_types.SURF_DRAWTILED,
    ]
  ) {
    const { worldmodel, surfaces } = waterBatchWorld(2, () => flags);
    surfaces[1].lightS = 3;
    surfaces[1].lightT = 5;
    surfaces[1].styles = new Uint8Array([2, 7, 255, 255]);
    const lit = (flags & mod_types.SURF_DRAWTILED) === 0;
    const desc = worldDescBuild(worldmodel);
    const names = lit ?
      ["position", "uv", "uv1", "lmStyles"] :
      ["position", "uv"];
    const fromDesc = gl_water.rWorldWaterGeometry(desc, 1, lit);
    const got = names.map((n) =>
      Array.from(fromDesc.attributes[n].array).join()
    );
    const fromPolys = gl_polys.waterSurfaceGeometry(surfaces[1], lit);
    const want = names.map((n) =>
      Array.from(fromPolys.attributes[n].array).join()
    );
    for (let i = 0; i < names.length; i++) {
      assertEqual(got[i], want[i], names[i] + (lit ? " lit" : " tiled"));
    }
  }
});

Deno.test("world liquids draw as batches whose material follows the alpha cvars", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldWaterAlpha = glquake.r_wateralpha.value;
  const oldLavaAlpha = mod_types.r_lavaalpha.value;
  const oldFrame = rState.rFrameCount;
  const { worldmodel, surfaces, leaf } = waterBatchWorld(
    4,
    (i) =>
      SURF_DRAWTURB | mod_types.SURF_DRAWTILED |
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
    cl.modelPrecache.fill(null);
    gl_rsurf.glBuildLightmaps();
    const batches = gl_water.rWaterBatchMeshes();
    assertEqual(batches.length, 2, "a batch a liquid texture");
    const water = batches.find((b) => b.name === "water_*water1");
    const lava = batches.find((b) => b.name === "water_*lava1");
    assertEqual(water.material.side, THREE.FrontSide, "front faces only");
    assertEqual(water.material.transparent, false, "opaque by default");
    assertEqual(water.parent.name, "quake_water", "not in the hashed group");
    assertEqual(water.sortObjects, false, "no sort");

    glquake.r_wateralpha.value = 0.5;
    mod_types.r_lavaalpha.value = 0.25;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material.transparent, true, "r_wateralpha 0.5");
    assertEqual(water.material.opacity, 0.5, "water opacity");
    assertEqual(water.sortObjects, true, "translucent layers sort");
    assertEqual(lava.material.opacity, 0.25, "r_lavaalpha 0.25");
    const translucent = water.material;

    glquake.r_wateralpha.value = 1;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material.transparent, false, "r_wateralpha 1");
    assertEqual(water.sortObjects, false, "opaque batch skips the sort");
    glquake.r_wateralpha.value = 0.5;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material, translucent, "the cached material is reused");
    glquake.r_wateralpha.value = 0.625;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material, translucent, "for another alpha too");
    assertEqual(water.material.opacity, 0.625, "which it takes");

    // the PVS shows or hides a batch whole
    leaf.visframe = 7;
    gl_world_meshes.rSetWorldBatchVisibility(
      [],
      batches,
      new Uint32Array(batches.length),
      7,
    );
    assertEqual(water.visible, false, "no instance in the PVS");
  } finally {
    gl_rsurf.glBuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    glquake.r_wateralpha.value = oldWaterAlpha;
    mod_types.r_lavaalpha.value = oldLavaAlpha;
    rState.rFrameCount = oldFrame;
  }
});

// QuakeSpasm gl_rmain.c R_RotateForEntity, as r_brush.c R_DrawBrushModel calls
// it. What the scale does to culling is in frontend/brush_entity_test.ts.
Deno.test("a brush entity is posed with its scale", () => {
  const model = {
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    surfaces: [],
  };
  const entity = {
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    frame: 0,
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model,
  };
  const oldScene = rState.scene;

  try {
    rState.scene = new THREE.Scene();
    const cache = brushCache(entity);
    loadBrushModels();
    drawBrush(entity, cache);
    const group = cache.brushGroup;
    assertEqual(group.scale.toArray().join(), "1,1,1", "default scale");

    entity.scale = entScaleEncode(2);
    drawBrush(entity, cache);
    assertEqual(cache.brushGroup, group, "the group is kept");
    assertEqual(group.scale.toArray().join(), "2,2,2", "scaled");

    entity.scale = ENTSCALE_DEFAULT;
    drawBrush(entity, cache);
    assertEqual(group.scale.toArray().join(), "1,1,1", "back to 1");
  } finally {
    gl_rsurf.glBuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
  }
});

Deno.test("rDrawBrushModel poses the group by the row", () => {
  const entity = {
    origin: new Float32Array([1, 2, 3]),
    angles: new Float32Array([0, 90, 0]),
    frame: 0,
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model: { firstmodelsurface: 0, nummodelsurfaces: 0, surfaces: [] },
  };
  const oldScene = rState.scene;
  try {
    rState.scene = new THREE.Scene();
    const cache = brushCache(entity);
    loadBrushModels();
    drawBrush(entity, cache);
    const group = cache.brushGroup;
    assertEqual(group.position.toArray().join(), "1,2,3", "origin");
    group.updateMatrix();
    const x = new THREE.Vector3(1, 0, 0).transformDirection(group.matrix);
    assertNear(x.y, 1, 1e-6, "a yaw of 90 turns x to y");

    entity.angles.set([30, 0, 20]);
    drawBrush(entity, cache);
    group.updateMatrix();
    x.set(1, 0, 0).transformDirection(group.matrix);
    assertNear(x.z, -0.5, 1e-6, "a brush's pitch turns x down");
    const y = new THREE.Vector3(0, 1, 0).transformDirection(group.matrix);
    const deg = Math.PI / 180;
    assertNear(y.z, Math.cos(30 * deg) * Math.sin(20 * deg), 1e-6, "roll");
  } finally {
    gl_rsurf.glBuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
  }
});

Deno.test("an inline model's entities share its loadWorld geometry, freed only at clearWorld", async () => {
  const brushMeshes = await import("../../src/render/brush_meshes.ts");
  const texture = {
    name: "door",
    animTotal: 0,
    glTexture: rTextureAdd({ id: 880101 }),
    alternateAnims: {
      name: "+adoor",
      animTotal: 0,
      glTexture: rTextureAdd({ id: 880102 }),
    },
  };
  const poly = (base) => {
    const verts = new Float32Array(4 * mod_types.VERTEXSIZE);
    for (let i = 0; i < verts.length; i++) verts[i] = base + i;
    return { numverts: 4, verts, next: null, flags: 0, chain: null };
  };
  const surf = (page, base) => ({
    flags: 0,
    polys: poly(base),
    plane: { normal: new Float32Array([0, 0, 1]) },
    texinfo: { texture, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [0, 0],
    extents: [0, 0],
    lightS: 0,
    lightT: 0,
    lightmaptexturenum: page,
    styles: new Uint8Array([0, 255, 255, 255]),
    cached_light: new Float32Array(4),
    dlightframe: 0,
    dlightbits: new Uint32Array(4),
  });
  const surfaces = [surf(0, 0), surf(0, 10), surf(1, 20)];
  const worldmodel = {
    numsurfaces: 3,
    surfaces,
    numleafs: 0,
    leafs: [null],
    numsubmodels: 2,
    submodels: [{ firstface: 0, numfaces: 1 }, { firstface: 1, numfaces: 2 }],
  };
  const model = {
    mins: new Float32Array([0, 0, 0]),
    maxs: new Float32Array([64, 64, 64]),
    radius: 64,
    firstmodelsurface: 1,
    nummodelsurfaces: 2,
    surfaces,
    nodes: [{}],
    hulls: [{ firstclipnode: 0 }],
  };
  const makeEntity = () => ({
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    frame: 0,
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model,
  });
  const oldFrustum = frustum.map((p) => ({
    dist: p.dist,
    normal: Array.from(p.normal),
  }));
  const oldScene = rState.scene;
  const lightmaps = gl_lightmap.lightmapTextures;
  const oldLightmaps = lightmaps.slice();
  const used = gl_lightmap.lightmapGpuUsed;
  const oldUsed = used.slice();
  try {
    rState.scene = new THREE.Scene();
    for (const plane of frustum) {
      plane.normal.set([1, 0, 0]);
      plane.dist = -1e9;
    }
    lightmaps[0] = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    lightmaps[1] = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    used[0] = 0;
    used[1] = 0;
    const desc = worldDescBuild(worldmodel);
    gl_scene_tables.rSceneAddMaterials(0, desc.materialFrames);
    brushMeshes.rBuildBrushModelMeshes(desc);
    loadBrushModels();
    const shared = brushMeshes.rBrushModelMeshes(1).solid
      .map((g) => g.geometry);
    assertEqual(shared.length, 2, "a geometry a page");
    const disposed = shared.map(() => 0);
    shared.forEach((g, i) => (g.dispose = () => disposed[i]++));

    const a = makeEntity();
    const b = makeEntity();
    drawBrush(a, brushCache(a));
    drawBrush(b, brushCache(b));
    const meshesOf = (e) =>
      brushCache(e).brushGroup.children.map((c) => c.geometry);
    assertEqual(meshesOf(a)[0], shared[0], "a draws the table's geometry");
    assertEqual(meshesOf(b)[1], shared[1], "so does b");
    assertEqual(used.slice(0, 2).join(), "1,1", "the draw marks its pages");

    gl_brush.rReleaseBrushCache(brushCache(a));
    const shown = () =>
      brushCache(b).brushGroup.children[0].material.userData.quakeWorld
        .diffuseTexNode.value.id;
    assertEqual(shown(), 880101, "frame 0 shows the texture itself");
    b.frame = 1; // rebuilds b's group
    drawBrush(b, brushCache(b));
    assertEqual(shown(), 880102, "frame 1 its alternate");
    assertEqual(meshesOf(b)[0], shared[0], "b's new group shares it too");
    assertEqual(disposed.join(), "0,0", "an entity's release keeps it");

    brushMeshes.rDisposeBrushModelMeshes();
    assertEqual(disposed.join(), "1,1", "clearWorld frees each once");
  } finally {
    brushMeshes.rDisposeBrushModelMeshes();
    gl_rsurf.glBuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
    lightmaps.splice(0, lightmaps.length, ...oldLightmaps);
    used.splice(0, used.length, ...oldUsed);
    oldFrustum.forEach((old, i) => {
      frustum[i].normal.set(old.normal);
      frustum[i].dist = old.dist;
    });
  }
});

Deno.test("glBuildLightmaps loads an external brush model's rows after the world's", async () => {
  await import("../support/model_bind.ts"); // the model cache's file loader
  const model_mod = await import("../../src/sim/model/load.ts");
  const { comAddPack } = await import("../../src/fs/game_files.ts");
  const { writeMap, smallMap } = await import(
    "../../tools/formats/synthetic_bsp.js"
  );
  const brushMeshes = await import("../../src/render/brush_meshes.ts");
  const { worldDescFirstRow } = await import(
    "../../src/render/frontend/world_desc.ts"
  );
  const { brushModelFirstRow } = await import(
    "../../src/render/frontend/brush_models.ts"
  );
  const load = (name) => {
    const map = smallMap();
    map.texinfo = 1;
    map.textures = [{ name: "wall", flags: 0 }];
    for (const face of map.faces) face.texinfo = 0;
    const bytes = writeMap(false, map);
    comAddPack({
      files: [{ name, filepos: 0, filelen: bytes.length }],
      data: new Uint8Array(bytes).buffer,
    });
    return model_mod.modForName(name, true);
  };
  const world = load("maps/__ext_world.bsp");
  const box = load("maps/__ext_b_box.bsp");
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    cl.worldmodel = world;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = box;
    gl_rsurf.glBuildLightmaps();
    assertEqual(worldDescFirstRow(box), world.numsurfaces, "after the world's");
    const groups = brushMeshes.rBrushModelMeshes(
      worldDescFirstRow(box),
    )?.solid ?? [];
    assertEqual(groups.length > 0, true, "its geometry");
    assertEqual(
      box.surfaces.slice(0, box.numsurfaces).every((s) => s.polys === null),
      true,
      "its polygons freed",
    );

    // one first drawn during the map: its materials go after the map's
    const late = load("maps/__ext_b_late.bsp");
    const texture = late.textures.find((t) => t?.name === "wall");
    texture.name = "lateButton";
    texture.glTexture = rTextureAdd({ id: 880103 });
    texture.alternateAnims = {
      ...texture,
      name: "+alate",
      glTexture: rTextureAdd({ id: 880104 }),
      alternateAnims: null,
    };
    const row = brushModelFirstRow(late);
    assertEqual(row, world.numsurfaces + box.numsurfaces, "after the box's");
    const [group] = brushMeshes.rBrushModelMeshes(row).solid;
    assertEqual(group.animated, true, "its other state");
    assertEqual(
      gl_scene_tables.threeTables.materials.texture[group.material],
      texture.glTexture,
      "its first frame",
    );

    // no map: no rows
    cl.worldmodel = null;
    gl_rsurf.glBuildLightmaps();
    assertEqual(brushModelFirstRow(late), -1);
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    gl_rsurf.glBuildLightmaps();
  }
});

Deno.test("R_MarkLeaves marks the fat PVS of the eye in a leaf with a liquid surface", async () => {
  const { rOrigin } = await import("../../src/render/frontend/refdef.ts");
  const { MLeaf, MNode, MPlane } = mod_types;
  const bsp = await import("../../src/sim/model/bspfile.ts");

  // a plane at z = 0, water below (leaf 1, its PVS sees itself) and air above
  // (leaf 2, sees itself): neither leaf's PVS sees the other, as in a map not
  // vised for transparent water
  const water = new MLeaf();
  water.contents = bsp.CONTENTS_WATER;
  water.compressedVis = new Uint8Array([0x01]);
  water.compressedVisOffset = 0;
  water.firstmarksurface = [{ flags: SURF_DRAWTURB }];
  water.nummarksurfaces = 1;
  const air = new MLeaf();
  air.contents = bsp.CONTENTS_EMPTY;
  air.compressedVis = new Uint8Array([0x02]);
  air.compressedVisOffset = 0;
  const solid = new MLeaf();
  solid.contents = bsp.CONTENTS_SOLID;
  const plane = new MPlane();
  plane.normal[2] = 1;
  plane.dist = 0;
  const node = new MNode();
  node.plane = plane;
  node.contents = 0;
  node.children = [air, water];
  water.parent = node;
  air.parent = node;
  const world = {
    numleafs: 2,
    leafs: [solid, water, air],
    nodes: [node],
    surfaces: water.firstmarksurface,
    numsurfaces: 1,
  };
  const visible = new Uint8Array(1);
  const mark = () => worldMarkLeaves(world, rState, rOrigin, false, visible);

  const oldLeaf = rState.rViewLeaf;
  const oldOld = rState.rOldViewLeaf;
  const oldOrigin = Array.from(rOrigin);
  const marked = (leaf) => leaf.visframe === rState.rVisFrameCount;
  try {
    rState.rViewLeaf = water;
    rState.rOldViewLeaf = null;

    // 3 units under the surface: the air above is within 8 units
    rOrigin.set([0, 0, -3]);
    mark();
    assertEqual(marked(water), true, "the eye's leaf");
    assertEqual(marked(air), true, "the leaf across the surface");

    // 20 units under: only the eye's leaf (and the same leaf marks no more)
    rOrigin.set([0, 0, -20]);
    mark();
    assertEqual(marked(water), true, "the eye's leaf, deep");
    assertEqual(marked(air), false, "no air leaf beyond 8 units");

    // the same fat PVS in the same leaf is not marked again, however the eye
    // moved inside it; a changed one is
    const count = rState.rVisFrameCount;
    mark();
    assertEqual(rState.rVisFrameCount, count, "same origin: not marked again");
    rOrigin.set([0, 0, -25]);
    mark();
    assertEqual(rState.rVisFrameCount, count, "moved, same PVS: not again");
    rOrigin.set([0, 0, -3]);
    mark();
    assertEqual(rState.rVisFrameCount, count + 1, "a changed PVS marks again");
    assertEqual(marked(air), true, "and sees the air");

    // a leaf with no liquid surface keeps its own PVS, whatever the origin
    const plain = new MLeaf();
    plain.contents = bsp.CONTENTS_WATER;
    plain.compressedVis = water.compressedVis;
    plain.compressedVisOffset = 0;
    plain.parent = node;
    world.leafs[1] = plain;
    rState.rViewLeaf = plain;
    rState.rOldViewLeaf = null;
    rOrigin.set([0, 0, -3]);
    mark();
    assertEqual(marked(air), false, "the leaf's own PVS");
  } finally {
    rState.rViewLeaf = oldLeaf;
    rState.rOldViewLeaf = oldOld;
    rOrigin.set(oldOrigin);
  }
});

Deno.test("r_drawworld 0 hides the world in single player only", () => {
  assertEqual(gl_rsurf.rDrawWorldCheatSafe(1, 1), true);
  assertEqual(gl_rsurf.rDrawWorldCheatSafe(0, 1), false);
  // a multiplayer game ignores it, as QuakeSpasm's R_SetupView does
  assertEqual(gl_rsurf.rDrawWorldCheatSafe(0, 4), true);
  assertEqual(gl_rsurf.rDrawWorldCheatSafe(0, 16), true);
});

/** glBuildLightmaps on a one-texinfo map of `textures` (texinfo 0: the first). */
async function withAnimatedWorld(name, textures, body) {
  await import("../support/model_bind.ts"); // the model cache's file loader
  const model_mod = await import("../../src/sim/model/load.ts");
  const { comAddPack } = await import("../../src/fs/game_files.ts");
  const { writeMap, smallMap } = await import(
    "../../tools/formats/synthetic_bsp.js"
  );
  const map = smallMap();
  map.texinfo = 1;
  map.textures = textures;
  for (const face of map.faces) face.texinfo = 0;
  const bytes = writeMap(false, map);
  comAddPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
  });
  const world = model_mod.modForName(name, true);
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    cl.worldmodel = world;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = world;
    gl_rsurf.glBuildLightmaps();
    const base = world.textures.find((t) => t !== null && t.name[1] === "0");
    await body(base, gl_scene_tables.threeTables.materials.texture);
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    gl_rsurf.glBuildLightmaps();
  }
}

Deno.test("an animated world batch in a texture array takes the view's material frame", async () => {
  const arrays = await import("../../src/render/world_arrays.ts");
  const { rTexture } = await import("../../src/render/texture_handles.ts");
  await withAnimatedWorld("maps/__anim_arrays.bsp", [
    { name: "+0slip", flags: 0 },
    { name: "+1slip", flags: 0 },
  ], (base, frames) => {
    const ref = arrays.worldarraysAdd(0, new Int32Array(0), true); // the load's, cached
    assertEqual(ref !== null && ref.code < 0, true, "an animated slot");
    const layers = ref.cls.layerMap.array;
    const slot = -1 - ref.code;
    for (const frame of [base.animNext, base]) {
      frames[0] = frame.glTexture; // material 0: the map's one texture
      gl_world_meshes.rUpdateWorldTextureAnimations();
      assertEqual(
        layers[slot],
        ref.cls.layerOf.get(rTexture(frame.glTexture)),
        "the slot shows the table's frame, " + frame.name,
      );
    }
  });
});

Deno.test("an animated world batch of its own takes the view's material frame", async () => {
  const { worldBatchedMeshes } = await import(
    "../../src/render/surface_state.ts"
  );
  const big = { width: 32, height: 32, pixels: new Uint8Array(32 * 32) };
  // frames of two sizes: no texture array, so a batch of its own
  await withAnimatedWorld("maps/__anim_own.bsp", [
    { name: "+0slip", flags: 0 },
    { name: "+1slip", flags: 0, ...big },
  ], (_base, frames) => {
    assertEqual(worldBatchedMeshes.length > 0, true, "the world's batches");
    const shown = new THREE.Texture();
    frames[0] = rTextureAdd(shown);
    gl_world_meshes.rUpdateWorldTextureAnimations();
    assertEqual(
      worldBatchedMeshes.every((b) => b.material.map === shown),
      true,
      "each batch shows the table's frame",
    );
  });
});

Deno.test("a map's materials load at the client's clock, not the last view's", async () => {
  const view = gl_scene_tables.threeTables.view;
  const oldTime = cl.time;
  const oldView = view.time;
  try {
    cl.time = 0.45; // frame +2 of three, two tenths each
    view.time = 0; // the last view's: frame +0
    await withAnimatedWorld("maps/__anim_load.bsp", [
      { name: "+0slip", flags: 0 },
      { name: "+1slip", flags: 0 },
      { name: "+2slip", flags: 0 },
    ], (base, frames) => {
      assertEqual(view.time, 0.45, "the load wrote the record's clock");
      const third = base.animNext.animNext;
      assertEqual(frames[0], third.glTexture, "the load's frame is +2");
    });
  } finally {
    cl.time = oldTime;
    view.time = oldView;
  }
});

Deno.test("water turbulence follows cl.time, so it stops while paused", () => {
  const { glGetTurbTime } = gl_materials;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldTime = cl.time;
  const oldFrame = rState.rFrameCount;
  const draw = () => {
    TR_FillView();
    gl_surf_anim.rReadFrameClock(); // rDrawWorld
    gl_water.rUpdateWaterBatches();
  };

  try {
    cl.worldmodel = waterBatchWorld(2, () =>
      SURF_DRAWTURB | mod_types.SURF_DRAWTILED).worldmodel;
    cl.modelPrecache.fill(null);
    gl_rsurf.glBuildLightmaps();

    cl.time = Math.PI / 2 + 0.001;
    draw();
    assertEqual(
      glGetTurbTime(),
      gl_surf_anim.rWaterWarpTime(cl.time),
      "clock is cl.time",
    );

    // realtime is 0 here: a clock on realtime (id), which keeps running
    // while paused, would read 0.
    if (glGetTurbTime() === 0) {
      throw new Error("clock follows realtime, not cl.time");
    }

    cl.time = Math.PI * 5 / 2 + 0.001;
    draw();
    assertNear(
      glGetTurbTime(),
      Math.PI / 2 + 0.001,
      1e-9,
      "clock wraps at 2 PI",
    );
  } finally {
    gl_rsurf.glBuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    cl.time = oldTime;
    rState.rFrameCount = oldFrame;
  }
});
