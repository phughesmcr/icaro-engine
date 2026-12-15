# Stage 5: one pmove, playback-only old demos

The server and the client run different player movement, and the client still
accepts four protocol numbers on any stream. This stage makes a connected
player's move the QuakeWorld `playerMove` on both sides, and leaves
`PROTOCOL_ICARO` as the only protocol the server and the wire speak. A
playback-only reader keeps id's attract demos. Mods and maps still load. The
feel may change; exact Quake movement is not a goal.

Decided 2026-12-12:

- QuakeWorld `pmove` on the server for every mod, shared with client
  prediction. Mods that define `SV_PlayerPhysics` or `SV_RunClientCommand`
  keep their own physics, as in FTEQW.
- Protocols 15, 666 and 999 stay as a playback-only reader, so id's attract
  loop still plays. The server and the wire never speak them. Recording writes
  the Icaro protocol only.

Decided 2026-12-13:

- After `PlayerPreThink`, only id1's two jump writes are undone, as FTEQW
  does, and each only when the values show it happened. Its other velocity
  writes stay.
- A teleporter's "no backing up" lock works on a pmove step.
- `PlayerPostThink` runs once per packet, as in QuakeWorld.
- The movement mode is a per-frame flag, not a hello byte.
- `pr_no_playerphysics` can switch `SV_PlayerPhysics` off.
- A resized (crouching) player is not predicted, for now.
- The client predicts id1's QuakeC water drag. The server detects it, and a
  cvar can force it on or off.
- `sv_waterfriction` defaults to `1.333`; a play test judges the difference at
  waist depth.

Decided 2026-12-14 ([details](#owner-decisions-2026-12-14)):

- PRs 1, 5 and 9 start before stage 4 finishes; 3, 4, 6 and 7 wait for it.
- Single player predicts, deferred from PR 6 to a PR of its own (see decision 2), which has landed.
- Behaviour PRs before stage 4 PR 8 sweep in thread and smoke both ways.

## Today

This repo's line numbers are at `dev` `d014147` (2026-12-14).

`playerMove` (`src/sim/pmove/pmove.ts:2615`) is client-only. With
`pmove.nqphysics` set it runs `pmNQPlayerMove` (`pmove.ts:2295`), a
client-side copy of one NetQuake player frame that models id1's
`PlayerPreThink` in TypeScript (`pmove.ts:2338-2357`, `pmNQPlayerMove`). The
cvar `cl_nqpmove` (`src/client/predict/prediction.ts:107`, default `"1"`) picks it.

The server runs each command through `svRunCmd`
(`src/server/player.ts:788`): `svApplyMove`, then per step
`svClientThink` (`player.ts:546`) and `svPhysicsClient`
(`src/server/physics.ts:1244`). Neither calls `playerMove`, and the
server looks up neither override function.

Both sides already share `nqWalkMove` behind `NqMover`
(`src/sim/nq_phys.ts:45`).

So moving the server to `playerMove` and leaving the client alone would make
the default client (`cl_nqpmove 1`) mispredict every move. Server and client
change in one PR.

## References

Read at these commits; line numbers are theirs.

| Source                                                                                 | Commit    |
| -------------------------------------------------------------------------------------- | --------- |
| id-Software/Quake (`QW/server/`, `QW/client/pmove.c`, `qw-qc/`, `WinQuake/sv_user.c`) | `bf4ac42` |
| Shpoike/Quakespasm `qsrebase` (`Quake/sv_user.c`, `pr_ext.c`, `pmove.c`, `sv_main.c`) | `4c0c55f` |
| fte-team/fteqw (`engine/server/sv_user.c`, `pr_cmds.c`)                                | `f09ac7c` |
| id-Software/quake-rerelease-qc (`quakec/client.qc`, id1's NetQuake QuakeC)            | `634eefa` |

What each does:

- **QW** `SV_RunCmd` halves commands over 50 ms (`sv_user.c:1380`), runs
  `PlayerPreThink` and the think (`1423-1425`), loads `waterjumptime` from
  `teleport_time` and `oldbuttons` from the client (`1434-1439`), builds
  physents with `AddLinksToPmove` (`1450`, defined at `1238`), then links with
  triggers and calls each touched entity's `touch` once per packet
  (`1497-1509`).
- **QSS** predicts for a progs with `SV_RunClientCommand`, or with
  `sv_nqplayerphysics` 0 (`sv_user.c:562`; the default is `"1"`, line 46). It
  saves `velocity`, runs `PlayerPreThink`, restores it when there is no
  `SV_RunClientCommand` (`600-610`), runs the think (`613`), then
  `SV_RunClientCommand` (`616-619`) or `PF_sv_pmove` (`624`), then
  `PlayerPostThink` (`628`). `SV_Physics_Client` skips such a client
  (`sv_phys.c:1205`). `PF_both_pmove` maps `teleport_time` to
  `waterjumptime` and `.pmove_flags` to jump-held and ladder
  (`pr_ext.c:1909-1911`, written back at `1943` and `1973-1975`). The client is told the movetype per
  frame, or 0 for no prediction (`sv_main.c:1320-1323`).
- **FTEQW** `SV_NQPhysicsUpdate` (`sv_user.c:37-56`) turns
  `sv_nqplayerphysics` `"auto"` into a mode: a progs with
  `SV_RunClientCommand` gets QW physics and prediction, one with
  `SV_PlayerPhysics` gets NetQuake physics, a plain one depends on the game
  type and player count. We take the two function rules and not the rest.
  - `SV_RunClientCommand` **is** called: from `SV_RunFullQCMovement`
    (`pr_cmds.c:10455`, called at `sv_user.c:7474`), after `PlayerPreThink`
    and the player's think.
  - `SV_PlayerPhysics` replaces only `SV_ClientThink`
    (`sv_user.c:9993-9998`). The rest of NetQuake's client physics still
    moves the player (`7647-7653`). Such clients are not independent
    (`8294`), so nothing predicts them.
  - `pr_no_playerphysics` can switch `SV_PlayerPhysics` off; it defaults to
    `"1"` in builds without legacy support (`pr_cmds.c:78-82`, `1101-1104`).
    We add the same switch, off by default.
  - Around `PlayerPreThink`, for progs other than QW's (`sv_user.c:7681`,
    `7700`), FTE restores `teleport_time`, clears `FL_WATERJUMP`
    (`7685-7708`) and undoes id1's two velocity writes by their constants, 225
    and 270 (`7702-7710`). We restore `FL_WATERJUMP` to its snapshot instead of
    clearing it. After the move the two are the same, since the write-back sets
    the flag from the water jump time; the think in between sees the true state.

## Where `playerMove` lives

`src/sim/pmove/pmove.ts` (moved there from `src/sim/pmove.ts` in PR 2) imports
only `sim/`, but only the client runs it: no `server/` file imports it. The
layer check
lets `server/` and `client/` import `sim/` and neither import the other
(`tools/layer_graph.js`, `ABOVE`), so anything both sides share lives in
`sim/`. The review's target is one movement module there ([structure
review](structure-review-2026-12.md), Recommended target), so the file's
shared part becomes `src/sim/pmove/`.

