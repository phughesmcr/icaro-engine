# Server

The server frame, entity physics and movement, player think, world collision,
and the host commands that load, save and change maps.

## In the code

- `src/server/`: `physics.ts`, `monster_move.ts`, `player.ts`, `messages.ts`,
  `server_frame.ts` (the tick, one for a listen server, a Worker and the
  dedicated room), `autosave.ts`.
- In `src/sim/`, because CSQC's entities run them too: the world queries
  (`world.ts`), `svCheckVelocity` (`check_velocity.ts`), and `sv_maxvelocity`
  and `sv_gameplayfix_maxvelocitylength` (`phys_cvars.ts`). What they call in
  the VM goes through `worldDeps`, which `src/wire/world.ts` fills.
- The server's life, also in `src/server/`: `server_init.ts` (cvars and
  commands), `spawn.ts` (a new level), `signon.ts` (a connecting client) and
  `client_drop.ts` (a leaving one, and the level change).
- What clients are sent, also in `src/server/`: `datagram.ts` (the per-frame
  messages and rate), `entity_send.ts` and `entity_delta.ts` (entities and
  players), `candidates.ts`, `pvs.ts`, `client_data.ts`, `stats.ts`,
  `csprogs_send.ts`, `signon_buffer.ts` and `precache.ts`.
- `src/server/commands/`: the server's commands (`register.ts` registers the
  ones whose whole handler is the server's) and the server halves (`sv*`) of
  those with a page half. What they need from the host, wiring puts in
  `serverCmdDeps` (`deps.ts`).
- `src/host/`: `frame.ts` (the frame) and `commands/` (the other host
  commands). A command with a part in both realms is registered as its page
  half (`host*F`), which forwards or does the client's part and reaches the
  server half through `hostServerCmds` (`commands/deps.ts`).
- Hosts: `apps/room-server/` (Deno), `apps/web/src/server_worker.ts` (the browser's local
  server), `apps/headless/host.ts`.
- Tests: `tests/server/`, `tests/host/`.

## References

