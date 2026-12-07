// model.ts, mod_shared.ts and gl_model_upload.ts: texture loading, filtering,
// subdivision and sky sizes.
import { assertEqual, assertThrows } from "./support/assert.js";
import { gl_texfilter } from "../src/core/gl_texfilter_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const types_mod = await import("../src/core/model/mod_types.ts");
const shared_mod = await import("../src/core/model/mod_shared.ts");
const model_mod = await import("../src/core/model/model.ts");
const glquake = await import("../src/render/glquake.ts");
await import("../src/render/gl_rsurf.ts");
const gl_surf_anim = await import("../src/render/gl_surf_anim.ts");
const THREE = await import("three");
const { TR_BindClient } = await import("./support/render_bind.js");
TR_BindClient();
const { Cvar_FindVar, Cvar_RegisterVariable, Cvar_Set, Cvar_WriteVariables } =
  await import("../src/core/console/cvar.ts");
const { VID_SetPalette } = await import(
  "../src/platform/browser/vid.ts"
);
const gl_warp = await import("../src/render/gl_warp.ts");
const { Cmd_ExecuteString, src_command } = await import(
  "../src/core/console/cmd.ts"
);
const { createModelState, model_state } = await import(
  "../src/core/model/model_state.ts"
);
const { MAX_MOD_KNOWN, ModelCache, readString } = await import(
  "../src/core/model/model_cache.ts"
);
const bspfile = await import("../src/core/bspfile.ts");
const { COM_AddPack } = await import("../src/core/pak/pak.ts");
const { GL_LoadTexture } = await import("../src/render/gl_model_upload.ts");

function makeTexture(name) {
  return {
    name: name,
    disposals: 0,
    generateMipmaps: false,
    needsUpdate: false,
    dispose() {
      this.disposals++;
    },
  };
}

Deno.test("model clearing disposes only map-owned Three textures", () => {
  const brush = shared_mod.Mod_FindName("__test_texture_owner.bsp");
  const sprite = shared_mod.Mod_FindName("__test_texture_owner.spr");
  const alias = shared_mod.Mod_FindName("__test_texture_owner.mdl");
  const brushDescriptors = Object.getOwnPropertyDescriptors(brush);
  const spriteDescriptors = Object.getOwnPropertyDescriptors(sprite);
  const aliasDescriptors = Object.getOwnPropertyDescriptors(alias);
  const oldRegistry = glquake._allGameTextures.slice();
  const oldFilterMin = gl_texfilter.gl_filter_min;
  const oldFilterMax = gl_texfilter.gl_filter_max;
  const base = makeTexture("brush base");
  const fullbright = makeTexture("brush fullbright");
  const spriteTexture = makeTexture("sprite");
  const solidSky = makeTexture("solid sky");
  const alphaSky = makeTexture("alpha sky");
  const aliasTexture = makeTexture("alias");
  aliasTexture.generateMipmaps = true;
  const particleTexture = makeTexture("particle");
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
      glquake.GL_RegisterTexture(texture);
    }

    brush.type = types_mod.mod_brush;
    brush.needload = false;
    brush.textures = [{ gl_texture: base }];
    brush._threeTextures = new Set([base, fullbright, solidSky, alphaSky]);

    sprite.type = types_mod.mod_sprite;
    sprite.needload = false;
    sprite.cache = { data: { texture: spriteTexture } };
    sprite._threeTextures = new Set([spriteTexture]);

    alias.type = types_mod.mod_alias;
    alias.needload = false;
    alias._threeTextures = new Set([aliasTexture]);

    model_mod.Mod_ClearAll();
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
    assertEqual(brush.textures[0].gl_texture, null, "brush texture reference");
    assertEqual(base._fullbright, null, "brush fullbright reference");
    assertEqual(sprite.cache.data, null, "sprite cache reference");
    assertEqual(brush._threeTextures.size, 0, "brush ownership set");
    assertEqual(sprite._threeTextures.size, 0, "sprite ownership set");
    assertEqual(alias._threeTextures.size, 1, "alias ownership set");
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

    gl_texfilter.gl_filter_min = glquake.GL_LINEAR_MIPMAP_LINEAR;
    gl_texfilter.gl_filter_max = glquake.GL_LINEAR;
    glquake.GL_UpdateTextureFiltering();
    assertEqual(aliasTexture.needsUpdate, true, "alias filtering update");
    assertEqual(
      aliasTexture.minFilter,
      THREE.LinearMipmapLinearFilter,
      "alias min filter",
    );
    // like gl_draw.c Draw_TextureMode_f, only mipmapped textures change
    assertEqual(
      particleTexture.needsUpdate,
      false,
      "particle (no mipmaps) left alone",
    );
    assertEqual(base.needsUpdate, false, "disposed filtering exclusion");

    model_mod.Mod_ClearAll();
    for (
      const texture of [base, fullbright, spriteTexture, solidSky, alphaSky]
    ) {
      assertEqual(texture.disposals, 1, `idempotent ${texture.name} disposal`);
    }
  } finally {
    for (const key of Object.keys(brush)) delete brush[key];
    for (const key of Object.keys(sprite)) delete sprite[key];
    for (const key of Object.keys(alias)) delete alias[key];
    Object.defineProperties(brush, brushDescriptors);
    Object.defineProperties(sprite, spriteDescriptors);
    Object.defineProperties(alias, aliasDescriptors);
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldRegistry,
    );
    gl_texfilter.gl_filter_min = oldFilterMin;
    gl_texfilter.gl_filter_max = oldFilterMax;
  }
});

Deno.test("missing textures use the persistent checkerboard", () => {
  model_mod.Mod_Init();
  const fallback = model_mod.R_InitTextures();
  const fallbackTexture = fallback.gl_texture;
  assertEqual(
    model_mod.R_InitTextures(),
    fallback,
    "idempotent fallback descriptor",
  );
  assertEqual(
    fallback.gl_texture,
    fallbackTexture,
    "idempotent fallback texture",
  );

  const material = { map: null, needsUpdate: false };
  assertEqual(
    gl_surf_anim.R_UpdateAnimatedMaterial(material, fallback, 0),
    true,
    "fallback material update",
  );
  assertEqual(material.map, fallbackTexture, "renderer fallback map");

  model_mod.Mod_ClearAll();
  assertEqual(
    fallback.gl_texture,
    fallbackTexture,
    "fallback survives map clearing",
  );
  assertEqual(
    model_mod.R_InitTextures(),
    fallback,
    "fallback survives reinitialization",
  );
});

