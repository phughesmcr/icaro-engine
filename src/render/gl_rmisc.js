// Ported from: WinQuake/gl_rmisc.c -- GL misc rendering functions

import * as THREE from "three";
import { Con_Printf } from "../core/common.js";
import { Cmd_AddCommand } from "../core/cmd.js";
import { Sys_FloatTime } from "../platform/sys.ts";
import { r_refdef } from "../core/render.js";
import { Cvar_RegisterVariable, Cvar_SetValue } from "../core/cvar.js";
import {
  d_lightstylevalue,
  gl_affinemodels,
  gl_clear,
  gl_cull,
  gl_doubleeyes,
  gl_finish,
  gl_flashblend,
  gl_keeptjunctions,
  gl_max_size,
  gl_mtexable,
  gl_nocolors,
  gl_overbright,
  gl_overbright_models,
  gl_picmip,
  gl_playermip,
  gl_polyblend,
  gl_reporttjunctions,
  gl_smoothmodels,
  gl_texsort,
  gl_ztrick,
  r_drawentities,
  r_drawviewmodel,
  r_dynamic,
  r_fullbright,
  r_lightmap,
  r_mirroralpha,
  r_norefresh,
  r_novis,
  r_shadows,
  r_speeds,
  r_wateralpha,
} from "./glquake.js";
import {
  mod_alias,
  R_BeginView,
  R_Init as R_Init_rmain,
  R_NewMap as R_NewMap_rmain,
  R_RenderView,
} from "./gl_rmain.js";
import { r_litwater } from "./gl_rsurf.js";
import { Mod_EnhancedAliasHeader } from "../core/gl_model.js";
import { GL_ModelUpload_Init } from "./gl_model_upload.js";
import { R_ReadPointFile_f } from "./r_part.js";
import { Sky_Init, Sky_NewMap } from "./gl_sky.js";
import { R_ClearLeafEfrags } from "../core/gl_refrag.js";
import { d_8to24table, vid_state } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/r_bind.ts";

// R_InitParticleTexture
//
// Creates the particle dot texture used for particle effects.
// The original is an 8x8 texture with a circular dot pattern.

