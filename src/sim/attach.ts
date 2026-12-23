// Origin: Quakespasm-Spiked Quake/cl_main.c
/**
 * An attached entity's place: its origin and angles are an offset from the
 * entity it is attached to (`setattachment`, `.tag_entity`), which both the
 * client's entities (clAttachEntities) and a client program's own (csqc/
 * entities.ts) are moved to.
 *
 * @module
 */

import { angleVectors, vectorAngles } from "./mathlib.ts";

/**
 * How many attachments are followed, up the chain, before the entity is
 * taken as not placeable: a loop of attachments ends here.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_AttachEntity
 */
export const MAX_ATTACH_DEPTH = 10;

const _pa = new Float32Array(3);
const _ca = new Float32Array(3);
const _p0 = new Float32Array(3);
const _p1 = new Float32Array(3);
const _p2 = new Float32Array(3);
const _fwd = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _tmp = new Float32Array(3);
const _org = new Float32Array(3);

/**
 * One step up a chain: `origin` and `angles`, in the axes of a parent at
 * `parentOrigin` and `parentAngles`, become the offset in the parent's
 * parent's (or the world's), as Quakespasm-Spiked's does. The angles are
 * composed (the child's forward and up through the parent's axes), not added.
 * An alias model's pitch is stored the other way round: `parentAlias` and
 * `childAlias` turn it for the one that is.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_AttachEntity
 */
export function attachStep(
  parentOrigin: ArrayLike<number>,
  parentAngles: ArrayLike<number>,
  origin: Float32Array,
  angles: Float32Array,
  parentAlias: boolean,
  childAlias: boolean,
): void {
  _pa[0] = parentAlias ? -parentAngles[0] : parentAngles[0];
  _pa[1] = parentAngles[1];
  _pa[2] = parentAngles[2];
  angleVectors(_pa, _p0, _p1, _p2);
  _ca[0] = childAlias ? -angles[0] : angles[0];
  _ca[1] = angles[1];
  _ca[2] = angles[2];
  angleVectors(_ca, _fwd, _right, _up);
  // the origin: an offset along the parent's axes (y is to the left)
  for (let i = 0; i < 3; i++) {
    _org[i] = parentOrigin[i] + origin[0] * _p0[i] - origin[1] * _p1[i] +
      origin[2] * _p2[i];
  }
  // the forward and up vectors through the parent's axes
  for (let i = 0; i < 3; i++) {
    _tmp[i] = _fwd[0] * _p0[i] - _fwd[1] * _p1[i] + _fwd[2] * _p2[i];
  }
  for (let i = 0; i < 3; i++) {
    _fwd[i] = _tmp[i];
    _tmp[i] = _up[0] * _p0[i] - _up[1] * _p1[i] + _up[2] * _p2[i];
  }
  vectorAngles(_fwd, _tmp, angles);
  if (childAlias) angles[0] = -angles[0];
  origin[0] = _org[0];
  origin[1] = _org[1];
  origin[2] = _org[2];
}
