// Origin: WinQuake/gl_rmain.c; Quakespasm-Spiked Quake/gl_rmain.c
// The passes of one view:
// the views behind the portals it sees (portal_views.ts), the map's skyroom,
// when the last view saw sky, then the view. The front-end puts each pass's camera in the view record and what it
// shows in the tables, and the backend draws it at once (Scene.draw). Core:
// nothing here imports three.

import { conPrintf } from "../../console/print.ts";
import type { Scene } from "../../platform/ports/scene_port.ts";
import type {
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import { isXRActive } from "../../platform/vid_state.ts";
import { CONTENTS_SOLID } from "../../sim/model/bspfile.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import { PITCH, ROLL, YAW } from "../../sim/limits.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import { fxStep } from "../../fx/particles.ts";
import { aliasLightFill } from "./alias_light.ts";
import type { BrushFillState } from "./brush_entity.ts";
import { coronasFill } from "./coronas.ts";
import { debugViewFill } from "./debug_view.ts";
import { dlightsFill, rPushDlights } from "./dynamic_light.ts";
import {
  instancesAddMirrorBody,
  instancesAddViewModels,
  instancesFillEntities,
} from "./instances.ts";
import { lightmapState, lightmapViewFill, rFillStains } from "./lightmap.ts";
import { portalRowsMark, portalViewsDraw } from "./portal_views.ts";
import { r_fastsky, rOrigin } from "./refdef.ts";
import {
  skyroom,
  skyroomPass,
  skySkyRoomView,
  skyTurnView,
} from "./sky_room.ts";
import {
  contentsLiquid,
  viewLeafContents,
  viewRefused,
  viewSetup,
  type ViewState,
} from "./view_setup.ts";
import { worldFill, type WorldFillState } from "./world_fill.ts";
import { r_pos } from "../shared/cvars.ts";

/** What the passes read and write of the renderer's state (frontState). */
export interface PassesState
  extends ViewState, WorldFillState, BrushFillState {}

const _savedOrg = new Float32Array(3);
const _savedAngles = new Float32Array(3);
const _savedEye = new Float32Array(3);

/** Whether this view draws a skyroom behind its sky. */
function drawsSkyRoom(scene: Scene, frame: RenderFrame): boolean {
  // a CSQC program's VF_SKYROOM_CAMERA stands in for the map's skyroom
  // r_fastsky turns it off (Quakespasm-Spiked gl_rmain.c R_SkyroomWasVisible)
  return (skyroom.enabled || frame.skycameraon) && skyroomPass.visible &&
    r_fastsky.value === 0 &&
    isXRActive() === false && scene.tables.view.drawworld;
}

/**
 * Draws the world from the skyroom's camera, then puts the view's back.
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
function drawSkyRoom(
  scene: Scene,
  state: PassesState,
  frame: RenderFrame,
  world: RenderWorld,
): void {
  const view = scene.tables.view;
  vectorCopy(view.origin, _savedOrg);
  vectorCopy(view.angles, _savedAngles);
  vectorCopy(rOrigin, _savedEye);
  const viewleaf = state.rViewLeaf;
  const numvisedicts = frame.numvisedicts;

  if (frame.skycameraon) {
    // FTEQW: the camera's own place, with the view's angles turned by the
    // program's axis and angle
    vectorCopy(frame.skycamera, view.origin);
    const spin = frame.skyspin;
    skyTurnView(view.angles, spin[0], spin[1], spin[2], spin[3]);
  } else {
    skySkyRoomView(view.origin, view.angles, frame.time);
  }
  vectorCopy(view.origin, rOrigin);
  state.rViewLeaf = modPointInLeaf(rOrigin, world.worldmodel!);
  state.rOldViewLeaf = -1; // mark its leaves

  try {
    viewSetup(scene, state, frame);
    worldFill(scene, state, frame, world);
    const { instances } = scene.tables;
    instancesFillEntities(instances, frame, world.worldmodel, state);
    aliasLightFill(instances, frame, world);
    rFillStains(world.worldmodel);
    lightmapViewFill(view, world.worldmodel, state.rFrameCount);
    scene.draw("skyroom");
    skyroomPass.frame = state.rFrameCount;
    vectorCopy(rOrigin, skyroomPass.eye);
  } finally {
    // a failed pass too: the client goes on from the view's camera
    vectorCopy(_savedOrg, view.origin);
    vectorCopy(_savedAngles, view.angles);
    vectorCopy(_savedEye, rOrigin);
    state.rViewLeaf = viewleaf;
    state.rOldViewLeaf = -1; // and the view's again
    // static entities are added by each world walk
    frame.numvisedicts = numvisedicts;
  }
  // each view is a frame to the dynamic lights' marks
  rPushDlights(frame, world, state.rFrameCount);
}

/**
 * Draws the view in the view record: its skyroom first, if it has one.
 * tables.view must be filled (viewRecordFill) and the view leaf found
 * (viewBegin) first. A refused view is still passed on: the backend then
 * only presents the view before it and draws the 2D under this one.
 * `debugServer` is the local server r_showbboxes draws the boxes of.
 */
export function viewPassesDraw(
  scene: Scene,
  state: PassesState,
  frame: RenderFrame,
  world: RenderWorld | null,
  debugServer: DebugServerView | null,
): void {
  const view = scene.tables.view;
  view.skyMask = false;
  // before the skyroom's leaf goes in: the backend warps the view before this
  // one, and picks this one's target, in the first pass
  view.inLiquid = contentsLiquid(viewLeafContents(state));
  view.refused = viewRefused(state, world);
  if (view.refused) {
    scene.draw("view");
    return;
  }

  // r_speeds counts the skyroom's polygons with the view's
  state.cBrushPolys = 0;

  // only for r_dlightpixel: its clusters and shader read them
  if (lightmapState.pixel) dlightsFill(scene.tables.dlights, frame);
  else scene.tables.dlights.count = 0;
  // before the skyroom: the first pass reads the view's blend
  coronasFill(
    scene.tables.coronas,
    view,
    frame,
    state.rFrameCount,
    rOrigin,
  );

  // the views behind the portals, each into its own target
  portalViewsDraw(scene, state, frame, world);

  skyroomPass.frame = -1;
  if (world !== null && drawsSkyRoom(scene, frame)) {
    drawSkyRoom(scene, state, frame, world);
    view.skyMask = true;
  }

  viewSetup(scene, state, frame);
  worldFill(scene, state, frame, world);
  debugViewFill(scene, frame, debugServer);

  const { instances, particles } = scene.tables;
  const worldmodel = world?.worldmodel ?? null;
  const brushSky = instancesFillEntities(instances, frame, worldmodel, state);
  instancesAddViewModels(instances, frame);
  if (scene.tables.world.mirror.count > 0) {
    instancesAddMirrorBody(instances, frame, world?.entities ?? null);
  }
  portalRowsMark(instances, false, view);

  // a view into a target doesn't say what the screen's view saw, and from
  // inside a wall any sky seen is not the view's
  if (view.viewtarget === -1) {
    skyroomPass.visible = (scene.tables.world.sky.count > 0 || brushSky) &&
      viewLeafContents(state) !== CONTENTS_SOLID;
  }

  // Once a frame, at its first view on the screen. Deviation:
  // Quakespasm-Spiked moves the particles in each view, and not at all with
  // drawworld 0.
  if (view.viewsdrawn === 0 && view.viewtarget === -1) {
    fxStep(
      frame.time,
      frame.oldtime,
      frame.sv_gravity,
      particles,
      worldmodel,
      state.rFrameCount,
      rOrigin,
      skyroomPass.frame,
      skyroomPass.frame === -1 ? null : skyroomPass.eye,
    );
  }
  // after the step: an effect it runs may start a light
  aliasLightFill(instances, frame, world);
  rFillStains(worldmodel);
  lightmapViewFill(view, worldmodel, state.rFrameCount);
  view.brushPolys = state.cBrushPolys;
  scene.draw("view");

  if (r_pos.value !== 0 && view.viewtarget === -1 && world !== null) {
    // Ironwail R_RenderView: the view entity's origin, truncated, and view
    // angles. Deviation: the refdef's (with the view's kick and roll), not
    // cl.viewangles, which the renderer doesn't see.
    conPrintf(posLine(world.entities[frame.viewentity].origin, view.angles));
  }
}

/**
 * The line r_pos prints: position and angles truncated to integers.
 * @see Ironwail Quake/gl_rmain.c R_RenderView
 */
export function posLine(
  origin: ArrayLike<number>,
  angles: ArrayLike<number>,
): string {
  return "x " + (origin[0] | 0) + " y " + (origin[1] | 0) + " z " +
    (origin[2] | 0) + " (pitch " + (angles[PITCH] | 0) + " yaw " +
    (angles[YAW] | 0) + " roll " + (angles[ROLL] | 0) + ")\n";
}
