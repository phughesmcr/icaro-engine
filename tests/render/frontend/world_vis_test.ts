// The world's visibility (src/render/frontend/world_vis.ts) against a
// reference copy of the rule it had in the renderer before stage 6 PR 3
// (world_surfaces.ts rMarkLeaves, rRecursiveWorldNode and world_meshes.ts
// rSetWorldBatchVisibility), on E1M1 when id1 is in the data folder, on
// LibreQuake's lq_e1m1 when it is fetched, and always on a synthetic map.
// No map data is copied into the test: the reference runs on the loaded map.
import { assert, assertEquals } from "@std/assert";

const { rState } = await import("../../../src/render/render_state.ts");
const gl_rsurf = await import("../../../src/render/world_surfaces.ts");
await import("../../../src/render/scene_passes.ts");
const { frustum, modelorg, rSetFrustum } = await import(
  "../../../src/render/frontend/view_frustum.ts"
);
const { threeScene } = await import("../../../src/render/three_scene.ts");
const { worldChains } = await import(
  "../../../src/render/frontend/world_vis.ts"
);
const worldVisTable = {
  get surfaceVisible(): Uint8Array {
    return threeScene.tables.world.surfaceVisible;
  },
};
const { rOrigin, rRefdef, vpn, vright, vup } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { gl_texsort, r_novis } = await import(
  "../../../src/render/definitions.ts"
);
const { angleVectors, boxOnPlaneSide, dotProduct } = await import(
  "../../../src/sim/mathlib.ts"
);
const { modForName } = await import("../../../src/sim/model/load.ts");
const { modLeafPVS } = await import("../../../src/sim/model/known.ts");
const { SURF_DRAWSKY, SURF_DRAWTURB, SURF_PLANEBACK, SURF_UNDERWATER } =
  await import("../../../src/sim/model/types.ts");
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
const { TR_BindClient } = await import("../../support/render_bind.ts");
await import("../../support/model_bind.ts");
TR_BindClient();

type Model = import("../../../src/sim/model/types.ts").Model;
type MLeaf = import("../../../src/sim/model/types.ts").MLeaf;
type MNode = import("../../../src/sim/model/types.ts").MNode;
type MSurface = import("../../../src/sim/model/types.ts").MSurface;
type Texture = import("../../../src/sim/model/types.ts").Texture;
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

interface Walk {
  reached: Set<MSurface>;
  chains: Map<Texture, MSurface[]>; // gl_texsort 1, in chain order
  sky: MSurface[]; // gl_texsort 0, in chain order
  water: MSurface[];
  sequential: MSurface[]; // gl_texsort 0, in walk order
}

/** The BSP walk: front to back, culled by the frustum and the backface. */
function refWalk(
  world: Model,
  marked: Set<Node>,
  origin: Float32Array,
  texsort: boolean,
): Walk {
  const w: Walk = {
    reached: new Set(),
    chains: new Map(),
    sky: [],
    water: [],
    sequential: [],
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
      if (texsort) {
        const t = surf.texinfo?.texture ?? null;
        if (t === null) continue;
        let chain = w.chains.get(t);
        if (chain === undefined) w.chains.set(t, chain = []);
        chain.unshift(surf); // the chain is pushed at its head
      } else if (surf.flags & SURF_DRAWSKY) w.sky.unshift(surf);
      else if (surf.flags & SURF_DRAWTURB) w.water.unshift(surf);
      else w.sequential.push(surf);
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
  const vf = rState.rVisFrameCount;
  for (const n of world.nodes!) if (n.visframe === vf) out.add(n);
  for (let i = 1; i <= world.numleafs; i++) {
    if (world.leafs![i].visframe === vf) out.add(world.leafs![i]);
  }
  return out;
}

function observedWalk(world: Model, texsort: boolean): Walk {
  const w: Walk = {
    reached: new Set(),
    chains: new Map(),
    sky: [],
    water: [],
    sequential: [],
  };
  const fc = rState.rFrameCount;
  for (const s of world.surfaces!) if (s.visframe === fc) w.reached.add(s);
  if (texsort) {
    for (let i = 0; i < world.numtextures; i++) {
      const t = world.textures![i];
      if (t === null || t.texturechain === null) continue;
      const chain: MSurface[] = [];
      for (let s: MSurface | null = t.texturechain; s; s = s.texturechain) {
        chain.push(s);
      }
      w.chains.set(t, chain);
      t.texturechain = null;
    }
  } else {
    // take gl_texsort 0's lists and clear them, as the draw does
    // (drawTextureChains, rDrawWaterSurfaces)
    const lists = worldChains;
    for (let s = lists.sky; s !== null; s = s.texturechain) w.sky.push(s);
    for (let s = lists.water; s !== null; s = s.texturechain) w.water.push(s);
    for (let i = 0; i < lists.sequentialCount; i++) {
      w.sequential.push(lists.sequential[i]);
    }
    lists.sky = null;
    lists.water = null;
  }
  return w;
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
 * Marks and walks from each view, at four yaws and with gl_texsort 1 and 0,
 * and compares with the reference. Returns the views compared.
 */
function compareOnMap(world: Model): number {
  cl.worldmodel = world;
  gl_rsurf.glBuildLightmaps(); // sizes the world's tables
  const index = new Map<MSurface, number>();
  world.surfaces!.forEach((s, i) => index.set(s, i));
  const angles = new Float32Array(3);
  threeScene.tables.view.fovX = 90;
  threeScene.tables.view.fovY = 90;
  rState.mirror = false;
  const oldTexsort = gl_texsort.value;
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
        const texsort = yaw % 180 === 0;
        gl_texsort.value = texsort ? 1 : 0;

        rState.rViewLeaf = leaf;
        rState.rOldViewLeaf = null;
        gl_rsurf.rMarkLeaves();
        const vis = refVis(world, leaf, rOrigin, false);
        const marked = refMarked(world, vis);
        sameSet(observedMarked(world), marked, "marked leaves and nodes");
        assertEquals(
          worldVisTable.surfaceVisible.subarray(0, world.numsurfaces),
          refSurfaceVisible(world, marked, index),
          "surfaceVisible",
        );

        modelorg.set(rOrigin);
        ++rState.rFrameCount;
        gl_rsurf.rRecursiveWorldNode(world.nodes![0]);
        const got = observedWalk(world, texsort);
        const want = refWalk(world, marked, rOrigin, texsort);
        sameSet(got.reached, want.reached, "surfaces reached");
        assertEquals(got.chains.size, want.chains.size, "textures chained");
        for (const [t, chain] of want.chains) {
          sameList(got.chains.get(t) ?? [], chain, "texture chain");
        }
        sameList(got.sky, want.sky, "sky chain");
        sameList(got.water, want.water, "water chain");
        sameList(got.sequential, want.sequential, "sequential surfaces");
        compared++;
      }
    }
  } finally {
    gl_texsort.value = oldTexsort;
  }
  return compared;
}

