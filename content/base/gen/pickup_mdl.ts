// The base's collectible, progs/pickup.mdl (item_pickup in
// content/base/qc/run.qc; web-only tooling): a gold coin with Icaro's sun on both
// sides, which the engine turns. Plain TypeScript, as mdl.ts.

import {
  Mdl_NormalIndex,
  Mdl_Write,
  type MdlTri,
  type MdlVert,
} from "./mdl.ts";
import { Image, inCircle, inPolygon } from "./raster.ts";
import type { Vec3 } from "./vec.ts";

/** Where the model goes in the pak */
export const PICKUP_MDL_NAME = "progs/pickup.mdl";

/** The engine turns an entity whose model has this flag */
const EF_ROTATE = 8;

const RADIUS = 10;
const HALF_THICKNESS = 1.5;

/** A direction in the coin's plane */
type Direction = readonly [y: number, z: number];

/** The corners of a twelve-sided coin: cosine and sine, 30 degrees apart */
const C30 = 0.8660254037844386;
const RIM: readonly Direction[] = [
  [1, 0],
  [C30, 0.5],
  [0.5, C30],
  [0, 1],
  [-0.5, C30],
  [-C30, 0.5],
  [-1, 0],
  [-C30, -0.5],
  [-0.5, -C30],
  [0, -1],
  [0.5, -C30],
  [C30, -0.5],
];

const GOLD = 192; // 192-199, bright to dark

/** A side of the coin is SIDE pixels across; right of it is the edge's gold */
const SIDE = 32;
const EDGE = 8;
const MIDDLE = (SIDE - 1) / 2;

function Skin(): Image {
  const skin = new Image(SIDE + EDGE, SIDE, GOLD + 5);
  // eight rays: from the sun's edge to a point
  const rays = RAYS.map(([y, z]) => [
    MIDDLE + y * 13,
    MIDDLE - z * 13,
    MIDDLE + y * 6 - z * 3,
    MIDDLE - z * 6 - y * 3,
    MIDDLE + y * 6 + z * 3,
    MIDDLE - z * 6 + y * 3,
  ]);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      // the engine blends what has the corner's colour into what is beside it
      // (modFloodFillSkin), so no part of the coin has it
      let c = GOLD + 7;
      if (inCircle(x, y, MIDDLE, MIDDLE, 16.5)) c = GOLD + 1; // the raised rim
      if (inCircle(x, y, MIDDLE, MIDDLE, 13.5)) c = GOLD + 5;
      if (rays.some((ray) => inPolygon(x, y, ray))) c = GOLD;
      if (inCircle(x, y, MIDDLE, MIDDLE, 6.5)) c = GOLD + 5;
      if (inCircle(x, y, MIDDLE, MIDDLE, 5.5)) c = GOLD;
      skin.set(x, y, c);
    }
    for (let x = SIDE; x < SIDE + EDGE; x++) {
      skin.set(x, y, GOLD + (x % 4 === 0 ? 5 : 3));
    }
  }
  return skin;
}

const D45 = 0.7071067811865476;
const RAYS: readonly Direction[] = [
  [1, 0],
  [D45, D45],
  [0, 1],
  [-D45, D45],
  [-1, 0],
  [-D45, -D45],
  [0, -1],
  [D45, -D45],
];

/** Builds progs/pickup.mdl: one frame, flat sides facing along x */
export function PickupMdl_Build(): Uint8Array {
  const verts: MdlVert[] = [];
  const positions: Vec3[] = [];
  const tris: MdlTri[] = [];
  const add = (s: number, t: number, normal: Vec3, position: Vec3) => {
    verts.push({
      s: Math.round(s),
      t: Math.round(t),
      normal: Mdl_NormalIndex(...normal),
    });
    positions.push(position);
    return verts.length - 1;
  };

  for (const side of [1, -1]) {
    const first = verts.length;
    for (const [y, z] of RIM) {
      add(MIDDLE + y * MIDDLE, MIDDLE - z * MIDDLE, [side, 0, 0], [
        side * HALF_THICKNESS,
        y * RADIUS,
        z * RADIUS,
      ]);
    }
    for (let i = 1; i + 1 < RIM.length; i++) {
      tris.push(
        side === 1 ?
          [first, first + i + 1, first + i] :
          [first, first + i, first + i + 1],
      );
    }
  }

  // the edge: its own corners, lit from outside
  const first = verts.length;
  for (const [i, [y, z]] of RIM.entries()) {
    for (const side of [1, -1]) {
      add(
        SIDE + (side === 1 ? 0 : EDGE - 1),
        i * 2,
        [0, y, z],
        [side * HALF_THICKNESS, y * RADIUS, z * RADIUS],
      );
    }
  }
  for (let i = 0; i < RIM.length; i++) {
    const a = first + i * 2;
    const b = first + (i + 1) % RIM.length * 2;
    tris.push([a, b, b + 1], [a, b + 1, a + 1]);
  }

  return Mdl_Write({
    skin: Skin(),
    verts,
    tris,
    frames: [{ name: "coin", positions }],
    scale: 0.125,
    origin: [-16, -16, -16],
    radius: RADIUS + 1,
    eye: [0, 0, 0],
    flags: EF_ROTATE,
  });
}
