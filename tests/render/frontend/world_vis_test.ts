// The world's visibility (src/render/frontend/world_vis.ts, as world_fill.ts
// runs it for a pass) against a reference copy of the rule it had in the
// renderer before it moved here (GLQuake's R_MarkLeaves and
// R_RecursiveWorldNode, and world_meshes.ts rSetWorldBatchVisibility), on E1M1
// when id1 is in the data folder, on LibreQuake's lq_e1m1 when it is fetched,
// and always on a synthetic map.
// No map data is copied into the test: the reference runs on the loaded map.
import { assert, assertEquals } from "@std/assert";
import { handPack } from "../../support/hand_pack.ts";

const { frontState } = await import("../../../src/render/frontend/state.ts");
await import("../../../src/render/scene_passes.ts");
const { frustum, rSetFrustum } = await import(
  "../../../src/render/frontend/view_frustum.ts"
);
const { threeScene } = await import("../../../src/render/three_scene.ts");
const { worldFill } = await import(
  "../../../src/render/frontend/world_fill.ts"
);
const { Entity } = await import("../../../src/sim/entity_types.ts");
const { clFrame } = await import("../../../src/client/frame.ts");
const worldVisTable = {
  get surfaceVisible(): Uint8Array {
    return threeScene.tables.world.surfaceVisible;
  },
  get changed(): boolean {
    return threeScene.tables.world.visibleChanged;
  },
  set changed(value: boolean) {
    threeScene.tables.world.visibleChanged = value;
  },
};
const { rOrigin, rRefdef, vpn, vright, vup } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { r_litwater, r_novis, r_oldskyleaf } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { worldMarkLeaves } = await import(
  "../../../src/render/frontend/world_vis.ts"
);
const { r_mirroralpha } = await import(
  "../../../src/render/shared/cvars.ts"
);
const { angleVectors, boxOnPlaneSide, dotProduct } = await import(
  "../../../src/sim/mathlib.ts"
);
const { modForName, modPointInLeaf } = await import(
  "../../../src/sim/model/load.ts"
);
const { CONTENTS_SKY } = await import(
  "../../../src/sim/model/bspfile.ts"
);
const { modLeafPVS } = await import("../../../src/sim/model/known.ts");
const {
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
} = await import("../../../src/sim/model/types_brush.ts");
const { comAddPack, comLoadPackFile } = await import(
  "../../../src/fs/game_files.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const { GD_DATA_DIR, GD_PAK_PATH } = await import(
  "../../../src/platform/deno/game_data.ts"
);
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();
frontState.rWorldEntity ??= new Entity(); // frontInit makes it

type Model = import("../../../src/sim/model/types.ts").Model;
type Texture = import("../../../src/sim/model/types_brush.ts").Texture;
type RenderWorld =
  import("../../../src/platform/ports/view_port.ts").RenderWorld;
/** A node number, or ~leaf, as the tree names a child. */
type Node = number;

const CONTENTS_SOLID = -2;

function fileOrNull(path: string): Uint8Array | null {
  try {
    return Deno.readFileSync(path);
  } catch {
    return null;
  }
}

const ID1_PAK = fileOrNull(GD_DATA_DIR + "id1/PAK0.PAK") ??
  fileOrNull(GD_DATA_DIR + "id1/pak0.pak");
const LQ_PAK = fileOrNull(GD_PAK_PATH);

// ---------------------------------------------------------------------------
// The reference: today's rule, written out on the loaded map's structs.

/** The surfaces a leaf lists. */
function marksOf(world: Model, leaf: number): number[] {
  const first = world.leafs!.firstmarksurface[leaf];
  const count = world.leafs!.nummarksurfaces[leaf];
  return [...world.marksurfaces!.subarray(first, first + count)];
}

function isPortalLeaf(world: Model, leaf: number): boolean {
  return marksOf(world, leaf).some((s) =>
    (world.surfaces!.flags[s] & SURF_DRAWTURB) !== 0
  );
}

const middle = (world: Model, leaf: number) => {
  const mm = world.leafs!.minmaxs.subarray(leaf * 6, leaf * 6 + 6);
  return [0, 1, 2].map((k) => (mm[k] + mm[k + 3]) / 2);
};

/** Plane `p`, as a surface names it. */
const planeOf = (world: Model, p: number) => ({
  normal: world.planes!.normal.subarray(p * 3, p * 3 + 3),
  dist: world.planes!.dist[p],
});

const childrenOf = (world: Model, node: Node) =>
  world.nodes!.children.subarray(node * 2, node * 2 + 2);