- **Moves:** the QW traces and `playerMove`, the NQ arms (`pmNQ*`) that
  prediction still needs, and the physent types.
- **Stays client-side:** building physents from packets, mover prediction,
  and handing `movevars` to the browser input (`src/wire/client.ts:109`,
  `wireInput`).
- **State:** `pmove`, `movevars` and the file's `onground` / `waterlevel`
  variables were module singletons, which the in-thread server (until stage
  4 PR 11) and tests that run both ends in one realm would share. Since PR 1
  each caller owns a `PlayerMove` (`createPlayerMove`) and passes it to
  every exported call, which binds it to the module for the call's length and
  binds back the previous one on return. `playerMove` also takes the caller's
  `Movevars` (`createMovevars`); the six trace and contents entry points
  (`pmPlayerMove`, `pmNQMove`, `pmPointContents`, `pmTestPlayerPosition`,
  `pmUnroundOrigin`, `pmNQCheckGround`) read no movevars and keep the
  module's idle ones bound. Between calls the module holds no caller's state. The client's are
  in `predict/prediction.ts`; the server's come with PR 6. No allocation per
  move.

## Which physics runs

The progs decides once per level; the entity's state decides per step.

| Progs defines                                                                     | Server runs                                                                | Client |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------ |
| `SV_RunClientCommand` (with or without the other)                                 | the override path below                                                    | predicts with `playerMove`, as FTE and QSS |
| `SV_PlayerPhysics` only, and `pr_no_playerphysics` 0                              | today's path, with the function in place of `svClientThink`                | lerps |
| neither, step is **pmove**: `WALK`, standard hull, no `.customphysics` or pause   | the pmove step below                                                       | predicts with `playerMove` |
| neither, any other step                                                           | today's `svClientThink` and `svPhysicsClient`; PostThink moves (below)     | `NOCLIP` and `FLY`: the NQ arms, as today. Otherwise the server's position |

The last row covers dead (`TOSS`), intermission (`NONE`), noclip, fly,
bounce and custom physics. QW `playerMove` has no fly, noclip, toss or "don't
move" path, and these arms already work. A pause is `time < .pausetime`
(below).

"Standard hull" means `mins` and `maxs` equal the pmove's `playerMins` and
`playerMaxs`. `playerMove` traces one fixed hull, where QW offsets the origin
by `mins` (`sv_user.c`, `SV_RunCmd`); a mod that resizes a live player
(crouching) keeps NetQuake's traces.

## The pmove step

The driver is `svPhysicsClient` with a pmove branch added to its
`MOVETYPE_WALK` arm, not a second copy of it. The arm keeps `svWalkMove` for
the `WALK` steps that are not pmove: `runsMoves` false, `SV_PlayerPhysics`, a
non-standard hull, a paused step, and a step that became `WALK` inside
`PreThink`. For each
step `svRunCmd` runs:

1. **Command** (`svApplyMove`, as today): `v_angle`, `button0`, `button2`,
   impulse, the extension buttons, and `client.cmd`.
2. **Preamble** (the top of `svClientThink`). `MOVETYPE_NONE`: nothing.
   Otherwise decay `punchangle`; then, if `health > 0`, set `angles` roll from
   `vCalcRoll`, and pitch and yaw from `v_angle + punchangle` unless
   `fixangle`. A dead player gets no angles and no acceleration, as today.
3. **Choose.** Test eligibility for pmove (the table above). If the step is
   not eligible, run the rest of `svClientThink` (water jump, noclip, water or
   ladder, air) here, before `PlayerPreThink` as today. It stays a non-pmove
   step whatever `PreThink` does, so it is never accelerated twice.
4. **Guards** (`svPhysicsClient`): the slot is active, and not
   `spawnbeforethinks` with `knowntoqc` false.
5. **Snapshot**, pmove steps only: `velocity_z`, `teleport_time`, the
   `FL_WATERJUMP` bit, and `jumpable` (`FL_JUMPRELEASED` and `FL_ONGROUND`
   both set). Every step also keeps `velocity_x` and `velocity_y` for the
   water drag detection.
6. `PlayerPreThink`, once. Then detect water drag (every step, below).
7. Test a pmove step again. If `PreThink` left the player ineligible
   (movetype, size, `.customphysics`, a pause), it becomes a non-pmove step
   without acceleration: skip steps 8 and 9 and let `svPhysicsClient`'s switch
   handle the new state, with nothing undone.
8. **Undo** id1's jump writes and restore the other two snapshot values
   (below). Then `svCheckVelocity`.
9. **Move:** `svRunThink` (return if the player was freed),
   build the physents, fill the pmove state, `playerMove`, write back.
10. `svLinkEdict(..., true)`: `svTouchLinks` fires triggers, items and
    teleporters.
11. Solid touches (below).

`PlayerPostThink` follows once per packet, not per step (below).

Every QuakeC call is followed by the checks that exist today
(`client.active`, `ent.free`).

`svRunCmd`'s antilag window (`svAntilagBegin` / `svAntilagEnd`,
`player.ts:817`) still wraps all of a move's steps, so a weapon fired from a
think frame in step 9 is rewound as today. It rewinds QuakeC's traces only, not
the physents.

### State mapping

The pmove state is filled after step 9's think and written back right after
the move, before any link or touch.

