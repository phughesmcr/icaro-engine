/**
 * BSP29, RMQ `2PSB`, and `BSP2` lump parsers (`loadVertexes`, `loadEdges`,
 * `loadSurfedges`, `loadTextures`, `loadLighting`, `loadPlanes`, `loadTexinfo`,
 * `loadFaces`, `loadMarksurfaces`, `loadVisibility`, `loadLeafs`, `loadNodes`,
 * `loadClipnodes`, `loadEntities`, `loadSubmodels`), surface-extent calculation
 * (`calcSurfaceExtents`), tree parent linking (`setParent`), and liquid-flag
 * classification (`Mod_LiquidFlagFromName`).
 *
 * Every parser takes an explicit `BspLoadContext`, validates lump bounds before
 * reading, switches exhaustively on `ctx.format`, and preserves all slab-packed
 * BSP struct layouts and V8 hidden classes verbatim.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import {
  CONTENTS_EMPTY,
  MAX_MAP_HULLS,
  MAX_MAP_LEAFS,
  MAXLIGHTMAPS,
  MIPLEVELS,
  TEX_SPECIAL,
} from "../bspfile.ts";
import { Sys_Error } from "../../platform/sys.ts";
import {
  COM_HostError,
  Con_DPrintf,
  Con_Printf,
  Con_Warning,
} from "../common/common.ts";
import { Length } from "../mathlib.ts";
import {
  dclipnode_t,
  dmodel_t,
  isLeafNode,
  MAX_SURFACE_EXTENTS,
  medge_t,
  MLEAF_SLAB_BYTES,
  mleaf_t,
  mnode_t,
  mplane_t,
  MSURFACE_SLAB_BYTES,
  msurface_t,
  mtexinfo_t,
  mvertex_t,
  SURF_DRAWLAVA,
  SURF_DRAWSKY,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  texture_t,
} from "./mod_types.ts";
import {
  GL_LoadTexture,
  Mod_AllocVisBuffers,
  Mod_InitSkyHook,
  Mod_LoadClientAssets,
  Mod_SubdivideSurfaceHook,
} from "./mod_shared.ts";
import { readString } from "./model_cache.ts";
import { model_state } from "./model_state.ts";
import {
  BSP_FORMAT_29,
  BSP_FORMAT_2PSB,
  BSP_FORMAT_BSP2,
  type BspLoadContext,
  type lump_t,
} from "./bsp_bspx.ts";
import {
  external_ents,
  loadExternalEntities,
  loadExternalTexture,
  loadLightingData,
} from "./bsp_external.ts";

// On-disk structure sizes (must match the BSP file layout)
const SIZEOF_DVERTEX = 12; // 3 floats
const SIZEOF_DEDGE = 4; // 2 unsigned shorts
const SIZEOF_DFACE = 20; // short planenum, short side, int firstedge, short numedges, short texinfo, byte styles[4], int lightofs
const SIZEOF_DNODE = 24; // int planenum, short children[2], short mins[3], short maxs[3], unsigned short firstface, unsigned short numfaces
const SIZEOF_DLEAF = 28; // int contents, int visofs, short mins[3], short maxs[3], unsigned short firstmarksurface, unsigned short nummarksurfaces, byte ambient_level[4]
const SIZEOF_DCLIPNODE = 8; // int planenum, short children[2]
// BSP2 (Ironwail bspfile.h dledge_t, dlface_t, dl2node_t, dl2leaf_t, dlclipnode_t)
const SIZEOF_DLEDGE = 8; // 2 unsigned ints
const SIZEOF_DLFACE = 28; // int planenum, int side, int firstedge, int numedges, int texinfo, byte styles[4], int lightofs
const SIZEOF_DL2NODE = 44; // int planenum, int children[2], float mins[3], float maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL2LEAF = 44; // int contents, int visofs, float mins[3], float maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]
const SIZEOF_DLCLIPNODE = 12; // int planenum, int children[2]
// 2PSB (Ironwail bspfile.h dl1node_t, dl1leaf_t): BSP2's int fields with short bounds
const SIZEOF_DL1NODE = 32; // int planenum, int children[2], short mins[3], short maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL1LEAF = 32; // int contents, int visofs, short mins[3], short maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]

const SIZEOF_TEXINFO = 40; // float vecs[2][4], int miptex, int flags
const SIZEOF_DPLANE = 20; // float normal[3], float dist, int type
/** On-disk byte size of a `dmodel_t` entry in `LUMP_MODELS`. */
export const SIZEOF_DMODEL: number = 64; // float mins[3], maxs[3], origin[3], int headnode[4], int visleafs, int firstface, int numfaces

// miptex header size is 16 (name) + 4 (width) + 4 (height) + 4*4 (offsets) = 40
const SIZEOF_MIPTEX = 40;
const ANIM_CYCLE = 2;
const FLT_MAX = 3.4028234663852886e+38;

/**
 * Validates that a lump's `[fileofs, fileofs + filelen]` span falls within
 * `bytes.byteLength` before reading, raising `COM_HostError` or `Sys_Error`
 * instead of letting typed arrays throw a raw `RangeError`.
 */
export function validateLumpBounds(
  bytes: Uint8Array,
  lump: lump_t,
  caller: string,
  modName: string,
  useHostError = false,
): void {
  if (
    lump.fileofs < 0 ||
    lump.filelen < 0 ||
    lump.fileofs + lump.filelen > bytes.byteLength
  ) {
    const msg = caller + ": lump out of bounds in " + modName;
    if (useHostError === true) {
      COM_HostError(msg);
    }
    Sys_Error(msg);
  }
}

