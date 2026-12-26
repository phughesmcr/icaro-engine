// The base's room generator (docs/wiki/base-content.md; web-only tooling):
// a description of a closed, axis-aligned box room in, a BSP29 file out. It is
// grown from synthetic_bsp.ts, which writes the lumps. Plain TypeScript with no
// Deno or Node API, and only + - * / and comparisons on the way to a lump byte
// (no sin, pow or sqrt; raster.ts), so the pak's SHA-256 holds
// everywhere.
//
// The room spans (0, 0, 0) to size, and its walls are solid on the outside.
// The tree is a chain of six nodes, one per wall, whose back or front is the
// solid leaf; the one empty leaf is the room. Every wall is cut into tiles of
// ROOM_TILE units, so no face has more than 9 x 9 lightmap samples (the loader
// refuses extents over 2000, and id's compilers split at 240). There is no vis
// (every leaf sees every leaf).
//
// The clip hulls are the same six planes, moved by Quake's hull sizes
// (Mod_LoadClipnodes): in hull 1 the floor is 24 units up, the ceiling 32 down
// and the walls 16 in; in hull 2 the ceiling is 64 down and the walls 32 in.
// An optional exit is a brush model (*1) the size of its box, for a
// trigger_changelevel: it has no faces (a trigger isn't drawn) but has all
// three hulls, grown the other way. A test can add other entities, with or
// without such a box.

import * as bspfile from "../../../src/sim/model/bspfile.ts";
import { Maptex_Floor, Maptex_Wall } from "./maptex.ts";
import { Image } from "./raster.ts";
import type { Vec3 } from "./vec.ts";
import {
  type SyntheticModel,
  type SyntheticNode,
  writeMap,
} from "../../../tools/formats/synthetic_bsp.ts";

/** A Vec3 of the map's own, as writeMap takes them */
type MapVec3 = [x: number, y: number, z: number];

/** An axis: x, y or z */
type Axis = 0 | 1 | 2;

/** Bounds of a player or monster about its origin */
export interface RoomHull {
  mins: Vec3;
  maxs: Vec3;
}

/**
 * A checked room description (content/base/maps/<name>.json, which Room_Parse
 * reads)
 */
export interface RoomDescription {
  /** Text for worldspawn's message (no quotes) */
  title: string;
  /** In units, multiples of 16, each 128 to 2048 */
  size: Vec3;
  /** Lightmap values, 0 to 255 (128 is the texture's own brightness) */
  light: readonly [lowest: number, highest: number];
  /**
   * For info_player_start, where the player's hull fits and its feet are on or
   * above the floor
   */
  start: { origin: Vec3; angle: number };
  /**
   * Further places for players, facing start.angle, each ROOM_SPAWN_GAP or more
   * along x or y from the start and from each other, none touching the exit
   * box. Each gets an info_player_coop; each, and the start, an
   * info_player_deathmatch
   */
  spawns?: readonly Vec3[];
  /** A trigger_changelevel to map, a box inside the room */
  exit?: { map: string; mins: Vec3; maxs: Vec3 };
}

/** An entity's keys and, if it is a brush model, its box */
export type RoomEntity =
  & { keys: Readonly<Record<string, string>> }
  & ({ mins?: undefined; maxs?: undefined } | { mins: Vec3; maxs: Vec3 });

/** Units per face tile: its lightmap is 9 x 9 samples at most */
export const ROOM_TILE = 128;

/**
 * The least distance along x or y between two spawn points: more than the 84
 * units within which the base's QuakeC calls a spot taken
 */
export const ROOM_SPAWN_GAP = 96;

/** Bounds of the player (hull 1) and the shambler (hull 2), from Mod_LoadClipnodes */
export const ROOM_HULLS: readonly [null, RoomHull, RoomHull] = [
  null,
  { mins: [-16, -16, -24], maxs: [16, 16, 32] },
  { mins: [-32, -32, -24], maxs: [32, 32, 64] },
];

const AXES: readonly Axis[] = [0, 1, 2];

const LEAF_SOLID = 0;
const LEAF_EMPTY = 1;

/** A texture coordinate's unit vector: the axis it runs along, and which way */
type TexAxis = readonly [axis: Axis, sign: 1 | -1];

/** How a wall's texture lies on it */
interface Texinfo {
  miptex: number;
  s: TexAxis;
  t: TexAxis;
}

