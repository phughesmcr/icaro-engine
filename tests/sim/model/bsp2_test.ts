// BSP2 map loading (Ironwail Mod_LoadBrushModel and the bsp2 variants of the
// edge, face, marksurface, leaf, node and clipnode loaders). Every map here is
// synthetic: commercial BSP2 data must never be committed.

import {
  assertEqual,
  assertEquals,
  assertExists,
  assertThrows,
} from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import {
  assertBrush,
  type BrushModel,
  pixelsOf,
} from "../../support/model_parts.ts";
import type { Hull, HullTree } from "../../../src/sim/model/types_brush.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
// the sky and texture hooks
const { TR_BindClient } = await import("../../support/render_bind.ts");
TR_BindClient();

const types_mod = {
  ...await import("../../../src/sim/model/types.ts"),
  ...await import("../../../src/sim/model/types_brush.ts"),
};

const model_mod = await import("../../../src/sim/model/load.ts");
const bspfile = await import("../../../src/sim/model/bspfile.ts");
const { writeMap, smallMap, buildBsp } = await import(
  "../../../tools/formats/synthetic_bsp.js"
);
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { svHullPointContents } = await import(
  "../../../src/sim/world_hull.ts"
);
const { svFindTouchedLeafs } = await import("../../../src/sim/world_link.ts");
const { pmHullPointContents } = await import(
  "../../../src/sim/pmove/pmove_hull.ts"
);
const { Edict } = await import("../../../src/vm/edict_mem.ts");
const sky = await import("../../../src/render/sky_chain.ts");
await import("../../support/model_bind.ts");

type SmallMap = ReturnType<typeof smallMap>;

/** What writeMap reads: smallMap, and the lumps it leaves to the default */
interface MapFixture extends Omit<SmallMap, "planes"> {
  planes: number | { normal: number[]; dist: number; type: number }[];
  texinfos?: { vecs: number[][]; miptex: number; flags: number }[];
  models?: {
    mins: number[];
    maxs: number[];
    origin: number[];
    headnode: number[];
    visleafs: number;
    firstface: number;
    numfaces: number;
  }[];
}

const mapFixture = (): MapFixture => smallMap();

/** BSP29, RMQ's 2PSB and BSP2, as writeMap names them */
type MapFormat = false | "2psb" | true;

let pakSerial = 0;

function loadBsp(bytes: Uint8Array): BrushModel {
  const name = "maps/__bsp2_" + (pakSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(name, true);
  assertBrush(mod);
  return mod;
}

/** The nodes of one of a loaded model's first three hulls */
function treeOf(hull: Hull): HullTree {
  assertExists(hull.tree);
  return hull.tree;
}

const isColumn = (v: unknown): v is ArrayBufferView & ArrayLike<number> =>
  ArrayBuffer.isView(v) && !(v instanceof DataView);

// The tables of a loaded model, for comparing two loads
function describe(mod: BrushModel): string {
  const { planes, surfaces, nodes, leafs, marksurfaces, edges } = mod;
  const tables = [planes, surfaces, nodes, leafs, { marksurfaces, edges }];
  return JSON.stringify(
    [...tables, ...mod.hulls.slice(0, 3).map(treeOf)].map((table) =>
      Object.values(table).filter(isColumn).map((a) => Array.from(a))
    ),
  );
}

// Tests

Deno.test('BSP2VERSION_BSP2 is the "BSP2" magic', () => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, bspfile.BSP2VERSION_BSP2, true);
  assertEqual(new TextDecoder().decode(bytes), "BSP2", "magic");
});

Deno.test('BSP2VERSION_2PSB is the "2PSB" magic', () => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, bspfile.BSP2VERSION_2PSB, true);
  assertEqual(new TextDecoder().decode(bytes), "2PSB", "magic");
});

