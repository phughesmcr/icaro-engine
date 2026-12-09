// The npc game's models and sound: progs/npc.mdl (Grix: a flower-headed,
// tailed figure with a walk cycle), progs/button.mdl (a wall button, up and
// pressed) and sound/npc/tune.wav (what the button plays). GPL-2.0-or-later,
// written for Icaro. Run from the repository root:
//
//   deno run --allow-write=games/npc/build games/npc/gen/assets.js games/npc/build
//
// Plain JavaScript with + - * / and comparisons only (no sin, cos or sqrt, so
// circles are tables of unit vectors), so the files are the same bytes on every
// platform. Every polygon is one flat colour of the palette (a 64 x 64 skin of
// 8 x 8 tiles, one per colour used), so the models need no painting.

import { WAV_RATE, Wav_Write } from "../../../tools/formats/wav.js";

const MDL_IDENT = 0x4f504449;
const MDL_VERSION = 6;
const SKIN_SIZE = 64;
const TILE = 8;

/** Corner (a, b, c) of a box is index a * 4 + b * 2 + c; a, b, c pick hi or lo. */
const FACES = [
  [4, 6, 7, 5], // +x
  [0, 1, 3, 2], // -x
  [2, 3, 7, 6], // +y
  [0, 4, 5, 1], // -y
  [1, 5, 7, 3], // +z
  [0, 2, 6, 4], // -z
];

/** The engine's normal table (anorm_dots) index closest to each face normal */
const FACE_NORMALS = [52, 143, 32, 104, 5, 84];
const NORMAL_FRONT = 52; // +x
const NORMAL_BACK = 143; // -x

/**
 * Lighting normals: for each direction (x, y, z in -1..1) the index of the
 * engine's table of 162 normals (anorm_dots.ts) closest to it, as in
 * base/gen/player_mdl.js.
 */
