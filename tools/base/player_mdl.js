// The base's player model, progs/player.mdl (docs/base-content.md, step 6;
// web-only tooling). A small low-poly winged pilot in the look of the status
// bar's face (hud.js): a leather cap with Icaro's sun, goggles, and a pair of
// white wings, built from nine boxes. Plain JavaScript with no Deno or Node
// API; it uses only + - * /, comparisons and rounding (see raster.js), so the
// pak's pinned SHA-256 holds on every platform.
//
// Two frames, the ones the QuakeC uses (base/qc/defs.qc FRAME_STAND and
// FRAME_AIR): "stand", wings folded behind the back, and "air", wings spread.
// Both are the same boxes with the same triangles, moved. The skin is one
// 128x96 picture; each face of each box has a tile of it, laid out by planar
// projection, and the shirt (indices 16-31) and the trousers (96-111) are
// drawn in the ranges the engine translates for the player's colours
// (R_TranslatePlayerSkin, and the menu's player preview).

import { Dither, Image, inCircle } from "./raster.js";

/** Where the model goes in the pak */
export const PLAYER_MDL_NAME = "progs/player.mdl";

/** The frames, by number: what the QuakeC sets self.frame to */
export const PLAYER_MDL_FRAMES = ["stand", "air"];

export const PLAYER_SKIN_WIDTH = 128;
export const PLAYER_SKIN_HEIGHT = 96;

/** modelgen.h: IDPO, version 6 */
const MDL_IDENT = 0x4f504449;
const MDL_VERSION = 6;

/** Model units per vertex byte, and the model-space corner of byte (0, 0, 0) */
const SCALE = 0.25;
const SCALE_ORIGIN = [-32, -32, -24];

/** The tallest the model is drawn, past the hull's -24 and 32 */
const BOUNDING_RADIUS = 40;

// The palette ranges the skin uses (gfx/palette.lmp's rows)
const SKIN_TONE = [120, 121, 122, 123, 124, 125, 126]; // flesh, dark to light
const LEATHER = 80; // 80-95, dark to light
const SHIRT = 16; // 16-31: translated by the top colour
const PANTS = 96; // 96-111: translated by the bottom colour
const GOLD = 192; // 192-199, bright to dark
const BLUE = 208; // 208-215, bright to dark
const GRAY = 0; // 0-15, black to white
const OUTLINE = 1;

/**
 * Lighting normals: for each direction (x, y, z in -1..1) the index of the
 * engine's table of 162 normals (r_avertexnormals, anorm_dots.ts) that comes
 * closest to it, found once by comparing the table with each direction.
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

/** 1 over the length of a direction of NORMALS, by its number of non-zero axes */
const INV_LENGTH = [0, 1, 0.7071067811865476, 0.5773502691896258];

/**
 * The index of the table normal closest to the direction (nx, ny, nz), which
 * need not be a unit vector.
 */