/**
 * Classifies a `*` liquid texture name into its `SURF_DRAW*` bit (`Ironwail`
 * `gl_model.c` `Mod_TextureTypeFromName`, liquids only).
 */
export function Mod_LiquidFlagFromName(texname: string): number {
  if (texname.startsWith("lava", 1)) return SURF_DRAWLAVA;
  if (texname.startsWith("slime", 1)) return SURF_DRAWSLIME;
  if (texname.startsWith("tele", 1)) return SURF_DRAWTELE;
  return SURF_DRAWWATER;
}

/**
 * Decodes `LUMP_TEXTURES` (`Mod_LoadTextures`), copying miptex pixel blobs
 * via bulk `Uint8Array.set`, uploading textures or initializing sky layers,
 * applying external texture overrides, and linking `+0..+9` / `+A..+J`
 * animated texture rings.
 */
export function loadTextures(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "Mod_LoadTextures", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen === 0) {
    loadmodel.textures = null;
    return;
  }

  const bytes = ctx.bytes;
  const view = ctx.view;

  // Deliberate deviation: the C trusts the counts and offsets in the lump
  // and reads past it on a bad map. A typed array throws a RangeError or
  // reads undefined instead, so reject a lump too short for its own
  // directory and drop miptexes whose header lies outside the lump.
  if (filelen < 4) {
    Sys_Error("Mod_LoadTextures: funny lump size in " + loadmodel.name);
  }
  const nummiptex = view.getInt32(fileofs, true);
  if (nummiptex < 0 || 4 + nummiptex * 4 > filelen) {
    Sys_Error(
      "Mod_LoadTextures: bad miptex count " + nummiptex + " in " +
        loadmodel.name,
    );
  }

  loadmodel.numtextures = nummiptex;
  const textures = new Array<texture_t | null>(nummiptex);
  loadmodel.textures = textures;
  const loadClientAssets = Mod_LoadClientAssets();

  for (let i = 0; i < nummiptex; i++) {
    const dataofs = view.getInt32(fileofs + 4 + i * 4, true);
    if (dataofs === -1) {
      textures[i] = null;
      continue;
    }

    if (dataofs < 0 || dataofs + SIZEOF_MIPTEX > filelen) {
      Con_Printf(
        "Mod_LoadTextures: miptex " + i + " offset " + dataofs +
          " outside lump in " + loadmodel.name + "\n",
      );
      textures[i] = null; // drawn as r_notexture_mip
      continue;
    }

    // miptex_t at bytes + fileofs + dataofs
    const mtOfs = fileofs + dataofs;
    const name = readString(bytes, mtOfs, 16);
    const width = view.getUint32(mtOfs + 16, true);
    const height = view.getUint32(mtOfs + 20, true);

    // Deliberate deviation (QuakeSpasm): a zero sized texture is skipped
    // with a warning.
    if (width === 0 || height === 0) {
      Con_Printf(
        "Zero sized texture " + name + " in " + loadmodel.name + "!\n",
      );
      textures[i] = null; // drawn as r_notexture_mip
      continue;
    }

    // QuakeSpasm and Ironwail gl_model.c Mod_LoadTextures: a Con_Warning,
    // not id's Sys_Error, after the zero size check. Nothing here depends on
    // the alignment; the mip offsets come from the file. Both skip it for
    // BSPVERSION_QUAKE64, which Mod_LoadBrushModel never loads.
    if ((width & 15) !== 0 || (height & 15) !== 0) {
      Con_Warning(
        "Texture " + name + " (" + width + " x " + height +
          ") is not 16 aligned\n",
      );
    }

    const totalPixels = Math.floor((width * height / 64) * 85);

    const tx = new texture_t();
    textures[i] = tx;

    tx.name = name;
    tx.width = width;
    tx.height = height;
    for (let j = 0; j < MIPLEVELS; j++) {
      tx.offsets[j] = view.getUint32(mtOfs + 24 + j * 4, true);
    }

    // Copy the pixel data (follows the miptex header in the file)
    tx.pixels = new Uint8Array(totalPixels);

    // Deliberate deviation (QuakeSpasm, ericw): pixels running past the
    // end of the lump are copied up to the lump's end; the rest stay 0.
    let copy = totalPixels;
    if (dataofs + SIZEOF_MIPTEX + totalPixels > filelen) {
      Con_DPrintf("Texture " + name + " extends past end of lump\n");
      copy = Math.max(0, filelen - (dataofs + SIZEOF_MIPTEX));
    }

    if (copy > 0) {
      const srcStart = mtOfs + SIZEOF_MIPTEX;
      tx.pixels.set(bytes.subarray(srcStart, srcStart + copy));
    }

    if (name.substring(0, 3) === "sky") {
      Mod_InitSkyHook(tx);
    } else {
      // Turbulent ('*') textures are drawn unlit with no emissive map, so
      // splitting out fullbright pixels would black them out (*lava1 is
      // entirely fullbright).
      const splitFullbright = name[0] !== "*";
      // QuakeSpasm/Ironwail (ericw): '{' textures are fences, TEXPREF_ALPHA,
      // drawn alpha-tested (Ironwail TEXTYPE_CUTOUT, SURF_DRAWFENCE)
      const fence = name[0] === "{";
      tx.gl_texture = GL_LoadTexture(
        name,
        tx.width,
        tx.height,
        tx.pixels,
        true,
        fence,
        splitFullbright,
        false,
        fence,
      );
      if (loadClientAssets === true) {
        loadExternalTexture(ctx, tx);
      }
    }
  }

  // sequence the animations
  for (let i = 0; i < nummiptex; i++) {
    const tx = textures[i];
    if (tx === null || tx.name.charAt(0) !== "+") {
      continue;
    }
    if (tx.anim_next !== null) {
      continue; // already sequenced
    }

    // find the number of frames in the animation
    const anims: (texture_t | null)[] = new Array<texture_t | null>(10).fill(
      null,
    );
    const altanims: (texture_t | null)[] = new Array<texture_t | null>(10).fill(
      null,
    );

    let max = tx.name.charCodeAt(1);
    let altmax = 0;

    if (max >= 97 && max <= 122) { // 'a'..'z'
      max -= 32;
    }
    if (max >= 48 && max <= 57) { // '0'..'9'
      max -= 48;
      altmax = 0;
      anims[max] = tx;
      max++;
    } else if (max >= 65 && max <= 74) { // 'A'..'J'
      altmax = max - 65;
      max = 0;
      altanims[altmax] = tx;
      altmax++;
    } else {
      Sys_Error("Bad animating texture " + tx.name);
    }

    for (let j = i + 1; j < nummiptex; j++) {
      const tx2 = textures[j];
      if (tx2 === null || tx2.name.charAt(0) !== "+") {
        continue;
      }
      if (tx2.name.substring(2) !== tx.name.substring(2)) {
        continue;
      }

      let num = tx2.name.charCodeAt(1);
      if (num >= 97 && num <= 122) { // 'a'..'z'
        num -= 32;
      }
      if (num >= 48 && num <= 57) { // '0'..'9'
        num -= 48;
        anims[num] = tx2;
        if (num + 1 > max) {
          max = num + 1;
        }
      } else if (num >= 65 && num <= 74) { // 'A'..'J'
        num -= 65;
        altanims[num] = tx2;
        if (num + 1 > altmax) {
          altmax = num + 1;
        }
      } else {
        Sys_Error("Bad animating texture " + tx.name);
      }
    }

    // link them all together
    for (let j = 0; j < max; j++) {
      const tx2 = anims[j];
      if (tx2 === null) {
        Sys_Error("Missing frame " + j + " of " + tx.name);
      }
      tx2.anim_total = max * ANIM_CYCLE;
      tx2.anim_min = j * ANIM_CYCLE;
      tx2.anim_max = (j + 1) * ANIM_CYCLE;
      tx2.anim_next = anims[(j + 1) % max];
      if (altmax !== 0) {
        tx2.alternate_anims = altanims[0];
      }
    }

    for (let j = 0; j < altmax; j++) {
      const tx2 = altanims[j];
      if (tx2 === null) {
        Sys_Error("Missing frame " + j + " of " + tx.name);
      }
      tx2.anim_total = altmax * ANIM_CYCLE;
      tx2.anim_min = j * ANIM_CYCLE;
      tx2.anim_max = (j + 1) * ANIM_CYCLE;
      tx2.anim_next = altanims[(j + 1) % altmax];
      if (max !== 0) {
        tx2.alternate_anims = anims[0];
      }
    }
  }
}

