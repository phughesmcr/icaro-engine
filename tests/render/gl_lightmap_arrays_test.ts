// A world with more lightmap blocks than a texture array has layers on every
// device (rLightmapArray, lightmap.ts): Arcane Dimensions' ad_tears needs
// 297, and a 297-layer texture fails WebGPU's default limit of 256, which
// makes every draw that samples it invalid.

import type { Texture } from "three";
import type { SurfaceFixture } from "../support/brush_model.ts";
import { assertEqual, assertExists } from "../support/assert.ts";
import { type Pixels, texelsOf } from "../support/model_parts.ts";
import { fakeRenderer, meshOf } from "../support/render_fakes.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { BLOCK_BYTES, BLOCK_WIDTH, LM_DLIGHT } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const { threeTables } = await import("../../src/render/scene_tables.ts");
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
await import("../../src/render/scene_passes.ts");
const { WORLD_ARRAY_MAX_LAYERS } = await import(
  "../../src/render/world_arrays.ts"
);
const { cl } = await import("../../src/client/session.ts");
const { rState } = await import("../../src/render/render_state.ts");
const { frontState } = await import("../../src/render/frontend/state.ts");
const { vidState } = await import("../../src/platform/vid_state.ts");
const THREE = await import("three");
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../support/render_bind.ts"
);
const { rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
const { makeBrushModel } = await import("../support/brush_model.ts");
TR_BindClient();

/** Where the upload has a WebGPU queue write: `get` below gives the texture */
interface WriteTarget {
  texture: Texture;
  origin: { y: number; z: number };
}

/** Never settles: the fake devices aren't lost */
const lost = new Promise<never>(() => {});

/** A world of count triangles, each with a lightmap block to itself. */
function bigWorld(count: number) {
  const glTexture = new THREE.DataTexture(new Uint8Array(8 * 8 * 4), 8, 8);
  const texture = {
    name: "brick",
    width: 8,
    height: 8,
    animTotal: 0,
    animNext: null,
    alternateAnims: null,
    glTexture: rTextureAdd(glTexture),
  };
  const texinfo = {
    vecs: [[1, 0, 0, 0], [0, 1, 0, 0]],
    texture,
  };
  const surfaces: SurfaceFixture[] = [];
  for (let i = 0; i < count; i++) {
    surfaces.push({
      numedges: 3, // the one triangle
      texinfo,
      // a lightmap of the block's size less 5 luxels: no room for a second
      // one in the block (real extents stop at 2000, 126 luxels)
      extents: [(BLOCK_WIDTH - 6) * 16, (BLOCK_WIDTH - 6) * 16],
      styles: [255, 255, 255, 255],
    });
  }
  return makeBrushModel({
    name: "maps/many_blocks.bsp",
    vertexes: new Float32Array([0, 0, 0, 8, 0, 0, 0, 8, 0]),
    edges: new Uint32Array([0, 0, 0, 1, 1, 2, 2, 0]),
    surfedges: new Int32Array([1, 2, 3]),
    surfaces,
    leafs: [null, { contents: -1, surfaces }],
  });
}

Deno.test("lightmap blocks past the layer limit go in further arrays", () => {
  const max = WORLD_ARRAY_MAX_LAYERS;
  const count = max + 6;
  const oldFrame = frontState.rFrameCount;
  const oldScene = rState.scene;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    const mod = bigWorld(count);
    rState.scene = new THREE.Scene();
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    assertEqual(gl_lightmap_fe.lightmapState.count, count, "blocks in use");

    const first = gl_lightmap.rLightmapArray(0);
    const second = gl_lightmap.rLightmapArray(1);
    assertExists(first);
    assertExists(second);
    assertEqual(first.image.depth, max, "the first array is full");
    assertEqual(second.image.depth, 6, "the second holds the rest");
    assertEqual(gl_lightmap.rLightmapArray(2), null, "and there is no third");
    const block = texelsOf(gl_lightmap.lightmapTextures[max + 2]);
    const secondData = texelsOf(second);
    assertEqual(block.buffer, secondData.buffer, "one buffer");
    assertEqual(
      block.byteOffset - secondData.byteOffset,
      2 * block.length,
      "block max + 2 is layer 2 of the second array",
    );

    // each batch samples one array, and its vertices name layers of it
    const world = rState.scene.children
      .find((c) => c.name === "quake_world");
    assertExists(world);
    const layers = world.children.map((b) => {
      const { layerPage } = meshOf(b).geometry.attributes;
      const pages = new Set<number>();
      for (let i = 0; i < layerPage.count; i++) {
        pages.add(Math.round(layerPage.getY(i) * 32767));
      }
      return [...pages].sort((a, c) => a - c);
    }).sort((a, c) => c.length - a.length);
    assertEqual(layers.length, 2, "one batch per lightmap array");
    assertEqual(layers[0].length, max, "layers of the first");
    assertEqual(layers[0][max - 1], max - 1, "its last layer");
    assertEqual(layers[1].join(), "0,1,2,3,4,5", "layers of the second");

    // only the dlight plane changes after the load; it has arrays of its own
    const firstDlight = gl_lightmap.rLightmapArray(0, 3);
    const secondDlight = gl_lightmap.rLightmapArray(1, 3);
    assertExists(firstDlight);
    assertExists(secondDlight);
    assertEqual(secondDlight.image.depth, 6, "split as the style plane is");

    // WebGL2 sends a changed block's rows to its own array and layer
    const sent: [Texture, number][] = [];
    const webgl = fakeRenderer({
      backend: {
        isWebGLBackend: true,
        copyTextureToTexture(
          _src: Texture,
          dst: Texture,
          _region: unknown,
          position: { z: number },
        ) {
          sent.push([dst, position.z]);
        },
      },
      initTexture() {},
    });
    gl_lightmap.rUploadLightmapRect(
      max + 2,
      { l: 0, t: 0, w: 1, h: 1 },
      webgl,
    );
    assertEqual(sent[0][0], secondDlight, "to the second array");
    assertEqual(sent[0][1], 2, "layer 2");

    // WebGPU writes the rows into the changed block's array and layer
    const inits: Texture[] = [];
    const writes: { dst: Texture; at: number[]; data: Uint8Array }[] = [];
    const webgpu = fakeRenderer({
      backend: {
        isWebGPUBackend: true,
        get: (texture: Texture) => ({ texture }),
        device: {
          lost,
          queue: {
            writeTexture(
              dst: WriteTarget,
              data: Uint8Array,
              layout: { offset: number },
              size: { height: number },
            ) {
              writes.push({
                dst: dst.texture,
                at: [dst.origin.y, dst.origin.z, layout.offset, size.height],
                data,
              });
            },
          },
        },
      },
      initTexture(t: Texture) {
        inits.push(t);
      },
    });
    const versions = [firstDlight.version, secondDlight.version].join();
    gl_lightmap.rUploadLightmapRect(0, { l: 0, t: 0, w: 1, h: 1 }, webgpu);
    gl_lightmap.rUploadLightmapRect(
      max + 2,
      { l: 0, t: 7, w: 1, h: 3 },
      webgpu,
    );
    assertEqual(inits[0], firstDlight, "the first array is initialised");
    assertEqual(inits[1], secondDlight, "and so is the second");
    assertEqual(writes[1].dst, secondDlight, "into the second array");
    assertEqual(
      writes[1].data,
      gl_lightmap.lightmapDlightTextures[max + 2].image.data,
      "from the block's bytes",
    );
    assertEqual(
      writes[1].at.join(),
      "7,2," + (7 * BLOCK_BYTES / 256) + ",3",
      "rows 7 to 9 of layer 2",
    );
    assertEqual(
      [firstDlight.version, secondDlight.version].join(),
      versions,
      "nothing marked for the renderer to send again",
    );
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    rState.scene = oldScene;
    frontState.rFrameCount = oldFrame;
  }
});