const NORMALS = [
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
const INV_LENGTH = [0, 1, 0.7071067811865476, 0.5773502691896258];

/** The table normal closest to a direction, which need not be a unit vector. */
function NormalIndex(nx, ny, nz) {
  let best = NORMAL_FRONT;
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

// Palette rows, as base/gen/player_mdl.js names them (the rest are the nearest
// rows of gfx/palette.lmp to the colours Grix is drawn in)
const BLACK = 0;
const IRON_DARK = 4;
const PETAL = 235; // orange
const FACE = 254; // white
const SWEATER = 144; // the palette's nearest mauve to lilac
const SWEATER_DARK = 145;
const JEANS = 245;
const SHOE = 118;
const RED = 251;

/**
 * A part is a set of points per frame, `points(frame)` giving [x, y, z] for
 * each, and polygons over them: `v` lists point indices counter-clockwise seen
 * from outside, `nis` the lighting normal of each, `color` a palette row.
 * Polygons that meet at a point with the same colour and normal share its
 * vertex in the model.
 */

/**
 * A box: lo and hi corners, a colour per face (one number for all six), and
 * pose(frame) giving how far its top (c = 1) and bottom (c = 0) corners are
 * moved in that frame, so a leg can swing from the hip.
 */
function box(lo, hi, color, pose) {
  const none = () => ({ top: [0, 0, 0], bottom: [0, 0, 0] });
  const colors = Array.isArray(color) ? color : Array(6).fill(color);
  return {
    points: (frame) => {
      const p = (pose ?? none)(frame);
      const out = [];
      for (let a = 0; a < 2; a++) {
        for (let b = 0; b < 2; b++) {
          for (let c = 0; c < 2; c++) {
            const off = c === 1 ? p.top : p.bottom;
            out.push([
              (a === 1 ? hi[0] : lo[0]) + off[0],
              (b === 1 ? hi[1] : lo[1]) + off[1],
              (c === 1 ? hi[2] : lo[2]) + off[2],
            ]);
          }
        }
      }
      return out;
    },
    polys: FACES.map((v, i) => ({
      v,
      color: colors[i],
      nis: [FACE_NORMALS[i], FACE_NORMALS[i], FACE_NORMALS[i], FACE_NORMALS[i]],
    })),
  };
}

// Circles: unit vectors, counter-clockwise
const C6 = [[1, 0], [0.5, 0.866], [-0.5, 0.866], [-1, 0], [-0.5, -0.866], [
  0.5,
  -0.866,
]];
const C8 = [
  [1, 0],
  [0.7071, 0.7071],
  [0, 1],
  [-0.7071, 0.7071],
  [-1, 0],
  [-0.7071, -0.7071],
  [0, -1],
  [0.7071, -0.7071],
];
const C12 = [
  [1, 0],
  [0.866, 0.5],
  [0.5, 0.866],
  [0, 1],
  [-0.5, 0.866],
  [-0.866, 0.5],
  [-1, 0],
  [-0.866, -0.5],
  [-0.5, -0.866],
  [0, -1],
  [0.5, -0.866],
  [0.866, -0.5],
];

/**
 * A round solid: rings of n points (ring k at index k * n), joined by bands,
 * with lighting normals pointing out from each ring's centre. `colors` is one
 * per band (the last repeats); `caps` closes the first and last ring.
 */
function lathe(ringsAt, n, colors, caps) {
  const rings = ringsAt(0);
  const m = rings.length;
  const mid = rings.map((ring) => {
    const c = [0, 0, 0];
    for (const p of ring) for (let k = 0; k < 3; k++) c[k] += p[k] / n;
    return c;
  });
  const out = (k, i) =>
    NormalIndex(
      rings[k][i][0] - mid[k][0],
      rings[k][i][1] - mid[k][1],
      rings[k][i][2] - mid[k][2],
    );
  const polys = [];
  for (let k = 0; k < m - 1; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      polys.push({
        v: [k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i],
        color: colors[Math.min(k, colors.length - 1)],
        nis: [out(k, i), out(k, j), out(k + 1, j), out(k + 1, i)],
      });
    }
  }
  const dir = (a, b) => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  if (caps.includes("first")) {
    const d = dir(mid[1], mid[0]);
    const ni = NormalIndex(d[0], d[1], d[2]);
    polys.push({
      v: Array.from({ length: n }, (_, i) => n - 1 - i),
      color: colors[0],
      nis: Array(n).fill(ni),
    });
  }
  if (caps.includes("last")) {
    const d = dir(mid[m - 2], mid[m - 1]);
    const ni = NormalIndex(d[0], d[1], d[2]);
    polys.push({
      v: Array.from({ length: n }, (_, i) => (m - 1) * n + i),
      color: colors[colors.length - 1],
      nis: Array(n).fill(ni),
    });
  }
  return { points: (f) => ringsAt(f).flat(), polys };
}

/** A ring about the z axis, `rx` by `ry` wide. */
function ringZ(c, cx, cy, cz, rx, ry) {
  return c.map(([cos, sin]) => [cx + rx * cos, cy + ry * sin, cz]);
}

/** A ring about the x axis (a shoe), `ry` wide and `rz` tall. */
function ringX(c, cx, cy, cz, ry, rz) {
  return c.map(([cos, sin]) => [cx, cy + ry * cos, cz + rz * sin]);
}

/** A ring of radius r about an axis (0, dy, dz), as for an arm. */
function ringD(c, cx, cy, cz, dy, dz, r) {
  return c.map((
    [cos, sin],
  ) => [cx + r * cos, cy + r * sin * dz, cz - r * sin * dy]);
}

/** A ring of radius r about an axis (tx, 0, tz), as for the tail. */
function ringT(c, cx, cy, cz, tx, tz, r) {
  return c.map((
    [cos, sin],
  ) => [cx - r * sin * tz, cy + r * cos, cz + r * sin * tx]);
}

/**
 * A flat shape in the y-z plane from x0 to x1, a polygon `poly` of [y, z]
 * counter-clockwise seen from +x. `colors` gives the front (+x), back and edge
 * colours; `bob` moves it with the head.
 */
function extrude(x0, x1, poly, colors, bob) {
  const m = poly.length;
  const front = Array.from({ length: m }, (_, i) => i);
  const polys = [
    {
      v: front,
      color: colors.front,
      nis: Array(m).fill(NORMAL_FRONT),
    },
    {
      v: front.map((i) => 2 * m - 1 - i),
      color: colors.back,
      nis: Array(m).fill(NORMAL_BACK),
    },
  ];
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    polys.push({
      v: [m + i, m + j, j, i],
      color: colors.edge,
      nis: [NORMAL_BACK, NORMAL_BACK, NORMAL_FRONT, NORMAL_FRONT],
    });
  }
  return {
    points: (f) => [
      ...poly.map(([y, z]) => [x1, y, z + (bob ? BOB[f] : 0)]),
      ...poly.map(([y, z]) => [x0, y, z + (bob ? BOB[f] : 0)]),
    ],
    polys,
  };
}

/** A shape drawn on the +x side only, at x. */
function flat(x, poly, color) {
  return {
    points: (f) => poly.map(([y, z]) => [x, y, z + BOB[f]]),
    polys: [{
      v: poly.map((_, i) => i),
      color,
      nis: Array(poly.length).fill(NORMAL_FRONT),
    }],
  };
}

