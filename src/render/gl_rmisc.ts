// Origin: WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c
// GL misc rendering functions

import * as THREE from "three";
import { conPrintf } from "../core/common/common.ts";
import { cmdAddCommand } from "../core/console/cmd.ts";
import { Sys_FloatTime } from "../platform/sys.ts";
import { r_refdef } from "../core/draw/render.ts";
import { cvarRegisterVariable } from "../core/console/cvar.ts";
import {
  d_lightstylevalue,
  gl_affinemodels,
  gl_clear,
  gl_cull,
  gl_doubleeyes,
  gl_finish,
  gl_flashblend,
  gl_fullbrights,
  gl_keeptjunctions,
  gl_max_size,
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
  mod_lightgrid,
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
} from "./glquake.ts";
import {
  R_BeginView,
  R_Init as R_Init_rmain,
  R_NewMap as R_NewMap_rmain,
  R_RenderView,
} from "./gl_rmain.ts";
import { r_litwater } from "./gl_water.ts";
import { r_flatlightstyles, r_lerplightstyles } from "./gl_rlight.ts";
import { GL_ModelUpload_Init } from "./gl_model_upload.ts";
import { R_ReadPointFile_f } from "./r_part.ts";
import { Sky_Init, Sky_NewMap } from "./gl_sky.ts";
import { R_ClearLeafEfrags } from "../core/draw/gl_refrag.ts";
import { type RendererContextLike, vid_state } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import type { Entity } from "../core/common/engine_defs.ts";
import type { RenderWorld } from "../core/draw/render_port.ts";
// R_TranslatePlayerSkin lives in gl_playerskin.ts, which gl_mesh.ts imports
// without importing this module
export {
  R_GetPlayerSkinTexture,
  R_RetranslatePlayerSkin,
  R_TranslatePlayerSkin,
} from "./gl_playerskin.ts";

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

