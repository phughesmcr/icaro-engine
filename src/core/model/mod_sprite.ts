/**
 * Quake `.spr` sprite model parser (`Mod_LoadSpriteModel`), decoding single
 * sprite frames and animated frame groups into an `msprite_t` with header and
 * buffer bounds validation.
 *
 * Frame textures are uploaded through `mod_shared.ts` (`gl_model_upload.ts`);
 * this module does not import `three`.
 *
 * 32-bit sprites (version 32, RGBA frames) as Quakespasm-Spiked.
 *
 * Origin: WinQuake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import {
  mod_sprite,
  type model_t,
  msprite_t,
  mspriteframe_t,
  mspriteframedesc_t,
  mspritegroup_t,
  SPR_GROUP,
  SPR_SINGLE,
  SPRITE32_VERSION,
  SPRITE_VERSION,
  type spriteframetype_t,
} from "./mod_types.ts";
import { GL_LoadSpriteRGBA, GL_LoadTexture } from "./mod_shared.ts";
import { model_state } from "./model_state.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { COM_HostError, Con_Printf } from "../common/common.ts";

const SIZEOF_DSPRITE = 36;
const SIZEOF_DSPRITEFRAMETYPE = 4;
const SIZEOF_DSPRITEFRAME = 16;
const SIZEOF_DSPRITEGROUP = 4;
const SIZEOF_DSPRITEINTERVAL = 4;

interface SpriteLoadContext {
  readonly mod: model_t;
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  /** Bytes a texel: 1 palette index, or 4 of RGBA in a 32-bit sprite. */
  readonly texelBytes: 1 | 4;
}

function Mod_LoadSpriteFrame(
  ctx: SpriteLoadContext,
  offset: number,
  framenum: number,
): { frame: mspriteframe_t; nextOffset: number } {
  const { mod, view, bytes, byteLength, texelBytes } = ctx;

  // dspriteframe_t: int origin[2], int width, int height = 16 bytes
  if (offset + SIZEOF_DSPRITEFRAME > byteLength) {
    COM_HostError(
      "Mod_LoadSpriteFrame: " + mod.name + " is truncated at offset " + offset,
    );
  }

  const origin0 = view.getInt32(offset, true);
  const origin1 = view.getInt32(offset + 4, true);
  const width = view.getInt32(offset + 8, true);
  const height = view.getInt32(offset + 12, true);

  if (width < 0 || height < 0) {
    COM_HostError(
      "Mod_LoadSpriteFrame: " + mod.name + " has invalid dimensions (" +
        width + "x" + height + ")",
    );
  }

  const size = width * height * texelBytes;
  const pixelOffset = offset + SIZEOF_DSPRITEFRAME;
  const nextOffset = pixelOffset + size;
  if (nextOffset > byteLength) {
    COM_HostError(
      "Mod_LoadSpriteFrame: " + mod.name + " is truncated (need " +
        nextOffset + " bytes, have " + byteLength + ")",
    );
  }

  const pspriteframe = new mspriteframe_t();
  pspriteframe.width = width;
  pspriteframe.height = height;
  pspriteframe.up = origin1;
  pspriteframe.down = origin1 - height;
  pspriteframe.left = origin0;
  pspriteframe.right = width + origin0;

  const name = mod.name + "_" + framenum;
  const pixelData = bytes.subarray(pixelOffset, nextOffset);
  pspriteframe.gl_texturenum = texelBytes === 4 ?
    GL_LoadSpriteRGBA(name, width, height, pixelData) :
    GL_LoadTexture(name, width, height, pixelData, true, true, false);

  return { frame: pspriteframe, nextOffset };
}

