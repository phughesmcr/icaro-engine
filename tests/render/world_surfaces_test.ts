import type { Texture as ThreeTexture } from "three";
import type { QuakeTexture, SkySurface } from "../../src/render/definitions.ts";
import type { Entity } from "../../src/sim/entity_types.ts";
import { DModel, type Model } from "../../src/sim/model/types.ts";
import type { LeafFixture, SurfaceFixture } from "../support/brush_model.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertNear,
} from "../support/assert.ts";
import { Texture } from "../../src/sim/model/types_brush.ts";
import {
  assertBrush,
  type BrushModel,
  texelsOf,
} from "../support/model_parts.ts";
import {
  fakeRenderer,
  makeEntity,
  makeQuakeTexture,
  meshOf,
} from "../support/render_fakes.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { rState } from "../../src/render/render_state.ts";
import { frontState } from "../../src/render/frontend/state.ts";
import { handPack } from "../support/hand_pack.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_rsurf = await import("../../src/render/world_surfaces.ts");
const gl_brush = await import("../../src/render/brush_draw.ts");
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { instanceKey } = await import("../../src/render/frontend/instances.ts");
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e: Entity) => drawCache(instanceKey(e));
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
const { buildSurfaceDisplayList, worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);
const { makeBrushModel, square } = await import("../support/brush_model.ts");

/**
 * A map of `surfaces`, with a leaf for each of `lists`, which holds the
 * surfaces the leaf lists.
 */
function worldOf(
  surfaces: SurfaceFixture[],
  lists = [surfaces],
  fields: Partial<
    Pick<
      Model,
      "name" | "litfile" | "contentstransparent" | "numsubmodels" | "submodels"
    >
  > = {},
): BrushModel {
  const model = makeBrushModel({
    surfaces,
    leafs: [null, ...lists.map((l) => ({ contents: -1, surfaces: l }))],
    ...fields,
  });
  assertBrush(model);
  return model;
}

const texture = (name: string): Texture =>
  Object.assign(new Texture(), {
    name,
    width: 64,
    height: 64,
    glTexture: rTextureAdd(makeQuakeTexture()),
  });
const VECS = [[1, 0, 0, 0], [0, 1, 0, 0]];

/** rWorldSurfaceGeometry of a lone surface, through the front-end's WorldDesc. */
const surfaceGeometry = (surf: SurfaceFixture) =>
  gl_world_meshes.rWorldSurfaceGeometry(worldDescBuild(worldOf([surf])), 0);

const { r_lavaalpha, r_wateralpha } = await import(
  "../../src/render/frontend/refdef.ts"
);
const { cl } = await import("../../src/client/session.ts");
const gl_materials = {
  ...await import("../../src/render/materials/lightmap_nodes.ts"),
  ...await import("../../src/render/materials/surfaces.ts"),
};
const gl_world_batch = await import("../../src/render/world_batch.ts");
const THREE = await import("three");
const { SURF_DRAWWATER } = await import("../../src/sim/model/types_brush.ts");
const mod_types = await import("../../src/sim/model/types_brush.ts");
const { SURF_DRAWTURB } = mod_types;
const { frustum } = await import("../../src/render/frontend/view_frustum.ts");
const { ENTALPHA_DEFAULT, ENTSCALE_DEFAULT, entScaleEncode } = await import(
  "../../src/sim/limits.ts"
);
const { lightmapChangesMarkAll } = await import(
  "../../src/render/shared/tables.ts"
);
const {
  clFrame,
  clWorld,
  TR_BindClient,
  TR_BlendLightmaps,
  TR_BuildLightmaps,
  TR_FillView,
} = await import(
  "../support/render_bind.ts"
);
const { rTexture, rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
TR_BindClient();

/** The texture a world surface of `base` shows at the record's time. */
const textureAt = (base: Texture, frame: number) =>
  textureAnimation(
    base,
    frame,
    textureAnimationTenths(gl_scene_tables.threeTables.view.time),
  );

function makeFrame(
  name: string,
  animMin: number,
  animMax: number,
  diffuse: QuakeTexture,
): Texture {
  return Object.assign(new Texture(), {
    name,
    animTotal: 2,
    animMin,
    animMax,
    glTexture: rTextureAdd(diffuse),
  });
}

// The parts of a rectangle and a place that WebGL2's row uploads pass
interface Point {
  x: number;
  y: number;
}
interface Region {
  min: Point;
  max: Point;
}

Deno.test("cached world materials advance animated textures", () => {
  const oldTime = cl.time;
  const fullbright = makeQuakeTexture({ name: "fullbright" });
  const diffuse0 = makeQuakeTexture({ name: "primary 0", _fullbright: null });
  const diffuse1 = makeQuakeTexture({
    name: "primary 1",
    _fullbright: fullbright,
  });
  const diffuseA = makeQuakeTexture({ name: "alternate 0", _fullbright: null });
  const diffuseB = makeQuakeTexture({ name: "alternate 1", _fullbright: null });
  const primary0 = makeFrame("+0", 0, 1, diffuse0);
  const primary1 = makeFrame("+1", 1, 2, diffuse1);
  const alternate0 = makeFrame("+A", 0, 1, diffuseA);
  const alternate1 = makeFrame("+B", 1, 2, diffuseB);

  primary0.animNext = primary1;
  primary1.animNext = primary0;
  alternate0.animNext = alternate1;
  alternate1.animNext = alternate0;
  primary0.alternateAnims = alternate0;

  // needsUpdate can only be set: each time is another version
  const material = new THREE.MeshLambertMaterial({ map: diffuse0 });
  const { version } = material;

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
    assertEqual(material.version, version + 1, "fullbright shader update");

    assertEqual(
      gl_surf_anim.rSetAnimatedMaterialDiffuse(
        material,
        rTexture(textureAt(primary0, 0).glTexture),
      ),
      false,
      "unchanged material update",
    );
    assertEqual(material.version, version + 1, "unchanged shader state");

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
    assertEqual(
      material.version,
      version + 2,
      "cleared fullbright shader update",
    );
  } finally {
    cl.time = oldTime;
  }
});