Deno.test("gl_texture_anisotropy is clamped and re-applied to mipmapped textures only", () => {
  const cvar = model_mod.gl_texture_anisotropy;
  if (Cvar_FindVar(cvar.name) === null) Cvar_RegisterVariable(cvar);

  const oldString = cvar.string;
  const oldArchive = cvar.archive;
  cvar.archive = false; // keep the test out of localStorage

  const mipmapped = {
    generateMipmaps: true,
    anisotropy: 4,
    needsUpdate: false,
  };
  const flat = { generateMipmaps: false, anisotropy: 4, needsUpdate: false };
  glquake.GL_RegisterTexture(mipmapped);
  glquake.GL_RegisterTexture(flat);

  try {
    assertEqual(cvar.string, "1", "default");

    // No renderer (Deno), so the driver maximum is 1: TexMgr_Anisotropy_f
    // clamps the cvar back and re-filters the mipmapped textures.
    Cvar_Set(cvar.name, "8");
    shared_mod.GL_CheckAnisotropy();
    assertEqual(cvar.value, 1, "clamped to the driver maximum");
    assertEqual(mipmapped.anisotropy, 1, "mipmapped texture re-filtered");
    assertEqual(mipmapped.needsUpdate, true, "mipmapped texture re-uploaded");
    assertEqual(flat.anisotropy, 4, "texture without mipmaps untouched");
    assertEqual(
      flat.needsUpdate,
      false,
      "texture without mipmaps not re-uploaded",
    );

    Cvar_Set(cvar.name, "0");
    shared_mod.GL_CheckAnisotropy();
    assertEqual(cvar.value, 1, "clamped to at least 1");

    // A driver maximum of 16: values within it reach the textures as set.
    Cvar_Set(cvar.name, "8");
    shared_mod.GL_CheckAnisotropy(16);
    assertEqual(cvar.value, 8, "value within the maximum kept");
    assertEqual(mipmapped.anisotropy, 8, "mipmapped texture gets 8");
    assertEqual(flat.anisotropy, 4, "texture without mipmaps still untouched");

    Cvar_Set(cvar.name, "32");
    shared_mod.GL_CheckAnisotropy(16);
    assertEqual(cvar.value, 16, "clamped to a maximum of 16");
    assertEqual(mipmapped.anisotropy, 16, "mipmapped texture gets 16");

    // Unchanged value: no sweep.
    mipmapped.anisotropy = 2;
    mipmapped.needsUpdate = false;
    shared_mod.GL_CheckAnisotropy();
    assertEqual(mipmapped.needsUpdate, false, "no sweep without a change");
  } finally {
    glquake.GL_UnregisterTexture(mipmapped);
    glquake.GL_UnregisterTexture(flat);
    Cvar_Set(cvar.name, oldString);
    shared_mod.GL_CheckAnisotropy();
    cvar.archive = oldArchive;
  }
});

function makeModel() {
  const points = [
    [-96, -96, 0],
    [96, -96, 0],
    [96, 96, 0],
    [-96, 96, 0],
  ];
  const vertexes = [{ position: new Float32Array(3) }];
  for (const point of points) {
    vertexes.push({ position: new Float32Array(point) });
  }

  return {
    vertexes: vertexes,
    edges: [
      null,
      { v: new Uint16Array([1, 2]) },
      { v: new Uint16Array([2, 3]) },
      { v: new Uint16Array([3, 4]) },
      { v: new Uint16Array([4, 1]) },
    ],
    surfedges: new Int32Array([1, 2, 3, 4]),
  };
}

function makeSurface() {
  return {
    firstedge: 0,
    numedges: 4,
    polys: null,
    texinfo: {
      vecs: [
        new Float32Array([1, 0, 0, 0]),
        new Float32Array([0, 1, 0, 0]),
      ],
    },
  };
}

function countPolys(surface) {
  let count = 0;
  for (let poly = surface.polys; poly != null; poly = poly.next) count++;
  return count;
}

Deno.test("gl_subdivide_size console cvar controls surface subdivision", () => {
  const oldString = glquake.gl_subdivide_size.string;
  const registered = Cvar_FindVar(glquake.gl_subdivide_size.name);
  if (registered == null) model_mod.Mod_Init();
  else if (registered !== glquake.gl_subdivide_size) {
    throw new Error("gl_subdivide_size name is owned by another cvar");
  }

  try {
    assertEqual(
      Cvar_FindVar("gl_subdivide_size"),
      glquake.gl_subdivide_size,
      "subdivision cvar identity",
    );
    assertEqual(
      glquake.gl_subdivide_size.archive,
      true,
      "subdivision archive flag",
    );

    gl_warp.GL_Warp_SetLoadmodel(makeModel());
    Cmd_ExecuteString('gl_subdivide_size "128"', src_command);
    const coarse = makeSurface();
    gl_warp.GL_SubdivideSurface(coarse);
    assertEqual(countPolys(coarse), 4, "128-unit subdivision count");

    Cmd_ExecuteString('gl_subdivide_size "64"', src_command);
    const fine = makeSurface();
    gl_warp.GL_SubdivideSurface(fine);
    assertEqual(countPolys(fine), 16, "64-unit subdivision count");
    assertEqual(
      glquake.gl_subdivide_size.value,
      64,
      "console subdivision value",
    );
    if (Cvar_WriteVariables().includes('gl_subdivide_size "64"\n') === false) {
      throw new Error("archived subdivision cvar was not written");
    }
  } finally {
    Cvar_Set("gl_subdivide_size", oldString);
    gl_warp.GL_Warp_SetLoadmodel(null);
  }
});

