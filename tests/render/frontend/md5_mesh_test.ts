import * as THREE from "three";
import {
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertNear,
  assertThrows,
} from "../../support/assert.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { handPack, type HandPackEntry } from "../../support/hand_pack.ts";
import { aliasOf, pixelsOf, skelOf } from "../../support/model_parts.ts";
import { makeEntity } from "../../support/render_fakes.ts";
import type { AliasMeshData } from "../../../src/render/mesh_handles.ts";
import type { SkelTemplate } from "../../../src/render/skeleton_draw.ts";
import type { Entity } from "../../../src/sim/entity_types.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { AliasHdr } from "../../../src/sim/model/types_alias.ts";
// MD5 replacement models (Ironwail r_enhancedmodels): .md5mesh/.md5anim
// parsing, skinning, the Quake frame to MD5 pose mapping, .lmp skins, and
// when the .mdl is drawn instead. Every model here is synthetic: commercial
// data must never be committed.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const types_mod = {
  ...await import("../../../src/sim/model/types.ts"),
  ...await import("../../../src/sim/model/types_alias.ts"),
};

const model_mod = await import("../../../src/sim/model/load.ts");

const alias_mod = await import("../../../src/sim/model/alias.ts");
const gl_mesh = await import("../../../src/render/mesh.ts");
const { aliasTable, cacheOf, drawAlias, drawShadow, setupFrame } = await import(
  "../../support/alias_row.ts"
);
const { instanceKey, instancesWriteAlias, LerpData } = await import(
  "../../../src/render/frontend/instances.ts"
);
const { newInstanceTable } = await import(
  "../../../src/render/shared/tables.ts"
);
const gl_md5 = await import("../../../src/render/frontend/md5_mesh.ts");
const { md5NearestNormal, md5SkinPose } = await import(
  "../../../src/render/shared/skel_pose.ts"
);
const gl_skel = await import("../../../src/render/skeleton_draw.ts");
const { LERP_EXPLICIT } = await import("../../../src/sim/limits.ts");
const { cl, clEntities, Scoreboard } = await import(
  "../../../src/client/session.ts"
);
const { playerSkinHandle, playerSkinsBind, playerSkinsTranslate } =
  await import("../../../src/render/frontend/player_skin.ts");
const { rTexture } = await import("../../../src/render/texture_handles.ts");
const { rMesh } = await import("../../../src/render/mesh_handles.ts");
const { threeResources } = await import("../../../src/render/model_upload.ts");
playerSkinsBind(threeResources);

/** The texture of player `playernum`'s skin 0 of `hdr`, made or rebuilt now */
function skinOf(playernum: number, hdr: AliasHdr) {
  return rTexture(playerSkinHandle(playernum, hdr, 0));
}

/** The header `mod` is drawn with: its MD5's, or the .mdl's */
function drawnHeader(mod: Model): AliasHdr {
  const hdr = alias_mod.modEnhancedAliasHeader(mod);
  assertExists(hdr, "a header to draw");
  return hdr;
}

/** The 8-bit pixels of skin `skinnum` */
function skinTexels(hdr: AliasHdr, skinnum: number): Uint8Array {
  const texels = hdr.texels[skinnum];
  assertInstanceOf(texels, Uint8Array);
  return texels;
}

function meshDataOf(hdr: AliasHdr): AliasMeshData {
  const mesh = rMesh(hdr.mesh);
  assertExists(mesh, "a mesh");
  return mesh;
}

/** What the GPU skins a skeletal model from */
function templateOf(hdr: AliasHdr): SkelTemplate {
  const { skel } = meshDataOf(hdr);
  assertExists(skel, "a skeletal template");
  return skel;
}

/** The poses `e` was last drawn from */
function boneTextureOf(e: Entity): THREE.DataTexture {
  const texture = cacheOf(e).aliasLerpMaterial?.boneTexture;
  assertInstanceOf(texture, THREE.DataTexture);
  return texture;
}

const scoreboard = (colors: number) =>
  Object.assign(new Scoreboard(), { colors });

const { rAvertexNormals } = await import("../../../src/sim/model/normals.ts");
const { conSetPrintFunctions } = await import("../../../src/console/print.ts");
const {
  comAddPack,
  comAddPakSequence,
  comEnsureFile,
  comFindFile,
  comSetLazyPakSize,
  comSetLooseFileBasePaths,
} = await import("../../../src/fs/game_files.ts");
const { COM_LAZY_PAK_SIZE } = await import("../../../src/fs/readers.ts");
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

const encoder = new TextEncoder();

// Synthetic files

interface Md5MeshOptions {
  weights?: string[];
  /** The weights of each of the three vertices */
  counts?: [first: number, count: number][];
  nummeshes?: number;
}

// Two joints: root at the origin and child 10 up. v0 and v1 hang off root,
// v2 off child, so moving child moves only v2.
function md5mesh(shader: string, opts: Md5MeshOptions = {}): string {
  const weights = opts.weights !== undefined ? opts.weights : [
    "weight 0 0 1 ( 10 0 0 )",
    "weight 1 0 1 ( 0 10 0 )",
    "weight 2 1 1 ( 0 0 0 )",
  ];
  const counts = opts.counts !== undefined ?
    opts.counts :
    [[0, 1], [1, 1], [2, 1]];
  const meshOf = (shader: string) =>
    `mesh {
	shader "${shader}"
	numverts 3
	vert 0 ( 0 0 ) ${counts[0][0]} ${counts[0][1]}
	vert 1 ( 1 0 ) ${counts[1][0]} ${counts[1][1]}
	vert 2 ( 0 1 ) ${counts[2][0]} ${counts[2][1]}
	numtris 1
	tri 0 0 1 2
	numweights ${weights.length}
	${weights.join("\n\t")}
}
`;
  const nummeshes = opts.nummeshes !== undefined ? opts.nummeshes : 1;
  return `MD5Version 10
commandline "synthetic"
numJoints 2
numMeshes ${nummeshes}
joints {
	"root" -1 ( 0 0 0 ) ( 0 0 0 )
	"child" 0 ( 0 0 10 ) ( 0 0 0 )
}
` + Array.from(
    { length: nummeshes },
    (_, i) => meshOf(i === 0 ? shader : shader + "_" + i),
  ).join("");
}

// Two frames: child 10 up, then 20 up (positions are relative to the parent)
const MD5ANIM = `MD5Version 10
commandline "synthetic"
numFrames 2
numJoints 2
frameRate 10
numAnimatedComponents 3
hierarchy {
	"root" -1 0 0
	"child" 0 7 0
}
bounds {
	( -10 -10 0 ) ( 10 10 10 )
	( -10 -10 0 ) ( 10 10 20 )
}
baseframe {
	( 0 0 0 ) ( 0 0 0 )
	( 0 0 10 ) ( 0 0 0 )
}
frame 0 {
	0 0 10
}
frame 1 {
	0 0 20
}
`;