/** A texinfo per wall plane's axis */
const TEXINFOS: readonly [Texinfo, Texinfo, Texinfo] = [
  // x walls: s = y, t = -z
  { miptex: 1, s: [1, 1], t: [2, -1] },
  // y walls: s = x, t = -z
  { miptex: 1, s: [0, 1], t: [2, -1] },
  // floor and ceiling: s = x, t = y
  { miptex: 0, s: [0, 1], t: [1, 1] },
];

/**
 * The s (st "s") or t texture coordinate of a point on a wall whose plane is
 * normal to axis, as the room's texinfos map it
 */
export function Room_TexCoord(
  axis: Axis,
  st: "s" | "t",
  x: number,
  y: number,
  z: number,
): number {
  const [i, sign] = TEXINFOS[axis][st];
  return sign * (i === 0 ? x : i === 1 ? y : z);
}

function fail(name: string, message: string): never {
  throw new Error("Room_Parse: " + name + ": " + message);
}

function isInt(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isVec(v: unknown, multiple: number): v is Vec3 {
  return Array.isArray(v) && v.length === 3 &&
    v.every((n: unknown) => isInt(n) && n % multiple === 0);
}

function readVec(
  name: string,
  what: string,
  v: unknown,
  multiple: number,
): Vec3 {
  if (isVec(v, multiple)) return v;
  return fail(
    name,
    what + " must be three integers, multiples of " + multiple,
  );
}

function isLight(v: unknown): v is RoomDescription["light"] {
  return Array.isArray(v) && v.length === 2 &&
    v.every((n: unknown) => isInt(n) && n >= 0 && n <= 255) && v[0] <= v[1];
}

/**
 * Checks a room description (the parsed contents of content/base/maps/<name>.json) and
 * returns it. Throws a message that names the map and the field.
 */
export function Room_Parse(name: string, desc: unknown): RoomDescription {
  if (isObject(desc) === false) fail(name, "not an object");
  const title = desc.title;
  if (
    typeof title !== "string" ||
    /^[\x20-\x7e]*$/.test(title) === false || title.includes('"')
  ) {
    fail(name, "title must be printable ASCII without a quote");
  }
  const size = readVec(name, "size", desc.size, 16);
  for (const n of size) {
    if (n < 128 || n > 2048) fail(name, "size must be 128 to 2048 each");
  }
  const light = desc.light;
  if (isLight(light) === false) {
    fail(name, "light must be [ lowest, highest ], integers 0 to 255");
  }
  if (isObject(desc.start) === false) fail(name, "no start");
  const origin = readVec(name, "start.origin", desc.start.origin, 1);
  const angle = desc.start.angle;
  if (isInt(angle) === false) {
    fail(name, "start.angle must be an integer");
  }
  const hull = ROOM_HULLS[1];
  const checkFits = (what: string, at: Vec3) => {
    for (let a = 0; a < 3; a++) {
      const lo = -hull.mins[a];
      const hi = size[a] - hull.maxs[a];
      if (at[a] < lo || at[a] > hi) {
        fail(name, what + "[" + a + "] must be " + lo + " to " + hi);
      }
    }
  };
  checkFits("start.origin", origin);
  const room: RoomDescription = {
    title,
    size,
    light,
    start: { origin, angle },
  };
  if (desc.exit !== undefined) {
    room.exit = parseExit(name, desc.exit, size);
  }
  if (desc.spawns !== undefined) {
    if (Array.isArray(desc.spawns) === false) {
      fail(name, "spawns must be a list");
    }
    const exit = room.exit;
    const spawns: Vec3[] = [];
    for (let i = 0; i < desc.spawns.length; i++) {
      const what = "spawns[" + i + "]";
      const at = readVec(name, what, desc.spawns[i], 1);
      checkFits(what, at);
      for (const other of [origin, ...spawns]) {
        if (
          Math.abs(at[0] - other[0]) < ROOM_SPAWN_GAP &&
          Math.abs(at[1] - other[1]) < ROOM_SPAWN_GAP
        ) {
          fail(name, what + " is too near another spawn point");
        }
      }
      spawns.push(at);
      // a player there would leave the level on arriving; the 2 is the
      // unit the engine grows both boxes by
      if (
        exit !== undefined &&
        [0, 1, 2].every((a) =>
          at[a] + hull.maxs[a] + 2 > exit.mins[a] &&
          at[a] + hull.mins[a] - 2 < exit.maxs[a]
        )
      ) {
        fail(name, what + " touches the exit");
      }
    }
    room.spawns = spawns;
  }
  return room;
}

function parseExit(
  name: string,
  exit: unknown,
  size: Vec3,
): RoomDescription["exit"] {
  if (
    isObject(exit) === false || typeof exit.map !== "string" ||
    /^[a-z0-9_]+$/.test(exit.map) === false
  ) {
    fail(name, "exit.map must be a map name");
  }
  const mins = readVec(name, "exit.mins", exit.mins, 16);
  const maxs = readVec(name, "exit.maxs", exit.maxs, 16);
  for (let a = 0; a < 3; a++) {
    if (mins[a] < 0 || maxs[a] > size[a] || mins[a] >= maxs[a]) {
      fail(name, "exit must be a box inside the room");
    }
  }
  return { map: exit.map, mins, maxs };
}

const AXIS_NORMALS: readonly [MapVec3, MapVec3, MapVec3] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Collects unique planes (axial, normal +axis); returns their index */
class Planes {
  readonly list: { normal: MapVec3; dist: number; type: Axis }[] = [];
  private readonly index = new Map<string, number>();

  get(axis: Axis, dist: number): number {
    const key = axis + ":" + dist;
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.list.length;
      this.index.set(key, i);
      this.list.push({ normal: AXIS_NORMALS[axis], dist: dist, type: axis });
    }
    return i;
  }
}