/**
 * Validates `LUMP_LIGHTING` bounds and populates `ctx.mod.lightdata` from
 * external `.lit`, BSPX `RGBLIGHTING`, or the monochrome BSP lump
 * (`Mod_LoadLighting`).
 */
export function loadLighting(ctx: BspLoadContext, lump: lump_t): void {
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", ctx.mod.name);
  loadLightingData(ctx, lump.fileofs, lump.filelen);
}

/** Decodes `LUMP_VISIBILITY` into `ctx.mod.visdata` (`Mod_LoadVisibility`). */
export function loadVisibility(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  if (lump.filelen === 0) {
    loadmodel.visdata = null;
    return;
  }

  loadmodel.visdata = ctx.bytes.slice(
    lump.fileofs,
    lump.fileofs + lump.filelen,
  );
}

/**
 * Decodes `LUMP_ENTITIES` into `ctx.mod.entities` (`Mod_LoadEntities`),
 * preferring a QuakeSpasm external `.ent` / `@<crc>.ent` file when
 * `external_ents` is non-zero.
 */
export function loadEntities(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const raw = ctx.bytes.subarray(lump.fileofs, lump.fileofs + lump.filelen);

  if (external_ents.value !== 0) {
    const ents = loadExternalEntities(ctx, raw);
    if (ents !== null) {
      loadmodel.entities = ents;
      return;
    }
  }

  loadmodel.entities = lump.filelen === 0 ?
    null :
    readString(raw, 0, raw.length);
}

/** Decodes `LUMP_VERTEXES` into slab-packed `mvertex_t` entries (`Mod_LoadVertexes`). */
export function loadVertexes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DVERTEX !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DVERTEX;
  const view = ctx.view;
  const out = new Array<mvertex_t>(count);

  loadmodel.vertexes = out;
  loadmodel.numvertexes = count;

  const slab = new ArrayBuffer(count * SIZEOF_DVERTEX);
  for (let i = 0; i < count; i++) {
    const v = new mvertex_t(slab, i * SIZEOF_DVERTEX);
    const base = fileofs + i * SIZEOF_DVERTEX;
    v.position[0] = view.getFloat32(base, true);
    v.position[1] = view.getFloat32(base + 4, true);
    v.position[2] = view.getFloat32(base + 8, true);
    out[i] = v;
  }
}

/**
 * Decodes `LUMP_EDGES` (`Mod_LoadEdges`) into `count + 1` slab-packed `medge_t`
 * entries (16-bit vertex indices for BSP29; 32-bit for `2PSB` / `BSP2`).
 */