function NormalIndex(nx, ny, nz) {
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

/**
 * The boxes. Each is a hexahedron: corner (a, b, c) of a, b, c in 0 and 1 is
 * o + a*A + b*B + c*C. A, B, C are right-handed (A x B . C > 0), which
 * the faces' winding below relies on, so the wings, which are mirrored, swap
 * two of their edges. `stand` and `air` give o, A, B, C in each frame.
 */
const BOX_LEG_L = {
  part: "leg",
  stand: [[-4, 1, -24], [8, 0, 0], [0, 8, 0], [0, 0, 20]],
};
const BOX_LEG_R = {
  part: "leg",
  stand: [[-4, -9, -24], [8, 0, 0], [0, 8, 0], [0, 0, 20]],
};
const BOX_TORSO = {
  part: "torso",
  stand: [[-5, -10, -4], [10, 0, 0], [0, 20, 0], [0, 0, 18]],
};
const BOX_ARM_L = {
  part: "arm",
  stand: [[-3, 10, 1], [6, 0, 0], [0, 5, 0], [0, 0, 13]],
};
const BOX_ARM_R = {
  part: "arm",
  stand: [[-3, -15, 1], [6, 0, 0], [0, 5, 0], [0, 0, 13]],
};
const BOX_HEAD = {
  part: "head",
  stand: [[-7, -7, 14], [14, 0, 0], [0, 14, 0], [0, 0, 14]],
};
const BOX_GOGGLES = {
  part: "goggles",
  stand: [[7, -6, 19], [2, 0, 0], [0, 12, 0], [0, 0, 5]],
};
// Left wing: along D (the wing's length), across W, thick along T. Folded it
// stands behind the back, spread it lies flat out to the side.
const WING_L_STAND = { o: [-5, 1, 2], d: [-3, 3, 16], w: [0, 6, 0] };
const WING_L_AIR = { o: [-5, 4, 10], d: [-3, 20, 6], w: [-8, 0, 0] };
const WING_STAND_T = [-2, 0, 0];
const WING_AIR_T = [0, 0, 2];
// The right wing is the left's mirror image in y; mirroring flips the
// handedness, so its edges are (W, D, T) where the left's are (D, W, T).
function mirrorY(v) {
  return [v[0], -v[1], v[2]];
}
const BOX_WING_L = {
  part: "wing",
  stand: [WING_L_STAND.o, WING_L_STAND.d, WING_L_STAND.w, WING_STAND_T],
  air: [WING_L_AIR.o, WING_L_AIR.d, WING_L_AIR.w, WING_AIR_T],
};
const BOX_WING_R = {
  part: "wing",
  stand: [
    mirrorY(WING_L_STAND.o),
    mirrorY(WING_L_STAND.w),
    mirrorY(WING_L_STAND.d),
    WING_STAND_T,
  ],
  air: [
    mirrorY(WING_L_AIR.o),
    mirrorY(WING_L_AIR.w),
    mirrorY(WING_L_AIR.d),
    WING_AIR_T,
  ],
};

const BOXES = [
  BOX_LEG_L,
  BOX_LEG_R,
  BOX_TORSO,
  BOX_ARM_L,
  BOX_ARM_R,
  BOX_HEAD,
  BOX_GOGGLES,
  BOX_WING_L,
  BOX_WING_R,
];

/**
 * The six faces of a box as corner indices (a * 4 + b * 2 + c), counter-
 * clockwise seen from outside when A, B, C are right-handed.
 */
const FACES = [
  [4, 6, 7, 5], // a = 1
  [0, 1, 3, 2], // a = 0
  [2, 3, 7, 6], // b = 1
  [0, 4, 5, 1], // b = 0
  [1, 5, 7, 3], // c = 1
  [0, 2, 6, 4], // c = 0
];

/** The corners of a box in a frame: 8 [x, y, z] */
function Corners(box, frame) {
  const [o, a, b, c] = frame === 1 && box.air !== undefined ?
    box.air :
    box.stand;
  const out = [];
  for (let i = 0; i < 8; i++) {
    const fa = (i >> 2) & 1;
    const fb = (i >> 1) & 1;
    const fc = i & 1;
    out.push([
      o[0] + fa * a[0] + fb * b[0] + fc * c[0],
      o[1] + fa * a[1] + fb * b[1] + fc * c[1],
      o[2] + fa * a[2] + fb * b[2] + fc * c[2],
    ]);
  }
  return out;
}

function Cross(u, v) {
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

function Sub(u, v) {
  return [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
}

/** The face's outward normal (not a unit vector) and its centre sum */
function FaceNormal(corners, face) {
  const p = face.map((i) => corners[i]);
  let n = Cross(Sub(p[1], p[0]), Sub(p[2], p[1]));
  const centre = [0, 0, 0];
  for (const c of corners) {
    for (let k = 0; k < 3; k++) centre[k] += c[k] / 8;
  }
  const out = [0, 0, 0];
  for (const q of p) {
    for (let k = 0; k < 3; k++) out[k] += q[k] / 4;
  }
  for (let k = 0; k < 3; k++) out[k] -= centre[k];
  if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) {
    n = [-n[0], -n[1], -n[2]];
  }
  return n;
}

/**
 * Which way a face is projected onto the skin: its dominant axis, as "+x",
 * "-x", "+y", "-y", "+z" or "-z" (the model's axes, x forward, y left, z up).
 */
function FaceAxis(n) {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  if (ax >= ay && ax >= az) return n[0] >= 0 ? "+x" : "-x";
  if (ay >= az) return n[1] >= 0 ? "+y" : "-y";
  return n[2] >= 0 ? "+z" : "-z";
}

/**
 * The picture coordinates of a point on a face of this axis, seen from
 * outside with the front (+x) at the top for the top and bottom, and +z up
 * for the sides: [u to the right, v down].
 */
function Project(axis, p) {
  switch (axis) {
    case "+x":
      return [p[1], -p[2]];
    case "-x":
      return [-p[1], -p[2]];
    case "+y":
      return [-p[0], -p[2]];
    case "-y":
      return [p[0], -p[2]];
    case "+z":
      return [-p[1], -p[0]];
    default:
      return [p[1], -p[0]];
  }
}

/** The shade of a ramp: base + the offset, dithered by position, 0 to 15 */
function Ramp(x, y, base, t16x16) {
  const whole = t16x16 >> 4;
  return Dither(x, y, base + whole, base + whole + 1, t16x16 & 15);
}

// Painters: draw a face's tile (an Image) by part and axis

function PaintLeg(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (axis === "-z") {
        tile.set(x, y, LEATHER + 2 + ((x + y) & 1));
        continue;
      }
      // trousers, lighter at the top; boots the bottom 5 rows
      const shade = 12 * 16 - Math.floor(y * 6 * 16 / h) -
        (axis === "+x" || axis === "-x" ? 0 : 16);
      if (axis !== "+z" && y >= h - 5) {
        tile.set(x, y, y === h - 5 ? LEATHER + 3 : LEATHER + 8 - (y - h + 5));
      } else {
        tile.set(x, y, Ramp(x, y, PANTS, shade));
      }
    }
  }
}

