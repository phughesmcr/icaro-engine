# Rerelease bots and `.nav` monster pathing (December 2026)

Status and open work: [games](../wiki/games.md) (bots) and
[agent](../wiki/agent.md) (the `.nav` loader).

The 2021 rerelease runs bots and lets some monsters path around obstacles,
using a navigation graph per map. Its QuakeC is GPL
([id-Software/quake-rerelease-qc](https://github.com/id-Software/quake-rerelease-qc),
`634eefa`), but the KEX engine that loads the graphs and runs the bots is
closed. Ironwail binds the three builtins involved as stubs. So does FTEQW, the
[reference](../wiki/README.md#the-reference-and-010): its `ex_walkpathtogoal` always
returns 0, though it reads `.nav` files for its own QuakeC builtin
`route_calculate` (`server/sv_move.c`). So this is an Icaro
feature with no reference for its behaviour: it must not change how content without
`.nav` files plays, and every behaviour this document doesn't take from the
QC or the data is marked **inferred** or **guessed**.

## What the content gives us

### The QuakeC

Every rerelease progs (`quakec`, `_hipnotic`, `_rogue`, `_ctf`, `_mg1`,
`_mg3`) declares the same three builtins in `defs.qc`:

| Builtin | Declaration | Returns |
| --- | --- | --- |
| `ex_walkpathtogoal` | `float walkpathtogoal(float movedist, vector goal)` | `PATH_ERROR` 0, `PATH_REACHED_GOAL` 1, `PATH_REACHED_PATH_END` 2, `PATH_MOVE_BLOCKED` 3, `PATH_IN_PROGRESS` 4 |
| `ex_bot_movetopoint` | `float bot_movetopoint(entity bot, vector point)` | `BOT_GOAL_ERROR` 0, `BOT_GOAL_SUCCESS` 1, `BOT_GOAL_IN_PROGRESS` 2 |
| `ex_bot_followentity` | `float bot_followentity(entity bot, entity goal)` | the same |

- `walkpathtogoal` has one caller, `ai_pathtogoal(dist)` in `ai.qc` (the same
  in `quakec_mg1/` and `quakec_mg3/`). A monster with `.allowPathFind` set
  (the base game's enforcer, fiend, grunt, knight, ogre, rottweiler, shambler,
  spawn, vore and zombie, and their mg1/mg3 counterparts) calls it when it
  can't see its enemy, or can but is a melee or mixed fighter still beyond
  `RANGE_NEAR` or `RANGE_MID`. Only `PATH_IN_PROGRESS` matters: anything else
  falls through to `movetogoal(dist)`, as before. In the published source,
  `ai_run` calls `ai_pathtogoal` only if `USE_ADVANCED_PATHING` is defined
  (`quakec/`; no `.qc` or `progs.src` file defines it) or in horde mode (mg1,
  mg3). The shipped `progs.dat` files agree (**confirmed**, from their
  statements): id1's never calls `ai_pathtogoal`, hipnotic's, rogue's and
  ctf's never call the builtin, and mg1's, mg3's and dopa's call it only in
  horde mode.
- No shipped QC calls `bot_movetopoint` or `bot_followentity`. They are an
  API for mods to steer a bot.
- `bots/bot.qc` (base, hipnotic, rogue, ctf; not mg1 or mg3) defines
  `Bot_PreThink` and `Bot_PostThink`, both empty. Their comments say the
  engine calls them every frame, with `self` the bot, before and after the
  engine's own (C++) bot update; `PostThink` may override the bot's usercmd.
- `FL_ISBOT` (8192) is tested but never set by QC, so the engine sets it.
  Bots run the ordinary player functions: `PlayerPreThink` in ctf sets
  `impulse 103` for a bot with no team (it picks one), `Deathmatch_Weapon`
  (the switch on picking a weapon up) leaves a bot to choose its own,
  `T_Damage` stops a coop bot hurting a human, and mg1's `horde_key_touch`
  ignores bots. `FL_NO_BOTS` (65536) on an item hides it from
  bots.

### The data

The rerelease's paks carry, under `bots/`:

- `navigation/<map>.nav`, one graph per map: 42 in id1 (e1m1-e4m8, start,
  end, dm1-dm8, base32b and death32c), 11 in mg1 (horde and dm), 8 in
  ctf, 3 in hipnotic, one each in rogue, dopa and mg3. `navigation/test/` has
  nine for id1's test maps, eight of them in older versions. The format is
  below.
- `characters.txt`: 173 bot characters, each with a display name, a short
  name that the `addbot` console command takes, and shirt and pants colours.
- `chats.txt`: chat lines by event, as localisation keys (`m_bot_chat_*`).
- `settings_PC.txt` (and byte-identical Consoles and Nintendo copies): six skill
  levels, practice to nightmare, each about 40 tunables in five groups:
  aiming, behaviours, movement, senses, weapons.
- `weapons.txt`, `items.txt`, `monsters.txt`: how bots rate and use each
  weapon, item and monster (ranges, flags); the mission packs carry their
  own.
- `interactables.txt`: which brush classes a bot must push, shoot, use or
  ride, with conditions on `spawnflags`, `health` and `targetname`.
- `game_rules.txt`: which cvar values mean coop, deathmatch, team deathmatch,
  horde or ctf, and whether weapons stay.
- `teams.txt`: the QC team values bots know (four at most).
- `mapdb.json`'s per-map `"bots"` flag, false for the single-player-only
  maps.

These files are id's data: never committed, quoted or used in tests.

## The `.nav` format

Little-endian. QuakeNavSharp (jpiolho, MIT) documents versions 14 and 15;
the rest was worked out against the shipped files. The same author's Steam
guide to the format (workshop item 2584757297) wasn't reachable from this
session and may settle some of the inferred points below. All 68 of versions 12-18
(the 67 map graphs and one test graph) parse this way, with every index in
range, contiguous link runs and no bytes left over.

| Part | Layout |
| --- | --- |
| Header | `"NAV2"`, version (i32), node count, link count, traversal count (i32 each); from version 16 a float |
| Nodes | per node: flags, link count, first link, radius (u16 each) |
| Origins | per node: x, y, z (f32) |
| Links | per link: target node (u16), type (u16; from version 18 a u8 type and a u8 extra), traversal index (u16, 0xffff for none) |
| Traversals | per traversal: three points (9 × f32) |
| Edicts | count (i32), then per edict: link (u16), mins and maxs (6 × f32), then version 12 nothing, 13-14 two i32, 15+ one i32 |

Node flags (QuakeNavSharp's names): teleporter 1, pusher 2, elevator top 4,
elevator bottom 8, underwater 16, hazard 32, check for floor 64, check for
solid 128. Link types: walk 0, long jump 1, teleport 2, walk off ledge 3,
pusher 4, barrier jump 5, elevator 6, train 7, manual jump 8.

What is inferred:

- **The v16+ header float** is 0.8 in id1 and ctf and 0.95 in mg3's dm1.
  Meaning unknown; kept raw.
- **Node flag 256** is on 216 nodes in the single-player, horde and mg3 dm1
  graphs, 96 of them with "check for floor"; the ones checked sit over doors
  and plats. Meaning unknown; kept raw.
- **The v18 link extra byte** is 0xff on all but seven links, which are 0x0f
  (all in ctf1). `teams.txt` caps teams at four, so it may be a team mask.
  Unknown; kept raw.
- **Traversal points** are world coordinates whose roles depend on the link
  type. Walk off ledge: the first is zero (unused), the second at the ledge
  edge, the third the target node's origin. Long jump and barrier jump: a
  run-up point near the source, the take-off point, and the landing near the
  target. Elevator and manual jump: a point to one side of the source (where
  to wait or approach, perhaps), the source node's origin, and the target's.
- **Edicts** tie a link to a brush entity it waits on. Their boxes are a
  brush model's bounds widened by 2 units on every side (a trigger's by 1),
  at some position of the entity: of the 478 edicts in the shipped graphs, 215 sit at the model's
  map position, 176 differ only in height (plats, lifts, doors) and 87 are
  elsewhere, every one of those the size of a button, train or secret door
  (which move). The trailing
  integers (QuakeNavSharp's targetname and classname, then EntityId) are
  small negative numbers that match neither the entity's index in the map nor
  its edict number. They look like KEX's runtime string handles, so Icaro
  finds the entity by its box's size and position instead (PR 2).
- **Node radius** (4 to 56, mostly 32) reads as how close counts as having
  reached the node.

Versions below 12 exist only in `navigation/test/` and lay links out in 8 bytes
with no edict table; the loader refuses them.

## The loader

`src/fs/nav/kex_nav.ts` (PR 1) is a pure parser: `parseKexNav(bytes)`
returns typed arrays (per node, per link, per traversal, per edict, plus a
link-to-edict index) or throws `KexNavError` with a code. It imports
nothing; `kexNavFileName` gives a map's `.nav` path.

Loading for a map (PR 2, `src/server/nav_graph.ts`):

- The file is `bots/navigation/<map>.nav`, as KEX and the Quake II
  rerelease name it, and only from a search path at least as high as the one
  the map's `.bsp` came from, as Quakespasm-Spiked takes a `.lit`
  (`Mod_LoadLighting`). Without that rule, dopa's, mg1's, mg3's and rogue's
  own `start.bsp` would get id1's `start.nav`, which is for another map.
- `.nav` is already a deferred extension (`readers.ts`): the browser
  fetches it only on demand. `PakFs.ensureFile` fetches it with
  `maps/<map>.bsp`, as it does `.lit` and `.ent`, so the server finds it
  synchronously at spawn, in the page or a Worker. The dedicated server reads
  it from disk.
- The server loads it in `svSpawnServer` once `edLoadFromFile` has spawned
  the entities (before the first physics frames), into `sv.nav`, which the
  next spawn's fresh `Server` drops. A missing file is silent; a broken one
  prints the `KexNavError` message once and the map runs without a graph.
- Edicts are resolved then. The candidates are the entities with a brush
  model (`*n`) and those with no model but a box: triggers, which drop their
  model once `setmodel` has sized them, and which the graphs tie links to
  (shootable `trigger_once`s and `trigger_multiple`s). A candidate's box is
  its origin plus `mins` and `maxs`; it must be the edict's box, less 2
  units a side, within 2.5 units per axis (a trigger's are widened by 1,
  which the tolerances take in). Of those: the one at the same place
  (every coordinate within 1.5 units), else one with the same horizontal
  footprint, else the nearest by centre, the first in edict order on a tie.
  A trigger doesn't move, so it matches only in place: elsewhere a box of
  its size is a moving entity's (a secret door slides away from the
  `trigger_secret` in its opening). An edict with no candidate left is
  unresolved (-1) and its link usable. Each resolved edict keeps the
  entity's edict number and `modelindex`, so a reader can check the slot
  after a loaded game has replaced the entities (for a trigger, whose
  `modelindex` is 0, that checks nothing). (**inferred**) Against all 67
  shipped map graphs, spawned at the default skill: of 478 edicts, 348
  match in place (28 of them triggers), 36 by footprint, 90 by nearness
  (53 of those had more than one same-sized candidate, so the
  nearest is a guess) and 4 not at all: two whose submodel (a plat, a
  button) has no entity once the map has spawned, and two in e2m6 that no
  entity fits. Matching after the first physics frames instead does no
  better.
- A grid of node indices over x and y (cells of 256 units) answers
  "nearest node within a distance, among those a test accepts" by rings of
  cells, without a scan or an allocation; it is built once per map.
- The core layer (`src/server/`, `src/fs/` and the rest; `tools/layer_graph.js`)
  can't name Quake content, so the path lives in the engine layer as KEX's convention, not a game's; `deno task layers` must pass.

The agent's generated walk graph (`apps/headless/agent/walk_grid.ts`) stays separate:
it is built client-side for the agent's own `goto` and is never used for
monsters or bots, so a map without a `.nav` behaves as it does today.

## `ex_walkpathtogoal`

PR 3. KEX's algorithm is unknown; this is Icaro's, chosen to satisfy the QC
above. (**guessed**, except the return codes and what is marked otherwise)

Figures marked QuakeShack come from its
[monster chase plan](https://github.com/quakeshack/engine/blob/519294d7dcee966d33e348e5cba03a4fe5e05121/plans/monster-chase-navigation.md):
measured on id1 maps with its own generated graph and movement port, so they
are evidence, not a specification.

- No graph, a goal or monster that has no node in reach, or no path:
  `PATH_ERROR`. The QC then calls `movetogoal`, exactly as it does today
  against Ironwail.
- Otherwise, per monster (edict number), a cached path: start node, goal
  node, the node list and the goal it was planned for. It is replanned when
  the goal has moved more than 64 units from the planned one, when the
  monster has left the path, or at most every 0.5 s of game time. (QuakeShack
  replans at 64 units too.)
- Start and goal nodes: the nearest node by the grid that a `MOVE_NOMONSTERS`
  trace reaches from the monster's (or goal's) origin.
- Search: A\* by straight-line distance over walk and teleport links. Jump,
  pusher, elevator and train links are left out at first: a monster can't
  press a button or time a plat. A link whose edict is a door is usable while
  the door isn't closed, and left in when closed (monsters open doors through
  their triggers).
- Walk-off-ledge links are left out of monster paths at first, because a
  walking monster won't step off. `svMovestep` traces the floor only to
  `STEPSIZE` (18) below the step, and a longer drop returns false (unless
  `FL_PARTIALGROUND`); `svCheckBottom` also refuses edges. (**confirmed** in
  `src/server/monster_move.ts`) The path would send it back to the same edge.
  QuakeShack's small monsters on random paths arrived 37% of the time on e1m1
  with drops in the graph and 86.3% without; on e1m3, 66-68% and 85.7%.
  Replanning when stuck didn't help, as the new path used the same kind of
  link. Fliers and swimmers return before the floor tests, so an edge doesn't
  stop them (a swimmer still can't leave water), but their height follows the
  enemy, not the waypoint; none of the monsters above flies or swims. Bots
  move as players through `svRunCmd`, so they can still take ledge links.
- Moving: each call, take the exact yaw to the next node and step with
  `svStepDirection` by `movedist`; only when that step fails, `svNewChaseDir`
  towards the node (which needs a deviation from the port: it takes an enemy
  edict and returns nothing, so it needs a point and a result). Against steering that keeps its old heading, as
  `movetogoal` mostly does, this cut QuakeShack's frames without movement from
  3.5-6.2% to 0.1-1.4% (small monsters, drop-free paths). A step that only
  turns (`svStepDirection` undoes it and returns true) is still
  `PATH_IN_PROGRESS`.
- A node is reached within 24 units on the plane and 48 vertically (QuakeShack's
  values), not within its `.nav` radius: the radius's meaning is only inferred
  and it goes down to 4, while 24 is QuakeShack's measured best (large
  monsters on e1m7: 78.9% arrived at 24, 77.2% at 32, 55.3% at 16; small ones
  didn't care from 16 to 45).
- Returns: step and `svNewChaseDir` both fail: `PATH_MOVE_BLOCKED`. Past the
  last node: `PATH_REACHED_PATH_END`. Within `movedist` of the goal:
  `PATH_REACHED_GOAL`. Moved or turned: `PATH_IN_PROGRESS`.
- No rule for charging a visible enemy. QuakeShack charges only within 256
  units (from any distance stranded up to 7% more knights), and the QC already
  takes over with `movetogoal` closer than that: it asks for a path to a
  visible enemy only from 500 units (melee) or 1000 (mixed), or 400 and 800
  for mg1's and mg3's nearsighted monsters. (**confirmed** in each `ai.qc`)
- Large monsters (wider than 32, so the 64-wide hull) need their own link
  check: a `.nav` graph has one set of nodes and links for every size.
  QuakeShack's 64-wide box started in solid at 47.8% of its own e1m1 nodes.
  Icaro could try the monster's box along a link when the search first meets
  it and cache the result (open, below).
- Hot path (no allocations): the open set, costs and path lists are
  preallocated typed arrays sized by the graph at load, and the per-monster
  cache is a pool indexed by edict number.

Only progs that bind `ex_walkpathtogoal` reach this, and only on a map with a
graph, so classic content is untouched. Of the shipped progs, that means horde
mode only (see The QuakeC), and mods that call the builtin. Open questions for
the maintainer:

- Whether a cvar should switch it off for comparisons with Ironwail.
- How to keep large monsters off links they don't fit: the check above (with
  nodes nudged to where the box stands, as QuakeShack does), or `PATH_ERROR`
  for them at first. How many rerelease links fail for the large hull is
  unmeasured.

## Bot clients

### Slots

A bot takes a client slot (`svs.clients`), as a player does, with
`netconnection === null`, as Quakespasm-Spiked's bot clients do
(`Quakespasm-Spiked Quake/sv_user.c SV_RunClients`,
`Quake/sv_main.c SV_ConnectClient`). It runs on whichever server is
authoritative (page, Worker, dedicated room); remote clients see an ordinary
player through the existing protocols, so `PROTOCOL_ICARO` and prediction
are unchanged.

The engine today assumes an active client has a connection. PR 4 must handle
each of these:

- `svRunClients` (`player.ts`) reads a packet first, which drops a bot at
  once: bots take a branch that builds their usercmd instead.
- `svSendClientMessages`, `svChokeClient`, `svClientDatagramSize`, the
  unreliable send and `svSendNop` (`datagram.ts`) dereference or fail on the
  connection: they skip bots, and a bot's reliable buffer, which broadcasts
  fill, is cleared each frame rather than left to overflow.
- `svConnectClient` dereferences the connection: bots get their own connect
  function that clears the slot, runs `SetNewParms`, `ClientConnect` and
  `PutClientInServer`, and marks the slot spawned.
- `svSpawnServer` sends serverinfo to every active client and clears
  `spawned`; a bot never sends `prespawn`/`spawn`/`begin`, so the server
  respawns bots itself after every level change, with the spawn parms that
  `svSaveSpawnparms` kept.
- `status`, `ping` and `hostSpawnF` read the connection's address and connect
  time; `hostClientIsGuest` treats a missing connection as a guest; the
  shutdown flush waits on bots' buffers. Each gets a bot case.
- `netActiveConnections` is incremented only for network joins but
  decremented by every drop, so dropping a bot must not touch it.

### Counts and rooms

Slot counts (`netHasFreeClientSlot`, "server full") include bots: a bot
holds a real slot. Room and lobby counts should report humans and bots
apart: `countActivePlayers` (`apps/room-server/game_server.ts`), the Worker's
`activeClients` and the RTC heartbeat. The lobby lists bots apart from players. (**proposal**)

The wiki's "Bots don't join public lobby rooms" is about agent programs
joining over the network (`apps/headless/agent_mcp.ts` listens on loopback only).
Server-side bots are different, but adding one should still need the
server's own console (listen server, local host, or a room's admin), never a
remote client's command or a `stuffcmd`. (**proposal**)

