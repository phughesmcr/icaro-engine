# Stage 7: entity store and a TypeScript game API

QuakeC stays. A TypeScript game API sits beside it. Both read one entity
table. The table is the Miski store, once Miski can do what the VM needs.
This note does not implement Miski and does not change the VM.

## The problem

Every edict owns an `ArrayBuffer` of `entityfields` words
(`src/core/progs/progs.ts:111`). The interpreter indexes that buffer
(`src/core/progs/pr_exec.ts:641-703` for `OP_STOREP_*`, `OP_ADDRESS` and
`OP_LOAD_*`). A TypeScript game that wants the same entities has no API.
`src/games/icaro/game.ts` is a `GameModule` whose rules are still the base's
QuakeC (`game.ts:7-8`).

The structure review's Miski section lists eight gaps. They are repeated
here so this note stands alone. Miski is another repository. Nothing here
waits on an unmerged Miski change.

1. Engine-assigned slots. `edAlloc` (`src/core/progs/pr_edict.ts:170`) starts
   at the first non-reserved slot and takes a free one only when
   `e.freetime < 2` or the slot has been free for more than half a second
   (`pr_edict.ts:186`). Miski's `create` takes no slot. The allocator is
   next-fit.
2. Iteration in ascending slot order up to a high-water mark. Physics,
   `find` / `nextent` and the entity send depend on it. Miski walks per
   archetype and swap-removes.
3. Components defined at runtime from the progs' `entityfields`.
4. A raw word-addressed block with stable `Int32Array` and `Float32Array`
   views and contiguous `vec3`s. Without that the VM cannot address a field.
5. Per-slot dirty bits that catch a raw write, for the wire delta.
6. A preallocated N-deep subset snapshot, restored in place. Prediction
   replays the player. Today's capture allocates.
7. `SharedArrayBuffer` storage. `PartitionedBuffer` extends `ArrayBuffer`.
8. A stable 1.0 API. beta.4 renamed every `world.components` verb.

## What the column spike measured

