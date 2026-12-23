/**
 * The data of a skinned (bone-weighted) mesh model, and the small matrix
 * routines the IQM loader (`iqm.ts`) builds it with. An MD5 replacement
 * (`src/render/frontend/md5_mesh.ts`) fills in the same `SkelModel`, so one GPU skinning path
 * draws both.
 *
 * Matrices are 3x4 row-major in flat `Float32Array`s, 12 floats each
 * (Ironwail's `bonepose_t.mat`). This module does not import `three`.
 *
 * Origin: Ironwail Quake/gl_model.c; FTEQW engine/common/com_mesh.c
 *
 * @module
 */

/**
 * One animation of a skeletal model (an IQM's `iqmanim`): frames
 * `firstFrame` to `firstFrame + numFrames - 1` of the model's poses.
 * @see FTEQW engine/common/com_mesh.c iqmanim
 */
export interface SkelAnim {
  name: string;
  firstFrame: number;
  numFrames: number;
  /** Frames per second */
  framerate: number;
  loop: boolean;
  /** The animation's events by time, from the file's `FTE_EVENT` extension */
  events?: SkelEvent[];
}

/**
 * A moment of an animation a program is told of (`processmodelevents`).
 * @see FTEQW engine/common/com_mesh.c iqmext_fte_event
 */
export interface SkelEvent {
  /** Seconds from the animation's start */
  timestamp: number;
  code: number;
  data: string;
}

/**
 * What a model's parser returns: the joints, the poses and the one mesh, with
 * every bind-pose vertex's four strongest weights (Ironwail's `iqmvert_t`).
 * @see Ironwail Quake/gl_model.c iqmvert_t
 */
export interface SkelModel {
  numjoints: number;
  names: string[];
  /** Index of each joint's parent, or -1; a parent precedes its children. */
  parents: Int32Array;
  /** Absolute bind pose of each joint: 12 floats per joint. */
  bindposes: Float32Array;
  numposes: number;
  /**
   * `numposes * numjoints` skin matrices (a pose's absolute joint transform
   * times the inverse bind pose): 12 floats each, so a bind-pose vertex
   * times a weighted sum of them is the posed vertex.
   */
  posedata: Float32Array;
  /**
   * The same poses as each joint's transform relative to its parent: 12
   * floats per joint per pose, which a program's skeleton blends and
   * rebuilds. An IQM has them; an MD5 replacement has no bones to a program.
   */
  relposes?: Float32Array;
  /** The first mesh's material name (an MD5's shader). */
  shader: string;
  /**
   * An IQM's names of the meshes this surface draws (the meshes that share
   * its material); an MD5's meshes have none.
   */
  meshNames?: string[];
  numverts: number;
  numtris: number;
  st: Float32Array;
  xyz: Float32Array;
  normals: Float32Array;
  /** Four joint indexes per vertex */
  idx: Uint16Array;
  /** Four weights per vertex, summing to 1 */
  weight: Float32Array;
  /** Three vertex indexes per triangle, in the winding of an `.mdl`'s */
  indexes: Uint32Array;
  maxinfluences: number;
  /** An IQM's animations; an MD5 has none. */
  anims?: SkelAnim[];
  /**
   * The surfaces after the first, of an .md5mesh (Ironwail draws each mesh as
   * a surface of its own) or of an IQM with several materials: each has its
   * own material and streams, and shares this model's joints and poses.
   */
  extra?: SkelModel[];
}

/** An influence count per vertex, Ironwail's `iqmvert_t` */
export const SKEL_MAX_INFLUENCES = 4;

/**
 * The most joints a skeletal model may have. Ironwail has no limit beyond
 * its buffers; a bone is 3 texels of the skinning texture here.
 */
export const SKEL_MAX_JOINTS = 1024;

const IDENTITY_3X4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;

/** Writes the identity 3x4 at `o` */
export function skelMatrixIdentity(out: Float32Array, o: number): void {
  for (let i = 0; i < 12; i++) out[o + i] = IDENTITY_3X4[i];
}

/**
 * A joint transform from its translation, unit quaternion and scale: the
 * rotation with column j scaled by scale[j], then the translation.
 * @see FTEQW engine/common/com_mesh.c GenMatrixPosQuat4Scale
 */
export function skelMatrixFromTrs(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
  out: Float32Array,
  o: number,
): void {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const xw = qw * x2, yw = qw * y2, zw = qw * z2;

  out[o + 0] = sx * (1.0 - (yy + zz));
  out[o + 4] = sx * (xy + zw);
  out[o + 8] = sx * (xz - yw);

  out[o + 1] = sy * (xy - zw);
  out[o + 5] = sy * (1.0 - (xx + zz));
  out[o + 9] = sy * (yz + xw);

  out[o + 2] = sz * (xz + yw);
  out[o + 6] = sz * (yz - xw);
  out[o + 10] = sz * (1.0 - (xx + yy));

  out[o + 3] = px;
  out[o + 7] = py;
  out[o + 11] = pz;
}

