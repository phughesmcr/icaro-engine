/**
 * Origin: FTEQW engine/common/com_mesh.c
 *
 * Inter-Quake Model (`.iqm`) loader: `iqmParseModel` reads the binary file
 * into a `SkelModel`, checking every offset and count against the file's
 * length before reading or allocating by it, and `modLoadIQMModel` makes the
 * model's `AliasHdr` from it, as `alias.ts` does for an `.mdl`.
 *
 * Deliberate deviations from FTE, which keeps each IQM mesh as a surface of
 * its own with its own skin:
 * - The meshes that share a material (by its name in the file) are one
 *   surface, drawn once: the first group is the `SkelModel`, the others its
 *   `extra`, as an `.md5mesh`'s later meshes are. A surface's skin is the
 *   one external image of its material's name, as an `.mdl`'s external skin
 *   is: there is no `iqmext_fte_skin`, `fte_mesh` or geometry-set extension,
 *   and no tangents or vertex colours. A custom skin's `replace` of a mesh
 *   name reaches the whole surface that mesh is in.
 * - A model with no bones, or no blend arrays, is one bone that is the
 *   identity, so a static mesh draws.
 * - A frame is an animation of the file, as FTE's (its poses play at the
 *   animation's rate), or a pose when the file has no animations. A
 *   non-looping animation holds its last pose.
 * - `FTE_EVENT` events are kept, and a bad extension list is ignored rather
 *   than refusing the model. No other extension is read.
 *
 * @module
 */

import { comHostError } from "../../net/sizebuf.ts";
import { conPrintf } from "../../console/print.ts";
import { AliasHdr, MAliasFrameDesc, ST_FRAMETIME } from "./types_alias.ts";
import { MD5_DONE, mod_alias, mod_ext_invalid, type Model } from "./types.ts";
import {
  modHasUploader,
  modLoadClientAssets,
  modLoadSkelModelHook,
} from "./known.ts";
import {
  SKEL_MAX_INFLUENCES,
  SKEL_MAX_JOINTS,
  type SkelAnim,
  skelCalcBounds,
  skelComputeNormals,
  skelMatrixConcat,
  skelMatrixFromTrs,
  skelMatrixIdentity,
  skelMatrixInvert,
  type SkelModel,
} from "./skeleton.ts";
import { modelState } from "./model_state.ts";

/** A file that isn't a usable IQM: the message says why. */
export class IQMError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "IQMError";
  }
}

/** The first 16 bytes of an IQM file */
export const IQM_MAGIC = "INTERQUAKEMODEL\0";

const IQM_VERSION1 = 1;
const IQM_VERSION2 = 2;
const IQM_HEADER_SIZE = 124;
const IQM_MESH_SIZE = 24;
const IQM_VERTEXARRAY_SIZE = 20;
const IQM_TRIANGLE_SIZE = 12;
const IQM_JOINT1_SIZE = 44;
const IQM_JOINT2_SIZE = 48;
const IQM_POSE1_SIZE = 80;
const IQM_POSE2_SIZE = 88;
const IQM_ANIM_SIZE = 20;
const IQM_BOUNDS_SIZE = 32;

// iqm.h vertex array types and formats
const IQM_POSITION = 0;
const IQM_TEXCOORD = 1;
const IQM_NORMAL = 2;
const IQM_BLENDINDEXES = 4;
const IQM_BLENDWEIGHTS = 5;
const IQM_BYTE = 0;
const IQM_UBYTE = 1;
const IQM_SHORT = 2;
const IQM_USHORT = 3;
const IQM_INT = 4;
const IQM_UINT = 5;
const IQM_HALF = 6;
const IQM_FLOAT = 7;
const IQM_DOUBLE = 8;
const IQM_LOOP = 1;

// Limits on what a file may ask for beyond its own size (a pose is a few
// bytes of file but 48 bytes of matrices). Real models are far inside them.
const IQM_MAX_VERTS = 1 << 20;
const IQM_MAX_TRIS = 1 << 21;
const IQM_MAX_FRAMES = 8192;
const IQM_MAX_ANIMS = 4096;
const IQM_MAX_MESHES = 4096;
const IQM_MAX_POSE_FLOATS = 1 << 22;
const IQM_MAX_NAME = 255;

const textDecoder = new TextDecoder("utf-8");

