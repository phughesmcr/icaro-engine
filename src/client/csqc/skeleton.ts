/**
 * Origin: FTEQW engine/client/pr_skelobj.c
 *
 * CSQC's skeleton builtins (FTE_CSQC_SKELETONOBJECTS) and the model events:
 * `skel_create` to `skel_delete` on the objects of `skeleton_object.ts`, and
 * `getmodeleventidx`, `getnextmodelevent` and `processmodelevents` on an
 * IQM's animation events.
 *
 * Every builtin runs with the client's VM active (`prSwitchQCVM`). A bone is
 * numbered from 1 and 0 is none. A bone's matrix goes to and from a program
 * as an origin and the `v_forward`, `v_right` and `v_up` globals, `v_right`
 * being the matrix's y axis reversed, as in FTE.
 *
 * Not here: `skel_ragupdate` and `skel_set_bone_world` (the rigid-body
 * ragdoll, Decision 5 of the design), `skel_mmap`, and the `_ptr` builtins.
 *
 * Deviations from FTEQW, each also noted where it is:
 * - `skel_get_bonerel` on an absolute skeleton gives the child relative to
 *   the parent (FTE multiplies the two the wrong way round), and a root
 *   bone's is its own matrix.
 * - `processmodelevents` loops an animation for `numframes / framerate`
 *   seconds (FTE's multiplies the rate by the count), starts a negative base
 *   time at 0, and fires at most `MAX_EVENTS_FIRED` events a call.
 * - A skeleton object is freed at `skel_delete` (see `skeleton_object.ts`).
 *
 * @module
 */
import { conDPrintf } from "../../console/print.ts";
import {
  SkelFrameState,
  skelMatrixConcat,
  skelMatrixIdentity,
  skelMatrixInvert,
  type SkelModel,
} from "../../sim/model/skeleton.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { prExecuteProgram } from "../../vm/exec.ts";
import {
  type Builtin,
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import { prGlobalEdict } from "../../vm/edict_mem.ts";
import { prGlobalString, prSetTempString } from "../../vm/progs_strings.ts";
import { csqcModel, csqcReadFrameState } from "./entities.ts";
import {
  SKEL_ABSOLUTE,
  SKEL_RELATIVE,
  skelObjBuild,
  skelObjCreate,
  type SkelObject,
  skelObjFree,
  skelObjGet,
  skelOfModel,
} from "./skeleton_object.ts";

/** The most events one `processmodelevents` calls its function for */
const MAX_EVENTS_FIRED = 4096;

const buildFrameState = new SkelFrameState();
const matA = new Float32Array(12);
const matB = new Float32Array(12);
const matC = new Float32Array(12);

/**
 * A matrix from an origin and three axes, `v_right` reversed.
 * @see FTEQW engine/client/pr_skelobj.c bonemat_fromqcvectors
 */
function matFromVectors(
  out: Float32Array,
  vx: Float32Array,
  vy: Float32Array,
  vz: Float32Array,
  t: Float32Array,
): void {
  out[0] = vx[0];
  out[1] = -vy[0];
  out[2] = vz[0];
  out[3] = t[0];
  out[4] = vx[1];
  out[5] = -vy[1];
  out[6] = vz[1];
  out[7] = t[1];
  out[8] = vx[2];
  out[9] = -vy[2];
  out[10] = vz[2];
  out[11] = t[2];
}

/**
 * The origin and three axes of a matrix.
 * @see FTEQW engine/client/pr_skelobj.c bonemat_toqcvectors
 */
function matToVectors(
  m: Float32Array,
  o: number,
  vx: Float32Array,
  vy: Float32Array,
  vz: Float32Array,
  t: Float32Array,
): void {
  vx[0] = m[o];
  vx[1] = m[o + 4];
  vx[2] = m[o + 8];
  vy[0] = -m[o + 1];
  vy[1] = -m[o + 5];
  vy[2] = -m[o + 9];
  vz[0] = m[o + 2];
  vz[1] = m[o + 6];
  vz[2] = m[o + 10];
  t[0] = m[o + 3];
  t[1] = m[o + 7];
  t[2] = m[o + 11];
}

// the matrix a program gives from parameter `first`: an origin, then the axes
// if it passed them, else v_forward and its kin
function parmMatrix(out: Float32Array, origin: number, axes: boolean): void {
  const g = prGlobalStruct();
  if (axes) {
    matFromVectors(
      out,
      prGlobalVector(origin + 3),
      prGlobalVector(origin + 6),
      prGlobalVector(origin + 9),
      prGlobalVector(origin),
    );
  } else {
    matFromVectors(
      out,
      g.v_forward,
      g.v_right,
      g.v_up,
      prGlobalVector(origin),
    );
  }
}

// the vector a matrix is returned as, and v_forward and its kin
function returnMatrix(m: Float32Array, o: number): void {
  const g = prGlobalStruct();
  matToVectors(
    m,
    o,
    g.v_forward,
    g.v_right,
    g.v_up,
    prGlobalVector(OFS_RETURN),
  );
}

function returnIdentity(): void {
  skelMatrixIdentity(matC, 0);
  returnMatrix(matC, 0);
}

// the skeleton of an object's model, or null
function objSkel(obj: SkelObject): SkelModel | null {
  return skelOfModel(obj.model);
}

/**
 * float(float modlindex [, float type]) skel_create #263
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_create
 */
function pfSkelCreate(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const index = Math.trunc(prGlobalFloat(OFS_PARM0));
  const type = qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) : SKEL_RELATIVE;
  const model = csqcModel(index);
  const skel = skelOfModel(model);
  if (model === null || skel === null) return;

  const obj = skelObjCreate(skel.numjoints);
  if (obj === null) return;
  obj.modelindex = index;
  obj.model = model;
  obj.type = type !== SKEL_RELATIVE ? SKEL_ABSOLUTE : SKEL_RELATIVE;
  prSetGlobalFloat(OFS_RETURN, obj.handle);
}

