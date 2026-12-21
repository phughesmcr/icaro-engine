// Origin: Icaro
// The view record (Scene.tables.view): what the backend reads of the view being drawn,
// copied from the client's frame by the front-end. The frame's clock fields
// are accessors that allocate a heap number on each read, so the fill reads
// each once.

import type { ViewRecord } from "../../platform/ports/scene_port.ts";
import type {
  RefDef,
  RenderFog,
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import {
  gl_subdivide_size,
  r_drawworld,
  r_fastsky,
  r_oldwater,
  r_skyalpha,
} from "./refdef.ts";
import { skySetupFrame } from "./sky.ts";

/**
 * The fog fields from the client's resolved fog (fog.ts fogFillFrame), and the
 * sky's, whose wind reads the record's clock.
 */
export function viewRecordFog(view: ViewRecord, fog: RenderFog): void {
  view.fogDensity = fog.density;
  const c = fog.color;
  const out = view.fogColor;
  out[0] = c[0];
  out[1] = c[1];
  out[2] = c[2];
  out[3] = c[3];
  view.skyfog = fog.skyfog;
  view.fastSky = r_fastsky.value !== 0;
  view.skyAlpha = r_skyalpha.value;
  skySetupFrame(view.time, view.skyWind);
  // QuakeSpasm DrawWaterPoly: the old warp's wave is GLQuake's on polygons
  // over 48 units, and its corrected one on finer ones
  // Deviation: it takes the size the map loaded with (load_subdivide_size);
  // this reads the cvar now, so a change shows before the polygons follow
  view.oldWaterWave = r_oldwater.value === 0 ?
    0 :
    gl_subdivide_size.value > 48 ?
    1 / 8 :
    Math.PI / 64;
}

/**
 * The clock fields alone: at map load (buildLightmaps), whose material
 * frames and batches are picked at the load's time, which no view has
 * written yet.
 */
export function viewRecordClock(view: ViewRecord, frame: RenderFrame): void {
  view.time = frame.time;
  view.waterTime = frame.realtime;
}

/**
 * The signon fields alone: at the end of each frame, which runs on frames
 * with no view too (software emulation's lookup table reads them).
 */
export function viewRecordSignon(
  view: ViewRecord,
  frame: RenderFrame,
  world: RenderWorld | null,
): void {
  view.signon = frame.signon;
  const worldmodel = world !== null ? world.worldmodel : null;
  view.unlitMap = worldmodel !== null && worldmodel.litfile !== true;
}

/**
 * Whether the world's surfaces, water and sky are drawn: r_drawworld 0 hides
 * them, in single player only. Leaves are still marked and static entities
 * stored, so entities draw as before.
 * @see QuakeSpasm Quake/gl_rmain.c r_drawworld_cheatsafe
 */
export function viewShowsWorld(
  drawworld: number,
  maxclients: number,
): boolean {
  return maxclients !== 1 || drawworld !== 0;
}

/**
 * The refdef fields alone: also each frame of timerefresh, which turns the
 * client's refdef between draws.
 */
export function viewRecordRefdef(view: ViewRecord, refdef: RefDef): void {
  const r = refdef.vrect;
  const vrect = view.vrect;
  vrect[0] = r.x;
  vrect[1] = r.y;
  vrect[2] = r.width;
  vrect[3] = r.height;
  view.vrectScale = refdef.vrectScale;
  const org = refdef.vieworg;
  const ang = refdef.viewangles;
  for (let i = 0; i < 3; i++) {
    view.origin[i] = org[i];
    view.angles[i] = ang[i];
  }
  view.fovX = refdef.fovX;
  view.fovY = refdef.fovY;
  view.viewWiden = refdef.viewWiden;
}

/**
 * Fills the record for the view the client is about to draw (renderView),
 * before the view before it is presented, which reads it too.
 */
export function viewRecordFill(
  view: ViewRecord,
  frame: RenderFrame,
  world: RenderWorld | null,
): void {
  viewRecordRefdef(view, frame.refdef);
  view.drawworld = frame.drawworld;
  view.showWorld = viewShowsWorld(r_drawworld.value, frame.maxclients);
  view.viewsdrawn = frame.viewsdrawn;
  const target = frame.viewtarget;
  view.viewtarget = target !== null ? target.id : -1;
  viewRecordSignon(view, frame, world);
  const angles = frame.vrbaseangles;
  const origin = frame.vrbaseorigin;
  for (let i = 0; i < 3; i++) {
    view.vrbaseangles[i] = angles[i];
    view.vrbaseorigin[i] = origin[i];
  }
  view.vrbaseknown = frame.vrbaseknown;
  view.gamma = frame.v_gamma;
  view.contrast = frame.v_contrast;
  view.forceunderwater = frame.forceunderwater;
  viewRecordClock(view, frame);
  viewRecordFog(view, frame.fog);
}
