// Origin: FTEQW engine/gl/gl_rmain.c; Icaro
// The views behind the portals the view sees (FTE's GLR_DrawPortal). A
// portal's surface is an oriented sprite whose skin is its pair's key
// (sim/portal_pair.ts). Before the view, each of the nearest MAX_PORTAL_VIEWS
// portals in front of the camera gets a pass of its own ("portal"): the camera
// turned through to the partner, the world and entities refilled from a point
// just in front of the partner, drawn into a target of the portal's with the
// partner's plane as the near plane. The view then draws the surface from that
// target (INSTANCE_PORTAL). Core: nothing here imports three.
//
// Deviations from FTE:
// - Recursion: FTE draws each level live, up to r_portalrecursion. Here only
//   the portals the view sees are drawn live. With r_portalrecursion 2 or
//   more a portal seen through another shows its own target from the frame
//   before, which holds the levels behind it, so the depth grows a level a
//   frame and is not bounded by the cvar. Past the limit, a portal with no
//   partner, and WebXR show the sprite's own texels (the flat fill).
// - The low-end budget (r_portaladaptive): dynamic resolution's controller
//   (util/dynres.ts), on a state of its own, halves the portals' targets, then
//   draws each portal every other frame.

import { cvarRegisterVariable } from "../../console/cvar.ts";
import type { Scene, ViewRecord } from "../../platform/ports/scene_port.ts";
import {
  INSTANCE_PORTAL,
  INSTANCE_SPRITE,
  type InstanceTable,
} from "../../platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import { isXRActive, vidState } from "../../platform/vid_state.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import type { Entity } from "../../sim/entity_types.ts";
import { ENTALPHA_ZERO, entScaleDecode } from "../../sim/limits.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import { mod_sprite } from "../../sim/model/types.ts";
import { type MSprite, SPR_ORIENTED } from "../../sim/model/types_sprite.ts";
import { angleVectors, scaleFov, vectorCopy } from "../../sim/mathlib.ts";
import {
  newPortalTransform,
  portalExitPoint,
  portalKey,
  portalPlane,
  portalTransformAngles,
  portalTransformPoint,
  portalTransformSet,
} from "../../sim/portal_pair.ts";
import {
  DYNRES_TOUCH_REFRESH,
  dynresNewState,
  dynresSample,
} from "../../util/dynres.ts";
import { aliasLightFill } from "./alias_light.ts";
import { rPushDlights } from "./dynamic_light.ts";
import {
  instanceEntity,
  instancesAddMirrorBody,
  instancesFillEntities,
  spriteFrame,
} from "./instances.ts";
import { lightmapViewFill, rFillStains } from "./lightmap.ts";
import { portalBoxDepth } from "../shared/portal_box.ts";
import { r_drawentities, rOrigin, vpn, vright, vup } from "./refdef.ts";
import { rCullBox, rSetFrustum } from "./view_frustum.ts";
import { viewSetup, type ViewState } from "./view_setup.ts";
import type { BrushFillState } from "./brush_entity.ts";
import { worldFill, type WorldFillState } from "./world_fill.ts";

/** What the passes read and write of the renderer's state (view_passes.ts). */
type PassesState = ViewState & WorldFillState & BrushFillState;

/**
 * FTE's r_portalrecursion: 0 draws no portal view, 1 (the default) the
 * portals the view sees; 2 or more, the portals seen through those too, from
 * the frame before.
 */
export const r_portalrecursion: CvarDesc = {
  name: "r_portalrecursion",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * Icaro: the portal views' budget. 1 (the default) halves their resolution
 * while frames are slow, then draws each every other frame; 0 always draws
 * them in full. 2 and 3 hold the first and second steps, to try the low-end
 * path on any device.
 */
export const r_portaladaptive: CvarDesc = {
  name: "r_portaladaptive",
  string: "1",
  value: 1,
  archive: true,
};

/** Registers the cvars (rInit). */
export function portalViewsInit(): void {
  cvarRegisterVariable(r_portalrecursion);
  cvarRegisterVariable(r_portaladaptive);
}

/** The portal views drawn in a frame: the pair, when both are in sight. */
export const MAX_PORTAL_VIEWS = 2;

/** A portal view's targets: a second, the frame before's, for recursion. */
export const PORTAL_BUFFERS = 2;

/** The budget's steps: full, half resolution, then every other frame too. */
export const PORTAL_HALF = 1;
export const PORTAL_ALTERNATE = 2;

/** One portal view, kept from frame to frame for its target's image. */
interface PortalSlot {
  /** The portal it shows the far side of; null while free. */
  ent: Entity | null;
  /** The partner the camera comes out of. */
  partner: Entity | null;
  /** In sight this view. */
  used: boolean;
  /** The buffer holding its newest image; -1 for none yet. */
  front: number;
}

const _slots: PortalSlot[] = [];
for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
  _slots.push({ ent: null, partner: null, used: false, front: -1 });
}

