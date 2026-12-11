// Origin: WinQuake/gl_rmisc.c
// R_TranslatePlayerSkin
// Split out of gl_rmisc.ts so gl_mesh.ts can read and retranslate player
// skins without importing gl_rmisc.ts, which imports gl_rmain.ts (the
// renderer import cycle).

import * as THREE from "three";
import { asQuakeTexture, gl_max_size, gl_playermip } from "./glquake.ts";
import type { QuakeTexture, RenderAliasHeader } from "./glquake.ts";
import { MAX_SCOREBOARD } from "../core/common/engine_defs.ts";
import { mod_alias } from "../core/model/mod_types.ts";
import { modEnhancedAliasHeader } from "../core/model/mod_alias.ts";
import { d8to24table } from "../platform/vid_state.ts";
import { rBound } from "../core/draw/r_bind.ts";

// rTranslatePlayerSkin
//
// Translates a skin texture by the per-player colour lookup. For Three.js it
// builds a texture with the translated colours. gl_mesh.ts draws it for any
// alias entity whose colormap names the player (a player's own entity and
// the corpses the progs copy it to), as Quakespasm-Spiked's r_alias.c does.
// Textures are shared per player, model header and skin, not made per entity.

interface PlayerSkin {
  hdr: RenderAliasHeader;
  skinnum: number;
  texture: QuakeTexture;
}

/** Most translated skins one player keeps: a player model has one or two. */
const MAX_SKINS_PER_PLAYER = 8;

const _playerSkins: PlayerSkin[][] = Array.from(
  { length: MAX_SCOREBOARD },
  () => [],
);

// The skin of the player's own entity, as rTranslatePlayerSkin last made it.
const _slotSkins: (QuakeTexture | null)[] = new Array(MAX_SCOREBOARD)
  .fill(null);

export function rGetPlayerSkinTexture(playernum: number): QuakeTexture | null {
  return _slotSkins[playernum];
}

// The colours each slot was last translated with (cl.scores[].colors, passed
// in by the client). They stay when the player leaves: QuakeWorld keeps a
// leaver's corpses coloured, and the server no longer resets them.
const _playerSkinColors = new Uint8Array(MAX_SCOREBOARD);

/**
 * The player's skin `skinnum` of `paliashdr` in the player's colours, made
 * on first use and kept until the colours change. `null` when the model has
 * no skin to translate (an MD5 can have none).
 * @see Quakespasm-Spiked Quake/r_alias.c R_DrawAliasModel
 */
export function rGetPlayerSkin(
  playernum: number,
  paliashdr: RenderAliasHeader,
  skinnum: number,
): QuakeTexture | null {
  if (paliashdr.numskins === 0) {
    return null;
  }
  if (skinnum < 0 || skinnum >= paliashdr.numskins) {
    skinnum = 0;
  }
  const skins = _playerSkins[playernum];
  for (let i = 0; i < skins.length; i++) {
    const skin = skins[i];
    if (skin.hdr === paliashdr && skin.skinnum === skinnum) {
      return skin.texture;
    }
  }
  const texture = buildPlayerSkin(
    paliashdr,
    skinnum,
    _playerSkinColors[playernum],
  );
  if (texture === null) {
    return null;
  }
  if (skins.length >= MAX_SKINS_PER_PLAYER) {
    const old = skins.shift()!;
    if (_slotSkins[playernum] === old.texture) {
      _slotSkins[playernum] = null;
    }
    old.texture.dispose();
  }
  skins.push({ hdr: paliashdr, skinnum, texture });
  return texture;
}

/**
 * RenderSession.translatePlayerSkin: the player's colours changed (or the
 * palette or gl_playermip did). `colors` is cl.scores[playernum].colors,
 * which the client passes in (the renderer no longer reads the scoreboard).
 * Every skin made for the player is dropped and made again on use; the
 * player's own entity's is made now.
 * @see WinQuake/gl_rmisc.c R_TranslatePlayerSkin
 */
