// Origin: Ironwail Quake/gl_model.c; Ironwail Quake/r_alias.c
// A skeletal model's pose, skinned on the CPU: the front-end's for the culling
// sphere (frontend/md5_mesh.ts), and the backend's for the pose a shadow is
// drawn from (skeleton_draw.ts). Ironwail skins in the vertex shader alone.

import { rAvertexNormals } from "../../sim/model/normals.ts";

/** Ironwail iqmvert_t: weight[4], idx[4] */
export const MD5_MAXINFLUENCES = 4;

/** What md5SkinPose skins: a skeletal model's bind pose, weights and poses. */
export interface SkelSkinStreams {
  readonly numverts: number;
  readonly numjoints: number;
  /** The bind pose, 3 per vertex */
  readonly xyz: Float32Array;
  readonly normals: Float32Array;
  /** MD5_MAXINFLUENCES joints and weights per vertex */
  readonly idx: Uint16Array;
  readonly weight: Float32Array;
  /** Skin matrices, 12 floats a joint, pose after pose */
  readonly posedata: Float32Array;
}

// md5SkinPose
//
// One pose's vertices: each bind-pose position and normal moved by its
// weighted bone matrices. out and outnormals hold numverts * 3 floats;
// lightnormalindices, if given, gets each normal's nearest Quake normal.

// The blended bone matrix is held in twelve locals, rounded to float with
// Math.fround after every add: the same values a Float32Array(12) accumulator
// gives, without its loads and stores.
export function md5SkinPose(
  md5: SkelSkinStreams,
  posenum: number,
  out: Float32Array,
  outnormals: Float32Array | null,
  lightnormalindices: Uint8Array | null,
): void {
  const numjoints = md5.numjoints;
  const posedata = md5.posedata;
  const base = posenum * numjoints * 12;
  const xyz = md5.xyz;
  const normals = md5.normals;
  const idx = md5.idx;
  const weight = md5.weight;
  const fround = Math.fround;

  for (let v = 0; v < md5.numverts; v++) {
    let m0 = 0,
      m1 = 0,
      m2 = 0,
      m3 = 0,
      m4 = 0,
      m5 = 0,
      m6 = 0,
      m7 = 0,
      m8 = 0,
      m9 = 0,
      m10 = 0,
      m11 = 0;
    for (let k = 0; k < MD5_MAXINFLUENCES; k++) {
      const w = weight[v * MD5_MAXINFLUENCES + k];
      if (w === 0) continue;
      const b = base + idx[v * MD5_MAXINFLUENCES + k] * 12;
      m0 = fround(m0 + posedata[b] * w);
      m1 = fround(m1 + posedata[b + 1] * w);
      m2 = fround(m2 + posedata[b + 2] * w);
      m3 = fround(m3 + posedata[b + 3] * w);
      m4 = fround(m4 + posedata[b + 4] * w);
      m5 = fround(m5 + posedata[b + 5] * w);
      m6 = fround(m6 + posedata[b + 6] * w);
      m7 = fround(m7 + posedata[b + 7] * w);
      m8 = fround(m8 + posedata[b + 8] * w);
      m9 = fround(m9 + posedata[b + 9] * w);
      m10 = fround(m10 + posedata[b + 10] * w);
      m11 = fround(m11 + posedata[b + 11] * w);
    }

    const x = xyz[v * 3], y = xyz[v * 3 + 1], z = xyz[v * 3 + 2];
    out[v * 3] = m0 * x + m1 * y + m2 * z + m3;
    out[v * 3 + 1] = m4 * x + m5 * y + m6 * z + m7;
    out[v * 3 + 2] = m8 * x + m9 * y + m10 * z + m11;

    if (outnormals === null) continue;

    const nx = normals[v * 3], ny = normals[v * 3 + 1], nz = normals[v * 3 + 2];
    let tx = m0 * nx + m1 * ny + m2 * nz;
    let ty = m4 * nx + m5 * ny + m6 * nz;
    let tz = m8 * nx + m9 * ny + m10 * nz;
    const len = Math.hypot(tx, ty, tz);
    if (len > 0) {
      tx /= len;
      ty /= len;
      tz /= len;
    }

    outnormals[v * 3] = tx;
    outnormals[v * 3 + 1] = ty;
    outnormals[v * 3 + 2] = tz;

    if (lightnormalindices !== null) {
      lightnormalindices[v] = md5NearestNormal(tx, ty, tz);
    }
  }
}

// The index of the Quake vertex normal (anorms.h) closest to a unit vector
export function md5NearestNormal(x: number, y: number, z: number): number {
  let best = 0;
  let bestdot = -Infinity;
  for (let i = 0; i < rAvertexNormals.length; i++) {
    const n = rAvertexNormals[i];
    const d = n[0] * x + n[1] * y + n[2] * z;
    if (d > bestdot) {
      bestdot = d;
      best = i;
    }
  }

  return best;
}