/**
 * Builds a version 6 alias model from parts and frame names. `scale` is model
 * units per byte and `origin` the position of byte (0, 0, 0).
 */
function buildMdl(parts, frameNames, scale, origin, radius) {
  const skin = new Uint8Array(SKIN_SIZE * SKIN_SIZE).fill(0);
  const perRow = SKIN_SIZE / TILE;
  const tiles = new Map();
  /** The tile of a colour: every polygon of that colour shares it. */
  const tileOf = (color) => {
    let tile = tiles.get(color);
    if (tile === undefined) {
      tile = tiles.size;
      if (tile >= perRow * perRow) throw new Error("npc assets: skin is full");
      tiles.set(color, tile);
      const tx = (tile % perRow) * TILE;
      const ty = Math.floor(tile / perRow) * TILE;
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          skin[(ty + y) * SKIN_SIZE + tx + x] = color;
        }
      }
    }
    return tile;
  };
  const verts = [];
  const shared = new Map();
  const tris = [];
  for (const [partIndex, part] of parts.entries()) {
    for (const poly of part.polys) {
      const tile = tileOf(poly.color);
      const ids = poly.v.map((point, i) => {
        const key = partIndex + ":" + point + ":" + tile + ":" + poly.nis[i];
        let id = shared.get(key);
        if (id === undefined) {
          id = verts.length;
          shared.set(key, id);
          verts.push({
            s: (tile % perRow) * TILE + TILE / 2,
            t: Math.floor(tile / perRow) * TILE + TILE / 2,
            normal: poly.nis[i],
            part: partIndex,
            point,
          });
        }
        return id;
      });
      for (let i = 1; i < ids.length - 1; i++) {
        tris.push([ids[0], ids[i + 1], ids[i]]);
      }
    }
  }

  const numverts = verts.length;
  const numtris = tris.length;
  const numframes = frameNames.length;
  const frameBytes = 4 + 4 + 4 + 16 + numverts * 4;
  const size = 84 + 4 + SKIN_SIZE * SKIN_SIZE + numverts * 12 + numtris * 16 +
    numframes * frameBytes;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setInt32(0, MDL_IDENT, true);
  v.setInt32(4, MDL_VERSION, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, scale, true);
    v.setFloat32(20 + i * 4, origin[i], true);
  }
  v.setFloat32(32, radius, true);
  v.setFloat32(44, 22, true);
  v.setInt32(48, 1, true);
  v.setInt32(52, SKIN_SIZE, true);
  v.setInt32(56, SKIN_SIZE, true);
  v.setInt32(60, numverts, true);
  v.setInt32(64, numtris, true);
  v.setInt32(68, numframes, true);
  let o = 84;
  v.setInt32(o, 0, true);
  out.set(skin, o + 4);
  o += 4 + skin.length;
  for (const vert of verts) {
    v.setInt32(o + 4, vert.s, true);
    v.setInt32(o + 8, vert.t, true);
    o += 12;
  }
  for (const [a, b, c] of tris) {
    v.setInt32(o, 1, true);
    v.setInt32(o + 4, a, true);
    v.setInt32(o + 8, b, true);
    v.setInt32(o + 12, c, true);
    o += 16;
  }
  for (const [frame, name] of frameNames.entries()) {
    v.setInt32(o, 0, true);
    o += 4;
    const cache = parts.map((part) => part.points(frame));
    const bytes = verts.map((vert) => {
      const p = cache[vert.part][vert.point];
      const q = p.map((value, axis) => {
        const byte = Math.round((value - origin[axis]) / scale);
        if (byte < 0 || byte > 255) {
          throw new Error("npc assets: a vertex is out of range");
        }
        return byte;
      });
      return [q[0], q[1], q[2], vert.normal];
    });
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
  if (o !== size) throw new Error("npc assets: size " + o + " != " + size);
  return out;
}

/** Frame 0 stands; frames 1 to 4 are a walk cycle, forward along +x. */
export const NPC_FRAMES = ["stand", "walk1", "walk2", "walk3", "walk4"];
const SWING = [0, 6, 0, -6, 0]; // how far the left foot is forward
const SWING_R = [0, -6, 0, 6, 0];
const CHEER = [0, 3, 0, -3, 0]; // how far the left hand rises
const WAG = [0, 2, 0, -2, 0]; // how far the tail tip swings to the left
const BOB = [0, 0, 1, 0, 1];

const HEAD_Z = 22; // the flower's centre

