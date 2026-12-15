// A world with more lightmap blocks than a texture array has layers on every
// device (rLightmapArray, lightmap.ts): Arcane Dimensions' ad_tears needs
// 297, and a 297-layer texture fails WebGPU's default limit of 256, which
// makes every draw that samples it invalid.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { BLOCK_WIDTH } = await import("../../src/platform/ports/scene_port.ts");
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
await import("../../src/render/scene_passes.ts");
const { WORLD_ARRAY_MAX_LAYERS } = await import(
  "../../src/render/world_arrays.ts"
);
const { cl } = await import("../../src/client/session.ts");
const { rState } = await import("../../src/render/render_state.ts");
const { frontState } = await import("../../src/render/frontend/state.ts");
const THREE = await import("three");
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../support/render_bind.ts"
);
const { rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
TR_BindClient();

/** A world of count triangles, each with a lightmap block to itself. */
function bigWorld(count) {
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
    vecs: [new Float32Array([1, 0, 0, 0]), new Float32Array([0, 1, 0, 0])],
    texture,
    flags: 0,
  };
  const surfaces = [];
  for (let i = 0; i < count; i++) {
    surfaces.push({
      flags: 0,
      numedges: 3,
      firstedge: 0,
      polys: null,
      plane: { normal: new Float32Array([0, 0, 1]) },
      texinfo,
      texturemins: [0, 0],
      // a lightmap of the block's size less 5 luxels: no room for a second
      // one in the block (real extents stop at 2000, 126 luxels)
      lmshift: 4,
      extents: new Int16Array([
        (BLOCK_WIDTH - 6) * 16,
        (BLOCK_WIDTH - 6) * 16,
      ]),
      styles: new Uint8Array([255, 255, 255, 255]),
      cachedDlight: false,
      dlightframe: -1,
      dlightbits: new Uint32Array(2),
      samples: null,
      lightmaptexturenum: 0,
      lightS: 0,
      lightT: 0,
    });
  }
  const leaf = {
    contents: -1,
    firstmarksurface: surfaces,
    nummarksurfaces: count,
  };
  return {
    name: "maps/many_blocks.bsp",
    vertexes: [
      { position: [0, 0, 0] },
      { position: [8, 0, 0] },
      { position: [0, 8, 0] },
    ],
    edges: [{ v: [0, 0] }, { v: [0, 1] }, { v: [1, 2] }, { v: [2, 0] }],
    surfedges: [1, 2, 3],
    surfaces,
    numsurfaces: count,
    firstmodelsurface: 0,
    nummodelsurfaces: count,
    numleafs: 1,
    leafs: [null, leaf],
  };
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
    assertEqual(first.image.depth, max, "the first array is full");
    assertEqual(second.image.depth, 6, "the second holds the rest");
    assertEqual(gl_lightmap.rLightmapArray(2), null, "and there is no third");
    const block = gl_lightmap.lightmapTextures[max + 2].image.data;
    assertEqual(block.buffer, second.image.data.buffer, "one buffer");
    assertEqual(
      block.byteOffset - second.image.data.byteOffset,
      2 * block.length,
      "block max + 2 is layer 2 of the second array",
    );

    // each batch samples one array, and its vertices name layers of it
    const batches = rState.scene.children
      .find((c) => c.name === "quake_world").children;
    const layers = batches.map((b) => {
      const pages = b.geometry.attributes.lmPage.array;
      return [...new Set(pages)].sort((a, c) => a - c);
    }).sort((a, c) => c.length - a.length);
    assertEqual(layers.length, 2, "one batch per lightmap array");
    assertEqual(layers[0].length, max, "layers of the first");
    assertEqual(layers[0][max - 1], max - 1, "its last layer");
    assertEqual(layers[1].join(), "0,1,2,3,4,5", "layers of the second");

    // only the dlight plane changes after the load; it has arrays of its own
    const firstDlight = gl_lightmap.rLightmapArray(0, 3);
    const secondDlight = gl_lightmap.rLightmapArray(1, 3);
    assertEqual(secondDlight.image.depth, 6, "split as the style plane is");

    // WebGL2 sends a changed block's rows to its own array and layer
    const sent = [];
    const webgl = {
      backend: {
        isWebGLBackend: true,
        copyTextureToTexture(_src, dst, _region, position) {
          sent.push([dst, position.z]);
        },
      },
      initTexture() {},
    };
    gl_lightmap.rUploadLightmapRect(
      max + 2,
      { l: 0, t: 0, w: 1, h: 1 },
      webgl,
    );
    assertEqual(sent[0][0], secondDlight, "to the second array");
    assertEqual(sent[0][1], 2, "layer 2");

    // WebGPU sends each array whole first, then the changed layer
    const inits = [];
    const webgpu = {
      backend: { isWebGPUBackend: true },
      initTexture(t) {
        inits.push(t);
      },
    };
    gl_lightmap.rUploadLightmapRect(0, { l: 0, t: 0, w: 1, h: 1 }, webgpu);
    gl_lightmap.rUploadLightmapRect(
      max + 2,
      { l: 0, t: 0, w: 1, h: 1 },
      webgpu,
    );
    assertEqual(inits[0], firstDlight, "the first array is initialised");
    assertEqual(inits[1], secondDlight, "and so is the second");
    assertEqual(secondDlight.layerUpdates.size, 0, "with no layer update");
    gl_lightmap.rUploadLightmapRect(
      max + 2,
      { l: 0, t: 0, w: 1, h: 1 },
      webgpu,
    );
    assertEqual([...secondDlight.layerUpdates].join(), "2", "then layer 2");
    assertEqual(firstDlight.layerUpdates.size, 0, "of the second array only");
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    rState.scene = oldScene;
    frontState.rFrameCount = oldFrame;
  }
});
