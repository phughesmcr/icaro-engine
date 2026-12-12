# Stage 5: one pmove, playback-only old demos

The server and the client run different player movement. The client still
accepts four protocol numbers on any stream. This stage makes a connected
player's move the QuakeWorld `playerMove` on both sides, and leaves
`PROTOCOL_ICARO` as the only protocol the server and the wire speak. A
playback-only reader keeps id's attract demos. Mods and maps still load.
The feel may change. Exact Quake movement is not a goal.

Decided 2026-12-12:

- QuakeWorld `pmove` on the server for every mod, shared with client
  prediction. A progs that defines `SV_PlayerPhysics` or
  `SV_RunClientCommand` keeps that function as its physics.
- Protocols 15, 666 and 999 stay as a playback-only reader, so id's attract
  loop still plays. The server and the wire never speak them. Recording
  writes the Icaro protocol only.

## The problem

`playerMove` (`src/core/client/pmove.ts:2453`) is client-only. When
`pmove.nqphysics` is set it runs `pmNQPlayerMove`
(`src/core/client/pmove.ts:2298`), a client-side copy of one NetQuake player
frame. The server does not call it. A player on the server goes through
`svRunCmd` (`src/core/server/sv_user.ts:768`), which calls `svClientThink`
(`src/core/server/sv_user.ts:526`) and then `svPhysicsClient`
(`src/core/server/sv_phys.ts:1222`). `svPhysicsClient` runs QuakeC
`PlayerPreThink` (`sv_phys.ts:1239`) and, for `MOVETYPE_WALK`, `svWalkMove`
(`sv_phys.ts:1207`), which is `nqWalkMove`.

`nqWalkMove` is already one function. `NqMover` (`src/core/common/nq_phys.ts:38`)
is the hook, and both sides pass a module-level object:
`PM_NQ_MOVER` (`pmove.ts:2205-2249`) and `SV_MOVER` (`sv_phys.ts:509-575`).
What differs is the driver around it. `pmNQPlayerMove` also models id1's
`PlayerPreThink` (water drag, water jump, jump) in TypeScript
(`pmove.ts:2342-2360`). Calling that path and the real QuakeC
`PlayerPreThink` would apply the jump and the water damping twice.

On the wire, `clParseServerInfo` (`src/core/client/cl_parse.ts:702`) accepts
NetQuake 15, FitzQuake 666, RMQ 999 and `PROTOCOL_ICARO` (1015). The reader
is `clFindReader` (`cl_parse.ts:3540-3552`). The server already writes only
1015 (`src/core/server/sv_main.ts:477`). `svProtocolF`
(`sv_main.ts:375-391`) accepts 15, 666 and 999 and then changes nothing.

## References

FTEQW `engine/server/sv_user.c`, read from
`https://raw.githubusercontent.com/fte-team/fteqw/master/engine/server/sv_user.c`
(10067 lines):

- `sv_nqplayerphysics` defaults to the string `"auto"` and aliases
  `sv_nomsec` (`sv_user.c:92`). `SV_NQPhysicsUpdate` (`sv_user.c:37-56`) is
  what turns that string into a mode. A progs with `SV_RunClientCommand`
  gets `ival` 0 (QuakeWorld physics). A progs with `SV_PlayerPhysics` gets
  `ival` 1 (NetQuake). A plain progs gets `ival` 0 when `progstype` is
  QuakeWorld or when the server is not dedicated and has more than one
  client slot (`!isDedicated && sv.allocated_client_slots > 1`), and
  `ival` 1 otherwise. The comment on line 52 says "dedicated"; the condition
  is `!isDedicated`.
- That auto mode is FTE's, not ours. Ours is QuakeWorld `playerMove` for
  every mod, and the two functions below are the only overrides.
- The block at `sv_user.c:2187-2194` is a spawn-time warning. It does not
  choose the mode.
- `SV_PlayerPhysicsQC` returns before the pmove, from `SV_RunCmd`
  (`sv_user.c:7647-7653`) and from `SV_ClientThink` (`sv_user.c:9993-9998`).
  `SV_RunClientCommand` is only looked up in this file (`sv_user.c:45` and
  `2189`). It is not called here.