Deno.test("2PSB reads int children with short bounds, and has no leaf limit", () => {
  // 70000 leafs: past both the BSP29 limit and 16 bits
  const map = smallMap();
  const extra = 70000 - map.leafs.length;
  for (let i = 0; i < extra; i++) {
    map.leafs.push({
      contents: bspfile.CONTENTS_EMPTY,
      mins: [-1, -2, -3],
      maxs: [4, 5, 6],
      firstmark: 0,
      nummark: 0,
      ambient: [0, 0, 0, 0],
    });
  }
  map.nodes[1].children[0] = -1 - 69999;
  map.nodes[0].mins = [-30000, -2, -3];
  map.nodes[0].maxs = [30000, 5, 6];
  map.nodes[1].children[1] = -1 - 80000; // bad: maps to the solid leaf
  const mod = loadBsp(writeMap("2psb", map));
  assertEqual(mod.leafs.length, 70000, "no leaf limit");
  assertEqual(mod.nodes.children[2], ~69999, "leaf past 16 bits");
  assertEqual(mod.nodes.children[3], ~0, "bad child");
  assertEqual(mod.nodes.minmaxs[0], -30000, "short node mins");
  assertEqual(mod.nodes.minmaxs[3], 30000, "short node maxs");
  assertEqual(mod.leafs.minmaxs[69999 * 6 + 2], -3, "short leaf mins");
  assertEqual(mod.leafs.minmaxs[69999 * 6 + 5], 6, "short leaf maxs");
});

Deno.test("2PSB lump sizes are checked against the 2PSB structs", () => {
  // BSP2 lumps (3 leafs * 44 bytes is not a multiple of 32) under a 2PSB
  // header: the leaf lump is refused
  const bytes = writeMap(true, smallMap());
  new DataView(bytes.buffer).setInt32(0, bspfile.BSP2VERSION_2PSB, true);
  assertThrows(
    () => loadBsp(bytes),
    /Mod_ProcessLeafs: funny lump size/,
    "leafs",
  );
});

Deno.test("a hull's nodes hold their planes' values and their children", () => {
  const map = mapFixture();
  map.planes = [
    { normal: [0.25, -0.5, 0.75], dist: -12.625, type: 5 },
    { normal: [-0.75, 0.125, 0.5], dist: 100.375, type: 3 },
    { normal: [0, 0, 1], dist: 0, type: 2 }, // a face's
  ];
  // not in the order of the planes, so a node's number can't pass for one
  map.clipnodes = [
    [1, 1, bspfile.CONTENTS_EMPTY],
    [0, bspfile.CONTENTS_WATER, bspfile.CONTENTS_SOLID],
  ];
  for (const format of [false, "2psb", true] as const) {
    const { hulls } = loadBsp(writeMap(format, map));
    const fields = (hull: Hull) =>
      Object.fromEntries(
        Object.entries(treeOf(hull)).flatMap(([k, v]) =>
          isColumn(v) ? [[k, Array.from(v)] as const] : []
        ),
      );
    assertEquals(fields(hulls[0]), {
      child0: [1, bspfile.CONTENTS_WATER],
      child1: [bspfile.CONTENTS_EMPTY, bspfile.CONTENTS_SOLID],
      type: [5, 3],
      normal: [0.25, -0.5, 0.75, -0.75, 0.125, 0.5],
      dist: [-12.625, 100.375],
    }, "hull 0");
    assertEquals(fields(hulls[1]), {
      child0: [1, bspfile.CONTENTS_WATER],
      child1: [bspfile.CONTENTS_EMPTY, bspfile.CONTENTS_SOLID],
      type: [3, 5],
      normal: [-0.75, 0.125, 0.5, 0.25, -0.5, 0.75],
      dist: [100.375, -12.625],
    }, "hull 1");
    assertEqual(hulls[2].tree, hulls[1].tree, "hull 2 shares hull 1's nodes");
  }
});

Deno.test("the same map loads identically from BSP29, 2PSB and BSP2", () => {
  const map = { ...smallMap(), lighting: new Uint8Array(128) };
  const da = describe(loadBsp(writeMap(false, map)));
  const psb = loadBsp(writeMap("2psb", map));
  assertEqual(describe(psb), da, "2PSB loaded structures");
  assertEqual(psb.leafs.ambientSoundLevel[2 * 4 + 3], 7, "2PSB ambient level");
  assertEqual(psb.nodes.children[3], ~0, "2PSB leaf 0 child");

  const b = loadBsp(writeMap(true, map));
  assertEqual(describe(b), da, "BSP2 loaded structures");

  // and the BSP2 load has the values the map describes
  assertEqual(b.numsurfaces, 2, "faces");
  assertEqual(
    b.surfaces.flags[1] & types_mod.SURF_PLANEBACK,
    types_mod.SURF_PLANEBACK,
    "side 1",
  );
  assertEqual(b.surfaces.styles[4], 5, "styles");
  assertEqual(b.surfaces.sampleOffset[1], 64, "lightofs");
  assertEqual(b.surfaces.numedges[0], 4, "numedges");
  assertEqual(b.leafs.ambientSoundLevel[2 * 4 + 3], 7, "ambient level");
  const mark = b.marksurfaces?.[b.leafs.firstmarksurface[2]];
  assertEqual(mark, 1, "marksurface");
  assertEqual(
    b.surfaces.flags[1] & types_mod.SURF_UNDERWATER,
    types_mod.SURF_UNDERWATER,
    "underwater from the water leaf",
  );
  assertEqual(b.nodes.children[0], 1, "node child");
  assertEqual(b.nodes.children[3], ~0, "leaf 0 child");
  assertEqual(
    b.hulls[1].tree?.child0[1],
    bspfile.CONTENTS_WATER,
    "clipnode contents",
  );
});