/** Bytes per element of an IQM vertex array format, or 0 for a bad one */
function iqmFormatSize(format: number): number {
  switch (format) {
    case IQM_BYTE:
    case IQM_UBYTE:
      return 1;
    case IQM_SHORT:
    case IQM_USHORT:
    case IQM_HALF:
      return 2;
    case IQM_INT:
    case IQM_UINT:
    case IQM_FLOAT:
      return 4;
    case IQM_DOUBLE:
      return 8;
    default:
      return 0;
  }
}

function iqmHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m === 0 ? s * Infinity : NaN;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** A vertex array of the file, with its bytes checked to be inside it */
interface IQMArray {
  format: number;
  size: number;
  offset: number;
  stride: number;
}

function iqmReadElement(view: DataView, o: number, format: number): number {
  switch (format) {
    case IQM_BYTE:
      return view.getInt8(o);
    case IQM_UBYTE:
      return view.getUint8(o);
    case IQM_SHORT:
      return view.getInt16(o, true);
    case IQM_USHORT:
      return view.getUint16(o, true);
    case IQM_INT:
      return view.getInt32(o, true);
    case IQM_UINT:
      return view.getUint32(o, true);
    case IQM_HALF:
      return iqmHalf(view.getUint16(o, true));
    case IQM_FLOAT:
      return view.getFloat32(o, true);
    default:
      return view.getFloat64(o, true);
  }
}

/**
 * Reads an IQM file into a skeletal model. Throws an `IQMError` for any file
 * that is truncated, has a count or offset outside it, or asks for what this
 * loader doesn't do; never another kind of error.
 * @see FTEQW engine/common/com_mesh.c Mod_ParseIQMMeshModel
 */
export function iqmParseModel(name: string, bytes: Uint8Array): SkelModel {
  try {
    return iqmParse(name, bytes);
  } catch (e) {
    if (e instanceof IQMError) throw e;
    // A bug in the checks below is still a bad file to the caller; `cause`
    // keeps it, and the tests expect none
    throw new IQMError(name + ": " + (e as Error).message, { cause: e });
  }
}

