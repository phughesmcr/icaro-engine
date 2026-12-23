/**
 * Quake `.mdl` alias model parser (`modLoadAliasModel`), background skin
 * flood-fill (`modFloodFillSkin`), Ironwail `.md5mesh` replacement lookup
 * (`modLoadMD5Replacement`, `modEnhancedAliasHeader`, `r_enhancedmodels`),
 * and QuakeSpasm extra-flag assignment (`modSetExtraFlags`, `nameInList`).
 *
 * Skins, display lists, and MD5 meshes are uploaded through `known.ts`
 * hooks (`model_upload.ts`); this module does not import `three`.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
 *
 * @module
 */

import {
  ALIAS_BASE_SIZE_RATIO,
  ALIAS_GROUP,
  ALIAS_SINGLE,
  ALIAS_SKIN_GROUP,
  ALIAS_SKIN_SINGLE,
  ALIAS_VERSION,
  type AliasFrameType,
  AliasHdr,
  type AliasSkinType,
  MAliasFrameDesc,
  MAX_LBM_HEIGHT,
  MAX_SKINS,
  MAXALIASFRAMES,
  MAXALIASTRIS_QS,
  MAXALIASVERTS,
  MAXALIASVERTS_QS,
  MTriangle,
  STVert,
} from "./types_alias.ts";
import {
  MD5_DONE,
  MD5_PENDING,
  MD5_UNTRIED,
  MF_HOLEY,
  mod_alias,
  MOD_NOLERP,
  MOD_NOSHADOW,
  type Model,
} from "./types.ts";
import { MSprite } from "./types_sprite.ts";
import type { CvarDesc } from "../../platform/cvar_desc.ts";
import {
  glLoadTexture,
  modGetFullbright,
  modGetNoLerpList,
  modGetNoShadowList,
  modHasUploader,
  modKnown,
  modKnownCount,
  modLoadClientAssets,
  modLoadExternalSkinHook,
  modLoadMD5MeshModelHook,
  modMakeAliasModelDisplayListsHook,
} from "./known.ts";
import { readString } from "./cache.ts";
import { urlCfgAssetPathIsSafe } from "../../platform/sys.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { comStripExtension } from "../../fs/path.ts";
import {
  comEnsureFile,
  comFileExists,
  comFindFile,
} from "../../fs/game_files.ts";
import { comErrorMessage } from "../../fs/pak_format.ts";
import { modelState } from "./model_state.ts";

/** The models the game draws at double size or fully lit. */
export interface ModelAssets {
  readonly doubleSizeModels: readonly string[];
  readonly fullLightModels: readonly string[];
}

/** What loading an alias model asks of the client that draws it. */
export interface AliasDeps {
  /** the client game's assets; empty where there is no client */
  modelAssets(): ModelAssets;
}

const NO_MODEL_ASSETS: ModelAssets = {
  doubleSizeModels: [],
  fullLightModels: [],
};

export const aliasDeps: AliasDeps = {
  modelAssets: () => NO_MODEL_ASSETS,
};

/** Fills aliasDeps; the wiring calls it (src/wire/client_calls.ts). */
export function aliasInstall(deps: AliasDeps): void {
  Object.assign(aliasDeps, deps);
}

const SIZEOF_MDL = 84;
const SIZEOF_DALIASSKINTYPE = 4;
const SIZEOF_DALIASSKINGROUP = 4;
const SIZEOF_DALIASSKININTERVAL = 4;
const SIZEOF_STVERT = 12;
const SIZEOF_DTRIANGLE = 16;
const SIZEOF_DALIASFRAMETYPE = 4;
const SIZEOF_DALIASFRAME = 24;
const SIZEOF_DALIASGROUP = 12;
const SIZEOF_DALIASINTERVAL = 4;
const SIZEOF_TRIVERTX = 4;

const FLOODFILL_FIFO_SIZE = 0x1000;
const FLOODFILL_FIFO_MASK = FLOODFILL_FIFO_SIZE - 1;
const floodFillFifoX = new Int16Array(FLOODFILL_FIFO_SIZE);
const floodFillFifoY = new Int16Array(FLOODFILL_FIFO_SIZE);

// Module-private scratch buffers reused across alias loads. They start empty
// and grow to the largest model loaded.
const scratchStverts: STVert[] = [];
const scratchTriangles: MTriangle[] = [];
let scratchPoseOffsets: Int32Array | null = null;

function getScratchStverts(count: number): STVert[] {
  while (scratchStverts.length < count) scratchStverts.push(new STVert());
  return scratchStverts;
}

