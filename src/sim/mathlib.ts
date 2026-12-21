/**
 * Vector, matrix, plane, and integer math primitives (`dotProduct`,
 * `angleVectors`, `boxOnPlaneSide`, `rotatePointAroundVector`, etc.).
 *
 * Origin: WinQuake/mathlib.c; Ironwail Quake/gl_rmain.c; Quakespasm-Spiked Quake/mathlib.c
 *
 * @module
 */

import { PITCH, ROLL, YAW } from "./limits.ts";
import { sysError } from "../platform/sys.ts";
import type { NodeTable } from "./model/types_brush.ts";

/** Read-only 3-component vector view. */
export type Vec3Read = ArrayLike<number>;

/** Writable 3-component vector target. */
export type Vec3Write = Float32Array | Float64Array | number[];

/** Read-only 3x3 (or 3x4) row-major matrix view. */
type Mat3Read = ArrayLike<ArrayLike<number>>;

/** Writable 3x3 (or 3x4) row-major matrix target. */
type Mat3Write = ArrayLike<Float32Array | Float64Array | number[]>;

/** Plane representation accepted by `boxOnPlaneSide` (`MPlane`-compatible). */
export interface PlaneLike {
  /** Unit plane normal vector. */
  normal: Vec3Read;
  /** Signed distance from the origin along `normal`. */
  dist: number;
  /** Axial plane type (`0..2` for X/Y/Z-aligned fast paths, `>= 3` general). */
  type: number;
  /** Bitmask of negative normal components (`bit 0..2` for X/Y/Z). */
  signbits: number;
}

/** Pi constant preserved verbatim from `WinQuake/mathlib.h`. */
export const M_PI: number = 3.14159265358979323846;

/** The largest finite 32-bit float (`<float.h>` `FLT_MAX`). */
export const FLT_MAX = 3.4028234663852886e+38;

/**
 * Shared zero vector `[0, 0, 0]` (`WinQuake/mathlib.c`).
 * @see WinQuake/mathlib.c vec3_origin
 */
export const vec3Origin: Float32Array = new Float32Array([0, 0, 0]);

const degToRad = (a: number): number => (a * M_PI) / 180.0;

/**
 * Returns the 3D dot product `x · y`.
 * @see WinQuake/mathlib.h DotProduct
 */
export function dotProduct(x: Vec3Read, y: Vec3Read): number {
  return x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
}

/**
 * Computes `c = a - b`.
 * @see WinQuake/mathlib.h VectorSubtract
 */
export function vectorSubtract(
  a: Vec3Read,
  b: Vec3Read,
  c: Vec3Write,
): void {
  c[0] = a[0] - b[0];
  c[1] = a[1] - b[1];
  c[2] = a[2] - b[2];
}

/**
 * Computes `c = a + b`.
 * @see WinQuake/mathlib.h VectorAdd
 */
export function vectorAdd(a: Vec3Read, b: Vec3Read, c: Vec3Write): void {
  c[0] = a[0] + b[0];
  c[1] = a[1] + b[1];
  c[2] = a[2] + b[2];
}

/**
 * Copies 3D vector `a` into `b`.
 * @see WinQuake/mathlib.h VectorCopy
 */
export function vectorCopy(a: Vec3Read, b: Vec3Write): void {
  b[0] = a[0];
  b[1] = a[1];
  b[2] = a[2];
}

/**
 * Computes multiply-add `vecc = veca + scale * vecb`.
 * @see WinQuake/mathlib.c VectorMA
 */
export function vectorMA(
  veca: Vec3Read,
  scale: number,
  vecb: Vec3Read,
  vecc: Vec3Write,
): void {
  vecc[0] = veca[0] + scale * vecb[0];
  vecc[1] = veca[1] + scale * vecb[1];
  vecc[2] = veca[2] + scale * vecb[2];
}

/** One sRGB channel in 0..1 as a linear-light value (the sRGB EOTF). */
export function srgbToLinearValue(v: number): number {
  return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
}

/** Returns `x` limited to `[min, max]`; NaN stays NaN. */
export function clamp(x: number, min: number, max: number): number {
  return x < min ? min : (x > max ? max : x);
}

/**
 * Returns `1` if `v1` and `v2` have identical components, else `0`.
 * @see WinQuake/mathlib.c VectorCompare
 */
export function vectorCompare(v1: Vec3Read, v2: Vec3Read): number {
  for (let i = 0; i < 3; i++) {
    if (v1[i] !== v2[i]) return 0;
  }

  return 1;
}

