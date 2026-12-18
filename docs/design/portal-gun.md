# Portal gun: design

Accepted. Stages 1, 2 and 4 are built; the rest is not. This design covers two linked portals that a gun places on
world walls, floors and ceilings. Players pass through them without a cut, and their momentum is turned by the pair's rotation. Each side
shows a live view of the other. It must work in netplay at 200 ms and on
low-end devices.

## Reference: FTEQW's `SOLID_PORTAL`

FTEQW already does this, so this is a port, not a new Icaro extension. All
references are to FTEQW `f09ac7c`.

- **`SOLID_PORTAL = 21`** (`engine/common/pr_common.h`). Icaro already has its
  neighbour `SOLID_BSPTRIGGER = 22` (`src/sim/limits.ts`). FTE's comment lists
  what it does:
  - traces against a portal are point-sized;
  - some movetypes transform the entities that cross it;
  - a trace that hits the portal box is joined with the world;
  - traces ignore the part of the world inside the portal's box.

  The box sits just behind the wall's face and is the region the portal cuts
  out of the world.
- **`.vector(vector org, vector ang) camera_transform`**
  (`engine/server/progdefs.h`). This is a QuakeC callback on the portal.
  - The engine calls it with `self` set to the portal and passes these values:

    | Input | Value |
    | --- | --- |
    | `parm0` | origin |
    | `parm1` | angles |
    | `v_forward` | velocity |
    | `v_right` | the rest of the move |
    | `v_up` | gravity direction |

  - It returns the transformed origin. Velocity, move and the up direction come
    back through the same globals.
  - It is also how the renderer places the camera behind a portal
    (`engine/client/pr_csqc.c`), and FTE uses it to open the server PVS.
- **Server side:**
  - `World_LinkEdict` keeps portals in their own list.
  - `World_ClipMoveToEntity` traces a point against the portal's box and never
    reports startsolid.
  - `WPhys_FlyMove` calls `WPhys_PortalTransform` when a move hits a portal
    (`engine/server/world.c`, `engine/server/sv_phys.c`).
- **Player movement:**
  - `AddEntityToPmove` sets `physent.isportal` (`engine/server/sv_user.c`).
  - `PM_PortalCSG` removes the portal's box from the world trace
    (`engine/common/pmovetst.c`), in both `PM_PlayerTrace` and
    `PM_TestPlayerPosition`.
  - `PM_PlayerTracePortals` and `PM_PortalTransform` move the player through
    and turn velocity and view (`engine/common/pmove.c`).
  - `PM_PortalTransform` rounds the exit to 1/8 unit. It backs out if
    `PM_TestPlayerPosition` fails there. When the up direction changes (floor to
    wall), it raises speed to at least 200.
- **Prediction:** the client runs the same pmove against CSQC's world
  (`engine/client/cl_ents.c` sets `pmove.world = &csqc_world`). Crossings are
  predicted only when the client program has the portal entities and the same
  `camera_transform`.
- **Rendering:** `GLR_DrawPortal` (`engine/gl/gl_rmain.c`) draws the view
  behind a portal surface. Recursion depth is the cvar `r_portalrecursion`
  (default 1).

Following FTE keeps the names that content sees (AGENTS.md, Fidelity). FTE mods
that use portals would load. The one Icaro deviation is in how the view turn is
carried over the wire (see stage 3).

## What Icaro has, and what is missing

- **Collision.** There are two separate trace stacks, and both need the cut-out.
  - The server and QuakeC stack is `svMoveInto`, `svClipMoveToEntity` and
    `hullRecursiveCheck` in `src/sim/world.ts`.
  - The player stack is `tracePlayerMove`, `nqTraceMove`, `testPlayerPosition`
    and `pointContents` in `src/sim/pmove/pmove.ts`. The unstick helpers there
    (`stillAndStuck`, `nudgePosition`, `clearOfSolid`) also run when the box
    straddles a hole in a wall.
  - A hook in `svMoveInto` alone never affects a walking player.
  - An extra non-solid entity can't help: the world trace runs first, and
    entities can only shorten it.
  - A hit sits off the wall by the hull's extent, and `Trace` records no face.
    So the cut-out works in hull space, as `PM_PortalCSG` does: it uses the
    portal box grown by the trace box.
