// load.ts, known.ts and model_upload.ts: texture loading, filtering,
// subdivision and sky sizes.

import * as THREE from "three";
import {
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertThrows,
} from "../support/assert.ts";
import { makeBrushModel } from "../support/brush_model.ts";
import { glTexFilter } from "../../src/render/shared/texture_filter.ts";
import { handPack } from "../support/hand_pack.ts";
import { pixelsOf, texelsOf } from "../support/model_parts.ts";
import { makeModel, makeQuakeTexture } from "../support/render_fakes.ts";
import type { QuakeTexture } from "../../src/render/definitions.ts";
import type { Model } from "../../src/sim/model/types.ts";
import type { GLPoly } from "../../src/sim/model/types_brush.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const types_mod = {
  ...await import("../../src/sim/model/types.ts"),
  ...await import("../../src/sim/model/types_alias.ts"),
  ...await import("../../src/sim/model/types_brush.ts"),
  ...await import("../../src/sim/model/types_sprite.ts"),
};
const shared_mod = await import("../../src/sim/model/known.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const glquake = await import("../../src/render/definitions.ts");
const { gl_subdivide_size } = await import(
  "../../src/render/frontend/refdef.ts"
);
const gl_texfilter_ns = await import(
  "../../src/render/shared/texture_filter.ts"
);
await import("../../src/render/world_surfaces.ts");
const gl_surf_anim = await import("../../src/render/surface_anim.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
TR_BindClient();
const { cvarFindVar, cvarRegisterVariable, cvarSet, cvarWriteVariables } =
  await import("../../src/console/cvar.ts");
const { gl_texture_anisotropy, vidSetPalette } = await import(
  "../../src/platform/vid_state.ts"
);
const sky_chain = await import("../../src/render/sky_chain.ts");
const gl_warp = await import("../../src/render/frontend/warp.ts");
const { cmdExecuteString } = await import("../../src/console/cmd.ts");
const { srcCommand } = await import("../../src/console/cmd_state.ts");
const { MAX_MOD_KNOWN, ModelCache, readString } = await import(
  "../../src/sim/model/cache.ts"
);
const bspfile = await import("../../src/sim/model/bspfile.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { glCheckAnisotropy, glLoadTexture } = await import(
  "../../src/render/model_upload.ts"
);
const { rTexture, rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
await import("../support/model_bind.ts");

/** A texture without mipmaps that counts its disposals */
class CountedTexture extends THREE.Texture {
  declare _fullbright?: QuakeTexture | null;
  disposals = 0;

  constructor(name: string) {
    super();
    this.name = name;
    this.generateMipmaps = false;
  }

  override dispose(): void {
    this.disposals++;
    super.dispose();
  }
}

Deno.test("model clearing disposes only map-owned texture handles", () => {
  const brush = shared_mod.modFindName("__test_texture_owner.bsp");
  const sprite = shared_mod.modFindName("__test_texture_owner.spr");
  const alias = shared_mod.modFindName("__test_texture_owner.mdl");
  const brushDescriptors = Object.getOwnPropertyDescriptors(brush);
  const spriteDescriptors = Object.getOwnPropertyDescriptors(sprite);
  const aliasDescriptors = Object.getOwnPropertyDescriptors(alias);
  const oldRegistry = glquake._allGameTextures.slice();
  const oldFilterMin = glTexFilter.glFilterMin;
  const oldFilterMax = glTexFilter.glFilterMax;
  const base = new CountedTexture("brush base");
  const fullbright = new CountedTexture("brush fullbright");
  const spriteTexture = new CountedTexture("sprite");
  const solidSky = new CountedTexture("solid sky");
  const alphaSky = new CountedTexture("alpha sky");
  const aliasTexture = new CountedTexture("alias");
  aliasTexture.generateMipmaps = true;
  aliasTexture.minFilter = THREE.NearestFilter; // not what the filtering sets
  const particleTexture = new CountedTexture("particle");
  base._fullbright = fullbright;

  try {
    glquake._allGameTextures.length = 0;
    for (
      const texture of [
        base,
        fullbright,
        spriteTexture,
        aliasTexture,
        particleTexture,
      ]
    ) {
      glquake.glRegisterTexture(texture);
    }

    // the fullbright layer is the base's: one handle names both
    const baseHandle = rTextureAdd(base);
    const solidHandle = rTextureAdd(solidSky);
    const alphaHandle = rTextureAdd(alphaSky);
    const spriteHandle = rTextureAdd(spriteTexture);
    const aliasHandle = rTextureAdd(aliasTexture);

    brush.type = types_mod.mod_brush;
    brush.needload = false;
    const brushTexture = new types_mod.Texture();
    brushTexture.glTexture = baseHandle;
    brush.textures = [brushTexture];
    brush._textures = new Set([baseHandle, solidHandle, alphaHandle]);

    sprite.type = types_mod.mod_sprite;
    sprite.needload = false;
    sprite.cache = { data: new types_mod.MSprite() };
    sprite._textures = new Set([spriteHandle]);

    alias.type = types_mod.mod_alias;
    alias.needload = false;
    alias._textures = new Set([aliasHandle]);

    model_mod.modClearAll();
    for (
      const texture of [base, fullbright, spriteTexture, solidSky, alphaSky]
    ) {
      assertEqual(texture.disposals, 1, `${texture.name} disposal`);
    }
    assertEqual(aliasTexture.disposals, 0, "alias texture retention");
    assertEqual(particleTexture.disposals, 0, "particle texture retention");
    assertEqual(brush.needload, true, "brush reload flag");
    assertEqual(sprite.needload, true, "sprite reload flag");
    assertEqual(alias.needload, false, "alias reload flag");
    assertEqual(brush.textures[0]?.glTexture, -1, "brush texture reference");
    assertEqual(base._fullbright, null, "brush fullbright reference");
    assertEqual(sprite.cache.data, null, "sprite cache reference");
    assertEqual(brush._textures.size, 0, "brush ownership set");
    assertEqual(sprite._textures.size, 0, "sprite ownership set");
    assertEqual(alias._textures.size, 1, "alias ownership set");
    for (const handle of [baseHandle, solidHandle, alphaHandle, spriteHandle]) {
      assertEqual(rTexture(handle), null, `handle ${handle} freed`);
    }
    assertEqual(rTexture(aliasHandle), aliasTexture, "alias handle kept");
    for (const texture of [base, fullbright, spriteTexture]) {
      assertEqual(
        glquake._allGameTextures.includes(texture),
        false,
        `${texture.name} registry removal`,
      );
    }
    assertEqual(
      glquake._allGameTextures.includes(aliasTexture),
      true,
      "alias registry retention",
    );
    assertEqual(
      glquake._allGameTextures.includes(particleTexture),
      true,
      "particle registry retention",
    );

    glTexFilter.glFilterMin = gl_texfilter_ns.GL_LINEAR_MIPMAP_LINEAR;
    glTexFilter.glFilterMax = gl_texfilter_ns.GL_LINEAR;
    glquake.glUpdateTextureFiltering();
    assertEqual(aliasTexture.version > 0, true, "alias filtering update");
    assertEqual(
      aliasTexture.minFilter,
      THREE.LinearMipmapLinearFilter,
      "alias min filter",
    );
    // like gl_draw.c Draw_TextureMode_f, only mipmapped textures change
    assertEqual(
      particleTexture.version,
      0,
      "particle (no mipmaps) left alone",
    );
    assertEqual(base.version, 0, "disposed filtering exclusion");

    model_mod.modClearAll();
    for (
      const texture of [base, fullbright, spriteTexture, solidSky, alphaSky]
    ) {
      assertEqual(texture.disposals, 1, `idempotent ${texture.name} disposal`);
    }
  } finally {
    for (const key of Object.keys(brush)) Reflect.deleteProperty(brush, key);
    for (const key of Object.keys(sprite)) Reflect.deleteProperty(sprite, key);
    for (const key of Object.keys(alias)) Reflect.deleteProperty(alias, key);
    Object.defineProperties(brush, brushDescriptors);
    Object.defineProperties(sprite, spriteDescriptors);
    Object.defineProperties(alias, aliasDescriptors);
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldRegistry,
    );
    glTexFilter.glFilterMin = oldFilterMin;
    glTexFilter.glFilterMax = oldFilterMax;
  }
});

Deno.test("missing textures use the persistent checkerboard", () => {
  model_mod.modInit();
  const fallback = model_mod.rInitTextures();
  const fallbackTexture = fallback.glTexture;
  assertEqual(
    model_mod.rInitTextures(),
    fallback,
    "idempotent fallback descriptor",
  );
  assertEqual(
    fallback.glTexture,
    fallbackTexture,
    "idempotent fallback texture",
  );

  const material = new THREE.MeshBasicMaterial();
  assertEqual(
    gl_surf_anim.rSetAnimatedMaterialDiffuse(
      material,
      rTexture(fallback.glTexture),
    ),
    true,
    "fallback material update",
  );
  assertEqual(material.map, rTexture(fallbackTexture), "renderer fallback map");

  model_mod.modClearAll();
  assertEqual(
    fallback.glTexture,
    fallbackTexture,
    "fallback survives map clearing",
  );
  assertEqual(
    model_mod.rInitTextures(),
    fallback,
    "fallback survives reinitialization",
  );
});

Deno.test("gl_texture_anisotropy is clamped and re-applied to mipmapped textures only", () => {
  const cvar = gl_texture_anisotropy;
  if (cvarFindVar(cvar.name) === null) cvarRegisterVariable(cvar);

  const oldString = cvar.string;
  const oldArchive = cvar.archive;
  cvar.archive = false; // keep the test out of localStorage

  // three counts the uploads asked for (needsUpdate = true) in `version`
  const mipmapped = makeQuakeTexture({ generateMipmaps: true, anisotropy: 4 });
  const flat = makeQuakeTexture({ generateMipmaps: false, anisotropy: 4 });
  glquake.glRegisterTexture(mipmapped);
  glquake.glRegisterTexture(flat);

  try {
    assertEqual(cvar.string, "8", "default, as in Ironwail");

    // No renderer (Deno), so the driver maximum is 1: TexMgr_Anisotropy_f
    // clamps the cvar back and re-filters the mipmapped textures, as a
    // device without the extension does to the default.
    cvarSet(cvar.name, "8");
    glCheckAnisotropy();
    assertEqual(cvar.value, 1, "clamped to the driver maximum");
    assertEqual(mipmapped.anisotropy, 1, "mipmapped texture re-filtered");
    assertEqual(mipmapped.version > 0, true, "mipmapped texture re-uploaded");
    assertEqual(flat.anisotropy, 4, "texture without mipmaps untouched");
    assertEqual(
      flat.version,
      0,
      "texture without mipmaps not re-uploaded",
    );

    cvarSet(cvar.name, "0");
    glCheckAnisotropy();
    assertEqual(cvar.value, 1, "clamped to at least 1");

    // A driver maximum of 16: values within it reach the textures as set.
    cvarSet(cvar.name, "8");
    glCheckAnisotropy(16);
    assertEqual(cvar.value, 8, "value within the maximum kept");
    assertEqual(mipmapped.anisotropy, 8, "mipmapped texture gets 8");
    assertEqual(flat.anisotropy, 4, "texture without mipmaps still untouched");

    cvarSet(cvar.name, "32");
    glCheckAnisotropy(16);
    assertEqual(cvar.value, 16, "clamped to a maximum of 16");
    assertEqual(mipmapped.anisotropy, 16, "mipmapped texture gets 16");

    // Unchanged value: no sweep.
    mipmapped.anisotropy = 2;
    const { version } = mipmapped;
    glCheckAnisotropy();
    assertEqual(mipmapped.version, version, "no sweep without a change");
  } finally {
    glquake.glUnregisterTexture(mipmapped);
    glquake.glUnregisterTexture(flat);
    cvarSet(cvar.name, oldString);
    glCheckAnisotropy();
    cvar.archive = oldArchive;
  }
});

/** A 192 unit square of liquid or sky */
const square = () =>
  makeBrushModel({
    surfaces: [{
      verts: [[-96, -96, 0], [96, -96, 0], [96, 96, 0], [-96, 96, 0]],
      texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    }],
  });

function countPolys(polys: GLPoly | null): number {
  let count = 0;
  for (let poly = polys; poly !== null; poly = poly.next) count++;
  return count;
}

Deno.test("gl_subdivide_size console cvar controls surface subdivision", () => {
  const oldString = gl_subdivide_size.string;
  const registered = cvarFindVar(gl_subdivide_size.name);
  if (registered == null) model_mod.modInit();
  else if (registered !== gl_subdivide_size) {
    throw new Error("gl_subdivide_size name is owned by another cvar");
  }

  try {
    assertEqual(
      cvarFindVar("gl_subdivide_size"),
      gl_subdivide_size,
      "subdivision cvar identity",
    );
    assertEqual(
      gl_subdivide_size.archive,
      true,
      "subdivision archive flag",
    );

    const model = square();
    cmdExecuteString('gl_subdivide_size "128"', srcCommand);
    const coarse = gl_warp.glSubdivideSurface(model, 0);
    assertEqual(countPolys(coarse), 4, "128-unit subdivision count");

    cmdExecuteString('gl_subdivide_size "64"', srcCommand);
    const fine = gl_warp.glSubdivideSurface(model, 0);
    assertEqual(countPolys(fine), 16, "64-unit subdivision count");
    assertEqual(
      gl_subdivide_size.value,
      64,
      "console subdivision value",
    );
    if (cvarWriteVariables().includes('gl_subdivide_size "64"\n') === false) {
      throw new Error("archived subdivision cvar was not written");
    }
  } finally {
    cvarSet("gl_subdivide_size", oldString);
  }
});

Deno.test("a sky face gets one polygon however small gl_subdivide_size is", () => {
  const oldString = gl_subdivide_size.string;
  try {
    const model = square();
    cmdExecuteString('gl_subdivide_size "64"', srcCommand);
    const water = gl_warp.glSubdivideSurface(model, 0);
    assertEqual(countPolys(water), 16, "a liquid face is cut");

    const sky = gl_warp.glPolyForUnlitSurface(model, 0);
    assertEqual(countPolys(sky), 1, "a sky face is not");
    assertExists(sky);
    assertEqual(sky.numverts, 4, "with the face's own vertices");
    assertEqual(sky.verts[2 * 7], 96, "in edge order");
    assertEqual(sky.verts[2 * 7 + 3], 96, "and the texinfo's s");
  } finally {
    cvarSet("gl_subdivide_size", oldString);
  }
});

// model_upload.ts rInitSky hands the sky texture's size and name to warp.ts
// rInitSky (QuakeSpasm Sky_LoadTexture), which splits it at any size and
// returns null when it is too small to split.
function buildBsp(lumps: Uint8Array[]): Uint8Array {
  const header = 4 + bspfile.HEADER_LUMPS * 8;
  let size = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    size += (lumps[i] !== undefined) ? (lumps[i].length + 3) & ~3 : 0;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, bspfile.BSPVERSION, true);

  let ofs = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    const lump = lumps[i];
    const len = lump !== undefined ? lump.length : 0;
    view.setInt32(4 + i * 8, len > 0 ? ofs : 0, true);
    view.setInt32(4 + i * 8 + 4, len, true);
    if (len > 0) {
      bytes.set(lump, ofs);
      ofs += (len + 3) & ~3;
    }
  }

  return bytes;
}