/**
 * float(float skel, entity ent, float modelindex, float retainfrac, float
 * firstbone, float lastbone [, float addition]) skel_build #264
 *
 * Builds from the animation the entity's frame fields name; a skeleton of 0
 * is made, with the model, so its bones can be named.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_build
 */
function pfSkelBuild(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const handle = prGlobalFloat(OFS_PARM0);
  const ed = prGlobalEdict(OFS_PARM1);
  const index = Math.trunc(prGlobalFloat(OFS_PARM2));
  const retain = prGlobalFloat(OFS_PARM3);
  const first = Math.trunc(prGlobalFloat(OFS_PARM4)) - 1;
  const last = Math.trunc(prGlobalFloat(OFS_PARM5)) - 1;
  const addition = qcvm.prArgc > 6 ? prGlobalFloat(OFS_PARM6) : 1 - retain;

  const model = csqcModel(index);
  const skel = skelOfModel(model);
  if (model === null || skel === null) return;

  let obj: SkelObject | null;
  if (Math.trunc(handle) === 0) {
    obj = skelObjCreate(skel.numjoints);
    if (obj !== null) {
      obj.modelindex = index;
      obj.model = model;
    }
  } else {
    obj = skelObjGet(handle);
  }
  if (obj === null) return;

  csqcReadFrameState(ed, buildFrameState);
  if (
    skelObjBuild(obj, model, buildFrameState, retain, addition, first, last) ===
      false
  ) {
    conDPrintf("skel_build on non-relative skeleton\n");
    return;
  }
  prSetGlobalFloat(OFS_RETURN, obj.handle);
}

/**
 * float(float skel) skel_get_numbones #265
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_get_numbones
 */
function pfSkelGetNumbones(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  prSetGlobalFloat(OFS_RETURN, obj !== null ? obj.numbones : 0);
}

/**
 * string(float skel, float bonenum) skel_get_bonename #266
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_get_bonename
 */
function pfSkelGetBonename(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  const skel = obj !== null ? objSkel(obj) : null;
  if (skel === null || !(bone >= 0 && bone < skel.numjoints)) {
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(skel.names[bone]));
}

/**
 * float(float skel, float bonenum) skel_get_boneparent #267
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_get_boneparent
 */
function pfSkelGetBoneparent(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  const skel = obj !== null ? objSkel(obj) : null;
  if (skel === null || !(bone >= 0 && bone < skel.numjoints)) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }
  prSetGlobalFloat(OFS_RETURN, skel.parents[bone] + 1);
}

/**
 * float(float skel, string tagname) skel_find_bone #268
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_find_bone
 */
function pfSkelFindBone(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const skel = obj !== null ? objSkel(obj) : null;
  if (skel === null) return;
  const name = prGlobalString(OFS_PARM1).toLowerCase();
  for (let i = 0; i < skel.numjoints; i++) {
    if (skel.names[i].toLowerCase() === name) {
      prSetGlobalFloat(OFS_RETURN, i + 1);
      return;
    }
  }
}