function iqmParse(name: string, bytes: Uint8Array): SkelModel {
  const fail = (what: string): never => {
    throw new IQMError(name + ": " + what);
  };
  const len = bytes.byteLength;
  if (len < IQM_HEADER_SIZE) fail("is truncated (" + len + " bytes)");

  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  for (let i = 0; i < 16; i++) {
    if (bytes[i] !== IQM_MAGIC.charCodeAt(i)) fail("is not an IQM");
  }

  const u32 = (o: number): number => view.getUint32(o, true);
  const version = u32(16);
  if (version !== IQM_VERSION1 && version !== IQM_VERSION2) {
    fail("has unsupported version " + version);
  }
  const filesize = u32(20);
  if (filesize > len || filesize < IQM_HEADER_SIZE) {
    fail("says it is " + filesize + " bytes, but the file has " + len);
  }

  const num_text = u32(28), ofs_text = u32(32);
  const num_meshes = u32(36), ofs_meshes = u32(40);
  const num_vertexarrays = u32(44), num_vertexes = u32(48);
  const ofs_vertexarrays = u32(52);
  const num_triangles = u32(56), ofs_triangles = u32(60);
  const num_joints = u32(68), ofs_joints = u32(72);
  const num_poses = u32(76), ofs_poses = u32(80);
  const num_anims = u32(84), ofs_anims = u32(88);
  const num_frames = u32(92), num_framechannels = u32(96);
  const ofs_frames = u32(100), ofs_bounds = u32(104);
  const num_extensions = u32(116), ofs_extensions = u32(120);

  // Offsets, counts and sizes are doubles here, so a product can't wrap
  const inside = (ofs: number, count: number, size: number, what: string) => {
    if (count > 0 && ofs + count * size > filesize) {
      fail(what + " is outside the file");
    }
  };

  if (num_vertexes > IQM_MAX_VERTS) fail("has too many vertices");
  if (num_triangles > IQM_MAX_TRIS) fail("has too many triangles");
  if (num_meshes > IQM_MAX_MESHES) fail("has too many meshes");
  if (num_joints > SKEL_MAX_JOINTS) {
    fail("has " + num_joints + " bones; the most is " + SKEL_MAX_JOINTS);
  }
  if (num_frames > IQM_MAX_FRAMES) fail("has too many frames");
  if (num_anims > IQM_MAX_ANIMS) fail("has too many animations");
  if (num_vertexarrays > 64) fail("has too many vertex arrays");

  inside(ofs_text, num_text, 1, "its text");
  inside(ofs_meshes, num_meshes, IQM_MESH_SIZE, "its meshes");
  inside(
    ofs_vertexarrays,
    num_vertexarrays,
    IQM_VERTEXARRAY_SIZE,
    "its vertex arrays",
  );
  inside(ofs_triangles, num_triangles, IQM_TRIANGLE_SIZE, "its triangles");
  const jointSize = version === IQM_VERSION1 ?
    IQM_JOINT1_SIZE :
    IQM_JOINT2_SIZE;
  const poseSize = version === IQM_VERSION1 ? IQM_POSE1_SIZE : IQM_POSE2_SIZE;
  inside(ofs_joints, num_joints, jointSize, "its bones");
  inside(ofs_poses, num_poses, poseSize, "its poses");
  inside(ofs_anims, num_anims, IQM_ANIM_SIZE, "its animations");
  inside(ofs_frames, num_frames * num_framechannels, 2, "its frames");
  if (ofs_bounds !== 0) {
    inside(ofs_bounds, num_frames, IQM_BOUNDS_SIZE, "its bounds");
  }

  // A string of the text block: NUL-terminated inside it
  const str = (ofs: number): string => {
    // a file with no text at all names nothing
    if (num_text === 0 && ofs === 0) return "";
    if (ofs >= num_text) fail("has a string outside its text");
    const start = ofs_text + ofs;
    const end = ofs_text + num_text;
    let e = start;
    while (e < end && bytes[e] !== 0) e++;
    if (e >= end) fail("has a string with no end");
    if (e - start > IQM_MAX_NAME) fail("has a string that is too long");
    return textDecoder.decode(bytes.subarray(start, e));
  };

  if (num_vertexes === 0 || num_triangles === 0 || num_meshes === 0) {
    fail("has no mesh");
  }

  // The meshes, grouped by material (in the order each first appears): a
  // group is one surface to draw
  interface Group {
    material: string;
    names: string[];
    // [first triangle, triangle count] of each mesh
    ranges: number[];
  }
  const groups: Group[] = [];
  // Overlapping meshes would make each group copy its range again
  let meshTris = 0;
  for (let m = 0; m < num_meshes; m++) {
    const o = ofs_meshes + m * IQM_MESH_SIZE;
    const material = u32(o + 4);
    const firstVertex = u32(o + 8), numVertexes = u32(o + 12);
    const firstTri = u32(o + 16), numTris = u32(o + 20);
    if (firstVertex + numVertexes > num_vertexes) {
      fail("mesh " + m + " has vertices outside the model");
    }
    if (firstTri + numTris > num_triangles) {
      fail("mesh " + m + " has triangles outside the model");
    }
    meshTris += numTris;
    if (meshTris > num_triangles) {
      fail("its meshes have more triangles than the model");
    }
    const text = str(material);
    const meshName = str(u32(o));
    let group = groups.find((g) => g.material === text);
    if (group === undefined) {
      group = { material: text, names: [], ranges: [] };
      groups.push(group);
    }
    group.names.push(meshName);
    group.ranges.push(firstTri, numTris);
  }

  // A material whose meshes have no triangles is no surface: it would be a
  // draw of zero indices (WebGPU warns of one)
  for (let g = groups.length - 1; g >= 0; g--) {
    let tris = 0;
    for (let r = 1; r < groups[g].ranges.length; r += 2) {
      tris += groups[g].ranges[r];
    }
    if (tris === 0) groups.splice(g, 1);
  }
  if (groups.length === 0) fail("has no mesh");

  // The vertex arrays
  const arrays = new Map<number, IQMArray>();
  for (let a = 0; a < num_vertexarrays; a++) {
    const o = ofs_vertexarrays + a * IQM_VERTEXARRAY_SIZE;
    const type = u32(o), format = u32(o + 8), size = u32(o + 12);
    const offset = u32(o + 16);
    const fsize = iqmFormatSize(format);
    if (fsize === 0) fail("has a vertex array of unknown format " + format);
    if (size < 1 || size > 4) fail("has a vertex array of size " + size);
    inside(offset, num_vertexes, size * fsize, "a vertex array");
    // the first array of a type is the one used, as FTE's
    if (arrays.has(type) === false) {
      arrays.set(type, {
        format: format,
        size: size,
        offset: offset,
        stride: size * fsize,
      });
    }
  }

  const floatArray = (type: number, size: number, what: string) => {
    const arr = arrays.get(type);
    if (arr === undefined) return null;
    if (
      arr.format !== IQM_FLOAT && arr.format !== IQM_HALF &&
      arr.format !== IQM_DOUBLE
    ) {
      fail("has " + what + " that are not floats");
    }
    if (arr.size < size) fail("has " + what + " of size " + arr.size);
    return arr;
  };
  const posArray = floatArray(IQM_POSITION, 3, "positions");
  if (posArray === null) fail("has no positions");
  const uvArray = floatArray(IQM_TEXCOORD, 2, "texture coordinates");
  const normArray = floatArray(IQM_NORMAL, 3, "normals");
  const idxArray = arrays.get(IQM_BLENDINDEXES) ?? null;
  const wtArray = arrays.get(IQM_BLENDWEIGHTS) ?? null;
  if (
    idxArray !== null && (idxArray.format === IQM_HALF ||
      idxArray.format === IQM_FLOAT || idxArray.format === IQM_DOUBLE)
  ) {
    fail("has blend indexes that are not integers");
  }
  if (idxArray !== null && wtArray === null) fail("has no blend weights");

  const xyz = new Float32Array(num_vertexes * 3);
  const st = new Float32Array(num_vertexes * 2);
  let normals: Float32Array = new Float32Array(num_vertexes * 3);
  for (let v = 0; v < num_vertexes; v++) {
    const po = posArray!.offset + v * posArray!.stride;
    const fsize = posArray!.stride / posArray!.size;
    for (let c = 0; c < 3; c++) {
      const x = iqmReadElement(view, po + c * fsize, posArray!.format);
      if (Number.isFinite(x) === false) {
        fail("has a vertex that is not a number");
      }
      xyz[v * 3 + c] = x;
    }
    if (uvArray !== null) {
      const o = uvArray.offset + v * uvArray.stride;
      const fs = uvArray.stride / uvArray.size;
      st[v * 2] = iqmReadElement(view, o, uvArray.format);
      st[v * 2 + 1] = iqmReadElement(view, o + fs, uvArray.format);
    }
    if (normArray !== null) {
      const o = normArray.offset + v * normArray.stride;
      const fs = normArray.stride / normArray.size;
      for (let c = 0; c < 3; c++) {
        normals[v * 3 + c] = iqmReadElement(view, o + c * fs, normArray.format);
      }
    }
  }

  // The triangles. Every SkelModel winds as a .mdl does, clockwise from the
  // front, which md5_mesh.ts skelMakeMesh turns for Three.js. IQM files are
  // normally counter-clockwise (Blender's and OpenGL's convention); where the
  // file has normals, the side they are on decides, so a file written the
  // other way still faces out. (Deviation: FTE draws the triangles as filed.)
  const indexes = new Uint32Array(num_triangles * 3);
  for (let t = 0; t < num_triangles * 3; t++) {
    const i = u32(ofs_triangles + t * 4);
    if (i >= num_vertexes) fail("has a triangle with vertex " + i);
    indexes[t] = i;
  }

  let counterClockwise = true;
  if (normArray !== null) {
    let facing = 0;
    for (let t = 0; t < indexes.length; t += 3) {
      const a = indexes[t] * 3, b = indexes[t + 1] * 3, c = indexes[t + 2] * 3;
      const d1x = xyz[b] - xyz[a], d1y = xyz[b + 1] - xyz[a + 1];
      const d1z = xyz[b + 2] - xyz[a + 2];
      const d2x = xyz[c] - xyz[a], d2y = xyz[c + 1] - xyz[a + 1];
      const d2z = xyz[c + 2] - xyz[a + 2];
      const nx = d1y * d2z - d1z * d2y;
      const ny = d1z * d2x - d1x * d2z;
      const nz = d1x * d2y - d1y * d2x;
      facing += nx * (normals[a] + normals[b] + normals[c]) +
        ny * (normals[a + 1] + normals[b + 1] + normals[c + 1]) +
        nz * (normals[a + 2] + normals[b + 2] + normals[c + 2]);
    }
    // NaN (a corrupt file) leaves the usual winding
    counterClockwise = !(facing < 0);
  }
  if (counterClockwise) {
    for (let t = 0; t < indexes.length; t += 3) {
      const swap = indexes[t + 1];
      indexes[t + 1] = indexes[t + 2];
      indexes[t + 2] = swap;
    }
  }

  if (normArray === null) {
    normals = skelComputeNormals(xyz, indexes, num_vertexes);
  }

  // The skeleton. A static mesh gets the one bone that moves nothing.
  const numjoints = Math.max(num_joints, 1);
  if (num_joints > 0 && num_poses !== num_joints) {
    fail("has " + num_poses + " poses for " + num_joints + " bones");
  }
  const names: string[] = new Array(numjoints);
  const parents = new Int32Array(numjoints);
  const bindposes = new Float32Array(numjoints * 12);
  const inverse = new Float32Array(numjoints * 12);
  // each joint's bind pose relative to its parent
  const bindrel = new Float32Array(numjoints * 12);
  if (num_joints === 0) {
    names[0] = "root";
    parents[0] = -1;
    skelMatrixIdentity(bindposes, 0);
    skelMatrixIdentity(inverse, 0);
    skelMatrixIdentity(bindrel, 0);
  }

  const local = new Float32Array(12);
  // One joint's channels, in the file's order: translate[3], rotate[3 for a
  // version 1 file, which stores a negative w implicitly, or 4], scale[3]
  const nchan = version === IQM_VERSION1 ? 9 : 10;
  const ch = new Float64Array(10);
  const channelsToMatrix = (out: Float32Array, o: number): void => {
    let qx = ch[3], qy = ch[4], qz = ch[5], qw: number;
    let s = 7;
    if (version === IQM_VERSION1) {
      qw = -Math.sqrt(Math.max(1 - (qx * qx + qy * qy + qz * qz), 0));
      s = 6;
    } else {
      qw = ch[6];
    }
    // a unit quaternion; a zero one is the identity
    const l = Math.hypot(qx, qy, qz, qw);
    if (l > 0 && Number.isFinite(l)) {
      qx /= l;
      qy /= l;
      qz /= l;
      qw /= l;
    } else {
      qx = qy = qz = 0;
      qw = 1;
    }
    skelMatrixFromTrs(
      ch[0],
      ch[1],
      ch[2],
      qx,
      qy,
      qz,
      qw,
      ch[s],
      ch[s + 1],
      ch[s + 2],
      out,
      o,
    );
  };

  for (let j = 0; j < num_joints; j++) {
    const o = ofs_joints + j * jointSize;
    names[j] = str(u32(o));
    const parent = view.getInt32(o + 4, true);
    if (parent < -1 || parent >= j) {
      fail("bone " + j + " has parent " + parent);
    }
    parents[j] = parent;
    for (let k = 0; k < nchan; k++) {
      ch[k] = view.getFloat32(o + 8 + k * 4, true);
    }
    channelsToMatrix(local, 0);
    bindrel.set(local, j * 12);
    if (parent >= 0) {
      skelMatrixConcat(bindposes, parent * 12, local, 0, bindposes, j * 12);
    } else {
      bindposes.set(local, j * 12);
    }
    skelMatrixInvert(bindposes, j * 12, inverse, j * 12);
  }

  // The poses: the channels of every bone, then the frames' data
  const numposes = Math.max(num_frames, 1);
  if (numposes * numjoints * 12 > IQM_MAX_POSE_FLOATS) {
    fail("has too many poses for its bones");
  }
  const posedata = new Float32Array(numposes * numjoints * 12);
  // the same poses relative to the parents
  const relposes = new Float32Array(numposes * numjoints * 12);
  if (num_frames === 0 || num_joints === 0) {
    for (let p = 0; p < numposes * numjoints; p++) {
      skelMatrixIdentity(posedata, p * 12);
      relposes.set(
        bindrel.subarray((p % numjoints) * 12, (p % numjoints) * 12 + 12),
        p * 12,
      );
    }
  } else {
    let channels = 0;
    for (let j = 0; j < num_joints; j++) {
      const mask = u32(ofs_poses + j * poseSize + 4);
      for (let b = 0; b < nchan; b++) if ((mask >> b) & 1) channels++;
    }
    if (channels !== num_framechannels) {
      fail(
        "has " + num_framechannels + " frame channels, but its poses use " +
          channels,
      );
    }

    const abs = new Float32Array(num_joints * 12);
    let fo = ofs_frames;
    for (let f = 0; f < num_frames; f++) {
      for (let j = 0; j < num_joints; j++) {
        const po = ofs_poses + j * poseSize;
        const mask = u32(po + 4);
        // channeloffset[nchan] then channelscale[nchan]
        for (let b = 0; b < nchan; b++) {
          let v = view.getFloat32(po + 8 + b * 4, true);
          if ((mask >> b) & 1) {
            v += view.getUint16(fo, true) *
              view.getFloat32(po + 8 + nchan * 4 + b * 4, true);
            fo += 2;
          }
          ch[b] = v;
        }

        channelsToMatrix(local, 0);
        relposes.set(local, (f * num_joints + j) * 12);
        const parent = parents[j];
        if (parent >= 0) {
          skelMatrixConcat(abs, parent * 12, local, 0, abs, j * 12);
        } else {
          abs.set(local, j * 12);
        }
        skelMatrixConcat(
          abs,
          j * 12,
          inverse,
          j * 12,
          posedata,
          (f * num_joints + j) * 12,
        );
      }
    }
  }

  // a NaN or an infinity would be in every box and every skinned vertex
  for (let i = 0; i < posedata.length; i++) {
    if (Number.isFinite(posedata[i]) === false) {
      fail("has a pose that is not a number");
    }
  }
  for (let i = 0; i < bindposes.length; i++) {
    if (Number.isFinite(bindposes[i]) === false) {
      fail("has a bone that is not a number");
    }
  }

  // The weights: the four of each vertex, renormalised
  const idx = new Uint16Array(num_vertexes * SKEL_MAX_INFLUENCES);
  const weight = new Float32Array(num_vertexes * SKEL_MAX_INFLUENCES);
  let maxinfluences = 0;
  for (let v = 0; v < num_vertexes; v++) {
    if (idxArray === null || wtArray === null || num_joints === 0) {
      weight[v * SKEL_MAX_INFLUENCES] = 1;
      maxinfluences = Math.max(maxinfluences, 1);
      continue;
    }

    let sum = 0;
    const ib = idxArray.offset + v * idxArray.stride;
    const wb = wtArray.offset + v * wtArray.stride;
    const ifs = idxArray.stride / idxArray.size;
    const wfs = wtArray.stride / wtArray.size;
    for (let k = 0; k < SKEL_MAX_INFLUENCES; k++) {
      let w = 0;
      let j = 0;
      if (k < idxArray.size) {
        j = iqmReadElement(view, ib + k * ifs, idxArray.format);
      }
      if (k < wtArray.size) {
        w = iqmReadElement(view, wb + k * wfs, wtArray.format);
        // a byte or short weight is a fraction of the type's maximum
        if (wtArray.format === IQM_UBYTE) w /= 255;
        else if (wtArray.format === IQM_USHORT) w /= 65535;
        else if (wtArray.format === IQM_BYTE) w = Math.max(w, 0) / 127;
        else if (wtArray.format === IQM_SHORT) w = Math.max(w, 0) / 32767;
        else if (wtArray.format === IQM_UINT) w /= 4294967295;
        else if (wtArray.format === IQM_INT) w = Math.max(w, 0) / 2147483647;
      }

      if (!(w > 0) || Number.isFinite(w) === false) continue;
      if (j < 0 || j >= num_joints) {
        fail("vertex " + v + " has bone " + j + " of " + num_joints);
      }
      idx[v * SKEL_MAX_INFLUENCES + k] = j;
      weight[v * SKEL_MAX_INFLUENCES + k] = w;
      sum += w;
    }

    if (sum > 0) {
      let n = 0;
      for (let k = 0; k < SKEL_MAX_INFLUENCES; k++) {
        const wi = v * SKEL_MAX_INFLUENCES + k;
        if (weight[wi] > 0) {
          weight[wi] /= sum;
          n++;
        }
      }
      maxinfluences = Math.max(maxinfluences, n);
    } else {
      // no weight at all: stuck to the first bone, as FTE's default
      weight[v * SKEL_MAX_INFLUENCES] = 1;
      maxinfluences = Math.max(maxinfluences, 1);
    }
  }

  // The animations
  const anims: SkelAnim[] = [];
  for (let a = 0; a < num_anims; a++) {
    const o = ofs_anims + a * IQM_ANIM_SIZE;
    const first = u32(o + 4), count = u32(o + 8);
    if (first + count > num_frames) {
      fail("animation " + a + " has frames outside the model");
    }
    const rate = view.getFloat32(o + 12, true);
    anims.push({
      name: str(u32(o)),
      firstFrame: first,
      numFrames: count,
      framerate: Number.isFinite(rate) && rate > 0 ? rate : 10,
      loop: (u32(o + 16) & IQM_LOOP) !== 0,
    });
  }

  iqmReadEvents(
    view,
    bytes,
    filesize,
    num_text,
    ofs_text,
    num_extensions,
    ofs_extensions,
    anims,
  );

  const model: SkelModel = {
    numjoints: numjoints,
    names: names,
    parents: parents,
    bindposes: bindposes,
    numposes: numposes,
    posedata: posedata,
    relposes: relposes,
    shader: groups[0].material,
    meshNames: groups[0].names,
    numverts: num_vertexes,
    numtris: num_triangles,
    st: st,
    xyz: xyz,
    normals: normals,
    idx: idx,
    weight: weight,
    indexes: indexes,
    maxinfluences: maxinfluences,
    anims: anims,
  };
  if (groups.length === 1) return model;

  // Several materials: each group takes the vertices its triangles use
  // (triangles outside every mesh are not drawn, as in FTE)
  const parts: SkelModel[] = [];
  const remap = new Int32Array(num_vertexes);
  for (const group of groups) {
    remap.fill(-1);
    let tris = 0;
    for (let r = 0; r < group.ranges.length; r += 2) {
      tris += group.ranges[r + 1];
    }
    const sub = new Uint32Array(tris * 3);
    const used: number[] = [];
    let n = 0;
    for (let r = 0; r < group.ranges.length; r += 2) {
      const end = (group.ranges[r] + group.ranges[r + 1]) * 3;
      for (let i = group.ranges[r] * 3; i < end; i++) {
        const v = indexes[i];
        if (remap[v] < 0) {
          remap[v] = used.length;
          used.push(v);
        }
        sub[n++] = remap[v];
      }
    }
    const count = used.length;
    const gst = new Float32Array(count * 2);
    const gxyz = new Float32Array(count * 3);
    const gnormals = new Float32Array(count * 3);
    const gidx = new Uint16Array(count * SKEL_MAX_INFLUENCES);
    const gweight = new Float32Array(count * SKEL_MAX_INFLUENCES);
    let influences = 0;
    for (let i = 0; i < count; i++) {
      const v = used[i];
      gst.set(st.subarray(v * 2, v * 2 + 2), i * 2);
      gxyz.set(xyz.subarray(v * 3, v * 3 + 3), i * 3);
      gnormals.set(normals.subarray(v * 3, v * 3 + 3), i * 3);
      let k4 = 0;
      for (let k = 0; k < SKEL_MAX_INFLUENCES; k++) {
        const w = weight[v * SKEL_MAX_INFLUENCES + k];
        gidx[i * SKEL_MAX_INFLUENCES + k] = idx[v * SKEL_MAX_INFLUENCES + k];
        gweight[i * SKEL_MAX_INFLUENCES + k] = w;
        if (w > 0) k4++;
      }
      influences = Math.max(influences, k4);
    }
    parts.push({
      numjoints: numjoints,
      names: names,
      parents: parents,
      bindposes: bindposes,
      numposes: numposes,
      posedata: posedata,
      shader: group.material,
      meshNames: group.names,
      numverts: count,
      numtris: tris,
      st: gst,
      xyz: gxyz,
      normals: gnormals,
      idx: gidx,
      weight: gweight,
      indexes: sub,
      maxinfluences: influences,
    });
  }
  // the first surface carries the file's skeleton, animations and extras
  model.shader = parts[0].shader;
  model.meshNames = parts[0].meshNames;
  model.numverts = parts[0].numverts;
  model.numtris = parts[0].numtris;
  model.st = parts[0].st;
  model.xyz = parts[0].xyz;
  model.normals = parts[0].normals;
  model.idx = parts[0].idx;
  model.weight = parts[0].weight;
  model.indexes = parts[0].indexes;
  model.maxinfluences = parts[0].maxinfluences;
  model.extra = parts.slice(1);
  return model;
}

