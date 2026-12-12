# Architecture plan: Phases 2 to 8, 2026-12

Archived from `docs/architecture-plan.md` on 2026-12-04: the 2026-12 target as
decided, and Phases 3 to 8 with their step tables, progress and handovers. All
of it is done except what `../architecture-plan.md` lists under Status. "The
target below" means `architecture-plan-2026-11.md`.

## Target, 2026-12

This section supersedes the target below where the two differ. The sections
after it are the history and measurements behind the first two steps.

Why it changed: the product is now a general-purpose indie engine based on
modern Quake engines, with Quake as its first game module and its test suite
(`docs/vision.md`, since deleted). Measured at `dev` `791098b` (2026-12-01), after #341:

- **`games/quake/` is not a game layer.** It holds the host, server, physics and
  client. Only the HUD, menus, progdefs, temp entities, default.cfg and room
  rules are really Quake's.
- **The renderer is in `core/`.** 23 core files import `three`. It reads client
  state through `r_scene` (`engine_defs.ts`): `r_scene.cl`, typed `unknown`, is
  read 86 times in 11 files. It also reaches the server (`SV_FatPVS`). Upward
  imports are 0 because about 12 `*_SetHooks` / `*_SetCallbacks` setters carry
  the calls at run time.
- **State is module globals.** 171 `export let` in 37 files and 43 `set_*`
  setters; 49 test files call setters. This keeps the engine to one copy per
  page (#344 put a second copy at about 60 MB).
- **Cycles inside layers.** 10 client modules, 7 server and host modules, and 6
  renderer modules.

Layers, with imports pointing downward only:

| Layer          | Holds                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform/`    | Engine-agnostic I/O ports and drivers: browser, desktop, server.                                                                                                                     |
| `core/`        | Common, file system, cmd and cvar, QuakeC VM, net channel, model data, host loop, server simulation, client. Defines the `Renderer` port and the frame types. Never imports `three`. |
| `render/`      | The three.js implementation of the `Renderer` port, model GPU upload, particles.                                                                                                     |
| `games/quake/` | Quake's `GameModule`: HUD, menus, progdefs and QuakeC profile, temp entities, default.cfg, room rules, protocol extensions.                                                          |
| `app/`         | Composition roots. The browser passes a `render/` renderer to the host; the dedicated server and headless hosts pass none.                                                           |

The client calls the renderer only through the port it is handed, so nothing in
`core/` or `games/` imports `render/`, and the server can't reach `three` by the
layer rule alone.

Phases. Each step is one PR by one agent session; renames and directory moves
are separate mechanical PRs, opened while no other PR touches `src/`.

1. **In parallel:**
   - a browser smoke test in CI (both renderers, fails on console or WebGPU
     validation errors) and a local performance harness with a low-end profile;
   - one trust model: `SERVER_OK`, `CLIENT_OK` and `URL_SAFE` flags at command
     and cvar registration, replacing the separate allowlists;
   - one lobby core shared by the Deno and Cloudflare lobbies;
   - `docs/design/engine-interfaces.md`: `RenderFrame`, the render session, the
     `Renderer` port and the `GameModule` interface, from a count of what
     crosses each seam.
2. **After the smoke test and the interface doc:** the renderer behind the port
   (removes `r_scene.cl`, `R_SetScene`, `R_SetViewHooks`,
   `R_SetDebugServerHooks`) in parallel with untangling the server cycle into
   owned state; then one mechanical PR that creates `src/render/` and renames
   the reworked files to TypeScript.
3. **State ownership and typed boundaries**, one subsystem at a time (detail
   below).
4. **Engine and game split:** host, server and client move to `core/`;
   `games/quake/` exports one `GameModule`; a stub game boots headless with no
   Quake imports.
5. **TypeScript and the renderer cycle** (decided below).
6. **Low-end performance**, driven by the harness's numbers (decided below).

Phase 2 is done: #352, #353 and #355. Phase 3 is done apart from its cycles
(#357–#363; see "Phase 3, decided" for which step takes each one). Phase 4 is
done (see "Phase 5, decided"). Phase 5 is done, checked at `dev` `d92d4b9` (see
"Phase 5 handover"). Phase 6 is done apart from a low-end device measurement
(see "Phase 6, decided 2026-12-02" and its progress list). Phase 7,
single-player fidelity, is decided (see "Phase 7, decided 2026-12-03"); Waves A
to C are done, as are 7.14 of Wave D, all of 7.10 (parts a to g; #510, #521,
#524), 7.17 and 7.18 (see "Phase 7 handover"). Local game data lives outside the
repository, in one data folder every checkout and worktree shares
(`$ICARO_DATA`, else `~/.quake/`; `server/data_dir.js`), **Done (#436)**: the
tests, benchmarks, servers, tools and CI read it, `deno task fetch-data` writes
LibreQuake to `librequake/` in it, the Vite dev and preview servers answer
`/static/<game>/...` from it, and `deno task worktree-setup` no longer links
game data.

### Phase 3, decided 2026-12-01

Measured at `dev` `aa25f69`:

- **Exported state:** 156 `export let` in 38 files and 43 `set_*` setters. 54
  test files call the setters; `set_key_dest` alone has 101 calls.
- **Private state:** 881 private module-level `let`, nearly all of it real state
  rather than scratch buffers, plus 87 exported singleton objects.
- **Types:** type-checking the 112 remaining `.js` files under `src/` reports
  about 7,350 errors. That is a lower bound: implicit `any` isn't reported in
  JavaScript.

Decisions:

- **Ownership, not several engines in one process.**
  - Each subsystem's exported variables move into one state object it owns, and
    its setters are deleted. Private module `let`s stay in their modules.
  - Several engines in one JavaScript realm would need about 1,100 bindings and
    the 87 singletons threaded through an instance context. Nothing needs that:
    - rooms run in containers, since a Workers isolate is ruled out by memory
      (`docs/archive/always-on-hosting.md`);
    - a browser-hosted room's engine already runs in its own Worker
      (`docs/design/browser-hosted-rooms.md`).
  - So more than one engine means one engine per Worker or process.
- **TypeScript at the boundaries.**
  - State objects, ports and the `GameModule` types are strict `.ts`.
  - Ported internal files stay `.js` until phase 4 moves them or a session
    rewrites them.
  - Full conversion would take 15 to 20 sessions run one after another, each
    with a rename PR run alone.

Sessions, one PR each, in this order. Two may run at once only when their source
and test files are disjoint (3B with 3F).

| Step | Subsystem                   | Exported `let` / setters                                                            | Notes                                                             |
| ---- | --------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 3A   | Host, server and QuakeC VM  | `progs.js` 24 (including `sv`, `svs`), `server.ts` 9, `sv_phys` 5, `host` 4, others | Phase 4 needs it first.                                           |
| 3B   | Net                         | `net.js` 13 / 13                                                                    | About 70 setter calls in tests.                                   |
| 3C   | Console, keys, cmd and cvar | `keys` 10, `console` 7, `cmd` 3, `cvar` 1                                           | `set_key_dest` ×101; cycles `cmd`–`cvar` and `console`–`keys`.    |
| 3D   | Client and UI               | `gl_screen` 4, `menu` 2, `cl_pred` 2, `sbar`, `client`, `cl_parse`, `cl_frame`      | The 10-module client cycle.                                       |
| 3E   | Sound and the rest of core  | `sound` 5, `msg` 5, `com_args` 7, `model` 4, `common` 3, `wad` 3, others            |                                                                   |
| 3F   | Renderer state              | `gl_rmain` 16 / 9, `gl_rsurf` 3, `glquake` 2, `gl_rlight` 2, `vid` 3                | Includes the per-particle reads of the frame time in `r_part.js`. |

Rules for every phase 3 PR:

- **Hot paths read plain data fields:** no getters, and reads hoisted out of
  loops. #353's `R_MarkLeaves` ran about four times slower on a getter read per
  leaf; the checksums didn't catch it, the `world_bench` timing did.
- **Timing gate:** the benches in `tools/bench/` (build, load, model, net,
  server, world) are timed against `dev`, and none may be more than 5% slower.
  The checksums must not change. `render_bench` fails on `dev` too
  (`conchars not found`), so it's left out until it is fixed.
- **Tests write through the state object.** The setters are deleted in the same
  PR, and the state-object fields keep the C reference names.
- **Left for phase 4:** the remaining hook setters (`Host_SetClientHooks`,
  `Host_Cmd_SetClientHooks`, `Cmd_SetClientCallbacks`, `Cmd_SetDefaultCfg`,
  `S_SetCallbacks`). `R_SetDebugServerHooks` stays, as
  `docs/design/engine-interfaces.md` 3.2 records. Phase 4 below sorts each one: only
  some become `GameModule` pieces.

Phase 3 is done when:

- `export let` is at 0, except C-parity cases listed in `AGENTS.md`;
- `set_*` setters are at 0;
- no cycle is left inside the subsystems it touched;
- the bench timings are within 5% of `dev`.

Where it ended, at `dev` `d15bc53` (#357–#363): `export let` and `set_*` setters
are at 0 in `src/`, and every step met the timing gate. The cycles are not done.
Seven remain inside layers, and phase 4 assigns them:

- the 10-module client cycle: phase 4B;
- `cmd`–`cvar`, `console`–`keys`, `net_loop`–`net_main`, `pr_edict`–`pr_exec`
  and the 4-module model cycle: phase 4F;
- the 6-module renderer cycle: phase 5.

### Phase 4, decided 2026-12-01

Measured at `dev` `d15bc53`:

- **What moves.** 26 engine files in `games/quake/` hold about 25,000 lines: the
  host, server, client, `pr_cmds`, `pmove` and `protocol`. 179 files import
  them, 140 of them tests.
- **Engine files that import the game.**
  - Engine files use 39 game constants from `quakedef.js`: `STAT_*`, `IT_*`,
    `RIT_*` and `HIT_*`. Nearly all of them are in three places: `cl_parse` (the
    stats layout), `view` (powerup colour shifts) and `host_cmd` (`give`).
  - The rest of what `quakedef.js` supplies is `engine_defs.ts` limits, which it
    re-exports.
  - `cl_host`, `cl_main`, `cl_parse` and `view` import `menu`, `sbar` or
    `gl_screen`.
  - `cl_main` and `cl_parse` import `cl_tent`, `host` imports `default_cfg`, and
    `sv_move` imports `progdefs`.
- **The client cycle.** It mixes engine modules (`cl_*`, `view`) with game ones
  (`menu`, `sbar`, `gl_screen`, `cl_tent`). Moving files before cutting those
  edges would add core-to-game imports, which the layer ratchet rejects.
- **QuakeC fields.** The server and client code read 66 entity fields and about
  28 globals directly. So a game can't bring an empty field set, as the stub in
  `docs/design/engine-interfaces.md` 2.7 assumes.

Decisions:

- **Game constants.**
  - The stats layout (`STAT_*`, `MAX_CL_STATS`) becomes core protocol, as in
    QuakeSpasm.
  - Item bits (`IT_*`, `RIT_*`, `HIT_*`) stay in the game:
    - `give` becomes a command the game registers;
    - the powerup colour shifts become a `GameClient` hook.
  - Moving the whole clientdata format into the game's protocol profile waits
    for step 4 of the protocol migration (`docs/design/protocol-design.md`).
- **The QuakeC field layout moves to core.** It is the engine's QuakeC ABI
  (`progdefs.h` in id's tree), and every Quake mod shares it. The game's `progs`
  profile keeps the header CRC, builtins and extensions. This corrects the stub
  in `docs/design/engine-interfaces.md` 2.7, whose empty `createEntvars` couldn't load
  a map.
- **Where the unplaced files go.**
  - To core: `pmove`, `v_roll`, and the engine half of `protocol.js` (the svc
    and clc numbers and the protocol versions).
  - To the game: the temp-entity table.
  - `gl_screen.js` splits. The console, centre print, loading plaque and modal
    prompts go to core; the HUD and intermission stay in the game.
  - `agent.js` and `nav.js` stay in `games/quake/`, because what they observe is
    Quake's.
- **Stub acceptance.**
  - A test boots the engine headless with a stub game module and no `src/games/`
    modules loaded.
  - It loads a LibreQuake map with a minimal `progs.dat` that the test builds:
    the core field layout and no game code.
  - It runs a few frames. Reaching the console alone would prove little.
- **Layout.**
  - The client goes to `src/core/client/` and the server to `src/core/server/`;
    the host files go into `src/core/`.
  - Files stay `.js`: renaming them would surface the type errors counted above.
  - "No Quake imports" is enforced by the layer ratchet: core importing a game
    is an upward edge. The stub test also checks that no `src/games/` module was
    loaded.

The remaining hook setters:

| Becomes                                                                     | Setters                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A `GameModule` or `GameClient` member                                       | `Cmd_SetDefaultCfg`, `PR_RegisterProfile` (the game's part), `M_SetExternals`, `SCR_SetExternals`, `Sbar_SetExternals`; the menu and screen members of `Key_SetExternals`, `Con_SetExternals` and `Host_Cmd_SetClientHooks`                                                                                                                                 |
| One typed `ClientHost` port, so the dedicated server never loads the client | `Host_SetClientHooks`, the engine members of `Host_Cmd_SetClientHooks`, `Cmd_SetClientCallbacks`                                                                                                                                                                                                                                                            |
| Still injected, with a type                                                 | `S_SetCallbacks`, `S_SetListener` (becomes `SoundListener`), `Mod_SetLoadClientAssets`, `Mod_SetExtraFlags`, `Draw_SetExternals`, `Cvar_SetServerBroadcast`, `COM_SetHostError`, `Con_SetPrintFunctions`, `Sys_SetConPrintFunctions`, `Con_SetAgentHook`, `SCR_SetAgentHook`, `Host_SetConfigDoneCallback`, `R_Efrag_SetExternals`, `R_SetDebugServerHooks` |

This follows `docs/design/engine-interfaces.md` 2.7, where the phase 3 note above was
wrong: `Host_SetClientHooks` is engine client machinery, not a `GameModule`
piece.

The order is to cut the edges in place first, then move the files in one PR,
then add the stub. Sessions, one PR each:

| Step | Work                                                                                                                                                                                                                                                                                                      | Runs                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 4A   | The game module's server side, with no moves. `core/game_module.ts` types and `games/quake/game.js` (`quakeGame`); the host takes the module from the entry points; replaces `Cmd_SetDefaultCfg`, the five `PR_RegisterProfile` calls and the direct `room_rules` imports; `give` becomes a game command. | With 4B                  |
| 4B   | The game module's client side, with no moves. `createQuakeClient(services)` returns the `GameClient`; the engine client calls only it and `protocol.tempEntities`; `gl_screen.js` splits; the powerup hook; breaks the 10-module client cycle. Browser check.                                             | With 4A                  |
| 4C   | `quakedef.js` and `protocol.js` split into engine and game halves. Engine files import limits and the stats layout from core.                                                                                                                                                                             | After 4A and 4B; with 4F |
| 4D   | The move: 26 files into `core/`, `core/client/` and `core/server/`, with every importer, `tools/layer_graph.js`, `tools/` paths and `AGENTS.md`. Mechanical. Browser check.                                                                                                                               | Alone                    |
| 4E   | The `ClientHost` port, `SoundListener`, the stub game test, and the corrections to `docs/design/engine-interfaces.md` 2.7. Browser check.                                                                                                                                                                        | After 4D                 |
| 4F   | The core cycles: `cmd`–`cvar`, `console`–`keys`, `net_loop`–`net_main`, `pr_edict`–`pr_exec`, and the model cycle.                                                                                                                                                                                        | With 4C (disjoint files) |

- 4A and 4B share only `main.js` and `host_cmd.js`. Each brief names the blocks
  it owns in those files.
- Every phase 3 rule still applies, including the timing gate, the unchanged
  checksums and the C reference names.
- Browser checks run on WebGPU and WebGL2, with LibreQuake, `rogue`, `hipnotic`
  and the rerelease.

Phase 4 is done when:

- no `core/` module imports a `games/` module, and none is in the stub test's
  import graph;
- the dedicated server's import graph has no client module;
- the stub test boots, loads a map and runs frames;
- Quake, the mission packs, Quoth, the rerelease and LibreQuake behave as
  before;
- the cycles assigned to 4B and 4F are gone.

### Phase 5, decided 2026-12-02

Phase 4 measured at `dev` `10df189` (after #370 and #374):

- `deno task layers` reports 0 upward, 0 target and 0 across pairs.
- `tests/stub_game_test.js` spawns a LibreQuake map and runs ten frames with no
  `src/games/` module loaded. CI runs it, since CI fetches LibreQuake.
- `tests/dedicated_server_graph_test.js` finds no client module in
  `server/game_server.js`'s graph.
- One static cycle is left: the 6-module renderer cycle (`gl_mesh`,
  `gl_model_upload`, `gl_rdebug`, `gl_rmain`, `gl_rmisc`, `gl_rsurf`), which
  this phase takes.
- "Quake, the mission packs, Quoth, the rerelease and LibreQuake behave as
  before": #370 and #374 left the browser check to the coordinator, and CI's
  smoke test covered LibreQuake only (since **Done (#493)** it covers LibreQuake
  and Icaro's base). Step 5S ran it at `10df189`: id1, `rogue`, `hipnotic`,
  Quoth, the rerelease and LibreQuake each played a demo, opened the menus,
  started a new game, drew the HUD and picked up items, on WebGPU and WebGL2. It
  found no regression. It found two older bugs, both present before #370
  (`496c176`):
  - on WebGL2, every lightmap update upload fails with
    `GL_INVALID_FRAMEBUFFER_OPERATION` (`R_UploadLightmapRect` in `gl_rsurf.js`,
    since 63d309f);
  - a mouse click on the main menu can leave its cursor broken until the mouse
    hovers a row again.

  Both were already fixed on `dev` by the time 5S reported: the lightmap uploads
  by #379, the menu cursor (a `NaN` cursor from a menu surface with no size) by
  #378. Neither reproduces at `d92d4b9`.

What is left of the steps:

- **Step 13 is done.** The injected copies are gone: `host_frametime`,
  `host_client` and `sv_player` live once in `host_state.ts`, and
  `pr_global_struct` in `progs_state.ts`. The calls back up to the host go
  through `server_context.ts`. Open question 9 is settled with it.
- **Step 16 is done.** `server/browser_shim.js` is deleted, and
  `tests/dedicated_server_graph_test.js` keeps the server graphs free of `three`
  (#552). Only stale mentions remain (step 5B). Open question 5 is settled.
- **Open questions 7, 8 and 10 are settled.** The moves used a codemod (4D).
  `PLANE_ANYZ` has one copy, the C value 5 in `bspfile.ts`. `gl_model.js` was
  split by #280.
- **Step 15 is what remains.** 122 `.js` files are left in `src/`, against 53
  `.ts`. Checking them as JavaScript reports about 6,550 errors, a lower bound,
  since implicit `any` isn't reported in JavaScript.

Decisions:

- **Rename to `.ts`**, not `// @ts-check` in place.
- **Rename first, type after.** Each rename PR is mechanical: it renames its
  files, rewrites every importer, and adds `// @ts-nocheck` with a reason to
  each renamed file, so `deno task ci` stays green. Renames run one at a time,
  each with no other PR touching `src/` open. Each rename PR records the
  per-file error count with `@ts-nocheck` removed, for sizing the typing steps.
- **Typing steps remove `@ts-nocheck`** under the strict settings `.ts` files
  already use. They run in parallel on disjoint files after all the renames
  merge. 5T0 types the shared structs and runs first; the others may not edit
  its files.
- **Rename PRs exceed the 20-file limit** through their importers. The limit
  applies to the files renamed, at most about 20 per PR.
- Workers and worklets loaded by URL (`host_tick_worker.js`,
  `bgm_tracker_worklet.js`, `snd_waterfx_worklet.js`) stay `.js` unless the
  build is shown to handle them.
- Every phase 3 rule applies to the typing steps: hot paths read plain fields,
  the timing gate, unchanged checksums and the C reference names.

Sessions, one PR each (5S opens none):

| Step  | Work                                                                                                                                                                                                                                           | Runs                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 5S    | Phase 4's browser check: id1, `rogue`, `hipnotic`, Quoth and the rerelease, on WebGPU and WebGL2. Read-only.                                                                                                                                   | Now                    |
| 5A    | The renderer cycle. Browser check.                                                                                                                                                                                                             | Now                    |
| 5B    | Stale shim mentions: `server/README.md`, `THIRD_PARTY.md`, and comments in `webxr.js`, `in_web_input_test.js` and `webxr_render_test.js`.                                                                                                      | Now                    |
| 5R1   | Rename core: `canvas2d`, `cmd`, `cmd_args`, `common`, `console`, `cvar`, `image`, `key_tables`, `keys`, `net`, `net_loop`, `net_main`, `net_qsocket`, `pak`, `phys_cvars`, `snd_dma`, `snd_mem`, `snd_umx`, `sound`, `v_roll`.                 | Alone, after 5A and 5B |
| 5R2   | Rename core: `gl_draw`, `gl_fog`, `gl_model`, `gl_refrag`, `gl_texfilter`, `host`, `host_cmd`, `mod_alias`, `mod_brush`, `mod_shared`, `mod_sprite`, `model`, `pr_comp`, `pr_edict`, `pr_exec`, `pr_sprintf`, `progs`, `render`, `vid_dynres`. | Alone, after 5R1       |
| 5R3   | Rename `core/client/` (14) and `core/server/` (6).                                                                                                                                                                                             | Alone, after 5R2       |
| 5R4   | Rename `render/` (22).                                                                                                                                                                                                                         | Alone, after 5R3       |
| 5R5   | Rename `games/quake/` (13) and `app/` (3).                                                                                                                                                                                                     | Alone, after 5R4       |
| 5R6   | Rename platform input, video and host: `gl_contextloss`, `host_hidden`, `in_web`, `pwa_launch`, `sys_browser`, `touch`, `touch_editor`, `touch_layout`, `vid`, `vid_vsync`, `wake_lock`, `webxr`.                                              | Alone, after 5R5       |
| 5R7   | Rename platform net, audio, storage and content: `autosave`, `bgm_tracker`, `cd_audio`, `intro`, `librequake`, `net_rtclobby`, `net_webrtc`, `net_websocket`, `net_webtransport`, `turnstile`, `url_config`, `userdata`, `webmcp`.             | Alone, after 5R6       |
| 5T0   | Type the shared structs other files depend on (`edict_t`, `client_t`, `cvar_t`, `qsocket_t`, `entity_t` and the like), the state objects, and `server_context.ts`'s `any`. Owns those files and the `check` task in `deno.json`.               | After 5R7              |
| 5T1–7 | Type one rename group each, re-split by the recorded error counts so that no step is too large for one session.                                                                                                                                | Together, after 5T0    |

Phase 5 is done when:

- no `.js` file is left in `src/` apart from the URL-loaded workers and
  worklets;
- no `@ts-nocheck` is left in `src/`;
- `deno task layers` reports no cycle;
- 5S found no regression, or each one it found is fixed.

### Phase 5 handover, 2026-12-02

Phase 5 is done. Checked at `dev` `d92d4b9`:

- no `@ts-nocheck` is left in `src/`, and `deno task check` passes with 0 errors
  (10,293 at the renames, 3,073 after wave 3);
- the only `.js` files in `src/` are the URL-loaded `host_tick_worker.js` and
  `bgm_tracker_worklet.js`;
- `deno task layers` reports no static cycle, inside a layer or across;
- 5S found no regression, and its two older bugs were already fixed (above).

Merged:

- **Renames** #380–#387, the typing-step table #388, and waves 1–3: 5T0 (#389),
  5T1 (#390), 5T5 (#391), 5T2 (#392), 5T3 (#393), 5T4 (#394), 5TC (#395), 5T11
  (#396), 5T22 (#397), 5T24 (#398), 5T23 (#401), 5T9 (#402), 5T7 (#403), 5T8
  (#404), 5T10 (#405), 5T6 (#406).
- **Wave 4:** 5T14 (#410), 5T21 (#412), 5T12 (#413), 5T15 (#415), 5T16 (#417).
- **Wave 5:** 5T17 (#420), 5T13 (#421), 5T19 (#422), 5T20 (#423), 5T18 (#424).
- **Fixes found while typing:** #400 (`SV_CheckBottom` and `SV_UserFriction`
  passed `true` where C passes `MOVE_NOMONSTERS`); #418 (`Touch_MenuShown`
  dropped the driver's value from 2c662e2, so the touch-fit menu scale never
  switched); #423 (`handleTouchEnd` read an undeclared `cls`, a ReferenceError
  on touch end in game).

What the wave 4 and 5 steps export, for later work:

- `menu`, `menu_cvars`, `nav`, `room_rules`, `quakedef`, `protocol` and
  `default_cfg` (#415): nav exports `NavGraph`, `NavEnt`, `NavPath` and the
  other graph types; `NavEnt.mins`/`maxs` are nullable and `drop`, `dest`,
  `nodes` and `dest_node` optional. menu_cvars exports `MenuCvarItem` and
  `MenuCvarPage`.
- `gl_rsurf`, `gl_rmain`, `gl_rlight`, `glquake`, `gl_frustum`, `gl_rmisc`
  (#417): glquake exports the renderer's view of core structs (`QuakeTexture`,
  `RenderEntity`, ...); `glpoly_t.verts` is `Float32Array | Float32Array[]`
  (flat for lightmapped polys, one array per vertex for warped ones).
- `agent` and `game` (#421): agent exports its option and result types
  (`AgentAction`, `AgentObserveOpts`, `AgentObservation`, `AgentMapView`,
  `AgentRLOpts`, ...); its public functions are unchanged.
- Model render (#420): `RenderAliasHeader` (glquake) carries the md5 and cache
  fields; `aliashdr_t.posedata` is `(trivertx_t | posevert_t)[][]` and
  `commands` `Int32Array | number[]`, as the renderer fills them. Since #449
  `aliashdr_t.posedata` is `Uint8Array[]` (4 bytes per vertex: x, y, z,
  lightnormalindex), and `poseverts` is a pose count or the same arrays while
  the model loads. `gl_md5` exports `MD5Model` and `AliasPoseTemplate`;
  `gl_mesh` exports `lerpdata_t`.
- Effects (#424): `gl_sky` exports `SkyBox` and `SkyBoxFaces`, `gl_warp`
  `SkyMiptex` and `SkyTextures`, `gl_warmup` `WarmupTestHooks`. The lazy passes
  (`gl_gamma`, `gl_softemu`, `gl_screenwarp`) hold their objects in one nullable
  record, so no member is nullable once the pass exists.
- Input and touch (#422, #423): `input_port` types `cl`, `cls`, `sv` and `svs`
  as port-declared slices (`InputClientLike`, `InputClientStaticLike`,
  `InputServerLike`, `InputServerStaticLike`) and `sbarGetFootprint` as
  `FootprintRect[]`. `touch_layout` exports `TLProfile`, `TLStore` and the
  other layout types; `wake_lock` exports `WakeLockNavigatorLike` and
  `WakeLockDocumentLike`; nipplejs has a `nipplejs.d.ts`. **Done (#588)**:
  `input_port` also types `worldmodel`, `cvarFindVar` and `InputDriver.move`
  with core's own types (type-only imports), and `move` is a function property.
  The weapon-wheel tables are `touch.ts` constants and the sound levels are
  `audio_port` hooks.

Follow-ups, each a small PR (none blocks Phase 6):

- Align `RendererLike` (`vid_state.ts`) with three's `WebGPURenderer` and drop
  the two `as unknown as RendererLike` casts in `vid.ts` and `webxr.ts` (#412).
  **Done (#430)**, as Phase 6 step 6.2: method syntax and three's parameter and
  return types, `onDeviceLost` and `xr` required, and `webxr.ts` types the
  port's `xr` slot as three's `XRManager` through a `declare module`
  augmentation of `RendererSlots`. Three narrowings of `getContext()` (unknown
  in three) remain, in `gl_rmain.ts`, `gl_rmisc.ts` and `gl_contextloss.ts`.
- A port-declared texture and entity extension type in core could replace the
  renderer's bridge casts (`as QuakeTexture`, `as RenderEntity`), 13 in
  `gl_rsurf`/`gl_rmain` (#417) and the few listed in #420 and #424. **Done
  (#432)**, as Phase 6 step 6.3: `render_port.ts` declares empty
  `GpuTextureSlots` and `EntitySlots` interfaces (`entity_t` extends
  `EntitySlots`, `GpuTexture` intersects `GpuTextureSlots`), and `glquake.ts`
  fills them with `declare module "../core/render_port.ts"`: the slots become
  `THREE.Texture` plus the renderer's `_cutout` and `_paliashdr`, and the
  per-entity mesh caches. `QuakeTexture` and `RenderEntity` are now aliases of
  `GpuTexture` and `entity_t`. 14 of the 19 bridge casts are removed (11 in
  `gl_rsurf`, one each in `gl_rmain`, `gl_mesh` and `gl_model_upload`). What
  remains: the uploader's brand minting (`gl_model_upload`, `gl_playerskin`,
  `gl_warmup`), the sprite frame's `0` sentinel in `gl_rmain`, and the `delete`
  over `Object.keys` in `R_NewMap`.
- `sv_main`'s `client_lastcmd_t` cast is redundant since `client_t.lastcmd` is
  declared (#413).
- `server/agent_mcp.ts` still holds the agent module as `any` (#421).
- Some `core/` files (`snd_dma`, `sound`, `keys`, `console`, `host_cmd`) use DOM
  APIs: layering debt from before Phase 5.
- Unconfirmed: once, on WebGL2, the 3D view stayed black after a context loss
  and restore that followed a WebGPU session in the same tab; four later cycles
  recovered (#423, Not verified).

Changes to the table below:

- **5TC** is a new step, run in wave 2: `client.ts` (from 5T10) and `render.ts`
  (from 5T6). Like 5T0, it typed the structs the client steps share before they
  started.
- **Wave 2** was 5TC, 5T11, 5T22, 5T23 and 5T24, the steps that depend least on
  the client structs. Wave 3 was 5T6–5T10.
- **Waves 4 and 5 put producers first.** Wave 4 has the steps the others import:
  5T16 (`glquake`, `gl_rmain` and `gl_rsurf`, imported across 5T17 and 5T18),
  5T15 (`menu` and `nav`, imported by 5T13 and 5T14), 5T12 (`pr_cmds`, imported
  by 5T13) and 5T21 (`vid` and `webxr`, imported by 5T19 and 5T20). 5T14 runs
  alongside 5T15 and merges `dev` if it needs `menu`'s types.
- **5T15 also owns** `room_rules` (from 5T13, since `menu` imports it) and
  `quakedef`, `protocol` and `default_cfg`, which were untyped and in no step.
- **Wave 5:** 5T19 and 5T20 import each other (`touch` imports `touch_layout`
  and `wake_lock`; `in_web` imports `touch` and `touch_editor`), so one merges
  first and the other merges `dev`.

Precedents the typing steps follow (each PR body lists its own):

- **`declare` for class fields.** Plain field declarations emit `undefined`
  initialisers, which cost 3–12% on `server_bench` (#389).
- **Type-stripped JS diff.** Each PR strips types on `dev` and on the branch,
  diffs the JS, and lists every runtime edit.
- **DOM types** come from a per-file `/// <reference lib="dom" />` in the files
  that name them (#392). `deno.json` `lib` is untouched. The lib is then
  program-wide under `deno check`, so the line records which files use the DOM.
  Some `core/` files (`snd_dma`, `sound`, `keys`, `console`, `host_cmd`) use DOM
  APIs: that is layering debt from before Phase 5.
- **Ports declare their own shapes.** `src/platform/` interfaces (`QSocket`,
  `NetServerLike`, `DynResStateLike`, `URLCfgMenuPage`, ...) describe what they
  need, and core classes `implements` them. Platform imports no type from core.
- **`!`** is accepted where C reads a pointer unchecked, with a reason. No `as`
  casts at call sites. Casts inside a function that mirror a C cast are listed
  in the PR.
- **Other steps' files.** A types-only edit in a file a session doesn't own
  needs the coordinator's approval, goes in its own commit, and is listed in the
  PR body. Two sessions that need each other's files are ordered: one merges
  first and the other merges `dev` into its branch.
- **Vendored libraries** with no usable types get a small `.d.ts` next to their
  user (`libopenmpt.d.ts`, `zipjs.d.ts`, #398, `nipplejs.d.ts`).
- **Bench noise.** With five sessions on one machine, timings come from
  interleaved A/B runs against an `origin/dev` export. Single cold samples
  (`load1`, `first`) swing more than 5%; the gate uses medians or geomeans.

### Phase 5 typing steps, decided 2026-12-02

Each step removes `@ts-nocheck` from its files and fixes their errors under the
strict settings, with at most about 500 errors and 20 files. Counts are from the
rename PRs; 5T0 should lower the others.

| Step | Files (errors)                                                                                                                                                      | Total |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 5T0  | `progdefs` 270, `progs` 132, `cvar` 71, `net_qsocket` 27; the `check` task in `deno.json`; replaces the `cvar_t` and `edict_t.v` placeholders                       | 500   |
| 5T1  | QuakeC VM: `pr_exec` 210, `pr_edict` 193, `pr_sprintf` 48, `pr_comp` 30                                                                                             | 481   |
| 5T2  | Sound: `snd_dma` 213, `cd_audio` 132, `snd_mem` 64, `sound` 39, `snd_umx` 20                                                                                        | 468   |
| 5T3  | Net core, file system, host: `net_main` 99, `pak` 84, `net` 79, `host` 54, `net_loop` 35, `vid_dynres` 13, `image` 10                                               | 374   |
| 5T4  | Commands, console, keys: `host_cmd` 175, `keys` 72, `console` 66, `cmd` 46, `v_roll`, `key_tables`, `cmd_args`, `common`, `canvas2d`, `phys_cvars`                  | 379   |
| 5T5  | Model loaders: `mod_brush` 272, `mod_alias` 65, `mod_shared` 37, `model` 29, `mod_sprite` 11, `gl_model`, `gl_texfilter`                                            | 414   |
| 5T6  | Core draw and screen: `gl_draw` 140, `gl_screen` 109, `gl_refrag` 34, `chase` 27, `cl_frame` 27, `gl_fog` 26, `render` 26, `cl_host` 25, `cl_shared`                | 414   |
| 5T7  | `cl_main` 480                                                                                                                                                       | 480   |
| 5T8  | `cl_parse` 412, `cl_input` 82                                                                                                                                       | 494   |
| 5T9  | Prediction: `pmove` 269, `cl_pred` 200                                                                                                                              | 469   |
| 5T10 | View and demos: `view` 258, `cl_demo` 102, `client` 97                                                                                                              | 457   |
| 5T11 | Server: `world` 179, `sv_main` 143, `sv_phys` 81                                                                                                                    | 403   |
| 5T12 | `sv_user` 122, `cl_reconnect` 72, `pr_cmds` 71                                                                                                                      | 265   |
| 5T13 | Agent and game module: `agent` 411, `game` 51, `room_rules` 10                                                                                                      | 472   |
| 5T14 | HUD: `sbar` 337, `cl_tent` 73, `cl_game`, `gl_screen_hud`                                                                                                           | 416   |
| 5T15 | Menus and nav: `nav` 241, `menu` 214, `menu_cvars` 19                                                                                                               | 474   |
| 5T16 | World render: `gl_rsurf` 242, `gl_rmain` 101, `gl_rlight` 36, `glquake` 29, `gl_frustum`, `gl_rmisc`                                                                | 423   |
| 5T17 | Model render, particles: `gl_mesh` 83, `gl_md5` 74, `r_part` 51, `gl_rdebug` 47, `gl_model_upload` 40, `gl_entalpha`, `gl_playerskin`                               | 312   |
| 5T18 | Effects, post-processing: `gl_rmirror` 74, `gl_warmup` 53, `gl_softemu` 34, `gl_postprocess` 28, `gl_gamma`, `gl_sky`, `gl_warp`, `gl_screenwarp`, `three_renderer` | 274   |
| 5T19 | Touch: `touch` 399, `touch_editor` 92                                                                                                                               | 491   |
| 5T20 | Input: `in_web` 248, `touch_layout` 108, `wake_lock`, `gl_contextloss`, `pwa_launch`, `sys_browser`                                                                 | 394   |
| 5T21 | Video, XR, hidden-tab host: `webxr` 125, `host_hidden` 60, `vid` 56, `vid_vsync` 32                                                                                 | 273   |
| 5T22 | WebRTC: `net_webrtc` 243, `net_rtclobby` 122, `turnstile` 42                                                                                                        | 407   |
| 5T23 | Socket drivers, app: `net_webtransport` 187, `net_websocket` 142, `host_guard`, `net_browser`, `render_browser`                                                     | 343   |
| 5T24 | Music, storage, content: `bgm_tracker` 167, `userdata` 95, `intro` 47, `librequake` 47, `webmcp` 30, `url_config` 22, `autosave` 8                                  | 416   |

- **5T0 runs alone first.** Then 5T1–5T24 run in waves of about five, so that
  the bench timings on one machine stay meaningful.
- **Disjoint files.** A step changes only its own files, including the types
  they export. A step that needs a change in another step's file reports it to
  the coordinator, which schedules it.
- **Every phase 3 rule applies**: hot paths read plain fields, the timing gate,
  unchanged checksums and the C reference names. A step that changes only types
  still runs the benches, since a type fix can change code.
- **Each step:** `deno task ci`, `deno task layers`, `deno task smoke` on both
  renderers, and one PR whose body says what wasn't verified.
- The bench files still have comments about "bootstrapping the import cycle",
  out of date since 5A. A step that touches them can fix them.
- Merge only when the maintainer says so in chat, with `gh pr merge --merge`
  after CI passes.

### Phase 6, decided 2026-12-02

The maintainer approved this table as is on 2026-12-02. The measurements behind
it, the harness's limits and the raw data paths are in
`docs/perf/perf-baseline-2026-12.md`; "ceiling" and "estimate" below refer to
figures there.

Decisions:

- The table below was approved as is.
- Step 6.6b may change the `build_bench` checksum, approved in advance. Step 6.7
  still needs its own approval before it starts.

Each step is one session: at most about 20 files and one browser check. Each
keeps `deno task ci`, `deno task layers` and `deno task smoke` (both backends)
green, leaves the bench checksums above unchanged unless stated, and applies the
Phase 3 rules. Targets are in the harness's low-end ms (4× throttle, this GPU).
**"Ceiling"** means an upper bound measured by the ablation above;
**"estimate"** means a guess that the step's first measurement should confirm.
Phone figures are 6.D's, absolute values on a flagship
(`docs/perf/perf-device-2026-12.md`), not low-end ones.

| Step | Work                                                                                                                                                                                                                                                                                                                                                               | Metric and target                                                                                                                                                                                                                                                                                 | Files / scope                                                                                                                                                            | Risk                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.0  | **Harness.** Add to `perf.js`: main-thread task/script ms, GC counts and heap after GC, load time at the throttle, the scene census, an optional production-bundle mode (`vite build` and `preview`), and a gameplay/demo path with dlights, particles and entities (a recorded demo). Fix the relative `PERF_OUT`. Later steps' gates depend on it.               | No frame target. After it, every later step quotes before/after JSON.                                                                                                                                                                                                                             | `tools/browser/perf.js`, `lib.js`, `../README.md` (about 3–5 files)                                                                                                      | Low                                                                                                                                                                  |
| 6.1  | **Bench hygiene.** Fix `render_bench`'s `conchars` error so the 2D path has a gate; refresh the stale "bootstraps the import cycle" comments; keep this document's checksums as the baseline.                                                                                                                                                                      | None; restores the 2D timing gate.                                                                                                                                                                                                                                                                | `tools/bench/*.js` (7 files)                                                                                                                                             | Low                                                                                                                                                                  |
| 6.2  | **`RendererLike` aligned with `WebGPURenderer`** (Phase 5 follow-up). Type-only.                                                                                                                                                                                                                                                                                   | None. Clears the way for 6.3 and later by making the renderer port match three's type.                                                                                                                                                                                                            | `platform/vid_state.ts` and its users: `gl_postprocess`, `gl_warmup`, `gl_rmirror`, `gl_softemu`, `webxr`, `vid`, `three_renderer`, `gl_contextloss` (about 10–12 files) | Low (type-only; check the type-stripped JS diff)                                                                                                                     |
| 6.3  | **Core extension type for the renderer's bridge casts** (Phase 5 follow-up): a port-declared renderer slot on `GpuTexture` and `entity_t`. Type-only. Runs after 6.2 (shares `gl_warmup`).                                                                                                                                                                         | None.                                                                                                                                                                                                                                                                                             | `core/render_port.ts`, `gl_playerskin`, `gl_warmup`, `gl_materials`, `gl_model_upload`, `gl_rmain`, and the core types (about 8–12 files)                                | Low                                                                                                                                                                  |
| 6.4  | **Per-frame CPU hygiene** (after 6.0, 6.2, 6.3). Read the frame clock once per frame instead of through the `cl_frame` getter in `R_TextureAnimation`, `R_WarpTime` and the other per-surface readers; make the world batches static (`matrixAutoUpdate = false`, and update the camera and moving objects by hand) so `updateMatrixWorld` skips 840–1000 objects. | Main thread: matrices up to −0.4 ms on WebGPU `lq_e1m1` (−10%) and −0.4 on `lqdm4` (ceiling); allocation −15 KB a frame (still an estimate: no before/after on a device, `cl_frame.ts:18`); GC unchanged                                                                                          | `gl_rsurf.ts`, `gl_rmain.ts`, `gl_rlight.ts`, `cl_frame.ts`, `r_bind.ts` (about 5 files)                                                                                 | Low–medium: camera and brush entities must still update                                                                                                              |
| 6.5  | **Water and warp surfaces batched.** Group warp surfaces by texture and alpha, as sky already is, instead of one `Mesh` per surface with its geometry rebuilt on the CPU each frame; keep the look of `EmitWaterPolys` (id's C, QuakeSpasm `r_waterwarp`).                                                                                                         | `lqdm4` water/sky meshes 1.5 ms (WebGPU) / 1.9 ms (WebGL2) of the frame: ceiling −1.5/−1.9; `world_bench` water calls 0.9–31 → 0.1–0.9; `EmitWaterPolysQuake` allocation → 0                                                                                                                      | `gl_rsurf.ts`, `gl_warp.ts`, `gl_materials.ts`, the water tests (about 4–6 files). Serial after 6.4 (same file)                                                          | Medium: visual fidelity (warp, lit water, underwater) needs a browser check on both backends                                                                         |
| 6.6  | **Fewer, larger world batches.** Prototype first (session 6.6a: merge the per-(texture, lightmap) batches into one `BatchedMesh` per lightmap page or a texture array with a per-instance index; measure on both backends; no merge if the ablation shows less than 1 ms). Then implement (6.6b).                                                                  | World batches 2.0 ms (WebGPU) / 4.1 ms (WebGL2) on `lq_e1m1`, 3.4 / 5.7 on `lqdm4`: ceiling about half the frame; a realistic first target is half of that (still an estimate; on the phone 75 and 138 visible batches). The cost follows visible objects (171 and 205), so aim for fewer than 40 | `gl_rsurf.ts`, `gl_materials.ts`, `gl_model_upload.ts`, `gl_warmup.ts`, `gl_rmirror.ts`, `gl_sky.ts` (about 8–12 files). Serial after 6.4 and 6.5                        | **High:** the build hash (`build_bench`) changes by design and needs the maintainer's approval; texture-animation, fog, fullbright, `.lit` and water must not change |
| 6.7  | **Sub-draw count on WebGPU.** Order each batch's instances (leaf geometry) so that PVS-visible surfaces are contiguous and merge into fewer `drawIndexed` calls, or rebuild a per-frame index list. Do only if 6.6 leaves the batch count high.                                                                                                                    | WebGPU `lq_e1m1` 1357 → about 171–400 draws; `_draw`/`setVertexBuffer` is about 5–8% of the sampled time (−0.2 to −0.4 ms, still an estimate; draws on the phone 126 on `lq_e1m1`, 221 on `lqdm4`)                                                                                                | `gl_rsurf.ts`, `gl_model_upload.ts` (about 2–3 files). After 6.6                                                                                                         | Medium: instance order changes `build_bench`'s hash by design                                                                                                        |
| 6.8  | **Memory and load investigation.** Heap snapshot of `lq_e1m1` (what holds the 100 MB), a load-phase trace (`performance.measure` marks for BSP, build, textures, warm-up), then the largest fix: for example drop CPU copies of uploaded textures and lightmaps, or defer the shader warm-up.                                                                      | JS heap after GC on `lq_e1m1` 100 MB → under 70 MB (phone: 66.4 MB); load at 4× 4.0 s → under 3 s (phone, production bundle over USB: 2.4–2.6 s)                                                                                                                                                  | `gl_model_upload.ts`, `gl_rsurf.ts` (lightmaps), `gl_warmup.ts`, `pak.ts`, `librequake.ts` (about 8–12 files). Serial with the `gl_rsurf.ts` steps                       | Medium                                                                                                                                                               |
| 6.9  | **Bundle audit.** What the production client loads before the first frame (630 KB gzip of JS), what three.js tree-shaking drops, and whether the `libopenmpt` worklet (549 KB gzip) loads lazily; split what can be deferred.                                                                                                                                      | Critical-path JS gzip 630 KB → −20% (an estimate when set; bytes, not a device figure; not met)                                                                                                                                                                                                   | `vite.config.ts`, `main.js`, `static/vendor/` loaders (about 4–6 files). Disjoint from every `src/render/` step                                                          | Low–medium: service worker cache names                                                                                                                               |
| 6.10 | **GPU timing in the engine.** `scr_showfps`/`r_speeds`-style overlay with GPU time (WebGPU timestamp queries, WebGL2 `EXT_disjoint_timer_query_webgl2`) next to `renderer.info`, and the same in the harness JSON. Check first that three r187 exposes timestamps for both backends.                                                                               | Gives the GPU number the harness lacks; no frame target                                                                                                                                                                                                                                           | `three_renderer.ts`, `gl_screen.ts`, `tools/browser/perf.js` (about 4–6 files)                                                                                           | Low–medium                                                                                                                                                           |
| 6.D  | **Device pass** (maintainer's phone). Run the harness against a real Android Chrome over USB (CDP), with 6.0 and 6.10 in place: frame times, GPU time, heap and thermals over five minutes; check `vid_dynres`'s thresholds and decide whether a low-end preset is needed.                                                                                         | Replaces every "estimate" above with a device number; sets the real targets                                                                                                                                                                                                                       | `tools/browser/` (remote connection), docs. Needs the device                                                                                                             | Depends on the device                                                                                                                                                |

**Order and parallelism.** The steps touching `gl_rsurf.ts` (6.4, 6.5, 6.6, 6.7,
6.8) must run one after another, and 6.5–6.7 should wait for the harness.

- **Wave A (together, disjoint files):** 6.0 (`tools/browser/`), 6.1
  (`tools/bench/`), 6.2 then 6.3 (`src/` types; 6.3 after 6.2, since they share
  `gl_warmup`), and 6.9 (the bundle; no `src/render/`).
- **Wave B, after 6.0, 6.2 and 6.3 merge:** 6.4, then 6.5, in series; 6.10
  beside them (it touches `three_renderer.ts`, `gl_screen.ts` and the harness,
  not `gl_rsurf.ts`; it must merge `dev` if 6.0 lands first).
- **Wave C:** 6.6a (the prototype, read-only apart from a scratch branch, can
  start with Wave B), then 6.6b, then 6.7 and 6.8, in series.
- **6.D** whenever the device is at hand, after 6.0 and 6.10.

Where to start, if the maintainer wants the shortest path to a visible win: 6.0
and 6.4 (cheap, low risk), then 6.5 (water, `lqdm4`'s second cost), and the 6.6a
prototype to find out whether the half-frame ceiling is real. Everything marked
"estimate" should be re-set from the 6.0 numbers before its step starts.

Progress:

- **6.0 Done (#429).** `deno task perf` reports main-thread task and script
  time, GC counts, JS heap after a forced GC, load time under the CPU throttle
  and a scene census. It runs a `combat` path (dynamic lights, particles) and a
  LibreQuake `timedemo` path as well as the spin, and has a production-bundle
  mode (`--prod`: `vite build` into a temp folder, served with `vite preview`).
  A relative `PERF_OUT` works. Fields and flags are in
  `tools/browser/README.md`.
- **6.1 Done (#427).** `render_bench` mounts the repository's pak, loads
  `gfx.wad` and the palette, and gives `Draw_Init` stub canvases, so its 2D rows
  draw for real (each row fails if no draw call reaches the canvas). The
  "bootstraps the import cycle" imports of `gl_rsurf.ts` are gone from
  `model_bench`, `net_bench` and `render_bench`; `build_bench` and `world_bench`
  still import it for `GL_BuildLightmaps` and the world walk.
- **6.2 Done (#430).** See the Phase 5 follow-ups above.
- **6.3 Done (#432).** See the Phase 5 follow-ups above.
- **6.4 Done (#435).** The `cl_frame` import-cycle reason no longer holds
  (`deno task layers` reports no cycles), so the `refdef`, `visedicts`,
  `dlights`, `lightstyles` and `fog` fields and the `cl_world` arrays
  (`entities`, `static_entities`, `temp_entities`) are plain fields. The clock
  getters (`time`, `oldtime`, `realtime`, `frametime`) stay accessors, because
  `cl.time` has several writers (`cl_main`, `cl_demo`, `CL_LerpPoint` rewrites
  it mid-frame), so a copy would go stale. Each double read allocates a heap
  number, so the renderer reads the clock once per frame or call: `gl_rsurf`
  keeps it in a `Float64Array` (`R_ReadFrameClock`) that
  `R_TextureAnimationFrame`, `R_UpdateAnimatedMaterialFrame` and the warp time
  read, and `gl_rmain` and `gl_rlight` hoist `cl.time` out of their per-dlight
  loops. The public `R_TextureAnimation` and `R_UpdateAnimatedMaterial` still
  read the live clock. World, water, sky and brush-entity child meshes set
  `matrixAutoUpdate = false`, which skips `updateMatrix` for about 1000 objects
  (`lq_e1m1`) a frame; brush entity groups, the camera, alias models, sprites,
  particles and the viewmodel are still posed every frame.
  `matrixWorldAutoUpdate` is left on, because WebXR scales the scene.
- **6.5 Done (#440)**, for the world. `R_BuildWaterBatches` groups the world's
  turbulent surfaces by texture (and, for lit water, lightmap page) into one
  `BatchedMesh` each, in a `quake_water` group beside `quake_world` so the
  `build_bench` hash is unchanged. PVS visibility drives them like the other
  world batches, and `R_UpdateWaterBatches` picks each batch's material from the
  liquid alpha cvars once a frame; a translucent batch sorts its instances back
  to front. Brush-entity water still uses one `Mesh` per surface through
  `EmitWaterPolysQuake`; since #465, a brush entity's liquid faces are merged
  into one mesh per (texture, lit lightmap block) in its group instead. On
  `lqdm4` at low-end the frame time falls 1.1–1.5 ms on the best of ten runs
  (1.2–1.9 ms at the lower quartile) on both backends, and its meshes fall from
  171 to 75; `lq_e1m1`, which has few liquid surfaces, is within the noise. The
  warp had already moved to the GPU before this step, so the per-frame geometry
  rebuild the plan describes no longer existed. Left for 6.6 and 6.7: sky is
  still unbatched, and on WebGPU each visible water instance is still its own
  sub-draw (`lqdm4` draw calls rose from 4445 to 4779 there; they fell from 309
  to 218 on WebGL2).
- **6.6a Done (#444)**, and recommends go. One `BatchedMesh` per (texture size,
  alpha test, underwater, lit) with texture arrays and a lightmap array takes
  the visible world objects from 171 to 13 (`lq_e1m1`) and 221 to 23 (`lqdm4`)
  and the low-end frame on `lqdm4` from 6.0 to 3.2 ms (WebGPU) and 8.1 to 4.2 ms
  (WebGL2), against the 1 ms rule. WebGPU draw calls rose 20–30% (6.7's problem)
  and the GPU time on `lqdm4` WebGL2 rose about 1 ms in the run, which 6.6b had
  to explain first. Results, the skipped features and the 6.6b design are in
  `../perf/perf-world-batches-2026-12.md`.
- **6.6b Done (#446).** The world draws from texture arrays in merged batches,
  one per (texture array, lit, underwater, fence, map region). PVS-visible world
  batches fall from 171 to 75 on `lq_e1m1` and from 221 to 138 on `lqdm4`,
  WebGPU draws and triangles are at or below base (1347 → 1279 and 4798 → 4676
  draws), WebGL2 GPU time on `lqdm4` falls from 5.3 to 4.5 ms, and the pixels
  hold once. The `build_bench` hashes changed by design. Results and the
  fidelity check are in `../perf/perf-world-batches-2026-12.md`. A map with more
  than 256 lightmap blocks (Arcane Dimensions' `ad_tears` has 297) drew black on
  WebGPU, because the blocks were one texture array past the default
  `maxTextureArrayLayers`; since #489 they are split into arrays of at most 256
  layers, and merged batches are one per (texture array, lightmap array, lit,
  underwater, fence, map region).
- **6.7 Done (#451).** Each world and water batch draws a run of neighbouring
  visible surfaces as one call (`R_MergeBatchDraws`, `gl_world_batch.ts`), and
  the batches' surfaces are in leaf order so the PVS shows runs. WebGPU draws a
  frame fall from 1277 to 126 on `lq_e1m1` and from 4623 to 222 on `lqdm4`
  (low-end, spin), with the same objects and triangles; WebGL2 draw counts (76
  and 144) are unchanged, its frame falls by about 1.9 ms and WebGPU's by about
  1 ms on `lqdm4`. The `build_bench` hashes changed by design (the surface
  order). Results are in `../perf/perf-world-batches-2026-12.md`.
- **6.8 Done (#449).** Alias model vertices are typed arrays instead of object
  graphs, and the agent nav graph is built when first used instead of at the
  level event. `lq_e1m1` JS heap after GC falls from 92.2 to 72.5 MB (the
  under-70 MB estimate is not met) and load at 4× from a 4056 ms median to 2730
  ms (the under-3 s estimate is met). The world model's per-surface structures
  (about 24 MB) were left for after 6.7. `icaro:*` load-phase marks are in the
  code and in `perf.js`'s `load.phases`. Findings:
  `../perf/perf-memory-load-2026-12.md`.
- **6.8 follow-up Done (#453).** The vectors of `entity_t`, `entity_state_t` and
  `mtexinfo_t` are views of one `ArrayBuffer` per struct or lump. `lq_e1m1` JS
  heap after GC falls from 72.5 to 66.5 MB (WebGPU; 72.6 to 66.8 on WebGL2), so
  the under-70 MB estimate is met. Draws and bench checksums are unchanged.
  Results are in `../perf/perf-memory-load-2026-12.md`.
- **6.D Done (#454).** `deno task perf` runs on an Android phone
  (`PERF_DEVICE=android`, `PERF_SUSTAIN`), and a Galaxy S25 Ultra holds 60 Hz
  (120 Hz while touched) on both backends, with 66.4 MB of JS heap on `lq_e1m1`
  and a 2.4–2.6 s load; five minutes of unpaced combat reach "light" thermal
  status. No low-end preset is needed on that phone; low-end targets are still
  estimates. `vid_dynres`'s thresholds are unchanged, but its refresh estimate
  falls too low on the phone and drops the resolution while frames are on time:
  open. Findings: `../perf/perf-device-2026-12.md`.
- **Left (2026-12-03):** a low-end device is still unmeasured. The `vid_dynres`
  refresh estimate is no longer open (**Done (#456)**): the new one held full
  scale on the phone, including through drops from 120 to 60 Hz.
- **6.9 Done (#428).** `main.js` holds only the intro half and imports the
  engine (`src/app/engine_start.js`) dynamically, so the intro page needs 25 KB
  gzip of JavaScript instead of 596 KB. The bytes before the first game frame
  are unchanged, so the −20% estimate was not met. `libopenmpt` was already
  lazy. Findings and the deferrals left out are in
  `../perf/perf-bundle-2026-12.md`.
- **6.10 Done (#434).** The `r_gputime` cvar times the render passes with
  three's timestamp queries on WebGPU and WebGL2 and shows `N.NN ms gpu` above
  the `scr_showfps` line; `deno task perf` reports `gpu` (median and p95) per
  run. Checked on the phone in 6.D (#454): the WebGPU timer works; Chrome there
  gives WebGL2 none.

### Phase 7, decided 2026-12-03

The maintainer approved this table as is on 2026-12-03 (7.17 and 7.18 were added
later that day). Each step's session reads the reference source (the
`quake-c-reference` skill) and the docs its findings cite before changing code.
Phase 7 is single-player fidelity (`vision.md` goal 1, since deleted). The findings (F1 and
so on), their evidence and what wasn't checked are in
`fidelity-baseline-2026-12.md`.

Each step is one session and one PR, at most about 20 files. Each keeps
`deno task ci`, `deno task layers` and `deno task smoke` green and leaves the
bench checksums unchanged unless stated. Rows are in priority order: what shows
in the most played content comes first.

| id   | step (goal)                                                                                                                            | files                                                                                                                                                                                                       | reference                                                                                        | done when                                                                                                                                                                                       | size        |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 7.1  | **Un-mirror the 3D view rectangle** (F1)                                                                                               | `gl_rmain.ts`, `tests/vid_test.js`; check `gl_postprocess.ts`, `gl_screenwarp.ts`, `gl_gamma.ts` use the same origin                                                                                        | id `gl_rmain.c` `R_SetupGL`                                                                      | A test of the origin fails without the fix; browser, both backends: `scr_sbaralpha 1`, `viewsize` 60, 100 and 110, underwater, `gamma`, `r_softemu`                                             | S           |
| 7.2  | **Send think intervals** (F3): a `PROTOCOL_ICARO` extension, client and server together                                                | `sv_phys.ts` (adds `oldframe`, `oldthinktime`), `sv_main.ts`, `progs.ts`, `protocol_defs.ts`, `cl_parse.ts`, `cl_main.ts`, `gl_mesh.ts` (its note), `tests/sv_packetentities_test.js`, `tests/lerp_test.js` | QS `sv_phys.c` `SV_Physics`, `sv_main.c` `SV_WriteEntitiesToClient`                              | Tests: a 0.2 s think reaches the client, 0.1 sends nothing, a client without the capability gets nothing new; any bench checksum change explained; browser: animations on an id1 and an mg1 map | M           |
| 7.3  | **Interpolate lightstyles**: `r_lerplightstyles`, `r_flatlightstyles` (F4)                                                             | `gl_rlight.ts`, `gl_rmisc.ts`, `tests/gl_rlight_test.js`                                                                                                                                                    | Ironwail `gl_rlight.c` `R_AnimateLight`                                                          | Tests for modes 0, 1, 2 and flat; browser: flickering lights; `deno task perf` before and after (styled surfaces update more often)                                                             | S-M         |
| 7.4  | **Underwater sound filter**: `snd_waterfx` (F5)                                                                                        | `snd_dma.ts`, new `tests/snd_waterfx_test.js`                                                                                                                                                               | Ironwail `snd_dma.c` `S_UnderwaterIntensityForContents`, `snd_mix.c` `S_SetUnderwaterIntensity`  | Test of the intensity per contents; browser, by ear (say if not heard)                                                                                                                          | S           |
| 7.5  | **Autosave and autoload**: `sv_autosave`, `sv_autosave_interval`, `sv_autoload` (F7)                                                   | `host.ts`, `host_cmd.ts`, `autosave.ts`, `tests/autosave_test.js`                                                                                                                                           | Ironwail `host.c` `Host_CheckAutosave`, `host_cmd.c`                                             | Tests of when it saves and what death loads; browser: die and reload; the hidden-tab save still works                                                                                           | M           |
| 7.6  | **Zoom and `freelook`** (F6)                                                                                                           | `cl_input.ts`, `cl_main.ts`, `core/client/gl_screen.ts`, `view.ts`, `in_web.ts`, new `tests/zoom_test.js`                                                                                                   | Ironwail `gl_screen.c` `SCR_UpdateZoom`, `cl_input.c`                                            | Tests of the FOV ramp and look without mouselook; browser: bound `+zoom`                                                                                                                        | M           |
| 7.7  | **`game`, `games`, `mods`, `maps`, `mapname`, `randmap`, `path`** (F8, F13). `game` reloads the page with `?game=`, a noted deviation  | `host_cmd.ts`, `pak.ts`, `url_config.ts`, `tests/host_cmd_inventory_test.js`, `tests/url_config_test.js`                                                                                                    | QS and Ironwail `host_cmd.c` `Host_Maps_f`, `Host_Mods_f`; `common.c` `COM_Game_f`, `COM_Path_f` | Command tests; `game` can't be run by a remote `stuffcmd`; browser: switch game and back                                                                                                        | M           |
| 7.8  | **Mods and Maps menus** (F8)                                                                                                           | `games/quake/menu.ts`, `menu_state.ts`, `tests/menu_test.js`                                                                                                                                                | Ironwail `menu.c` `M_Menu_Maps_f`, `M_Menu_Mods_f`                                               | Menu tests; browser: keyboard, mouse and touch                                                                                                                                                  | M           |
| 7.9  | **CSQC HUD design note** (F2): how a second progs runs, which builtins, what a remote server may load, and the cut into steps. No code | new `docs/design/csqc-design-2026-12.md`                                                                                                                                                                    | Ironwail `host.c` `CL_LoadCSProgs`, `pr_exec.c`, `pr_cmds.c`                                     | The maintainer approves the cut                                                                                                                                                                 | S           |
| 7.10 | **CSQC HUD** (F2): Ironwail's HUD-only set (`CSQC_DrawHud`, `CSQC_DrawScores`), Copper first, then Arcane Dimensions                   | set by 7.9, each part at most about 20 files                                                                                                                                                                | Ironwail `pr_cmds.c`, `host.c`, `sbar.c`                                                         | Per part: tests against a small test progs; browser: Copper, then AD's HUD; classic HUD unchanged without `csprogs.dat`                                                                         | L (several) |
| 7.11 | **External `.ent` and `.vis`**: `external_ents`, `external_vis` (F9)                                                                   | `mod_brush.ts`, `pak.ts`, new `tests/external_ents_test.js`                                                                                                                                                 | QS `gl_model.c` `Mod_LoadEntities`, `Mod_LoadVisibilityExternal`                                 | Tests with synthetic files; headless: `e1m1` under rerelease ctf takes the pak's `maps/e1m1.ent`                                                                                                | M           |
| 7.12 | **Scale brush models** (F10), after the sky fix merges                                                                                 | `gl_rsurf.ts`, `tests/gl_rsurf_test.js`                                                                                                                                                                     | QS `r_brush.c` `R_DrawBrushModel`                                                                | Test of the group's scale and culling bounds; browser: a scaled door                                                                                                                            | S           |
| 7.13 | **Let a mod's configs override the web defaults** (F11)                                                                                | `host.ts`, `default_cfg.ts`, `tests/default_cfg_test.js`, `tests/qs_config_compat_test.js`                                                                                                                  | id `host.c` `Host_Init`                                                                          | Test: first run keeps WASD on id1, and a mod `autoexec.cfg` bind wins                                                                                                                           | S           |
| 7.14 | **Play music from paks** (F12)                                                                                                         | `cd_audio.ts`, `pak.ts`, `tests/cd_audio_test.js`                                                                                                                                                           | QS `bgmusic.c` `BGM_PlayCDtrack`                                                                 | Test of the search order; browser: AD track 180, by ear                                                                                                                                         | S           |
| 7.15 | **Console commands**: `setpos`, `viewpos`, `condump`, `bindlist`, `writeconfig` (F13)                                                  | `host_cmd.ts`, `host.ts`, `cl_main.ts`, `keys.ts`, `console.ts`, `tests/host_cmd_inventory_test.js`                                                                                                         | QS `host_cmd.c`, `cl_main.c`, `keys.c`, `console.c`; Ironwail `host.c` `Host_WriteConfig_f`      | A test per command; untrusted `stuffcmd` can't write files                                                                                                                                      | M           |
| 7.16 | **Bigger local datagram** (F14)                                                                                                        | `engine_defs.ts`, `sv_main.ts`, `net_loop.ts`, `tests/sv_packetentities_test.js`                                                                                                                            | QS `quakedef.h` `MAX_DATAGRAM`                                                                   | Test over 4096 bytes; headless: `ad_magna` prints no overflow; remote datagrams unchanged                                                                                                       | S           |
| 7.17 | **Lightstyles on the GPU**: build styled lightmaps from per-style samples on the GPU, so `r_lerplightstyles` costs no CPU rebuilds     | `gl_rsurf.ts`, `gl_rlight.ts`, the world material's shader, `tests/gl_rlight_test.js`                                                                                                                       | Ironwail's lightmap update (`r_world.c`, its lightmap shader)                                    | Same lightmaps as the CPU path (test); `deno task perf` low-end: no extra script time with pulsing lights; browser, both backends                                                               | M           |
| 7.18 | **A saved config per game directory**, as QuakeSpasm (more below the table)                                                            | `host.ts`, `default_cfg.ts`, config storage (`platform/browser/userdata.ts`), `games/quake/menu.ts`, tests                                                                                                  | QS `host.c` `Host_WriteConfiguration`, `common.c` (per-game `config.cfg`)                        | Tests: a mission pack's binds don't reach id1; first run in hipnotic and rogue keeps WASD; reset keeps a mod's `default.cfg`; browser: switch game                                              | S-M         |

7.18 (added by the maintainer on 2026-12-03): each game directory keeps its own
saved config, so a mission pack's 1996 binds don't follow the player back to
id1. The web defaults also run after hipnotic's and rogue's own `default.cfg`
(id's stock file), a noted deviation that keeps WASD there. The menu's "reset to
defaults" (`menu.ts`) no longer re-binds WASD over a mod's `default.cfg` (found
in #480).

**Order and parallelism.** Steps in one wave share no source files.

- **Wave A:** 7.1, 7.2, 7.3, 7.4, 7.5 and 7.9.
- **Wave B:** 7.6 (after 7.2: `cl_main.ts`), 7.7 (after 7.5: `host_cmd.ts`),
  7.13 (after 7.5: `host.ts`), 7.16 (after 7.2: `sv_main.ts`) and 7.12 (after
  the sky fix).
- **Wave C:** 7.8 (after 7.7), 7.11 (after 7.7: `pak.ts`) and 7.15 (after 7.6,
  7.7 and 7.13: `cl_main.ts`, `host_cmd.ts`, `host.ts`).
- **Wave D:** 7.14 (after 7.11: `pak.ts`), and 7.10 once 7.9 is approved.
- 7.17 (added 2026-12-03, after 7.3 measured its cost) waits for 7.12:
  `gl_rsurf.ts`.
- 7.18 (added 2026-12-03, after 7.13) follows 7.15: both change `host.ts`.
- 7.14 (#485) and 7.15 (#483) merged on 2026-12-03.

Base content step 8 (`../base-content.md`) and the intro design's steps
(`../design/intro-design-2026-12.md`, which replace base steps 9 to 11) run
alongside; a step that shares a file with one in flight waits for it. No step
above takes the sky code or the sky cvars while the sky bug is being worked on.

Not planned (F15, F16): the other missing cvars, `hudstyle 3`, `r_softemu 2`,
gamma over the 2D layer, external sky textures, Q64 BSP, MD3, QSS's extension
builtins, `tracepos`, `imagelist`, `imagedump`, `sv_protocol`,
`r_showbboxes_filter`, and Arcane Dimensions' CSQC view and input functions (no
Ironwail reference).

Progress:

- **7.1 Done (#464).** The 3D view rectangle is no longer mirrored vertically
  (F1): `R_VrectToViewport` gives three.js a top-left `y`, so with
  `scr_sbaralpha 1` or `viewsize` below 100 the view sits above the status bar.
  Checked on WebGPU and WebGL2. **Done (#519):** the strips beside a status bar
  narrower than the screen are tiled when the bar is opaque (`scr_sbaralpha` 1),
  as QuakeSpasm and Ironwail's `Sbar_Draw` draws them; below 1 the view shows
  there. Checked on WebGPU and WebGL2.
- **7.2 Done (#469).** The server sends think intervals other than 0.1 s to
  `PROTOCOL_ICARO` clients (`ICAP_OPT_LERPFINISH`, escape
  `ICARO_EXT_LERPFINISH`). `net_bench`'s send checksums changed by design. Left
  then: the view weapon didn't take the player's `lerpfinish`. **Done (#507):**
  it takes the player's `LERP_FINISH` and `lerpfinish`, as in QuakeSpasm's and
  Ironwail's `view.c` `V_CalcRefdef`.
- **7.3 Done (#471).** `R_AnimateLight` interpolates lightstyles as Ironwail
  does, with `r_lerplightstyles` (default 1) and `r_flatlightstyles` (default
  0). With pulsing lights in view it rebuilt lightmaps on most frames: at one
  `lq_e1m1` view, about 1.4 to 2.2 ms more script per frame with a 4x CPU
  throttle (7.17 moved this to the GPU). Left then: with `r_dynamic 0` entities
  took each style's average, but world lightmaps weren't rebuilt. **Done
  (#497)** by 7.17: the world takes each style's average, as entities do and as
  in Ironwail.
- **7.4 Done (#466).** The underwater sound filter (`snd_waterfx`, F5) is
  Ironwail's filter run in an AudioWorklet, checked by test and by measuring the
  response in a desktop browser; nobody has listened to it. **Done (#518):** the
  client's `cl.forceunderwater` and the `snd_waterfx` toggle in the Sound menu.
  **Done (#520):** the server half and the warp. The forced warp was seen in a
  browser with `cl.forceunderwater` set by hand, not by a mod's QuakeC.
- **7.5 Done (#467).** `sv_autosave`, `sv_autosave_interval` and `sv_autoload`
  work as in Ironwail (`host.c` `Host_CheckAutosave`, `host_cmd.c`
  `Host_AutoLoad`). The save is `autosave/<map>`, and only the newest one is
  kept (browser storage).
- **7.6 Done (#476).** `+zoom`, `-zoom`, `togglezoom`, `zoom_fov` (30) and
  `zoom_speed` (8) are Ironwail's, and look is slower while zoomed. `freelook`
  (default 1) replaces the `+mlook` the port forced on at start, and a still
  mouse no longer stops pitch drift, which now restarts on running only with
  `lookspring`. **Done (#518):** Controls has "toggle zoom" and "quick zoom"
  rows. Left: Ironwail's mouse look entry (`menu.ts`).
- **7.7 Done (#474).** `game`, `games`, `mods`, `maps`, `mapname`, `randmap` and
  `path` follow QuakeSpasm and Ironwail (F8, F13). In the browser `game <dir>`
  reloads the page with `?game=<dir>`, a deliberate deviation; it can't run from
  a server's `stuffcmd` or from the URL. A browser can't list a web server's
  folders, so `mods` shows only loaded or imported game directories and `maps`
  omits loose files served over HTTP. Left: `game` on the desktop app and the
  dedicated server (restart with `-game`), and tab completion for `game` and
  `maps`.
- **7.8 Done (#479).** The Mods and Maps menus are done (`games/quake/menu.ts`,
  `menu_list.ts`, after Ironwail `menu.c` `M_Menu_Maps_f`, `M_Menu_Mods_f`).
  Browser-checked in the desktop app's pane on WebGPU and WebGL2 by keyboard,
  mouse and synthetic touch events; not on a real phone.
- **7.9 Done (#468).** `../design/csqc-design-2026-12.md` cuts 7.10 into parts a
  to g (shared builtins, second VM, custom stats, 2D draws, the HUD, Copper,
  Arcane Dimensions), approved by the maintainer on 2026-12-03. It found that a
  mod's loose `progs.dat` is never loaded, so Copper runs id1's QuakeC; part f
  fixes that, after the custom stats and the HUD.
- The sky fixes are in (#458, #462, and #465 for brush entities' liquid faces),
  so 7.12 could start.
- **7.11 Done (#477).** External `.ent` and `.vis` files load as in QuakeSpasm's
  `Mod_LoadEntities` and `Mod_LoadVisibilityExternal` (`external_ents`,
  `external_vis`, both 1 and archived): `maps/<name>@<crc>.ent` or
  `maps/<name>.ent` replaces the BSP's entities, and `maps/<name>.vis` or
  `<gamedir>.vis` the server world's visibility and leafs (BSP29), from the
  map's game directory or one searched before it. A loose file counts only
  beside a loose map, as for `.lit`, and a browser reads loose ones from its
  storage only, never from the web host. A `.vis` whose leafs don't fit the map
  keeps the BSP's data.
- **7.12 Done (#473).** Brush entities are drawn and culled with their `scale`
  (F10), as in QuakeSpasm `R_CullModelForEntity` and `R_RotateForEntity`. Their
  sky faces scale too, as in Ironwail (QuakeSpasm leaves them unscaled). Checked
  on WebGPU and WebGL2 with an id1 door scaled through the server edict under
  Arcane Dimensions' progs. Left: server collision and PVS use the unscaled
  bounds, as in the reference.
- **7.13 Done (#480).** A game directory's `default.cfg` and `autoexec.cfg` run
  after the web defaults (F11), and the saved config runs where `quake.rc` has
  `exec config.cfg`, in id's order (`host.c` `Host_Init`). A mod's `default.cfg`
  that starts with `unbindall`, as hipnotic's does, has no WASD on a first run
  (7.18 changes this for hipnotic and rogue).
- **7.16 Done (#475).** `MAX_DATAGRAM` is 64000, QuakeSpasm's and Ironwail's, so
  the loopback client's datagram and `sv.datagram` hold a big map's frame;
  network clients keep `DATAGRAM_MTU` (1400) and their drivers' limits. The
  loopback queue takes one datagram of the full size.
- **7.14 Done (#485).** CD tracks and the `music` command also play from a game
  directory's paks, in QuakeSpasm `bgmusic.c`'s order (game directory, then
  extension, a pak before the loose file). Tracks 100 to 255 play, and a lazily
  opened pak's `music/` entries are read when they play instead of at load.
- **7.15 Done (#483).** `setpos`, `viewpos` (QuakeSpasm), `condump`, `bindlist`
  (QuakeSpasm) and `writeconfig` (Ironwail) exist. `writeconfig <name>` and
  `condump` write user files into the settings store, where saves are, not into
  a data folder, and `exec` runs a written `.cfg`. The store is shared by every
  game directory (7.18).
- **7.10 part a Done (#490).** The builtins Ironwail shares between its server
  and client VMs are in `src/core/pr_builtins.ts`; the builtin table and the
  server-only builtins stay in `src/core/server/pr_cmds.ts`. No behaviour
  change.
- **7.10 part b Done (#494)** (the second QuakeC VM). The global `qcvm` names
  the active VM (`set_qcvm`, `PR_SwitchQCVM`, `PR_ClearProgs`), and the call
  stack, temp and zoned strings, `G_VECTOR` views, name indexes, `tokenize`'s
  tokens and the client's edict table are per VM. `PR_LoadClientProgs` loads a
  second progs without being fatal on a bad file. Nothing loaded one until part
  e.
- **7.10 part c Done (#502)** (custom stats). The server sends `clientstat`'s
  values with Ironwail's `SV_CalcStats` and `SV_WriteStats`, and the client
  reads `svc_updatestat`, `//st` and `//sts` into `cl.stats`, `cl.statsf` and
  `cl.statss`.
- **7.10 part d Done (#501)** (2D draws). The draw functions CSQC's drawing
  builtins will call are in `gl_draw.ts` and `draw_tint.ts`; no builtin called
  them until part e.
- **7.10 part e Done (#510)** (the HUD). A client loads a mod's `csprogs.dat`
  (or a `progs.dat` with `CSQC_DrawHud`) at signon and the program draws the
  HUD, scores and intermission, with Ironwail's client builtins, `cl_nocsqc`,
  and the design's trust rules for a server that isn't the player's own. A loose
  `csprogs.dat` waits for part f, so Copper's HUD isn't loaded yet; parts f and
  g remain. Left: a builtin given an out-of-range edict number still throws
  `TypeError`, not `PR_RunError`.
- **7.10 part g Done (#521)** (Arcane Dimensions). The CSQC HUD reads TGA and
  PNG pics, `autocvar_` globals follow their cvars in both QuakeC VMs, and the
  server's progs gets client commands through `SV_ParseClientCommand` (all but
  `spawn`, `prespawn` and `begin`). String stats stay refused, as in the
  references: AD's HUD never reads them. Left: `agent.ts` writes a cvar's string
  directly, so an `autocvar_` global doesn't follow that change. Open, for the
  maintainer: AD's ping arrives before `spawn` clears the player, so AD refuses
  its custom-HUD impulse (178).
- **7.10 part f Done (#524)** (loose files). A game directory's loose
  `progs.dat` and `csprogs.dat` are searched after its own paks and before the
  directory below, so Copper runs its own progs and HUD. All of 7.10's parts are
  built. A CSQC program also finds the status bar's wad pics by their bare names
  (`ibar`, `face1`), as Ironwail's `Draw_PicFromWad2` allows. Left: Copper's
  loose `quake.rc` still loses to id1's pak copy.
- **7.18 Done (#491).** Each game directory keeps its own saved config and
  `writeconfig` files, as QuakeSpasm writes them into `com_gamedir` (`host.c`
  `Host_WriteConfiguration`); one without its own reads the directory below's,
  down to id1's. The one config there was is id1's. The web defaults also run
  after hipnotic's and rogue's own `default.cfg` (a deviation), and "reset to
  defaults" no longer re-binds WASD over a mod's `default.cfg`. **Done (#533):**
  the per-cvar settings (`quake_cvar_*`) are per game directory too
  (`quake_cvar_<dir>/<name>`; id1's keep their old keys), and a directory
  without its own value reads the one below, down to id1's. **Reset to
  defaults** asks first, then runs `resetcfg` and `default.cfg`, as QuakeSpasm's
  does.
- **7.17 Done (#497).** The world shader combines each surface's lightstyles
  from per-style planes of the lightmap arrays, as Ironwail's world shader does,
  so animated and interpolated lightstyles, `gl_overbright` and `r_fullbright`
  rebuild and upload no lightmaps. Dynamic lights are still built on the CPU,
  into a plane of their own. On `deno task perf`'s low-end spin of `lq_e1m7`,
  script time falls from about 18 to 4 to 5 ms a frame on WebGPU and from 14 to
  4.5 ms on WebGL2; on `ad_tears`, a flickering view costs the same script time
  as a still one (it cost 15 to 22 ms more). The price is memory: a lit map with
  three or more styles on a surface holds four planes where it held one
  (`ad_tears`, 297 blocks: about 74 MiB of lightmaps, up from 19). Larger
  lightmap blocks were measured and not taken: 256² blocks give `ad_tears` 72
  blocks in one array and 688 batches (from 297, two and 726) with no measurable
  change in script time.

### Phase 7 handover, 2026-12-03

For a coordinating session that takes over. Wave A is merged: 7.1 (#464), 7.2
(#469), 7.3 (#471), 7.4 (#466), 7.5 (#467) and 7.9 (#468). Wave B is merged: 7.6
(#476), 7.7 (#474), 7.12 (#473), 7.13 (#480) and 7.16 (#475). Wave C is merged:
7.8 (#479), 7.11 (#477) and 7.15 (#483). 7.14 (#485, Wave D) is merged too. Base
content step 8 is done (#484, #487, #500). 7.10 parts a (#490), b (#494), c
(#502) and d (#501), 7.17 (#497) and 7.18 (#491) are merged. Intro design steps
1 (#488), 2 (#493), 3 (#496), 4 (#503) and 10 (#499) are merged, and so is the
split of the world's lightmap array at 256 layers (#489). Since then, 7.10 part
e (#510), 7.8's rough edges (#506), the view weapon's `lerpfinish` (#507) and
`+zoom` on `z` (#505) are merged. The intro design's steps
(`../design/intro-design-2026-12.md`) now replace base content steps 9 to 11.

**Done (#506):** 7.8's rough edges are fixed. With touch controls the Maps and
Mods rows are 16 menu units apart (about 26 CSS px on a 320px-tall landscape
phone) and the "x-y of n" counter follows the title, clear of the Back button;
under a mission pack, Mods no longer says there are no other mods. Left: in
portrait the menu's width limits its scale, so those rows are only 16 to 20 CSS
px there.

Done since: intro design step 5 (**Done (#513)**, with the uncompressed base-pak
fetch without the service worker fixed) and step 6 (**Done (#526)**); 7.10 parts
g (#521) and f (#524); the status-bar strips with `scr_sbaralpha 1` (#519);
`cl.forceunderwater` (`//v_water`), a Sound-menu toggle for `snd_waterfx` and
Controls-menu entries for zoom (#518, #520).

**Done (#532):** the 256-layer lightmap split's cost was measured on `ad_tears`
(297 blocks, 724 world batches against 686 with one array): within noise on the
high-end profile; at the worst viewpoint found, about 0.8 ms of 14 on the
low-end profile on WebGPU, and inconclusive on WebGL2. No change made.
`msurface_t.cached_light` is removed. Intro design step 7 (**Done (#534)**), the
#491 leftovers (**Done (#533)**) and stored and offline music in every format
(**Done (#537)**) are merged too, and so is intro step 8 (**Done (#546)**).
Phase 8 is done (8.1 to 8.14), and so are intro step 9 (**Done (#555)**) and the
gamepad before signon (#548).

Waiting:

- Intro design steps 8 and 9 (`intro.ts`).

How the steps are run:

- One session per step (Sonnet, high effort, its own worktree from `dev`), one
  PR each. Its brief names the finding and the table row, the files it owns, the
  reference functions, the done criteria and any agreed deviation, and asks it
  to read the reference C with the `quake-c-reference` skill and the cited docs
  before changing code. It leaves status edits in `docs/changes/<branch>.md`,
  runs `deno task ci`, opens a PR to `dev` and stops.
- The coordinator reads the session's report and the PR body, not its
  transcript, and merges only on the maintainer's word (merge commits; the
  fold-notes PRs may auto-merge). It folds the change notes in a docs PR after
  each batch.

7.10 follows `../design/csqc-design-2026-12.md`. Its decisions: a remote
server's CSQC `localcmd` may run `cmd` as well as the `SERVER_OK` commands; part
f (a mod's loose `progs.dat` and `csprogs.dat`) lands after parts c and e; the
VM switch is `export let qcvm` with a `set_qcvm` setter in `progs_state.ts`,
called by `PR_SwitchQCVM`. Part g kept string stats refused (#521): all the
references refuse `ev_string` in `clientstat`, and Arcane Dimensions registers
stats 50 to 53 as strings, so they are not sent; AD's HUD never reads them.

Follow-ups found in Wave A: the view weapon's `lerpfinish` is **Done (#507)**.
Not yet a step: listening to `snd_waterfx`, which needs a person.

Found in Waves B and C: the default key for `+zoom` is **Done (#505)**. The web
defaults (`host.ts` `WEB_DEFAULTS`) bind `z` to `+zoom` (hold) on id1, the base
and the mission packs; a mod's own `default.cfg` still wins.

Found since, not yet steps: larger lightmap blocks were not taken (#497); the
progress bar doesn't follow a compressed download (#488), **Done (#513)**; and
the Game data panel keeps only loose `.ogg` and `.mp3` tracks, not music in paks
(#485).

### Phase 8, decided 2026-12-03: agent and MCP interfaces for engine development

The maintainer approved steps 8.1 to 8.7 on 2026-12-03 and 8.8 to 8.14 on
2026-12-04; 8.12 to 8.14 are homes for the unbuilt items of
`../design/agent-interface.md`. Every step is done. These are tools that let agents
inspect, drive and verify Icaro: a scripted session on the headless engine or a
browser, deterministic capture and compare, introspection, and tours on any
content. The evidence, API shape, security rules and decisions are in
`../design/agent-tools-design-2026-12.md`. Multiplayer is Phase 9 (proposed
below), which starts with a multi-client harness (one server, several headless
clients, injected latency and loss) and takes MCP over HTTP for the play server.

Each step is one session and one PR, at most about 20 files. Each keeps
`deno task ci`, `deno task layers` and `deno task smoke` green and leaves the
bench checksums unchanged. Each follows the design note's security rules, and
each "done when" in CI uses only Icaro's base and LibreQuake. Rows are in id
order; the design note ranks them.

| id   | step (goal)                                                                                                                     | files                                                                                                                                                                   | reference                                               | done when                                                                                                                                                                                                         | size |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 8.1  | **Session and scenario runner, headless**: `deno task dev-run`, `open`, `map`, `cmd`, `step`, `eval`, `dev`, `log`              | new `tools/dev/{run,session,headless_child}.ts`, `tools/dev/README.md`, `src/app/dev/guard.ts` (the write check), new `tests/dev_run_test.js`, `deno.json`, `AGENTS.md` | none (Icaro); `headless_host.js`, `agent_mcp.ts`        | Tests on Icaro's base: a script loads a map and reads state; two sessions with different content run at once; `open` refuses a script URL; a test fails if `main.js` or `game_server.js` can reach `src/app/dev/` | M    |
| 8.2  | **Browser backend, any content**: the same session in Playwright, mounting any base or game, with a base-commit checkout helper | new `tools/dev/{browser_backend,checkout}.js`, `tools/dev/session.ts`, `tools/browser/lib.js`, `tools/browser/README.md`, `.claude/skills/icaro-browser-check/SKILL.md` | none (Icaro); `tools/browser/lib.js`                    | The 8.1 script runs unchanged on both renderers; a dev module sees the running game's `sv`; a non-loopback `ICARO_URL` is refused; `deno task smoke` unchanged                                                    | M    |
| 8.3  | **Capture**: freeze the clocks and random numbers, exact view, `shot`, `stats`                                                  | new `src/app/dev/view.ts`, `tools/dev/browser_backend.js`, new `tests/dev_view_test.js`; a clock setter in `core/` or `render/` if one is needed                        | none (Icaro)                                            | Browser, both renderers: one build captured twice at a spawn and underwater differs by no more than a recorded noise floor; the view refuses with a second client                                                 | M    |
| 8.4  | **Compare against a commit**: `deno task dev-compare`                                                                           | new `tools/dev/{compare.ts,diff.js}`, new `tests/dev_compare_test.js`, `deno.json`                                                                                      | none (Icaro); `p66b_diff` in the evidence               | Test of the diff figures; browser: `HEAD` against itself is within the floor and a deliberate `fov` change is reported                                                                                            | M    |
| 8.5  | **Tour and perf on any content**: `deno task dev-tour`; `perf` takes a base and game                                            | new `tools/dev/tour.ts`, `tools/browser/perf.js`, new `tests/dev_tour_test.js`, `deno.json`                                                                             | none (Icaro)                                            | The base and LibreQuake tour cleanly; an injected console error fails it; local: `ad_tears` runs in the tour and in `perf`                                                                                        | S-M  |
| 8.6  | **Inspect**: cvars, commands, which file wins                                                                                   | new `src/app/dev/{cvars,commands,files}.ts`, new `tests/dev_inspect_test.js`                                                                                            | none (Icaro); `cvar.ts`, `cmd.ts`, `pak.ts`             | Tests: a loose file shadowed by a pak names both and the winner; default and trust flags match the registration                                                                                                   | M    |
| 8.7  | **Edicts**: find, read and write by number, classname or field; the client entity beside it                                     | new `src/app/dev/edicts.ts`, new `tests/dev_edicts_test.js`                                                                                                             | none (Icaro); `pr_edict.ts` `ED_Write`, `ED_ParseEpair` | Tests: a written origin relinks; a write refuses without `sv.active` or with a non-loopback client; no console command or builtin reaches it                                                                      | M    |
| 8.8  | **Cvar source**: record who set each cvar last                                                                                  | `cvar.ts`, `cmd.ts`, `host.ts`, `src/app/dev/cvars.ts`, tests                                                                                                           | none (Icaro)                                            | Tests for each source; no allocation per `Cvar_Set`; bench checksums unchanged                                                                                                                                    | S    |
| 8.9  | **Bench A/B**: `deno task bench-ab`                                                                                             | new `tools/dev/bench_ab.ts`, new `tests/dev_bench_ab_test.js`, `deno.json`                                                                                              | none (Icaro); `tools/bench/`                            | Test of the alternation, medians and a checksum mismatch                                                                                                                                                          | S    |
| 8.10 | **Reference lookup**: `deno task ref <name>`                                                                                    | new `tools/dev/ref.ts`, new `tests/dev_ref_test.js`, `deno.json`                                                                                                        | id `bf4ac42`, QS `13f16f2`, Ironwail `3fa96fe`          | Tests on synthetic sources; local: `zoom_fov` and `r_lerplightstyles` answer correctly in each                                                                                                                    | S-M  |
| 8.11 | **Dev MCP server**: the same session and dev modules over stdio, without `eval`                                                 | new `server/dev_mcp.ts`, `tools/layer_graph.js`, new `tests/dev_mcp_test.js`, `deno.json`, `.mcp.json`                                                                  | none (Icaro); `agent_mcp.ts`                            | Test: the tool list has no `eval`, and `agent_mcp.ts` gains no write tool; a client opens, inspects and closes                                                                                                    | S-M  |
| 8.12 | **Play surface gaps**: a `use` macro, labels for the options menu, `llms.txt`                                                   | `src/games/quake/agent.ts`, `menu.ts`, `index.html`, new `static/llms.txt`, `cloudflare/client/build.js`, tests                                                         | none (Icaro); `../design/agent-interface.md`                   | Tests: `use` presses a button; every options row has a label; the built client serves `llms.txt`                                                                                                                  | M    |
| 8.13 | **RL pixel buffers and render skip**: depth and entity-label buffers, a step that draws nothing                                 | `src/games/quake/agent.ts`, `core/render_port.ts`, `render/` readback, tests                                                                                            | none (Icaro); `../design/agent-interface.md`                   | Browser, both renderers: labels match `observe`'s entity ids; a skipped step draws nothing; no per-frame cost when unused                                                                                         | L    |
| 8.14 | **Accessibility mirror**: an `aria-live` status region and a DOM list of the open menu                                          | new `src/platform/browser/a11y_mirror.ts`, `src/app/engine_start.js`, tests                                                                                             | none (Icaro); `../design/agent-interface.md`                   | Tests of the text and its throttle; browser: the accessibility tree follows the menu cursor                                                                                                                       | M    |

**Order and parallelism.** Steps in one wave share no source files (`deno.json`
and docs are merged by hand if two touch them).

- **Wave A:** 8.1, 8.6.
- **Wave B:** 8.2, 8.7 (both after 8.1).
- **Wave C:** 8.3, 8.5 (both after 8.2).
- **Wave D:** 8.4 (after 8.3).
- **Later, once approved:** 8.9 (after 8.2) and 8.10 stand alone. 8.8 follows
  8.6 and Phase 7's `host.ts` work; 8.11 follows 8.6 and 8.7. 8.12 comes before
  8.13 (both edit `agent.ts`; 8.13 also follows 8.3) and before 8.14 (menu
  labels).

**Done (#516):** 8.1. `deno task dev-run` runs a local script against headless
sessions (`tools/dev/`), and `src/app/dev/guard.ts` is the write check, which
`eval` also goes through. The headless child builds `base: "icaro"` from the
checkout's `base/`.

**Done (#514):** 8.6. `src/app/dev/cvars.ts`, `commands.ts` and `files.ts` give
read-only inspection of cvars, commands and aliases, and of every place that has
a file and which one the engine finds (`pak.ts` gained the read-only
`COM_Mounts`). The 8.1 runner is what calls them.

**Done (#523):** 8.2. A dev session runs in a browser
(`tools/dev/browser_backend.js`,
`dev-run --backend browser --renderer
webgpu|webgl`) on any base or one game
directory, on a commit exported by `tools/dev/checkout.js`, with minimal `shot`
and `stats` (8.3 adds the freeze, the exact view and the noise floor). It takes
no engine arguments.

**Done (#522):** 8.7. `src/app/dev/edicts.ts` finds edicts by number, classname
or field value, reads their fields typed from the progs with the client's entity
of the same number, and writes them (`ED_ParseEpair`, then `SV_LinkEdict`)
behind `guard.ts`'s write check.

**Done (#535):** 8.3. `src/app/dev/view.ts` sets an exact view and freezes the
clocks and random numbers, and a browser session's `shot` draws through it. One
build captured in fresh sessions, at a spawn and underwater, is pixel-identical
on WebGPU and WebGL2 (noise floor 0, `tools/dev/README.md`). `stats` is as 8.2
left it.

**Done (#536):** 8.5. `deno task dev-tour` (`tools/dev/tour.ts`) loads each map
of any base or game, headless or in a browser, and fails on errors;
`deno task perf` takes `--base` and `--game`.

**Done (#541):** 8.4. `deno task dev-compare` captures a script's shots on a
commit twice (the floor) and on the working tree, on both renderers, and reports
the figures and a diff picture per view (`tools/dev/{compare.ts,diff.js}`).

**Done (#539):** 8.8. `cvars.get` and `cvars.find` report `source`, who set each
cvar last.

**Done (#543):** 8.9. `deno task bench-ab <bench> --ref <commit>`
(`tools/dev/bench_ab.ts`) runs a `tools/bench/` benchmark alternately on the
commit's export and the working tree, reports each timing's median and spread,
and fails on a checksum mismatch. `load_bench.js` has no `-json` output, so it
isn't one of them.

**Done (#540):** 8.10. `deno task ref <name>` (`tools/dev/ref.ts`) shows where
the pinned references and Icaro define a function, cvar, command or builtin. It
reads the pinned commits from the `quake-c-reference` skill's clones rather than
from bare clones of its own.

**Done (#542):** 8.11. `deno task dev-mcp` (`server/dev_mcp.ts`, in `.mcp.json`
as `icaro-dev`) serves the dev-run sessions and dev modules over stdio MCP, with
no `eval`, `ref` or `checkout`; `agent_mcp.ts` is unchanged.

**Done (#556):** 8.12. The play API's `use` macro, labels for the menus under
Options (`icaro.menu_rows()`) and `static/llms.txt` with its link. Since #557
agents also see doors, lifts and trains.

**Done (#558):** 8.13. Depth and entity-label buffers (`icaro.view_buffers`,
browser only) and `step`/`rl_step` with `{ render: false }`.

**Done (#559):** 8.14. The accessibility mirror: `aria-live` status and alert
regions and a listbox of the open menu. VoiceOver and NVDA have not been tried
by a person.
