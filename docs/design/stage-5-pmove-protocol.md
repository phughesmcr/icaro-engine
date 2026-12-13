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

## Today

`playerMove` (`src/core/client/pmove.ts:2453`) is client-only. With
`pmove.nqphysics` set it runs `pmNQPlayerMove` (`pmove.ts:2298`), a
client-side copy of one NetQuake player frame that models id1's
`PlayerPreThink` in TypeScript (`pmove.ts:2341-2360`). `cl_nqpmove`
(`src/core/client/cl_pred.ts:106`, default `"1"`) picks it.

The server runs each command through `svRunCmd`
(`src/core/server/sv_user.ts:768`): `svApplyMove`, then per step
`svClientThink` (`sv_user.ts:526`) and `svPhysicsClient`
(`src/core/server/sv_phys.ts:1222`). Neither calls `playerMove`, and the
server looks up neither override function.

Both sides already share `nqWalkMove` behind `NqMover`
(`src/core/common/nq_phys.ts:46`).

So moving the server to `playerMove` and leaving the client alone would make
the default client (`cl_nqpmove 1`) mispredict every move. Server and client
change in one PR.

## References

Read at these commits; line numbers are theirs.

| Source                                                                                | Commit    |
| ------------------------------------------------------------------------------------- | --------- |
| id-Software/Quake (`QW/server/sv_user.c`, `qw-qc/client.qc`)                          | `bf4ac42` |
| Shpoike/Quakespasm `qsrebase` (`Quake/sv_user.c`, `pr_ext.c`, `pmove.c`, `sv_main.c`) | `4c0c55f` |
| fte-team/fteqw (`engine/server/sv_user.c`, `pr_cmds.c`)                               | `f09ac7c` |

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
    We always honour the function.
  - Around `PlayerPreThink` FTE restores `teleport_time` and clears
    `FL_WATERJUMP` (`sv_user.c:7685-7708`), and undoes id1's two velocity
    writes by their constants, 225 and 270 (`7702-7710`).

## Where `playerMove` lives

`src/core/client/pmove.ts` is client code. The server should not import it,
although `tools/layer_graph.js` would not stop it today: `core/client` and
`core/server` are one `core` layer. The review's target is one movement module
in `src/sim/` ([structure review](structure-review-2026-12.md), Recommended
target), so it moves to `src/sim/pmove/`. If stage 1 has not created
`src/sim/`, the move waits for it.

- **Moves:** the QW traces and `playerMove`, the NQ arms (`pmNQ*`) that
  prediction still needs, and the physent types.
- **Stays client-side:** building physents from packets, mover prediction,
  and `inputRegisterPort({ movevars })` (`pmove.ts:2515`).
- **State:** `pmove`, `movevars` and the file's `onground` / `waterlevel`
  variables are module singletons. A listen server, and tests that run both
  ends in one realm, would overwrite each other. The module takes an explicit
  state object and movevars; client and server each own one. No allocation per
  move.

## Which physics runs

The progs decides once per level; the entity's state decides per step.

| Progs defines                                                                     | Server runs                                                                | Client |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------ |
| `SV_RunClientCommand` (with or without the other)                                 | the override path below                                                    | predicts with `playerMove`, as FTE and QSS |
| `SV_PlayerPhysics` only                                                           | today's path, with the function in place of `svClientThink`                | lerps |
| neither, step is **pmove**: `MOVETYPE_WALK`, standard hull, no `.customphysics`   | the pmove step below                                                       | predicts with `playerMove` |
| neither, any other step                                                           | today's `svClientThink` and `svPhysicsClient`, unchanged                   | `NOCLIP` and `FLY`: the NQ arms, as today. Otherwise the server's position |

The last row covers dead (`TOSS`), intermission (`NONE`), noclip, fly,
bounce and custom physics. QW `playerMove` has no fly, noclip, toss or "don't
move" path, and these arms already work.

"Standard hull" means `mins` and `maxs` equal the pmove's `playerMins` and
`playerMaxs`. `playerMove` traces one fixed hull, where QW offsets the origin
by `mins` (`sv_user.c`, `SV_RunCmd`); a mod that resizes a live player
(crouching) keeps NetQuake's traces.

## The pmove step

The driver is `svPhysicsClient` with a pmove branch added to its
`MOVETYPE_WALK` arm, not a second copy of it. The arm keeps `svWalkMove` for
the `WALK` steps that are not pmove: `runsMoves` false, `SV_PlayerPhysics`, a
non-standard hull, and a step that became `WALK` inside `PreThink`. For each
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
5. **Snapshot**, pmove steps only: `velocity`, `teleport_time` and the
   `FL_WATERJUMP` bit.