- **Transit.** This is the hardest part, and the rest of the design depends on
  it.
  - A crossing made in a QuakeC touch is never predicted, because the client
    runs no touches (`pmove.ts`). It must happen inside `playerMove`, which both
    the server and `prediction.ts` run.
  - The teleport view turn (`src/server/teleport.ts`,
    `src/sim/teleport_turn.ts`, `svc_icaro_teleport`) adds Euler angles one
    axis at a time. It never turns velocity, which is wrong for floor-to-wall.
  - `playerMove` takes its view angles from the command and cannot output a
    turn. It needs one, and a predicted crossing must not be turned a second
    time by the `fixangle` path.
- **Rendering.**
  - `src/render/mirror.ts` already has the maths: a virtual camera and an
    oblique near plane. But it redraws the main view's scene with that view's
    PVS and entities.
  - The skyroom (`src/render/frontend/view_passes.ts`) refills the front-end
    for a second origin, but draws into the same target.
  - A portal needs both: a refill from a far origin, drawn into its own
    target. There is no stencil anywhere (`video.ts` creates the renderer with
    `stencil: false`), so the portal surface samples a target.
  - The server sends only entities in the player's PVS. The far portal's PVS
    has to be added, as `svAddSkyRoomToPVS` (`src/server/pvs.ts`) does for the
    skyroom.
- **Game.**
  - The base QuakeC (`content/base/qc`) has no weapons and no damage.
  - The base CSQC (`content/base/csqc`) draws the HUD only: no
    `CSQC_Ent_Update` and no `CSQC_UpdateView`.
  - CSQC target views exist but are partial, and have not been run with a
    remote player (`docs/wiki/quakec.md`).

**No mod-only prototype.** A QuakeC and CSQC version with no engine changes
would be weaker than a teleporter with a window:
- CSQC 3D polygons use fixed texture coordinates, not a projective lookup
  (`src/client/csqc/polygon.ts`), so the view would distort.
- The base CSQC would have to be written from scratch.
- Target views are untested in netplay.

This design skips the prototype.

## Stages

Each stage is one PR to `dev`. "Reviewer" marks a stage that needs a separate
reviewer under AGENTS.md (movement, prediction, wire).

**0. Spike: done, on branch `agent/portal-spike` (commit `7b11edf`, not to be
merged).**
- **What it built:** FTE's `PM_PortalCSG`, `PM_PlayerTracePortals` and
  `PM_PortalTransform`, ported into `src/sim/pmove/` with the transform as a
  TypeScript hook. They run in `pmFlyMove` and in `pmGroundMove`'s direct
  move.
- **Tests:** four, in `tests/sim/pmove/pmove_test.ts`, against a hand-built
  hull (a floor and a wall, a floor portal and a wall portal):
  - Falling into the floor portal leaves the wall portal, level and upright,
    at the same speed.
  - Walking into the wall portal comes up out of the floor portal, looking up,
    at 200 units/s or more (FTE's floor-to-wall boost).
  - The wall beside the hole still stops the player.
  - A player standing half in the wall portal stays on the floor.
  - After the run: with the wall portal moved so its hole lies on the wall,
    standing, walking in, falling in and entering 30 to 40 units off centre
    all work with FTE's code alone.
- **Results:**
  - `tests/sim`, `tests/client/predict` and `tests/server` pass.
  - `deno task bench-ab server --ref dev`: checksums match and times are
    within noise.

- **Limit:** the tests use a hand-built hull, not a compiled map.

Findings that change the later stages:
- **The hole must lie wholly on the surface.**
  - The cut-out removes all of the world in front of the hole, so a hole that
    runs past the wall's edge cuts what is there too.
  - The spike's first wall portal had FTE's 128-square hole centred 56 above
    the floor. Its hole reached 8 units below the floor, and a player half in
    it sank to z 16.03.
  - With the hole wholly on the wall (centre at z 64), the player stays at
    z 24 with FTE's code alone.
  - So placement (stage 5) and the hole's size (stage 2) must keep the hole on
    its surface. The spike's second world trace (`pmPortalFront`, in
    `7b11edf`) isn't needed and stage 2 drops it.