export function loadEdges(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  let size: number;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DEDGE;
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DLEDGE;
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<medge_t>(count + 1);

  loadmodel.edges = out;
  loadmodel.numedges = count;

  const slab = new ArrayBuffer((count + 1) * 8);
  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count; i++) {
        const e = new medge_t(slab, i * 8);
        const base = fileofs + i * SIZEOF_DEDGE;
        e.v[0] = view.getUint16(base, true);
        e.v[1] = view.getUint16(base + 2, true);
        out[i] = e;
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count; i++) {
        const e = new medge_t(slab, i * 8);
        const base = fileofs + i * SIZEOF_DLEDGE;
        e.v[0] = view.getUint32(base, true);
        e.v[1] = view.getUint32(base + 4, true);
        out[i] = e;
      }
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  // +1 slot (matches C allocation)
  out[count] = new medge_t(slab, count * 8);
}

/** Decodes `LUMP_SURFEDGES` into a signed `Int32Array` (`Mod_LoadSurfedges`). */
export function loadSurfedges(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % 4 !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / 4;
  const view = ctx.view;
  const out = new Int32Array(count);

  loadmodel.surfedges = out;
  loadmodel.numsurfedges = count;

  for (let i = 0; i < count; i++) {
    out[i] = view.getInt32(fileofs + i * 4, true);
  }
}

/**
 * Decodes `LUMP_PLANES` (`Mod_LoadPlanes`), allocating `count * 2` slab-packed
 * `mplane_t` entries to match WinQuake's over-allocation.
 */
export function loadPlanes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DPLANE !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DPLANE;
  const view = ctx.view;
  const out = new Array<mplane_t>(count * 2); // allocate 2x like C code

  loadmodel.planes = out;
  loadmodel.numplanes = count;

  const slab = new ArrayBuffer(count * 2 * 12);
  for (let i = 0; i < count; i++) {
    const p = new mplane_t(slab, i * 12);
    const base = fileofs + i * SIZEOF_DPLANE;
    let bits = 0;

    for (let j = 0; j < 3; j++) {
      p.normal[j] = view.getFloat32(base + j * 4, true);
      if (p.normal[j] < 0) {
        bits |= 1 << j;
      }
    }

    p.dist = view.getFloat32(base + 12, true);
    p.type = view.getInt32(base + 16, true);
    p.signbits = bits;

    out[i] = p;
  }

  // Fill remaining slots (C allocates count*2)
  for (let i = count; i < count * 2; i++) {
    out[i] = new mplane_t(slab, i * 12);
  }
}

/** Decodes `LUMP_TEXINFO` into slab-packed `mtexinfo_t` entries (`Mod_LoadTexinfo`). */
export function loadTexinfo(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_TEXINFO !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_TEXINFO;
  const view = ctx.view;
  const out = new Array<mtexinfo_t>(count);

  loadmodel.texinfo = out;
  loadmodel.numtexinfo = count;

  const vecsSlab = new ArrayBuffer(count * 32); // two vec4 each
  const textures = loadmodel.textures;

  for (let i = 0; i < count; i++) {
    const ti = new mtexinfo_t(vecsSlab, i * 32);
    const base = fileofs + i * SIZEOF_TEXINFO;

    // Read vecs[2][4] = 8 floats
    for (let j = 0; j < 4; j++) {
      ti.vecs[0][j] = view.getFloat32(base + j * 4, true);
    }
    for (let j = 0; j < 4; j++) {
      ti.vecs[1][j] = view.getFloat32(base + 16 + j * 4, true);
    }

    // Compute mipadjust from vector lengths
    const len1 = Length(ti.vecs[0]); // only first 3 components matter
    const len2 = Length(ti.vecs[1]);
    const lenAvg = (len1 + len2) / 2;
    if (lenAvg < 0.32) {
      ti.mipadjust = 4;
    } else if (lenAvg < 0.49) {
      ti.mipadjust = 3;
    } else if (lenAvg < 0.99) {
      ti.mipadjust = 2;
    } else {
      ti.mipadjust = 1;
    }

    const miptex = view.getInt32(base + 32, true);
    ti.flags = view.getInt32(base + 36, true);

    if (textures === null) {
      ti.texture = model_state.r_notexture_mip; // checkerboard texture
      ti.flags = 0;
    } else {
      if (miptex >= loadmodel.numtextures) {
        Sys_Error("miptex >= loadmodel->numtextures");
      }
      const tex = miptex >= 0 ? textures[miptex] : null;
      if (tex === null || tex === undefined) {
        ti.texture = model_state.r_notexture_mip; // texture not found
        ti.flags = 0;
      } else {
        ti.texture = tex;
      }
    }

    out[i] = ti;
  }
}

/**
 * Computes `s.texturemins` and `s.extents` from the surface's projected vertex
 * coordinates (`Ironwail` `gl_model.c` `CalcSurfaceExtents` with `±FLT_MAX`
 * seeds and `MAX_SURFACE_EXTENTS` cap).
 */
