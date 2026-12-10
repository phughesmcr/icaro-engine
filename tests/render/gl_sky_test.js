// gl_sky.ts: sky textures, skyboxes and drawing the sky.
import { assert, assertEqual } from "../support/assert.js";
import { Image_LoadImage, Image_LoadTGA } from "../../src/core/draw/image.ts";
import {
  cubemap_order,
  Sky_ClearAll,
  Sky_GetSkyBox,
  Sky_LoadSkyBox,
  Sky_LoadSkyBoxFaces,
  Sky_NewMap,
  Sky_SkyCommand_f,
  Sky_SkyRoomCommand_f,
  Sky_SkyRoomView,
  skyroom,
} from "../../src/render/gl_sky.ts";
import {
  COM_AddPack,
  COM_GetLooseFileBasePaths,
  COM_SetLooseFileBasePaths,
} from "../../src/core/pak/pak.ts";
import { Con_SetPrintFunctions } from "../../src/core/common/common.ts";
import { Cmd_TokenizeString } from "../../src/core/console/cmd.ts";
import { r_state } from "../../src/render/r_state.ts";

const gl_rsurf = await import("../../src/render/gl_rsurf.ts");
const gl_brush = await import("../../src/render/gl_brush.ts");
await import("../../src/render/gl_rmain.ts");
const { gl_texsort } = await import("../../src/render/glquake.ts");
const { cl } = await import("../../src/core/client/client.ts");
const { SURF_DRAWSKY, SURF_DRAWTILED, SURF_PLANEBACK } = await import(
  "../../src/core/model/mod_types.ts"
);
const { r_refdef } = await import("../../src/core/draw/render.ts");
const { ENTSCALE_DEFAULT, ENTSCALE_ENCODE } = await import(
  "../../src/core/common/engine_defs.ts"
);
const { TR_BindClient } = await import("../support/render_bind.js");
TR_BindClient();

// Tests for src/core/draw/image.ts (QuakeSpasm Image_LoadTGA) and
// src/render/gl_sky.ts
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

// Image_LoadTGA

