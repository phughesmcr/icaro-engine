// Origin: Ironwail Quake/gl_model.c; Ironwail Quake/r_alias.c
// MD5 models, for compat with the rerelease and not doom3: MD5_*, MD5Anim_*,
// modLoadMD5Skins, modLoadMD5MeshModel, and the streams a skeletal model (an
// MD5 or an IQM) is drawn from, given to the backend with
// SceneResources.createAliasMesh (skelMakeMesh). No three.js: the backend's
// half is skeleton_draw.ts.
//
// Not in WinQuake. The 2021 rerelease ships an .md5mesh and .md5anim beside
// most .mdl files; Ironwail draws those instead when r_enhancedmodels is on.
// alias.ts modLoadMD5Replacement decides when and calls in here.
//
// Deliberate deviations from Ironwail, all in how the model is drawn rather
// than what is drawn:
// - Ironwail blends the two poses' bone matrices in the vertex shader from a
//   buffer of every pose; here the poses are a float texture (skeleton_draw.ts),
//   which the shader (materials/alias.ts AliasMaterial, skinned) blends the
//   same way, so r_lerpmodels, .lit tint, entity alpha, fog, the colormap
//   and shadows work as for an .mdl. The shadow (glDrawAliasShadow) and the
//   culling sphere still skin on the CPU, once per pose (md5SkinPose).
// - Ironwail keeps the four strongest weights of each vertex as bytes (n/255);
//   the four are picked and renormalised the same way here, as floats.
// - Meshes after the first are each a table row of their own (instances.ts),
//   with the first's pose and transform, where Ironwail draws them as
//   surfaces of one. Each casts its own shadow, and the mirror's body and
//   the gun's mirror image take every row.
// - An image skin (not an .lmp) loads as an .mdl's external skin does, so
//   it appears when it has been fetched and decoded.

import { conDPrintf, conPrintf } from "../../console/print.ts";
import { comFindFile } from "../../fs/game_files.ts";
import { imageFindExternal } from "../../fs/image.ts";
import { vid } from "../../platform/vid_state.ts";
import {
  AliasHdr,
  MAliasFrameDesc,
  MAX_SKINS,
} from "../../sim/model/types_alias.ts";
import { MF_HOLEY } from "../../sim/model/types.ts";
import {
  glLoadTexture,
  modLoadExternalSkinHook,
} from "../../sim/model/known.ts";
import type { Model } from "../../sim/model/types.ts";
import type { SkelModel } from "../../sim/model/skeleton.ts";
import type { SceneResources } from "../../platform/ports/scene_port.ts";
import { MD5_MAXINFLUENCES, md5SkinPose } from "../shared/skel_pose.ts";

/**
 * What md5ParseModel returns: the joints, the poses and the one mesh, with
 * every bind-pose vertex's four strongest weights (Ironwail's iqmvert_t). The
 * same shape an IQM loads into (src/sim/model/skeleton.ts).
 */
export type MD5Model = SkelModel;

/** md5NewParser: the text and the tokenizer's position in it. */
interface MD5Parser {
  data: string;
  pos: number;
  token: string;
  fname: string;
}

/** The mesh md5ParseModel fills in; the last four are set when baked. */
interface MD5Mesh {
  numverts: number;
  st: Float32Array;
  firstweight: Float64Array;
  count: Float64Array;
  indexes: Uint32Array;
  xyz: Float32Array;
  normals: Float32Array;
  idx: Uint16Array;
  weight: Float32Array;
  maxinfluences: number;
}

/** md5animBegin's result: the header, and the poses once md5animLoad ran. */
interface MD5AnimContext {
  parser: MD5Parser | null;
  numposes: number;
  numjoints: number;
  posedata: Float32Array | null;
}

// Tokenizer
//
// comParse over the file text: the same tokens (whitespace and // and /* *\/
// comments skipped, quoted strings, and { } ( ) ' as single characters), but
// it walks an index instead of returning the rest of the text, since an
// .md5anim is a few hundred kilobytes of numbers.

function md5IsSingleChar(c: number): boolean {
  return c === 123 || c === 125 || c === 40 || c === 41 || c === 39; // { } ( ) '
}

function md5NewParser(data: string, fname: string): MD5Parser {
  return { data: data, pos: 0, token: "", fname: fname };
}

// comParse: the next token into p.token; false (and '') at the end
function md5Parse(p: MD5Parser): boolean {
  const data = p.data;
  const len = data.length;
  let pos = p.pos;
  p.token = "";

  while (true) {
    while (pos < len && data.charCodeAt(pos) <= 32) {
      pos++;
    }
    if (pos >= len) {
      p.pos = len;
      return false;
    }

    const c = data.charCodeAt(pos);
    if (c === 47 && data.charCodeAt(pos + 1) === 47) { // //
      while (pos < len && data.charCodeAt(pos) !== 10) {
        pos++;
      }
      continue;
    }

    if (c === 47 && data.charCodeAt(pos + 1) === 42) { // /*
      pos += 2;
      while (
        pos < len &&
        !(data.charCodeAt(pos) === 42 && data.charCodeAt(pos + 1) === 47)
      ) {
        pos++;
      }
      if (pos < len) {
        pos += 2;
      }
      continue;
    }

    break;
  }

  const c = data.charCodeAt(pos);
  if (c === 34) { // quoted string
    const end = data.indexOf('"', pos + 1);
    p.token = end === -1 ?
      data.substring(pos + 1) :
      data.substring(pos + 1, end);
    p.pos = end === -1 ? len : end + 1;
    return true;
  }

  if (md5IsSingleChar(c)) {
    p.token = data.charAt(pos);
    p.pos = pos + 1;
    return true;
  }

  const start = pos;
  while (
    pos < len && data.charCodeAt(pos) > 32 &&
    !md5IsSingleChar(data.charCodeAt(pos))
  ) {
    pos++;
  }
  p.token = data.substring(start, pos);
  p.pos = pos;
  return true;
}