function PaintTorso(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const side = axis === "+y" || axis === "-y";
      const shade = (side ? 9 : 12) * 16 - Math.floor(y * 4 * 16 / h);
      tile.set(x, y, Ramp(x, y, SHIRT, shade));
    }
  }
  if (axis === "+z" || axis === "-z") {
    tile.rect(0, 0, w, h, axis === "+z" ? SHIRT + 10 : LEATHER + 6);
    return;
  }
  // the belt, over the bottom of the torso, with a gold buckle in front
  tile.fill(0, h - 4, w, 2, LEATHER + 8);
  tile.fill(0, h - 2, w, 2, LEATHER + 3);
  if (axis === "+x") {
    tile.fill((w >> 1) - 1, h - 5, 3, 4, GOLD + 2);
    tile.fill(w >> 1, h - 4, 1, 2, LEATHER + 3);
    // Icaro's sun on the chest
    const cx = w >> 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (inCircle(x + 0.5, y + 0.5, cx + 0.5, 4.5, 2.2)) {
          tile.set(x, y, GOLD + (y < 4 ? 0 : 3));
        }
      }
    }
    for (const [dx, dy] of [[0, -3], [-3, 0], [3, 0], [-2, -2], [2, -2]]) {
      tile.set(cx + dx, 4 + dy, GOLD + 6);
    }
  } else if (axis === "-x") {
    // the wings' harness: two straps crossing the back
    for (let i = 0; i < h - 4; i++) {
      tile.set(((w >> 1) - 5 + (i >> 1)) | 0, i, LEATHER + 6);
      tile.set(((w >> 1) + 5 - (i >> 1)) | 0, i, LEATHER + 6);
    }
  }
}

function PaintArm(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (axis === "-z") {
        tile.set(x, y, SKIN_TONE[3 + ((x + y) & 1)]);
      } else if (axis !== "+z" && y >= h - 3) {
        tile.set(x, y, y === h - 3 ? SKIN_TONE[4] : SKIN_TONE[3]); // the hand
      } else if (axis !== "+z" && y === h - 4) {
        tile.set(x, y, LEATHER + 8); // the cuff
      } else {
        const shade = 11 * 16 - Math.floor(y * 4 * 16 / h);
        tile.set(x, y, Ramp(x, y, SHIRT, shade));
      }
    }
  }
}

function PaintHead(tile, axis) {
  const { width: w, height: h } = tile;
  if (axis === "-z") {
    tile.rect(0, 0, w, h, SKIN_TONE[1]);
    return;
  }
  if (axis === "+z") {
    // the cap from above, with the sun on it
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        tile.set(x, y, Ramp(x, y, LEATHER, 9 * 16 + (x < w / 2 ? 8 : 0)));
      }
    }
    const cx = w / 2;
    const cy = h / 2;
    tile.shape(
      (x, y) => inCircle(x, y, cx, cy, 4.2),
      (x, y) => (inCircle(x + 0.5, y + 0.5, cx, cy, 2.6) ? GOLD : GOLD + 4),
    );
    for (let i = -6; i <= 6; i += 3) {
      tile.set(Math.floor(cx + i), Math.floor(cy) - 5, GOLD + 5);
      tile.set(Math.floor(cx + i), Math.floor(cy) + 5, GOLD + 5);
      tile.set(Math.floor(cx) - 5, Math.floor(cy + i), GOLD + 5);
      tile.set(Math.floor(cx) + 5, Math.floor(cy + i), GOLD + 5);
    }
    return;
  }
  const capRows = axis === "-x" ? 8 : 5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < capRows) {
        tile.set(x, y, Ramp(x, y, LEATHER, 10 * 16 - y * 8));
      } else if (y === capRows) {
        tile.set(x, y, LEATHER + 2); // the cap's edge
      } else {
        tile.set(x, y, Ramp(x, y, SKIN_TONE[2], 24 + ((x * 5) >> 1)));
      }
    }
  }
  if (axis === "+x") {
    // the nose and the mouth, under the goggles
    tile.set(w >> 1, h - 6, SKIN_TONE[1]);
    tile.set((w >> 1) - 1, h - 6, SKIN_TONE[1]);
    tile.fill((w >> 1) - 2, h - 3, 5, 1, SKIN_TONE[0]);
    tile.set((w >> 1) - 3, h - 4, SKIN_TONE[0]);
    tile.set((w >> 1) + 3, h - 4, SKIN_TONE[0]);
  } else if (axis === "+y" || axis === "-y") {
    // a strap across the cap's band and an ear
    tile.fill(0, capRows + 1, w, 1, LEATHER + 3);
    tile.fill((w >> 1) - 1, capRows + 3, 3, 3, SKIN_TONE[1]);
  }
}

