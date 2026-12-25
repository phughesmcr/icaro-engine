/**
 * BSP29, RMQ `2PSB`, and `BSP2` geometry, texture, lighting, and surface lump
 * parsers (`loadTextures`, `sequenceAnimatedTextures`, `loadLighting`,
 * `loadVertexes`, `loadEdges`, `loadSurfedges`, `loadTexinfo`,
 * `calcSurfaceExtents`, `loadFaces`, `loadMarksurfaces`), and liquid-flag
 * classification (`modLiquidFlagFromName`).
 *
 * Every parser takes an explicit `BspLoadContext`, validates lump bounds before
 * reading, and switches exhaustively on `ctx.format`.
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
import { assertNever } from "../../platform/assert_never.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import { FLT_MAX } from "../mathlib.ts";
import {
  MAX_LIGHTMAP_SAMPLES,
  MAX_SURFACE_EXTENTS,
  SURF_DRAWLAVA,
  SURF_DRAWSKY,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  SURF_PLANEBACK,
  SurfaceTable,
  TexinfoTable,
  Texture,
} from "./types_brush.ts";
import {
  applyFaceLightmaps,
  FaceLight,
  faceSamplesFit,
  parseFaceLightmaps,
} from "./bsp_lightscale.ts";
import {
  glLoadTexture,
  modHasUploader,
  modInitSkyHook,
  modLoadClientAssets,
} from "./known.ts";
import { readString } from "./cache.ts";
import { modelState } from "./model_state.ts";
import {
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
  modelName: string,
): void {
  for (let j = 0; j < count; j++) {
    const tx = frames[j];
    if (tx === null) {
      comHostError(
        "Missing frame " + j + " of " + baseName + " in " + modelName,
      );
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
  modelName: string,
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
        comHostError("Bad animating texture " + tx.name + " in " + modelName);
      }
    }

    // QuakeSpasm Mod_CheckAnimTextureArrayQ64: a Quake 64 set with a frame
    // missing stays unanimated instead of stopping the load
    if (quake64 && anims.slice(0, max).includes(null)) continue;

    // link them all together
    linkAnimRing(
      anims,
      max,
      altmax !== 0 ? altanims[0] : null,
      tx.name,
      modelName,
    );
    linkAnimRing(
      altanims,
      altmax,
      max !== 0 ? anims[0] : null,
      tx.name,
      modelName,
    );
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
    comHostError("Mod_LoadTextures: funny lump size in " + loadmodel.name);
  }
  const nummiptex = view.getInt32(fileofs, true);
  if (nummiptex < 0 || 4 + nummiptex * 4 > filelen) {
    comHostError(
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

  sequenceAnimatedTextures(textures, nummiptex, loadmodel.name, quake64);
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

/** Decodes `LUMP_VERTEXES`, three floats a vertex (`Mod_LoadVertexes`). */
export function loadVertexes(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DVERTEX !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DVERTEX;
  const view = ctx.view;
  const out = new Float32Array(count * 3);

  loadmodel.vertexes = out;
  loadmodel.numvertexes = count;

  for (let i = 0; i < out.length; i++) {
    out[i] = view.getFloat32(fileofs + i * 4, true);
  }
}