/**
 * out = a * b. `out` may be `a` or `b` only at a different offset.
 * @see WinQuake/mathlib.c R_ConcatTransforms
 */
export function skelMatrixConcat(
  a: Float32Array,
  i: number,
  b: Float32Array,
  j: number,
  out: Float32Array,
  o: number,
): void {
  for (let r = 0; r < 3; r++) {
    const a0 = a[i + r * 4], a1 = a[i + r * 4 + 1], a2 = a[i + r * 4 + 2];
    const a3 = a[i + r * 4 + 3];
    out[o + r * 4] = a0 * b[j] + a1 * b[j + 4] + a2 * b[j + 8];
    out[o + r * 4 + 1] = a0 * b[j + 1] + a1 * b[j + 5] + a2 * b[j + 9];
    out[o + r * 4 + 2] = a0 * b[j + 2] + a1 * b[j + 6] + a2 * b[j + 10];
    out[o + r * 4 + 3] = a0 * b[j + 3] + a1 * b[j + 7] + a2 * b[j + 11] + a3;
  }
}

/**
 * The inverse of an affine 3x4 with any scale. A matrix with no inverse
 * (a zero scale) gives the identity, so a bad file still skins.
 * @see FTEQW engine/common/com_mesh.c Matrix3x4_Invert_Simple
 */
export function skelMatrixInvert(
  m: Float32Array,
  i: number,
  out: Float32Array,
  o: number,
): void {
  const a = m[i], b = m[i + 1], c = m[i + 2];
  const d = m[i + 4], e = m[i + 5], f = m[i + 6];
  const g = m[i + 8], h = m[i + 9], k = m[i + 10];
  const A = e * k - f * h, B = f * g - d * k, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-20) || !Number.isFinite(det)) {
    skelMatrixIdentity(out, o);
    return;
  }

  const r = 1 / det;
  const i00 = A * r, i01 = (c * h - b * k) * r, i02 = (b * f - c * e) * r;
  const i10 = B * r, i11 = (a * k - c * g) * r, i12 = (c * d - a * f) * r;
  const i20 = C * r, i21 = (b * g - a * h) * r, i22 = (a * e - b * d) * r;
  const tx = m[i + 3], ty = m[i + 7], tz = m[i + 11];

  out[o] = i00;
  out[o + 1] = i01;
  out[o + 2] = i02;
  out[o + 3] = -(i00 * tx + i01 * ty + i02 * tz);
  out[o + 4] = i10;
  out[o + 5] = i11;
  out[o + 6] = i12;
  out[o + 7] = -(i10 * tx + i11 * ty + i12 * tz);
  out[o + 8] = i20;
  out[o + 9] = i21;
  out[o + 10] = i22;
  out[o + 11] = -(i20 * tx + i21 * ty + i22 * tz);
}

/**
 * Bind-pose normals for a mesh that has none: each triangle's face normal is
 * added to its corners, with vertices at the same position welded so seams
 * are smooth.
 * @see Ironwail Quake/gl_model.c MD5_ComputeNormals
 */
export function skelComputeNormals(
  xyz: Float32Array,
  indexes: Uint32Array,
  numverts: number,
): Float32Array {
  const weld = new Uint32Array(numverts);
  const normals = new Float32Array(numverts * 3);
  const seen = new Map<string, number>();

  for (let v = 0; v < numverts; v++) {
    const key = xyz[v * 3] + "," + xyz[v * 3 + 1] + "," + xyz[v * 3 + 2];
    const t = seen.get(key);
    if (t === undefined) {
      seen.set(key, v);
      weld[v] = v;
    } else {
      weld[v] = weld[t];
    }
  }

  for (let t = 0; t < indexes.length; t += 3) {
    const i0 = weld[indexes[t]], i1 = weld[indexes[t + 1]];
    const i2 = weld[indexes[t + 2]];
    const d1x = xyz[i1 * 3] - xyz[i0 * 3];
    const d1y = xyz[i1 * 3 + 1] - xyz[i0 * 3 + 1];
    const d1z = xyz[i1 * 3 + 2] - xyz[i0 * 3 + 2];
    const d2x = xyz[i2 * 3] - xyz[i0 * 3];
    const d2y = xyz[i2 * 3 + 1] - xyz[i0 * 3 + 1];
    const d2z = xyz[i2 * 3 + 2] - xyz[i0 * 3 + 2];
    // crossProduct( d2, d1 )
    const nx = d2y * d1z - d2z * d1y;
    const ny = d2z * d1x - d2x * d1z;
    const nz = d2x * d1y - d2y * d1x;
    for (const w of [i0, i1, i2]) {
      normals[w * 3] += nx;
      normals[w * 3 + 1] += ny;
      normals[w * 3 + 2] += nz;
    }
  }

  for (let v = 0; v < numverts; v++) {
    const w = weld[v];
    if (v === w) {
      // a zero vector stays zero
      const len = Math.hypot(
        normals[v * 3],
        normals[v * 3 + 1],
        normals[v * 3 + 2],
      );
      if (len > 0) {
        normals[v * 3] /= len;
        normals[v * 3 + 1] /= len;
        normals[v * 3 + 2] /= len;
      }
    } else {
      normals[v * 3] = normals[w * 3];
      normals[v * 3 + 1] = normals[w * 3 + 1];
      normals[v * 3 + 2] = normals[w * 3 + 2];
    }
  }

  return normals;
}