6. `PlayerPreThink`, once.
7. Test a pmove step again. If `PreThink` left the player ineligible
   (movetype, size, `.customphysics`), it becomes a non-pmove step without
   acceleration: skip steps 8 and 9 and let `svPhysicsClient`'s switch handle
   the new state, with nothing restored.
8. **Restore** the three snapshot values. Then `svCheckVelocity`.
9. **Move:** `svRunThink` (return if the player was freed), `ladderAhead`,
   build the physents, fill the pmove state, `playerMove`, write back.
10. `svLinkEdict(..., true)`: `svTouchLinks` fires triggers, items and
    teleporters.
11. Solid touches (below).
12. `PlayerPostThink`, then the `forcewater` check (`sv_phys.ts:1320-1332`).

Every QuakeC call is followed by the checks that exist today
(`client.active`, `ent.free`).

### State mapping

The pmove state is filled after step 9's think and written back right after
the move, before any link or touch.

| pmove field                          | Read from                                                     | Written back to |
| ------------------------------------ | ------------------------------------------------------------- | --------------- |
| `origin`, `velocity`                 | the edict (`velocity` is the restored one, after any think)   | the edict |
| `angles`, `cmd.angles`               | the command                                                   | nothing (`v_angle` stays the command's) |
| `cmd` moves, `cmd.msec`              | the command and the step length                               | nothing |
| `cmd.buttons`                        | the **command** (`m.buttons`), never `.button2`               | nothing |
| `oldbuttons` (jump held)             | `client.jumpHeld`, a new field                                | `client.jumpHeld` |
| `waterjumptime`                      | `client.waterJumpTime`, a new field                           | `client.waterJumpTime` |
| `dead`                               | `health <= 0`                                                 | nothing |
| `onground`, ground entity            | recomputed by the move                                        | `FL_ONGROUND`; `groundentity` from the ground physent's `info` |
| `waterlevel`, `watertype`            | recomputed by the move                                        | `.waterlevel`, `.watertype` |
| waterjumping                         |                                                               | `FL_WATERJUMP` set iff `waterJumpTime > 0` |
| `onladder`                           | `ladderAhead`, this step                                      | `client.onladder` |
| `movevars.entgravity`                | `.gravity`, 0 meaning 1 (as `svAddGravity`)                   | nothing |
|                                      |                                                               | `.oldorigin`: the new origin, if the box is clear there |

`svCheckStuck` (`sv_phys.ts:1080`) moves a stuck player back to `oldorigin`, so
it must not stay where the last NetQuake step left it. QSS and FTE carry it
through the move as `pmove.safeorigin` (`pr_ext.c:1903`, `1939`; FTE
`sv_user.c:7750`, `7879`). The test costs one position trace per step, as
`svCheckStuck` does today.

The server's origin is not quantised: `nudgePosition` (`pmove.ts:1662`) tries
the unrounded origin first. The client keeps `pmUnroundOrigin` for wire
origins (`cl_pred.ts:2053-2057`); the server does not call it.

Why it is mapped this way:

- id1's `PlayerJump` sets `button2 = 0` and clears `FL_JUMPRELEASED` when it
  jumps (`qw-qc/client.qc`; Icaro's `base/qc/client.qc` does the same). A
  `playerMove` fed from `.button2`, or one that took "held" from
  `FL_JUMPRELEASED` after `PreThink`, would never jump. So the engine owns the
  held state, as QW and FTE do (`client->oldbuttons`, `jump_held`), and never
  reads or writes `FL_JUMPRELEASED`. QuakeC keeps it for its own jump sound.
- id1's `CheckWaterJump` sets `velocity_z`, `FL_WATERJUMP` and
  `teleport_time = time + 2`. Restoring only `velocity` would leave the other
  two, and `teleport_time` read as `waterjumptime` would block `playerMove`'s
  own check and accelerate with no upward speed. Restoring all three discards
  the QuakeC water jump, and `playerMove`'s `checkWaterJump` does it.
- **Deliberate deviation from QSS and FTE:** `teleport_time` is never read on
  this path. They derive `waterjumptime` from it against server time, which
  advances per frame while commands advance by their own `msec`; the client
  cannot reproduce that. So a teleporter's 0.7 s "no backing up" lock does not
  apply to a pmove step.
- A step that does not run `playerMove` sets `jumpHeld` to the command's jump
  bit and `waterJumpTime` to 0, on both sides, so a button held through death
  does not jump on respawn. Both reset on spawn and level change. Neither
  field is sent: the client carries its own predicted values from frame to
  frame, as QW does.
- id1 velocity writes in `PreThink` that are discarded: jump, water jump,
  water drag. `playerMove` does its own. Icaro's `base/qc` adds `JUMP_SPEED`
  270, the same as `jumpButton`. **Any other** `PreThink` velocity write is
  discarded too, including id1's `pausetime` freeze
  (`qw-qc/client.qc:958-959`) and any mod that pushes or pulls there. See the
  open questions.

### Changes inside `playerMove`

- **Ladders.** The QW path has none; only the NQ arms read `onladder`. Add a
  branch that keeps today's NetQuake ladder feel (`nqWaterMove` with
  `onladder`, then the fly move, no gravity), traced after QSS's
  `PM_LadderMove` (`pmove.c:608`). `onladder` is set on both sides from the
  command's view yaw: the server's `ladderAhead` (`sv_phys.ts:1128`) uses
  `angles[1]` today and the client's `ladderAheadOfPlayer` (`pmove.ts:2127`)
  takes a yaw, so the pmove step passes both the same one.
- **Split length.** The server halves above 100 ms in float
  (`sv_user.ts:785-788`); the client's QW path halves above 50 ms with
  `Math.floor` (`cl_pred.ts:1593-1603`). Both use the server's rule, from one
  function.
- **Jump held on the client.** The QW path stores `cmd.buttons`
  (`cl_pred.ts:1716`); it must store `pmove.oldbuttons`, as the server does.
- **`maxvelocity`.** The same clamp and NaN check as `svCheckVelocity`,
  including after jump and water jump.
- **Movevars.** `svWriteMovevars` (`sv_main.ts:562`) already sends the QW set,
  with `airaccelerate` 0.7, `wateraccelerate` 10, `waterfriction` 1 and
  `entgravity` 1.0 as constants. The server's movevars come from the same
  function. `entgravity` becomes per client, sent to that client when its
  `.gravity` changes.

`sv_nostep` and the `sv_gameplayfix_*` options act on the NQ arms only unless
the PR gives `playerMove` an equivalent. The PR lists what it dropped.

## Physents

Only the client builds a list today (`clSetPhysentsWorld`,
`clSetSolidEntities`, `clSetSolidPlayers` in `cl_pred.ts`). The server needs
its own builder, after QW's `AddLinksToPmove`:

- **When:** once per pmove step, after `PreThink` and the think, which can move
  and spawn things. Also inside `runstandardplayerphysics`.
- **From:** the world as physent 0, then `solidEdicts` of the area nodes
  overlapping the player's box grown by 256 units, as QW. A step is at most
  100 ms, so `sv_maxvelocity` 2000 covers 200. A higher `sv_maxvelocity` must
  grow the box by `speed * step`.
- **Which:** the client must see the same set, so both use one predicate,
  that of `svSetStateSolid` (`sv_main.ts:1324`): `SOLID_BSP`, `SOLID_BBOX` or
  `SOLID_SLIDEBOX`, `size[0] !== 0`, not owned by the player, not the player's
  owner, never the player. Brush models with no player hull are skipped as
  `clSetSolidEntities` skips them. A negative `skin` is the physent's
  contents. Dead players are skipped, as the client skips `PF_DEAD`.
- **Order and cap:** brush entities before boxes; `MAX_PHYSENTS` 128. `info`
  is the edict number.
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
(`src/core/server/world.ts:506`, from `870`), which skips an entity whose
`touch` is 0 (`world.ts:525`). The predicting client runs no touches.

Order, after write-back:

1. Link with triggers.
2. For each distinct physent in `touchindex`, `svImpact(player, other)`
   (`sv_phys.ts:482`), which runs both touch functions, as NetQuake does. The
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
   FTE `SV_RunFullQCMovement`).
