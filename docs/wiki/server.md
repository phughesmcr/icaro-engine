# Server

The half of the engine that runs the game: the server's frame, entity physics,
player movement, collision with the world, what each client is sent, and loading,
saving and changing maps.

Quake always runs as a client and a server, even alone; in single player both
are in one program and pass messages in memory. Once a drawn frame, or twenty
times a second on a dedicated server (`sys_ticrate` 0.05), the server moves every
entity, calls the QuakeC code that is due, and sends each client what it can see.
Players move once a server frame, from their last command: `sv_user.c` turns it into
a speed, and `SV_WalkMove` in `sv_phys.c` does the move.
QuakeWorld replaced that with `pmove.c`, movement code that both sides run, and
runs every command a player sends for exactly the time it covers; without that,
prediction can't be right.

Icaro's server is NetQuake's, with limits and fixes from QuakeSpasm and Ironwail,
physics extensions from Quakespasm-Spiked, and QuakeWorld's movement for walking
players. Everything else (monsters, doors, grenades, noclip, flying) keeps
NetQuake's physics.

There is one server, and it runs in three places: in a Web Worker beside the page,
for single player and for rooms hosted in a browser; in Deno, for the
[game server](netplay.md); and in the headless host, for tests, agents and the
developer tools.

## In the code

- `src/server/`: `server_frame.ts` is the tick, the same for every host.
  - The world: `physics.ts`, `push.ts` (brush entities that push and rotate),
    `phys_world.ts` (SV_Impact and SV_PushEntity, which both use),
    `pmove_driver.ts` (walking players), `movevars.ts` (the movevars it and
    clients move by), `monster_move.ts`, `qc_overrides.ts` (a mod's
    own player physics).
  - What clients send and do (`sv_user.c`): `player.ts` runs the clients each
    frame (`svRunClients`); `client_messages.ts` reads a client's messages
    (`clc_*`, commands, QC requests, packets); `client_move.ts` runs its moves
    (the move clock, the flood limits, `svReadClientMove`); `client_think.ts` is
    NetQuake's think (`svClientThink`, `svSetIdealPitch`).
  - What clients are sent: `datagram.ts`, `entity_send.ts`, `entity_delta.ts`,
    `pvs.ts`, `client_data.ts`, `pusher_stop.ts` (where a pusher stops, for
    prediction).
  - Its life: `server_init.ts`, `spawn.ts` (a new level), `signon.ts` (a client
    joining) and `client_drop.ts` (one leaving).
  - A room's fixed tick: `room_clock.ts`.
- `src/sim/world.ts` and `world_*.ts`: collision. `world.ts` has `svClearWorld`
  and the four calls other modules make (`svMoveInto`, `svLinkEdict`,
  `svPointContents`, `svTestEntityPosition`), which tests stub with
  `svWorldTestHooks`; calls between the world files go direct. `world_clip.ts`
  is SV_Move, `world_link.ts` the area nodes, linking and trigger touches,
  `world_contents.ts` point contents, `world_hull.ts` the hulls, and
  `world_deps.ts` the VM record and the EntVars slots they share. It and the
  movement code are in `src/sim/` because the client and client QuakeC run them
  too.
- `src/host/frame.ts`: the frame. `src/host/commands/` and `src/server/commands/`
  are the host's commands; one with a part on both sides is registered by the
  page's half, which passes the rest to the server.
- `apps/web/src/server_worker.ts`, `apps/room-server/` and
  `apps/headless/host.ts`: the three hosts.

## The server in a Worker

A page always runs its server in a Worker, so a slow
server frame doesn't hold up drawing, and a room that a player hosts runs on when
their page is busy. It costs about one frame of latency and the memory of a second
copy of the map ([perf](perf.md)). The page starts it before fetching its own paks,
gives it the ones it fetched whole, and doesn't wait for it: a game started meanwhile
begins when it is ready. If the Worker can't start, single player and hosting are
unavailable.