| pmove field                          | Read from                                                     | Written back to |
| ------------------------------------ | ------------------------------------------------------------- | --------------- |
| `origin`, `velocity`                 | the edict (`velocity` after step 8 and any think)             | the edict |
| `angles`, `cmd.angles`               | the command                                                   | nothing (`v_angle` stays the command's) |
| `cmd` moves, `cmd.msec`              | the command and the step length                               | nothing |
| `cmd.buttons`                        | the **command** (`m.buttons`), never `.button2`               | nothing |
| `oldbuttons` (jump held)             | `client.jumpHeld`, a new field                                | `client.jumpHeld` |
| `waterjumptime`                      | `client.waterJumpTime`, a new field                           | `client.waterJumpTime` |
| `teleporttime` (back-move lock)      | `teleport_time - sv.time`, at least 0                         | nothing |
| `dead`                               | `health <= 0`                                                 | nothing |
| `onground`, ground entity            | recomputed by the move                                        | `FL_ONGROUND`; `groundentity` from the ground physent's `info` |
| `waterlevel`, `watertype`            | recomputed by the move                                        | `.waterlevel`, `.watertype` |
| waterjumping                         |                                                               | `FL_WATERJUMP` set iff `waterJumpTime > 0` |
| `onladder`                           | recomputed by the move (`ladderAheadOfPlayer`)                | `client.onladder` (`pmGetOnLadder`) |
| `movevars.entgravity`                | `.gravity`, 0 meaning 1 (as `svAddGravity`)                   | nothing |
|                                      |                                                               | `.oldorigin`: the new origin, if the box is clear there |

`svCheckStuck` (`physics.ts:1102`) moves a stuck player back to `oldorigin`, so
it must not stay where the last NetQuake step left it. QSS and FTE carry it
through the move as `pmove.safeorigin` (`pr_ext.c:1903`, `1939`; FTE
`sv_user.c:7750`, `7879`). The test costs one position trace per step, as
`svCheckStuck` does today.

The server's origin is not quantised: `nudgePosition` (`pmove.ts:1659`) tries
the unrounded origin first. The client keeps `pmUnroundOrigin` for wire
origins (`prediction.ts:2055-2060`, `clPredictMove`); the server does not call it.

Why it is mapped this way:

- id1's `PlayerJump` sets `button2 = 0` and clears `FL_JUMPRELEASED` when it
  jumps (rerelease `quakec/client.qc:1045-1052`; Icaro's `content/base/qc/client.qc`
  does the same). A
  `playerMove` fed from `.button2`, or one that took "held" from
  `FL_JUMPRELEASED` after `PreThink`, would never jump. So the engine owns the
  held state, as QW and FTE do (`client->oldbuttons`, `jump_held`). It reads
  `FL_JUMPRELEASED` only to see that QuakeC jumped, and never writes it.
- **Deliberate deviation from QSS and FTE:** a client's `teleport_time` is
  never read as `waterjumptime`. They derive one from the other against server
  time, which advances per frame while commands advance by their own `msec`. It
  is read only for the teleporter lock. Edicts with no client keep QSS's
  mapping in builtin #347 (below).
- A step that does not run `playerMove` sets `jumpHeld` to the command's jump
  bit and `waterJumpTime` to 0, on both sides, so a button held through death
  does not jump on respawn. Both reset on spawn and level change. Neither
  field is sent: the client carries its own predicted values from frame to
  frame, as QW does.

### `PlayerPreThink`'s velocity writes

Only id1's two jump writes are undone. FTEQW does this by their constants
(`sv_user.c:7680-7710`); we also check that the value shows the write.
Everything else `PreThink` writes stays, so grappling hooks and other mods that
set velocity there keep working.

id1's `WaterMove` runs before both jumps (rerelease `client.qc:1206-1222`), so
they act on a dragged velocity. Call the snapshot `z`, and `b` the value
`WaterMove` leaves: `f32(z - 0.8 * waterlevel * frametime * z)` when the
level's drag flag is on (below), `waterlevel` is above 0 and no water jump was
running, else `z`.

- **Water jump.** `CheckWaterJump` sets `velocity_z` 225 and
  `teleport_time = time + 2` (`client.qc:1174-1176`). If `velocity_z` is 225 and
  `teleport_time` differs from the snapshot, `velocity_z` goes back to `b`. All
  three components are then dragged, as on the client. FTE tests
  `teleport_time > sv.time` (`7702`), which any 225 passes during a
  teleporter's lock.
- **Jump.** Otherwise, if `jumpable` and `FL_JUMPRELEASED` is now clear:
  - `velocity_z` exactly `f32(b + 270)` or `f32(z + 270)`: it goes back to `b`
    or `z`, and `playerMove` jumps. id1 adds 270 (`client.qc:1052`), as
    `content/base/qc`'s `JUMP_SPEED` does.
  - any other rise above `b`: the mod jumped with its own speed, which it
    keeps, as on FTE. Above 180 the value stays, and this step's `oldbuttons`
    gets the jump bit, so a held button does not jump again on landing. At 180
    or less 270 is subtracted, and `playerMove`'s jump adds it back.
  - no rise: nothing is undone, and `playerMove` jumps. QW's `PlayerJump`
    only clears the flag (`qw-qc/client.qc:758-790`).
- The two cases are exclusive, unlike FTE's, because `CheckWaterJump` also
  clears `FL_JUMPRELEASED` (`client.qc:1175`).
- `teleport_time` and `FL_WATERJUMP` go back to the snapshot. `playerMove` does
  its own water jump.
- NetQuake id1-derived progs damp velocity in water by
  `0.8 * waterlevel * frametime` (`client.qc:1147-1148`; modelled today at
  `pmove.ts:2338-2347`, `pmNQPlayerMove`). QuakeWorld's progs and `content/base/qc` do
  not. That write stays on the server, on top of `playerMove`'s water friction;
  the client predicts it (below).

### id1's pause freeze

While `time < pausetime`, `PlayerPreThink` zeroes velocity
(rerelease `quakec/client.qc:1228-1229`). NetQuake accelerates before `PreThink`, so the
player stands still. `playerMove` accelerates after it, so keeping the zero is
not enough: the player would creep at about 45 units a second (14 ms
commands), as in QW and FTE. So a step with `time < .pausetime` is not a pmove
step. It runs today's path, which holds the player as now, and is sent with
`PF_NOPREDICT`. The field is looked up as `.customphysics` is; a progs without
it never pauses. A mod that zeroes velocity without `.pausetime` lets one
step's acceleration through.

### `PlayerPostThink`, once per packet

As QW's `SV_PostRunCmd` (`sv_user.c:1520-1527`), which follows all the
commands of a message (`1641-1657`).

- `svReadClientMove` runs it once after the new moves of a `clc_move`, if any
  of them ran; `svFillMoves` once after its fill. Not for a dropped client or a
  freed edict. The `forcewater` check moves with it
  (`physics.ts:1342-1354`, `svPhysicsClient`).
- So `svPhysicsClient` splits: the per-step part ends at the touches.
  Built in PR 3 as `svPhysicsClientStep` (to the link) and
  `svPlayerPostThink` (`physics.ts`), run by `player.ts` `svRunMoveSteps`
  and `svRunPostThink`; `svPhysicsClient` runs both for the clients whose
  moves don't run as they arrive. The steps keep their own antilag per move,
  as their traces (a touch, a QuakeC trace in PreThink) did before.
- It applies to every path `svRunCmd` runs: pmove, non-pmove and both
  overrides.
- It sees the last step's `frametime` and buttons. Weapons fire there, so it
  runs inside `svAntilagBegin` / `svAntilagEnd` with the last move's view time
  (today opened per move, `player.ts:817`, `svRunCmd`).
- As in QW: of two impulses in one packet the last wins, an attack pressed and
  released in an earlier move of the packet is missed, and a landing and jump
  inside one packet skips id1's landing check.

### Changes inside `playerMove`

- **Ladders.** The QW path has none; only the NQ arms read `onladder`. Add a
  branch that keeps today's NetQuake ladder feel (`nqWaterMove` with
  `onladder`, then the fly move, no gravity), traced after QSS's
  `PM_LadderMove` (`pmove.c:608`). `onladder` is set on both sides from the
  command's view yaw. The server's `ladderAhead` (`physics.ts`) uses
  `angles[1]`, and pmove's `ladderAheadOfPlayer` takes a yaw. Built: the QW
  arm sets `onladder` itself after its first categorize, from `cmd.angles`'
  yaw and out of deep water, as QSS's `PM_CatagorizePosition` does, so both
  sides run the same test on their own physents and the server reads the
  result back with `pmGetOnLadder`.