export function R_InitParticleTexture(): THREE.DataTexture {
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
export function R_TimeRefresh_f(): void {
  const cl = r_bound.r_world;
  // R_RenderView draws nothing without a world or with r_norefresh set, so
  // the timing would be meaningless (gl_rmisc.c prints it anyway).
  if (cl === null || !cl.worldmodel || r_norefresh.value) {
    conPrintf("timerefresh: no map loaded or r_norefresh is set\n");
    return;
  }

  // WebGL is asynchronous; finish() plus a 1-pixel readback stands in for
  // glFinish() when running on a WebGL backend.
  const gl =
    vid_state.renderer && typeof vid_state.renderer.getContext === "function" ?
      vid_state.renderer.getContext() as RendererContextLike | null :
      null;
  const pixel = new Uint8Array(4);
  const finish = () => {
    if (gl === null) return;
    if (typeof gl.finish === "function") gl.finish();
    if (typeof gl.readPixels === "function") {
      // a context with readPixels is WebGL's, which has both enums
      gl.readPixels(0, 0, 1, 1, gl.RGBA!, gl.UNSIGNED_BYTE!, pixel);
    }
  };

  finish();

  const start = Sys_FloatTime();
  for (let i = 0; i < 128; i++) {
    r_refdef.viewangles[1] = i / 128.0 * 360.0;
    // R_SetupFrame no longer sets r_origin and the view leaf; R_BeginView
    // does (docs/design/engine-interfaces.md 2.3). The V_SetContentsColor and
    // V_CalcBlend calls stay out: their inputs don't change in the loop (4.5).
    R_BeginView(r_refdef.vieworg);
    R_RenderView();
  }

  finish();
  const stop = Sys_FloatTime();
  const time = stop - start;
  conPrintf(
    time.toFixed(6) + " seconds (" + (128 / time).toFixed(6) + " fps)\n",
  );
}

export function R_Init(): { particleTexture: THREE.DataTexture } {
  GL_ModelUpload_Init();
  // Register commands
  cmdAddCommand("timerefresh", R_TimeRefresh_f);
  cmdAddCommand("pointfile", R_ReadPointFile_f);
  // envmap (R_Envmap_f) is not ported: it renders six 256x256 views and
  // writes them to env0.rgb ... env5.rgb with COM_WriteFile, a developer
  // tool with nowhere to write in the browser.

  // Register cvars
  cvarRegisterVariable(r_norefresh);
  cvarRegisterVariable(r_lightmap);
  cvarRegisterVariable(r_fullbright);
  // johnfitz (QuakeSpasm gl_rmisc.c R_Init); gl_lightmap.ts polls
  // gl_overbright for R_RebuildAllLightmaps instead of a cvar callback
  cvarRegisterVariable(gl_overbright);
  cvarRegisterVariable(gl_overbright_models);
  cvarRegisterVariable(gl_fullbrights);
  cvarRegisterVariable(r_drawentities);
  cvarRegisterVariable(r_drawviewmodel);
  cvarRegisterVariable(r_shadows);
  cvarRegisterVariable(r_mirroralpha);
  cvarRegisterVariable(r_wateralpha);
  cvarRegisterVariable(r_litwater); // QuakeSpasm/Ironwail gl_rmisc.c
  cvarRegisterVariable(r_dynamic);
  cvarRegisterVariable(r_flatlightstyles); // Ironwail gl_rmisc.c R_Init
  cvarRegisterVariable(r_lerplightstyles);
  cvarRegisterVariable(r_novis);
  cvarRegisterVariable(r_speeds);

  cvarRegisterVariable(gl_clear);
  cvarRegisterVariable(gl_texsort);

  cvarRegisterVariable(gl_finish);
  cvarRegisterVariable(gl_cull);
  // gl_smoothmodels picked glShadeModel(GL_SMOOTH) and gl_affinemodels
  // set GL_PERSPECTIVE_CORRECTION_HINT for alias models. Both are
  // obsolete under WebGL/Three.js (shaders always interpolate smoothly
  // and perspective-correct); kept registered for config compatibility.
  cvarRegisterVariable(gl_smoothmodels);
  cvarRegisterVariable(gl_affinemodels);
  cvarRegisterVariable(gl_polyblend);
  cvarRegisterVariable(gl_flashblend);
  cvarRegisterVariable(mod_lightgrid);
  cvarRegisterVariable(gl_playermip);
  cvarRegisterVariable(gl_nocolors);

  cvarRegisterVariable(gl_keeptjunctions);
  // Never read in id's C either; kept registered for config compatibility.
  cvarRegisterVariable(gl_reporttjunctions);

  cvarRegisterVariable(gl_doubleeyes);

  // C registers these two in Draw_Init (gl_draw.c) and gl_ztrick in
  // VID_Init (gl_vidnt.c); the port's 2D drawing and video setup don't
  // own GL cvars, so they are registered with the rest here.
  cvarRegisterVariable(gl_max_size);
  cvarRegisterVariable(gl_picmip);
  cvarRegisterVariable(gl_ztrick);

  const particleTex = R_InitParticleTexture();

  // Fog_Init (Ironwail gl_rmisc.c R_Init) moved to the client (cl_host.ts
  // initClient): fog is client state the frame carries, and the headless
  // host, which has no renderer, still parses svc_fog and the fog command.
  Sky_Init(); // johnfitz

  // Initialize gl_rmain scene/camera
  R_Init_rmain();

  return { particleTexture: particleTex };
}

/** RenderSession.newMap: `cl` is the client's RenderWorld. */
export function R_NewMap(cl: RenderWorld): {
  worldEntity: Entity | null;
  skytexturenum: number;
  mirrortexturenum: number;
} {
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
      // textures[i] is not null: checked above
      if (cl.worldmodel.textures[i]!.name.substring(0, 3) === "sky") {
        skyTexNum = i;
      }
      if (cl.worldmodel.textures[i]!.name.substring(0, 10) === "window02_1") {
        mirrorTexNum = i;
      }
      cl.worldmodel.textures[i]!.texturechain = null;
    }
  }

  // Set sky texture number in gl_rsurf.ts for DrawTextureChains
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
export function D_FlushCaches(): void {
  // no-op
}