function lump(size: number, fill: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
}

// One empty leaf and one miptex named sky1 of the given size.
function skyBsp(width: number, height: number): Uint8Array {
  const pixels = Math.floor(width * height / 64 * 85);
  const lumps: Uint8Array[] = [];
  lumps[bspfile.LUMP_PLANES] = lump(20, (v) => v.setFloat32(0, 1, true));
  lumps[bspfile.LUMP_LEAFS] = lump(2 * 28, (v) => {
    v.setInt32(0, bspfile.CONTENTS_SOLID, true);
    v.setInt32(4, -1, true);
    v.setInt32(28, bspfile.CONTENTS_EMPTY, true);
    v.setInt32(32, -1, true);
  });
  lumps[bspfile.LUMP_NODES] = lump(24, (v) => {
    v.setUint16(4, 0xffff, true);
    v.setUint16(6, 0xfffe, true);
  });
  lumps[bspfile.LUMP_CLIPNODES] = lump(8, (v) => {
    v.setUint16(4, 0xffff, true);
    v.setUint16(6, 0xfffe, true);
  });
  lumps[bspfile.LUMP_MODELS] = lump(64, (v) => {
    for (let j = 0; j < 3; j++) {
      v.setFloat32(j * 4, -64, true);
      v.setFloat32(12 + j * 4, 64, true);
    }

    v.setInt32(52, 1, true); // visleafs
  });
  // dmiptexlump_t: nummiptex, dataofs[ 1 ], then miptex_t and its pixels
  lumps[bspfile.LUMP_TEXTURES] = lump(8 + 40 + pixels, (v) => {
    v.setInt32(0, 1, true);
    v.setInt32(4, 8, true);
    const name = "sky1";
    for (let i = 0; i < name.length; i++) {
      v.setUint8(8 + i, name.charCodeAt(i));
    }
    v.setUint32(8 + 16, width, true);
    v.setUint32(8 + 20, height, true);
    v.setUint32(8 + 24, 40, true);
  });
  return buildBsp(lumps);
}