- **Split length.** The server halves above 100 ms in float
  (`player.ts:805-808`, `svRunCmd`); the client's QW path halves above 50 ms
  with `Math.floor` (`prediction.ts:1594-1605`, `clPredictUsercmd`). Both use the server's rule, from one
  function. Built in PR 4: `moveSteps` (`src/sim/pmove/move_steps.ts`), for
  both of the client's modes and spectators.
- **Jump held on the client.** The QW path stores `cmd.buttons`
  (`prediction.ts:1717`, `clPredictUsercmdStep`); it must store `pmove.oldbuttons`, as the server does.
- **`maxvelocity`.** The same clamp and NaN check as `svCheckVelocity`,
  including after jump and water jump. Both run `clampVelocity`
  (`sim/check_velocity.ts`), pmove's on the movevars.
- **Teleporter lock.** NetQuake ignores backward movement while
  `sv.time < teleport_time` (`WinQuake/sv_user.c` `SV_AirMove`,
  `player.ts:509`, `svAirMove`). `playerMove` does the same outside water and ladders while
  `teleporttime > 0`. The wire already carries it: `PF_TELEPORT`, a byte in
  10 ms units (`entity_send.ts:684`, `svWritePlayersToClient`;
  `parse/clientdata.ts:395-397`, `clParsePlayerInfo`), read into
  `pmove.teleporttime`. The client counts it down by each command's `msec`
  (today on the NQ arm only, `pmove.ts:2457-2462`, `playerMove`), so the two sides can end
  the lock a tick apart, as today.
- **Movevars.** `svWriteMovevars` (`signon.ts:179`) already sends the QW set,
  with `airaccelerate` 0.7, `wateraccelerate` 10, `waterfriction` 1 and
  `entgravity` 1.0 as constants. The server's movevars come from the same
  function. `waterfriction` becomes a cvar, `sv_waterfriction` (below).
  `entgravity` becomes per client, sent to that client when its `.gravity`
  changes.

`sv_nostep` and the `sv_gameplayfix_*` options act on the NQ arms only unless
the PR gives `playerMove` an equivalent. The PR lists what it dropped.

### Water friction

QW `PM_Friction` takes `speed * waterfriction * waterlevel * frametime` at
`waterlevel` 2 and 3, with `sv_waterfriction` 4 by default
(`QW/server/sv_phys.c:52`). NetQuake's `SV_WaterMove` takes
`speed * sv_friction * frametime` there, with no level factor. At level 1 both
use ground friction, on the ground only. Speed removed, as a multiple of speed
per second:

| `waterlevel` | NetQuake (`sv_friction` 4) | QW's 4          | 1 (sent today)  | 1.333 (proposed) |
| ------------ | -------------------------- | --------------- | --------------- | ---------------- |
| 1            | ground friction            | ground friction | ground friction | ground friction  |
| 2            | 4                          | 8               | 2               | 2.7              |
| 3            | 4                          | 12              | 3               | 4                |

NetQuake id1-derived progs add 0.8 per level in `PreThink` under every column.
A total above `wateraccelerate` (10) stops the player reaching wish speed: QW's
4 with that drag is 14.4 at level 3, about 70% of it.

**`sv_waterfriction`, QW's name, defaults to `1.333`,** which gives NetQuake's
friction fully under water. With id1's drag both lose 6.4 times speed per second
at level 3. At waist depth it is slicker: 4.27 against NetQuake's 5.6.
`svCheckMovevars` re-sends it like the other movevars. Mark the waist-depth
difference for the driver PR's play test: swimming and coasting at levels 2 and 3,
against today.

## Physents

Only the client builds a list today (`clSetPhysentsWorld`,
`clSetSolidEntities`, `clSetSolidPlayers` in `prediction.ts`). The server needs
its own builder, after QW's `AddLinksToPmove`:

- **When:** once per pmove step, after `PreThink` and the think, which can move
  and spawn things. Also inside `runstandardplayerphysics`.
- **From:** the world as physent 0, then `solidEdicts` of the area nodes
  overlapping the player's box grown by 256 units, as QW. A step is at most
  100 ms, so `sv_maxvelocity` 2000 covers 200. A higher `sv_maxvelocity` must
  grow the box by `speed * step`.
- **Which:** the client must see the same set, so both use one predicate,
  `physentSolid` (`sim/pmove/physents.ts`), which `svSetStateSolid` sends:
  `SOLID_BSP`, `SOLID_BBOX` or `SOLID_SLIDEBOX`, `size[0] !== 0`, not owned by
  the player, not the player's owner, never the player. Brush models with no player hull are skipped as
  `clSetSolidEntities` skips them. A negative `skin` is the physent's
  contents. Dead players are skipped, as the client skips `PF_DEAD`.
- **Order and cap:** brush entities before boxes; `MAX_PHYSENTS` 128. `info`
  is the edict number.
- **One build:** the walk is `pmAddWorldPhysents` (`sim/pmove/physents.ts`),
  on a `World`. The server runs it on `sv.world`; CSQC's #347 runs it on the
  program's own world after the packet's solids, with `info` as minus the
  edict number, so a program's entity is never taken for a server mover and
  one it stands on is its `groundentity` (QSS `World_AddEntsToPmove`, which
  negates the server's instead).
- **Cost:** one area-node walk and a box test per nearby edict, into
  preallocated physents, with no allocation. Today's walk step already walks
  the area nodes once per trace. The PR measures it (`tools/bench` server
  bench, netplay metrics) before and after.

The client's list is at its last snapshot and the server's is current, as in
QW. Other players and monsters can still cause prediction error.

## Triggers and touches

`playerMove`'s `numtouch` covers physents, which are solid. Teleporters,
items and `trigger_*` are `SOLID_TRIGGER` and never physents. They keep
today's path: `svLinkEdict(..., true)` calls `svTouchLinks`
(`src/server/world.ts:469`, from `svLinkEdict`, `833`), which skips an entity whose
`touch` is 0 (`world.ts:488`, `svTouchLinks`). The predicting client runs no touches.

Order, after write-back:

1. Link with triggers.
2. For each distinct physent in `touchindex`, `svImpact(player, other)`
   (`physics.ts:491`), which runs both touch functions, as NetQuake does. The
   list repeats (`pmFlyMove` adds per bump, `pmCatagorizePosition` runs
   twice), and includes entries from the step-up attempt that lost, as in QW.
   Dedupe per step. The world is included.
3. Stop if the player was freed or dropped; skip an `other` that was freed.

A trigger may teleport the player before step 2. The solid touches still run,
as in QW and QSS.

## `SV_RunClientCommand`

Per step, after steps 1, 2 and 4 above (no acceleration):

1. Set the `input_*` globals, then `svCheckVelocity`.
2. `PlayerPreThink`, **then the player's `svRunThink`** (QSS `sv_user.c:613`,
   FTE `SV_RunFullQCMovement`). What `PreThink` writes stays, as in QSS, so a
   mod that moves the player itself keeps its `CheckWaterJump`. `teleport_time`
   is snapshotted before `PreThink`; #347 on the step's player reads a lock
   `PreThink` wrote as the snapshot's, as on a pmove step, so id1's
   `CheckWaterJump` leaves no 2 s back-move lock under the standard physics.