- **FTE's pmove fixes the hole's size.**
  - FTE's pmove always cuts a hole 128 square, and the box's origin must stay
    within 40 units of its centre. A 64-wide oval portal would still cut 128
    square.
  - FTE's server sizes the hole by the portal's `.impulse` instead
    (`World_PortalCSG`), and stage 1 follows it. Stage 2 gives pmove the same
    size, so both sides agree (a deviation from FTE's pmove).
  - That makes the exit fit matter: the box is 32 wide and 56 tall. A player
    who enters a floor portal near its edge may not fit the wall portal's
    hole at the same offset, and FTE then refuses the crossing.
  - Stage 2 moves the exit offset into the exit hole instead, and tests both
    directions at the edges.
- **The new view does not last.** The view turn comes out of pmove as new
  `angles`, but the next move takes its angles from the command again. Stages
  2 and 3 must turn the server's `v_angle` and the client's view, as the design
  says.
  - The turn itself is right: `pmViewAngles` gives back the same view vectors
    as `angleVectors`, within 1e-7 over 2000 random angles with roll.
- **QuakeC now runs inside pmove.** pmove's own comment says a bound move never
  runs QuakeC. `camera_transform` breaks that: on the server it would run
  QuakeC in the middle of a move. Stage 2 must stop that callback from
  starting another move, such as `runstandardplayerphysics` (#347).
- **Physent order.** Both cut-outs only see portals listed after the physent
  they cut. Portals must come last in the server's and the client's physent
  lists.
- **Not yet through portals:**
  - the step-up and step-down traces in `pmGroundMove`;
  - the categorize trace;
  - `nqTraceMove`, which flying and noclip moves use.

  A ground check above a floor portal already falls through it, as it should.

**1. Server collision. Reviewer.**
- `SOLID_PORTAL` (`src/sim/limits.ts`) and FTE's `World_PortalCSG`
  (`src/sim/portal.ts`), whose hole is `.impulse` units square.
- Portals linked in their own list (`World.portalEdicts`). `svMoveInto` cuts
  their holes out of the world's trace before clipping any entity, so a
  monster or door in a hole still blocks (FTE cuts after, a deviation), and
  clips the portals last. `svTestEntityPosition` cuts the hole too. A portal's brushes are clipped by a trace's origin only, and a portal
  never leaves a trace starting in solid.
- Left out:
  - The `camera_transform` field moves to stage 2, its first reader.
  - Objects passing through (`WPhys_PortalTransform` in `svPushEntity` and
    `svFlyMove`) are left out of the first version: players only.
  - FTE names no extension for `SOLID_PORTAL`, so `checkextension` gets no
    entry.
- Tests in `tests/sim/world_test.ts`.
- With no portal open, traces must not change in cost or allocation:
  `tools/bench` checksums stay the same.

**2. Player movement. Reviewer. Built.**
- `camera_transform` in `ExtFields`, read by the server's
  `svPortalTransform` (`src/server/pmove_driver.ts`), which sets `self` to the
  portal and restores it.
- `pmAddPortals` (`physents.ts`) lists every portal last, however far, when
  the move has a transform (`PlayerMove.portalTransform`). The client has none
  yet, so it lists none.
- pmove cuts the holes, `.impulse` square, out of the world in
  `tracePlayerMove`, `nqTraceMove` and `testPlayerPosition`. A portal is
  clipped by the player's origin only, so a box portal can be crossed.
- Every committed move follows a portal: the fly move, the ground move's
  direct move, steps and press-down, the step-slide move and the unstick
  slide. The water step and the unstick push don't; the next move crosses.
  The categorize, ground and unstick probes take a portal for open air
  (FTE's categorize crosses). A move stops once it has crossed.
- The exit portal is the nearest one whose plane the exit lies on and whose
  hole could have sent it there; two portals in one floor share a plane. The
  entry is the exit only if no other portal is.
- The exit offset is moved into the exit hole.
- A crossing sets `PlayerMove.crossedPortal` and turns `angles`; the server
  writes them to `v_angle` unless `.fixangle` is set, as FTE does.
  `.oldorigin` is not set while the box is in a hole.
- `playerMove` and #347 do nothing when called from a running move.
- Tests: `tests/sim/pmove/pmove_test.ts` and
  `tests/server/pmove_driver_test.ts`.
- Moved on: the roll's easing to stage 3, which turns the client's view; the
  QuakeC-built pair test to stage 5, which writes the QuakeC.

**3. Prediction and wire. Reviewer. `ICARO_REVISION` 18 → 19. Built.**
- The client finds the pairs in the newest snapshot (`src/client/predict/portals.ts`):
  an oriented sprite (`SPR_ORIENTED`) with a skin of 1 to 255 is a portal, its
  partner the other one with the same skin, its hole the sprite's width times
  `scale` (stage 4's contract). Paired ones become physents after every other,
  each the hole's box 8 deep behind the face. A physent listed after them
  would switch them all off (`pmBind`), so the client's movers' own physents
  are switched off in place instead of moved.
- Deviation: the client turns by the contract's half turn about the portal's
  up (`src/sim/portal_pair.ts`, as the renderer does), not by the client program's `camera_transform` (FTE's `csqc_world`): no
  client program has portals yet. A program's own `runplayerphysics` lists no
  portals.
- A command's step that crosses turns the angles for its steps after it, on
  both sides (`svRunMoveSteps` takes the turned `v_angle`).
- The view turns once per crossing, when the prediction first makes it.
  The crossings waiting for the server's turns are matched in order with
  each replay's (`clReplayCrossing`), so a correction that moves one to
  another move, or turns it otherwise, turns the view only by the
  difference. One the replay no longer makes (the portal moved or closed) is
  turned back at once. Acknowledged moves' crossings still waiting are
  matched too: the server's turn comes with the acknowledgement of its move,
  so one still waiting is one the server makes later, or never.
  The server's turn for a crossing, matched by its move to within two, turns
  the view only by any difference from the predicted turn. A crossing the
  prediction missed turns the view when the server's turn comes. A set turn
  (a teleporter) forgets the crossings waiting, and turns in a message are
  taken in order. The moves not answered yet are turned again from their
  sent angles after any change (`clRebuildMoves`). The position comes from
  the snapshot, as for any error.
- **Roll:** the roll a turn gives the view (floor to wall) goes to the view
  alone and eases back to level, 1/e in 0.12 s (`clPortalRoll`, added in
  `vCalcViewRoll`); the moves keep the view's own roll. A deviation from FTE,
  whose view keeps pmove's angles.
- **Wire:** `svc_icaro_teleport` numbers crossings as well as `svc_setangle`'s
  turns, and each move says how many crossings its client had predicted
  beyond the turns it had read; see revision 19 in
  `docs/design/protocol-design.md`. The deviation from FTE, which has no
  high-ping turn. The two kinds have different shapes, each the one that
  turns a late move exactly:
  - A crossing is a quaternion, with the move that crossed. It turns the view
    about any axis, which added Euler angles can't express.
  - A set (a teleporter, a respawn, any `fixangle`) keeps revision 9's Euler
    delta. A client that had seen it would have the set angles plus its own
    mouse movement, so the delta is exact. As a rotation, a move looking down
    70 degrees with 30 of yaw since, set level and about, would come out 20
    degrees off in yaw and rolled 28.
- Tests: `tests/server/teleport_test.ts` (the pitch 70 set among them),
  `tests/client/predict/prediction_test.ts` (predicted, missed, undone,
  waiting, moved by a correction, turned otherwise, a set among crossings, a
  long command's first step), `tests/server/pmove_driver_test.ts` and
  `tests/server/player_test.ts` (a crossing in `SV_RunClientCommand`).
- Left out:
  - The partial move between ticks can cross without turning the view; the
    next tick's prediction turns it.
  - A move made with the turned view before the crossing a correction moved
    later runs turned on the server too.
  - Moves made after an undone crossing still count it as predicted, on both
    sides, so a later crossing in them is left out of their turn.
  - Turns are matched by count, not by crossing: a move whose client missed
    a crossing and predicted a later one is run with the later one's turn
    in place of the first's, on both sides, until the client catches up.
  - More than 8 turns unseen (`TELEPORT_WRITE_MAX`): the client takes the
    ones it never got as no turn, so its late moves can differ from the
    server's, and forgets the crossings it predicted before the first
    crossing's turn it got, without turning them back (their turns taken as
    the oldest lost ones).
    With a set turn among those it got, a crossing predicted within two
    moves before the first one's can be counted lost when a later crossing's
    turn would have matched it; moves sent before are then turned one
    crossing off until acknowledged.
  - The client's portals have byte angles, the server's exact vectors, so a
    pair at angles off multiples of 90 degrees predicts a turn up to about
    1.4 degrees off, which the server's turn then corrects.
  - A crossing's turn is the same on both sides only if `Math.sin`, `cos`
    and `atan2` round alike in the browser and in Deno; a set's is addition.
  - In WebXR the crossing's roll doesn't ease (`vCalcViewRoll` skips it).
  - A turn that leaves the view past `cl_minpitch`/`cl_maxpitch` is clamped by
    the next input frame.
  - A view straight up or down has no yaw of its own, so a turn back from
    there (an undone crossing) may leave it rolled about its forward.
- **Netplay scenario:** `tools/netplay/scenarios/portal.js` holds forward
  through four pairs on the portal game at a 60 Hz tick: walls facing each
  other, two portals on one wall, walls at a quarter turn, and a fall through
  a floor portal out of a wall. At 0, 100 and 200 ms the player comes out of
  the second portal and walks on out of it, 320 to 330 units in the second
  after the crossing (the fall about 255), never back in; across it about 10
  units, and about 75 on one wall, which it walks into 15 degrees off its
  normal. Prediction errors stay under 0.7 units, but for a rare 550 in the fall
  (likely the player dropping into the floor portal the moment it opens,
  before the client has it; not traced). On `dev` before this stage the same scenario walks back and forth
  between the portals on one wall, along the wall of the quarter-turn pair,
  and back into the floor portal: the server turned the view and the client
  did not. `content/portal/tests/portal_test.js` checks the
  client's pair, box and turn against `portal.qc`'s.

**4. Rendering. Built.** (`src/render/frontend/portal_views.ts`,
`src/render/portal_pass.ts`, `src/sim/portal_pair.ts`; how it works is in
[renderer](../wiki/renderer.md)). A `"portal"` `ScenePass` before the view's,
into a target the view's size (`vidViewScale`) clipped by the mirror's oblique
plane; the surface samples it at `viewportUV`. `r_portalrecursion` (FTE's
cvar, default 1), the player's body, the server's PVS, off in WebXR, and
`r_portaladaptive` for the low-end budget. Deviations: depth 2 and over show
the frame before's images, so the depth isn't bounded; the server finds the
partner by key and doesn't run `camera_transform`.

**The entity contract stage 5 follows.** No wire change and no CSQC: the
client's view (stage 4) and prediction (stage 3) find a portal and its partner
from entity state alone.
- **The surface is the `SOLID_PORTAL` edict**, drawn with an oriented sprite
  (`SPR_ORIENTED`, type 3). The sprite lies in the plane of the portal's
  `angles` and faces their forward, out of the surface, as `portalCSG` reads
  them. `origin` is the hole's centre on the surface: pitch -90 on a floor, 90
  on a ceiling, 0 on a wall.
- **`skin` is the pair's key, 1 to 255:** both portals of a pair have it, and
  no other oriented sprite does (one key per player's pair, the opener's
  entity number say). The colour goes in `frame`. Skin 0 is an ordinary
  sprite; with no partner the surface draws as its sprite.
- **The transform is a half turn about the portal's up:** (f, r, u) in this
  portal's axes comes out at (-f, -r, u) in the partner's.
  `camera_transform` does the same, or the view and the crossing disagree.
- **Hole:** square, its side `.impulse`, which isn't sent, so the sprite's
  frames, all one width (the sprite's `maxwidth`), times `scale` are the side
  exactly (128 texels at scale 1 for a side of 128). `mins`/`maxs` are the box of the hole's square in the
  plane and 8 units behind the face, axis-aligned, which the client builds the
  same way from `origin` and `angles` for prediction.
- **Paired:** `SOLID_PORTAL` only while the partner is open, `SOLID_NOT`
  alone. The client treats a portal as solid only while its partner is in the
  same snapshot, which the server's PVS (below) sends.
- **Texels:** opaque ones show the far side, transparent ones (palette 255)
  the wall. Where no view is
  drawn (no partner, past `r_portalrecursion`, WebXR, a CSQC view into a
  target), the sprite is the flat fill.
- **Angles travel as bytes** (1.4°): faces at multiples of 90° are exact.
- **Server PVS:** a portal in the client's PVS adds its partner's, from
  `PORTAL_EXIT` (2) units in front of the partner.
- A CSQC program that adds portal entities itself keeps the model, `skin`,
  `origin` and `angles` as above.

**5. Gameplay.** In its own game directory, `content/portal/`, so the base
stays a game with no weapons.
- `portal.qc`:
  - fire two colours from `PlayerPreThink`;
  - trace to a surface and check placement: a flat face, room behind it, and
    not overlapping the other portal;
  - spawn or move the `SOLID_PORTAL` entity with `camera_transform`. Don't
    set its `.owner` to the player: traces skip an entity's owner and its
    owned entities, so the player couldn't use their own portals;
  - close both portals on death or map change.
- CSQC:
  - `CSQC_Ent_Update` for portals, with the same `camera_transform`;
  - the rim model (done without one: the surface draws its sprite's rim over
    the far side, `src/render/portal_pass.ts`);
  - a crosshair that shows which portals are open.
- A test in `content/portal/tests/portal_test.js` walks a player through a
  QuakeC-built pair (the pair needs the portal game's QuakeC, so not in
  `content/base/tests/entities_test.js`).
- Compiled with `deno task base-qc`. `progs.dat`, `csprogs.dat` and their
  `.sha256` files are committed together.
- Update the agent description in `src/games/icaro/agent_game.ts`.

Partly built: the server's half. `content/portal/qc/portal.qc` fires, places
(sliding a hole off an edge, a corner or the other portal), pairs and closes the
portals, with `camera_transform`, and pushes a player out of a hole that closes
or moves ([README](../../content/portal/README.md)). It is compiled with the
base's QuakeC by `deno task base-qc`, packed by `deno task portal-build`, and
tested in `content/portal/tests/portal_test.js`, where a player walks and falls
through a pair. Still to do: the CSQC part, once stages 3 and 4 land.

**6. Docs.** Move what is still open to the wiki pages (`server.md`,
`netplay.md`, `renderer.md`, `quakec.md`, `base-content.md`), and delete this
file.

## Costs and risks

- **Rendering cost.** One portal level is a second front-end fill and draw.
  Two open portals in view is three views. That is the main cost on low-end
  devices, and stage 4's budget has to hold.
- **Prediction risk.** Prediction calls QuakeC inside pmove. If the client
  program's `camera_transform` differs from the server's, every crossing is
  mispredicted. Icaro's client turns by the contract's half turn instead, which
  `portal.qc` follows (`content/portal/tests/portal_test.js`).
- **Moving and closing portals.** A portal that moves or closes while a player
  straddles it must push the player out, not trap them in the wall. The portal
  is not a pusher, so the gameplay code has to handle it.

## Decisions

- Home: `content/portal/`, a game directory of its own. The base game
  (`content/base`) keeps no weapons.
- Names: FTEQW's `SOLID_PORTAL` and `camera_transform`.
- Recursion depth 1 by default, with the low-end fallback in stage 4.
- Players only in the first version; objects passing through come later.
