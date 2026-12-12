# Stage 5: one pmove, one protocol

The server and the client run different player movement. The wire still has
four protocol numbers. This stage makes the server call the same movement the
client predicts, and leaves `PROTOCOL_ICARO` as the only protocol a peer can
speak. Mods and maps still load. The feel may change. Exact Quake movement is
not a goal.

## The problem

`playerMove` (`src/core/client/pmove.ts:2453`) is client-only. When
`pmove.nqphysics` is set it runs `pmNQPlayerMove`, a client-side copy of one
NetQuake player frame (`src/core/client/pmove.ts:1798-1816`). The server does
not call it. A player on the server goes through `svPhysicsClient`
(`src/core/server/sv_phys.ts:1222`), which runs QuakeC `PlayerPreThink` and
then `svWalkMove` (`src/core/server/sv_phys.ts:1207`), which is `nqWalkMove`
in `src/core/common/nq_phys.ts`.

The comment at `pmove.ts:1798` already says the two must agree, and lists what
still cannot match. Two drivers means a prediction error whenever they drift.

On the wire, `clParseServerInfo` (`src/core/client/cl_parse.ts:702`) accepts
NetQuake 15, FitzQuake 666, RMQ 999 and `PROTOCOL_ICARO` (1015). The server
already only sends 1015 (`src/core/progs/pr_edict.ts:953`, and `svProtocolF`
at `src/core/server/sv_main.ts:366-391` says a request for 15, 666 or 999
changes nothing). The client still has a reader for each.

## References

FTE, read from
`https://raw.githubusercontent.com/fte-team/fteqw/master/engine/server/sv_user.c`
(10067 lines, fetched for this note):

- `sv_nqplayerphysics` (`sv_user.c:92`) chooses NQ-style player physics, which
  disables prediction, or a value of 2 which does not block prediction.
  `SV_PMTypeForClient` (`sv_user.c:7291`) returns `PM_NONE` when that cvar is
  set and is not 2 (`sv_user.c:7318-7319`), so the client lerps instead of
  predicting.
- When prediction is on, `SV_RunCmd` (`sv_user.c:7394`) fills a `pmove` from
  the edict and calls `PM_PlayerMove` (`sv_user.c:7818`). The same function
  copies `pm_bunnyspeedcap`, `pm_ktjump`, `pm_slidefix`, `pm_airstep`,
  `pm_pground`, `pm_stepdown`, `pm_walljump`, `pm_slidyslopes`,
  `pm_bunnyfriction`, `pm_autobunny`, `pm_watersinkspeed`, `pm_flyfriction`
  and `pm_edgefriction` into `movevars` (`sv_user.c:7772-7784`).
- At spawn, if the progs define `SV_RunClientCommand` or `SV_PlayerPhysics`,
  FTE treats the mod as owning physics and stays quiet
  (`sv_user.c:2187-2191`).

QuakeSpasm-Spiked, read from
`https://raw.githubusercontent.com/Shpoike/Quakespasm/qsrebase/Quake/pmove.c`
and `Quake/cl_main.c` (the default branch is `qsrebase`; there is no
`cl_pred.c` in that tree):

- `CL_LerpEntity` (`cl_main.c:493`) predicts the view entity when
  `ent->netstate.pmovetype` is set, `cl_nopred` is off, and the signon is
  complete (`cl_main.c:500`). It replays `cl.movecmds` through `PM_PlayerMove`
  (`cl_main.c:573-584`).
- `PM_PlayerMove` (`pmove.c:1265`) returns immediately for `PM_NONE` and
  `PM_FREEZE` after categorising the position (`pmove.c:1273-1276`).
- Waterjump is the NQ order problem: NQ checks the jump in pre-think and sets
  `waterlevel` afterwards, so the player can still jump from a spot that
  should already be too deep. `PM_CheckWaterJump` works around that by
  probing again two units up (`pmove.c:1031-1036`). `PM_NudgePosition` nudges
  harder upward to match NQ step-ups (`pmove.c:1147-1148`).

Icaro's own copy of that NQ frame is `pmNQPlayerMove`, and the list of what
it still cannot match is the comment on `pmNQPlayerMove` (`pmove.ts`, the
block that starts at 1798 and the notes from 2285).

## One movement function

The server calls `playerMove` for a connected player. `svPhysicsClient` stops
calling `svWalkMove` for `MOVETYPE_WALK`. Monsters, pushers, toss and fly
keep `nq_phys.ts`. Only the player shares the client's function.

`pmove.nqphysics` stays the mode inside `playerMove` (`pmove.ts:2457`). The
server sets it. QuakeWorld-style movement is what a later cvar can select,
the way FTE's `sv_nqplayerphysics` selects, but the default for an NQ progs
is the NQ path so existing mods keep a walk that is the same function on
both sides. The feel may still change where today's two copies disagree.
That disagreement is the bug this removes.

What has to stay true for an NQ mod:

- **PlayerPreThink and PlayerPostThink.** `svPhysicsClient` calls
  `PlayerPreThink` before the move (`sv_phys.ts:1239`) and `PlayerPostThink`
  after it (the same function, later in the body). `pmNQPlayerMove` already
  models id1's `PlayerPreThink` (water move, water jump, jump) in TypeScript
  (`pmove.ts:1808`). A mod whose `PlayerPreThink` is not id1's still has to
  run as QuakeC on the server. The client cannot run that QuakeC. Prediction
  for such a mod is FTE's choice: either accept the error, or set the
  equivalent of `PM_NONE` and lerp. The design is: the server always runs
  the real `PlayerPreThink` (`sv_phys.ts:1239`) and `PlayerPostThink`
  (`sv_phys.ts:1324`). The client predicts with the id1 model when the
  loaded progs CRC equals the game's `headerCrc` (`src/games/icaro/game.ts:42`
  sets that to `PROGHEADER_CRC`), and lerps otherwise. That comparison does
  not exist yet.
