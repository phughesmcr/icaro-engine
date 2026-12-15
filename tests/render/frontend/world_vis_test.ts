// The world's visibility (src/render/frontend/world_vis.ts, as world_fill.ts
// runs it for a pass) against a reference copy of the rule it had in the
// renderer before stage 6 PR 3 (GLQuake's R_MarkLeaves and
// R_RecursiveWorldNode, and world_meshes.ts rSetWorldBatchVisibility), on E1M1 when id1 is in the data folder, on
// LibreQuake's lq_e1m1 when it is fetched, and always on a synthetic map.
// No map data is copied into the test: the reference runs on the loaded map.
import { assert, assertEquals } from "@std/assert";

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
const { r_litwater, r_novis } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { r_mirroralpha } = await import(
  "../../../src/render/shared/cvars.ts"
);
const { angleVectors, boxOnPlaneSide, dotProduct } = await import(
  "../../../src/sim/mathlib.ts"
);
const { modForName } = await import("../../../src/sim/model/load.ts");
const { modLeafPVS } = await import("../../../src/sim/model/known.ts");
const {
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
} = await import("../../../src/sim/model/types.ts");
const { comAddPack, comLoadPackFile } = await import(
  "../../../src/fs/game_files.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const { GD_DATA_DIR, GD_PAK_PATH } = await import(
  "../../../src/platform/deno/game_data.ts"
);
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.js"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();
frontState.rWorldEntity ??= new Entity(); // frontInit makes it

type Model = import("../../../src/sim/model/types.ts").Model;
type MLeaf = import("../../../src/sim/model/types.ts").MLeaf;
type MNode = import("../../../src/sim/model/types.ts").MNode;
type MSurface = import("../../../src/sim/model/types.ts").MSurface;
type Texture = import("../../../src/sim/model/types.ts").Texture;
type RenderWorld =
  import("../../../src/platform/ports/render_port.ts").RenderWorld;
type Node = MNode | MLeaf;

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

function isPortalLeaf(leaf: MLeaf): boolean {
  const marks = leaf.firstmarksurface;
  if (marks === 0) return false;
  for (let i = 0; i < leaf.nummarksurfaces; i++) {
    if ((marks[i].flags & SURF_DRAWTURB) !== 0) return true;
  }
  return false;
}

/** The leaves the view shows, one bit per leaf after leaf 0. */
function refVis(
  world: Model,
  leaf: MLeaf | null,
  origin: Float32Array,
  novis: boolean,
): Uint8Array {
  const bytes = (world.numleafs + 31) >> 3;
  const out = new Uint8Array(bytes);
  if (novis === false && leaf !== null && isPortalLeaf(leaf)) {
    // the fat PVS: every leaf within 8 units of the origin
    const add = (node: Node) => {
      while (true) {
        if (node.contents < 0) {
          if (node.contents !== CONTENTS_SOLID) {
            const pvs = modLeafPVS(node as MLeaf, world);
            for (let i = 0; i < bytes; i++) out[i] |= pvs[i];
          }
          return;
        }
        const plane = (node as MNode).plane!;
        const d = dotProduct(origin, plane.normal) - plane.dist;
        if (d > 8) node = (node as MNode).children[0]!;
        else if (d < -8) node = (node as MNode).children[1]!;
        else {
          add((node as MNode).children[0]!);
          node = (node as MNode).children[1]!;
        }
      }
    };
    add(world.nodes![0]);
  } else if (novis === true || leaf === null) {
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
    let node: Node | null = world.leafs![i + 1] ?? null;
    while (node !== null && !marked.has(node)) {
      marked.add(node);
      node = node.parent;
    }
  }
  return marked;
}

/** A world surface is shown when a marked, non-solid leaf holds it. */
function refSurfaceVisible(
  world: Model,
  marked: Set<Node>,
  index: Map<MSurface, number>,
): Uint8Array {
  const out = new Uint8Array(world.numsurfaces);
  for (let i = 1; i <= world.numleafs; i++) {
    const leaf = world.leafs![i];
    if (leaf.contents === CONTENTS_SOLID || !marked.has(leaf)) continue;
    const marks = leaf.firstmarksurface;
    if (marks === 0) continue;
    for (let j = 0; j < leaf.nummarksurfaces; j++) {
      out[index.get(marks[j])!] = 1;
    }
  }
  return out;
}