/**
 * Returns the Euclidean length of 3D vector `v`.
 * @see WinQuake/mathlib.c Length
 */
export function vectorLength(v: Vec3Read): number {
  let length = 0;
  for (let i = 0; i < 3; i++) {
    length += v[i] * v[i];
  }
  length = Math.sqrt(length);

  return length;
}

/**
 * Normalizes `v` in place when non-zero and returns its original length.
 * @see WinQuake/mathlib.c VectorNormalize
 */
export function vectorNormalize(v: Vec3Write): number {
  let length = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  length = Math.sqrt(length);

  if (length !== 0) {
    const ilength = 1 / length;
    v[0] *= ilength;
    v[1] *= ilength;
    v[2] *= ilength;
  }

  return length;
}

/**
 * Computes `out = src * scale`.
 * @see WinQuake/mathlib.c VectorScale
 */
export function vectorScale(
  src: Vec3Read,
  scale: number,
  out: Vec3Write,
): void {
  out[0] = src[0] * scale;
  out[1] = src[1] * scale;
  out[2] = src[2] * scale;
}

/**
 * Computes the 3D cross product `cross = v1 × v2`.
 * @see WinQuake/mathlib.c CrossProduct
 */
export function crossProduct(
  v1: Vec3Read,
  v2: Vec3Read,
  cross: Vec3Write,
): void {
  cross[0] = v1[1] * v2[2] - v1[2] * v2[1];
  cross[1] = v1[2] * v2[0] - v1[0] * v2[2];
  cross[2] = v1[0] * v2[1] - v1[1] * v2[0];
}

/**
 * Returns `floor(log2(val))` for positive integers, or `0` for `val <= 0`.
 * @see WinQuake/mathlib.c Q_log2
 */
export function qLog2(val: number): number {
  if (val <= 0) return 0;
  let answer = 0;
  while ((val >>>= 1) !== 0) {
    answer++;
  }
  return answer;
}

/** Wraps degree angle `a` into `[0, 360)` using Quake's 16-bit angle bitmask. */
export function anglemod(a: number): number {
  return (360.0 / 65536) * (((a * (65536 / 360.0)) | 0) & 65535);
}

/**
 * Classifies axis-aligned box `[emins, emaxs]` against plane `p`, returning
 * `1` (front), `2` (back), or `3` (`1 | 2`, straddling).
 * @see WinQuake/mathlib.c BoxOnPlaneSide
 */