`WinQuake/sv_*.c`, `world.c` and `host*.c`, with fixes and limits from
QuakeSpasm and Ironwail and physics extensions from Quakespasm-Spiked. The
server runs NetQuake physics.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Local server in a Worker | Icaro | done | #898; [design](../design/server-worker.md); PRs below |
| Autosave, and loading it on death | IW | done | #467. One `autosave/` save is kept, and it gives way to any other save when the page's storage is full (`platform/save_store.ts`) |
| `MOVETYPE_FOLLOW`, `SOLID_CORPSE`, `.customphysics`, skin contents | QSS, FTE | done | #849, #847, #858, #876 |
| Physics fix cvars (`sv_gameplayfix_spawnbeforethinks`, `_bouncedownslopes`) | QSS | done | #854 |
| Opt-in fixes for Quake Info Pool's physics bugs: `sv_gameplayfix_maxvelocitylength` (#31), `_entityground` (#73), `_creasevelocity` (#10), `pm_bunnyspeedcap` (#5), `_tosssplash` (#2) | Icaro, QSS, DP | done | #1049; all default 0; all but the last reach the client's prediction in `_movevars` arguments 14 and 15 |
| `sv_waterfriction`: QuakeWorld's water friction, default 1.333 (QW's 4 would triple NetQuake's fully under water) | QW | done | #1204 (stage 5 PR 5), stage 5 PR 6; `_movevars` argument 9, re-sent on a change; the server's pmove steps and every client's prediction use it (stage 5 PR 6). Kept apart from `sv_friction`, as in QW: `sv_friction` (and the Local game menu's Friction slider) no longer changes swimming; the owner can reverse this |
| The server moves players by pmove (`pmove_driver.ts`): a `MOVETYPE_WALK` player in the standard hull, without `.customphysics` or `.pausetime`, in a progs without `SV_PlayerPhysics` or `SV_RunClientCommand`; it undoes id1's jump writes in `PlayerPreThink`, holds the jump in `client.jumpHeld` and the water jump in `client.waterJumpTime`, and touches each solid once | QW, QSS | partial | stage 5 PR 6; the exact-match harness in `tests/server/player_test.ts` |
| A progs' player physics (`qc_overrides.ts`): `SV_RunClientCommand` per step with the `input_*` globals, `runstandardplayerphysics` (#347) for any edict (a client's water jump and lock as a pmove step's, a bot's in `teleport_time`, jump held and ladder in `.pmove_flags`), `SV_PlayerPhysics` in place of `SV_ClientThink`, and `pr_no_playerphysics`; `.customphysics` is now found on the server's progs, so it keeps a player off pmove | QSS, FTE | done | stage 5 PR 7; #347 flies by QSS's `PM_FLY` (on the server and in CSQC; its friction is `pm_flyfriction`'s default, 4, with no cvar) and has one hull for any box; tests in `tests/server/player_test.ts` |
| `sv_predict_waterdrag`: whether clients predict QuakeC's water drag (id1's `WaterMove`); `-1` (default) detects it per level, `0` never, `1` always; prediction only | Icaro | done | stage 5 PR 6; `_movevars` argument 16, sent only when on, re-sent on a change |
| `PlayerPostThink` once per `clc_move`, after its moves, as QW's `SV_PostRunCmd`; once after a fill | QW | done | #1218 (stage 5 PR 3); `svRunCmd` runs the steps (`svPhysicsClientStep`), `svRunPostThink` the rest, with the last step's `frametime` and inside antilag at the last run move's view time |
| Per-client entity visibility fields | QSS, FTE | partial | #867; a `viewmodelforclient` entity isn't drawn on its view (N25) |
| A dropped client's body stays visible (`svc_playerinfo` as a dead player) | QS, IW | done | #1044 |
| More than 16 player slots | QSS | partial | the client reads 255 (#913); the server hosts 16 |
| `-dedicated [n]` on the room server (`apps/room-server/game_server.ts`) | id, QS | done | #1080; the count is C's: 8 when missing or below 1, capped at 16 |
| Clipping against rotated brush models | QSS, FTE | missing | so `checkextension` says no to `DP_SV_ROTATINGBMODEL` |
| 2021 rerelease saves (version 6) | IW | done | #1036; `load <name> kex`; a save of another game says how to switch to it, where Ironwail switches (Icaro reloads the page) |
| `load` clears each edict before parsing it, the world too, clears and unlinks the map's edicts past the save's last one, and stops with a host error on a wrong save version | IW | done | #1050; an autoload only prints the error |
| `sv_netsort`: nearest entities first past the client's cap | IW | missing | |
| `map_checks` | IW | missing | |
| `sv_gameplayfix_elevators` | IW | done | #1082; no `map_checks` warning |
| Level titles in the `maps` command's list | IW | missing | the Maps menu takes titles from the game module |
| `maps <gamedir>` and `maps_mod` | QS | missing | |
| `sv_nqplayerphysics`, `sv_airaccelerate`, `pm_bunny*`, `pm_slidefix` | QSS, FTE | missing | id's QuakeWorld has `sv_airaccelerate` |
| `sv_gameplayfix_stepdown`, `_trappedwithin`, `_multiplethinks`, `_honest_tracelines` | FTE | missing | |
| `EXT_DIMENSION_*` visibility layers | FTE | missing | |
| Spawning entities from external BSPs | FTE | missing | |

### Local server in a Worker

Approved on 2026-12-10, and built in the order of the
[design](../design/server-worker.md)'s "PRs, each on its own": the seams (#799),
the port driver (#800), the engine hooks the Worker needs (#825), single player
in the Worker, off by default (#883), the seams rooms need (#891), rooms in the
Worker (#896) and the Worker as the default (#898). The host client first lerped
without prediction; it predicts since #941.

`reconnect` in a local game signs its own client on again to the level that is
running (`svReconnect`); in the reference engines it hangs or ends the game. On
someone else's server it joins again ([netplay](netplay.md)).
The player stays in the level as it was, and QuakeC isn't told. The signon
brings back a pause and an intermission, but not the text of a finale, a
`svc_setview` camera or what a mod sent its CSQC program once.

## Open issues

- Version 5 saves haven't been exchanged with QuakeSpasm or Ironwail, and
  saves in browser storage haven't been tried. (unchecked)
- Version 6 saves were tested with a hand-written file, not one the 2021
  rerelease wrote. (unchecked)
- The `sv_user.c` movement functions, `svMovestep`, `kill`, `pause`, `status`
  and `color` were audited from memory of the C, not against its source.
- `sv_nostep` and the water-jump fix weren't compared with the reference
  engines. (unchecked)
- Hull traces compute in doubles where C uses float, so knife-edge cases may
  differ; not measured.

## Decisions

- `sys_ticrate` defaults to 1/60; id, QuakeSpasm and Ironwail use 0.05 (#790).
- `sv_aim` defaults to 1, so vertical autoaim is off, as in QuakeSpasm and
  Ironwail (D2, #806).
- `sv_altnoclip` defaults to 0; QuakeSpasm and Ironwail use 1.
- The `sv_gameplayfix_maxvelocitylength`, `_entityground`, `_creasevelocity`
  and `_tosssplash` cvars and `pm_bunnyspeedcap` fix bugs from Quake Info
  Pool's list that id, QuakeSpasm and Ironwail keep. They default to 0,
  Quake's own behaviour, so Quake content plays as it ever did.
  `_creasevelocity`: `SV_FlyMove` slid along a crease with the cross product
  of two planes, which isn't a unit vector, so a player in a 135 degree corner
  kept sin² of 135° = half its velocity each frame and hung there; DarkPlaces
  normalises it. A dead stop on a third plane is unchanged. `pm_bunnyspeedcap`
  is Quakespasm-Spiked's (and FTEQW's) cvar for QuakeWorld movement: in the
  air, acceleration can't take the horizontal speed above `sv_maxspeed` times
  it (or above what it was), so strafe-jumping stops gaining and rocket jumps
  stay. `_tosssplash`: `SV_Physics_Toss` checked the water only after a
  bounce, so a grenade that crossed the waterline in flight made no splash;
  not for flying entities (rockets, nails).
  The movement ones go to the client in `_movevars` arguments 14 (the mask)
  and 15 (`pm_bunnyspeedcap`), only when one is on. Since stage 5 PR 6 a
  walking player moves by pmove on both sides: `_maxvelocitylength` and
  `pm_bunnyspeedcap` act there too; `_creasevelocity` and `_entityground`
  act on NetQuake's physics only (noclip, fly, and players pmove doesn't
  move), as pmove slides along a crease and stands on boxes on its own.
- Walking players lost these NetQuake movement details when the server moved
  them to pmove (stage 5 PR 6), each reversible by porting it to pmove: the
  move slowed by a third of the pitch (`SV_ClientThink`), `SV_WallFriction`,
  `punchangle` and `V_CalcRoll` turning the move angles,
  `SV_AirAccelerate`'s renormalised wish velocity (pmove's
  `PM_AirAccelerate`), `SV_CheckStuck`'s step back to `.oldorigin`
  (pmove nudges out instead), and id1's `CheckWaterJump` probe (pmove's
  own water jump). Each was tested against the client's NetQuake arm in
  `prediction_nq_test.ts`, which went with them.
- pmove's walk moves a step that starts still and stuck (in a solid, or
  blocked a unit along the command's direction) from the origin rounded to the
  wire's 1/8 unit, as Quakespasm-Spiked's `PM_NudgePosition` does every step.
  A blocked step keeps the rounding only if its walk gets more than 1/16
  further from there than from where it stood, so a player held into a plain
  wall isn't moved (not even along it, onto the grid, which at `lq_e1m1`'s
  x 960 is flush with the wall across), and the height is rounded up, never
  onto a floor.
  QW's own rounding is overwritten before it is used. Without the rounding, a
  player that moves left 0.001 inside a wall corner's extent, walking into
  the wall, stopped there for good, as on `lq_e1m2` by door 12, while the
  client walked on from the rounded origin. NetQuake's `SV_TryUnstick` freed
  it before stage 5 PR 6. Moving steps don't round: rounding each step loses
  motion under 1/16 unit on an axis per step (a heading 1 degree off an axis
  walked straight at 7 ms steps). Nor do still steps that aren't stuck:
  rounding those (#1270) set a player who had stood by a wall flush against
  it and the floor, and they stopped dead walking along it (`lq_e1m1` by the
  start, x 1032). NetQuake's fly arm doesn't round, as its server doesn't.
- A pusher rotates only when the progs asked `checkextension` for
  `DP_SV_ROTATINGBMODEL`, as in Quakespasm-Spiked (D9, #806). id never rotates
  one; FTEQW rotates any, except under the rerelease's progs.
- One QuakeC mistake doesn't end a room where id calls `Sys_Error`: any
  movetype clips with brush hulls, a `SOLID_BSP` without a brush model clips
  as its box, and an entity with an unknown movetype sits out the frame.
- `svWalkMove` tests the walker's own water jump, as Quakespasm-Spiked does;
  id tests the last client that ran.
- `svPushMove` restores the pusher's own `solid`; id sets `SOLID_BSP`.
- A hull trace with a non-finite end stops at its start instead of looping
  forever (#778).
- Collision and PVS ignore an entity's `.scale`, as in the references.
- As in the references: clipnode children aren't checked for range or cycles,
  so a cyclic hull hangs, and the physics loop fixes the entity count before it
  runs.

## Design notes

[server-worker](../design/server-worker.md);
[engine-interfaces](../design/engine-interfaces.md) §6 (the `ServerContext`).