/**
 * The box around every vertex of every pose, skinned as the GPU does (the
 * weighted matrices applied to the bind-pose position). Non-finite results
 * (a corrupt file's NaNs) are left out; an empty box is all zeros.
 */
export function skelCalcBounds(
  skel: SkelModel,
  mins: Float32Array,
  maxs: Float32Array,
): void {
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  const nj = skel.numjoints;
  const pd = skel.posedata;
  const surfaces = skel.extra === undefined ? [skel] : [skel, ...skel.extra];
  for (let p = 0; p < skel.numposes; p++) {
    const base = p * nj * 12;
    for (const surface of surfaces) {
      for (let v = 0; v < surface.numverts; v++) {
        let m0 = 0, m1 = 0, m2 = 0, m3 = 0, m4 = 0, m5 = 0;
        let m6 = 0, m7 = 0, m8 = 0, m9 = 0, m10 = 0, m11 = 0;
        for (let k = 0; k < SKEL_MAX_INFLUENCES; k++) {
          const w = surface.weight[v * SKEL_MAX_INFLUENCES + k];
          if (w === 0) continue;
          const b = base + surface.idx[v * SKEL_MAX_INFLUENCES + k] * 12;
          m0 += pd[b] * w;
          m1 += pd[b + 1] * w;
          m2 += pd[b + 2] * w;
          m3 += pd[b + 3] * w;
          m4 += pd[b + 4] * w;
          m5 += pd[b + 5] * w;
          m6 += pd[b + 6] * w;
          m7 += pd[b + 7] * w;
          m8 += pd[b + 8] * w;
          m9 += pd[b + 9] * w;
          m10 += pd[b + 10] * w;
          m11 += pd[b + 11] * w;
        }

        const x = surface.xyz[v * 3], y = surface.xyz[v * 3 + 1];
        const z = surface.xyz[v * 3 + 2];
        const px = m0 * x + m1 * y + m2 * z + m3;
        const py = m4 * x + m5 * y + m6 * z + m7;
        const pz = m8 * x + m9 * y + m10 * z + m11;
        if (
          Number.isFinite(px) === false || Number.isFinite(py) === false ||
          Number.isFinite(pz) === false
        ) {
          continue;
        }
        if (px < minx) minx = px;
        if (px > maxx) maxx = px;
        if (py < miny) miny = py;
        if (py > maxy) maxy = py;
        if (pz < minz) minz = pz;
        if (pz > maxz) maxz = pz;
      }
    }
  }

  if (minx > maxx) {
    mins[0] = mins[1] = mins[2] = 0;
    maxs[0] = maxs[1] = maxs[2] = 0;
    return;
  }

  mins[0] = minx;
  mins[1] = miny;
  mins[2] = minz;
  maxs[0] = maxx;
  maxs[1] = maxy;
  maxs[2] = maxz;
}

/** What a model's frames are, for choosing the pose a frame and time are at */
export interface SkelFrames {
  numframes: number;
  numposes: number;
  frames:
    | readonly {
      firstpose: number;
      numposes: number;
      interval: number;
      loop: boolean;
    }[]
    | null;
}

/**
 * The pose a frame is at after `time` seconds (a framegroup's `interval` a
 * pose). A frame group repeats; a non-looping one holds its last pose. An
 * unknown frame is frame 0.
 * @see FTEQW engine/common/com_mesh.c Alias_BuildSkelLerps
 */