/** The most floats of bone matrices an .md5anim may ask for; the same as an IQM's. */
const MD5_MAX_POSE_FLOATS = 1 << 22;

// MD5ERROR: Ironwail prints a warning and fails the load; the caller
// catches this and draws the .mdl
function md5Error(msg: string): never {
  throw new Error(msg);
}

// MD5EXPECT
function md5Expect(p: MD5Parser, s: string): void {
  if (p.token !== s) {
    md5Error(
      "Mod_LoadMD5MeshModel(" + p.fname + '): expected "' + s + '", found "' +
        p.token + '"',
    );
  }
  md5Parse(p);
}

// MD5CHECK
function md5Check(p: MD5Parser, s: string): boolean {
  if (p.token !== s) {
    return false;
  }
  md5Parse(p);
  return true;
}

// MD5UINT: strtoull, so a negative number is huge and fails the bounds
// checks; junk is 0
function md5UInt(p: MD5Parser): number {
  const i = parseInt(p.token, 10);
  md5Parse(p);
  if (Number.isNaN(i)) return 0;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/**
 * Not in Ironwail, which lets the allocation fail: an MD5UINT count of things
 * each written as at least `tokens` tokens. A count the text is too short to
 * hold is an error before the arrays it sizes are allocated.
 */
function md5Count(p: MD5Parser, what: string, tokens: number): number {
  const n = md5UInt(p);
  if (n * tokens > p.data.length) {
    md5Error(p.fname + " has a bad " + what + " count (" + n + ")");
  }
  return n;
}

// MD5SINT: strtol
function md5SInt(p: MD5Parser): number {
  const i = parseInt(p.token, 10);
  md5Parse(p);
  return Number.isNaN(i) ? 0 : i;
}

// MD5FLOAT: strtod
function md5Float(p: MD5Parser): number {
  const f = parseFloat(p.token);
  md5Parse(p);
  return Number.isNaN(f) ? 0 : f;
}

// 3x4 row-major matrices (Ironwail bonepose_t.mat), flat with an offset

// GenMatrixPosQuat4Scale, with a scale of 1 (all Ironwail passes for MD5)
function genMatrixPosQuat4(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  out: Float32Array,
  o: number,
): void {
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;

  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const xw = qw * x2, yw = qw * y2, zw = qw * z2;

  out[o + 0] = 1.0 - (yy + zz);
  out[o + 4] = xy + zw;
  out[o + 8] = xz - yw;

  out[o + 1] = xy - zw;
  out[o + 5] = 1.0 - (xx + zz);
  out[o + 9] = yz + xw;

  out[o + 2] = xz + yw;
  out[o + 6] = yz - xw;
  out[o + 10] = 1.0 - (xx + yy);

  out[o + 3] = px;
  out[o + 7] = py;
  out[o + 11] = pz;
}

// matrix3x4InvertSimple: rotation and uniform scale only
/** @see Ironwail Quake/gl_model.c Matrix3x4_Invert_Simple */
function matrix3x4InvertSimple(
  in1: Float32Array,
  i: number,
  out: Float32Array,
  o: number,
): void {
  const scale = 1.0 /
    (in1[i + 0] * in1[i + 0] + in1[i + 1] * in1[i + 1] +
      in1[i + 2] * in1[i + 2]);

  out[o + 0] = in1[i + 0] * scale;
  out[o + 1] = in1[i + 4] * scale;
  out[o + 2] = in1[i + 8] * scale;
  out[o + 4] = in1[i + 1] * scale;
  out[o + 5] = in1[i + 5] * scale;
  out[o + 6] = in1[i + 9] * scale;
  out[o + 8] = in1[i + 2] * scale;
  out[o + 9] = in1[i + 6] * scale;
  out[o + 10] = in1[i + 10] * scale;

  out[o + 3] = -(in1[i + 3] * out[o + 0] + in1[i + 7] * out[o + 1] +
    in1[i + 11] * out[o + 2]);
  out[o + 7] = -(in1[i + 3] * out[o + 4] + in1[i + 7] * out[o + 5] +
    in1[i + 11] * out[o + 6]);
  out[o + 11] = -(in1[i + 3] * out[o + 8] + in1[i + 7] * out[o + 9] +
    in1[i + 11] * out[o + 10]);
}

/**
 * out = in1 * in2
 * @see WinQuake/mathlib.c R_ConcatTransforms
 */
function rConcatTransforms(
  a: Float32Array,
  i: number,
  b: Float32Array,
  j: number,
  out: Float32Array,
  o: number,
): void {
  for (let r = 0; r < 3; r++) {
    const a0 = a[i + r * 4],
      a1 = a[i + r * 4 + 1],
      a2 = a[i + r * 4 + 2],
      a3 = a[i + r * 4 + 3];
    out[o + r * 4] = a0 * b[j] + a1 * b[j + 4] + a2 * b[j + 8];
    out[o + r * 4 + 1] = a0 * b[j + 1] + a1 * b[j + 5] + a2 * b[j + 9];
    out[o + r * 4 + 2] = a0 * b[j + 2] + a1 * b[j + 6] + a2 * b[j + 10];
    out[o + r * 4 + 3] = a0 * b[j + 3] + a1 * b[j + 7] + a2 * b[j + 11] + a3;
  }
}

// The w of a unit quaternion stored as x y z: Ironwail's exporter
// convention is a negative w
function md5QuatW(qx: number, qy: number, qz: number): number {
  let w = 1 - (qx * qx + qy * qy + qz * qz);
  if (w < 0) {
    w = 0; //we have no imagination.
  }
  return -Math.sqrt(w);
}

/**
 * Bind-pose position of each vertex from its weights, and its four strongest
 * bone influences, renormalised.
 * @see Ironwail Quake/gl_model.c MD5_BakeInfluences
 */
function md5BakeInfluences(
  fname: string,
  bindposes: Float32Array,
  mesh: MD5Mesh,
  wbone: Uint32Array,
  wpos: Float32Array,
  numweights: number,
): void {
  const numverts = mesh.numverts;
  const xyz = new Float32Array(numverts * 3);
  const idx = new Uint16Array(numverts * MD5_MAXINFLUENCES);
  const weight = new Float32Array(numverts * MD5_MAXINFLUENCES);
  const weights = new Float32Array(MD5_MAXINFLUENCES);
  let maxinfluences = 0;

  for (let v = 0; v < numverts; v++) {
    weights.fill(0);
    const vi = v * MD5_MAXINFLUENCES;
    const first = mesh.firstweight[v];
    const count = mesh.count[v];

    if (first + count > numweights) {
      md5Error(fname + ": weight index out of bounds");
    }
    if (maxinfluences < count) {
      maxinfluences = count;
    }

    let x = 0, y = 0, z = 0;
    for (let i = 0; i < count; i++) {
      const w = first + i;
      const m = wbone[w] * 12;
      const wx = wpos[w * 4],
        wy = wpos[w * 4 + 1],
        wz = wpos[w * 4 + 2],
        ww = wpos[w * 4 + 3];
      // Matrix3x4_RM_Transform4: the weight is the w of the offset
      x += bindposes[m] * wx + bindposes[m + 1] * wy + bindposes[m + 2] * wz +
        bindposes[m + 3] * ww;
      y += bindposes[m + 4] * wx + bindposes[m + 5] * wy +
        bindposes[m + 6] * wz + bindposes[m + 7] * ww;
      z += bindposes[m + 8] * wx + bindposes[m + 9] * wy +
        bindposes[m + 10] * wz + bindposes[m + 11] * ww;

      if (i < MD5_MAXINFLUENCES) {
        weights[i] = ww;
        idx[vi + i] = wbone[w];
      } else {
        //obnoxious code to find the lowest of the current possible bone indexes.
        let lowidx = 0;
        for (let k = 1; k < MD5_MAXINFLUENCES; k++) {
          if (weights[k] < weights[lowidx]) {
            lowidx = k;
          }
        }
        if (weights[lowidx] < ww) {
          //found a lower/unset weight, replace it.
          weights[lowidx] = ww;
          idx[vi + lowidx] = wbone[w];
        }
      }
    }

    xyz[v * 3] = x;
    xyz[v * 3 + 1] = y;
    xyz[v * 3 + 2] = z;

    //normalize in case we dropped some weights.
    const scale = weights[0] + weights[1] + weights[2] + weights[3];
    if (scale > 0) {
      for (let k = 0; k < MD5_MAXINFLUENCES; k++) {
        weight[vi + k] = weights[k] / scale;
      }
    } else {
      //something bad...
      weight[vi] = 1;
    }
  }

  mesh.xyz = xyz;
  mesh.idx = idx;
  mesh.weight = weight;
  mesh.maxinfluences = maxinfluences;
}

/**
 * Bind-pose normals, which the format lacks: each triangle's face normal is
 * added to its corners, with vertices at the same position welded so seams
 * are smooth.
 * @see Ironwail Quake/gl_model.c MD5_ComputeNormals
 */
function md5ComputeNormals(mesh: MD5Mesh): void {
  const numverts = mesh.numverts;
  const xyz = mesh.xyz;
  const indexes = mesh.indexes;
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
    const i0 = weld[indexes[t]],
      i1 = weld[indexes[t + 1]],
      i2 = weld[indexes[t + 2]];
    const d1x = xyz[i1 * 3] - xyz[i0 * 3],
      d1y = xyz[i1 * 3 + 1] - xyz[i0 * 3 + 1],
      d1z = xyz[i1 * 3 + 2] - xyz[i0 * 3 + 2];
    const d2x = xyz[i2 * 3] - xyz[i0 * 3],
      d2y = xyz[i2 * 3 + 1] - xyz[i0 * 3 + 1],
      d2z = xyz[i2 * 3 + 2] - xyz[i0 * 3 + 2];
    // crossProduct( d2, d1 )
    const nx = d2y * d1z - d2z * d1y;
    const ny = d2z * d1x - d2x * d1z;
    const nz = d2x * d1y - d2y * d1x;
    normals[i0 * 3] += nx;
    normals[i0 * 3 + 1] += ny;
    normals[i0 * 3 + 2] += nz;
    normals[i1 * 3] += nx;
    normals[i1 * 3 + 1] += ny;
    normals[i1 * 3 + 2] += nz;
    normals[i2 * 3] += nx;
    normals[i2 * 3 + 1] += ny;
    normals[i2 * 3 + 2] += nz;
  }

  for (let v = 0; v < numverts; v++) {
    const w = weld[v];
    if (v === w) {
      // vectorNormalize: a zero vector stays zero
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

  mesh.normals = normals;
}

/**
 * The .md5anim header, up to its frame rate. Its poses are read by
 * md5animLoad once the mesh's joints are known. A missing file gives no
 * poses, which fails the load.
 * @see Ironwail Quake/gl_model.c MD5Anim_Begin
 */
function md5animBegin(fname: string, text: string | null): MD5AnimContext {
  const ctx: MD5AnimContext = {
    parser: null,
    numposes: 0,
    numjoints: 0,
    posedata: null,
  };
  if (text === null) {
    return ctx;
  }

  const p = md5NewParser(text, fname);
  md5Parse(p);
  md5Expect(p, "MD5Version");
  md5Expect(p, "10");
  if (md5Check(p, "commandline")) md5Parse(p);
  md5Expect(p, "numFrames");
  ctx.numposes = md5Count(p, "frame", 4); // frame i { }
  md5Expect(p, "numJoints");
  ctx.numjoints = md5Count(p, "joint", 4); // name parent flags offset
  md5Expect(p, "frameRate"); /*irrelevant here*/

  if (ctx.numposes <= 0) {
    md5Error(fname + " has no poses");
  }

  ctx.parser = p;
  return ctx;
}

/**
 * Every frame's bone matrices, each the joint's absolute pose times the
 * inverse of its bind pose: what moves a bind-pose vertex into that frame.
 * Like Ironwail, components a joint's flags leave out are 0, not the
 * baseframe's (the rerelease animates all six of every joint), and a frame
 * the file leaves out keeps zero matrices.
 * @see Ironwail Quake/gl_model.c MD5Anim_Load
 */
function md5animLoad(
  ctx: MD5AnimContext,
  names: string[],
  parents: Int32Array,
  inverse: Float32Array,
): void {
  const p = ctx.parser!; // md5ParseModel checked numposes, so Begin set it
  const fname = p.fname;
  const numjoints = names.length;

  if (md5Parse(p) === false) {
    md5Error(fname + " ends after its header");
  }

  md5Expect(p, "numAnimatedComponents");
  const rawcount = md5Count(p, "component", 1);

  if (ctx.numjoints !== numjoints) {
    md5Error(
      fname + " has incorrect bone count (expected " + numjoints + ", found " +
        ctx.numjoints + ")",
    );
  }

  // Not in Ironwail: a limit on the poses, as IQM has (iqm.ts), so a damaged
  // file can't ask for gigabytes
  if (numjoints * ctx.numposes * 12 > MD5_MAX_POSE_FLOATS) {
    md5Error(
      fname + " has too many poses (" + ctx.numposes + " of " + numjoints +
        " bones)",
    );
  }

  const raw = new Float32Array(rawcount + 6);
  const flags = new Uint8Array(numjoints);
  const offset = new Uint32Array(numjoints);
  const posedata = new Float32Array(numjoints * ctx.numposes * 12);
  const frameposes = new Float32Array(numjoints * 12);
  const local = new Float32Array(12);

  md5Expect(p, "hierarchy");
  md5Expect(p, "{");
  for (let j = 0; j < numjoints; j++) {
    //validate stuff
    if (names[j] !== p.token) {
      md5Error(fname + ": bone " + names[j] + " was renamed");
    }
    md5Parse(p);
    if (parents[j] !== md5SInt(p)) {
      md5Error(fname + ": bone " + names[j] + " has wrong parent");
    }
    //new info
    const f = md5UInt(p);
    if (f > 63) { // f & ~63
      md5Error(fname + ": bone " + names[j] + " has unsupported flags");
    }
    flags[j] = f;
    const o = md5UInt(p);
    if (o > rawcount + 6) {
      md5Error(fname + ": bone " + names[j] + " has bad offset");
    }
    offset[j] = o;
  }

  md5Expect(p, "}");
  md5Expect(p, "bounds");
  md5Expect(p, "{");
  while (md5Check(p, "(")) {
    md5Parse(p);
    md5Parse(p);
    md5Parse(p);
    md5Expect(p, ")");

    md5Expect(p, "(");
    md5Parse(p);
    md5Parse(p);
    md5Parse(p);
    md5Expect(p, ")");
  }

  md5Expect(p, "}");

  md5Expect(p, "baseframe");
  md5Expect(p, "{");
  while (md5Check(p, "(")) {
    md5Parse(p);
    md5Parse(p);
    md5Parse(p);
    md5Expect(p, ")");

    md5Expect(p, "(");
    md5Parse(p);
    md5Parse(p);
    md5Parse(p);
    md5Expect(p, ")");
  }

  md5Expect(p, "}");

  while (md5Check(p, "frame")) {
    const idx = md5UInt(p);
    if (idx >= ctx.numposes) {
      md5Error(
        fname + ": invalid pose index " + idx + " (max=" + ctx.numposes + ")",
      );
    }
    md5Expect(p, "{");
    for (let j = 0; j < rawcount; j++) {
      raw[j] = md5Float(p);
    }
    md5Expect(p, "}");

    //okay, we have our raw info, unpack the actual bone info.
    for (let j = 0; j < numjoints; j++) {
      let r = offset[j];
      const f = flags[j];
      // an offset near the end can run past raw: C reads past the
      // allocation, here it reads 0
      const px = (f & 1) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;
      const py = (f & 2) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;
      const pz = (f & 4) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;
      const qx = (f & 8) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;
      const qy = (f & 16) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;
      const qz = (f & 32) !== 0 ? (r < raw.length ? raw[r++] : 0) : 0;

      genMatrixPosQuat4(
        px,
        py,
        pz,
        qx,
        qy,
        qz,
        md5QuatW(qx, qy, qz),
        local,
        0,
      );

      if (parents[j] < 0) {
        frameposes.set(local, j * 12);
      } else {
        rConcatTransforms(
          frameposes,
          parents[j] * 12,
          local,
          0,
          frameposes,
          j * 12,
        );
      }
    }

    for (let j = 0; j < numjoints; j++) {
      rConcatTransforms(
        frameposes,
        j * 12,
        inverse,
        j * 12,
        posedata,
        (idx * numjoints + j) * 12,
      );
    }
  }

  ctx.posedata = posedata;
}

/**
 * The joints, poses and mesh of an .md5mesh and its .md5anim, in the order
 * Ironwail's Mod_LoadMD5MeshModel reads them. Throws on a bad file. Not in
 * the C as a separate step: it has no textures or GPU state, so tests can
 * call it.
 */
export function md5ParseModel(
  fname: string,
  meshText: string,
  animText: string | null,
): MD5Model {
  const p = md5NewParser(meshText, fname);
  md5Parse(p);

  md5Expect(p, "MD5Version");
  md5Expect(p, "10");
  if (md5Check(p, "commandline")) md5Parse(p);
  md5Expect(p, "numJoints");
  const numjoints = md5Count(p, "joint", 11); // name parent ( x y z ) ( x y z )
  md5Expect(p, "numMeshes");
  const nummeshes = md5UInt(p);

  if (numjoints <= 0) {
    md5Error(fname + " has no bones");
  }
  if (nummeshes <= 0) {
    md5Error(fname + " has no meshes");
  }

  if (p.token !== "joints") {
    md5Error("Mod_LoadMD5MeshModel(" + fname + '): Expected "joints"');
  }
  const anim = md5animBegin(
    comStripMD5Extension(fname) + ".md5anim",
    animText,
  );
  if (anim.numposes <= 0) {
    md5Error(fname + " has no poses");
  }
  md5Parse(p);

  const names: string[] = [];
  const parents = new Int32Array(numjoints);
  const bindposes = new Float32Array(numjoints * 12);
  const inverse = new Float32Array(numjoints * 12);

  md5Expect(p, "{");
  for (let j = 0; j < numjoints; j++) {
    names[j] = p.token;
    md5Parse(p);
    parents[j] = md5SInt(p);
    if (parents[j] < -1 || parents[j] >= numjoints) {
      md5Error(
        fname + ": bone index " + parents[j] + " out of bounds (max=" +
          numjoints + ")",
      );
    }
    md5Expect(p, "(");
    const px = md5Float(p);
    const py = md5Float(p);
    const pz = md5Float(p);
    md5Expect(p, ")");
    md5Expect(p, "(");
    const qx = md5Float(p);
    const qy = md5Float(p);
    const qz = md5Float(p);
    md5Expect(p, ")");

    genMatrixPosQuat4(
      px,
      py,
      pz,
      qx,
      qy,
      qz,
      md5QuatW(qx, qy, qz),
      bindposes,
      j * 12,
    );
    matrix3x4InvertSimple(bindposes, j * 12, inverse, j * 12); //absolute, so we can just invert now.
  }

  // md5Parse moved the token on from "joints", which narrowed it above
  if ((p.token as string) !== "}") {
    md5Error("Mod_LoadMD5MeshModel(" + fname + '): Expected "}"');
  }
  md5animLoad(anim, names, parents, inverse);
  md5Parse(p);

  const meshes: MD5SurfaceMesh[] = [];
  for (let m = 0; m < nummeshes; m++) {
    meshes.push(md5ParseMesh(p, fname, numjoints, bindposes));
  }
  const first = meshes[0];

  const model: MD5Model = {
    numjoints: numjoints,
    names: names,
    parents: parents,
    bindposes: bindposes,
    numposes: anim.numposes,
    posedata: anim.posedata!, // md5animLoad above set it
    ...md5Streams(first),
  };
  if (nummeshes > 1) {
    // the skeleton and poses are shared; each mesh has its own streams
    model.extra = meshes.slice(1).map((m) => ({
      numjoints: numjoints,
      names: names,
      parents: parents,
      bindposes: bindposes,
      numposes: anim.numposes,
      posedata: anim.posedata!,
      ...md5Streams(m),
    }));
  }
  return model;
}

/** One mesh of an .md5mesh, baked */
interface MD5SurfaceMesh {
  shader: string;
  mesh: MD5Mesh;
  numtris: number;
}

// The per-mesh fields of a SkelModel
function md5Streams(m: MD5SurfaceMesh) {
  return {
    shader: m.shader,
    numverts: m.mesh.numverts,
    numtris: m.numtris,
    st: m.mesh.st,
    xyz: m.mesh.xyz,
    normals: m.mesh.normals,
    idx: m.mesh.idx,
    weight: m.mesh.weight,
    indexes: m.mesh.indexes,
    maxinfluences: m.mesh.maxinfluences,
  };
}

// One `mesh { ... }` block, with its vertices' weights baked
function md5ParseMesh(
  p: MD5Parser,
  fname: string,
  numjoints: number,
  bindposes: Float32Array,
): MD5SurfaceMesh {
  md5Expect(p, "mesh");
  md5Expect(p, "{");

  md5Expect(p, "shader");
  const shader = p.token;
  md5Parse(p);

  md5Expect(p, "numverts");
  const numverts = md5Count(p, "vertex", 8); // vert i ( s t ) w c
  const mesh: MD5Mesh = {
    numverts: numverts,
    st: new Float32Array(numverts * 2),
    firstweight: new Float64Array(numverts),
    count: new Float64Array(numverts),
    indexes: new Uint32Array(0),
    xyz: new Float32Array(0),
    normals: new Float32Array(0),
    idx: new Uint16Array(0),
    weight: new Float32Array(0),
    maxinfluences: 0,
  };

  while (md5Check(p, "vert")) {
    const idx = md5UInt(p);
    if (idx >= numverts) {
      md5Error(
        fname + ": vertex index " + idx + " out of bounds (max=" + numverts +
          ")",
      );
    }
    md5Expect(p, "(");
    mesh.st[idx * 2] = md5Float(p);
    mesh.st[idx * 2 + 1] = md5Float(p);
    md5Expect(p, ")");
    mesh.firstweight[idx] = md5UInt(p);
    mesh.count[idx] = md5UInt(p);
  }

  md5Expect(p, "numtris");
  const numtris = md5Count(p, "triangle", 5); // tri i a b c
  mesh.indexes = new Uint32Array(numtris * 3);
  while (md5Check(p, "tri")) {
    const idx = md5UInt(p);
    if (idx >= numtris) {
      md5Error(
        fname + ": triangle index " + idx + " out of bounds (max=" + numtris +
          ")",
      );
    }
    for (let j = 0; j < 3; j++) {
      const t = md5UInt(p);
      if (t >= numverts) {
        md5Error(
          fname + ": vertex index " + t + " out of bounds (max=" + numverts +
            ")",
        );
      }
      mesh.indexes[idx * 3 + j] = t;
    }
  }

  //md5 is a gpu-unfriendly interchange format. :(
  md5Expect(p, "numweights");
  const numweights = md5Count(p, "weight", 9); // weight i b w ( x y z )
  const wbone = new Uint32Array(numweights);
  const wpos = new Float32Array(numweights * 4);
  while (md5Check(p, "weight")) {
    const idx = md5UInt(p);
    if (idx >= numweights) {
      md5Error(
        fname + ": weight index " + idx + " out of bounds (max=" + numweights +
          ")",
      );
    }

    const bone = md5UInt(p);
    if (bone >= numjoints) {
      md5Error(
        fname + ": bone index " + bone + " out of bounds (max=" + numjoints +
          ")",
      );
    }
    wbone[idx] = bone;
    const w = md5Float(p);
    wpos[idx * 4 + 3] = w;
    md5Expect(p, "(");
    wpos[idx * 4] = md5Float(p) * w;
    wpos[idx * 4 + 1] = md5Float(p) * w;
    wpos[idx * 4 + 2] = md5Float(p) * w;
    md5Expect(p, ")");
  }

  //so make it gpu-friendly.
  md5BakeInfluences(fname, bindposes, mesh, wbone, wpos, numweights);
  //and now make up the normals that the format lacks.
  md5ComputeNormals(mesh);

  md5Expect(p, "}");

  return { shader: shader, mesh: mesh, numtris: numtris };
}

// comStripExtension for the names above (path.ts has one; this keeps
// the parser free of the console)
function comStripMD5Extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > name.lastIndexOf("/") ? name.substring(0, dot) : name;
}

/**
 * aliasCullSphere (frontend/alias_mesh.ts) for an MD5: one model-space sphere around
 * every vertex of every pose.
 */
function skelCullSphere(md5: MD5Model, center: Float64Array): number {
  const stride = md5.numverts * 3;
  // every pose's skinned positions, so the radius pass does not skin again
  const all = new Float32Array(md5.numposes * stride);
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;

  for (let p = 0; p < md5.numposes; p++) {
    const pos = all.subarray(p * stride, (p + 1) * stride);
    md5SkinPose(md5, p, pos, null, null);
    for (let i = 0; i < stride; i += 3) {
      if (pos[i] < minx) minx = pos[i];
      if (pos[i] > maxx) maxx = pos[i];
      if (pos[i + 1] < miny) miny = pos[i + 1];
      if (pos[i + 1] > maxy) maxy = pos[i + 1];
      if (pos[i + 2] < minz) minz = pos[i + 2];
      if (pos[i + 2] > maxz) maxz = pos[i + 2];
    }
  }

  if (minx > maxx) {
    center.fill(0);
    return 0;
  }

  const cx = (minx + maxx) * 0.5,
    cy = (miny + maxy) * 0.5,
    cz = (minz + maxz) * 0.5;
  let radiusSq = 0;
  for (let i = 0; i < all.length; i += 3) {
    const dx = all[i] - cx, dy = all[i + 1] - cy, dz = all[i + 2] - cz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > radiusSq) radiusSq = d;
  }

  center[0] = cx;
  center[1] = cy;
  center[2] = cz;
  return Math.sqrt(radiusSq);
}