/**
 * vector(float skel, float bonenum) skel_get_bonerel #269
 *
 * The bone's matrix relative to its parent: the origin, and `v_forward`,
 * `v_right` and `v_up`.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_get_bonerel
 */
function pfSkelGetBonerel(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  if (obj === null || !(bone >= 0 && bone < obj.numbones)) {
    returnIdentity();
    return;
  }

  if (obj.type === SKEL_RELATIVE) {
    returnMatrix(obj.bones, bone * 12);
    return;
  }

  // the inverse of the parent's matrix times the child's: how to go from
  // the parent to the child
  const skel = objSkel(obj);
  const parent = skel !== null && bone < skel.numjoints ?
    skel.parents[bone] :
    -1;
  if (parent < 0 || parent >= obj.numbones) {
    returnMatrix(obj.bones, bone * 12);
    return;
  }
  skelMatrixInvert(obj.bones, parent * 12, matA, 0);
  skelMatrixConcat(matA, 0, obj.bones, bone * 12, matB, 0);
  returnMatrix(matB, 0);
}

/**
 * vector(float skel, float bonenum) skel_get_boneabs #270
 *
 * The bone's matrix in the model's space.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_get_boneabs
 */
function pfSkelGetBoneabs(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  let bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  if (obj === null || !(bone >= 0 && bone < obj.numbones)) {
    returnIdentity();
    return;
  }
  if (obj.type !== SKEL_RELATIVE) {
    returnMatrix(obj.bones, bone * 12);
    return;
  }

  // up the parents, each one's matrix before what is built so far
  const skel = objSkel(obj);
  skelMatrixIdentity(matA, 0);
  while (bone >= 0 && bone < obj.numbones) {
    skelMatrixConcat(obj.bones, bone * 12, matA, 0, matB, 0);
    matA.set(matB);
    bone = skel !== null && bone < skel.numjoints ? skel.parents[bone] : -1;
  }
  returnMatrix(matA, 0);
}

/**
 * void(float skel, float bonenum, vector org [, vector fwd, right, up])
 * skel_set_bone #271
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_set_bone
 */
function pfSkelSetBone(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  if (obj === null || !(bone >= 0 && bone < obj.numbones)) return;
  parmMatrix(matA, OFS_PARM2, qcvm.prArgc > 5);
  obj.bones.set(matA, bone * 12);
}

// bone = mult * bone (before) or bone * mult (after)
function mulBone(
  obj: SkelObject,
  bone: number,
  mult: Float32Array,
  before: boolean,
) {
  if (before) {
    skelMatrixConcat(mult, 0, obj.bones, bone * 12, matB, 0);
  } else {
    skelMatrixConcat(obj.bones, bone * 12, mult, 0, matB, 0);
  }
  obj.bones.set(matB, bone * 12);
}

/**
 * void(float skel, float bonenum, vector org [, vector fwd, right, up])
 * skel_premul_bone #272 (also skel_mul_bone)
 *
 * The matrix times the bone's: it turns the bone's own offset about the
 * given origin, as FTE's does.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_premul_bone
 */
function pfSkelPremulBone(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  parmMatrix(matA, OFS_PARM2, qcvm.prArgc > 5);
  if (obj === null || !(bone >= 0 && bone < obj.numbones)) return;
  mulBone(obj, bone, matA, true);
}

/**
 * void(float skel, float bonenum, vector org [, vector fwd, right, up])
 * skel_postmul_bone, by name: the bone's matrix times the given one
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_postmul_bone
 */
function pfSkelPostmulBone(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  const bone = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  parmMatrix(matA, OFS_PARM2, qcvm.prArgc > 5);
  if (obj === null || !(bone >= 0 && bone < obj.numbones)) return;
  mulBone(obj, bone, matA, false);
}

/**
 * void(float skel, float startbone, float endbone, vector org [, vector fwd,
 * right, up]) skel_premul_bones #273 (also skel_mul_bones)
 *
 * A start of 0 is the first bone and an end of 0 or past the last is the
 * last: the bones from start up to, not including, end.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_premul_bones
 */
function pfSkelPremulBones(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  let start = Math.trunc(prGlobalFloat(OFS_PARM1)) - 1;
  let end = Math.trunc(prGlobalFloat(OFS_PARM2)) - 1;
  parmMatrix(matA, OFS_PARM3, qcvm.prArgc > 6);
  if (obj === null) return;
  if (start === -1) start = 0;
  if (end < 0 || end > obj.numbones) end = obj.numbones;
  if (start < 0) return;
  for (; start < end; start++) mulBone(obj, start, matA, true);
}

