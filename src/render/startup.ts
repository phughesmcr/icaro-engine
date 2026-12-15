// Origin: WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c
// GL misc rendering functions

import * as THREE from "three";
import { conPrintf } from "../console/print.ts";
import { cmdAddCommand } from "../console/cmd.ts";
import { sysFloatTime } from "../platform/sys.ts";
import { rRefdef } from "./frontend/refdef.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import {
  dLightStyleValue,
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
  r_clearcolor,
  r_drawentities,
  r_drawviewmodel,
  r_drawworld,
  r_dynamic,
  r_fullbright,
  r_lightmap,
  r_mirroralpha,
  r_norefresh,
  r_novis,
  r_pos,
  r_shadows,
  r_speeds,
  r_wateralpha,
} from "./definitions.ts";
import {
  rInit as rInitRmain,
  rNewMap as rNewMapRmain,
} from "./scene_passes.ts";
import { r_litwater } from "./water.ts";
import {
  r_dlightpvs,
  r_flatlightstyles,
  r_lerplightstyles,
} from "./frontend/dynamic_light.ts";
import { glModelUploadInit } from "./model_upload.ts";
import { rReadPointFileF } from "../fx/particles.ts";
import { d2dFlushList } from "../ui/draw2d.ts";
import { skyInit, skyNewMap } from "./sky.ts";
import { rClearLeafEfrags } from "./frontend/efrags.ts";
import { type RendererContextLike, vidState } from "../platform/vid_state.ts";
import { rState } from "./render_state.ts";
import { rBound } from "./bound.ts";
import { threeTables } from "./scene_tables.ts";
import { viewRecordFill, viewRecordRefdef } from "./frontend/view_record.ts";
import { viewPassesDraw } from "./frontend/view_passes.ts";
import { viewBegin } from "./frontend/view_setup.ts";
import { backendScene } from "./scene.ts";
import type { Entity } from "../sim/entity_types.ts";
import type { RenderWorld } from "../platform/ports/render_port.ts";

// rInitParticleTexture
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