/** An axial plane, facing along +axis */
type AxisPlane = readonly [axis: Axis, dist: number];

/** A test of a tree: its plane, and the children in front and behind */
type TreeTest = [planenum: number, front: number, back: number];

/**
 * The six planes of a box, in tree order (x low, x high, y low, ...), for hull
 * (null for hull 0, exact). The box is a room (the region is empty, the outside
 * solid) or a brush (the other way round): the hull moves a room's planes in by
 * the hull's bounds, a brush's out.
 */
function boxPlanes(
  lo: Vec3,
  hi: Vec3,
  room: boolean,
  hull: RoomHull | null,
): AxisPlane[] {
  const out: AxisPlane[] = [];
  for (const a of AXES) {
    let dlo = lo[a];
    let dhi = hi[a];
    if (hull !== null) {
      dlo -= room ? hull.mins[a] : hull.maxs[a];
      dhi -= room ? hull.maxs[a] : hull.mins[a];
    }
    out.push([a, dlo], [a, dhi]);
  }
  return out;
}

/**
 * The chain of six tests over boxPlanes. The box is in front of a low plane and
 * behind a high one, so the other side is outside. outside and inside are the
 * children the caller encodes (a leaf or contents); next(n) is the child that
 * continues the chain at test n.
 */
function chain(
  planes: Planes,
  box: readonly AxisPlane[],
  outside: number,
  inside: number,
  next: (n: number) => number,
): TreeTest[] {
  const out: TreeTest[] = [];
  for (let n = 0; n < 6; n++) {
    const p = planes.get(box[n][0], box[n][1]);
    const follow = n === 5 ? inside : next(n + 1);
    out.push((n & 1) === 0 ? [p, follow, outside] : [p, outside, follow]);
  }
  return out;
}

/** Vertices and edges, shared between faces, for a face's surfedges */
class Geometry {
  readonly vertexes: MapVec3[] = [];
  private readonly vertexIndex = new Map<string, number>();
  /** Edge 0 is never used (a surfedge's sign needs it) */
  readonly edges: [from: number, to: number][] = [[0, 0]];
  private readonly edgeIndex = new Map<string, number>();
  readonly surfedges: number[] = [];

  vertex(p: MapVec3): number {
    const key = p.join(",");
    let i = this.vertexIndex.get(key);
    if (i === undefined) {
      i = this.vertexes.length;
      this.vertexIndex.set(key, i);
      this.vertexes.push(p);
    }
    return i;
  }

  /** Adds a face's loop of points; returns its firstedge */
  loop(points: readonly MapVec3[]): number {
    const first = this.surfedges.length;
    const ids = points.map((p) => this.vertex(p));
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      const key = Math.min(a, b) + ":" + Math.max(a, b);
      let e = this.edgeIndex.get(key);
      if (e === undefined) {
        e = this.edges.length;
        this.edgeIndex.set(key, e);
        this.edges.push([a, b]);
      }
      // A surfedge walks its edge forwards (positive) or backwards
      this.surfedges.push(this.edges[e][0] === a ? e : -e);
    }
    return first;
  }
}

/**
 * The light at a point of the room, 0 to 255, from a light above the room's
 * middle that falls off with the square of the distance:
 * lowest + (highest - lowest) * K / (K + d^2).
 */
