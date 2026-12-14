# Agent interface: research and plan

Built, except `act`, realtime macros, scenario files, the rerelease `.nav` loader, the MCP App view and the benchmark profile; status and open work: [agent](../wiki/agent.md). Full text with history: `git show fe7b366:docs/design/agent-interface.md`.

The goal is to make Icaro the easiest Quake engine for LLM agents (Claude in a
browser, Claude Code, other MCP clients) to drive, and a good RL environment in
the ViZDoom mould. It must stay fast and keep observations cheap in tokens.

## Status

The core is `apps/headless/agent/api.ts`, which re-exports the agent modules
beside it in `agent/`: `agentStep` is in `observe.ts`, menu and movement
commands in `macros.ts`, the `rl` tier in `reinforcement.ts` and screenshots in
`screen.ts`. It is exposed as `window.icaro` by `apps/web/src/engine_start.ts`
(`icaro.help()` prints the usage). How it differs from the design below:

- Events come from two hooks, `conSetAgentHook` (`src/console/console.ts`) and
  `scrSetAgentHook` (`src/ui/screen/center_print.ts`), plus stat changes
  compared after each tic. There is no hook in `client/net/parse/`.
- `cmd( text )` returns its own call's output. It runs the text at once;
  in a game it then runs one tic in lockstep (or waits for a host frame in
  realtime), and for a command forwarded to the server waits for the reply and
  one more frame, since the server runs each move as it reads it and the
  player's QuakeC sees the command with the next one. In lockstep that is one
  tic, or two for a command a local server runs. The wait for a remote server's
  reply is a heuristic.
- Lockstep pins `host_framerate` to 1/72 (and `host_maxfps` to 72,
  `host_timescale` to 0), restoring them on detach. Each `hostFrame` therefore
  advances exactly one tic.
- With a local server, the entity list adds monster health, door, button and
  lift kinds, and the level's exits and teleporters. Secret triggers are left
  out as spoilers. The entity list, `map` and RL observations see doors, lifts
  and trains under the classnames id-style QuakeC gives them as they spawn
  (`door`, `plat`, `train`); a renamed secret door is a `secret_door`.
- The `map` tier: `observe({ map: 21 })` (also an option of `step`, `goto`,
  `turn_to` and `attack`, and of those MCP tools and `observe`) adds an ASCII
  grid of 32-unit cells, 5 to 41 across, turned freely with the view so the
  player is `^` at the centre facing up (the grid is resampled, not snapped to
  90 degrees). `agentMap()` returns an object with the rows for programs.
  Floors come from the walk graph's cell index (the node nearest the player's
  height: level, a ledge up to 64 units above, or a drop down to 256), walls and
  liquids from hull 0 point contents, and closed doors, lifts and `func_wall`s
  from the client's brush entity boxes. Only cells a flood from the player's
  cell reaches (a hull 0 trace between neighbours) are drawn, so rooms behind
  walls stay blank. Entities in the latest update are glyphs (`M` monster, `i`
  item, ...). With a local server and `truth`, brush entities get their kind
  (`D`, `L`, `B`; a secret door stays `#`) and exits and teleporters are drawn;
  without it every brush entity is `#`. The text form cuts blank rows and
  columns. `apps/headless/tests/agent/ascii_map_test.js` covers it on LibreQuake's
  lq_e1m1 and lq_e1m2, and doors and lifts on lq_e3m1 and lq_e4m1.
- The `screen` tier, in the browser only: `icaro.screenshot( width )` (a
  JPEG data URL) and
  `icaro.screen_rgba( width = 84, height = 0,
  overlay = true )`
  (`agentScreenRGBA`), which returns `{ width, height,
  data }` with RGBA
  bytes of the 3D view and, unless `overlay` is false, the 2D drawing (the HUD, menus and
  console), scaled to
  the size asked for (height 0 keeps the view's aspect; each side is clamped to
  16–1920). The headless server has no renderer, so the MCP `screenshot` tool
  always returns an error that names these two calls.
