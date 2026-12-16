// The base's room generator (docs/base-content.md, "Maps"; web-only tooling):
// a description of a closed, axis-aligned box room in, a BSP29 file out. It is
// grown from synthetic_bsp.js, which writes the lumps. Plain JavaScript with no
// Deno or Node API, and only + - * / and comparisons on the way to a lump byte
// (no sin, pow or sqrt; raster.js), so the pak's SHA-256 holds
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
import { Maptex_Floor, Maptex_Wall } from "./maptex.js";
import { Image } from "./raster.js";
import { writeMap } from "../../../tools/formats/synthetic_bsp.js";

/** Units per face tile: its lightmap is 9 x 9 samples at most */
export const ROOM_TILE = 128;

/**
 * The least distance along x or y between two spawn points: more than the 84
 * units within which the base's QuakeC calls a spot taken
 */
export const ROOM_SPAWN_GAP = 96;

/** Bounds of the player (hull 1) and the shambler (hull 2), from Mod_LoadClipnodes */
export const ROOM_HULLS = [
  null,
  { mins: [-16, -16, -24], maxs: [16, 16, 32] },
  { mins: [-32, -32, -24], maxs: [32, 32, 64] },
];

const LEAF_SOLID = 0;
const LEAF_EMPTY = 1;

/** A texinfo per wall plane's axis: the texture, then s and t as unit vectors */
const TEXINFOS = [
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
export function Room_TexCoord(axis, st, x, y, z) {
  const [i, sign] = TEXINFOS[axis][st];
  return sign * (i === 0 ? x : i === 1 ? y : z);
}

function fail(name, message) {
  throw new Error("Room_Parse: " + name + ": " + message);
}

function isInt(n) {
  return typeof n === "number" && Number.isInteger(n);
}

function checkVec(name, what, v, multiple) {
  if (
    Array.isArray(v) === false || v.length !== 3 ||
    v.every((n) => isInt(n) && n % multiple === 0) === false
  ) {
    fail(name, what + " must be three integers, multiples of " + multiple);
  }
}

/**
 * Checks a room description (the parsed contents of content/base/maps/<name>.json) and
 * returns it. Throws a message that names the map and the field.
 *
 *   title:  text for worldspawn's message (no quotes)
 *   size:   [ x, y, z ] in units, multiples of 16, each 128 to 2048
 *   light:  [ lowest, highest ] lightmap value, 0 to 255 (128 is the
 *           texture's own brightness)
 *   start:  { origin: [ x, y, z ], angle } for info_player_start, where the
 *           player's hull fits and its feet are on or above the floor
 *   spawns: optional list of further places for players, as start.origin and
 *           facing start.angle, each ROOM_SPAWN_GAP or more along x or y from
 *           the start and from each other, none touching the exit box. Each
 *           gets an info_player_coop; each, and the start, an
 *           info_player_deathmatch
 *   exit:   optional { map, mins, maxs }: a trigger_changelevel to <map>, a
 *           box inside the room
 */
export function Room_Parse(name, desc) {
  if (typeof desc !== "object" || desc === null) fail(name, "not an object");
  if (
    typeof desc.title !== "string" ||
    /^[\x20-\x7e]*$/.test(desc.title) === false || desc.title.includes('"')
  ) {
    fail(name, "title must be printable ASCII without a quote");
  }
  checkVec(name, "size", desc.size, 16);
  for (const n of desc.size) {
    if (n < 128 || n > 2048) fail(name, "size must be 128 to 2048 each");
  }
  if (
    Array.isArray(desc.light) === false || desc.light.length !== 2 ||
    desc.light.every((n) => isInt(n) && n >= 0 && n <= 255) === false ||
    desc.light[0] > desc.light[1]
  ) {
    fail(name, "light must be [ lowest, highest ], integers 0 to 255");
  }
  const start = desc.start;
  if (typeof start !== "object" || start === null) fail(name, "no start");
  checkVec(name, "start.origin", start.origin, 1);
  if (isInt(start.angle) === false) {
    fail(name, "start.angle must be an integer");
  }
  const hull = ROOM_HULLS[1];
  const checkFits = (what, origin) => {
    for (let a = 0; a < 3; a++) {
      const lo = -hull.mins[a];
      const hi = desc.size[a] - hull.maxs[a];
      if (origin[a] < lo || origin[a] > hi) {
        fail(name, what + "[" + a + "] must be " + lo + " to " + hi);
      }
    }
  };
  checkFits("start.origin", start.origin);
  if (desc.exit !== undefined) {
    const exit = desc.exit;
    if (
      typeof exit.map !== "string" || /^[a-z0-9_]+$/.test(exit.map) === false
    ) {
      fail(name, "exit.map must be a map name");
    }
    checkVec(name, "exit.mins", exit.mins, 16);
    checkVec(name, "exit.maxs", exit.maxs, 16);
    for (let a = 0; a < 3; a++) {
      if (
        exit.mins[a] < 0 || exit.maxs[a] > desc.size[a] ||
        exit.mins[a] >= exit.maxs[a]
      ) {
        fail(name, "exit must be a box inside the room");
      }
    }
  }
  if (desc.spawns !== undefined) {
    if (Array.isArray(desc.spawns) === false) {
      fail(name, "spawns must be a list");
    }
    const taken = [start.origin];
    for (let i = 0; i < desc.spawns.length; i++) {
      const what = "spawns[" + i + "]";
      const origin = desc.spawns[i];
      checkVec(name, what, origin, 1);
      checkFits(what, origin);
      for (const other of taken) {
        if (
          Math.abs(origin[0] - other[0]) < ROOM_SPAWN_GAP &&
          Math.abs(origin[1] - other[1]) < ROOM_SPAWN_GAP
        ) {
          fail(name, what + " is too near another spawn point");
        }
      }
      taken.push(origin);
      const exit = desc.exit;
      // a player there would leave the level on arriving; the 2 is the
      // unit the engine grows both boxes by
      if (
        exit !== undefined &&
        [0, 1, 2].every((a) =>
          origin[a] + hull.maxs[a] + 2 > exit.mins[a] &&
          origin[a] + hull.mins[a] - 2 < exit.maxs[a]
        )
      ) {
        fail(name, what + " touches the exit");
      }
    }
  }
  return desc;
}

/** Collects unique planes (axial, normal +axis); returns their index */
class Planes {
  constructor() {
    this.list = [];
    this.index = new Map();
  }

  get(axis, dist) {
    const key = axis + ":" + dist;
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.list.length;
      this.index.set(key, i);
      const normal = [0, 0, 0];
      normal[axis] = 1;
      this.list.push({ normal: normal, dist: dist, type: axis });
    }
    return i;
  }
}

