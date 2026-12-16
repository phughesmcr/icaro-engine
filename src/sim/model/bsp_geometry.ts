/**
 * BSP29, RMQ `2PSB`, and `BSP2` geometry, texture, lighting, and surface lump
 * parsers (`loadTextures`, `sequenceAnimatedTextures`, `loadLighting`,
 * `loadVertexes`, `loadEdges`, `loadSurfedges`, `loadTexinfo`,
 * `calcSurfaceExtents`, `loadFaces`, `loadMarksurfaces`), and liquid-flag
 * classification (`modLiquidFlagFromName`).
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
  BSPVERSION_QUAKE64,
  MAXLIGHTMAPS,
  MIPLEVELS,
  TEX_SPECIAL,
} from "./bspfile.ts";
import { sysError } from "../../platform/sys.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import { FLT_MAX, vectorLength } from "../mathlib.ts";
import {
  MAX_LIGHTMAP_SAMPLES,
  MAX_SURFACE_EXTENTS,
  MEdge,
  MSurface,
  MSURFACE_SLAB_BYTES,
  MTexInfo,
  MVertex,
  SURF_DRAWLAVA,
  SURF_DRAWSKY,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  SURF_PLANEBACK,
  Texture,
} from "./types.ts";
import {
  applyFaceLightmaps,
  faceSamplesFit,
  parseFaceLightmaps,
} from "./bsp_lightscale.ts";
import {
  glLoadTexture,
  modInitSkyHook,
  modLoadClientAssets,
  modPolyForUnlitSurfaceHook,
  modSubdivideSurfaceHook,
} from "./known.ts";
import { readString } from "./cache.ts";
import { modelState } from "./model_state.ts";
import {
  assertNeverFormat,
  BSP_FORMAT_29,
  BSP_FORMAT_2PSB,
  BSP_FORMAT_BSP2,
  type BspLoadContext,
  type Lump,
} from "./bsp_bspx.ts";
import {
  loadExternalTexture,
  loadLightGrid,
  loadLightingData,
} from "./bsp_external.ts";
import { validateLumpBounds } from "./bsp_tree.ts";

// On-disk structure sizes (must match the BSP file layout)
const SIZEOF_DVERTEX = 12; // 3 floats
const SIZEOF_DEDGE = 4; // 2 unsigned shorts
const SIZEOF_DFACE = 20; // short planenum, short side, int firstedge, short numedges, short texinfo, byte styles[4], int lightofs
// BSP2 (Ironwail bspfile.h dledge_t, dlface_t)
const SIZEOF_DLEDGE = 8; // 2 unsigned ints
const SIZEOF_DLFACE = 28; // int planenum, int side, int firstedge, int numedges, int texinfo, byte styles[4], int lightofs

const SIZEOF_TEXINFO = 40; // float vecs[2][4], int miptex, int flags

// miptex header size is 16 (name) + 4 (width) + 4 (height) + 4*4 (offsets) = 40
const SIZEOF_MIPTEX = 40;
// Quake 64's miptex64_t has a shift before the offsets
const SIZEOF_MIPTEX64 = SIZEOF_MIPTEX + 4;
const ANIM_CYCLE = 2;

/**
 * Classifies a `*` liquid texture name into its `SURF_DRAW*` bit (`Ironwail`
 * `gl_model.c` `Mod_TextureTypeFromName`, liquids only).
 */
export function modLiquidFlagFromName(texname: string): number {
  if (texname.startsWith("lava", 1)) return SURF_DRAWLAVA;
  if (texname.startsWith("slime", 1)) return SURF_DRAWSLIME;
  if (texname.startsWith("tele", 1)) return SURF_DRAWTELE;
  return SURF_DRAWWATER;
}

function linkAnimRing(
  frames: readonly (Texture | null)[],
  count: number,
  alternate: Texture | null,
  baseName: string,
): void {
  for (let j = 0; j < count; j++) {
    const tx = frames[j];
    if (tx === null) {
      sysError("Missing frame " + j + " of " + baseName);
    }
    tx.animTotal = count * ANIM_CYCLE;
    tx.animMin = j * ANIM_CYCLE;
    tx.animMax = (j + 1) * ANIM_CYCLE;
    tx.animNext = frames[(j + 1) % count];
    if (alternate !== null) {
      tx.alternateAnims = alternate;
    }
  }
}

