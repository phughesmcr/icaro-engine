// A still of a compiled map (BSP29), drawn ray by ray as palette indices, for
// the launcher's backdrops. Plain TypeScript with no Deno or Node API, and only
// + - * /, floor and comparisons, so the bytes are the same on every platform.
// Moving brushes are drawn where they were built; models aren't drawn.

import type { Vec3 } from "./vec.ts";

const LUMP_ENTITIES = 0;
const LUMP_PLANES = 1;
const LUMP_TEXTURES = 2;
const LUMP_VERTEXES = 3;
const LUMP_NODES = 5;
const LUMP_TEXINFO = 6;
const LUMP_FACES = 7;
const LUMP_LIGHTING = 8;
const LUMP_EDGES = 12;
const LUMP_SURFEDGES = 13;
const LUMP_MODELS = 14;

const FAR = 8192;

/**
 * How bright each light style is drawn, the others being dark: the lamps, and
 * the sun at its height (content/base/qc/sky.qc, STYLE_NOON)
 */
const STYLES: ReadonlyMap<number, number> = new Map([[0, 1], [20, 2]]);
const NO_STYLE = 255;

/** A texture coordinate's axis, and how far it is moved */
type TexVec = readonly [...Vec3, offset: number];

interface Plane {
  normal: Vec3;
  dist: number;
}

interface Texture {
  name: string;
  width: number;
  height: number;
  mips: Uint8Array[];
}

interface Texinfo {
  s: TexVec;
  t: TexVec;
  texture: Texture;
}

/** The lightmap samples of a face along s or t: the first, and how many */
interface Extent {
  min: number;
  samples: number;
}

/** A face's light: its samples' brightness, 0 to 255, row by row */
interface FaceLight {
  size: readonly [across: Extent, down: Extent];
  data: Float64Array;
}

interface Face {
  normal: Vec3;
  points: Vec3[];
  info: Texinfo;
  /** null for a face with no light */
  light: FaceLight | null;
}

interface BspNode {
  plane: Plane;
  /** A node each, or a leaf if it is negative */
  children: readonly [front: number, back: number];
  faces: Face[];
}

/** What Bsp_View reads of a map */
export interface BspMap {
  nodes: BspNode[];
  /** The head nodes of the models that are drawn */
  drawn: number[];
}

/** A camera and the size of its picture */
export interface BspCamera {
  width: number;
  height: number;
  /** The focal length in pixels */
  focal: number;
  eye: Vec3;
  /** forward, right and up are unit vectors at right angles */
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

/** Where a ray meets a face: how far along, and the point */
interface Hit {
  t: number;
  face: Face;
  at: Vec3;
}

const dot = (a: Vec3, b: Vec3 | TexVec) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** bytes: a .bsp */
export function Bsp_Parse(bytes: Uint8Array): BspMap {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getInt32(0, true) !== 29) throw new Error("Bsp_Parse: not a BSP29");
  const lump = (n: number): readonly [start: number, length: number] => [
    view.getInt32(4 + n * 8, true),
    view.getInt32(8 + n * 8, true),
  ];
  const rows = <T>(n: number, size: number, read: (at: number) => T): T[] => {
    const [start, length] = lump(n);
    return Array.from({ length: length / size }, (_, i) => {
      return read(start + i * size);
    });
  };
  const i16 = (p: number) => view.getInt16(p, true);
  const u16 = (p: number) => view.getUint16(p, true);
  const i32 = (p: number) => view.getInt32(p, true);
  const f32 = (p: number) => view.getFloat32(p, true);
  const vec = (p: number): Vec3 => [f32(p), f32(p + 4), f32(p + 8)];
  const texVec = (p: number): TexVec => [...vec(p), f32(p + 12)];

  const planes = rows(LUMP_PLANES, 20, (p): Plane => ({
    normal: vec(p),
    dist: f32(p + 12),
  }));
  const vertexes = rows(LUMP_VERTEXES, 12, vec);
  const edges = rows(LUMP_EDGES, 4, (p) => [u16(p), u16(p + 2)]);
  const points = rows(LUMP_SURFEDGES, 4, (p) => {
    const e = i32(p);
    return vertexes[e < 0 ? edges[-e][1] : edges[e][0]];
  });