- For a progs that is not QuakeWorld, `SV_RunCmd` maps `teleport_time` onto
  `pmove.waterjumptime` (`sv_user.c:7685-7686`), runs `PlayerPreThink`, and
  if `velocity[2]` is 225 while `teleport_time` is still in the future it
  puts the pre-think vertical velocity back (`sv_user.c:7702-7705`). A jump
  that cleared `FL_JUMPRELEASED` subtracts 270 (`sv_user.c:7709-7710`).
  After the move it writes `waterlevel` (`sv_user.c:7854`) and
  `FL_ONGROUND` (`sv_user.c:7871-7877`). `PlayerPostThink` is
  `SV_PostRunCmd` (`sv_user.c:8026`), which the packet path calls once
  after one or more `SV_RunCmd` calls (`sv_user.c:8648-8651`). A command
  longer than 50 ms is two recursive `SV_RunCmd` calls (`sv_user.c:7483-7491`)
  and does not itself call `SV_PostRunCmd`.

QuakeSpasm-Spiked, read from
`https://raw.githubusercontent.com/Shpoike/Quakespasm/qsrebase/Quake/sv_user.c`,
`Quake/sv_main.c` and `Quake/pmove.c` (branch `qsrebase`):

- `sv_nqplayerphysics` is declared at `sv_user.c:46` with default `"1"`.
- `SV_ReadClientMove` sets `host_client->usingpmove` at `sv_user.c:562`:
  true when the progs defines `SV_RunClientCommand`, or when the cvar value
  is 0 and (its string is non-empty or `deathmatch` is set).
- On that path it copies `velocity` aside (`sv_user.c:600`), runs
  `PlayerPreThink` (`sv_user.c:602`), and if `SV_RunClientCommand` is
  absent copies the saved velocity back (`sv_user.c:603-610`). The comment
  there names id1's `PlayerJump`, `WaterMove` and `CheckWaterJump` as the
  writes being undone. It then runs `SV_RunThink` (`sv_user.c:613`).
  `SV_RunClientCommand`, when defined, is the move (`sv_user.c:616-619`);
  otherwise `PF_sv_pmove` (`sv_user.c:624`). `PlayerPostThink` follows
  (`sv_user.c:628`).
- `sv_main.c:1321` stores `ent->v.movetype` into `state.pmovetype` when
  `client->usingpmove` is set, and stores 0 otherwise (`sv_main.c:1323`),
  so the client is told whether prediction is available.
- `PM_CheckWaterJump` (`pmove.c:999`) probes again two units up
  (`pmove.c:1031-1036`) because NetQuake checks the jump in pre-think and
  sets `waterlevel` afterwards.

This note takes QSS's save and restore (`sv_user.c:600-610`), not FTE's
225 and −270 special cases (`sv_user.c:7702-7710`). The server runs the
real `PlayerPreThink` once and then QuakeWorld `playerMove`, which has its
own jump and water move (`pmove.ts:2492-2504`). Restoring velocity means
id1's pre-think writes are not applied again inside `playerMove`. FTE's
two constants only undo those two id1 results and still let any other
pre-think velocity write through.

## One driver

`nqWalkMove` stays the traced move for anything that is not a client with
a usercmd. The new work is one driver for a client whose moves already run
as they arrive (`client.runsMoves`, set in `svRunCmd`'s caller at
`sv_user.ts:874`).

For that client, each step `svRunCmd` already runs (`sv_user.ts:798-801`)
does this, and does not also call `svPhysicsClient`:

1. Apply the command, as `svApplyMove` does today.
2. Save `velocity`.
3. Run QuakeC `PlayerPreThink` once.
4. If the progs defines `SV_RunClientCommand` or `SV_PlayerPhysics`, run
   that function and skip `playerMove`. Velocity is left as the pre-think
   wrote it. This is the override, not FTE's `"auto"` matrix.
5. Otherwise copy the saved velocity back, run the player's `svRunThink`
   (`sv_phys.ts:430`), fill `pmove` from the edict and the command with
   `nqphysics` clear, and call `playerMove`.