function Mod_LoadSpriteGroup(
  ctx: SpriteLoadContext,
  offset: number,
  framenum: number,
): { frame: mspritegroup_t; nextOffset: number } {
  const { mod, view, byteLength } = ctx;

  // dspritegroup_t: int numframes = 4 bytes
  if (offset + SIZEOF_DSPRITEGROUP > byteLength) {
    COM_HostError(
      "Mod_LoadSpriteGroup: " + mod.name + " is truncated at offset " + offset,
    );
  }

  const numframes = view.getInt32(offset, true);
  if (numframes < 1) {
    COM_HostError("Mod_LoadSpriteGroup: Invalid # of frames: " + numframes);
  }

  const intervalsStart = offset + SIZEOF_DSPRITEGROUP;
  const intervalsEnd = intervalsStart + numframes * SIZEOF_DSPRITEINTERVAL;
  if (intervalsEnd > byteLength) {
    COM_HostError(
      "Mod_LoadSpriteGroup: " + mod.name + " is truncated in intervals",
    );
  }

  const pspritegroup = new mspritegroup_t();
  pspritegroup.numframes = numframes;
  pspritegroup.intervals = new Float32Array(numframes);

  let intervalOfs = intervalsStart;
  for (let i = 0; i < numframes; i++) {
    const interval = view.getFloat32(intervalOfs, true);
    pspritegroup.intervals[i] = interval;
    if (interval <= 0.0 || Number.isNaN(interval)) {
      Sys_Error("Mod_LoadSpriteGroup: interval<=0");
    }
    intervalOfs += SIZEOF_DSPRITEINTERVAL;
  }

  pspritegroup.frames = new Array<mspriteframe_t>(numframes);
  let ptemp = intervalsEnd;

  for (let i = 0; i < numframes; i++) {
    const result = Mod_LoadSpriteFrame(ctx, ptemp, framenum * 100 + i);
    pspritegroup.frames[i] = result.frame;
    ptemp = result.nextOffset;
  }

  return { frame: pspritegroup, nextOffset: ptemp };
}

/**
 * Parses a Quake `.spr` binary buffer into an `msprite_t`, attaches it to
 * `mod.cache.data`, computes sprite bounds, and uploads frame textures when a
 * renderer uploader is bound (`WinQuake/gl_model.c` `Mod_LoadSpriteModel`).
 */
export function Mod_LoadSpriteModel(mod: model_t, buffer: ArrayBuffer): void {
  const byteLength = buffer.byteLength;
  if (byteLength < SIZEOF_DSPRITE) {
    COM_HostError(
      "Mod_LoadSpriteModel: " + mod.name + " is truncated (" + byteLength +
        " bytes)",
    );
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // dsprite_t: int ident, int version, int type, float boundingradius,
  //            int width, int height, int numframes, float beamlength,
  //            synctype_t synctype = 36 bytes
  const version = view.getInt32(4, true);
  if (version !== SPRITE_VERSION && version !== SPRITE32_VERSION) {
    // QSS: "Spike -- made this more tolerant": warn and carry on with a
    // sprite that has no frames, so it is never drawn
    Con_Printf(
      "%s has wrong version number (%i should be %i)\n",
      mod.name,
      version,
      SPRITE_VERSION,
    );
    mod.cache.data = new msprite_t();
    mod.mins.fill(0);
    mod.maxs.fill(0);
    mod.numframes = 0;
    mod.type = mod_sprite;
    return;
  }

  const numframes = view.getInt32(24, true);
  if (numframes < 1) {
    Sys_Error("Mod_LoadSpriteModel: Invalid # of frames: " + numframes);
  }

  const psprite = new msprite_t();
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
  psprite.frames = new Array<mspriteframedesc_t>(numframes);

  const ctx: SpriteLoadContext = {
    mod,
    view,
    bytes,
    byteLength,
    texelBytes: version === SPRITE32_VERSION ? 4 : 1,
  };

  // Keep model_state.loadmodel synchronized for gl_model_upload.ts GL_LoadTexture.
  const prevLoadModel = model_state.loadmodel;
  model_state.loadmodel = mod;
  try {
    let pos = SIZEOF_DSPRITE;

    for (let i = 0; i < numframes; i++) {
      if (pos + SIZEOF_DSPRITEFRAMETYPE > byteLength) {
        COM_HostError(
          "Mod_LoadSpriteModel: " + mod.name + " is truncated at frame " + i,
        );
      }

      const rawFrameType = view.getInt32(pos, true);
      const frametype: spriteframetype_t = rawFrameType === SPR_SINGLE ?
        SPR_SINGLE :
        SPR_GROUP;

      const fdesc = new mspriteframedesc_t();
      fdesc.type = frametype;

      switch (frametype) {
        case SPR_SINGLE: {
          const result = Mod_LoadSpriteFrame(
            ctx,
            pos + SIZEOF_DSPRITEFRAMETYPE,
            i,
          );
          fdesc.frameptr = result.frame;
          pos = result.nextOffset;
          break;
        }
        case SPR_GROUP: {
          const result = Mod_LoadSpriteGroup(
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
          Sys_Error("Mod_LoadSpriteModel: invalid frame type " + exhaustive);
        }
      }

      psprite.frames[i] = fdesc;
    }

    mod.type = mod_sprite;
  } finally {
    model_state.loadmodel = prevLoadModel;
  }
}