function PaintGoggles(tile, axis) {
  const { width: w, height: h } = tile;
  tile.rect(0, 0, w, h, LEATHER + 4);
  if (axis !== "+x") return;
  // two round lenses in a leather frame
  for (const cx of [w * 0.28, w * 0.72]) {
    tile.shape(
      (x, y) => inCircle(x, y, cx, h / 2, h / 2 - 0.4),
      (_x, y) => (y < h / 2 - 1 ? BLUE + 1 : BLUE + 4),
    );
    tile.set(Math.floor(cx) - 1, 1, GRAY + 15); // the glint
    tile.set(Math.floor(cx), 1, GRAY + 12);
  }
}

function PaintWing(tile) {
  const { width: w, height: h } = tile;
  tile.rect(0, 0, w, h, GRAY + 10);
  if (w < 6 || h < 6) return;
  // feathers: columns of white and grey, darker at the tip (the bottom)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const feather = (x >> 1) & 3;
      let c = GRAY + 15 - feather * 2;
      if (y > h - 5) c -= (y - h + 5) * 2;
      if ((x & 1) === 1 && y > h >> 1) c -= 1;
      tile.set(x, y, c);
    }
  }
  tile.fill(0, 0, w, 1, GRAY + 9); // the leading edge
}

const PAINTERS = {
  leg: PaintLeg,
  torso: PaintTorso,
  arm: PaintArm,
  head: PaintHead,
  goggles: PaintGoggles,
  wing: PaintWing,
};

/**
 * The model's mesh and skin, built once: tiles laid out by planar projection
 * from the stand pose, each vertex's skin coordinates and light normal, the
 * triangles. Returns { skin, verts: [{ s, t, normal, box, corner }],
 * tris: [[a, b, c]] } and the frames' positions are Frame_Positions.
 */
function BuildMesh() {
  const skin = new Image(PLAYER_SKIN_WIDTH, PLAYER_SKIN_HEIGHT, OUTLINE);
  const verts = [];
  const tris = [];
  // shelf packing, one pixel apart
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;

  for (const [boxIndex, box] of BOXES.entries()) {
    const corners = Corners(box, 0);
    const [, a, b, c] = box.stand;
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    if (det <= 0) {
      throw new Error("PlayerMdl: box " + boxIndex + " is mirrored");
    }
    if (box.air !== undefined) {
      const [, a1, b1, c1] = box.air;
      const det1 = a1[0] * (b1[1] * c1[2] - b1[2] * c1[1]) +
        a1[1] * (b1[2] * c1[0] - b1[0] * c1[2]) +
        a1[2] * (b1[0] * c1[1] - b1[1] * c1[0]);
      if (det1 <= 0) {
        throw new Error("PlayerMdl: box " + boxIndex + " turns inside out");
      }
    }

    for (const face of FACES) {
      const n = FaceNormal(corners, face);
      const axis = FaceAxis(n);
      const uv = face.map((i) => Project(axis, corners[i]));
      let umin = 1e9;
      let vmin = 1e9;
      let umax = -1e9;
      let vmax = -1e9;
      for (const [u, v] of uv) {
        umin = Math.min(umin, u);
        vmin = Math.min(vmin, v);
        umax = Math.max(umax, u);
        vmax = Math.max(vmax, v);
      }
      const w = Math.max(2, Math.ceil(umax - umin));
      const h = Math.max(2, Math.ceil(vmax - vmin));
      if (cursorX + w > PLAYER_SKIN_WIDTH) {
        cursorX = 0;
        cursorY += rowHeight + 1;
        rowHeight = 0;
      }
      if (cursorY + h > PLAYER_SKIN_HEIGHT) {
        throw new Error("PlayerMdl: the tiles don't fit the skin");
      }
      const tile = new Image(w, h, OUTLINE);
      PAINTERS[box.part](tile, axis);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          skin.set(cursorX + x, cursorY + y, tile.get(x, y));
        }
      }

      const normal = NormalIndex(n[0], n[1], n[2]);
      const first = verts.length;
      for (const [k, i] of face.entries()) {
        const [u, v] = uv[k];
        // texel centres: the quad spans the tile's first to last texel
        const s = cursorX +
          Math.round((u - umin) / (umax - umin || 1) * (w - 1));
        const t = cursorY +
          Math.round((v - vmin) / (vmax - vmin || 1) * (h - 1));
        verts.push({ s: s, t: t, normal: normal, box: boxIndex, corner: i });
      }
      // clockwise seen from outside, as Quake's triangles are
      tris.push([first, first + 3, first + 2], [first, first + 2, first + 1]);

      cursorX += w + 1;
      if (h > rowHeight) rowHeight = h;
    }
  }
  return { skin: skin, verts: verts, tris: tris };
}