export function Room_Light(
  desc: RoomDescription,
  x: number,
  y: number,
  z: number,
): number {
  const [lowest, highest] = desc.light;
  const size = desc.size;
  const lx = size[0] / 2;
  const ly = size[1] / 2;
  const lz = size[2] * 3 / 4;
  const k = (size[0] * size[0] + size[1] * size[1] + size[2] * size[2]) / 4;
  const d2 = (x - lx) * (x - lx) + (y - ly) * (y - ly) + (z - lz) * (z - lz);
  const v = Math.floor(lowest + (highest - lowest) * k / (k + d2));
  return Math.max(0, Math.min(255, v));
}

/** A face of a wall, as the lump has it, and what its lightmap is made from */
interface Face {
  planenum: number;
  side: 0 | 1;
  firstedge: number;
  numedges: number;
  texinfo: Axis;
  styles: [number, number, number, number];
  lightofs: number;
  axis: Axis;
  dist: number;
  texturemins: readonly [s: number, t: number];
  samples: readonly [s: number, t: number];
}

/**
 * The lightmap of one face: (extent_s / 16 + 1) x (extent_t / 16 + 1) bytes
 * (CalcSurfaceExtents), one per 16 units.
 */
function lightmap(
  desc: RoomDescription,
  face: Face,
  info: Texinfo,
): Uint8Array {
  const out = new Uint8Array(face.samples[0] * face.samples[1]);
  for (let j = 0; j < face.samples[1]; j++) {
    for (let i = 0; i < face.samples[0]; i++) {
      const p = [0, 0, 0];
      p[face.axis] = face.dist;
      p[info.s[0]] = info.s[1] * (face.texturemins[0] + i * 16);
      p[info.t[0]] = info.t[1] * (face.texturemins[1] + j * 16);
      out[j * face.samples[0] + i] = Room_Light(desc, p[0], p[1], p[2]);
    }
  }
  return out;
}

/** The entities lump's text; those with a box are the brush models, in turn */
function entityText(
  desc: RoomDescription,
  entities: readonly RoomEntity[],
): string {
  const kv = (pairs: readonly (readonly [key: string, value: string])[]) =>
    "{\n" + pairs.map(([k, v]) => '"' + k + '" "' + v + '"\n').join("") + "}\n";
  let text = kv([["classname", "worldspawn"], ["message", desc.title]]);
  text += kv([
    ["classname", "info_player_start"],
    ["origin", desc.start.origin.join(" ")],
    ["angle", String(desc.start.angle)],
  ]);
  if (desc.spawns !== undefined) {
    const point = (classname: string, origin: Vec3) =>
      kv([
        ["classname", classname],
        ["origin", origin.join(" ")],
        ["angle", String(desc.start.angle)],
      ]);
    for (const origin of desc.spawns) {
      text += point("info_player_coop", origin);
    }
    for (const origin of [desc.start.origin, ...desc.spawns]) {
      text += point("info_player_deathmatch", origin);
    }
  }
  let model = 0;
  for (const e of entities) {
    const pairs = Object.entries(e.keys);
    if (e.mins !== undefined) pairs.push(["model", "*" + ++model]);
    text += kv(pairs);
  }
  return text;
}

/**
 * desc: a checked description (Room_Parse). extra: more entities, for tests.
 * Returns the BSP29 file's bytes.
 */
