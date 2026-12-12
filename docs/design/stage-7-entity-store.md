# Stage 7: entity store and a TypeScript game API

QuakeC stays. A TypeScript game API sits beside it. Both read one edict
table. The table is one flat word buffer, the shape of C's `sv.edicts`,
provided by Miski's `quake-compat` export. This note does not implement
Miski and does not change the VM.

Think and touch are installed here. Stage 6's `registerGame` does not
install them. This note adds the `install` hook stage 6 left for it, and
compose calls that hook once the table exists.

Player touch for a client that has a usercmd goes through the shared
QuakeWorld driver in the stage 5 note. Walker bots and clients with
`runsMoves` false still go through `nqWalkMove`. `GameMessages` ride the
Icaro protocol. A playback of protocol 15, 666 or 999 does not carry them,
and recording writes the Icaro protocol only.

## The problem

Every edict owns an `ArrayBuffer` of `entityfields` words
(`src/core/progs/progs.ts:111`). `Int32Array` and `Float32Array` views alias
that buffer (`src/core/progs/progs_state.ts:217-218`). The interpreter
indexes it (`src/core/progs/pr_exec.ts:652` for a pointer store,
`pr_exec.ts:660` for a pointer vector store). A TypeScript game that wants
the same entities has no API. `src/games/icaro/game.ts` is a `GameModule`
whose rules are still the base's QuakeC (`game.ts:7-8`).