/** How far `origin` is in front of a node's plane. */
function nodeDist(world: Model, node: Node, origin: Float32Array): number {
  const { normal, dist } = world.nodes!;
  return dotProduct(origin, normal.subarray(node * 3, node * 3 + 3)) -
    dist[node];
}

/** The leaves the view shows, one bit per leaf after leaf 0. */
function refVis(
  world: Model,
  leaf: number,
  origin: Float32Array,
  novis: boolean,
): Uint8Array {
  const bytes = (world.numleafs + 31) >> 3;
  const out = new Uint8Array(bytes);
  if (novis === false && leaf >= 0 && isPortalLeaf(world, leaf)) {
    // the fat PVS: every leaf within 8 units of the origin
    const add = (node: Node) => {
      while (true) {
        if (node < 0) {
          if (world.leafs!.contents[~node] !== CONTENTS_SOLID) {
            const pvs = modLeafPVS(~node, world);
            for (let i = 0; i < bytes; i++) out[i] |= pvs[i];
          }
          return;
        }
        const [front, back] = childrenOf(world, node);
        const d = nodeDist(world, node, origin);
        if (d > 8) node = front;
        else if (d < -8) node = back;
        else {
          add(front);
          node = back;
        }
      }
    };
    add(0);
  } else if (novis === true || leaf < 0) {
    out.fill(0xff, 0, (world.numleafs + 7) >> 3);
  } else {
    out.set(modLeafPVS(leaf, world).subarray(0, (world.numleafs + 7) >> 3));
  }
  return out;
}

/** The leaves and nodes marked: each shown leaf and its parents. */
function refMarked(world: Model, vis: Uint8Array): Set<Node> {
  const marked = new Set<Node>();
  for (let i = 0; i < world.numleafs; i++) {
    if ((vis[i >> 3] & (1 << (i & 7))) === 0) continue;
    marked.add(~(i + 1));
    let node: Node = world.leafs!.parent[i + 1];
    while (node >= 0 && !marked.has(node)) {
      marked.add(node);
      node = world.nodes!.parent[node];
    }
  }
  return marked;
}

/** A world surface is shown when a marked, non-solid leaf holds it. */
function refSurfaceVisible(
  world: Model,
  marked: Set<Node>,
): Uint8Array {
  const out = new Uint8Array(world.numsurfaces);
  for (let i = 1; i <= world.numleafs; i++) {
    if (world.leafs!.contents[i] === CONTENTS_SOLID || !marked.has(~i)) {
      continue;
    }
    for (const s of marksOf(world, i)) out[s] = 1;
  }
  return out;
}

/** A walk's surfaces, in walk order. */
interface Walk {
  reached: Set<number>;
  sky: number[];
  mirror: number[]; // of the mirror texture, when there is one
  rest: number[];
}

/** The BSP walk: front to back, culled by the frustum and the backface. */
function refWalk(
  world: Model,
  marked: Set<Node>,
  origin: Float32Array,
  mirror: Texture | null = null,
): Walk {
  const w: Walk = {
    reached: new Set(),
    sky: [],
    mirror: [],
    rest: [],
  };
  const maxs = new Float32Array(3);
  const end = world.firstmodelsurface + world.nummodelsurfaces;
  const { flags, texinfo } = world.surfaces!;
  const visit = (node: Node): void => {
    if (node < 0 && world.leafs!.contents[~node] === CONTENTS_SOLID) return;
    if (!marked.has(node)) return;
    const mins = node < 0 ?
      world.leafs!.minmaxs.subarray(~node * 6) :
      world.nodes!.minmaxs.subarray(node * 6);
    maxs[0] = mins[3];
    maxs[1] = mins[4];
    maxs[2] = mins[5];
    for (let i = 0; i < 4; i++) {
      if (boxOnPlaneSide(mins, maxs, frustum[i]) === 2) return;
    }
    if (node < 0) {
      for (const s of marksOf(world, ~node)) w.reached.add(s);
      return;
    }
    const dot = nodeDist(world, node, origin);
    const side = dot >= 0 ? 0 : 1;
    const children = childrenOf(world, node);
    visit(children[side]);
    const { firstsurface, numsurfaces } = world.nodes!;
    for (let ci = 0; ci < numsurfaces[node]; ci++) {
      const surf = firstsurface[node] + ci;
      if (surf < world.firstmodelsurface || surf >= end) continue;
      if (!w.reached.has(surf)) continue;
      if (
        !(flags[surf] & SURF_UNDERWATER) &&
        ((dot < 0) !== !!(flags[surf] & SURF_PLANEBACK))
      ) continue;
      if (flags[surf] & SURF_DRAWSKY) w.sky.push(surf);
      else if (
        mirror !== null && world.texinfo!.texture[texinfo[surf]] === mirror
      ) {
        w.mirror.push(surf);
      } else w.rest.push(surf);
    }
    visit(children[side ? 0 : 1]);
  };
  visit(0);
  return w;
}

