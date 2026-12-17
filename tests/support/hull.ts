// Collision hulls for tests, written as the map file holds them.
// Origin: Icaro

import { Hull, HullTree, type MPlane } from "../../src/sim/model/types.ts";

/** What a test says of a clipnode's splitting plane */
type PlaneFixture = {
  type: number;
  dist: number;
  normal: ArrayLike<number>;
};

/** What a test says of a hull: its clipnodes name planes by number */
type HullFixture = Partial<Hull> & {
  clipnodes: { planenum: number; children: ArrayLike<number> }[];
  planes: PlaneFixture[];
};

/** A hull as the loader builds it, from clipnodes and planes. */
export function makeHull({ clipnodes, planes, ...fields }: HullFixture): Hull {
  const tree = new HullTree(clipnodes.length);
  clipnodes.forEach(({ planenum, children }, i) => {
    const plane = planes[planenum] as MPlane;
    tree.setNode(i, plane, children[0], children[1]);
  });
  return Object.assign(new Hull(), fields, { tree });
}

/** Clipnode `num` as an object, for a reference walk or a comparison. */
export function hullNode(
  hull: Hull,
  num: number,
): { plane: PlaneFixture; children: [number, number] } {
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