// A one-frame, one-triangle MDL with a single 8x8 skin (as alias_holey_test)
function buildMdl() {
  const numverts = 3;
  const size = 84 + 4 + 64 + numverts * 12 + 16 + 4 + 24 + numverts * 4;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true); // scale
  view.setInt32(48, 1, true); // numskins
  view.setInt32(52, 8, true); // skinwidth
  view.setInt32(56, 8, true); // skinheight
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true); // numtris
  view.setInt32(68, 1, true); // numframes
  view.setFloat32(80, 1, true); // size

  let pos = 84 + 4; // ALIAS_SKIN_SINGLE
  bytes.fill(15, pos, pos + 64);
  pos += 64;
  for (let i = 0; i < numverts; i++, pos += 12) {
    view.setInt32(pos + 4, i * 2, true);
    view.setInt32(pos + 8, i, true);
  }

  view.setInt32(pos, 1, true); // facesfront
  for (let j = 0; j < 3; j++) view.setInt32(pos + 4 + j * 4, j, true);
  pos += 16;
  view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
  pos += 4 + 24;
  bytes[pos + 4] = 4;
  bytes[pos + 9] = 4;
  return bytes;
}

// A qpic: int width, int height, then 8-bit pixels
function lmp(width: number, height: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(8 + width * height);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, width, true);
  view.setInt32(4, height, true);
  bytes.fill(fill, 8);
  return bytes;
}

type FileEntry = [name: string, body: Uint8Array];

function addPack(entries: FileEntry[]): void {
  let size = 0;
  for (const [, body] of entries) size += body.length;
  const data = new Uint8Array(size);
  const files: HandPackEntry[] = [];
  let pos = 0;
  for (const [name, body] of entries) {
    data.set(body, pos);
    files.push({ name, filepos: pos, filelen: body.length });
    pos += body.length;
  }

  comAddPack(handPack({ files, data: data.buffer }));
}

let serial = 0;

interface ModelOptions {
  /** The .md5mesh's text; null for no file */
  mesh?: string | null;
  /** The .md5anim's text; null for no file */
  anim?: string | null;
  nummeshes?: number;
  /** The fill of each .lmp, per skin per frame */
  skins?: number[][];
  /** More files, named from the shader (an image skin) */
  files?: (shader: string) => FileEntry[];
}

// progs/<name>.mdl and, unless left out, its .md5mesh, .md5anim and skins
// in one pack. Returns the base name and shader.
function addModel(opts: ModelOptions = {}): string {
  const name = "progs/__md5_" + (serial++);
  const shader = name.substring(6);
  const entries: FileEntry[] = [[name + ".mdl", buildMdl()]];
  if (opts.mesh !== null) {
    entries.push([
      name + ".md5mesh",
      encoder.encode(
        opts.mesh !== undefined ?
          opts.mesh :
          md5mesh(shader, { nummeshes: opts.nummeshes }),
      ),
    ]);
  }
  if (opts.anim !== null) {
    entries.push([
      name + ".md5anim",
      encoder.encode(opts.anim !== undefined ? opts.anim : MD5ANIM),
    ]);
  }
  const skins = opts.skins !== undefined ? opts.skins : [[3]];
  skins.forEach((frames, s) =>
    frames.forEach((fill, f) =>
      entries.push([
        "progs/" + shader + "_" + String(s).padStart(2, "0") + "_" +
        String(f).padStart(2, "0") + ".lmp",
        lmp(16, 8, fill),
      ])
    )
  );
  if (opts.files !== undefined) {
    for (const [file, body] of opts.files(shader)) entries.push([file, body]);
  }
  addPack(entries);
  return name;
}

// Runs fn (sync or async) with r_enhancedmodels at value
async function withEnhanced<T>(
  value: number,
  fn: () => T,
): Promise<Awaited<T>> {
  const oldValue = alias_mod.r_enhancedmodels.value;
  const oldString = alias_mod.r_enhancedmodels.string;
  alias_mod.r_enhancedmodels.value = value;
  alias_mod.r_enhancedmodels.string = String(value);
  try {
    return await fn();
  } finally {
    alias_mod.r_enhancedmodels.value = oldValue;
    alias_mod.r_enhancedmodels.string = oldString;
  }
}

// Parsing and skinning

Deno.test("MD5_ParseModel reads joints, mesh and every anim frame as a pose", () => {
  const md5 = gl_md5.md5ParseModel("progs/x.md5mesh", md5mesh("x"), MD5ANIM);
  assertEqual(md5.numjoints, 2, "numjoints");
  assertEqual(md5.names[1], "child", "joint name");
  assertEqual(md5.parents[1], 0, "parent");
  assertEqual(md5.numposes, 2, "one pose per anim frame");
  assertEqual(md5.shader, "x", "shader");
  assertEqual(md5.numverts, 3, "numverts");
  assertEqual(md5.numtris, 1, "numtris");
  assertEqual(md5.st[2], 1, "st");
  // bind-pose positions: the weight offsets moved by their joints
  assertNear(md5.xyz[0], 10, 1e-4, "v0 x");
  assertNear(md5.xyz[4], 10, 1e-4, "v1 y");
  assertNear(md5.xyz[8], 10, 1e-4, "v2 z (child joint)");
  assertEqual(md5.maxinfluences, 1, "maxinfluences");
});

Deno.test("MD5_ParseModel reads every mesh, the later ones as extra", () => {
  const md5 = gl_md5.md5ParseModel(
    "progs/x.md5mesh",
    md5mesh("x", { nummeshes: 3 }),
    MD5ANIM,
  );
  assertEqual(md5.shader, "x", "first shader");
  assertExists(md5.extra);
  assertEqual(md5.extra.length, 2, "two more");
  assertEqual(md5.extra[0].shader, "x_1", "second shader");
  assertEqual(md5.extra[1].shader, "x_2", "third shader");
  assertEqual(md5.extra[1].numverts, 3, "its own vertices");
  assertEqual(md5.extra[1].posedata, md5.posedata, "the poses are shared");
  assertEqual(
    gl_md5.md5ParseModel("progs/x.md5mesh", md5mesh("x"), MD5ANIM).extra,
    undefined,
    "one mesh has none",
  );
});