/**
 * Gives a skeletal header (an MD5 replacement's, an IQM's) its mesh: the
 * front-end's streams, which the backend draws from (createAliasMesh). The
 * triangles are turned round for three.js's counter-clockwise front faces, as
 * an .mdl's are (frontend/alias_mesh.ts commandTriangles), into a copy.
 * Returns the handle, which it also sets on the header.
 */
export function skelMakeMesh(resources: SceneResources, hdr: AliasHdr): number {
  hdr.mesh = skelMakeSurface(resources, hdr.md5!); // the caller set it
  return hdr.mesh;
}

// One skeletal mesh's GPU handle (skelMakeMesh, and each extra mesh)
function skelMakeSurface(resources: SceneResources, skel: SkelModel): number {
  const indexes = skel.indexes;
  const turned = new Uint32Array(indexes.length);
  for (let t = 0; t < indexes.length; t += 3) {
    turned[t] = indexes[t];
    turned[t + 1] = indexes[t + 2];
    turned[t + 2] = indexes[t + 1];
  }
  const cullCenter = new Float64Array(3);
  const cullRadius = skelCullSphere(skel, cullCenter);
  return resources.createAliasMesh({
    kind: "skeletal",
    numVerts: skel.numverts,
    numPoses: skel.numposes,
    numJoints: skel.numjoints,
    indices: turned,
    uv: skel.st,
    position: skel.xyz,
    normal: skel.normals,
    joints: skel.idx,
    weights: skel.weight,
    poses: skel.posedata,
    cullCenter,
    cullRadius,
  });
}