3. `SV_RunClientCommand`. Velocity is not restored. No movetype switch.
4. If the function did not call `runstandardplayerphysics` this step, link
   with triggers. QSS and FTE leave it to the builtin; without this a mod's
   frozen player would leave `trigger_hurt`.
5. `PlayerPostThink`.

The server has none of this today. It must add:

- the function lookup (`prExtfuncs`);
- the SSQC `input_*` globals (`input_timelength`, `input_angles`,
  `input_movevalues`, `input_buttons`, `input_impulse`, `input_sequence`,
  `input_servertime`), looked up at load and set per step (QSS
  `sv_user.c:573-598`). Only CSQC has them (`cl_csqc_input.ts`);
- the SSQC `runstandardplayerphysics` builtin (#347), for any edict, bots
  included. It runs the same physent build, `playerMove` and write-back, then
  links and impacts, as QSS's `PF_both_pmove`. Its jump-held, ladder and water
  jump state are `.pmove_flags` and `teleport_time` as in QSS
  (`pr_ext.c:1909-1975`), since a mod calls it on entities with no client.
  Today the server loader does not look up `.pmove_flags`; for a player of a
  progs without the field, use `client.jumpHeld`. The client builtin
  (`cl_csqc_input.ts:315`, registered at `470`) follows the same rules,
  including the ladder test it lacks.

The client predicts these mods with standard `playerMove`, as FTE and QSS do.
A mod whose function changes physics mispredicts unless its CSQC matches it,
which is what those engines ask of mods. Lerping them all would be worse.

`SV_PlayerPhysics` needs no builtin: set the `input_*` globals and call it in
place of `svClientThink`'s whole body (FTE `9993-9998`), including from
`svRunClients` for a client with no move yet (`sv_user.ts:1205`).

## Client prediction and the wire

The mode is per frame, because movetype is. A hello byte could not say that a
player is dead or in noclip.

- `svc_playerinfo` gains `PF_NOPREDICT` (bit 15, the free one in
  `protocol_defs.ts`), set on **every** player's entry for `SV_PlayerPhysics`,
  `.customphysics`, a non-standard hull, and movetypes other than `WALK`,
  `NOCLIP` and `FLY`.
  `PF_NOCLIP` and `PF_FLY` already exist. It is a wire change, so
  `ICARO_REVISION` (`protocol_defs.ts:78`) goes up, and an old client fails the
  revision check (`cl_parse.ts:599-603`).
- The client: `PF_NOPREDICT` or `health <= 0` gives the server's position (the
  guard at `cl_pred.ts:2035-2037` loses its `nq &&`); `NOCLIP` or `FLY` the NQ
  arms; otherwise `playerMove`.