/** The positions of every vertex in a frame: [x, y, z] in model units */
function FramePositions(mesh, frame) {
  const cache = BOXES.map((box) => Corners(box, frame));
  return mesh.verts.map((v) => cache[v.box][v.corner]);
}

/** One byte of a vertex position on an axis */
function Quantise(value, axis) {
  const b = Math.round((value - SCALE_ORIGIN[axis]) / SCALE);
  if (b < 0 || b > 255) throw new Error("PlayerMdl: a vertex is out of range");
  return b;
}

/**
 * Builds progs/player.mdl (modelgen.h's aliashdr: version 6, one skin, the
 * frames of PLAYER_MDL_FRAMES, no frame groups). Returns the file's bytes.
 */
export function PlayerMdl_Build() {
  const mesh = BuildMesh();
  const numverts = mesh.verts.length;
  const numtris = mesh.tris.length;
  const numframes = PLAYER_MDL_FRAMES.length;
  const skinBytes = PLAYER_SKIN_WIDTH * PLAYER_SKIN_HEIGHT;
  const frameBytes = 4 + 4 + 4 + 16 + numverts * 4;
  const size = 84 + 4 + skinBytes + numverts * 12 + numtris * 16 +
    numframes * frameBytes;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);

  v.setInt32(0, MDL_IDENT, true);
  v.setInt32(4, MDL_VERSION, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, SCALE, true);
    v.setFloat32(20 + i * 4, SCALE_ORIGIN[i], true);
  }
  v.setFloat32(32, BOUNDING_RADIUS, true);
  v.setFloat32(36, 0, true); // eyeposition: the QuakeC sets view_ofs
  v.setFloat32(40, 0, true);
  v.setFloat32(44, 22, true);
  v.setInt32(48, 1, true); // numskins
  v.setInt32(52, PLAYER_SKIN_WIDTH, true);
  v.setInt32(56, PLAYER_SKIN_HEIGHT, true);
  v.setInt32(60, numverts, true);
  v.setInt32(64, numtris, true);
  v.setInt32(68, numframes, true);
  v.setInt32(72, 0, true); // synctype: ST_SYNC
  v.setInt32(76, 0, true); // flags
  v.setFloat32(80, 0, true); // size

  let o = 84;
  v.setInt32(o, 0, true); // a single skin, not a group
  out.set(mesh.skin.data, o + 4);
  o += 4 + skinBytes;

  for (const vert of mesh.verts) {
    v.setInt32(o, 0, true); // onseam
    v.setInt32(o + 4, vert.s, true);
    v.setInt32(o + 8, vert.t, true);
    o += 12;
  }
  for (const [a, b, c] of mesh.tris) {
    v.setInt32(o, 1, true); // facesfront
    v.setInt32(o + 4, a, true);
    v.setInt32(o + 8, b, true);
    v.setInt32(o + 12, c, true);
    o += 16;
  }

  for (const [frame, name] of PLAYER_MDL_FRAMES.entries()) {
    v.setInt32(o, 0, true); // a single frame, not a group
    o += 4;
    const bytes = FramePositions(mesh, frame).map((p, i) => [
      Quantise(p[0], 0),
      Quantise(p[1], 1),
      Quantise(p[2], 2),
      mesh.verts[i].normal,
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
  if (o !== size) throw new Error("PlayerMdl: size " + o + " != " + size);
  return out;
}
