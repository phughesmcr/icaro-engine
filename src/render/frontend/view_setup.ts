// Origin: WinQuake/gl_rmain.c; Ironwail Quake/gl_rmain.c
// The head of a view:
// R_SetupFrame in two halves. viewBegin finds the eye and the view
// leaf, which the client needs before it draws; viewSetup, before each pass,
// sets what the world walk, the entities and the backend read for that pass's
// camera. Core: nothing here imports three.

import type { Entity } from "../../sim/entity_types.ts";
import type { Vec3Read } from "../../sim/mathlib.ts";
import type { Scene } from "../../platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import {
  isXRActive,
  xrGetHeadOrigin,
  xrResetHeadOrigin,
} from "../../platform/vid_state.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
} from "../../sim/model/bspfile.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import { angleVectors, vectorCopy } from "../../sim/mathlib.ts";
import { rAnimateLight } from "./dynamic_light.ts";
import { r_norefresh, rOrigin, vpn, vright, vup } from "./refdef.ts";
import { r_fullbright, r_waterwarp } from "../shared/cvars.ts";
import { textureAnimationTenths } from "./texture_anim.ts";
import { worldMaterialsFill } from "./world_materials.ts";
import { rSetFrustum, viewSetupXRFrusta } from "./view_frustum.ts";

/** What a view reads and writes of the renderer's state (rState). */
export interface ViewState {
  readonly rWorldEntity: Entity | null;
  rFrameCount: number;
  rViewLeaf: number;
  rOldViewLeaf: number;
}

const _xrLastViewOrg = new Float32Array(3); // vieworg of the last XR frame
const XR_ORIGIN_JUMP = 128; // units moved in one frame that count as a teleport

/**
 * Whether a view draws nothing: r_norefresh, or no world model yet.
 * @see WinQuake/gl_rmain.c R_RenderView
 */
export function viewRefused(
  state: Pick<ViewState, "rWorldEntity">,
  world: RenderWorld | null,
): boolean {
  if (r_norefresh.value) return true;
  // rWorldEntity is not null: frontInit creates it before any view
  return !state.rWorldEntity!.model || (world !== null && !world.worldmodel);
}

/**
 * Renderer.beginView: the head of C's
 * R_SetupFrame that the client needs back before it draws. Returns 0 when
 * the view would draw nothing (viewRefused), so vRenderView skips
 * vSetContentsColor and vCalcBlend as R_SetupFrame did. Otherwise sets rOrigin
 * and the view leaf and returns the leaf's contents, which vRenderView hands
 * to vSetContentsColor before vCalcBlend.
 *
 * Behaviour change (§4.5): the view leaf and rOrigin are set before
 * rPushDlights, rAnimateLight and the rFrameCount increment rather than
 * after; none of those reads them.
 * @see WinQuake/gl_rmain.c R_SetupFrame
 */
export function viewBegin(
  state: ViewState,
  vieworg: Vec3Read,
  world: RenderWorld | null,
): number {
  if (viewRefused(state, world)) return 0;

  // Deviation (web-only): C's camera is r_refdef.vieworg. In an XR session
  // the camera is the head, which leans away from the body, so rOrigin,
  // the view leaf (PVS) and the contents colour use the previous frame's
  // head position (the pose is only known inside render()).
  if (isXRActive()) {
    // A teleport or other jump of the view origin makes last frame's head
    // stale: fall back to the body for this frame.
    const dx = vieworg[0] - _xrLastViewOrg[0];
    const dy = vieworg[1] - _xrLastViewOrg[1];
    const dz = vieworg[2] - _xrLastViewOrg[2];
    vectorCopy(vieworg, _xrLastViewOrg);
    if (dx * dx + dy * dy + dz * dz > XR_ORIGIN_JUMP * XR_ORIGIN_JUMP) {
      xrResetHeadOrigin();
    }
  }

  if (isXRActive() === false || xrGetHeadOrigin(rOrigin) === false) {
    vectorCopy(vieworg, rOrigin);
  }

  // current viewleaf
  state.rOldViewLeaf = state.rViewLeaf;
  const worldmodel = world !== null ? world.worldmodel : null;
  if (worldmodel !== null) {
    state.rViewLeaf = modPointInLeaf(rOrigin, worldmodel);
  }

  // R_SetupFrame passed 0 with no leaf, which vSetContentsColor treats as
  // empty; CONTENTS_EMPTY keeps 0 free to mean "won't draw".
  return viewLeafContents(state);
}

