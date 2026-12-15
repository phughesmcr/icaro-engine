// Origin: Icaro
// The view record (Scene.tables.view; docs/design/stage-6-contracts.md,
// Passes and multiple views): what the backend reads of the view being drawn,
// copied from the client's frame by the front-end. The frame's clock fields
// are accessors that allocate a heap number on each read, so the fill reads
// each once.

import type { ViewRecord } from "../../platform/ports/scene_port.ts";
import { CONTENTS_EMPTY } from "../../sim/model/bspfile.ts";
import type {
  RefDef,
  RenderFog,
  RenderFrame,
} from "../../platform/ports/render_port.ts";

/**
 * A view record as the backend reads it before any view: an empty rectangle
 * at scale 1, the world drawn, no target, gamma and contrast 1, the clock at
 * 0 and no fog.
 */
export function newViewRecord(): ViewRecord {
  const fogColor = new Float32Array(4);
  fogColor[3] = 1;
  return {
    vrect: new Int32Array(4),
    vrectScale: 1,
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    fovX: 0,
    fovY: 0,
    fovScaleX: 1,
    fovScaleY: 1,
    contents: CONTENTS_EMPTY,
    drawworld: true,
    viewsdrawn: 0,
    viewtarget: -1,
    skyMask: false,
    mirrorPlane: new Float32Array(4),
    signon: false,
    vrbaseangles: new Float32Array(3),
    vrbaseorigin: new Float32Array(3),
    vrbaseknown: false,
    vBlend: new Float32Array(4),
    showTris: 0,
    gamma: 1,
    contrast: 1,
    forceunderwater: false,
    time: 0,
    waterTime: 0,
    fogDensity: 0,
    fogColor,
    skyfog: 0,
  };
}

/** The fog fields from the client's resolved fog (fog.ts fogFillFrame). */
export function viewRecordFog(view: ViewRecord, fog: RenderFog): void {
  view.fogDensity = fog.density;
  const c = fog.color;
  const out = view.fogColor;
  out[0] = c[0];
  out[1] = c[1];
  out[2] = c[2];
  out[3] = c[3];
  view.skyfog = fog.skyfog;
}

/**
 * The clock fields alone: at map load (glBuildLightmaps), whose material
 * frames and batches are picked at the load's time, which no view has
 * written yet.
 */
export function viewRecordClock(view: ViewRecord, frame: RenderFrame): void {
  view.time = frame.time;
  view.waterTime = frame.realtime;
}

/**
 * The signon field alone: at the end of each frame, which runs on frames
 * with no view too (software emulation's lookup table reads it).
 */
export function viewRecordSignon(view: ViewRecord, frame: RenderFrame): void {
  view.signon = frame.signon;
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
}

/**
 * Fills the record for the view the client is about to draw (renderView),
 * before the view before it is presented, which reads it too.
 */
export function viewRecordFill(view: ViewRecord, frame: RenderFrame): void {
  viewRecordRefdef(view, frame.refdef);
  view.drawworld = frame.drawworld;
  view.viewsdrawn = frame.viewsdrawn;
  const target = frame.viewtarget;
  view.viewtarget = target !== null ? target.id : -1;
  view.signon = frame.signon;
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