/** The petals: unit directions (y, z), 30 degrees apart, from straight up. */
const PETALS = [
  [0, 1],
  [0.5, 0.866],
  [0.866, 0.5],
  [1, 0],
  [0.866, -0.5],
  [0.5, -0.866],
  [0, -1],
  [-0.5, -0.866],
  [-0.866, -0.5],
  [-1, 0],
  [-0.866, 0.5],
  [-0.5, 0.866],
];
// A petal as [sideways, outward] counter-clockwise, and its outline: a plump
// leaf with a rounded tip
const PETAL_SHAPE = [
  [-2, 6],
  [2, 6],
  [2.6, 10],
  [1.9, 13.4],
  [0, 14.8],
  [-1.9, 13.4],
  [-2.6, 10],
];
const PETAL_OUTLINE = [
  [-2.9, 5.2],
  [2.9, 5.2],
  [3.5, 10],
  [2.8, 14.2],
  [0, 16],
  [-2.8, 14.2],
  [-3.5, 10],
];

/** A shape given as [sideways, outward] about an axis (dy, dz) from the head. */
function aimed(shape, dy, dz) {
  return shape.map(([a, r]) => [a * dz + r * dy, HEAD_Z - a * dy + r * dz]);
}

/** A stroke from (y, z) along (dy, dz), a unit vector, as a thin quad. */
function stroke(y, z, dy, dz, length, half) {
  const at = (r, w) => [y + dy * r - dz * w, HEAD_Z + z + dz * r + dy * w];
  return [at(0, -half), at(length, -half), at(length, half), at(0, half)];
}

/** Where the left leg's hip is, and how far a point at height z follows it. */
function legShift(table, f, z) {
  return table[f] * (-7 - z) / 17;
}

function legRings(side, table) {
  return (f) =>
    [[-7, 3.4], [-14, 3], [-21, 2.6]].map(([z, r]) =>
      ringZ(C8, legShift(table, f, z), side * 3.4, z, r, r)
    );
}

function shoeRings(side, table) {
  const shift = (f) => legShift(table, f, -22.2);
  return (f) =>
    [[-3.2, 1.5, 1.2], [-1, 2.8, 1.8], [3, 3, 1.7], [6.2, 1.8, 1.2]].map(
      ([x, ry, rz]) => ringX(C8, x + shift(f), side * 3.4, -22.2, ry, rz),
    );
}

/** An arm along (0, side * 0.8, 0.6) from the shoulder; the hand cheers. */
function armRings(side) {
  const dy = side * 0.8;
  const wave = (f) => side * CHEER[f];
  return (f) =>
    [[0, 3], [0.5, 2.6], [1, 2.2]].map(([t, r]) =>
      ringD(
        C8,
        0,
        side * 6 + t * 14 * dy,
        6 + t * (8.4 + wave(f)),
        dy,
        0.6,
        r,
      )
    );
}

function fistRings(side) {
  const dy = side * 0.8;
  const wave = (f) => side * CHEER[f];
  return (f) =>
    [[0, 2.3], [2, 3.3], [4, 3.2], [5.5, 1.6]].map(([s, r]) =>
      ringD(
        C8,
        0,
        side * 6 + 14 * dy + s * dy,
        14.4 + wave(f) + s * 0.6,
        dy,
        0.6,
        r,
      )
    );
}

/** The tail: [x, z, tangent x, tangent z, radius] of each ring, back, down, up. */
const TAIL = [
  [-4, -6.5, -1, 0, 2.4],
  [-8, -7.5, -0.8, -0.6, 2.3],
  [-11, -10, -0.8, -0.6, 2.1],
  [-15, -11.5, -1, 0, 1.9],
  [-18.5, -10, -0.6, 0.8, 1.6],
  [-19.5, -6, 0, 1, 1.3],
  [-18.5, -3, 0.6, 0.8, 1],
];

function tailRings(f) {
  return TAIL.map(([x, z, tx, tz, r], k) =>
    ringT(C6, x, 3.5 + WAG[f] * k / 6, z, tx, tz, r)
  );
}

function torsoRings(f) {
  return [[-9, 4.6, 5.6], [-5, 5.6, 6.8], [2, 5.8, 7], [7, 5, 6.2], [
    10,
    2.8,
    3.6,
  ]]
    .map(([z, rx, ry]) => ringZ(C12, 0, 0, z + BOB[f], rx, ry));
}