export function Room_Build(
  desc: RoomDescription,
  extra: readonly RoomEntity[] = [],
): Uint8Array {
  const entities: readonly RoomEntity[] = desc.exit === undefined ? extra : [{
    keys: { classname: "trigger_changelevel", map: desc.exit.map },
    mins: desc.exit.mins,
    maxs: desc.exit.maxs,
  }, ...extra];
  const size: MapVec3 = [...desc.size];
  const zero: MapVec3 = [0, 0, 0];
  const planes = new Planes();
  const geometry = new Geometry();

  // The faces, six walls in tree order, tile by tile
  const faces: Face[] = [];
  const nodeFaces: (readonly [firstface: number, numfaces: number])[] = [];
  const textures = [Maptex_Floor(), Maptex_Wall()];
  for (let n = 0; n < 6; n++) {
    const axis = AXES[n >> 1];
    const high = (n & 1) === 1;
    const dist = high ? size[axis] : 0;
    const planenum = planes.get(axis, dist);
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const info = TEXINFOS[axis];
    const firstface = faces.length;
    for (let v0 = 0; v0 < size[v]; v0 += ROOM_TILE) {
      for (let u0 = 0; u0 < size[u]; u0 += ROOM_TILE) {
        const u1 = Math.min(u0 + ROOM_TILE, size[u]);
        const v1 = Math.min(v0 + ROOM_TILE, size[v]);
        const at = (pu: number, pv: number): MapVec3 => {
          const p: MapVec3 = [0, 0, 0];
          p[axis] = dist;
          p[u] = pu;
          p[v] = pv;
          return p;
        };
        // u x v is +axis, so p00 p10 p11 p01 runs counter-clockwise seen from
        // +axis. Quake's faces run clockwise seen from the front: the front
        // of a low wall faces +axis, a high wall's faces -axis (side 1).
        const ccw = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
        const points = high ? ccw : [ccw[0], ccw[3], ccw[2], ccw[1]];

        // The extents CalcSurfaceExtents will compute, from the same points
        const texturemins: [number, number] = [0, 0];
        const samples: [number, number] = [0, 0];
        for (let c = 0; c < 2; c++) {
          const axisOf = c === 0 ? info.s : info.t;
          let lo = Infinity;
          let hi = -Infinity;
          for (const p of points) {
            const val = axisOf[1] * p[axisOf[0]];
            lo = Math.min(lo, val);
            hi = Math.max(hi, val);
          }
          const bmins = Math.floor(lo / 16);
          const bmaxs = Math.ceil(hi / 16);
          texturemins[c] = bmins * 16;
          samples[c] = bmaxs - bmins + 1;
        }
        faces.push({
          planenum: planenum,
          side: high ? 1 : 0,
          firstedge: geometry.loop(points),
          numedges: 4,
          texinfo: axis,
          styles: [0, 255, 255, 255],
          lightofs: 0,
          axis: axis,
          dist: dist,
          texturemins: texturemins,
          samples: samples,
        });
      }
    }
    nodeFaces.push([firstface, faces.length - firstface]);
  }

  const maps: Uint8Array[] = [];
  let lightBytes = 0;
  for (const f of faces) {
    const m = lightmap(desc, f, TEXINFOS[f.texinfo]);
    f.lightofs = lightBytes;
    lightBytes += m.length;
    maps.push(m);
  }
  const lighting = new Uint8Array(lightBytes);
  let ofs = 0;
  for (const m of maps) {
    lighting.set(m, ofs);
    ofs += m.length;
  }

  // Hull 0: the nodes. The world's chain first, then the boxes'.
  const room = boxPlanes(zero, size, true, null);
  const nodes: SyntheticNode[] = chain(
    planes,
    room,
    -1 - LEAF_SOLID,
    -1 - LEAF_EMPTY,
    (n) => n,
  ).map(([planenum, front, back], n) => ({
    planenum: planenum,
    children: [front, back],
    mins: zero,
    maxs: size,
    firstface: nodeFaces[n][0],
    numfaces: nodeFaces[n][1],
  }));

  // Hulls 1 and 2: a chain of six clipnodes each, the world's, then the boxes'
  const clipnodes: TreeTest[] = [];
  const addHull = (
    box: readonly [mins: Vec3, maxs: Vec3],
    room: boolean,
    hull: RoomHull,
  ) => {
    const first = clipnodes.length;
    const contents = room ?
      [bspfile.CONTENTS_SOLID, bspfile.CONTENTS_EMPTY] :
      [bspfile.CONTENTS_EMPTY, bspfile.CONTENTS_SOLID];
    for (
      const c of chain(
        planes,
        boxPlanes(box[0], box[1], room, hull),
        contents[0],
        contents[1],
        (n) => first + n,
      )
    ) {
      clipnodes.push(c);
    }
    return first;
  };
  const world: readonly [Vec3, Vec3] = [zero, size];
  const models: SyntheticModel[] = [{
    mins: zero,
    maxs: size,
    origin: zero,
    headnode: [0, addHull(world, true, ROOM_HULLS[1]), 0, 0],
    visleafs: 1,
    firstface: 0,
    numfaces: faces.length,
  }];
  models[0].headnode[2] = addHull(world, true, ROOM_HULLS[2]);

  for (const { mins, maxs } of entities) {
    if (mins === undefined) continue;
    const box: readonly [Vec3, Vec3] = [mins, maxs];
    const firstnode = nodes.length;
    for (
      const [planenum, front, back] of chain(
        planes,
        boxPlanes(box[0], box[1], false, null),
        -1 - LEAF_EMPTY,
        -1 - LEAF_SOLID,
        (n) => firstnode + n,
      )
    ) {
      nodes.push({
        planenum: planenum,
        children: [front, back],
        mins: [...mins],
        maxs: [...maxs],
        firstface: 0,
        numfaces: 0,
      });
    }
    models.push({
      mins: [...mins],
      maxs: [...maxs],
      origin: zero,
      headnode: [
        firstnode,
        addHull(box, false, ROOM_HULLS[1]),
        addHull(box, false, ROOM_HULLS[2]),
        0,
      ],
      visleafs: 0,
      firstface: 0,
      numfaces: 0,
    });
  }

  return writeMap(false, {
    planes: planes.list,
    vertexes: geometry.vertexes,
    edges: geometry.edges,
    surfedges: geometry.surfedges,
    texinfo: TEXINFOS.map((t) => {
      const sAxis: [number, number, number, number] = [0, 0, 0, 0];
      const tAxis: [number, number, number, number] = [0, 0, 0, 0];
      sAxis[t.s[0]] = t.s[1];
      tAxis[t.t[0]] = t.t[1];
      return { vecs: [sAxis, tAxis], miptex: t.miptex, flags: 0 };
    }),
    textures: textures,
    faces: faces,
    marksurfaces: faces.map((_, i) => i),
    leafs: [
      {
        contents: bspfile.CONTENTS_SOLID,
        mins: zero,
        maxs: zero,
        firstmark: 0,
        nummark: 0,
        ambient: [0, 0, 0, 0],
      },
      {
        contents: bspfile.CONTENTS_EMPTY,
        mins: zero,
        maxs: size,
        firstmark: 0,
        nummark: faces.length,
        ambient: [0, 0, 0, 0],
      },
    ],
    nodes: nodes,
    clipnodes: clipnodes,
    visleafs: 1,
    lighting: lighting,
    entities: entityText(desc, entities),
    models: models,
  });
}

