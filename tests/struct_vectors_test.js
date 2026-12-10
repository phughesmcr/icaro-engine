// The vectors of Entity, EntityState and mtexinfo_t are views of a shared
// ArrayBuffer (web-only, for memory): each must still be its own storage.

const { EntityState, Entity } = await import(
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
  const ent = new Entity();
  assertSeparate("entity_t", [
    ent.msgOrigins[0],
    ent.msgOrigins[1],
    ent.origin,
    ent.msgAngles[0],
    ent.msgAngles[1],
    ent.angles,
    ent.previousorigin,
    ent.currentorigin,
    ent.previousangles,
    ent.currentangles,
    ...stateVectors(ent.baseline),
  ]);
  assertSeparate("entity_state_t", stateVectors(new EntityState()));

  const slab = new ArrayBuffer(64);
  assertSeparate("mtexinfo_t", [
    ...new mtexinfo_t(slab, 0).vecs,
    ...new mtexinfo_t(slab, 32).vecs,
    ...new mtexinfo_t().vecs,
  ]);
});
