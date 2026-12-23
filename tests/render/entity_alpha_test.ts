// entity_alpha.ts rEntAlphaApplyMesh: alias model alpha (Ironwail r_alias.c)
// swaps the mesh's material for a cached transparent clone, keeps that
// clone in step with a per-entity material mesh.ts changes in place
// (the r_lerpmodels material), and swaps the base back when opaque.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
const THREE = await import("three");
const { DrawCache } = await import("../../src/render/draw_cache.ts");
const { rEntAlphaApply, rEntAlphaApplyMesh, rEntAlphaIsClone } = await import(
  "../../src/render/entity_alpha.ts"
);
const { ENTALPHA_DEFAULT, ENTALPHA_ONE, entAlphaEncode, entAlphaDecode } =
  await import("../../src/games/shared/protocol.ts");

// The shim's Material has no clone(); this stands in for AliasMaterial
class FakeAliasMaterial extends THREE.Material {
  constructor() {
    super();
    this.map = null;
    this.alphaTest = 0;
    this.vertexColors = false;
    this.fullbrightMap = null;
    this.depthWrite = true;
    this.needsUpdate = false;
  }

  onBeforeCompile() {}

  customProgramCacheKey() {
    return "alias";
  }

  clone() {
    const m = new FakeAliasMaterial();
    m.map = this.map;
    m.alphaTest = this.alphaTest;
    m.vertexColors = this.vertexColors;
    m.fullbrightMap = this.fullbrightMap;
    m.side = this.side;
    return m;
  }
}

Deno.test("R_EntAlpha_ApplyMesh blends alias models and follows in-place skin changes", () => {
  const skinA = { name: "a" },
    skinB = { name: "b" },
    fullbright = { name: "fb" };
  const base = new FakeAliasMaterial();
  base.map = skinA;
  const texNode = { value: skinA };
  base.userData = { quakeKind: "alias", texNode };
  const mesh = { material: base };
  const e = { alpha: ENTALPHA_DEFAULT };
  const cache = new DrawCache(); // its render key's record

  // opaque: untouched
  rEntAlphaApplyMesh(e.alpha, mesh, cache);
  assertEqual(mesh.material, base, "opaque keeps the base");

  e.alpha = entAlphaEncode(0.5);
  rEntAlphaApplyMesh(e.alpha, mesh, cache);
  const clone = mesh.material;
  if (clone === base) {
    throw new Error("translucent entity kept the opaque material");
  }
  assertEqual(rEntAlphaIsClone(clone), true, "R_EntAlpha_IsClone");
  assertEqual(rEntAlphaIsClone(base), false, "base is not a clone");
  assertEqual(clone.transparent, true, "transparent");
  assertEqual(clone.opacity, entAlphaDecode(e.alpha), "opacity");
  assertEqual(clone.depthWrite, false, "GLS_NO_ZWRITE");
  assertEqual(clone.side, THREE.DoubleSide, "no back face culling");
  assertEqual(base.transparent, false, "the shared base is left alone");
  // three's Material.copy JSON-clones userData; the clone shares the nodes
  assertEqual(clone.userData.texNode, texNode, "clone shares userData nodes");
  if (clone.userData === base.userData) {
    throw new Error("clone's userData should be its own object");
  }

  // mesh.ts sets the base again next frame: the same clone comes back
  mesh.material = base;
  rEntAlphaApplyMesh(e.alpha, mesh, cache);
  assertEqual(mesh.material, clone, "cached clone reused");

  // the r_lerpmodels material takes another skin in place
  const versionBeforeSkinChange = clone.version;
  base.map = skinB;
  base.fullbrightMap = fullbright;
  base.alphaTest = 0.666;
  mesh.material = base;
  rEntAlphaApplyMesh(e.alpha, mesh, cache);
  assertEqual(mesh.material, clone, "same clone after the skin change");
  assertEqual(clone.map, skinB, "clone follows the map");
  assertEqual(
    clone.fullbrightMap,
    fullbright,
    "clone follows the fullbright mask",
  );
  // Ironwail tests the texel's alpha before the entity alpha: Three compares
  // opacity * texel alpha, so the threshold scales with the opacity
  assertEqual(
    clone.alphaTest,
    0.666 * entAlphaDecode(e.alpha),
    "clone follows alphaTest, scaled by its opacity",
  );
  assertEqual(
    clone.version > versionBeforeSkinChange,
    true,
    "recompile after the skin change",
  );

  // opaque again, with the clone still on the mesh (no mesh.ts reset)
  e.alpha = ENTALPHA_ONE;
  rEntAlphaApplyMesh(e.alpha, mesh, cache);
  assertEqual(mesh.material, base, "opaque swaps the base back");

  // disposing the base disposes its clones
  let disposed = false;
  clone.addEventListener("dispose", () => {
    disposed = true;
  });
  base.dispose();
  assertEqual(disposed, true, "clone disposed with its base");
});

// A brush entity's material: a world material's colour graph, which a clone
// of it shares
class FakeWorldMaterial extends THREE.Material {
  constructor(colorNode) {
    super();
    this.alphaTest = 0;
    this.colorNode = colorNode;
  }

  clone() {
    const m = new FakeWorldMaterial(this.colorNode);
    m.alphaTest = this.alphaTest;
    m.side = this.side;
    return m;
  }
}

Deno.test("rEntAlphaApply draws a tinted brush entity with a clone whose graph reads the mesh's tint", async () => {
  const { vec4 } = await import("three/tsl");
  const { colormodEncode } = await import("../../src/sim/limits.ts");
  const graph = vec4(0.5, 0.5, 0.5, 1);
  const base = new FakeWorldMaterial(graph);
  base.userData = { quakeKind: "world" };
  const mesh = { material: base, userData: {} };
  const cache = new DrawCache();
  cache.brushGroup = { children: [mesh] };

  // untinted and opaque: nothing is touched, and no mesh gets a tint
  rEntAlphaApply(ENTALPHA_DEFAULT, cache, false, 0);
  assertEqual(mesh.material, base, "the base while untinted");
  assertEqual(mesh.userData.quakeTint, undefined, "no tint");

  const tint = colormodEncode(0.5, 2, 1);
  rEntAlphaApply(ENTALPHA_DEFAULT, cache, false, tint);
  const tinted = mesh.material;
  if (tinted === base) throw new Error("a tinted entity kept the base");
  assertEqual(tinted.transparent, false, "tinted, not blended");
  if (tinted.colorNode === graph) throw new Error("the graph isn't tinted");
  assertEqual(
    Array.from(mesh.userData.quakeTint).join(" "),
    "0.5 2 1",
    "the mesh's tint",
  );
  assertEqual(base.colorNode, graph, "the base's graph is left alone");

  // one clone and one graph for every tint
  rEntAlphaApply(ENTALPHA_DEFAULT, cache, false, colormodEncode(1, 0, 0));
  assertEqual(mesh.material, tinted, "the same clone");
  assertEqual(
    Array.from(mesh.userData.quakeTint).join(" "),
    "1 0 0",
    "the new tint",
  );

  // tinted and see-through is a clone of its own
  rEntAlphaApply(entAlphaEncode(0.5), cache, false, tint);
  const both = mesh.material;
  assertEqual(both.transparent, true, "blended");
  if (both === tinted) throw new Error("one clone for both");
  assertEqual(both.colorNode, tinted.colorNode, "the same tinted graph");

  // untinted again: the base is back
  rEntAlphaApply(ENTALPHA_DEFAULT, cache, false, 0);
  assertEqual(mesh.material, base, "the base again");
});
