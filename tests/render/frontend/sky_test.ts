// sky.ts: sky textures, skyboxes and drawing the sky.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { imageLoadExternal, imageLoadTGA } from "../../../src/fs/image.ts";
import {
  cubemapOrder,
  skyBind,
  skyClearAll,
  skyGetSkyBox,
  skyLoadSkyBox,
  skyLoadSkyBoxFaces,
  skyNewMap,
  skySkyCommandF,
} from "../../../src/render/frontend/sky.ts";
import {
  skyroom,
  skySkyRoomCommandF,
  skySkyRoomView,
  skyTurnView,
} from "../../../src/render/frontend/sky_room.ts";
import {
  comAddPack,
  comGetLooseFileBasePaths,
  comSetLooseFileBasePaths,
} from "../../../src/fs/game_files.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { cmdTokenizeString } from "../../../src/console/cmd.ts";
import { frontState } from "../../../src/render/frontend/state.ts";

const gl_rsurf = await import("../../../src/render/world_surfaces.ts");
const { rSkyGeometry, worldSky } = await import(
  "../../../src/render/sky_chain.ts"
);
const { _skySurfaces } = await import("../../../src/render/surface_state.ts");
await import("../../../src/render/brush_draw.ts");
const { drawCache } = await import("../../../src/render/draw_cache.ts");
const { drawBrush, loadBrushModels } = await import(
  "../../support/brush_draw.ts"
);
const { instanceKey } = await import(
  "../../../src/render/frontend/instances.ts"
);
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e) => drawCache(instanceKey(e));
await import("../../../src/render/scene_passes.ts");
const { gl_texsort } = await import("../../../src/render/frontend/refdef.ts");
const { cl } = await import("../../../src/client/session.ts");
const { SURF_DRAWSKY, SURF_DRAWTILED, SURF_PLANEBACK } = await import(
  "../../../src/sim/model/types.ts"
);
const { ENTSCALE_DEFAULT, entScaleEncode } = await import(
  "../../../src/sim/limits.ts"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const { threeResources } = await import(
  "../../../src/render/model_upload.ts"
);
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
TR_BindClient();

// Tests for src/fs/image.ts (QuakeSpasm Image_LoadTGA) and
// src/render/frontend/sky.ts
// (Ironwail skyboxes): targa decoding, the worldspawn "sky" key and loading
// the six faces. Every image here is synthetic: commercial data must never be
// committed.
function assertPixels(image, expected, message) {
  assertEqual(image.data.length, expected.length, message + " length");
  for (let i = 0; i < expected.length; i++) {
    assertEqual(image.data[i], expected[i], message + " byte " + i);
  }
}

// An 18-byte targa header followed by an optional image ID and the data
function tga(
  { type, width, height, bpp, attributes = 0, id = [], colormap = null, body },
) {
  const header = new Uint8Array(18);
  header[0] = id.length;
  if (colormap !== null) {
    header[1] = 1;
    header[5] = colormap.entries & 0xff;
    header[6] = colormap.entries >> 8;
    header[7] = colormap.size;
  }

  header[2] = type;
  header[12] = width & 0xff;
  header[13] = width >> 8;
  header[14] = height & 0xff;
  header[15] = height >> 8;
  header[16] = bpp;
  header[17] = attributes;
  return new Uint8Array([...header, ...id, ...body]);
}

// imageLoadTGA

Deno.test("Image_LoadTGA flips a bottom-up 24-bit targa and swaps BGR", () => {
  // 2x2, bottom row first: bottom = red, green; top = blue, white
  const image = imageLoadTGA(
    tga({
      type: 2,
      width: 2,
      height: 2,
      bpp: 24,
      body: [
        0,
        0,
        255,
        0,
        255,
        0,
        255,
        0,
        0,
        255,
        255,
        255,
      ],
    }),
  );
  assertEqual(image.width, 2, "width");
  assertEqual(image.height, 2, "height");
  assertPixels(image, [
    0,
    0,
    255,
    255,
    255,
    255,
    255,
    255,
    255,
    0,
    0,
    255,
    0,
    255,
    0,
    255,
  ], "pixels");
});

Deno.test("Image_LoadTGA keeps a top-down 32-bit targa and skips the image ID", () => {
  const image = imageLoadTGA(
    tga({
      type: 2,
      width: 2,
      height: 1,
      bpp: 32,
      attributes: 0x28,
      id: [9, 9, 9],
      body: [
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
      ],
    }),
  );
  assertPixels(image, [3, 2, 1, 4, 7, 6, 5, 8], "pixels");
});

Deno.test("Image_LoadTGA refuses a size its file can't hold before allocating it", () => {
  // 65535 x 65535 would be 17 GB of RGBA from a 21-byte file
  for (const type of [2, 10]) {
    assertEqual(
      imageLoadTGA(tga({
        type,
        width: 0xffff,
        height: 0xffff,
        bpp: 24,
        body: [0xff, 1, 2, 3],
      })),
      null,
      `type ${type}`,
    );
  }

  // the bound is the densest run-length encoding: one packet of 128 pixels
  const runs = imageLoadTGA(tga({
    type: 10,
    width: 16,
    height: 8,
    bpp: 24,
    body: [0xff, 1, 2, 3],
  }));
  assertEqual(runs.data.length, 16 * 8 * 4, "128 pixels in one packet load");
  assertEqual(
    imageLoadTGA(tga({
      type: 10,
      width: 16,
      height: 9,
      bpp: 24,
      body: [0xff, 1, 2, 3],
    })),
    null,
    "144 pixels need two packets",
  );

  // a truncated uncompressed targa still loads, padded with 0, as before
  const cut = imageLoadTGA(tga({
    type: 2,
    width: 4,
    height: 4,
    bpp: 24,
    attributes: 0x20,
    body: [1, 2, 3, 4, 5, 6, 7],
  }));
  const raw = [3, 2, 1, 255, 6, 5, 4, 255, 0, 0, 7, 255];
  const padding = new Array(13).fill([0, 0, 0, 255]).flat();
  assertPixels(cut, [...raw, ...padding], "cut");
});

Deno.test("Image_LoadTGA decodes run-length packets that cross rows", () => {
  // 3x2 top-down, 24-bit: a run of 4 (crosses into row 2), then 2 raw pixels
  const image = imageLoadTGA(
    tga({
      type: 10,
      width: 3,
      height: 2,
      bpp: 24,
      attributes: 0x20,
      body: [
        0x83,
        10,
        20,
        30,
        0x01,
        1,
        2,
        3,
        4,
        5,
        6,
      ],
    }),
  );
  assertPixels(image, [
    30,
    20,
    10,
    255,
    30,
    20,
    10,
    255,
    30,
    20,
    10,
    255,
    30,
    20,
    10,
    255,
    3,
    2,
    1,
    255,
    6,
    5,
    4,
    255,
  ], "pixels");

  // the same bottom-up, 32-bit: the first packets fill the bottom row
  const up = imageLoadTGA(tga({
    type: 10,
    width: 3,
    height: 2,
    bpp: 32,
    body: [
      0x01,
      1,
      2,
      3,
      40,
      4,
      5,
      6,
      50,
      0x83,
      10,
      20,
      30,
      60,
    ],
  }));
  assertPixels(up, [
    30,
    20,
    10,
    60,
    30,
    20,
    10,
    60,
    30,
    20,
    10,
    60,
    3,
    2,
    1,
    40,
    6,
    5,
    4,
    50,
    30,
    20,
    10,
    60,
  ], "bottom-up pixels");
});

Deno.test("Image_LoadTGA reads grayscale and paletted targas", () => {
  const gray = imageLoadTGA(
    tga({
      type: 3,
      width: 2,
      height: 1,
      bpp: 8,
      attributes: 0x20,
      body: [7, 200],
    }),
  );
  assertPixels(gray, [7, 7, 7, 255, 200, 200, 200, 255], "grayscale");

  const paletted = imageLoadTGA(
    tga({
      type: 1,
      width: 2,
      height: 1,
      bpp: 8,
      attributes: 0x20,
      colormap: { entries: 2, size: 24 },
      body: [1, 2, 3, 4, 5, 6, 1, 0],
    }),
  );
  assertPixels(paletted, [6, 5, 4, 255, 3, 2, 1, 255], "paletted");
});

Deno.test("Image_LoadTGA refuses unsupported targas without ending the game", () => {
  assertEqual(
    imageLoadTGA(tga({ type: 9, width: 1, height: 1, bpp: 8, body: [0] })),
    null,
    "RLE paletted",
  );
  assertEqual(
    imageLoadTGA(tga({ type: 2, width: 1, height: 1, bpp: 16, body: [0, 0] })),
    null,
    "16-bit",
  );
  assertEqual(imageLoadTGA(new Uint8Array(4)), null, "truncated header");
});

// Skyboxes

const SUF = ["rt", "bk", "lf", "ft", "up", "dn"];

// Adds gfx/env/<name><suf>.tga faces, each one size x size and filled with
// its suffix index as the red channel, to an in-memory pak
function addSkyBox(name, size, { skip = [], sizes = {} } = {}) {
  const files = [];
  const blobs = [];
  let pos = 0;
  for (let i = 0; i < 6; i++) {
    if (skip.includes(SUF[i])) continue;
    const w = sizes[SUF[i]] !== undefined ? sizes[SUF[i]] : size;
    const body = [];
    for (let p = 0; p < w * size; p++) body.push(0, 0, i + 1); // BGR
    const bytes = tga({
      type: 2,
      width: w,
      height: size,
      bpp: 24,
      attributes: 0x20,
      body,
    });
    files.push({
      name: "gfx/env/" + name + SUF[i] + ".tga",
      filepos: pos,
      filelen: bytes.length,
    });
    blobs.push(bytes);
    pos += bytes.length;
  }

  const data = new Uint8Array(pos);
  let o = 0;
  for (const b of blobs) {
    data.set(b, o);
    o += b.length;
  }

  comAddPack({ files, data: data.buffer });
}

function worldspawn(keys) {
  return '{\n"classname" "worldspawn"\n' + keys +
    '\n}\n{\n"classname" "info_null"\n"sky" "__test_other_"\n}\n';
}

addSkyBox("__test_a/a_", 2);

addSkyBox("__test_b/b_", 2, { skip: ["up"] });

addSkyBox("__test_c/c_", 2, { sizes: { lf: 1 } });

/** The six faces of a box as skyLoadSkyBox reads them */
function boxFaces(name) {
  return Promise.all(
    SUF.map((suf) => imageLoadExternal("gfx/env/" + name + suf + ".tga")),
  ).then((images) => skyLoadSkyBoxFaces(name, images));
}

Deno.test("Sky_LoadSkyBoxFaces orders the faces ft bk up dn rt lf", async () => {
  const loaded = await boxFaces("__test_a/a_");
  assertEqual(loaded.size, 2, "size");
  const names = ["ft", "bk", "up", "dn", "rt", "lf"];
  for (let i = 0; i < 6; i++) {
    assertEqual(cubemapOrder[i], SUF.indexOf(names[i]), "cubemap_order " + i);
    assertEqual(
      loaded.faces[i][0],
      SUF.indexOf(names[i]) + 1,
      "face " + names[i],
    );
  }

  // a missing face is null (drawn black); none at all, or mixed sizes, give
  // the scrolling sky
  const partial = await boxFaces("__test_b/b_");
  assertEqual(partial.faces[2], null, "missing up face");
  assertEqual(partial.faces[0][0], 4, "ft still loaded");
  assertEqual(await boxFaces("__test_none/n_"), null, "no faces");
  assertEqual(await boxFaces("__test_c/c_"), null, "mixed sizes");
});

Deno.test("Sky_NewMap loads the worldspawn _sky box and resets without one", async () => {
  try {
    await skyNewMap(worldspawn('"_sky" "__test_a/a_"'));
    const sky = skyGetSkyBox();
    if (sky === null) throw new Error("_sky: expected a skybox");
    assertEqual(sky.name, "__test_a/a_", "name");
    const images = rTexture(sky.cube).image;
    assertEqual(images.length, 6, "cubemap faces");
    assertEqual(images[0].image.data[0], 4, "+X is ft");
    assertEqual(images[4].image.data[0], 1, "+Z is rt");

    // the same box on the next map is reused
    await skyNewMap(worldspawn('"sky " "__test_a/a_"'));
    assertEqual(
      skyGetSkyBox(),
      sky,
      'reused for "sky " with a trailing space',
    );

    // no key: the scrolling sky. The info_null's "sky" is not worldspawn's.
    await skyNewMap(worldspawn('"wad" "gfx.wad"'));
    assertEqual(skyGetSkyBox(), null, "no sky key");

    await skyNewMap(worldspawn('"skyname" "__test_a/a_"'));
    assertEqual(skyGetSkyBox() !== null, true, "skyname");
    await skyNewMap(worldspawn('"qlsky" "__test_none/n_"'));
    assertEqual(skyGetSkyBox(), null, "qlsky with no faces");
    await skyNewMap(null);
    assertEqual(skyGetSkyBox(), null, "no entities");
  } finally {
    skyClearAll();
  }
});

Deno.test("Sky_NewMap drops a box whose faces arrive after the next map loaded", async () => {
  try {
    const pending = skyNewMap(worldspawn('"sky" "__test_b/b_"'));
    await skyNewMap(worldspawn(""));
    await pending;
    assertEqual(skyGetSkyBox(), null, "stale box installed");

    // the sky command, and "" turning the box off
    await skyLoadSkyBox("__test_b/b_");
    assertEqual(skyGetSkyBox().name, "__test_b/b_", "loaded");
    await skyLoadSkyBox("");
    assertEqual(skyGetSkyBox(), null, "off");
  } finally {
    skyClearAll();
  }
});

Deno.test("Sky_NewMap frees the cached box when the next map uses another one", async () => {
  try {
    await skyNewMap(worldspawn('"sky" "__test_a/a_"'));
    const first = skyGetSkyBox();
    let disposed = 0;
    rTexture(first.cube).dispose = () => disposed++;

    // turning the box off keeps it cached, and asking again reuses it
    await skyLoadSkyBox("");
    await skyLoadSkyBox("__test_a/a_");
    assertEqual(skyGetSkyBox(), first, 'reused after sky ""');
    assertEqual(disposed, 0, "disposed while cached");

    await skyNewMap(worldspawn('"sky" "__test_b/b_"'));
    assertEqual(disposed, 1, "old box disposed for another box");
    const second = skyGetSkyBox();
    rTexture(second.cube).dispose = () => disposed++;
    await skyNewMap(worldspawn(""));
    assertEqual(disposed, 2, "old box disposed for no box");
  } finally {
    skyClearAll();
  }
});

/** Runs fn with the sky bound to resources that record the calls it gets. */
async function withRecorder(fn) {
  const calls = [];
  let next = 50;
  skyBind({
    createCubeTexture: (size, faces) => {
      calls.push("create " + size + " " + faces.length + " " + next);
      return next++;
    },
    setSkyBox: (cube) => calls.push("show " + cube),
    disposeTexture: (handle) => calls.push("free " + handle),
  });
  const take = () => calls.splice(0).join(", ");
  try {
    await fn(take);
  } finally {
    await skyNewMap(null); // forget the recorder's handles
    skyBind(threeResources);
  }
}

Deno.test("the box's calls: made once, hidden before it is freed, a late one never made", async () => {
  await skyNewMap(null); // no box cached
  await withRecorder(async (take) => {
    const loadA = skyNewMap(worldspawn('"sky" "__test_a/a_"'));
    assertEqual(take(), "show -1, show -1", "the scrolling sky meanwhile");
    await loadA;
    assertEqual(take(), "create 2 6 50, show 50", "loaded");

    // asking for the one shown changes nothing; off and on again reuses it
    await skyLoadSkyBox("__test_a/a_");
    assertEqual(take(), "", "no change");
    await skyLoadSkyBox("");
    await skyLoadSkyBox("__test_a/a_");
    assertEqual(take(), "show -1, show 50", "reused");
    await skyNewMap(worldspawn('"sky" "__test_a/a_"'));
    assertEqual(take(), "show -1, show 50", "reused by the next map");

    // another box during the map frees the last one when it is in
    await skyLoadSkyBox("__test_b/b_");
    assertEqual(take(), "show -1, free 50, create 2 6 51, show 51", "changed");

    // a box that can't load leaves the scrolling sky and the cached box
    await skyLoadSkyBox("__test_c/c_");
    assertEqual(take(), "show -1, show -1", "faces of mixed sizes");
    await skyLoadSkyBox("__test_b/b_");
    assertEqual(take(), "show 51", "the last box is still cached");

    // faces that arrive after a change are dropped before a cube is made
    const late = skyLoadSkyBox("__test_a/a_");
    await skyLoadSkyBox("");
    await late;
    assertEqual(take(), "show -1, show -1", "late");

    // a map without it frees it, after hiding it
    await skyNewMap(worldspawn(""));
    assertEqual(take(), "show -1, free 51", "the next map");
  });
});

Deno.test("with no renderer bound no box loads, and asking again retries", async () => {
  await skyNewMap(null);
  skyBind(null);
  try {
    await skyLoadSkyBox("__test_a/a_");
    assertEqual(skyGetSkyBox(), null, "unbound");
    skyBind(threeResources);
    await skyLoadSkyBox("__test_a/a_");
    assertEqual(skyGetSkyBox().name, "__test_a/a_", "bound");

    // unbinding with a box cached: the next map drops it without a call
    skyBind(null);
    await skyNewMap(null);
    assertEqual(skyGetSkyBox(), null, "unbound again");
  } finally {
    skyBind(threeResources);
    skyClearAll();
  }
});

// The sky command doesn't return its fetch: with the faces in the pak and no
// loose paths to read from disk, it settles within one macrotask
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

Deno.test("The sky command reports, loads, and retries a box that failed", async () => {
  const printed = [];
  conSetPrintFunctions((fmt) => printed.push(fmt), () => {});
  const loosePaths = comGetLooseFileBasePaths();
  comSetLooseFileBasePaths([]); // the missing faces fail without a disk read
  try {
    cmdTokenizeString("sky __test_none/n_");
    skySkyCommandF();
    await settle(); // the command's fetch
    assertEqual(skyGetSkyBox(), null, "no faces");

    // a failed load clears the name, so the query shows "" and asking again retries
    printed.length = 0;
    cmdTokenizeString("sky");
    skySkyCommandF();
    assertEqual(printed.join(""), '"sky" is ""\n', "query after failure");

    cmdTokenizeString("sky __test_a/a_");
    skySkyCommandF();
    await settle();
    assertEqual(skyGetSkyBox().name, "__test_a/a_", "loaded by the command");

    printed.length = 0;
    cmdTokenizeString("sky");
    skySkyCommandF();
    assertEqual(printed.join(""), '"sky" is "__test_a/a_"\n', "query");

    printed.length = 0;
    cmdTokenizeString("sky a b");
    skySkyCommandF();
    assertEqual(printed.join(""), "usage: sky <skyname>\n", "usage");
  } finally {
    conSetPrintFunctions(null, null);
    comSetLooseFileBasePaths(loosePaths);
    skyClearAll();
  }
});

Deno.test("a skybox name that could leave gfx/env/ is never fetched", async () => {
  const read = [];
  const readFile = Deno.readFile;
  const loosePaths = comGetLooseFileBasePaths();
  comSetLooseFileBasePaths(["static/__sky/"]);
  Deno.readFile = (url) => {
    read.push(url);
    return Promise.reject(new Deno.errors.NotFound());
  };
  conSetPrintFunctions(() => {}, () => {});
  try {
    await skyLoadSkyBox("__test_a/a_");
    for (
      const name of [
        "../../secret",
        "a/../../secret",
        "..\\..\\secret",
        "%2e%2e/secret",
        "/etc/secret",
        "//evil.example/x",
        "https://evil.example/x",
      ]
    ) {
      await skyLoadSkyBox(name); // the sky command and a server's stuffcmd
      await skyNewMap(worldspawn('"sky" "' + name + '"')); // a map's key
      assertEqual(skyGetSkyBox(), null, name);
    }
    assertEqual(read.join(), "", "nothing read");

    await skyLoadSkyBox("night");
    assertEqual(
      read.includes("static/__sky/gfx/env/nightrt.tga"),
      true,
      "a plain name still is",
    );
    await skyLoadSkyBox("folder/");
    assertEqual(
      read.includes("static/__sky/gfx/env/folder/rt.tga"),
      true,
      "so is a folder of faces",
    );
  } finally {
    Deno.readFile = readFile;
    conSetPrintFunctions(null, null);
    comSetLooseFileBasePaths(loosePaths);
    skyClearAll();
  }
});

// Which SURF_DRAWSKY surfaces world_surfaces.ts draws.
/** A sky face on the plane z = 0, as Mod_PolyForUnlitSurface leaves it. */
function makeSkySurface(texture) {
  return {
    flags: SURF_DRAWSKY | SURF_DRAWTILED,
    texinfo: { texture },
    plane: { type: 2, normal: new Float32Array([0, 0, 1]), dist: 0 },
    lightmaptexturenum: 0,
    styles: new Uint8Array([255, 255, 255, 255]),
    polys: {
      next: null,
      numverts: 3,
      verts: [
        new Float32Array([0, 0, 0, 0, 0, 0, 0]),
        new Float32Array([0, 64, 0, 0, 0, 0, 0]),
        new Float32Array([64, 0, 0, 0, 0, 0, 0]),
      ],
    },
  };
}

/** A world sky surface with its two layers' geometries (rBuildWorldSky). */
function makeWorldSky() {
  const layer = () => ({
    geometry: rSkyGeometry(
      new Float32Array([0, 0, 0, 64, 0, 0, 0, 64, 0]),
    ),
    vertexCount: 3,
  });
  const surface = { _skyGeoCache: layer(), _skyGeoCache2: layer() };
  _skySurfaces.add(surface);
  return surface;
}

/** Runs fn with a world of nothing but the given textures. */
function withWorld(textures, fn) {
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = frontState.rWorldEntity;
  const oldSkyTextureNum = frontState.skytexturenum;
  const oldTexsort = gl_texsort.value;

  try {
    gl_texsort.value = 1;
    frontState.rWorldEntity = { model: null, frame: 0 };
    cl.worldmodel = {
      nodes: [{ contents: -2 }], // CONTENTS_SOLID: nothing to recurse into
      numleafs: 0,
      leafs: [],
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      numsurfaces: 0,
      surfaces: [],
      numtextures: textures.length,
      textures,
    };
    fn();
  } finally {
    TR_BuildLightmaps(); // drops the sky meshes and their geometry
    gl_texsort.value = oldTexsort;
    frontState.skytexturenum = oldSkyTextureNum;
    frontState.rWorldEntity = oldWorldentity;
    cl.worldmodel = oldWorldmodel;
  }
}

Deno.test("the sky surfaces in the walk's list are drawn, and no others", () => {
  const { sky } = threeTables.world;
  const oldSky = sky.count;
  withWorld([], () => {
    const oldSurfaces = worldSky.slice();
    const surfaces = [0, 1, 2].map(makeWorldSky);
    try {
      worldSky.length = 0;
      worldSky[1] = surfaces[0];
      worldSky[4] = surfaces[1];
      worldSky[5] = surfaces[2];
      threeTables.world = {
        ...threeTables.world,
        sky: { index: Int32Array.of(4, 2, 1, 5), count: 3 },
      };

      gl_rsurf.rDrawWorld();

      for (const s of surfaces.slice(0, 2)) {
        assert(
          s._skyMesh != null && s._skyMesh.parent !== null,
          "a listed surface is not drawn",
        );
      }
      assert(surfaces[2]._skyMesh === undefined, "past the list's count");
      // one cloud layer pair per map (QuakeSpasm Sky_LoadTexture)
      assert(
        surfaces[0]._skyMesh.material === surfaces[1]._skyMesh.material,
        "sky surfaces do not share the map's sky material",
      );

      // a view that reaches no sky takes it out of the scene
      threeTables.world.sky.count = 0;
      gl_rsurf.rDrawWorld();
      gl_rsurf.rCleanupSkyMeshes();
      assert(surfaces[0]._skyMesh.parent === null, "unlisted sky stayed");
    } finally {
      worldSky.length = 0;
      worldSky.push(...oldSurfaces);
      threeTables.world = { ...threeTables.world, sky };
      sky.count = oldSky;
    }
  });
});

// QuakeSpasm Sky_ProcessEntities: a brush entity's front-facing sky faces,
// moved into world space.
Deno.test("a brush entity's sky faces are drawn in world space", () => {
  const texture = { name: "sky4", animTotal: 0 };
  const front = makeSkySurface(texture);
  const back = makeSkySurface(texture);
  back.flags |= SURF_PLANEBACK;
  const model = {
    mins: new Float32Array([0, 0, -1]),
    maxs: new Float32Array([64, 64, 1]),
    radius: 96,
    firstmodelsurface: 0,
    nummodelsurfaces: 2,
    surfaces: [front, back],
  };
  const makeEntity = (x) => ({
    origin: new Float32Array([x, 0, 0]),
    angles: new Float32Array(3),
    frame: 0,
    scale: ENTSCALE_DEFAULT,
    model,
  });
  const meshOf = (entity, i) => brushCache(entity).brushSky.faces[i]._skyMesh;
  const vertex = (mesh, i) =>
    Array.from(mesh.geometry.attributes.position.array.slice(i * 3, i * 3 + 3))
      .map((v) => Math.round(v)).join(" ");
  const oldVieworg = Array.from(threeTables.view.origin);
  const oldModels = cl.modelPrecache.slice();

  withWorld([], () => {
    try {
      cl.modelPrecache.fill(null);
      threeTables.view.origin.set([100, 10, 10]);
      gl_rsurf.rDrawWorld(); // creates the world group
      loadBrushModels();

      const entity = makeEntity(100);
      drawBrush(entity, brushCache(entity));
      const mesh = meshOf(entity, 0);
      assert(mesh != null && mesh.parent !== null, "sky face is not drawn");
      assert(meshOf(entity, 1) == null, "back-facing sky face was drawn");
      assert(vertex(mesh, 2) === "164 0 0", `at origin: ${vertex(mesh, 2)}`);
      assert(front.polys.verts[2][0] === 64, "model polys were moved");

      // a second entity of the same model has geometry of its own
      const other = makeEntity(300);
      threeTables.view.origin.set([300, 10, 10]);
      drawBrush(other, brushCache(other));
      assert(meshOf(other, 0) !== mesh, "entities share a sky mesh");
      assert(vertex(mesh, 2) === "164 0 0", "first entity's sky moved");

      const geometry = mesh.geometry;
      entity.origin[0] = 200;
      entity.angles[1] = 90; // yaw
      threeTables.view.origin.set([200, 10, 10]);
      drawBrush(entity, brushCache(entity));
      assert(mesh.geometry === geometry, "moving rebuilt the geometry");
      assert(vertex(mesh, 2) === "200 64 0", `moved: ${vertex(mesh, 2)}`);
      const second = brushCache(entity).brushSky.faces[0]._skyGeoCache2;
      assert(vertex(second, 2) === "200 64 0", "the cloud layer's own moved");
      const center = geometry.boundingSphere.center;
      assert(center.x > 150, "bounding sphere was not updated");

      // the entity's scale, as on its other faces (Ironwail
      // R_InitBModelInstance); a change of scale alone moves them
      entity.scale = entScaleEncode(2);
      drawBrush(entity, brushCache(entity));
      assert(vertex(mesh, 2) === "200 128 0", `scaled: ${vertex(mesh, 2)}`);

      // seen from between the face's plane and the scaled face's: behind it
      front.plane.dist = 8;
      const raised = makeEntity(0);
      raised.model = { ...model }; // loads the plane as it is now
      raised.scale = entScaleEncode(2);
      threeTables.view.origin.set([0, 0, 12]);
      drawBrush(raised, brushCache(raised));
      assert(meshOf(raised, 0) == null, "face behind its scaled plane drawn");
      front.plane.dist = 0;

      // the same entity with another model has that one's faces
      const before = brushCache(other).brushSky;
      other.model = { ...model, nummodelsurfaces: 1 };
      threeTables.view.origin.set([300, 10, 10]);
      drawBrush(other, brushCache(other));
      assert(
        brushCache(other).brushSky !== before,
        "the old model's sky stayed",
      );
      assertEqual(brushCache(other).brushSky.faces.length, 1);

      // a frame without the entity takes its sky out of the scene
      gl_rsurf.rDrawWorld();
      gl_rsurf.rCleanupSkyMeshes();
      assert(mesh.parent === null, "sky of an undrawn entity stayed");
    } finally {
      threeTables.view.origin.set(oldVieworg);
      for (let i = 0; i < oldModels.length; i++) {
        cl.modelPrecache[i] = oldModels[i];
      }
    }
  });
});

// Quakespasm-Spiked gl_sky.c Sky_SkyRoomCommand_f and gl_rmain.c's camera
Deno.test("skyroom: the worldspawn key, the command and the camera", () => {
  const printed = [];
  conSetPrintFunctions((s) => printed.push(s), () => {});
  const command = (line) => {
    printed.length = 0;
    cmdTokenizeString(line);
    skySkyRoomCommandF();
    return printed.join("");
  };
  try {
    skyNewMap('{\n"_skyroom" "100 200 300 0.5 90 0 0 1"\n}');
    assertEqual(
      command("skyroom"),
      '"skyroom" is "100.000000 200.000000 300.000000 0.500000 90.000000 ' +
        '0.000000 0.000000 1.000000"\n',
    );

    // origin + paralax * view, turned 90 degrees a second about z
    const org = new Float32Array([10, 20, 30]);
    const angles = new Float32Array([20, 30, 40]);
    skySkyRoomView(org, angles, 1);
    assertEqual([...org].join(), "105,210,315");
    assertEqual([...angles].map(Math.round).join(), "20,120,40");

    // speed 0 leaves the angles; missing axis values are 0
    command("skyroom 1 2 3");
    angles.set([20, 30, 40]);
    org.set([10, 20, 30]);
    skySkyRoomView(org, angles, 1);
    assertEqual([...org].join(), "1,2,3");
    assertEqual([...angles].join(), "20,30,40");

    assert(command("skyroom 1 2").startsWith("usage: skyroom"), "usage");
    command("skyroom off");
    assertEqual(skyroom.enabled, false);
    assertEqual(command("skyroom"), '"skyroom" is ""\n');

    command("skyroom 1 2 3");
    skyNewMap('{\n"classname" "worldspawn"\n}');
    assertEqual(skyroom.enabled, false, "a new map has none");
  } finally {
    conSetPrintFunctions(() => {}, () => {});
  }
});

Deno.test("skyTurnView turns a view about an axis, a zero axis being up, and leaves it at 0 degrees", () => {
  const angles = new Float32Array([20, 30, 40]);
  skyTurnView(angles, 0, 0, 0, 0);
  assertEqual([...angles].join(), "20,30,40", "0 degrees");
  skyTurnView(angles, 0, 0, 0, 90);
  assertEqual([...angles].map(Math.round).join(), "20,120,40", "about z");
  skyTurnView(angles, 0, 0, 5, -90);
  assertEqual([...angles].map(Math.round).join(), "20,30,40", "any length");
});