/** The contents of the view leaf, CONTENTS_EMPTY with none. */
export function viewLeafContents(
  state: Pick<ViewState, "rWorldEntity" | "rViewLeaf">,
): number {
  const leafs = state.rWorldEntity?.model?.leafs ?? null;
  return leafs !== null && state.rViewLeaf >= 0 ?
    leafs.contents[state.rViewLeaf] :
    CONTENTS_EMPTY;
}

/**
 * Sets up one pass from the camera in the view record and the leaf in state:
 * the light styles, r_waterwarp 2's field of view, the view's vectors, the
 * culling frustum (the headset's eyes in WebXR) and the material frames.
 * `warpLeaf` is the leaf whose liquid wobbles the field of view: the pass's
 * own, except in a portal's pass, whose image goes where the view sees the
 * hole and so takes the view's.
 * @see WinQuake/gl_rmain.c R_SetupFrame
 */
export function viewSetup(
  scene: Scene,
  state: ViewState,
  frame: RenderFrame,
  warpLeaf: number = state.rViewLeaf,
): void {
  const view = scene.tables.view;

  // don't allow cheats in multiplayer
  if (frame.maxclients > 1) {
    r_fullbright.value = 0;
    r_fullbright.string = "0";
  }

  rAnimateLight(frame, frame.lightstyles);

  // r_waterwarp above 1: Ironwail R_SetupView wobbles the FOV while the eye
  // is in a liquid (or the server forces underwater). The leaf is the pass's
  // own, not view.inLiquid: a skyroom wobbles by its camera's.
  view.fovScaleX = 1;
  view.fovScaleY = 1;
  const leafs = state.rWorldEntity?.model?.leafs ?? null;
  if (
    warpLeaf >= 0 && leafs !== null &&
    waterWarpFovActive(
      r_waterwarp.value,
      leafs.contents[warpLeaf],
      view.forceunderwater,
    )
  ) {
    view.fovScaleX = waterWarpFovScaleX(view.time);
    view.fovScaleY = waterWarpFovScaleY(view.time);
  }

  ++state.rFrameCount;

  // the view's vectors; rOrigin and the view leaf were set by viewBegin, or
  // are the skyroom's
  angleVectors(view.angles, vpn, vright, vup);
  vectorCopy(rOrigin, view.eye);
  vectorCopy(vpn, view.forward);
  vectorCopy(vright, view.right);
  vectorCopy(vup, view.up);

  rSetFrustum(view);
  viewSetupXRFrusta(scene); // WebXR: cull with the headset's eyes

  // the world materials' frames and opacity for this view: the world's
  // batches and the brush entities read them, so before the world is drawn or
  // hidden
  worldMaterialsFill(
    scene.tables.materials,
    view,
    textureAnimationTenths(view.time),
  );
}

/** Water, slime or lava. */
export function contentsLiquid(contents: number): boolean {
  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA;
}

/**
 * Ironwail R_SetupView's FOV warp (QuakeSpasm's only r_waterwarp mode): on
 * when r_waterwarp is above 1 and the eye is in a liquid or the server forces
 * the underwater state
 */
export function waterWarpFovActive(
  value: number,
  contents: number,
  forceunderwater: boolean,
): boolean {
  if (value <= 1) {
    return false;
  }

  return contentsLiquid(contents) || forceunderwater;
}

/**
 * The factor the FOV warp puts on tan( fov_x / 2 ). The variance is a
 * percentage of the view's width, 2 * tan( fov / 2 ), so the effect isn't too
 * dramatic at a high FOV and too subtle at a low one.
 * @see Ironwail Quake/gl_rmain.c R_SetupView
 */
export function waterWarpFovScaleX(time: number): number {
  return 0.97 + Math.sin(time * 1.5) * 0.03;
}

/** The factor on tan( fov_y / 2 ), the other way round from x's. */
export function waterWarpFovScaleY(time: number): number {
  return 1.03 - Math.sin(time * 1.5) * 0.03;
}