Deno.test("MD5 skins: an image skin of any format, and each mesh's own skins", () =>
  withEnhanced(1, () => {
    const name = addModel({
      nummeshes: 2,
      skins: [[3]], // the first mesh's is an .lmp
      files: (shader) => [
        // the second mesh's is a .png, with a glow image beside it
        ["progs/" + shader + "_1_00_00.png", new Uint8Array(8)],
        ["progs/" + shader + "_1_00_00_glow.tga", new Uint8Array(8)],
      ],
    });
    const mod = model_mod.modForName(name + ".mdl", true);
    const hdr = drawnHeader(mod);
    assertEqual(hdr.numskins, 1, "numskins");
    assertExists(hdr.surfaces);
    assertEqual(hdr.surfaces.length, 1, "one more mesh");
    const second = hdr.surfaces[0];
    assertEqual(second.mesh !== hdr.mesh, true, "a mesh of its own");
    const slot = second.glTextureNum[0][0];
    assertEqual(slot >= 0, true, "the image's texture, grey until it loads");
    assertEqual(second.glTextureNum[0][3], slot, "fills the four slots");
    assertEqual(slot !== hdr.glTextureNum[0][0], true, "not the first's");
    assertEqual(second.glTextureNum[1][0], -1, "and no second skin");

    // each mesh is a row, with its own key, mesh and skin
    const t = newInstanceTable(4);
    const e = buildEntity(mod);
    const row = instancesWriteAlias(t, e, hdr, 1, false, 0);
    assertEqual(row, 0, "the first row");
    assertEqual(t.count, 2, "a row for each mesh");
    assertEqual(t.mesh[0], hdr.mesh, "first mesh");
    assertEqual(t.mesh[1], second.mesh, "second mesh");
    assertEqual(t.key[0] !== t.key[1], true, "own draw cache");
    assertEqual(t.modelSkin[1], slot, "own skin");
    assertEqual(t.kind[1], 1, "skeletal");
    const again = newInstanceTable(4);
    instancesWriteAlias(again, e, hdr, 1, false, 0);
    assertEqual(again.key[1], t.key[1], "the key stays with the entity");

    // a custom skin's image is the first mesh's; the others keep their own
    e.customSkin = {
      image: "body.png",
      surfaces: new Map([["body", "body.png"]]),
      fallback: "",
      upper: -1,
      lower: -1,
    };
    const custom = newInstanceTable(4);
    instancesWriteAlias(custom, e, hdr, 1, false, 0);
    assertEqual(custom.skinImage[0], "body.png", "first mesh wears it");
    assertEqual(custom.skinImage[1], "", "the second keeps its own");
  }));

Deno.test("MD5 skins: an .md5mesh with only image skins keeps no 8-bit pixels", () =>
  withEnhanced(1, () => {
    const name = addModel({
      skins: [],
      files: (
        shader,
      ) => [["progs/" + shader + "_00_00.tga", new Uint8Array(8)]],
    });
    const mod = model_mod.modForName(name + ".mdl", true);
    const hdr = drawnHeader(mod);
    assertEqual(hdr.numskins, 1, "the image is a skin");
    assertEqual(hdr.glTextureNum[0][0] >= 0, true, "with a texture");
    assertEqual(hdr.texels[0], 0, "no texels for player colours");
    assertEqual(hdr.skinwidth, 1, "no .lmp size");
  }));

Deno.test("MD5 skins: an image beats an .lmp of the same name, as in Ironwail", () =>
  withEnhanced(1, () => {
    const name = addModel({
      skins: [[3]],
      files: (shader) => [
        ["progs/" + shader + "_00_00.png", new Uint8Array(8)],
      ],
    });
    const hdr = drawnHeader(model_mod.modForName(name + ".mdl", true));
    assertEqual(hdr.numskins, 1, "one skin");
    assertEqual(hdr.texels[0], 0, "the .lmp was not loaded");
  }));

Deno.test("MD5 skins: the skin size and texels come from a later .lmp when skin 0 is an image", () =>
  withEnhanced(1, () => {
    const name = addModel({
      skins: [[], [4]],
      files: (shader) => [
        ["progs/" + shader + "_00_00.tga", new Uint8Array(8)],
      ],
    });
    const hdr = drawnHeader(model_mod.modForName(name + ".mdl", true));
    assertEqual(hdr.numskins, 2, "two skins");
    assertEqual(hdr.texels[0], 0, "no texels for the image");
    assertEqual(skinTexels(hdr, 1)[0], 4, "texels of the .lmp");
    assertEqual(hdr.skinwidth, 16, "the .lmp's width");
    assertEqual(hdr.skinheight, 8, "the .lmp's height");
  }));

Deno.test("MD5_SkinPose moves each vertex by its joint in that pose", () => {
  const md5 = gl_md5.md5ParseModel("progs/x.md5mesh", md5mesh("x"), MD5ANIM);
  const out = new Float32Array(9);
  const normals = new Float32Array(9);
  const lni = new Uint8Array(3);

  md5SkinPose(md5, 0, out, normals, lni);
  assertNear(out[0], 10, 1e-4, "pose 0 v0 x");
  assertNear(out[8], 10, 1e-4, "pose 0 v2 z");

  md5SkinPose(md5, 1, out, normals, lni);
  assertNear(out[0], 10, 1e-4, "pose 1 v0 x (root did not move)");
  assertNear(out[4], 10, 1e-4, "pose 1 v1 y");
  assertNear(out[8], 20, 1e-4, "pose 1 v2 z (child moved up 10)");

  // a unit normal, and its nearest Quake normal
  const len = Math.hypot(normals[0], normals[1], normals[2]);
  assertNear(len, 1, 1e-4, "unit normal");
  assertEqual(
    lni[0],
    md5NearestNormal(normals[0], normals[1], normals[2]),
    "lightnormalindex",
  );
});

Deno.test("MD5_NearestNormal picks the Quake normal closest to the direction", () => {
  for (const i of [0, 5, 37, 161]) {
    const n = rAvertexNormals[i];
    assertEqual(md5NearestNormal(n[0], n[1], n[2]), i, "normal " + i);
  }
});

Deno.test("MD5 vertices keep their four strongest weights, renormalised", () => {
  // v2 has five weights on child; the weakest (0.04) is dropped
  const mesh = md5mesh("x", {
    weights: [
      "weight 0 0 1 ( 10 0 0 )",
      "weight 1 0 1 ( 0 10 0 )",
      "weight 2 1 0.3 ( 0 0 0 )",
      "weight 3 1 0.2 ( 0 0 0 )",
      "weight 4 1 0.04 ( 0 0 0 )",
      "weight 5 1 0.26 ( 0 0 0 )",
      "weight 6 1 0.2 ( 0 0 0 )",
    ],
    counts: [[0, 1], [1, 1], [2, 5]],
  });
  const md5 = gl_md5.md5ParseModel("progs/x.md5mesh", mesh, MD5ANIM);
  assertEqual(md5.maxinfluences, 5, "maxinfluences counts every weight");
  let sum = 0;
  for (let k = 0; k < 4; k++) sum += md5.weight[8 + k];
  assertNear(sum, 1, 1e-4, "four weights sum to 1");
  assertNear(md5.weight[8], 0.3 / 0.96, 1e-4, "strongest first, renormalised");
  for (let k = 0; k < 4; k++) {
    if (Math.abs(md5.weight[8 + k] - 0.04 / 0.96) < 1e-4) {
      throw new Error("weakest weight kept");
    }
  }
});