Deno.test("the style planes' bytes are dropped once uploaded and return after a lost device", () => {
  const oldScene = rState.scene;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldRenderer = vidState.renderer;
  try {
    const mod = bigWorld(2);
    rState.scene = new THREE.Scene();
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    const array = gl_lightmap.rLightmapArray(0);
    assertExists(array);
    const [seen, later] = gl_lightmap.lightmapTextures;
    const bytes = texelsOf(array).slice();
    // something samples the first block by itself, nothing yet the second
    gl_lightmap.lightmapGpuUsed[0] = 1;

    const sent: [Texture, Pixels["data"]][] = [];
    vidState.renderer = fakeRenderer({
      initTexture: (t: Texture) => sent.push([t, texelsOf(t).slice()]),
      backend: {},
    });
    gl_lightmap.rBlendLightmaps();

    assertEqual(sent.map(([t]) => t).join(), [array, seen].join(), "uploaded");
    assertEqual(sent[0][1].join(), bytes.join(), "with its bytes");
    assertEqual(
      [array.image.data, seen.image.data, later.image.data].join(),
      ",,",
    );
    assertEqual(gl_lightmap_fe.lightmapShared[0], null, "nor the front-end's");

    // a brush entity on the second block is drawn for the first time
    sent.length = 0;
    gl_lightmap.rNeedLightmapBlock(1);
    gl_lightmap.rNeedLightmapBlock(1);
    assertEqual(sent.length, 1, "uploaded once");
    assertEqual(sent[0][0], later);
    assertEqual(sent[0][1].join(), bytes.subarray(bytes.length / 2).join());
    assertEqual(later.image.data, null);

    gl_lightmap.rLightmapsContextRestored();
    assertEqual(texelsOf(array).join(), bytes.join(), "filled again");
    assertEqual(texelsOf(later).buffer, texelsOf(array).buffer);
  } finally {
    vidState.renderer = oldRenderer;
    rState.scene = oldScene;
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
  }
});

Deno.test("each run of changed rows is uploaded on its own, small gaps included", () => {
  const oldFrame = frontState.rFrameCount;
  const oldScene = rState.scene;
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldRenderer = vidState.renderer;
  try {
    const mod = bigWorld(1);
    rState.scene = new THREE.Scene();
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();
    const { rows, dirty } = threeTables.lightmaps;
    const sent: [number, number][] = [];
    vidState.renderer = fakeRenderer({
      initTexture() {},
      backend: {
        isWebGPUBackend: true,
        get: (texture: Texture) => ({ texture }),
        device: {
          lost,
          queue: {
            writeTexture(
              dst: WriteTarget,
              _data: Uint8Array,
              _layout: unknown,
              size: { height: number },
            ) {
              sent.push([dst.origin.y, size.height]);
            },
          },
        },
      },
    });
    gl_lightmap.rBlendLightmaps(); // what the load left
    sent.length = 0;

    // rows 0-1 and 6 (a gap of 4), 20 (a gap of 13), and the last one
    rows.fill(1, 0, 2);
    rows[6] = rows[20] = rows[255] = 1;
    dirty[0] = 1 << LM_DLIGHT;
    gl_lightmap.rBlendLightmaps();

    assertEqual(sent.join(" "), "0,7 20,1 255,1");
    assertEqual(
      rows.subarray(0, 256).indexOf(1),
      -1,
      "the upload empties the page's rows",
    );
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    rState.scene = oldScene;
    frontState.rFrameCount = oldFrame;
    vidState.renderer = oldRenderer;
  }
});
