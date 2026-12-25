// Origin: Quakespasm-Spiked Quake/cl_main.c
/**
 * Entities attached to another (`setattachment`): after the engine has linked
 * the entities of a frame at their own interpolated places, each one with a
 * `tagEntity` is moved to where its parent puts it, so that it follows the
 * parent as the parent is drawn: interpolated and, for a player, predicted.
 *
 * @module
 */

import { attachStep, MAX_ATTACH_DEPTH } from "../sim/attach.ts";
import {
  EFLAGS_EXTERIORMODEL,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETMOVE,
  MAX_VISEDICTS,
} from "../sim/limits.ts";
import { mod_alias } from "../sim/model/types.ts";
import type { Entity } from "../sim/entity_types.ts";
import { vectorCopy } from "../sim/mathlib.ts";
import { cl, clEntities, clVisedicts } from "./session.ts";
import { clState } from "./client_state.ts";

// where each attached entity of the frame ends up, worked out before any is
// moved: a parent that is attached too puts its child where its own raw place
// does, and the pass has to read that place, not the one it was moved to
const _placedOrigin = new Float32Array(3 * MAX_VISEDICTS);
const _placedAngles = new Float32Array(3 * MAX_VISEDICTS);
const _placedHidden = new Uint8Array(MAX_VISEDICTS);
// the entity at the top of each placed chain, whose slide (r_lerpmove) the
// child shares
const _placedRoot: (Entity | null)[] = new Array(MAX_VISEDICTS).fill(null);
const _placedReset = new Uint8Array(MAX_VISEDICTS);
let _root: Entity | null = null;
// whether any parent in the chain just teleported or was attached
let _reset = false;
const _origin = new Float32Array(3);
const _angles = new Float32Array(3);

/**
 * Whether `ent` can be placed, and its place in `_origin` and `_angles`:
 * Quakespasm-Spiked's walk up the chain. false when a parent isn't there (not
 * in the snapshot, or without a model), or the chain is longer than
 * MAX_ATTACH_DEPTH, a loop of attachments among them.
 */
function place(ent: Entity): boolean {
  vectorCopy(ent.origin, _origin);
  vectorCopy(ent.angles, _angles);
  const childAlias = ent.model != null && ent.model.type === mod_alias;
  let tagent = ent.tagEntity;
  _root = null;
  _reset = false;
  for (let depth = 0;; depth++) {
    if (tagent === 0) return true;
    if (depth === MAX_ATTACH_DEPTH || tagent >= clEntities.length) return false;
    const parent = clEntities[tagent];
    if (parent === undefined || parent.model == null) return false;
    attachStep(
      parent.origin,
      parent.angles,
      _origin,
      _angles,
      parent.model.type === mod_alias,
      childAlias,
    );
    tagent = parent.tagEntity;
    _root = parent;
    if ((parent.lerpflags & LERP_RESETMOVE) !== 0) _reset = true;
  }
}

/** Whether the view entity is in the chain above `ent` (a loop ends it) */
export function clAttachedUnder(ent: Entity, num: number): boolean {
  let tagent = ent.tagEntity;
  for (let depth = 0; depth < MAX_ATTACH_DEPTH && tagent !== 0; depth++) {
    if (tagent === num) return true;
    const parent = clEntities[tagent];
    if (parent === undefined) return false;
    tagent = parent.tagEntity;
  }
  return false;
}

/**
 * Places every attached entity in the frame's visedicts, and drops the ones
 * that can't be placed, as Quakespasm-Spiked doesn't draw those either.
 * `chase` says the view entity is drawn; an entity attached to it, directly or
 * by a chain, is hidden with it in the first person
 * (`EFLAGS_EXTERIORMODEL`). `placed` is called for each one that stays, so
 * that its effects (lights, emitted particles) go where it ended up; false
 * from it drops the entity (its model is replaced by an effect).
 *
 * An entity under a MOVETYPE_STEP parent slides with it under r_lerpmove
 * (LERP_MOVESTEP and its finish time), where Quakespasm-Spiked leaves the mod
 * to make the child a step entity too.
 *
 * Deviation: Quakespasm-Spiked takes the tag index to name no bone, and so
 * does this: a tag follows its parent's origin, not a bone of an IQM or MD5.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_AttachEntity
 */
export function clAttachEntities(
  chase: boolean,
  placed: (ent: Entity, num: number) => boolean | void,
): void {
  const count = clState.clNumvisedicts;
  let any = false;
  for (let i = 0; i < count; i++) {
    const ent = clVisedicts[i];
    if (ent !== null && ent.tagEntity !== 0) {
      any = true;
      break;
    }
  }
  if (!any) return;

  // work out the places
  for (let i = 0; i < count; i++) {
    const ent = clVisedicts[i];
    _placedHidden[i] = 0;
    if (ent === null || ent.tagEntity === 0) continue;
    if (place(ent)) {
      const at = 3 * i;
      for (let k = 0; k < 3; k++) {
        _placedOrigin[at + k] = _origin[k];
        _placedAngles[at + k] = _angles[k];
      }
      _placedRoot[i] = _root;
      _placedReset[i] = _reset ? 1 : 0;
    } else {
      _placedHidden[i] = 1;
    }
  }

  // move them, closing the gaps the hidden ones leave
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const ent = clVisedicts[i];
    if (ent !== null && ent.tagEntity !== 0) {
      if (_placedHidden[i] !== 0) continue;
      const at = 3 * i;
      for (let k = 0; k < 3; k++) {
        ent.origin[k] = _placedOrigin[at + k];
        ent.angles[k] = _placedAngles[at + k];
      }
      // slide with the top parent, as the renderer draws it (r_lerpmove)
      const root = _placedRoot[i];
      if (root !== null && (root.lerpflags & LERP_MOVESTEP) !== 0) {
        ent.lerpflags |= LERP_MOVESTEP;
        ent.slideInherit = true;
        ent.slideFinish = (root.lerpflags & LERP_FINISH) !== 0 ?
          root.lerpfinish :
          0;
      } else {
        ent.slideInherit = false;
        ent.lerpflags &= ~LERP_MOVESTEP;
      }
      // a teleport of any parent in the chain, or its being attached, is no
      // slide for the child either
      if (_placedReset[i] !== 0) {
        ent.lerpflags |= LERP_RESETMOVE;
      }
      ent.eflags = !chase && clAttachedUnder(ent, cl.viewentity) ?
        EFLAGS_EXTERIORMODEL :
        0;
      const num = ent._entityIndex;
      if (num !== undefined && placed(ent, num) === false) continue;
    }
    clVisedicts[kept++] = ent;
  }
  for (let i = kept; i < count; i++) clVisedicts[i] = null;
  clState.clNumvisedicts = kept;
}
