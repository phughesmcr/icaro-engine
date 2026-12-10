// The vectors of entity_t, entity_state_t and mtexinfo_t are views of a shared
// ArrayBuffer (web-only, for memory): each must still be its own storage.

const { entity_state_t, entity_t } = await import(
  "../src/core/common/engine_defs.ts"
);
const { mtexinfo_t } = await import("../src/core/model/mod_types.ts");

function assertSeparate(name, vectors) {
  for (let i = 0; i < vectors.length; i++) {
    if (vectors[i].some((x) => x !== 0)) {
      throw new Error(`${name}: vector ${i} does not start at zero`);
    }
  }

  for (let i = 0; i < vectors.length; i++) vectors[i].fill(i + 1);
  for (let i = 0; i < vectors.length; i++) {
    if (vectors[i].some((x) => x !== i + 1)) {
      throw new Error(`${name}: vector ${i} overlaps another`);
    }
  }
}

function stateVectors(s) {
  return [s.origin, s.angles, s.mins, s.maxs];
}

Deno.test("entity and texinfo vectors do not overlap", () => {
  const ent = new entity_t();
  assertSeparate("entity_t", [
    ent.msg_origins[0],
    ent.msg_origins[1],
    ent.origin,
    ent.msg_angles[0],
    ent.msg_angles[1],
    ent.angles,
    ent.previousorigin,
    ent.currentorigin,
    ent.previousangles,
    ent.currentangles,
    ...stateVectors(ent.baseline),
  ]);
  assertSeparate("entity_state_t", stateVectors(new entity_state_t()));

  const slab = new ArrayBuffer(64);
  assertSeparate("mtexinfo_t", [
    ...new mtexinfo_t(slab, 0).vecs,
    ...new mtexinfo_t(slab, 32).vecs,
    ...new mtexinfo_t().vecs,
  ]);
});