/**
 * The six planes of a box, in tree order (x low, x high, y low, ...) as
 * [ axis, dist ], for hull (null for hull 0, exact). The box is a room (the
 * region is empty, the outside solid) or a brush (the other way round): the
 * hull moves a room's planes in by the hull's bounds, a brush's out.
 */
function boxPlanes(lo, hi, room, hull) {
  const out = [];
  for (let a = 0; a < 3; a++) {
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
 * The chain of six tests over boxPlanes, as [ planenum, front, back ] each. The
 * box is in front of a low plane and behind a high one, so the other side is
 * outside. outside and inside are the children the caller encodes (a leaf or
 * contents); next(n) is the child that continues the chain at test n.
 */
function chain(planes, box, outside, inside, next) {
  const out = [];
  for (let n = 0; n < 6; n++) {
    const p = planes.get(box[n][0], box[n][1]);
    const follow = n === 5 ? inside : next(n + 1);
    out.push((n & 1) === 0 ? [p, follow, outside] : [p, outside, follow]);
  }
  return out;
}

/** Vertices and edges, shared between faces, for a face's surfedges */
class Geometry {
  constructor() {
    this.vertexes = [];
    this.vertexIndex = new Map();
    this.edges = [[0, 0]]; // edge 0 is never used (a surfedge's sign needs it)
    this.edgeIndex = new Map();
    this.surfedges = [];
  }

  vertex(p) {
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
  loop(points) {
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
export function Room_Light(desc, x, y, z) {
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

/**
 * The lightmap of one face: (extent_s / 16 + 1) x (extent_t / 16 + 1) bytes
 * (CalcSurfaceExtents), one per 16 units.
 */
function lightmap(desc, face, info) {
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
function entityText(desc, entities) {
  const kv = (pairs) =>
    "{\n" + pairs.map(([k, v]) => '"' + k + '" "' + v + '"\n').join("") + "}\n";
  let text = kv([["classname", "worldspawn"], ["message", desc.title]]);
  text += kv([
    ["classname", "info_player_start"],
    ["origin", desc.start.origin.join(" ")],
    ["angle", String(desc.start.angle)],
  ]);
  if (desc.spawns !== undefined) {
    const point = (classname, origin) =>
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
 * desc: a checked description (Room_Parse). extra: more entities, for tests,
 * each { keys, mins, maxs }, with mins and maxs for a brush model of that box.
 * Returns the BSP29 file's bytes.
 */
export function Room_Build(desc, extra = []) {
  const entities = desc.exit === undefined ? extra : [{
    keys: { classname: "trigger_changelevel", map: desc.exit.map },
    mins: desc.exit.mins,
    maxs: desc.exit.maxs,
  }, ...extra];
  const size = desc.size;
  const zero = [0, 0, 0];
  const planes = new Planes();
  const geometry = new Geometry();

  // The faces, six walls in tree order, tile by tile
  const faces = [];
  const nodeFaces = []; // [ firstface, numfaces ] per node
  const textures = [Maptex_Floor(), Maptex_Wall()];
  const texinfoOf = (axis) => axis === 2 ? 2 : axis;
  for (let n = 0; n < 6; n++) {
    const axis = n >> 1;
    const high = (n & 1) === 1;
    const dist = high ? size[axis] : 0;
    const planenum = planes.get(axis, dist);
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const info = TEXINFOS[texinfoOf(axis)];
    const firstface = faces.length;
    for (let v0 = 0; v0 < size[v]; v0 += ROOM_TILE) {
      for (let u0 = 0; u0 < size[u]; u0 += ROOM_TILE) {
        const u1 = Math.min(u0 + ROOM_TILE, size[u]);
        const v1 = Math.min(v0 + ROOM_TILE, size[v]);
        const at = (pu, pv) => {
          const p = [0, 0, 0];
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
        const texturemins = [0, 0];
        const samples = [0, 0];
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
          texinfo: texinfoOf(axis),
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

  const maps = [];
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
  const nodes = chain(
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
  const clipnodes = [];
  const addHull = (box, room, hull) => {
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
  const world = [zero, size];
  const models = [{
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
    const box = [mins, maxs];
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
        mins: mins,
        maxs: maxs,
        firstface: 0,
        numfaces: 0,
      });
    }
    models.push({
      mins: mins,
      maxs: maxs,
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
    texinfos: TEXINFOS.map((t) => {
      const vecs = [[0, 0, 0, 0], [0, 0, 0, 0]];
      vecs[0][t.s[0]] = t.s[1];
      vecs[1][t.t[0]] = t.t[1];
      return { vecs: vecs, miptex: t.miptex, flags: 0 };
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

/**
 * A top-down sketch of a room, one pixel per 2 units, +y up, in palette
 * indices of the blue-grey ramp: the floor with its tile seams, the walls, the
 * exit box and the player start with its facing (for base-render; not part of
 * the pak). Returns an Image.
 */
export function Room_Sketch(desc) {
  const margin = 8;
  const w = desc.size[0] / 2;
  const h = desc.size[1] / 2;
  const image = new Image(w + margin * 2, h + margin * 2, 33);
  // map (x, y) to a pixel: y runs up
  const px = (x) => margin + Math.floor(x / 2);
  const py = (y) => margin + h - Math.floor(y / 2);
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
  const dirs = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] };
  const dir = dirs[((desc.start.angle % 360) + 360) % 360];
  if (dir !== undefined) {
    for (let i = 4; i < 12; i++) {
      image.set(px(sx) + dir[0] * i, py(sy) - dir[1] * i, 15);
    }
  }
  return image;
}
