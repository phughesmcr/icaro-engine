// Origin: WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c
// The front-end's startup: its cvars, the ones both halves of the renderer
// read and fx/'s, and the timerefresh command's loop.

import { conPrintf } from "../../console/print.ts";
import { cvarRegisterVariable, cvarSetCallback } from "../../console/cvar.ts";
import type { Cvar } from "../../console/cvar_registry.ts";
import { modSetAllExtraFlags } from "../../sim/model/alias.ts";
import { r_decal_noperpendicular } from "../../fx/decal.ts";
import { partCapInit } from "../../fx/particle_cap.ts";
import { portalViewsInit } from "./portal_views.ts";
import {
  r_part_beams,
  r_part_contentswitch,
  r_part_maxparticles,
  r_particledesc,
} from "../../fx/particle_script.ts";
import { r_part_rain, r_part_rain_quantity } from "../../fx/surface.ts";
import type {
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import type { Scene } from "../../platform/ports/scene_port.ts";
import { sysFloatTime } from "../../platform/sys.ts";
import { Entity } from "../../sim/entity_types.ts";
import { d2dFlushList } from "../../ui/draw2d.ts";
import {
  gl_fullbrights,
  gl_max_size,
  gl_overbright,
  gl_overbright_models,
  r_fullbright,
  r_mirroralpha,
  r_pos,
} from "../shared/cvars.ts";
import { dLightStyleValue } from "../shared/tables.ts";
import { gl_dlightcap } from "./coronas.ts";
import { r_showbboxes, r_showtris } from "./debug_view.ts";
import {
  r_dlightpixel,
  r_dlightpvs,
  r_flatlightstyles,
  r_lerplightstyles,
} from "./dynamic_light.ts";
import { glModelUploadInit } from "./model_upload.ts";
import { r_particlecap, vid_quality } from "./quality.ts";
import {
  gl_flashblend,
  gl_keeptjunctions,
  gl_nocolors,
  gl_playermip,
  gl_texsort,
  mod_lightgrid,
  r_drawentities,
  r_drawviewmodel,
  r_drawworld,
  r_dynamic,
  r_fastsky,
  r_lavaalpha,
  r_litwater,
  r_nolerp_list,
  r_norefresh,
  r_noshadow_list,
  r_novis,
  r_oldskyleaf,
  r_oldwater,
  r_shadows,
  r_skyalpha,
  r_skywind,
  r_slimealpha,
  r_telealpha,
  r_wateralpha,
  r_waterstyle,
  rRefdef,
} from "./refdef.ts";
import { skyInit } from "./sky.ts";
import { frontState } from "./state.ts";
import { viewPassesDraw } from "./view_passes.ts";
import { viewRecordFill, viewRecordRefdef } from "./view_record.ts";
import { viewBegin } from "./view_setup.ts";

/**
 * For program optimization: draws 128 views spinning through 360 degrees and
 * reports the time taken.
 * @see WinQuake/gl_rmisc.c R_TimeRefresh_f
 */
export function timeRefresh(
  scene: Scene,
  frame: RenderFrame | null,
  world: RenderWorld | null,
  debugServer: DebugServerView | null,
): void {
  // the passes draw nothing without a world or with r_norefresh set, so
  // the timing would be meaningless (gl_rmisc.c prints it anyway).
  if (
    world === null || !world.worldmodel || frame === null || r_norefresh.value
  ) {
    conPrintf("timerefresh: no map loaded or r_norefresh is set\n");
    return;
  }

  const { view } = scene.tables;
  // the view record as the client's frame has it now: a CSQC program's last
  // view may have been into a target, which renderscene has since put back
  viewRecordFill(view, frame, world);
  // only the 3D view is timed: the last frame's 2D is not drawn under it (the
  // next frame starts its own), and no view goes over another
  d2dFlushList();
  view.viewsdrawn = 0;

  scene.finish();

  const start = sysFloatTime();
  for (let i = 0; i < 128; i++) {
    rRefdef.viewangles[1] = i / 128.0 * 360.0;
    viewRecordRefdef(view, rRefdef);
    // the passes don't set rOrigin and the view leaf; viewBegin
    // does. The vSetContentsColor and
    // vCalcBlend calls stay out: their inputs don't change in the loop (4.5).
    viewBegin(frontState, rRefdef.vieworg, world);
    viewPassesDraw(scene, frontState, frame, world, debugServer);
  }

  scene.finish();
  const time = sysFloatTime() - start;
  conPrintf(
    time.toFixed(6) + " seconds (" + (128 / time).toFixed(6) + " fps)\n",
  );
}

/**
 * Registers the front-end's cvars and sets its state up for the first map.
 * The backend registers the ones only it reads (Scene.init).
 * @see WinQuake/gl_rmisc.c R_Init
 */
export function frontInit(): void {
  glModelUploadInit();
  // envmap (R_Envmap_f) is not ported: it renders six 256x256 views and
  // writes them to env0.rgb ... env5.rgb with COM_WriteFile, a developer
  // tool with nowhere to write in the browser.

  cvarRegisterVariable(r_norefresh);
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
  cvarRegisterVariable(r_lavaalpha);
  cvarRegisterVariable(r_slimealpha);
  cvarRegisterVariable(r_telealpha);
  cvarRegisterVariable(r_waterstyle); // FTEQW renderer.c
  cvarRegisterVariable(r_litwater); // QuakeSpasm/Ironwail gl_rmisc.c
  cvarRegisterVariable(r_dynamic);
  cvarRegisterVariable(r_flatlightstyles); // Ironwail gl_rmisc.c R_Init
  cvarRegisterVariable(r_lerplightstyles);
  cvarRegisterVariable(r_dlightpvs); // Icaro: DarkPlaces-style dlight PVS
  cvarRegisterVariable(r_dlightpixel); // Icaro: Ironwail-style clustered dlights
  cvarRegisterVariable(r_novis);
  cvarRegisterVariable(r_oldskyleaf);
  cvarRegisterVariable(r_oldwater);
  cvarRegisterVariable(r_fastsky);
  cvarRegisterVariable(r_skyalpha);
  cvarRegisterVariable(r_skywind);
  cvarRegisterVariable(r_pos);
  cvarRegisterVariable(gl_texsort);
  cvarRegisterVariable(gl_flashblend);
  cvarRegisterVariable(mod_lightgrid);
  cvarRegisterVariable(gl_playermip);
  cvarRegisterVariable(gl_nocolors);
  cvarRegisterVariable(gl_keeptjunctions);
  cvarRegisterVariable(gl_max_size); // C's Draw_Init (gl_draw.c)
  // johnfitz -- lerping; QS registers r_lerpmodels and r_lerpmove here too,
  // but clInit registers them: the client's relink reads them, and a host
  // with no renderer (headless) still runs it
  cvarRegisterVariable(r_nolerp_list);
  cvarRegisterVariable(r_noshadow_list);
  // QS's callbacks: a changed list reflags every known model
  cvarSetCallback(r_nolerp_list as Cvar, modSetAllExtraFlags);
  cvarSetCallback(r_noshadow_list as Cvar, modSetAllExtraFlags);
  cvarRegisterVariable(vid_quality);
  cvarRegisterVariable(r_particlecap);
  cvarRegisterVariable(gl_dlightcap);
  cvarRegisterVariable(r_showtris); // Ironwail registers these in R_Init
  cvarRegisterVariable(r_showbboxes);
  // fx/'s, which a host with no renderer doesn't run
  cvarRegisterVariable(r_particledesc);
  cvarRegisterVariable(r_part_beams);
  cvarRegisterVariable(r_part_contentswitch);
  cvarRegisterVariable(r_part_maxparticles);
  cvarRegisterVariable(r_decal_noperpendicular);
  cvarRegisterVariable(r_part_rain);
  cvarRegisterVariable(r_part_rain_quantity);
  partCapInit(); // web-only: r_part_adaptive
  portalViewsInit(); // FTEQW renderer.c r_portalrecursion, r_portaladaptive

  // Fog_Init (Ironwail gl_rmisc.c R_Init) moved to the client (wire/client_setup.ts
  // initClient): fog is client state the frame carries, and the headless
  // host, which has no renderer, still parses svc_fog and the fog command.
  skyInit(); // johnfitz

  frontState.rWorldEntity = new Entity();
  // initialize light style values to default
  for (let i = 0; i < 256; i++) {
    dLightStyleValue[i] = 264; // 'm' is normal light (char 109, 109-'a' = 12, 12*22 = 264)
  }
}