/** r_novis 1, no view leaf, and the same leaf twice (nothing to mark). */
function compareSpecialCases(world: Model): void {
  cl.worldmodel = world;
  gl_rsurf.glBuildLightmaps();
  const index = new Map<MSurface, number>();
  world.surfaces!.forEach((s, i) => index.set(s, i));
  const leaf = views(world)[0];
  const everything = refMarked(world, refVis(world, null, rOrigin, true));

  const oldNovis = r_novis.value;
  try {
    r_novis.value = 1;
    rState.rViewLeaf = leaf;
    rState.rOldViewLeaf = leaf; // r_novis marks even for the same leaf
    gl_rsurf.rMarkLeaves();
    sameSet(observedMarked(world), everything, "r_novis 1");
  } finally {
    r_novis.value = oldNovis;
  }

  rState.rViewLeaf = null;
  rState.rOldViewLeaf = leaf;
  gl_rsurf.rMarkLeaves();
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
  modelorg.set(rOrigin);
  const oldTexsort = gl_texsort.value;
  const oldMirrorTexture = rState.mirrortexturenum;
  // past every frame compareOnMap stamped on this map's surfaces, which
  // glBuildLightmaps above set back to 1
  rState.rFrameCount += 1 << 20;
  try {
    // gl_texsort 0: each walk starts its sequential list afresh
    gl_texsort.value = 0;
    const want = refWalk(world, everything, rOrigin, false);
    ++rState.rFrameCount;
    gl_rsurf.rRecursiveWorldNode(world.nodes![0]);
    worldChains.sky = null; // as the draw leaves them
    worldChains.water = null;
    ++rState.rFrameCount;
    gl_rsurf.rRecursiveWorldNode(world.nodes![0]);
    sameList(
      observedWalk(world, false).sequential,
      want.sequential,
      "second walk's sequential surfaces",
    );

    // a mirror's view leaves the mirror's texture unchained
    gl_texsort.value = 1;
    const full = refWalk(world, everything, rOrigin, true);
    const [mirrored] = full.chains.keys();
    if (mirrored !== undefined && world.textures) {
      rState.mirror = true;
      rState.mirrortexturenum = world.textures.indexOf(mirrored);
      ++rState.rFrameCount;
      gl_rsurf.rRecursiveWorldNode(world.nodes![0]);
      const got = observedWalk(world, true);
      assert(!got.chains.has(mirrored), "mirror texture not chained");
      assertEquals(got.chains.size, full.chains.size - 1, "other textures");
    }
  } finally {
    rState.mirror = false;
    rState.mirrortexturenum = oldMirrorTexture;
    gl_texsort.value = oldTexsort;
  }

  // the same leaf again (no liquid): nothing is marked, the counter stays
  const plain = views(world).find((l) => !isPortalLeaf(l))!;
  rState.rViewLeaf = plain;
  rState.rOldViewLeaf = null;
  gl_rsurf.rMarkLeaves();
  const vf = rState.rVisFrameCount;
  const bytes = worldVisTable.surfaceVisible.slice(0, world.numsurfaces);
  rState.rOldViewLeaf = plain;
  gl_rsurf.rMarkLeaves();
  assertEquals(rState.rVisFrameCount, vf, "same leaf: not marked again");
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
  assert(compareOnMap(world) > 0, "views compared");
  compareSpecialCases(world);
});