  const [textureLump] = lump(LUMP_TEXTURES);
  const textures = Array.from({ length: i32(textureLump) }, (_, i): Texture => {
    const p = textureLump + i32(textureLump + 4 + i * 4);
    const name = new TextDecoder().decode(bytes.subarray(p, p + 16))
      .split("\0")[0];
    const width = i32(p + 16);
    const height = i32(p + 20);
    const mips = [0, 1, 2, 3].map((level) => {
      const start = p + i32(p + 24 + level * 4);
      return bytes.subarray(start, start + ((width * height) >> (level * 2)));
    });
    return { name, width, height, mips };
  });
  const texinfo = rows(LUMP_TEXINFO, 40, (p): Texinfo => ({
    s: texVec(p),
    t: texVec(p + 16),
    texture: textures[i32(p + 32)],
  }));

  const [lighting, lightingLength] = lump(LUMP_LIGHTING);
  const faces = rows(LUMP_FACES, 20, (p) => {
    const plane = planes[i16(p)];
    const back = i16(p + 2) !== 0;
    const first = i32(p + 4);
    const [nx, ny, nz] = plane.normal;
    const face: Face = {
      normal: back ? [-nx, -ny, -nz] : plane.normal,
      points: points.slice(first, first + i16(p + 8)),
      info: texinfo[i16(p + 10)],
      light: null,
    };
    const offset = i32(p + 16);
    if (offset >= 0 && offset < lightingLength) {
      // calcSurfaceExtents (src/sim/model/bsp_geometry.ts)
      const extent = (axis: TexVec): Extent => {
        const at = face.points.map((v) => Math.fround(dot(v, axis) + axis[3]));
        const min = Math.floor(Math.min(...at) / 16);
        return { min, samples: Math.ceil(Math.max(...at) / 16) - min + 1 };
      };
      const across = extent(face.info.s);
      const down = extent(face.info.t);
      const samples = across.samples * down.samples;
      const data = new Float64Array(samples);
      for (let i = 0; i < 4 && bytes[p + 12 + i] !== NO_STYLE; i++) {
        const bright = STYLES.get(bytes[p + 12 + i]) ?? 0;
        const start = lighting + offset + i * samples;
        for (let j = 0; j < samples; j++) {
          data[j] = Math.min(255, data[j] + bytes[start + j] * bright);
        }
      }
      face.light = { size: [across, down], data };
    }
    return face;
  });

  const nodes = rows(LUMP_NODES, 24, (p): BspNode => ({
    plane: planes[i32(p)],
    children: [i16(p + 4), i16(p + 6)],
    faces: faces.slice(u16(p + 20), u16(p + 20) + u16(p + 22)),
  }));
  const heads = rows(LUMP_MODELS, 64, (p) => i32(p + 36));

  // the world, and the brushes that are seen
  const [entities, entitiesLength] = lump(LUMP_ENTITIES);
  const drawn = [heads[0]];
  const text = new TextDecoder().decode(
    bytes.subarray(entities, entities + entitiesLength),
  );
  for (const entity of text.split("}")) {
    const model = entity.match(/"model" "\*(\d+)"/);
    if (model !== null && entity.includes('"func_')) {
      drawn.push(heads[Number(model[1])]);
    }
  }
  return { nodes, drawn };
}