- Headless play: `apps/headless/host.ts` runs the
  host, a local server and a loopback client under Deno with no rendering.
  Its header gives the usage.
- MCP server: `apps/headless/agent_mcp.ts` serves stdio (`deno task agent-mcp`) and
  Streamable HTTP on `127.0.0.1` (`--http`, `apps/headless/agent_mcp_http.ts`, the 2025
  revisions only). It runs the
  headless host in lockstep and exposes `start`, `step`, `goto`, `turn_to`,
  `attack`, `observe`, `rl_spec`, `rl_step`, `cmd`, `key`, `menu` and
  `screenshot` (`step`, `goto`, `turn_to`, `attack` and `observe` take `map`;
  `screenshot` always errors, see above). Each result is the text observation
  plus `tic=N hash=H` (tics since `start`, and `agentStateHash`, a hash of the
  server's edicts and the client's stats). `start` with a `seed` turns on both
  determinism hooks below, with a virtual clock that advances one tic per frame;
  without one they are off. It is built on the official MCP TypeScript SDK
  (`@modelcontextprotocol/server` 2.5.0, pinned in `deno.lock`), whose
  `serveStdio` serves both the initialize-based versions (2024-11-05 to
  2025-11-25) and 2026-07-28. It has no `act` yet; HTTP uses
  the SDK's `WebStandardStreamableHTTPServerTransport`, tested in
  `apps/headless/tests/agent_mcp_http_test.js`. `apps/headless/tests/agent_mcp_test.js`
  replays a seeded action log (moving, firing, a console command) against the
  process's first game and gets the same hash.
- MCP content: with no arguments the server mounts the repository's LibreQuake
  (`src/platform/deno/game_data.ts`). Arguments choose other local data in the data folder
  (`$ICARO_DATA`, else `~/.quake/`; `src/platform/deno/data_dir.ts`). They belong to the
  process, not to `start`, because content mounts before `hostInit`, which runs
  once; to change content, restart the server.
  - `-base id1|rerelease|librequake|icaro`: as the browser's `?base=`. `id1`
    mounts `<data>/id1/pak*.pak`, with game directories in `<data>/`. The others
    keep them in `<data>/<base>/` (`rerelease/id1/`, `librequake/id1/`,
    `icaro/id1/`). `icaro` is Icaro's own base, which `deno task base-build`
    writes there: two rooms, `start` and `next`, with no monsters or weapons.
  - `-rogue`, `-hipnotic`, `-quoth` and `-game <name>` (repeatable): common.c's
    game directories under the base, with their mission-pack flags. The mission
    packs are id's, so they need `-base id1` or `rerelease`.
  - `-gamedir <name>` (repeatable): also mounts `<data>/<name>`, over the
    others, whatever the base. It sets no mission-pack flags.

  A name must pass `comGameDirIsValid`, so no argument can name a path. An
  unknown argument or bad name exits with status 2; a missing pak is the first
  tool call's error. With anything but LibreQuake alone, `start`'s default map
  is `start`, and the instructions and tool descriptions name that content.
  Examples, from the repository root:

  ```
  deno task agent-mcp -base id1 -hipnotic
  claude mcp add icaro-mg1 -- deno run --no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE apps/headless/agent_mcp.ts -base rerelease -game mg1
  ```
- Determinism: `sysSetRandomSeed` and `sysSetClockOverride` in
  `src/platform/sys.ts` seed the gameplay randomness and override the clock,
  both opt-in. `tests/server/determinism_test.ts` checks them.
- `turn_to( id | { yaw }, { ents, map } )` and
  `attack( id, { max_tics, stop_on_enemy, ents, map } )`: in
  `apps/headless/agent/macros.ts` (`agentTurnTo`, `agentAttack`, and the MCP
  `turn_to` and `attack` tools). Look changes in this API are immediate, so
  `turn_to` sets the view at once (yaw and pitch at the entity's centre) and
  doesn't advance the game. `attack` (lockstep only) aims at the target's centre
  every tic and holds fire while a hull 0 trace from the eye reaches it. It
  doesn't move. The first line of the result is `killed` (with a local server:
  the monster's health, or its edict freed or gibbed), `gone (not in view)` (36
  tics out of the client's updates), `out of sight` (36 tics with no line of
  sight), `out of ammo`, `out of reach (axe only ...)` (beyond 80 units with
  only the axe), `new enemy #id ...` (see `goto`), `died`, `level changed`,
  `level done (intermission)` or `timeout` (default 10 s). The kill check runs
  first, so a killing shot reads `killed`. It aims for the agent, so it is aim
  assistance.
  `apps/headless/tests/agent/agent_attack_test.js` covers both on LibreQuake's lq_e1m2.