Deno.test("Image_LoadTGA flips a bottom-up 24-bit targa and swaps BGR", () => {
  // 2x2, bottom row first: bottom = red, green; top = blue, white
  const image = Image_LoadTGA(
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
  const image = Image_LoadTGA(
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
      Image_LoadTGA(tga({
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
  const runs = Image_LoadTGA(tga({
    type: 10,
    width: 16,
    height: 8,
    bpp: 24,
    body: [0xff, 1, 2, 3],
  }));
  assertEqual(runs.data.length, 16 * 8 * 4, "128 pixels in one packet load");
  assertEqual(
    Image_LoadTGA(tga({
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
  const cut = Image_LoadTGA(tga({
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
  const image = Image_LoadTGA(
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
  const up = Image_LoadTGA(tga({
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
  const gray = Image_LoadTGA(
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

  const paletted = Image_LoadTGA(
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
    Image_LoadTGA(tga({ type: 9, width: 1, height: 1, bpp: 8, body: [0] })),
    null,
    "RLE paletted",
  );
  assertEqual(
    Image_LoadTGA(tga({ type: 2, width: 1, height: 1, bpp: 16, body: [0, 0] })),
    null,
    "16-bit",
  );
  assertEqual(Image_LoadTGA(new Uint8Array(4)), null, "truncated header");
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

  COM_AddPack({ files, data: data.buffer });
}

function worldspawn(keys) {
  return '{\n"classname" "worldspawn"\n' + keys +
    '\n}\n{\n"classname" "info_null"\n"sky" "__test_other_"\n}\n';
}

addSkyBox("__test_a/a_", 2);

addSkyBox("__test_b/b_", 2, { skip: ["up"] });

addSkyBox("__test_c/c_", 2, { sizes: { lf: 1 } });

Deno.test("Image_LoadImage loads name.tga from the search path", () => {
  const image = Image_LoadImage("gfx/env/__test_a/a_ft");
  assertEqual(image.width, 2, "width");
  assertEqual(image.data[0], 4, "ft red");
  assertEqual(Image_LoadImage("gfx/env/__test_a/a_none"), null, "missing");
});

Deno.test("Sky_LoadSkyBoxFaces orders the faces ft bk up dn rt lf", () => {
  const loaded = Sky_LoadSkyBoxFaces("__test_a/a_");
  assertEqual(loaded.size, 2, "size");
  const names = ["ft", "bk", "up", "dn", "rt", "lf"];
  for (let i = 0; i < 6; i++) {
    assertEqual(cubemap_order[i], SUF.indexOf(names[i]), "cubemap_order " + i);
    assertEqual(
      loaded.faces[i][0],
      SUF.indexOf(names[i]) + 1,
      "face " + names[i],
    );
  }

  // a missing face is null (drawn black); none at all, or mixed sizes, give
  // the scrolling sky
  const partial = Sky_LoadSkyBoxFaces("__test_b/b_");
  assertEqual(partial.faces[2], null, "missing up face");
  assertEqual(partial.faces[0][0], 4, "ft still loaded");
  assertEqual(Sky_LoadSkyBoxFaces("__test_none/n_"), null, "no faces");
  assertEqual(Sky_LoadSkyBoxFaces("__test_c/c_"), null, "mixed sizes");
});

Deno.test("Sky_NewMap loads the worldspawn _sky box and resets without one", async () => {
  try {
    await Sky_NewMap(worldspawn('"_sky" "__test_a/a_"'));
    const sky = Sky_GetSkyBox();
    if (sky === null) throw new Error("_sky: expected a skybox");
    assertEqual(sky.name, "__test_a/a_", "name");
    const images = sky.cubemap.image;
    assertEqual(images.length, 6, "cubemap faces");
    assertEqual(images[0].image.data[0], 4, "+X is ft");
    assertEqual(images[4].image.data[0], 1, "+Z is rt");

    // the same box on the next map is reused
    await Sky_NewMap(worldspawn('"sky " "__test_a/a_"'));
    assertEqual(
      Sky_GetSkyBox(),
      sky,
      'reused for "sky " with a trailing space',
    );

    // no key: the scrolling sky. The info_null's "sky" is not worldspawn's.
    await Sky_NewMap(worldspawn('"wad" "gfx.wad"'));
    assertEqual(Sky_GetSkyBox(), null, "no sky key");

    await Sky_NewMap(worldspawn('"skyname" "__test_a/a_"'));
    assertEqual(Sky_GetSkyBox() !== null, true, "skyname");
    await Sky_NewMap(worldspawn('"qlsky" "__test_none/n_"'));
    assertEqual(Sky_GetSkyBox(), null, "qlsky with no faces");
    await Sky_NewMap(null);
    assertEqual(Sky_GetSkyBox(), null, "no entities");
  } finally {
    Sky_ClearAll();
  }
});

Deno.test("Sky_NewMap drops a box whose faces arrive after the next map loaded", async () => {
  try {
    const pending = Sky_NewMap(worldspawn('"sky" "__test_b/b_"'));
    await Sky_NewMap(worldspawn(""));
    await pending;
    assertEqual(Sky_GetSkyBox(), null, "stale box installed");

    // the sky command, and "" turning the box off
    await Sky_LoadSkyBox("__test_b/b_");
    assertEqual(Sky_GetSkyBox().name, "__test_b/b_", "loaded");
    await Sky_LoadSkyBox("");
    assertEqual(Sky_GetSkyBox(), null, "off");
  } finally {
    Sky_ClearAll();
  }
});

Deno.test("Sky_NewMap frees the cached box when the next map uses another one", async () => {
  try {
    await Sky_NewMap(worldspawn('"sky" "__test_a/a_"'));
    const first = Sky_GetSkyBox();
    let disposed = 0;
    first.cubemap.dispose = () => disposed++;

    // turning the box off keeps it cached, and asking again reuses it
    await Sky_LoadSkyBox("");
    await Sky_LoadSkyBox("__test_a/a_");
    assertEqual(Sky_GetSkyBox(), first, 'reused after sky ""');
    assertEqual(disposed, 0, "disposed while cached");

    await Sky_NewMap(worldspawn('"sky" "__test_b/b_"'));
    assertEqual(disposed, 1, "old box disposed for another box");
    const second = Sky_GetSkyBox();
    second.cubemap.dispose = () => disposed++;
    await Sky_NewMap(worldspawn(""));
    assertEqual(disposed, 2, "old box disposed for no box");
  } finally {
    Sky_ClearAll();
  }
});

// The sky command doesn't return its fetch: with the faces in the pak and no
// loose paths to read from disk, it settles within one macrotask
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

Deno.test("The sky command reports, loads, and retries a box that failed", async () => {
  const printed = [];
  Con_SetPrintFunctions((fmt) => printed.push(fmt), () => {});
  const loosePaths = COM_GetLooseFileBasePaths();
  COM_SetLooseFileBasePaths([]); // the missing faces fail without a disk read
  try {
    Cmd_TokenizeString("sky __test_none/n_");
    Sky_SkyCommand_f();
    await settle(); // the command's fetch
    assertEqual(Sky_GetSkyBox(), null, "no faces");

    // a failed load clears the name, so the query shows "" and asking again retries
    printed.length = 0;
    Cmd_TokenizeString("sky");
    Sky_SkyCommand_f();
    assertEqual(printed.join(""), '"sky" is ""\n', "query after failure");

    Cmd_TokenizeString("sky __test_a/a_");
    Sky_SkyCommand_f();
    await settle();
    assertEqual(Sky_GetSkyBox().name, "__test_a/a_", "loaded by the command");

    printed.length = 0;
    Cmd_TokenizeString("sky");
    Sky_SkyCommand_f();
    assertEqual(printed.join(""), '"sky" is "__test_a/a_"\n', "query");

    printed.length = 0;
    Cmd_TokenizeString("sky a b");
    Sky_SkyCommand_f();
    assertEqual(printed.join(""), "usage: sky <skyname>\n", "usage");
  } finally {
    Con_SetPrintFunctions(null, null);
    COM_SetLooseFileBasePaths(loosePaths);
    Sky_ClearAll();
  }
});

Deno.test("a skybox name that could leave gfx/env/ is never fetched", async () => {
  const read = [];
  const readFile = Deno.readFile;
  const loosePaths = COM_GetLooseFileBasePaths();
  COM_SetLooseFileBasePaths(["static/__sky/"]);
  Deno.readFile = (url) => {
    read.push(url);
    return Promise.reject(new Deno.errors.NotFound());
  };
  Con_SetPrintFunctions(() => {}, () => {});
  try {
    await Sky_LoadSkyBox("__test_a/a_");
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
      await Sky_LoadSkyBox(name); // the sky command and a server's stuffcmd
      await Sky_NewMap(worldspawn('"sky" "' + name + '"')); // a map's key
      assertEqual(Sky_GetSkyBox(), null, name);
    }
    assertEqual(read.join(), "", "nothing read");

    await Sky_LoadSkyBox("night");
    assertEqual(
      read.includes("static/__sky/gfx/env/nightrt.tga"),
      true,
      "a plain name still is",
    );
    await Sky_LoadSkyBox("folder/");
    assertEqual(
      read.includes("static/__sky/gfx/env/folder/rt.tga"),
      true,
      "so is a folder of faces",
    );
  } finally {
    Deno.readFile = readFile;
    Con_SetPrintFunctions(null, null);
    COM_SetLooseFileBasePaths(loosePaths);
    Sky_ClearAll();
  }
});

// Which SURF_DRAWSKY surfaces gl_rsurf.ts draws.
/** A sky face on the plane z = 0, as Mod_SubdivideSurface leaves it. */
function makeSkySurface(texture) {
  return {
    flags: SURF_DRAWSKY | SURF_DRAWTILED,
    texinfo: { texture },
    texturechain: null,
    plane: { type: 2, normal: new Float32Array([0, 0, 1]), dist: 0 },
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

/** Runs fn with a world of nothing but the given textures. */
function withWorld(textures, fn) {
  const oldWorldmodel = cl.worldmodel;
  const oldWorldentity = r_state.r_worldentity;
  const oldSkyTextureNum = r_state.skytexturenum;
  const oldTexsort = gl_texsort.value;

  try {
    gl_texsort.value = 1;
    r_state.r_worldentity = { model: null, frame: 0 };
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
    gl_rsurf.GL_BuildLightmaps(); // drops the sky meshes and their geometry
    gl_texsort.value = oldTexsort;
    r_state.skytexturenum = oldSkyTextureNum;
    r_state.r_worldentity = oldWorldentity;
    cl.worldmodel = oldWorldmodel;
  }
}

Deno.test("every sky texture's chain is drawn, not only the last one's", () => {
  const textures = ["sky1", "sky4"].map((name) => ({
    name,
    anim_total: 0,
    texturechain: null,
  }));

  withWorld(textures, () => {
    const surfaces = textures.map(makeSkySurface);
    textures.forEach((t, i) => t.texturechain = surfaces[i]);
    r_state.skytexturenum = 1; // R_NewMap keeps the last sky texture

    gl_rsurf.R_DrawWorld();

    surfaces.forEach((s, i) => {
      assert(
        s._skyMesh != null && s._skyMesh.parent !== null,
        `${textures[i].name} surface is not drawn`,
      );
      assert(textures[i].texturechain === null, "chain was not cleared");
    });
    // one cloud layer pair per map (QuakeSpasm Sky_LoadTexture)
    assert(
      surfaces[0]._skyMesh.material === surfaces[1]._skyMesh.material,
      "sky surfaces do not share the map's sky material",
    );
  });
});

// QuakeSpasm Sky_ProcessEntities: a brush entity's front-facing sky faces,
// moved into world space.
Deno.test("a brush entity's sky faces are drawn in world space", () => {
  const texture = { name: "sky4", anim_total: 0, texturechain: null };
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
  const meshOf = (entity, i) => entity._brushSky.faces[i].world._skyMesh;
  const vertex = (mesh, i) =>
    Array.from(mesh.geometry.attributes.position.array.slice(i * 3, i * 3 + 3))
      .map((v) => Math.round(v)).join(" ");
  const oldVieworg = Array.from(r_refdef.vieworg);
  const oldModels = cl.model_precache.slice();

  withWorld([], () => {
    try {
      cl.model_precache.fill(null);
      r_refdef.vieworg.set([100, 10, 10]);
      gl_rsurf.R_DrawWorld(); // creates the world group

      const entity = makeEntity(100);
      gl_brush.R_DrawBrushModel(entity);
      const mesh = meshOf(entity, 0);
      assert(mesh != null && mesh.parent !== null, "sky face is not drawn");
      assert(meshOf(entity, 1) == null, "back-facing sky face was drawn");
      assert(vertex(mesh, 2) === "164 0 0", `at origin: ${vertex(mesh, 2)}`);
      assert(front.polys.verts[2][0] === 64, "model polys were moved");

      // a second entity of the same model has geometry of its own
      const other = makeEntity(300);
      r_refdef.vieworg.set([300, 10, 10]);
      gl_brush.R_DrawBrushModel(other);
      assert(meshOf(other, 0) !== mesh, "entities share a sky mesh");
      assert(vertex(mesh, 2) === "164 0 0", "first entity's sky moved");

      const geometry = mesh.geometry;
      entity.origin[0] = 200;
      entity.angles[1] = 90; // yaw
      r_refdef.vieworg.set([200, 10, 10]);
      gl_brush.R_DrawBrushModel(entity);
      assert(mesh.geometry === geometry, "moving rebuilt the geometry");
      assert(vertex(mesh, 2) === "200 64 0", `moved: ${vertex(mesh, 2)}`);
      const center = geometry.boundingSphere.center;
      assert(center.x > 150, "bounding sphere was not updated");

      // the entity's scale, as on its other faces (Ironwail
      // R_InitBModelInstance); a change of scale alone moves them
      entity.scale = ENTSCALE_ENCODE(2);
      gl_brush.R_DrawBrushModel(entity);
      assert(vertex(mesh, 2) === "200 128 0", `scaled: ${vertex(mesh, 2)}`);

      // seen from between the face's plane and the scaled face's: behind it
      const raised = makeEntity(0);
      raised.scale = ENTSCALE_ENCODE(2);
      front.plane.dist = 8;
      r_refdef.vieworg.set([0, 0, 12]);
      gl_brush.R_DrawBrushModel(raised);
      assert(meshOf(raised, 0) == null, "face behind its scaled plane drawn");
      front.plane.dist = 0;

      // a frame without the entity takes its sky out of the scene
      gl_rsurf.R_DrawWorld();
      gl_rsurf.R_CleanupWaterMeshes();
      assert(mesh.parent === null, "sky of an undrawn entity stayed");
    } finally {
      r_refdef.vieworg.set(oldVieworg);
      for (let i = 0; i < oldModels.length; i++) {
        cl.model_precache[i] = oldModels[i];
      }
    }
  });
});

// Quakespasm-Spiked gl_sky.c Sky_SkyRoomCommand_f and gl_rmain.c's camera
Deno.test("skyroom: the worldspawn key, the command and the camera", () => {
  const printed = [];
  Con_SetPrintFunctions((s) => printed.push(s), () => {});
  const command = (line) => {
    printed.length = 0;
    Cmd_TokenizeString(line);
    Sky_SkyRoomCommand_f();
    return printed.join("");
  };
  try {
    Sky_NewMap('{\n"_skyroom" "100 200 300 0.5 90 0 0 1"\n}');
    assertEqual(
      command("skyroom"),
      '"skyroom" is "100.000000 200.000000 300.000000 0.500000 90.000000 ' +
        '0.000000 0.000000 1.000000"\n',
    );

    // origin + paralax * view, turned 90 degrees a second about z
    const org = new Float32Array([10, 20, 30]);
    const angles = new Float32Array([20, 30, 40]);
    Sky_SkyRoomView(org, angles, 1);
    assertEqual([...org].join(), "105,210,315");
    assertEqual([...angles].map(Math.round).join(), "20,120,40");

    // speed 0 leaves the angles; missing axis values are 0
    command("skyroom 1 2 3");
    angles.set([20, 30, 40]);
    org.set([10, 20, 30]);
    Sky_SkyRoomView(org, angles, 1);
    assertEqual([...org].join(), "1,2,3");
    assertEqual([...angles].join(), "20,30,40");

    assert(command("skyroom 1 2").startsWith("usage: skyroom"), "usage");
    command("skyroom off");
    assertEqual(skyroom.enabled, false);
    assertEqual(command("skyroom"), '"skyroom" is ""\n');

    command("skyroom 1 2 3");
    Sky_NewMap('{\n"classname" "worldspawn"\n}');
    assertEqual(skyroom.enabled, false, "a new map has none");
  } finally {
    Con_SetPrintFunctions(() => {}, () => {});
  }
});