function faceHolds(face: Face, at: Vec3): boolean {
  if (face.points.length < 3) return false;
  const [nx, ny, nz] = face.normal;
  let a = face.points[face.points.length - 1];
  for (const b of face.points) {
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const px = at[0] - a[0], py = at[1] - a[1], pz = at[2] - a[2];
    const side = (ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny +
      (ex * py - ey * px) * nz;
    if (side > 0.01) return false; // the points go clockwise
    a = b;
  }
  return true;
}

// the first face that the ray meets between t0 and t1
function trace(
  nodes: readonly BspNode[],
  n: number,
  eye: Vec3,
  dir: Vec3,
  t0: number,
  t1: number,
): Hit | null {
  if (n < 0) return null;
  const { plane, children, faces } = nodes[n];
  const d = dot(eye, plane.normal) - plane.dist;
  const slope = dot(dir, plane.normal);
  const near = d + slope * t0 < 0 ? 1 : 0;
  const t = slope === 0 ? -1 : -d / slope;
  if (t <= t0 || t >= t1) {
    return trace(nodes, children[near], eye, dir, t0, t1);
  }
  const hit = trace(nodes, children[near], eye, dir, t0, t);
  if (hit !== null) return hit;
  const at: Vec3 = [
    eye[0] + dir[0] * t,
    eye[1] + dir[1] * t,
    eye[2] + dir[2] * t,
  ];
  for (const face of faces) {
    if (dot(face.normal, dir) < 0 && faceHolds(face, at)) {
      return { t, face, at };
    }
  }
  return trace(nodes, children[1 - near], eye, dir, t, t1);
}

// 0 to 255, between the four nearest samples of the face's light
function lightAt(light: FaceLight, s: number, t: number): number {
  const [across, down] = light.size;
  const clamp = (v: number, size: Extent) =>
    Math.max(0, Math.min(size.samples - 1, v));
  const x = clamp(s / 16 - across.min, across);
  const y = clamp(t / 16 - down.min, down);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = clamp(x0 + 1, across), y1 = clamp(y0 + 1, down);
  const sample = (sx: number, sy: number) =>
    light.data[sy * across.samples + sx];
  const top = sample(x0, y0) * (x0 + 1 - x) + sample(x1, y0) * (x - x0);
  const low = sample(x0, y1) * (x0 + 1 - x) + sample(x1, y1) * (x - x0);
  return Math.floor(top * (y0 + 1 - y) + low * (y - y0));
}

const wrap = (v: number, size: number) =>
  ((Math.floor(v) % size) + size) % size;

// the sky's two layers (256x128, the near one on the left, where 0 is clear),
// flat above the eye
function skyAt(texture: Texture, dir: Vec3): number {
  const high = Math.max(dir[2], 0.05);
  const s = wrap(dir[0] / high * 48, 128);
  const t = wrap(dir[1] / high * 48, 128);
  const near = texture.mips[0][t * 256 + s];
  return near !== 0 ? near : texture.mips[0][t * 256 + s + 128];
}

/** The view as palette indices */
export function Bsp_View(
  map: BspMap,
  colormap: Uint8Array,
  { width, height, focal, eye, forward, right, up }: BspCamera,
): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let py = 0; py < height; py++) {
    const b = (height / 2 - py - 0.5) / focal;
    for (let px = 0; px < width; px++) {
      const a = (px + 0.5 - width / 2) / focal;
      const dir: Vec3 = [
        forward[0] + right[0] * a + up[0] * b,
        forward[1] + right[1] * a + up[1] * b,
        forward[2] + right[2] * a + up[2] * b,
      ];
      let hit: Hit | null = null;
      for (const head of map.drawn) {
        const end: number = hit === null ? FAR : hit.t;
        hit = trace(map.nodes, head, eye, dir, 0, end) ?? hit;
      }
      if (hit === null) continue;
      const { face: { info, light }, at, t: depth } = hit;
      const { name, width: w, height: h, mips } = info.texture;
      if (name.startsWith("sky")) {
        out[py * width + px] = skyAt(info.texture, dir);
        continue;
      }
      const s = dot(at, info.s) + info.s[3];
      const t = dot(at, info.t) + info.t[3];
      // a smaller mip as a pixel covers more units
      const units = depth / focal;
      const level = units > 4 ? 3 : units > 2 ? 2 : units > 1 ? 1 : 0;
      const c = mips[level][
        (wrap(t, h) >> level) * (w >> level) + (wrap(s, w) >> level)
      ];
      // liquids are as bright as their texture, colormap row 31; the rest has
      // half its light again, as the game's screen is brighter than a colormap
      const lit = light === null ? 0 : lightAt(light, s, t) * 3 >> 3;
      const row = name.startsWith("*") ? 31 : Math.max(0, 63 - lit);
      out[py * width + px] = colormap[row * 256 + c];
    }
  }
  return out;
}