export function NpcMdl_Build() {
  const parts = [
    lathe(legRings(1, SWING), 8, [JEANS], []),
    lathe(legRings(-1, SWING_R), 8, [JEANS], []),
    lathe(shoeRings(1, SWING), 8, [SHOE], ["first", "last"]),
    lathe(shoeRings(-1, SWING_R), 8, [SHOE], ["first", "last"]),
    lathe(torsoRings, 12, [SWEATER_DARK, SWEATER], ["first", "last"]),
    lathe(armRings(1), 8, [SWEATER], []),
    lathe(armRings(-1), 8, [SWEATER], []),
    lathe(fistRings(1), 8, [PETAL], ["first", "last"]),
    lathe(fistRings(-1), 8, [PETAL], ["first", "last"]),
    lathe((f) => tailRings(f), 6, [PETAL], ["first", "last"]),
  ];
  // the flower head: 12 petals, each over a dark outline
  const petalColors = { front: PETAL, back: PETAL, edge: PETAL };
  for (const [dy, dz] of PETALS) {
    parts.push(
      flat(1.5, aimed(PETAL_OUTLINE, dy, dz), BLACK),
      extrude(2, 4, aimed(PETAL_SHAPE, dy, dz), petalColors, true),
    );
  }
  // the white round face and its dark rim
  const round = (r) => C12.map(([c, s]) => [r * c, HEAD_Z + r * s]);
  parts.push(
    flat(4.5, round(8), BLACK),
    extrude(3, 5, round(7.2), {
      front: FACE,
      back: PETAL,
      edge: PETAL,
    }, true),
  );
  // happy ^ ^ eyes and a grin with teeth
  for (const y of [3.8, -3.8]) {
    parts.push(
      flat(5.3, stroke(y - 1.6, 1.2, 0.8, 0.6, 2, 0.5), BLACK),
      flat(5.3, stroke(y, 2.4, 0.8, -0.6, 2, 0.5), BLACK),
    );
  }
  const grin = (pts) => pts.map(([y, z]) => [y, HEAD_Z + z]);
  parts.push(
    flat(
      5.4,
      grin([[4, -1], [-4, -1], [-3.6, -2.6], [-2, -4.2], [0, -4.8], [2, -4.2], [
        3.6,
        -2.6,
      ]]),
      BLACK,
    ),
    flat(
      5.7,
      grin([[3, -1.5], [-3, -1.5], [-2.7, -2.6], [-1.5, -3.5], [0, -3.9], [
        1.5,
        -3.5,
      ], [2.7, -2.6]]),
      FACE,
    ),
  );
  return buildMdl(parts, NPC_FRAMES, 0.25, [-32, -32, -24], 40);
}

/** The wall button: its plate against the wall at +y and a red cap, up or pressed. */
export const BUTTON_FRAMES = ["up", "pressed"];

export function ButtonMdl_Build() {
  // pressed, the cap sinks 4 units into the plate
  const press = (f) => ({
    top: [0, f === 1 ? 4 : 0, 0],
    bottom: [0, f === 1 ? 4 : 0, 0],
  });
  const boxes = [
    box([-12, 8, -12], [12, 12, 12], IRON_DARK),
    box([-7, 0, -7], [7, 8, 7], RED, press),
  ];
  return buildMdl(boxes, BUTTON_FRAMES, 0.25, [-32, -32, -32], 24);
}

/** A short rising tune: 8-bit square waves, with integer period arithmetic. */
export function TuneWav_Build() {
  const notes = [[262, 0.16], [330, 0.16], [392, 0.16], [523, 0.34]];
  const samples = [];
  for (const [hz, seconds] of notes) {
    const count = Math.floor(seconds * WAV_RATE);
    const half = Math.floor(WAV_RATE / hz / 2);
    for (let i = 0; i < count; i++) {
      const fade = i > count - 200 ? (count - i) / 200 : 1;
      const level = Math.floor(
        Math.floor(i / half) % 2 === 0 ? 40 * fade : -40 * fade,
      );
      samples.push(128 + level);
    }
    for (let i = 0; i < 300; i++) samples.push(128);
  }
  return Wav_Write(new Uint8Array(samples));
}

if (import.meta.main) {
  const dir = Deno.args[0];
  if (dir === undefined) throw new Error("usage: assets.js <build folder>");
  await Deno.mkdir(dir + "/progs", { recursive: true });
  await Deno.mkdir(dir + "/sound/npc", { recursive: true });
  await Deno.writeFile(dir + "/progs/npc.mdl", NpcMdl_Build());
  await Deno.writeFile(dir + "/progs/button.mdl", ButtonMdl_Build());
  await Deno.writeFile(dir + "/sound/npc/tune.wav", TuneWav_Build());
}
