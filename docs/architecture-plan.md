# Architecture plan: platform, core and game layers

A staged plan to move `src/` into three layers whose imports point only
downwards: `platform/` (browser, Deno and desktop I/O), `core/` (the engine any
id-Tech-1 game shares) and `games/quake/` (Quake's own client and server code,
and later other games such as Hexen II). It gives the target, a file-by-file
assignment, the edges that break the rule today, how to cut the import cycle
that pulls the renderer into the dedicated server, the duplicated state to
resolve, where TypeScript and a bundle step fit, and a sequence of PR-sized
steps.

Snapshot: measured on `dev` at 694b2cc (2026-11-26) with a throwaway
import-graph script that step 1 lands as `tools/layer_graph.js`. The script
parses every module in `src/`, `main.js` and `server/` with `@babel/parser` and
counts unique (importer, imported, kind) pairs; `import type` is ignored and
re-exports count. The audit's numbers (`docs/audit/architecture.md`, measured at
2798ac9 with another method) differ slightly; where they disagree, this doc's
are the current ones. These numbers are a snapshot: re-run the script, now in
the repository (`deno task layers`), before relying on one.

Status, checked at `dev` `2e5ee79` (2026-11-28): steps 1 (#295) and 2 (#312) are
done; the later steps' layer moves aren't built. The `gl_model.js` split was
done separately (#280). The checker reproduced this doc's 107 and 40 at 694b2cc,
as #295 reports. At `2e5ee79` it reads 130 files and 822 import pairs and counts
132 upward imports (up from 107) and 49 target ones (browser-only modules
imported by core or game, up from 40), with static import cycles of 61 and 4
modules. Neither step 2 nor anything since `eac77a1` changed those four. Since
`eac77a1` the files are up by two, which the assignment below doesn't list:
#311's `src/canvas2d.js` (core) and #314's `src/host_guard.js` (app). The pairs
are up by six: one from #311, four from #314 and one from #317. The checker's
test is stricter than step 1 asks: a baseline edge that has gone fails it too,
until the baseline is rewritten. It also fails on a file with no row, or a row
with no file. Cycles are reported, not ratcheted. #295 asks the maintainer to
confirm some placements: `url_config.js`, `intro.js` and `librequake.js` as
browser, `server/game_data.js` as app, and the files from #280, `gl_softemu.js`
and `gl_rdebug.js` as core.

It follows the agreed direction in the audit (`docs/audit/README.md`, decision
6, "three layers") and the rules in AGENTS.md's "Compatibility and fidelity"
section (#245): code may be restructured, but behaviour stays, and so do the
names content depends on: cvar and console command names, QuakeC builtins and
fields. It fits `docs/style-cleanup-plan.md`: tiers 0–3 are done, and tier 4 (C
idioms, fixed file by file when a PR already edits the file) never rides in a
move or split commit.

## Target, 2026-12

This section supersedes the target below where the two differ. The sections
after it are the history and measurements behind the first two steps.

Why it changed: the product is now a general-purpose indie engine based on
modern Quake engines, with Quake as its first game module and its test suite
(`docs/vision.md`). Measured at `dev` `791098b` (2026-12-01), after #341:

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
   - `docs/engine-interfaces.md`: `RenderFrame`, the render session, the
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
      (`docs/always-on-hosting.md`);
    - a browser-hosted room's engine already runs in its own Worker
      (`docs/browser-hosted-rooms.md`).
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
  `docs/engine-interfaces.md` 3.2 records. Phase 4 below sorts each one: only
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
  `docs/engine-interfaces.md` 2.7 assumes.

Decisions:

- **Game constants.**
  - The stats layout (`STAT_*`, `MAX_CL_STATS`) becomes core protocol, as in
    QuakeSpasm.
  - Item bits (`IT_*`, `RIT_*`, `HIT_*`) stay in the game:
    - `give` becomes a command the game registers;
    - the powerup colour shifts become a `GameClient` hook.
  - Moving the whole clientdata format into the game's protocol profile waits
    for step 4 of the protocol migration (`docs/protocol-design.md`).
- **The QuakeC field layout moves to core.** It is the engine's QuakeC ABI
  (`progdefs.h` in id's tree), and every Quake mod shares it. The game's `progs`
  profile keeps the header CRC, builtins and extensions. This corrects the stub
  in `docs/engine-interfaces.md` 2.7, whose empty `createEntvars` couldn't load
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

This follows `docs/engine-interfaces.md` 2.7, where the phase 3 note above was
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
| 4E   | The `ClientHost` port, `SoundListener`, the stub game test, and the corrections to `docs/engine-interfaces.md` 2.7. Browser check.                                                                                                                                                                        | After 4D                 |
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
  `InputServerLike`, `InputServerStaticLike`), `sbarGetFootprint` as
  `FootprintRect[]`, and `InputDriver.move` as a method. `touch_layout` exports
  `TLProfile`, `TLStore` and the other layout types; `wake_lock` exports
  `WakeLockNavigatorLike` and `WakeLockDocumentLike`; nipplejs has a
  `nipplejs.d.ts`.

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
`docs/perf-baseline-2026-12.md`; "ceiling" and "estimate" below refer to figures
there.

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
(`docs/perf-device-2026-12.md`), not low-end ones.

| Step | Work                                                                                                                                                                                                                                                                                                                                                               | Metric and target                                                                                                                                                                                                                                                                                 | Files / scope                                                                                                                                                            | Risk                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.0  | **Harness.** Add to `perf.js`: main-thread task/script ms, GC counts and heap after GC, load time at the throttle, the scene census, an optional production-bundle mode (`vite build` and `preview`), and a gameplay/demo path with dlights, particles and entities (a recorded demo). Fix the relative `PERF_OUT`. Later steps' gates depend on it.               | No frame target. After it, every later step quotes before/after JSON.                                                                                                                                                                                                                             | `tools/browser/perf.js`, `lib.js`, `README.md` (about 3–5 files)                                                                                                         | Low                                                                                                                                                                  |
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
  `perf-world-batches-2026-12.md`.
- **6.6b Done (#446).** The world draws from texture arrays in merged batches,
  one per (texture array, lit, underwater, fence, map region). PVS-visible world
  batches fall from 171 to 75 on `lq_e1m1` and from 221 to 138 on `lqdm4`,
  WebGPU draws and triangles are at or below base (1347 → 1279 and 4798 → 4676
  draws), WebGL2 GPU time on `lqdm4` falls from 5.3 to 4.5 ms, and the pixels
  hold once. The `build_bench` hashes changed by design. Results and the
  fidelity check are in `perf-world-batches-2026-12.md`. A map with more than
  256 lightmap blocks (Arcane Dimensions' `ad_tears` has 297) drew black on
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
  order). Results are in `perf-world-batches-2026-12.md`.
- **6.8 Done (#449).** Alias model vertices are typed arrays instead of object
  graphs, and the agent nav graph is built when first used instead of at the
  level event. `lq_e1m1` JS heap after GC falls from 92.2 to 72.5 MB (the
  under-70 MB estimate is not met) and load at 4× from a 4056 ms median to 2730
  ms (the under-3 s estimate is met). The world model's per-surface structures
  (about 24 MB) were left for after 6.7. `icaro:*` load-phase marks are in the
  code and in `perf.js`'s `load.phases`. Findings:
  `perf-memory-load-2026-12.md`.
- **6.8 follow-up Done (#453).** The vectors of `entity_t`, `entity_state_t` and
  `mtexinfo_t` are views of one `ArrayBuffer` per struct or lump. `lq_e1m1` JS
  heap after GC falls from 72.5 to 66.5 MB (WebGPU; 72.6 to 66.8 on WebGL2), so
  the under-70 MB estimate is met. Draws and bench checksums are unchanged.
  Results are in `perf-memory-load-2026-12.md`.
- **6.D Done (#454).** `deno task perf` runs on an Android phone
  (`PERF_DEVICE=android`, `PERF_SUSTAIN`), and a Galaxy S25 Ultra holds 60 Hz
  (120 Hz while touched) on both backends, with 66.4 MB of JS heap on `lq_e1m1`
  and a 2.4–2.6 s load; five minutes of unpaced combat reach "light" thermal
  status. No low-end preset is needed on that phone; low-end targets are still
  estimates. `vid_dynres`'s thresholds are unchanged, but its refresh estimate
  falls too low on the phone and drops the resolution while frames are on time:
  open. Findings: `perf-device-2026-12.md`.
- **Left (2026-12-03):** a low-end device is still unmeasured. The `vid_dynres`
  refresh estimate is no longer open (**Done (#456)**): the new one held full
  scale on the phone, including through drops from 120 to 60 Hz.
- **6.9 Done (#428).** `main.js` holds only the intro half and imports the
  engine (`src/app/engine_start.js`) dynamically, so the intro page needs 25 KB
  gzip of JavaScript instead of 596 KB. The bytes before the first game frame
  are unchanged, so the −20% estimate was not met. `libopenmpt` was already
  lazy. Findings and the deferrals left out are in `perf-bundle-2026-12.md`.
- **6.10 Done (#434).** The `r_gputime` cvar times the render passes with
  three's timestamp queries on WebGPU and WebGL2 and shows `N.NN ms gpu` above
  the `scr_showfps` line; `deno task perf` reports `gpu` (median and p95) per
  run. Checked on the phone in 6.D (#454): the WebGPU timer works; Chrome there
  gives WebGL2 none.

### Phase 7, decided 2026-12-03

The maintainer approved this table as is on 2026-12-03 (7.17 and 7.18 were added
later that day). Each step's session reads the reference source (the
`quake-c-reference` skill) and the docs its findings cite before changing code.
Phase 7 is single-player fidelity (`vision.md` goal 1). The findings (F1 and so
on), their evidence and what wasn't checked are in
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
| 7.9  | **CSQC HUD design note** (F2): how a second progs runs, which builtins, what a remote server may load, and the cut into steps. No code | new `docs/csqc-design-2026-12.md`                                                                                                                                                                           | Ironwail `host.c` `CL_LoadCSProgs`, `pr_exec.c`, `pr_cmds.c`                                     | The maintainer approves the cut                                                                                                                                                                 | S           |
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

Base content step 8 (`base-content.md`) and the intro design's steps
(`intro-design-2026-12.md`, which replace base steps 9 to 11) run alongside; a
step that shares a file with one in flight waits for it. No step above takes the
sky code or the sky cvars while the sky bug is being worked on.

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
- **7.9 Done (#468).** `csqc-design-2026-12.md` cuts 7.10 into parts a to g
  (shared builtins, second VM, custom stats, 2D draws, the HUD, Copper, Arcane
  Dimensions), approved by the maintainer on 2026-12-03. It found that a mod's
  loose `progs.dat` is never loaded, so Copper runs id1's QuakeC; part f fixes
  that, after the custom stats and the HUD.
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
(`intro-design-2026-12.md`) now replace base content steps 9 to 11.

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

7.10 follows `csqc-design-2026-12.md`. Its decisions: a remote server's CSQC
`localcmd` may run `cmd` as well as the `SERVER_OK` commands; part f (a mod's
loose `progs.dat` and `csprogs.dat`) lands after parts c and e; the VM switch is
`export let qcvm` with a `set_qcvm` setter in `progs_state.ts`, called by
`PR_SwitchQCVM`. Part g kept string stats refused (#521): all the references
refuse `ev_string` in `clientstat`, and Arcane Dimensions registers stats 50 to
53 as strings, so they are not sent; AD's HUD never reads them.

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
`agent-interface.md`. Every step is done. These are tools that let agents
inspect, drive and verify Icaro: a scripted session on the headless engine or a
browser, deterministic capture and compare, introspection, and tours on any
content. The evidence, API shape, security rules and decisions are in
`agent-tools-design-2026-12.md`. Multiplayer is Phase 9 (proposed below), which
starts with a multi-client harness (one server, several headless clients,
injected latency and loss) and takes MCP over HTTP for the play server.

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
| 8.12 | **Play surface gaps**: a `use` macro, labels for the options menu, `llms.txt`                                                   | `src/games/quake/agent.ts`, `menu.ts`, `index.html`, new `static/llms.txt`, `cloudflare/client/build.js`, tests                                                         | none (Icaro); `agent-interface.md`                      | Tests: `use` presses a button; every options row has a label; the built client serves `llms.txt`                                                                                                                  | M    |
| 8.13 | **RL pixel buffers and render skip**: depth and entity-label buffers, a step that draws nothing                                 | `src/games/quake/agent.ts`, `core/render_port.ts`, `render/` readback, tests                                                                                            | none (Icaro); `agent-interface.md`                      | Browser, both renderers: labels match `observe`'s entity ids; a skipped step draws nothing; no per-frame cost when unused                                                                                         | L    |
| 8.14 | **Accessibility mirror**: an `aria-live` status region and a DOM list of the open menu                                          | new `src/platform/browser/a11y_mirror.ts`, `src/app/engine_start.js`, tests                                                                                             | none (Icaro); `agent-interface.md`                      | Tests of the text and its throttle; browser: the accessibility tree follows the menu cursor                                                                                                                       | M    |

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

### Phase 9, proposed 2026-12-04: multiplayer

Proposed, not decided: the maintainer approves the steps before any runs.

**Goal.** Multiplayer that works really well (`vision.md` priority 4), measured
rather than assumed: a phone or a laptop hosts, a friend joins by link, and
movement, aim and input hold up at real-world latency and loss. Phase 9 first
builds a harness that can show how the netcode behaves (one server, several
headless clients, injected latency and loss, prediction error), takes a baseline
with it, and only then fixes the gaps that the numbers rank. It also serves the
play server's MCP over HTTP, has steps for the open findings S5, S6 and S7 of
`audit/multiplayer-security.md`, and checks S2 on a real phone (9.15). S3, S10
and G11 are left to question 8.

**Evidence.** In `multiplayer-design-2026-12.md`: how the transports,
`PROTOCOL_ICARO`, the server, prediction and rooms work; gaps G1 to G12 against
QW, QuakeSpasm and Ironwail; the open audit findings (S2, S3, S5, S6, S7, S10);
and a baseline (300 multiplayer tests pass; about 4.1 KB/s down and 1.5 KB/s up
for one loopback player). In short:

- Nothing has measured netcode under latency or loss; no tool injects them, no
  headless client reaches a remote server (`headless_host.js` is loopback only),
  and no test pairs two real engines over a remote transport. The audit calls a
  netem-style test "the first thing to do".
- By reading, the likeliest player-visible gaps are: input edges (impulses,
  short taps) dropped when moves coalesce at the server (G1); remote players
  stepping at the dedicated server's 20 Hz (G3); the server's 50 ms step against
  the client's 13.9 ms replay (G2); inferred acks and no smoothing (G4); and no
  netgraph or loss display (G5). None is confirmed in play.
- MCP over HTTP was moved here because it listens on the network
  (`agent-tools-design-2026-12.md`).

Each step is one session and one PR, at most about 20 files. Each keeps
`deno task ci`, `deno task layers` and `deno task smoke` green. 9.1 to 9.7 are
proposed for approval now. 9.8 to 9.15 are proposed homes for the gaps and
findings, to be decided once 9.5 has numbers; their "done when" names the
measurement, and 9.5 sets its threshold.

| id    | step (goal)                                                                                                                                                                             | files                                                                                                                                                                                                                                                                                                                   | reference                                                                                                                                   | done when                                                                                                                                                                                                                                                                                                    | size |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| 9.1   | **Headless remote client**: `headless_host.js` connects to a room over WebSocket, and the room servers take a bind address (`-ip`)                                                      | `server/headless_host.js`, `server/game_server.js`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `server/quic_listen.ts`, `server/README.md`, new `tests/headless_remote_test.js`, `tools/layer_baseline.txt` (if the client driver adds an edge), `deno.json` (test permissions, question 7) | `WinQuake/net_wins.c` `WINS_Init` (`-ip`); the client is Icaro's (`tools/room_bench.js` already drives a room through `net_websocket.ts`)   | A test starts a room with `-ip 127.0.0.1` on Icaro's base `start`; a headless client in another process signs on over WebSocket, moves, and predicts (`sv.active` false); nothing listens on another address                                                                                                 | M    |
| 9.2   | **Fake latency, jitter and loss, and net counters**: client-side cvars on the player's own connection, seeded; `net_stats` counts again                                                 | `src/core/net_main.ts`, `src/core/net.ts` (the counters, constant 0 today), new `tests/net_fakelag_test.js`                                                                                                                                                                                                             | `WinQuake/net_main.c` counters, `WinQuake/net_dgrm.c` `NET_Stats_f`; the fake cvars have no reference in id, QuakeSpasm or Ironwail (Icaro) | Tests: a seeded profile delays both directions by the set latency and jitter and drops the set fraction of unreliables; the loopback driver is untouched; `net_stats` shows non-zero counts; the cvars can't be set by URL or a remote `stuffcmd`                                                            | S-M  |
| 9.3   | **Prediction error and remote-player metrics**: per acknowledged move, predicted against server origin; per snapshot, how far each remote player moved; read by scripts                 | `src/core/client/cl_pred.ts` (a preallocated ring), new `src/app/dev/netplay.ts` (read-only), `tests/cl_pred_test.js`                                                                                                                                                                                                   | `QW/client/cl_pred.c` `CL_PredictMove`, `QW/client/cl_ents.c` `CL_LinkPlayers` (no metric there; Icaro)                                     | A test feeds known server states and gets the expected errors, 0 for an exact replay; no allocation per frame; nothing the game or `game_server.js` reaches imports the reader; bench checksums unchanged                                                                                                    | S    |
| 9.4   | **Multi-client harness**: `deno task netplay <script>` starts one room on `127.0.0.1` and N headless clients, each with its own profile, and returns their metrics                      | new `tools/netplay/{run,room,client_child}.ts`, new `tools/netplay/README.md`, `deno.json`, `AGENTS.md`, new `tests/netplay_run_test.js`; `agent-tools-design-2026-12.md` (rule 5, question 2)                                                                                                                          | none (Icaro); `tools/room_bench.js`, `tools/dev/` (read only)                                                                               | A test on Icaro's base: a room, three clients (one at 100 ms and 5 % loss, seeded), 3 s of scripted moves; all sign on and return prediction error, bytes each way and loss; the room and children exit; a rerun with the same seed falls within the noise the README states                                 | M    |
| 9.5   | **Netplay baseline**: the four first measurements of the design note, so the fixes are ranked by numbers                                                                                | new `docs/netplay-baseline-2026-12.md`, new `tools/netplay/scenarios/baseline.js`, `docs/README.md`, `multiplayer-design-2026-12.md` (G rows confirmed or refuted)                                                                                                                                                      | the design note's references per gap                                                                                                        | On LibreQuake deathmatch maps with 2, 4 and 8 clients at 0, 50, 100 and 200 ms, with and without jitter and loss: impulses and taps that arrive (G1), prediction error (G2, G4, at two tick rates), remote-player step (G3), bytes and room CPU; each G confirmed or refuted; thresholds set for 9.8 to 9.13 | S-M  |
| 9.6   | **Browser-hosted room, two pages**: a host page and a guest page over WebRTC with a local lobby, the guest at an injected profile                                                       | new `tools/netplay/browser.ts`, `tools/netplay/README.md`; `tools/dev/browser_backend.js` (read only)                                                                                                                                                                                                                   | none (Icaro; `browser-hosted-rooms.md`)                                                                                                     | A host (`?listen=4`) and a guest on local Vite and `lobby_rtc.js` (`127.0.0.1`), the guest at 100 ms and 5 %: its prediction error and bytes reported as in 9.4; the host page hidden for 60 s keeps the guest playing (S2, desktop only)                                                                    | M    |
| 9.7   | **MCP over HTTP for the play server**, as question 3 decides                                                                                                                            | `server/agent_mcp.ts`, new `server/agent_mcp_http.ts`, `tools/layer_graph.js` (its `LAYERS` row), `deno.json`, `server/deno.json`, `docs/agent-interface.md`, new `tests/agent_mcp_http_test.js`                                                                                                                        | the MCP specification's Streamable HTTP transport; no Quake reference                                                                       | `deno task agent-mcp --http` serves the stdio tools; tests show it binds `127.0.0.1` by default and refuses a missing token, a foreign `Origin`, a second session and a flood; server-only tiers refused unless `sv.active` (`agent-interface.md`)                                                           | M    |
| 9.8   | **Keep input edges** (G1): a non-zero impulse and the button edges survive when moves coalesce, or every move reaches the server                                                        | `src/platform/net_channel.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/platform/browser/net_webrtc.ts`, `src/core/server/sv_user.ts`, `tests/net_channel_test.ts`, `tests/net_websocket_test.js`                                                                                    | `WinQuake/sv_user.c` `SV_ReadClientMessage`, `SV_ReadClientMove`; `QW/server/sv_user.c` `SV_ExecuteClientMessage`                           | A test queues a move with impulse 7, then a plain move, before one server read, and the impulse and a jump tap arrive; in the harness every impulse arrives at 0 % loss                                                                                                                                      | S    |
| 9.9   | **Smooth remote players** (G3): interpolate them between snapshots as question 6 decides, and send their jump state                                                                     | `src/core/client/cl_pred.ts`, `src/core/client/cl_main.ts`, `src/core/server/sv_main.ts`, `tests/cl_pred_test.js`, `tests/protocol_icaro_test.js`                                                                                                                                                                       | Ironwail `cl_main.c` `CL_LerpPoint`; `QW/client/cl_ents.c` `CL_LinkPlayers`                                                                 | Harness: remote-player step per snapshot under 9.5's threshold at 20 Hz; a browser check of a guest watching a moving host                                                                                                                                                                                   | M    |
| 9.10  | **Server and client step alike** (G2), by the option question 4 picks                                                                                                                   | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/server/sv_user.ts`, `src/core/protocol_defs.ts` (`ICARO_REVISION`), `src/games/quake/protocol.ts`, `server/game_server.js`, tests                                                                                                                | `QW/server/sv_user.c` `SV_RunCmd`; `QW/client/cl_pred.c` `CL_PredictUsercmd`                                                                | Harness: prediction error p95 at 100 ms under 9.5's threshold; protocols 15, 666 and 999 and demo playback unchanged                                                                                                                                                                                         | L    |
| 9.11  | **Exact acks and smoothed corrections** (G4): a move sequence in `PROTOCOL_ICARO`, and a correction decays instead of snapping                                                          | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/client/view.ts`, `src/core/server/sv_user.ts`, `src/core/server/sv_main.ts`, protocol files, tests                                                                                                                                               | `QW/client/net_chan.c` (sequences); smoothing has none in id, QuakeSpasm or Ironwail (fetch FTEQW's first if it is to be followed)          | Harness: mispredictions under jitter fall by 9.5's threshold; no snap larger than its bound                                                                                                                                                                                                                  | M    |
| 9.12  | **Net diagnostics** (G5): `showpackets`, `showdrop`, a netgraph, loss in `ping` and the scoreboard                                                                                      | `src/core/client/cl_parse.ts`, `src/games/quake/sbar.ts`, `src/core/client/gl_screen.ts`, `src/core/net_main.ts`, tests                                                                                                                                                                                                 | `QW/client/cl_parse.c`, `QW/client/r_misc.c` and `gl_ngraph.c` `R_NetGraph`, `QW/client/net_chan.c`                                         | Tests of the counters; a browser check of the netgraph at 100 ms and 5 % loss                                                                                                                                                                                                                                | M    |
| 9.13  | **Rate, choke and timeouts** (G10, G7): a per-client byte budget, choke counts, a shorter `net_messagetimeout`, a move flood limit; prefix matching in `SV_ClientCommandAllowed` (#294) | `src/core/server/sv_main.ts`, `src/core/server/sv_user.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/core/client/cl_parse.ts`, protocol files, tests                                                                                                                                 | `QW/client/net_chan.c` `Netchan_CanPacket`, `QW/server/sv_main.c`                                                                           | Harness: a client with a low `rate` gets fewer bytes without stalls; a flooding client is limited; a test of the prefix match; bench checksums change only as the PR explains                                                                                                                                | M    |
| 9.14a | **TURN and ICE** (S5): credentials of 1 h or less, refreshed by the joiner, ICE restart over the data channel; fix `browser-hosted-rooms.md`                                            | `cloudflare/lobby/src/worker.js`, `server/lobby_rtc.js`, `src/platform/browser/net_webrtc.ts`, `src/platform/browser/net_rtclobby.ts`, tests, `docs/browser-hosted-rooms.md`                                                                                                                                            | none (Icaro; WebRTC `restartIce`)                                                                                                           | Tests on the fake WebRTC: credentials refresh before expiry and an ICE restart keeps the session                                                                                                                                                                                                             | M    |
| 9.14b | **Lobby abuse** (S6): a room-name filter, a `BLOCKED_HOSTS` kill switch, per-IP caps in the Durable Object                                                                              | `cloudflare/lobby/src/worker.js`, `server/lobby_rtc.js`, `tests/cloudflare_lobby_test.js`, `tests/lobby_rtc_test.js`                                                                                                                                                                                                    | none (Icaro)                                                                                                                                | Tests for each refusal                                                                                                                                                                                                                                                                                       | S-M  |
| 9.14c | **Untrusted names** (S7): confirm a non-default `?server=`, and check the `sky` and MD5 mesh fetches                                                                                    | `src/platform/browser/url_config.ts`, the `sky` and MD5 fetch sites, tests                                                                                                                                                                                                                                              | none (Icaro)                                                                                                                                | Tests for each; the confirm in a browser check                                                                                                                                                                                                                                                               | S-M  |
| 9.15  | **Real devices and networks**: a phone hosts and a laptop joins over cellular; `mobile-roadmap.md`'s multiplayer checks; the #315 guest drop                                            | new `docs/netplay-device-2026-12.md`                                                                                                                                                                                                                                                                                    | none (Icaro)                                                                                                                                | The checks pass or are recorded with numbers from 9.3's metrics                                                                                                                                                                                                                                              | M    |

**Order and parallelism.** Steps in one wave share no source files (`deno.json`
and docs are merged by hand if two touch them).

- **Wave A:** 9.1, 9.2 and 9.3; 9.7 once question 3 is answered and 8.11 has
  merged (`tools/layer_graph.js`); 9.14b and 9.14c whenever approved (they need
  no harness and share no files with the rest).
- **Wave B:** 9.4 (after 9.1, 9.2 and 9.3; after 8.11 too if it reuses
  `tools/dev/`'s child protocol).
- **Wave C:** 9.5 and 9.6 (both after 9.4).
- **Once 9.5 has numbers and the maintainer approves:**
  - **Wave D:** 9.8 (`net_channel.ts`, `sv_user.ts`), 9.9 (`cl_pred.ts`,
    `sv_main.ts`) and 9.12 (`cl_parse.ts`, `sbar.ts`, `net_main.ts`).
  - **Wave E:** 9.10 (after 9.8 and 9.9) and 9.14a (after 9.8: `net_webrtc.ts`;
    after 9.14b: the lobby files).
  - **Wave F:** 9.11 (after 9.10).
  - **Wave G:** 9.13 (after 9.11: `sv_user.ts`, `sv_main.ts` and the protocol
    files; after 9.12: `cl_parse.ts`).
  - **Last:** 9.15, or earlier as a second baseline if a device is at hand.

**Rules.**

- Measure before fixing. Every fix (9.8 to 9.13) puts the harness's numbers
  before and after in its PR body, with the same seed and profile, against 9.5.
  `tools/bench/net_bench.js`'s checksums change only for a wire change, and the
  PR says why.
- Nothing new listens beyond `127.0.0.1`. Harness rooms bind `127.0.0.1`
  (`-ip`), tests get `--allow-net=127.0.0.1` only, and MCP over HTTP binds
  `127.0.0.1` unless question 3 decides otherwise.
- Injected loss and jitter take a seed, and every number carries its seed,
  profile and run count; real-time noise is given as a range.
- Wire changes go inside `PROTOCOL_ICARO` with `ICARO_REVISION` bumped, client
  and server together. Protocols 15, 666 and 999 and demo playback don't change.
- Server physics stays NetQuake, and prediction mismatches are fixed on the
  client, unless the answer to question 4 says otherwise for G2.
- The dev security rules hold: nothing reachable from `main.js` or
  `server/game_server.js` imports `src/app/dev/` or `tools/netplay/`. Fake
  latency and loss touch only the player's own connection and are never set by a
  URL parameter or a remote `stuffcmd`.
- A CI "done when" uses only Icaro's base and LibreQuake.
- A step that cites Quakespasm-Spiked or FTEQW fetches its source first; this
  phase's evidence didn't.

**Open questions for the maintainer.**

1. **Approval.** Approve 9.1 to 9.6 now, 9.7 once question 3 is answered, and
   decide 9.8 to 9.15 after 9.5's numbers?
2. **Harness transport.** A real WebSocket over `127.0.0.1` (recommended: it
   runs the real drivers; it amends the dev tools' rule 5 for the harness's own
   rooms), or an in-process pipe driver (no listener, but not the real
   transport)? WebTransport in the harness would also need `--unstable-net` and
   a certificate.
3. **MCP over HTTP.** `127.0.0.1` only, with a bearer token kept in the data
   folder, an `Origin` check, one session and a rate limit, and server-only
   tiers only while `sv.active` (recommended); or reachable from other machines
   too? And may bots join public lobby rooms, labelled as bots?
4. **G2: may the server change?** (a) Per-move msec in `PROTOCOL_ICARO`, run
   move by move as QW's `SV_RunCmd` (closest to QW, but it gives up "no msec, no
   speed-hack" and needs QW's msec check); (b) a faster dedicated `sys_ticrate`,
   toward 1/72 (about 3.6 times the room CPU and bandwidth); or (c) keep the
   server and have the client replay in server-tick steps (AGENTS.md's rule).
   Recommended: decide after 9.5.
5. **Fake latency and loss**: engine cvars on the client (recommended: they hurt
   only the player's own connection, and 9.6 and players can use them), or a
   harness-only wrapper that keeps them out of the game (9.6 then can't use
   them)?
6. **Remote players (G3).** Interpolate one snapshot behind by default (smooth,
   about 50 ms later at 20 Hz), or keep QW's extrapolation as the default with
   interpolation behind a cvar?
7. **Tests on the network.** Should `deno task test` get `--allow-net=127.0.0.1`
   for 9.1's and 9.4's tests, or should they run in a task of their own outside
   `ci`?
8. **Scope.** Does S3 (permanent servers) stay "not now"? Should S10 get a
   fuzzing step, and G11 (lifts and doors) a row if 9.5 shows it? Are spectators
   (G8) a later phase or not wanted? Who runs 9.15 on a phone and a cellular
   network?
9. **Harness home.** Its own `tools/netplay/` and `deno task netplay`
   (recommended: no overlap with `tools/dev/` while 8.8 to 8.11 are open), or a
   `connect` option on `dev-run`'s `open`?

## Target (2026-11, superseded)

```
entry points   main.js, server/game_server.js, server/headless_host.js,
               server/agent_mcp.ts, server/lobby_server.js, ...
     |
games/quake/   Quake's client, server, HUD, menus, QuakeC builtins, protocol
     |
core/          files and paks, console, cvars, commands, QuakeC VM, net
     |         channel and loopback, sound mixer, model loading, renderer
platform/      browser (WebGL canvas, input, WebAudio, WebTransport, WebSocket,
               WebRTC, storage), Deno (QUIC, sockets, files), later desktop
```

Rules:

- A module may import its own layer or a lower one. Cycles inside a layer are
  allowed (the C has them: `console` and `keys` call each other), but each step
  in this plan should leave them no larger.
- Upcalls (a lower layer calling a higher one) go through hooks the entry point
  or a higher layer sets: the existing `*_SetExternals` and `*_SetCallbacks`
  functions (12 of them; `host.js` makes 8 of the calls), or a driver table as
  in the C's `net_win.c`. No new mechanism is needed.
- Core and game import only target-neutral platform modules. The target-specific
  ones (`platform/browser/*`, `platform/deno/*`) are imported by entry points,
  which register them. That is what lets the dedicated server and the browser
  load the same core without `server/browser_shim.js`. The C does this at link
  time (`vid.h` with `vid_win.c` or `vid_x.c`, `input.h` with `in_win.c`); the
  port does it with registration. Today 40 pairs break this rule, counted
  separately from the 107 below (see Browser-only modules).
- Platform code that today registers cvars, prints to the console or opens menus
  does it through a front end one layer up that owns the cvars and commands; the
  platform module gets plain values and calls hooks. The C has the same split in
  places (`snd_dma.c` against `snd_win.c`, QuakeSpasm's `bgmusic.c` against
  `cd_sdl.c`, `net_dgrm.c` against `net_wins.c`).
- Only the renderer in core and the platform video module import `three`.
- File basenames stay, so the mapping to C files survives the moves
  (`src/core/cvar.js` is still `cvar.c`).

Directories, proposed: `src/platform/browser/`, `src/platform/deno/` (later
`src/platform/desktop/`), `src/core/`, `src/games/quake/`. The `server/` drivers
(`net_webtransport_server.ts`, `net_websocket_server.ts`, `quic_listen.ts`,
`client_address.ts`, `sys_server.ts`) are platform code but can stay in
`server/` until there is a reason to move them (open question 4).

## Measured state

- 94 files in `src/`, 109 in all; 632 unique static file pairs inside `src/`.
- Two import cycles: one of 52 modules and one of 4 (`cmd`, `common`, `cvar`,
  `pak`). Removing any single edge shrinks the 52-module cycle by at most 2
  modules (`pr_edict` → `pr_cmds` and `vid` → `console` each leave 50), so the
  cycle needs seams, not one cut.
- Most-imported: `common` 49 importers, `cvar` 33, `sys` 32, `quakedef` 30,
  `cmd` 30, `client` 24, `mathlib` 22, `protocol` 20, `host` 19, `pak` 17,
  `vid` 16.
- 171 `export let` bindings and 44 `set_*` setters. The audit (A3) recommends
  against rewriting this pattern, and this plan keeps it.
- 18 files import `three`: `vid`, `webxr`, `glquake`, `r_part` and 14 `gl_*`
  files.
- Dynamic imports: `server/agent_mcp.ts` → `headless_host`, `agent`, `pak`,
  `sys`, `cmd`; `chase` → `world`; `view` → `chase`.
- `server/game_server.js` reaches 97 modules (90 in `src/`), all 18 `three`
  files among them, through `gl_model.js`. `headless_host.js` reaches 90 and
  `agent_mcp.ts` 93. `lobby_server.js` reaches 18 (11 in `src/`) and no `three`.

## File-by-file assignment

The first layer named is where the file goes. Files marked _split_ hold code for
two layers and are split before they move (see Violations).

**platform/browser/** (17): `in_web` (split), `touch` (split), `touch_editor`,
`touch_layout`, `webxr`, `pwa_launch`, `turnstile`, `net_websocket`,
`net_webtransport`, `net_webrtc`, `net_rtclobby` (split), `vid` (split),
`gl_contextloss`, `cd_audio` (split), `autosave`, `userdata` (split), and `sys`
(split: its print and error hooks are target-neutral and stay importable by
core; its DOM code is browser-only).

**platform/deno/**, staying in `server/` for now: `net_webtransport_server.ts`,
`net_websocket_server.ts`, `quic_listen.ts`, `client_address.ts`,
`sys_server.ts`, and `browser_shim.js` until it is retired.

**core/** (47):

- Files and data: `common` (split, step 12), `pak`, `wad`, `image`, `crc`,
  `zone`, `mathlib`, `unicode_translit`, `bspfile`, `anorm_dots`.
- Console and commands: `cmd`, `cvar`, `console`, `keys`.
- QuakeC VM: `pr_exec`, `pr_edict`, `pr_comp`, `progs`, `pr_sprintf`.
- Net: `net` (split: the WebTransport and WebSocket framing goes to platform),
  `net_main`, `net_loop`.
- Sound: `sound`, `snd_dma`, `snd_mem`, `snd_mix`.
- Models and renderer: `gl_model`, `gl_md5`, `render`, `glquake`, `gl_rmain`,
  `gl_rsurf`, `gl_warp`, `gl_sky`, `gl_fog`, `gl_rlight`, `gl_refrag`,
  `gl_mesh`, `gl_draw`, `gl_rmisc`, `gl_entalpha`, `gl_screenwarp`, `gl_gamma`,
  `gl_warmup`, `gl_rmirror`, `r_part`, `vid_dynres`.

**games/quake/** (31):

- Shared: `quakedef` (split: engine limits move to core), `protocol` (split:
  `ENTALPHA_*` move to core), `progdefs`, `pr_cmds`, `host`, `host_cmd`,
  `default_cfg`, `room_rules`.
- Client: `client`, `cl_main`, `cl_parse`, `cl_input`, `cl_demo`, `cl_tent`,
  `cl_pred`, `cl_reconnect`, `pmove`, `view`, `chase`, `gl_screen`, `sbar`,
  `menu`, `menu_cvars`.
- Server: `server`, `sv_main`, `sv_phys`, `sv_user`, `sv_move`, `world`.
- Agent: `agent`, `nav`.

**Entry points**: `main.js`, `server/game_server.js`, `server/headless_host.js`,
`server/agent_mcp.ts`, `server/lobby_server.js`,
`server/room_process_manager.ts`, and the lobby's pure helpers
`server/lobby_rtc.js`, `server/room_config.js`, `server/turnstile.js` (they
import nothing from `src/`; `lobby_server.js` imports only `net.js` and what it
reaches).

Placements worth a second look: `keys` (core, as `keys.c` is engine code, with
its menu and screen calls made hooks), `world` (game for now; its hull traces
are shared BSP code a second game could reuse), `r_part` (core, although its
effect functions are Quake's), and `agent`/`nav` (game, as they read Quake's
items and stats).

Other assignments were measured and gave fewer violations but put things in the
wrong place: the renderer in the game layer leaves 87 violating file pairs;
`quakedef`, `protocol` and `client` in core, 84; input in game and the net
drivers in core, 58. None removes the need to split mixed files.

## Violations

With the assignment above, 107 file pairs import upwards: platform → core 45,
core → game 40, platform → game 22. By importer: `in_web` 16, `touch` 9,
`net_webrtc` 7, `cd_audio`, `net_websocket`, `net_webtransport` and `pr_edict` 6
each, `userdata` 5, `gl_rmain` 4, `gl_rsurf` and `net_rtclobby` 3, then 26 files
with 1 or 2. By target: `client` 13, `quakedef` 10, `protocol` 7, `server` 7.
They fall into the seams below; the step that cuts each is given in brackets.

### Core importing the game

- **G1, render scene** (step 7). The renderer reads the client's state:
  `gl_rmain` imports `cl`, `cl_dlights`, `cl_entities`, `cl_lightstyle`,
  `cl_numvisedicts`, `cl_static_entities`, `cl_temp_entities`, `cl_visedicts`,
  `MAX_DLIGHTS` and `MAX_VISEDICTS` from `client`; `gl_rsurf` the same plus
  `set_cl_numvisedicts`; `gl_rlight`, `gl_fog`, `gl_mesh`, `gl_rmisc`,
  `gl_warmup`, `r_part` and `snd_dma` smaller parts; `gl_refrag` the `efrag_t`
  class; `gl_model` `ca_dedicated`, `cls` and `MAX_DLIGHTS`. `gl_rsurf` also
  reads `realtime` from `host`. The cut: a scene object in core (`render.js`
  already holds `r_refdef`) that names the arrays the renderer draws from. The
  client sets it once at init, so the per-frame path allocates nothing (Golden
  Rule #4); counts the client writes per frame (`cl_numvisedicts`) are written
  to the scene object too.
- **G2, header constants** (step 8). Core reads constants from game headers:
  `quakedef` (`VERSION`, `GLQUAKE_VERSION`, `MAX_LIGHTSTYLES`, `MAX_MODELS`,
  `MAX_DATAGRAM`, `MAX_SCOREBOARD`, `PITCH`, `YAW`, `ROLL`, `entity_state_t`)
  and `protocol` (`ENTALPHA_*`). They move down; the game files re-export them
  so no importer or name changes. `entity_state_t` differs per game (Hexen II
  adds scale, draw flags and absolute light), so core keeps the shared fields
  and a game may extend the class.
- **G3, QuakeC profile** (step 9; the Hexen II seam). `pr_edict` imports
  `PR_InitBuiltins`, `PR_InitProgsBuiltins` and `PF_Format5_1f` from `pr_cmds`,
  `PROGHEADER_CRC` and `globalvars_t` from `progdefs`, `ENTALPHA_*` from
  `protocol`, `EF_QEX_*` from `server`, `SV_ReserveSignonSpace` from `sv_main`
  and `SV_UnlinkEdict` from `world`; `progs` imports `entvars_t`; `pr_exec`
  imports `ss_active`. The cut: the game registers a progs profile (header CRC,
  globals and fields layout, builtin table, the edict hooks) with the VM before
  loading `progs.dat`. Hexen II registers its own.
- **G4, keys, draw and menus** (step 4). `keys` imports `M_Keydown`,
  `M_KeyRepeats` and `M_ToggleMenu_f` from `menu` and `scr_conscale` and
  `SCR_UpdateScreen` from `gl_screen`; `gl_draw` imports `Sbar_Changed`. Both
  files already have a `*_SetExternals` function to carry these.
- **G5, renderer calling the view** (step 7). `gl_rmain` imports `V_CalcBlend`
  and `V_SetContentsColor` from `view` and `chase_active` from `chase`;
  `gl_gamma` reads the `gamma` and `contrast` cvars from `view`. Hooks, set with
  the scene.
- **G6, engine services calling the game** (step 10). `cmd` imports the embedded
  `default_cfg` (which the game can register as a virtual file with
  `COM_AddVirtualFile` instead) and `clc_stringcmd` (for `Cmd_ForwardToServer`,
  client code that `cmd.c` happens to hold); `net_main` and `net_loop` read `sv`
  and `svs`; `gl_model` calls `Host_Error`; `mathlib` reads `PITCH`/`YAW`/`ROLL`
  (G2).

### Platform importing core or the game

- **P1, net drivers** (step 11). The browser drivers import `Con_*`/`SZ_*` from
  `common`, `net_message` and the `WT_*`/`WS_*` framing from `net`,
  `NET_NewQSocket` and friends from `net_main`, `key_menu`/`set_key_dest` from
  `keys`, `M_ConnectionError` from `menu`, `clc_disconnect` from `protocol`;
  `net_webrtc` calls `CLR_GiveUp`; `net_rtclobby` reads `server` and calls
  `Cvar_Set`. The server drivers import only the framing from `net.js`. The
  framing moves to a platform module both sides import; the socket bookkeeping
  stays in core, which calls the drivers through the driver table (as
  `net_dgrm.c` calls `net_wins.c`); menu and reconnect reactions become hooks.
- **P2, input** (step 11). `in_web` imports from 16 modules (`cl_input`,
  `cl_main`'s `sensitivity` and friends, `client`, `cmd`, `console`, `cvar`,
  `gl_draw`, `host_cmd`'s `Host_AutoSave`, `host`'s `host_frametime`, `keys`,
  `menu`, `pmove`'s `movevars`, `quakedef`, `server`, `snd_dma`, `view`);
  `touch` from 9; `touch_editor` from `cmd` and `console`. The cvars, commands
  and game reactions move to a front end in the game layer; the platform modules
  turn DOM events into key and move events.
- **P3, audio** (step 11). `cd_audio` registers the `cd` command, reads cvars
  and calls the mixer. QuakeSpasm's split applies: commands and cvars in core
  (`bgmusic.c`), playback in platform (`cd_sdl.c`).
- **P4, video** (step 11). `vid` registers cvars and prints; `webxr` calls
  `gl_draw`; `gl_contextloss` calls `gl_rsurf`, `gl_screenwarp` and `gl_gamma`
  to rebuild GPU state. The cvars move to core, the context-loss and XR
  reactions become hooks the renderer sets.
- **P5, storage and files** (step 11). `userdata` imports `Cvar_WriteVariables`,
  `COM_AddVirtualFile`, `COM_SetUserPaks`, the key bindings and commands;
  `autosave` is already clean. Core files also touch browser globals: `cvar`
  (localStorage), `keys` (document, localStorage, navigator, Deno), `console`
  (window), `common` (navigator), `gl_draw` (document), `pak` (Deno, fetch),
  `snd_dma` (window). These go behind platform functions so that core runs the
  same in the browser, Deno and the desktop build.

### Browser-only modules imported by core and the game

The 107 count treats every import of a platform module as legal. Counting the
browser-specific platform files as their own tier (with the script's `--layers`
option) finds 40 more pairs that break the third rule: core → browser 22, game →
browser 18.

- **Renderer → `vid` and `webxr`** (19 pairs): `gl_draw`, `gl_gamma`, `gl_md5`,
  `gl_model`, `gl_rlight`, `gl_rmain`, `gl_rmisc`, `gl_rsurf`, `gl_screenwarp`,
  `gl_warmup`, `r_part`, `render` and `vid_dynres` read the `renderer` handle,
  `vid`, `vrect_t`, the `d_8to24table` palette, the pixel ratio, and
  `isXRActive` and the XR poses. The renderer is a WebGL renderer, so it will
  always need a WebGL platform; the cut is to split `vid` into the neutral part
  (`vid`, `vrect_t`, the palette) and the WebGL context, and to reach the XR
  state through hooks (step 11, P4). `gl_model` is also part of S1.
- **`net_main` → the browser drivers and `turnstile`** (5 pairs): besides the
  driver table it calls `WS_ToWebSocketURL`, `WT_CreateRoom`, `WS_CreateRoom`,
  `RTC_IsRoomAddress`, `RTCLobby_HostRoom` and `Turnstile_GetToken` to route
  connects and room creation. These become driver-table entries or hooks (step
  3).
- **`host` → `vid`, `in_web`, `cd_audio`, `webxr`, `net_rtclobby`** (5 pairs):
  the client half of `Host_Init`/`Host_Frame`, which moves to the client host
  module (step 6); that module gets the browser modules from the browser entry.
- **Client → input and XR** (4 pairs): `cl_input` and `cl_main` call `IN_Move`,
  `cl_input` reads the XR aim, `agent` calls `IN_SetAgentDriven`. `IN_Move` is
  the C's `input.h` interface; it becomes a registered input driver (P2).
- **The rest** (8 pairs): `cl_parse` → `cd_audio` (P3); `host_cmd` → `autosave`
  and `cl_demo` → `userdata` (P5); `menu` → `touch` and `turnstile` (P2);
  `gl_screen` → `gl_contextloss` and `vid` (P4); `view` → `webxr` (P4).

### Cycles left inside each layer

If every violating edge were cut, these cycles would remain, all inside one
layer: game 16 modules (`cl_*`, `gl_screen`, `host`, `host_cmd`, `menu`,
`room_rules`, `sbar`, `server`, `sv_main`, `view`, `world`); core 6 (`gl_md5`,
`gl_mesh`, `gl_model`, `gl_rmain`, `gl_rmisc`, `gl_rsurf`), 4 (`cmd`, `common`,
`cvar`, `pak`), 3 (`console`, `gl_draw`, `keys`), 2 (`net_loop`, `net_main`) and
2 (`pr_edict`, `pr_exec`). The layer rule allows them; the server cut below
breaks the ones that matter for the server.

## The server cut

`server/game_server.js` loads 90 `src/` modules, including the whole renderer,
because `gl_model.js` imports `three` directly and because `host.js`,
`host_cmd.js`, `net_main.js`, `keys.js` and `console.js` import client and
renderer modules. Under Deno `three` resolves to the 683-line
`server/browser_shim.js` (root `deno.json`), which stubs `WebGLRenderer`,
`DataTexture`, `Mesh`, `Scene` and the rest so those modules evaluate.

Splitting `gl_model.js` alone is not enough: `host.js` and `net_main.js` pull
the client in on their own. A hand-picked set of 38 edges in six seams is
enough, measured by dropping them from the graph:

- **S1, model loader** (step 5): `gl_model` → `three` (`DataTexture`, filters
  and formats for its texture uploads), `vid` (`d_8to24table`, `renderer`),
  `gl_warp` (`GL_SubdivideSurface`, `GL_Warp_SetLoadmodel`, `R_InitSky`),
  `gl_mesh` (`GL_MakeAliasModelDisplayLists`, `cl_gun_fovscale`), `gl_md5`
  (`Mod_LoadMD5MeshModel`), `glquake` (the texture registry, `r_novis`) and
  `render` (`r_nolerp_list`). The renderer registers these as loader hooks; with
  no renderer, the loader builds the same model data and skips the GPU work,
  which is what the shim does today. `GL_LoadTexture` exists twice:
  `gl_model.js` (1 importer) and `gl_draw.js` (none). The C keeps it in
  `gl_draw.c`, so the live copy moves there.
- **S2, host** (step 6): `host` → `view`, `chase`, `menu`, `gl_rmisc`,
  `gl_rmain`, `vid`, `gl_draw`, `gl_screen`, `cd_audio`, `sbar`, `cl_main`,
  `cl_input`, `net_rtclobby`, `webxr`, `in_web`, `render`, `gl_refrag`,
  `r_part`, `vid_dynres`. These are the client half of `Host_Init`, `Host_Frame`
  and `Host_Shutdown` (the C's `cls.state != ca_dedicated` blocks) and the
  `*_SetExternals` wiring. They move to a client host module that registers
  itself with `host.js`; the browser and headless entries load it,
  `game_server.js` does not.
- **S3, host commands** (step 6): `host_cmd` → `cl_main` (`cl_color`,
  `CL_Disconnect`, `CL_EstablishConnection`, `cl_name`, `CL_NextDemo`),
  `gl_screen`, `cl_demo`. Client hooks, set by the same client host module.
- **S4, roll angle** (step 4): `sv_main` → `view` for `V_CalcRoll`. `sv_user`
  already receives it as an injected slot; `sv_main` should too, or `V_CalcRoll`
  and its two cvars move to a module the server can import.
- **S5, net driver table** (step 3): `net_main` → `net_webtransport`,
  `net_websocket`, `net_webrtc`, `net_rtclobby`. The table moves to the entry
  points, as the C keeps it in `net_win.c` and `net_bsd.c`.
- **S6, screen metrics and menus** (step 4): `console` → `gl_draw`
  (`Draw_GetVirtualWidth`/`Height`), `keys` → `menu`, `gl_screen`, `gl_draw`
  (also `Draw_SetCanvasScale`). Through `Con_SetExternals` and
  `Key_SetExternals`.

With all six cut, `game_server.js` reaches 49 modules (42 in `src/`) and no
`three` file. The 52-module cycle becomes cycles of 26 (client and renderer), 13
(`gl_model`, `host`, `host_cmd`, `net_loop`, `net_main`, `pr_cmds`, `pr_edict`,
`pr_exec`, `server`, `snd_dma`, `sv_main`, `sv_move`, `world`), 4 and 2. The
dedicated server then no longer loads the shim.

`headless_host.js` and `agent_mcp.ts` still load the client, and with it `three`
(85 and 88 modules after the cut, through `gl_screen` → `vid`), and so do many
tests. The shim stays for them until one of: a null renderer the client host
module can load instead of the Three.js one; or real `npm:three` under Deno for
tests and headless play (needs a spike: `WebGLRenderer` will not construct
without a canvas, so a stub is still needed for it). See open question 5.

## Duplicated state

The script found 170 names exported by more than one `src/` file. By kind:

- **Dead copies in `glquake.js`** (step 2). `glquake.js` mirrors `glquake.h` and
  exports `const` copies of state that lives elsewhere, none imported:
  `currententity`, `r_worldentity`, `r_viewleaf`, `r_oldviewleaf`, `mirror`,
  `mirror_plane`, `glx`/`gly`/`glwidth`/`glheight` (640 and 480 here, live
  values elsewhere), `gldepthmin`/`gldepthmax`, `r_visframecount`,
  `c_brush_polys`/`c_alias_polys`, `gl_lightmap_format`, `skytexturenum` (also
  in `gl_warp` and `gl_rsurf`), `r_cache_thrash`, `frustum`, `r_refdef`
  (`const null`, while `render.js`'s live one has 7 importers), `r_origin`,
  `vpn`/`vright`/`vup`, and constants copied from `gl_rmain` and `gl_model`.
  `currenttexture` is a `let` in both `glquake` and `gl_rmain`. A reader who
  imports the wrong copy gets a constant that never changes. Delete the copies
  with no importers; keep the live one where it is.
- **Stubs in `render.js`** (step 2). `R_Init`, `R_NewMap`, `R_RenderView` and
  others are empty ("Implemented in gl_rmain.js") with no importers. The `R_*`
  particle functions are forwarders to `r_part.js` that `cl_tent` uses; they
  stay until step 7.
- **Two classes for one C struct** (step 7): `entity_t` and `efrag_t` in
  `client.js` and `render.js`, `dlight_t` in `client.js` and `gl_rlight.js`,
  `mplane_t` in `gl_model.js` and `gl_rmain.js`, `glpoly_t` in `gl_model.js` and
  `glquake.js`. One canonical class each, in core; the others re-export.
- **Injected copies** (step 13). `sv_phys.js` holds its own `sv`, `svs`,
  `sv_player`, `pr_global_struct`, `host_frametime` and ten function slots, set
  by `SV_SetCallbacks` and `SV_SetFrametime`; `sv_user.js` holds `host_client`
  and five function slots; `sv_move.js` three; `progs.js` `sv` and `svs`. They
  exist to break cycles. Four are values that must stay in step with an
  original: `host_frametime` (`host.js`, 5 importers, and `sv_phys.js`),
  `host_client` (`server.js` and `sv_user.js`), `sv_player` and
  `pr_global_struct`. After the server cut, `sv_phys`, `sv_user` and `sv_move`
  can import these directly from game modules without pulling the client in.
  Collapsing them is optional (the audit's A3 says leave the pattern); if done,
  it goes one name per commit with the bench checksums checked, and a test first
  that the copies agree after a frame.
- **`Con_Printf` twice**: `common.js` has a forwarder (34 importers) that calls
  the real one in `console.js` (12) through `_realConPrintf`, so leaf modules
  can print without importing the console. It becomes the `sys.js` print hook in
  step 12.
- **`net_message`** in `common.js` is a `let` that `NET_Init` (`net_main.js`)
  sets with `COM_SetNetMessage` to `net.js`'s `const`. It goes with the `MSG_*`
  functions in step 12, and `NET_Init` changes with it.
- **Constants that differ**: `PLANE_ANYZ` is 5 in `bspfile.js` (as in the C) and
  3 in `gl_rmain.js`, which uses it for the frustum planes. Every reader of a
  plane's `type` found tests `type < 3` (`BoxOnPlaneSide`, `gl_refrag`) or
  switches on `PLANE_X`/`Y`/`Z` with a default, so both values give the same
  result; use the C value (open question 8).
- **Same-value constants** (97): `CONTENTS_*` in `bspfile` and `sv_phys`,
  `FL_*`, `MOVETYPE_*` and `SOLID_*` in `server` and `sv_phys`, `SURF_*`,
  `clc_*`, `EF_*`, `AMBIENT_*`, `PLANE_*`. Harmless; each step that touches one
  of these files makes the copy a re-export of the header that owns it.

## TypeScript and a bundle step

Status, checked at `dev` `409254d` (2026-11-28): **the vendoring item is done**
(#332, #334): the import map's libraries are in `static/vendor/`, and neither
the page nor the service worker uses a CDN for them (under Deno, zip.js still
comes from jsDelivr). `deno bundle` isn't in `deno task client-build` yet. The
bullet below is the plan as written; "[what #332 found](#deno-bundle-332)"
follows.

- **Bundle first, on its own track.** Vendor `three` and `nipplejs` (today
  loaded from jsDelivr by `index.html`'s import map) so the page, the service
  worker and the desktop build don't depend on a CDN; then add `deno bundle` to
  `deno task client-build` for production while development keeps loading the ES
  modules directly. This is the audit's B2 and doesn't depend on the layering,
  but it must land before any `.ts` file in `src/`, because browsers can't load
  TypeScript. Vite only if `deno bundle` falls short.
- **TypeScript after the cuts.** Type-checking a cycle of 52 modules buys little
  and makes every error point everywhere. Once steps 3–12 have landed, add
  `// @ts-check` with JSDoc typedefs to core leaves first (`mathlib`, `crc`,
  `zone`, `bspfile`, `wad`, `image`), then the typedefs the audit (T1) lists:
  `edict_t`, `entity_t`, `mleaf_t`, `msurface_t`, `qsocket_t`, `usercmd_t`,
  `cvar_t`. `deno task check` already type-checks `main.js` and the server
  entries, so this is a matter of adding files, not tooling. Renaming files to
  `.ts` waits for the bundle step; Deno-only platform code can be `.ts` today
  (the server drivers already are).

### `deno bundle` (#332)

#332 tried it and added nothing. The runs and sizes are #332's, with Deno 2.9.8
(which marks `deno bundle` experimental), on its branch, before #329–#331 and
#333–#335 merged; they weren't rerun. With the minified bundle copied over
`dist/main.js`, the page loaded that one JS file and ran E1M1. Menu, demos,
rooms and touch weren't tried.

The command, with a temporary import map that points `three` at the absolute URL
of `static/vendor/three-0.183.0/three.module.min.js`:

`deno bundle --no-config --no-lock --import-map <map> --platform browser --minify -o <out> main.js`

| Build (gzip and brotli computed locally)   | Files | Raw bytes | gzip    | brotli  |
| ------------------------------------------ | ----- | --------- | ------- | ------- |
| Unbundled, vendored (compressed per file)  | 115   | 3,490,808 | 983,249 | 841,339 |
| Bundle, `--minify`                         | 1     | 1,575,196 | 479,515 | 395,955 |
| Engine only (`--external three`, minified) | 1     | 853,864   | 294,375 | 246,954 |

Bundling the unminified Three.js gave 1,579,404 raw bytes, so tree-shaking gains
little. `--code-splitting` gave a 74 KB entry, a 1.42 MB chunk and two tiny
chunks.

Blockers and traps for the build step (the code each one names was checked at
`409254d`; the bundler's behaviour is as #332 reports it):

- **`three` can resolve to the server shim.** The root `deno.json` maps it to
  `server/browser_shim.js`. A plain bundle, also with `--config <other>`,
  bundled the shim and only warned `import-is-undefined`, giving a small, wrong
  bundle. It needs `--no-config` and its own import map.
- **The tick Worker isn't emitted.** `src/host_hidden.js` loads it with
  `new URL("./host_tick_worker.js", import.meta.url)`, and from a root `main.js`
  that URL gave 404. The build must place or bundle the Worker, or the
  hidden-tab ticker breaks.
- **The import map is still needed.** `nipplejs`, `libopenmpt` and zip.js are
  loaded with `import()` through variables, which stay in the output and resolve
  at run time. Their entries and vendored files must stay in `dist/`; the
  `three` entry and its hashes would be unused.
- **Evaluation order.** Without splitting, the dynamic imports of `chase.js` and
  `world.js` are inlined, and the output uses lazy module wrappers. It needs a
  full browser check (TDZ risk).
- **Still to decide:** what `dist/src/` still ships, and whether to add source
  maps and an integrity hash for the bundle.

## Steps

Every step must: keep `deno task ci` green; leave the checksums and hashes of
`tools/bench/server_bench.js`, `build_bench.js`, `model_bench.js` and
`net_bench.js` unchanged (run before and after on the same machine); lower or
keep the two violation counts `tools/layer_graph.js` reports (from step 1 a test
fails if either rises); and change no cvar, command, builtin or field name.
Steps that touch a module inside the 52-module cycle can change the order
modules evaluate in, which shows up only as a TDZ error ("Cannot access before
initialization") in the entry point that loads them in that order, so they also
need a browser load: `deno task serve`, play e1m1, open the menu, play a demo,
and connect to a browser-hosted room. The headless tests cover the server's
order.

Conflicts are with the PRs open when this was written: #255 (QuakeC builtins:
`cmd`, `pr_cmds`, `pr_edict`, `sv_user`), #253 (fence textures: `browser_shim`,
`gl_entalpha`, `gl_model`, `gl_rsurf`), #252 (headless game directories:
`headless_host`), #249 (centerprint and localization: `common`, `gl_screen`),
#258 (stufftext allowlist: `cl_main`, `cl_parse`, `cmd`, `cvar`, `net_loop`),
#259 (bundled maps: `menu`, `pak`, `server/room_config.js`, `server/README.md`),
and the docs-only #257. `docs/protocol-design.md` (#256, merged) will lead to
`protocol.js` work. Re-check with `gh pr list` before starting a step.

1. **Checker and ratchet.** Add `tools/layer_graph.js` (the measuring script,
   with the assignment above as its layer table and the browser-only files
   tagged) and a test that fails when a new violating edge appears, with today's
   107 layer pairs and 40 browser-module pairs as its baseline, and that reports
   pairs that disappeared so each later step lowers the baseline. Add the script
   to AGENTS.md's `tools/` list. Conflicts: none open. **Done (#295):** see the
   status above.
2. **Delete dead duplicates.** The unimported copies in `glquake.js` and the
   empty `render.js` stubs. Conflicts: none of the open PRs touch those two
   files; land after #253 in case it adds an importer. **Done (#312):** 60
   unused exports are gone from `glquake.js` (the copies, `particle_t` and
   `pt_*`, `GL_Bind` and the empty `GL_BeginRendering` and `GL_EndRendering`
   among them) and 16 from `render.js` (13 empty stubs and 3 placeholder
   values). The two bullets for this step under Duplicated state describe the
   code before it. Some duplicates remain, imported ones or ones outside this
   step: `VERTEXSIZE`, `MAXLIGHTMAPS`, `glpoly_t`, `gl_warp.js`'s
   `skytexturenum`, `gl_rmain.js`'s `r_notexture_mip`, and
   `TOP_RANGE`/`BOTTOM_RANGE` in `menu.js` and `gl_rmisc.js`. Unimported header
   leftovers that copy nothing live also stay. The PR reports unchanged bench
   checksums. Its browser check reached only the intro screen, so gameplay
   wasn't verified.
3. **Net driver table to the entry points** (S5, and the `net_main` row of
   Browser-only modules). `NET_Init` keeps loopback in slot 0; the browser
   drivers are registered by the browser entry instead of being imported by
   `net_main.js`, as `game_server.js` already fills its own slots after
   `NET_Init`. The direct calls `net_main` makes to route connects and create
   rooms become driver-table entries or hooks. Edits `net_main`, the browser
   drivers, `main.js`, and `headless_host.js` if it needs a driver. Conflicts:
   `headless_host.js` (#252) if touched.
4. **Screen metrics, menus and roll angle** (S4, S6, G4): `keys` and `console`
   reach `menu`, `gl_screen` and `gl_draw` through their existing
   `*_SetExternals`; `gl_draw` reaches `Sbar_Changed` the same way; `sv_main`
   stops importing `view`. Edits `keys`, `console`, `gl_draw`, `host`,
   `sv_main`, `view`. Browser check required. Conflicts: none open.
5. **Model loader hooks** (S1), and the live `GL_LoadTexture` moved to
   `gl_draw.js`. Edits `gl_model`, `gl_draw`, `gl_warp`, `gl_mesh`, `gl_md5`,
   `glquake`, `render`, `browser_shim`. Conflicts: `gl_model.js`,
   `browser_shim.js` (#253): land after #253.
6. **Client host module and host commands** (S2, S3, and the `host` row of
   Browser-only modules). Adds a test that `game_server.js`'s module graph
   contains no `three` file. Edits `host`, `host_cmd`, `main.js`,
   `headless_host.js`. Browser check required. Conflicts: `headless_host.js`
   (#252).
7. **Render scene** (G1, G5, the duplicate classes). Edits the renderer files in
   G1 (`gl_rmain`, `gl_rsurf`, `gl_rlight`, `gl_fog`, `gl_mesh`, `gl_rmisc`,
   `gl_warmup`, `gl_refrag`, `gl_model`, `r_part`), `snd_dma`, `client`,
   `render`, `view`, `chase`, and the client code that fills the scene. Browser
   check required. Conflicts: `gl_model.js`, `gl_rsurf.js` (#253); `cl_main.js`
   (#258) if the scene is filled there.
8. **Header constants** (G2). Constants move to core, the game headers re-export
   them for game code, and the core importers change their import lines:
   `gl_draw`, `gl_entalpha`, `gl_rlight`, `gl_rmain`, `gl_rsurf`, `mathlib`,
   `net`, `net_main`, `pr_edict`, `progs`, `render`. Conflicts:
   `gl_entalpha.js`, `gl_rsurf.js` (#253), `pr_edict.js` (#255), `protocol.js`
   (the work following `docs/protocol-design.md`): mechanical, so it can rebase
   on any of them.
9. **QuakeC profile** (G3, `pr_exec`'s `ss_active` included). Edits `pr_edict`,
   `progs`, `pr_exec`, `pr_cmds`, `progdefs`, `server`, `sv_main`, `world`.
   Conflicts: `pr_edict.js`, `pr_cmds.js` (#255): land after #255.
10. **Engine services** (G6): `default_cfg` as a virtual file,
    `Cmd_ForwardToServer` to the client, `net_main`/`net_loop` reading server
    state through hooks, `Host_Error` reached from `gl_model` through a hook.
    Edits `cmd`, `cl_main`, `net_main`, `net_loop`, `gl_model`, `host`.
    Conflicts: `cmd.js` (#255, #258), `cl_main.js` and `net_loop.js` (#258),
    `gl_model.js` (#253).
11. **Platform splits**, one PR each. Phone and browser checks required (touch,
    gyro, audio unlock, context loss, XR where a headset is at hand).
    - P1 net (after step 3): `net`, `net_main`, the browser drivers, `menu`,
      `keys`, `cl_reconnect`, the server drivers, `lobby_server.js`. Conflicts:
      `menu.js` (#259).
    - P2 input: `in_web`, `touch`, `touch_editor`, `cl_input`, `cl_main`,
      `agent`, `menu`, `host`. Conflicts: `cl_main.js` (#258), `menu.js` (#259).
    - P3 audio: `cd_audio`, `cl_parse`, `host`. Conflicts: `cl_parse.js` (#258).
    - P4 video: `vid`, `webxr`, `gl_contextloss`, `gl_screen`, `view` and the
      renderer files that read `vid` or XR state. Conflicts: `gl_screen.js`
      (#249), `gl_rsurf.js` (#253).
    - P5 storage: `userdata`, `autosave`, `host_cmd`, `cl_demo`, and the browser
      globals in `cvar`, `keys`, `console`, `common`, `gl_draw`, `pak`,
      `snd_dma`. Conflicts: `cvar.js` (#258), `common.js` (#249), `pak.js`
      (#259).
12. **Split `common.js`** into the audit's `msg.js`, `sz.js`, `com_args.js` and
    `com_file.js`, with `LOC_*` in its own module and `Con_Printf` going through
    the `sys.js` print hook, which breaks the `cmd`/`common`/`cvar`/`pak` cycle.
    Edits `common`, `cmd`, `cvar`, `pak`. `common.js` re-exports everything
    during the step; its 49 importers move to the new modules in a separate,
    codemod-made PR (as in step 14), because moving them here would conflict
    with every open PR that touches `src/`. Conflicts: `common.js` (#249),
    `cmd.js` (#255, #258), `cvar.js` (#258), `pak.js` (#259): land after #249.
13. **Optional: collapse the injected copies** in `sv_phys`, `sv_user`,
    `sv_move` and `progs` (see Duplicated state). Edits those and `host`,
    `server`. Conflicts: `sv_user.js` (#255).
14. **Move files into the directories**, one PR per layer (platform, then core,
    then game), each made by a codemod that rewrites import specifiers and the
    text references to `src/` files. Files outside `src/` that name a file in
    `src/` (measured with `rg -l 'src/[a-z_0-9]+\.(js|ts)'`): `main.js`, the
    `server/` entries, drivers, `turnstile.js` and `server/README.md`, every
    `tools/bench/` file, `tools/room_bench.js`, `tools/room_memory_probe.js`,
    `tools/nav/nav_build.js`, `tools/gym/icaro_env.py`,
    `tools/port_inventory.py`, `cloudflare/client/build.js`, its
    `wrangler.jsonc` and `README.md`, `cloudflare/lobby/wrangler.jsonc` and
    `README.md`, `.claude/hooks/lint-delta.sh`, `.vscode/settings.json` and
    AGENTS.md; and in `tests/`, 1090 matches, including the source reads in
    `tests/pr_exec_ops_test.js` (`new URL("../src/pr_exec.js", ...)`) and
    `tests/menu_advanced_test.js`. `docs/` is left alone: its files are
    snapshots. The same PR updates AGENTS.md's Layout section, and the checker
    switches from its table to the directories. A move commit changes nothing
    but paths, so git's rename detection carries open PRs across: they merge
    `dev` and only import lines conflict. The codemod stays in `tools/` so an
    open PR can run it on its own new imports, as the style tiers' catch-up
    recipe does. Paths that name the directory and not a file keep working:
    `server/Dockerfile`'s `COPY src/ src/`, `.dockerignore`'s `!src/`,
    `CLIENT_DIRS` in `cloudflare/client/build.js`, the lint include in
    `deno.json`, `sw.js`. New files created by steps 3–12 go straight into their
    final directory, so this step only moves files that existed before.
    Conflicts: every open PR that touches `src/`; pick a quiet moment.
15. **TypeScript**: `@ts-check` and typedefs, core leaves first.
16. **Retire the shim** once the headless host and tests no longer need it (open
    question 5). Updates AGENTS.md's note on `server/browser_shim.js` and the
    root `deno.json` import map.

Dependencies: 3 before 11 (P1) and 6; 3, 4 and 5 before 6, which adds the
no-`three` test; 6 before 13; 12 after 10 (both edit `cmd`/`common` imports); 14
after 3–12 so the codemod runs once over files in their final shape (it can run
per layer as soon as that layer's splits are done); the bundle track before any
`.ts` in `src/`. Steps 2, 4, 5, 7, 8, 9 and 12 are independent of each other
apart from the open PRs they wait for.

## Open questions for the maintainer

1. **Order of platform and core.** This plan puts platform at the bottom, so
   core can call target-neutral platform functions and entry points pick the
   implementation. The other order (core at the bottom, platform drivers
   implementing core's ports) leaves about 98 violating pairs instead of 107 and
   is closer to how the C's `vid_win.c` and `in_win.c` register cvars. Either
   works with the same seams; which do you prefer?
2. **Cvars, console and the QuakeC VM in core** (as the task says) or in the
   Quake layer (the audit's sketch)? This plan puts them in core, since Hexen II
   uses the same ones; only the progs profile (G3) is per game.
3. **Entry points as a fourth tier**: is a top tier above `games/` that only
   wires things up acceptable, or should entry points count as game code?
4. **Directories**: `src/platform/{browser,deno}`, `src/core`,
   `src/games/quake`? And should the Deno drivers in `server/` move to
   `src/platform/deno/` or stay?
5. **Headless renderer**: after the server cut, should headless play and the
   tests get a null renderer (no shim), run real `npm:three` with a stubbed
   `WebGLRenderer` (a smaller shim), or keep the current shim?
6. **The checker**: commit `tools/layer_graph.js` with a ratchet test (it uses
   `@babel/parser`, already in `deno.lock`), or use `deno info --json` instead
   (no parser, but `deno task test` would need `--allow-run` for `deno`)?
   **Settled by #295:** the script is committed and uses `@babel/parser`.
7. **Moves**: a codemod that rewrites every import (this plan), or leave
   re-export stubs at the old paths for a while to spare open PRs?
8. **`PLANE_ANYZ`**: make `gl_rmain.js` use the C value 5 from `bspfile.js`? The
   readers found treat 3 and 5 alike, so it should change nothing; the bench
   checksums would confirm it.
9. **Injected copies** (step 13): collapse them once the cycles allow, or keep
   the pattern as the audit recommends?
10. **`gl_model.js`** is 3552 lines. Split it into brush, alias and sprite
    loaders while doing step 5, or leave it whole? **Settled by #280:** it was
    split, ahead of step 5.