// ---------------------------------------------------------------------------
// The code under test, read back as the reference's shapes.

function observedMarked(world: Model): Set<Node> {
  const out = new Set<Node>();
  const vf = frontState.rVisFrameCount;
  world.nodes!.visframe.forEach((f, n) => {
    if (f === vf) out.add(n);
  });
  for (let i = 1; i <= world.numleafs; i++) {
    if (world.leafs!.visframe[i] === vf) out.add(~i);
  }
  return out;
}

/**
 * Runs the fill for the view set up, as viewPassesDraw does, or with
 * `pvsOrigin` as a portal's pass does.
 */
function fill(world: Model, pvsOrigin?: Float32Array): Walk {
  // a surface the walk lights loses its mark: no light is on any
  const surfaces = world.surfaces!;
  surfaces.cachedDlight.fill(1);
  surfaces.dlightframe.fill(-1);
  threeScene.tables.view.origin.set(rOrigin);
  frontState.cBrushPolys = 0;
  ++frontState.rFrameCount;
  worldFill(
    threeScene,
    frontState,
    clFrame,
    { worldmodel: world } as unknown as RenderWorld,
    pvsOrigin,
  );
  const { sky, mirror } = threeScene.tables.world;
  const list = (
    l: { index: Int32Array; count: number },
  ) => [...l.index.subarray(0, l.count)];
  const numbers = [...surfaces.flags.keys()];
  return {
    reached: new Set(
      numbers.filter((s) => surfaces.visframe[s] === frontState.rFrameCount),
    ),
    sky: list(sky),
    mirror: list(mirror),
    rest: numbers.filter((s) => surfaces.cachedDlight[s] === 0),
  };
}

/** The rest's surfaces that have a lightmap the walk updates. */
function lightmapped(
  world: Model,
  rest: number[],
  litWater: boolean,
): Set<number> {
  const { flags } = world.surfaces!;
  return new Set(
    rest.filter((s) =>
      (flags[s] & SURF_DRAWTURB) === 0 ||
      (litWater && (flags[s] & SURF_DRAWTILED) === 0)
    ),
  );
}

function sameSet<T>(a: Set<T>, b: Set<T>, what: string): void {
  assertEquals(a.size, b.size, what + ": count");
  for (const x of a) assert(b.has(x), what + ": a member is missing");
}

function sameList(a: number[], b: number[], what: string): void {
  assertEquals(a.length, b.length, what + ": length");
  for (let i = 0; i < a.length; i++) assert(a[i] === b[i], what + ": order");
}

// ---------------------------------------------------------------------------

function views(world: Model): number[] {
  // a spread of open leaves, and every leaf by a liquid (the fat PVS)
  const out: number[] = [];
  const step = Math.max(1, (world.numleafs / 48) | 0);
  for (let i = 1; i <= world.numleafs; i++) {
    if (world.leafs!.contents[i] === CONTENTS_SOLID) continue;
    if (i % step === 0 || isPortalLeaf(world, i)) out.push(i);
  }
  return out;
}

/**
 * Fills from each view, at four yaws and with r_litwater 1 and 0, and compares with the reference. Returns the views compared.
 */
function compareOnMap(world: Model): number {
  cl.worldmodel = world;
  TR_BuildLightmaps(); // sizes the world's tables
  const angles = new Float32Array(3);
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  const oldLitWater = r_litwater.value;
  let compared = 0;
  try {
    for (const leaf of views(world)) {
      rOrigin.set(middle(world, leaf));
      rRefdef.vieworg.set(rOrigin);
      for (let yaw = 0; yaw < 360; yaw += 90) {
        angles[1] = yaw;
        angleVectors(angles, vpn, vright, vup);
        rSetFrustum(threeScene.tables.view);
        r_litwater.value = yaw % 180 === 0 ? 1 : 0;

        frontState.rViewLeaf = leaf;
        frontState.rOldViewLeaf = -1;
        worldVisTable.changed = false;
        const got = fill(world);
        const vis = refVis(world, leaf, rOrigin, false);
        const marked = refMarked(world, vis);
        sameSet(observedMarked(world), marked, "marked leaves and nodes");
        assertEquals(
          worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
          refSurfaceVisible(world, marked),
          "surfaceVisible",
        );
        assertEquals(worldVisTable.changed, true, "the backend is told");

        const want = refWalk(world, marked, rOrigin);
        sameSet(got.reached, want.reached, "surfaces reached");
        sameList(got.sky, want.sky, "sky");
        assertEquals(got.mirror, [], "no mirror");
        sameSet(
          new Set(got.rest),
          lightmapped(
            world,
            want.rest,
            world.haslitwater === true && r_litwater.value !== 0,
          ),
          "surfaces lit",
        );
        assertEquals(
          frontState.cBrushPolys,
          want.rest.length,
          "r_speeds' count",
        );
        compared++;
      }
    }
  } finally {
    r_litwater.value = oldLitWater;
  }
  return compared;
}