function loadSkyBsp(name: string, width: number, height: number): Model {
  const bytes = skyBsp(width, height);
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return model_mod.modForName(name, true);
}

/** The textures of the sky's materials, made anew as after a map load. */
function skyMaps() {
  sky_chain.rDisposeSkyMaterials();
  sky_chain.rEnsureSkyMaterials();
  assertExists(sky_chain.solidSkyMaterial);
  const solid = sky_chain.solidSkyMaterial.map;
  const alpha = sky_chain.alphaSkyMaterial?.map ?? null;
  sky_chain.rDisposeSkyMaterials();
  return { solid, alpha };
}

Deno.test("a sky texture of another size is split at its own size", () => {
  loadSkyBsp("maps/__sky_wide.bsp", 512, 64);
  const { solid, alpha } = skyMaps();
  if (solid === null || alpha === null) {
    throw new Error("no sky textures");
  }
  assertEqual(
    pixelsOf(solid).width,
    256,
    "solid layer is the right half",
  );
  assertEqual(
    pixelsOf(solid).height,
    64,
    "solid layer height",
  );
  assertEqual(
    pixelsOf(alpha).width,
    256,
    "alpha layer is the left half",
  );
});

Deno.test("a sky texture too small to split loads no sky", () => {
  loadSkyBsp("maps/__sky_ok.bsp", 256, 128);
  const { solid: okSolid, alpha: okAlpha } = skyMaps();
  if (okSolid === null || okAlpha === null) {
    throw new Error("the 256 x 128 sky did not load");
  }
  let freed = 0;
  okSolid.addEventListener("dispose", () => freed++);
  okAlpha.addEventListener("dispose", () => freed++);

  model_mod.modClearAll(); // as hostClearMemory does before each map
  assertEqual(freed, 2, "the last map's sky is freed");
  loadSkyBsp("maps/__sky_tiny.bsp", 1, 16);
  const none = skyMaps();
  assertEqual(none.solid, null, "no solid sky");
  assertEqual(none.alpha, null, "no alpha sky");
});