/** @see WinQuake/gl_rmisc.c R_InitParticleTexture */
export function rInitParticleTexture(): THREE.DataTexture {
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
 * @see WinQuake/gl_rmisc.c R_TimeRefresh_f
 */
export function rTimeRefreshF(): void {
  const cl = rBound.rWorld;
  // the passes draw nothing without a world or with r_norefresh set, so
  // the timing would be meaningless (gl_rmisc.c prints it anyway).
  const frame = rBound.rFrame;
  if (
    cl === null || !cl.worldmodel || frame === null || r_norefresh.value
  ) {
    conPrintf("timerefresh: no map loaded or r_norefresh is set\n");
    return;
  }

  // WebGL is asynchronous; finish() plus a 1-pixel readback stands in for
  // glFinish() when running on a WebGL backend.
  const gl =
    vidState.renderer && typeof vidState.renderer.getContext === "function" ?
      vidState.renderer.getContext() as RendererContextLike | null :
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

  // the view record as the client's frame has it now: a CSQC program's last
  // view may have been into a target, which renderscene has since put back
  viewRecordFill(threeTables.view, frame);
  // only the 3D view is timed: the last frame's 2D is not drawn under it (the
  // next frame starts its own), and no view goes over another
  d2dFlushList();
  threeTables.view.viewsdrawn = 0;

  finish();

  const start = sysFloatTime();
  for (let i = 0; i < 128; i++) {
    rRefdef.viewangles[1] = i / 128.0 * 360.0;
    viewRecordRefdef(threeTables.view, rRefdef);
    // the passes don't set rOrigin and the view leaf; viewBegin
    // does (docs/design/engine-interfaces.md 2.3). The vSetContentsColor and
    // vCalcBlend calls stay out: their inputs don't change in the loop (4.5).
    viewBegin(rState, rRefdef.vieworg, cl);
    viewPassesDraw(backendScene, rState, frame, cl);
  }

  finish();
  const stop = sysFloatTime();
  const time = stop - start;
  conPrintf(
    time.toFixed(6) + " seconds (" + (128 / time).toFixed(6) + " fps)\n",
  );
}

/** @see WinQuake/gl_rmisc.c R_Init */
export function rInit(): { particleTexture: THREE.DataTexture } {
  glModelUploadInit();
  // Register commands
  cmdAddCommand("timerefresh", rTimeRefreshF);
  cmdAddCommand("pointfile", rReadPointFileF);
  // envmap (R_Envmap_f) is not ported: it renders six 256x256 views and
  // writes them to env0.rgb ... env5.rgb with COM_WriteFile, a developer
  // tool with nowhere to write in the browser.

  // Register cvars
  cvarRegisterVariable(r_norefresh);
  cvarRegisterVariable(r_lightmap);
  cvarRegisterVariable(r_fullbright);
  // johnfitz (QuakeSpasm gl_rmisc.c R_Init); lightmap.ts polls
  // gl_overbright for R_RebuildAllLightmaps instead of a cvar callback
  cvarRegisterVariable(gl_overbright);
  cvarRegisterVariable(gl_overbright_models);
  cvarRegisterVariable(gl_fullbrights);
  cvarRegisterVariable(r_drawentities);
  cvarRegisterVariable(r_drawworld); // QuakeSpasm gl_rmisc.c R_Init
  cvarRegisterVariable(r_drawviewmodel);
  cvarRegisterVariable(r_shadows);
  cvarRegisterVariable(r_mirroralpha);
  cvarRegisterVariable(r_wateralpha);
  cvarRegisterVariable(r_litwater); // QuakeSpasm/Ironwail gl_rmisc.c
  cvarRegisterVariable(r_dynamic);
  cvarRegisterVariable(r_flatlightstyles); // Ironwail gl_rmisc.c R_Init
  cvarRegisterVariable(r_lerplightstyles);
  cvarRegisterVariable(r_dlightpvs); // Icaro: DarkPlaces-style dlight PVS
  cvarRegisterVariable(r_novis);
  cvarRegisterVariable(r_speeds);
  cvarRegisterVariable(r_pos);

  cvarRegisterVariable(gl_clear);
  cvarRegisterVariable(r_clearcolor);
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

  const particleTex = rInitParticleTexture();

  // Fog_Init (Ironwail gl_rmisc.c R_Init) moved to the client (wire/client_setup.ts
  // initClient): fog is client state the frame carries, and the headless
  // host, which has no renderer, still parses svc_fog and the fog command.
  skyInit(); // johnfitz

  // Initialize gl_rmain scene/camera
  rInitRmain();

  return { particleTexture: particleTex };
}

/**
 * RenderSession.newMap: `cl` is the client's RenderWorld.
 * @see WinQuake/gl_rmisc.c R_NewMap
 */
export function rNewMap(cl: RenderWorld): {
  worldEntity: Entity | null;
  skytexturenum: number;
  mirrortexturenum: number;
} {
  // Initialize light style values
  for (let i = 0; i < 256; i++) {
    dLightStyleValue[i] = 264; // normal light value
  }

  // clear out efrags in case the level hasn't been reloaded
  rClearLeafEfrags(cl.worldmodel);

  rNewMapRmain();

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

  // Set sky texture number in world_surfaces.ts for drawTextureChains
  rState.skytexturenum = skyTexNum;
  rState.mirrortexturenum = mirrorTexNum;

  // Fog_NewMap (Ironwail gl_rmisc.c R_NewMap) runs client-side, before
  // newMap, so the warm-up frame already carries the map's fog (#346).
  skyNewMap(
    cl.worldmodel !== null && cl.worldmodel !== undefined ?
      cl.worldmodel.entities :
      null,
  ); // johnfitz -- skybox in worldspawn

  return {
    worldEntity: rState.rWorldEntity,
    skytexturenum: skyTexNum,
    mirrortexturenum: mirrorTexNum,
  };
}

/**
 * No-op in GL renderer
 * @see WinQuake/gl_rmisc.c D_FlushCaches
 */
export function dFlushCaches(): void {
  // no-op
}