/** The angles a sketch shows, as x and y steps */
const COMPASS: ReadonlyMap<number, readonly [x: number, y: number]> = new Map([
  [0, [1, 0]],
  [90, [0, 1]],
  [180, [-1, 0]],
  [270, [0, -1]],
]);

/**
 * A top-down sketch of a room, one pixel per 2 units, +y up, in palette
 * indices of the blue-grey ramp: the floor with its tile seams, the walls, the
 * exit box and the player start with its facing (for base-render; not part of
 * the pak). Returns an Image.
 */
export function Room_Sketch(desc: RoomDescription): Image {
  const margin = 8;
  const w = desc.size[0] / 2;
  const h = desc.size[1] / 2;
  const image = new Image(w + margin * 2, h + margin * 2, 33);
  // map (x, y) to a pixel: y runs up
  const px = (x: number) => margin + Math.floor(x / 2);
  const py = (y: number) => margin + h - Math.floor(y / 2);
  image.rect(margin, margin, margin + w, margin + h, 37);
  for (let x = 0; x <= desc.size[0]; x += ROOM_TILE) {
    image.rect(px(x), margin, px(x) + 1, margin + h, 35);
  }
  for (let y = 0; y <= desc.size[1]; y += ROOM_TILE) {
    image.rect(margin, py(y), margin + w, py(y) + 1, 35);
  }
  if (desc.exit !== undefined) {
    image.rect(
      px(desc.exit.mins[0]),
      py(desc.exit.maxs[1]),
      px(desc.exit.maxs[0]),
      py(desc.exit.mins[1]),
      103,
    );
  }
  // the walls, over the edge
  image.rect(margin - 3, margin - 3, margin + w + 3, margin, 44);
  image.rect(margin - 3, margin + h, margin + w + 3, margin + h + 3, 44);
  image.rect(margin - 3, margin, margin, margin + h, 44);
  image.rect(margin + w, margin, margin + w + 3, margin + h, 44);
  // the start: a square, and a line of its angle (0 east, 90 north)
  const [sx, sy] = desc.start.origin;
  image.rect(px(sx) - 3, py(sy) - 3, px(sx) + 4, py(sy) + 4, 15);
  const dir = COMPASS.get(((desc.start.angle % 360) + 360) % 360);
  if (dir !== undefined) {
    for (let i = 4; i < 12; i++) {
      image.set(px(sx) + dir[0] * i, py(sy) - dir[1] * i, 15);
    }
  }
  return image;
}
