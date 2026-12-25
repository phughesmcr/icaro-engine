// sky.ts: sky textures, skyboxes and drawing the sky.

import * as THREE from "three";
import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertJson,
} from "../../support/assert.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
import { texelsOf } from "../../support/model_parts.ts";
import { makeEntity } from "../../support/render_fakes.ts";
import {
  type DecodedImage,
  imageLoadExternal,
  imageLoadTGA,
} from "../../../src/fs/image.ts";
import type {
  SceneResources,
  WorldDesc,
} from "../../../src/platform/ports/scene_port.ts";
import type { Entity } from "../../../src/sim/entity_types.ts";
import type { Texture } from "../../../src/sim/model/types_brush.ts";
import {
  skyBind,
  skyClearAll,
  skyInit,
  skyLoadSkyBox,
  skyLoadSkyBoxFaces,
  skyNewMap,
  skySetupFrame,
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
import { cmdExecuteString } from "../../../src/console/cmd_system.ts";
import { frontState } from "../../../src/render/frontend/state.ts";
import { gl_max_size } from "../../../src/render/shared/cvars.ts";
import { handPack, type HandPackEntry } from "../../support/hand_pack.ts";

const gl_rsurf = await import("../../../src/render/world_surfaces.ts");
// a namespace: rBuildWorldSky replaces worldSkySlot and worldSkyFirst
const skyChain = await import("../../../src/render/sky_chain.ts");
const { rBuildWorldSky, rSkyBox, rWorldSkyGeometry } = skyChain;
// a namespace: clearWorld replaces _skyMeshesInScene
const surfaceState = await import("../../../src/render/surface_state.ts");
await import("../../../src/render/brush_draw.ts");
const { drawCache } = await import("../../../src/render/draw_cache.ts");
const { drawBrush, loadBrushModels } = await import(
  "../../support/brush_draw.ts"
);
const { instanceKey } = await import(
  "../../../src/render/frontend/instances.ts"
);
/** The render key record scene_passes.ts draws a brush entity with. */
const brushCache = (e: Entity) => drawCache(instanceKey(e));
await import("../../../src/render/scene_passes.ts");
const { r_skywind, rRefdef } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { gl_texsort } = await import("../../../src/render/frontend/refdef.ts");
const { cl } = await import("../../../src/client/session.ts");
const { SURF_DRAWSKY, SURF_DRAWTILED, SURF_PLANEBACK } = await import(
  "../../../src/sim/model/types_brush.ts"
);
const { entScaleEncode } = await import("../../../src/sim/limits.ts");
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const { threeResources } = await import(
  "../../../src/render/model_upload.ts"
);
TR_BindClient();

// Tests for src/fs/image.ts (QuakeSpasm Image_LoadTGA) and
// src/render/frontend/sky.ts
// (Ironwail skyboxes): targa decoding, the worldspawn "sky" key and loading
// the six faces. Every image here is synthetic: commercial data must never be
// committed.
function assertPixels(
  image: DecodedImage | null,
  expected: number[],
  message: string,
): void {
  assertExists(image, message);
  assertEqual(image.data.length, expected.length, message + " length");
  for (let i = 0; i < expected.length; i++) {
    assertEqual(image.data[i], expected[i], message + " byte " + i);
  }
}

interface TgaFields {
  type: number;
  width: number;
  height: number;
  bpp: number;
  attributes?: number;
  id?: number[];
  colormap?: { entries: number; size: number } | null;
  body: number[];
}

// An 18-byte targa header followed by an optional image ID and the data
function tga(
  { type, width, height, bpp, attributes = 0, id = [], colormap = null, body }:
    TgaFields,
): Uint8Array {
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
  assertEqual(runs?.data.length, 16 * 8 * 4, "128 pixels in one packet load");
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
function addSkyBox(
  name: string,
  size: number,
  { skip = [], sizes = {} }: {
    skip?: string[];
    /** Widths other than `size`, by suffix */
    sizes?: Record<string, number>;
  } = {},
): void {
  const files: HandPackEntry[] = [];
  const blobs: Uint8Array[] = [];
  let pos = 0;
  for (let i = 0; i < 6; i++) {
    if (skip.includes(SUF[i])) continue;
    const w = sizes[SUF[i]] !== undefined ? sizes[SUF[i]] : size;
    const body: number[] = [];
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

  comAddPack(handPack({ files, data: data.buffer }));
}

function worldspawn(keys: string): string {
  return '{\n"classname" "worldspawn"\n' + keys +
    '\n}\n{\n"classname" "info_null"\n"sky" "__test_other_"\n}\n';
}

addSkyBox("__test_a/a_", 2);

addSkyBox("__test_b/b_", 2, { skip: ["up"] });

addSkyBox("__test_c/c_", 2, { sizes: { lf: 1 } });

/** The six faces of a box as skyLoadSkyBox reads them */
function boxFaces(name: string) {
  return Promise.all(
    SUF.map((suf) => imageLoadExternal("gfx/env/" + name + suf + ".tga")),
  ).then((images) => skyLoadSkyBoxFaces(name, images));
}

Deno.test("Sky_LoadSkyBoxFaces orders the faces ft bk up dn rt lf", async () => {
  const loaded = await boxFaces("__test_a/a_");
  assertExists(loaded);
  assertEqual(loaded.size, 2, "size");
  const names = ["ft", "bk", "up", "dn", "rt", "lf"];
  for (let i = 0; i < 6; i++) {
    assertEqual(
      loaded.faces[i]?.[0],
      SUF.indexOf(names[i]) + 1,
      "face " + names[i],
    );
  }

  // a missing face is null (drawn black); none at all, or mixed sizes, give
  // the scrolling sky
  const partial = await boxFaces("__test_b/b_");
  assertExists(partial);
  assertEqual(partial.faces[2], null, "missing up face");
  assertEqual(partial.faces[0]?.[0], 4, "ft still loaded");
  assertEqual(await boxFaces("__test_none/n_"), null, "no faces");

  // faces that aren't all square and the same size are stretched to one
  // square, the largest side: the lf face is 1 x 2
  const mixed = await boxFaces("__test_c/c_");
  assertExists(mixed);
  assertEqual(mixed.size, 2, "mixed size");
  assertEqual(mixed.faces[5]?.length, 2 * 2 * 4, "lf stretched");
  assertEqual(mixed.faces[5]?.[0], SUF.indexOf("lf") + 1, "lf colour kept");
  assertEqual(mixed.faces[5]?.[4], SUF.indexOf("lf") + 1, "lf second column");
  assertEqual(mixed.faces[0]?.[0], SUF.indexOf("ft") + 1, "ft as it was");
});

Deno.test("Sky_LoadSkyBoxFaces keeps the faces within gl_max_size", async () => {
  const old = gl_max_size.value;
  try {
    gl_max_size.value = 1;
    const loaded = await boxFaces("__test_a/a_");
    assertExists(loaded);
    assertEqual(loaded.size, 1, "size");
    for (let i = 0; i < 6; i++) {
      assertEqual(loaded.faces[i]?.length, 4, "face " + i);
    }
    assertEqual(loaded.faces[0]?.[0], SUF.indexOf("ft") + 1, "colour kept");

    gl_max_size.value = 0; // no cap
    assertEqual((await boxFaces("__test_a/a_"))?.size, 2, "uncapped");
  } finally {
    gl_max_size.value = old;
  }
});

Deno.test("Sky_LoadSkyBoxFaces caps a stretched box whatever gl_max_size is", () => {
  const old = gl_max_size.value;
  try {
    gl_max_size.value = 0; // no cap
    // 16384x1 faces would else become 16384x16384
    const thin = { width: 16384, height: 1, data: new Uint8Array(16384 * 4) };
    const loaded = skyLoadSkyBoxFaces("x", [
      thin,
      null,
      null,
      null,
      null,
      null,
    ]);
    assertExists(loaded);
    assertEqual(loaded.size, 2048, "capped");
    const face = loaded.faces.find((f) => f !== null);
    assertEqual(face?.length, 2048 * 2048 * 4, "one face");
  } finally {
    gl_max_size.value = old;
  }
});

/** The texels of face `i` of a box, which three types as unknown */
function faceTexels(box: THREE.CubeTexture, i: number) {
  const face: unknown = box.image[i];
  assertInstanceOf(face, THREE.Texture);
  return texelsOf(face);
}

Deno.test("Sky_NewMap loads the worldspawn _sky box and resets without one", async () => {
  try {
    await skyNewMap(worldspawn('"_sky" "__test_a/a_"'));
    const sky = rSkyBox();
    if (sky === null) throw new Error("_sky: expected a skybox");
    assertEqual(sky.image.length, 6, "cubemap faces");
    assertEqual(faceTexels(sky, 0)[0], 4, "+X is ft");
    assertEqual(faceTexels(sky, 4)[0], 1, "+Z is rt");

    // the same box on the next map is reused
    await skyNewMap(worldspawn('"sky " "__test_a/a_"'));
    assertEqual(
      rSkyBox(),
      sky,
      'reused for "sky " with a trailing space',
    );

    // no key: the scrolling sky. The info_null's "sky" is not worldspawn's.
    await skyNewMap(worldspawn('"wad" "gfx.wad"'));
    assertEqual(rSkyBox(), null, "no sky key");

    await skyNewMap(worldspawn('"skyname" "__test_a/a_"'));
    assertEqual(rSkyBox() !== null, true, "skyname");
    await skyNewMap(worldspawn('"qlsky" "__test_none/n_"'));
    assertEqual(rSkyBox(), null, "qlsky with no faces");
    await skyNewMap(null);
    assertEqual(rSkyBox(), null, "no entities");
  } finally {
    skyClearAll();
  }
});

Deno.test("Sky_NewMap drops a box whose faces arrive after the next map loaded", async () => {
  try {
    const pending = skyNewMap(worldspawn('"sky" "__test_b/b_"'));
    await skyNewMap(worldspawn(""));
    await pending;
    assertEqual(rSkyBox(), null, "stale box installed");

    // the sky command, and "" turning the box off
    await skyLoadSkyBox("__test_b/b_");
    assertEqual(rSkyBox() !== null, true, "loaded");
    await skyLoadSkyBox("");
    assertEqual(rSkyBox(), null, "off");
  } finally {
    skyClearAll();
  }
});

/** Runs fn with the sky bound to resources that record the calls it gets. */
async function withRecorder(
  fn: (take: () => string) => Promise<void>,
): Promise<void> {
  const calls: string[] = [];
  let next = 50;
  skyBind({
    createCubeTexture: (size, faces) => {
      calls.push("create " + size + " " + faces.length + " " + next);
      return next++;
    },
    setSkyBox: (cube) => calls.push("show " + cube),
    disposeTexture: (handle) => calls.push("free " + handle),
  } as Partial<SceneResources> as SceneResources);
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
    await skyLoadSkyBox("__test_none/n_");
    assertEqual(take(), "show -1, show -1", "no faces");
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

// The sky command doesn't return its fetch: with the faces in the pak and no
// loose paths to read from disk, it settles within one macrotask
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

Deno.test("The sky command reports, loads, and retries a box that failed", async () => {
  const printed: string[] = [];
  conSetPrintFunctions((fmt) => printed.push(fmt), () => {});
  const loosePaths = comGetLooseFileBasePaths();
  comSetLooseFileBasePaths([]); // the missing faces fail without a disk read
  try {
    cmdTokenizeString("sky __test_none/n_");
    skySkyCommandF();
    await settle(); // the command's fetch
    assertEqual(rSkyBox(), null, "no faces");

    // a failed load clears the name, so the query shows "" and asking again retries
    printed.length = 0;
    cmdTokenizeString("sky");
    skySkyCommandF();
    assertEqual(printed.join(""), '"sky" is ""\n', "query after failure");

    cmdTokenizeString("sky __test_a/a_");
    skySkyCommandF();
    await settle();
    assertEqual(rSkyBox() !== null, true, "loaded by the command");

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
  const read: (string | URL)[] = [];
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
      assertEqual(rSkyBox(), null, name);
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
/** A model of a sky face on the plane z = `dist` and, `both`, one facing down. */
function makeSkyModel(dist = 0, both = true) {
  const face = {
    flags: SURF_DRAWSKY | SURF_DRAWTILED,
    texinfo: { texture: { name: "sky4", animTotal: 0 } },
    plane: { type: 2, normal: [0, 0, 1], dist },
    styles: [255, 255, 255, 255],
    verts: [[0, 0, 0], [0, 64, 0], [64, 0, 0]],
  };
  const back = { ...face, flags: face.flags | SURF_PLANEBACK };
  return makeBrushModel({
    mins: new Float32Array([0, 0, -1]),
    maxs: new Float32Array([64, 64, 1]),
    radius: 96,
    surfaces: both ? [face, back] : [face],
  });
}

/**
 * Builds the world's sky batch of `n` surfaces, of which those in `sky` are
 * sky, a triangle each (rBuildWorldSky).
 */
function makeWorldSky(n: number, sky: number[]): void {
  const desc = {
    numSurfaces: n,
    flags: new Uint8Array(n),
    order: new Float64Array(n),
    vertexCount: new Int32Array(n),
    firstVertex: new Int32Array(n),
    position: new Float32Array(n * 9),
  } as Partial<WorldDesc> as WorldDesc;
  for (const k of sky) {
    desc.flags[k] = 1; // WORLD_SURF_SKY
    desc.vertexCount[k] = 3;
    desc.firstVertex[k] = k * 3;
    desc.position.set([0, 0, 0, 64, 0, 0, 0, 64, 0], k * 9);
  }
  rBuildWorldSky(desc);
}

/** Runs fn with a world of nothing but the given textures. */
function withWorld(textures: (Texture | null)[], fn: () => void): void {
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = frontState.rWorldEntity;
  const oldSkyTextureNum = frontState.skytexturenum;
  const oldTexsort = gl_texsort.value;

  try {
    gl_texsort.value = 1;
    frontState.rWorldEntity = makeEntity();
    cl.worldmodel = makeBrushModel({
      root: { contents: -2 }, // CONTENTS_SOLID: nothing to recurse into
      surfaces: [],
      numtextures: textures.length,
      textures,
    });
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
    try {
      makeWorldSky(6, [1, 4, 5]);
      threeTables.world = {
        ...threeTables.world,
        sky: { index: Int32Array.of(4, 2, 1, 5), count: 3 },
      };

      gl_rsurf.rDrawWorld();

      const geometry = rWorldSkyGeometry();
      assertExists(geometry?.index);
      const slot = (k: number) =>
        skyChain.worldSkyFirst[skyChain.worldSkySlot[k]];
      const listed = (k: number) => [slot(k), slot(k) + 1, slot(k) + 2];
      // 2 is no sky, and 5 is past the list's count
      assertJson(
        Array.from(geometry.index.array.slice(0, geometry.drawRange.count)),
        [...listed(4), ...listed(1)],
        "the batch holds the listed sky surfaces, and only them",
      );
      const meshes = [...surfaceState._skyMeshesInScene].filter((m) =>
        m.geometry === geometry
      );
      assert(
        meshes.length > 0 && meshes.every((m) => m.parent !== null),
        "the batch is not drawn",
      );

      // a view that reaches no sky takes it out of the scene
      threeTables.world.sky.count = 0;
      gl_rsurf.rDrawWorld();
      gl_rsurf.rCleanupSkyMeshes();
      assert(meshes.every((m) => m.parent === null), "unlisted sky stayed");
    } finally {
      makeWorldSky(0, []); // frees the batch
      threeTables.world = { ...threeTables.world, sky };
      sky.count = oldSky;
    }
  });
});

// QuakeSpasm Sky_ProcessEntities: a brush entity's front-facing sky faces,
// moved into world space.
Deno.test("a brush entity's sky faces are drawn in world space", () => {
  const model = makeSkyModel();
  const entityAt = (x: number) =>
    makeEntity({ origin: new Float32Array([x, 0, 0]), model });
  const skyOf = (entity: Entity) => {
    const { brushSky } = brushCache(entity);
    assertExists(brushSky, "no sky faces");
    return brushSky;
  };
  const meshOf = (entity: Entity, i: number) => skyOf(entity).faces[i]._skyMesh;
  const vertex = (
    mesh: { geometry: THREE.BufferGeometry } | null | undefined,
    i: number,
  ) => {
    assertExists(mesh);
    const { array } = mesh.geometry.attributes.position;
    return [0, 1, 2].map((k) => Math.round(array[i * 3 + k])).join(" ");
  };
  const oldVieworg = Array.from(threeTables.view.origin);
  const oldModels = cl.modelPrecache.slice();

  withWorld([], () => {
    try {
      cl.modelPrecache.fill(null);
      threeTables.view.origin.set([100, 10, 10]);
      gl_rsurf.rDrawWorld(); // creates the world group
      loadBrushModels();

      const entity = entityAt(100);
      drawBrush(entity, brushCache(entity));
      const mesh = meshOf(entity, 0);
      assertExists(mesh, "sky face is not drawn");
      assert(mesh.parent !== null, "sky face is not drawn");
      assert(meshOf(entity, 1) == null, "back-facing sky face was drawn");
      assert(vertex(mesh, 2) === "164 0 0", `at origin: ${vertex(mesh, 2)}`);

      // a second entity of the same model has geometry of its own
      const other = entityAt(300);
      threeTables.view.origin.set([300, 10, 10]);
      drawBrush(other, brushCache(other));
      assert(meshOf(other, 0) !== mesh, "entities share a sky mesh");
      assert(vertex(meshOf(other, 0), 2) === "364 0 0", "the model was moved");
      assert(vertex(mesh, 2) === "164 0 0", "first entity's sky moved");

      const geometry = mesh.geometry;
      entity.origin[0] = 200;
      entity.angles[1] = 90; // yaw
      threeTables.view.origin.set([200, 10, 10]);
      drawBrush(entity, brushCache(entity));
      assert(mesh.geometry === geometry, "moving rebuilt the geometry");
      assert(vertex(mesh, 2) === "200 64 0", `moved: ${vertex(mesh, 2)}`);
      const second = skyOf(entity).faces[0]._skyGeoCache2;
      assert(vertex(second, 2) === "200 64 0", "the cloud layer's own moved");
      assertExists(geometry.boundingSphere);
      const center = geometry.boundingSphere.center;
      assert(center.x > 150, "bounding sphere was not updated");

      // the entity's scale, as on its other faces (Ironwail
      // R_InitBModelInstance); a change of scale alone moves them
      entity.scale = entScaleEncode(2);
      drawBrush(entity, brushCache(entity));
      assert(vertex(mesh, 2) === "200 128 0", `scaled: ${vertex(mesh, 2)}`);

      // seen from between the face's plane and the scaled face's: behind it
      const raised = entityAt(0);
      raised.model = makeSkyModel(8);
      raised.scale = entScaleEncode(2);
      threeTables.view.origin.set([0, 0, 12]);
      drawBrush(raised, brushCache(raised));
      assert(meshOf(raised, 0) == null, "face behind its scaled plane drawn");

      // the same entity with another model has that one's faces
      const before = brushCache(other).brushSky;
      other.model = makeSkyModel(0, false);
      threeTables.view.origin.set([300, 10, 10]);
      drawBrush(other, brushCache(other));
      assert(
        brushCache(other).brushSky !== before,
        "the old model's sky stayed",
      );
      assertEqual(skyOf(other).faces.length, 1);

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
  const printed: string[] = [];
  conSetPrintFunctions((s) => printed.push(s), () => {});
  const command = (line: string) => {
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

/** A pak of loose text files, by name */
function addTextFiles(texts: Record<string, string>): void {
  const encoder = new TextEncoder();
  const blobs = Object.values(texts).map((text) => encoder.encode(text));
  const files: HandPackEntry[] = [];
  let pos = 0;
  Object.keys(texts).forEach((name, i) => {
    files.push({ name, filepos: pos, filelen: blobs[i].length });
    pos += blobs[i].length;
  });
  const data = new Uint8Array(pos);
  blobs.forEach((b, i) => data.set(b, files[i].filepos));
  comAddPack(handPack({ files, data: data.buffer }));
}

for (const name of ["w", "n", "x", "p"]) addSkyBox("__wind_" + name + "/s_", 2);
addTextFiles({
  "gfx/env/__wind_w/s_wind.cfg":
    "// distance yaw period pitch\nskywind 3 450 10 100",
  "gfx/env/__wind_x/s_wind.cfg": "wind 1 2 3 4\n",
  "gfx/env/__wind_p/s_wind.cfg": "skywind 0.5\n",
});

skyInit();

/** Runs a console command; what it printed */
function command(line: string): string {
  const printed: string[] = [];
  conSetPrintFunctions(
    (fmt, ...args) =>
      printed.push(fmt.replace("%s", () => String(args.shift()))),
    () => {},
  );
  try {
    cmdExecuteString(line);
  } finally {
    conSetPrintFunctions(null, null);
  }
  return printed.join("");
}

/** skywind's "current values", as [distance, yaw, period, pitch] */
function windValues(): string {
  return [...command("skywind").matchAll(/is "([^"]*)"/g)].map((m) => m[1])
    .join(" ");
}

/** Runs `test` with a backend for boxes, and puts the wind back after */
async function withWind(test: () => Promise<void>): Promise<void> {
  const loosePaths = comGetLooseFileBasePaths();
  comSetLooseFileBasePaths([]); // a box without a wind file asks no disk
  skyBind(threeResources);
  try {
    await test();
  } finally {
    r_skywind.value = 1;
    skyClearAll();
    comSetLooseFileBasePaths(loosePaths);
  }
}

Deno.test("a box's wind file: values clamped and wrapped, defaults for what it leaves out", async () => {
  await withWind(async () => {
    await skyLoadSkyBox("__wind_w/s_");
    assertEqual(windValues(), "2 90 10 -80", "whole file");
    await skyLoadSkyBox("__wind_p/s_");
    assertEqual(windValues(), "0.5 45 30 0", "distance only");
    await skyLoadSkyBox("__wind_n/s_");
    assertEqual(windValues(), "0 0 0 0", "no file");
    await skyLoadSkyBox("__wind_x/s_");
    assertEqual(windValues(), "0 0 0 0", "not a skywind file");
  });
});

Deno.test("the skywind commands change the shown box's wind", async () => {
  await withWind(async () => {
    skyClearAll();
    assertEqual(command("skywind 1"), "No skybox loaded\n", "no box");

    await skyLoadSkyBox("__wind_n/s_");
    rRefdef.viewangles[0] = 20;
    rRefdef.viewangles[1] = 270;
    command("skywind_lookdir");
    assertEqual(windValues(), "1 90 30 -20", "against the view");
    command("skywind_lookdir 12 -5");
    assertEqual(windValues(), "-2 90 12 -20", "period and distance");
    command("skywind_rotate 300 -80");
    assertEqual(windValues(), "-2 30 12 -100", "rotated");
    command("skywind 1.5 -400");
    assertEqual(windValues(), "1.5 -40 12 -100", "set in part");
    rRefdef.viewangles[0] = 0;
    rRefdef.viewangles[1] = 0;
  });
});

Deno.test("a pak's box asks no disk for a wind file it lacks", async () => {
  await withWind(async () => {
    const read: (string | URL)[] = [];
    const readFile = Deno.readFile;
    comSetLooseFileBasePaths(["static/__sky/"]);
    Deno.readFile = (url) => {
      read.push(url);
      return Promise.reject(new Deno.errors.NotFound());
    };
    try {
      await skyLoadSkyBox("__wind_n/s_");
    } finally {
      Deno.readFile = readFile;
    }
    assertEqual(read.join(), "", "nothing read");
  });
});

Deno.test("a map change and skywind_load read the wind file again", async () => {
  await withWind(async () => {
    await skyNewMap(worldspawn('"sky" "__wind_w/s_"'));
    command("skywind 1 30 20 5");
    await skyNewMap(worldspawn('"sky" "__wind_w/s_"'));
    assertEqual(windValues(), "2 90 10 -80", "a new map reads the file");

    command("skywind 1 30 20 0.000001");
    assertEqual(windValues(), "1 30 20 1e-06", "printed as %g");
    command("skywind_load");
    await settle();
    assertEqual(windValues(), "2 90 10 -80", "read back");
  });
});

Deno.test("skywind reads a number that isn't finite as 0", async () => {
  await withWind(async () => {
    await skyLoadSkyBox("__wind_n/s_");
    command("skywind Infinity -Infinity 1e999 nan");
    assertEqual(windValues(), "0 0 0 0", "set");
    command("skywind 1 90 10 0");
    command("skywind_rotate Infinity 1e999");
    command("skywind_lookdir Infinity Infinity");
    assertEqual(windValues(), "0 180 0 -0", "rotated and turned");
  });
});

Deno.test("skySetupFrame: the direction and a phase over half a period, still with no wind", async () => {
  await withWind(async () => {
    const out = new Float32Array(4).fill(9);
    await skyLoadSkyBox("__wind_n/s_");
    skySetupFrame(5, out);
    assertEqual(out.join(), "0,0,0,0", "no wind");

    // yaw 90: along the cube's x; one cycle every 2 * 10 seconds
    command("skywind 1 90 10 0");
    skySetupFrame(5, out);
    assertEqual(out[0], 1, "x");
    assert(Math.abs(out[2]) < 1e-6, "z");
    assertEqual(out[3], -0.25, "phase");
    r_skywind.value = 2;
    skySetupFrame(5, out);
    assertEqual(out[3], 0, "twice as fast");
    command("skywind 1 90 1e-320");
    skySetupFrame(5, out);
    assertEqual(out[3], 0, "a period that overflows");
    r_skywind.value = 0;
    skySetupFrame(5, out);
    assertEqual(out.join(), "0,0,0,0", "r_skywind 0");
  });
});