// gl_model_upload.ts R_InitSky hands the sky texture's size and name to gl_warp.ts
// R_InitSky (QuakeSpasm Sky_LoadTexture), which splits it at any size and
// returns null when it is too small to split.
function buildBsp(lumps) {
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

function lump(size, fill) {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
}

// One empty leaf and one miptex named sky1 of the given size.
function skyBsp(width, height) {
  const pixels = Math.floor(width * height / 64 * 85);
  const lumps = [];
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

function loadSkyBsp(name, width, height) {
  const bytes = skyBsp(width, height);
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  return model_mod.Mod_ForName(name, true);
}

Deno.test("a sky texture of another size is split at its own size", () => {
  loadSkyBsp("maps/__sky_wide.bsp", 512, 64);
  if (
    model_state.solidskytexture === null || model_state.alphaskytexture === null
  ) {
    throw new Error("no sky textures");
  }
  assertEqual(
    model_state.solidskytexture.image.width,
    256,
    "solid layer is the right half",
  );
  assertEqual(
    model_state.solidskytexture.image.height,
    64,
    "solid layer height",
  );
  assertEqual(
    model_state.alphaskytexture.image.width,
    256,
    "alpha layer is the left half",
  );
});

Deno.test("a sky texture too small to split loads no sky", () => {
  loadSkyBsp("maps/__sky_ok.bsp", 256, 128);
  if (model_state.solidskytexture === null) {
    throw new Error("the 256 x 128 sky did not load");
  }

  model_mod.Mod_ClearAll(); // as Host_ClearMemory does before each map
  loadSkyBsp("maps/__sky_tiny.bsp", 1, 16);
  assertEqual(model_state.solidskytexture, null, "no solid sky");
  assertEqual(model_state.alphaskytexture, null, "no alpha sky");
});

// TEX-2: GL_Upload8 copies d_8to24table[ p ] for every texel, so an
// alpha texture's index 255 keeps the palette RGB and has alpha 0, while a
// solid texture keeps index 255 opaque.
Deno.test("GL_LoadTexture keeps index 255 colour with alpha 0 for alpha textures only", () => {
  const palette = new Uint8Array(768);
  palette.fill(40);
  palette[765] = 159;
  palette[766] = 91;
  palette[767] = 83;
  VID_SetPalette(palette);

  const data = new Uint8Array([255, 3]);
  const alphaTex = GL_LoadTexture("tex2_alpha", 2, 1, data, false, true);
  const solidTex = GL_LoadTexture("tex2_solid", 2, 1, data, false, false);

  const alphaData = alphaTex.image.data;
  const solidData = solidTex.image.data;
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

function planesLump(count) {
  const out = new Uint8Array(count * SIZEOF_DPLANE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    view.setFloat32(i * SIZEOF_DPLANE + (i % 3) * 4, 1, true); // axial normal
    view.setInt32(i * SIZEOF_DPLANE + 16, i % 3, true); // PLANE_X/Y/Z
  }

  return out;
}

// nodes: array of [ planenum, child0, child1 ], children as raw uint16 values
function nodesLump(nodes) {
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
function leafsLump(count) {
  const out = new Uint8Array(count * SIZEOF_DLEAF);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    view.setInt32(i * SIZEOF_DLEAF, i === 0 ? -2 : -1, true); // CONTENTS_SOLID / EMPTY
    view.setInt32(i * SIZEOF_DLEAF + 4, -1, true); // visofs: none
  }

  return out;
}

// clipnodes: array of [ planenum, child0, child1 ], children as raw uint16
function clipnodesLump(clipnodes) {
  const out = new Uint8Array(clipnodes.length * SIZEOF_DCLIPNODE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < clipnodes.length; i++) {
    view.setInt32(i * SIZEOF_DCLIPNODE, clipnodes[i][0], true);
    view.setUint16(i * SIZEOF_DCLIPNODE + 4, clipnodes[i][1], true);
    view.setUint16(i * SIZEOF_DCLIPNODE + 6, clipnodes[i][2], true);
  }

  return out;
}

function modelsLump(visleafs) {
  const out = new Uint8Array(SIZEOF_DMODEL);
  const view = new DataView(out.buffer);
  for (let j = 0; j < 3; j++) {
    view.setFloat32(j * 4, -64, true);
    view.setFloat32(12 + j * 4, 64, true);
  }

  view.setInt32(52, visleafs, true);
  return out;
}

function textureLump(nummiptex, entries) {
  // entries: array of { ofs } (raw dataofs) or { width, height, payload }
  // placed after the directory. payload is how many pixel bytes to store.
  const dirSize = 4 + nummiptex * 4;
  let size = dirSize;
  for (const e of entries) {
    if (e.width !== undefined) size += 40 + e.payload;
  }

  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setInt32(0, nummiptex, true);
  let ofs = dirSize;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.width === undefined) {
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
function loadBsp(bytes) {
  const name = "maps/__ironwail_fix_" + (pakSerial++) + ".bsp";
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  return model_mod.Mod_ForName(name, true);
}

function minimalLumps(numleafs) {
  const lumps = [];
  lumps[bspfile.LUMP_PLANES] = planesLump(3);
  lumps[bspfile.LUMP_LEAFS] = leafsLump(numleafs);
  lumps[bspfile.LUMP_NODES] = nodesLump([[0, 0xffff, 0xfffe]]); // leaf 0, leaf 1
  lumps[bspfile.LUMP_CLIPNODES] = clipnodesLump([[0, 0xffff, 0xfffe]]); // -1, -2
  lumps[bspfile.LUMP_MODELS] = modelsLump(numleafs - 1);
  return lumps;
}

// 1. Mod_DecompressVis on truncated data

Deno.test("Mod_DecompressVis stops at the end of truncated vis data", () => {
  const model = { numleafs: 64, name: "trunc", viswarn: false };

  // dirty the shared row so stale bits would show
  shared_mod.Mod_DecompressVis(null, 0, model);

  // a zero run whose count byte is missing (lump ends after the 0)
  let row = shared_mod.Mod_DecompressVis(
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
  shared_mod.Mod_DecompressVis(null, 0, model);
  row = shared_mod.Mod_DecompressVis(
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
  shared_mod.Mod_DecompressVis(null, 0, model);
  row = shared_mod.Mod_DecompressVis(new Uint8Array(4), 100, model);
  for (let i = 0; i < 8; i++) {
    assertEqual(row[i], 0, `byte ${i} for an offset past the data`);
  }
});

Deno.test("Mod_DecompressVis clamps a zero run that overruns the row", () => {
  // fill a longer row with 0xff so a write past this model's row would show
  shared_mod.Mod_DecompressVis(null, 0, {
    numleafs: 64,
    name: "wide",
    viswarn: false,
  });

  const model = { numleafs: 16, name: "overrun", viswarn: false };
  const row = shared_mod.Mod_DecompressVis(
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
  const ok = { numleafs: 32, name: "ok", viswarn: false };
  const r2 = shared_mod.Mod_DecompressVis(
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

  const novis = shared_mod.Mod_LeafPVS(mod.leafs[0], mod);
  if (novis.length < bytes) {
    throw new Error(`mod_novis holds ${novis.length} bytes, needs ${bytes}`);
  }
  assertEqual(novis[bytes - 1], 0xff, "mod_novis last byte");

  const pvs = shared_mod.Mod_LeafPVS(mod.leafs[numleafs - 1], mod);
  if (pvs.length < bytes) {
    throw new Error(`decompressed holds ${pvs.length} bytes, needs ${bytes}`);
  }
  assertEqual(pvs[bytes - 1], 0xff, "no-vis leaf: last byte visible");

  // the same row object is reused: no allocation per call
  assertEqual(shared_mod.Mod_LeafPVS(mod.leafs[1], mod), pvs, "row reused");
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
  const nodes = new Array(count);
  for (let i = 0; i < count; i++) nodes[i] = [0, 0xffff, 0xffff];
  nodes[0] = [0, 32769, 0xfffe]; // node 32769, leaf 1
  nodes[32769] = [1, 0xfffd, 0x9000]; // leaf 2; 65535-0x9000 is no leaf
  const lumps = minimalLumps(4);
  lumps[bspfile.LUMP_NODES] = nodesLump(nodes);

  const mod = loadBsp(buildBsp(lumps));
  assertEqual(
    mod.nodes[0].children[0],
    mod.nodes[32769],
    "node index past 32767",
  );
  assertEqual(mod.nodes[0].children[1], mod.leafs[1], "leaf 1");
  assertEqual(mod.nodes[32769].children[0], mod.leafs[2], "leaf 2");
  assertEqual(
    mod.nodes[32769].children[1],
    mod.leafs[0],
    "bad leaf index maps to the solid leaf",
  );
  assertEqual(
    mod.nodes[32769].parent,
    mod.nodes[0],
    "parent set through the far child",
  );

  // hull 0 keeps the node index rather than wrapping it
  assertEqual(mod.hulls[0].clipnodes[0].children[0], 32769, "hull 0 child");
});

Deno.test("clipnode children are read unsigned", () => {
  const count = 32771;
  const clipnodes = new Array(count);
  for (let i = 0; i < count; i++) clipnodes[i] = [0, 0xffff, 0xfffe];
  clipnodes[0] = [0, 32770, 0xfff2]; // clipnode 32770, CONTENTS_SKY (-14)
  const lumps = minimalLumps(2);
  lumps[bspfile.LUMP_CLIPNODES] = clipnodesLump(clipnodes);

  const mod = loadBsp(buildBsp(lumps));
  const cn = mod.hulls[1].clipnodes;
  assertEqual(cn[0].children[0], 32770, "clipnode index past 32767");
  assertEqual(cn[0].children[1], -14, "contents stay negative");
  assertEqual(cn[1].children[0], -1, "CONTENTS_EMPTY");
  assertEqual(cn[1].children[1], -2, "CONTENTS_SOLID");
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
  assertEqual(mod.textures[0], null, "offset past the lump");
  assertEqual(mod.textures[1], null, "negative offset");
  assertEqual(mod.textures[2], null, "-1 offset");
  assertEqual(mod.textures[4], null, "zero sized");

  const tx = mod.textures[3];
  assertEqual(tx.width, 16, "truncated texture width");
  assertEqual(tx.pixels.length, 16 * 16 * 85 / 64, "full mip chain allocated");
  // the copy stops at the end of the lump, 140 bytes in (its 100 pixel
  // bytes and the next miptex header)
  assertEqual(tx.pixels[139], 0, "last byte in the lump");
  assertEqual(tx.pixels[140], 0, "first byte past the lump");
  assertEqual(tx.pixels[0], 7, "copied pixel");
  assertEqual(tx.pixels[tx.pixels.length - 1], 0, "pixel past the lump left 0");
});

Deno.test("createModelState returns isolated model_state_t instances", () => {
  const a = createModelState();
  const b = createModelState();

  assertEqual(a !== b, true, "distinct instances");
  assertEqual(a !== model_state, true, "distinct from default singleton");
  assertEqual(a.loadmodel, null, "initial loadmodel");
  assertEqual(a.r_notexture_mip, null, "initial r_notexture_mip");
  assertEqual(a.solidskytexture, null, "initial solidskytexture");
  assertEqual(a.alphaskytexture, null, "initial alphaskytexture");
  assertEqual(a.mod_numknown, 0, "initial mod_numknown");
  assertEqual(a.uploader, null, "initial uploader");

  a.mod_numknown = 42;
  a.loadmodel = new types_mod.model_t();
  assertEqual(b.mod_numknown, 0, "b mod_numknown isolated");
  assertEqual(b.loadmodel, null, "b loadmodel isolated");
});

Deno.test("mod_types type guards distinguish brush, alias, sprite models and leaf nodes", () => {
  const brush = new types_mod.model_t();
  brush.type = types_mod.mod_brush;
  const alias = new types_mod.model_t();
  alias.type = types_mod.mod_alias;
  const sprite = new types_mod.model_t();
  sprite.type = types_mod.mod_sprite;

  assertEqual(types_mod.isBrushModel(brush), true, "brush isBrushModel");
  assertEqual(types_mod.isAliasModel(brush), false, "brush isAliasModel");
  assertEqual(types_mod.isSpriteModel(brush), false, "brush isSpriteModel");

  assertEqual(types_mod.isBrushModel(alias), false, "alias isBrushModel");
  assertEqual(types_mod.isAliasModel(alias), true, "alias isAliasModel");
  assertEqual(types_mod.isSpriteModel(alias), false, "alias isSpriteModel");

  assertEqual(types_mod.isBrushModel(sprite), false, "sprite isBrushModel");
  assertEqual(types_mod.isAliasModel(sprite), false, "sprite isAliasModel");
  assertEqual(types_mod.isSpriteModel(sprite), true, "sprite isSpriteModel");

  const node = new types_mod.mnode_t();
  node.contents = 0;
  const solidLeaf = new types_mod.mleaf_t();
  solidLeaf.contents = bspfile.CONTENTS_SOLID;
  const emptyLeaf = new types_mod.mleaf_t();
  emptyLeaf.contents = bspfile.CONTENTS_EMPTY;

  assertEqual(types_mod.isLeafNode(node), false, "internal node is not leaf");
  assertEqual(types_mod.isLeafNode(solidLeaf), true, "solid leaf is leaf");
  assertEqual(types_mod.isLeafNode(emptyLeaf), true, "empty leaf is leaf");
});

Deno.test("ModelCache instances stay isolated from each other and defaultModelCache", () => {
  const beforeDefaultCount = model_state.mod_numknown;
  const beforeDefaultKnown0 = shared_mod.mod_known[0];

  const a = new ModelCache();
  const b = new ModelCache({ loadClientAssets: false });

  assertEqual(a.state !== b.state, true, "distinct model states");
  assertEqual(a.state !== model_state, true, "a isolated from model_state");
  assertEqual(a.known !== b.known, true, "distinct known tables");
  assertEqual(
    a.known !== shared_mod.mod_known,
    true,
    "a isolated from mod_known",
  );
  assertEqual(a.known.length, 512, "512 pre-allocated slots");
  assertEqual(a.loadClientAssets, true, "default loadClientAssets");
  assertEqual(b.loadClientAssets, false, "custom loadClientAssets");

  const ma = a.findName("progs/isolated_a.mdl");
  const mb = b.findName("progs/isolated_a.mdl");
  assertEqual(ma !== mb, true, "same name yields distinct slots per cache");
  assertEqual(a.state.mod_numknown, 1, "a mod_numknown");
  assertEqual(b.state.mod_numknown, 1, "b mod_numknown");
  assertEqual(
    model_state.mod_numknown,
    beforeDefaultCount,
    "default model_state.mod_numknown untouched",
  );
  assertEqual(
    shared_mod.mod_known[0],
    beforeDefaultKnown0,
    "default mod_known untouched",
  );

  a.init();
  assertEqual(a.initialized, true, "a initialized");
  assertEqual(b.initialized, false, "b still uninitialized");
});

Deno.test("ModelCache.findName supports O(1) hits, empty-slot reuse, and external reset resync", () => {
  const cache = new ModelCache();

  assertThrows(
    () => cache.findName(""),
    /Mod_ForName: NULL name/,
    "empty name throws",
  );

  const first = cache.findName("maps/a.bsp");
  const second = cache.findName("maps/b.bsp");
  const third = cache.findName("maps/c.bsp");
  assertEqual(cache.state.mod_numknown, 3, "three slots allocated");
  assertEqual(
    cache.findName("maps/b.bsp"),
    second,
    "O(1) hit returns same slot",
  );
  assertEqual(first.needload, true, "new slot marked needload");

  // External slot clear: next new name must reuse the first empty-name slot
  // without incrementing mod_numknown (QuakeSpasm/Ironwail avail semantics).
  second.name = "";
  second.needload = false;
  const reused = cache.findName("maps/reused.bsp");
  assertEqual(reused, second, "reuses cleared slot");
  assertEqual(reused.name, "maps/reused.bsp", "reused slot updated name");
  assertEqual(reused.needload, true, "reused slot marked needload");
  assertEqual(cache.state.mod_numknown, 3, "mod_numknown unchanged on reuse");
  assertEqual(
    cache.findName("maps/reused.bsp"),
    second,
    "reused slot indexed for O(1) hit",
  );

  // External rename of an active slot: lookup finds renamed slot, old name allocates fresh
  third.name = "maps/renamed.bsp";
  assertEqual(
    cache.findName("maps/renamed.bsp"),
    third,
    "finds externally renamed slot",
  );
  const freshC = cache.findName("maps/c.bsp");
  assertEqual(
    freshC !== third,
    true,
    "old name no longer aliases renamed slot",
  );
  assertEqual(cache.state.mod_numknown, 4, "allocated fourth slot");

  // External reset of state.mod_numknown: index resyncs and starts from slot 0
  cache.state.mod_numknown = 0;
  const afterReset = cache.findName("maps/a.bsp");
  assertEqual(afterReset, cache.known[0], "resynced reset starts at slot 0");
  assertEqual(cache.state.mod_numknown, 1, "mod_numknown incremented from 0");
  assertEqual(
    cache.findName("maps/reused.bsp"),
    cache.known[1],
    "stale pre-reset index entry not returned",
  );

  // MAX_MOD_KNOWN cap enforcement
  cache.state.mod_numknown = 0;
  for (let i = 0; i < MAX_MOD_KNOWN; i++) {
    cache.findName(`progs/slot_${i}.mdl`);
  }
  assertEqual(
    cache.state.mod_numknown,
    MAX_MOD_KNOWN,
    "filled to MAX_MOD_KNOWN",
  );
  assertThrows(
    () => cache.findName("progs/overflow.mdl"),
    /mod_numknown == MAX_MOD_KNOWN/,
    "overflow past MAX_MOD_KNOWN throws",
  );
  // Clearing one slot at full capacity allows reuse without overflowing
  cache.known[10].name = "";
  const recycledAtCap = cache.findName("progs/recycled.mdl");
  assertEqual(recycledAtCap, cache.known[10], "reuses empty slot at cap");
});

Deno.test("ModelCache prunes stale name index entries across renames, clears, and slot reuse", () => {
  const cache = new ModelCache();
  const s0 = cache.findName("maps/slot0.bsp");
  const s1 = cache.findName("maps/slot1.bsp");
  const s2 = cache.findName("maps/slot2.bsp");
  assertEqual(cache.nameIndexSize, 3, "initial indexed count");

  // Repeated clear + reallocate must reuse the exact cleared slot and never
  // grow the name index with stale keys.
  for (let i = 0; i < 20; i++) {
    s1.name = "";
    const reused = cache.findName(`maps/reused_${i}.bsp`);
    assertEqual(reused, s1, `iteration ${i} reuses slot 1`);
    assertEqual(cache.state.mod_numknown, 3, "mod_numknown stays 3");
    assertEqual(cache.nameIndexSize, 3, `index pruned after reuse ${i}`);
  }
  const freshOld1 = cache.findName("maps/slot1.bsp");
  assertEqual(freshOld1 !== s1, true, "old cleared name does not alias slot 1");
  assertEqual(cache.state.mod_numknown, 4, "old cleared name gets fresh slot");
  assertEqual(cache.nameIndexSize, 4, "index tracks four live slots");

  // Repeated external rename + lookup of new name must prune prior keys.
  for (let i = 0; i < 20; i++) {
    s2.name = `maps/renamed_${i}.bsp`;
    const found = cache.findName(`maps/renamed_${i}.bsp`);
    assertEqual(found, s2, `iteration ${i} finds renamed slot 2`);
    assertEqual(cache.state.mod_numknown, 4, "mod_numknown stays 4 on rename");
    assertEqual(cache.nameIndexSize, 4, `index pruned after rename ${i}`);
  }
  const freshOld2 = cache.findName("maps/slot2.bsp");
  assertEqual(freshOld2 !== s2, true, "old renamed name gets fresh slot");
  assertEqual(cache.state.mod_numknown, 5, "mod_numknown increments to 5");
  assertEqual(cache.nameIndexSize, 5, "index tracks five live slots");

  // Swapping names between two live slots resolves both cleanly on mismatch.
  const name0 = s0.name;
  const name2 = s2.name;
  s0.name = name2;
  s2.name = name0;
  assertEqual(cache.findName(name0), s2, "swapped name0 finds slot 2");
  assertEqual(cache.findName(name2), s0, "swapped name2 finds slot 0");
  assertEqual(cache.nameIndexSize, 5, "index stays exact after swap");

  // Quiet external rename followed by unrelated allocation still prunes stale key.
  s0.name = "maps/quiet_rename.bsp";
  const unrelated = cache.findName("maps/unrelated.bsp");
  assertEqual(unrelated, cache.known[5], "unrelated allocates slot 5");
  assertEqual(cache.nameIndexSize, 6, "quiet rename pruned on miss scan");
  assertEqual(
    cache.findName("maps/quiet_rename.bsp"),
    s0,
    "quietly renamed slot is indexed for O(1) lookup",
  );

  // Clearing slots and calling clearAll prunes empty names from the index, and
  // the next new lookup reuses the first empty slot.
  s0.name = "";
  s1.name = "";
  cache.clearAll();
  assertEqual(cache.nameIndexSize, 4, "clearAll prunes cleared slot keys");
  const reusedAfterClear = cache.findName("maps/quiet_rename.bsp");
  assertEqual(
    reusedAfterClear,
    s0,
    "lookup of cleared name reuses first empty slot",
  );
  assertEqual(reusedAfterClear.needload, true, "reused slot marked needload");
  assertEqual(cache.nameIndexSize, 5, "index reflects 5 live slots");
});

Deno.test("ModelCache decompressVis and leafPVS handle null vis, RLE zero runs, and grow-only reuse", () => {
  const warnings = [];
  const cache = new ModelCache({ printf: (msg) => warnings.push(msg) });
  const mod = new types_mod.model_t();
  mod.name = "maps/vis_unit.bsp";
  mod.numleafs = 24; // 3-byte row

  const solidLeaf = new types_mod.mleaf_t();
  solidLeaf.contents = bspfile.CONTENTS_SOLID;
  const rleLeaf = new types_mod.mleaf_t();
  rleLeaf.contents = bspfile.CONTENTS_EMPTY;
  rleLeaf.compressed_vis = new Uint8Array([0x5a, 0x00, 0x01, 0xa5]);
  rleLeaf.compressed_vis_offset = 0;
  const noVisLeaf = new types_mod.mleaf_t();
  noVisLeaf.contents = bspfile.CONTENTS_EMPTY;
  noVisLeaf.compressed_vis = null;
  mod.leafs = [solidLeaf, rleLeaf, noVisLeaf];

  // Solid leaf 0 returns novis (all 0xff)
  const novis = cache.leafPVS(solidLeaf, mod);
  assertEqual(novis.length, 3, "novis sized to 3 bytes");
  assertEqual(novis[0], 0xff, "novis[0]");
  assertEqual(novis[1], 0xff, "novis[1]");
  assertEqual(novis[2], 0xff, "novis[2]");

  // RLE decompression with zero run
  const pvs1 = cache.leafPVS(rleLeaf, mod);
  assertEqual(pvs1[0], 0x5a, "literal byte 0");
  assertEqual(pvs1[1], 0x00, "zero run byte 1");
  assertEqual(pvs1[2], 0xa5, "literal byte 2");

  // Null compressed_vis returns all 0xff in the SAME reused buffer
  const pvsNull = cache.leafPVS(noVisLeaf, mod);
  assertEqual(pvsNull, pvs1, "decompressed buffer reused without allocation");
  assertEqual(pvsNull[0], 0xff, "null vis[0]");
  assertEqual(pvsNull[1], 0xff, "null vis[1]");
  assertEqual(pvsNull[2], 0xff, "null vis[2]");

  // Growing to a larger leaf count grows both buffers and stays reusable
  mod.numleafs = 128; // 16-byte row
  const grownNoVis = cache.leafPVS(solidLeaf, mod);
  assertEqual(grownNoVis.length, 16, "novis grew to 16 bytes");
  assertEqual(grownNoVis[15], 0xff, "grown novis tail filled with 0xff");
  assertEqual(cache.leafPVS(solidLeaf, mod), grownNoVis, "grown novis reused");

  const grownVis = cache.decompressVis(
    new Uint8Array([0x01, 0x00, 0x0e, 0x80]),
    0,
    mod,
  );
  assertEqual(grownVis.length, 16, "decompressed grew to 16 bytes");
  assertEqual(grownVis[0], 0x01, "grown byte 0");
  assertEqual(grownVis[14], 0x00, "grown zero run end");
  assertEqual(grownVis[15], 0x80, "grown byte 15");
  assertEqual(warnings.length, 0, "no warnings on valid vis");
});

Deno.test("ModelCache.pointInLeaf traverses BSP nodes via isLeafNode", () => {
  const cache = new ModelCache();
  assertThrows(
    () => cache.pointInLeaf([0, 0, 0], null),
    /Mod_PointInLeaf: bad model/,
    "null model throws",
  );

  const mod = new types_mod.model_t();
  assertThrows(
    () => cache.pointInLeaf([0, 0, 0], mod),
    /Mod_PointInLeaf: bad model/,
    "model without nodes throws",
  );

  // Two-level tree:
  // root splits on x = 10 -> front: leafFront, back: subNode
  // subNode splits on y = 0 -> front: leafBackPosY, back: leafBackNegY
  const leafFront = new types_mod.mleaf_t();
  leafFront.contents = bspfile.CONTENTS_EMPTY;
  leafFront._leafIndex = 1;

  const leafBackPosY = new types_mod.mleaf_t();
  leafBackPosY.contents = bspfile.CONTENTS_WATER;
  leafBackPosY._leafIndex = 2;

  const leafBackNegY = new types_mod.mleaf_t();
  leafBackNegY.contents = bspfile.CONTENTS_SOLID;
  leafBackNegY._leafIndex = 3;

  const planeX = new types_mod.mplane_t();
  planeX.normal.set([1, 0, 0]);
  planeX.dist = 10;

  const planeY = new types_mod.mplane_t();
  planeY.normal.set([0, 1, 0]);
  planeY.dist = 0;

  const subNode = new types_mod.mnode_t();
  subNode.contents = 0;
  subNode.plane = planeY;
  subNode.children = [leafBackPosY, leafBackNegY];

  const root = new types_mod.mnode_t();
  root.contents = 0;
  root.plane = planeX;
  root.children = [leafFront, subNode];

  mod.nodes = [root, subNode];

  assertEqual(cache.pointInLeaf([15, 0, 0], mod), leafFront, "x > 10 -> front");
  assertEqual(
    cache.pointInLeaf([10, 5, 0], mod),
    leafBackPosY,
    "x == 10 goes back, y > 0 -> backPosY",
  );
  assertEqual(
    cache.pointInLeaf([-5, -1, 42], mod),
    leafBackNegY,
    "x < 10, y < 0 -> backNegY",
  );
});

Deno.test("ModelCache.loadModel rejects truncated buffers and synchronizes state.loadmodel", () => {
  const files = new Map();
  files.set("progs/tiny0.mdl", new ArrayBuffer(0));
  files.set("progs/tiny3.mdl", new ArrayBuffer(3));

  const aliasBuf = new ArrayBuffer(8);
  new DataView(aliasBuf).setInt32(0, types_mod.IDPOLYHEADER, true);
  files.set("progs/valid.mdl", aliasBuf);

  const spriteBuf = new ArrayBuffer(8);
  new DataView(spriteBuf).setInt32(0, types_mod.IDSPRITEHEADER, true);
  files.set("progs/valid.spr", spriteBuf);

  const brushBuf = new ArrayBuffer(8);
  new DataView(brushBuf).setInt32(0, bspfile.BSPVERSION, true);
  files.set("maps/valid.bsp", brushBuf);

  const seen = [];
  const cache = new ModelCache({
    loaders: {
      loadFile: (name) => files.get(name) ?? null,
      loadAlias: (mod) => {
        seen.push(["alias", mod.name, cache.state.loadmodel === mod]);
        mod.type = types_mod.mod_alias;
        mod.cache.data = new types_mod.aliashdr_t();
      },
      loadSprite: (mod) => {
        seen.push(["sprite", mod.name, cache.state.loadmodel === mod]);
        mod.type = types_mod.mod_sprite;
        mod.cache.data = new types_mod.msprite_t();
      },
      loadBrush: (mod) => {
        seen.push(["brush", mod.name, cache.state.loadmodel === mod]);
        mod.type = types_mod.mod_brush;
      },
    },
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

  // Format dispatch & state.loadmodel synchronization
  const mAlias = cache.forName("progs/valid.mdl", true);
  const mSprite = cache.forName("progs/valid.spr", true);
  const mBrush = cache.forName("maps/valid.bsp", true);
  assertEqual(seen.length, 3, "dispatched all three formats");
  assertEqual(seen[0][0], "alias", "dispatched alias");
  assertEqual(seen[0][2], true, "loadmodel synced for alias");
  assertEqual(seen[1][0], "sprite", "dispatched sprite");
  assertEqual(seen[1][2], true, "loadmodel synced for sprite");
  assertEqual(seen[2][0], "brush", "dispatched brush");
  assertEqual(seen[2][2], true, "loadmodel synced for brush");
  assertEqual(cache.extraData(mAlias), mAlias.cache.data, "extraData hit");
  assertEqual(mSprite.needload, false, "sprite loaded");
  assertEqual(mBrush.needload, false, "brush loaded");

  // Custom freeTexture hook on clearAll
  const freed = [];
  const tex = makeTexture("custom_free");
  mBrush._threeTextures.add(tex);
  cache.clearAll((t) => freed.push(t));
  assertEqual(freed.length, 1, "custom freeTexture called once");
  assertEqual(freed[0], tex, "custom freeTexture received texture");
  assertEqual(
    tex.disposals,
    0,
    "default dispose bypassed when freeTexture set",
  );
  assertEqual(mAlias.needload, false, "alias kept across clearAll");
  assertEqual(mBrush.needload, true, "brush cleared");
  assertEqual(mSprite.needload, true, "sprite cleared");

  // readString bounds clamping and NUL termination
  const bytes = new Uint8Array([0x71, 0x75, 0x61, 0x6b, 0x65, 0x00, 0x21]);
  assertEqual(readString(bytes, 0, 16), "quake", "stops at NUL");
  assertEqual(readString(bytes, 2, 2), "ak", "stops at maxLen");
  assertEqual(readString(bytes, 6, 10), "!", "clamps to buffer end");
  assertEqual(readString(bytes, 100, 10), "", "offset past end returns empty");
});

Deno.test("ModelCache slot reuse resets all stale fields and extraData respects mod.needload", () => {
  let loadCount = 0;
  const cache = new ModelCache({
    loaders: {
      loadFile: () => {
        const buf = new ArrayBuffer(8);
        new DataView(buf).setInt32(0, types_mod.IDPOLYHEADER, true);
        return buf;
      },
      loadAlias: (mod) => {
        loadCount++;
        mod.type = types_mod.mod_alias;
        const hdr = new types_mod.aliashdr_t();
        hdr.numframes = loadCount;
        mod.cache.data = hdr;
      },
    },
  });

  const slot = cache.findName("progs/old.mdl");
  slot.type = types_mod.mod_alias;
  slot.needload = false;
  slot.numframes = 9;
  slot.synctype = types_mod.ST_RAND;
  slot.flags = types_mod.EF_ROTATE | types_mod.MOD_NOLERP;
  slot.doublesize = true;
  slot.fulllight = true;
  slot.extraflags_list = "progs/old.mdl";
  slot.md5state = types_mod.MD5_DONE;
  slot.md5hdr = new types_mod.aliashdr_t();
  slot.mins.set([-10, -20, -30]);
  slot.maxs.set([10, 20, 30]);
  slot.radius = 42;
  slot.clipbox = true;
  slot.clipmins.set([-1, -2, -3]);
  slot.clipmaxs.set([1, 2, 3]);
  slot.firstmodelsurface = 5;
  slot.nummodelsurfaces = 12;
  slot.numsubmodels = 2;
  slot.submodels = [new types_mod.dmodel_t()];
  slot.numplanes = 3;
  slot.planes = [new types_mod.mplane_t()];
  slot.numleafs = 4;
  slot.leafs = [new types_mod.mleaf_t()];
  slot.numvertexes = 5;
  slot.vertexes = [new types_mod.mvertex_t()];
  slot.numedges = 6;
  slot.edges = [new types_mod.medge_t()];
  slot.numnodes = 7;
  slot.nodes = [new types_mod.mnode_t()];
  slot.numtexinfo = 8;
  slot.texinfo = [new types_mod.mtexinfo_t()];
  slot.numsurfaces = 9;
  slot.surfaces = [new types_mod.msurface_t()];
  slot.numsurfedges = 10;
  slot.surfedges = new Int32Array([1, 2]);
  slot.numclipnodes = 11;
  slot.clipnodes = [new types_mod.dclipnode_t()];
  slot.nummarksurfaces = 12;
  slot.marksurfaces = [new types_mod.msurface_t()];
  slot.hulls[0].firstclipnode = 3;
  slot.hulls[0].lastclipnode = 9;
  slot.hulls[0].clip_mins.set([-4, -5, -6]);
  slot.hulls[0].clip_maxs.set([4, 5, 6]);
  slot.numtextures = 1;
  slot.textures = [new types_mod.texture_t()];
  slot.visdata = new Uint8Array([1, 2]);
  slot.viswarn = true;
  slot.lightdata = new Uint8Array([3, 4]);
  slot.litfile = true;
  slot.haslitwater = true;
  slot.entities = "{}";
  slot.contentstransparent = types_mod.SURF_DRAWWATER;
  const staleHdr = new types_mod.aliashdr_t();
  slot.cache.data = staleHdr;
  slot._threeTextures.add(makeTexture("stale"));

  // Free the slot via empty name and reuse it
  slot.name = "";
  const reused = cache.findName("progs/fresh.mdl");
  assertEqual(reused, slot, "reused same model_t reference");
  assertEqual(reused.name, "progs/fresh.mdl", "updated name");
  assertEqual(reused.needload, true, "marked needload");
  assertEqual(reused.type, types_mod.mod_brush, "type reset");
  assertEqual(reused.numframes, 0, "numframes reset");
  assertEqual(reused.synctype, types_mod.ST_SYNC, "synctype reset");
  assertEqual(reused.flags, 0, "flags reset");
  assertEqual(reused.doublesize, false, "doublesize reset");
  assertEqual(reused.fulllight, false, "fulllight reset");
  assertEqual(reused.extraflags_list, null, "extraflags_list reset");
  assertEqual(reused.md5state, types_mod.MD5_UNTRIED, "md5state reset");
  assertEqual(reused.md5hdr, null, "md5hdr reset");
  assertEqual(reused.mins[0], 0, "mins reset");
  assertEqual(reused.maxs[2], 0, "maxs reset");
  assertEqual(reused.radius, 0, "radius reset");
  assertEqual(reused.clipbox, false, "clipbox reset");
  assertEqual(reused.clipmins[1], 0, "clipmins reset");
  assertEqual(reused.clipmaxs[1], 0, "clipmaxs reset");
  assertEqual(reused.firstmodelsurface, 0, "firstmodelsurface reset");
  assertEqual(reused.nummodelsurfaces, 0, "nummodelsurfaces reset");
  assertEqual(reused.submodels, null, "submodels reset");
  assertEqual(reused.planes, null, "planes reset");
  assertEqual(reused.leafs, null, "leafs reset");
  assertEqual(reused.vertexes, null, "vertexes reset");
  assertEqual(reused.edges, null, "edges reset");
  assertEqual(reused.nodes, null, "nodes reset");
  assertEqual(reused.texinfo, null, "texinfo reset");
  assertEqual(reused.surfaces, null, "surfaces reset");
  assertEqual(reused.surfedges, null, "surfedges reset");
  assertEqual(reused.clipnodes, null, "clipnodes reset");
  assertEqual(reused.marksurfaces, null, "marksurfaces reset");
  assertEqual(reused.hulls[0].firstclipnode, 0, "hull firstclipnode reset");
  assertEqual(reused.hulls[0].clip_mins[0], 0, "hull clip_mins reset");
  assertEqual(reused.textures, null, "textures reset");
  assertEqual(reused.visdata, null, "visdata reset");
  assertEqual(reused.viswarn, false, "viswarn reset");
  assertEqual(reused.lightdata, null, "lightdata reset");
  assertEqual(reused.litfile, false, "litfile reset");
  assertEqual(reused.haslitwater, false, "haslitwater reset");
  assertEqual(reused.entities, null, "entities reset");
  assertEqual(reused.contentstransparent, 0, "contentstransparent reset");
  assertEqual(reused.cache.data, null, "cache.data reset");
  assertEqual(reused._threeTextures.size, 0, "_threeTextures cleared");

  // extraData must reload when mod.needload is true even if cache.data is set
  const hdr1 = cache.extraData(reused);
  assertEqual(loadCount, 1, "first extraData loaded model");
  assertEqual(cache.extraData(reused), hdr1, "second extraData hits cache");
  assertEqual(loadCount, 1, "cached hit did not reload");

  reused.needload = true;
  const hdr2 = cache.extraData(reused);
  assertEqual(loadCount, 2, "needload=true forced reload despite cache.data");
  assertEqual(hdr2 !== hdr1, true, "reloaded fresh header");
  assertEqual(reused.needload, false, "needload cleared after reload");
});

Deno.test("ModelCache.decompressVis guards negative inOffset and BSP loadLeafs treats visofs < 0 as null", () => {
  const warnings = [];
  const cache = new ModelCache({ printf: (msg) => warnings.push(msg) });
  const model = new types_mod.model_t();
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

  // BSP leaf with negative visofs < -1 treats compressed_vis as null
  const lumps = minimalLumps(2);
  const leafView = new DataView(lumps[bspfile.LUMP_LEAFS].buffer);
  leafView.setInt32(28 + 4, -42, true); // leaf 1 visofs = -42
  lumps[bspfile.LUMP_VISIBILITY] = new Uint8Array([0xff]);
  const bsp = loadBsp(buildBsp(lumps));
  assertEqual(bsp.leafs[1].compressed_vis, null, "visofs < 0 -> null vis");
  assertEqual(bsp.leafs[1].compressed_vis_offset, 0, "visofs < 0 -> offset 0");
});

Deno.test("ModelCache.findName fills MAX_MOD_KNOWN slots cleanly without stale hits", () => {
  const cache = new ModelCache();
  const slots = new Array(MAX_MOD_KNOWN);
  for (let i = 0; i < MAX_MOD_KNOWN; i++) {
    slots[i] = cache.findName(`progs/bulk_${i}.mdl`);
  }
  assertEqual(cache.state.mod_numknown, MAX_MOD_KNOWN, "filled all slots");
  assertEqual(cache.nameIndexSize, MAX_MOD_KNOWN, "index tracks all slots");
  for (let i = 0; i < MAX_MOD_KNOWN; i++) {
    assertEqual(
      cache.findName(`progs/bulk_${i}.mdl`),
      slots[i],
      `slot ${i} O(1) lookup`,
    );
  }
});