3. `SV_RunClientCommand`. Velocity is not restored. No movetype switch.
4. If the function did not call `runstandardplayerphysics` this step, link
   with triggers. QSS and FTE leave it to the builtin; without this a mod's
   frozen player would leave `trigger_hurt`.

`PlayerPostThink` follows once per packet.

The server has none of this today. It must add:

- the function lookup (`prExtfuncs`);
- the SSQC `input_*` globals (`input_timelength`, `input_angles`,
  `input_movevalues`, `input_buttons`, `input_impulse`, `input_sequence`,
  `input_servertime`), looked up at load and set per step (QSS
  `sv_user.c:573-598`). Only CSQC has them (`input.ts`);
- the SSQC `runstandardplayerphysics` builtin (#347), for any edict, bots
  included. It runs the same physent build, `playerMove` and write-back, then
  links and impacts, as QSS's `PF_both_pmove`. Where it keeps state depends on
  the edict:
  - **A client's edict:** as a pmove step. The water jump is
    `client.waterJumpTime`; `teleport_time` is only the back-move lock and is
    not written; jump held is `.pmove_flags`, or `client.jumpHeld` for a progs
    without the field (the server loader does not look it up today).
  - **Any other edict** (a bot with no client slot): QSS's mapping,
    `.pmove_flags` and `teleport_time` as `waterjumptime`
    (`pr_ext.c:1909-1975`), with no teleporter lock.

  The client builtin (`src/client/csqc/input.ts:314`,
  `pfRunstandardplayerphysics`) uses the second mapping for every CSQC entity,
  as today's read of `teleport_time` does, and gains the write-back and the
  ladder test it lacks. CSQC prediction resets
  an entity to the server's state and reruns commands, so this state must live
  in fields QuakeC can set; hidden engine state would break the replay.

The client predicts these mods with standard `playerMove`, as FTE and QSS do.
A mod whose function changes physics mispredicts unless its CSQC matches it,
which is what those engines ask of mods. Lerping them all would be worse.

`SV_PlayerPhysics` needs no builtin: set the `input_*` globals and call it in
place of `svClientThink`'s whole body (FTE `9993-9998`), including from
`svRunClients` for a client with no move yet (`player.ts:1225`).

`pr_no_playerphysics`, FTE's name (`pr_cmds.c:78-82`), default `0`: at `1` the
engine does not look up `SV_PlayerPhysics`, so the progs gets pmove and
prediction. It is read at level load, as FTE latches it. FTE defaults it to `1`
in builds without legacy support; ours is `0`, so a mod's function runs.

## Client prediction and the wire

The mode is per frame, because movetype is. A hello byte could not say that a
player is dead or in noclip.

- `svc_playerinfo` gains `PF_NOPREDICT` (bit 15, the free one in
  `protocol_defs.ts`), set on **every** player's entry for `SV_PlayerPhysics`,
  `.customphysics`, a pause, a non-standard hull, and movetypes other than
  `WALK`, `NOCLIP` and `FLY`.
  `PF_NOCLIP` and `PF_FLY` already exist. It is a wire change, so
  `ICARO_REVISION` (`protocol_defs.ts:78`) goes up, and an old client fails the
  revision check (`parse/signon.ts:110-116`, `clParseIcaroHello`).
- The client: `PF_NOPREDICT` or `health <= 0` gives the server's position (the
  guard at `prediction.ts:2037-2039`, `clPredictMove`, loses its `nq &&`); `NOCLIP` or `FLY` the NQ
  arms; otherwise `playerMove`.
- Other players (`clSetUpPlayerPrediction`, `prediction.ts:713`) extrapolate
  with `playerMove`, which finds the ground itself; the `pmNQCheckGround` call
  goes. A player marked `PF_NOPREDICT` is not extrapolated.
- `cl_solid_players` stays. Its default `1` matches the server. At `0`
  prediction passes through players the server collides with, as in QW; unlike
  `cl_nqpmove` it changes nothing else.
- The server cannot be detected from the progs CRC: the client never sees the
  server's progs.

**`cl_nqpmove` is retired.** The server decides; a client choice could only be
wrong.

- It stays registered and does nothing, because cvar names are kept
  (AGENTS.md) and it would otherwise print "Unknown command" for a config that
  sets it. It is not archived, so the engine never wrote it to `config.cfg`.
- Remove its menu row (`src/ui/menu/cvars.ts:287`, `advancedPages`).
- CSQC's `runstandardplayerphysics` then runs `playerMove` for `WALK`, which
  matches the server builtin. Update `docs/wiki/quakec.md` and
  `docs/design/csqc-full-design.md`, which name the cvar.
- `tests/client/predict/prediction_nq_test.ts` had only walk cases. They
  compared the client's NetQuake arm with `svWalkMove`, which prediction no
  longer pairs, so the file went; its angle, split and countdown tests moved
  to `prediction_test.ts`, and what walking lost is listed in
  `docs/wiki/server.md`.

### Predicting QuakeC water drag

id1's `WaterMove` runs inside `PlayerPreThink`, which the client never runs, so
the server tells the client whether to apply it. Today's default client applies
it always.

**Detect.** After any step's `PlayerPreThink` with `waterlevel` above 0, outside
a water jump, compare `velocity_x` and `velocity_y` with the values kept before
it. The drag is on if both equal, bit for bit, what
`v - 0.8 * waterlevel * frametime * v` gives in float32 (the arithmetic at
`pmove.ts:2340-2346`, `pmNQPlayerMove`), and they were not both zero. `velocity_z` is not
compared: swimming up overwrites it (`quakec/client.qc` `PlayerJump`). Once
seen it stays on for the level, so a later hook or push does not switch it off.