export function boxOnPlaneSide(
  emins: Vec3Read,
  emaxs: Vec3Read,
  p: PlaneLike,
): number {
  // start both as numbers: left unset, V8 boxes them on every call (32 bytes)
  let dist1 = 0;
  let dist2 = 0;
  let sides: number;

  // fast axial cases
  if (p.type < 3) {
    if (p.dist <= emins[p.type]) {
      return 1;
    }
    if (p.dist >= emaxs[p.type]) {
      return 2;
    }
    return 3;
  }

  // general case
  switch (p.signbits) {
    case 0:
      dist1 = p.normal[0] * emaxs[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emaxs[2];
      dist2 = p.normal[0] * emins[0] + p.normal[1] * emins[1] +
        p.normal[2] * emins[2];
      break;
    case 1:
      dist1 = p.normal[0] * emins[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emaxs[2];
      dist2 = p.normal[0] * emaxs[0] + p.normal[1] * emins[1] +
        p.normal[2] * emins[2];
      break;
    case 2:
      dist1 = p.normal[0] * emaxs[0] + p.normal[1] * emins[1] +
        p.normal[2] * emaxs[2];
      dist2 = p.normal[0] * emins[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emins[2];
      break;
    case 3:
      dist1 = p.normal[0] * emins[0] + p.normal[1] * emins[1] +
        p.normal[2] * emaxs[2];
      dist2 = p.normal[0] * emaxs[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emins[2];
      break;
    case 4:
      dist1 = p.normal[0] * emaxs[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emins[2];
      dist2 = p.normal[0] * emins[0] + p.normal[1] * emins[1] +
        p.normal[2] * emaxs[2];
      break;
    case 5:
      dist1 = p.normal[0] * emins[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emins[2];
      dist2 = p.normal[0] * emaxs[0] + p.normal[1] * emins[1] +
        p.normal[2] * emaxs[2];
      break;
    case 6:
      dist1 = p.normal[0] * emaxs[0] + p.normal[1] * emins[1] +
        p.normal[2] * emins[2];
      dist2 = p.normal[0] * emins[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emaxs[2];
      break;
    case 7:
      dist1 = p.normal[0] * emins[0] + p.normal[1] * emins[1] +
        p.normal[2] * emins[2];
      dist2 = p.normal[0] * emaxs[0] + p.normal[1] * emaxs[1] +
        p.normal[2] * emaxs[2];
      break;
    default:
      sysError("BoxOnPlaneSide: Bad signbits");
  }

  sides = 0;
  if (dist1 >= p.dist) {
    sides = 1;
  }
  if (dist2 < p.dist) {
    sides |= 2;
  }

  return sides;
}

/**
 * `boxOnPlaneSide` for the plane of node `node`.
 * @see WinQuake/mathlib.c BoxOnPlaneSide
 */
export function boxOnNodeSide(
  emins: Vec3Read,
  emaxs: Vec3Read,
  nodes: NodeTable,
  node: number,
): number {
  const type = nodes.type[node];
  const dist = nodes.dist[node];
  if (type < 3) {
    return dist <= emins[type] ? 1 : dist >= emaxs[type] ? 2 : 3;
  }

  // the C's signbits cases: the far corner for dist1 and the near one for
  // dist2, picked per axis by the sign of the normal
  const signs = nodes.signbits[node];
  const nx = nodes.normal[node * 3];
  const ny = nodes.normal[node * 3 + 1];
  const nz = nodes.normal[node * 3 + 2];
  const dist1 = nx * ((signs & 1) !== 0 ? emins[0] : emaxs[0]) +
    ny * ((signs & 2) !== 0 ? emins[1] : emaxs[1]) +
    nz * ((signs & 4) !== 0 ? emins[2] : emaxs[2]);
  const dist2 = nx * ((signs & 1) !== 0 ? emaxs[0] : emins[0]) +
    ny * ((signs & 2) !== 0 ? emaxs[1] : emins[1]) +
    nz * ((signs & 4) !== 0 ? emaxs[2] : emins[2]);
  return (dist1 >= dist ? 1 : 0) | (dist2 < dist ? 2 : 0);
}

/**
 * Computes orthonormal `forward`, `right`, and `up` basis vectors from Euler `angles` (pitch, yaw, roll).
 * @see WinQuake/mathlib.c AngleVectors
 */
export function angleVectors(
  angles: Vec3Read,
  forward: Vec3Write,
  right: Vec3Write,
  up: Vec3Write,
): void {
  let angle: number;

  angle = angles[YAW] * (M_PI * 2 / 360);
  const sy = Math.sin(angle);
  const cy = Math.cos(angle);
  angle = angles[PITCH] * (M_PI * 2 / 360);
  const sp = Math.sin(angle);
  const cp = Math.cos(angle);
  angle = angles[ROLL] * (M_PI * 2 / 360);
  const sr = Math.sin(angle);
  const cr = Math.cos(angle);

  forward[0] = cp * cy;
  forward[1] = cp * sy;
  forward[2] = -sp;
  right[0] = -1 * sr * sp * cy + -1 * cr * -sy;
  right[1] = -1 * sr * sp * sy + -1 * cr * cy;
  right[2] = -1 * sr * cp;
  up[0] = cr * sp * cy + -sr * -sy;
  up[1] = cr * sp * sy + -sr * cy;
  up[2] = cr * cp;
}

/**
 * View angles (pitch down positive) that face `forward` with `up` overhead,
 * into `angles`: angleVectors' inverse.
 * @see Quakespasm-Spiked Quake/mathlib.c VectorAngles
 */
export function vectorAngles(
  forward: Vec3Read,
  up: Vec3Read,
  angles: Vec3Write,
): void {
  const toDegrees = 180 / Math.PI;
  if (forward[0] === 0 && forward[1] === 0) {
    const sign = forward[2] > 0 ? -1 : 1;
    angles[0] = sign * 90;
    angles[1] = Math.atan2(sign * up[1], sign * up[0]) * toDegrees;
    angles[2] = 0;
    return;
  }
  const pitch = -Math.atan2(forward[2], Math.hypot(forward[0], forward[1]));
  const yaw = Math.atan2(forward[1], forward[0]);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const left = -up[0] * sy + up[1] * cy;
  const level = up[0] * sp * cy + up[1] * sp * sy + up[2] * cp;
  angles[0] = pitch * toDegrees;
  angles[1] = yaw * toDegrees;
  angles[2] = -Math.atan2(left, level) * toDegrees;
}

/**
 * Multiplies two 3x3 rotation matrices `out = in1 * in2`.
 * @see WinQuake/mathlib.c R_ConcatRotations
 */
function rConcatRotations(
  in1: Mat3Read,
  in2: Mat3Read,
  out: Mat3Write,
): void {
  out[0][0] = in1[0][0] * in2[0][0] + in1[0][1] * in2[1][0] +
    in1[0][2] * in2[2][0];
  out[0][1] = in1[0][0] * in2[0][1] + in1[0][1] * in2[1][1] +
    in1[0][2] * in2[2][1];
  out[0][2] = in1[0][0] * in2[0][2] + in1[0][1] * in2[1][2] +
    in1[0][2] * in2[2][2];
  out[1][0] = in1[1][0] * in2[0][0] + in1[1][1] * in2[1][0] +
    in1[1][2] * in2[2][0];
  out[1][1] = in1[1][0] * in2[0][1] + in1[1][1] * in2[1][1] +
    in1[1][2] * in2[2][1];
  out[1][2] = in1[1][0] * in2[0][2] + in1[1][1] * in2[1][2] +
    in1[1][2] * in2[2][2];
  out[2][0] = in1[2][0] * in2[0][0] + in1[2][1] * in2[1][0] +
    in1[2][2] * in2[2][0];
  out[2][1] = in1[2][0] * in2[0][1] + in1[2][1] * in2[1][1] +
    in1[2][2] * in2[2][1];
  out[2][2] = in1[2][0] * in2[0][2] + in1[2][1] * in2[1][2] +
    in1[2][2] * in2[2][2];
}

/**
 * Multiplies two 3x4 affine transforms `out = in1 * in2`.
 * @see WinQuake/mathlib.c R_ConcatTransforms
 */
export function rConcatTransforms(
  in1: Mat3Read,
  in2: Mat3Read,
  out: Mat3Write,
): void {
  out[0][0] = in1[0][0] * in2[0][0] + in1[0][1] * in2[1][0] +
    in1[0][2] * in2[2][0];
  out[0][1] = in1[0][0] * in2[0][1] + in1[0][1] * in2[1][1] +
    in1[0][2] * in2[2][1];
  out[0][2] = in1[0][0] * in2[0][2] + in1[0][1] * in2[1][2] +
    in1[0][2] * in2[2][2];
  out[0][3] = in1[0][0] * in2[0][3] + in1[0][1] * in2[1][3] +
    in1[0][2] * in2[2][3] + in1[0][3];
  out[1][0] = in1[1][0] * in2[0][0] + in1[1][1] * in2[1][0] +
    in1[1][2] * in2[2][0];
  out[1][1] = in1[1][0] * in2[0][1] + in1[1][1] * in2[1][1] +
    in1[1][2] * in2[2][1];
  out[1][2] = in1[1][0] * in2[0][2] + in1[1][1] * in2[1][2] +
    in1[1][2] * in2[2][2];
  out[1][3] = in1[1][0] * in2[0][3] + in1[1][1] * in2[1][3] +
    in1[1][2] * in2[2][3] + in1[1][3];
  out[2][0] = in1[2][0] * in2[0][0] + in1[2][1] * in2[1][0] +
    in1[2][2] * in2[2][0];
  out[2][1] = in1[2][0] * in2[0][1] + in1[2][1] * in2[1][1] +
    in1[2][2] * in2[2][1];
  out[2][2] = in1[2][0] * in2[0][2] + in1[2][1] * in2[1][2] +
    in1[2][2] * in2[2][2];
  out[2][3] = in1[2][0] * in2[0][3] + in1[2][1] * in2[1][3] +
    in1[2][2] * in2[2][3] + in1[2][3];
}

// Scratch for projectPointOnPlane, perpendicularVector and
// rotatePointAroundVector, which rSetFrustum calls every frame when fovX
// isn't 90 (Golden Rule #4). None of the three recurses, and each has its
// own scratch, so nesting is safe.
const projectPlaneNormalScratch = new Float32Array(3);
const perpendicularTempVec = new Float32Array(3);
const rotateBasisMatrix = [
  new Float32Array(3),
  new Float32Array(3),
  new Float32Array(3),
];
const rotateInvBasisMatrix = [
  new Float32Array(3),
  new Float32Array(3),
  new Float32Array(3),
];
const rotateZMatrix = [
  new Float32Array(3),
  new Float32Array(3),
  new Float32Array(3),
];
const rotateTmpMatrix = [
  new Float32Array(3),
  new Float32Array(3),
  new Float32Array(3),
];
const rotateResultMatrix = [
  new Float32Array(3),
  new Float32Array(3),
  new Float32Array(3),
];
const rotateRightVec = new Float32Array(3);
const rotateUpVec = new Float32Array(3);
const rotateForwardVec = new Float32Array(3);

/**
 * Projects point `p` orthogonally onto the plane through the origin with `normal`, writing to `dst`.
 * @see WinQuake/mathlib.c ProjectPointOnPlane
 */
function projectPointOnPlane(
  dst: Vec3Write,
  p: Vec3Read,
  normal: Vec3Read,
): void {
  const invDenom = 1.0 / dotProduct(normal, normal);
  const d = dotProduct(normal, p) * invDenom;
  const n = projectPlaneNormalScratch;

  n[0] = normal[0] * invDenom;
  n[1] = normal[1] * invDenom;
  n[2] = normal[2] * invDenom;

  dst[0] = p[0] - d * n[0];
  dst[1] = p[1] - d * n[1];
  dst[2] = p[2] - d * n[2];
}

/**
 * Computes a unit vector `dst` perpendicular to normalized vector `src`.
 * @see WinQuake/mathlib.c PerpendicularVector
 */
export function perpendicularVector(dst: Vec3Write, src: Vec3Read): void {
  let pos = 0;
  let minelem = 1.0;
  const tempvec = perpendicularTempVec;

  // find the smallest magnitude axially aligned vector
  for (let i = 0; i < 3; i++) {
    if (Math.abs(src[i]) < minelem) {
      pos = i;
      minelem = Math.abs(src[i]);
    }
  }

  tempvec[0] = tempvec[1] = tempvec[2] = 0.0;
  tempvec[pos] = 1.0;

  // project the point onto the plane defined by src
  projectPointOnPlane(dst, tempvec, src);

  // normalize the result
  vectorNormalize(dst);
}

/**
 * Rotates `point` around unit axis `dir` by `degrees` and writes the result to `dst`.
 * @see WinQuake/mathlib.c RotatePointAroundVector
 */
export function rotatePointAroundVector(
  dst: Vec3Write,
  dir: Vec3Read,
  point: Vec3Read,
  degrees: number,
): void {
  const m = rotateBasisMatrix;
  const im = rotateInvBasisMatrix;
  const zrot = rotateZMatrix;
  const tmpmat = rotateTmpMatrix;
  const rot = rotateResultMatrix;
  const vr = rotateRightVec;
  const vup = rotateUpVec;
  const vf = rotateForwardVec;

  vf[0] = dir[0];
  vf[1] = dir[1];
  vf[2] = dir[2];

  perpendicularVector(vr, dir);
  crossProduct(vr, vf, vup);

  m[0][0] = vr[0];
  m[1][0] = vr[1];
  m[2][0] = vr[2];

  m[0][1] = vup[0];
  m[1][1] = vup[1];
  m[2][1] = vup[2];

  m[0][2] = vf[0];
  m[1][2] = vf[1];
  m[2][2] = vf[2];

  // copy m to im then transpose
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      im[i][j] = m[i][j];
    }
  }

  im[0][1] = m[1][0];
  im[0][2] = m[2][0];
  im[1][0] = m[0][1];
  im[1][2] = m[2][1];
  im[2][0] = m[0][2];
  im[2][1] = m[1][2];

  const rad = degToRad(degrees);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // C memsets zrot. Nothing writes [0][2], [1][2], [2][0] or [2][1], so
  // the reused scratch keeps those zeros.
  zrot[0][0] = c;
  zrot[0][1] = s;
  zrot[1][0] = -s;
  zrot[1][1] = c;
  zrot[2][2] = 1.0;

  rConcatRotations(m, zrot, tmpmat);
  rConcatRotations(tmpmat, im, rot);

  for (let i = 0; i < 3; i++) {
    dst[i] = rot[i][0] * point[0] + rot[i][1] * point[1] + rot[i][2] * point[2];
  }
}

/**
 * A field of view with tan( fov / 2 ) scaled, as r_waterwarp 2 does
 * @see Ironwail Quake/gl_rmain.c R_SetupView
 */
export function scaleFov(fov: number, scale: number): number {
  return scale === 1 ?
    fov :
    Math.atan(Math.tan(fov * (Math.PI / 360)) * scale) *
    (360 / Math.PI);
}