export function rTranslatePlayerSkin(playernum: number, colors: number): void {
  // before anything can return: rGetPlayerSkin makes the other skins from it
  _playerSkinColors[playernum] = colors;

  const clEntities = rBound.rWorld !== null ? rBound.rWorld.entities : null;
  if (clEntities === null) {
    return;
  }

  const skins = _playerSkins[playernum];
  for (let i = 0; i < skins.length; i++) {
    skins[i].texture.dispose();
  }
  skins.length = 0;
  _slotSkins[playernum] = null;

  // locate the original skin pixels
  const entity = clEntities[1 + playernum];
  if (entity == null || entity.model == null) {
    return; // player doesn't have a model yet
  }

  const model = entity.model;
  if (model.type !== mod_alias) {
    return; // only translate skins on alias models
  }

  // the skin of the header that is drawn: the .mdl's or its MD5's
  const paliashdr = model.cache != null ?
    modEnhancedAliasHeader(model) as RenderAliasHeader :
    null;
  if (paliashdr == null) {
    return;
  }
  _slotSkins[playernum] = rGetPlayerSkin(playernum, paliashdr, entity.skinnum);
}

function buildPlayerSkin(
  paliashdr: RenderAliasHeader,
  skinnum: number,
  colors: number,
): QuakeTexture | null {
  const original = paliashdr.texels[skinnum] as Uint8Array | null; // C: byte *
  if (original == null) {
    return null; // checked first: this runs every frame for such a skin
  }

  const top = colors & 0xf0;
  const bottom = (colors & 15) << 4;

  const translate = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    translate[i] = i;
  }

  const TOP_RANGE = 16;
  const BOTTOM_RANGE = 96;

  for (let i = 0; i < 16; i++) {
    if (top < 128) { // the artists made some backwards ranges. sigh.
      translate[TOP_RANGE + i] = top + i;
    } else {
      translate[TOP_RANGE + i] = top + 15 - i;
    }

    if (bottom < 128) {
      translate[BOTTOM_RANGE + i] = bottom + i;
    } else {
      translate[BOTTOM_RANGE + i] = bottom + 15 - i;
    }
  }

  const inwidth = paliashdr.skinwidth;
  const inheight = paliashdr.skinheight;

  // Build translated 32-bit pixels
  const translate32 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    translate32[i] = d8to24table[translate[i]];
  }

  // gl_rmisc.c clamps to gl_max_size (capped at 512x256) and then shifts by
  // gl_playermip. It starts from 512x256 and stretches smaller skins up; the
  // port starts from the skin size and only ever shrinks.
  let scaledWidth = Math.min(
    inwidth,
    gl_max_size.value < 512 ? gl_max_size.value : 512,
  );
  let scaledHeight = Math.min(
    inheight,
    gl_max_size.value < 256 ? gl_max_size.value : 256,
  );

  // allow users to crunch sizes down even more if they want
  const playermip = Math.max(0, gl_playermip.value | 0);
  scaledWidth = Math.max(1, (scaledWidth | 0) >> playermip);
  scaledHeight = Math.max(1, (scaledHeight | 0) >> playermip);

  const pixels = new Uint8Array(scaledWidth * scaledHeight * 4);
  const fracstep = (inwidth * 0x10000 / scaledWidth) | 0;

  for (let i = 0; i < scaledHeight; i++) {
    const inrowOffset = inwidth * ((i * inheight / scaledHeight) | 0);
    let frac = fracstep >> 1;
    for (let j = 0; j < scaledWidth; j++) {
      const rgba = translate32[original[inrowOffset + (frac >> 16)]];
      const pixIdx = (i * scaledWidth + j) * 4;
      pixels[pixIdx] = rgba & 0xff;
      pixels[pixIdx + 1] = (rgba >> 8) & 0xff;
      pixels[pixIdx + 2] = (rgba >> 16) & 0xff;
      pixels[pixIdx + 3] = 255;
      frac += fracstep;
    }
  }

  const texture = asQuakeTexture(
    new THREE.DataTexture(
      pixels,
      scaledWidth,
      scaledHeight,
      THREE.RGBAFormat,
    ),
  );
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  // rGetPlayerSkin keys on the header, so an MD5 arriving or r_enhancedmodels
  // toggled (Ironwail's R_ENHANCEDMODELS_f) gets a skin of its own
  texture._paliashdr = paliashdr;

  return texture;
}
