/**
 * Origin: FTEQW engine/client/pr_skelobj.c; FTEQW engine/client/pr_csqc.c
 *
 * The skeleton objects of a CSQC program (FTE_CSQC_SKELETONOBJECTS): the bone
 * matrices a program builds from a model's animation, changes bone by bone,
 * and gives to an entity (`skeletonindex`), and the pose an entity with a
 * base frame (`basebone`) or a skeleton is drawn in.
 *
 * An object is a model, a type (matrices relative to each bone's parent, or
 * absolute) and a bone count, and holds 12 floats a bone. The pool is
 * `MAX_SKEL_OBJECTS` records made at load; an object's bone storage grows
 * only when one is created that needs more than it has.
 *
 * Deviations from FTEQW, each also noted where it is:
 * - An entity's pose is taken when the program adds the entity, not when the
 *   scene is drawn, so a deleted or changed skeleton does not change an
 *   entity already added, and a deleted object is free at once.
 * - `skel_build` on no skeleton gives the new one the model it was built
 *   from.
 *
 * @module
 */
import type { Entity } from "../../sim/entity_types.ts";
import {
  SKEL_MAX_JOINTS,
  skelBoneRelations,
  skelBonesToSkin,
  type SkelFrameState,
  type SkelModel,
} from "../../sim/model/skeleton.ts";
import { type AliasHdr } from "../../sim/model/types_alias.ts";
import { mod_alias, type Model } from "../../sim/model/types.ts";

/** Skeleton objects at once */
export const MAX_SKEL_OBJECTS = 1024;

/** A skeleton of matrices relative to each bone's parent */
export const SKEL_RELATIVE = 0;
/** A skeleton of matrices in the model's space */
export const SKEL_ABSOLUTE = 1;

/**
 * One skeleton object.
 * @see FTEQW engine/client/pr_skelobj.c skelobject_t
 */
export class SkelObject {
  /** The handle a program holds: the slot, from 1 */
  readonly handle: number;
  inuse = false;
  type = SKEL_RELATIVE;
  numbones = 0;
  modelindex = 0;
  model: Model | null = null;
  /** `numbones * 12` floats, in a buffer that may be longer */
  bones: Float32Array = new Float32Array(0);

  constructor(handle: number) {
    this.handle = handle;
  }
}

const objects: SkelObject[] = [];
for (let i = 0; i < MAX_SKEL_OBJECTS; i++) objects.push(new SkelObject(i + 1));

// the relative matrices skelObjBuild blends, and an entity's base frame
const relations = new Float32Array(SKEL_MAX_JOINTS * 12);

/** Frees every object, at a program's load and unload */
export function csqcSkelClear(): void {
  for (let i = 0; i < MAX_SKEL_OBJECTS; i++) {
    const obj = objects[i];
    obj.inuse = false;
    obj.numbones = 0;
    obj.model = null;
    obj.modelindex = 0;
    obj.bones = new Float32Array(0);
  }
}

/**
 * A free object with room for `numbones` bones, its matrices zero; null when
 * there are none left or the count is not 1 to `SKEL_MAX_JOINTS`. One that
 * had as many bones is used first, so its storage is kept.
 * @see FTEQW engine/client/pr_skelobj.c skel_create
 */
export function skelObjCreate(numbones: number): SkelObject | null {
  if (!(numbones >= 1 && numbones <= SKEL_MAX_JOINTS)) return null;
  let found: SkelObject | null = null;
  for (let i = 0; i < MAX_SKEL_OBJECTS; i++) {
    const obj = objects[i];
    if (obj.inuse) continue;
    if (obj.numbones === numbones) {
      found = obj;
      break;
    }
    if (found === null) found = obj;
  }
  if (found === null) return null;

  if (found.bones.length < numbones * 12) {
    found.bones = new Float32Array(numbones * 12);
  } else {
    found.bones.fill(0, 0, numbones * 12);
  }
  found.inuse = true;
  found.type = SKEL_RELATIVE;
  found.numbones = numbones;
  found.modelindex = 0;
  found.model = null;
  return found;
}

/**
 * The object a handle names, or null.
 * @see FTEQW engine/client/pr_skelobj.c skel_get
 */