export function calcSurfaceExtents(
  ctx: BspLoadContext,
  s: msurface_t,
): void {
  const loadmodel = ctx.mod;
  // id seeds 999999 / -99999. Ironwail (gl_model.c CalcSurfaceExtents) uses
  // +/-FLT_MAX. Both give the same result for any face inside the old seeds
  // (any BSP29 map id could build, and every shipped map); only a face
  // entirely beyond them (possible in BSP2) differs, where id's is wrong.
  let mins0 = FLT_MAX;
  let mins1 = FLT_MAX;
  let maxs0 = -FLT_MAX;
  let maxs1 = -FLT_MAX;

  const tex = s.texinfo;
  const surfedges = loadmodel.surfedges;
  const edges = loadmodel.edges;
  const vertexes = loadmodel.vertexes;
  if (
    tex === null ||
    surfedges === null ||
    edges === null ||
    vertexes === null
  ) {
    Sys_Error(
      "CalcSurfaceExtents: missing surface geometry in " + loadmodel.name,
    );
  }

  const vec0 = tex.vecs[0];
  const vec1 = tex.vecs[1];

  for (let i = 0; i < s.numedges; i++) {
    const e = surfedges[s.firstedge + i];
    const v = e >= 0 ? vertexes[edges[e].v[0]] : vertexes[edges[-e].v[1]];

    const p = v.position;
    const val0 = p[0] * vec0[0] + p[1] * vec0[1] + p[2] * vec0[2] + vec0[3];
    const val1 = p[0] * vec1[0] + p[1] * vec1[1] + p[2] * vec1[2] + vec1[3];
    if (val0 < mins0) mins0 = val0;
    if (val0 > maxs0) maxs0 = val0;
    if (val1 < mins1) mins1 = val1;
    if (val1 > maxs1) maxs1 = val1;
  }

  for (let i = 0; i < 2; i++) {
    const bmins = Math.floor((i === 0 ? mins0 : mins1) / 16);
    const bmaxs = Math.ceil((i === 0 ? maxs0 : maxs1) / 16);

    s.texturemins[i] = bmins * 16;
    s.extents[i] = (bmaxs - bmins) * 16;
    // Deliberate deviation (QuakeSpasm/Ironwail): was 512 in GLQuake.
    // 2000 gives at most 126 luxels a side, which still fits one
    // BLOCK_WIDTH x BLOCK_HEIGHT lightmap and blocklights (gl_lightmap.ts).
    if (
      (tex.flags & TEX_SPECIAL) === 0 &&
      s.extents[i] > MAX_SURFACE_EXTENTS
    ) {
      Sys_Error("Bad surface extents");
    }
  }
}

/**
 * Decodes `LUMP_FACES` (`Mod_LoadFaces`) into slab-packed `msurface_t` entries,
 * computing surface extents, lighting offsets, sky/liquid draw flags, and
 * polygon subdivisions.
 */
export function loadFaces(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  let size: number;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DFACE;
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DLFACE;
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const bytes = ctx.bytes;
  const view = ctx.view;
  const out = new Array<msurface_t>(count);

  loadmodel.surfaces = out;
  loadmodel.numsurfaces = count;
  loadmodel.haslitwater = false;

  const planes = loadmodel.planes;
  const texinfos = loadmodel.texinfo;
  if (count > 0 && (planes === null || texinfos === null)) {
    Sys_Error("Mod_LoadFaces: missing planes or texinfo in " + loadmodel.name);
  }

  const slabBytes = MSURFACE_SLAB_BYTES();
  const slab = new ArrayBuffer(count * slabBytes);
  for (let surfnum = 0; surfnum < count; surfnum++) {
    const s = new msurface_t(slab, surfnum * slabBytes);
    const base = fileofs + surfnum * size;

    let planenum: number;
    let side: number;
    let texinfon: number;
    let stylesofs: number;
    let lightofs: number;
    switch (ctx.format) {
      case BSP_FORMAT_29:
        s.firstedge = view.getInt32(base + 4, true);
        s.numedges = view.getInt16(base + 8, true);
        planenum = view.getInt16(base, true); // dface_t planenum is a short
        side = view.getInt16(base + 2, true);
        texinfon = view.getInt16(base + 10, true);
        stylesofs = 12;
        lightofs = view.getInt32(base + 16, true);
        break;
      case BSP_FORMAT_2PSB:
      case BSP_FORMAT_BSP2:
        s.firstedge = view.getInt32(base + 8, true);
        s.numedges = view.getInt32(base + 12, true);
        planenum = view.getInt32(base, true);
        side = view.getInt32(base + 4, true);
        texinfon = view.getInt32(base + 16, true);
        stylesofs = 20;
        lightofs = view.getInt32(base + 24, true);
        break;
      default: {
        const _exhaustive: never = ctx.format;
        return _exhaustive;
      }
    }

    s.flags = 0;
    if (side !== 0) {
      s.flags |= SURF_PLANEBACK;
    }

    if (planes !== null) {
      s.plane = planes[planenum];
    }
    if (texinfos !== null) {
      s.texinfo = texinfos[texinfon];
    }

    calcSurfaceExtents(ctx, s);

    // lighting info
    for (let i = 0; i < MAXLIGHTMAPS; i++) {
      s.styles[i] = bytes[base + stylesofs + i];
    }

    if (lightofs === -1) {
      s.samples = null;
    } else {
      // Ironwail: lightofs * 3 into RGB data from a .lit
      s.samples = loadmodel.lightdata;
      s.sampleOffset = loadmodel.litfile === true ? lightofs * 3 : lightofs;
      s.rgbsamples = loadmodel.litfile;
    }

    // set the drawing flags
    const tex = s.texinfo !== null ? s.texinfo.texture : null;
    if (tex !== null && tex.name.substring(0, 3) === "sky") {
      s.flags |= SURF_DRAWSKY | SURF_DRAWTILED;
      Mod_SubdivideSurfaceHook(s);
      out[surfnum] = s;
      continue;
    }

    if (tex !== null && tex.name.charAt(0) === "*") {
      // Deliberate deviation (QuakeSpasm/Ironwail Mod_LoadFaces, lit water):
      // only a TEX_SPECIAL liquid is tiled (unlit, with GLQuake's huge
      // extents). A liquid face a compiler lit (no TEX_SPECIAL) keeps its
      // real extents and gets a lightmap, which gl_water.ts uses while
      // r_litwater is on; with samples, it marks the map as having lit water.
      s.flags |= SURF_DRAWTURB;
      if (s.texinfo !== null && (s.texinfo.flags & TEX_SPECIAL) !== 0) {
        s.flags |= SURF_DRAWTILED;
        for (let i = 0; i < 2; i++) {
          s.extents[i] = 16384;
          s.texturemins[i] = -8192;
        }
      } else if (s.samples !== null && loadmodel.haslitwater === false) {
        Con_DPrintf("Map has lit water\n");
        loadmodel.haslitwater = true;
      }
      s.flags |= Mod_LiquidFlagFromName(tex.name);

      Mod_SubdivideSurfaceHook(s);
      out[surfnum] = s;
      continue;
    }

    out[surfnum] = s;
  }
}