6. Write origin and velocity back. Set `FL_ONGROUND` and `waterlevel` from
   the move before `PlayerPostThink`, as FTE does at `sv_user.c:7854` and
   `7871-7877`.
7. Run `PlayerPostThink` once for this step.

`svRunCmd` can split one command into several steps. Post-think stays once
per step, which is what `svPhysicsClient` does today. FTE's packet path
can run several `SV_RunCmd` calls and one `SV_PostRunCmd`
(`sv_user.c:8628-8651`). We do not copy that.

`customphysics` still wins, as `svRunCustomPhysics` (`sv_phys.ts:463`)
already does inside `svPhysicsClient` (`sv_phys.ts:1245`).

The hello carries the mode. `svSendServerinfo` (`sv_main.ts:457`) writes
`PROTOCOL_ICARO` and `ICARO_REVISION` (`sv_main.ts:477-481`). One new byte
follows the revision: predict with QuakeWorld `playerMove`, or lerp because
the progs defines one of the two functions. That byte changes the hello, so
it is a new `ICARO_REVISION` (`src/core/common/protocol_defs.ts:78`). An old
client already fails the revision check (`cl_parse.ts:599-603`). The client
sets prediction from that byte. It does not infer the mode.

A `headerCrc` mismatch is a hard error while the server progs load
(`src/core/progs/pr_edict.ts:896-899`). `PROGHEADER_CRC` is 5927
(`src/core/server/progdefs.ts:6`), and both games set it
(`src/games/quake/game.ts:65`, `src/games/icaro/game.ts:42`). The client
never sees the server's progs. The CRC cannot choose predict or lerp.

What the driver uses that is already there:

- The ladder test. The server has `ladderAhead` (`sv_phys.ts:1128`), called
  from `svCheckWater` for a client (`sv_phys.ts:1179`). The client has
  `ladderAheadOfPlayer` (`pmove.ts:2127`). The driver calls those. It does
  not add a second test.
- Teleport. Revision 9 already numbers a view turn: `svc_icaro_teleport`
  (`protocol_defs.ts:470`), `sv_teleport.ts`, and `clTeleportNote`
  (`src/core/client/cl_pred.ts:2239`). The predictor snaps on that turn.
  The driver does not add a teleport flag.
- Water jump. QuakeWorld `playerMove` already calls `checkWaterJump`
  (`pmove.ts:2484-2486`). The QSS two-unit probe (`pmove.c:1031-1036`) is
  not a new mode. It is adopted only if a map shows the framerate bug.

Two cases have no usercmd, so they do not call `playerMove`:

- A client with `runsMoves` false still goes through `svPhysicsClient`
  from `svPhysics` (`sv_phys.ts:1653-1654`). That includes the player
  before its first move of the level (`sv_main.ts:469`).
- A `MOVETYPE_WALK` entity that is not a client (a QuakeC walker bot)
  stays on `svWalkMove` (`sv_phys.ts:1676-1687`), including its own
  `svRunThink`.

Those two keep `SV_MOVER`, so their touch functions still run from
`nqWalkMove`. A predicting player's touches are `playerMove`'s `numtouch`
(`pmove.ts:2449-2450`) applied with `svImpact` (`sv_phys.ts:482`) on the
server. The client applies them only to the predicted player.

`nq_phys.ts` stays. Deleting it is not this stage.

## Old demos, playback only

`PROTOCOL_VERSION` is 15, `PROTOCOL_FITZQUAKE` is 666, `PROTOCOL_RMQ` is
999 (`protocol_defs.ts:11`, `104`, `105`). `PROTOCOL_ICARO` is 1015
(`protocol_defs.ts:49`).

The playback reader for 15, 666 and 999 moves to `client/demo/` (the
freeze layout's `client/net/` is the other place it may land; this note
uses `client/demo/` so a demo parser is not a transport). `clFindReader`
on a socket returns only the Icaro reader. A 15, 666 or 999 hello on a
socket is the hard error `clParseServerInfo` already uses for an unknown
version (`cl_parse.ts:739-742`). The demo reader keeps the three readers
that exist today (`cl_parse.ts:3454-3484`) and the FTE extension words it
needs to parse a demo that starts with them (`cl_parse.ts:723-736`). The
socket parser does not.