Deno.test("BSP2 reads node bounds as floats past the short range", () => {
  const map = smallMap();
  map.nodes[0].mins = [-40000.5, -64, -32];
  map.nodes[0].maxs = [40000.25, 64, 32];
  map.leafs[1].mins = [-50000, -64, -32];
  map.leafs[1].maxs = [0, 70000, 32];
  const mod = loadBsp(writeMap(true, map));
  assertEqual(mod.nodes.minmaxs[0], -40000.5, "node mins");
  assertEqual(mod.nodes.minmaxs[3], 40000.25, "node maxs");
  assertEqual(mod.leafs.minmaxs[6], -50000, "leaf mins");
  assertEqual(mod.leafs.minmaxs[6 + 4], 70000, "leaf maxs");
});

Deno.test("a surface's corners follow its surfedges, and 0 names either end", () => {
  const map = smallMap();
  map.edges[0] = [4, 1];
  map.surfedges[0] = 0;
  const points = (ids: number[]) =>
    JSON.stringify(ids.map((v) => map.vertexes[v]));
  for (const format of [false, true, "2psb"] as const) {
    const mod = loadBsp(writeMap(format, map));
    const corners = (surf: number, zeroEnd?: 0 | 1) =>
      JSON.stringify(
        Array.from({ length: mod.surfaces.numedges[surf] }, (_, n) => {
          const v = types_mod.surfaceVertex(mod, surf, n, zeroEnd);
          return Array.from(mod.vertexes?.subarray(v, v + 3) ?? []);
        }),
      );
    const square = 0, triangle = 1;
    assertEqual(corners(square), points([4, 1, 2, 3]), "edge 0's start");
    assertEqual(corners(square, 1), points([1, 1, 2, 3]), "edge 0's end");
    assertEqual(corners(triangle), points([3, 2, 4]), "a reversed edge");
    assertEqual(corners(triangle, 1), points([3, 2, 4]), "signs decide");
  }
});

Deno.test("BSP2 node children past 16 bits, and bad children map to the solid leaf", () => {
  // 70000 nodes: the root's front child is node 69999
  const map = smallMap();
  const count = 70000;
  const filler = {
    planenum: 0,
    children: [-1, -1],
    mins: [0, 0, 0],
    maxs: [0, 0, 0],
    firstface: 0,
    numfaces: 0,
  };
  map.nodes = new Array(count).fill(filler);
  map.nodes[0] = { ...filler, children: [count - 1, -1 - 1] };
  // leaf 2; then a leaf index past the leafs, which maps to leaf 0
  map.nodes[count - 1] = { ...filler, planenum: 1, children: [-1 - 2, -1 - 5] };
  // child 0 is never a node in BSP2 (Ironwail Mod_LoadNodes_L2 tests p > 0)
  map.nodes[1] = { ...filler, children: [0, count] };

  const mod = loadBsp(writeMap(true, map));
  const { children, parent } = mod.nodes;
  assertEqual(children[0], count - 1, "node index past 65535");
  assertEqual(children[1], ~1, "leaf 1");
  assertEqual(children[(count - 1) * 2], ~2, "leaf 2");
  assertEqual(
    children[(count - 1) * 2 + 1],
    ~0,
    "leaf index past the leafs",
  );
  assertEqual(parent[count - 1], 0, "parent set through the far child");
  assertEqual(children[2], ~0, "child 0 is the solid leaf");
  assertEqual(children[3], ~0, "child past the nodes is a bad leaf");

  // hull 0 keeps the node index
  assertEqual(mod.hulls[0].tree?.child0[0], count - 1, "hull 0 child");
});