- Other players (`clSetUpPlayerPrediction`, `cl_pred.ts:712`) extrapolate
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
- Remove its menu row (`src/games/shared/menu/menu_cvars.ts:289`).
- CSQC's `runstandardplayerphysics` then runs `playerMove` for `WALK`, which
  matches the server builtin. Update `docs/wiki/quakec.md` and
  `docs/design/csqc-full-design.md`, which name the cvar.
- `tests/core/client/cl_pred_nq_test.js` keeps its `FLY` / `NOCLIP` cases;
  its walk cases move to `playerMove`.

## Cases that do not run this driver

- A client with `runsMoves` false still goes through `svPhysicsClient` from
  `svPhysics` (`sv_phys.ts:1653-1655`): before its first move of a level
  (`sv_main.ts:469`), and while single player is paused.
- A `MOVETYPE_WALK` entity that is not a client (a QuakeC walker bot) stays on
  `svWalkMove` with its own think, ladderless (`sv_phys.ts:1676-1688`). A bot
  that wants `playerMove` calls the builtin.
- Filled moves (`svFillMoves`, a lagging client) run the same driver with no
  buttons, as today. The client cannot predict them, as today.

`PlayerPostThink` stays once per step, which is today's cadence; `FL_ONGROUND`
and `waterlevel` are written before it. FTE runs it once after a packet's
commands (`sv_user.c:8651-8652`). We do not copy that.

`nq_phys.ts` stays.

## Old demos, playback only

`PROTOCOL_VERSION` is 15, `PROTOCOL_FITZQUAKE` 666, `PROTOCOL_RMQ` 999
(`protocol_defs.ts:11`, `104`, `105`). `PROTOCOL_ICARO` is 1015 (`:49`). The
server writes only 1015 (`sv_main.ts:477`). The client's `clParseServerInfo`
(`cl_parse.ts:702`) accepts all four.

The 15, 666 and 999 readers move to `client/demo/` (not `client/net/`, so a
demo parser is not a transport). `clFindReader` (`cl_parse.ts:3540-3552`) on a
socket returns only the Icaro reader; an old hello there is the error an unknown
version already gets (`cl_parse.ts:739-742`). The demo reader keeps the three
readers (`cl_parse.ts:3454` on) and the FTE extension words a demo may start
with (`723-736`).

The server has no 15/666/999 send path; the FitzQuake comments in `sv_send.ts`
describe fields Icaro always writes. `prExtensionGateOpen`
(`pr_builtins.ts:636-639`) stays, since a demo can set the client VM's
protocol to an old number. `svProtocolF` (`sv_main.ts:375`) keeps the command,
reports 1015, and stops offering the old numbers.