/** A walk's surfaces, in walk order. */
interface Walk {
  reached: Set<MSurface>;
  sky: MSurface[];
  mirror: MSurface[]; // of the mirror texture, when there is one
  rest: MSurface[];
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
  const visit = (node: Node | null): void => {
    if (node === null || node.contents === CONTENTS_SOLID) return;
    if (!marked.has(node)) return;
    maxs[0] = node.minmaxs[3];
    maxs[1] = node.minmaxs[4];
    maxs[2] = node.minmaxs[5];
    for (let i = 0; i < 4; i++) {
      if (boxOnPlaneSide(node.minmaxs, maxs, frustum[i]) === 2) return;
    }
    if (node.contents < 0) {
      const leaf = node as MLeaf;
      if (leaf.firstmarksurface && leaf.nummarksurfaces) {
        for (let c = 0; c < leaf.nummarksurfaces; c++) {
          w.reached.add(leaf.firstmarksurface[c]);
        }
      }
      return;
    }
    const n = node as MNode;
    const plane = n.plane!;
    const dot = dotProduct(origin, plane.normal) - plane.dist;
    const side = dot >= 0 ? 0 : 1;
    visit(n.children[side]);
    for (let ci = 0; ci < n.numsurfaces; ci++) {
      const k = n.firstsurface + ci;
      if (k < world.firstmodelsurface || k >= end) continue;
      const surf = world.surfaces![k];
      if (!w.reached.has(surf)) continue;
      if (
        !(surf.flags & SURF_UNDERWATER) &&
        ((dot < 0) !== !!(surf.flags & SURF_PLANEBACK))
      ) continue;
      if (surf.flags & SURF_DRAWSKY) w.sky.push(surf);
      else if (mirror !== null && surf.texinfo!.texture === mirror) {
        w.mirror.push(surf);
      } else w.rest.push(surf);
    }
    visit(n.children[side ? 0 : 1]);
  };
  visit(world.nodes![0]);
  return w;
}

// ---------------------------------------------------------------------------
// The code under test, read back as the reference's shapes.

function observedMarked(world: Model): Set<Node> {
  const out = new Set<Node>();
  const vf = frontState.rVisFrameCount;
  for (const n of world.nodes!) if (n.visframe === vf) out.add(n);
  for (let i = 1; i <= world.numleafs; i++) {
    if (world.leafs![i].visframe === vf) out.add(world.leafs![i]);
  }
  return out;
}

/** Runs the fill for the view set up, as viewPassesDraw does. */
function fill(world: Model): Walk {
  // a surface the walk lights loses its mark: no light is on any
  for (const s of world.surfaces!) {
    s.cachedDlight = true;
    s.dlightframe = -1;
  }
  threeScene.tables.view.origin.set(rOrigin);
  frontState.cBrushPolys = 0;
  ++frontState.rFrameCount;
  worldFill(
    threeScene,
    frontState,
    clFrame,
    { worldmodel: world } as unknown as RenderWorld,
  );
  const { sky, mirror } = threeScene.tables.world;
  const list = (l: { index: Int32Array; count: number }) =>
    [...l.index.subarray(0, l.count)].map((k) => world.surfaces![k]);
  return {
    reached: new Set(
      world.surfaces!.filter((s) => s.visframe === frontState.rFrameCount),
    ),
    sky: list(sky),
    mirror: list(mirror),
    rest: world.surfaces!.filter((s) => s.cachedDlight === false),
  };
}

/** The rest's surfaces that have a lightmap the walk updates. */
function lightmapped(rest: MSurface[], litWater: boolean): Set<MSurface> {
  return new Set(
    rest.filter((s) =>
      (s.flags & SURF_DRAWTURB) === 0 ||
      (litWater && (s.flags & SURF_DRAWTILED) === 0)
    ),
  );
}

function sameSet<T>(a: Set<T>, b: Set<T>, what: string): void {
  assertEquals(a.size, b.size, what + ": count");
  for (const x of a) assert(b.has(x), what + ": a member is missing");
}

function sameList(a: MSurface[], b: MSurface[], what: string): void {
  assertEquals(a.length, b.length, what + ": length");
  for (let i = 0; i < a.length; i++) assert(a[i] === b[i], what + ": order");
}

// ---------------------------------------------------------------------------

