// Origin: Icaro; FTEQW engine/gl/gl_rmain.c
/**
 * A pair of `SOLID_PORTAL` entities as the client's renderer and the server's
 * PVS see them, from entity state alone. FTE finds the camera behind a portal
 * through an entity attached to it (`tag_entity`, `tag_index` -1) or through
 * the client program's `camera_transform`; Icaro sends neither, so a pair is
 * known by a key and its transform is fixed:
 *
 * - the portal is drawn with an oriented sprite (`SPR_ORIENTED`) facing its
 *   `angles`' forward, out of the surface, as portalCSG reads it;
 * - its `skin`, 1 to 255, is the pair's key: the partner is the other portal
 *   with the same skin;
 * - what goes in at (f, r, u) in one portal's (forward, right, up) comes out at
 *   (-f, -r, u) in the partner's: half a turn about the portals' up. The
 *   game's `camera_transform` must do the same, or the view and the crossing
 *   disagree.
 *
 * The contract is in docs/design/portal-gun.md, stage 4.
 *
 * @module
 */

import { angleVectors, M_PI } from "./mathlib.ts";
import type { Vec3Read, Vec3Write } from "./mathlib.ts";

/** Units in front of a portal that its view, and its PVS, are taken from. */
export const PORTAL_EXIT = 2;

/** The largest pair key: `skin` goes over the wire as a byte. */
export const PORTAL_KEY_MAX = 255;

/** The pair key of a portal entity's skin, or 0 for one in no pair. */
export function portalKey(skin: number): number {
  const key = skin | 0;
  return key > 0 && key <= PORTAL_KEY_MAX ? key : 0;
}

/**
 * A rigid transform, a point p to R p + t: R row-major in 0..8, t in 9..11.
 * Float64, so a view through a portal far from the origin keeps its place.
 */
export type PortalTransform = Float64Array;

/** A transform to fill with portalTransformSet. */
export function newPortalTransform(): PortalTransform {
  return new Float64Array(12);
}

const _f0 = new Float64Array(3);
const _r0 = new Float64Array(3);
const _u0 = new Float64Array(3);
const _f1 = new Float64Array(3);
const _r1 = new Float64Array(3);
const _u1 = new Float64Array(3);

/**
 * Into out, the transform from the portal at fromOrigin, fromAngles through
 * to its partner at toOrigin, toAngles: in at the front of one, out of the
 * front of the other.
 */
export function portalTransformSet(
  out: PortalTransform,
  fromOrigin: Vec3Read,
  fromAngles: Vec3Read,
  toOrigin: Vec3Read,
  toAngles: Vec3Read,
): PortalTransform {
  angleVectors(fromAngles, _f0, _r0, _u0);
  angleVectors(toAngles, _f1, _r1, _u1);
  // R = B1 H B0^T, B the (forward, right, up) columns, H = diag(-1, -1, 1)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i * 3 + j] = -_f1[i] * _f0[j] - _r1[i] * _r0[j] + _u1[i] * _u0[j];
    }
  }
  for (let i = 0; i < 3; i++) {
    out[9 + i] = toOrigin[i] - (out[i * 3] * fromOrigin[0] +
      out[i * 3 + 1] * fromOrigin[1] + out[i * 3 + 2] * fromOrigin[2]);
  }
  return out;
}

/** Into out (which may be p), the point p through the portal. */
export function portalTransformPoint(
  out: Vec3Write,
  m: PortalTransform,
  p: Vec3Read,
): Vec3Write {
  const x = p[0], y = p[1], z = p[2];
  out[0] = m[0] * x + m[1] * y + m[2] * z + m[9];
  out[1] = m[3] * x + m[4] * y + m[5] * z + m[10];
  out[2] = m[6] * x + m[7] * y + m[8] * z + m[11];
  return out;
}

/** Into out (which may be v), the direction v through the portal. */
export function portalTransformDir(
  out: Vec3Write,
  m: PortalTransform,
  v: Vec3Read,
): Vec3Write {
  const x = v[0], y = v[1], z = v[2];
  out[0] = m[0] * x + m[1] * y + m[2] * z;
  out[1] = m[3] * x + m[4] * y + m[5] * z;
  out[2] = m[6] * x + m[7] * y + m[8] * z;
  return out;
}

const _vf = new Float64Array(3);
const _vr = new Float64Array(3);
const _vu = new Float64Array(3);
const RAD_TO_DEG = 180 / M_PI;

/**
 * Into out (which may be angles), view angles (pitch down positive, yaw,
 * roll) turned through the portal: angleVectors of the result gives the
 * view's forward, right and up through it. Going from a floor to a wall the
 * view gains a roll.
 */
export function portalTransformAngles(
  out: Vec3Write,
  m: PortalTransform,
  angles: Vec3Read,
): Vec3Write {
  angleVectors(angles, _vf, _vr, _vu);
  portalTransformDir(_vf, m, _vf);
  portalTransformDir(_vr, m, _vr);
  portalTransformDir(_vu, m, _vu);
  // angleVectors: forward (cp cy, cp sy, -sp), right z = -sr cp, up z = cr cp
  const sp = Math.max(-1, Math.min(1, -_vf[2]));
  const cp = Math.sqrt(_vf[0] * _vf[0] + _vf[1] * _vf[1]);
  out[0] = Math.asin(sp) * RAD_TO_DEG;
  if (cp > 1e-6) {
    out[1] = Math.atan2(_vf[1], _vf[0]) * RAD_TO_DEG;
    out[2] = Math.atan2(-_vr[2], _vu[2]) * RAD_TO_DEG;
  } else {
    // straight up or down: the yaw takes all of the turn, from right
    // (sy, -cy, 0) with no roll
    out[1] = Math.atan2(_vr[0], -_vr[1]) * RAD_TO_DEG;
    out[2] = 0;
  }
  return out;
}

/** Into out, the point PORTAL_EXIT units in front of the portal. */
export function portalExitPoint(
  out: Vec3Write,
  origin: Vec3Read,
  angles: Vec3Read,
): Vec3Write {
  angleVectors(angles, _vf, _vr, _vu);
  for (let i = 0; i < 3; i++) out[i] = origin[i] + PORTAL_EXIT * _vf[i];
  return out;
}

/**
 * Into out, the portal's plane: its forward and the distance along it, so
 * that a point in front has normal . p - dist above 0.
 */
export function portalPlane(
  out: Vec3Write,
  origin: Vec3Read,
  angles: Vec3Read,
): Vec3Write {
  angleVectors(angles, _vf, _vr, _vu);
  out[0] = _vf[0];
  out[1] = _vf[1];
  out[2] = _vf[2];
  out[3] = _vf[0] * origin[0] + _vf[1] * origin[1] + _vf[2] * origin[2];
  return out;
}