// TEX-2: GL_Upload8 copies d8to24table[ p ] for every texel, so an
// alpha texture's index 255 keeps the palette RGB and has alpha 0, while a
// solid texture keeps index 255 opaque.
Deno.test("GL_LoadTexture keeps index 255 colour with alpha 0 for alpha textures only", () => {
  const palette = new Uint8Array(768);
  palette.fill(40);
  palette[765] = 159;
  palette[766] = 91;
  palette[767] = 83;
  vidSetPalette(palette);

  const data = new Uint8Array([255, 3]);
  const alphaTex = glLoadTexture("tex2_alpha", 2, 1, data, false, true, false);
  const solidTex = glLoadTexture("tex2_solid", 2, 1, data, false, false, false);

  const alphaData = texelsOf(alphaTex);
  const solidData = texelsOf(solidTex);
  assertEqual(alphaData[0], 159, "alpha texture 255 red");
  assertEqual(alphaData[1], 91, "alpha texture 255 green");
  assertEqual(alphaData[2], 83, "alpha texture 255 blue");
  assertEqual(alphaData[3], 0, "alpha texture 255 alpha");
  assertEqual(alphaData[7], 255, "alpha texture other texel alpha");
  assertEqual(solidData[0], 159, "solid texture 255 red");
  assertEqual(solidData[3], 255, "solid texture 255 is opaque");
});

// Synthetic BSP29 builder

const SIZEOF_DPLANE = 20;

const SIZEOF_DNODE = 24;

const SIZEOF_DLEAF = 28;

const SIZEOF_DCLIPNODE = 8;

const SIZEOF_DMODEL = 64;

function planesLump(count: number): Uint8Array {
  const out = new Uint8Array(count * SIZEOF_DPLANE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    view.setFloat32(i * SIZEOF_DPLANE + (i % 3) * 4, 1, true); // axial normal
    view.setInt32(i * SIZEOF_DPLANE + 16, i % 3, true); // PLANE_X/Y/Z
  }

  return out;
}

// A node or clipnode, its children as raw uint16 values
type NodeRecord = [planenum: number, child0: number, child1: number];

function nodesLump(nodes: NodeRecord[]): Uint8Array {
  const out = new Uint8Array(nodes.length * SIZEOF_DNODE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < nodes.length; i++) {
    view.setInt32(i * SIZEOF_DNODE, nodes[i][0], true);
    view.setUint16(i * SIZEOF_DNODE + 4, nodes[i][1], true);
    view.setUint16(i * SIZEOF_DNODE + 6, nodes[i][2], true);
  }

  return out;
}

// leaf 0 is solid, the rest empty; no vis, no marksurfaces
function leafsLump(count: number): Uint8Array {
  const out = new Uint8Array(count * SIZEOF_DLEAF);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    view.setInt32(i * SIZEOF_DLEAF, i === 0 ? -2 : -1, true); // CONTENTS_SOLID / EMPTY
    view.setInt32(i * SIZEOF_DLEAF + 4, -1, true); // visofs: none
  }

  return out;
}

