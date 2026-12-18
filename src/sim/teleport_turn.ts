// Origin: Icaro
/**
 * The one rule the server (teleport.ts) and the client's prediction
 * (prediction.ts) share for turning a move made before a turn of the view
 * (svc_icaro_teleport), so both get the same float32 angles.
 *
 * A turn QuakeC set (TURN_SET) is the Euler delta from the view it replaced
 * to the one it set, added to a late move's angles, as in revision 9: a
 * client that had seen it would have the set angles and then its own mouse
 * movement, so that is the exact turn. A portal crossing (TURN_PORTAL,
 * revision 19, portal-gun.md stage 3) turns the view about any axis and
 * rolls it, which adding angles one axis at a time can't express: it is a
 * rotation, a unit quaternion (x, y, z, w), that turns the view's axes
 * (forward, left, up) in the world's frame. Each is kept as the float32
 * numbers the wire carries, and a move's turns are applied one by one.
 *
 * @module
 */

import { angleVectors, vectorAngles } from "./mathlib.ts";
import type { Vec3Read } from "./mathlib.ts";

/** A turn QuakeC set (svc_setangle: a teleport, a respawn, any fixangle) */
export const TURN_SET = 0;
/** A turn by a portal crossing that pmove made (pmove.ts crossedPortal) */
export const TURN_PORTAL = 1;

const _f = new Float64Array(3);
const _r = new Float64Array(3);
const _u = new Float64Array(3);
const _a = new Float64Array(3);
const _qa = new Float64Array(4);
const _qb = new Float64Array(4);

/** out = the rotation that takes the world's axes onto the view's at angles */
export function quatOfAngles(
  angles: Vec3Read,
  out: Float32Array | Float64Array,
): void {
  angleVectors(angles, _f, _r, _u);
  // columns forward, left (-right), up
  const m00 = _f[0], m01 = -_r[0], m02 = _u[0];
  const m10 = _f[1], m11 = -_r[1], m12 = _u[1];
  const m20 = _f[2], m21 = -_r[2], m22 = _u[2];
  const trace = m00 + m11 + m22;
  let x, y, z, w;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
  out[3] = w;
}

/** out = a then b: b * a, normalised. out may be a or b. */
export function quatThen(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  out: Float32Array | Float64Array,
): void {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  const x = bw * ax + bx * aw + by * az - bz * ay;
  const y = bw * ay - bx * az + by * aw + bz * ax;
  const z = bw * az + bx * ay - by * ax + bz * aw;
  const w = bw * aw - bx * ax - by * ay - bz * az;
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(len > 0) || len === Infinity) {
    // no rotation (a ring slot no turn has filled, or a bad one): none
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
    return;
  }
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
  out[3] = w / len;
}

/** out = the rotation that turns a view at `from` to one at `to` */
export function viewTurn(
  from: Vec3Read,
  to: Vec3Read,
  out: Float32Array | Float64Array,
): void {
  quatOfAngles(from, _qa);
  _qa[0] = -_qa[0];
  _qa[1] = -_qa[1];
  _qa[2] = -_qa[2];
  quatOfAngles(to, _qb);
  quatThen(_qa, _qb, out);
}

/** v turned by the unit quaternion q, in place */
function rotate(q: ArrayLike<number>, v: Float64Array): void {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  // t = 2 (q x v); v + w t + q x t
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  v[0] += w * tx + (y * tz - z * ty);
  v[1] += w * ty + (z * tx - x * tz);
  v[2] += w * tz + (x * ty - y * tx);
}

/** View angles turned by the rotation q, in place */
export function turnView(
  angles: Float32Array | Float64Array,
  q: ArrayLike<number>,
): void {
  angleVectors(angles, _f, _r, _u);
  rotate(q, _f);
  rotate(q, _u);
  vectorAngles(_f, _u, _a);
  angles[0] = _a[0];
  angles[1] = _a[1];
  angles[2] = _a[2];
}

/**
 * Turns angles by one turn: a TURN_SET by adding its Euler delta (r[0..2]),
 * any other kind by turnView of its rotation (r[0..3])
 */
export function applyTurn(
  angles: Float32Array | Float64Array,
  kind: number,
  r: ArrayLike<number>,
): void {
  if (kind === TURN_SET) {
    angles[0] += r[0];
    angles[1] += r[1];
    angles[2] += r[2];
  } else {
    turnView(angles, r);
  }
}

/**
 * Turns angles by the turns after `seen` up to `now`, in order (applyTurn),
 * leaving out the first skip[0] crossings (TURN_PORTAL); skip[0] is left with
 * those it didn't meet. `kinds` (TURN_*) and `rotations` (4 a turn) are a
 * ring of mask + 1 turns by number. Returns how many turned it.
 */
export function applyTurns(
  angles: Float32Array | Float64Array,
  skip: Int32Array,
  now: number,
  seen: number,
  kinds: Uint8Array,
  rotations: Float32Array,
  mask: number,
): number {
  const behind = (now - seen) & 255;
  let count = 0;
  for (let n = 1; n <= behind; n++) {
    const at = (seen + n) & mask;
    const kind = kinds[at];
    if (kind === TURN_PORTAL && skip[0] > 0) {
      skip[0]--;
      continue;
    }
    for (let i = 0; i < 4; i++) _qb[i] = rotations[at * 4 + i];
    applyTurn(angles, kind, _qb);
    count++;
  }
  return count;
}

/**
 * Whether a move whose client had seen turn `seen` is one turnMove turns by
 * the turns up to `now`: behind them, and by less than the ring's mask + 1
 */
export function turnsBehind(now: number, seen: number, mask: number): boolean {
  const behind = (now - seen) & 255;
  return behind !== 0 && behind <= mask;
}

const _skip = new Int32Array(1);

/**
 * Turns the angles of a move whose client had seen turn `seen` when it made
 * it, and had turned its view by `predicted` crossings of its own that no
 * turn up to `seen` stands for (its prediction's), by the turns after seen up
 * to `now`, in order (applyTurns): every one but the first `predicted`
 * crossings, which the move's angles have already. A move as far behind as
 * the ring, or one with nothing to turn, is left as it is. True if it turned.
 */
export function turnMove(
  angles: Float32Array,
  now: number,
  seen: number,
  predicted: number,
  kinds: Uint8Array,
  rotations: Float32Array,
  mask: number,
): boolean {
  if (!turnsBehind(now, seen, mask)) return false;
  _skip[0] = predicted;
  return applyTurns(angles, _skip, now, seen, kinds, rotations, mask) > 0;
}