Deno.test("BSP2 clipnode children past 16 bits work in world.ts and pmove.ts", () => {
  // clipnode 0 splits on x = 0 (plane 0): front goes to clipnode 69999,
  // back is empty; 69999 splits on y = 8 (plane 1): front water, back solid
  const map = smallMap();
  const count = 70000;
  map.clipnodes = new Array(count).fill([
    0,
    bspfile.CONTENTS_EMPTY,
    bspfile.CONTENTS_EMPTY,
  ]);
  map.clipnodes[0] = [0, count - 1, bspfile.CONTENTS_EMPTY];
  map.clipnodes[count - 1] = [
    1,
    bspfile.CONTENTS_WATER,
    bspfile.CONTENTS_SOLID,
  ];

  const mod = loadBsp(writeMap(true, map));
  const hull = mod.hulls[1];
  assertEqual(
    hull.tree?.child0[0],
    count - 1,
    "clipnode index past 65535",
  );
  assertEqual(hull.lastclipnode, count - 1, "lastclipnode");

  const cases: [point: number[], contents: number][] = [
    [[10, 20, 0], bspfile.CONTENTS_WATER],
    [[10, 0, 0], bspfile.CONTENTS_SOLID],
    [[-10, 20, 0], bspfile.CONTENTS_EMPTY],
  ];
  for (const [p, contents] of cases) {
    const v = new Float32Array(p);
    assertEqual(
      svHullPointContents(hull, 0, v),
      contents,
      `SV_HullPointContents ${p}`,
    );
    assertEqual(
      pmHullPointContents(hull, 0, v),
      contents,
      `PM_HullPointContents ${p}`,
    );
  }
});

Deno.test("BSP2 edge vertex numbers and marksurfaces past 16 bits", () => {
  const map = smallMap();
  const far = 70000;
  while (map.vertexes.length <= far) map.vertexes.push([0, 0, 0]);
  map.vertexes[far] = [128, 128, 0];
  // a triangle through vertexes 2 (64, 64), far (128, 128) and 1 (64, 0)
  map.edges.push([2, far], [far, 1], [1, 2]);
  map.surfedges.push(7, 8, 9);
  // enough faces that a marksurface needs more than 16 bits
  const face = {
    planenum: 2,
    side: 0,
    firstedge: 7,
    numedges: 3,
    texinfo: 0,
    styles: [0, 255, 255, 255],
    lightofs: -1,
  };
  while (map.faces.length <= far) map.faces.push(face);
  map.marksurfaces = [0, 1, far, 1];
  map.leafs[1].nummark = 3;
  map.leafs[2].firstmark = 3;

  const mod = loadBsp(writeMap(true, map));
  assertEqual(mod.edges?.[7 * 2 + 1], far, "edge vertex past 65535");
  assertEqual(
    mod.marksurfaces?.[mod.leafs.firstmarksurface[1] + 2],
    far,
    "marksurface past 65535",
  );
  // CalcSurfaceExtents went through the far vertex: x runs 64..128
  const { texturemins, extents } = mod.surfaces;
  assertEqual(texturemins[far * 2], 64, "texturemins from the far vertex");
  assertEqual(extents[far * 2], 64, "extents from the far vertex");
});

Deno.test("a scaled texture that fits its face adds no lightmap sample", () => {
  const map = mapFixture();
  // an 80-unit square at (928, 392) with one 64-unit tile fitted to it
  map.vertexes.splice(
    0,
    4,
    [928, 392, 0],
    [1008, 392, 0],
    [1008, 472, 0],
    [928, 472, 0],
  );
  map.texinfos = [{
    vecs: [[0.8, 0, 0, 25.6], [0, -0.8, 0, 57.6]],
    miptex: 0,
    flags: 0,
  }];
  const { surfaces } = loadBsp(writeMap(false, map));
  assertEqual(
    surfaces.texturemins.slice(0, 2).join(),
    "768,-320",
    "texturemins",
  );
  assertEqual(surfaces.extents.slice(0, 2).join(), "64,64", "extents");
});

