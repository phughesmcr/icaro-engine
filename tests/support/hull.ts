// Collision hulls for tests, written as the map file holds them.
// Origin: Icaro

import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  PLANE_ANYZ,
} from "../../src/sim/model/bspfile.ts";
import { Hull, HullTree, PlaneTable } from "../../src/sim/model/types_brush.ts";

/** What a test says of a plane */
export interface PlaneFixture {
  normal: ArrayLike<number>;
  /** 0 when absent */
  dist?: number;
  /** PLANE_ANYZ when absent, which every normal is right with */
  type?: number;
}

/** The planes as the loader stores them. */
export function makePlanes(list: PlaneFixture[]): PlaneTable {
  const table = new PlaneTable(list.length);
  list.forEach(({ normal, dist = 0, type = PLANE_ANYZ }, i) => {
    table.normal.set(normal, i * 3);
    table.dist[i] = dist;
    table.type[i] = type;
  });
  return table;
}

/** What a test says of a hull: its clipnodes name planes by number */
type HullFixture = Partial<Hull> & {
  clipnodes: { planenum: number; children: ArrayLike<number> }[];
  planes: PlaneFixture[];
};

/** A hull as the loader builds it, from clipnodes and planes. */
export function makeHull({ clipnodes, planes, ...fields }: HullFixture): Hull {
  const tree = new HullTree(clipnodes.length), table = makePlanes(planes);
  clipnodes.forEach(({ planenum, children }, i) => {
    tree.setNode(i, table, planenum, children[0], children[1]);
  });
  return Object.assign(new Hull(), fields, { tree });
}

/** Clipnode `num` as an object, for a reference walk or a comparison. */
export function hullNode(
  hull: Hull,
  num: number,
): { plane: Required<PlaneFixture>; children: [number, number] } {
  const tree = hull.tree!;
  return {
    plane: {
      type: tree.type[num],
      dist: tree.dist[num],
      normal: tree.normal.slice(num * 3, num * 3 + 3),
    },
    children: [tree.child0[num], tree.child1[num]],
  };
}

/**
 * A floor at z 0 and a wall from x 128 to 192, hulls 0 and 1, for portal
 * tests: a portal in the floor at x -256 facing up, and its partner on the
 * wall's +x face centred at z 64, reaches the floor (FTE's SOLID_PORTAL;
 * docs/wiki/quakec.md#portals)
 */
export function portalWorld(): { hulls: Hull[] } {
  const plane = (type: number, dist: number) => {
    const normal = new Float32Array(3);
    normal[type] = 1;
    return { type, dist, normal };
  };
  const hull = (floor: number, wallMin: number, wallMax: number) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 2,
      clipnodes: [
        { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
        { planenum: 1, children: new Int16Array([2, CONTENTS_EMPTY]) },
        {
          planenum: 2,
          children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
        },
      ],
      planes: [plane(2, floor), plane(0, wallMin), plane(0, wallMax)],
    });
  return { hulls: [hull(0, 128, 192), hull(24, 112, 208)] };
}