export function skelObjGet(handle: number): SkelObject | null {
  const i = Math.trunc(handle) - 1;
  if (!(i >= 0 && i < MAX_SKEL_OBJECTS)) return null;
  const obj = objects[i];
  return obj.inuse ? obj : null;
}

/** Frees an object */
export function skelObjFree(obj: SkelObject): void {
  obj.inuse = false;
  obj.numbones = 0;
  obj.model = null;
  obj.modelindex = 0;
}

/**
 * The skeletal model of a model, and its frames: an IQM, not an `.mdl`
 * (whose MD5 replacement has no bones to a program, as FTE's `.mdl` has
 * none, and which `r_enhancedmodels` would decide).
 * @see FTEQW engine/common/com_mesh.c Mod_GetNumBones
 */
export function skelOfModel(model: Model | null): SkelModel | null {
  if (model === null || model.type !== mod_alias) return null;
  const hdr = model.cache.data as AliasHdr | null;
  if (hdr === null || hdr === undefined) return null;
  const skel = hdr.md5;
  return skel !== undefined && skel !== null && skel.relposes !== undefined ?
    skel :
    null;
}

/**
 * The frames of a model with bones; only valid after `skelOfModel` found its
 * skeleton.
 */
export function skelFramesOf(model: Model): AliasHdr {
  return model.cache.data as AliasHdr;
}

/**
 * Builds bones from a model's animation in an entity's frame state: the
 * bones `first` to `last - 1` of `obj` become `retain` of what they are plus
 * `addition` of the animation's. A zero `retain` with a zero `addition`
 * zeroes them. An absolute skeleton can only be replaced whole. Returns
 * false, changing nothing, when it could not.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_build
 */
export function skelObjBuild(
  obj: SkelObject,
  model: Model,
  fs: SkelFrameState,
  retain: number,
  addition: number,
  first: number,
  last: number,
): boolean {
  const skel = skelOfModel(model);
  if (skel === null) return false;

  const numbones = obj.numbones;
  if (last < 0 || last > numbones) last = numbones;
  if (first < 0) first = 0;
  if (last < first) last = first;

  if (obj.type !== SKEL_RELATIVE) {
    if (first > 0 || last < numbones || retain !== 0) return false;
    obj.type = SKEL_RELATIVE; // the whole model is replaced
  }

  const bones = obj.bones;
  if (retain === 0 && addition === 0) {
    bones.fill(0, first * 12, last * 12);
    return true;
  }

  if (retain === 0 && addition === 1) {
    // the model's bones past the ones it has stay as they were
    skelBoneRelations(skel, skelFramesOf(model), fs, first, last, bones);
    return true;
  }

  skelBoneRelations(skel, skelFramesOf(model), fs, first, last, relations);
  // the bones the model has: one with fewer than the object keeps the rest
  const have = Math.min(last, skel.numjoints);
  for (let i = first; i < last; i++) {
    for (let k = 0; k < 12; k++) {
      const o = i * 12 + k;
      bones[o] = bones[o] * retain + (i < have ? relations[o] * addition : 0);
    }
  }
  return true;
}

/**
 * Gives the entity the pose its program set for it: the bones of its
 * `skeletonindex`, or the model's animation with the bones before `basebone`
 * in the base frame. Null `skelBones` when the entity is drawn as its
 * model's frames are.
 * @see FTEQW engine/client/pr_csqc.c cs_getframestate
 */
export function csqcSkelEntityPose(
  e: Entity,
  model: Model,
  skeletonindex: number,
  fs: SkelFrameState,
): void {
  const skel = skelOfModel(model);
  if (skel === null) {
    e.skelBones = null;
    return;
  }

  const obj = skeletonindex !== 0 ? skelObjGet(skeletonindex) : null;
  if (obj === null && fs.endbone <= 0) {
    e.skelBones = null;
    return;
  }

  const size = skel.numjoints * 12;
  if (e.skelBones === null || e.skelBones.length !== size) {
    e.skelBones = new Float32Array(size);
  }

  if (obj !== null) {
    skelBonesToSkin(
      skel,
      obj.bones,
      obj.numbones,
      obj.type === SKEL_ABSOLUTE,
      e.skelBones,
    );
    return;
  }

  skelBoneRelations(
    skel,
    skelFramesOf(model),
    fs,
    0,
    skel.numjoints,
    relations,
  );
  skelBonesToSkin(skel, relations, skel.numjoints, false, e.skelBones);
}