export function skelExplicitPose(
  hdr: SkelFrames,
  frame: number,
  time: number,
): number {
  if (frame >= hdr.numframes || frame < 0) frame = 0;
  const info = hdr.frames !== null ? hdr.frames[frame] : undefined;
  if (info === undefined) return frame;
  let pose = info.firstpose;
  if (info.numposes > 1 && info.interval > 0) {
    const n = Math.trunc(time / info.interval);
    if (info.loop) {
      pose += (n >>> 0) % info.numposes;
    } else {
      pose += n > 0 ? Math.min(n, info.numposes - 1) : 0;
    }
  }
  return pose < hdr.numposes ? pose : 0;
}

/** Two frames of a model, the time in each, and the blend towards the second */
export class SkelFrameGroup {
  frame1 = 0;
  frame2 = 0;
  lerp = 0;
  time1 = 0;
  time2 = 0;
}

/**
 * An entity's frames: `base` for the bones before `endbone`, `reg` for the
 * rest (`basebone` of FTE_CSQC_BASEFRAME, less 1).
 * @see FTEQW engine/common/com_mesh.c framestate_t
 */
export class SkelFrameState {
  endbone = 0;
  base = new SkelFrameGroup();
  reg = new SkelFrameGroup();
}

function skelBlendRange(
  skel: SkelModel,
  frames: SkelFrames,
  group: SkelFrameGroup,
  lo: number,
  hi: number,
  out: Float32Array,
): void {
  const rel = skel.relposes!; // the caller checked
  const nj = skel.numjoints;
  const p1 = skelExplicitPose(frames, group.frame1, group.time1);
  const p2 = skelExplicitPose(frames, group.frame2, group.time2);
  const f = group.lerp > 0 ? (group.lerp < 1 ? group.lerp : 1) : 0;
  const o1 = p1 * nj * 12, o2 = p2 * nj * 12;
  for (let b = lo; b < hi; b++) {
    const o = b * 12;
    for (let k = 0; k < 12; k++) {
      out[o + k] = f === 0 ?
        rel[o1 + o + k] :
        rel[o1 + o + k] * (1 - f) + rel[o2 + o + k] * f;
    }
  }
}

/**
 * The matrices, relative to each parent, of the bones `first` to `last - 1`
 * in a frame state, written to `out` at 12 floats a bone. False when the model
 * has no relative poses.
 * @see FTEQW engine/common/com_mesh.c Mod_GetBoneRelations
 */
export function skelBoneRelations(
  skel: SkelModel,
  frames: SkelFrames,
  fs: SkelFrameState,
  first: number,
  last: number,
  out: Float32Array,
): boolean {
  if (skel.relposes === undefined) return false;
  const nj = skel.numjoints;
  if (last > nj) last = nj;
  if (first < 0) first = 0;
  const end = fs.endbone < nj ? fs.endbone : nj;
  if (first < end) {
    skelBlendRange(skel, frames, fs.base, first, Math.min(last, end), out);
  }
  if (last > end) {
    skelBlendRange(skel, frames, fs.reg, Math.max(first, end), last, out);
  }
  return true;
}

const inverseBinds = new WeakMap<SkelModel, Float32Array>();
const skinScratch = new Float32Array(12);

/** The inverse of each joint's bind pose, made on first use */
export function skelInverseBind(skel: SkelModel): Float32Array {
  let inverse = inverseBinds.get(skel);
  if (inverse === undefined) {
    inverse = new Float32Array(skel.numjoints * 12);
    for (let j = 0; j < skel.numjoints; j++) {
      skelMatrixInvert(skel.bindposes, j * 12, inverse, j * 12);
    }
    inverseBinds.set(skel, inverse);
  }
  return inverse;
}

/**
 * The skin matrices (absolute joint transform times inverse bind pose) of a
 * program's bones: `count` matrices, relative to the parents or absolute.
 * Joints past `count` are left at their bind pose. `out` holds
 * `numjoints * 12` floats and may not be `bones`.
 */
export function skelBonesToSkin(
  skel: SkelModel,
  bones: Float32Array,
  count: number,
  absolute: boolean,
  out: Float32Array,
): void {
  const nj = skel.numjoints;
  const n = count < nj ? count : nj;
  const inverse = skelInverseBind(skel);
  for (let i = 0; i < n; i++) {
    const parent = skel.parents[i];
    if (absolute === false && parent >= 0 && parent < i) {
      skelMatrixConcat(out, parent * 12, bones, i * 12, out, i * 12);
    } else {
      for (let k = 0; k < 12; k++) out[i * 12 + k] = bones[i * 12 + k];
    }
  }
  for (let i = 0; i < n; i++) {
    skelMatrixConcat(out, i * 12, inverse, i * 12, skinScratch, 0);
    for (let k = 0; k < 12; k++) out[i * 12 + k] = skinScratch[k];
  }
  for (let i = n; i < nj; i++) skelMatrixIdentity(out, i * 12);
}