/**
 * Recursively links each BSP node and leaf's `parent` pointer starting from
 * `node` (`Mod_SetParent`). Uses `isLeafNode` narrowing with zero type casts.
 */
export function setParent(
  node: mnode_t | mleaf_t,
  parent: mnode_t | null,
): void {
  node.parent = parent;
  if (isLeafNode(node)) {
    return;
  }
  const child0 = node.children[0];
  if (child0 !== null) {
    setParent(child0, node);
  }
  const child1 = node.children[1];
  if (child1 !== null) {
    setParent(child1, node);
  }
}

/**
 * Decodes `LUMP_NODES` (`Mod_LoadNodes` / Ironwail `_S`, `_L1`, `_L2`) into
 * slab-packed `mnode_t` entries, resolves child node/leaf references without
 * mutating hidden classes, and links parent pointers via `setParent`.
 */
export function loadNodes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DNODE;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
      size = SIZEOF_DL1NODE;
      errPrefix = "Mod_LoadNodes";
      break;
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DL2NODE;
      errPrefix = "Mod_LoadNodes";
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<mnode_t>(count);

  loadmodel.nodes = out;
  loadmodel.numnodes = count;

  const planes = loadmodel.planes;
  const leafs = loadmodel.leafs;
  if (count > 0 && (planes === null || leafs === null)) {
    Sys_Error("Mod_LoadNodes: missing planes or leafs in " + loadmodel.name);
  }

  // Child numbers, resolved once every node and leaf exists: nodeChild[ 2 * i + j ]
  // is the node index, or -1 for a leaf, whose index is in leafChild[ 2 * i + j ].
  // (A property added then deleted per node would put every node in slow
  // dictionary mode, which the BSP walks in physics and rendering pay for.)
  const nodeChild = new Int32Array(count * 2);
  const leafChild = new Int32Array(count * 2);
  const slab = new ArrayBuffer(count * 24);

  for (let i = 0; i < count; i++) {
    const node = new mnode_t(slab, i * 24);
    const base = fileofs + i * size;

    const planenum = view.getInt32(base, true);
    if (planes !== null) {
      node.plane = planes[planenum];
    }

    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
      case BSP_FORMAT_2PSB: {
        if (ctx.format === BSP_FORMAT_BSP2) {
          for (let j = 0; j < 3; j++) {
            node.minmaxs[j] = view.getFloat32(base + 12 + j * 4, true);
            node.minmaxs[3 + j] = view.getFloat32(base + 24 + j * 4, true);
          }
          node.firstsurface = view.getUint32(base + 36, true);
          node.numsurfaces = view.getUint32(base + 40, true);
        } else {
          for (let j = 0; j < 3; j++) {
            node.minmaxs[j] = view.getInt16(base + 12 + j * 2, true);
            node.minmaxs[3 + j] = view.getInt16(base + 18 + j * 2, true);
          }
          node.firstsurface = view.getUint32(base + 24, true);
          node.numsurfaces = view.getUint32(base + 28, true);
        }

        // Ironwail: _L1 takes child 0 as a node, _L2 as leaf -1 - 0 (leaf 0)
        const firstnode = ctx.format === BSP_FORMAT_2PSB ? 0 : 1;
        for (let j = 0; j < 2; j++) {
          let c = view.getInt32(base + 4 + j * 4, true);
          if (c >= firstnode && c < count) {
            nodeChild[i * 2 + j] = c;
          } else {
            c = -1 - c; // C: 0xffffffff - p; -1 is leaf 0
            if (c < 0 || c >= loadmodel.numleafs) {
              Con_Printf(
                "Mod_LoadNodes: invalid leaf index " + c +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              c = 0; // map it to the solid leaf
            }
            nodeChild[i * 2 + j] = -1;
            leafChild[i * 2 + j] = c;
          }
        }
        break;
      }
      case BSP_FORMAT_29: {
        for (let j = 0; j < 3; j++) {
          node.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          node.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        node.firstsurface = view.getUint16(base + 20, true);
        node.numsurfaces = view.getUint16(base + 22, true);

        for (let j = 0; j < 2; j++) {
          // Deliberate deviation (QuakeSpasm Mod_LoadNodes_S): read the child
          // unsigned so maps with more than 32767 nodes, or leafs past
          // 32767, load. The C reads a signed short.
          let p = view.getUint16(base + 4 + j * 2, true);
          if (p < count) {
            nodeChild[i * 2 + j] = p; // resolved after all nodes are created
          } else {
            p = 65535 - p; // note this uses 65535 intentionally, -1 is leaf 0
            if (p >= loadmodel.numleafs) {
              Con_Printf(
                "Mod_LoadNodes: invalid leaf index " + p +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              p = 0; // map it to the solid leaf
            }
            nodeChild[i * 2 + j] = -1;
            leafChild[i * 2 + j] = p;
          }
        }
        break;
      }
      default: {
        const _exhaustive: never = ctx.format;
        return _exhaustive;
      }
    }

    out[i] = node;
  }

  // Resolve children references now that all nodes and leafs exist
  if (leafs !== null) {
    for (let i = 0; i < count; i++) {
      const node = out[i];
      for (let j = 0; j < 2; j++) {
        const ci = nodeChild[i * 2 + j];
        node.children[j] = ci >= 0 ? out[ci] : leafs[leafChild[i * 2 + j]];
      }
    }
  }

  if (count > 0) {
    setParent(out[0], null);
  }
}

/**
 * Decodes `LUMP_LEAFS` (or external `.vis` BSP29 leafs passed via `source`)
 * into slab-packed `mleaf_t` entries (`Mod_LoadLeafs` / Ironwail `_S`, `_L1`,
 * `_L2`), sizes the reusable PVS buffers, and flags underwater surfaces.
 */
export function loadLeafs(
  ctx: BspLoadContext,
  lump: lump_t,
  source: Uint8Array = ctx.bytes,
): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DLEAF;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
      size = SIZEOF_DL1LEAF;
      errPrefix = "Mod_ProcessLeafs";
      break;
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DL2LEAF;
      errPrefix = "Mod_ProcessLeafs";
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  validateLumpBounds(source, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;

  // Deliberate deviation: QuakeSpasm's BSP29 limit check (the C has none),
  // raised with Host_Error as Ironwail does so a bad map isn't fatal.
  // BSP2 and 2PSB leafs have none, as in Ironwail.
  if (ctx.format === BSP_FORMAT_29 && count > MAX_MAP_LEAFS) {
    COM_HostError(
      "Mod_LoadLeafs: " + count + " leafs exceeds limit of " + MAX_MAP_LEAFS +
        ".",
    );
  }

  const view = source === ctx.bytes ?
    ctx.view :
    new DataView(source.buffer, source.byteOffset, source.byteLength);
  const out = new Array<mleaf_t>(count);

  loadmodel.leafs = out;
  loadmodel.numleafs = count;

  // size the PVS rows now so Mod_LeafPVS never allocates per frame
  Mod_AllocVisBuffers(count);

  const marksurfaces = loadmodel.marksurfaces;
  const slabBytes = MLEAF_SLAB_BYTES();
  const slab = new ArrayBuffer(count * slabBytes);

  for (let i = 0; i < count; i++) {
    const leaf = new mleaf_t(slab, i * slabBytes);
    leaf._leafIndex = i; // store index for PVS checks (C uses pointer arithmetic: leaf - sv.worldmodel->leafs)
    const base = fileofs + i * size;

    let firstmarksurfaceIdx: number;
    let ambientofs: number;
    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getFloat32(base + 8 + j * 4, true);
          leaf.minmaxs[3 + j] = view.getFloat32(base + 20 + j * 4, true);
        }
        firstmarksurfaceIdx = view.getUint32(base + 32, true);
        leaf.nummarksurfaces = view.getUint32(base + 36, true);
        ambientofs = 40;
        break;
      case BSP_FORMAT_2PSB:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          leaf.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        firstmarksurfaceIdx = view.getUint32(base + 20, true);
        leaf.nummarksurfaces = view.getUint32(base + 24, true);
        ambientofs = 28;
        break;
      case BSP_FORMAT_29:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          leaf.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        firstmarksurfaceIdx = view.getUint16(base + 20, true);
        leaf.nummarksurfaces = view.getUint16(base + 22, true);
        ambientofs = 24;
        break;
      default: {
        const _exhaustive: never = ctx.format;
        return _exhaustive;
      }
    }

    leaf.contents = view.getInt32(base, true);

    // In C: leaf->firstmarksurface = loadmodel->marksurfaces + firstmarksurface;
    // This is a pointer into the marksurfaces array (which is an array of msurface_t*)
    // In JS we store the sub-array so leaf.firstmarksurface[j] works like C
    const slice = marksurfaces !== null ?
      marksurfaces.slice(
        firstmarksurfaceIdx,
        firstmarksurfaceIdx + leaf.nummarksurfaces,
      ) :
      [];
    leaf.firstmarksurface = slice;

    const visofs = view.getInt32(base + 4, true);
    if (visofs < 0) {
      leaf.compressed_vis = null;
      leaf.compressed_vis_offset = 0;
    } else {
      leaf.compressed_vis = loadmodel.visdata;
      leaf.compressed_vis_offset = visofs;
    }

    leaf.efrags = null;

    for (let j = 0; j < 4; j++) {
      leaf.ambient_sound_level[j] = source[base + ambientofs + j];
    }

    // gl underwater warp
    if (leaf.contents !== CONTENTS_EMPTY) {
      for (let j = 0; j < leaf.nummarksurfaces; j++) {
        slice[j].flags |= SURF_UNDERWATER;
      }
    }

    out[i] = leaf;
  }
}