/**
 * progs/<shader>_<skin>_<frame>: up to MAX_SKINS skins of up to four frames
 * each, until a skin has no frame 0. "MD5 violation: the skin is a single
 * material. adding prefixes/postfixes here is the wrong thing to do. but we
 * do so anyway, because rerelease compat." A frame is an .lmp (what the
 * rerelease ships), made as modLoadAllSkins makes an .mdl's textures, so
 * fullbrights, MF_HOLEY and (for the first mesh's) the player colormap
 * (texels) work the same; or else an image of any format Icaro decodes, with
 * its _glow or _luma, which loads as an .mdl's external skin does: a grey
 * texel until it arrives (model_upload.ts glLoadExternalSkin). An image has
 * no 8-bit pixels, so player colours don't apply to it. `hdr` is the header
 * the first mesh's skins belong to (texels and skin size); null for another
 * mesh's.
 * @see Ironwail Quake/gl_model.c Mod_LoadMD5Skins
 */
function modLoadMD5Skins(
  mod: Model,
  hdr: AliasHdr | null,
  shader: string,
  glTextureNum: number[][],
): number {
  // no palette (the Deno server never runs vidInit): no masks to make
  const splitFullbright = vid.fullbright > 0;
  const holey = (mod.flags & MF_HOLEY) !== 0;

  let numskins: number;
  for (numskins = 0; numskins < MAX_SKINS; numskins++) {
    const s = numskins;
    const slots = glTextureNum[s];
    let f: number;
    for (f = 0; f < 4; f++) {
      const texname = "progs/" + shader + "_" + String(s).padStart(2, "0") +
        "_" + String(f).padStart(2, "0");
      // Deviation from Ironwail's Image_LoadImage order: it tries .png, .tga,
      // .jpg and .pcx, and .lmp last, so a mod's image replaces the
      // rerelease's .lmp. Here the image is looked for first, to the same end.
      const external = imageFindExternal(texname) !== null;
      const pic = external ? null : md5LoadLMP(texname + ".lmp");
      if (pic === null) {
        if (!external) {
          break;
        }
        // an image: a grey texel until modLoadExternalSkinHook's arrives
        const grey = glLoadTexture(
          texname,
          1,
          1,
          new Uint8Array([8]),
          true,
          holey,
          false,
          true,
        );
        slots[f] = grey;
        modLoadExternalSkinHook(grey, texname);
        continue;
      }

      if (f === 0 && hdr !== null) {
        // Save 8 bit texels for player model remapping; the header has one
        // skin size, the first saved skin's, so another size keeps none
        if (hdr.skinwidth === 0) {
          hdr.skinwidth = pic.width;
          hdr.skinheight = pic.height;
        }
        if (pic.width === hdr.skinwidth && pic.height === hdr.skinheight) {
          hdr.texels[s] = pic.data;
        }
      }

      slots[f] = glLoadTexture(
        texname,
        pic.width,
        pic.height,
        pic.data,
        true,
        holey,
        splitFullbright,
        true,
      );
    }

    if (f === 0) {
      break; //no images loaded...
    }

    //this stuff is hideous.
    if (f < 2) {
      slots[1] = slots[0];
    }
    if (f === 3) {
      conPrintf(
        "Warning: progs/%s_%s_##: 3 skinframes found...\n",
        shader,
        String(s).padStart(2, "0"),
      );
    }
    if (f < 4) {
      slots[3] = slots[1];
      slots[2] = slots[0];
    }
  }

  return numskins;
}