/**
 * Links `+0..+9` primary and `+A..+J` alternate animated texture rings in place
 * (`WinQuake/gl_model.c` `Mod_LoadTextures` animation sequencing).
 */
function sequenceAnimatedTextures(
  textures: readonly (Texture | null)[],
  nummiptex: number,
  quake64 = false,
): void {
  for (let i = 0; i < nummiptex; i++) {
    const tx = textures[i];
    if (tx === null || tx.name.charAt(0) !== "+") {
      continue;
    }
    if (tx.animNext !== null) {
      continue; // already sequenced
    }

    // find the number of frames in the animation
    const anims = new Array<Texture | null>(10).fill(null);
    const altanims = new Array<Texture | null>(10).fill(null);
    let max = 0;
    let altmax = 0;
    const suffix = tx.name.substring(2);

    for (let j = i; j < nummiptex; j++) {
      const tx2 = textures[j];
      if (tx2 === null || tx2.name.charAt(0) !== "+") continue;
      if (j !== i && tx2.name.substring(2) !== suffix) continue;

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
        sysError("Bad animating texture " + tx.name);
      }
    }

    // QuakeSpasm Mod_CheckAnimTextureArrayQ64: a Quake 64 set with a frame
    // missing stays unanimated instead of stopping the load
    if (quake64 && anims.slice(0, max).includes(null)) continue;

    // link them all together
    linkAnimRing(anims, max, altmax !== 0 ? altanims[0] : null, tx.name);
    linkAnimRing(altanims, altmax, max !== 0 ? anims[0] : null, tx.name);
  }
}

/** WebGPU's default `maxTextureDimension2D`, which every device supports */
const MAX_MIPTEX_SIZE = 8192;

/**
 * Decodes `LUMP_TEXTURES` (`Mod_LoadTextures`), copying miptex pixel blobs
 * via bulk `Uint8Array.set`, uploading textures or initializing sky layers,
 * applying external texture overrides, and linking `+0..+9` / `+A..+J`
 * animated texture rings.
 */
