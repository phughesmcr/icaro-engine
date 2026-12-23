/**
 * Quake `.spr` sprite model parser (`modLoadSpriteModel`), decoding single
 * sprite frames and animated frame groups into an `MSprite` with header and
 * buffer bounds validation.
 *
 * Frame textures are uploaded through `known.ts` (`model_upload.ts`);
 * this module does not import `three`.
 *
 * 32-bit sprites (version 32, RGBA frames) as Quakespasm-Spiked.
 *
 * Origin: WinQuake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import { mod_sprite, type Model } from "./types.ts";
import {
  MSprite,
  MSpriteFrame,
  MSpriteFrameDesc,
  MSpriteGroup,
  SPR_GROUP,
  SPR_SINGLE,
  SPRITE32_VERSION,
  SPRITE_VERSION,
  type SpriteFrameType,
} from "./types_sprite.ts";
import { glLoadSpriteRGBA, glLoadTexture } from "./known.ts";
import { modelState } from "./model_state.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conPrintf } from "../../console/print.ts";

const SIZEOF_DSPRITE = 36;
const SIZEOF_DSPRITEFRAMETYPE = 4;
const SIZEOF_DSPRITEFRAME = 16;
const SIZEOF_DSPRITEGROUP = 4;
const SIZEOF_DSPRITEINTERVAL = 4;

interface SpriteLoadContext {
  readonly mod: Model;
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  /** Bytes a texel: 1 palette index, or 4 of RGBA in a 32-bit sprite. */
  readonly texelBytes: 1 | 4;
}

/** @see WinQuake/gl_model.c Mod_LoadSpriteFrame */
function modLoadSpriteFrame(
  ctx: SpriteLoadContext,
  offset: number,
  framenum: number,
): { frame: MSpriteFrame; nextOffset: number } {
  const { mod, view, bytes, byteLength, texelBytes } = ctx;

  // dspriteframe_t: int origin[2], int width, int height = 16 bytes
  if (offset + SIZEOF_DSPRITEFRAME > byteLength) {
    comHostError(
      "Mod_LoadSpriteFrame: " + mod.name + " is truncated at offset " + offset,
    );
  }

  const origin0 = view.getInt32(offset, true);
  const origin1 = view.getInt32(offset + 4, true);
  const width = view.getInt32(offset + 8, true);
  const height = view.getInt32(offset + 12, true);

  // Not in the C: a frame is a texture, which no device holds past this
  if (width < 0 || height < 0 || width > 8192 || height > 8192) {
    comHostError(
      "Mod_LoadSpriteFrame: " + mod.name + " has invalid dimensions (" +
        width + "x" + height + ")",
    );
  }

  const size = width * height * texelBytes;
  const pixelOffset = offset + SIZEOF_DSPRITEFRAME;
  const nextOffset = pixelOffset + size;
  if (nextOffset > byteLength) {
    comHostError(
      "Mod_LoadSpriteFrame: " + mod.name + " is truncated (need " +
        nextOffset + " bytes, have " + byteLength + ")",
    );
  }

  const pspriteframe = new MSpriteFrame();
  pspriteframe.width = width;
  pspriteframe.height = height;
  pspriteframe.up = origin1;
  pspriteframe.down = origin1 - height;
  pspriteframe.left = origin0;
  pspriteframe.right = width + origin0;

  const name = mod.name + "_" + framenum;
  const pixelData = bytes.subarray(pixelOffset, nextOffset);
  pspriteframe.glTextureNum = texelBytes === 4 ?
    glLoadSpriteRGBA(name, width, height, pixelData) :
    glLoadTexture(name, width, height, pixelData, true, true, false);

  return { frame: pspriteframe, nextOffset };
}

/** @see WinQuake/gl_model.c Mod_LoadSpriteGroup */
function modLoadSpriteGroup(
  ctx: SpriteLoadContext,
  offset: number,
  framenum: number,
): { frame: MSpriteGroup; nextOffset: number } {
  const { mod, view, byteLength } = ctx;

  // dspritegroup_t: int numframes = 4 bytes
  if (offset + SIZEOF_DSPRITEGROUP > byteLength) {
    comHostError(
      "Mod_LoadSpriteGroup: " + mod.name + " is truncated at offset " + offset,
    );
  }

  const numframes = view.getInt32(offset, true);
  if (numframes < 1) {
    comHostError(
      "Mod_LoadSpriteGroup: Invalid # of frames: " + numframes + " in " +
        mod.name,
    );
  }

  const intervalsStart = offset + SIZEOF_DSPRITEGROUP;
  const intervalsEnd = intervalsStart + numframes * SIZEOF_DSPRITEINTERVAL;
  if (intervalsEnd > byteLength) {
    comHostError(
      "Mod_LoadSpriteGroup: " + mod.name + " is truncated in intervals",
    );
  }

  const pspritegroup = new MSpriteGroup();
  pspritegroup.numframes = numframes;
  pspritegroup.intervals = new Float32Array(numframes);

  let intervalOfs = intervalsStart;
  for (let i = 0; i < numframes; i++) {
    const interval = view.getFloat32(intervalOfs, true);
    pspritegroup.intervals[i] = interval;
    if (interval <= 0.0 || Number.isNaN(interval)) {
      comHostError("Mod_LoadSpriteGroup: interval<=0 in " + mod.name);
    }
    intervalOfs += SIZEOF_DSPRITEINTERVAL;
  }

  pspritegroup.frames = new Array<MSpriteFrame>(numframes);
  let ptemp = intervalsEnd;

  for (let i = 0; i < numframes; i++) {
    const result = modLoadSpriteFrame(ctx, ptemp, framenum * 100 + i);
    pspritegroup.frames[i] = result.frame;
    ptemp = result.nextOffset;
  }

  return { frame: pspritegroup, nextOffset: ptemp };
}

