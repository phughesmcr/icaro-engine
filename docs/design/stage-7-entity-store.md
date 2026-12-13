# Stage 7: entity store and a TypeScript game API

One edict table serves QuakeC and a TypeScript game. Its fields are one flat
word block, `slot * words + ofs`, as C's `sv.edicts`, from
`@phughesmcr/miski/quake-compat`. Miski also owns which slots are live. QuakeC
stays and no opcode changes meaning. This note does not add the code.

`src/` paths are as on `dev`, with function names because stage 1 moves the
files; the targets come from
[`path_map.json`](../../tools/migrate/path_map.json). Miski names are from its
`1.0.0-alpha` branch at `31cc51b`.

## Needs

- **Stages 1, 4, 5 and 6.** Stage 4 puts the server in its own realm, stage 5
  is the [pmove driver](stage-5-pmove-protocol.md) and stage 6 is
  [`registerGame`](stage-6-contracts.md#games).
- **A Miski release.** JSR's newest `1.0.0-beta.5` has no `quake-compat`
  export, and `31cc51b` still has that version number.
- **A synchronous ready in Miski.** `svSpawnServer` and `prLoadClientProgs` are
  synchronous, but `world.entities.create` needs `world.init()`, which is
  `async`. It happens to set the state before its first `await`; Miski's README
  says that state is not readiness. Miski should offer, or promise, a
  synchronous ready for a world with no systems (question 4).

## Today

Each `Edict` owns an `ArrayBuffer` of `entityfields` words (`progs.ts`,
`Edict`), read through an `Int32Array` and a `Float32Array`
(`progs_state.ts`, `EdictFieldAccessor`). `edAlloc` and `edFree`
(`pr_edict.ts`) keep `free` and `freetime` on the object. Edicts are created on
demand: 1024 at a server map load (`SV_INITIAL_EDICTS`), the world and then 64
at a time for CSQC.

[PR 1125](https://github.com/phughesmcr/icaro-engine/pull/1125)
([perf](../wiki/perf.md#quakec-field-layout)) measured row-major against
per-edict buffers and columns. Row-major is at least 0.6 ns faster than
per-edict buffers on every field load and store, clears an entity in about
25 ns against 125-800 ns for field-major and columns, and pulls ahead on long
runs of one edict. So there are no per-field columns.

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
PR 1 each edict's views become a window on its row of the block, so the same
memory is row-major and 12 of these files need no edit. Out-of-range offsets
still read `undefined` and store nothing, as today.

| On `dev` | Target | Migration |
| --- | --- | --- |
| `core/progs/progs.ts` (`Edict`) | `src/vm/progs.ts` | PR 1: takes its window from the block instead of `new ArrayBuffer`. |
| `core/progs/progs_state.ts` (`EdictFieldAccessor`) | `src/vm/progs_state.ts` | No edit. |
| `core/progs/pr_edict.ts` (`prInstallProgs`) | `src/vm/edict.ts` | No edit: these two uses are the globals. PR 1 changes `prAllocEdicts` here. |
| `core/progs/pr_exec.ts` (`STOREP`, `LOAD`) | `src/vm/exec.ts` | PR 3: index the block. |
| `core/progs/pr_exec_ext.ts` (`OP_STOREF_*` and kin) | `src/vm/exec_ext.ts` | PR 3: index the block. |
| `core/progs/pr_pointer.ts` | `src/vm/pointer.ts` | Stays on the window. QC pointers encode edict and offset, not a block address. |
| `core/progs/pr_layout.ts` (`MappedFieldAccessor`) | `src/vm/layout.ts` | No edit: globals only. |
| `core/server/world.ts` (area walks) | `src/sim/world.ts` | Windows stay. PR 4 changes the touch test. |
| `core/server/sv_main.ts` (stats) | `src/server/sv_main.ts` | No edit: reads one edict or the globals. |
| `core/server/pr_cmds.ts` (`find`) | `src/server/builtins/pr_cmds.ts` | No edit. |
| `core/client/cl_csqc_ents.ts` | `src/client/csqc/entities.ts` | No edit. Its `set(src.subarray(…))` copies row to row. |
| `core/client/cl_csqc_delta.ts` | `src/client/csqc/delta.ts` | No edit. |
| `core/client/cl_csqc_input.ts` | `src/client/csqc/input.ts` | No edit. |
| `core/agent/agent_observe.ts` (state hash) | `apps/headless/agent/observe.ts` | No edit: a window is `words` long, so the hash is the same. |

PR 3 indexes `ints[slot * words + ofs]` in the interpreter only, where the
benchmark's gain is. It **must add an `ofs >>> 0 < words` check** where the
window bounds the access today: without it, a bad offset would write the next
edict's row.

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
| A load's `{ }` block, and its truncated tail | Mark free and `destroy`, without `edFree`'s field writes. |

The veto is `edAlloc`'s delay. It returns `true` for a free edict where
`!(freetime < 2 || time - freetime > 0.5)`, with `sv.time` on the server and
the program's `time` in CSQC. With `reservedSlots`, `lowest-free` then gives
the slot C's scan would.

id's `ED_ClearEdict` zeroes all `entityfields` words
(`WinQuake/pr_edict.c:72`), so a row fill is the whole clear.

### Capacity and memory

The block is allocated whole, `capacity * words * 4` bytes. `max_edicts`
defaults to 16384:

| Table | 105 words (id1) | 198 words (LibreQuake) |
| --- | --- | --- |
| 16384 rows | 6.9 MB | 13.0 MB |
| 32000 rows | 13.4 MB | 25.3 MB |

Today 1024 edicts of 198 words are 0.8 MB of field data. Resident memory on a
low-end device is unmeasured; PR 1 measures it (question 3).

## Iteration and spawning mid-loop

`svPhysics` (`sv_phys.ts`) keeps its index loop from slot 0 with `entityCap`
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
  getting a handle allocates nothing.
- `api.isAlive(e)` is `entities.isActive(e)`, which checks the generation. A
  game must check a handle it kept across frames. `lowest-free` reuses one slot
  under churn, and a generation has 15 bits: it wraps after 32768 reuses of one
  slot in one map, over 4 hours at the delay's two a second.
- A new map is a new world whose generations start again. Handles do not live
  past a map; a game drops them in `onMapStart`.

Whether `create` itself allocates is checked in PR 2.

## Finding what changed

Raw stores (the interpreter, an in-place `origin` write) mark nothing. Miski's
sticky dirty bits only see its storage API, and the block is not a component.

**Nothing needs detection today.** Both readers of server entities copy the
values when they need them:

- `svWriteEntitiesToClient` (`sv_main.ts`) copies origin, angles, model, frame
  and the rest into an `EntityState` in the client's current frame, and
  `svEmitPacketEntities` sends the difference from the frame the client
  acknowledged.
- `sv_antilag.ts` copies each player's sent origin into its own ring per tick
  (`svAntilagRecordPlayer`) and rewinds traces from that copy. It writes no
  field.

Client prediction reads the wire state, never the server's block. Stage 7 keeps
all three.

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
server's realm. The `api` object lasts as long as the realm and serves each
map's table, so registrations are made once and per-map state is reset in
`onMapStart`. The signature stands. **One sentence of stage 6 changes:** step 7
calls `install` "once the entity table exists", but a table is per map; it
should read "once the realm's game API exists, before the first map".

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
and a dead handle for a slot never claimed.

### Spawn

`edLoadFromFile` (`pr_edict.ts`) looks up `spawnfunc_<classname>`, then
`<classname>`. When neither exists, and the edict is not the world, the TS
registry is asked next, before `pfSpawnFallback` and before the
`edFree` of "No spawn function" (lines 807-814 on `dev`). So QuakeC wins a
shared classname.

### Think and touch

The handlers are ids in two `Int32Array(capacity)`s, `0` for none, beside the
block in `src/vm/handlers.ts`. `sim/world.ts` will import it as it imports
`prExecuteProgram` today. The review orders `sim < vm`, so that import is
already upward, and the path map's import check does not test it; stage 7 adds
no new direction. The rule: **a
non-zero QuakeC `think` or `touch` word wins; a zero word runs the TS id.**
`setThink` and `setTouch` store the id and zero the word, so later QuakeC that
assigns `self.think` takes over. QuakeC cannot remove a TS handler by assigning
zero; `SUB_Null` does.

Four places gate or call on those words and go through `edHasTouch`,
`edCallTouch` and `edCallThink`:

- `svTouchLinks` (`world.ts`, `src/sim/world.ts`): the test in the area walk and
  again before the call;
- `svImpact` (`sv_phys.ts`);
- `svRunThink` (`sv_phys.ts`);
- the pusher think in `svPhysicsPusher` (`sv_phys.ts`).

Player touch needs nothing more. A client's usercmd runs the stage 5 pmove
driver, which touches triggers through `svLinkEdict` → `svTouchLinks` and
solids through `svImpact`. A QuakeC walker bot stays on `svWalkMove`, and a
client with `runsMoves` false goes through `svPhysicsClient`; both end in the
same two functions.

Handler ids are cleared by `edFree`, `edClearEdict` and `Edict.reset`, so a
reused slot starts with none.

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
`.customphysics`; a TS physics id sets it too.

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
which `clParseSvcIcaroExt` calls for that range.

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
    api.precacheSound("misc/talk.wav");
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

0. **Miski** (its repository): release `quake-compat` with a synchronous ready.
1. **One block** (mechanical): pin Miski in `deno.json`; each map builds a world
   and block, and edicts view their rows. Allocation is unchanged. Same test
   outcomes, count and checksums. Also: `deno task build` bundles Miski for the
   browser (its first runtime JSR import), and memory is measured.
2. **Miski allocates** (behaviour): the alloc table above. Tests in the edict
   test file: the veto's two times, reserved slots, reuse keeps non-field state,
   free twice, a stale handle, a load with free blocks and a shorter tail.
   Checksums unchanged.
3. **Interpreter indexes the block** (mechanical): `exec`, `exec_ext`. Same
   outcomes, count and checksums. Test: an out-of-range field offset leaves the
   next edict alone (`pr_exec` gains that check; its window does it today).
   Report `tools/bench/qcvm_bench.js` before and after.
4. **Game API and `trigger_ts_print`** (behaviour): handlers, spawn hook,
   dispatch, `.sav` keys, `games/icaro`. Tests in
   `tests/games/icaro/icaro_game_test.js`: spawn, touch by a client's move,
   rearm, free clears handlers, save and load; a QuakeC classname still wins.
   Checksums unchanged, since QuakeC content has no TS handlers.
5. **Physics hooks and `GameMessages`** (behaviour): tests for the hook order,
   `PF_NOPREDICT`, and the bytes of each message.

## Open questions for the owner

1. **A classname both QuakeC and TypeScript define?** Recommend QuakeC: mods
   keep working, and the hook's place gives this. A TS game that wants the name
   leaves it out of its QuakeC.
2. **`GameMessages` through the builtins?** Recommend no: a typed writer over the
   same buffers. The builtins' parm globals and `msg_entity` are QuakeC's
   calling convention.
3. **Is preallocating the block acceptable?** Recommend yes on the server
   (`max_edicts` rows), and `max_edicts` rows for CSQC too, which lowers its
   limit from 32000 to 16384 by default. If PR 1's low-end measurement says no,
   ask Miski for a block with fewer rows than the world has slots.
4. **Will Miski release `quake-compat` with a synchronous ready?** PR 1 needs
   both. Recommend yes, in one release: a documented way to create in a
   system-less world at once after construction. The alternative is making map
   spawn and client program load `async`, which is a far larger change here.