Deno.test("MD5_ParseModel rejects a missing anim and bad indices", () => {
  const cases: [mesh: string, anim: string | null, message: string][] = [
    [md5mesh("x"), null, "has no poses"],
    [
      md5mesh("x", {
        counts: [[0, 1], [1, 1], [2, 1]],
        weights: ["weight 0 5 1 ( 0 0 0 )"],
      }),
      MD5ANIM,
      "out of bounds",
    ],
    [
      md5mesh("x"),
      MD5ANIM.replace('"child" 0 7 0', '"elbow" 0 7 0'),
      "was renamed",
    ],
    ["MD5Version 11", MD5ANIM, 'expected "10"'],
  ];
  for (const [mesh, anim, message] of cases) {
    let error: Error | null = null;
    try {
      gl_md5.md5ParseModel("progs/x.md5mesh", mesh, anim);
    } catch (e) {
      assertInstanceOf(e, Error);
      error = e;
    }

    if (error === null || !error.message.includes(message)) {
      throw new Error(
        `expected "${message}", got ${
          error === null ? "no error" : error.message
        }`,
      );
    }
  }
});

Deno.test("MD5_ParseModel rejects a count its text can't hold before allocating it", () => {
  const big = "100000000";
  const mesh = md5mesh("x");
  const cases = [
    [mesh.replace("numverts 3", "numverts " + big), MD5ANIM, "vertex"],
    [mesh.replace("numtris 1", "numtris " + big), MD5ANIM, "triangle"],
    [mesh.replace("numweights 3", "numweights " + big), MD5ANIM, "weight"],
    [mesh.replace("numJoints 2", "numJoints " + big), MD5ANIM, "joint"],
    [mesh, MD5ANIM.replace("numFrames 2", "numFrames " + big), "frame"],
    [mesh, MD5ANIM.replace("numJoints 2", "numJoints " + big), "joint"],
    [
      mesh,
      MD5ANIM.replace(
        "numAnimatedComponents 3",
        "numAnimatedComponents " + big,
      ),
      "component",
    ],
  ];
  for (const [meshText, animText, what] of cases) {
    assertThrows(
      () => gl_md5.md5ParseModel("progs/x.md5mesh", meshText, animText),
      new RegExp("has a bad " + what + " count \\(" + big + "\\)$"),
      what,
    );
  }

  // the text is long enough for 200000 frames of two bones, but the poses
  // they make would be more than an IQM's limit
  assertThrows(
    () =>
      gl_md5.md5ParseModel(
        "progs/x.md5mesh",
        mesh,
        MD5ANIM.replace("numFrames 2", "numFrames 200000") + " ".repeat(800000),
      ),
    /has too many poses \(200000 of 2 bones\)/,
    "poses",
  );

  // a negative count is a huge MD5UINT
  assertThrows(
    () =>
      gl_md5.md5ParseModel(
        "progs/x.md5mesh",
        mesh.replace("numverts 3", "numverts -1"),
        MD5ANIM,
      ),
    /has a bad vertex count/,
    "negative",
  );
});

// Loading beside the .mdl

Deno.test("the influences-per-vertex notice is a developer print", () =>
  withEnhanced(1, () => {
    const mesh = md5mesh("__md5_" + serial, {
      weights: [0, 1, 2, 3, 4, 5, 6].map((i) =>
        `weight ${i} 0 ${i < 2 ? 1 : 0.2} ( 0 0 0 )`
      ),
      counts: [[0, 1], [1, 1], [2, 5]],
    });
    const name = addModel({ mesh });
    const printed: string[] = [];
    const developer: string[] = [];
    conSetPrintFunctions(
      (fmt) => printed.push(String(fmt)),
      (fmt) => developer.push(String(fmt)),
    );
    try {
      const mod = model_mod.modForName(name + ".mdl", true);
      assertEqual(mod.md5state, types_mod.MD5_DONE, "the MD5 loaded");
    } finally {
      conSetPrintFunctions(null, null);
    }
    const notice = (line: string) => line.includes("influences per vertex");
    assertEqual(developer.filter(notice).length, 1, "Con_DPrintf");
    assertEqual(printed.filter(notice).length, 0, "not Con_Printf");
  }));

Deno.test("an .md5mesh replaces the .mdl for drawing only", () =>
  withEnhanced(1, () => {
    const name = addModel();
    const mod = model_mod.modForName(name + ".mdl", true);
    const mdl = aliasOf(model_mod.modExtradata(mod));
    const hdr = drawnHeader(mod);

    assertEqual(
      mod.md5state,
      types_mod.MD5_DONE,
      "loaded now: the files are in the pack",
    );
    assertEqual(hdr === mdl, false, "draws the MD5");
    assertEqual(hdr, mod.md5hdr, "md5hdr");
    assertEqual(hdr.md5 !== null && hdr.md5 !== undefined, true, "hdr.md5");
    // Quake frame n is pose n
    assertEqual(hdr.numframes, 2, "numframes");
    assertEqual(hdr.frames[1].firstpose, 1, "frame 1 firstpose");
    assertEqual(hdr.frames[1].numposes, 1, "frame 1 numposes");
    // the .mdl is still what everything else reads
    assertEqual(mod.cache.data, mdl, "cache.data is the .mdl");
    assertEqual(mdl.numframes, 1, ".mdl numframes");
    // its vertex bounds (Mod_CalcAliasBounds), not the MD5's
    assertEqual(Array.from(mod.mins).join(), "0,0,0", ".mdl mins");
    assertEqual(Array.from(mod.maxs).join(), "4,4,0", ".mdl maxs");
    // the skin, at the lmp's size, with texels for the colormap
    assertEqual(hdr.numskins, 1, "numskins");
    assertEqual(hdr.skinwidth, 16, "skinwidth");
    assertEqual(hdr.skinheight, 8, "skinheight");
    assertEqual(skinTexels(hdr, 0)[0], 3, "texels");
    const slots = hdr.glTextureNum[0];
    assertEqual(
      slots[0] !== null && slots[0] !== undefined,
      true,
      "skin 0 frame 0",
    );
    assertEqual(slots[1], slots[0], "one frame fills slot 1");
    assertEqual(slots[2], slots[0], "and slot 2");
    assertEqual(slots[3], slots[0], "and slot 3");
  }));