Deno.test("a leaf whose marksurfaces run past the lump is a Host_Error", () => {
  // smallMap has 3 marksurfaces. BSP2's 32-bit count on an empty leaf would
  // spin the render loops; on a liquid leaf it threw a TypeError.
  const cases: [MapFormat, leaf: number, first: number, num: number][] = [
    [true, 1, 0, 0xffffffff],
    ["2psb", 2, 2, 2],
    [false, 2, 0xffff, 1], // BSP29's 16 bits can still run past
  ];
  for (const [format, leaf, first, num] of cases) {
    const map = smallMap();
    map.leafs[leaf].firstmark = first;
    map.leafs[leaf].nummark = num;
    assertThrows(
      () => loadBsp(writeMap(format, map)),
      new RegExp(
        "^Host_Error: Mod_LoadLeafs: leaf " + leaf +
          " has bad marksurfaces",
      ),
      String(format),
    );
  }

  const map = smallMap();
  map.leafs[2].nummark = 1; // ends at the last marksurface: fine
  loadBsp(writeMap(true, map));
});

Deno.test("node and submodel surfaces past the faces are a Host_Error", () => {
  // smallMap has 2 faces
  const nodeCases: [
    MapFormat,
    node: number,
    first: number,
    num: number,
  ][] = [
    [true, 1, 1, 0xffffffff],
    ["2psb", 0, 3, 0],
    [false, 1, 1, 2], // BSP29's 16 bits can still run past
  ];
  const model = {
    mins: [-64, -64, -64],
    maxs: [64, 64, 64],
    origin: [0, 0, 0],
    headnode: [0, 0, 0, 0],
    visleafs: 2,
    firstface: 0,
    numfaces: 2,
  };
  for (const [format, node, first, num] of nodeCases) {
    const map = smallMap();
    map.nodes[node].firstface = first;
    map.nodes[node].numfaces = num;
    assertThrows(
      () => loadBsp(writeMap(format, map)),
      new RegExp(
        "^Host_Error: Mod_LoadNodes: node " + node + " has bad surfaces in",
      ),
      String(format),
    );
  }

  const modelCases = [[0, 3], [3, 0], [-1, 1], [1, -1], [0x7fffffff, 1]];
  for (const format of [false, true]) {
    for (const [firstface, numfaces] of modelCases) {
      const map = mapFixture();
      map.models = [model, { ...model, firstface, numfaces }];
      assertThrows(
        () => loadBsp(writeMap(format, map)),
        /^Host_Error: Mod_LoadSubmodels: submodel 1 has bad surfaces in/,
        firstface + "+" + numfaces,
      );
    }
  }

  const map = mapFixture();
  map.nodes[1].firstface = 2; // empty, at the end: fine
  map.nodes[1].numfaces = 0;
  map.models = [model, { ...model, firstface: 2, numfaces: 0 }];
  loadBsp(writeMap(false, map));
});

Deno.test("a face's plane, texinfo, surfedges, edges and vertexes are bounds checked", () => {
  const faces = "^Host_Error: Mod_LoadFaces: ";
  const extents = "^Host_Error: CalcSurfaceExtents: ";
  const cases: [
    what: string,
    edit: (m: MapFixture) => void,
    pattern: string,
  ][] = [
    [
      "planenum 3",
      (m) => m.faces[0].planenum = 3,
      faces + "bad planenum 3 in maps/",
    ],
    [
      "planenum -1",
      (m) => m.faces[0].planenum = -1,
      faces + "bad planenum -1 in maps/",
    ],
    [
      "texinfo 1",
      (m) => m.faces[0].texinfo = 1,
      faces + "bad texinfo 1 in maps/",
    ],
    [
      "texinfo -1",
      (m) => m.faces[0].texinfo = -1,
      faces + "bad texinfo -1 in maps/",
    ],
    ["surfedges", (m) => m.faces[1].firstedge = 5, faces + "bad surfedges"],
    ["firstedge", (m) => m.faces[1].firstedge = -1, faces + "bad surfedges"],
    // 7 edges and C's spare one: edge 8 is past them
    ["edge", (m) => m.surfedges[1] = 8, extents + "bad edge 8 in maps/"],
    ["back edge", (m) => m.surfedges[4] = -8, extents + "bad edge -8 in maps/"],
    [
      "vertex",
      (m) => m.edges[2] = [5, 2],
      extents + "bad vertex in edge 2 in maps/",
    ],
    [
      "back vertex",
      (m) => m.edges[3] = [3, 5],
      extents + "bad vertex in edge -3 in maps/",
    ],
    // the renderer reads edge 0's second vertex
    ["edge 0", (m) => {
      m.surfedges[0] = 0;
      m.edges[0] = [0, 5];
    }, extents + "bad vertex in edge 0 in maps/"],
  ];
  for (const format of [false, true]) {
    for (const [what, edit, pattern] of cases) {
      const map = smallMap();
      edit(map);
      assertThrows(
        () => loadBsp(writeMap(format, map)),
        new RegExp(pattern),
        what + (format ? " (BSP2)" : " (BSP29)"),
      );
    }
  }

  // C's spare edge, past the lump's 7, is still an edge (vertex 0 twice)
  const map = smallMap();
  map.surfedges[1] = 7;
  loadBsp(writeMap(false, map));
});