The server does not grow a 15/666/999 send path. There is no branch in
`sv_send.ts` or `pr_cmds.ts` that formats those protocols. The Fitz
comments in `sv_send.ts:242` and `sv_send.ts:265` are the large-entity
sound fields Icaro always writes. The live protocol gates are
`prExtensionGateOpen` (`src/core/progs/pr_builtins.ts:636-639`): gate 2 is
`protocol !== PROTOCOL_VERSION`, gate 3 is `protocol === PROTOCOL_RMQ` or
`PROTOCOL_ICARO`. On the server the protocol is 1015, so both stay open.
A demo playback may still set the client VM's protocol to 15, 666 or 999,
and those gates stay for that.

`svProtocolF` stays, so an old config does not print "Unknown command".
It always reports 1015. It stops listing 15, 666 and 999 as values that
would have been legal.

Recording writes `PROTOCOL_ICARO` only. `Client.protocol`
(`src/core/client/client.ts:379`) is the demo's number while a demo plays
and 1015 otherwise. A recorded demo is 1015. TypeScript game messages
(stage 7) ride that protocol. A 15, 666 or 999 playback does not carry
them.

`base/` has no `.dem`. The playback gate is id1's attract demos with
registered data present locally, or the LibreQuake `demo1.dem` (protocol
15) and `demo3.dem` (protocol 999) that
`tests/games/shared/protocol_icaro_test.js` already parses (`1691-1700`)
when its test data is mounted. Neither file is added to the repo. The
only `.dem` in the tree today is `tests/core/client/fixtures/qss_midmap.dem`.

Eleven test files import `PROTOCOL_VERSION`, `PROTOCOL_FITZQUAKE` or
`PROTOCOL_RMQ`. That matches the review count. They are:

- `tests/games/shared/protocol_icaro_test.js`
- `tests/core/progs/qc_extension_builtins_test.js`
- `tests/core/client/csqc_test.js`
- `tests/core/client/cl_parse_test.js`
- `tests/core/client/cl_demo_test.js`
- `tests/core/client/cl_csqc_skel_test.js`
- `tests/core/client/cl_csqc_poly_test.js`
- `tests/core/client/cl_csqc_input_test.js`
- `tests/core/client/cl_csqc_fx_test.js`
- `tests/core/client/cl_csqc_ents_test.js`
- `tests/core/client/cl_csqc_delta_test.js`

Socket cases in those files reject 15, 666 and 999. Demo cases keep
parsing them through the playback reader. `tools/tests/netplay_metrics_test.js:17`
is a comment about the axe byte, not a protocol reader.
`tests/core/client/cl_fte_test.js` and `cl_fte_demo_test.js` mention 666
and 999 in comments only. `tests/core/server/sv_main_test.js` checks the
`sv_protocol` usage string. Those three are not part of the eleven.

## PRs and gates

1. The shared driver above, for clients with a usercmd. Bots and
   `runsMoves === false` stay on `svWalkMove`. The hello byte and the
   revision bump go in the same PR, because the client has to know which
   function the server ran. Gate: the content sweep (`docs/wiki/games.md`)
   on id1-compatible maps, and a prediction test that the client's origin
   matches the server's after a scripted walk, jump, water crossing and
   teleport. `deno task netplay` against
   `docs/netplay-baseline-2026-12.md`. This is a behaviour change. The PR
   records how the bench checksums moved.
2. Move the 15/666/999 readers to `client/demo/` and refuse those numbers
   on a socket. Recording stays 1015. Gate: the eleven test files above,
   playback of id1's attract demo or the LibreQuake demos named above
   (data outside git; no demo file added), and `deno task ci`. Server
   movement checksums do not move if the server still only sends 1015.

## Open questions

- Post-think is once per step, as above. FTE can run it once after several
  commands (`sv_user.c:8648-8651`). Should it be once per packet instead?