- **SV_WalkMove side effects.** `nqWalkMove` tells the host, through
  `NqMover`, about impacts, leaving the ground, stepping and landing
  (`nq_phys.ts:60-79`). Those call `touch` and set `FL_ONGROUND`. The shared
  `playerMove` has to report the same events, or a mod that damages on a
  landing or opens a door with a touch never sees them. The server applies
  the events to the edict. The client applies them only to the predicted
  player, which is what prediction already does.
- **Water and ladders.** Water level is computed before the walk on the
  server (`sv_phys.ts`, `svCheckWater`, the block that ends at 1200) and
  inside `pmNQPlayerMove` on the client. One function means one place.
  Ladders are a `pmove` concern (QSS `PM_LadderMove` in `pmove.c:608`).
  Icaro's NQ path has to grow the same ladder test or mods that use
  `MOVETYPE_WALK` on a ladder trigger will not predict. That is part of
  this stage, not a new movement mode.
- **Teleport.** `playerMove` already decays `pmove.teleporttime`
  (`pmove.ts:2459-2465`). A teleport that sets origin across a distance the
  predictor treats as a normal move will rubber-band. The server marks the
  player teleported for one frame (the existing teleport flag on the
  entity). The client, on that flag, snaps `pmove.origin` and does not
  replay the command that crossed the teleport. QSS does the large-delta
  case for other entities in `CL_LerpEntity` (`cl_main.c:609`). The player
  uses the same rule.

`nq_phys.ts` stays for everything that is not the player. Deleting it is
not this stage.

## One protocol

`PROTOCOL_ICARO` is 1015 (`src/core/common/protocol_defs.ts:49`). 15, 666 and
999 are `PROTOCOL_VERSION`, `PROTOCOL_FITZQUAKE` and `PROTOCOL_RMQ`
(`protocol_defs.ts:11`, `104`, `105`).

What goes:

- In `clParseServerInfo`, the acceptance of 15, 666 and 999
  (`cl_parse.ts:716-717`, the `PROTOCOL_RMQ` flag read at `759-768`, and the
  reader table `clFindReader` selects for those numbers). A server that
  sends one of them is a hard error, the same as an unknown version
  (`cl_parse.ts:740`).
- FTE extension words (`PROTOCOL_FTE_PEXT1` / `PEXT2`, `cl_parse.ts:723-736`)
  go with them. Icaro does not need a second extension channel once 1015 is
  the only hello.
- `svProtocolF` (`sv_main.ts:375-391`) stops listing 15, 666 and 999 as
  legal. The command can stay, so old configs do not print "Unknown
  command", and it always reports 1015.
- The server send path that still branches on those numbers. The server
  already writes `PROTOCOL_ICARO` (`sv_main.ts:477`). Branches left in
  `sv_send.ts`, `pr_cmds.ts` and `sv_main.ts` that format a 15/666/999
  datagram are deleted, not kept behind a flag.

What `PROTOCOL_ICARO` needs added, if the NQ and QW movement modes must be
visible to the client: one byte in the hello (`cl_parse.ts`, the
`PROTOCOL_ICARO` arm at 769) naming which movement the server is running.
The client sets `pmove.nqphysics` from that byte instead of guessing. If
the only movement is the NQ path, the byte is unnecessary and should not
be added.

Demos: `Client.protocol` is "PROTOCOL_VERSION (demos) or PROTOCOL_ICARO"
(`src/core/client/client.ts:379`). Attract demos are protocol 15
(`cl_parse.ts:716-717`). Dropping 15 means those demos do not play unless
they are rewritten to 1015 or a demo-only reader remains. The design is a
demo-only reader, not a network protocol: it parses a 15 demo and never
accepts 15 from a socket. Playback of 666 and 999 demos is dropped. There
is no commitment to other engines' demo files.

Tests that go: the cases in `tests/games/shared/protocol_icaro_test.js` that
parse `PROTOCOL_VERSION`, `PROTOCOL_FITZQUAKE` and `PROTOCOL_RMQ` (the block
from the `clSetProtocol(PROTOCOL_VERSION, 0)` assertion around line 364
through the Fitz and RMQ baseline tests around 656-892). Tests of 1015
stay. `tools/tests/netplay_metrics_test.js:17` mentions protocol 15's axe
byte and has to move to the 1015 layout.

## PRs and gates

1. Server calls `playerMove` for the player. Gate: the content sweep
   (`docs/wiki/games.md`) on id1-compatible maps, and a prediction test that
   the client's origin matches the server's after a scripted walk, jump,
   water crossing and teleport. `deno task netplay` against
   `docs/netplay-baseline-2026-12.md`. Behaviour change, so bench checksums
   may move and the PR says which.
2. Ladder and water-jump parity inside that one function, using the QSS
   probe (`pmove.c:1031`) only if a mod map shows the framerate bug. Same
   gates.
3. Delete 15/666/999 from the socket path. Keep the demo-only 15 reader.
   Gate: `protocol_icaro_test.js` updated as above, demo playback of the
   attract demo, and `deno task ci`.

## Open questions

- Is the id1 CRC the right switch for "predict" versus "lerp", or should a
  mod opt in by defining nothing named `SV_PlayerPhysics`, as FTE does
  (`sv_user.c:2189-2190`)?
- Does the hello gain a movement-mode byte, or is NQ movement the only one
  until someone asks for QuakeWorld movement?
- Are 666 and 999 demos in anyone's tree, or only the protocol-15 attract
  demo?