**Override.** `sv_predict_waterdrag`: `-1` (default) detects, `0` never
predicts the drag, `1` always does. It changes prediction only, never the
server's movement. A mod the detection misreads sets it from its config or with
`cvar_set`. The driver PR documents it in
`docs/wiki/quakec.md`.

**Send.** `svWriteMovevars` gains `waterdrag`, `0.8` or `0`, and
`svCheckMovevars` re-sends it when detection or the cvar changes it. It goes in
the driver PR, under that PR's `ICARO_REVISION` bump.

**Apply, on the client only.** The server's movevars keep it `0`, as QuakeC has
already dragged the velocity. The server drags in `PreThink`, before the move
reads anything, so the client's `playerMove` (and CSQC's
`runstandardplayerphysics`) drags before its first categorize, which tests
`velocity_z > 180`. The water level it needs is the start origin's, so it takes
it first, from the point-contents half of `pmCatagorizePosition` (a snapshot
leaves it unknown, `prediction.ts:2208`, `clSetServerState`). If that level is above 0 and no water
jump is running, all three components are scaled by the same formula.

## Known limits

- A player a mod resizes (crouching) keeps NetQuake's traces and is not
  predicted, for now.
- Water drag prediction knows id1's formula only. It is not predicted until the
  server has seen it once in a level. A progs that drags only some players, or
  only some of the time, mispredicts the rest.
- Other `PreThink` velocity writes (hooks, pushes) are predicted only if the
  mod's CSQC does it.
- A mod that jumps at another speed is mispredicted once per jump.
- CSQC's `runstandardplayerphysics` has no teleporter lock, as in QSS. The
  engine's own prediction has it.

## Cases that do not run this driver

- A client with `runsMoves` false still goes through `svPhysicsClient` from
  `svPhysics` (`physics.ts:1675-1677`): before its first move of a level
  (`signon.ts:86`, `svSendServerinfo`). That first move waits while the game
  is paused or single player is in the console or menus, and during those
  `hostServerFrame` runs no `svPhysics` at all (`server_frame.ts:60-63`).
- A `MOVETYPE_WALK` entity that is not a client (a QuakeC walker bot) stays on
  `svWalkMove` with its own think, ladderless (`physics.ts:1698-1710`,
  `svPhysics`). A bot
  that wants `playerMove` calls the builtin.
- Filled moves (`svFillMoves`, a lagging client) run the same driver with no
  buttons, as today. The client cannot predict them, as today.

These still run `PlayerPostThink` once per server frame. `FL_ONGROUND` and
`waterlevel` are written before it on every path.

`nq_phys.ts` stays.

## Old demos, playback only