function clipnodesLump(clipnodes: NodeRecord[]): Uint8Array {
  const out = new Uint8Array(clipnodes.length * SIZEOF_DCLIPNODE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < clipnodes.length; i++) {
    view.setInt32(i * SIZEOF_DCLIPNODE, clipnodes[i][0], true);
    view.setUint16(i * SIZEOF_DCLIPNODE + 4, clipnodes[i][1], true);
    view.setUint16(i * SIZEOF_DCLIPNODE + 6, clipnodes[i][2], true);
  }

  return out;
}

function modelsLump(visleafs: number): Uint8Array {
  const out = new Uint8Array(SIZEOF_DMODEL);
  const view = new DataView(out.buffer);
  for (let j = 0; j < 3; j++) {
    view.setFloat32(j * 4, -64, true);
    view.setFloat32(12 + j * 4, 64, true);
  }

  view.setInt32(52, visleafs, true);
  return out;
}

// A raw dataofs, or a miptex placed after the directory. payload is how many
// pixel bytes to store.
type MiptexEntry =
  | { ofs: number }
  | { width: number; height: number; payload: number };

function textureLump(nummiptex: number, entries: MiptexEntry[]): Uint8Array {
  const dirSize = 4 + nummiptex * 4;
  let size = dirSize;
  for (const e of entries) {
    if (!("ofs" in e)) size += 40 + e.payload;
  }

  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setInt32(0, nummiptex, true);
  let ofs = dirSize;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if ("ofs" in e) {
      view.setInt32(4 + i * 4, e.ofs, true);
      continue;
    }

    view.setInt32(4 + i * 4, ofs, true);
    const name = "tex" + i;
    for (let c = 0; c < name.length; c++) out[ofs + c] = name.charCodeAt(c);
    view.setUint32(ofs + 16, e.width, true);
    view.setUint32(ofs + 20, e.height, true);
    for (let p = 0; p < e.payload; p++) out[ofs + 40 + p] = 7;
    ofs += 40 + e.payload;
  }

  return out;
}

let pakSerial = 0;

