// Reads a version 6 alias model (modelgen.h) back and draws it with a tiny
// software renderer, to look at the base's player model (web-only tooling;
// not part of the pak). Plain TypeScript.

import type { MdlTri } from "./mdl.ts";
import type { Vec3 } from "./vec.ts";

/** A vertex of a frame: its position in model units and its lighting normal */
export type MdlPoint = readonly [...Vec3, normal: number];

/** A parsed model */
export interface Mdl {
  scale: Vec3;
  origin: Vec3;
  skinwidth: number;
  skinheight: number;
  /** Palette indices */
  skin: Uint8Array;
  /** Where each vertex is on the skin */
  verts: { s: number; t: number }[];
  tris: MdlTri[];
  frames: { name: string; verts: MdlPoint[] }[];
}

/** The side a model is seen from: +x, its right (-y) or -x */
export type MdlSide = "front" | "side" | "back";

/** Parses what the base's models use: one single skin, no frame groups. */
export function Mdl_Parse(bytes: Uint8Array): Mdl {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getInt32(0, true) !== 0x4f504449 || v.getInt32(4, true) !== 6) {
    throw new Error("Mdl_Parse: not a version 6 alias model");
  }
  const vec = (at: number): Vec3 => [
    v.getFloat32(at, true),
    v.getFloat32(at + 4, true),
    v.getFloat32(at + 8, true),
  ];
  const scale = vec(8);
  const origin = vec(20);
  const numskins = v.getInt32(48, true);
  const skinwidth = v.getInt32(52, true);
  const skinheight = v.getInt32(56, true);
  const numverts = v.getInt32(60, true);
  const numtris = v.getInt32(64, true);
  const numframes = v.getInt32(68, true);
  if (numskins !== 1) throw new Error("Mdl_Parse: one skin only");
  let o = 84;
  if (v.getInt32(o, true) !== 0) throw new Error("Mdl_Parse: skin group");
  const skin = bytes.subarray(o + 4, o + 4 + skinwidth * skinheight);
  o += 4 + skinwidth * skinheight;
  const verts: Mdl["verts"] = [];
  for (let i = 0; i < numverts; i++) {
    verts.push({ s: v.getInt32(o + 4, true), t: v.getInt32(o + 8, true) });
    o += 12;
  }
  const tris: MdlTri[] = [];
  for (let i = 0; i < numtris; i++) {
    tris.push([
      v.getInt32(o + 4, true),
      v.getInt32(o + 8, true),
      v.getInt32(o + 12, true),
    ]);
    o += 16;
  }
  const frames: Mdl["frames"] = [];
  for (let f = 0; f < numframes; f++) {
    if (v.getInt32(o, true) !== 0) throw new Error("Mdl_Parse: frame group");
    o += 4 + 8;
    let name = "";
    for (let i = 0; i < 16 && bytes[o + i] !== 0; i++) {
      name += String.fromCharCode(bytes[o + i]);
    }
    o += 16;
    const fv: MdlPoint[] = [];
    for (let i = 0; i < numverts; i++) {
      fv.push([
        bytes[o] * scale[0] + origin[0],
        bytes[o + 1] * scale[1] + origin[1],
        bytes[o + 2] * scale[2] + origin[2],
        bytes[o + 3],
      ]);
      o += 4;
    }
    frames.push({ name: name, verts: fv });
  }
  if (o !== bytes.length) throw new Error("Mdl_Parse: trailing bytes");
  return {
    scale,
    origin,
    skinwidth,
    skinheight,
    skin,
    verts,
    tris,
    frames,
  };
}

/**
 * The signed volume of a frame's mesh: negative when the triangles are
 * clockwise seen from outside, as Quake's are (positive for the reverse).
 */
export function Mdl_SignedVolume(mdl: Mdl, frame: number): number {
  const p = mdl.frames[frame].verts;
  let vol = 0;
  for (const [a, b, c] of mdl.tris) {
    const A = p[a], B = p[b], C = p[c];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const wx = C[0] - A[0], wy = C[1] - A[1], wz = C[2] - A[2];
    vol += A[0] * (uy * wz - uz * wy) + A[1] * (uz * wx - ux * wz) +
      A[2] * (ux * wy - uy * wx);
  }
  return vol / 6;
}

/** For each side: right and up in model space, and toward the viewer */
const VIEW_AXES: Record<MdlSide, { right: Vec3; up: Vec3; toward: Vec3 }> = {
  front: { right: [0, 1, 0], up: [0, 0, 1], toward: [1, 0, 0] },
  side: { right: [1, 0, 0], up: [0, 0, 1], toward: [0, -1, 0] },
  back: { right: [0, -1, 0], up: [0, 0, 1], toward: [-1, 0, 0] },
};

/**
 * Draws a frame seen from a direction with orthographic projection, nearest
 * texels, a depth buffer and back faces culled the way the engine does
 * (clockwise triangles face the viewer). dir is "front" (looking from +x
 * toward -x), "side" (from -y toward +y, the player's right) or "back".
 * Returns { width, height, pixels: Uint8Array of palette indices } with 255
 * for the background.
 */
export function Mdl_Render(
  mdl: Mdl,
  frame: number,
  dir: MdlSide,
  pixelsPerUnit: number,
  [width, height]: readonly [width: number, height: number],
): { width: number; height: number; pixels: Uint8Array } {
  const axes = VIEW_AXES[dir];
  const pixels = new Uint8Array(width * height).fill(255);
  const depth = new Float32Array(width * height).fill(-1e9);
  const dot = (p: MdlPoint, a: Vec3) => p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
  const proj = mdl.frames[frame].verts.map((p): Vec3 => [
    width / 2 + dot(p, axes.right) * pixelsPerUnit,
    height / 2 + 4 - dot(p, axes.up) * pixelsPerUnit,
    dot(p, axes.toward),
  ]);
  for (const [ia, ib, ic] of mdl.tris) {
    const [a, b, c] = [proj[ia], proj[ib], proj[ic]];
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    // screen y grows downward, so clockwise on screen has positive area
    if (area <= 0) continue;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) /
          area;
        const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) /
          area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        if (z <= depth[y * width + x]) continue;
        const s = w0 * mdl.verts[ia].s + w1 * mdl.verts[ib].s +
          w2 * mdl.verts[ic].s;
        const t = w0 * mdl.verts[ia].t + w1 * mdl.verts[ib].t +
          w2 * mdl.verts[ic].t;
        const sx = Math.min(mdl.skinwidth - 1, Math.max(0, Math.round(s)));
        const sy = Math.min(mdl.skinheight - 1, Math.max(0, Math.round(t)));
        depth[y * width + x] = z;
        pixels[y * width + x] = mdl.skin[sy * mdl.skinwidth + sx];
      }
    }
  }
  return { width, height, pixels };
}
