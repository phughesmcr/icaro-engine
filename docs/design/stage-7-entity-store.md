# Stage 7: entity store and a TypeScript game API

One edict table serves QuakeC and a TypeScript game. Its fields are one flat
word block, `slot * words + ofs`, as C's `sv.edicts`, from
`@phughesmcr/miski/quake-compat`. Miski also owns which slots are live. QuakeC
stays and no opcode changes meaning. This note does not add the code.

`src/` paths are those since the stage 1 freeze, with function names. Miski
names are from its
`1.0.0-alpha` branch at `31cc51b`.

## Needs

- **Stages 1, 4, 5 and 6.** Stage 4 puts the server in its own realm, stage 5
  is the [pmove driver](stage-5-pmove-protocol.md) and stage 6 is
  [`registerGame`](stage-6-contracts.md#games).
- **A Miski release.** `1.0.0-beta.6` exports `quake-compat`, and PR 1 pins
  it. PR 1 needs no more than the release: `createWordBlock` creates no
  entity, so it works before `world.init()`.
- **A synchronous ready in Miski, for PR 2.** `svSpawnServer` and
  `prLoadClientProgs` are synchronous, but `world.entities.create` needs
  `world.init()`, which is `async`. It happens to set the state before its first
  `await`; Miski's README says that state is not readiness. Miski adds a
  synchronous ready for a world with no systems
  ([owner decision 4](#owner-decisions)). `1.0.0-beta.6` does not have it;
  `1.0.0-beta.7` adds `World.initSync()`, and PR 2 pins it.

## Today

Each `Edict` owns an `ArrayBuffer` of `entityfields` words (`progs.ts`,
`Edict`), read through an `Int32Array` and a `Float32Array`
(`progs_state.ts`, `EdictFieldAccessor`). `edAlloc` and `edFree`
(`edict.ts`) keep `free` and `freetime` on the object. Edicts are created on
demand: 1024 at a server map load (`SV_INITIAL_EDICTS`), the world and then 64
at a time for CSQC.

[PR 1125](https://github.com/phughesmcr/icaro-engine/pull/1125)
([perf](../wiki/perf.md#quakec-field-layout)) measured row-major against
per-edict buffers and columns. Row-major is at least 0.6 ns faster than
per-edict buffers on every field load and store, clears an entity in about
25 ns against 125-800 ns for field-major and columns, and pulls ahead on long
runs of one edict. So there are no per-field columns.

The spike's gain didn't carry over to the interpreter: indexing the block in
`exec.ts` was slower than the views, so [PR 3](#the-interpreter-pr-3-shelved) is
shelved. Row-major is still the block's layout, and each edict's views are
windows on its row.

## The Miski pieces

| Name | What Icaro uses it for |
| --- | --- |
| `new World({ capacity, components, reservedSlots, slotPolicy: "lowest-free" })` | Slot liveness and generations. `components` may not be empty, so Icaro passes one tag, `new Component({ name: "edict" })`. |
| `createWordBlock(world, { words })` → `WordBlock` | The fields. `capacity` rows of `words` words; `ints` and `floats`; `index(slot, ofs)`. |
| `world.entities.onCreate(slot => …)` | The block registers it: a row is zeroed when an entity is created in it. |
| `WordBlock.clearSlot(slot)`, `detach()` | Clearing a live edict; dropping a block. |
| `world.entities.create()`, `createAt(asSlotIndex(n))`, `destroy(e)`, `isActive(e)` | Alloc, fixed slots, free, the generation check. An `Entity` is a packed number, not an object. |
| `world.entities.setReuseVeto(slot => boolean)` | The 0.5 s delay. Miski has no clock. |
| `entityIndex(e)` | The slot of a handle. |
| `WordBlock.diffInto(shadow, out)`, `collectDirtyCells(current, shadow, stride, slotCount, out)` | Changed slots (below). |

`createWordBlock` takes `vec3Fields?` and `shared?` too. Icaro passes neither.
`vec3Fields` is only checked and stored, and it throws on the duplicate offsets
a program may have. `shared` follows the world's `sharedStorage`, which stays
off.

### Not used

The structure review listed Miski gaps to close. Stage 7 has no consumer for
these:

| Piece | Intended for | Why not here |
| --- | --- | --- |
| `entities.inSlotOrder()` | physics, `find`, `nextent`, entity send | Those loop over slots to `numEdicts` already, and keep a fixed cap (below). |
| Runtime components | progs `entityfields` | The block takes the width as `words`. |
| Dirty bits, `collectDirty`, `field.object({ equals })` | wire deltas | They do not see raw stores and the store has no component columns; the wire compares entity states (below). |
| `new SnapshotRing([], depth, [block.rows])`; `rows` is a `SlotBuffer`, `{ data, stride, entities }` | rollback | The server does not roll back, and prediction replays only the player, from wire state. |
| `sharedStorage` | workers reading entities | Client and server share nothing. |
| `WordBlock.save()`, `load(bytes)`: a binary image of the rows below `highWater` | saving beside `saveWorld`, which does not carry the block | `.sav` is text and keeps its keys. |

## Aliasing

A vector field is three adjacent words. The program's `origin` def is at
`ofs`, and `origin_x`, `origin_y`, `origin_z` are at `ofs`, `ofs + 1`,
`ofs + 2`, so they are the same words with no code to keep them in step.
`EdictFieldAccessor.getVector` returns a cached three-word `Float32Array` over
them, so `ent.v.origin[1] = y` is seen by the next `OP_LOAD_F` of `origin_y`.

`ints` and `floats` are two views of one `ArrayBuffer`. A float store is seen
as its IEEE bits through `ints`. Copies of a word whose type is not known to be
float (`OP_STORE*`, `copyentity`, saves) keep using `ints`, so string offsets,
function numbers and NaN bits survive.

### The 14 files that touch `_intView` or `_floatView`

`EdictFieldAccessor(buffer, byteOffset, length)` already takes an offset. In
PR 1 each edict's views become a window on its row of the block, so the memory
is row-major and most of these files read it unchanged. Out-of-range offsets
still read `undefined` and store nothing, as today, except in `getVector`
(below).

| File | Migration |
| --- | --- |
| `src/vm/progs.ts` (`Edict`) | PR 1: a window on the block instead of `new ArrayBuffer`, also in `edGrowEdicts`. |
| `src/vm/progs_state.ts` (`EdictFieldAccessor`) | PR 1a: `getVector` checks its bounds. |
| `src/vm/edict.ts` (`prInstallProgs`) | These two uses are the globals: no edit. PR 1 changes `prAllocEdicts` and the CSQC world's creation here. |
| `src/vm/exec.ts` (`STOREP`, `LOAD`) | No edit: windows stay. PR 3, which indexed the block, is shelved. |
| `src/vm/exec_ext.ts` (`OP_STOREF_*` and kin) | No edit: these check their bounds (`bad("field", …)`) and are not the hot path. |
| `src/vm/pointer.ts` | Stays on the window. QC pointers encode edict and offset, not a block address. |
| `src/vm/layout.ts` (`MappedFieldAccessor`) | No edit: globals only. |
| `src/server/world.ts` (area walks) | Windows stay. PR 4 changes the touch test. |
| `src/server/stats.ts` | No edit: reads one edict or the globals. |
| `src/server/builtins/server_builtins.ts` (`find`) | No edit. |
| `src/client/csqc/entities.ts` | No edit. Its `set(src.subarray(…))` copies row to row. |
| `src/client/csqc/delta.ts` | No edit. |
| `src/client/csqc/input.ts` | No edit. |
| `apps/headless/agent/observe.ts` (state hash) | No edit: a window is `words` long, so the hash is the same. |

### `getVector`

`EdictFieldAccessor.getVector` builds
`new Float32Array(buffer, byteOffset + ofs * 4, 3)`. The buffer is the edict's
own today, so `ofs < 0` or `ofs + 3 > entityfields` throws `RangeError`. On a
shared block it would view the neighbouring row instead. **PR 1a** throws the
`RangeError` itself for that range. It behaves the same on `dev`, so it is
mechanical, and it lands before PR 1 shares the buffer. The globals have their
own buffer and are unaffected.

### Who gets a window

`prAllocEdicts(count, entityfields, capacity = count)` makes a block of
`capacity` rows and returns `count` records over it, with the block's `ints`,
`floats` and `words` on the returned array. `edGrowEdicts` takes later rows of
the same block, so the server passes `sv.maxEdicts`. The CSQC load calls
`prAllocEdicts(1, entityfields, MAX_EDICTS)` where it pushes `new Edict(0, …)`
today (`edict.ts`). The interpreter reads each edict's views, which are windows on the block.

A `new Edict(i, entityfields)` on its own keeps a private buffer and stays
outside any table: a test that builds a table uses `prAllocEdicts`.
`tools/bench/qcvm_bench.js` needs no edit, nor does a test whose table stays
within its `count`. In PR 1 a record grown past the block's capacity, which
only a test's table can be, keeps a buffer of its own. Miski's smallest
world is 8 slots (`MIN_WORLD_CAPACITY`), so the world and block take
`max(capacity, 8)` for the smaller test tables.

### The interpreter (PR 3, shelved)

**Shelved on 2026-12-14.** The interpreter keeps each edict's views. Indexing
the block was slower, not faster, so the bounds table below didn't ship. The
branch was kept locally for reference (`74bca80`) and was never opened.

`deno task bench-ab qcvm --ref bb47f70` ran on an Apple M4 Pro with Deno 2.9.9,
the spike's machine and runtime. `bb47f70` was PR 2's head, so only PR 3
differed. Medians of `run_ms` over 5 rounds, [min..max]:

| Program | PR 2 | PR 3 | Delta |
| --- | --- | --- | --- |
| math | 2.681 [2.625..2.717] | 2.849 [2.785..3.019] | +6.3% |
| fields | 3.62 [3.568..3.686] | 4.047 [3.958..4.17] | +11.8% |
| calls | 3.575 [3.498..3.852] | 3.668 [3.607..3.715] | +2.6% |
| strings | 3.151 [3.08..3.395] | 3.305 [3.238..3.456] | +4.9% |
| builtins | 3.775 [3.639..3.806] | 3.845 [3.763..3.98] | +1.9% |

- **A/A control:** `bb47f70` against itself, 5 rounds, was flat, from -2.5% to
  0.0%.
- **Variants,** 3 rounds each, fields / math. None reached PR 2:
  - `Math.imul(n, W)`: +14.0% / +3.7%.
  - Scalar loads unchecked: +11.1% / +4.2%.
  - One holder object in place of three locals: +13.5% / +2.6%.
  - Every field opcode unchecked, an unsafe upper bound: +2.2% / +2.9%, with
    calls, strings and builtins still +4-5%.
- **Deopts:** `--trace-deopt` showed the same deopts in `prRun` as PR 2's.

So the table's checks cost about 9% on fields, and indexing the block was no
faster than the views even without them. The [spike](../wiki/perf.md#quakec-field-layout)
measured loads and stores alone, with no bounds checks, outside the
interpreter's loop. That gain didn't reproduce in `exec.ts` on Deno. Desktop
Chrome wasn't measured. A loop-wide cost of about 3% in the unchecked variant
wasn't diagnosed.

**Later PRs.** None of them assumed PR 3:
- PR 2a, 4 and 5 don't touch the interpreter's field opcodes.
- What reads the block whole (`diffInto`, `save`, a `SnapshotRing`) sees the
  interpreter's stores, because a window's store is a store to the block.
- PR 4's handles and handlers reach fields through the `Edict` record, as
  QuakeC's builtins do.

What changes is that the block's speed case is gone. Its reasons are now
whole-table work: one allocation per map, a clear without a per-edict buffer,
and the diffs and snapshots.

QuakeC's whole-table searches now use it for speed too: `find`, and the client
program's `findfloat`, `findflags` and `findchain` forms, read one word a row
straight from the block (`src/vm/edict_find.ts`), and an edict's record only
where the word may match. With every monster thinking, server physics takes 38%
less time on Arcane Dimensions' `ad_sepulcher` and 24% less on `ad_tears`
([measurements](../wiki/perf.md#measurements)).

FTE's `OP_LOAD_I` and `OP_LOAD_P` gave an uncaught `TypeError` on a bad edict.
That is fixed on the views path, apart from PR 3 (#1212).

The design as it was, for reference:

PR 3 indexes `ints[n * words + ofs]` in `exec.ts` only, where the
benchmark's gain is. Without the window's bounds a bad edict or offset would
reach another edict, so it keeps today's behaviour exactly (`W` is `words`):

| Access | Check |
| --- | --- |
| Edict of a `LOAD_*` | If `n >>> 0 >= edicts.length` and `prProgToEdict(n)` is `undefined`, today's "bad edict number" error. It grows the server's table as now. |
| Edict of a `STOREP*` | `n < edicts.length`, else the same error. A store never grows the table. |
| Scalar load | `ofs >>> 0 < W ? ints[n * W + ofs] : 0` |
| `LOAD_V`, each word `k` of 3 | `(ofs + k) >>> 0 < W ? floats[n * W + ofs + k] : NaN` |
| `STOREP`, and each word of `STOREP_V` | Stored if `ofs + k < W`, else dropped. |

The edict test is not `n < maxEdicts`: the block has that many rows, but today a
store past `edicts.length` is an error, and CSQC does not grow on a load.
`prExecuteProgram` runs both VMs, so PR 1 gives CSQC its block too.

## Alloc, free, clear

The `Edict` object stays as the slot's record of what is not a field: `free`,
`freetime`, area links, leafs, `baseline`, `alpha`, the particle effect
numbers and the rest. The block, `diffInto`, `save` and `SnapshotRing` cover
fields only.

One rule keeps both in step: **a slot is live in Miski exactly when it is below
`numEdicts` and not `free`.**

| Today | With Miski |
| --- | --- |
| Map load, client program load | A new world (capacity `maxEdicts`; `reservedSlots` `maxclients + 1`, or 1 in CSQC) and block (`words: entityfields`). The old pair is dropped. |
| World and client edicts | `createAt` for slot 0, and on the server `1..maxclients`. `create` never issues them. |
| `edAlloc` | `create()`; `undefined` is the "no free edicts" error. A slot at or above `numEdicts` raises `numEdicts` and gets `reset()`; a reused slot only clears `free`. `onCreate` has zeroed the row. |
| `edFree` | Its field writes and `freetime` as now, then `destroy` if the handle is active. The row is kept, so a freed edict reads as in C. |
| A load over an edict: `edClearEdict`, or `reset()` at or past `numEdicts` | `clearSlot` if live, else `createAt`. |
| A load's `{ }` block | Mark free and `destroy`, without `edFree`'s field writes. |
| A load's tail, when the save has fewer edicts (`server/commands/save.ts`) | As today `edClearEdict` leaves `free` false and `numEdicts` drops; `destroy` the slot if live. |

The veto is `edAlloc`'s delay. It returns `false` at or above `numEdicts`,
whatever the edict says, and below it `true` for a free edict where
`!(freetime < 2 || time - freetime > 0.5)`, with `sv.time` on the server and
the program's `time` in CSQC. So a slot in a dropped tail is taken only by an
append, which clears it, as C's `ED_Alloc` does. With `reservedSlots`,
`lowest-free` then gives the slot C's scan would, never one above `numEdicts`.

A table filled by hand has edicts Miski never created, and `create` would hand
one of them out and zero it. So `prAllocEdicts` puts the world and `handles` on
the array beside the block, takes `reserved` (1, or `maxclients + 1` from map
spawn) and calls `createAt` for those slots, so map spawn and the CSQC load
start in step. `edSyncSlots` calls `createAt` for every slot below `numEdicts`
that is neither free nor live, for a test that sets `numEdicts` itself.
`edAlloc` throws on a table with no world rather than fall back to a scan.
`onCreate` zeroes the row, so it runs before any field is written. PR 2 found
six such tests: four pass `reserved` (two also call `edSyncSlots`), and the
CSQC layout test accepts its program with `prAllocClientEdicts`, as
`clLoadCSProgsFrom` does.

id's `ED_ClearEdict` zeroes all `entityfields` words
(`WinQuake/pr_edict.c:72`), so a row fill is the whole clear.

### Capacity and memory

The block is allocated whole, `capacity * words * 4` bytes, sized per map:
`svSpawnServer` knows `entityfields` before it allocates. `max_edicts`
defaults to 16384:

| Table | 105 words (id1) | 198 words (LibreQuake) |
| --- | --- | --- |
| 16384 rows | 6.9 MB | 13.0 MB |
| 32000 rows | 13.4 MB | 25.3 MB |

Today 1024 edicts of 198 words are 0.8 MB of field data, and the comment on
`edGrowEdicts` says that allocating all of them would cost tens of megabytes per
map. PR 1 departs from that for field data; the `Edict` records stay chunked.

A Deno probe from this note's review (not rerun here) suggests untouched rows
cost little: resident memory went from 26.2 to 26.5 MB on allocating 13 MB, to
27.4 MB after zeroing 1024 rows, and to 39.6 MB with every row touched.
If the block costs too much, the fallbacks are a resizable `ArrayBuffer` in
`WordBlock`, or one buffer reused across maps (both Miski changes).

PR 1 measured desktop Chrome (headless, the production build, one map per
page, after a forced GC; medians of 3 rounds). These are the ArrayBuffer storage
the block adds over the merge base `a4e0417`, in MiB. JS heap didn't change.

| Content | Page, server in thread | Page, server in Worker | Worker |
| --- | --- | --- | --- |
| LibreQuake `lq_e1m1` (198 words, 16384 rows) | +12.2 | +0.3 | +12.1 |
| Arcane Dimensions `ad_tears` (1129 words, 8192 rows; CSQC 128) | +34.9 | +15.9 | +17.9 |
| `csqctest` `lq_e1m1` (297 words; CSQC 277) | +51.6 | +33.9 | +18.0 |

The server's share is its block less the records the old code already held:
AD sets `max_edicts 8192`, so its block is 35.3 MiB, against 17.8 MiB for its
4126 live edicts. CSQC's share is its 32000-row block (15.6 MiB on AD, 33.8 on
`csqctest`, whose 172 fields sit after the engine's 105), which PR 2a halves.
An edict left in module-level scratch would keep a whole old block alive, so
PR 1 clears that scratch at spawn.

CSQC's limit is `MAX_EDICTS` (32000), which PR 1 keeps. **PR 2a** lowers it to
`max_edicts`, as QSS, whose `CL_LoadCSProgs` sets `qcvm->max_edicts` from that
cvar (`Quake/host.c:790` at `4c0c55f`; QSS's default is 15000). CSQC reads the
same cvar, when it loads `csprogs.dat`. After stage 4 the page reads its own
copy: the [server Worker](server-worker.md) mirrors cvars both ways. A second
cvar of the same name would be overwritten by that mirror. PR 2a registers
`max_edicts` on a page that runs no server too: the cvar moved from
`server_init.ts` to `edict.ts`, registered in `prInit`, and `edMaxEdicts()`
clamps it for both tables. The tables CSQC keys by the server's entity number
(`client/csqc/net.ts`, `delta.ts`) keep `MAX_EDICTS`, since a server may send
numbers up to its own limit.

## Iteration and spawning mid-loop

`svPhysics` (`physics.ts`) keeps its index loop from slot 0 with `entityCap`
fixed before the loop, after `StartFrame`: `maxclients + 1` under
`sv_freezenonclients`, else `numEdicts`. That is Ironwail's `entity_cap`
(`Quake/sv_phys.c SV_Physics`). id re-reads `sv.num_edicts` every iteration;
the difference is today's and stays.

An entity spawned during the loop:

- in a free slot ahead of the cursor, below the cap: runs this frame;
- in a free slot behind the cursor: runs next frame;
- appended at or above the cap: runs next frame (id would run it now).

An entity freed ahead of the cursor is skipped by `ent.free`.
`entities.inSlotOrder()` is not used here: it visits appended entities.

## Allocation and stale handles

Golden Rule #4 on the paths above:

- Engine loops stay index loops over slots. No `forEach`, no `inSlotOrder`, no
  closure per call. The veto and the handlers are made once.
- A TS game holds an `Entity` number. The engine keeps
  `handles: Uint32Array(capacity)`, written from `create` and `createAt`, so
  getting a handle allocates nothing. It is filled with `0xFFFFFFFF` first: zero
  is `packEntity(0, 0)`, the live world. The sentinel is above `0x7fffffff`,
  which Miski's range check rejects, so `isActive` is false for it.
- `api.isAlive(e)` is `entities.isActive(e)`, which checks the generation. A
  game must check a handle it kept across frames. `lowest-free` reuses one slot
  under churn, and a generation has 15 bits: it wraps after 32768 reuses of one
  slot in one map, over 4 hours at the delay's two a second.
- A new map is a new world whose generations start again. Handles do not live
  past a map; a game drops them in `onMapStart`.

`create` allocates nothing (PR 2): 200,000 `edFree` and `edAlloc` pairs under
churn, with the veto, grow the heap by 0.2 bytes a pair, as the scan they
replace does. The veto's time is in a `Float64Array(1)`; a module `let` holding
a double is boxed anew on each write, 16 bytes a create.

## Finding what changed

Raw stores (the interpreter, an in-place `origin` write) mark nothing. Miski's
sticky dirty bits only see its storage API, and the block is not a component.

**Nothing needs detection today.** The readers of server entities copy the
values when they need them:

- `svWriteEntitiesToClient` (`entity_send.ts`) copies origin, angles, model, frame
  and the rest into an `EntityState` in the client's current frame, and
  `svEmitPacketEntities` sends the difference from the frame the client
  acknowledged.
- `antilag.ts` copies each player's sent origin into its own ring per tick
  (`svAntilagRecordPlayer`) and rewinds traces from that copy. It writes no
  field.
- `csqc.ts` reads each entity's `.SendFlags` and carries them into
  per-client masks (`svCsqcCarryFlags`).

Client prediction reads the wire state, never the server's block. Stage 7 keeps
them all.

A later consumer that needs changed edicts uses
`block.diffInto(shadow, out)`, or `collectDirtyCells(block.ints, shadow, words,
sv.numEdicts, out)` to stop at `numEdicts` (`highWater` does not fall when the
top edict is freed). `shadow` is a second `Int32Array` of the block's size and
`out` a preallocated `Int32Array(capacity)`; the caller copies the shadow. It
reports slots, not fields, freed ones included.

Cost of that loop and of a whole `shadow.set(ints)`, on an M4 Pro, deno 2.9.9,
105 words, no slot differing (the worst case, as a difference ends a row
early), timed as a copy of Miski's loop:

| Edicts | Scan | Copy |
| --- | --- | --- |
| 600 | 0.04 ms | 0.003 ms |
| 2000 | 0.10 ms | 0.009 ms |
| 16384 | 0.87 ms | 0.08 ms |

Low-end devices are unmeasured.

`SnapshotRing` has no user in stage 7. For a later rollback: `capture` copies
the whole block into each of `depth` slots; `restore(age)` writes the differing
words up to the world's highest `highWater` so far; it restores words only, not
liveness, `free` or handlers, so it is safe only before slots are reused.
`field.object({ equals })` is for comparing object columns of real components;
the store has none.

## Realms

| Realm | Owns |
| --- | --- |
| Server (the Worker, or the dedicated process) | The server world and block, `svPhysics`, the TS handlers, the game API. |
| Page or headless client | The CSQC world and block, only while a `csprogs.dat` is loaded: its own `edAlloc`, world slot reserved, chunked `Edict` records over preallocated rows. |

Nothing is shared: no `SharedArrayBuffer`, no snapshot. The client learns about
server entities from the wire.

## The game API

`src/game-api/entity_game.ts` declares `EntityGame`; the server implements it,
so a game imports the interface only. It plugs into stage 6 as written:
`RegisteredGame.install?(api: EntityGame)`, called once by compose in the
server's realm once the game API exists, before the first map. The `api` object
lasts as long as the realm and serves each map's table, so registrations are
made once and per-map state is reset in `onMapStart`. The signature stands; one
sentence of stage 6 on when `install` is called changes with this note, as a
table is per map.

```ts
export interface EntityGame {
  registerSpawn(classname: string, spawn: (self: Entity) => void): void;
  registerThink(name: string, think: (self: Entity) => void): number;
  registerTouch(name: string, touch: (self: Entity, other: Entity) => void): number;
  /** After the program loads, before the map's entities spawn. */
  onMapStart(start: () => void): void;

  spawn(): Entity;
  remove(ent: Entity): void;
  isAlive(ent: Entity): boolean;
  isClient(ent: Entity): boolean;
  time(): number;

  /** A field's offset, -1 if the program lacks it. Valid for this map. */
  field(name: string): number;
  getFloat(ent: Entity, ofs: number): number;
  setFloat(ent: Entity, ofs: number, value: number): void;
  getString(ent: Entity, ofs: number): string;
  setString(ent: Entity, ofs: number, value: string): void;
  /** An entity field such as .owner or .enemy, stored as the edict number. */
  getEntity(ent: Entity, ofs: number): Entity;
  setEntity(ent: Entity, ofs: number, value: Entity): void;
  getVector(ent: Entity, ofs: number, out: Float32Array): void;
  setVector(ent: Entity, ofs: number, value: Vec3Read): void;

  precacheModel(name: string): void;
  precacheSound(name: string): void;
  setModel(ent: Entity, name: string): void; // PF_setmodel
  setSize(ent: Entity, mins: Vec3Read, maxs: Vec3Read): void; // PF_setsize
  setSolid(ent: Entity, solid: number): void; // the field only: link after
  link(ent: Entity, touchTriggers: boolean): void; // svLinkEdict
  sound(ent: Entity, channel: number, sample: string, volume: number, attenuation: number): void;

  setThink(ent: Entity, think: number): void;
  setNextThink(ent: Entity, time: number): void;
  setTouch(ent: Entity, touch: number): void;

  print(client: Entity, text: string): void;
  centerPrint(client: Entity, text: string): void;
}
```

`setModel`, `setSize`, `sound` and `link` call the functions behind the
builtins (`pfSetmodel` and `pfSetsize` are split so neither reads parms from
QC globals; `svStartSound`; `svLinkEdict`). `getEntity` returns `handles[n]`,
or the sentinel for a slot never claimed or outside the table; `setEntity`
throws on the sentinel.

A TS entity has no `use` handler in this stage, so a map's trigger cannot fire
it by `targetname`.

### Spawn

`edLoadFromFile` (`edict.ts`) looks up `spawnfunc_<classname>`, then
`<classname>`. When neither exists, and the edict is not the world, the TS
registry is asked next, in that `if (func < 0)` block, before `pfSpawnFallback`
and the `edFree` of "No spawn function". So QuakeC wins a shared classname.

### Think and touch

A handler is an id on the `Edict` record (`tsThink`, `tsTouch`, and PR 5's
`tsPhysics`; `0` for none), since the record holds what is not a field, so
every table has its own. `src/vm/handlers.ts` holds the registry.
`server/world.ts` will import it as it imports `prExecuteProgram` today, and a
server module may import the VM. The rule: **a non-zero QuakeC `think` or
`touch` word wins; a zero word runs the TS id.** `setThink` and `setTouch`
store the id and zero the word, so later QuakeC that assigns `self.think` takes
over. QuakeC cannot remove a TS handler by assigning zero; `SUB_Null` does.

Four places gate or call on those words and go through `edHasTouch`,
`edCallTouch` and `edCallThink`:

- `svTouchLinks` (`world.ts`, `src/server/world.ts`): the test in the area walk and
  again before the call;
- `svImpact` (`physics.ts`);
- `svRunThink` (`physics.ts`);
- the pusher think in `svPhysicsPusher` (`physics.ts`).

Player touch needs nothing more. A client's usercmd runs the stage 5 pmove
driver, which touches triggers through `svLinkEdict` → `svTouchLinks` and
solids through `svImpact`. A QuakeC walker bot stays on `svWalkMove`, and a
client with `runsMoves` false goes through `svPhysicsClient`; both end in the
same two functions.

With neither a word nor an id, `edCallThink` still calls `prExecuteProgram(0)`,
so the "NULL function" `Host_Error` stays.

`Edict.clearFields()` clears the ids, which covers `edClearEdict`, the parser
and `Host_Spawn`'s direct call (`server/commands/signon.ts`); `edFree` and
`Edict.reset` clear them too.

### Saves

`.sav` stays the text format with its keys; `WordBlock.save` is not it.
`edWrite` adds `"ts_think" "<name>"` and `"ts_touch" "<name>"` for TS handlers,
and the parser takes them before the field lookup. An unknown name warns and
leaves none. Other state a TS game keeps in JavaScript is not saved: what must
survive goes in entity fields.

### Physics hooks

`svRunCustomPhysics` stays the one hook: a non-zero `.customphysics` runs
QuakeC, else a registered TS physics id runs (`registerPhysics`,
`setPhysics`, saved as `ts_physics`, PR 5). It replaces the movetype's physics
for entities and clients alike. Stage 5 sends `PF_NOPREDICT` for a player with
`.customphysics`; a TS physics id sets it too. The
[stage 5](stage-5-pmove-protocol.md) pmove step must also require no TS physics
id wherever it requires no `.customphysics` (its step table and its
`PF_NOPREDICT` rule), or a player would be moved by pmove and the hook would
never run. PR 5 makes that change in the code and in the stage 5 note.

### Messages

`print` and `centerPrint` are all the first slice has; the client parses
`svc_print` and `svc_centerprint` today. `GameMessages` (PR 5) is a typed writer
in `src/server/messages.ts` over the server's datagram, reliable, per-client and
multicast buffers, in stage 5's `PROTOCOL_ICARO` only. It reads no QC parm or
`msg_entity` global.

A game's own message is an `svc_icaro_ext` with an id from `0x8000`, the range
the [protocol](protocol-design.md) gives to the game profile in the hello; a
client that does not know it skips its length. An engine id from `0x7fff` down
would need a capability bit too. Receiving one needs a hook stage 6 does not
have: **PR 5 adds `GameClient.message?(id: number, length: number): void`**,
which `clParseSvcIcaroExt` calls for that range. The handler reads its payload
with `msgReadByte` and kin (`src/net/msg_read.ts`), as the engine's parsers do;
`clParseSvcIcaroExt` then skips whatever of `length` it left unread.

## The first TypeScript slice

`games/icaro` gets `trigger_ts_print`, writable with the interface above:

```ts
install(api) {
  let message = -1, movetype = -1, modelindex = -1, model = -1;
  const mins = new Float32Array([-16, -16, -16]);
  const maxs = new Float32Array([16, 16, 16]);
  api.onMapStart(() => {
    message = api.field("message");
    movetype = api.field("movetype");
    modelindex = api.field("modelindex");
    model = api.field("model");
  });
  const rearm = api.registerThink("ts_print_rearm", (self) => {
    api.setSolid(self, SOLID_TRIGGER);
    api.link(self, false);
  });
  const touch = api.registerTouch("ts_print_touch", (self, other) => {
    if (!api.isClient(other)) return;
    api.centerPrint(other, api.getString(self, message));
    api.sound(other, CHAN_VOICE, "misc/talk.wav", 1, ATTN_NORM);
    api.setSolid(self, SOLID_NOT);
    api.link(self, false);
    api.setThink(self, rearm);
    api.setNextThink(self, api.time() + 2);
  });
  api.registerSpawn("trigger_ts_print", (self) => {
    // as QuakeC precaches, so a map without one keeps its sound indices
    api.precacheSound("misc/talk.wav");
    const name = api.getString(self, model);
    if (name === "") {
      api.setSize(self, mins, maxs); // a point entity: a box at its origin
    } else {
      // a brush, as QuakeC's InitTrigger
      api.setModel(self, name);
      api.setFloat(self, modelindex, 0);
      api.setString(self, model, "");
    }
    api.setFloat(self, movetype, MOVETYPE_NONE);
    api.setSolid(self, SOLID_TRIGGER);
    api.link(self, false);
    api.setTouch(self, touch);
  });
}
```

`setTouch` leaves the QuakeC word zero, so `edHasTouch` finds the trigger.

## PRs and gates

The behaviour gate is AGENTS.md's: the content sweep, netplay against the
baseline, the browser smoke test and the named tests. No PR here changes a
`tools/bench` checksum.

- **PR 0, Miski** (its repository; gate: its own tests): release `quake-compat`
  for PR 1, with a synchronous ready for PR 2.
- **PR 1a, `getVector` bounds** (mechanical). Test in the `progs_state` test
  file: an accessor over a larger buffer, at a non-zero `byteOffset`, throws
  two words from its end.
- **PR 1, one block** (mechanical): pin Miski in `deno.json` and update
  `deno.lock` (Miski and its `@phughesmcr/partitionedbuffer`, `bitpool` and
  `booleanarray`; the server image
  builds with `--frozen-lockfile`). `apps/room-server/` is a workspace member, so it
  needs no pin of its own. Each map builds a world and block, CSQC at 32000
  rows, and edicts view their rows. Allocation is unchanged. Same test
  outcomes, count and checksums. Also: `deno task client-build` bundles Miski
  for the browser, and memory is measured. Miski comes from JSR's npm registry
  (`npm:@jsr/phughesmcr__miski`, with `.npmrc`'s
  `@jsr:registry=https://npm.jsr.io`), so Vite finds it in `node_modules`
  like `three`; the lock's tarball URLs let the room image build without
  `.npmrc`.
- **PR 2, Miski allocates** (behaviour): the alloc table above. Tests in the
  edict test file: the veto's two times, reserved slots, reuse keeps non-field
  state, free twice, a stale handle, a load with free blocks and a shorter
  tail, and `create` never passing `numEdicts`. Checksums unchanged. The load
  cases are in the `save` test file, which loads a real save: free blocks and
  a shorter tail, more edicts than the map, and a slot the map's spawn freed.
  The others, CSQC's delay on the program's time among them, use
  `tests/support/edict_slots.ts`, which checks the rule above slot by slot.
  Vite's dev server no longer prebundles Miski (`optimizeDeps.exclude`): its
  dep cache's hash doesn't cover `deno.lock`, so beta.6 stayed prebundled after
  the pin moved, and the server Worker failed with `world.initSync is not a
  function`.
- **PR 2a, CSQC's limit** (behaviour): `max_edicts` rows. Test in the
  `pr_qcvm` test file: a `csprogs.dat` load takes `max_edicts` rows, clamped to
  256 and 32000, and `edAlloc` stops at the limit.
- **PR 3, the interpreter indexes the block: shelved.** `qcvm_bench` was 12%
  slower on fields and 6% on math, and no variant reached PR 2
  ([figures](#the-interpreter-pr-3-shelved)). FTE's `OP_LOAD_I` and `OP_LOAD_P`
  bad-edict error, which PR 3 found, is fixed on its own (#1212).
- **PR 4, game API and `trigger_ts_print`** (behaviour): handlers, spawn hook,
  dispatch, `.sav` keys, `games/icaro`. Tests in
  `tests/games/icaro/icaro_game_test.ts`: spawn, touch by a client's move,
  rearm, free clears handlers, save and load; a QuakeC classname still wins.
  Checksums unchanged, since QuakeC content has no TS handlers. As built, the
  sound's precache moved from `onMapStart` into the spawn function, so a map
  without the trigger keeps its sound indices; the save test is a round trip
  through `edWrite` and `edParseEdict`, not the `save` and `load` commands; and
  further tests cover the pusher think, `svImpact`, word precedence and
  `getEntity`'s sentinel.
- **PR 5, physics hooks and `GameMessages`** (behaviour): tests for the hook
  order, pmove eligibility, `PF_NOPREDICT`, and the bytes of each message. As
  built, it is two PRs. **5a, physics hooks**:
  - `registerPhysics`, `setPhysics` (which zeroes `.customphysics` where the
    program has it) and the `ts_physics` save key;
  - `svRunCustomPhysics` runs a TS id where the word is zero, or the program
    has no such field;
  - `edHasPhysics` is the predicate stage 5's pmove step will use;
  - tests: the entity and client paths, word precedence, the save key, and the
    clears.

  Stage 5's pmove driver and `PF_NOPREDICT` aren't built yet, so the
  eligibility and `PF_NOPREDICT` tests go to stage 5's PR 6, as its note now
  says. **5b, `GameMessages`**:
  - `api.messages`: `begin(id)`, typed writes, and `send(to, origin,
    client)`, with Quakespasm-Spiked's `MULTICAST_*` numbers as targets;
  - `pfMulticast`'s delivery moves to `svMulticast` in
    `src/server/messages.ts`, which both use; a game message passes over an
    unreliable buffer without room for all of it, where QuakeC's multicast
    still writes it as before;
  - Icaro's server always sends `PROTOCOL_ICARO`, so no client needs a gate;
  - `GameClient.message` gets the ids from `0x8000`, and reading past `length`
    is a Host_Error;
  - tests: the bytes for each target, the id range, a full datagram, the
    client hook and its absence, and a loopback round trip.

## Owner decisions

All settled on 2026-12-14.

| # | Question | Decision |
| --- | --- | --- |
| 1 | A classname both QuakeC and TypeScript define | QuakeC wins: mods keep working, and the [spawn hook](#spawn)'s place gives this. A TS game that wants the name leaves it out of its QuakeC. |
| 2 | `GameMessages` through the builtins | No: a [typed writer](#messages) over the same buffers. The builtins' parm globals and `msg_entity` are QuakeC's calling convention. |
| 3 | Preallocating the block | Accepted: `max_edicts` rows on the server, and the same for CSQC, which lowers its limit from 32000 to 16384 by default (PR 2a). On 2026-12-14 the owner waived the phone and low-end measurement and accepted desktop Chrome's figures, under [Capacity and memory](#capacity-and-memory); the fallbacks there stay unused. |
| 4 | Miski's `quake-compat` release and a synchronous ready | One release with both: `quake-compat` for PR 1, and a documented way to create in a system-less world at once after construction for PR 2. Map spawn and client program load stay synchronous. `1.0.0-beta.6` has `quake-compat` only; `1.0.0-beta.7` (2026-12-14) adds `World.initSync()` for a world with no systems, which PR 2 needs. |