// Image_LoadLMP: a qpic (int width, int height, then 8-bit pixels), or null
function md5LoadLMP(
  name: string,
): { width: number; height: number; data: Uint8Array } | null {
  const file = comFindFile(name);
  if (file === null || file.size < 8) {
    return null;
  }

  const data = file.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  if (width <= 0 || height <= 0 || 8 + width * height > file.size) {
    conPrintf("Warning: %s is not a valid lmp\n", name);
    return null;
  }

  return {
    width: width,
    height: height,
    data: data.slice(8, 8 + width * height),
  };
}

/**
 * The alias header an .md5mesh draws with, or null (and a warning) when the
 * files are bad. As in Ironwail, each pose is one frame: Quake frame n is
 * pose n of the .md5anim, so QuakeC's frame numbers pick the same animation
 * as the .mdl's. Nothing else of the .mdl's is changed: the model keeps its
 * flags (trails, rotation), synctype, frame count, bounds and the .mdl
 * header the server and the rest of the client read. Ironwail recomputes the
 * bounds from the MD5 (Mod_CalcAliasBounds); the port's alias bounds are
 * WinQuake's fixed 16-unit box, which the server's setmodel uses.
 *
 * The caller (alias.ts modLoadMD5Replacement) sets loadmodel, so the
 * skins belong to mod.
 * @see Ironwail Quake/gl_model.c Mod_LoadMD5MeshModel
 */