const IQM_EXTENSION_SIZE = 16;
const IQM_EVENT_SIZE = 16;
const IQM_MAX_EXTENSIONS = 64;

/**
 * Reads the `FTE_EVENT` extension into the animations' `events`, by time (an
 * event at the same time as another comes after it). The extensions are a
 * list linked by offsets, and one that does not hold up is not read: the
 * events are left out and the model stays.
 * @see FTEQW engine/common/com_mesh.c IQM_FindExtension
 */
function iqmReadEvents(
  view: DataView,
  bytes: Uint8Array,
  filesize: number,
  num_text: number,
  ofs_text: number,
  num_extensions: number,
  ofs_extensions: number,
  anims: SkelAnim[],
): void {
  if (anims.length === 0) return;
  const text = (ofs: number): string | null => {
    if (ofs >= num_text) return null;
    const start = ofs_text + ofs;
    const end = ofs_text + num_text;
    let e = start;
    while (e < end && bytes[e] !== 0) e++;
    if (e >= end || e - start > IQM_MAX_NAME) return null;
    return textDecoder.decode(bytes.subarray(start, e));
  };

  let ext = ofs_extensions;
  const count = Math.min(num_extensions, IQM_MAX_EXTENSIONS);
  for (let i = 0; i < count; i++) {
    if (ext + IQM_EXTENSION_SIZE > filesize) return;
    const name = text(view.getUint32(ext, true));
    const numData = view.getUint32(ext + 4, true);
    const ofsData = view.getUint32(ext + 8, true);
    if (name === null || ofsData + numData > filesize) return;
    if (name.toUpperCase() === "FTE_EVENT") {
      if (numData % IQM_EVENT_SIZE !== 0) return;
      for (let o = ofsData; o < ofsData + numData; o += IQM_EVENT_SIZE) {
        const anim = view.getUint32(o, true);
        const timestamp = view.getFloat32(o + 4, true);
        const code = view.getInt32(o + 8, true);
        const data = text(view.getUint32(o + 12, true));
        if (
          anim >= anims.length || Number.isFinite(timestamp) === false ||
          data === null
        ) {
          continue;
        }
        const events = anims[anim].events ??= [];
        let at = events.length;
        while (at > 0 && events[at - 1].timestamp > timestamp) at--;
        events.splice(at, 0, { timestamp, code, data });
      }
      return;
    }
    ext = view.getUint32(ext + 12, true);
  }
}