Deno.test("MD5 skins: several skins, and two frames fill four slots", () =>
  withEnhanced(1, () => {
    const name = addModel({ skins: [[1, 2], [4]] });
    const mod = model_mod.modForName(name + ".mdl", true);
    const hdr = drawnHeader(mod);
    assertEqual(hdr.numskins, 2, "numskins");
    const a = hdr.glTextureNum[0];
    assertEqual(a[0] !== a[1], true, "two frames");
    assertEqual(a[2], a[0], "slot 2 is frame 0");
    assertEqual(a[3], a[1], "slot 3 is frame 1");
    assertEqual(skinTexels(hdr, 1)[0], 4, "skin 1 texels");
  }));

Deno.test("r_enhancedmodels 0 draws the .mdl, and 1 loads the MD5 when first drawn", async () => {
  const name = addModel();
  const { mod, mdl } = await withEnhanced(0, () => {
    const mod = model_mod.modForName(name + ".mdl", true);
    const mdl = aliasOf(model_mod.modExtradata(mod));
    assertEqual(mod.md5state, types_mod.MD5_UNTRIED, "not looked for");
    assertEqual(drawnHeader(mod), mdl, "off: the .mdl");
    return { mod, mdl };
  });
  await withEnhanced(1, () => {
    const hdr = drawnHeader(mod);
    assertEqual(hdr !== mdl && hdr.md5 != null, true, "on: the MD5");
  });
  await withEnhanced(
    0,
    () => assertEqual(drawnHeader(mod), mdl, "off again"),
  );
});

Deno.test("a bad or incomplete MD5 leaves the .mdl, with a warning", () =>
  withEnhanced(1, () => {
    for (
      const opts of [{ anim: null }, { mesh: "MD5Version 10 numJoints" }]
    ) {
      const name = addModel(opts);
      const mod = model_mod.modForName(name + ".mdl", true);
      assertEqual(mod.md5hdr, null, "no md5hdr");
      assertEqual(
        drawnHeader(mod),
        model_mod.modExtradata(mod),
        "the .mdl",
      );
    }
  }));

Deno.test("an .md5mesh in a lower search path than the .mdl is not used", () =>
  withEnhanced(1, () => {
    const name = "progs/__md5_low_" + (serial++);
    const shader = name.substring(6);
    addPack([
      [name + ".md5mesh", encoder.encode(md5mesh(shader))],
      [name + ".md5anim", encoder.encode(MD5ANIM)],
    ]);
    addPack([[name + ".mdl", buildMdl()]]); // a mod's .mdl
    const mod = model_mod.modForName(name + ".mdl", true);
    assertEqual(mod.md5hdr, null, "the mod .mdl wins");
  }));

Deno.test("a dedicated server never loads MD5s", () => {
  // game_server.ts: modSetLoadClientAssets(false), no uploader
  TR_AsDedicated(() => {
    const name = addModel();
    const mod = model_mod.modForName(name + ".mdl", true);
    assertEqual(mod.md5hdr, null, "no md5hdr");
    assertEqual(mod.md5state, types_mod.MD5_DONE, "not looked for again");
  });
});