export function modLoadMD5MeshModel(
  resources: SceneResources,
  mod: Model,
  meshText: string,
  animText: string | null,
): AliasHdr | null {
  let md5: MD5Model;
  try {
    md5 = md5ParseModel(
      mod.name.substring(0, mod.name.lastIndexOf(".")) + ".md5mesh",
      meshText,
      animText,
    );
  } catch (e) {
    conPrintf("Warning: %s\n", (e as Error).message);
    return null;
  }

  const hdr = new AliasHdr();
  hdr.md5 = md5;
  hdr.scale[0] = hdr.scale[1] = hdr.scale[2] = 1;
  hdr.numverts = md5.numverts;
  hdr.numtris = md5.numtris;
  hdr.numposes = md5.numposes;
  hdr.numframes = md5.numposes;
  hdr.frames = [];
  for (let j = 0; j < md5.numposes; j++) {
    const frame = new MAliasFrameDesc();
    frame.firstpose = j;
    frame.numposes = 1;
    frame.interval = 0.1;
    hdr.frames[j] = frame;
  }

  skelMakeMesh(resources, hdr);
  hdr.numskins = modLoadMD5Skins(mod, hdr, md5.shader, hdr.glTextureNum);
  if (hdr.skinwidth === 0) {
    // no .lmp for the player colormap or the skin size to come from
    hdr.skinwidth = 1;
    hdr.skinheight = 1;
  }
  if (md5.extra !== undefined) {
    hdr.surfaces = md5.extra.map((skel) => {
      const glTextureNum: number[][] = [];
      for (let s = 0; s < MAX_SKINS; s++) glTextureNum[s] = [-1, -1, -1, -1];
      modLoadMD5Skins(mod, null, skel.shader, glTextureNum);
      return { mesh: skelMakeSurface(resources, skel), glTextureNum };
    });
  }
  if (md5.maxinfluences > MD5_MAXINFLUENCES) {
    // Ironwail's Con_DWarning (MD5_BakeInfluences); the port has no
    // Con_DWarning, so conDPrintf with its prefix
    conDPrintf(
      "\x02Warning: %s uses up to %d influences per vertex\n",
      mod.name,
      md5.maxinfluences,
    );
  }

  return hdr;
}