// the portals in sight this view, nearest first, and their partners
const _near: (Entity | null)[] = new Array(MAX_PORTAL_VIEWS).fill(null);
const _nearPartner: (Entity | null)[] = new Array(MAX_PORTAL_VIEWS).fill(null);
const _nearDist = new Float64Array(MAX_PORTAL_VIEWS);

// the budget: its controller, and the frames it has drawn portals in
const _budget = dynresNewState();
let _drewViews = false;
let _frameCount = 0;

const _m = newPortalTransform();
const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);
const _exit = new Float32Array(3);
const _savedOrg = new Float32Array(3);
const _savedAngles = new Float32Array(3);
const _savedEye = new Float32Array(3);

/** The budget's step now: 0, PORTAL_HALF or PORTAL_ALTERNATE. */
export function portalBudgetLevel(): number {
  const forced = r_portaladaptive.value | 0;
  if (forced === 2) return PORTAL_HALF;
  if (forced === 3) return PORTAL_ALTERNATE;
  return _budget.level;
}

/**
 * Once a frame, with vidDynResFrame's arguments (partCapFrame's): the frames
 * that drew a portal view say whether the budget steps. `hold` (dynresHeld)
 * keeps full resolution.
 */
export function portalBudgetFrame(
  maxfps: number,
  hold: boolean,
  now: number,
): void {
  _frameCount++;
  const drew = _drewViews;
  _drewViews = false;
  if (vidState.holdAdaptive || drew === false) {
    // a frame with no portal view says nothing of their cost
    _budget.last = 0;
    return;
  }
  if (hold === true || (r_portaladaptive.value | 0) !== 1) {
    _budget.level = 0;
    _budget.last = 0;
    _budget.probeAt = 0;
    return;
  }
  const level = dynresSample(
    _budget,
    now,
    maxfps,
    vidState.touchPrimary === true ? DYNRES_TOUCH_REFRESH : 0,
    PORTAL_ALTERNATE,
  );
  if (level !== -1) _budget.level = level;
}

/** Forgets the portals and their images: a new map. */
export function portalViewsNewMap(): void {
  for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
    const slot = _slots[i];
    slot.ent = null;
    slot.partner = null;
    slot.used = false;
    slot.front = -1;
  }
}

/** Whether e is drawn as a portal's surface: an oriented sprite with a key. */
function isPortalSurface(e: Entity): boolean {
  const model = e.model;
  if (model === null || model.type !== mod_sprite) return false;
  if (portalKey(e.skinnum) === 0 || e.alpha === ENTALPHA_ZERO) return false;
  const sprite = model.cache !== null ?
    model.cache.data as MSprite | null :
    null;
  return sprite !== null && sprite.type === SPR_ORIENTED;
}

/** The other portal surface with e's key in the frame's entities, or null. */
function portalPartner(e: Entity, frame: RenderFrame): Entity | null {
  const key = portalKey(e.skinnum);
  for (let i = 0; i < frame.numvisedicts; i++) {
    const other = frame.visedicts[i];
    if (
      other !== null && other !== e && portalKey(other.skinnum) === key &&
      isPortalSurface(other)
    ) {
      return other;
    }
  }
  return null;
}

/**
 * Whether the view sees e's front: the camera in front of its plane and its
 * sprite in the frustum. Returns the distance to it, or -1.
 */