Recording writes 1015 only. `Client.protocol` (`client.ts:379`) is the demo's
number during playback and 1015 otherwise.

Eleven test files import the old constants: `protocol_icaro_test.js`,
`qc_extension_builtins_test.js`, `csqc_test.js`, `cl_parse_test.js`,
`cl_demo_test.js` and the `cl_csqc_{skel,poly,input,fx,ents,delta}_test.js`
six. Their socket cases reject the old numbers; their demo cases parse them
through the playback reader. `sv_main_test.js:1322` checks the `sv_protocol`
text.

## PRs and gates

Each behaviour gate is: the content sweep (`docs/wiki/games.md`),
`deno task netplay` against `docs/netplay-baseline-2026-12.md`, the browser
smoke test (`deno task smoke`), and the tests named. Each PR records feel
changes and how `tools/bench` checksums moved.

1. **Explicit state** (mechanical): split the file in place, so the part that
   moves holds no module state and nothing client-only. Gate: same test
   outcomes, count and bench checksums. Tests: `pmove_test.js`,
   `cl_pred_test.js`, `cl_pred_nq_test.js`.
2. **Move it to `src/sim/pmove/`** (mechanical: a move only, after stage 1,
   while no other PR touches `src/`). Same gate and tests, with `pmove_test.js`
   moved to `tests/sim/`.
3. **The pmove driver** (behaviour): server physents, state mapping, touches,
   the `playerMove` changes, `PF_NOPREDICT`, the revision, client obedience
   and `cl_nqpmove`. One PR, or the client mispredicts. It skips progs that
   define either override function, which stay on today's path and get
   `PF_NOPREDICT` until PR 4. Tests, in `sv_user_test.js`, `sv_phys_test.js`,
   `pmove_test.js` and `cl_pred_test.js`:
   - from the same float state, client and server origins match exactly over a scripted walk, jump, held jump,
     water jump, ladder, low gravity, teleport and lift ride, at 14, 60 and
     120 ms commands, with id1-style and `base/qc` pre-thinks;
   - a trigger, an item and a solid button fire once per step; a freed
     toucher stops the list;
   - dead, intermission, noclip and fly steps behave as before;
   - a walker bot and a `runsMoves` false client are unchanged.

   The content sweep must include each mod's grapple and ladders.
4. **Overrides** (behaviour): the lookups, SSQC `input_*`, builtin #347,
   both functions. `SV_RunClientCommand` mods start predicting. Tests, in
   `sv_user_test.js` and `qc_extension_builtins_test.js`: call order including
   the think; triggers once with and without the builtin; write-back of
   `groundentity` and `watertype`; `SV_PlayerPhysics` replaces acceleration
   and the player still moves.
5. **Demo readers** (behaviour): move them to `client/demo/`, refuse the old
   numbers on a socket. Independent of 1-4. Gate: netplay, smoke, content
   sweep, the eleven test files, and playback of LibreQuake's `demo1.dem`
   (protocol 15) and `demo3.dem` (999) from `deno task fetch-data`, plus id1's
   attract demos with registered data kept outside git. No demo file is added.
   No 666 demo is in the gate; its reader is covered by `cl_parse_test.js`
   cases only.
   Server checksums do not move.

## Open questions for the owner

1. Restoring `velocity` drops **every** `PreThink` velocity write, not only
   id1's jump and water moves: `pausetime` freezes and mods that push or pull
   there stop working. FTE's two constants keep the rest, but not water drag.
   Keep QSS's restore, or switch? PR 3's sweep should say which mods notice.
2. `waterfriction` is 1 on the wire and in the client, against QW's usual 4
   and NetQuake's use of `sv_friction`. Water will feel slicker. Which value?
3. Should a teleporter's "no backing up" lock be rebuilt for pmove steps? It
   would need the lock on the wire.
4. `PlayerPostThink` once per step (today) or once per packet (QW, FTE)?
5. The movement mode is a `PF_NOPREDICT` flag per frame, not the hello byte
   first suggested, because a level-wide byte cannot say a player is dead,
   resized or in `customphysics`. Agreed?
6. `SV_PlayerPhysics` is always honoured. FTE can switch it off
   (`pr_no_playerphysics`). Is a switch wanted?
7. A mod that resizes a live player (crouching) leaves that player on NetQuake's
   traces and unpredicted. Acceptable, or should `playerMove` take the box?