/**
 * The renderer's part of loading an IQM (src/sim/model/iqm.ts built the
 * header): its culling spheres, its skins and the GPU skinning data. Each
 * surface (the meshes of one material) is a mesh of its own, as an
 * .md5mesh's are, with one skin: the external image of its material's name,
 * as an .mdl's external skin is (png, tga and so on, found beside the
 * model), on a 1x1 grey until it arrives. An image that is not found leaves
 * that surface grey and no other; a material with no name has no skin. A
 * skin number past the one skin shows it, as FTEQW's does.
 * @see FTEQW engine/common/com_mesh.c Mod_LoadInterQuakeModel
 */
export function glLoadSkelModel(
  resources: SceneResources,
  mod: Model,
  hdr: AliasHdr,
): void {
  const skel = hdr.md5!; // iqm.ts sets it
  skelMakeMesh(resources, hdr);
  // the one skin of each surface, by image stem: a stem is loaded once
  const loaded = new Map<string, number>();
  const slotsOf = (shader: string): number[] | null => {
    const dot = shader.lastIndexOf(".");
    const stem = dot > shader.lastIndexOf("/") && dot > 0 ?
      shader.substring(0, dot) :
      shader;
    if (stem === "") return null;
    let grey = loaded.get(stem);
    if (grey === undefined) {
      grey = glLoadTexture(
        mod.name + "_" + stem,
        1,
        1,
        new Uint8Array([8]),
        true,
        false,
        false,
        true,
      );
      loaded.set(stem, grey);
      modLoadExternalSkinHook(grey, stem);
    }
    return [grey, grey, grey, grey];
  };

  const first = slotsOf(skel.shader);
  hdr.glTextureNum.length = 1;
  if (first !== null) {
    hdr.glTextureNum[0] = first;
    hdr.numskins = 1;
    hdr.skinwidth = 1;
    hdr.skinheight = 1;
  }
  if (skel.extra !== undefined) {
    hdr.surfaces = skel.extra.map((part) => {
      const slots = slotsOf(part.shader);
      return {
        mesh: skelMakeSurface(resources, part),
        glTextureNum: slots === null ? [] : [slots],
      };
    });
  }
}