/**
 * Decodes `LUMP_CLIPNODES` (`Mod_LoadClipnodes`) into slab-packed
 * `dclipnode_t` entries and binds collision hulls 1 (player) and 2 (shambler)
 * to the shared `clipnodes` array.
 */
export function loadClipnodes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DCLIPNODE;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DLCLIPNODE;
      errPrefix = "Mod_LoadClipnodes";
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<dclipnode_t>(count);

  loadmodel.clipnodes = out;
  loadmodel.numclipnodes = count;

  // hull 1 - player standing
  const hull1 = loadmodel.hulls[1];
  hull1.clipnodes = out;
  hull1.firstclipnode = 0;
  hull1.lastclipnode = count - 1;
  hull1.planes = loadmodel.planes;
  hull1.clip_mins[0] = -16;
  hull1.clip_mins[1] = -16;
  hull1.clip_mins[2] = -24;
  hull1.clip_maxs[0] = 16;
  hull1.clip_maxs[1] = 16;
  hull1.clip_maxs[2] = 32;

  // hull 2 - shambler
  const hull2 = loadmodel.hulls[2];
  hull2.clipnodes = out;
  hull2.firstclipnode = 0;
  hull2.lastclipnode = count - 1;
  hull2.planes = loadmodel.planes;
  hull2.clip_mins[0] = -32;
  hull2.clip_mins[1] = -32;
  hull2.clip_mins[2] = -24;
  hull2.clip_maxs[0] = 32;
  hull2.clip_maxs[1] = 32;
  hull2.clip_maxs[2] = 64;

  const slab = new ArrayBuffer(count * 8);
  for (let i = 0; i < count; i++) {
    const cn = new dclipnode_t(slab, i * 8);
    const base = fileofs + i * size;

    cn.planenum = view.getInt32(base, true);

    // Deliberate deviation (QuakeSpasm Mod_LoadClipnodes): bounds check,
    // with Host_Error as Ironwail has it
    if (cn.planenum < 0 || cn.planenum >= loadmodel.numplanes) {
      COM_HostError("Mod_LoadClipnodes: planenum out of bounds");
    }

    switch (ctx.format) {
      case BSP_FORMAT_29:
        // Deliberate deviation (QuakeSpasm): read the children unsigned so
        // maps with more than 32767 clipnodes load; values at or past count
        // are contents (-1 to -15) once 65536 is taken off.
        cn.children[0] = view.getUint16(base + 4, true);
        cn.children[1] = view.getUint16(base + 6, true);
        if (cn.children[0] >= count) {
          cn.children[0] -= 65536;
        }
        if (cn.children[1] >= count) {
          cn.children[1] -= 65536;
        }
        break;
      case BSP_FORMAT_2PSB:
      case BSP_FORMAT_BSP2:
        // Ironwail has no bounds check here either ("Spike: FIXME")
        cn.children[0] = view.getInt32(base + 4, true);
        cn.children[1] = view.getInt32(base + 8, true);
        break;
      default: {
        const _exhaustive: never = ctx.format;
        return _exhaustive;
      }
    }

    out[i] = cn;
  }
}

