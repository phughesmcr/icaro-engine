// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/gl_sky.c
// The front-end's part of a brush entity's draw (R_DrawBrushModel), done as the
// instance table is filled (instances.ts): culling, the dynamic lights' marks
// on its surfaces and their lightmap texels, and whether the view sees a sky
// face of it. Core: nothing here imports three.

import type { RenderFrame } from "../../platform/ports/view_port.ts";
import type { Entity } from "../../sim/entity_types.ts";
import { entScaleDecode, MAX_DLIGHTS } from "../../sim/limits.ts";
import { angleVectors, dotProduct, vectorMA } from "../../sim/mathlib.ts";
import { type Model } from "../../sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
} from "../../sim/model/types_brush.ts";
import {
  rDlightBoxLeafBit,
  rDlightSeesLeaf,
  rMarkLights,
} from "./dynamic_light.ts";
import {
  rIsLitTurb,
  rLitWaterActive,
  rUpdateSurfaceLightmap,
} from "./lightmap.ts";
import { BACKFACE_EPSILON } from "../shared/tables.ts";
import { gl_flashblend } from "./refdef.ts";
import { rCullBox } from "./view_frustum.ts";

/** What the fill reads and writes of the renderer's state (rState). */
export interface BrushFillState {
  rFrameCount: number;
  /** r_speeds' count of brush surfaces. */
  cBrushPolys: number;
}

const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);
const _eye = new Float32Array(3);
const _temp = new Float32Array(3);
const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

function turned(e: Entity): boolean {
  return e.angles[0] !== 0 || e.angles[1] !== 0 || e.angles[2] !== 0;
}

/**
 * Whether the box of brush entity e is in the view. It scales with the entity,
 * and for a turned one it is the model's radius. Leaves the box in _mins and
 * _maxs.
 * @see QuakeSpasm Quake/gl_rmain.c R_CullModelForEntity
 */
function inView(e: Entity, model: Model): boolean {
  const scale = entScaleDecode(e.scale);
  if (turned(e)) {
    for (let i = 0; i < 3; i++) {
      _mins[i] = e.origin[i] - model.radius * scale;
      _maxs[i] = e.origin[i] + model.radius * scale;
    }
  } else {
    vectorMA(e.origin, scale, model.mins, _mins);
    vectorMA(e.origin, scale, model.maxs, _maxs);
  }
  return rCullBox(_mins, _maxs) === false;
}

/**
 * Marks the dynamic lights on an inline brush model's surfaces (not the
 * world's, drawn as an entity: rPushDlights has marked them). inView has left
 * its box.
 */
function markLights(model: Model, frame: RenderFrame, world: Model | null) {
  if (model.firstmodelsurface === 0 || gl_flashblend.value !== 0) return;
  const root = model.hulls[0].firstclipnode;
  // r_dlightpvs (dynamic_light.ts): the world leaf the model's box lies in (-1
  // when it spans several), found at the first light (-2 until then)
  let leafBit = -2;
  const time = frame.time; // a getter: one read, not one per light
  for (let k = 0; k < MAX_DLIGHTS; k++) {
    const light = frame.dlights[k];
    if (light.die < time || light.radius === 0) continue;
    if (leafBit === -2) leafBit = rDlightBoxLeafBit(_mins, _maxs, world);
    if (rDlightSeesLeaf(k, light, world, leafBit) === false) continue;
    rMarkLights(light, k, model, root);
  }
}

/** The viewer at `eye` in the entity's axes, into _eye. */
function turnEye(e: Entity, eye: Float32Array): void {
  for (let i = 0; i < 3; i++) _eye[i] = eye[i] - e.origin[i];
  if (turned(e) === false) return;
  _temp.set(_eye);
  angleVectors(e.angles, _forward, _right, _up);
  _eye[0] = dotProduct(_temp, _forward);
  _eye[1] = -dotProduct(_temp, _right);
  _eye[2] = dotProduct(_temp, _up);
}

/**
 * Whether surface `surf` of an entity of scale `scale` is turned to the viewer, whom
 * turnEye has put in the entity's axes: in world units, so the plane's
 * distance is scaled instead.
 */
function facesEye(model: Model, surf: number, scale: number): boolean {
  const surfaces = model.surfaces!; // it has the surface, so planes too
  const plane = surfaces.plane[surf], n = model.planes!.normal;
  const dot = _eye[0] * n[plane * 3] + _eye[1] * n[plane * 3 + 1] +
    _eye[2] * n[plane * 3 + 2] - model.planes!.dist[plane] * scale;
  return (surfaces.flags[surf] & SURF_PLANEBACK) !== 0 ?
    dot < -BACKFACE_EPSILON :
    dot > BACKFACE_EPSILON;
}

/** brushEntityFill: out of the view, nothing is drawn. */
export const BRUSH_CULLED = 0;
export const BRUSH_SHOWN = 1;
/** In the view, with a sky face turned to it. */
export const BRUSH_SHOWS_SKY = 2;

/**
 * Culls brush entity e, and for one in the view brings its surfaces' dynamic
 * light up to date. `world` is the map's model and `eye` the view's origin.
 * @see WinQuake/gl_rsurf.c R_DrawBrushModel
 */
export function brushEntityFill(
  e: Entity,
  frame: RenderFrame,
  world: Model | null,
  state: BrushFillState,
  eye: Float32Array,
): number {
  const model = e.model!; // the caller's
  if (inView(e, model) === false) return BRUSH_CULLED;
  markLights(model, frame, world);

  const surfaces = model.surfaces;
  if (surfaces === null) return BRUSH_SHOWN;
  const litWater = rLitWaterActive(world);
  let sky = false;
  let eyeTurned = false;
  const first = model.firstmodelsurface;
  const end = first + model.nummodelsurfaces;
  for (let surf = first; surf < end; surf++) {
    const flags = surfaces.flags[surf];
    state.cBrushPolys++;
    if ((flags & SURF_DRAWSKY) !== 0) {
      if (sky === false) {
        if (eyeTurned === false) turnEye(e, eye);
        eyeTurned = true;
        sky = facesEye(model, surf, entScaleDecode(e.scale));
      }
    } else if (
      (flags & SURF_DRAWTURB) === 0 ||
      // a lit liquid samples its page while r_litwater is on
      (litWater && rIsLitTurb(flags))
    ) {
      rUpdateSurfaceLightmap(model, surf, frame, state.rFrameCount);
    }
  }
  return sky ? BRUSH_SHOWS_SKY : BRUSH_SHOWN;
}