/** r_novis 1, no view leaf, and the same leaf twice (nothing to mark). */
function compareSpecialCases(world: Model): void {
  cl.worldmodel = world;
  TR_BuildLightmaps();
  const leaf = views(world)[0];
  const everything = refMarked(world, refVis(world, -1, rOrigin, true));

  const oldNovis = r_novis.value;
  try {
    r_novis.value = 1;
    frontState.rViewLeaf = leaf;
    frontState.rOldViewLeaf = leaf; // r_novis marks even for the same leaf
    fill(world);
    sameSet(observedMarked(world), everything, "r_novis 1");
  } finally {
    r_novis.value = oldNovis;
  }

  frontState.rViewLeaf = -1;
  frontState.rOldViewLeaf = leaf;
  fill(world);
  sameSet(observedMarked(world), everything, "outside the map");
  assertEquals(
    worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
    refSurfaceVisible(world, everything),
    "surfaceVisible outside the map",
  );

  // One view over the marked map for the walk's own cases
  const angles = new Float32Array(3);
  rOrigin.set(middle(world, leaf));
  rRefdef.vieworg.set(rOrigin);
  angleVectors(angles, vpn, vright, vup);
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  rSetFrustum(threeScene.tables.view);
  // a mirror's surfaces go to its list while it reflects, those on the plane
  // of the last one walked
  const oldMirrorTexture = frontState.mirrortexturenum;
  const oldAlpha = r_mirroralpha.value;
  try {
    r_mirroralpha.value = 0.5;
    const full = refWalk(world, everything, rOrigin);
    const { plane: planes, texinfo } = world.surfaces!;
    const mirror = world.texinfo!.texture[texinfo[full.rest[0]]]!;
    frontState.mirrortexturenum = world.textures!.indexOf(mirror);
    const got = fill(world);
    const want = refWalk(world, everything, rOrigin, mirror);
    const p = planes[want.mirror[want.mirror.length - 1]];
    const plane = planeOf(world, p);
    sameList(
      got.mirror,
      want.mirror.filter((s) => planes[s] === p),
      "the mirror's surfaces",
    );
    assertEquals(
      [...threeScene.tables.view.mirrorPlane],
      [...plane.normal, plane.dist].map(Math.fround),
    );
    sameSet(
      new Set(got.rest),
      lightmapped(world, want.rest, world.haslitwater === true),
      "the mirror's surfaces are not lit",
    );
    assertEquals(frontState.cBrushPolys, want.rest.length);

    r_mirroralpha.value = 1;
    assertEquals(fill(world).mirror, [], "no mirror at the default alpha");
    assertEquals(frontState.cBrushPolys, full.rest.length);
  } finally {
    frontState.mirrortexturenum = oldMirrorTexture;
    r_mirroralpha.value = oldAlpha;
  }

  // the same leaf again (no liquid): nothing is marked, the counter stays
  const plain = views(world).find((l) => !isPortalLeaf(world, l))!;
  frontState.rViewLeaf = plain;
  frontState.rOldViewLeaf = -1;
  fill(world);
  const vf = frontState.rVisFrameCount;
  const bytes = worldVisTable.surfaceVisible.slice(0, world.numsurfaces);
  frontState.rOldViewLeaf = plain;
  worldVisTable.changed = false;
  fill(world);
  assertEquals(worldVisTable.changed, false, "same leaf: nothing to show");
  assertEquals(frontState.rVisFrameCount, vf, "same leaf: not marked again");
  assertEquals(
    worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
    bytes,
    "same leaf: surfaceVisible kept",
  );
}

function loadPakMap(pak: Uint8Array, map: string): Model {
  comAddPack(comLoadPackFile("pak0.pak", pak.slice().buffer));
  const world = modForName("maps/" + map + ".bsp", true);
  assert(world !== null, map + " loads");
  return world;
}