- Navigation: `apps/headless/agent/walk_grid.ts` builds a walk graph from the BSP and
  answers A* path queries; `tools/agent/nav_build.js` builds graphs offline.
  `level_graph.ts` marks the graph stale on each level event while an agent
  is attached and builds it the first time a query needs it (`agentNavGraph()`,
  `goto`, `map`), with the server's skill and deathmatch filters as of the level
  event.
- `goto( id | [x, y, z], { max_tics, stop_on_damage, stop_on_enemy, ents, map } )`:
  in `apps/headless/agent/macros.ts` (`icaro.goto`, and the MCP `goto` tool),
  lockstep only. It follows the graph's path one tic at a time: yaw toward the
  next waypoint, `forward` held, jump tapped on jump links, swim up on swim
  links, standing still while a plat rises. The first line of the result is one
  of `arrived` (an item by id also arrives when it is picked up),
  `blocked by #id
  <kind> at x,y,z (...)`, `took damage (-N hp), stopped`,
  `new enemy #id <entity line>, stopped`, `died`, `level changed`,
  `level done (intermission)`, `no path` or `timeout`. Stuck means 36 tics
  without getting 8 units closer to the waypoint (144 on door and plat links);
  goto hops, then replans, then reports blocked. A blocked report names a
  monster in the way, or the graph's entity on the link with how it opens (a
  key, `button #id`, shoot it), and the next goto avoids that entity's links
  until it moves (or the level changes). Damage means a `svc_damage` message
  (`cl.faceanimtime` moved) with a health drop, so megahealth wearing off
  doesn't stop it. A new enemy is a live monster coming into sight: in
  the client's latest update, a hull 0 trace from the eye reaches its centre
  with no brush entity box in between (with a local server and `truth`, corpses
  are skipped). Each monster is announced once per level, monsters in sight when
  the macro starts count as known, the macro's own target is never reported, and
  `(+N more)` counts others that appeared on the same tic.
  `stop_on_enemy: false` turns it off (on `attack` too).
  `apps/headless/tests/agent/agent_goto_test.js` covers it on LibreQuake's lq_e1m1 and
  lq_e1m2.