function views(world: Model): MLeaf[] {
  // a spread of open leaves, and every leaf by a liquid (the fat PVS)
  const out: MLeaf[] = [];
  const step = Math.max(1, (world.numleafs / 48) | 0);
  for (let i = 1; i <= world.numleafs; i++) {
    const leaf = world.leafs![i];
    if (leaf.contents === CONTENTS_SOLID) continue;
    if (i % step === 0 || isPortalLeaf(leaf)) out.push(leaf);
  }
  return out;
}

/**
 * Fills from each view, at four yaws and with r_litwater 1 and 0, and compares with the reference. Returns the views compared.
 */
function compareOnMap(world: Model): number {
  cl.worldmodel = world;
  TR_BuildLightmaps(); // sizes the world's tables
  const index = new Map<MSurface, number>();
  world.surfaces!.forEach((s, i) => index.set(s, i));
  const angles = new Float32Array(3);
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  const oldLitWater = r_litwater.value;
  let compared = 0;
  try {
    for (const leaf of views(world)) {
      for (let k = 0; k < 3; k++) {
        rOrigin[k] = rRefdef.vieworg[k] = (leaf.minmaxs[k] +
          leaf.minmaxs[k + 3]) / 2;
      }
      for (let yaw = 0; yaw < 360; yaw += 90) {
        angles[1] = yaw;
        angleVectors(angles, vpn, vright, vup);
        rSetFrustum(threeScene.tables.view);
        r_litwater.value = yaw % 180 === 0 ? 1 : 0;

        frontState.rViewLeaf = leaf;
        frontState.rOldViewLeaf = null;
        worldVisTable.changed = false;
        const got = fill(world);
        const vis = refVis(world, leaf, rOrigin, false);
        const marked = refMarked(world, vis);
        sameSet(observedMarked(world), marked, "marked leaves and nodes");
        assertEquals(
          worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
          refSurfaceVisible(world, marked, index),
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
  const index = new Map<MSurface, number>();
  world.surfaces!.forEach((s, i) => index.set(s, i));
  const leaf = views(world)[0];
  const everything = refMarked(world, refVis(world, null, rOrigin, true));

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

  frontState.rViewLeaf = null;
  frontState.rOldViewLeaf = leaf;
  fill(world);
  sameSet(observedMarked(world), everything, "outside the map");
  assertEquals(
    worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
    refSurfaceVisible(world, everything, index),
    "surfaceVisible outside the map",
  );

  // One view over the marked map for the walk's own cases
  const angles = new Float32Array(3);
  for (let k = 0; k < 3; k++) {
    rOrigin[k] = rRefdef.vieworg[k] = (leaf.minmaxs[k] + leaf.minmaxs[k + 3]) /
      2;
  }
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
    const mirror = full.rest[0].texinfo!.texture!;
    frontState.mirrortexturenum = world.textures!.indexOf(mirror);
    const got = fill(world);
    const want = refWalk(world, everything, rOrigin, mirror);
    const plane = want.mirror[want.mirror.length - 1].plane!;
    sameList(
      got.mirror,
      want.mirror.filter((s) => s.plane === plane),
      "the mirror's surfaces",
    );
    assertEquals(
      [...threeScene.tables.view.mirrorPlane],
      [...plane.normal, plane.dist].map(Math.fround),
    );
    sameSet(
      new Set(got.rest),
      lightmapped(want.rest, world.haslitwater === true),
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
  const plain = views(world).find((l) => !isPortalLeaf(l))!;
  frontState.rViewLeaf = plain;
  frontState.rOldViewLeaf = null;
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
  comAddPack(comLoadPackFile("pak0.pak", pak.slice().buffer)!);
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

Deno.test("visibility matches the old rule on a synthetic map", () => {
  const bytes = writeMap(false, smallMap());
  const name = "maps/__world_vis.bsp";
  comAddPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: new Uint8Array(bytes).buffer,
    // deno-lint-ignore no-explicit-any
  } as any);
  const world = modForName(name, true)!;
  // the map has no textures; a face in a real one always has one
  const wall = { name: "wall", animTotal: 0 } as unknown as Texture;
  for (const surf of world.surfaces!) surf.texinfo!.texture ??= wall;
  world.textures ??= [wall];
  assert(compareOnMap(world) > 0, "views compared");
  compareSpecialCases(world);
});
