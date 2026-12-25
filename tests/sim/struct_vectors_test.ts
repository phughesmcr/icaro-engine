// The vectors of Entity and EntityState are views of a shared
// ArrayBuffer (web-only, for memory): each must still be its own storage.

const { EntityState, Entity } = await import(
  "../../src/sim/entity_types.ts"
);

function assertSeparate(name: string, vectors: Float32Array[]): void {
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

function stateVectors(s: InstanceType<typeof EntityState>): Float32Array[] {
  return [s.origin, s.angles, s.mins, s.maxs];
}

Deno.test("entity vectors do not overlap", () => {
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
});