/**
 * void(float skeldst, float skelsrc, float startbone, float entbone)
 * skel_copybones #274
 *
 * A relative source into an absolute destination makes the bones absolute
 * on the destination's parents; an absolute one into a relative is not done.
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_copybones
 */
function pfSkelCopybones(): void {
  const dst = skelObjGet(prGlobalFloat(OFS_PARM0));
  const src = skelObjGet(prGlobalFloat(OFS_PARM1));
  let start = Math.trunc(prGlobalFloat(OFS_PARM2)) - 1;
  let end = Math.trunc(prGlobalFloat(OFS_PARM3)) - 1;
  if (dst === null || src === null) return;
  if (start === -1) start = 0;
  if (end === -1) end = dst.numbones;
  if (end > dst.numbones) end = dst.numbones;
  if (end > src.numbones) end = src.numbones;
  if (start < 0) return;

  if (src.type === dst.type) {
    if (src !== dst && start < end) {
      dst.bones.set(src.bones.subarray(start * 12, end * 12), start * 12);
    }
  } else if (src.type === SKEL_RELATIVE) {
    const skel = objSkel(src);
    if (skel === null) return;
    end = Math.min(end, skel.numjoints);
    for (let i = start; i < end; i++) {
      const parent = skel.parents[i];
      if (parent >= 0) {
        // the parent is the destination's, already absolute
        skelMatrixConcat(dst.bones, parent * 12, src.bones, i * 12, matB, 0);
        dst.bones.set(matB, i * 12);
      } else {
        dst.bones.set(src.bones.subarray(i * 12, i * 12 + 12), i * 12);
      }
    }
    dst.type = SKEL_ABSOLUTE;
  }
}

/**
 * void(float skel) skel_delete #275
 * @see FTEQW engine/client/pr_skelobj.c PF_skel_delete
 */
function pfSkelDelete(): void {
  const obj = skelObjGet(prGlobalFloat(OFS_PARM0));
  if (obj !== null) skelObjFree(obj);
}

// model events

// the events of an animation (a frame of the model), or null for none
function modelEvents(index: number, frame: number) {
  const skel = skelOfModel(csqcModel(Math.trunc(index)));
  if (skel === null || skel.anims === undefined) return null;
  const f = Math.trunc(frame);
  if (!(f >= 0 && f < skel.anims.length)) return null;
  const anim = skel.anims[f];
  if (anim.events === undefined || anim.events.length === 0) return null;
  return anim;
}

/**
 * float(float modidx, float framenum, int idx, __out float timestamp,
 * __out int code, __out string data) getmodeleventidx
 *
 * The event at `idx` of the animation, in time order.
 * @see FTEQW engine/client/pr_skelobj.c PF_getmodeleventidx
 */
function pfGetmodeleventidx(): void {
  const anim = modelEvents(
    prGlobalFloat(OFS_PARM0),
    prGlobalFloat(OFS_PARM1),
  );
  const idx = prGlobalInt(OFS_PARM2);
  const ev = anim !== null && idx >= 0 && idx < anim.events!.length ?
    anim.events![idx] :
    null;
  prSetGlobalFloat(OFS_RETURN, ev !== null ? 1 : 0);
  prSetGlobalFloat(OFS_PARM3, ev !== null ? ev.timestamp : 0);
  prSetGlobalInt(OFS_PARM4, ev !== null ? ev.code : 0);
  prSetGlobalInt(OFS_PARM5, ev !== null ? prSetTempString(ev.data) : 0);
}

/**
 * float(float modidx, float framenum, __inout float basetime, float
 * targettime, __out int code, __out string data) getnextmodelevent
 *
 * The first event after `basetime` up to `targettime`: true, with its time
 * in `basetime`. Otherwise false and `basetime` is `targettime`.
 * @see FTEQW engine/client/pr_skelobj.c PF_getnextmodelevent
 */
