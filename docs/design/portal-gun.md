# Portal gun: design

Accepted, not built. This design covers two linked portals that a gun places on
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

**0. Spike (throwaway branch, not merged).** Test the transit in the server's
pmove only, from a headless test.
- Build a box room with `content/base/gen/room.js`.
- Add two `SOLID_PORTAL` entities with a hard-coded transform in TypeScript.
- Walk into one, fall into a floor portal, and leave from a wall portal.

This checks the hull-space cut-out, straddling the plane, and exit clearance for
the 32×32×56 box. It decides the stage 2 API before anything is committed.

**1. Server collision. Reviewer.**
- `SOLID_PORTAL` and the `camera_transform` field in `src/vm/edict.ts`
  (`ExtFields`).
- A portal list in `svLinkEdict`, and `World_ClipMoveToEntity`'s point trace.
- The world cut-out in `svMoveInto` and `svTestEntityPosition`, with the matching
  point-contents tests.
- Objects passing through (`WPhys_PortalTransform` in `svPushEntity` and
  `svFlyMove`) are left out of the first version: players only.
- A `checkextension` entry if FTE names one.
- Tests in `tests/sim/world_test.ts` and the server physics tests.
- With no portal open, traces must not change in cost or allocation:
  `tools/bench` checksums stay the same.

**2. Player movement. Reviewer.**
- `physent.isportal` in `svBuildPhysents` and `physents.ts`.
- `PM_PortalCSG` in `tracePlayerMove`, `nqTraceMove`, `testPlayerPosition` and
  the unstick helpers.
- `PM_PlayerTracePortals` and `PM_PortalTransform` in `playerMove`.
- `playerMove` gains an output: the view rotation of a crossing this move. The
  server applies it to `v_angle`.
- **Allocation:** `camera_transform` runs QuakeC from inside pmove. It runs only
  when a trace hits a portal, and must use the existing scratch globals with no
  per-call allocation.
- **Roll:** a floor-to-wall exit gives the view a roll. It eases back to level
  over a short time, a deviation from FTE noted in the code.
- Tests: `tests/sim/pmove/pmove_test.ts`, plus `content/base/tests/entities_test.js`
  for a QuakeC-built pair.

**3. Prediction and wire. Reviewer. `ICARO_REVISION` 18 → 19.**
- The client's physents get portals, and prediction calls the client program's
  `camera_transform` (FTE's `csqc_world`).
- A crossing the client predicted is not turned again on arrival.
- A crossing it missed, or one undone because the portal moved or closed between
  the acknowledged frame and now, is corrected from the snapshot.
- Replay uses the portals of the newest snapshot, as FTE does.
- **Wire:** the turn note carries a true rotation (a quaternion) instead of Euler
  totals, so late moves and unacknowledged frames are turned correctly. This is
  the deviation from FTE, which has no high-ping turn. It goes in the
  `docs/design/protocol-design.md` tables.
- **Netplay scenario:** `tools/netplay/scenarios/portal.js`, modelled on
  `teleport.js`, at 0, 100 and 200 ms.

**4. Rendering.**
- A third `ScenePass`, `"portal"`, that runs before the main fill, like the
  skyroom:
  - move the camera through `camera_transform`;
  - refill the world, entities and lights for that origin;
  - draw into a target sized by `vidViewScale`, so it follows dynamic
    resolution (the mirror's target does not, so don't copy that);
  - clip with the oblique near plane from `mirror.ts`.
- The portal surface is an entity row with a free instance flag (bit 128). It is
  drawn with a material that samples the target at `screenUV`.
- **Recursion:** `r_portalrecursion` (FTE's cvar), default 1. Deeper levels
  sample the previous frame's target, and past the limit the surface is a flat
  fill.
- **Player body:** visible through a portal, as `instancesAddMirrorBody` does
  for mirrors. It trails the predicted camera by about one round trip, as the
  mirror body does.
- **Server PVS:** the far portal's PVS is added to the client's.
- **WebXR:** off, as are mirrors and skyrooms.
- **Low-end:** under a frame-time budget, the portal pass drops to half
  resolution. Further, it updates every other frame.
- Checked with `icaro-browser-check`. Tests cover the transform maths only.

**5. Gameplay.** In its own game directory, `content/portal/`, so the base
stays a game with no weapons.
- `portal.qc`:
  - fire two colours from `PlayerPreThink`;
  - trace to a surface and check placement: a flat face, room behind it, and
    not overlapping the other portal;
  - spawn or move the `SOLID_PORTAL` entity with `camera_transform`;
  - close both portals on death or map change.
- CSQC:
  - `CSQC_Ent_Update` for portals, with the same `camera_transform`;
  - the rim model;
  - a crosshair that shows which portals are open.
- Compiled with `deno task base-qc`. `progs.dat`, `csprogs.dat` and their
  `.sha256` files are committed together.
- Update the agent description in `src/games/icaro/agent_game.ts`.

**6. Docs.** Move what is still open to the wiki pages (`server.md`,
`netplay.md`, `renderer.md`, `quakec.md`, `base-content.md`), and delete this
file.

## Costs and risks

- **Rendering cost.** One portal level is a second front-end fill and draw.
  Two open portals in view is three views. That is the main cost on low-end
  devices, and stage 4's budget has to hold.
- **Prediction risk.** Prediction calls QuakeC inside pmove. If the client
  program's `camera_transform` differs from the server's, every crossing is
  mispredicted. Test this in the netplay scenario.
- **Moving and closing portals.** A portal that moves or closes while a player
  straddles it must push the player out, not trap them in the wall. The portal
  is not a pusher, so the gameplay code has to handle it.

## Decisions

- Home: `content/portal/`, a game directory of its own. The base game
  (`content/base`) keeps no weapons.
- Names: FTEQW's `SOLID_PORTAL` and `camera_transform`.
- Recursion depth 1 by default, with the low-end fallback in stage 4.
- Players only in the first version; objects passing through come later.