Deno.test("BSP2 has no leaf limit, BSP29 keeps MAX_MAP_LEAFS", () => {
  const map = smallMap();
  const count = bspfile.MAX_MAP_LEAFS + 8;
  const empty = map.leafs[1];
  while (map.leafs.length < count) map.leafs.push({ ...empty, nummark: 0 });
  map.visleafs = count - 1;
  const far = count - 1;
  map.nodes[1].children = [-1 - far, -1 - 0];

  assertThrows(
    () => loadBsp(writeMap(false, map)),
    /leafs exceeds limit/,
    "BSP29 limit",
  );

  const mod = loadBsp(writeMap(true, map));
  assertEqual(mod.leafs.length, count, "leafs");
  assertEqual(mod.nodes.children[2], ~far, "leaf past 32767");

  // an edict touching that leaf keeps its number (Edict.leafnums is int)
  const ent = new Edict(1, 0);
  svFindTouchedLeafs(
    ent,
    mod.nodes,
    mod.leafs,
    0,
    new Float32Array([8, 16, -8]),
    new Float32Array([12, 20, 8]),
  );
  assertEqual(ent.numLeafs, 1, "one leaf touched");
  assertEqual(ent.leafnums[0], far - 1, "leaf number past 32767");
});

Deno.test("BSP2 lump sizes are checked against the BSP2 structs", () => {
  const bytes = writeMap(true, smallMap());
  // cut the clipnode lump to a BSP29 clipnode's size
  const view = new DataView(bytes.buffer);
  view.setInt32(4 + bspfile.LUMP_CLIPNODES * 8 + 4, 8, true);
  assertThrows(() => loadBsp(bytes), /funny lump size/, "clipnodes");
});

Deno.test("other BSP versions are refused", () => {
  const bytes = writeMap(false, smallMap());
  new DataView(bytes.buffer).setInt32(0, 30, true);
  assertThrows(
    () => loadBsp(bytes),
    /unsupported version number \(30\)/,
    "version 30",
  );
});

Deno.test("BSP2 faces far out keep their texturemins and extents (Ironwail int texturemins, FLT_MAX seeds)", () => {
  // s = x and t = y. At x = 40000, y = -40064 the minimums pass a short (an
  // Int16Array would wrap them to -25536 and 25472); at x = 2000000 the
  // face is above id's 999999 min seed, and at y = -200000 below its -99999
  // max seed.
  for (const [x, y] of [[40000, -40064], [2000000, -200000]]) {
    const map = smallMap();
    const base = map.vertexes.length;
    map.vertexes.push([x, y, 0], [x + 64, y, 0], [x + 64, y + 64, 0]);
    const firstedge = map.surfedges.length;
    const e = map.edges.length;
    map.edges.push([base, base + 1], [base + 1, base + 2], [base + 2, base]);
    map.surfedges.push(e, e + 1, e + 2);
    map.faces.push({
      planenum: 2,
      side: 0,
      firstedge: firstedge,
      numedges: 3,
      texinfo: 0,
      styles: [0, 255, 255, 255],
      lightofs: -1,
    });

    const mod = loadBsp(writeMap(true, map));
    const s = (map.faces.length - 1) * 2;
    const { texturemins, extents } = mod.surfaces;
    assertEqual(texturemins[s], x, x + ": texturemins[0]");
    assertEqual(texturemins[s + 1], y, x + ": texturemins[1]");
    assertEqual(extents[s], 64, x + ": extents[0]");
    assertEqual(extents[s + 1], 64, x + ": extents[1]");
  }
});