/**
 * Decodes `LUMP_MARKSURFACES` (`Mod_LoadMarksurfaces`) into `msurface_t`
 * references, throwing `COM_HostError` on misaligned sizes or out-of-range
 * surface indices as in Ironwail.
 */
export function loadMarksurfaces(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  // Deliberate deviation (Ironwail Mod_LoadMarksurfaces): Host_Error, not
  // Sys_Error, for both checks
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name, true);

  let size: number;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = 2;
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = 4;
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    COM_HostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<msurface_t>(count);

  loadmodel.marksurfaces = out;
  loadmodel.nummarksurfaces = count;

  const surfaces = loadmodel.surfaces;
  if (count > 0 && surfaces === null) {
    COM_HostError("Mod_ParseMarksurfaces: bad surface number");
  }

  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count; i++) {
        const j = view.getUint16(fileofs + i * 2, true);
        if (j >= loadmodel.numsurfaces || surfaces === null) {
          COM_HostError("Mod_ParseMarksurfaces: bad surface number");
        }
        out[i] = surfaces[j];
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count; i++) {
        const j = view.getUint32(fileofs + i * 4, true);
        if (j >= loadmodel.numsurfaces || surfaces === null) {
          COM_HostError("Mod_ParseMarksurfaces: bad surface number");
        }
        out[i] = surfaces[j];
      }
      break;
    default: {
      const _exhaustive: never = ctx.format;
      return _exhaustive;
    }
  }
}

/** Decodes `LUMP_MODELS` into `dmodel_t` submodel headers (`Mod_LoadSubmodels`). */
export function loadSubmodels(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DMODEL !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DMODEL;
  const view = ctx.view;
  const out = new Array<dmodel_t>(count);

  loadmodel.submodels = out;
  loadmodel.numsubmodels = count;

  for (let i = 0; i < count; i++) {
    const sm = new dmodel_t();
    const base = fileofs + i * SIZEOF_DMODEL;

    for (let j = 0; j < 3; j++) {
      // spread the mins / maxs by a pixel
      sm.mins[j] = view.getFloat32(base + j * 4, true) - 1;
      sm.maxs[j] = view.getFloat32(base + 12 + j * 4, true) + 1;
      sm.origin[j] = view.getFloat32(base + 24 + j * 4, true);
    }

    for (let j = 0; j < MAX_MAP_HULLS; j++) {
      sm.headnode[j] = view.getInt32(base + 36 + j * 4, true);
    }

    sm.visleafs = view.getInt32(base + 52, true);
    sm.firstface = view.getInt32(base + 56, true);
    sm.numfaces = view.getInt32(base + 60, true);

    out[i] = sm;
  }
}
