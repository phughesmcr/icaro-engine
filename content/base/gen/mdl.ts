// Writes Quake's model files (.mdl) for the base's generated models
// (player_mdl.ts, pickup_mdl.ts; web-only tooling). Plain TypeScript with no
// Deno or Node API; only + - * /, comparisons and rounding (see raster.ts), so
// the pak's SHA-256 holds on every platform.

import type { Image } from "./raster.ts";
import type { Vec3 } from "./vec.ts";

/** A vertex: where it is on the skin, and which lighting normal it has */
export interface MdlVert {
  s: number;
  t: number;
  normal: number;
}

/** A triangle's vertex numbers, clockwise seen from outside */
export type MdlTri = readonly [a: number, b: number, c: number];

/** What Mdl_Write makes a file of */
export interface MdlSource {
  skin: Image;
  verts: readonly MdlVert[];
  tris: readonly MdlTri[];
  /** A name, and a position for each vertex */
  frames: readonly { name: string; positions: readonly Vec3[] }[];
  /** Model units to a vertex byte */
  scale: number;
  /** The corner of byte (0, 0, 0) */
  origin: Vec3;
  radius: number;
  eye: Vec3;
  /** The engine's EF_ for every entity with the model */
  flags?: number;
}

/** modelgen.h: IDPO, version 6 */
const MDL_IDENT = 0x4f504449;
const MDL_VERSION = 6;

/**
 * Lighting normals: for each direction (x, y, z in -1..1) the index of the
 * engine's table of 162 normals (rAvertexNormals, normal_dots.ts) that comes
 * closest to it, found once by comparing the table with each direction.
 */
const NORMALS: readonly (readonly [...Vec3, index: number])[] = [
  [-1, -1, -1, 159],
  [-1, -1, 0, 117],
  [-1, -1, 1, 125],
  [-1, 0, -1, 153],
  [-1, 0, 0, 143],
  [-1, 0, 1, 15],
  [-1, 1, -1, 156],
  [-1, 1, 0, 20],
  [-1, 1, 1, 17],
  [0, -1, -1, 91],
  [0, -1, 0, 104],
  [0, -1, 1, 130],
  [0, 0, -1, 84],
  [0, 0, 1, 5],
  [0, 1, -1, 71],
  [0, 1, 0, 32],
  [0, 1, 1, 7],
  [1, -1, -1, 99],
  [1, -1, 0, 100],
  [1, -1, 1, 138],
  [1, 0, -1, 65],
  [1, 0, 0, 52],
  [1, 0, 1, 49],
  [1, 1, -1, 73],
  [1, 1, 0, 42],
  [1, 1, 1, 45],
];

/** 1 over the length of a direction of NORMALS, by its number of non-zero axes */
const INV_LENGTH = [0, 1, 0.7071067811865476, 0.5773502691896258];

/**
 * The index of the table normal closest to the direction (nx, ny, nz), which
 * need not be a unit vector.
 */
export function Mdl_NormalIndex(nx: number, ny: number, nz: number): number {
  let best = 0;
  let bestDot = -1e30;
  for (const [x, y, z, index] of NORMALS) {
    const axes = Math.abs(x) + Math.abs(y) + Math.abs(z);
    const dot = (nx * x + ny * y + nz * z) * INV_LENGTH[axes];
    if (dot > bestDot) {
      bestDot = dot;
      best = index;
    }
  }
  return best;
}

/** One byte of a vertex position on an axis */
function Quantise(value: number, origin: number, scale: number): number {
  const b = Math.round((value - origin) / scale);
  if (b < 0 || b > 255) throw new Error("Mdl: a vertex is out of range");
  return b;
}

/**
 * An .mdl file's bytes (modelgen.h's aliashdr: version 6, one skin, no frame
 * groups).
 */
export function Mdl_Write(
  { skin, verts, tris, frames, scale, origin, radius, eye, flags = 0 }:
    MdlSource,
): Uint8Array {
  const numverts = verts.length;
  const numtris = tris.length;
  const numframes = frames.length;
  const skinBytes = skin.width * skin.height;
  const frameBytes = 4 + 4 + 4 + 16 + numverts * 4;
  const size = 84 + 4 + skinBytes + numverts * 12 + numtris * 16 +
    numframes * frameBytes;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);

  v.setInt32(0, MDL_IDENT, true);
  v.setInt32(4, MDL_VERSION, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, scale, true);
    v.setFloat32(20 + i * 4, origin[i], true);
    v.setFloat32(36 + i * 4, eye[i], true);
  }
  v.setFloat32(32, radius, true);
  v.setInt32(48, 1, true); // numskins
  v.setInt32(52, skin.width, true);
  v.setInt32(56, skin.height, true);
  v.setInt32(60, numverts, true);
  v.setInt32(64, numtris, true);
  v.setInt32(68, numframes, true);
  v.setInt32(72, 0, true); // synctype: ST_SYNC
  v.setInt32(76, flags, true);
  v.setFloat32(80, 0, true); // size

  let o = 84;
  v.setInt32(o, 0, true); // a single skin, not a group
  out.set(skin.data, o + 4);
  o += 4 + skinBytes;

  for (const vert of verts) {
    v.setInt32(o, 0, true); // onseam
    v.setInt32(o + 4, vert.s, true);
    v.setInt32(o + 8, vert.t, true);
    o += 12;
  }
  for (const [a, b, c] of tris) {
    v.setInt32(o, 1, true); // facesfront
    v.setInt32(o + 4, a, true);
    v.setInt32(o + 8, b, true);
    v.setInt32(o + 12, c, true);
    o += 16;
  }

  for (const { name, positions } of frames) {
    v.setInt32(o, 0, true); // a single frame, not a group
    o += 4;
    const bytes = positions.map((p, i) => [
      Quantise(p[0], origin[0], scale),
      Quantise(p[1], origin[1], scale),
      Quantise(p[2], origin[2], scale),
      verts[i].normal,
    ]);
    const min = [255, 255, 255];
    const max = [0, 0, 0];
    for (const b of bytes) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], b[k]);
        max[k] = Math.max(max[k], b[k]);
      }
    }
    for (let k = 0; k < 3; k++) {
      out[o + k] = min[k];
      out[o + 4 + k] = max[k];
    }
    o += 8;
    for (let i = 0; i < name.length; i++) out[o + i] = name.charCodeAt(i);
    o += 16;
    for (const b of bytes) {
      out.set(b, o);
      o += 4;
    }
  }
  if (o !== size) throw new Error("Mdl: size " + o + " != " + size);
  return out;
}