Deno.test("rebuilding lightmaps disposes old Three textures", () => {
  const oldFrame = frontState.rFrameCount;
  const textures = gl_lightmap.lightmapTextures;
  let firstDisposals = 0;
  let secondDisposals = 0;

  try {
    assertEqual(textures.length, 0, "initial lightmap texture count");
    const first = new THREE.DataTexture();
    first.dispose = () => firstDisposals++;
    const second = new THREE.DataTexture();
    second.dispose = () => secondDisposals++;
    // an empty place, which the array's type doesn't have, is skipped
    Object.assign(textures, [first, null, second]);

    TR_BuildLightmaps();
    assertEqual(
      gl_lightmap.lightmapTextures,
      textures,
      "lightmap array identity",
    );
    assertEqual(textures.length, 0, "cleared lightmap textures");
    assertEqual(firstDisposals, 1, "first texture disposal count");
    assertEqual(secondDisposals, 1, "second texture disposal count");

    TR_BuildLightmaps();
    assertEqual(firstDisposals, 1, "idempotent first texture disposal");
    assertEqual(secondDisposals, 1, "idempotent second texture disposal");
  } finally {
    textures.length = 0;
    frontState.rFrameCount = oldFrame;
  }
});

function makeLightmapTexture() {
  const w = BLOCK_WIDTH;
  const h = BLOCK_HEIGHT;
  return new THREE.DataTexture(new Uint8Array(w * h * 4).fill(7), w, h);
}