export function loadTextures(ctx: BspLoadContext, lump: Lump): void {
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
    sysError("Mod_LoadTextures: funny lump size in " + loadmodel.name);
  }
  const nummiptex = view.getInt32(fileofs, true);
  if (nummiptex < 0 || 4 + nummiptex * 4 > filelen) {
    sysError(
      "Mod_LoadTextures: bad miptex count " + nummiptex + " in " +
        loadmodel.name,
    );
  }

  loadmodel.numtextures = nummiptex;
  const textures = new Array<Texture | null>(nummiptex);
  loadmodel.textures = textures;
  const loadClientAssets = modLoadClientAssets();
  const quake64 = loadmodel.bspversion === BSPVERSION_QUAKE64;
  const headerSize = quake64 ? SIZEOF_MIPTEX64 : SIZEOF_MIPTEX;

  for (let i = 0; i < nummiptex; i++) {
    const dataofs = view.getInt32(fileofs + 4 + i * 4, true);
    if (dataofs === -1) {
      textures[i] = null;
      continue;
    }

    if (dataofs < 0 || dataofs + headerSize > filelen) {
      conPrintf(
        "Mod_LoadTextures: miptex " + i + " offset " + dataofs +
          " outside lump in " + loadmodel.name + "\n",
      );
      textures[i] = null; // drawn as rNotextureMip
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
      conPrintf(
        "Zero sized texture " + name + " in " + loadmodel.name + "!\n",
      );
      textures[i] = null; // drawn as rNotextureMip
      continue;
    }

    // Deliberate deviation: QuakeSpasm allocates whatever the header says
    // (FTEQW skips a side over 0xffff). The pixel buffer is sized before the
    // lump is checked, so a tiny file could ask for gigabytes; nothing larger
    // than WebGPU's guaranteed texture size could be drawn anyway.
    if (width > MAX_MIPTEX_SIZE || height > MAX_MIPTEX_SIZE) {
      conPrintf(
        "Texture " + name + " (" + width + " x " + height + ") in " +
          loadmodel.name + " is too large\n",
      );
      textures[i] = null; // drawn as rNotextureMip
      continue;
    }

    // QuakeSpasm and Ironwail gl_model.c Mod_LoadTextures: a Con_Warning,
    // not id's Sys_Error, after the zero size check. Nothing here depends on
    // the alignment; the mip offsets come from the file. Both skip it for
    // Quake 64.
    if (!quake64 && ((width & 15) !== 0 || (height & 15) !== 0)) {
      conWarning(
        "Texture " + name + " (" + width + " x " + height +
          ") is not 16 aligned\n",
      );
    }

    const totalPixels = Math.floor((width * height / 64) * 85);

    const tx = new Texture();
    textures[i] = tx;

    tx.name = name;
    tx.width = width;
    tx.height = height;
    // @see QuakeSpasm Quake/bspfile.h miptex64_t.shift
    if (quake64) tx.shift = view.getUint32(mtOfs + 24, true);
    for (let j = 0; j < MIPLEVELS; j++) {
      tx.offsets[j] = view.getUint32(mtOfs + headerSize - 16 + j * 4, true);
    }

    // Deliberate deviation (QuakeSpasm, ericw): pixels running past the
    // end of the lump are copied up to the lump's end; the rest stay 0.
    // QuakeSpasm copies only the first mip of a Quake 64 texture.
    const stored = quake64 ? width * height : totalPixels;
    let copy = stored;
    if (dataofs + headerSize + stored > filelen) {
      conDPrintf("Texture " + name + " extends past end of lump\n");
      copy = Math.max(0, filelen - (dataofs + headerSize));
    }

    // Not in C: only the renderer reads the pixels, so a server keeps none
    if (loadClientAssets === false) continue;

    // Copy the pixel data (follows the miptex header in the file)
    tx.pixels = new Uint8Array(totalPixels);
    if (copy > 0) {
      const srcStart = mtOfs + headerSize;
      tx.pixels.set(bytes.subarray(srcStart, srcStart + copy));
    }

    if (name.substring(0, 3) === "sky") {
      modInitSkyHook(tx);
    } else {
      // Turbulent ('*') textures are drawn unlit with no emissive map, so
      // splitting out fullbright pixels would black them out (*lava1 is
      // entirely fullbright).
      const splitFullbright = name[0] !== "*";
      // QuakeSpasm/Ironwail (ericw): '{' textures are fences, TEXPREF_ALPHA,
      // drawn alpha-tested (Ironwail TEXTYPE_CUTOUT, SURF_DRAWFENCE)
      const fence = name[0] === "{";
      tx.glTexture = glLoadTexture(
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

  sequenceAnimatedTextures(textures, nummiptex, quake64);
}

/**
 * Validates `LUMP_LIGHTING` bounds and populates `ctx.mod.lightdata` from
 * external `.lit`, BSPX `RGBLIGHTING`, or the monochrome BSP lump
 * (`Mod_LoadLighting`).
 */
export function loadLighting(ctx: BspLoadContext, lump: Lump): void {
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", ctx.mod.name);
  loadLightingData(ctx, lump.fileofs, lump.filelen);
  loadLightGrid(ctx);
}

/** Decodes `LUMP_VERTEXES` into slab-packed `MVertex` entries (`Mod_LoadVertexes`). */
export function loadVertexes(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DVERTEX !== 0) {
    sysError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DVERTEX;
  const view = ctx.view;
  const out = new Array<MVertex>(count);

  loadmodel.vertexes = out;
  loadmodel.numvertexes = count;

  const slab = new ArrayBuffer(count * SIZEOF_DVERTEX);
  for (let i = 0; i < count; i++) {
    const v = new MVertex(slab, i * SIZEOF_DVERTEX);
    const base = fileofs + i * SIZEOF_DVERTEX;
    v.position[0] = view.getFloat32(base, true);
    v.position[1] = view.getFloat32(base + 4, true);
    v.position[2] = view.getFloat32(base + 8, true);
    out[i] = v;
  }
}

/**
 * Decodes `LUMP_EDGES` (`Mod_LoadEdges`) into `count + 1` slab-packed `MEdge`
 * entries (16-bit vertex indices for BSP29; 32-bit for `2PSB` / `BSP2`).
 */
export function loadEdges(ctx: BspLoadContext, lump: Lump): void {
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
    default:
      return assertNeverFormat(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    sysError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<MEdge>(count + 1);

  loadmodel.edges = out;
  loadmodel.numedges = count;

  const slab = new ArrayBuffer((count + 1) * 8);
  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count; i++) {
        const e = new MEdge(slab, i * 8);
        const base = fileofs + i * SIZEOF_DEDGE;
        e.v[0] = view.getUint16(base, true);
        e.v[1] = view.getUint16(base + 2, true);
        out[i] = e;
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count; i++) {
        const e = new MEdge(slab, i * 8);
        const base = fileofs + i * SIZEOF_DLEDGE;
        e.v[0] = view.getUint32(base, true);
        e.v[1] = view.getUint32(base + 4, true);
        out[i] = e;
      }
      break;
    default:
      return assertNeverFormat(ctx.format);
  }

  // +1 slot (matches C allocation)
  out[count] = new MEdge(slab, count * 8);
}

/** Decodes `LUMP_SURFEDGES` into a signed `Int32Array` (`Mod_LoadSurfedges`). */
export function loadSurfedges(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % 4 !== 0) {
    sysError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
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

/** Decodes `LUMP_TEXINFO` into slab-packed `MTexInfo` entries (`Mod_LoadTexinfo`). */
export function loadTexinfo(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_TEXINFO !== 0) {
    sysError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_TEXINFO;
  const view = ctx.view;
  const out = new Array<MTexInfo>(count);

  loadmodel.texinfo = out;
  loadmodel.numtexinfo = count;

  const vecsSlab = new ArrayBuffer(count * 32); // two vec4 each
  const textures = loadmodel.textures;

  for (let i = 0; i < count; i++) {
    const ti = new MTexInfo(vecsSlab, i * 32);
    const base = fileofs + i * SIZEOF_TEXINFO;

    // Read vecs[2][4] = 8 floats
    for (let j = 0; j < 4; j++) {
      ti.vecs[0][j] = view.getFloat32(base + j * 4, true);
    }
    for (let j = 0; j < 4; j++) {
      ti.vecs[1][j] = view.getFloat32(base + 16 + j * 4, true);
    }

    // Compute mipadjust from vector lengths
    const len1 = vectorLength(ti.vecs[0]); // only first 3 components matter
    const len2 = vectorLength(ti.vecs[1]);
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
      ti.texture = modelState.rNotextureMip; // checkerboard texture
      ti.flags = 0;
    } else {
      if (miptex >= loadmodel.numtextures) {
        sysError("miptex >= loadmodel->numtextures");
      }
      const tex = miptex >= 0 ? textures[miptex] : null;
      if (tex === null || tex === undefined) {
        ti.texture = modelState.rNotextureMip; // texture not found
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
 * coordinates, rounded to its lightmap samples (`s.lmshift`) (`Ironwail`
 * `gl_model.c` `CalcSurfaceExtents` with `±FLT_MAX` seeds and
 * `MAX_SURFACE_EXTENTS` cap; the sample size is `Quakespasm-Spiked`'s). A face
 * with its own lightmap vectors has its size already: only its edges are
 * checked. Returns `false` for a scaled face with too many samples to light.
 */
export function calcSurfaceExtents(
  ctx: BspLoadContext,
  s: MSurface,
): boolean {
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
    sysError(
      "CalcSurfaceExtents: missing surface geometry in " + loadmodel.name,
    );
  }

  const vec0 = tex.vecs[0];
  const vec1 = tex.vecs[1];

  // Deliberate deviation: the C reads past the edges and vertexes. Mod_LoadFaces
  // checked the surfedge range; these are the edge and vertex each one names,
  // the ones the renderer reads too.
  const numedges = edges.length; // the C's count + 1
  const numvertexes = vertexes.length;
  for (let i = 0; i < s.numedges; i++) {
    const e = surfedges[s.firstedge + i];
    const edge = e >= 0 ? e : -e;
    if (edge >= numedges) {
      comHostError("CalcSurfaceExtents: bad edge " + e);
    }
    const vnum = e >= 0 ? edges[edge].v[0] : edges[edge].v[1];
    // the renderer reads edge 0's v[1] (lindex > 0), so check both of its
    if (
      vnum >= numvertexes || (e === 0 && edges[0].v[1] >= numvertexes)
    ) {
      comHostError("CalcSurfaceExtents: bad vertex in edge " + e);
    }
    const v = vertexes[vnum];

    const p = v.position;
    // The C's float val: summed in double, then rounded, as light compilers do.
    // Unrounded, a scaled texture can end just past a sample and the face reads
    // its lightmap one sample too wide.
    const val0 = Math.fround(
      p[0] * vec0[0] + p[1] * vec0[1] + p[2] * vec0[2] + vec0[3],
    );
    const val1 = Math.fround(
      p[0] * vec1[0] + p[1] * vec1[1] + p[2] * vec1[2] + vec1[3],
    );
    if (val0 < mins0) mins0 = val0;
    if (val0 > maxs0) maxs0 = val0;
    if (val1 < mins1) mins1 = val1;
    if (val1 > maxs1) maxs1 = val1;
  }

  if (s.lmvecs !== null) return true;

  let fits = true;
  const scale = 1 << s.lmshift;
  for (let i = 0; i < 2; i++) {
    const bmins = Math.floor((i === 0 ? mins0 : mins1) / scale);
    const bmaxs = Math.ceil((i === 0 ? maxs0 : maxs1) / scale);

    s.texturemins[i] = bmins * scale;
    s.extents[i] = (bmaxs - bmins) * scale;
    // Deliberate deviation (QuakeSpasm/Ironwail): was 512 in GLQuake.
    // 2000 gives at most 126 luxels a side, which still fits one
    // BLOCK_WIDTH x BLOCK_HEIGHT lightmap and blocklights (lightmap.ts).
    if ((tex.flags & TEX_SPECIAL) !== 0) continue;
    if (s.lmshift === 4) {
      if (s.extents[i] > MAX_SURFACE_EXTENTS) {
        sysError("Bad surface extents");
      }
    } else if (bmaxs - bmins >= MAX_LIGHTMAP_SAMPLES) {
      // Quakespasm-Spiked shrinks the face's lightmap and carries on
      conWarning("%s: Bad surface extents\n", loadmodel.name);
      s.extents[i] = 0;
      fits = false;
    }
  }
  return fits;
}

/**
 * Decodes `LUMP_FACES` (`Mod_LoadFaces`) into slab-packed `MSurface` entries,
 * computing surface extents, lighting offsets, sky/liquid draw flags, and
 * polygon subdivisions.
 */
export function loadFaces(ctx: BspLoadContext, lump: Lump): void {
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
    default:
      return assertNeverFormat(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    sysError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const bytes = ctx.bytes;
  const view = ctx.view;
  const out = new Array<MSurface>(count);

  loadmodel.surfaces = out;
  loadmodel.numsurfaces = count;
  loadmodel.haslitwater = false;

  const planes = loadmodel.planes;
  const texinfos = loadmodel.texinfo;
  if (count > 0 && (planes === null || texinfos === null)) {
    sysError("Mod_LoadFaces: missing planes or texinfo in " + loadmodel.name);
  }
  const numplanes = loadmodel.numplanes;
  const numtexinfo = texinfos !== null ? texinfos.length : 0;
  const numsurfedges = loadmodel.surfedges !== null ?
    loadmodel.surfedges.length :
    0;

  const slabBytes = MSURFACE_SLAB_BYTES();
  const slab = new ArrayBuffer(count * slabBytes);
  // BSPX lightmap scale lumps, and how many samples their offsets may reach
  const lightmaps = parseFaceLightmaps(ctx, count);
  const numsamples = loadmodel.lightdata === null ?
    0 :
    loadmodel.lightdata.length / (loadmodel.litfile === true ? 3 : 1);
  for (let surfnum = 0; surfnum < count; surfnum++) {
    const s = new MSurface(slab, surfnum * slabBytes);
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
      default:
        return assertNeverFormat(ctx.format);
    }

    s.flags = 0;
    if (side !== 0) {
      s.flags |= SURF_PLANEBACK;
    }

    // Deliberate deviation: QuakeSpasm and Ironwail don't check these and
    // point past the planes, texinfo or surfedges; FTEQW rejects a bad
    // texinfo. The edge and vertex numbers are checked in calcSurfaceExtents.
    if (planenum < 0 || planenum >= numplanes) {
      comHostError("Mod_LoadFaces: bad planenum " + planenum);
    }
    if (texinfon < 0 || texinfon >= numtexinfo) {
      comHostError("Mod_LoadFaces: bad texinfo " + texinfon);
    }
    if (
      s.firstedge < 0 || s.numedges < 0 ||
      s.firstedge + s.numedges > numsurfedges
    ) {
      comHostError("Mod_LoadFaces: bad surfedges in face " + surfnum);
    }
    if (planes !== null) {
      s.plane = planes[planenum];
    }
    if (texinfos !== null) {
      s.texinfo = texinfos[texinfon];
    }

    // lighting info
    for (let i = 0; i < MAXLIGHTMAPS; i++) {
      s.styles[i] = bytes[base + stylesofs + i];
    }
    if (lightmaps !== null) {
      lightofs = applyFaceLightmaps(ctx, lightmaps, surfnum, s, lightofs);
    }

    // Deliberate deviation: Quakespasm-Spiked leaves a face it cannot light
    // with the samples; this one gets none, as does one whose BSPX offset
    // points outside the light data.
    if (
      !calcSurfaceExtents(ctx, s) ||
      (lightmaps !== null && !faceSamplesFit(s, lightofs, numsamples))
    ) {
      lightofs = -1;
    }

    // Deliberate deviation: QuakeSpasm halves a Quake 64 offset (its samples
    // are 16 bits) before testing for -1, which C's division turns into 0.
    if (lightofs !== -1 && loadmodel.bspversion === BSPVERSION_QUAKE64) {
      lightofs = (lightofs / 2) | 0;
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
      // One polygon per face, as QuakeSpasm and Ironwail do
      // (Mod_PolyForUnlitSurface): the sky is shaded per pixel, so it has no
      // seams to subdivide for
      modPolyForUnlitSurfaceHook(s);
      out[surfnum] = s;
      continue;
    }

    if (tex !== null && tex.name.charAt(0) === "*") {
      // Deliberate deviation (QuakeSpasm/Ironwail Mod_LoadFaces, lit water):
      // only a TEX_SPECIAL liquid is tiled (unlit, with GLQuake's huge
      // extents). A liquid face a compiler lit (no TEX_SPECIAL) keeps its
      // real extents and gets a lightmap, which water.ts uses while
      // r_litwater is on; with samples, it marks the map as having lit water.
      s.flags |= SURF_DRAWTURB;
      if (s.texinfo !== null && (s.texinfo.flags & TEX_SPECIAL) !== 0) {
        s.flags |= SURF_DRAWTILED;
        for (let i = 0; i < 2; i++) {
          s.extents[i] = 16384;
          s.texturemins[i] = -8192;
        }
      } else if (s.samples !== null && loadmodel.haslitwater === false) {
        conDPrintf("Map has lit water\n");
        loadmodel.haslitwater = true;
      }
      s.flags |= modLiquidFlagFromName(tex.name);

      modSubdivideSurfaceHook(s);
      out[surfnum] = s;
      continue;
    }

    out[surfnum] = s;
  }
}

/**
 * Decodes `LUMP_MARKSURFACES` (`Mod_LoadMarksurfaces`) into `MSurface`
 * references, throwing `comHostError` on misaligned sizes or out-of-range
 * surface indices as in Ironwail.
 */
export function loadMarksurfaces(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  // Deliberate deviation (Ironwail Mod_LoadMarksurfaces): Host_Error, not
  // sysError, for both checks
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  let size: number;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = 2;
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = 4;
      break;
    default:
      return assertNeverFormat(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<MSurface>(count);

  loadmodel.marksurfaces = out;
  loadmodel.nummarksurfaces = count;

  const surfaces = loadmodel.surfaces;
  if (count > 0 && surfaces === null) {
    comHostError("Mod_ParseMarksurfaces: bad surface number");
  }

  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count; i++) {
        const j = view.getUint16(fileofs + i * 2, true);
        if (j >= loadmodel.numsurfaces || surfaces === null) {
          comHostError("Mod_ParseMarksurfaces: bad surface number");
        }
        out[i] = surfaces[j];
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count; i++) {
        const j = view.getUint32(fileofs + i * 4, true);
        if (j >= loadmodel.numsurfaces || surfaces === null) {
          comHostError("Mod_ParseMarksurfaces: bad surface number");
        }
        out[i] = surfaces[j];
      }
      break;
    default:
      return assertNeverFormat(ctx.format);
  }
}
