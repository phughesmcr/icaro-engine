// Ported from: WinQuake/gl_rmisc.c -- GL misc rendering functions

import * as THREE from "three";
import { Con_Printf } from "./common.js";
import { Cmd_AddCommand as Cmd_AddCommand_impl } from "./cmd.js";
import { Sys_FloatTime } from "../platform/sys.ts";
import { r_refdef } from "./render.js";
import {
  Cvar_RegisterVariable as Cvar_RegisterVariable_impl,
  Cvar_SetValue as Cvar_SetValue_impl,
} from "./cvar.js";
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
  set_mirrortexturenum,
} from "./glquake.js";
import {
  mod_alias,
  R_Init as R_Init_rmain,
  R_NewMap as R_NewMap_rmain,
  R_RenderView,
  r_worldentity,
} from "./gl_rmain.js";
import {
  r_litwater,
  set_skytexturenum as set_skytexturenum_rsurf,
} from "./gl_rsurf.js";
import { Mod_EnhancedAliasHeader } from "./gl_model.js";
import { GL_ModelUpload_Init } from "./gl_model_upload.js";
import { R_ReadPointFile_f } from "./r_part.js";
import { Fog_Init, Fog_NewMap } from "./gl_fog.js";
import { Sky_Init, Sky_NewMap } from "./gl_sky.js";
import { r_scene } from "./engine_defs.ts";
import { d_8to24table, renderer } from "../platform/vid_state.ts";

// External function stubs (set by engine)
let Cmd_AddCommand = null;
let Cvar_RegisterVariable = null;
let Cvar_SetValue = null;
let R_InitParticles = null;

