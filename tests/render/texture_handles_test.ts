// The backend's texture handles (src/render/texture_handles.ts) and the
// readers that look them up. Each test file runs in its own isolate, so the
// first handle minted here is 0, the C's "no texture": the readers must take
// it as a texture.

import { assertEquals, assertNotEquals } from "@std/assert";
import * as THREE from "three";

const handles = await import("../../src/render/texture_handles.ts");
const { rTexture, rTextureAdd, rTextureDispose, rTextureFullbright } = handles;
type QuakeTexture = import("../../src/render/definitions.ts").QuakeTexture;

function texture(name: string): QuakeTexture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1) as QuakeTexture;
  t.name = name;
  return t;
}

/** Counts a texture's dispose() calls. */
function disposals(t: THREE.Texture): { count: number } {
  const seen = { count: 0 };
  t.addEventListener("dispose", () => seen.count++);
  return seen;
}

// Minted before anything else can mint one
const skin = texture("handle 0");
const handle0 = rTextureAdd(skin);

// The renderer's module cycle, in its safe order (gl_model_test.ts)
await import("../../src/render/world_surfaces.ts");
const glquake = await import("../../src/render/definitions.ts");
const { rGetAliasMaterial } = await import("../../src/render/mesh.ts");
const { rUpdateAnimatedMaterial } = await import(
  "../../src/render/surface_anim.ts"
);
const sky = await import("../../src/render/sky_chain.ts");
const { modelState } = await import("../../src/sim/model/model_state.ts");
const { Entity } = await import("../../src/sim/entity_types.ts");
const { Texture } = await import("../../src/sim/model/types.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
TR_BindClient();

Deno.test("handle 0 is a texture to the alias, brush and sky readers", () => {
  assertEquals(handle0, 0, "the first handle");
  assertEquals(rTexture(0), skin);

  // mesh.ts rGetAliasSkinTexture: a skin whose four frame slots are handle 0
  const hdr = { glTextureNum: [[0, 0, 0, 0]] };
  const entity = new Entity();
  // deno-lint-ignore no-explicit-any
  const material = rGetAliasMaterial(hdr as any, entity, true, null);
  assertEquals(material.map, skin, "alias skin");

  // surface_anim.ts: a world or brush texture
  const wall = new Texture();
  wall.glTexture = 0;
  const world = { map: null, needsUpdate: false };
  // deno-lint-ignore no-explicit-any
  assertEquals(rUpdateAnimatedMaterial(world as any, wall, 0), true);
  assertEquals(world.map, skin, "brush texture");

  // sky_chain.ts: both sky layers
  const oldSolid = modelState.solidskytexture;
  const oldAlpha = modelState.alphaskytexture;
  try {
    modelState.solidskytexture = 0;
    modelState.alphaskytexture = 0;
    sky.rEnsureSkyMaterials();
    // not the fallback colour, which has no map
    assertEquals(sky.solidSkyMaterial?.map, skin, "solid sky layer");
    assertEquals(sky.alphaSkyMaterial?.map, skin, "alpha sky layer");
  } finally {
    modelState.solidskytexture = oldSolid;
    modelState.alphaskytexture = oldAlpha;
  }
});

Deno.test("rTexture is null for -1, an unknown handle and a freed one", () => {
  assertEquals(rTexture(-1), null);
  assertEquals(rTexture(handles.rTextureCount()), null, "past the end");
  const h = rTextureAdd(texture("freed"));
  rTextureDispose(h);
  assertEquals(rTexture(h), null);
  assertEquals(rTextureFullbright(h), null);
  // never reused: a late external image for h still finds nothing
  const next = rTextureAdd(texture("next"));
  assertNotEquals(next, h);
  assertEquals(rTexture(h), null);
});

Deno.test("disposing a handle frees its base and fullbright layer once", () => {
  const base = texture("base");
  const fullbright = texture("base:fullbright");
  base._fullbright = fullbright;
  glquake.glRegisterTexture(base);
  glquake.glRegisterTexture(fullbright);
  const baseFreed = disposals(base);
  const fullbrightFreed = disposals(fullbright);
  const h = rTextureAdd(base);
  assertEquals(rTextureFullbright(h), fullbright);

  rTextureDispose(h);
  rTextureDispose(h); // a second free (two models naming one handle) is a no-op
  rTextureDispose(-1);
  assertEquals(baseFreed.count, 1, "base disposed once");
  assertEquals(fullbrightFreed.count, 1, "fullbright disposed once");
  assertEquals(glquake._allGameTextures.includes(base), false);
  assertEquals(glquake._allGameTextures.includes(fullbright), false);
  assertEquals(base._fullbright, null);
});