Deno.test("a model name that could leave its folder loads no MD5", () =>
  withEnhanced(1, async () => {
    // and, as a control, a plain name, whose two files are fetched
    for (
      const name of [
        "progs/__md5_plain",
        "progs/../__md5_up",
        "//evil.example/__md5_origin",
        "https://evil.example/__md5_scheme",
        "progs/%2e%2e/__md5_percent",
      ]
    ) {
      const asked: number[] = [];
      const mdl = buildMdl();
      // a lazily opened pak: the .mdl is here, the MD5 files are not yet
      comAddPack(handPack({
        filename: "__lazy.pak",
        files: [
          { name: name + ".mdl", filepos: 0, filelen: mdl.length, data: mdl },
          { name: name + ".md5mesh", filepos: 1, filelen: 1, data: null },
          { name: name + ".md5anim", filepos: 2, filelen: 1, data: null },
        ],
        data: null,
        reader: {
          read: (pos) => {
            asked.push(pos);
            return Promise.resolve(new Uint8Array(1));
          },
          readSync: null,
        },
      }));
      const mod = model_mod.modForName(name + ".mdl", true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const fetched = name === "progs/__md5_plain" ? 2 : 0;
      assertEqual(asked.length, fetched, name + ": entries fetched");
      assertEqual(mod.md5hdr, null, name);
      assertEqual(mod.md5state, types_mod.MD5_DONE, name);
    }
  }));

// Drawing

// A new entity's lerpflags would reset its interpolation at the first draw
function buildEntity(mod: Model): Entity {
  return makeEntity({ model: mod, lerpflags: 0 });
}

const DOTS = new Float32Array(162).fill(1);
const SHADE = new Float64Array([0.5, 0.5, 0.5]);

Deno.test("one entity drawn as the .mdl, then the MD5: geometry, frames and shadow follow the header", () =>
  withEnhanced(1, () => {
    const name = addModel();
    const mod = model_mod.modForName(name + ".mdl", true);
    const mdl = aliasOf(model_mod.modExtradata(mod));
    const md5 = drawnHeader(mod);
    const e = buildEntity(mod);
    const lerpdata = new LerpData();
    const lightspot = new Float32Array(3);
    const shadevector = new Float32Array([0.5, 0.5, 1]);

    // both have 3 vertices, so only the index tells them apart
    drawAlias(e, mdl, DOTS, SHADE);
    setupFrame(e, mdl, 0, lerpdata);
    drawShadow(aliasTable, lightspot, shadevector);
    const mdlFrame = gl_mesh.glDrawAliasFrame(mdl.mesh, 0);
    assertExists(mdlFrame);
    assertEqual(
      cacheOf(e).aliasShadowGeo?.index,
      mdlFrame.indexAttr,
      ".mdl shadow index",
    );

    e.frame = 1;
    drawAlias(e, md5, DOTS, SHADE);
    const t1 = gl_skel.glDrawSkelFrame(md5.mesh, 1);
    assertExists(t1);
    assertEqual(
      cacheOf(e).aliasGeo?.index,
      templateOf(md5).indexAttr,
      "MD5 index (the skinned template's)",
    );
    setupFrame(e, md5, 1, lerpdata);
    assertEqual(lerpdata.pose2, 1, "frame 1 is pose 1");
    drawShadow(aliasTable, lightspot, shadevector);
    assertEqual(
      cacheOf(e).aliasShadowGeo?.index,
      t1.indexAttr,
      "shadow rebuilt for the MD5",
    );

    // a frame the .mdl has but the MD5 lacks, or the reverse, draws frame 0
    e.frame = 7;
    drawAlias(e, md5, DOTS, SHADE);
    setupFrame(e, md5, 7, lerpdata);
    assertEqual(lerpdata.pose2, 0, "past numposes: pose 0");
  }));

Deno.test("an alias entity whose colormap names a player wears that player's skin, shared", () =>
  withEnhanced(0, () => {
    const name = addModel({ skins: [[3]] });
    const mod = model_mod.modForName(name + ".mdl", true);
    const mdl = aliasOf(model_mod.modExtradata(mod));
    const old = { scores: cl.scores, maxclients: cl.maxclients };
    try {
      cl.scores = [scoreboard(0x4c), scoreboard(0x21)];
      cl.maxclients = 2;
      playerSkinsTranslate(0, 0x4c, clEntities);
      playerSkinsTranslate(1, 0x21, clEntities);

      // a corpse the bodyque copied player 2's colormap to
      const corpse = buildEntity(mod);
      corpse.colormap = 2;
      drawAlias(corpse, mdl, DOTS, SHADE);
      const skin = skinOf(1, mdl);
      assertEqual(cacheOf(corpse).playerSkinTexture, skin, "player 2's skin");
      assertEqual(
        skin !== skinOf(0, mdl),
        true,
        "not player 1's",
      );

      // a second corpse of the same player shares the texture
      const other = buildEntity(mod);
      other.colormap = 2;
      drawAlias(other, mdl, DOTS, SHADE);
      assertEqual(cacheOf(other).playerSkinTexture, skin, "shared per player");

      // no player, or one past maxclients: the skin as it is
      for (const colormap of [0, 3]) {
        const plain = buildEntity(mod);
        plain.colormap = colormap;
        drawAlias(plain, mdl, DOTS, SHADE);
        assertEqual(
          cacheOf(plain).playerSkinTexture === null,
          true,
          "colormap " + colormap + " is not coloured",
        );
      }

      // new colours rebuild the shared skin, at its handle
      playerSkinsTranslate(1, 0x55, clEntities);
      assertEqual(
        skinOf(1, mdl) !== skin,
        true,
        "translated again for the new colours",
      );
    } finally {
      cl.scores = old.scores;
      cl.maxclients = old.maxclients;
    }
  }));

Deno.test("a player skin is translated for the MD5 header too, once, beside the .mdl's", async () => {
  const name = addModel({ skins: [[3]] });
  const bare = addModel({ skins: [] }); // an MD5 with no skin files
  const ent = clEntities[1];
  const old = {
    scores: cl.scores,
    maxclients: cl.maxclients,
    model: ent.model,
    skinnum: ent.skinnum,
    colormap: ent.colormap,
  };
  try {
    cl.scores = [scoreboard(0x4c)];
    cl.maxclients = 1;
    ent.skinnum = 0;
    ent.colormap = 1;
    ent.frame = 0;
    ent.lerpflags = 0;

    for (
      const [base, translates] of [[name, true], [bare, false]] as const
    ) {
      // translated while r_enhancedmodels was 0: the .mdl's skin
      const { mod, mdl } = await withEnhanced(0, () => {
        const mod = model_mod.modForName(base + ".mdl", true);
        const mdl = aliasOf(model_mod.modExtradata(mod));
        ent.model = mod;
        playerSkinsTranslate(0, 0, clEntities);
        return { mod, mdl };
      });
      const mdlTexture = skinOf(0, mdl);
      assertEqual(mdlTexture !== null, true, base + ": .mdl translation");

      await withEnhanced(1, () => {
        const md5 = drawnHeader(mod);
        assertEqual(md5 !== mdl, true, base + ": MD5 loaded");
        drawAlias(ent, md5, DOTS, SHADE);
        const texture = skinOf(0, md5);
        if (translates) {
          assertEqual(
            texture !== null && texture !== mdlTexture,
            true,
            base + ": translated for the MD5, apart from the .mdl's",
          );
          assertEqual(
            pixelsOf(texture).width,
            16,
            base + ": at the MD5 skin width",
          );
          assertEqual(
            cacheOf(ent).playerSkinTexture,
            texture,
            base + ": drawn with it",
          );
          drawAlias(ent, md5, DOTS, SHADE);
          assertEqual(
            skinOf(0, md5),
            texture,
            base + ": not again",
          );
          assertEqual(
            skinOf(0, mdl),
            mdlTexture,
            base + ": the .mdl's skin is kept",
          );
        } else {
          assertEqual(texture, null, base + ": no skin to translate");
        }
      });
    }
  } finally {
    cl.scores = old.scores;
    cl.maxclients = old.maxclients;
    ent.model = old.model;
    ent.skinnum = old.skinnum;
    ent.colormap = old.colormap;
  }
});

// Lazily opened paks

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(entries: FileEntry[]): Uint8Array<ArrayBuffer> {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(encoder.encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// Stub fetch serving files by URL, honouring Range; logs each request
function stubFetch(
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
  log: string[],
) {
  return (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = files.get(url);
    const range = new Headers(init?.headers).get("Range");
    log.push(url + (range === null ? "" : " " + range));
    if (body === undefined) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    if (range === null) {
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    assertExists(m, "a range of bytes");
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), body.length - 1);
    return Promise.resolve(
      new Response(body.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      }),
    );
  };
}

Deno.test("a lazy pak fetches the .md5mesh and .md5anim when the model loads", () =>
  lazyTest(false));
Deno.test("a failed MD5 fetch leaves the .mdl", () => lazyTest(true));

async function lazyTest(fail: boolean): Promise<void> {
  const wasModified = comArgsState.comModified;
  const realFetch = globalThis.fetch;
  const log: string[] = [];
  const name = "progs/__md5_lazy" + (fail ? "_fail" : "");
  const shader = name.substring(6);
  const pak = makePak([
    [name + ".mdl", buildMdl()],
    [name + ".md5mesh", encoder.encode(md5mesh(shader))],
    [name + ".md5anim", encoder.encode(MD5ANIM)],
    ["progs/" + shader + "_00_00.lmp", lmp(16, 8, 3)],
  ]);
  comSetLazyPakSize(0);
  const url = "http://md5.test/" + (fail ? "b" : "a") + "/pak0.pak";
  const files = new Map([[url, pak]]);
  globalThis.fetch = stubFetch(files, log);
  try {
    await withEnhanced(1, async () => {
      assertEqual(await comAddPakSequence(url), 1, "pak added");
      assertEqual(comFindFile(name + ".md5mesh"), null, ".md5mesh deferred");
      assertEqual(await comEnsureFile(name + ".mdl"), true, ".mdl fetched");
      if (fail) files.delete(url); // the pak is gone when the MD5 is fetched
      const mod = model_mod.modForName(name + ".mdl", true);
      assertEqual(mod.md5state, types_mod.MD5_PENDING, "fetching");
      assertEqual(
        drawnHeader(mod),
        model_mod.modExtradata(mod),
        ".mdl meanwhile",
      );

      for (let i = 0; i < 50 && mod.md5state === types_mod.MD5_PENDING; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      assertEqual(mod.md5state, types_mod.MD5_DONE, "fetched");
      if (fail) {
        assertEqual(mod.md5hdr, null, "no MD5");
        assertEqual(
          drawnHeader(mod),
          model_mod.modExtradata(mod),
          "the .mdl",
        );
        return;
      }

      assertEqual(
        mod.md5hdr !== null && mod.md5hdr.numframes === 2,
        true,
        "MD5 loaded",
      );
      assertEqual(
        mod.md5hdr?.numskins,
        1,
        "its .lmp skin, fetched with the pak",
      );
      assertEqual(
        log.filter((l) => l.includes("bytes=")).length >= 2,
        true,
        "range requests: " + log.join("; "),
      );
    });
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    comSetLooseFileBasePaths(["static/"]);
    globalThis.fetch = realFetch;
    comArgsState.comModified = wasModified; // test paks are not the original pak0
  }
}

// GPU skinning

Deno.test("a skeletal model's template holds every pose in one bone texture and the bind pose's attributes", () =>
  withEnhanced(1, () => {
    const name = addModel();
    const mod = model_mod.modForName(name + ".mdl", true);
    const hdr = drawnHeader(mod);
    const md5 = skelOf(hdr);
    const t = templateOf(hdr);
    assertEqual(t.numjoints, 2, "bones");
    assertEqual(t.numposes, 2, "poses");
    assertEqual(t.posAttr.count, 3, "vertices");
    assertEqual(t.boneIdxAttr.itemSize, 4, "four bones a vertex");
    assertEqual(t.boneIdxAttr.array[8], 1, "v2 follows the child");
    assertEqual(t.boneWtAttr.array[8], 1, "v2 weight");
    // the texture is the poses' matrices, 12 floats a bone, row by row
    const tex = t.boneTexture;
    assertEqual(tex.image.width, 1024, "row of texels");
    const texels = tex.image.data;
    assertExists(texels);
    for (let i = 0; i < md5.posedata.length; i++) {
      assertEqual(texels[i], md5.posedata[i], "texel " + i);
    }
    // pose 1 moves the child up 10: the third row of its matrix, translation
    assertNear(texels[(1 * 2 + 1) * 12 + 11], 10, 1e-4, "pose 1 child z");
    assertEqual(
      Array.from(t.indexAttr.array).join(),
      "0,2,1",
      "winding turned like the .mdl's",
    );
    assertEqual(
      Array.from(md5.indexes).join(),
      "0,1,2",
      "turned into a copy: the model's own triangles keep the .mdl's winding",
    );
    // one index and one uv: the template's, a CPU pose's and the shadow's
    const p1 = gl_skel.glDrawSkelFrame(hdr.mesh, 1);
    assertExists(p1);
    assertEqual(p1.indexAttr, t.indexAttr, "one index");
    assertEqual(p1.uvAttr, t.uvAttr, "one uv");
    assertEqual(
      gl_skel.glDrawSkelFrame(hdr.mesh, 1),
      p1,
      "a pose skinned once",
    );
    assertEqual(gl_skel.glDrawSkelFrame(hdr.mesh, 2), null, "no pose 2");
    assertEqual(gl_skel.glDrawSkelFrame(hdr.mesh, -1), null, "no pose -1");
    // the sphere holds both poses: the child's vertex at z 0 and, posed, 10 up
    const mesh = meshDataOf(hdr);
    const pos = new Float32Array(9);
    let lo = Infinity, hi = -Infinity;
    for (let p = 0; p < 2; p++) {
      md5SkinPose(md5, p, pos, null, null);
      for (let i = 2; i < 9; i += 3) {
        lo = Math.min(lo, pos[i]);
        hi = Math.max(hi, pos[i]);
      }
    }
    assertNear(mesh.cullCenter[2], (lo + hi) / 2, 1e-4, "centre z");
    assertEqual(mesh.cullRadius >= (hi - lo) / 2, true, "radius");
  }));

Deno.test("an IQM model is drawn as a skinned alias model of its own skeleton", async () => {
  const { writeIqm } = await import("../../support/iqm_writer.ts");
  const name = "progs/__iqm_" + (serial++);
  addPack([[name + ".iqm", writeIqm()]]);
  const mod = model_mod.modForName(name + ".iqm", true);
  assertEqual(mod.type, types_mod.mod_alias, "an alias model");
  assertEqual(mod.numframes, 1, "a frame an animation");
  const hdr = aliasOf(model_mod.modExtradata(mod));
  assertEqual(skelOf(hdr).numjoints, 2, "its skeleton");
  assertEqual(hdr.numskins, 1, "one skin, the placeholder");
  const t = templateOf(hdr);
  assertEqual(t.numposes, 2, "template poses");

  const e = buildEntity(mod);
  const lerpdata = new LerpData();
  drawAlias(e, hdr, DOTS, SHADE);
  assertEqual(cacheOf(e).aliasGeo?.index, t.indexAttr, "the template's index");
  assertEqual(
    cacheOf(e).aliasMesh?.frustumCulled,
    true,
    "culled by its sphere",
  );

  // a program sets the times of an explicit frame: 0.2 s a pose
  e.lerpflags = LERP_EXPLICIT;
  e.frame2 = 0;
  e.frame1time = 0.25;
  e.frame2time = 0;
  e.lerpfrac = 0;
  setupFrame(e, hdr, 0, lerpdata);
  assertEqual(lerpdata.pose1, 1, "0.25 s into the animation is pose 1");
  setupFrame(e, hdr, 9, lerpdata);
  assertEqual(lerpdata.pose1, 1, "a frame it lacks plays frame 0");
});

Deno.test("an entity with a pose from its program is skinned from a texture of its own", async () => {
  const { writeIqm } = await import("../../support/iqm_writer.ts");
  const name = "progs/__iqm_" + (serial++);
  addPack([[name + ".iqm", writeIqm()]]);
  const mod = model_mod.modForName(name + ".iqm", true);
  const hdr = aliasOf(model_mod.modExtradata(mod));
  const t = templateOf(hdr);

  const a = buildEntity(mod);
  const b = buildEntity(mod);
  const c = buildEntity(mod);
  // identity skin matrices but for a joint moved 7 along x
  const bones = new Float32Array(24);
  for (let j = 0; j < 2; j++) {
    bones[j * 12] = bones[j * 12 + 5] = bones[j * 12 + 10] = 1;
  }
  bones[3] = 7;
  a.skelBones = bones;
  b.skelBones = new Float32Array(bones);
  b.skelBones[3] = -7;
  drawAlias(a, hdr, DOTS, SHADE);
  drawAlias(b, hdr, DOTS, SHADE);
  drawAlias(c, hdr, DOTS, SHADE);

  const ta = boneTextureOf(a);
  const tb = boneTextureOf(b);
  const tc = boneTextureOf(c);
  if (ta === t.boneTexture || ta === tb) {
    throw new Error("each such entity has a texture of its own");
  }
  assertEqual(tc, t.boneTexture, "the model's poses for one without");
  assertEqual(ta.image.data?.[3], 7, "its joint 0, as the program set it");
  assertEqual(tb.image.data?.[3], -7, "the other's");
  assertEqual(
    cacheOf(a).aliasMesh?.frustumCulled,
    false,
    "the sphere is the poses'",
  );
  assertEqual(
    cacheOf(c).aliasMesh?.frustumCulled,
    true,
    "an ordinary one is culled",
  );
  assertEqual(
    cacheOf(a).aliasLerpMaterial?._state.pose1,
    0,
    "from the texture's one pose",
  );

  // a skeleton of another size is not used: the model's animation is
  a.skelBones = new Float32Array(12);
  drawAlias(a, hdr, DOTS, SHADE);
  assertEqual(
    boneTextureOf(a),
    t.boneTexture,
    "mismatch",
  );
});

// Mesh handles on the skeletal paths (skeleton_draw.ts glDrawSkelFrame and
// the mesh's own template). Module code runs before any test, so this
// IQM, loaded through the uploader here, takes handle 0, the first one this
// isolate mints: the guards must take it as a mesh.
const { writeIqm: writeIqm0 } = await import("../../support/iqm_writer.ts");
function loadIqmHeader() {
  const name = "progs/__iqm_handle_" + (serial++);
  addPack([[name + ".iqm", writeIqm0()]]);
  const mod = model_mod.modForName(name + ".iqm", true);
  return { mod, hdr: aliasOf(model_mod.modExtradata(mod)) };
}
const skel0 = loadIqmHeader();

Deno.test("a skeletal header at mesh handle 0 has its template, poses and shadow", () => {
  const { mod, hdr } = skel0;
  assertEqual(hdr.mesh, 0, "the first handle");
  assertEqual(meshDataOf(hdr).skel !== null, true, "GPU skinning");
  assertEqual(gl_skel.glDrawSkelFrame(hdr.mesh, 0) !== null, true, "CPU pose");
  const e = buildEntity(mod);
  const t = newInstanceTable(1); // pose 0, blend 0, at the origin
  t.key[0] = instanceKey(e);
  t.mesh[0] = hdr.mesh;
  const shadow = drawShadow(
    t,
    [0, 0, -24],
    [0.5, 0.5, 0.5],
  );
  assertEqual(shadow !== null, true, "shadow");
});

Deno.test("an IQM of several materials is a row a surface, each with its own skin, shadow and image", async () => {
  const { writeIqm, iqmThreeMeshModel } = await import(
    "../../support/iqm_writer.ts"
  );
  const m = iqmThreeMeshModel();
  m.meshes[0].material = "skin_a.png";
  m.meshes[1].material = "skin_b";
  m.meshes[2].material = "skin_a.png";
  const name = "progs/__iqm_multi_" + (serial++);
  addPack([[name + ".iqm", writeIqm(m)]]);
  const mod = model_mod.modForName(name + ".iqm", true);
  const hdr = aliasOf(model_mod.modExtradata(mod));
  assertEqual(skelOf(hdr).shader, "skin_a.png", "the first surface's material");
  assertExists(hdr.surfaces);
  assertEqual(hdr.surfaces.length, 1, "one more surface, not one a mesh");
  assertEqual(hdr.surfaces[0].mesh !== hdr.mesh, true, "a mesh of its own");
  const first = hdr.glTextureNum[0][0];
  const second = hdr.surfaces[0].glTextureNum[0][0];
  assertEqual(first >= 0 && second >= 0, true, "each a texture, grey at first");
  assertEqual(first !== second, true, "each its own");
  assertEqual(hdr.glTextureNum.length, 1, "one skin");
  assertEqual(hdr.surfaces[0].glTextureNum.length, 1, "one skin, the second");

  // rows: the entity's own flags on each, a skin number past the one skin
  // shows it, and each surface has its own key and cache
  const e = buildEntity(mod);
  e.skinnum = 3;
  const t = newInstanceTable(4);
  assertEqual(instancesWriteAlias(t, e, hdr, 1, false, 2 | 4), 0, "first row");
  assertEqual(t.count, 2, "a row a surface");
  assertEqual(t.flags[0], 6, "the first has the shadow and the mirror flags");
  assertEqual(
    t.flags[1],
    6,
    "so has the second: its own shadow, in the mirror",
  );
  assertEqual(t.mesh[1], hdr.surfaces[0].mesh, "the second's mesh");
  assertEqual(t.modelSkin[0], first, "skin 3 is skin 0");
  assertEqual(t.modelSkin[1], second, "the second's");
  assertEqual(t.key[0] !== t.key[1], true, "own draw cache");
  assertEqual(t.bones[0], t.bones[1], "one pose");
  assertEqual(t.pose2[0], t.pose2[1], "posed alike");

  // a custom skin's `replace` of a mesh name reaches its surface only; the
  // empty name is for the others
  e.customSkin = {
    image: "x",
    surfaces: new Map([["head", "h.png"], ["", "f.png"]]),
    fallback: "f.png",
    upper: -1,
    lower: -1,
  };
  const t2 = newInstanceTable(4);
  instancesWriteAlias(t2, e, hdr, 1, false, 0);
  assertEqual(t2.skinImage[0], "f.png", "body and arm: the fallback");
  assertEqual(t2.skinImage[1], "h.png", "head: its own");
  e.customSkin = {
    ...e.customSkin,
    surfaces: new Map([["arm", "a.png"]]),
    fallback: "",
  };
  const t3 = newInstanceTable(4);
  instancesWriteAlias(t3, e, hdr, 1, false, 0);
  assertEqual(t3.skinImage[0], "a.png", "any mesh of a surface names it");
  assertEqual(t3.skinImage[1], "", "head: its own skin");
});

Deno.test("an IQM of one material is one row, and a one-mesh IQM takes a custom skin's first image", async () => {
  const { writeIqm } = await import("../../support/iqm_writer.ts");
  const name = "progs/__iqm_single_" + (serial++);
  addPack([[name + ".iqm", writeIqm()]]);
  const mod = model_mod.modForName(name + ".iqm", true);
  const hdr = aliasOf(model_mod.modExtradata(mod));
  assertEqual(hdr.surfaces, undefined, "no more surfaces");
  const e = buildEntity(mod);
  e.customSkin = {
    image: "first.png",
    surfaces: new Map([["whatever", "first.png"]]),
    fallback: "",
    upper: -1,
    lower: -1,
  };
  const t = newInstanceTable(2);
  instancesWriteAlias(t, e, hdr, 1, false, 0);
  assertEqual(t.count, 1, "one row");
  assertEqual(t.skinImage[0], "first.png", "the one surface wears it");
});