// Puts the BSP in a one-file pack at the front of the search path and loads it.
function loadBsp(bytes: Uint8Array): Model {
  const name = "maps/__ironwail_fix_" + (pakSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return model_mod.modForName(name, true);
}

function minimalLumps(numleafs: number): Uint8Array[] {
  const lumps: Uint8Array[] = [];
  lumps[bspfile.LUMP_PLANES] = planesLump(3);
  lumps[bspfile.LUMP_LEAFS] = leafsLump(numleafs);
  lumps[bspfile.LUMP_NODES] = nodesLump([[0, 0xffff, 0xfffe]]); // leaf 0, leaf 1
  lumps[bspfile.LUMP_CLIPNODES] = clipnodesLump([[0, 0xffff, 0xfffe]]); // -1, -2
  lumps[bspfile.LUMP_MODELS] = modelsLump(numleafs - 1);
  return lumps;
}

// 1. modDecompressVis on truncated data

Deno.test("Mod_DecompressVis stops at the end of truncated vis data", () => {
  const model = makeModel({ numleafs: 64, name: "trunc", viswarn: false });

  // dirty the shared row so stale bits would show
  shared_mod.modDecompressVis(null, 0, model);

  // a zero run whose count byte is missing (lump ends after the 0)
  let row = shared_mod.modDecompressVis(
    new Uint8Array([0xaa, 0x00]),
    0,
    model,
  );
  assertEqual(row[0], 0xaa, "literal byte before the cut");
  for (let i = 1; i < 8; i++) {
    assertEqual(row[i], 0, `byte ${i} after a cut-off run`);
  }
  assertEqual(model.viswarn, true, "warned once");

  // literal bytes that stop short of the row
  shared_mod.modDecompressVis(null, 0, model);
  row = shared_mod.modDecompressVis(
    new Uint8Array([0x01, 0x02, 0x03]),
    1,
    model,
  );
  assertEqual(row[0], 0x02, "first literal");
  assertEqual(row[1], 0x03, "second literal");
  for (let i = 2; i < 8; i++) {
    assertEqual(row[i], 0, `byte ${i} past the data`);
  }

  // an offset already past the end of the data
  shared_mod.modDecompressVis(null, 0, model);
  row = shared_mod.modDecompressVis(new Uint8Array(4), 100, model);
  for (let i = 0; i < 8; i++) {
    assertEqual(row[i], 0, `byte ${i} for an offset past the data`);
  }
});

Deno.test("Mod_DecompressVis clamps a zero run that overruns the row", () => {
  // fill a longer row with 0xff so a write past this model's row would show
  shared_mod.modDecompressVis(
    null,
    0,
    makeModel({ numleafs: 64, name: "wide", viswarn: false }),
  );

  const model = makeModel({ numleafs: 16, name: "overrun", viswarn: false });
  const row = shared_mod.modDecompressVis(
    new Uint8Array([0x00, 0xff, 0x55]),
    0,
    model,
  );
  assertEqual(row[0], 0, "first byte");
  assertEqual(row[1], 0, "second byte");
  for (let i = 2; i < 8; i++) {
    assertEqual(row[i], 0xff, `byte ${i} past the row left alone`);
  }
  assertEqual(model.viswarn, true, "overrun warned");

  // a well-formed row decompresses as before
  const ok = makeModel({ numleafs: 32, name: "ok", viswarn: false });
  const r2 = shared_mod.modDecompressVis(
    new Uint8Array([0x81, 0x00, 0x02, 0x42]),
    0,
    ok,
  );
  assertEqual(r2[0], 0x81, "literal");
  assertEqual(r2[1], 0, "run 1");
  assertEqual(r2[2], 0, "run 2");
  assertEqual(r2[3], 0x42, "literal after run");
  assertEqual(ok.viswarn, false, "no warning for good data");
});

// 3. PVS rows sized from the model's leaf count

Deno.test("PVS rows fit maps with more than 8192 leafs", () => {
  const numleafs = 9001;
  const mod = loadBsp(buildBsp(minimalLumps(numleafs)));
  assertEqual(mod.numleafs, numleafs - 1, "visleafs");
  const bytes = (mod.numleafs + 7) >> 3;

  const novis = shared_mod.modLeafPVS(0, mod);
  if (novis.length < bytes) {
    throw new Error(`mod_novis holds ${novis.length} bytes, needs ${bytes}`);
  }
  assertEqual(novis[bytes - 1], 0xff, "mod_novis last byte");

  const pvs = shared_mod.modLeafPVS(numleafs - 1, mod);
  if (pvs.length < bytes) {
    throw new Error(`decompressed holds ${pvs.length} bytes, needs ${bytes}`);
  }
  assertEqual(pvs[bytes - 1], 0xff, "no-vis leaf: last byte visible");

  // the same row object is reused: no allocation per call
  assertEqual(shared_mod.modLeafPVS(1, mod), pvs, "row reused");
});

Deno.test("Mod_LoadLeafs rejects more than MAX_MAP_LEAFS leafs", () => {
  assertEqual(bspfile.MAX_MAP_LEAFS, 32767, "QuakeSpasm BSP29 limit");
  assertThrows(
    () => loadBsp(buildBsp(minimalLumps(bspfile.MAX_MAP_LEAFS + 1))),
    /^Host_Error: Mod_LoadLeafs: \d+ leafs exceeds limit/,
    "leaf limit",
  );
});

// 2. Unsigned node and clipnode children, clipnode planenum, texture lump

Deno.test("node children are read unsigned", () => {
  // 32770 nodes: the root's front child is node 32769, which a signed
  // short read would take for a leaf.
  const count = 32770;
  const nodes = new Array<NodeRecord>(count);
  for (let i = 0; i < count; i++) nodes[i] = [0, 0xffff, 0xffff];
  nodes[0] = [0, 32769, 0xfffe]; // node 32769, leaf 1
  nodes[32769] = [1, 0xfffd, 0x9000]; // leaf 2; 65535-0x9000 is no leaf
  const lumps = minimalLumps(4);
  lumps[bspfile.LUMP_NODES] = nodesLump(nodes);

  const mod = loadBsp(buildBsp(lumps));
  assertExists(mod.nodes);
  const { children, parent } = mod.nodes;
  assertEqual(children[0], 32769, "node index past 32767");
  assertEqual(children[1], ~1, "leaf 1");
  assertEqual(children[32769 * 2], ~2, "leaf 2");
  assertEqual(
    children[32769 * 2 + 1],
    ~0,
    "bad leaf index maps to the solid leaf",
  );
  assertEqual(parent[32769], 0, "parent set through the far child");

  // hull 0 keeps the node index rather than wrapping it
  assertEqual(mod.hulls[0].tree?.child0[0], 32769, "hull 0 child");
});

Deno.test("clipnode children are read unsigned", () => {
  const count = 32771;
  const clipnodes = new Array<NodeRecord>(count);
  for (let i = 0; i < count; i++) clipnodes[i] = [0, 0xffff, 0xfffe];
  clipnodes[0] = [0, 32770, 0xfff2]; // clipnode 32770, CONTENTS_SKY (-14)
  const lumps = minimalLumps(2);
  lumps[bspfile.LUMP_CLIPNODES] = clipnodesLump(clipnodes);

  const mod = loadBsp(buildBsp(lumps));
  const { tree } = mod.hulls[1];
  assertExists(tree);
  const { child0, child1 } = tree;
  assertEqual(child0[0], 32770, "clipnode index past 32767");
  assertEqual(child1[0], -14, "contents stay negative");
  assertEqual(child0[1], -1, "CONTENTS_EMPTY");
  assertEqual(child1[1], -2, "CONTENTS_SOLID");
});

Deno.test("clipnode planenum is bounds checked", () => {
  for (const planenum of [3, -1]) {
    const lumps = minimalLumps(2);
    lumps[bspfile.LUMP_CLIPNODES] = clipnodesLump([[planenum, 0xffff, 0xffff]]);
    assertThrows(
      () => loadBsp(buildBsp(lumps)),
      /^Host_Error: Mod_LoadClipnodes: planenum out of bounds/,
      `planenum ${planenum}`,
    );
  }
});

Deno.test("node planenum is bounds checked", () => {
  for (const planenum of [3, -1]) {
    const lumps = minimalLumps(2);
    lumps[bspfile.LUMP_NODES] = nodesLump([[planenum, 0xffff, 0xfffe]]);
    assertThrows(
      () => loadBsp(buildBsp(lumps)),
      /^Host_Error: Mod_LoadNodes: planenum out of bounds/,
      `planenum ${planenum}`,
    );
  }
});

Deno.test("a marksurface past the last surface is a Host_Error", () => {
  const lumps = minimalLumps(2);
  const marks = new Uint8Array(2);
  new DataView(marks.buffer).setUint16(0, 3, true); // no surface 3
  lumps[bspfile.LUMP_MARKSURFACES] = marks;
  assertThrows(
    () => loadBsp(buildBsp(lumps)),
    /^Host_Error: Mod_ParseMarksurfaces: bad surface number/,
    "marksurface",
  );
});

Deno.test("texture lump rejects a miptex count that overruns the lump", () => {
  const lumps = minimalLumps(2);
  const counted = new Uint8Array(8); // room for one offset, claims 1000
  new DataView(counted.buffer).setInt32(0, 1000, true);
  lumps[bspfile.LUMP_TEXTURES] = counted;
  assertThrows(() => loadBsp(buildBsp(lumps)), /bad miptex count/, "nummiptex");

  const tiny = minimalLumps(2);
  tiny[bspfile.LUMP_TEXTURES] = new Uint8Array(2);
  assertThrows(() => loadBsp(buildBsp(tiny)), /funny lump size/, "short lump");
});

Deno.test("texture lump skips bad offsets and clamps pixels to the lump", () => {
  const lumps = minimalLumps(2);
  lumps[bspfile.LUMP_TEXTURES] = textureLump(5, [
    { ofs: 1 << 20 }, // far past the lump
    { ofs: -8 }, // negative
    { ofs: -1 }, // "no texture", as in the C
    { width: 16, height: 16, payload: 100 }, // pixels run past the lump
    { width: 0, height: 16, payload: 0 }, // zero sized
  ]);

  const mod = loadBsp(buildBsp(lumps));
  assertEqual(mod.numtextures, 5, "numtextures");
  assertExists(mod.textures);
  assertEqual(mod.textures[0], null, "offset past the lump");
  assertEqual(mod.textures[1], null, "negative offset");
  assertEqual(mod.textures[2], null, "-1 offset");
  assertEqual(mod.textures[4], null, "zero sized");

  const tx = mod.textures[3];
  assertExists(tx);
  assertExists(tx.pixels);
  assertEqual(tx.width, 16, "truncated texture width");
  assertEqual(tx.pixels.length, 16 * 16 * 85 / 64, "full mip chain allocated");
  // the copy stops at the end of the lump, 140 bytes in (its 100 pixel
  // bytes and the next miptex header)
  assertEqual(tx.pixels[139], 0, "last byte in the lump");
  assertEqual(tx.pixels[140], 0, "first byte past the lump");
  assertEqual(tx.pixels[0], 7, "copied pixel");
  assertEqual(tx.pixels[tx.pixels.length - 1], 0, "pixel past the lump left 0");
});

Deno.test("a miptex too large to draw is skipped before its pixels are allocated", () => {
  const lumps = minimalLumps(2);
  lumps[bspfile.LUMP_TEXTURES] = textureLump(3, [
    { width: 16384, height: 16384, payload: 0 }, // about 356 MB of mips
    { width: 16, height: 0x10000, payload: 0 },
    { width: 8192, height: 16, payload: 0 }, // the largest side kept
  ]);

  const mod = loadBsp(buildBsp(lumps));
  assertExists(mod.textures);
  assertEqual(mod.textures[0], null, "16384 x 16384");
  assertEqual(mod.textures[1], null, "16 x 65536");
  assertEqual(mod.textures[2]?.width, 8192, "8192 x 16 loads");
});

Deno.test("ModelCache.findName returns one slot per name, up to MAX_MOD_KNOWN", () => {
  const cache = new ModelCache();

  assertThrows(
    () => cache.findName(""),
    /Mod_ForName: NULL name/,
    "empty name throws",
  );

  const slots: Model[] = [];
  for (let i = 0; i < MAX_MOD_KNOWN; i++) {
    slots.push(cache.findName(`progs/slot_${i}.mdl`));
  }
  assertEqual(cache.state.modNumKnown, MAX_MOD_KNOWN, "every slot taken");

  // clearAll keeps the names
  cache.clearAll();
  for (let i = 0; i < MAX_MOD_KNOWN; i++) {
    assertEqual(cache.findName(`progs/slot_${i}.mdl`), slots[i], `name ${i}`);
  }
  assertEqual(cache.state.modNumKnown, MAX_MOD_KNOWN, "no slot added");

  assertThrows(
    () => cache.findName("progs/overflow.mdl"),
    /mod_numknown == MAX_MOD_KNOWN/,
    "one name too many",
  );
});

Deno.test("ModelCache.clearAll drops a map's data and keeps alias models", () => {
  const cache = new ModelCache();
  const world = cache.findName("maps/clear.bsp");
  world.type = types_mod.mod_brush;
  world.needload = false;
  world.surfaces = new types_mod.SurfaceTable(0, false);
  const alias = cache.findName("progs/clear.mdl");
  alias.type = types_mod.mod_alias;
  alias.needload = false;

  cache.clearAll();
  const next = cache.findName("maps/clear.bsp");
  assertEqual(next.surfaces, null, "the slot holds no map");
  assertEqual(next.needload, true, "and loads again");
  assertEqual(cache.known.includes(world), false, "the old one is let go");
  assertEqual(world.surfaces?.length, 0, "whole for whoever still holds it");
  assertEqual(cache.findName("progs/clear.mdl"), alias, "alias kept");
  assertEqual(alias.needload, false, "alias still loaded");
});

Deno.test("ModelCache loads a model again after a failed load or when needload is set", () => {
  let loads = 0;
  let damaged = true;
  const cache = new ModelCache({
    loaders: {
      loadFile: () => {
        const buf = new ArrayBuffer(8);
        new DataView(buf).setInt32(0, types_mod.IDPOLYHEADER, true);
        return buf;
      },
      loadAlias: (mod) => {
        loads++;
        if (damaged === true) throw new Error("Host_Error: truncated");
        mod.type = types_mod.mod_alias;
        mod.cache.data = new types_mod.AliasHdr();
      },
    },
  });

  const mod = cache.findName("progs/test.mdl");
  assertThrows(() => cache.loadModel(mod, true), /truncated/, "damaged file");
  assertEqual(mod.needload, true, "a failed load doesn't count as loaded");

  damaged = false;
  const first = cache.extraData(mod);
  assertEqual(loads, 2, "tried again");
  assertEqual(mod.needload, false, "loaded");
  assertEqual(cache.extraData(mod), first, "cached");
  assertEqual(loads, 2, "a cached model isn't loaded again");

  mod.needload = true;
  assertEqual(cache.extraData(mod) !== first, true, "needload replaces it");
  assertEqual(loads, 3, "needload loads it again");
});

Deno.test("ModelCache.pointInLeaf walks the BSP nodes to a leaf's number", () => {
  const cache = new ModelCache();
  assertThrows(
    () => cache.pointInLeaf([0, 0, 0], null),
    /Mod_PointInLeaf: bad model/,
    "null model throws",
  );

  assertThrows(
    () => cache.pointInLeaf([0, 0, 0], new types_mod.Model()),
    /Mod_PointInLeaf: bad model/,
    "model without nodes throws",
  );

  const mod = makeBrushModel({
    root: {
      plane: { normal: [1, 0, 0], dist: 10 },
      children: [{ contents: bspfile.CONTENTS_EMPTY }, {
        plane: { normal: [0, 1, 0] },
        children: [
          { contents: bspfile.CONTENTS_WATER },
          { contents: bspfile.CONTENTS_SOLID },
        ],
      }],
    },
  });

  assertEqual(cache.pointInLeaf([15, 0, 0], mod), 1, "x > 10 -> front");
  assertEqual(
    cache.pointInLeaf([10, 5, 0], mod),
    2,
    "x == 10 goes back, y > 0 -> backPosY",
  );
  assertEqual(
    cache.pointInLeaf([-5, -1, 42], mod),
    3,
    "x < 10, y < 0 -> backNegY",
  );
});

Deno.test("ModelCache.loadModel rejects truncated buffers, and readString stays in them", () => {
  const files = new Map<string, ArrayBuffer>();
  files.set("progs/tiny0.mdl", new ArrayBuffer(0));
  files.set("progs/tiny3.mdl", new ArrayBuffer(3));

  const cache = new ModelCache({
    loaders: { loadFile: (name) => files.get(name) ?? null },
  });

  // Truncated (< 4 bytes) buffers fail cleanly instead of throwing RangeError
  for (const name of ["progs/tiny0.mdl", "progs/tiny3.mdl"]) {
    const mod = cache.findName(name);
    assertEqual(
      cache.loadModel(mod, false),
      null,
      `${name} crash=false -> null`,
    );
    assertEqual(mod.needload, true, `${name} stays needload after null`);
    assertThrows(
      () => cache.loadModel(mod, true),
      /Host_Error: Mod_LoadModel: .* is truncated/,
      `${name} crash=true throws Host_Error`,
    );
  }

  // readString bounds clamping and NUL termination
  const bytes = new Uint8Array([0x71, 0x75, 0x61, 0x6b, 0x65, 0x00, 0x21]);
  assertEqual(readString(bytes, 0, 16), "quake", "stops at NUL");
  assertEqual(readString(bytes, 2, 2), "ak", "stops at maxLen");
  assertEqual(readString(bytes, 6, 10), "!", "clamps to buffer end");
  assertEqual(readString(bytes, 100, 10), "", "offset past end returns empty");
});

Deno.test("ModelCache.decompressVis guards negative inOffset and BSP loadLeafs treats visofs < 0 as none", () => {
  const warnings: string[] = [];
  const cache = new ModelCache({ printf: (msg) => warnings.push(msg) });
  const model = new types_mod.Model();
  model.name = "maps/neg_vis.bsp";
  model.numleafs = 32;

  // Fill buffer with 0xff first so stale bytes would show
  cache.decompressVis(null, 0, model);
  const row = cache.decompressVis(new Uint8Array([0x55, 0xaa]), -5, model);
  for (let i = 0; i < 4; i++) {
    assertEqual(row[i], 0, `negative inOffset zero-fills byte ${i}`);
  }
  assertEqual(model.viswarn, true, "negative inOffset warned once");
  assertEqual(warnings.length, 1, "single warning emitted");

  // BSP leaf with negative visofs < -1 has no row
  const lumps = minimalLumps(2);
  const leafView = new DataView(lumps[bspfile.LUMP_LEAFS].buffer);
  leafView.setInt32(28 + 4, -42, true); // leaf 1 visofs = -42
  lumps[bspfile.LUMP_VISIBILITY] = new Uint8Array([0xff]);
  const bsp = loadBsp(buildBsp(lumps));
  assertEqual(bsp.leafs?.visofs[1], -1, "visofs < 0 -> no vis");
});

Deno.test("a cut can leave a piece of 61 vertices: a Host_Error, not a Sys_Error", () => {
  // 59 vertices of a convex 60-gon on one side of the cut at x = 256
  const verts = [];
  for (let i = 0; i < 59; i++) {
    const x = (i * 100) / 58;
    verts.push([x, (x * x) / 100, 0]);
  }
  verts.push([400, 1600, 0]);
  const model = makeBrushModel({
    surfaces: [{
      verts,
      texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    }],
  });
  let error: unknown = null;
  try {
    gl_warp.glSubdivideSurface(model, 0);
  } catch (e) {
    error = e;
  }
  assertEqual(error !== null, true, "stopped");
  assertInstanceOf(error, Error);
  assertEqual(
    error.constructor.name,
    "HostError",
    "a Host_Error: " + error,
  );
});