/**
 * Decodes `LUMP_EDGES` (`Mod_LoadEdges`), two vertex numbers an edge (16-bit in
 * BSP29; 32-bit in `2PSB` / `BSP2`).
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
      return assertNever(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Uint32Array((count + 1) * 2); // +1 edge (matches C allocation)

  loadmodel.edges = out;
  loadmodel.numedges = count;

  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count * 2; i++) {
        out[i] = view.getUint16(fileofs + i * 2, true);
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count * 2; i++) {
        out[i] = view.getUint32(fileofs + i * 4, true);
      }
      break;
    default:
      return assertNever(ctx.format);
  }
}

/** Decodes `LUMP_SURFEDGES` into a signed `Int32Array` (`Mod_LoadSurfedges`). */
export function loadSurfedges(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % 4 !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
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

/** Decodes `LUMP_TEXINFO` (`Mod_LoadTexinfo`). */
export function loadTexinfo(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_TEXINFO !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_TEXINFO;
  const view = ctx.view;
  const out = new TexinfoTable(count);

  loadmodel.texinfo = out;
  loadmodel.numtexinfo = count;

  const textures = loadmodel.textures;

  for (let i = 0; i < count; i++) {
    const base = fileofs + i * SIZEOF_TEXINFO;

    // vecs[2][4]
    for (let j = 0; j < 8; j++) {
      out.vecs[i * 8 + j] = view.getFloat32(base + j * 4, true);
    }

    const miptex = view.getInt32(base + 32, true);
    if (textures !== null && miptex >= loadmodel.numtextures) {
      comHostError("miptex >= numtextures in " + loadmodel.name);
    }
    const tex = textures !== null && miptex >= 0 ? textures[miptex] : null;
    if (tex === null) {
      out.texture[i] = modelState.rNotextureMip; // checkerboard texture
      out.flags[i] = 0;
    } else {
      out.texture[i] = tex;
      out.flags[i] = view.getInt32(base + 36, true);
    }
  }
}

/**
 * Computes the texturemins and extents of face `surf` in `face` from its
 * projected vertex coordinates, rounded to its lightmap samples
 * (`face.lmshift`) (`Ironwail` `gl_model.c` `CalcSurfaceExtents` with
 * `±FLT_MAX` seeds and `MAX_SURFACE_EXTENTS` cap; the sample size is
 * `Quakespasm-Spiked`'s). A face with its own lightmap vectors has its size
 * already: only its edges are checked. Returns `false` for a scaled face with
 * too many samples to light.
 */
function calcSurfaceExtents(
  ctx: BspLoadContext,
  surfaces: SurfaceTable,
  surf: number,
  face: FaceLight,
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

  const texinfo = loadmodel.texinfo;
  const surfedges = loadmodel.surfedges;
  const edges = loadmodel.edges;
  const vertexes = loadmodel.vertexes;
  if (
    texinfo === null ||
    surfedges === null ||
    edges === null ||
    vertexes === null
  ) {
    comHostError(
      "CalcSurfaceExtents: missing surface geometry in " + loadmodel.name,
    );
  }

  const vecs = texinfo.vecs;
  const vec0 = surfaces.texinfo[surf] * 8; // its S vector, then its T vector
  const vec1 = vec0 + 4;
  const firstedge = surfaces.firstedge[surf];

  // Deliberate deviation: the C reads past the edges and vertexes. Mod_LoadFaces
  // checked the surfedge range; these are the edge and vertex each one names,
  // the ones the renderer reads too.
  const numedges = edges.length / 2; // the C's count + 1
  const numvertexes = vertexes.length / 3;
  for (let i = 0; i < surfaces.numedges[surf]; i++) {
    const e = surfedges[firstedge + i];
    const edge = e >= 0 ? e : -e;
    if (edge >= numedges) {
      comHostError(
        "CalcSurfaceExtents: bad edge " + e + " in " + loadmodel.name,
      );
    }
    const vnum = edges[edge * 2 + (e >= 0 ? 0 : 1)];
    // the renderer reads edge 0's end (surfaceVertex), so check both of its
    if (
      vnum >= numvertexes || (e === 0 && edges[1] >= numvertexes)
    ) {
      comHostError(
        "CalcSurfaceExtents: bad vertex in edge " + e + " in " + loadmodel.name,
      );
    }
    const x = vertexes[vnum * 3];
    const y = vertexes[vnum * 3 + 1];
    const z = vertexes[vnum * 3 + 2];
    // The C's float val: summed in double, then rounded, as light compilers do.
    // Unrounded, a scaled texture can end just past a sample and the face reads
    // its lightmap one sample too wide.
    const val0 = Math.fround(
      x * vecs[vec0] + y * vecs[vec0 + 1] + z * vecs[vec0 + 2] +
        vecs[vec0 + 3],
    );
    const val1 = Math.fround(
      x * vecs[vec1] + y * vecs[vec1 + 1] + z * vecs[vec1 + 2] +
        vecs[vec1 + 3],
    );
    if (val0 < mins0) mins0 = val0;
    if (val0 > maxs0) maxs0 = val0;
    if (val1 < mins1) mins1 = val1;
    if (val1 > maxs1) maxs1 = val1;
  }

  if (face.decoupled) return true;

  let fits = true;
  const special = (texinfo.flags[surfaces.texinfo[surf]] & TEX_SPECIAL) !== 0;
  const scale = 1 << face.lmshift;
  for (let i = 0; i < 2; i++) {
    const bmins = Math.floor((i === 0 ? mins0 : mins1) / scale);
    const bmaxs = Math.ceil((i === 0 ? maxs0 : maxs1) / scale);

    face.texturemins[i] = bmins * scale;
    face.extents[i] = (bmaxs - bmins) * scale;
    // Deliberate deviation (QuakeSpasm/Ironwail): was 512 in GLQuake.
    // 2000 gives at most 126 luxels a side, which still fits one
    // BLOCK_WIDTH x BLOCK_HEIGHT lightmap and blocklights (lightmap.ts).
    if (special) continue;
    if (face.lmshift === 4) {
      if (face.extents[i] > MAX_SURFACE_EXTENTS) {
        comHostError("Bad surface extents in " + loadmodel.name);
      }
    } else if (bmaxs - bmins >= MAX_LIGHTMAP_SAMPLES) {
      // Quakespasm-Spiked shrinks the face's lightmap and carries on
      conWarning("%s: Bad surface extents\n", loadmodel.name);
      face.extents[i] = 0;
      fits = false;
    }
  }
  return fits;
}

/**
 * Decodes `LUMP_FACES` (`Mod_LoadFaces`), computing surface extents, lighting
 * offsets and sky/liquid draw flags.
 *
 * Deliberate deviation: the C makes the sky's and the liquids' polygons here.
 * world_desc.ts makes each when it writes the surface's vertices.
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
      return assertNever(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const bytes = ctx.bytes;
  const view = ctx.view;
  const drawn = modHasUploader();
  const out = new SurfaceTable(count, drawn);

  loadmodel.surfaces = out;
  loadmodel.numsurfaces = count;
  loadmodel.haslitwater = false;

  const planes = loadmodel.planes;
  const texinfos = loadmodel.texinfo;
  if (count > 0 && (planes === null || texinfos === null)) {
    comHostError(
      "Mod_LoadFaces: missing planes or texinfo in " + loadmodel.name,
    );
  }
  const numplanes = loadmodel.numplanes;
  const numtexinfo = texinfos !== null ? texinfos.length : 0;
  const numsurfedges = loadmodel.surfedges !== null ?
    loadmodel.surfedges.length :
    0;

  // BSPX lightmap scale lumps, and how many samples their offsets may reach
  const lightmaps = parseFaceLightmaps(ctx, count);
  const numsamples = loadmodel.lightdata === null ?
    0 :
    loadmodel.lightdata.length / (loadmodel.litfile === true ? 3 : 1);
  if (drawn && lightmaps !== null && lightmaps.decoupled !== null) {
    out.lmvecs = new Float32Array(count * 8);
  }
  const face = new FaceLight();
  for (let surfnum = 0; surfnum < count; surfnum++) {
    const base = fileofs + surfnum * size;

    let firstedge: number;
    let numedges: number;
    let planenum: number;
    let side: number;
    let texinfon: number;
    let stylesofs: number;
    let lightofs: number;
    switch (ctx.format) {
      case BSP_FORMAT_29:
        firstedge = view.getInt32(base + 4, true);
        numedges = view.getInt16(base + 8, true);
        planenum = view.getInt16(base, true); // dface_t planenum is a short
        side = view.getInt16(base + 2, true);
        texinfon = view.getInt16(base + 10, true);
        stylesofs = 12;
        lightofs = view.getInt32(base + 16, true);
        break;
      case BSP_FORMAT_2PSB:
      case BSP_FORMAT_BSP2:
        firstedge = view.getInt32(base + 8, true);
        numedges = view.getInt32(base + 12, true);
        planenum = view.getInt32(base, true);
        side = view.getInt32(base + 4, true);
        texinfon = view.getInt32(base + 16, true);
        stylesofs = 20;
        lightofs = view.getInt32(base + 24, true);
        break;
      default:
        return assertNever(ctx.format);
    }

    let flags = side !== 0 ? SURF_PLANEBACK : 0;

    // Deliberate deviation: QuakeSpasm and Ironwail don't check these and
    // point past the planes, texinfo or surfedges; FTEQW rejects a bad
    // texinfo. The edge and vertex numbers are checked in calcSurfaceExtents.
    if (planenum < 0 || planenum >= numplanes) {
      comHostError(
        "Mod_LoadFaces: bad planenum " + planenum + " in " + loadmodel.name,
      );
    }
    if (texinfon < 0 || texinfon >= numtexinfo) {
      comHostError(
        "Mod_LoadFaces: bad texinfo " + texinfon + " in " + loadmodel.name,
      );
    }
    if (
      firstedge < 0 || numedges < 0 ||
      firstedge + numedges > numsurfedges
    ) {
      comHostError(
        "Mod_LoadFaces: bad surfedges in face " + surfnum + " in " +
          loadmodel.name,
      );
    }
    out.firstedge[surfnum] = firstedge;
    out.numedges[surfnum] = numedges;
    out.plane[surfnum] = planenum;
    out.texinfo[surfnum] = texinfon;

    // lighting info
    for (let i = 0; i < MAXLIGHTMAPS; i++) {
      face.styles[i] = bytes[base + stylesofs + i];
    }
    if (lightmaps !== null) {
      lightofs = applyFaceLightmaps(ctx, lightmaps, surfnum, face, lightofs);
    }

    // Deliberate deviation: Quakespasm-Spiked leaves a face it cannot light
    // with the samples; this one gets none, as does one whose BSPX offset
    // points outside the light data.
    if (
      !calcSurfaceExtents(ctx, out, surfnum, face) ||
      (lightmaps !== null && !faceSamplesFit(face, lightofs, numsamples))
    ) {
      lightofs = -1;
    }

    // Deliberate deviation: QuakeSpasm halves a Quake 64 offset (its samples
    // are 16 bits) before testing for -1, which C's division turns into 0.
    if (lightofs !== -1 && loadmodel.bspversion === BSPVERSION_QUAKE64) {
      lightofs = (lightofs / 2) | 0;
    }

    // Ironwail: lightofs * 3 into RGB data from a .lit
    const lit = lightofs !== -1 && loadmodel.lightdata !== null;
    out.sampleOffset[surfnum] = !lit ?
      -1 :
      loadmodel.litfile === true ?
      lightofs * 3 :
      lightofs;

    // set the drawing flags
    const tex = texinfos !== null ? texinfos.texture[texinfon] : null;
    if (tex !== null && tex.name.substring(0, 3) === "sky") {
      flags |= SURF_DRAWSKY | SURF_DRAWTILED;
    } else if (tex !== null && tex.name.charAt(0) === "*") {
      // Deliberate deviation (QuakeSpasm/Ironwail Mod_LoadFaces, lit water):
      // only a TEX_SPECIAL liquid is tiled (unlit, with GLQuake's huge
      // extents). A liquid face a compiler lit (no TEX_SPECIAL) keeps its
      // real extents and gets a lightmap, which water.ts uses while
      // r_litwater is on; with samples, it marks the map as having lit water.
      // Deliberate deviation: the C's GL_SubdivideSurface stops the engine
      // (Sys_Error "numverts") on a face this large, when the map is drawn
      if (numedges > 60) {
        comHostError(
          "Mod_LoadFaces: liquid face " + surfnum + " has " + numedges +
            " edges in " + loadmodel.name,
        );
      }
      flags |= SURF_DRAWTURB | modLiquidFlagFromName(tex.name);
      if (texinfos !== null && (texinfos.flags[texinfon] & TEX_SPECIAL) !== 0) {
        flags |= SURF_DRAWTILED;
        face.extents.fill(16384);
        face.texturemins.fill(-8192);
      } else if (lit && loadmodel.haslitwater === false) {
        conDPrintf("Map has lit water\n");
        loadmodel.haslitwater = true;
      }
    }
    out.flags[surfnum] = flags;

    if (!drawn) continue;
    out.texturemins.set(face.texturemins, surfnum * 2);
    out.extents.set(face.extents, surfnum * 2);
    out.styles.set(face.styles, surfnum * MAXLIGHTMAPS);
    out.lmshift[surfnum] = face.lmshift;
    if (out.lmvecs !== null) out.lmvecs.set(face.lmvecs, surfnum * 8);
  }
}

/**
 * Decodes `LUMP_MARKSURFACES` (`Mod_LoadMarksurfaces`), throwing `comHostError` on misaligned sizes or out-of-range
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
      return assertNever(ctx.format);
  }

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Int32Array(count);

  loadmodel.marksurfaces = out;
  loadmodel.nummarksurfaces = count;

  switch (ctx.format) {
    case BSP_FORMAT_29:
      for (let i = 0; i < count; i++) {
        const j = view.getUint16(fileofs + i * 2, true);
        if (j >= loadmodel.numsurfaces) {
          comHostError(
            "Mod_ParseMarksurfaces: bad surface number in " + loadmodel.name,
          );
        }
        out[i] = j;
      }
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      for (let i = 0; i < count; i++) {
        const j = view.getUint32(fileofs + i * 4, true);
        if (j >= loadmodel.numsurfaces) {
          comHostError(
            "Mod_ParseMarksurfaces: bad surface number in " + loadmodel.name,
          );
        }
        out[i] = j;
      }
      break;
    default:
      return assertNever(ctx.format);
  }
}