function portalInSight(e: Entity, time: number): number {
  angleVectors(e.angles, _forward, _right, _up);
  const dx = rOrigin[0] - e.origin[0];
  const dy = rOrigin[1] - e.origin[1];
  const dz = rOrigin[2] - e.origin[2];
  if (dx * _forward[0] + dy * _forward[1] + dz * _forward[2] <= 0) return -1;
  const f = spriteFrame(e, time);
  if (f == null) return -1;
  const scale = entScaleDecode(e.scale);
  const r = scale * Math.max(
    Math.abs(f.left),
    Math.abs(f.right),
    Math.abs(f.up),
    Math.abs(f.down),
  );
  for (let i = 0; i < 3; i++) {
    _mins[i] = e.origin[i] - r;
    _maxs[i] = e.origin[i] + r;
  }
  if (rCullBox(_mins, _maxs)) return -1;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Fills _near with the nearest portals in sight that have a partner. Returns
 * how many.
 */
function portalsInSight(frame: RenderFrame): number {
  let n = 0;
  for (let i = 0; i < frame.numvisedicts; i++) {
    const e = frame.visedicts[i];
    if (e === null || isPortalSurface(e) === false) continue;
    const d = portalInSight(e, frame.time);
    if (d < 0) continue;
    // insert, nearest first
    let at = n;
    while (at > 0 && _nearDist[at - 1] > d) at--;
    if (at >= MAX_PORTAL_VIEWS) continue;
    const partner = portalPartner(e, frame);
    if (partner === null) continue;
    for (let j = Math.min(n, MAX_PORTAL_VIEWS - 1); j > at; j--) {
      _near[j] = _near[j - 1];
      _nearPartner[j] = _nearPartner[j - 1];
      _nearDist[j] = _nearDist[j - 1];
    }
    _near[at] = e;
    _nearPartner[at] = partner;
    _nearDist[at] = d;
    if (n < MAX_PORTAL_VIEWS) n++;
  }
  return n;
}

/** Gives each portal in _near a slot, keeping a slot's portal where it can. */
function portalSlotsAssign(n: number): void {
  for (let i = 0; i < MAX_PORTAL_VIEWS; i++) _slots[i].used = false;
  for (let k = 0; k < n; k++) {
    const e = _near[k]!;
    for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
      const slot = _slots[i];
      if (slot.ent === e && slot.partner === _nearPartner[k]) {
        slot.used = true;
        _near[k] = null;
        break;
      }
    }
  }
  for (let k = 0; k < n; k++) {
    const e = _near[k];
    if (e === null) continue;
    for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
      const slot = _slots[i];
      if (slot.used) continue;
      slot.ent = e;
      slot.partner = _nearPartner[k];
      slot.used = true;
      slot.front = -1;
      break;
    }
    _near[k] = null;
  }
  for (let k = 0; k < MAX_PORTAL_VIEWS; k++) _nearPartner[k] = null;
}

/** The slot showing e's far side, or -1. */
function portalSlotOf(e: Entity): number {
  for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
    const slot = _slots[i];
    if (slot.used && slot.ent === e && slot.front >= 0) return i;
  }
  return -1;
}

/**
 * Points the portal surfaces in rows of t at their slots' newest images. In
 * a portal's own pass (`nested`) only with r_portalrecursion 2 or more: those
 * images are the frame before's. The rest show their sprite. In the view's
 * own pass, a surface whose hole the eye is in reaches behind its plane
 * (portalBoxDepth), so the near plane can't cut the far side out.
 */
export function portalRowsMark(
  t: InstanceTable,
  nested: boolean,
  view: Pick<ViewRecord, "fovX" | "fovY" | "fovScaleX" | "fovScaleY">,
): void {
  if (nested && r_portalrecursion.value < 2) return;
  const tanX = Math.tan(scaleFov(view.fovX, view.fovScaleX) * Math.PI / 360);
  const tanY = Math.tan(scaleFov(view.fovY, view.fovScaleY) * Math.PI / 360);
  for (let row = 0; row < t.count; row++) {
    if (t.kind[row] !== INSTANCE_SPRITE) continue;
    const slot = portalSlotOf(instanceEntity(row));
    if (slot < 0) continue;
    t.flags[row] |= INSTANCE_PORTAL;
    t.portal[row] = slot * PORTAL_BUFFERS + _slots[slot].front;
    if (nested) continue;
    portalQuadOf(t, row, _quad);
    t.portalDepth[row] = portalBoxDepth(rOrigin, _quad, tanX, tanY);
  }
}

/** A row's quad (portalQuadOf) */
const _quad = {
  origin: new Float32Array(3),
  right: new Float32Array(3),
  up: new Float32Array(3),
  left: 0,
  rightEdge: 0,
  top: 0,
  bottom: 0,
};

/** Fills q with row's quad, as the backend draws it (scaled edges). */
function portalQuadOf(t: InstanceTable, row: number, q: typeof _quad): void {
  for (let i = 0; i < 3; i++) {
    q.origin[i] = t.origin[row * 3 + i];
    q.right[i] = t.right[row * 3 + i];
    q.up[i] = t.up[row * 3 + i];
  }
  const scale = t.scale[row];
  const x4 = row * 4;
  q.left = t.extents[x4] * scale;
  q.rightEdge = t.extents[x4 + 1] * scale;
  q.top = t.extents[x4 + 2] * scale;
  q.bottom = t.extents[x4 + 3] * scale;
}