Deno.test("Mod_LoadBrushModel rejects truncated headers and out-of-range lump bounds", async () => {
  const brushMod = await import("../../../src/sim/model/brush.ts");
  const { modelState } = await import(
    "../../../src/sim/model/model_state.ts"
  );

  const truncated = new Uint8Array(64);
  new DataView(truncated.buffer).setInt32(0, bspfile.BSPVERSION, true);
  assertThrows(
    () => loadBsp(truncated),
    /^Host_Error: Mod_LoadBrushModel: .* is truncated \(64 bytes\)/,
    "truncated BSP header",
  );

  const cases: [
    lump: number,
    ofs: number,
    len: number,
    pattern: RegExp,
    label: string,
  ][] = [
    [
      bspfile.LUMP_VERTEXES,
      -4,
      12,
      /^Host_Error: .*lump out of bounds/,
      "negative fileofs",
    ],
    [
      bspfile.LUMP_VERTEXES,
      128,
      -12,
      /^Host_Error: .*lump out of bounds/,
      "negative filelen",
    ],
    [
      bspfile.LUMP_VERTEXES,
      128,
      1 << 20,
      /^Host_Error: .*lump out of bounds/,
      "vertex lump past EOF",
    ],
    [
      bspfile.LUMP_TEXTURES,
      1 << 20,
      40,
      /^Host_Error: Mod_LoadTextures: lump out of bounds/,
      "texture lump past EOF",
    ],
    [
      bspfile.LUMP_MARKSURFACES,
      1 << 20,
      4,
      /^Host_Error: MOD_LoadBmodel: lump out of bounds/,
      "marksurfaces lump past EOF uses Host_Error",
    ],
    [
      bspfile.LUMP_LEAFS,
      1 << 20,
      44,
      /^Host_Error: .*lump out of bounds/,
      "leafs lump past EOF",
    ],
    [
      bspfile.LUMP_NODES,
      1 << 20,
      44,
      /^Host_Error: .*lump out of bounds/,
      "nodes lump past EOF",
    ],
    [
      bspfile.LUMP_CLIPNODES,
      1 << 20,
      12,
      /^Host_Error: .*lump out of bounds/,
      "clipnodes lump past EOF",
    ],
  ];

  for (const variant of [false, "2psb", true]) {
    for (const [lumpId, ofs, len, pattern, label] of cases) {
      const bytes = writeMap(variant, smallMap());
      const view = new DataView(bytes.buffer);
      view.setInt32(4 + lumpId * 8, ofs, true);
      view.setInt32(4 + lumpId * 8 + 4, len, true);
      assertThrows(
        () => loadBsp(bytes),
        pattern,
        `${String(variant)}: ${label}`,
      );
    }
  }

  // Direct modLoadBrushModel call restores modelState.loadmodel on success and error
  const sentinel = new types_mod.Model();
  sentinel.name = "sentinel";
  const prev = modelState.loadmodel;
  modelState.loadmodel = sentinel;
  try {
    const directMod = new types_mod.Model();
    directMod.name = "maps/__direct_brush.bsp";
    const okBytes = writeMap(true, smallMap());
    brushMod.modLoadBrushModel(directMod, okBytes.buffer);
    assertEqual(modelState.loadmodel, sentinel, "restored after success");

    const badMod = new types_mod.Model();
    badMod.name = "maps/__direct_bad.bsp";
    assertThrows(
      () => brushMod.modLoadBrushModel(badMod, truncated.buffer),
      /is truncated/,
      "direct truncated",
    );
    assertEqual(modelState.loadmodel, sentinel, "restored after error");
  } finally {
    modelState.loadmodel = prev;
  }
});

Deno.test("BspFormat constants and RadiusFromBounds preserve format parity and f32 rounding", async () => {
  const bspxMod = await import("../../../src/sim/model/bsp_bspx.ts");
  const brushMod = await import("../../../src/sim/model/brush.ts");
  assertEqual(bspxMod.BSP_FORMAT_29, 0, "BSP_FORMAT_29");
  assertEqual(bspxMod.BSP_FORMAT_2PSB, 1, "BSP_FORMAT_2PSB");
  assertEqual(bspxMod.BSP_FORMAT_BSP2, 2, "BSP_FORMAT_BSP2");

  const r1 = brushMod.radiusFromBounds([-10, -20, -30], [5, 25, 15]);
  const r2 = brushMod.radiusFromBounds([-100, 0, 0], [0, 0, 0]);
  const expected1 = Math.sqrt(10 * 10 + 25 * 25 + 30 * 30);
  assertEqual(r1, expected1, "first bounds radius");
  assertEqual(r2, 100, "second bounds radius unaffected by scratch reuse");
});