[PR 1125](https://github.com/phughesmcr/icaro-engine/pull/1125) compares the
per-edict buffer with one typed array per field, on LibreQuake's `progs.dat`
(`entityfields` 198, 176 scalar fields, 22 vector fields) and the 675
entities of `maps/lq_e1m1.bsp`. One million operations, median of 15 runs,
on this machine:

| op | buffer ms | columns ms | columns / buffer |
| --- | --- | --- | --- |
| scalar load | 3.072 | 2.629 | 0.86 |
| scalar store | 3.177 | 2.714 | 0.85 |
| vector load | 3.925 | 2.698 | 0.69 |
| vector store | 3.645 | 2.607 | 0.72 |
| pointer store, scalar | 2.999 | 2.364 | 0.79 |
| pointer store, vector | 2.933 | 2.635 | 0.90 |
| clear one entity | 41.513 | 605.310 | 14.58 |

Columns are faster at the loads and stores the interpreter does every
instruction, by about 1.2× to 1.4×. Clearing one entity is about 15× slower,
because the clear writes every column and the buffer fills one array.
`clearFields` (`progs.ts:126`) fills that buffer. `edAlloc` clears through
`edClearEdict` (`pr_edict.ts:187`).
A map spawn that clears hundreds of edicts pays that. The opcode loop is
the hot path. The clear is not. The store should use columns for field
access. A clear of one slot should be a generation bump or a free-list
flag where that is enough, and a real zero only of the fields the next
owner reads, if the 15× holds on the machine that matters. That is a Miski
question (gap 6's snapshot and the free list), not a reason to keep the
per-edict buffer.

Utility QoS (`taskpolicy -c utility`) did not change the ratios. A 4× CPU
throttle was not run. The numbers are one machine.

## One table

The VM and the TypeScript API hold entity indexes. Slot 0 is the world, as
now. `edAlloc` (`pr_edict.ts:180`) is the only way to take a slot, including
for a TypeScript entity, so the lowest-free rule and the reuse veto stay
(gap 1). Iteration for physics and `nextent` is `0 .. num_edicts` in order
(gap 2), even if Miski's own queries are per archetype.

Field storage is the column layout from the spike, addressed the way
`pr_exec.ts:649-661` addresses it today: a pointer is `(edictIndex << 16) |
fieldOfs`. A vector field is three contiguous floats (gap 4). The offset
table is built when the progs load, from `entityfields` and the field defs
(gap 3). A TypeScript component is a column too. It is not a second store.

Dirty bits (gap 5) are set by the column's store, including a store the VM
does through the pointer. A raw write that bypasses the store will not mark
the slot. The VM must not keep a second `Int32Array` it can write without
going through the column. That is the whole point of retiring the per-edict
buffer.

Snapshots (gap 6) cover the player columns prediction rewinds, not every
column of every edict. The spike's clear cost is the reason not to copy
every column on every rewind.

`SharedArrayBuffer` (gap 7) is how a future server worker would share the
table. It is not required for the first API. The 1.0 names (gap 8) are
Miski's problem. This API does not call `world.components`.

## The TypeScript API

Small, and next to the VM. Entities, think, touch, a physics hook, and
messages. No new script language.

```ts
export interface EntityId {
  readonly slot: number;
}

export interface EntityTable {
  alloc(): EntityId;
  free(id: EntityId): void;
  /** Ascending slots, 1 .. high water, skipping free. */
  forEach(fn: (id: EntityId) => void): void;
  getFloat(id: EntityId, field: number): number;
  setFloat(id: EntityId, field: number, v: number): void;
  getVector(id: EntityId, field: number, out: Float32Array): void;
  setVector(id: EntityId, field: number, v: Float32Array): void;
}

export interface Think {
  (id: EntityId, time: number): void;
}

export interface Touch {
  (self: EntityId, other: EntityId): void;
}

export interface PhysicsHook {
  /** Return true if the hook moved the entity and the VM should not. */
  (id: EntityId, frametime: number): boolean;
}

export interface GameMessages {
  writeByte(n: number): void;
  writeCoord(n: number): void;
  send(to: EntityId | "all"): void;
}
```

A QuakeC entity has its think function in the VM. A TypeScript entity has
a `Think` registered against the slot. `svRunThink`
(`src/core/server/sv_phys.ts:430`) runs `ent.v.think` through the VM
(`sv_phys.ts:453`). The change is: if the slot has a TypeScript `Think`,
call that instead, and do not call both. Touch is the same split, and it
is how `nqWalkMove`'s impact (`src/core/common/nq_phys.ts:60-79`) reaches a
TypeScript door.

`PhysicsHook` is the escape for a mover that is not `MOVETYPE_PUSH` or
`MOVETYPE_STEP`. Returning false leaves `sv_phys.ts` in charge.

`GameMessages` writes the same message buffer `pr_cmds.ts` writes. The
bytes on the wire do not grow a second format.

Field numbers for the TypeScript side are the progs' field offsets when the
entity is also visible to QuakeC, and allocated past `entityfields` when
the component is TypeScript-only. Past-the-end components are not addressable
by `OP_LOAD` (the VM's offset is 16 bits and stays inside `entityfields`,
`pr_file.ts` refuses a larger count). A TypeScript-only component is
invisible to QuakeC. That is deliberate.

## games/icaro, first slice

`src/games/icaro/game.ts` stays the `GameModule`. The base's QuakeC keeps
the world, the monsters and the weapons. The first TypeScript slice is one
entity the base does not already implement well as a mod extension: a
trigger that prints a line and plays a sound when the player touches it,
spawned from a map entity the QuakeC does not recognise (`info_not_in_qc`
or a classname the loader hands to TypeScript when `pr_edict` has no
spawn function).

The slice:

- On map load, for each edict whose classname has no QuakeC spawn function,
  if the classname is `trigger_ts_print`, `alloc` is not called again. The
  edict already has a slot. The loader sets a `Touch` on that slot.
- The touch reads the player's origin with `getVector`, writes a center
  print through `GameMessages`, and does not move anyone.
- No physics hook. `MOVETYPE_NONE`.
- A test spawns the classname in a tiny map, runs the touch, and checks the
  message bytes. No browser.

That is enough to prove the table is shared: the QuakeC player walks into
a TypeScript trigger. It is not a rewrite of Icaro's game. The next slice,
not this one, moves a real base entity (a door or a button) out of
`base/qc/` and deletes that QuakeC.

## PRs and gates

Blocked on Miski gaps 1, 2, 3 and 4. Gaps 5 and 6 can follow the first
slice. Gap 7 waits on the server worker. Gap 8 is Miski's release, not an
Icaro PR.

1. Column storage behind the existing `Edict` accessors, VM behaviour
   unchanged. Gate: `deno task ci`, the opcode tests, and
   `tools/spikes/column_fields.js` re-run against the real accessors. Bench
   checksums for `qcvm` may change. The PR says by how much. The clear-cost
   question is answered here, on the real `clearFields`.
2. `EntityTable` as a wrapper over those columns. `registerGame` from
   stage 6 is the caller that installs think and touch. Gate: the
   `trigger_ts_print` test, and a map that still loads the QuakeC base
   (`docs/wiki/games.md`).
3. Dirty bits on the column store, and the entity delta reading them.
   Gate: `deno task netplay` against `docs/netplay-baseline-2026-12.md`.

## Open questions

- Does a clear of a spawned edict have to zero all 198 fields, or only the
  ones `ED_ClearEdict` in id's C zeroes? If it is all of them, the 15× is
  the cost of spawn and the column layout still wins only if spawn is rare
  next to the opcode loop. The stage 7 PR 1 measurement answers this. Do
  not decide it from the spike alone.
- Who owns classname dispatch, the QuakeC spawn functions or the TypeScript
  table, when both define the same name? The proposal is QuakeC wins, so a
  mod progs can override `trigger_ts_print`.
- Is `GameMessages` allowed to call `msgWrite*` directly, or does it have
  to go through a builtin so a mod's `WriteByte` replacement still runs?
  Going through the builtin is safer and slower. The first slice can call
  `msgWriteByte` and the question stays open until a mod overrides it.