export function R_Misc_SetCallbacks(callbacks) {
  if (callbacks.Cmd_AddCommand) Cmd_AddCommand = callbacks.Cmd_AddCommand;
  if (callbacks.Cvar_RegisterVariable) {
    Cvar_RegisterVariable = callbacks.Cvar_RegisterVariable;
  }
  if (callbacks.Cvar_SetValue) Cvar_SetValue = callbacks.Cvar_SetValue;
  if (callbacks.R_InitParticles) R_InitParticles = callbacks.R_InitParticles;
}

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
  const cl = r_scene.cl;
  // R_RenderView draws nothing without a world or with r_norefresh set, so
  // the timing would be meaningless (gl_rmisc.c prints it anyway).
  if (!cl || !cl.worldmodel || r_norefresh.value) {
    Con_Printf("timerefresh: no map loaded or r_norefresh is set\n");
    return;
  }

  // WebGL is asynchronous; finish() plus a 1-pixel readback stands in for
  // glFinish() when running on a WebGL backend.
  const gl = renderer && typeof renderer.getContext === "function" ?
    renderer.getContext() :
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
  const _Cmd_AddCommand = Cmd_AddCommand || Cmd_AddCommand_impl;
  _Cmd_AddCommand("timerefresh", R_TimeRefresh_f);
  _Cmd_AddCommand("pointfile", R_ReadPointFile_f);
  // envmap (R_Envmap_f) is not ported: it renders six 256x256 views and
  // writes them to env0.rgb ... env5.rgb with COM_WriteFile, a developer
  // tool with nowhere to write in the browser.

  // Register cvars
  const _Cvar_RegisterVariable = Cvar_RegisterVariable ||
    Cvar_RegisterVariable_impl;
  const _Cvar_SetValue = Cvar_SetValue || Cvar_SetValue_impl;
  if (_Cvar_RegisterVariable) {
    _Cvar_RegisterVariable(r_norefresh);
    _Cvar_RegisterVariable(r_lightmap);
    _Cvar_RegisterVariable(r_fullbright);
    // johnfitz (QuakeSpasm gl_rmisc.c R_Init); gl_rsurf.js polls
    // gl_overbright for R_RebuildAllLightmaps instead of a cvar callback
    _Cvar_RegisterVariable(gl_overbright);
    _Cvar_RegisterVariable(gl_overbright_models);
    _Cvar_RegisterVariable(r_drawentities);
    _Cvar_RegisterVariable(r_drawviewmodel);
    _Cvar_RegisterVariable(r_shadows);
    _Cvar_RegisterVariable(r_mirroralpha);
    _Cvar_RegisterVariable(r_wateralpha);
    _Cvar_RegisterVariable(r_litwater); // QuakeSpasm/Ironwail gl_rmisc.c
    _Cvar_RegisterVariable(r_dynamic);
    _Cvar_RegisterVariable(r_novis);
    _Cvar_RegisterVariable(r_speeds);

    _Cvar_RegisterVariable(gl_clear);
    _Cvar_RegisterVariable(gl_texsort);

    if (gl_mtexable) {
      _Cvar_SetValue("gl_texsort", 0.0);
    }

    _Cvar_RegisterVariable(gl_finish);
    _Cvar_RegisterVariable(gl_cull);
    // gl_smoothmodels picked glShadeModel(GL_SMOOTH) and gl_affinemodels
    // set GL_PERSPECTIVE_CORRECTION_HINT for alias models. Both are
    // obsolete under WebGL/Three.js (shaders always interpolate smoothly
    // and perspective-correct); kept registered for config compatibility.
    _Cvar_RegisterVariable(gl_smoothmodels);
    _Cvar_RegisterVariable(gl_affinemodels);
    _Cvar_RegisterVariable(gl_polyblend);
    _Cvar_RegisterVariable(gl_flashblend);
    _Cvar_RegisterVariable(gl_playermip);
    _Cvar_RegisterVariable(gl_nocolors);

    _Cvar_RegisterVariable(gl_keeptjunctions);
    // Never read in id's C either; kept registered for config compatibility.
    _Cvar_RegisterVariable(gl_reporttjunctions);

    _Cvar_RegisterVariable(gl_doubleeyes);

    // C registers these two in Draw_Init (gl_draw.c) and gl_ztrick in
    // VID_Init (gl_vidnt.c); the port's 2D drawing and video setup don't
    // own GL cvars, so they are registered with the rest here.
    _Cvar_RegisterVariable(gl_max_size);
    _Cvar_RegisterVariable(gl_picmip);
    _Cvar_RegisterVariable(gl_ztrick);
  }

  if (R_InitParticles) {
    R_InitParticles();
  }

  const particleTex = R_InitParticleTexture();

  Fog_Init(); // johnfitz (Ironwail gl_rmisc.c R_Init)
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

export function R_TranslatePlayerSkin(playernum) {
  const cl = r_scene.cl;
  const cl_entities = r_scene.entities;
  if (
    cl == null || cl.scores == null || cl.scores[playernum] == null ||
    cl_entities == null
  ) {
    return;
  }

  const top = cl.scores[playernum].colors & 0xf0;
  const bottom = (cl.scores[playernum].colors & 15) << 4;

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

export function R_NewMap(cl) {
  // Initialize light style values
  for (let i = 0; i < 256; i++) {
    d_lightstylevalue[i] = 264; // normal light value
  }

  // clear out efrags in case the level hasn't been reloaded
  if (cl.worldmodel && cl.worldmodel.leafs) {
    for (let i = 0; i < cl.worldmodel.numleafs; i++) {
      cl.worldmodel.leafs[i].efrags = null;
    }
  }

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
  set_skytexturenum_rsurf(skyTexNum);
  set_mirrortexturenum(mirrorTexNum);

  Fog_NewMap(cl.worldmodel); // johnfitz -- global fog in worldspawn (Ironwail gl_rmisc.c R_NewMap)
  Sky_NewMap(
    cl.worldmodel !== null && cl.worldmodel !== undefined ?
      cl.worldmodel.entities :
      null,
  ); // johnfitz -- skybox in worldspawn

  return {
    worldEntity: r_worldentity,
    skytexturenum: skyTexNum,
    mirrortexturenum: mirrorTexNum,
  };
}

/** No-op in GL renderer */
export function D_FlushCaches() {
  // no-op
}