function pfGetnextmodelevent(): void {
  const anim = modelEvents(
    prGlobalFloat(OFS_PARM0),
    prGlobalFloat(OFS_PARM1),
  );
  const basetime = prGlobalFloat(OFS_PARM2);
  const targettime = prGlobalFloat(OFS_PARM3);
  prSetGlobalFloat(OFS_RETURN, 0);
  prSetGlobalFloat(OFS_PARM2, targettime);
  prSetGlobalInt(OFS_PARM4, 0);
  prSetGlobalInt(OFS_PARM5, 0);
  if (
    anim === null || Number.isFinite(basetime) === false ||
    Number.isFinite(targettime) === false
  ) {
    return;
  }

  const events = anim.events!;
  const loopduration = anim.loop ? anim.numFrames / anim.framerate : 0;
  let starttime = loopduration > 0 ?
    loopduration * Math.floor(Math.max(basetime, 0) / loopduration) :
    0;
  for (let i = 0, fired = 0;; i++) {
    if (i >= events.length) {
      if (loopduration > 0 && fired++ < MAX_EVENTS_FIRED) {
        i = 0;
        starttime += loopduration;
      } else {
        return; // the animation ends here
      }
    }
    const timestamp = starttime + events[i].timestamp;
    if (timestamp > targettime) return; // in the future
    if (timestamp > basetime) {
      prSetGlobalFloat(OFS_RETURN, 1);
      prSetGlobalFloat(OFS_PARM2, timestamp);
      prSetGlobalInt(OFS_PARM4, events[i].code);
      prSetGlobalInt(OFS_PARM5, prSetTempString(events[i].data));
      return;
    }
  }
}

/**
 * void(float modidx, float framenum, __inout float basetime, float
 * targettime, void(float timestamp, int code, string data) callback)
 * processmodelevents
 *
 * Calls the function for each event from `basetime` up to, not including,
 * `targettime`, and sets `basetime` to `targettime`.
 * @see FTEQW engine/client/pr_skelobj.c PF_processmodelevents
 */
function pfProcessmodelevents(): void {
  const anim = modelEvents(
    prGlobalFloat(OFS_PARM0),
    prGlobalFloat(OFS_PARM1),
  );
  const basetime = prGlobalFloat(OFS_PARM2);
  const targettime = prGlobalFloat(OFS_PARM3);
  const callback = prGlobalInt(OFS_PARM4);
  if (targettime === basetime) return; // not the same events twice

  if (
    anim !== null && callback !== 0 && Number.isFinite(basetime) &&
    Number.isFinite(targettime)
  ) {
    const events = anim.events!;
    const loopduration = anim.loop ? anim.numFrames / anim.framerate : 0;
    let starttime = loopduration > 0 ?
      loopduration * Math.floor(Math.max(basetime, 0) / loopduration) :
      0;
    let calls = 0;
    for (let i = 0, loops = 0;; i++) {
      if (i >= events.length) {
        if (loopduration > 0 && loops++ < MAX_EVENTS_FIRED) {
          i = 0;
          starttime += loopduration;
        } else {
          break; // the animation ends here
        }
      }
      const timestamp = starttime + events[i].timestamp;
      if (timestamp >= targettime) break; // in the future
      if (timestamp >= basetime) {
        if (calls++ >= MAX_EVENTS_FIRED) break;
        prSetGlobalFloat(OFS_PARM0, timestamp);
        prSetGlobalInt(OFS_PARM1, events[i].code);
        prSetGlobalInt(OFS_PARM2, prSetTempString(events[i].data));
        prExecuteProgram(callback);
      }
    }
  }
  prSetGlobalFloat(OFS_PARM2, targettime);
}

/**
 * The client's rows for the skeletons and the model events: name, builtin,
 * number (0 counts down from the table's end, reached by name).
 */
export const csqcSkelRows: [string, Builtin, number][] = [
  ["skel_create", pfSkelCreate, 263],
  ["skel_build", pfSkelBuild, 264],
  ["skel_get_numbones", pfSkelGetNumbones, 265],
  ["skel_get_bonename", pfSkelGetBonename, 266],
  ["skel_get_boneparent", pfSkelGetBoneparent, 267],
  ["skel_find_bone", pfSkelFindBone, 268],
  ["skel_get_bonerel", pfSkelGetBonerel, 269],
  ["skel_get_boneabs", pfSkelGetBoneabs, 270],
  ["skel_set_bone", pfSkelSetBone, 271],
  ["skel_premul_bone", pfSkelPremulBone, 272],
  ["skel_mul_bone", pfSkelPremulBone, 272],
  ["skel_premul_bones", pfSkelPremulBones, 273],
  ["skel_mul_bones", pfSkelPremulBones, 273],
  ["skel_copybones", pfSkelCopybones, 274],
  ["skel_delete", pfSkelDelete, 275],
  ["skel_postmul_bone", pfSkelPostmulBone, 0],
  ["getmodeleventidx", pfGetmodeleventidx, 0],
  ["getnextmodelevent", pfGetnextmodelevent, 0],
  ["processmodelevents", pfProcessmodelevents, 0],
];