The Worker reads the player's own files from the browser's storage as it needs them,
and lets go of them once a map has loaded. Replacing or removing the running game's
files therefore stops the server at its next map or restart, until the page is
reloaded. The Deno hosts let go of the files of paks over 64 MB the same way.

FTEQW has one command buffer; here the Worker and the page each have their own. A
line QuakeC's `localcmd` queues runs in the Worker, and one that names nothing there
(`menu_credits`, `disconnect`) goes to the page's console, which runs it as it does a
remote server's `stuffcmd` ([console](console.md#trust)). Each side runs its lines in
order, but the page's run up to a frame after the Worker's. Lines still queued when the
player starts another game are dropped. The room server has no page, and reports such
a line as unknown.

In single player the page says when each frame runs. A room keeps its own clock, so
it runs on when the page doesn't: equal ticks of `sys_ticrate` seconds, in a browser
and in Deno alike (`host_maxfps` paces the page's frames, not a room). One that falls
more than 0.1 s behind drops the time, so an overloaded room slows down rather than
catching up.

In single player the page is a client like any other, and predicts. `reconnect`
there joins the running level again (`svReconnect`); in the reference engines it
hangs or ends the game. The player stays as they were and QuakeC isn't told. What
isn't brought back is the text of a finale, a camera set by `svc_setview`, and
anything a mod sent its client program only once.

## How players move

Each command a client sends is run when it arrives, for the time it covers, and
the client runs the same code to predict it ([netplay](netplay.md)). A client more
than 0.25 s behind is moved by its last command until it catches up.

`pmove_driver.ts` moves a player who walks, in the box the player's `.mins` and
`.maxs` give (a crouch, a small or a large player, as well as the standard one).
In a BSP the world is clipped by the hull that fits the box's width, as id's
`SV_HullForEntity` picks it (hull 0 under 3 units, hull 1 up to 32, hull 2 above),
moved by how far the box's mins are from the hull's; the client chooses the same
hull and offset for the world, doors and other brush entities, boxes, portals,
the position nudge, stepping, the water checks and the room to stand up. When the
box changes between two steps, `SV_CheckStuck` puts a player the new box leaves
inside a wall back at `.oldorigin`. A standard player takes none of this. These
aren't moved by `pmove`, and a player among them isn't predicted:

- a player whose `.pausetime` hasn't passed, who keeps NetQuake's movement;
- a player with `.customphysics` set, whom the mod's function moves;
- a monster or bot that walks and isn't a client, which keeps NetQuake's.

A mod can also do the movement itself, through `SV_PlayerPhysics` or
`SV_RunClientCommand`, and move any entity with `runstandardplayerphysics`.

Known limits of prediction:

- Quake's water drag is in QuakeC, so the client can't see it. Icaro predicts
  id1's formula only, and only once the server has seen it run in the level
  (`sv_predict_waterdrag`: -1 detects it, 0 and 1 force it). A mod that drags
  some players, or some of the time, is mispredicted for the rest.
- Other changes a mod makes to a player's velocity in `PlayerPreThink`, such as
  a hook or a push, are predicted only if its client QuakeC does it.
- A mod with its own jump speed is mispredicted once a jump.
- `runstandardplayerphysics` in client QuakeC doesn't know about the moment after a
  teleport when a player can't walk backwards, as in Quakespasm-Spiked.
- A walk through a `SOLID_PORTAL` is predicted only for a pair the client can
  see as the renderer draws it (an oriented sprite, the pair's key in `skin`;
  [QuakeC](quakec.md#portals)), and by the half turn that contract fixes, not by
  a client program's `camera_transform`; see [netplay](netplay.md). A portal's
  `camera_transform` that calls `runstandardplayerphysics` moves nothing.

## Saves

A browser has no `com_gamedir` to write into, so a save's storage key names one
(`src/platform/save_names.ts`): the game directory, under the `?base=` content
when that isn't id's data (`librequake`, `icaro`, `rerelease`, which have their
own progs and maps). The Load menu, `load`, quick load, the autosaves,
`sv_autoload` and the Continue offer see only the running directory's. Exported
files are named `<slot>@<directory>.sav`, with `+` for the `/` after a base
(`s0@librequake+hipnotic.sav`), and import back into that directory. A plain
`s0.sav` goes to the mod folder named with it, else to the running game's; a
rerelease save goes to the game it names, over the running base.

### What a save keeps of the program's own data

A save keeps, besides the globals and edicts, the server program's string buffers
(`buf_create`), hash tables (`hash_createtab`, and FTEQW's table 0) and waiting
threads (`sleep`, `fork`), all of them: FTEQW's own saves only the buffers a program
flags. They sit in the extended block (`svSaveExtended`), the `/* */` comment that
Quakespasm-Spiked and Ironwail skip, as `qc.*` lines after the precache lines. A string
is in quotes with its quote, backslash, control characters and a `/` after a `*`
escaped (`src/vm/save_text.ts`), so none ends the comment, starts a line or is the
block's header. FTEQW writes a float with `%f`; here a word that isn't a string is its
8 hex digits, so a vector, an int or a NaN comes back bit for bit.

- **Handles** come back as the numbers they had, holes in a buffer too, and so do the
  order of `hash_getkey` and of the entries that share a key.
- **Threads** are frames of function and statement numbers with their locals, `self`
  and `other` and the time to wake. Those numbers mean something only in one
  `progs.dat`, so the save names the program (the header checksum, the table sizes and a
  hash of its statements and functions) and a different one drops every thread, with a
  warning. A local that the program's defs type as a string, and that isn't in
  `progs.dat`'s own table (a temp string, a zoned one, one a parse made), is saved as its
  text and put back in the string table; entities are edict numbers, which the loaded game
  keeps. A local no def covers (an optimising compiler gives locals no defs) is saved as text only when its
  word is the start of a string past `progs.dat`'s own strings (the byte before it is 0) that is
  non-empty, or empty and a live zoned string or the start of a temp buffer; otherwise the raw word
  is kept (so another empty string, as a parse made, can read as other text after a load). An integer that lands exactly on such a string start is still
  misread as that string (an `-O2` program with an `int` local across `sleep()` can hit this);
  a slot a string def and another type share is converted only in the range, as before.
  Not kept: a `memalloc` pointer (the heap isn't saved), and a thread that is running when the save
  is written (a save is made between frames, so none).
- **Loading** first empties the buffers, tables (table 0 too) and threads that the new
  level's spawn functions made, then puts back the save's. A save with none of them gives a
  game with none, whatever table 0 held in the level before.
- **Untrusted.** A save may be imported from a file, so every count, handle, index, type
  and size is checked against the limits the builtins keep (64 buffers and tables, 65,536
  strings or entries each, 8 million characters in all, 4,096 threads, the stack and locals
  stack), and an entity against the save's edicts. A buffer, table or thread with a bad
  line is left out whole with a warning; the rest of the game loads.
- **Storage.** What is saved counts towards the browser's storage, which is about five
  million units: the save is deflated, so 8 million characters of buffers are about 27,000
  units if they repeat, 2.8 million as lower-case letters and 5.6 million as random bytes,
  which is over it. A save that doesn't fit fails with the usual "couldn't save" message.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| The server in a Worker | Icaro | done | |
| Players moved by QuakeWorld's `pmove` | QW, QSS | partial | players who walk, in any box; the exceptions are above |
| A mod's own player physics | QSS, FTE | done | flies with a fixed friction of 4. Under `SV_RunClientCommand` flying is `PM_FLY` and noclip the spectator move, on both sides, as QSS and FTEQW predict them (`_movevars`' 17th argument says the progs has one) |
| `PlayerPostThink` once for each message from a client that moves it, after its moves | QW | done | |
| `sv_waterfriction` (1.333) | QW | done | for players moved by `pmove`, whose swimming `sv_friction` no longer changes. The drag grows with depth, so it is NetQuake's under water and two thirds of it at the surface; QuakeWorld's 4 would be three times and twice |
| Autosave (`sv_autosave`), and loading the newest save on death (`sv_autoload`) | IW | done | one timed autosave is kept for each map, as Ironwail does, and when storage is full the oldest give way to any other save, only as many as it needs (the time is kept beside each, `quake_savetime:`; an imported one has none and goes first). The page's own, made when it is hidden, is a separate slot and doesn't |
| Saves in browser storage | — | done | deflated after the first three lines (`src/platform/save_store.ts`): an Arcane Dimensions `ad_tears` save is 3.3 million characters as a file and under 200,000 stored; export and import use plain `.sav` text |
| Saves from the 2021 rerelease (version 6) | IW | done | `load <name> kex` takes no other version; a save from another game says how to switch to it, where Ironwail switches |
| `MOVETYPE_FOLLOW`, `SOLID_CORPSE`, `.customphysics`, contents from a model's skin | QSS, FTE | done | |
| `.bouncefactor` and `.bouncestop`: how much of its speed a `MOVETYPE_BOUNCE` or `MOVETYPE_BOUNCEMISSILE` entity keeps when it bounces, and the slowest bounce off a floor, in seconds of gravity | DP, FTE | done | the program declares them (`.float bouncefactor; .float bouncestop;`); 0 is id's 0.5, and 60 units a second. FTEQW has no extension name for them |
| `SOLID_PORTAL` (21): a portal's hole through the world | FTE | partial | Server traces (QuakeC `traceline`, objects' moves, stuck tests) go into the hole (`.impulse` units square, facing `.angles`) and stop at the portal. Players moved by `pmove` go through to the other side by the portal's QuakeC `camera_transform` (FTE's), which turns their `v_angle`; the client predicts it for a pair it can see ([netplay](netplay.md)), and objects don't go through; see Open issues and [QuakeC](quakec.md#portals) |
| Fixes for old physics bugs | Icaro, QSS, DP | done | most always on; two cvars, off; see Decisions |
| `sv_gameplayfix_spawnbeforethinks`, `_bouncedownslopes` | QSS | done | off by default |
| `sv_gameplayfix_elevators`: a lift nudges a player it would catch on | IW | done | on by default (2), as in Ironwail |
| A dropped client's body stays visible | id | done | sent as a dead player |
| Choosing which clients see an entity, `.customizeentityforclient` included | QSS, FTE | partial | a `viewmodelforclient` entity isn't sent to anyone, its player included |
| More than 16 players | QSS | partial | a dedicated room takes 24 and a browser's room 16 ([netplay](netplay.md#room-size)); the client can read 255 |
| Clipping against rotated brush models | QSS, FTE | missing | `checkextension` says no to `DP_SV_ROTATINGBMODEL` |
| `sv_netsort`: the nearest and largest entities first when there are too many to send | IW | missing | |
| `map_checks` | IW | missing | |
| Level titles in `maps`, `maps <gamedir>`, `maps_mod` | IW, QS | missing | the Maps menu has titles |
| `sv_nqplayerphysics`: NetQuake's movement for walking players | QSS, FTE | missing | Quakespasm-Spiked's default |
| `pm_bunnyfriction`: a moment of friction before a jump, as in NetQuake | QSS | done | always on, no cvar. A jump from the ground waits for the move's friction and acceleration, as in NetQuake; QSS does it by jumping after the move, which is later |
| `pm_slidefix`, `pm_airstep` and QuakeWorld's other `pm_*` settings | QSS, FTE | missing | `pm_bunnyspeedcap` is done |
| `sv_gameplayfix_stepdown`, `_trappedwithin`, `_multiplethinks`, `_honest_tracelines` | FTE | missing | |
| `EXT_DIMENSION_*`: layers of entities that see or touch only each other | FTE | missing | |
| Armour, ammo and shells above 255 on the HUD | QS, IW | done | the counts are sent whole since #1486 (`svc_clientdata`'s are shorts) |
| Quakespasm-Spiked's `sv.serverflags` and `spawnparm` lines in a save | QSS | missing | `svs.serverflags` is set from the QuakeC global on load instead |
| A join password, and choosing the next map in a browser's room | QW, FTE | missing | a room on the game server takes a list of maps |
| Entities from a second BSP file | FTE | missing | |

## Open issues

- A flying or swimming monster that starts inside a wall moves through solid, as in
  id's.
- Version 5 saves haven't been exchanged with QuakeSpasm or Ironwail, and the
  version 6 test uses a file written by hand, not by the rerelease. (unchecked)
- The smoke test saves through the Worker in Playwright's Firefox and WebKit too, but
  loading a save, and a large one, are tried in Chromium only. (unchecked)
- Collision is worked out in doubles, where C uses floats, so a trace that only
  just touches may differ. Nobody has measured how often.

Portals (`SOLID_PORTAL`, `src/sim/portal.ts`, `src/sim/pmove/`):

- Only players moved by `pmove` go through. Objects stop at a portal: FTE's
  `WPhys_PortalTransform`, which its `WPhys_FlyMove` calls, isn't ported into
  `svFlyMove` (`src/server/physics.ts`) or `svPushEntity` (`src/server/phys_world.ts`).
- A portal's box isn't rotated by its angles, as FTE's is: a portal with no
  brush model at an angle off the axes is clipped by its axis-aligned
  `mins`/`maxs`.
- The server's traces (`svClipMoveToEntity`) grow a portal with no brush model
  by the trace's box, as for any box; `pmove` clips portals by the origin only.
- The water step and the unstick push don't follow a portal; the next move
  crosses.
- Not tested: a pitched (floor or ceiling) portal in the server's traces, a
  trace's return out of a portal's front, `MOVE_MISSILE`'s larger box, a portal
  linked with touch triggers, and a crossing in the ground move's step-up or
  press-down, the unstick slide, or a refused exit. (unchecked)

## Decisions

Defaults:

- `sys_ticrate` is 1/60 for smoother multiplayer; id, QuakeSpasm and Ironwail
  use 0.05. Rooms use it, in a browser (the page's value) and in Deno.
- `sv_aim` is 1, which turns vertical autoaim off, as in QuakeSpasm and Ironwail.
  id's is 0.93.
- `sv_altnoclip` is 1, as in QuakeSpasm and Ironwail: noclip flies where you look.

Old physics bugs that id, QuakeSpasm and Ironwail keep, from Quake Info Pool's
list. A fix that no map or mod depends on is always on, with no cvar:

- A player who lands on a monster, a box or another player is on the ground, as in
  QuakeWorld; id's counts only a brush entity. A monster is still grounded by a brush
  alone, as in id's and QuakeWorld: gravity isn't added to one that is on the ground,
  so it would hang in the air when what it stood on walked off or died.
- `SV_FlyMove` slides along a crease by the cross product of two planes, which isn't
  a unit vector, so a player in a 135-degree corner would lose half their speed each
  frame and hang there. Icaro normalises it, as DarkPlaces does.
- A grenade that crosses the water's surface in flight splashes; id checks the water
  only after a bounce.

Two fixes change gameplay that players know and are cvars, both 0, so Quake plays
as it always did:

- `sv_gameplayfix_maxvelocitylength` limits a velocity's length, not each axis; it
  changes fast launches. The client predicts it.
- `pm_bunnyspeedcap` stops strafe-jumping from gaining speed and leaves rocket
  jumps alone.

The first acts only on NetQuake's physics, and the client predicts it: `_movevars`
carries its bit. `pmove` counts any entity as ground and normalises the crease, as
the server does, so they need no bits.

What walking players lost when they moved to `pmove`. Each could be ported back:

- `sv_nostep`;
- looking up or down slows walking (`SV_ClientThink`), and kicks and rolls of
  the view turn it;
- `SV_WallFriction`, the drag of facing a wall;
- `SV_AirAccelerate`'s rounding of the wished direction;
- `SV_CheckStuck`'s return to the last good position (`pmove` nudges the player
  out instead).

Positions travel as floats (revision 22), so the client starts a step from the
origin the server had. `nudgePosition` is QuakeWorld's: it moves a player 1/8
unit off a solid and does no rounding, which Quakespasm-Spiked's version skips
for float coordinates too. A player held by a corner's rounding but clear of it is
freed by NetQuake's `SV_TryUnstick`, which `pmGroundMove` runs when the slide and
the step up both go nowhere. Rounding every step, as it does, was tried and dropped: slow drift across
an axis was lost, and players who had stood by a wall stopped dead when they
walked along it. The comments in `src/sim/pmove/pmove_position.ts` have the cases.

Other differences:

- A door or lift rotates only if the progs asked `checkextension` about
  `DP_SV_ROTATINGBMODEL`, as in Quakespasm-Spiked. Asking is enough: Icaro's answer
  is no, because a rotated door still collides as if it weren't. id never rotates
  one, and FTEQW rotates any, except under the rerelease's progs.
- A QuakeC mistake that id answers with `Sys_Error` doesn't end a room: a `SOLID_BSP`
  entity clips by its brush model whatever its movetype, or as its box if it has no
  brush model, and one with an unknown movetype sits the frame
  out.
- In NetQuake's walk, whether a player can step up tests their own water jump
  (`FL_WATERJUMP`), as Quakespasm-Spiked does; id, QuakeSpasm and Ironwail test the
  last client that ran.
- A pusher gets its own `solid` back after a move, as in QuakeSpasm; id sets
  `SOLID_BSP`.
- A train that rises as it travels carries players who touch each other,
  whichever joined first. id's pushes each entity once, in the order of the entity
  list, and held the train for good if the one behind came first. A rotating
  brush (`svPushRotate`) still does.
- A trace that starts inside a brush entity (a corpse in a door) keeps the nearer
  thing it has hit, and only sets `trace_startsolid`, as DarkPlaces does. id's lets
  the door replace the hit, so the corpse forgot the floor and fell out of the map,
  and a shot from inside a door went through walls. A box entity (a monster, a
  player) still replaces it, as in id's: a rocket fired point-blank starts inside
  the monster's expanded box, and naming the monster is what makes a direct hit.
- Something that isn't a player and rides a door, lift or train (a grenade, an item)
  keeps `FL_ONGROUND` while the push carries it, so it doesn't fall and land again
  every frame, as in Quakespasm-Spiked. It loses it if a wall stops it while the
  mover goes on; Quakespasm-Spiked keeps it, and the thing hangs in the air. id
  clears it for every rider.
- An item or a corpse (`SOLID_TRIGGER`, `SOLID_NOT`) is tested against brush entities
  only for being stuck, as in Quakespasm-Spiked, so a player standing on the lift with
  it doesn't shrink its box to a point; id and Ironwail test it against everything.
- A trace to a position that isn't a finite number stops at its start; in id's it
  can loop for ever.
- `load` clears each entity before reading it, the world too, as Ironwail does; id
  clears only its fields. It checks the save first (it decodes, has the right
  version, a safe map name) and prints why when it refuses, leaving the game, its
  cvars and the demo loop as they were; the reference engines change those first,
  and QuakeSpasm and Ironwail end the game on a wrong version. A refused save is
  told to the Worker, which stops picking it for `sv_autoload`. It sets
  `svs.serverflags` from the save, as Quakespasm-Spiked does.
- `ClientDisconnect` runs for a player whose connection is lost, too; id and
  QuakeSpasm skip it, which leaves their body solid. With `sv_holdtime` above 0 it
  runs when the hold ends (20 or 120 s), not at the loss: see
  [netplay](netplay.md#holding-a-place).

Kept from the references: collision ignores an entity's `.scale`, and a map whose
clipnodes loop back on themselves hangs the server.
