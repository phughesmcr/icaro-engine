// entity_alpha.ts rEntAlphaApplyMesh: alias model alpha (Ironwail r_alias.c)
// swaps the mesh's material for a cached transparent clone, keeps that
// clone in step with a per-entity material mesh.ts changes in place
// (the r_lerpmodels material), and swaps the base back when opaque.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
const THREE = await import("three");
const { DrawCache } = await import("../../src/render/draw_cache.ts");
const { rEntAlphaApplyMesh, rEntAlphaIsClone } = await import(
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