/** smallMap as a Quake 64 file: BSP29 lumps, miptex64_t headers. */
function quake64Map(
  textures: {
    name: string;
    width: number;
    height: number;
    shift: number;
    pixels: Uint8Array;
  }[],
  lighting: Uint8Array,
): Uint8Array {
  const map = {
    ...smallMap(),
    textures: textures.map(() => ({ flags: 0 })),
    lighting,
  };
  const bsp = writeMap(false, map);
  const header = new DataView(bsp.buffer, bsp.byteOffset);
  const lumps: Uint8Array[] = [];
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    const ofs = header.getInt32(4 + i * 8, true);
    const len = header.getInt32(8 + i * 8, true);
    lumps[i] = bsp.slice(ofs, ofs + len);
  }

  const n = textures.length;
  let size = 4 + n * 4;
  for (const t of textures) size += 44 + t.pixels.length;
  const lump = new Uint8Array(size);
  const view = new DataView(lump.buffer);
  view.setInt32(0, n, true);
  let o = 4 + n * 4;
  textures.forEach((t, i) => {
    view.setInt32(4 + i * 4, o, true);
    lump.set(new TextEncoder().encode(t.name), o);
    view.setUint32(o + 16, t.width, true);
    view.setUint32(o + 20, t.height, true);
    view.setUint32(o + 24, t.shift, true);
    view.setUint32(o + 28, 44, true); // mip 0 follows the header
    lump.set(t.pixels, o + 44);
    o += 44 + t.pixels.length;
  });
  lumps[bspfile.LUMP_TEXTURES] = lump;
  return buildBsp(bspfile.BSPVERSION_QUAKE64, lumps);
}

Deno.test('a "Q64 " map loads its shifted miptex and 16-bit lightmaps', () => {
  const magic = new Uint8Array(4);
  new DataView(magic.buffer).setInt32(0, bspfile.BSPVERSION_QUAKE64, true);
  assertEqual(new TextDecoder().decode(magic), " 46Q", "magic");

  const lighting = new Uint8Array(160);
  lighting.set([0b10101101, 0b11010101], 64); // sample 32
  const pixels = new Uint8Array(24 * 8).fill(7);
  const mod = loadBsp(quake64Map(
    [{ name: "wall", width: 24, height: 8, shift: 2, pixels }],
    lighting,
  ));

  assertEqual(mod.bspversion, bspfile.BSPVERSION_QUAKE64, "version");
  const tx = mod.textures?.[0];
  assertEqual(tx?.shift, 2, "shift");
  assertEqual(tx?.width, 24, "a width no 16 multiple");
  assertEqual(tx?.pixels?.[24 * 8 - 1], 7, "first mip copied");
  assertEqual(mod.lightdata?.length, 240, "three bytes a sample");
  assertEqual(mod.litfile, true, "RGB lightdata");
  assertEqual(
    mod.lightdata?.subarray(96, 99).join(),
    [0b10101000, 0b10100000 + 0b110, 0b01010100].join(),
    "RRRRRGGG GGBBBBBB",
  );
  assertEqual(mod.surfaces.sampleOffset[0], -1, "an unlit face stays unlit");
  assertEqual(mod.surfaces.sampleOffset[1], 96, "offset 64 is sample 32");
});

Deno.test("a Quake 64 sky is its top half over its bottom half", () => {
  const pixels = new Uint8Array(32 * 64);
  pixels.fill(1, 0, 32 * 32); // front
  pixels.fill(2, 32 * 32); // back
  sky.rDisposeSkyMaterials();
  loadBsp(quake64Map(
    [{ name: "sky1", width: 32, height: 64, shift: 0, pixels }],
    new Uint8Array(0),
  ));
  sky.rEnsureSkyMaterials();
  const solid = pixelsOf(sky.solidSkyMaterial?.map);
  const alpha = pixelsOf(sky.alphaSkyMaterial?.map);
  sky.rDisposeSkyMaterials();
  assertEqual([solid.width, solid.height].join(), "32,32", "back layer");
  assertEqual([alpha.width, alpha.height].join(), "32,32", "front layer");
  assertEqual(alpha.data[3], 128, "front is half transparent");
  assertEqual(solid.data[3], 255, "back is opaque");
});

Deno.test("a Quake 64 animation missing a frame loads unanimated", () => {
  const pixels = new Uint8Array(16 * 16);
  const mod = loadBsp(quake64Map(
    [{ name: "+1light", width: 16, height: 16, shift: 0, pixels }],
    new Uint8Array(0),
  ));
  assertEqual(mod.textures?.[0]?.animNext, null, "not linked");
});