Deno.test("lightmap upload sends only the changed rows", () => {
  const textures = gl_lightmap.lightmapDlightTextures;
  const tex = makeLightmapTexture();
  const calls: {
    src: ThreeTexture;
    dst: ThreeTexture;
    inits: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    x: number;
    y: number;
  }[] = [];
  const inits: ThreeTexture[] = [];
  // A WebGL2 renderer. Its own copyTextureToTexture registers the source with
  // a storage-less placeholder, which makes the backend copy through a
  // zero-size framebuffer, so the upload must go to the backend directly.
  const renderer = fakeRenderer({
    backend: {
      isWebGLBackend: true,
      copyTextureToTexture(
        src: ThreeTexture,
        dst: ThreeTexture,
        region: Region,
        position: Point,
      ) {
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
    initTexture(texture: ThreeTexture) {
      inits.push(texture);
    },
    copyTextureToTexture() {
      throw new Error("renderer.copyTextureToTexture registers the source");
    },
  });

  try {
    textures.length = 0;
    textures.push(tex);
    const { version } = tex;

    gl_lightmap.rUploadLightmapRect(
      0,
      { l: 5, t: 10, w: 3, h: 3 },
      renderer,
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
    assertEqual(tex.version, version, "no full re-upload");

    gl_lightmap.rUploadLightmapRect(0, {
      l: BLOCK_WIDTH,
      t: BLOCK_HEIGHT,
      w: 0,
      h: 0,
    }, renderer);
    assertEqual(calls.length, 1, "empty rect uploads nothing");
  } finally {
    textures.length = 0;
  }
});

Deno.test("lightmap upload on WebGPUBackend writes the rows with writeTexture", () => {
  const textures = gl_lightmap.lightmapDlightTextures;
  const tex = makeLightmapTexture();
  const writes: [dst: ThreeTexture, y: number, w: number, h: number][] = [];
  const renderer = fakeRenderer({
    backend: {
      isWebGPUBackend: true,
      get: (texture: ThreeTexture) => ({ texture }),
      device: {
        lost: new Promise<never>(() => {}), // it isn't
        queue: {
          writeTexture(
            dst: { texture: ThreeTexture; origin: Point },
            _data: Uint8Array,
            _layout: unknown,
            size: { width: number; height: number },
          ) {
            writes.push([dst.texture, dst.origin.y, size.width, size.height]);
          },
        },
      },
    },
    initTexture() {},
    copyTextureToTexture() {
      throw new Error("a GPU-to-GPU copy");
    },
  });

  try {
    textures.length = 0;
    textures.push(tex);
    const version = tex.version;

    gl_lightmap.rUploadLightmapRect(
      0,
      { l: 0, t: 4, w: 1, h: 2 },
      renderer,
    );
    assertEqual(writes.length, 1, "one write");
    assertEqual(writes[0][0], tex, "into the block texture");
    assertEqual(
      writes[0].slice(1).join(),
      "4,256,2",
      "full-width rows 4 and 5",
    );
    assertEqual(tex.version, version, "no full re-upload");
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
    extents: [(FULL_LUXELS - 1) * 16, (FULL_LUXELS - 1) * 16],
    styles: [255, 255, 255, 255],
    dlightframe: -1,
  };
}

// gl_rsurf.c R_DrawSequentialPoly uploads a changed lightmap block itself
// when gl_texsort is 0 (R_BlendLightmaps returns early then), so dynamic lights
// still show on the world.
Deno.test("gl_texsort 0 still uploads changed lightmaps", async () => {
  const { gl_texsort } = await import("../../src/render/frontend/refdef.ts");
  const oldTexsort = gl_texsort.value;
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;

  try {
    // the world: SceneResources.loadWorld makes the pages' textures
    const world = worldOf([makeBlockSizedSurface()], [], {
      name: "maps/styles.bsp",
    });
    cl.worldmodel = cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = null;
    TR_BuildLightmaps();
    gl_texsort.value = 0;
    gl_texsort.string = "0";

    const { surfaces } = world;
    const tex = gl_lightmap
      .lightmapDlightTextures[surfaces.lightmaptexturenum[0]];
    TR_BlendLightmaps(); // flush anything the build left marked
    texelsOf(tex).fill(7);
    let version = tex.version;
    TR_BlendLightmaps();
    assertEqual(tex.version, version, "nothing to upload yet");

    // a dynamic light is on the surface this frame
    surfaces.dlightframe[0] = frontState.rFrameCount;
    gl_lightmap_fe.rUpdateSurfaceLightmap(
      world,
      0,
      clFrame,
      frontState.rFrameCount,
    );
    TR_BlendLightmaps();
    assertEqual(tex.version > version, true, "changed block uploaded");
    assertEqual(texelsOf(tex)[0], 0, "changed rows written");

    // the upload clears the block's change rect, as C does
    version = tex.version;
    TR_BlendLightmaps();
    assertEqual(tex.version, version, "uploaded once");
  } finally {
    gl_texsort.value = oldTexsort;
    gl_texsort.string = String(oldTexsort);
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

// A dynamic light uploads the dlight plane alone, and a stain its block's style
// planes, not the dlight plane: the planes the front-end marked in Scene.tables.lightmaps.
Deno.test("a dynamic light uploads the dlight plane; a stain uploads the style planes", () => {
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const { stainChangedSurfaces, stainMaps } = mod_stain;

  try {
    const surf = Object.assign(makeBlockSizedSurface(), {
      styles: [0, 255, 255, 255],
      texinfo: { texture: { name: "wall", animTotal: 0 } },
    });
    // the world: SceneResources.loadWorld makes the pages' textures
    const world = worldOf([surf], [], { name: "maps/stains.bsp" });
    cl.worldmodel = cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = null;
    TR_BuildLightmaps();

    const { surfaces } = world;
    const i = surfaces.lightmaptexturenum[0];
    const style = gl_lightmap.lightmapTextures[i];
    const dlight = gl_lightmap.lightmapDlightTextures[i];
    TR_BlendLightmaps(); // flush anything the build left marked
    let styleVersion = style.version;
    let dlightVersion = dlight.version;

    surfaces.dlightframe[0] = frontState.rFrameCount;
    gl_lightmap_fe.rUpdateSurfaceLightmap(
      world,
      0,
      clFrame,
      frontState.rFrameCount,
    );
    TR_BlendLightmaps();
    assertEqual(dlight.version > dlightVersion, true, "dlight plane uploaded");
    assertEqual(style.version, styleVersion, "style plane left alone");

    frontState.rFrameCount++; // the light has gone
    gl_lightmap_fe.rUpdateSurfaceLightmap(
      world,
      0,
      clFrame,
      frontState.rFrameCount,
    );
    TR_BlendLightmaps();
    dlightVersion = dlight.version;
    styleVersion = style.version;

    stainMaps.set(0, new Uint8Array(FULL_LUXELS * FULL_LUXELS * 3).fill(128));
    surfaces.stained[0] = 1;
    surfaces.stainChanged[0] = 1;
    stainChangedSurfaces.push(0);
    TR_BlendLightmaps();
    assertEqual(style.version > styleVersion, true, "style plane uploaded");
    assertEqual(dlight.version, dlightVersion, "dlight plane left alone");
    const changes = gl_scene_tables.threeTables.lightmaps;
    assertEqual(changes.dirty[i], 0, "the upload empties the page's change");
  } finally {
    stainMaps.clear();
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

Deno.test("loadWorld's page textures share the front-end's planes, which it marks after the load", () => {
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;

  try {
    // two styles of coloured light: two style planes
    const surf = Object.assign(makeBlockSizedSurface(), {
      styles: [0, 1, 255, 255],
    });
    // the world: SceneResources.loadWorld makes the pages' textures
    const world = worldOf([surf], [], {
      name: "maps/planes.bsp",
      litfile: true,
    });
    cl.worldmodel = cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = null;
    TR_BuildLightmaps();

    const i = world.surfaces.lightmaptexturenum[0];
    const block = gl_lightmap.rBlockLightmap(i);
    assertExists(block);
    assertEqual(gl_lightmap_fe.lightmapPlanes, 2, "the map's style planes");
    assertEqual(block.styles.length, 2, "a texture a style plane");
    assertEqual(gl_lightmap.rLightmapPages(), 1, "the descriptor's pages");
    // written after the load: the textures see it (no copy was taken)
    const at = i * BLOCK_BYTES + 4 * 17;
    const second = gl_lightmap_fe.lightmapShared[1];
    const dlight = gl_lightmap_fe.lightmapShared[LM_DLIGHT];
    assertExists(second);
    assertExists(dlight);
    second[at] = 77;
    dlight[at] = 99;
    assertEqual(texelsOf(block.styles[1])[4 * 17], 77, "the second plane");
    assertEqual(texelsOf(block.dlight)[4 * 17], 99, "the dlight plane");
    assertEqual(texelsOf(block.styles[0])[4 * 17] !== 77, true, "not plane 0");

    const changes = gl_scene_tables.threeTables.lightmaps;
    assertEqual(changes.dirty[i], 0, "the load leaves the page clean");
    lightmapChangesMarkAll(changes, gl_lightmap.rLightmapPages());
    assertEqual(changes.dirty[i] !== 0, true, "the scene's table is marked");
    TR_BlendLightmaps();
  } finally {
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

Deno.test("lightmap blocks grow past MAX_LIGHTMAPS at map load", () => {
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const count = gl_lightmap_fe.MAX_LIGHTMAPS + 6;

  try {
    const surfaces: SurfaceFixture[] = [];
    for (let i = 0; i < count; i++) surfaces.push(makeBlockSizedSurface());
    Object.assign(surfaces[count - 1], {
      styles: [0, 255, 255, 255],
      samples: new Uint8Array(FULL_LUXELS * FULL_LUXELS).fill(200),
    });
    // the world: SceneResources.loadWorld makes the pages' textures
    const world = worldOf(surfaces, [], { name: "maps/big.bsp" });
    cl.worldmodel = cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = null;

    TR_BuildLightmaps();

    assertEqual(gl_lightmap_fe.lightmapState.count, count, "blocks in use");
    assertEqual(
      gl_lightmap.lightmapTextures.length,
      count,
      "one texture per block",
    );
    const { lightmaptexturenum, lightS, lightT } = world.surfaces;
    const last = count - 1;
    assertEqual(lightmaptexturenum[last], last, "last surface block");
    assertEqual(lightS[last], 0, "last surface s");
    assertEqual(lightT[last], 0, "last surface t");

    // The surface's samples are in its own rect of the first style
    // plane; texels outside it stay cleared.
    const data = texelsOf(gl_lightmap.lightmapTextures[count - 1]);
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
    cl.worldmodel = cl.modelPrecache[1] = worldOf([makeBlockSizedSurface()]);
    TR_BuildLightmaps();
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
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

Deno.test("grown lightmap blocks upload changed rows, not for r_fullbright", async () => {
  const { r_fullbright } = await import("../../src/render/shared/cvars.ts");
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const oldFullbright = r_fullbright.value;
  const count = gl_lightmap_fe.MAX_LIGHTMAPS + 2;
  const last = count - 1;
  const BW = BLOCK_WIDTH;
  const calls: {
    src: ThreeTexture;
    dst: ThreeTexture;
    minY: number;
    maxY: number;
    y: number;
  }[] = [];
  const renderer = fakeRenderer({
    backend: {
      isWebGLBackend: true,
      copyTextureToTexture(
        src: ThreeTexture,
        dst: ThreeTexture,
        region: Region,
        position: Point,
      ) {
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
  });

  try {
    const surfaces: SurfaceFixture[] = [];
    for (let i = 0; i < count; i++) surfaces.push(makeBlockSizedSurface());
    // the world: SceneResources.loadWorld makes the pages' textures
    cl.worldmodel = cl.modelPrecache[1] = worldOf(surfaces, [], {
      name: "maps/big.bsp",
    });
    cl.modelPrecache[2] = null;

    TR_BuildLightmaps();
    assertEqual(gl_lightmap_fe.lightmapState.count, count, "blocks in use");
    const tex = gl_lightmap.lightmapDlightTextures[last];

    // Row upload from a block added after start-up reads that block's own
    // buffer.
    gl_lightmap.rUploadLightmapRect(
      last,
      { l: 0, t: BW - 8, w: BW, h: 8 },
      renderer,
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
    TR_BlendLightmaps(); // flush anything the build left marked
    const version = tex.version;
    r_fullbright.value = 1;
    TR_BlendLightmaps();
    assertEqual(tex.version, version, "nothing uploaded");
    assertEqual(gl_materials.glGetFullLight() > 0, true, "full light uniform");
  } finally {
    r_fullbright.value = oldFullbright;
    TR_BlendLightmaps(); // restore the module's r_fullbright state
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

// gl_rsurf.c DrawGLWaterPoly: SURF_UNDERWATER vertices move by
// 8*sin(other*0.05+realtime)*sin(z*0.05+realtime) in x and y, z unchanged.
Deno.test("underwater world materials warp vertices via TSL positionNode", () => {
  const diffuse: QuakeTexture = new THREE.DataTexture(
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
    underwater.positionNode?.isNode,
    true,
    "underwater sets TSL positionNode",
  );
  assertEqual(dry.positionNode, null, "dry surface has no vertex warp");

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

// rBuildWorldMeshes copies a reused scratch geometry per triangle count into a
// WorldBatch instead of building a drawGLPoly geometry per surface; the
// triangles the batch's index draws must stay the same.
Deno.test("R_WorldSurfaceGeometry matches DrawGLPoly", () => {
  const surf = {
    verts: [...square(16), [8, -8, 0]],
    plane: { normal: [0.6, -0.8, 0] },
    texinfo: { texture: texture("wall"), vecs: VECS },
    styles: [0, 5, 255, 3],
  };
  const p = buildSurfaceDisplayList(worldOf([surf]), 0);
  assertExists(p);
  assertEqual(p.numverts, 5);
  const want = gl_polys.drawGLPoly(p, new Float32Array(surf.plane.normal));
  assertExists(want);
  const scratch = surfaceGeometry(surf);
  const batch = new gl_world_batch.WorldBatch(
    1,
    scratch.getAttribute("position").count,
    new THREE.MeshBasicMaterial(),
  );
  batch.addSurface(scratch);
  const got = batch.geometry.toNonIndexed();
  batch.dispose();
  for (const name of ["position", "uv"]) {
    const a = got.getAttribute(name).array;
    const b = want.getAttribute(name).array;
    assertEqual(a.length, b.length, `${name} length`);
    for (let i = 0; i < a.length; i++) assertEqual(a[i], b[i], `${name}[${i}]`);
  }
  // no world material reads a normal
  assertEqual(got.getAttribute("normal"), undefined, "no normal");
  // unorm16, within a lightmap block
  const lm = got.getAttribute("uv1");
  const wantLm = want.getAttribute("uv1");
  assertEqual(lm.count, wantLm.count, "uv1 count");
  for (let i = 0; i < lm.count * 2; i++) {
    const [v, c] = [i >> 1, i & 1];
    const value = Math.min(1, Math.max(0, wantLm.getComponent(v, c)));
    assert(
      Math.abs(lm.getComponent(v, c) - value) <= 0.5 / 65535 + 1e-9,
      `uv1[${i}]`,
    );
  }
  // the surface's styles on every vertex, 255 from the first 255 on
  const styles = got.getAttribute("lmStyles").array;
  assertEqual(styles.length, got.getAttribute("position").count * 4, "styles");
  for (let i = 0; i < styles.length; i++) {
    assertEqual(styles[i], [0, 5, 255, 255][i % 4], `lmStyles[${i}]`);
  }
  // the largest layer, block layer and animation slot of an array come back
  for (const [layer, page] of [[255, 255], [-256, 0]]) {
    const { layerPage } = gl_world_meshes.rWorldSurfaceGeometry(
      worldDescBuild(worldOf([surf])),
      0,
      layer,
      page,
    ).attributes;
    assertEqual(Math.round(layerPage.getX(0) * 32767), layer, "layer");
    assertEqual(Math.round(layerPage.getY(0) * 32767), page, "page");
  }

  assertEqual(
    surfaceGeometry(surf),
    surfaceGeometry({ ...surf, flags: mod_types.SURF_PLANEBACK }),
    "one scratch geometry per triangle count",
  );
});

// gl_rsurf.c DrawGLWaterPoly reads realtime each frame; R_DrawWorld feeds it
// to the TSL uniform.
Deno.test("R_DrawWorld advances the underwater warp time from realtime", async () => {
  await import("../../src/host/startup.ts");
  const { _hostFilterTime } = await import("../../src/host/frame.ts");
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = frontState.rWorldEntity;
  const oldValue = gl_materials.glGetWaterWarpTime();
  const { realtime } = hostTiming;

  try {
    frontState.rWorldEntity = makeEntity(); // frontInit's Entity

    _hostFilterTime(7.25); // realtime += 7.25
    const expected = gl_surf_anim.rWaterWarpTime(hostTiming.realtime);
    if (expected === oldValue) {
      throw new Error(
        "realtime did not move the warp time; the test proves nothing",
      );
    }

    cl.worldmodel = worldOf([], []); // solid: nothing to recurse into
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
    frontState.rWorldEntity = oldWorldentity;
  }
});

Deno.test("R_DrawWorld shows the batches once for each change of the marks", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    cl.worldmodel = worldOf(waterSurfaces(2, () => TILED));
    cl.modelPrecache.fill(null);
    TR_BuildLightmaps();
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
    TR_BuildLightmaps();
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
  const oldWorldentity = frontState.rWorldEntity;
  const oldOrigin = Float32Array.from(view.origin);
  try {
    frontState.rWorldEntity = makeEntity(); // frontInit's Entity
    cl.worldmodel = worldOf([], []); // solid: nothing to recurse into
    view.origin.set([96, -48, 24]);
    worldFill(
      { tables: gl_scene_tables.threeTables },
      frontState,
      clFrame,
      clWorld,
    );
    assertEqual(Array.from(modelorg).join(), "96,-48,24", "modelorg");
  } finally {
    view.origin.set(oldOrigin);
    cl.worldmodel = oldWorldmodel;
    frontState.rWorldEntity = oldWorldentity;
  }
});

// A mirror surface keeps a geometry of its own (mirror_chain.ts), built from
// the WorldDesc: drawGLPoly's, with its plane's normal flipped for PLANEBACK.
Deno.test("a world mirror's geometry matches drawGLPoly", () => {
  const worldmodel = worldOf([{
    flags: mod_types.SURF_PLANEBACK,
    verts: square(100, 7),
    plane: { normal: [0, 0.6, 0.8] },
    texinfo: { texture: texture("window02_1"), vecs: VECS },
  }]);
  const p = buildSurfaceDisplayList(worldmodel, 0);
  const [group] = gl_world_meshes.rCollectWorldBatchGroups(
    worldDescBuild(worldmodel),
  ).values();
  const got = group.surfaceData[0].mirrorGeom;
  const want = gl_polys.drawGLPoly(p, new Float32Array([-0, -0.6, -0.8]));
  assertExists(got);
  assertExists(want);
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
  const brick = texture("wbrick1_5");
  const makeSurf = (flags: number, tex = brick): SurfaceFixture => ({
    flags,
    verts: square(64).slice(1),
    texinfo: { texture: tex, vecs: VECS },
    lightmaptexturenum: 3,
  });
  const dry = makeSurf(0);
  const wet = makeSurf(mod_types.SURF_UNDERWATER);
  const wet2 = makeSurf(mod_types.SURF_UNDERWATER);
  // in no leaf (a brush model's), a sky and a liquid: none is world-batched
  const loose = makeSurf(0);
  const sky = makeSurf(mod_types.SURF_DRAWSKY);
  const lava = makeSurf(mod_types.SURF_DRAWTURB);
  // a texture with no GPU texture behind its handle: nothing to draw with
  const unloaded = makeSurf(0, { ...brick, name: "gone", glTexture: -1 });
  const worldmodel = worldOf(
    [dry, wet, wet2, loose, sky, lava, unloaded],
    [[dry, wet, wet2, sky, lava, unloaded]],
  );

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
  assertExists(dryGroup);
  assertExists(wetGroup);
  assertEqual(dryGroup.surfaceData.length, 1, "dry group surfaces");
  assertEqual(
    dryGroup.surfaceData[0].surface,
    0,
    "dry group holds the dry surface",
  );
  assertEqual(wetGroup.surfaceData.length, 2, "underwater group surfaces");
  assertEqual(wetGroup.totalVerts, 6, "underwater group vertex count");
  assertEqual(wetGroup.lmNum, 3, "underwater group lightmap");

  const dryBatch = new THREE.Mesh();
  const wetBatch = new THREE.Mesh();
  gl_world_meshes.rInitWorldBatch(dryBatch, "wbrick1_5", dryGroup);
  gl_world_meshes.rInitWorldBatch(wetBatch, "wbrick1_5", wetGroup);
  assertEqual(dryBatch.frustumCulled, true, "dry batch frustum culled");
  assertEqual(wetBatch.frustumCulled, false, "underwater batch frustum culled");
  assertEqual(wetBatch.name, "world_wbrick1_5_lm3_underwater", "its name");
});

// Three.js still binds the program and textures of a visible batch that draws
// nothing, so a world batch with nothing in the PVS is hidden.
Deno.test("world batches with no instance in the PVS are hidden", () => {
  const material = new THREE.MeshBasicMaterial();
  const a = new gl_world_batch.WorldBatch(2, 6, material);
  const b = new gl_world_batch.WorldBatch(1, 3, material);
  // the opposite of what frame 1 wants, so that it has each to set
  a.setVisibleAt(0, true);
  b.setVisibleAt(0, true);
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
  assertEqual(a.getVisibleAt(0), false, "frame 1 instance a0");
  assertEqual(a.getVisibleAt(1), true, "frame 1 instance a1");
  assertEqual(b.getVisibleAt(0), false, "frame 1 instance b0");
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
  const oldFrame = frontState.rFrameCount;
  const { _skySurfaces } = await import("../../src/render/surface_state.ts");
  const layer = () => ({
    geometry: gl_sky_chain.rSkyGeometry(
      new Float32Array([0, 0, 0, 64, 0, 0, 0, 64, 0]),
    ),
    vertexCount: 3,
  });
  const solid = layer();
  const surface: SkySurface = { _skyGeoCache: solid, _skyGeoCache2: layer() };

  try {
    cl.worldmodel = worldOf([], []);
    cl.modelPrecache.fill(null);
    TR_BuildLightmaps();

    _skySurfaces.add(surface);
    gl_sky_chain.rDrawSkySurfaces([surface], 1);
    let disposed = 0;
    solid.geometry.dispose = () => disposed++;

    // Off screen at the map change: rCleanupSkyMeshes took it out
    const mesh = meshOf(surface._skyMesh);
    assertExists(mesh.parent);
    mesh.parent.remove(mesh);
    let materialDisposed = 0;
    const { material } = mesh;
    assertInstanceOf(material, THREE.Material);
    material.dispose = () => materialDisposed++;

    TR_BuildLightmaps();
    assertEqual(disposed, 1, "geometry disposed once");
    assertEqual(materialDisposed, 1, "cached sky material disposed");
    assertEqual(surface._skyGeoCache, null, "geometry cache dropped");
  } finally {
    TR_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    frontState.rFrameCount = oldFrame;
  }
});

// 6.5: the world's liquids are batched by texture, not one Mesh per surface.
const TILED = SURF_DRAWTURB | mod_types.SURF_DRAWTILED;

/** Liquid quads one above the other, of *water1 and *lava1 by turns. */
function waterSurfaces(
  count: number,
  flagsOf: (i: number) => number,
): SurfaceFixture[] {
  const textures = [texture("*water1"), texture("*lava1")];
  return Array.from({ length: count }, (_, i) => ({
    flags: flagsOf(i),
    verts: [[0, 0, i], [64, 0, i], [64, 64, i], [0, 64, i]],
    texinfo: { texture: textures[i % 2], vecs: VECS },
    styles: [0, 255, 255, 255],
  }));
}

Deno.test("R_CollectWaterBatchGroups groups liquids by texture, skipping the rest", () => {
  const surfaces = waterSurfaces(6, (i) => i === 5 ? 0 : TILED);
  // surface 4 is in no leaf (a brush model's): the PVS never shows it
  let desc = worldDescBuild(
    worldOf(surfaces, [surfaces.filter((_, i) => i !== 4)]),
  );
  const materialName = (g: { material: number }) =>
    desc.materialName[g.material];
  const groups = [...gl_water.rCollectWaterBatchGroups(desc).values()];
  assertEqual(groups.length, 2, "one group a liquid texture");
  const water = groups.find((g) => materialName(g) === "*water1");
  const lava = groups.find((g) => materialName(g) === "*lava1");
  assertExists(water);
  assertExists(lava);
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
  const ordered = waterSurfaces(6, () => TILED);
  const [s0, , s2, , s4] = ordered;
  desc = worldDescBuild(worldOf(ordered, [[s4, s2], [s0]]));
  const orderedWater = [
    ...gl_water.rCollectWaterBatchGroups(desc).values(),
  ].find((g) => materialName(g) === "*water1");
  assertEqual(
    orderedWater?.surfaceData.map((d) => d.surface).join(),
    "2,4,0",
    "leaf 1's (2, 4) before leaf 2's (0)",
  );

  // lit liquids split by lightmap block
  const lit = waterSurfaces(4, () => SURF_DRAWTURB);
  lit[2].lightmaptexturenum = 1;
  lit[3].lightmaptexturenum = 1;
  const litGroups = gl_water.rCollectWaterBatchGroups(
    worldDescBuild(worldOf(lit)),
  );
  assertEqual(litGroups.size, 4, "two textures by two lightmap blocks");
  for (const g of litGroups.values()) {
    assertEqual(g.lmNum >= 0, true, "lit group has its block");
  }
});

Deno.test("a world liquid's geometry uses DrawGLPoly's winding and the unwarped s/t", () => {
  const g = gl_water.rWorldWaterGeometry(
    worldDescBuild(worldOf(waterSurfaces(1, () => TILED))),
    0,
    false,
  );
  const pos = g.attributes.position.array;
  const uv = g.attributes.uv.array;
  assertEqual(pos.length, 2 * 3 * 3, "two triangles");
  assertEqual(g.attributes.uv1, undefined, "no lightmap coordinates unlit");
  // no water material reads a normal
  assertEqual(g.attributes.normal, undefined, "no normal");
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

Deno.test("a liquid's WorldBatch draws its shown triangle lists as given", () => {
  const tri = (z: number) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      "position",
      new THREE.BufferAttribute(
        new Float32Array([0, 0, z, 1, 0, z, 0, 1, z]),
        3,
      ),
    );
    return g;
  };
  const batch = new gl_world_batch.WorldBatch(
    3,
    9,
    new THREE.MeshBasicMaterial(),
    true,
  );
  for (let i = 0; i < 3; i++) batch.addSurface(tri(i));
  const indices = batch.geometry.index?.array;
  assertExists(indices);
  const index = () =>
    Array.from(indices)
      .slice(0, batch.geometry.drawRange.count).join();
  assertEqual(index(), "0,1,2,3,4,5,6,7,8", "every surface, in order");
  batch.setVisibleAt(1, false);
  batch.onBeforeRender();
  assertEqual(index(), "0,1,2,6,7,8", "the hidden one left out");
  batch.dispose();
});

Deno.test("a world liquid's geometry from the WorldDesc is its warp polygons'", () => {
  for (const flags of [SURF_DRAWTURB, TILED]) {
    const surfaces = waterSurfaces(2, () => flags);
    const placed = { lightS: 3, lightT: 5, styles: [2, 7, 255, 255] };
    Object.assign(surfaces[1], placed);
    const worldmodel = worldOf(surfaces);
    const lit = (flags & mod_types.SURF_DRAWTILED) === 0;
    const desc = worldDescBuild(worldmodel);
    const names = lit ?
      ["position", "uv", "uv1", "lmStyles"] :
      ["position", "uv"];
    const fromDesc = gl_water.rWorldWaterGeometry(desc, 1, lit);
    const got = names.map((n) =>
      Array.from(fromDesc.attributes[n].array).join()
    );
    const fromPolys = gl_polys.waterSurfaceGeometry(worldmodel, 1, lit);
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
  const oldWaterAlpha = r_wateralpha.value;
  const oldLavaAlpha = r_lavaalpha.value;
  const oldFrame = frontState.rFrameCount;
  const surfaces = waterSurfaces(
    4,
    (i) => TILED | (i % 2 === 0 ? SURF_DRAWWATER : mod_types.SURF_DRAWLAVA),
  );
  // water- and lava-vised, so the alpha cvars apply
  const contentstransparent = SURF_DRAWWATER | mod_types.SURF_DRAWLAVA;
  const worldmodel = worldOf(surfaces, undefined, { contentstransparent });

  try {
    cl.worldmodel = worldmodel;
    cl.modelPrecache.fill(null);
    TR_BuildLightmaps();
    const batches = gl_water.rWaterBatchMeshes();
    assertEqual(batches.length, 2, "a batch a liquid texture");
    const water = batches.find((b) => b.name === "water_*water1");
    const lava = batches.find((b) => b.name === "water_*lava1");
    assertExists(water);
    assertExists(lava);
    assertEqual(water.material.side, THREE.FrontSide, "front faces only");
    assertEqual(water.material.transparent, false, "opaque by default");
    assertEqual(water.parent?.name, "quake_water", "not in the hashed group");
    assertEqual(water.liquid, true, "a liquid's WorldBatch: one draw");
    assertEqual(water.material.depthWrite, true, "opaque writes depth");

    r_wateralpha.value = 0.5;
    r_lavaalpha.value = 0.25;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material.transparent, true, "r_wateralpha 0.5");
    assertEqual(water.material.opacity, 0.5, "water opacity");
    // QuakeSpasm R_BeginTransparentDrawing: glDepthMask (GL_FALSE)
    assertEqual(water.material.depthWrite, false, "translucent: no depth");
    assertEqual(lava.material.opacity, 0.25, "r_lavaalpha 0.25");
    const translucent = water.material;

    r_wateralpha.value = 1;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material.transparent, false, "r_wateralpha 1");
    assertEqual(water.material.depthWrite, true, "opaque again");
    r_wateralpha.value = 0.5;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material, translucent, "the cached material is reused");
    r_wateralpha.value = 0.625;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(water.material, translucent, "for another alpha too");
    assertEqual(water.material.opacity, 0.625, "which it takes");
  } finally {
    TR_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    r_wateralpha.value = oldWaterAlpha;
    r_lavaalpha.value = oldLavaAlpha;
    frontState.rFrameCount = oldFrame;
  }
});

// QuakeSpasm gl_rmain.c R_RotateForEntity, as r_brush.c R_DrawBrushModel calls
// it. What the scale does to culling is in frontend/brush_entity_test.ts.
Deno.test("a brush entity is posed with its scale", () => {
  const model = worldOf([]);
  const entity = makeEntity({
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model,
  });
  const oldScene = rState.scene;

  try {
    rState.scene = new THREE.Scene();
    const cache = brushCache(entity);
    loadBrushModels();
    drawBrush(entity, cache);
    const group = cache.brushGroup;
    assertExists(group);
    assertEqual(group.scale.toArray().join(), "1,1,1", "default scale");

    entity.scale = entScaleEncode(2);
    drawBrush(entity, cache);
    assertEqual(cache.brushGroup, group, "the group is kept");
    assertEqual(group.scale.toArray().join(), "2,2,2", "scaled");

    entity.scale = ENTSCALE_DEFAULT;
    drawBrush(entity, cache);
    assertEqual(group.scale.toArray().join(), "1,1,1", "back to 1");
  } finally {
    TR_BuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
  }
});

Deno.test("rDrawBrushModel poses the group by the row", () => {
  const entity = makeEntity({
    origin: new Float32Array([1, 2, 3]),
    angles: new Float32Array([0, 90, 0]),
    alpha: ENTALPHA_DEFAULT,
    scale: ENTSCALE_DEFAULT,
    model: worldOf([]),
  });
  const oldScene = rState.scene;
  try {
    rState.scene = new THREE.Scene();
    const cache = brushCache(entity);
    loadBrushModels();
    drawBrush(entity, cache);
    const group = cache.brushGroup;
    assertExists(group);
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
    TR_BuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
  }
});

Deno.test("an inline model's entities share its loadWorld geometry, freed only at clearWorld", async () => {
  const brushMeshes = await import("../../src/render/brush_meshes.ts");
  const door = texture("door");
  const alternate = texture("+adoor");
  door.alternateAnims = alternate;
  const surf = (lightmaptexturenum: number, x: number): SurfaceFixture => ({
    verts: square(16, x),
    texinfo: { texture: door, vecs: VECS },
    lightmaptexturenum,
    styles: [0, 255, 255, 255],
  });
  const worldmodel = worldOf([surf(0, 0), surf(0, 10), surf(1, 20)], [], {
    numsubmodels: 2,
    submodels: [
      Object.assign(new DModel(), { firstface: 0, numfaces: 1 }),
      Object.assign(new DModel(), { firstface: 1, numfaces: 2 }),
    ],
  });
  const model = {
    ...worldmodel,
    mins: new Float32Array([0, 0, 0]),
    maxs: new Float32Array([64, 64, 64]),
    radius: 64,
    firstmodelsurface: 1,
    nummodelsurfaces: 2,
  };
  const makeDoor = () =>
    makeEntity({ alpha: ENTALPHA_DEFAULT, scale: ENTSCALE_DEFAULT, model });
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
    const meshes = brushMeshes.rBrushModelMeshes(1);
    assertExists(meshes);
    const shared = meshes.solid.map((g) => g.geometry);
    assertEqual(shared.length, 2, "a geometry a page");
    const disposed = shared.map(() => 0);
    shared.forEach((g, i) => (g.dispose = () => disposed[i]++));

    const a = makeDoor();
    const b = makeDoor();
    drawBrush(a, brushCache(a));
    drawBrush(b, brushCache(b));
    const meshesOf = (e: Entity) => {
      const { brushGroup } = brushCache(e);
      assertExists(brushGroup);
      return brushGroup.children.map(meshOf);
    };
    assertEqual(
      meshesOf(a)[0].geometry,
      shared[0],
      "a draws the table's geometry",
    );
    assertEqual(meshesOf(b)[1].geometry, shared[1], "so does b");
    assertEqual(used.slice(0, 2).join(), "1,1", "the draw marks its pages");

    gl_brush.rReleaseBrushCache(brushCache(a));
    const shown = () => {
      const { material } = meshesOf(b)[0];
      assertInstanceOf(material, THREE.Material);
      return gl_materials.glWorldMaterialDiffuse(material);
    };
    assertEqual(
      shown(),
      rTexture(door.glTexture),
      "frame 0 shows the texture itself",
    );
    b.frame = 1; // rebuilds b's group
    drawBrush(b, brushCache(b));
    assertEqual(
      shown(),
      rTexture(alternate.glTexture),
      "frame 1 its alternate",
    );
    assertEqual(
      meshesOf(b)[0].geometry,
      shared[0],
      "b's new group shares it too",
    );
    assertEqual(disposed.join(), "0,0", "an entity's release keeps it");

    brushMeshes.rDisposeBrushModelMeshes();
    assertEqual(disposed.join(), "1,1", "clearWorld frees each once");
  } finally {
    brushMeshes.rDisposeBrushModelMeshes();
    TR_BuildLightmaps(); // drops the brush groups
    rState.scene = oldScene;
    lightmaps.splice(0, lightmaps.length, ...oldLightmaps);
    used.splice(0, used.length, ...oldUsed);
    oldFrustum.forEach((old, i) => {
      frustum[i].normal.set(old.normal);
      frustum[i].dist = old.dist;
    });
  }
});

Deno.test("buildLightmaps loads an external brush model's rows after the world's", async () => {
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
  const load = (name: string): Model => {
    const map = {
      ...smallMap(),
      texinfo: 1,
      textures: [{ name: "wall", flags: 0 }],
    };
    for (const face of map.faces) face.texinfo = 0;
    const bytes = writeMap(false, map);
    comAddPack(handPack({
      files: [{ name, filepos: 0, filelen: bytes.length }],
      data: new Uint8Array(bytes).buffer,
    }));
    const model = model_mod.modForName(name, true);
    assertExists(model, name);
    return model;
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
    TR_BuildLightmaps();
    assertEqual(worldDescFirstRow(box), world.numsurfaces, "after the world's");
    const groups = brushMeshes.rBrushModelMeshes(
      worldDescFirstRow(box),
    )?.solid ?? [];
    assertEqual(groups.length > 0, true, "its geometry");

    // one first drawn during the map: its materials go after the map's
    const late = load("maps/__ext_b_late.bsp");
    const texture = late.textures?.find((t) => t?.name === "wall");
    assertExists(texture);
    texture.name = "lateButton";
    texture.glTexture = rTextureAdd(makeQuakeTexture());
    texture.alternateAnims = {
      ...texture,
      name: "+alate",
      glTexture: rTextureAdd(makeQuakeTexture()),
      alternateAnims: null,
    };
    const row = brushModelFirstRow(late);
    assertEqual(row, world.numsurfaces + box.numsurfaces, "after the box's");
    const [group] = brushMeshes.rBrushModelMeshes(row)?.solid ?? [];
    assertExists(group);
    assertEqual(group.animated, true, "its other state");
    assertEqual(
      gl_scene_tables.threeTables.materials.texture[group.material],
      texture.glTexture,
      "its first frame",
    );

    // no map: no rows
    cl.worldmodel = null;
    TR_BuildLightmaps();
    assertEqual(brushModelFirstRow(late), -1);
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    TR_BuildLightmaps();
  }
});

Deno.test("R_MarkLeaves marks the fat PVS of the eye in a leaf with a liquid surface", async () => {
  const { rOrigin } = await import("../../src/render/frontend/refdef.ts");
  const bsp = await import("../../src/sim/model/bspfile.ts");

  // a plane at z = 0, water below (leaf 1, its PVS sees itself) and air above
  // (leaf 2, sees itself): neither leaf's PVS sees the other, as in a map not
  // vised for transparent water
  const water = 1, air = 2; // the leafs' numbers
  const surfaces = [{ flags: SURF_DRAWTURB }];
  const waterLeaf: LeafFixture = {
    contents: bsp.CONTENTS_WATER,
    visofs: 0,
    surfaces,
  };
  const airLeaf: LeafFixture = { contents: bsp.CONTENTS_EMPTY, visofs: 1 };
  const world = makeBrushModel({
    root: {
      plane: { normal: [0, 0, 1] },
      children: [airLeaf, waterLeaf],
    },
    leafs: [null, waterLeaf, airLeaf],
    surfaces,
    visdata: new Uint8Array([0x01, 0x02]),
  });
  assertBrush(world);
  const visible = new Uint8Array(1);
  const mark = () =>
    worldMarkLeaves(world, frontState, rOrigin, false, visible);

  const oldLeaf = frontState.rViewLeaf;
  const oldOld = frontState.rOldViewLeaf;
  const oldOrigin = Array.from(rOrigin);
  const marked = (leaf: number) =>
    world.leafs.visframe[leaf] === frontState.rVisFrameCount;
  try {
    frontState.rViewLeaf = water;
    frontState.rOldViewLeaf = -1;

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
    const count = frontState.rVisFrameCount;
    mark();
    assertEqual(
      frontState.rVisFrameCount,
      count,
      "same origin: not marked again",
    );
    rOrigin.set([0, 0, -25]);
    mark();
    assertEqual(frontState.rVisFrameCount, count, "moved, same PVS: not again");
    rOrigin.set([0, 0, -3]);
    mark();
    assertEqual(
      frontState.rVisFrameCount,
      count + 1,
      "a changed PVS marks again",
    );
    assertEqual(marked(air), true, "and sees the air");

    // a leaf with no liquid surface keeps its own PVS, whatever the origin
    world.leafs.liquid[water] = 0;
    frontState.rOldViewLeaf = -1;
    rOrigin.set([0, 0, -3]);
    mark();
    assertEqual(marked(air), false, "the leaf's own PVS");
  } finally {
    frontState.rViewLeaf = oldLeaf;
    frontState.rOldViewLeaf = oldOld;
    rOrigin.set(oldOrigin);
  }
});

interface MapTexture {
  name: string;
  flags: number;
  width?: number;
  height?: number;
  pixels?: Uint8Array;
}

/**
 * buildLightmaps on a one-texinfo map of `textures` (texinfo 0: the first).
 * `body` gets the animation's frame 0 and the view's material frames.
 */
async function withAnimatedWorld(
  name: string,
  textures: MapTexture[],
  body: (base: Texture, frames: Int32Array) => void,
): Promise<void> {
  await import("../support/model_bind.ts"); // the model cache's file loader
  const model_mod = await import("../../src/sim/model/load.ts");
  const { comAddPack } = await import("../../src/fs/game_files.ts");
  const { writeMap, smallMap } = await import(
    "../../tools/formats/synthetic_bsp.js"
  );
  const map = { ...smallMap(), texinfo: 1, textures };
  for (const face of map.faces) face.texinfo = 0;
  const bytes = writeMap(false, map);
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
  }));
  const world = model_mod.modForName(name, true);
  assertExists(world, name);
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    cl.worldmodel = world;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = world;
    TR_BuildLightmaps();
    const base = world.textures?.find((t) => t?.name[1] === "0");
    assertExists(base);
    body(base, gl_scene_tables.threeTables.materials.texture);
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    TR_BuildLightmaps();
  }
}

Deno.test("an animated world batch in a texture array takes the view's material frame", async () => {
  const arrays = await import("../../src/render/world_arrays.ts");
  await withAnimatedWorld("maps/__anim_arrays.bsp", [
    { name: "+0slip", flags: 0 },
    { name: "+1slip", flags: 0 },
  ], (base, frames) => {
    const ref = arrays.worldarraysAdd(0, new Int32Array(0), true); // the load's, cached
    assertExists(ref);
    assertEqual(ref.code < 0, true, "an animated slot");
    const layers = ref.cls.layerMap?.array;
    assertExists(layers);
    assertExists(base.animNext);
    const slot = -1 - ref.code;
    for (const frame of [base.animNext, base]) {
      const shown = rTexture(frame.glTexture);
      assertExists(shown);
      frames[0] = frame.glTexture; // material 0: the map's one texture
      gl_world_meshes.rUpdateWorldTextureAnimations();
      assertEqual(
        layers[slot],
        ref.cls.layerOf.get(shown),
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
      worldBatchedMeshes.every((b) =>
        gl_materials.glWorldMaterialDiffuse(b.material) === shown
      ),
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
      const third = base.animNext?.animNext;
      assertExists(third);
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
  const oldFrame = frontState.rFrameCount;
  const draw = () => {
    TR_FillView();
    gl_surf_anim.rReadFrameClock(); // rDrawWorld
    gl_water.rUpdateWaterBatches();
  };

  try {
    cl.worldmodel = worldOf(waterSurfaces(2, () => TILED));
    cl.modelPrecache.fill(null);
    TR_BuildLightmaps();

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
    TR_BuildLightmaps();
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    cl.time = oldTime;
    frontState.rFrameCount = oldFrame;
  }
});