The store is not per-field columns. [PR 1125](https://github.com/phughesmcr/icaro-engine/pull/1125)
measured one typed array per field against the per-edict buffer, on
LibreQuake's `progs.dat` and `lq_e1m1`. Columns were faster at the loads
and stores, and about 15× slower to clear one entity, because a clear
walked every column. That measurement is why the clear stays one fill.
It is not the layout.

## One word block

C stores every edict in one array: `edict * entityfields + ofs`. id's
`ED_ClearEdict` memsets all `entityfields` words. In
`WinQuake/pr_edict.c`, read from
`https://raw.githubusercontent.com/id-Software/Quake/master/WinQuake/pr_edict.c`,
the function starts at line 70 and the memset is line 72:

```c
memset (&e->v, 0, progs->entityfields * 4);
```

Clearing a row is that fill. `edClearEdict` (`pr_edict.ts:140`) already
calls `clearFields`, which is `_intView.fill(0)` (`progs.ts:126`,
`progs_state.ts:270-272`). On one buffer the fill is the row
`slot * words` through `words` words. There is nothing left to decide
about whether spawn zeroes every field. It does.

The block is Miski's `createWordBlock`, the target being implemented on
Miski PR 54 (`agent/quake-compat`). That branch is being reworked. This
note uses the signature the owner named, not the tree at `84e99ed`.

```ts
createWordBlock(world, { words, vec3Fields, shared })
```

- `words` is `entityfields`. The address of a field is `slot * words + ofs`.
- `vec3Fields` is the offsets that are three contiguous words, so a vector
  read is three floats and a delta can treat them as one.
- Creating a slot clears that row.
- `shared` follows the world's `sharedStorage` option (below).
- `diffInto(shadow, out)` writes the words that differ from a shadow,
  for the wire.
- A `SnapshotRing` can capture the block, because it is numeric words.

It is built only on the public API of the commits below. Those four
commits are the tips of four branches, and each section cites its own.
The edict world needs them together once they have landed on the line
Icaro pins. Nothing here waits on an unmerged change to that API, and
nothing here treats the in-progress rework of PR 51 or PR 54 as already
shipped.

### Slots, PR 48 (`190efb6`)

Read at that commit on `origin/agent/engine-assigned-slots`.

- `createAt(slot)` occupies an exact free slot, including a reserved one.
  It ignores the reuse veto and does not move the next-fit cursor
  (`src/types/world-entity-api.ts:42`, `src/entity/entity-manager.ts:116`).
- `reservedSlots` on `WorldSpec` (`src/types/world-api.ts:29`): `create`
  does not issue `[0, reservedSlots)`. The server table reserves
  `maxclients + 1` (world and clients), which is `edAlloc`'s start
  (`pr_edict.ts:178`). The client table reserves 1.
- `setReuseVeto` (`src/types/world-entity-api.ts:55`) skips free slots
  while the predicate returns true. The comment on that method says the
  predicate is not saved or rolled back and the caller owns any clock.
  There is no clock in Miski core.
- `slotPolicy` is `"next-fit"` or `"lowest-free"`
  (`src/entity/slot-allocator.ts:12`). The default is `"next-fit"`
  (`src/types/world-api.ts:31-34`). The edict world passes
  `"lowest-free"`, because `edAlloc` scans from the reserved band
  (`pr_edict.ts:182-188`). That does not change the library default.

Icaro's veto is the `edAlloc` rule (`pr_edict.ts:186`): a free slot may
be reused when `freetime < 2` or when `time - freetime > 0.5`. The veto
returns true otherwise. Server time is `sv.time`. The client table uses
the program's `time` (`pr_edict.ts:179`). `createAt` still ignores the
veto, so a map load that places an edict in a known slot can.

### Order, PR 49 (`f865667`)

Read at that commit on `origin/agent/slot-order-iteration`.

- The high-water mark lives in `SlotAllocator.#take`
  (`src/entity/slot-allocator.ts:79-82`). Every slot becomes occupied
  there or in `restore`. The mark is one past the highest slot occupied
  since the last restore. Destroying the top entity does not lower it
  (`src/entity/entity-manager.ts:150-154`).
- `entities.inSlotOrder()` walks live entities in ascending slot order
  from 0 up to that mark (`src/types/world-entity-api.ts:52`,
  `src/entity/entity-manager.ts:163`). The comment on the method
  (`entity-manager.ts:158-162`): holes are skipped; the cursor reads
  occupancy and the mark on each step, so destroying an entity the cursor
  has not reached drops it; creating one at or above the cursor includes
  it; creating one behind the cursor does not rewind. There is no packing
  pass. Nested walks each get a cursor.
- The slot mark is not in the save bytes. `restoreSaved` takes occupancy,
  the allocation cursor, and generations
  (`src/entity/entity-manager.ts:223-230`). A load recomputes the mark
  from the highest live slot, so a trailing hole is dropped (the comment
  at line 229). `SaveImage` stores `cursor`, `occupancy`, `nextGeneration`
  and `liveGeneration` (`src/serialization/image-types.ts`). Relation
  `highWater` on `RelationImage` (`image-types.ts:15`) is the pair-pool
  mark, a different field, and it is saved. It is not the slot mark.

### Shared bytes, PR 52 (`a1a7270`)

Read at that commit on `origin/agent/shared-storage`.

- `WorldSpec.sharedStorage` (`src/types/world-api.ts:23-30`) opts in.
  Default false.
- `PartitionedBuffer` extends `ArrayBuffer`, so it cannot be a
  `SharedArrayBuffer`. The opt-in constructs a `SharedPartitionedBuffer`
  (`src/component/component-manager.ts:122`). The same comment says only
  column values are shared.
- Slot occupancy, generations, and a capped component's slot-to-row map
  stay on the creating thread. A worker cannot tell which slots are live.
  Column writes are not atomic (the same comment, and `World.sharedMemory`
  at `src/world/world.ts:466`).

### Snapshots, PR 53 (`975e73a`)

Read at that commit on `origin/agent/snapshot-ring`. `SnapshotRing` is
exported (`mod.ts:420`).

- The ring is allocated up front. `capture` copies numeric columns into
  the next slot (`src/checkpoint/snapshot-ring.ts:100-108`). `restore`
  copies back (`snapshot-ring.ts:117`).
- Restore writes only the cells that differ. The loop skips a cell when
  `Object.is` says it matches, assigns the others, and tells the component
  which slots changed. A component with any difference gets a new
  revision (`snapshot-ring.ts:22-23` and the body of `restore`).
- The header says the ring stores no generations, so a slot freed and
  reused since the capture gets the old values. Restore before reuse.
- That changed-set is not a wire delta. It is "these cells were written
  by the restore."

### Dirty words

A raw VM store (`pr_exec.ts:652`, `pr_exec.ts:660`) and an in-place vector
write (`origin[0] = …`, the `Float32Array` from `getVector`,
`progs_state.ts:249`) do not go through a setter. Sticky dirty bits on
the component API do not see them.

Wire deltas use a shadow compare. The word block's `diffInto(shadow, out)`
is that compare for edict words. Miski PR 51 (`agent/dirty-slots`) is
being reworked to add a zero-allocation `collectDirty(component, shadow, out)`
for the same reason. This note does not cite that tree. The shadow can be
the previous snapshot in the ring, or a buffer kept for the send. The
ring's restore marks are a separate fact: they mean the restore wrote
the cell, not that the server should send it.

### Aliasing

`origin` is offset 10, three words (`src/core/server/progdefs.ts:469`).
`EntVars.origin` is `getVector(10)` (`progdefs.ts:598-599`), a
`Float32Array` of length 3 over the same bytes
(`progs_state.ts:249`). `origin_x` is the progs' float field def at that
same offset. `edWrite` skips a field whose name ends in `_x`, `_y` or
`_z` (`pr_edict.ts:326-327`) so the vector is not written twice. The same
rule is why a vector's `_x` global and the vector global share one slot
(`pr_layout.ts:173`).

The `Int32Array` and the `Float32Array` are two views of one word. A
float store and an int store at the same offset are the same four bytes.
`OP_STOREP_F` writes `_intView[fieldOfs]` (`pr_exec.ts:652`). A later
float read of that word sees those bits. `classname` is a different word
(offset 28, `progdefs.ts:475`). It does not overlap `origin`.

Fourteen `src/` files touch `_intView` or `_floatView` directly. That
matches the review count:

- `src/core/server/world.ts`
- `src/core/server/sv_main.ts`
- `src/core/server/pr_cmds.ts`
- `src/core/progs/progs_state.ts`
- `src/core/progs/progs.ts`
- `src/core/progs/pr_pointer.ts`
- `src/core/progs/pr_layout.ts`
- `src/core/progs/pr_exec_ext.ts`
- `src/core/progs/pr_exec.ts`
- `src/core/progs/pr_edict.ts`
- `src/core/client/cl_csqc_input.ts`
- `src/core/client/cl_csqc_ents.ts`
- `src/core/client/cl_csqc_delta.ts`
- `src/core/agent/agent_observe.ts`

They keep reading the views. The views are windows onto the one block
(`slot * words + ofs`), not a per-edict buffer. No file on this list
grows a second copy of the row.

## Hot paths

No `EntityId` objects and no `forEach` closures. A slot is a number. A
generation is the number Miski already stores on the slot. A think or a
touch is recorded as the slot, the generation, and the function. The call
runs only when the slot is live and the generation matches. A mismatch
means the slot was freed and reused, and the call is dropped.

On `edFree` (`pr_edict.ts:221`) the slot's TypeScript think and touch are
cleared in the same call, so a reuse does not see them even before the
generation check. The 0.5 s delay is the veto above, not a clock inside
Miski.

`svPhysics` (`sv_phys.ts:1621`) starts at slot 0. Today it captures
`entityCap` up front (`sv_phys.ts:1633-1635`) and walks `0 .. entityCap`.
The new walk follows PR 49: ascending slots, reading the high-water mark
and occupancy on each step. A spawn at or above the cursor is visited. A
spawn behind the cursor waits until the next frame. A free of a slot not
yet reached is skipped. `sv_freezenonclients` still stops the walk after
the clients. There is no packing pass.

## The client table

CSQC has its own edicts. `edAlloc` already branches on
`qcvm.edictTable !== null` (`pr_edict.ts:177`): the client reserves only
the world, and it times the reuse delay with the program's `time`
(`pr_edict.ts:173-179`). That table gets its own `createWordBlock`, its
own veto, and its own high-water mark. It does not share the server's
block.

The server Worker and the client never share a JS realm, so they never
share the bytes. `sharedStorage` is opt-in and shares column values only,
with whatever other thread the creating realm already handed the
`SharedArrayBuffer`. Occupancy and the sparse index stay on the creating
thread, and writes are not atomic, so that other thread cannot allocate
and cannot assume a vector store is visible all at once. The client's
copy of an entity arrives on the Icaro protocol, not through the buffer.
Prediction's snapshot ring lives in the client realm, filled from those
messages.

## The TypeScript API

Small, and next to the VM. Slots, think, touch, a physics hook, and
messages. No new script language. Functions take a slot number and a
generation, not an object.

```ts
export interface EntityGame {
  /** Lowest free slot outside the reserved band, or createAt for a known one. */
  alloc(): number;
  free(slot: number): void;
  getFloat(slot: number, ofs: number): number;
  setFloat(slot: number, ofs: number, v: number): void;
  /** Writes three words. `out` is the caller's scratch. */
  getVector(slot: number, ofs: number, out: Float32Array): void;
  setVector(slot: number, ofs: number, v: ArrayLike<number>): void;
  setThink(slot: number, fn: (slot: number, time: number) => void): void;
  setTouch(slot: number, fn: (self: number, other: number) => void): void;
  /**
   * Same slot as QuakeC `.customphysics`: svRunCustomPhysics (sv_phys.ts:463).
   * Returning true means the hook moved the entity.
   */
  setPhysics(slot: number, fn: (slot: number, frametime: number) => boolean): void;
  setModel(slot: number, name: string): void;
  setSize(slot: number, mins: ArrayLike<number>, maxs: ArrayLike<number>): void;
  setSolid(slot: number, solid: number): void;
  link(slot: number): void;
  sound(slot: number, channel: number, sample: string, volume: number, attenuation: number): void;
  setNextThink(slot: number, time: number): void;
}

export interface GameMessages {
  writeByte(n: number): void;
  writeCoord(n: number): void;
  send(to: number | "all"): void;
}
```

`svRunThink` (`sv_phys.ts:430`) runs `ent.v.think` through the VM
(`sv_phys.ts:453`). If the slot has a TypeScript think and the generation
matches, call that and do not also call the VM. Touch is the same split.

Where the touch comes from depends on who moved:

- A client with a usercmd uses the stage 5 QuakeWorld driver. Its touches
  are `playerMove`'s `numtouch` (`src/core/client/pmove.ts:2449-2450`)
  applied with `svImpact` (`sv_phys.ts:482`).
- A `MOVETYPE_WALK` bot (`sv_phys.ts:1676`) and a client with `runsMoves`
  false (`sv_phys.ts:1653`) have no usercmd. They stay on `svWalkMove`,
  and the touch is `SV_MOVER.impact` (`sv_phys.ts:540-542`), which is
  `nqWalkMove`'s impact hook (`src/core/common/nq_phys.ts`).

`setPhysics` is `svRunCustomPhysics`. A TypeScript function and a QuakeC
`.customphysics` share that one check: if either is set, it runs and the
movetype does not. If both are set, the open question below does not
cover it; the QuakeC function runs, because it is already the field the
VM owns, and the TypeScript function runs only when that field is 0.
That keeps a mod progs able to override the slot.

`GameMessages` writes the same buffer `pr_cmds.ts` writes. The bytes are
the Icaro protocol (stage 5). They are not a second format, and they are
not present in a 15, 666 or 999 playback.

Field offsets for a QuakeC-visible entity are the progs' offsets. A
TypeScript-only component lives past `entityfields` and is invisible to
`OP_LOAD`. The VM's pointer offset stays inside the block the progs
declared.

The first slice has to be able to build a real entity, not only read one.
These already exist and the API calls them:

- `setmodel` is builtin 3 (`pr_cmds.ts:1947`), `pfSetmodel` at
  `pr_cmds.ts:371`.
- `setsize` is builtin 4 (`pr_cmds.ts:1948`).
- `solid` is field offset 9 (`progdefs.ts:468`).
- `link` is `svLinkEdict` (`sv_phys.ts:302`).
- `sound` is `pfSound` (`pr_cmds.ts:572`).
- `nextthink` is the field `svRunThink` reads (`sv_phys.ts:433`).

The spawn hook is the gap before `edFree` when no QuakeC spawn function
exists (`pr_edict.ts:807-814`). `pfSpawnFallback` (`pr_cmds.ts:1590`)
already handles `misc_model` and the detail classes and returns false for
anything else (`pr_edict.ts:810`). After that false return, and before
`edFree` (`pr_edict.ts:814`), compose's `install` hook gets the edict and
the classname. If it claims the classname, the edict stays. If it does
not, the "No spawn function" path frees it, as today.

Stage 6's `RegisteredGame` does not install think or touch. This stage
adds optional `install(api: EntityGame)` on that registration. Compose
calls it after `registerGame` and after the table exists. A game with no
TypeScript entities omits it.

## games/icaro, first slice

`src/games/icaro/game.ts` stays the `GameModule`. The base's QuakeC keeps
the world, the monsters and the weapons. The first TypeScript slice is one
entity the base does not spawn: `trigger_ts_print`.

- On map load, an edict whose classname has no QuakeC function and is not
  claimed by `pfSpawnFallback` is offered to `install`. For
  `trigger_ts_print` the hook does not call `alloc` again. The edict
  already has a slot. The hook sets a touch, `setmodel` if the map gave
  one, `setsize`, `solid`, and `link`.
- The touch reads the other entity's origin with `getVector` into a
  scratch `Float32Array`, plays a sound, and writes a center print
  through `GameMessages`. It does not move anyone.
- No physics hook. `MOVETYPE_NONE`. `nextthink` stays 0.
- A test spawns the classname, runs the touch, and checks the message
  bytes. No browser. The bytes are an Icaro-protocol message.

That shows the table is shared: the QuakeC player walks into a TypeScript
trigger. It is not a rewrite of Icaro's game. A later slice, not this one,
moves a real base entity out of `base/qc/`.

## PRs and gates

PR 54's `createWordBlock` has to be the export above before the first of
these merges. PR 48, PR 49, PR 52 and PR 53 are the API it sits on, at
the commits named here. PR 51's `collectDirty` can follow the first
slice; until it exists, `diffInto` is the shadow compare for edict words.

This note changes no behaviour and proposes no bench-checksum change.
A PR that preserves the VM's results does not mention checksum movement.
A later PR that changes bytes is the one that records new checksums.

1. The word block behind the existing `Edict` accessors. One buffer,
   the same views, the same opcodes. VM behaviour unchanged. Gate:
   `deno task ci` and the opcode tests. Bench checksums do not change.
   The fourteen files above are the ones the PR has to keep correct.
2. `EntityGame`, the `install` hook, and `trigger_ts_print` in
   `games/icaro`. Gate: that test, and a map that still loads the QuakeC
   base (`docs/wiki/games.md`). No bench-checksum change.
3. `diffInto` (and `collectDirty`, once PR 51 exports it) feeding the
   entity delta. Gate: `deno task netplay` against
   `docs/netplay-baseline-2026-12.md`. If the bytes change, that PR
   records the checksums. This note does not.

## Open questions

- Who owns classname dispatch when QuakeC and TypeScript both define the
  same name? Today the QuakeC function is found first
  (`pr_edict.ts:804-806`) and the hook is never called. The proposal is
  that QuakeC keeps winning, so a mod progs can override
  `trigger_ts_print`.
- Does `GameMessages` call `msgWrite*` directly, or does it go through a
  builtin so a mod's `WriteByte` replacement still runs? The first slice
  can call `msgWriteByte`. The question stays open until a mod overrides
  it.