- The `rl` tier, the "RL TIER" section of
  `apps/headless/agent/reinforcement.ts`:
  `icaro.rl_spec( opts )`, `rl_observe( opts )` and
  `rl_step( action, tics = 4, opts )`, and the MCP `rl_spec` and `rl_step`
  tools. It is numeric, not the design's render targets:
  - `rl_spec` gives the layout (`version: 1`): each field's name, offset, size,
    bounds and classes, the map glyph codes, the action components and the
    default reward weights. Adapters build their spaces from it.
  - The observation is one reused `Float32Array`. Quake's module has 41
    status values: health, then the combat fields the game supplies (armour,
    ammo, weapons, keys, powerups), then the shared pose (flags, position,
    velocity, facing, kills, secrets, time). A game without that combat
    loadout, Icaro's own, leaves those fields out, so its status is shorter
    and `rl_spec` says so. Then the nearest `ents` entities (default 16, up
    to 64), egocentric, each with present, class, forward, left, up, dist,
    visible and hp (−1 without `truth`); `rays` horizontal world-trace
    distances (default 32, up to 128; entities don't block them); and, with
    `map`, the map tier's grid as glyph codes. `truth: false` hides hp and
    what only the server knows.
  - The action is 8 integers: move, strafe, turn, look, attack, jump, speed and
    weapon. Quake's weapon component is an impulse, 0 through 8. A game with
    no weapons has a single value, 0, which changes nothing. Buttons stay held
    between steps and are released when the episode ends. Lockstep only,
    serialized with the macros.
  - The reward is per step: kill, secret, hurt (per hp lost), death, exit and
    tic, each overridable with `opts.reward`. It doesn't consume the event log.
    `why` is `died`, `level done`, `level changed` or `level restarted` when the
    episode ends.
  - `apps/headless/tests/agent/reinforcement_test.js` covers it; the `secret` weight,
    weapon impulses, the strafe and look signs and held buttons have no test.
- Gymnasium env: `tools/agent/icaro_env.py` (Python: gymnasium, numpy and
  Deno; not linted or run in CI). Each env starts its own `apps/headless/agent_mcp.ts`
  and speaks MCP JSON-RPC over stdio to it, not the framed protocol the design
  below planned. Its spaces (`Box`, `MultiDiscrete`) come from `rl_spec`;
  `reset` is `start` plus a 0-tic `rl_step`, and `step` returns Gymnasium's
  5-tuple. Its header gives the run line.

Confidence labels on outside claims: **[V]** read on a primary source, **[S]**
secondary source or search summary, **[U]** unverified.

## Recommendation in brief

Build one engine-side core, `apps/headless/agent/api.ts`, and put thin adapters on
it.

1. **Agent-held clock.** The game advances only when the agent calls `step`, so
   thinking time costs nothing. This is ViZDoom's sync mode and doom-mcp's
   "virtual time". It is the single most important property: pixel agents
   playing in real time scored 0% on Doom II in VideoGameBench [S].
2. **Tiered observations, text first.** A one-line status plus an egocentric
   entity list is the default, at roughly 20 to 60 tokens. An ASCII map, the
   menu and console, a small screenshot, and RL buffers (depth, labels) are
   opt-in.
3. **Events since the last call** (damage, pickups, centerprints, console lines,
   deaths, level changes) instead of resending full state.
4. **Two action layers.** Low-level actions are buttons, look deltas and
   impulses held for N tics (DeepMind Lab and ViZDoom style). Macro actions are
   `turn_to`, `goto`, `attack`, `use` and `select_menu`, and they return
   step-by-step outcomes. Failures say what to try next ("blocked by door #42:
   try use").
5. **Adapters**, in order of value:
   - a `window.icaro` JS API, which any browser agent with a JavaScript tool can
     use today, including this app's browser pane and Claude in Chrome;
   - an MCP server on Deno, headless and uncapped, for Claude Code and other MCP
     clients;
   - a Gymnasium bridge for RL;
   - WebMCP tool registration, feature-detected and opt-in (`webmcp 1`);
   - an `aria-live` text mirror and DOM menu for accessibility-tree agents and
     screen-reader players.

## Design

### Core: `apps/headless/agent/api.ts`

This is a web-only addition, like `in_web.js`.

- It must not touch `window` or `document` at import, so the Deno server and
  tests can load it.
- It holds all agent logic. The ported files get only small hooks: an event
  push, an action-merge call, a clock override. Hooks follow AGENTS.md rules:
  - Names follow `AGENTS.md`.
  - No allocation in per-frame paths. Use ring buffers and preallocated scratch.
  - A hook costs a single `null` check when no agent is attached.

### Clock modes

- **`realtime`** (default): the existing `renderer.setAnimationLoop` loop.
- **`lockstep`**: the agent owns time.
  - `agent_attach( { mode: 'lockstep' } )` stops the animation loop.
  - `step( action, tics )` runs `tics` host frames, then returns the
    observation. Each must be exactly one tic, so `step` sets the frame time
    itself (`host_framerate`, or a bypass of `_Host_FilterTime`) rather than
    relying on `hostFrame( 1 / 72 )` passing the `host_maxfps` gate.
  - `step` must be async. Map loads fetch files with promises (`comEnsureFile`
    in `src/host/commands/level.ts` and `src/client/net/parse/message.ts`), so
    `map` and `changelevel` finish across event-loop turns. `step` should wait
    for the level to be ready before counting tics.
  - This removes the dependence on `requestAnimationFrame`, which browsers
    throttle or stop in background tabs. That matters when an agent drives a
    hidden pane or tab.
  - Rendering can be skipped on non-final tics (ViZDoom's
    `update_state =
    false`) with a flag checked around `scrUpdateScreen`
    (`src/host/frame.ts`).
- **Determinism**, for RL and reproducible bug reports:
  - Gameplay determinism only needs the server-side calls seeded. The
    client-side calls are cosmetic.
- **Multiplayer rooms** run in real time on the server, so lockstep is
  single-player (and local listen server) only. Against a room, the agent can't
  pause anything. Macro actions that run on the client over several frames are
  the only help there.

### Observations

Each tier is opt-in per call: `observe( { tiers: [ ... ] } )`. Every result
carries `tick` and a short state hash, so an agent can tell that nothing changed
and skip rereading.

| Tier     | Content                                                                                                                                                                                                             | Approx. size           | Source                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `status` | map, time, health, armour, ammo, weapon, keys and powerups (`cl.stats`, `cl.items`), facing, on-ground or in-water, intermission                                                                                    | ~20 tokens             | `src/client/session.ts`                                                                              |
| `ents`   | nearest N entities, egocentric: id, kind, distance, bearing L/R, up/down, visible flag, hp if known                                                                                                                 | ~5 to 10 tokens each   | `cl_entities` and `cl.model_precache` names, plus a line-of-sight trace                                      |
| `events` | damage taken (from `svc_damage`), pickups, centerprints (`scrCenterPrint`, `src/ui/screen/center_print.ts`), console and notify lines (`conPrintf`, `src/console/console.ts`), deaths and kills, level change | varies                 | ring buffer with a cursor                                                                                    |
| `map`    | egocentric ASCII grid (for example 21x21 cells of 32 units, player at centre and facing up), with walls from hull traces and entity glyphs                                                                          | ~150 to 250 tokens     | world model hull traces (`svMove`, `src/server/world.ts`, or pmove traces)                       |
| `ui`     | current menu name, items as text, cursor; console visible or not; last N console lines                                                                                                                              | ~30 tokens             | `menuState.mState` (`src/ui/menu/menu_state.ts`), plus the cursor getter `mAgentState` (`src/ui/menu/dispatch.ts`) |
| `screen` | PNG or JPEG of the game canvas (3D view and 2D drawing) at a chosen size                                                                                                                                             | ~100 tokens at 320x240 | read back right after render, since there is no `preserveDrawingBuffer` (`src/platform/browser/video.ts`)  |
| `rl`     | typed arrays: RGB, depth, per-pixel entity-id labels, automap                                                                                                                                                       | binary                 | RGB is `screen_rgba`, depth and labels `view_buffers` (Adapters); no automap                                 |

Points about the tiers:

- **Kinds, not file names.** Map `progs/soldier.mdl` to `grunt` and
  `maps/b_shell0.bsp` to `shells`, with one table per game (id1, hipnotic,
  rogue). Health per entity is server-only knowledge (see "Fair play").
- **Text format.** The default is one line per item with fixed field order, not
  pretty JSON. A `format: 'json'` option serves programmatic clients with the
  same facts as fields (`AgentObservation`): `state`, `ui` (`focus`, `menu`),
  `level`, `player` (position as precise as the protocol sends it, absolute angles, velocity, ground,
  health, armor, weapon and ammo, keys, powerups, the buttons still held and,
  with a local server, the impulse not yet acted on), entities with their own
  `facing`, events and the map. A step's adds `moved`, the distance the player
  got across the floor, so a client can tell a walk from a wall.
- **Ground truth.** When `sv.active` (single player or listen server), the
  `ents` and `map` tiers may read server edicts (classname, health) directly.
  Against a remote room they must use only what the client received (see "Fair
  play").

### Actions

- **Low-level**, mapped onto the existing input path:
  - **Format:**
    `{ buttons: 'forward,attack', yaw: -15, pitch: 0, impulse:
    7, tics: 8 }`.
  - **Buttons:** through the client's own `+forward`/`-forward` commands with a
    reserved key number.
  - **Look and impulse:** look changes write `cl.viewangles`, so there is no
    hook in `clSendCmd`. `clSendMove` drops a level's first two moves, as id's
    does, so in lockstep a step's impulse waits for the first tic whose move is
    sent. A step too short for that says so in an event, and the impulse goes
    with the next move.
  - **Result:** the server sees an ordinary `usercmd_t`, so NQ physics are
    untouched.
  - **Granularity:** tics are 1/72 s, matching `host_maxfps`.
- **Macro**, implemented in `macros.ts` as small client-side controllers that
  issue low-level actions each tic:
  - `turn_to( id | yaw )`: closed-loop turning toward a target.
  - `goto( id | xyz, { max_tics } )`: a path from the nav graph, followed with
    stuck detection. Returns `arrived`, `blocked by #id (door: try use)`,
    `took damage, stopped`, or `timeout`.
  - `attack( id )`: turn to the target, then fire until it is dead, out of sight
    or out of ammo.
  - `use()`: Quake has no use key, so this walks into a button or door.
  - `select_menu( 'New Game' )`, `console( 'map e1m2' )`, and
    `new_game( { map, skill } )`.

  Each macro stops early on an interrupting event (damage, new enemy) and
  returns it. The model replans from one line of text instead of watching
  frames.
- **Fair-play switch.** A `benchmark` profile disables aim assistance (`attack`
  only fires straight ahead, and the agent aims with `turn_to` or deltas) and
  hides server-only fields. Scores from different agents are only comparable
  within one profile. (Not built.)

### Navigation (the hard part)

The working Doom harnesses either have no pathfinding (doom-mcp) or don't
document it. A useful `goto` needs a graph. Options, in order:

1. **Generate per map from the BSP**, offline in Deno, and cache it as JSON:
   - sample walkable points on floor faces (plane normal z > 0.7);
   - snap them to a grid;
   - link neighbours whose player-hull trace succeeds within step height (18
     units) and drop height;
   - mark links that cross `func_door`, `func_plat`, teleporters and buttons.

   This works for every map, including LibreQuake's and custom maps.
2. **Load the rerelease's `bots/navigation/<map>.nav`** when the user's own
   rerelease data is present. The format must be reverse-engineered, and it only
   covers id1 maps. (Not built.)
3. **Fallback.** Steer straight toward the target with stuck detection, using
   the monster logic in `monster_move.ts` (`svStepDirection`) as a model. This is
   enough for "go to that visible item" with no graph.

### Adapters

- **`window.icaro`**, browser.
  - Calls (as built): `help()` returns the usage text. Also `attach( mode )`,
    `detach()`, `mode()`, `new_game( map, skill )`,
    `step( action, tics, opts )`, `goto( target, opts )`,
    `turn_to( target, opts )`, `attack( id, opts )`, `observe( opts )`,
    `use( id, opts )`, `rl_spec( opts )`, `rl_observe( opts )`,
    `rl_step( action, tics, opts )`, `cmd( text )`, `key( name )`,
    `menu( label )`, `menu_rows()`, `screenshot( width )`,
    `screen_rgba( width, height, overlay )` and `view_buffers( width, height )`.
    Events come back inside each observation. Of the macro actions `goto`,
    `turn_to`, `attack` and `use` are built (no `act`).
  - `view_buffers( width = 84, height = 0 )` (async; `agentViewBuffers`) draws
    the view and returns `{ width, height, depth, labels }`, row by row from the
    top left, new arrays each call. `depth` (`Float32Array`) is the distance
    along the view axis in Quake units, 0 where nothing was drawn. `labels`
    (`Uint16Array`) is the entity's `id` as in `observe`; 0 is the world, static
    and temporary entities, and nothing. Entities `observe` doesn't list (a
    `func_wall`, a corpse, one past `ents`) are labelled too. Height 0 keeps the
    aspect of the 3D view, which is all they cover: not the status bar, HUD,
    menus or console, so they aren't pixel for pixel with `screen_rgba` unless
    the view fills the screen. Left out: particles, glows, the view weapon,
    alias shadows, translucent water and the underwater screen warp. Sprites and
    fence textures keep their cutouts; a sky face has its own depth. Not in
    WebXR. The scene is drawn once more into a float target
    (`src/render/view_buffers.ts`, the Renderer port's `readViewBuffers`), and
    only when asked.
  - `step` and `rl_step` take `{ render: false }`, in lockstep only: the step's
    tics draw nothing, 3D or 2D, and the screen keeps its last picture. A level
    change inside the step still loads and warms up. As on the headless host,
    the view isn't computed for a skipped tic (`vCalcRefdef`), so the client's
    view effects that advance with it (idle pitch drift, fading damage and
    pickup flashes) wait for the next drawn one.
  - `use( id, opts )` (lockstep, this page's own game): presses a button or
    opens a door. Without an id it takes the nearest one you face, else the
    nearest within 512 units. It walks there as `goto` does and pushes against
    it, or shoots it if it takes damage, and ends when it starts to move
    (`fired`), or says why not (`already pressed`,
    `didn't fire (opened by
    button #N)`, `goto`'s endings). It sends no
    `+use`: buttons and doors fire as in Quake. It isn't an MCP tool yet.
  - `menu_rows()`: `{ menu, cursor, rows }` for the open menu, or `null`. Each
    row is `{ id, label, kind, value, min, max, caret }`: a stable id
    (`options.crosshair`), the visible text, `button`, `toggle`, `slider`,
    `choice`, `binding`, `pic` or `text`, and what the row shows or `null`. A
    slider's `value` is in its cvar's units, between `min` and `max`, or, on
    the Advanced pages, the text the page prints, with no ends; a text row's
    `caret` is set while it takes typing; a pic row's `value` is its pak path.
    `menu( x )` takes an id or label text, and throws without pressing enter
    on a row the cursor can't reach. Every menu a player can reach
    has rows (`mMenuRows` in `dispatch.ts`).
  - Typical use: one `javascript_tool` call does `icaro.step(...)` and gets the
    next observation back, so each turn is one round trip.
  - URL flags (as built): `window.icaro` is always present. `?agent=lockstep` or
    `?agent=realtime` attaches at startup, and `?map=lq_e1m1&skill=1` starts
    that map instead of the intro demos, once a person (or the agent) presses
    the launcher's button (`apps/web/src/intro.ts`; no game starts
    before it). Beside
    `?listen`, the map starts with the listen server's player count and rules
    instead of single player's.
  - Discovery (as built): `static/llms.txt` describes the play surface.
    `index.html` links it with a `<link rel="alternate">` tag, and the deployed
    client ships it.
- **MCP server on Deno** (`apps/headless/agent_mcp.ts`):
  - Runs the same core headless, with stdio and Streamable HTTP transports.
  - Tools stay few and coarse, as in doom-mcp: `start`, `step`, `act`, `observe`
    and `screenshot`. Each returns the default text observation. As built, the
    headless `screenshot` returns an error instead (see Status).
  - Without rendering, the `screen` and `rl` pixel tiers are unavailable, but
    the text tiers work, and this is where uncapped speed matters.
  - HTTP (`apps/headless/agent_mcp_http.ts`, `deno task agent-mcp --http [--port n]`)
    serves the same tools over the Streamable HTTP transport at
    `http://127.0.0.1:8790/mcp`:
    - It binds `127.0.0.1` only; there is no option to bind elsewhere.
    - Every request needs `Authorization: Bearer <token>`. The token is made on
      first use in `<data folder>/agent-mcp-token` (owner-readable only);
      delete the file to change it.
    - A request whose `Origin` is not the server's own is refused. Without an
      `Origin`, as from a command-line client, it is accepted.
    - Requests with the token are rate limited: 60 at once, then 30 a second.
    - One session (`Mcp-Session-Id`). A second `initialize` is refused until the
      client sends `DELETE`, or has been idle for 10 minutes.
    - Only the 2025 revisions: 2026-07-28 has no sessions, so its requests get
      400, from which the specification has a client that speaks both fall back
      to `initialize`. Replies are JSON; there is no SSE stream, and `GET` is
      405.
    - The game outlives the session: a new client finds it where it was.
    - To add it to Claude Code, with the server running:

      ```sh
      claude mcp add --transport http icaro http://127.0.0.1:8790/mcp --header "Authorization: Bearer $(cat ~/.quake/agent-mcp-token)"
      ```

- **Gymnasium bridge** (`tools/agent/`, Python):
  - Shape: a `gymnasium.Env` speaking framed JSON or binary over stdio to a Deno
    process per environment. Vectorise with `AsyncVectorEnv`, since this repo
    already runs one process per room. As built (see Status), it speaks MCP
    JSON-RPC to one `apps/headless/agent_mcp.ts` per env.
  - Names: ViZDoom's (`make_action`, buffers, scenario `.cfg` files with map,
    skill, buttons and reward variables). Scenario files are not built.
  - Reward: from stat and event deltas (kills `STAT_MONSTERS`, secrets, damage,
    death, level exit).
- **WebMCP**: register the same tools on `document.modelContext` or
  `navigator.modelContext` when present. Use `readOnlyHint` for `observe`.
  - As built (`apps/web/src/webmcp.ts`): eight tools (`icaro_new_game`,
    `icaro_step`, `icaro_goto`, `icaro_turn_to`, `icaro_attack`,
    `icaro_observe`, `icaro_cmd`, `icaro_screenshot`) on `document.modelContext`
    only, without annotations.
  - Opt-in: nothing is registered until the player sets the archived cvar
    `webmcp 1` (console or saved config; default 0). Setting it back to 0
    removes the tools by aborting the signal they were registered with (and
    calling `unregisterTool` where the host has it). A link can't set it
    (`?cfg.webmcp` is refused) and nor can a remote server's `stuffcmd`, since
    `icaro_cmd` runs any console command.
- **Accessibility mirror** (`src/platform/browser/a11y_mirror.ts`): a visually
  hidden copy of what the canvas shows, for accessibility-tree agents and for
  blind players. Always on in the browser client.
  - A polite live region (`role="status"`) says level names, centerprints, the
    server's messages (pickups, obituaries, chat), the intermission's kills and
    secrets, and menu notes (a value changed under the cursor, a key binding
    being awaited, a menu it can't read). It is written at most once a second,
    drops a message repeated within 5 s, and under a flood drops server messages
    first. A demo's messages are not announced.
  - An assertive one (`role="alert"`) says "You died." and the y/n questions.
  - While a menu with rows is open (`mMenuRows`), it is a `listbox` whose
    `aria-activedescendant` follows the cursor. The list takes the keyboard
    focus, unless a text field or dialog has it; keys still reach the game.
  - There is no status line: it changes every frame. `icaro.observe()` has it.
  - Menus without rows (load, save, setup, the network and server menus, maps,
    mods, help, credits) are only named. The console and chat input are not
    mirrored.

### Fair play and multiplayer

- On a public lobby, server-only tiers (edict health, entities outside the PVS,
  ASCII map through walls) are a wallhack. Gate them on `sv.active`, or on a
  server cvar the room host sets (for example an agent-friendly room flag).
  - As built in `apps/headless/agent_mcp.ts` (stdio and HTTP): without a local server
    (`sv.active`), a call that asks for the map tier or `truth: true` is
    refused, and a `truth` left out is off. `rl_spec` reads no game state, so it
    is not refused. There is no room flag.
- Bots don't join public lobby rooms (decided 2026-12-04,
  `architecture-plan.md`, Phase 9). The MCP server's headless host registers no
  remote transports, and `deno task agent-mcp` allows the network on
  `127.0.0.1` only, so its `connect` reaches no public room.
- The server stays NQ-faithful. Nothing here changes `sv_phys.js` or
  `sv_user.js`.
