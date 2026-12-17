// Collision hulls for tests, written as the map file holds them.
// Origin: Icaro

import { PLANE_ANYZ } from "../../src/sim/model/bspfile.ts";
import { Hull, HullTree, PlaneTable } from "../../src/sim/model/types.ts";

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