/** The `.iqm` extension, which names a model that is loaded as an IQM */
export function modIsIQMData(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  for (let i = 0; i < 16; i++) {
    if (bytes[i] !== IQM_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Loads an `.iqm` file as an alias model: each animation is a frame (a pose
 * when the file has none), `mod.mins`
 * and `maxs` are the box of every pose, and the renderer (if there is one)
 * gets the skin and the culling sphere. A bad file warns and leaves an
 * invalid model, as Quakespasm-Spiked does for the formats it can't load.
 * @see FTEQW engine/common/com_mesh.c Mod_LoadInterQuakeModel
 */
export function modLoadIQMModel(mod: Model, buffer: ArrayBuffer): void {
  const prev = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    let skel: SkelModel;
    try {
      skel = iqmParseModel(mod.name, new Uint8Array(buffer));
    } catch (e) {
      if (e instanceof IQMError) {
        conPrintf("Warning: %s\n", e.message);
        mod.type = mod_ext_invalid;
        mod.needload = false;
        return;
      }
      comHostError(
        "Mod_LoadIQMModel: " + mod.name + ": " + (e as Error).message,
      );
      return;
    }

    const hdr = new AliasHdr();
    hdr.md5 = skel;
    hdr.scale[0] = hdr.scale[1] = hdr.scale[2] = 1;
    hdr.numverts = skel.numverts;
    hdr.numtris = skel.numtris;
    for (const part of skel.extra ?? []) {
      hdr.numverts += part.numverts;
      hdr.numtris += part.numtris;
    }
    hdr.numposes = skel.numposes;
    hdr.frames = [];
    const anims = skel.anims!; // iqmParseModel always makes them
    if (anims.length === 0) {
      // a file with no animations: each pose is a frame
      for (let j = 0; j < skel.numposes; j++) {
        const frame = new MAliasFrameDesc();
        frame.firstpose = j;
        frame.numposes = 1;
        frame.interval = 0.1;
        hdr.frames[j] = frame;
      }
    } else {
      // FTE's frames are the file's animations
      for (let a = 0; a < anims.length; a++) {
        const frame = new MAliasFrameDesc();
        frame.firstpose = anims[a].firstFrame;
        frame.numposes = Math.max(anims[a].numFrames, 1);
        frame.interval = 1 / anims[a].framerate;
        frame.loop = anims[a].loop;
        frame.name = anims[a].name;
        hdr.frames[a] = frame;
      }
    }
    hdr.numframes = hdr.frames.length;

    mod.type = mod_alias;
    mod.numframes = hdr.numframes;
    mod.synctype = ST_FRAMETIME; // an IQM animation starts when its frame does
    mod.flags = hdr.flags;
    skelCalcBounds(skel, mod.mins, mod.maxs);
    let r = 0;
    for (let k = 0; k < 3; k++) {
      r = Math.max(r, Math.abs(mod.mins[k]), Math.abs(mod.maxs[k]));
    }
    mod.radius = r;
    hdr.boundingradius = r;
    mod.cache.data = hdr;

    // an IQM has no .md5mesh to be replaced by
    mod.md5state = MD5_DONE;
    mod.md5hdr = null;

    // the skin and the culling sphere are the renderer's
    if (modHasUploader() === true && modLoadClientAssets() === true) {
      modLoadSkelModelHook(mod, hdr);
    }
  } finally {
    modelState.loadmodel = prev;
  }
}
