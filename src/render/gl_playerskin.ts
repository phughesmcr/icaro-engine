// Origin: WinQuake/gl_rmisc.c
// R_TranslatePlayerSkin
// Split out of gl_rmisc.ts so gl_mesh.ts can read and retranslate player
// skins without importing gl_rmisc.ts, which imports gl_rmain.ts (the
// renderer import cycle). gl_rmisc.ts re-exports everything here.

import * as THREE from "three";
import { gl_max_size, gl_playermip } from "./glquake.ts";
import type { QuakeTexture, RenderAliasHeader } from "./glquake.ts";
import { MAX_SCOREBOARD } from "../core/common/engine_defs.ts";
import { mod_alias } from "../core/model/mod_types.ts";
import { Mod_EnhancedAliasHeader } from "../core/model/mod_alias.ts";
import { d_8to24table } from "../platform/vid_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";

// R_TranslatePlayerSkin
//
// Translates a skin texture by the per-player color lookup.
// For Three.js, builds a new texture with translated colors.
// Stores the result in _playerSkinTextures[playernum] for gl_mesh.ts to use.

const _playerSkinTextures: (QuakeTexture | null)[] = new Array(MAX_SCOREBOARD)
  .fill(null);

export function R_GetPlayerSkinTexture(playernum: number): QuakeTexture | null {
  return _playerSkinTextures[playernum];
}

// The colours each slot was last translated with, so gl_mesh.ts can
// translate again for a new model header without reading the scoreboard.
const _playerSkinColors = new Uint8Array(MAX_SCOREBOARD);

/** gl_mesh.ts: translate again with the slot's last colours (new header). */
export function R_RetranslatePlayerSkin(playernum: number): void {
  R_TranslatePlayerSkin(playernum, _playerSkinColors[playernum]);
}

/**
 * RenderSession.translatePlayerSkin. `colors` is cl.scores[playernum].colors,
 * which the client passes in (the renderer no longer reads the scoreboard).
 */
export function R_TranslatePlayerSkin(playernum: number, colors: number): void {
  const cl_entities = r_bound.r_world !== null ?
    r_bound.r_world.entities :
    null;
  if (cl_entities === null) {
    return;
  }
  _playerSkinColors[playernum] = colors;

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

  // locate the original skin pixels
  const entity = cl_entities[1 + playernum];
  if (entity == null || entity.model == null) {
    return; // player doesn't have a model yet
  }

  const model = entity.model;
  if (model.type !== mod_alias) {
    return; // only translate skins on alias models
  }

  // the skin of the header that is drawn: the .mdl's or its MD5's
  const paliashdr = model.cache != null ?
    Mod_EnhancedAliasHeader(model) as RenderAliasHeader :
    null;
  if (paliashdr == null || paliashdr.numskins === 0) {
    return; // an MD5 can have no skin files
  }

  const skinnum = (entity.skinnum >= 0 && entity.skinnum < paliashdr.numskins) ?
    entity.skinnum :
    0;
  const original = paliashdr.texels[skinnum] as Uint8Array | null; // C: byte *
  if (original == null) {
    return;
  }

  const inwidth = paliashdr.skinwidth;
  const inheight = paliashdr.skinheight;

  // Build translated 32-bit pixels
  const translate32 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    translate32[i] = d_8to24table[translate[i]];
  }

  // gl_rmisc.c clamps to gl_max_size (capped at 512x256) and then shifts by
  // gl_playermip. It starts from 512x256 and stretches smaller skins up; the
  // port starts from the skin size and only ever shrinks.
  let scaled_width = Math.min(
    inwidth,
    gl_max_size.value < 512 ? gl_max_size.value : 512,
  );
  let scaled_height = Math.min(
    inheight,
    gl_max_size.value < 256 ? gl_max_size.value : 256,
  );

  // allow users to crunch sizes down even more if they want
  const playermip = Math.max(0, gl_playermip.value | 0);
  scaled_width = Math.max(1, (scaled_width | 0) >> playermip);
  scaled_height = Math.max(1, (scaled_height | 0) >> playermip);

  const pixels = new Uint8Array(scaled_width * scaled_height * 4);
  const fracstep = (inwidth * 0x10000 / scaled_width) | 0;

  for (let i = 0; i < scaled_height; i++) {
    const inrow_offset = inwidth * ((i * inheight / scaled_height) | 0);
    let frac = fracstep >> 1;
    for (let j = 0; j < scaled_width; j++) {
      const rgba = translate32[original[inrow_offset + (frac >> 16)]];
      const pixIdx = (i * scaled_width + j) * 4;
      pixels[pixIdx] = rgba & 0xff;
      pixels[pixIdx + 1] = (rgba >> 8) & 0xff;
      pixels[pixIdx + 2] = (rgba >> 16) & 0xff;
      pixels[pixIdx + 3] = 255;
      frac += fracstep;
    }
  }

  // Dispose previous translated texture for this player
  if (_playerSkinTextures[playernum] != null) {
    _playerSkinTextures[playernum].dispose();
  }

  const texture = new THREE.DataTexture(
    pixels,
    scaled_width,
    scaled_height,
    THREE.RGBAFormat,
  ) as unknown as QuakeTexture; // mints the GpuTexture brand (render_port.ts)
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  // gl_mesh.ts retranslates when the drawn header changes (an MD5 arriving
  // or r_enhancedmodels toggled), as Ironwail's R_ENHANCEDMODELS_f does
  texture._paliashdr = paliashdr;

  _playerSkinTextures[playernum] = texture;
}