Deno.test({
  name: "visibility matches the old rule on E1M1",
  ignore: ID1_PAK === null,
}, () => {
  const world = loadPakMap(ID1_PAK!, "e1m1");
  assert(compareOnMap(world) > 100, "views compared");
  compareSpecialCases(world);
});

Deno.test({
  name: "visibility matches the old rule on lq_e1m1",
  ignore: LQ_PAK === null,
}, () => {
  const world = loadPakMap(LQ_PAK!, "lq_e1m1");
  assert(compareOnMap(world) > 100, "views compared");
  compareSpecialCases(world);
});

/** smallMap, loaded once */
let _synthetic: Model | null = null;
function syntheticMap(): Model {
  if (_synthetic !== null) return _synthetic;
  const bytes = writeMap(false, smallMap());
  const name = "maps/__world_vis.bsp";
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
    // deno-lint-ignore no-explicit-any
  }) as any);
  const world = modForName(name, true)!;
  // the map has no textures; a face in a real one always has one
  const wall = { name: "wall", animTotal: 0 } as unknown as Texture;
  const { texture } = world.texinfo!;
  for (let i = 0; i < texture.length; i++) texture[i] ??= wall;
  world.textures ??= [wall];
  _synthetic = world;
  return world;
}

Deno.test("visibility matches the old rule on a synthetic map", () => {
  const world = syntheticMap();
  assert(compareOnMap(world) > 0, "views compared");
  compareSpecialCases(world);
});

Deno.test("a portal's pass marks a liquid leaf's fat PVS from its point", () => {
  const world = syntheticMap();
  cl.worldmodel = world;
  TR_BuildLightmaps();
  const leafs = world.leafs!;
  let water = -1;
  for (let i = 1; i <= world.numleafs; i++) {
    if (leafs.contents[i] === -3) water = i; // CONTENTS_WATER
  }
  assert(water > 0, "the map has a water leaf");
  // smallMap's planes: x = 0, then y = 8 between the water and solid
  const inWater = new Float32Array([32, 32, 0]);
  assertEquals(modPointInLeaf(inWater, world), water);
  // the map has no textures to flag it: the leaf holds a liquid surface
  const oldLiquid = leafs.liquid[water];
  leafs.liquid[water] = 1;
  try {
    frontState.rViewLeaf = water;
    frontState.rOldViewLeaf = -1;
    rOrigin.set(inWater);
    fill(world);
    const want = observedMarked(world);
    assert(want.size > 0, "the leaf's fat PVS marks leaves");

    // the portal's camera, behind the far wall in solid; the leaf is the
    // exit point's, in the water
    const behind = new Float32Array([32, -32, 0]);
    assertEquals(leafs.contents[modPointInLeaf(behind, world)], CONTENTS_SOLID);
    rOrigin.set(behind);
    frontState.rOldViewLeaf = -1;
    fill(world, inWater);
    sameSet(observedMarked(world), want, "marked from the exit point");
  } finally {
    leafs.liquid[water] = oldLiquid;
  }
});

Deno.test("r_oldskyleaf draws a sky leaf's surfaces, else leaves them out", () => {
  const world = syntheticMap();
  const leafs = world.leafs!;
  let water = -1;
  for (let i = 1; i <= world.numleafs; i++) {
    if (leafs.contents[i] === -3) water = i; // CONTENTS_WATER
  }
  const inLeaf = world.marksurfaces![leafs.firstmarksurface[water]];
  const contents = leafs.contents.slice();
  const st = {
    rViewLeaf: -1,
    rOldViewLeaf: -1,
    rVisFrameCount: 0,
    rFrameCount: 0,
  };
  const visible = new Uint8Array(world.numsurfaces);
  const origin = new Float32Array(3);
  const mark = () => worldMarkLeaves(world, st, origin, false, visible);
  // every open leaf a sky leaf: no surface is left but by r_oldskyleaf
  for (let i = 1; i <= world.numleafs; i++) {
    if (leafs.contents[i] !== CONTENTS_SOLID) leafs.contents[i] = CONTENTS_SKY;
  }
  try {
    mark();
    assertEquals(visible[inLeaf], 0, "r_oldskyleaf 0");
    // the same view leaf: the cvar alone marks again
    r_oldskyleaf.value = 1;
    assertEquals(mark(), true);
    assertEquals(visible[inLeaf], 1, "r_oldskyleaf 1");
    assertEquals(mark(), false, "nothing changed");
  } finally {
    r_oldskyleaf.value = 0;
    leafs.contents.set(contents);
  }
});