### Commands, per frame, and the brain

- `addbot [name]` adds a bot, by the `characters.txt` short name or at random
  (that file's comment names the command). `removebot` and `bot_skill` (0
  practice to 5 nightmare, matching `settings_*.txt`'s six levels) come from
  a third-party list of KEX cvars, not from id's files. (**inferred**)
- Each frame, for each bot: set `FL_ISBOT` (QC rewrites `.flags` in
  `PutClientInServer`), call `Bot_PreThink`, run Icaro's bot update to fill
  the usercmd, call `Bot_PostThink`, then run the usercmd through
  `svRunCmd` like any client's. (**inferred** from `bot.qc`'s comments)
- `bot_movetopoint` and `bot_followentity` give the bot update a goal for
  this frame and report it: in progress while it paths there, success on
  arrival, error with no graph or no path. (**inferred** from the return
  codes)
- The brain: choosing goals (items by `items.txt`, enemies, ctf flags),
  aiming and weapon choice by `weapons.txt` and the skill settings, using
  interactables, chatting. KEX's is closed and nothing in the content says
  how it decides, so all of it is **guessed**. It reads the content's
  `bots/*.txt` at map start; content without them gets no bots.
- Maps without a `.nav`: `addbot` refuses with a console message. Whether a
  bot should instead use the agent's generated graph is a question for the
  maintainer.
- Saves: bots aren't saved; a loaded game has none. (The save loader is
  another session's work.)

## PR split

1. **The `.nav` parser** (this PR): `kex_nav.ts`, tests from hand-written
   graphs of every version, this design, the wiki rows.
2. **Load the map's graph on the server**: the companion fetch, `sv.nav` at
   spawn, edict matching, the node grid. Tests with hand-written graphs
   beside Icaro's base's and LibreQuake's maps.
3. **`ex_walkpathtogoal`**: the search, steering and per-monster cache.
   Tests on a synthetic map; a headless tour of the rerelease's maps checked
   by hand (not in CI: id data).
4. **Bot clients with no brain**: connection-less slots and every site
   above, `addbot`/`removebot`, `FL_ISBOT`, `Bot_PreThink`/`PostThink`,
   names and colours from `characters.txt`, respawn on level change, human
   and bot counts for rooms and the lobby. Bots stand still.
5. **The bot brain** (guessed): roam, collect, fight and play ctf by the
   graph and the `bots/*.txt` data; `bot_movetopoint`, `bot_followentity`,
   `bot_skill`.
6. **Menus**: offer bots on maps `mapdb.json` marks.

PRs 3 and later wait for the maintainer to accept the guessed parts above.