/**
 * Parses a Quake `.spr` binary buffer into an `MSprite`, attaches it to
 * `mod.cache.data`, computes sprite bounds, and uploads frame textures when a
 * renderer uploader is bound.
 * @see WinQuake/gl_model.c Mod_LoadSpriteModel
 */
export function modLoadSpriteModel(mod: Model, buffer: ArrayBuffer): void {
  const byteLength = buffer.byteLength;
  if (byteLength < SIZEOF_DSPRITE) {
    comHostError(
      "Mod_LoadSpriteModel: " + mod.name + " is truncated (" + byteLength +
        " bytes)",
    );
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // dsprite_t: int ident, int version, int type, float boundingradius,
  //            int width, int height, int numframes, float beamlength,
  //            SyncType synctype = 36 bytes
  const version = view.getInt32(4, true);
  if (version !== SPRITE_VERSION && version !== SPRITE32_VERSION) {
    // QSS: "Spike -- made this more tolerant": warn and carry on with a
    // sprite that has no frames, so it is never drawn
    conPrintf(
      "%s has wrong version number (%i should be %i)\n",
      mod.name,
      version,
      SPRITE_VERSION,
    );
    mod.cache.data = new MSprite();
    mod.mins.fill(0);
    mod.maxs.fill(0);
    mod.numframes = 0;
    mod.type = mod_sprite;
    return;
  }

  const numframes = view.getInt32(24, true);
  if (numframes < 1) {
    comHostError(
      "Mod_LoadSpriteModel: Invalid # of frames: " + numframes + " in " +
        mod.name,
    );
  }

  // Not in the C: every frame takes at least a type and a header, so a count
  // the file is too short for is an error before the frame table is allocated
  if (numframes > (byteLength - SIZEOF_DSPRITE) / SIZEOF_DSPRITEFRAMETYPE) {
    comHostError(
      "Mod_LoadSpriteModel: " + mod.name + " is truncated (" + numframes +
        " frames in " + byteLength + " bytes)",
    );
  }

  const psprite = new MSprite();
  mod.cache.data = psprite;

  psprite.type = view.getInt32(8, true);
  psprite.maxwidth = view.getInt32(16, true);
  psprite.maxheight = view.getInt32(20, true);
  psprite.beamlength = view.getFloat32(28, true);
  mod.synctype = view.getInt32(32, true);
  psprite.numframes = numframes;

  // C int division (maxwidth and maxheight are ints)
  mod.mins[0] = mod.mins[1] = (-psprite.maxwidth / 2) | 0;
  mod.maxs[0] = mod.maxs[1] = (psprite.maxwidth / 2) | 0;
  mod.mins[2] = (-psprite.maxheight / 2) | 0;
  mod.maxs[2] = (psprite.maxheight / 2) | 0;

  mod.numframes = numframes;
  psprite.frames = new Array<MSpriteFrameDesc>(numframes);

  const ctx: SpriteLoadContext = {
    mod,
    view,
    bytes,
    byteLength,
    texelBytes: version === SPRITE32_VERSION ? 4 : 1,
  };

  // Keep modelState.loadmodel synchronized for model_upload.ts glLoadTexture.
  const prevLoadModel = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    let pos = SIZEOF_DSPRITE;

    for (let i = 0; i < numframes; i++) {
      if (pos + SIZEOF_DSPRITEFRAMETYPE > byteLength) {
        comHostError(
          "Mod_LoadSpriteModel: " + mod.name + " is truncated at frame " + i,
        );
      }

      const rawFrameType = view.getInt32(pos, true);
      const frametype: SpriteFrameType = rawFrameType === SPR_SINGLE ?
        SPR_SINGLE :
        SPR_GROUP;

      const fdesc = new MSpriteFrameDesc();
      fdesc.type = frametype;

      switch (frametype) {
        case SPR_SINGLE: {
          const result = modLoadSpriteFrame(
            ctx,
            pos + SIZEOF_DSPRITEFRAMETYPE,
            i,
          );
          fdesc.frameptr = result.frame;
          pos = result.nextOffset;
          break;
        }
        case SPR_GROUP: {
          const result = modLoadSpriteGroup(
            ctx,
            pos + SIZEOF_DSPRITEFRAMETYPE,
            i,
          );
          fdesc.frameptr = result.frame;
          pos = result.nextOffset;
          break;
        }
        default: {
          const exhaustive: never = frametype;
          comHostError(
            "Mod_LoadSpriteModel: invalid frame type " + exhaustive + " in " +
              mod.name,
          );
        }
      }

      psprite.frames[i] = fdesc;
    }

    mod.type = mod_sprite;
  } finally {
    modelState.loadmodel = prevLoadModel;
  }
}