/** Whether the view draws portal views at all. */
function drawsPortals(scene: Scene, frame: RenderFrame): boolean {
  const view = scene.tables.view;
  return r_portalrecursion.value >= 1 && r_drawentities.value !== 0 &&
    isXRActive() === false && view.viewtarget === -1 &&
    view.viewsdrawn === 0 && view.drawworld && frame.numvisedicts > 1;
}

/**
 * Draws the view behind slot i's portal into its target, then puts the
 * view's camera back.
 */
function drawPortalView(
  scene: Scene,
  state: PassesState,
  frame: RenderFrame,
  world: RenderWorld,
  i: number,
  scale: number,
): void {
  const slot = _slots[i];
  const ent = slot.ent!;
  const partner = slot.partner!;
  const view = scene.tables.view;
  vectorCopy(view.origin, _savedOrg);
  vectorCopy(view.angles, _savedAngles);
  vectorCopy(rOrigin, _savedEye);
  const viewleaf = state.rViewLeaf;
  const numvisedicts = frame.numvisedicts;

  portalTransformSet(
    _m,
    ent.origin,
    ent.angles,
    partner.origin,
    partner.angles,
  );
  portalTransformPoint(view.origin, _m, view.origin);
  portalTransformAngles(view.angles, _m, view.angles);
  portalTransformPoint(rOrigin, _m, rOrigin);
  // the camera is behind the far wall: the leaf, as FTE's pvsorigin, is
  // just in front of the partner, where the server's PVS takes it
  portalExitPoint(_exit, partner.origin, partner.angles);
  state.rViewLeaf = modPointInLeaf(_exit, world.worldmodel!);
  state.rOldViewLeaf = -1; // mark its leaves
  portalPlane(view.portalPlane, partner.origin, partner.angles);
  // into the buffer not shown, when the frame before's is sampled
  const back = r_portalrecursion.value >= 2 && slot.front === 0 ? 1 : 0;
  view.portalTarget = i * PORTAL_BUFFERS + back;
  view.portalScale = scale;

  try {
    // r_waterwarp 2: the view's wobble, as the image is sampled where the
    // view sees the hole
    viewSetup(scene, state, frame, viewleaf);
    // the fat PVS of a leaf by a liquid from there too, not from the camera
    worldFill(scene, state, frame, world, _exit);
    const { instances } = scene.tables;
    instancesFillEntities(
      instances,
      frame,
      world.worldmodel,
      state,
      partner,
    );
    // the player's body: it trails the predicted camera by about one round
    // trip, as the mirror's does
    instancesAddMirrorBody(instances, frame, world.entities, 0);
    portalRowsMark(instances, true, view);
    aliasLightFill(instances, frame, world);
    rFillStains(world.worldmodel);
    lightmapViewFill(view, world.worldmodel, state.rFrameCount);
    scene.draw("portal");
    slot.front = back;
  } finally {
    vectorCopy(_savedOrg, view.origin);
    vectorCopy(_savedAngles, view.angles);
    vectorCopy(_savedEye, rOrigin);
    view.portalTarget = -1;
    state.rViewLeaf = viewleaf;
    state.rOldViewLeaf = -1; // and the view's again
    frame.numvisedicts = numvisedicts; // the walk added static entities
  }
  rPushDlights(frame, world, state.rFrameCount);
}

/**
 * Before the view's skyroom and the view: the views behind the portals it
 * sees. Then portalRowsMark points the view's portal surfaces at them.
 */
export function portalViewsDraw(
  scene: Scene,
  state: PassesState,
  frame: RenderFrame,
  world: RenderWorld | null,
): void {
  if (
    world === null || world.worldmodel === null ||
    drawsPortals(scene, frame) === false
  ) {
    for (let i = 0; i < MAX_PORTAL_VIEWS; i++) _slots[i].used = false;
    return;
  }
  // the view's frustum, before its pass sets it (viewSetup)
  const view = scene.tables.view;
  angleVectors(view.angles, vpn, vright, vup);
  rSetFrustum(view);
  const n = portalsInSight(frame);
  portalSlotsAssign(n);
  if (n === 0) return;
  _drewViews = true;

  const level = portalBudgetLevel();
  const scale = level >= PORTAL_HALF ? 0.5 : 1;
  for (let i = 0; i < MAX_PORTAL_VIEWS; i++) {
    const slot = _slots[i];
    if (slot.used === false) continue;
    // every other frame: the two views take turns, and one with no image
    // yet is drawn at once
    if (
      level >= PORTAL_ALTERNATE && slot.front >= 0 &&
      ((_frameCount + i) & 1) !== 0
    ) {
      continue;
    }
    drawPortalView(scene, state, frame, world, i, scale);
  }
}