function getScratchTriangles(count: number): MTriangle[] {
  while (scratchTriangles.length < count) {
    scratchTriangles.push(new MTriangle());
  }
  return scratchTriangles;
}

function getScratchPoseOffsets(): Int32Array {
  if (scratchPoseOffsets === null) {
    scratchPoseOffsets = new Int32Array(MAXALIASFRAMES);
  }
  return scratchPoseOffsets;
}

interface AliasLoadContext {
  readonly mod: Model;
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly header: AliasHdr;
  readonly poseOffsets: Int32Array;
  posenum: number;
}

/**
 * Sets `mod.mins`/`maxs` to the box around every vertex of every pose
 * (scale and scale_origin applied, in float32 as the C). Ironwail's yaw and
 * rotate bounds (`ymins`, `rmins`) are not ported: nothing here reads them.
 * The 2021 rerelease's MD5 replacement keeps the `.mdl`'s box
 * (`modLoadMD5Replacement`); Ironwail uses the MD5's.
 * @see QuakeSpasm Quake/gl_model.c Mod_CalcAliasBounds
 * @see Ironwail Quake/gl_model.c Mod_CalcAliasBounds
 */
function calcAliasBounds(
  mod: Model,
  header: AliasHdr,
  bytes: Uint8Array,
  poseOffsets: Int32Array,
): void {
  const mins = mod.mins;
  const maxs = mod.maxs;
  // Float32Array rounds FLT_MAX's double value to FLT_MAX
  mins[0] = mins[1] = mins[2] = 3.4028234663852886e38;
  maxs[0] = maxs[1] = maxs[2] = -3.4028234663852886e38;

  const numverts = header.numverts;
  for (let k = 0; k < 3; k++) {
    const scale = header.scale[k];
    const origin = header.scaleOrigin[k];
    let lo = mins[k];
    let hi = maxs[k];
    for (let i = 0; i < header.numposes; i++) {
      // TriVertx: v[3], lightnormalindex
      let o = poseOffsets[i] + k;
      for (let j = 0; j < numverts; j++, o += SIZEOF_TRIVERTX) {
        const v = Math.fround(Math.fround(bytes[o] * scale) + origin);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    mins[k] = lo;
    maxs[k] = hi;
  }
}

/** @see WinQuake/gl_model.c Mod_LoadAliasFrame */
function modLoadAliasFrame(
  ctx: AliasLoadContext,
  offset: number,
  frame: MAliasFrameDesc,
): number {
  const { mod, bytes, byteLength, header, poseOffsets } = ctx;

  // daliasframe_t: bboxmin (4 bytes), bboxmax (4 bytes), name (16 bytes) = 24 bytes
  const pinframe = offset + SIZEOF_DALIASFRAME;
  const nextOffset = pinframe + header.numverts * SIZEOF_TRIVERTX;
  if (nextOffset > byteLength) {
    comHostError(
      "Mod_LoadAliasFrame: " + mod.name + " is truncated (need " +
        nextOffset + " bytes, have " + byteLength + ")",
    );
  }

  frame.bboxmin.v[0] = bytes[offset];
  frame.bboxmin.v[1] = bytes[offset + 1];
  frame.bboxmin.v[2] = bytes[offset + 2];
  frame.bboxmax.v[0] = bytes[offset + 4];
  frame.bboxmax.v[1] = bytes[offset + 5];
  frame.bboxmax.v[2] = bytes[offset + 6];

  frame.name = readString(bytes, offset + 8, 16);

  frame.firstpose = ctx.posenum;
  frame.numposes = 1;

  // Deliberate deviation (QuakeSpasm): the C has no check
  if (ctx.posenum >= MAXALIASFRAMES) {
    comHostError(ctx.mod.name + ": posenum >= MAXALIASFRAMES");
  }

  // TriVertx data follows the header
  poseOffsets[ctx.posenum] = pinframe;
  ctx.posenum++;

  return nextOffset;
}

/** @see WinQuake/gl_model.c Mod_LoadAliasGroup */
function modLoadAliasGroup(
  ctx: AliasLoadContext,
  offset: number,
  frame: MAliasFrameDesc,
): number {
  const { mod, view, bytes, byteLength, header, poseOffsets } = ctx;

  // daliasgroup_t: int numframes, TriVertx bboxmin, TriVertx bboxmax = 12 bytes
  if (offset + SIZEOF_DALIASGROUP > byteLength) {
    comHostError(
      "Mod_LoadAliasGroup: " + mod.name + " is truncated at offset " + offset,
    );
  }

  const numframes = view.getInt32(offset, true);
  if (numframes < 1) {
    comHostError(
      "Mod_LoadAliasGroup: Invalid # of frames: " + numframes + " in " +
        mod.name,
    );
  }

  const intervalsEnd = offset + SIZEOF_DALIASGROUP +
    numframes * SIZEOF_DALIASINTERVAL;
  const frameStride = SIZEOF_DALIASFRAME + header.numverts * SIZEOF_TRIVERTX;
  const groupEnd = intervalsEnd + numframes * frameStride;
  if (groupEnd > byteLength) {
    comHostError(
      "Mod_LoadAliasGroup: " + mod.name + " is truncated (need " +
        groupEnd + " bytes, have " + byteLength + ")",
    );
  }

  frame.firstpose = ctx.posenum;
  frame.numposes = numframes;

  frame.bboxmin.v[0] = bytes[offset + 4];
  frame.bboxmin.v[1] = bytes[offset + 5];
  frame.bboxmin.v[2] = bytes[offset + 6];
  frame.bboxmax.v[0] = bytes[offset + 8];
  frame.bboxmax.v[1] = bytes[offset + 9];
  frame.bboxmax.v[2] = bytes[offset + 10];

  // Read interval from first interval
  frame.interval = view.getFloat32(offset + SIZEOF_DALIASGROUP, true);

  // Skip past all intervals
  let ptemp = intervalsEnd;

  for (let i = 0; i < numframes; i++) {
    // Deliberate deviation (QuakeSpasm): the C has no check
    if (ctx.posenum >= MAXALIASFRAMES) {
      comHostError(ctx.mod.name + ": posenum >= MAXALIASFRAMES");
    }

    poseOffsets[ctx.posenum] = ptemp + SIZEOF_DALIASFRAME;
    ctx.posenum++;

    ptemp += frameStride;
  }

  return ptemp;
}

/**
 * Flood-fills background pixels connected to `(0, 0)` with adjacent interior
 * skin colours so mipmapping does not bleed background haloes onto alias
 * polygons.
 *
 * Uses module-level scratch FIFO arrays so repeated calls perform zero
 * allocations.
 * @see WinQuake/gl_model.c Mod_FloodFillSkin
 */
export function modFloodFillSkin(
  skin: Uint8Array,
  skinwidth: number,
  skinheight: number,
): void {
  if (skinwidth <= 0 || skinheight <= 0 || skin.length === 0) {
    return;
  }

  const fillcolor = skin[0];
  const filledcolor = 0;
  // attempt to find opaque black (simplified; Quake uses d8to24table)
  // For now just use 0

  if (fillcolor === filledcolor || fillcolor === 255) {
    return;
  }

  let inpt = 0;
  let outpt = 0;

  floodFillFifoX[inpt] = 0;
  floodFillFifoY[inpt] = 0;
  inpt = (inpt + 1) & FLOODFILL_FIFO_MASK;

  while (outpt !== inpt) {
    const x = floodFillFifoX[outpt];
    const y = floodFillFifoY[outpt];
    let fdc = filledcolor;
    const posOfs = x + skinwidth * y;

    outpt = (outpt + 1) & FLOODFILL_FIFO_MASK;

    // FLOODFILL_STEP macro equivalent for each direction
    if (x > 0) {
      const neighbor = skin[posOfs - 1];
      if (neighbor === fillcolor) {
        skin[posOfs - 1] = 255;
        floodFillFifoX[inpt] = x - 1;
        floodFillFifoY[inpt] = y;
        inpt = (inpt + 1) & FLOODFILL_FIFO_MASK;
      } else if (neighbor !== 255) {
        fdc = neighbor;
      }
    }

    if (x < skinwidth - 1) {
      const neighbor = skin[posOfs + 1];
      if (neighbor === fillcolor) {
        skin[posOfs + 1] = 255;
        floodFillFifoX[inpt] = x + 1;
        floodFillFifoY[inpt] = y;
        inpt = (inpt + 1) & FLOODFILL_FIFO_MASK;
      } else if (neighbor !== 255) {
        fdc = neighbor;
      }
    }

    if (y > 0) {
      const neighbor = skin[posOfs - skinwidth];
      if (neighbor === fillcolor) {
        skin[posOfs - skinwidth] = 255;
        floodFillFifoX[inpt] = x;
        floodFillFifoY[inpt] = y - 1;
        inpt = (inpt + 1) & FLOODFILL_FIFO_MASK;
      } else if (neighbor !== 255) {
        fdc = neighbor;
      }
    }

    if (y < skinheight - 1) {
      const neighbor = skin[posOfs + skinwidth];
      if (neighbor === fillcolor) {
        skin[posOfs + skinwidth] = 255;
        floodFillFifoX[inpt] = x;
        floodFillFifoY[inpt] = y + 1;
        inpt = (inpt + 1) & FLOODFILL_FIFO_MASK;
      } else if (neighbor !== 255) {
        fdc = neighbor;
      }
    }

    skin[posOfs] = fdc;
  }
}

// Deliberate deviation (QuakeSpasm, gl_fullbrights 1): GLQuake has no
// fullbright pass on alias models, so glowing eyes and lights went dark in
// shade. Each skin also gets a fullbright mask (mesh.ts AliasMaterial).
/** @see WinQuake/gl_model.c Mod_LoadAllSkins */
function modLoadAllSkins(
  ctx: AliasLoadContext,
  offset: number,
  hasUploader: boolean,
): number {
  const { mod, view, bytes, byteLength, header } = ctx;
  const numskins = header.numskins;
  if (numskins < 1 || numskins > MAX_SKINS) {
    comHostError(
      "Mod_LoadAliasModel: Invalid # of skins: " + numskins + " in " + mod.name,
    );
  }

  const s = header.skinwidth * header.skinheight;
  // no palette (the Deno server never runs vidInit): no masks to make
  const splitFullbright = modGetFullbright() > 0;
  // MF_HOLEY (QuakeSpasm/Ironwail TEXPREF_ALPHA): index 255 is transparent;
  // mesh.ts alpha-tests these skins
  const holey = (mod.flags & MF_HOLEY) !== 0;

  let pos = offset;

  for (let i = 0; i < numskins; i++) {
    if (pos + SIZEOF_DALIASSKINTYPE > byteLength) {
      comHostError(
        "Mod_LoadAllSkins: " + mod.name + " is truncated at skin " + i,
      );
    }

    const rawSkinType = view.getInt32(pos, true);
    const skintype: AliasSkinType = rawSkinType === ALIAS_SKIN_SINGLE ?
      ALIAS_SKIN_SINGLE :
      ALIAS_SKIN_GROUP;

    switch (skintype) {
      case ALIAS_SKIN_SINGLE: {
        // Skin data starts after the type int
        const skinDataOfs = pos + SIZEOF_DALIASSKINTYPE;
        const nextPos = skinDataOfs + s;
        if (nextPos > byteLength) {
          comHostError(
            "Mod_LoadAllSkins: " + mod.name + " is truncated (need " +
              nextPos + " bytes, have " + byteLength + ")",
          );
        }
        const skin = bytes.subarray(skinDataOfs, nextPos);

        // with no renderer (dedicated, headless) nothing draws or remaps a skin
        if (hasUploader === true) {
          modFloodFillSkin(skin, header.skinwidth, header.skinheight);

          // Save 8 bit texels for player model remapping
          const texels = new Uint8Array(s);
          texels.set(skin);
          header.texels[i] = texels;
        }

        const name = mod.name + "_" + i;
        const gltexture = glLoadTexture(
          name,
          header.skinwidth,
          header.skinheight,
          skin,
          true,
          holey,
          splitFullbright,
          true,
        );
        header.glTextureNum[i][0] =
          header.glTextureNum[i][1] =
          header.glTextureNum[i][2] =
          header.glTextureNum[i][3] =
            gltexture;
        if (modLoadClientAssets() === true) { // QSS external skins
          modLoadExternalSkinHook(gltexture, name);
        }

        pos = nextPos;
        break;
      }

      case ALIAS_SKIN_GROUP: {
        // animating skin group
        pos += SIZEOF_DALIASSKINTYPE;
        if (pos + SIZEOF_DALIASSKINGROUP > byteLength) {
          comHostError(
            "Mod_LoadAllSkins: " + mod.name + " is truncated at skin group " +
              i,
          );
        }
        const groupskins = view.getInt32(pos, true); // daliasskingroup_t.numskins
        if (groupskins < 1) {
          comHostError(
            "Mod_LoadAllSkins: Invalid # of group skins: " + groupskins +
              " in " +
              mod.name,
          );
        }

        const intervalsEnd = pos + SIZEOF_DALIASSKINGROUP +
          groupskins * SIZEOF_DALIASSKININTERVAL;
        const groupEnd = intervalsEnd + groupskins * s;
        if (groupEnd > byteLength) {
          comHostError(
            "Mod_LoadAllSkins: " + mod.name + " is truncated (need " +
              groupEnd + " bytes, have " + byteLength + ")",
          );
        }

        pos = intervalsEnd;

        for (let j = 0; j < groupskins; j++) {
          const skin = bytes.subarray(pos, pos + s);
          if (hasUploader === true) {
            modFloodFillSkin(skin, header.skinwidth, header.skinheight);
          }

          if (j === 0 && hasUploader === true) {
            const texels = new Uint8Array(s);
            texels.set(skin);
            header.texels[i] = texels;
          }

          const name = mod.name + "_" + i + "_" + j;
          header.glTextureNum[i][j & 3] = glLoadTexture(
            name,
            header.skinwidth,
            header.skinheight,
            skin,
            true,
            holey,
            splitFullbright,
            true,
          );

          pos += s;
        }

        // fill remaining texture slots
        for (let j = groupskins; j < 4; j++) {
          header.glTextureNum[i][j & 3] =
            header.glTextureNum[i][j - groupskins];
        }
        break;
      }

      default: {
        const exhaustive: never = skintype;
        comHostError(
          "Mod_LoadAllSkins: invalid skin type " + exhaustive + " in " +
            mod.name,
        );
      }
    }
  }

  return pos;
}

/**
 * Parses a Quake `.mdl` binary buffer into an `AliasHdr`, attaches it to
 * `mod.cache.data`, uploads skins and builds display lists when a renderer
 * uploader is bound, applies QuakeSpasm extra flags, and checks for an
 * Ironwail `.md5mesh` replacement.
 * @see WinQuake/gl_model.c Mod_LoadAliasModel
 */
export function modLoadAliasModel(mod: Model, buffer: ArrayBuffer): void {
  const byteLength = buffer.byteLength;
  if (byteLength < SIZEOF_MDL) {
    comHostError(
      "Mod_LoadAliasModel: " + mod.name + " is truncated (" +
        byteLength + " bytes)",
    );
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // mdl_t header (84 bytes):
  //   0: ident, 4: version, 8: scale[3], 20: scaleOrigin[3],
  //   32: boundingradius, 36: eyeposition[3], 48: numskins,
  //   52: skinwidth, 56: skinheight, 60: numverts, 64: numtris,
  //   68: numframes, 72: synctype, 76: flags, 80: size
  const version = view.getInt32(4, true);
  if (version !== ALIAS_VERSION) {
    comHostError(
      mod.name + " has wrong version number (" + version + " should be " +
        ALIAS_VERSION + ")",
    );
  }

  const header = new AliasHdr();
  header.boundingradius = view.getFloat32(32, true);
  header.numskins = view.getInt32(48, true);
  header.skinwidth = view.getInt32(52, true);
  header.skinheight = view.getInt32(56, true);
  header.numverts = view.getInt32(60, true);
  header.numtris = view.getInt32(64, true);
  header.numframes = view.getInt32(68, true);

  if (header.skinwidth <= 0 || header.skinheight <= 0) {
    comHostError(
      "Mod_LoadAliasModel: " + mod.name + " has invalid skin dimensions (" +
        header.skinwidth + "x" + header.skinheight + ")",
    );
  }
  // Deliberate deviation (QuakeSpasm): a developer warning, not Sys_Error.
  // No buffer in the port is sized by MAX_LBM_HEIGHT.
  if (header.skinheight > MAX_LBM_HEIGHT) {
    conDPrintf(
      "model " + mod.name + " has a skin taller than " + MAX_LBM_HEIGHT + "\n",
    );
  }
  if (header.numverts <= 0) {
    comHostError("model " + mod.name + " has no vertices");
  }
  if (header.numverts > MAXALIASVERTS) {
    comHostError("model " + mod.name + " has too many vertices");
  }
  if (header.numverts > MAXALIASVERTS_QS) {
    conDPrintf(
      "model " + mod.name + " vertex count of " + header.numverts +
        " exceeds QS limit of " + MAXALIASVERTS_QS + "\n",
    );
  }
  if (header.numtris <= 0) {
    comHostError("model " + mod.name + " has no triangles");
  }
  // Ironwail: no triangle limit. The file's length bounds it (checked before
  // the buffers grow).
  if (header.numtris > MAXALIASTRIS_QS) {
    conDPrintf(
      "model " + mod.name + " triangle count of " + header.numtris +
        " exceeds QS limit of " + MAXALIASTRIS_QS + "\n",
    );
  }
  // Deliberate deviation (QuakeSpasm): the C checks only < 1, but every frame
  // takes a pose and more than MAXALIASFRAMES poses is its Sys_Error. Checked
  // here, before the frames are allocated, not after millions of them.
  if (header.numframes < 1 || header.numframes > MAXALIASFRAMES) {
    comHostError(
      "Mod_LoadAliasModel: Invalid # of frames: " + header.numframes + " in " +
        mod.name,
    );
  }

  header.size = view.getFloat32(80, true) * ALIAS_BASE_SIZE_RATIO;
  mod.synctype = view.getInt32(72, true);
  mod.numframes = header.numframes;
  mod.flags = view.getInt32(76, true);

  for (let i = 0; i < 3; i++) {
    header.scale[i] = view.getFloat32(8 + i * 4, true);
    header.scaleOrigin[i] = view.getFloat32(20 + i * 4, true);
    header.eyeposition[i] = view.getFloat32(36 + i * 4, true);
  }

  header.frames = new Array<MAliasFrameDesc>(header.numframes);
  for (let i = 0; i < header.numframes; i++) {
    header.frames[i] = new MAliasFrameDesc();
  }

  const ctx: AliasLoadContext = {
    mod,
    view,
    bytes,
    byteLength,
    header,
    poseOffsets: getScratchPoseOffsets(),
    posenum: 0,
  };

  const hasUploader = modHasUploader();

  // Keep modelState.loadmodel synchronized for model_upload.ts hooks
  // (glLoadTexture, glLoadExternalSkin, glMakeAliasModelDisplayLists).
  const prevLoadModel = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    // load the skins
    let pos = modLoadAllSkins(ctx, SIZEOF_MDL, hasUploader);

    // load base s and t vertices
    // STVert: int onseam, int s, int t = 12 bytes
    const stvertsEnd = pos + header.numverts * SIZEOF_STVERT;
    if (stvertsEnd > byteLength) {
      comHostError(
        "Mod_LoadAliasModel: " + mod.name + " is truncated in stverts",
      );
    }
    if (hasUploader === true) {
      const stverts = getScratchStverts(header.numverts);
      for (let i = 0; i < header.numverts; i++) {
        const o = pos + i * SIZEOF_STVERT;
        stverts[i].onseam = view.getInt32(o, true);
        stverts[i].s = view.getInt32(o + 4, true);
        stverts[i].t = view.getInt32(o + 8, true);
      }
    }
    pos = stvertsEnd;

    // load triangle lists
    // DTriangle: int facesfront, int vertindex[3] = 16 bytes
    const trisEnd = pos + header.numtris * SIZEOF_DTRIANGLE;
    if (trisEnd > byteLength) {
      comHostError(
        "Mod_LoadAliasModel: " + mod.name + " is truncated in triangles",
      );
    }
    if (hasUploader === true) {
      const triangles = getScratchTriangles(header.numtris);
      for (let i = 0; i < header.numtris; i++) {
        const o = pos + i * SIZEOF_DTRIANGLE;
        triangles[i].facesfront = view.getInt32(o, true);
        for (let j = 0; j < 3; j++) {
          const index = view.getInt32(o + 4 + j * 4, true);
          // Not in the C, which reads past the vertices
          if (index < 0 || index >= header.numverts) {
            comHostError(
              "Mod_LoadAliasModel: triangle " + i + " has bad vertex " + index +
                " in " + mod.name,
            );
          }
          triangles[i].vertindex[j] = index;
        }
      }
    }
    pos = trisEnd;

    // load the frames
    for (let i = 0; i < header.numframes; i++) {
      if (pos + SIZEOF_DALIASFRAMETYPE > byteLength) {
        comHostError(
          "Mod_LoadAliasModel: " + mod.name + " is truncated at frame " + i,
        );
      }
      const rawFrameType = view.getInt32(pos, true);
      const frametype: AliasFrameType = rawFrameType === ALIAS_SINGLE ?
        ALIAS_SINGLE :
        ALIAS_GROUP;

      switch (frametype) {
        case ALIAS_SINGLE:
          pos = modLoadAliasFrame(
            ctx,
            pos + SIZEOF_DALIASFRAMETYPE,
            header.frames[i],
          );
          break;
        case ALIAS_GROUP:
          pos = modLoadAliasGroup(
            ctx,
            pos + SIZEOF_DALIASFRAMETYPE,
            header.frames[i],
          );
          break;
        default: {
          const exhaustive: never = frametype;
          comHostError(
            "Mod_LoadAliasModel: invalid frame type " + exhaustive + " in " +
              mod.name,
          );
        }
      }
    }

    header.numposes = ctx.posenum;
    mod.type = mod_alias;

    // Deviation from id ("FIXME: do this right", then +/-16): the bounds of
    // every pose, as QuakeSpasm and Ironwail. Outside the uploader block, so
    // a dedicated or headless server has them; its setmodel uses them only under
    // sv_gameplayfix_setmodelrealbox 1, else +/-16 as id's.
    calcAliasBounds(mod, header, bytes, ctx.poseOffsets);

    // Not in the C: a host with no renderer never draws, and nothing else reads
    // the decoded vertices or the display lists (posedata, commands and the
    // cull sphere are renderer data), so it skips building them
    if (hasUploader === true) {
      // One view of the TriVertx bytes (v[3], lightnormalindex) of each pose,
      // for glMakeAliasModelDisplayLists to index
      const poseByteLen = header.numverts * SIZEOF_TRIVERTX;
      const poseviews = new Array<Uint8Array>(header.numposes);
      for (let i = 0; i < header.numposes; i++) {
        const poseOffset = ctx.poseOffsets[i];
        poseviews[i] = bytes.subarray(poseOffset, poseOffset + poseByteLen);
      }

      // Wire up data needed by glMakeAliasModelDisplayLists
      header.triangles = getScratchTriangles(header.numtris);
      header.stverts = getScratchStverts(header.numverts);
      header.poseverts = poseviews;

      // build the draw lists
      modMakeAliasModelDisplayListsHook(mod, header);

      // Meshing is the only reader of these, and the views would keep the
      // model file's bytes alive. Assign undefined rather than delete to keep
      // AliasHdr's V8 hidden class stable.
      header.triangles = undefined;
      header.stverts = undefined;
      header.poseverts = 0;
    }

    // move the complete, relocatable alias model to the cache
    mod.cache.data = header;

    modSetExtraFlags(mod); //johnfitz

    // Ironwail: an .md5mesh beside the .mdl replaces it (see
    // modLoadMD5Replacement for what the .mdl still does)
    mod.md5state = MD5_UNTRIED;
    mod.md5hdr = null;
    if (r_enhancedmodels.value !== 0) {
      modLoadMD5Replacement(mod);
    }
  } finally {
    modelState.loadmodel = prevLoadModel;
  }
}

/**
 * Deliberate deviation, from Ironwail (`gl_model.c`): draw the 2021 rerelease's
 * MD5 replacement models (`md5_mesh.ts`) where there is one. Ironwail defaults it
 * to `1`, and so does this port: the original game has no `.md5mesh` files, so it
 * changes nothing for it; a mod's may have them. Ironwail reloads every alias model
 * when it changes; here the `.mdl` is always loaded and the choice is made when
 * an entity is drawn (`modEnhancedAliasHeader`). Ironwail's
 * `r_enhancedmodels_priority` picks between MD3 and MD5; the port has no MD3
 * loader, so it is not ported.
 */
export const r_enhancedmodels: CvarDesc = {
  name: "r_enhancedmodels",
  string: "1",
  value: 1,
  archive: true,
};

const md5decoder = new TextDecoder("latin1");

/**
 * Ironwail `loadMd5Replacement`: uses `progs/<name>.md5mesh`, with its
 * `.md5anim`, when it is in the same game directory as the `.mdl` or a later
 * one. Unlike Ironwail, which loads the MD5 instead of the `.mdl`, the `.mdl`
 * is loaded as before and stays the model's cache data: the server (`setmodel`,
 * the bounds), the frame names and the flags read it, and the renderer draws
 * `md5hdr` in its place (`modEnhancedAliasHeader`). A host that loads no client
 * assets (dedicated, headless) never draws, so it does not look.
 *
 * A lazily opened pak (`game_files.ts`) defers `.md5mesh` and `.md5anim` entries; they
 * are fetched here with `comEnsureFile`, and the `.mdl` is drawn until they
 * arrive. The skins (`.lmp`) are fetched with the pak.
 */
export function modLoadMD5Replacement(mod: Model): void {
  if (mod.md5state !== MD5_UNTRIED) {
    return;
  }
  mod.md5state = MD5_DONE;
  mod.md5hdr = null;
  if (modLoadClientAssets() === false) {
    return;
  }

  // Deviation: a server names the model, and these names are fetched
  if (urlCfgAssetPathIsSafe(mod.name) === false) {
    return;
  }

  const base = comStripExtension(mod.name);
  const meshname = base + ".md5mesh";
  const animname = base + ".md5anim";
  const md5PathId = comFileExists(meshname);
  if (md5PathId < 0 || md5PathId < comFileExists(mod.name)) {
    return;
  }

  const animExists = comFileExists(animname) >= 0;
  if (
    comFindFile(meshname) === null ||
    (animExists === true && comFindFile(animname) === null)
  ) {
    mod.md5state = MD5_PENDING;
    Promise.all([
      comEnsureFile(meshname),
      animExists === true ? comEnsureFile(animname) : true,
    ]).then(() => {
      mod.md5state = MD5_DONE;
      modLoadMD5Files(mod, meshname, animname);
    }).catch((e: unknown) =>
      conPrintf("Warning: %s: %s\n", meshname, comErrorMessage(e))
    );
    return;
  }

  modLoadMD5Files(mod, meshname, animname);
}

// modLoadMD5Replacement once the files are in the search path. A missing
// .md5anim fails the load as in Ironwail ("has no poses").
function modLoadMD5Files(
  mod: Model,
  meshname: string,
  animname: string,
): void {
  const mesh = comFindFile(meshname);
  if (mesh === null) {
    return;
  }
  const anim = comFindFile(animname);

  // glLoadTexture gives the skins to loadmodel, which a fetch may have
  // left on another model
  const oldloadmodel = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    mod.md5hdr = modLoadMD5MeshModelHook(
      mod,
      md5decoder.decode(mesh.data),
      anim !== null ? md5decoder.decode(anim.data) : null,
    );
  } finally {
    modelState.loadmodel = oldloadmodel;
  }

  if (mod.md5hdr !== null) {
    conDPrintf("%s replaced by %s\n", mod.name, meshname);
  }
}

/**
 * Not in the C. Returns the `aliashdr_t` to draw `mod` with: its MD5
 * replacement when `r_enhancedmodels` is on and one is loaded, else the `.mdl`'s
 * header (or `null` when `mod` has no cached `AliasHdr`). Turning
 * `r_enhancedmodels` on looks for replacements the first time each model is
 * drawn.
 */
export function modEnhancedAliasHeader(mod: Model): AliasHdr | null {
  const data = mod.cache.data;
  const hdr = data === null || data === undefined || data instanceof MSprite ?
    null :
    data;
  if (r_enhancedmodels.value === 0 || mod.type !== mod_alias) {
    return hdr;
  }
  if (mod.md5state === MD5_UNTRIED) {
    modLoadMD5Replacement(mod);
  }
  return mod.md5hdr !== null && mod.md5hdr !== undefined ? mod.md5hdr : hdr;
}

/**
 * Ported from QuakeSpasm `gl_model.c`. Returns `true` when `name` matches one
 * of the comma-separated entries in `list`.
 */
export function nameInList(list: string, name: string): boolean {
  let s = 0;
  while (s < list.length) {
    // make a copy until the next comma or end of string
    let e = list.indexOf(",", s);
    if (e === -1) {
      e = list.length;
    }
    // compare it to the model name
    if (e - s === name.length && list.startsWith(name, s)) {
      return true;
    }
    // search forwards to the next comma or end of string
    s = e;
    while (s < list.length && list.charCodeAt(s) === 44) { // ','
      s++;
    }
  }

  return false;
}

/**
 * Sets up extra flags that are not stored in the `.mdl` header (QuakeSpasm
 * `gl_model.c` `Mod_SetExtraFlags`, johnfitz).
 *
 * `MOD_NOLERP` and `MOD_NOSHADOW` are ported (the fullbright hack is
 * `mod.fulllight`). QuakeSpasm reruns this for every known model from a cvar
 * callback when `r_nolerp_list` or `r_noshadow_list` changes
 * (`modSetAllExtraFlags`, set in render/frontend/startup.ts). Also sets
 * `mod.doublesize` and `mod.fulllight` from the game's client assets so
 * drawing compares no model names.
 * @see QuakeSpasm Quake/gl_model.c Mod_SetExtraFlags
 */
export function modSetExtraFlags(mod: Model | null | undefined): void {
  if (mod === null || mod === undefined || mod.type !== mod_alias) {
    return;
  }

  // QS keeps the mdl's first byte (plus MF_HOLEY)
  mod.flags &= ~(MOD_NOLERP | MOD_NOSHADOW);

  // nolerp flag
  if (nameInList(modGetNoLerpList(), mod.name) === true) {
    mod.flags |= MOD_NOLERP;
  }

  // noshadow flag
  if (nameInList(modGetNoShadowList(), mod.name) === true) {
    mod.flags |= MOD_NOSHADOW;
  }

  const assets = aliasDeps.modelAssets();
  mod.doublesize = assets.doubleSizeModels.includes(mod.name);
  mod.fulllight = assets.fullLightModels.includes(mod.name);
}

/**
 * Reruns modSetExtraFlags on every known model: the callback of
 * `r_nolerp_list` and `r_noshadow_list`.
 * @see QuakeSpasm Quake/gl_model.c Mod_SetExtraFlags, called by its callbacks
 */
export function modSetAllExtraFlags(): void {
  const count = Math.min(modKnownCount(), modKnown.length);
  for (let i = 0; i < count; i++) {
    modSetExtraFlags(modKnown[i]);
  }
}