const dottexture = [
  [0, 1, 1, 0, 0, 0, 0, 0],
  [1, 1, 1, 1, 0, 0, 0, 0],
  [1, 1, 1, 1, 0, 0, 0, 0],
  [0, 1, 1, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
];

export function R_InitParticleTexture() {
  // particle texture
  const data = new Uint8Array(8 * 8 * 4);

  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      const idx = (y * 8 + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = dottexture[x][y] * 255;
    }
  }

  const texture = new THREE.DataTexture(data, 8, 8, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;

  return texture;
}

/**
 * For program optimization: renders 128 frames spinning the view through
 * 360 degrees and reports the time taken.
 */
export function R_TimeRefresh_f() {
  const cl = r_bound.r_world;
  // R_RenderView draws nothing without a world or with r_norefresh set, so
  // the timing would be meaningless (gl_rmisc.c prints it anyway).
  if (cl === null || !cl.worldmodel || r_norefresh.value) {
    Con_Printf("timerefresh: no map loaded or r_norefresh is set\n");
    return;
  }

  // WebGL is asynchronous; finish() plus a 1-pixel readback stands in for
  // glFinish() when running on a WebGL backend.
  const gl =
    vid_state.renderer && typeof vid_state.renderer.getContext === "function" ?
      vid_state.renderer.getContext() :
      null;
  const pixel = new Uint8Array(4);
  const finish = () => {
    if (gl === null) return;
    if (typeof gl.finish === "function") gl.finish();
    if (typeof gl.readPixels === "function") {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    }
  };

  finish();

  const start = Sys_FloatTime();
  for (let i = 0; i < 128; i++) {
    r_refdef.viewangles[1] = i / 128.0 * 360.0;
    // R_SetupFrame no longer sets r_origin and the view leaf; R_BeginView
    // does (docs/engine-interfaces.md 2.3). The V_SetContentsColor and
    // V_CalcBlend calls stay out: their inputs don't change in the loop (4.5).
    R_BeginView(r_refdef.vieworg);
    R_RenderView();
  }

  finish();
  const stop = Sys_FloatTime();
  const time = stop - start;
  Con_Printf(
    time.toFixed(6) + " seconds (" + (128 / time).toFixed(6) + " fps)\n",
  );
}

export function R_Init() {
  GL_ModelUpload_Init();
  // Register commands
  Cmd_AddCommand("timerefresh", R_TimeRefresh_f);
  Cmd_AddCommand("pointfile", R_ReadPointFile_f);
  // envmap (R_Envmap_f) is not ported: it renders six 256x256 views and
  // writes them to env0.rgb ... env5.rgb with COM_WriteFile, a developer
  // tool with nowhere to write in the browser.

  // Register cvars
  Cvar_RegisterVariable(r_norefresh);
  Cvar_RegisterVariable(r_lightmap);
  Cvar_RegisterVariable(r_fullbright);
  // johnfitz (QuakeSpasm gl_rmisc.c R_Init); gl_rsurf.js polls
  // gl_overbright for R_RebuildAllLightmaps instead of a cvar callback
  Cvar_RegisterVariable(gl_overbright);
  Cvar_RegisterVariable(gl_overbright_models);
  Cvar_RegisterVariable(r_drawentities);
  Cvar_RegisterVariable(r_drawviewmodel);
  Cvar_RegisterVariable(r_shadows);
  Cvar_RegisterVariable(r_mirroralpha);
  Cvar_RegisterVariable(r_wateralpha);
  Cvar_RegisterVariable(r_litwater); // QuakeSpasm/Ironwail gl_rmisc.c
  Cvar_RegisterVariable(r_dynamic);
  Cvar_RegisterVariable(r_novis);
  Cvar_RegisterVariable(r_speeds);

  Cvar_RegisterVariable(gl_clear);
  Cvar_RegisterVariable(gl_texsort);

  if (gl_mtexable) {
    Cvar_SetValue("gl_texsort", 0.0);
  }

  Cvar_RegisterVariable(gl_finish);
  Cvar_RegisterVariable(gl_cull);
  // gl_smoothmodels picked glShadeModel(GL_SMOOTH) and gl_affinemodels
  // set GL_PERSPECTIVE_CORRECTION_HINT for alias models. Both are
  // obsolete under WebGL/Three.js (shaders always interpolate smoothly
  // and perspective-correct); kept registered for config compatibility.
  Cvar_RegisterVariable(gl_smoothmodels);
  Cvar_RegisterVariable(gl_affinemodels);
  Cvar_RegisterVariable(gl_polyblend);
  Cvar_RegisterVariable(gl_flashblend);
  Cvar_RegisterVariable(gl_playermip);
  Cvar_RegisterVariable(gl_nocolors);

  Cvar_RegisterVariable(gl_keeptjunctions);
  // Never read in id's C either; kept registered for config compatibility.
  Cvar_RegisterVariable(gl_reporttjunctions);

  Cvar_RegisterVariable(gl_doubleeyes);

  // C registers these two in Draw_Init (gl_draw.c) and gl_ztrick in
  // VID_Init (gl_vidnt.c); the port's 2D drawing and video setup don't
  // own GL cvars, so they are registered with the rest here.
  Cvar_RegisterVariable(gl_max_size);
  Cvar_RegisterVariable(gl_picmip);
  Cvar_RegisterVariable(gl_ztrick);

  const particleTex = R_InitParticleTexture();

  // Fog_Init (Ironwail gl_rmisc.c R_Init) moved to the client (cl_host.js
  // initClient): fog is client state the frame carries, and the headless
  // host, which has no renderer, still parses svc_fog and the fog command.
  Sky_Init(); // johnfitz

  // Initialize gl_rmain scene/camera
  R_Init_rmain();

  return { particleTexture: particleTex };
}

// R_TranslatePlayerSkin
//
// Translates a skin texture by the per-player color lookup.
// For Three.js, builds a new texture with translated colors.
// Stores the result in _playerSkinTextures[playernum] for gl_mesh.js to use.

const MAX_SCOREBOARD = 16;
const _playerSkinTextures = new Array(MAX_SCOREBOARD).fill(null);

export function R_GetPlayerSkinTexture(playernum) {
  return _playerSkinTextures[playernum];
}

// The colours each slot was last translated with, so gl_mesh.js can
// translate again for a new model header without reading the scoreboard.
const _playerSkinColors = new Uint8Array(MAX_SCOREBOARD);

/** gl_mesh.js: translate again with the slot's last colours (new header). */
export function R_RetranslatePlayerSkin(playernum) {
  R_TranslatePlayerSkin(playernum, _playerSkinColors[playernum]);
}

/**
 * RenderSession.translatePlayerSkin. `colors` is cl.scores[playernum].colors,
 * which the client passes in (the renderer no longer reads the scoreboard).
 */
export function R_TranslatePlayerSkin(playernum, colors) {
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
  const paliashdr = model.cache != null ? Mod_EnhancedAliasHeader(model) : null;
  if (paliashdr == null || paliashdr.numskins === 0) {
    return; // an MD5 can have no skin files
  }

  const skinnum = (entity.skinnum >= 0 && entity.skinnum < paliashdr.numskins) ?
    entity.skinnum :
    0;
  const original = paliashdr.texels[skinnum];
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
  );
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  // gl_mesh.js retranslates when the drawn header changes (an MD5 arriving
  // or r_enhancedmodels toggled), as Ironwail's R_ENHANCEDMODELS_f does
  texture._paliashdr = paliashdr;

  _playerSkinTextures[playernum] = texture;
}

/** RenderSession.newMap: `cl` is the client's RenderWorld. */
export function R_NewMap(cl) {
  // Initialize light style values
  for (let i = 0; i < 256; i++) {
    d_lightstylevalue[i] = 264; // normal light value
  }

  // clear out efrags in case the level hasn't been reloaded
  R_ClearLeafEfrags(cl.worldmodel);

  R_NewMap_rmain();

  // identify sky texture
  let skyTexNum = -1;
  let mirrorTexNum = -1;
  if (cl.worldmodel && cl.worldmodel.textures) {
    for (let i = 0; i < cl.worldmodel.numtextures; i++) {
      if (!cl.worldmodel.textures[i]) {
        continue;
      }
      if (cl.worldmodel.textures[i].name.substring(0, 3) === "sky") {
        skyTexNum = i;
      }
      if (cl.worldmodel.textures[i].name.substring(0, 10) === "window02_1") {
        mirrorTexNum = i;
      }
      cl.worldmodel.textures[i].texturechain = null;
    }
  }

  // Set sky texture number in gl_rsurf.js for DrawTextureChains
  r_state.skytexturenum = skyTexNum;
  r_state.mirrortexturenum = mirrorTexNum;

  // Fog_NewMap (Ironwail gl_rmisc.c R_NewMap) runs client-side, before
  // newMap, so the warm-up frame already carries the map's fog (#346).
  Sky_NewMap(
    cl.worldmodel !== null && cl.worldmodel !== undefined ?
      cl.worldmodel.entities :
      null,
  ); // johnfitz -- skybox in worldspawn

  return {
    worldEntity: r_state.r_worldentity,
    skytexturenum: skyTexNum,
    mirrortexturenum: mirrorTexNum,
  };
}

/** No-op in GL renderer */
export function D_FlushCaches() {
  // no-op
}