`PROTOCOL_VERSION` is 15, `PROTOCOL_FITZQUAKE` 666, `PROTOCOL_RMQ` 999
(`src/net/protocol/protocol_defs.ts:11`, `104`, `105`). `PROTOCOL_ICARO` is 1015
(`:49`). The server writes only 1015 (`signon.ts:94`, `svSendServerinfo`).
The client's `clParseServerInfo` (`parse/message.ts`) reads all four from
a demo and only 1015 from a server (#1213, `clStreamReader`).

The 15, 666 and 999 readers are in `client/demo/readers.ts` (not
`client/net/`, so a demo parser is not a transport; PR 8). On a socket an old
hello gets the error an unknown version already gets (`clParseServerInfo`).
The FTE extension words a demo may start with are still read in
`clParseServerInfo`.

The server has no 15/666/999 send path; the FitzQuake comments in `messages.ts`
describe fields Icaro always writes.

The old constants stay in `src/net/protocol/protocol_defs.ts`: `prExtensionGateOpen`
(`src/vm/builtins/core.ts:639-643`) needs them, since a demo can set the
client VM's protocol to an old number, `svProtocolF`
(`src/server/server_init.ts:110`) names them, and the demo readers import
them. `svProtocolF` stays as it is: it reports 1015 and says an old number
changes nothing.

Recording writes 1015 only. `ClientState.protocol` (`src/client/session.ts:372`,
set in the constructor) is the demo's
number during playback and 1015 otherwise.

Eleven test files import the old constants: `protocol_icaro_test.ts`,
`qc_extension_builtins_test.ts`, `program_test.ts`, `parse/message_test.ts`, `demo_test.ts` and the
`tests/client/csqc/{skeleton,polygon,input,effects,entities,delta}_test.ts` six. Their socket cases reject the old numbers; their demo cases parse them
through the playback reader. `cl_fte_demo_test.ts` plays a committed 999 demo
(`fixtures/qss_midmap.dem`) end to end.

## PRs and gates

Each behaviour gate is: the content sweep (`docs/wiki/games.md`), netplay, the
browser smoke test (`deno task smoke`), and the tests named. Each PR records
feel changes and how `tools/bench` checksums moved.

**Netplay passes** when the same cells, run on the parent and on the PR on one
machine (`docs/netplay-baseline-2026-12.md`, Thresholds), show no cell mean
worse than the parent's worst run:

- `scenarios/baseline.js`, the `move` cells on `lqdm7` at lag 0 and 100, clean,
  jitter and bad, at whichever of 20, 60 and 72 Hz it runs them: error p95 and
  share of acks over 4 units. Today, at lag 100 with jitter or the bad profile,
  p95 is 0.13 to 0.14 and at most 0.4 % are over 4 units
  ([netplay](../wiki/netplay.md#open-issues)).
- `scenarios/movers.js`: mean and p95 per cell.
- `scenarios/teleport.js`: distance along the new facing (shorter is worse) and
  across it (longer is worse).

In order. PRs 3 to 5 do not wait for 1 and 2. What each waits for in stage 4
is [below](#depends-on-stage-4).

1. **Explicit state** (mechanical, #1203): each caller owns its move state
   and passes it to every call, which binds it for the call (above), and the
   client's instances move to `predict/prediction.ts`. Gate: same test
   outcomes, count and bench checksums. Tests: `pmove_test.ts`,
   `prediction_test.ts`, `prediction_nq_test.ts`, `player_test.ts`.
2. **Move it to `src/sim/pmove/`** (mechanical: a move only, while no other
   PR touches `src/`). Same gate and tests.
3. **`PlayerPostThink` once per packet** (behaviour). Test, in
   `player_test.ts`: once for a packet of several moves, with the last move's
   antilag view time.
4. **One split rule** (behaviour): the server's, from one function. Tests, in
   `player_test.ts` and `prediction_test.ts`: both sides cut a 60 ms and a 120 ms
   command into the same steps.
5. **`sv_waterfriction`, default `1.333`** (behaviour). Test, in
   `tests/server/signon_test.ts`: a change re-sends the movevars. Until the next PR only a
   `cl_nqpmove 0` client uses it.
6. **The pmove driver** (behaviour): server physents, state mapping, touches,
   the `playerMove` changes, water drag prediction, `PF_NOPREDICT`, the
   revision, client obedience and `cl_nqpmove`. One PR, or the client
   mispredicts. It looks up `SV_PlayerPhysics` and `SV_RunClientCommand` and
   leaves a progs that has either on today's path, with `PF_NOPREDICT`, until
   PR 7. Tests, in `player_test.ts`, `physics_test.ts`, `pmove_test.ts` and
   `prediction_test.ts`:
   - from the same float state, client and server origins match exactly over a
     scripted walk, jump, held jump, water jump, ladder, low gravity, teleport
     and lift ride, at 14, 60 and 120 ms commands, with id1-style and `content/base/qc`
     pre-thinks (the water cases with and without QuakeC drag);
   - a trigger, an item and a solid button fire once per step; a freed
     toucher stops the list;
   - dead, intermission, noclip and fly steps behave as before;
   - an id1-style pre-think turns drag detection on, `content/base/qc` leaves it off, a
     hook's velocity write does not turn it off, and `sv_predict_waterdrag`
     forces it either way;
   - a velocity set in `PreThink` survives; a progs that adds 270 and a
     `qw-qc` style one that adds nothing each jump exactly once, the former
     also at `waterlevel` 1 with drag; a 225 written during a teleporter lock
     is not undone;
   - `.pausetime` holds the player still; the teleporter lock stops backward
     movement on both sides;
   - a walker bot and a `runsMoves` false client are unchanged.

   `player_test.ts:180` (a noclip frame) and `prediction_test.ts:1628` (a ladder
   walk) set `pmove.nqphysics`; the second moves to the new ladder branch. The
   play test compares swimming against today and settles `sv_waterfriction`.
   The content sweep must include each mod's grapple and ladders.

   `sv_waterfriction`'s 1.333 (PR 5, #1204) matches NetQuake fully under water
   only at `sv_friction` 4. NetQuake's water friction followed `sv_friction`,
   which the Local game menu has a slider for, so once the server runs pmove
   a changed `sv_friction` would no longer change swimming. This PR decides
   whether to derive one from the other or keep them apart, and says which in
   the cvar's JSDoc and `docs/wiki/server.md`.

   From #1203's review: `tests/sim/pmove_test.ts` gains a test that runs two
   `PlayerMove` states interleaved, and one of the QW arm's `pmGetOnGround`
   and `pmGetWaterType` (read in `prediction.ts`'s `clPredictUsercmdStep`);
   mutants that share state between callers or read the module's `onground`
   survive today's tests. Once the server owns its state, check whether the
   `PMOVE_BOUND` row in `tools/layer_graph.js` (`prediction.ts` exporting
   under pmove.c's names) and the test-only entry points `pmNQMove`,
   `pmPointContents` and `pmTestPlayerPosition` can go.

   Checked in PR 6: the row stayed while `prediction.ts` exported the client's
   state as `pmove` and `movevars`. They are now `clientMove` and
   `clientMovevars`, and the row is gone. `pmTestPlayerPosition` now has a
   caller (`pmove_driver.ts`).
   `pmNQMove` and `pmPointContents` are still test-only, and can go with
   the NetQuake walk arm, which prediction no longer runs. Done after
   decision 2: the walk arm, `pmNQMove` and `pmPointContents` are gone,
   and `playerMove` sends a `WALK` player to pmove's arm even with
   `nqphysics` set. The `oldorigin` field of `PlayerMove` and the client's
   `PlayerState`, read only by the walk arm's `svCheckStuck`, went in a PR of
   its own (the edict's `.oldorigin`, which the server writes, stays).
7. **Overrides** (behaviour): SSQC `input_*`, builtin #347,
   `pr_no_playerphysics`, both functions. `SV_RunClientCommand` mods start
   predicting. Tests, in `player_test.ts` and
   `qc_extension_builtins_test.ts`: call order including the think; triggers
   once with and without the builtin; write-back of `groundentity` and
   `watertype`; an override mod through a teleporter keeps the lock and starts
   no water jump; `SV_PlayerPhysics` replaces acceleration and the player
   still moves; `pr_no_playerphysics 1` gives the pmove step.

   Checked in PR 7: the client predicts an `SV_RunClientCommand` player only
   for the walk in the standard hull. #347 runs QW's spectator move for
   `NOCLIP`, where the client's arm is NetQuake's, and QSS's `PM_FLY` for `FLY`,
   as the client's #347 does (2026-12-15; it was NetQuake's fly move). #347 reads
   `input_timelength` as written while the progs leaves it, so a function of
   only #347 lands where the pmove step does (`player_test.ts`). The solid
   touches of a step are kept before its link, as a trigger's touch may run
   #347 on another edict. The client builtin's write-back of `teleport_time`,
   `groundentity` and the ladder followed in a PR of its own, then one
   physent build for both (QSS's `World_AddEntsToPmove`), which puts the
   program's own solids in the client builtin's way.
8. **Move the demo readers to `client/demo/`** (mechanical: a move only, while
   no other PR touches `src/`). Same test outcomes, count and bench checksums.
   The three readers are built in `demo/readers.ts`'s `clDemoReaders`, which
   takes `message.ts`'s shared handlers as an argument: `clSharedHandlers`
   registers `svc_serverinfo` and `svc_version`, which choose readers, so
   importing it would make a cycle. `SvcHandler`, `ClReader` and
   `clBuildHandlers` move to `parse/reader.ts` for both. The FTE-word loop
   stays in `clParseServerInfo`.
9. **Refuse the old numbers on a socket** (behaviour). Gate: netplay, smoke,
   content sweep, the eleven test files, `cl_fte_demo_test.ts`, and playback of
   LibreQuake's `demo1.dem` (protocol 15) and `demo3.dem` (999) from
   `deno task fetch-data`, plus id1's attract demos with registered data kept
   outside git. No demo file is added. No 666 demo is in the gate; its reader
   is covered by `parse/message_test.ts` cases only. Server checksums do not move.

PRs 8 and 9 do not depend on 1 to 7.

## Depends on stage 4

At `dev` `d014147` (2026-12-14), stage 4's
[PR sequence](stage-4-separate-realms.md#pr-sequence) has PRs 1
([#1189](https://github.com/phughesmcr/icaro-engine/pull/1189)), 2
([#1187](https://github.com/phughesmcr/icaro-engine/pull/1187)), 3
([#1188](https://github.com/phughesmcr/icaro-engine/pull/1188)) and 4
([#1191](https://github.com/phughesmcr/icaro-engine/pull/1191)) merged. 4b,
4c and 5 to 13 are pending. Stage 4's risk table says stage 4 finishes first;
the table below says where that is a code dependency and where it is only
order. Stage 4 merges one PR at a time, and stages 6 and 7 run alongside, so a
mechanical move here still needs a window with no other PR touching `src/`.

| Stage 5 PR | Stage 4 PRs it needs | Why | Before stage 4 ends? |
| --- | --- | --- | --- |
| 1 Explicit state | none | Only `src/sim/pmove.ts` and its client callers. | Yes |
| 2 Move to `src/sim/pmove/` | none (a `src/` window) | A move only. | Yes, in a window |
| 3 `PlayerPostThink` once per packet | none (netplay against the dev baseline of 2026-12-14) | Not a code dependency: it edits `svReadClientMove` and `svFillMoves` in `player.ts`, not the frame. But `svRunClients` runs them from the frame that PR 5 makes the one `serverFrame` for both Worker clocks and the room, and PR 5 re-baselines netplay. 9 (pending) makes `player_test.ts`, where its test goes, a server-only realm test. | Yes ([decision 1](#owner-decisions-2026-12-14), overridden) |
| 4 One split rule | none (netplay against the dev baseline of 2026-12-14) | No shared code: `svRunCmd` and `clPredictUsercmd`. Stacked on 3, so its netplay compares against 3's head as well as the baseline. | Yes ([decision 1](#owner-decisions-2026-12-14), overridden) |
| 5 `sv_waterfriction` | none | A server cvar in `physics.ts` and the movevars in `signon.ts`. Cvars already mirror between the page and the Worker ([server-worker](server-worker.md)). | Yes |
| 6 The pmove driver | 5, 8 and 11 (pending); 12 preferred | 5: `svPhysicsClient` is reached through `svPhysics` from the one `serverFrame`. 8: until then the content sweep forces `serverworker=0`, so it would not test the path players run. 11: `clServerInStep` (`prediction.ts:1984`) reads `serverInThread()` and the `localServer` view, which PR 11 deletes; single player's prediction changes here (below). 12 (preferred, not required): `svCheckVelocity` (`physics.ts:395`) moves to `sim/` behind `CsqcWorld`, where the `maxvelocity` clamp in `playerMove` could share it rather than copy it. | No |
| 7 Overrides | stage 5 PR 6; 12 preferred | The server builtin #347 shares the physent build with CSQC's `pfRunstandardplayerphysics` (`client/csqc/input.ts`), whose world queries PR 12 moves to `sim/`, so after 12 the shared build has one place to live. `prExtfuncs` is wired in `vm/` and `server/`, not in the game modules, so 12b does not touch it. | No |
| 8 Demo readers to `client/demo/` | none (a `src/` window) | A move only, inside `client/net/parse/`. Stage 4 PR 10 moves `tests/client/net/parse/message_test.ts` onto the Worker; land 8 before or after 10, not alongside. | Yes, in a window |
| 9 Refuse the old numbers on a socket | none | Client-only: the reader choice in `parse/message.ts`. Until stage 4 PR 11 there are two local paths, in thread and in the Worker; both already carry 1015 and both go through the same reader choice, so the gate runs smoke with `serverworker` 0 and 1. Stage 4 PR 10 moves eight of the test files this PR edits onto the Worker: seven in `tests/client/csqc/` and `net/parse/message_test.ts`. | Yes |

So 1, 5 and 9 can start now, and 2 and 8 in the next `src/` window
([decision 1](#owner-decisions-2026-12-14)). 3 and 4 go ahead of stage 4 PR 5
(decision 1, overridden); 6 waits for PR 11 (and so for 5 and 8 before it), better after 12; 7 follows
6.

Outside stage 4: [stage 7](stage-7-entity-store.md#physics-hooks) PR 5 adds
TS physics ids, and the pmove step must then require none where it requires no
`.customphysics`. Stage 7's PR 5a lands first, before the driver exists, so
the driver carries the check from the start: its step table and `PF_NOPREDICT`
rule test `edHasPhysics(ent, word)` (`src/vm/handlers.ts`), which is true for a
non-zero `.customphysics` or a TS physics id.

Two things stage 4 has decided for this stage:

- **The pmove driver lives in one place.** Once stage 4 PR 5 lands, Worker and
  room both reach `svPhysicsClient` through `svPhysics` from one
  `serverFrame` ([stage 4 risks](stage-4-separate-realms.md#risks-and-rollbacks)).
  Today the in-thread frame (`hostServerFrame`, `server_frame.ts:43`) and the
  Worker's frame are separate.
- **A paused room drops moves** rather than queueing them. Stage 4 decision 6
  makes rooms honour `pause`; `svMovesRun` (`player.ts:736`) already refuses
  moves while `sv.paused`, and only sets the acknowledged sequence and buttons.
  PR 3's "if any of them ran" means a paused packet runs no `PlayerPostThink`.

### Owner decisions, 2026-12-14

1. **Stage 5 starts before stage 4 finishes** ("Yes, start them now"). PRs 1,
   5 and 9 start now, 2 and 8 in a `src/` window. 3, 4, 6 and 7 wait for stage
   4 PR 5's new netplay baseline, so a regression is pinned on one change, and
   for the rows above. Stage 4's
   [risk row](stage-4-separate-realms.md#risks-and-rollbacks) says the same.
   For 3 and 4 this was overridden by the coordinator 2026-12-14 (owner's
   standing override authority): with stage 4 PR 5 not merged, they were
   built from dev that night (4 stacked on 3). 3 merged on its netplay, run
   head only against a dev baseline taken then (#1218); 4, under the faster
   rules that followed, on checksums and CI, with the batched netplay on dev
   after it. A regression is then pinned between that dev and the PR; PR 5's
   re-baseline stays its own.
2. **Single player predicts from PR 6** ("Yes, from PR 6"). Today it does not:
   `clServerInStep` treats single player as in step with its server. Stage 4
   puts that server in a Worker whose reply is read a page frame after the
   move (a median of 34 ms against 17 ms in thread at 60 Hz,
   [measured](../perf/perf-realms-2026-12.md)). From PR 6 single player
   predicts, as a Worker-hosted room's host already does. The test becomes
   `PF_NOPREDICT` and the lockstep `step` mode of stage 4 PR 6, which is in
   step by construction, not `serverInThread()` or `maxClients`. PR 6 records
   the feel change (movement stops trailing input by a frame).
   Deferred 2026-12-15: PR 6 (#1258) leaves `clServerInStep` as it is, and
   single player predicts in a PR of its own, with a browser check. Done in
   that PR: `clServerInStep` is `hostTiming.hostStepped`, true only inside
   `hostFrameStep`, so single player predicts and draws its entities at
   render time as a room's host does; lockstep agents are unchanged.
3. **Behaviour PRs before stage 4 PR 8 sweep in thread** ("Yes"). They (5 and
   9) run the content sweep as it is, in thread, and the smoke test with
   `serverworker` 0 and 1. PR 6 waits for PR 8, so its sweep runs on the
   Worker.
