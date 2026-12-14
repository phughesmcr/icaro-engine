# Stage 3: split god modules

**Done, 2026-12-14:** PRs 1 to 18 of the [sequence](#pr-sequence) are merged. B1, the
shared nav query, is outside it and stays open. The status and the merged PRs
are in [codebase](../wiki/codebase.md#split-modules).

Written 2026-12-13 against `dev` at `16b1095` (stage 2 PRs 1 to 4 merged): the
inventory and PR plan for stage 3 of the
[migration plan](structure-migration-plan.md), for root cause 4 of the
[structure review](structure-review-2026-12.md). No code moves with this note.
It builds on the end state in [stage-2-wiring.md](stage-2-wiring.md). Line
numbers and counts are at `16b1095`; recount them after stage 2 PR 16. The
[owner's decisions](#owner-decisions-2026-12-13) are included.

## In short

- **Seven modules are split:** `sv_main`, `host_cmd`, `cl_parse`, `net_main`,
  `host_frame`, `ui/draw` and `ui/gl_screen`. `host_frame` is not in the
  plan's list, but its host and server halves must part before `server/` can
  stop importing `host/`, and stage 4 needs them apart.
- **`host_frame` and `host_cmd` move to `host/`.** They are host code. The exceptions are the server tick, the Worker's frame and the autosave check,
  which go to `server/`. This
  reverses a layout-freeze placement
  ([decisions 1 and 5](#owner-decisions-2026-12-13)).
- **`host/server_defs.ts` is deleted.** Constants and game rule cvars go to
  `sim/`, state to `server/`.
- **The three nav implementations are not duplicates.** Nothing is merged in a
  mechanical PR ([navigation](#navigation)).
- **Every `src/` PR waits for stage 2 PR 16**, except PR 1.

## Gate

Every PR in the [sequence](#pr-sequence) is **mechanical** except B1.

- Test outcomes and `tools/bench` checksums don't change, and the test count
  doesn't drop.
- `deno task ci` passes, with 0 `deno check` errors. `deno check` doesn't cover
  `.js`, so a PR that moves what `tools/` imports runs those tools.
- `deno task layers` reports 0 violations and no new cycle.
- `tools/wiring_snapshot.ts` matches its baseline. It prints each value as
  `module#export`, so a move changes lines. The baseline diff may hold only
  moved module paths, renamed exports and the lines of a record the PR adds,
  and the PR body lists them. Any `default` or `inline` change is a failure
  unless the body explains it.
- A PR touching `apps/web`, `platform/browser`, `render/` or `ui/` also runs
  the browser smoke (`icaro-browser-check`).
- PRs 6, 7, 9, 12, 15 and 16 move or split code that registers commands or
  cvars. Each compares, before and after, the command registration order, the
  cvar registration order and the order of lines in the written `config.cfg`.

## Inventory

### Targets

| Module | Lines | Non-test importers | Test and tool files naming it |
| --- | --- | --- | --- |
| `server/sv_main.ts` | 3201 | room server, Worker, `host_cmd`, `host_frame`, `csqc`, `pr_cmds` | 25 |
| `server/host_cmd.ts` | 2885 | room server, `host_frame`, both games, `ui/menu/maps`, `engine_start`, Worker | 20 |
| `client/net/cl_parse.ts` | 3660 | `cl_main`, `cl_csqc`, `csprogs_download`, `engine_start` | 27 |
| `net/net_main.ts` | 1834 | composes, `wire/server`, client, server, apps, `ui/menu`, `game-api` | 13 |
| `server/host_frame.ts` | 1512 | 17 files: client, games, `ui/gl_screen`, `wire`, `server_worker_link`, apps | 34 |
| `ui/draw.ts` | 1772 | 29 files | 24 |
| `ui/gl_screen.ts` | 1579 | 17 files | 17 |
| `host/server_defs.ts` | 709 | `vm/`, `server/`, `client/`, `games/`, `ui/`, apps | 82 |

### `sv_main`

| Job | Lines | Exports | Used by |
| --- | --- | --- | --- |
| init, cvars | 318-429 | `svInit`, `sv_aim`, `max_edicts`, `svProtocolF` | `host_frame`, room server, `pr_cmds` |
| PVS | 326-344, 1067-1157 | `svFatPVS`, `svParseSkyRoom`, `svAddSkyRoomToPVS` | |
| signon | 430-707 | `svSendServerinfo`, `svConnectClient`, `svCheckForNewClients`, `svCheckMovevars`, `svWriteMovevars` | `host_frame`, room server |
| datagrams, rate | 708-838, 1016-1065, 2486-2719 | `svSendClientMessages`, `svClearDatagram`, `svRateCanPacket`, `svRateCharge`, `svClientDatagramSize`, `svUpdateToReliableMessages` | `host_frame`, room server |
| CSQC download, stats | 839-1015 | none | |
| entities | 1158-1950 | `svEmitPacketEntities`, `svCustomizeEntity`, `svCustomizer`, `svEntScale`, `svWriteStaticScale`, `svSetStateSolid`, `svWriteEntitiesToClient`, `svWriteStaticEffects` | `csqc`, `pr_cmds` |
| client data, players | 1951-2485 | `svWriteClientdataToMessage`, `svWritePlayersToClient` | `host_cmd` |
| drop, reconnect, precache | 2720-2885 | `svDropClient`, `svModelIndex`, `svSaveSpawnparms` | `host_cmd`, `host_frame`, `pr_cmds` |
| signon buffers, baselines | 2886-2965 | `SIGNON_SIZE`, `svReserveSignonSpace` | `pr_cmds` |
| spawn | 2966-3201 | `svSpawnServer`, `svSetSpawnNotice` | `host_cmd`, room server, Worker |

- One cycle: `csqc` -> `sv_main` -> `player` -> `csqc`. `csqc` needs only the
  two customizer functions, which use nothing from `csqc` or `player`.
- `svInit` registers 23 cvars, then `sv_protocol`.
- Shared state: `svEcValid` is written by the entity, send and drop code. The
  scale, lerp and effect accumulators are written by the entity and player
  writers, in per-entity loops.
- As built in PR 10: `server/{signon_buffer,precache,pvs,candidates}`.
  `localmodels` stays in `sv_main`, which fills it (at import and in `svInit`)
  and reads it in `svSpawnServer`. `svEcValid` is written only in
  `candidates`, through `svSetEcValid`.
- As built in PR 11: `server/{entity_delta,entity_send,client_data,stats}`,
  `csprogs_send` and `datagram`. `svGame` and `svPlayerModel` went to
  `server/server_init`, which PR 12 fills, so `entity_send` doesn't import
  `sv_main`. `datagram` imports `svDropClient` and `svCheckMovevars` from
  `sv_main` until PR 12. `svPlayermodel` is reset through `svResetPlayerModel`.
- As built in PR 12: `sv_main.ts` is gone, split into
  `server/{server_init,signon,client_drop,spawn}`. `spawn` imports the other
  three; `signon` and `client_drop` import only `server_init` of them.
  `localmodels` went to `server_init`, and `spawn` reads it there.

### `host_cmd`

| Job | Lines | Exports | Used by |
| --- | --- | --- | --- |
| local view wrappers | 176-255 | none | |
| cheat permissions | 256-318 | `hostCheatAllowed`, `hostClientIsGuest`, `sv_autoload` | both games |
| chat flood | 319-494 | `hostChatFlooded`, `hostNameFlooded`, `hostColorFlooded` | |
| registration | 495-575 | `hostInitCommands` | `host_frame`, room server |
| status, quit | 576-655 | none | |
| maps and mods | 656-775 | `hostClientMapName` | `ui/menu/maps` |
| game switch | 776-905 | `hostSetGameSwitcher`, `hostGameSettled`, `hostGameName`, `hostGameSwitchRefusal` | `engine_start`, `ui/menu/maps` |
| level change | 906-1214 | `hostSetChangelevelFetch` | Worker |
| client commands | 1215-1557, 1798-1933 | `hostChatLine` | |
| cheats, kill | 1558-1797 | none | |
| save, autosave | 1934-2513 | `hostAutoSave`, `hostAutoSaveServer`, `hostAutosaveVisible`, `hostMaybeOfferContinue` | `host_frame`, Worker |
| demo loop, version | 2514-2581 | none | |
| viewthing, vibrate | 2582-2705 | none | |
| prespawn, spawn, begin | 2706-2885 | none | |

- 51 commands and 3 cvars, all registered by `hostInitCommands`. Domains
  interleave, and `game.initCommands()` (Quake's `give`) runs between `version`
  and `ping`. Order shows in tab completion and decides which duplicate wins.
- No cycle. Each `let` is private to one job, so this is the cleanest split.

### `cl_parse`

| Job | Lines | Exports | Used by |
| --- | --- | --- | --- |
| sound | 384-520 | `svcStrings`, `clParseStartSoundPacket` | |
| keepalive | 521-651 | `clKeepaliveMessage` | |
| serverinfo, map wait | 652-939 | `clParseServerInfo`, `clMapWait`, `clMapPending`, `clCancelMapWait` | `cl_main` |
| entity updates | 940-1769 and four short ranges | `clParseUpdate` | |
| client data | 1776-2095 | `clParseClientdata` | |
| static effects | 2097-2199 | `clParseStatic`, `clParseStaticSound` | |
| stufftext, stat lines | 2200-2430, 2694-2721 | `clParseStuffText`, `clClearStuffText`, `clStuffTextIsLocal` | `cl_main`, `cl_csqc` |
| svc handlers | 2445-2693, 2726-3128 | `clSetPrintHook`, `clEventCounts` | `engine_start` |
| scale, lerp, effects | 2911-3018 | `clEntityScale`, `clEntityLerpFinish` | `cl_main` |
| FTE and DP handlers | 3218-3388 | none | |
| protocols, dispatch | 3129-3217, 3389-3660 | `clParseServerMessage`, `clSetProtocol`, `clIcaro` | `cl_main`, `cl_csqc`, `csprogs_download` |

- One cycle, with `csprogs_download`, which imports only `clIcaro`.
- No registrations and no import-time statements.
- The `Fresh` and scale flags are written by serverinfo, entity, static and
  scale/lerp code.
- `clStuffTextIsLocal` filters remote `stuffcmd` (untrusted input).
- As built in PR 13: `client/net/parse/{state,entity_ext,stufftext}`. `state`
  holds `clIcaro`. The five `entity_ext` `let`s that serverinfo, the packet
  entities and static entities write are set through `clSet*`. The
  `svc_updatestat` handlers (the stat range 2694-2721) stay for `svc`.
- As built in PR 14: `cl_parse.ts` is gone, split into
  `parse/{message,signon,entities,clientdata,effects,svc,fte_dp}`. The
  serverinfo row is not a file of its own: `clParseServerInfo`, its map wait,
  `svc_version`, `svc_serverinfo` and the precaches call `clFindReader` and
  `clSetProtocol`, and the readers reach every handler, so they sit with the
  dispatch and the readers in `message.ts`, and `signon.ts` keeps the
  keepalives and the `PROTOCOL_ICARO` hello. `clHandlers` stays beside the
  message loop that reads it per command. `clMoveack` moved with
  `svc_moveack` to `clientdata.ts`. `clParseServerMessage` resets it at the
  top of each message through `clSetMoveack(-1)`, one assignment per message.

### `net_main`

| Job | Lines | Exports | Used by |
| --- | --- | --- | --- |
| transports, local driver | 84-215 | `netSetBrowserTransports`, `netSetLocalDriver`, `netIsLocalClientSocket`, `netIsLocalServerSocket`, `NetRoom` | composes, Worker, `server_worker_link`, `cl_parse`, `host_cmd`, `ui/menu` |
| connect state | 216-258 | `netSetQuietConnect`, `netQuietConnect`, `netAbortConnect`, `netSetTransportUnreachable` | `cl_main`, `wire/server` |
| cvars, fake link | 259-578 | none | |
| console commands, slist | 579-791 | `netSlistF`, `setNetTime` | |
| connect, WebSocket fallback | 792-995, 1096-1108 | `netConnect`, `netWebSocketFallbackAvailable` | `cl_main`, `wire/server` |
| lobby, rooms, Turnstile | 996-1095, 1110-1359 | 17, among them `netHostRoom`, `netCreateRoom`, `netQueryRooms`, `netSetTurnstileTokenSource` | `engine_start`, `client_setup`, `csqc/host_cache`, `game-api`, `wire/server` |
| send, receive, close | 1360-1678 | `netGetMessage`, `netSendMessage`, `netSendUnreliableMessage`, `netCanSendMessage`, `netCanSendUnreliableMessage`, `netSendToAll`, `netCheckNewConnections`, `netClose` | client, server, agent |
| init, shutdown, poll | 1679-1834 | `netInit`, `netShutdown`, `netPoll` | `host_frame`, room server |

- No cycle. `netInit` registers 8 cvars, then `slist listen maxplayers port
  net_stats`.
- The lobby block is a clean cut: it reads only the browser transports, the
  driver levels and four URL helpers.
- As built in PR 8: `net/transports` (the first row, the driver levels with a
  setter each for `netInit`, `_netPageParam`, `_netDriverReady`,
  `_netIsWebSocketURL`) came out with `net/rooms` (the lobby row and lines
  1096-1108), because `rooms` can't import `net_main` without a cycle. PR 9
  splits the rest.
- As built in PR 9: `net/fake_link` (lines 259-578, less the
  `net_messagetimeout` and `hostname` lines, which went to `net/driver`),
  `net/commands` (the cvars aside, lines 579-791, and `net_stats`), `net/dial`
  (connect state, connect and fallback) and `net/driver` (send, receive, close,
  init, shutdown, poll).
  `netConnectionDead` went to `net/transports`: `fake_link` and `driver` both
  call it.

### `host_frame`

| Job | Lines | Exports used outside | Used by |
| --- | --- | --- | --- |
| host cvars | 139-195 | `host_timescale`, `host_maxfps`, `sys_ticrate`, `samelevel`, `noexit`, `campaign`, `horde`, `sv_cheats`, `HOST_NETINTERVAL` | `gl_screen`, `room_rules`, room server, `engine_start`, Worker |
| init, config, memory | 207-631 | `hostInit`, `hostClearMemory`, `hostConfigKey`, `hostGameDirs` | apps, headless, `cl_main`, `wire/server` |
| server tick, autosave check | 633-766 | none | |
| frame, Worker frame | 768-1218 | `hostFrame`, `hostWorkerFrame`, `hostSetWorkerTicker`, `hostSetConfigDoneCallback` | apps, headless, `server_worker_link` |
| error, end game, server shutdown | 1219-1417 | `hostError`, `hostEndGame`, `hostShutdownServer`, `hostSetShutdownNoWait` | client (6 files), `temp_entities`, `host_guard`, Worker, room server |
| page hide, config write, shutdown | 1419-1512 | none | |

19 `let`s. Cvar registration starts near line 226. Stage 2 PR 14 removes the
client's imports.

### `ui/draw`

| Job | Lines | Exports used outside | Used by |
| --- | --- | --- | --- |
| canvas and UI scale | 147-305 | `drawGetUIScale`, `drawGetCanvasScale`, `drawSetCanvasScale`, `drawGetVirtualWidth`, `drawGetVirtualHeight` | games' HUDs, `gl_screen`, `ui/menu`, `client_setup`, `csqc` |
| texture mode, externals, init | 307-560 | `DrawVid`, `drawSetExternals`, `drawInit`, `drawBeginFrame` | `client_setup`, `status_bar`, `gl_screen` |
| text | 578-624 | `drawCharacter`, `drawString` | `client_setup`, `gl_screen` |
| pics, fills, clip, console background | 625-1016 | `drawPic`, `drawTransPic`, `drawSubPic`, `drawFill`, `drawFadeScreen`, `drawTileClear`, `drawSetAlpha`, `drawSetClipRect` and 6 more | `client_setup`, `gl_screen`, games' HUDs, `csqc` |
| extended text and shapes | 1018-1375 | `drawGetStringWidth`, `drawPolygonEx`, `drawLineEx`, `drawRotPicEx` and 8 more | `csqc` only |
| pic cache | 1376-1772 | `drawCachePic`, `drawCachePicQC`, `drawPicFromWad`, `drawSetTargetPic`, `glSet2D` and 2 more | `csqc`, `client_setup`, `gl_screen`, `engine_start` |

23 `let`s. 4 commands from line 348. Which `let`s cross jobs isn't mapped; PR 15
starts with that pass. Stage 2 PRs 13 and 14 move `PICFLAG_*` out and cut
`client/`'s imports.

### `ui/gl_screen`

| Job | Lines | Exports used outside | Used by |
| --- | --- | --- | --- |
| cvars, agent and a11y hooks | 101-312 | `scr_conscale`, `scrSetAgentHook`, `scrSetA11yHook` | `client_setup`, agent clock, `engine_start` |
| centre print, console log | 314-550 | `scrCenterPrint`, `conLogCenterPrint`, `conClearLastCenterString` | client, `ui/menu` |
| refdef and zoom | 551-700 | `scrUpdateZoom` | `cl_main` |
| init | 702-798 | `scrInit` | `client_setup` |
| net graph, crosshair, console height | 800-1038 | `scrDrawCrosshair` | `csqc/view` |
| modal prompt | 1039-1176 | `scrModalMessage`, `scrModalYesNoAt`, `scrDrawYesNo`, `scrYesNoHit` | `engine_start`, games, `ui/menu` |
| fps, GPU, clock overlays | 1177-1390 | none | |
| loading plaque | 1391-1429 | `scrBeginLoadingPlaque`, `scrEndLoadingPlaque` | client, games, `ui/menu` |
| screen update | 1430-1579 | `scrUpdateScreen` | games, `client_setup`, agent, dev view |

41 `let`s; one `cvarRegisterVariable` block from line 712. Which `let`s cross
jobs isn't mapped; PR 16 starts with that pass.

As built in PR 16: `ui/screen/` has `cvars`, `view_size`, `center_print`,
`console_height`, `modal`, `crosshair`, `overlays` and `screen`. There is no
`loading` file:
`scrBeginLoadingPlaque` calls `scrUpdateScreen` and writes a `let` that it
reads, so the plaque stays in `screen.ts` rather than make a cycle. `cvars.ts`
is added to keep the old file's one cvar block whole.

### What the old `common/` and `draw/` left behind

The freeze already spread both folders by job. What is still mixed or misnamed:

| File | Problem | Fix |
| --- | --- | --- |
| `sim/engine_defs.ts` | limits and encodings mixed with entity classes; 80 importers | `sim/limits.ts`, `sim/entity_types.ts` |
| `sim/model/image.ts` | image decoding; `ui/` uses it | `fs/image.ts` |
| `net/msg.ts`, `net/msg_io.ts` | one reads, one writes; the names don't say | `net/msg_read.ts`, `net/msg_write.ts` |
| `render/frontend/refresh.ts` | named for `render.h`; holds cvars and `RefDef` | `render/frontend/refdef.ts` |
| `host/engine_init.ts` | `comInit` and the registered-content check | `host/content_check.ts` |
| `console/memory_init.ts` | registers the no-op `flush` command | `console/flush_command.ts` |

`console/args*` and `console/loc*` stay: their importers span every core
folder, and `console/` is as good a home as a new one.

As built in PR 17: the table above, with `sim/entity_types.ts` taking
`EntityCustomSkin`, `EntityState`, `DLight`, `Efrag` and `Entity`, and
`sim/limits.ts` the rest of `engine_defs.ts`, `QuakeParms` and the `LERP_*` and
`EFLAGS_*` bits included.

## Target files

Every new file gets an `// Origin:` header with the sources of the code it
takes. No file re-exports another to keep an old path working.

| From | To |
| --- | --- |
| `server/sv_main.ts` | `server/`: `signon_buffer`, `precache`, `pvs`, `candidates` (with the customizer), `entity_delta`, `entity_send` (entities and players together, so their accumulators stay private), `client_data`, `stats`, `csprogs_send`, `datagram`, `signon`, `client_drop`, `spawn`, `server_init` |
| `server/host_cmd.ts` | `host/commands/`, one realm per file ([table](#realm-of-each-command-module)) |
| `server/host_frame.ts` | `server/server_frame` (tick, `hostWorkerFrame`), `server/autosave` (the autosave check); `host/`: `frame_cvars`, `startup` (init, config, shutdown), `frame`, `abort` (error, end game, server shutdown) |
| `client/net/cl_parse.ts` | `client/net/parse/`: `message` (dispatch), `state`, `serverinfo` (with keepalive), `entities`, `entity_ext`, `clientdata`, `effects` (sound, static, particles), `stufftext`, `svc`, `fte_dp` |
| `net/net_main.ts` | `net/`: `transports`, `fake_link`, `commands`, `dial` (`connect.ts` exists), `rooms`, `driver` (I/O, init, poll) |
| `ui/draw.ts` | `ui/`: `canvas`, `pics`, `text`, `primitives`, `draw_init` |
| `ui/gl_screen.ts` | `ui/screen/`: `screen` (init, update), `center_print`, `console_height`, `view_size`, `loading`, `modal`, `overlays`, `crosshair` |
| `host/server_defs.ts` | `sim/edict_constants` (`MOVETYPE_*`, `FL_*`, `DEAD_*`, `DAMAGE_*`, `EF_QEX_*`, `SPAWNFLAG_*`, `ss_*`), `server/state` (`sv`, `svs`, `Server`, `Client`, protocol limits), `sim/rules_cvars` (`skill`, `deathmatch`, `coop`, `teamplay`, `fraglimit`, `timelimit`) |

### Realm of each command module

Stage 4's PR 4b divides the mixed handlers, and stage 4's PR 4c splits `register` into
a server-realm and a page registrar
([decision 6](#owner-decisions-2026-12-13)). Each file's tag says which realm's
handlers it holds. **Server** is wherever the server runs (the page, the Worker or
a dedicated process), **page** needs the client, and **both** means both
registrars take from the file: the whole of it or, where 4b divided its handlers,
each its own halves. The tags come from reading each
handler's forwarding and `cls` or `sv` use; check them again in this doc's PR 7.

Stage 4's PR 4c moves the server-tagged files, and the server halves of the
divided ones, on from `host/commands/` to `server/commands/`. They move twice,
which is deliberate: until 4b divided their handlers they reached into `host/`,
which `server/` may not import. The other files tagged both go to a folder both
realms may import, which 4c settles.

| File | Tag | Commands and helpers |
| --- | --- | --- |
| `register` | both | `hostInitCommands`; stage 4 splits it |
| `deps` | both | `hostCmdDeps`: the host's shutdown calls, apart so no command file imports `register` |
| `permissions` | server | cheat rights, guest check |
| `chat` | both | flood control, `say`, `say_team`, `tell` |
| `client` | both | `name`, `color`, `rate`, `ping`, `kick`, `pause`, `status` |
| `cheats` | both | `god`, `notarget`, `fly`, `noclip`, `setpos`, `kill`, `enablecsqc`, `disablecsqc` |
| `level` | both | `map`, `changelevel`, `restart` |
| `save` | both | `save`, `load`, the server's autosave write |
| `signon` | server | `prespawn`, `spawn`, `begin` |
| `local_view` | page | `cls`/`cl` wrappers, the spawn-in-Worker hand-off (helpers only) |
| `connect_commands` | page | `reconnect`, `connect` |
| `save_page` | page | the autosave request and notice, the continue offer |
| `game_switch` | page | `game`, `gamedir` |
| `model_viewer` | both | `viewmodel` and the other `view*`, `vibrate` |
| `console_info` | both | `maps`, `mods`, `games`, `randmap`, `path`, `mapname`, `version`, `quit` |
| `demo_loop` | both | `startdemos`, `demos`, `stopdemo` (each has a dedicated branch) |

Since stage 4's PR 4b, `chat`, `client`, `cheats`, `level` and `save` are tagged
both: each holds page halves and server halves, which PR 4c parts.

Checked in PR 7: the tags held, and these handlers, then tagged server, also read
the page, for stage 4's PR 4b: `pause` (the demo pause), `status` and `ping`
(`cls.netcon`), `map` (`cl.levelname`), and `load` (calls `hostReconnectF`).

The saved autosave's name and time stay in `save`, which exports a reset for
`save_page` ([rule 2](#split-rules)). The page's record of the map it autosaved
is `save_page`'s.

A file move can't separate the two halves inside one function, so stage 4's PR 4b
edits these: `name`, `color`, `rate` (set the page's cvar, then forward), `map`,
`changelevel`, `restart`, `load` (hand off to the Worker), the `view*` commands
(server edicts and the client's models) and every server handler that opens with
`cmdForwardToServer()`.

### Split rules

1. **One registrar per module.** `svInit`, `hostInitCommands`, `netInit`,
   `drawInit` and `scrInit` stay whole and list their handlers in today's
   order. No per-file register functions. Stage 4 relaxes this for
   `hostInitCommands`, which it splits by realm.
2. **State lives with its writers.** An importer can't assign an exported
   `let`. Keep the writers together, or export a function from the owner
   (`svInvalidateCandidates`). Add no calls inside per-entity loops and no
   allocations in frame paths.
3. **No new import-time statements.** A statement runs only if something
   imports its file. Stage 2 removes the wiring ones; keep it that way.
4. **No new cycle.** Evaluation order changes with the files, so a cycle can
   now hit a temporal dead zone.
5. **Move, don't rewrite.** Function bodies don't change, apart from rule 2 and the
   injected reads in [the table below](#host-imports-from-below).
   Review with `git diff --color-moved=dimmed-zebra`.
6. **`clStuffTextIsLocal` moves whole**, with its tests.

## `host/` imports from below

`sim/`, `vm/`, `game-api/` and `server/` stop importing `host/`. Stage 2 removes
every `serverContext` import (its PRs 10 and 11) with records that the reading
module owns, so none of them is in `host/`. The rest:

| Importer | Symbols | Fix | PR |
| --- | --- | --- | --- |
| `vm/`, `server/` | `server_defs` constants | `sim/edict_constants` | 3 |
| `server/` | `server_defs` state | `server/state` | 4 |
| `server/`, `ui/`, `games/` | `server_defs` rule cvars | `sim/rules_cvars` | 4 |
| `sim/model/alias` | `gameClientState` | a loader record in `sim/model/`, filled by compose | 2 |
| `vm/edict` | `localServerCommand` (not in stage 2's plan) | a member of stage 2's `edict` deps record | 2 |
| `server/sv_main` | `ca_dedicated`, `clientHostState` (line 2850) | `dedicated()` in `sv_main`'s record. Stage 4 lists this read under the frame split; PR 2 does it | 2 |
| `server/player` | `localClient` | a member of `player`'s record | 2 |
| `server/{sv_main,sv_phys,player}` | `hostTiming` | `sim/frame_clock.ts`; `client/` reads it too | 5 |
| `server/{sv_main,player}`, `host_cmd`, both `games/*/game` | `hostState.svPlayer` | its own export in `server/state`, not a field of `sv`, which `svClearServer` resets; the rest of `hostState` stays | 5 |
| `game-api/game_module` | type `AgentGame` | move the interface to `game-api/` | 5 |
| `server/server_frame`, `server/autosave` | `localClient`, the autosave check | members of their records, filled in `src/wire/`. The check is injected although it sits in `server/`: it is a caller's extra, which the Worker runs and a dedicated room doesn't | 6 |
| `server/server_frame` | `HostError`, `HostEndGame` | `util/host_error.ts` | 5 |
| `server/host_frame`, `server/host_cmd` | `client_port`, `local_server`, `local_player`, `game_client`, `engine_init` | the rest of the two files moves to `host/` | 6, 7 |

**`sv` and the client.** `client/cl_main` (lines 223, 782) and
`client/predict/cl_pred` (`clServerInStep`, line 1984; the read is on line 1986)
read `sv.active`. Once `sv` is in
`server/`, that breaks stage 2's `client: ["server", ...]` row. It is not
`localServer().active`, which is also true for a server in a Worker. PR 2 adds
`serverInThread: () => sv.active` to stage 2's `clientHostCalls` record
(`src/client/host_calls.ts`, filled by `wireClientCalls`), which keeps the value
identical; `cl_pred` reads it there too. Stage 4 deletes
the member with the in-thread server.

## Navigation

| File | Job |
| --- | --- |
| `fs/nav/kex_nav.ts` | parses the rerelease's binary `.nav` |
| `server/nav_graph.ts` | loads that per map, matches its edicts, nearest-node query |
| `apps/headless/agent/walk_grid.ts` | generates its own graph from the BSP, A* |

- The data types, inputs and nearest-node rules differ (cell rounding, scoring,
  boundary, ties, visibility check). Merging them changes agent paths.
- [rerelease-bots-nav](rerelease-bots-nav.md) says the agent's graph stays
  separate.
- The server's `navNearestNode` has no production caller yet.

So stage 3 keeps three files and renames the server's `navNearestNode` to
`navNearestEdictNode`, so one name has one meaning. A shared query is **B1**, a
behaviour PR outside this sequence: one nearest-node rule over a common graph
interface. Its gate is the content sweep, netplay baseline, smoke,
`tests/server/nav_graph_test.ts`, `tests/fs/nav/kex_nav_test.ts` and the agent's
`walk_grid`, `agent_goto` and `ascii_map` tests. `tools/bench/nav_bench.js`
checks the built graph only, not query results. Open B1 only when bots need a
server query ([decision 2](#owner-decisions-2026-12-13)).

## `STEPSIZE`

Four definitions, all 18: `sim/pmove.ts`, `sim/nq_phys.ts`,
`server/monster_move.ts` and `apps/headless/agent/walk_grid.ts`.
`agent/ascii_map.ts` has `MAP_STEP`, the same value. One export goes in
`sim/limits.ts`, and the `DUPLICATE_GLOBALS`
row for it in `tools/layer_graph.js` is deleted.

## Rule cvars

The HUD and menus read `skill`, `teamplay` and `coop`, so the rule cvars go in
`sim/rules_cvars.ts` and `ui/` never imports `server/`
([decision 4](#owner-decisions-2026-12-13)). Registration stays where it is.

- Stage 7 reads `max_edicts` on a page that runs no server. The same rule
  applies: its declaration moves from `server/` to `sim/`, and `svInit` still
  registers it.
- `games/` is not fully free of `server/`: the two game modules import
  `server/builtins/pr_cmds` today, and PR 5 adds `svPlayer` from
  `server/state` to them. Both are server-side game hooks.

`host/` is the page's realm, so PR 6 also sends the `host_frame` cvars that a
server reads to `sim/rules_cvars`: `sys_ticrate`, `samelevel`, `noexit`,
`campaign`, `horde` and `sv_cheats` (room server, game rules), `host_maxfps`
(the Worker's tick), `sv_autosave` and `sv_autosave_interval` (the autosave
check) and `serverprofile` (stage 4 keeps it as a Worker extra).
`HOST_NETINTERVAL` goes to `sim/frame_clock`. `host_timescale`, `host_framerate`
and `host_speeds` stay in `host/frame_cvars`: no server tick reads them, only
`hostFrame`, the HUD, the menus and the agent clock, and the page applies them
before it posts `tick`. Registration stays in `hostInit`, in
today's order.

`host/startup` and `host/abort` still hold server halves (the room server calls
`hostShutdownServer`). Stage 4's PR 12a moves those to `server/`.

## Provisional names

The layout freeze marked 14 names provisional. All end here.

| Today | Verdict | Name |
| --- | --- | --- |
| `server/sv_main` | split | see [target files](#target-files) |
| `server/host_cmd` | split | `host/commands/` |
| `server/host_frame` | split | `host/`, `server/server_frame` |
| `client/net/cl_parse` | split | `client/net/parse/` |
| `net/net_main` | split | `net/` |
| `ui/gl_screen` | split | `ui/screen/` |
| `client/cl_main` | rename | `client/connection` |
| `client/csqc/cl_csqc` | rename | `client/csqc/program` |
| `client/predict/cl_pred` | rename | `client/predict/prediction` |
| `platform/browser/in_web` | rename | `platform/browser/web_input` |
| `render/gl_rmain` | rename | `render/scene_passes` |
| `server/builtins/pr_cmds` | rename | `server/builtins/server_builtins` |
| `server/sv_phys` | rename | `server/physics` |
| `vm/pr_builtins` | rename | `vm/builtins/core` |

The eight renamed files are large, but the plan doesn't ask to split them, and
stages 4 and 5 reshape several. Function prefixes (`cl`, `sv`, `scr`) stay.

As built in PR 18: the eight files have their names above, their test files
took the mirror names, and the server's query is `navNearestEdictNode`.
`platform/ports/in_web_port.ts` and `layer_graph.js`'s `IN_WEB` constant keep their names.

## Moves and renames

- `host/error.ts` becomes `util/host_error.ts` in PR 5: `server_frame` catches
  `HostError` and `HostEndGame`, and `server/` loses `host/` at PR 7.
- A move or split PR opens only while no other PR touches `src/`. So the
  sequence is serial, and no `src/` PR from another track is open beside one.
- One PR per source module or group of renames. Importers, tests, `tools/`
  (including string paths such as `load("src/host/server_defs.ts")`) and docs
  are repointed in the same PR.
- Two commits: the move (`git mv`, or the new files), then the specifier and
  comment rewrites. No reformatting or other edits in either.
- **Tests.** A split PR only repoints its tests. A test-only PR follows that
  moves whole `Deno.test` blocks into mirror files
  (`tests/<folder>/<module>_test.ts`), with shared setup in `tests/support/`.
  The count stays the same. It touches no `src/`.
- Update `docs/wiki/codebase.md`, `tools/dev/README.md` and the `@see` lookup
  examples where they name a moved file.
- Repoint `docs/design/` too. The stage 4 to 7 designs and others cite these
  files by path and line, among them `sv_phys`, `cl_pred` and `pr_cmds`
  (renamed by PR 18) and `host_cmd` (split by PR 7).

## Keeping blame

- **Renames:** git follows them. Add the rewrite commit's SHA to
  `.git-blame-ignore-revs` in a third commit of the same PR. Merge commits keep
  the SHA.
- **Splits:** lines cross files, so `.git-blame-ignore-revs` can't help. Keep
  each split in one commit with no reformatting, and read history with
  `git blame -C -C <file>`. GitHub's blame view won't follow moved lines.

## How `deno task layers` changes

- PR 1 deletes the `STEPSIZE` row of `DUPLICATE_GLOBALS`.
- PR 5 adds `host` to the `ABOVE` rows for `sim`, `vm` and `game-api`.
- PR 7 adds `host` to the `server` row, once `host_frame` and `host_cmd` are
  gone from it.
- Every PR updates rows that name a moved file (`LAYERS`, `DUPLICATE_GLOBALS`).
- New folders (`host/commands/`, `client/net/parse/`, `ui/screen/`) take their
  parent's layer, so no `DIR_LAYERS` row is needed.
- Two of the three reported cycles go (PRs 10 and 13).

Type-only imports are not checked, so `console/` and `vm/` may keep
`import type { Client }` and `Server` from `server/state`.

## PR sequence

Serial. **PRs 2 onward wait for stage 2 PR 16.** PR 1 may run
earlier, but never beside one of stage 2's Move PRs (6 and 13). Stage 2's remaining PRs edit
`sv_main`, `host_cmd`, `host_frame`, `net_main`, `cl_parse` and `server_defs`,
and PR 11 deletes `services.ts`.

| PR | Change | Extra proof |
| --- | --- | --- |
| 1 | One `STEPSIZE`. May run before stage 2 ends, between its PRs | benches |
| 2 | Inject the five remaining upward reads ([table](#host-imports-from-below)) | snapshot lines added, smoke |
| 3 | **Move:** `server_defs` constants to `sim/edict_constants` | benches, snapshot |
| 4 | **Move:** `server_defs` state to `server/`, rule cvars to `sim/`; delete it | benches, room tools, dev tools tests, smoke |
| 5 | **Move:** `frame_clock`, `svPlayer`, `AgentGame`, `host/error` to `util/host_error`; `sim`, `vm`, `game-api` rows | benches |
| 6 | **Split:** `host_frame` into `host/`, `server/server_frame` and `server/autosave`, injecting `localClient` and the autosave check; its server cvars to `sim/rules_cvars` | snapshot lines added, benches, room tools, registration order, smoke |
| 7 | **Split:** `host_cmd` into `host/commands/`; `server` row | registration order ([gate](#gate)), smoke |
| 8 | **Split:** `net/rooms` out of `net_main` | `net_main_test`, smoke |
| 9 | **Split:** the rest of `net_main` | `deno task netplay`, room tools, registration order, smoke |
| 10 | **Split:** `sv_main` leaves (`signon_buffer`, `precache`, `pvs`, `candidates`); breaks the `csqc` cycle | benches |
| 11 | **Split:** `sv_main` send side | benches, `deno task netplay` |
| 12 | **Split:** the rest of `sv_main` | benches, room tools, registration order |
| 13 | **Split:** `cl_parse` leaves (`state`, `entity_ext`, `stufftext`); breaks its cycle | stufftext trust tests |
| 14 | **Split:** the rest of `cl_parse` | net bench, smoke |
| 15 | **Split:** `ui/draw` | smoke, a CSQC program, registration order |
| 16 | **Split:** `ui/gl_screen` | smoke, registration order |
| 17 | **Move:** the old `common/` and `draw/` leftovers | benches, smoke |
| 18 | **Move:** the eight provisional renames and `navNearestEdictNode` | benches, snapshot, smoke |
| 19 | Docs: wiki pages and this note's status | |

Test-only PRs follow 7, 9, 12, 14 and 16. PRs 6 to 16 follow PR 5. Among
them, only 7 after 6 and the order within a module matter, so the rest can be
reordered if a conflict calls for it.

## Risks

- **The tests miss wiring.** A dropped injection falls back to a default. PR 2
  is checked by the wiring snapshot and smoke.
- **Module evaluation order.** Splitting changes it. Cvar and command order is
  safe only while the registrars stay whole.
- **String paths.** Many tests and tools load a target with `await import` or
  `load(...)`, and `deno check` doesn't cover the `.js` ones; 82 files name
  `server_defs`. Grep for every old path.
- **Hot paths.** Accumulators and parse flags must not gain calls per entity.
- **Stage 4 overlap.** [Stage 4](stage-4-separate-realms.md) adopts
  `serverInThread` and deletes it in its PR 11.
- **Stage 5 overlap.** It removes most protocol readers from `client/net/parse/`
  and unifies `pmove`. The split keeps NetQuake and Fitz code in their own
  functions so deletion stays easy.
- **Long serial queue.** 19 PRs, each blocking other `src/` work while open.
  Open one only when it can be reviewed and merged promptly.

## Left out

Other modules over 900 lines, which the plan doesn't name: `fx/particle_script`,
`platform/browser/{touch/touch,net/webrtc,net/webtransport}`, `sim/pmove`,
`render/{materials,mesh}`, `server/world`, `fs/virtual_fs`,
`vm/edict`, `games/quake/status_bar`, `audio/output` and the headless agent.

## Owner decisions (2026-12-13)

1. **`host_frame` and `host_cmd` move to `host/`**, rather than staying in
   `server/` with everything they read from six `host/` modules injected.
2. **The nav files are not merged.** One function is renamed, and B1 waits until
   bots need a server query.
3. **The eight unsplit provisional files are renamed now**, with the names under
   [provisional names](#provisional-names).
4. **The rule cvars go in `sim/`**, so the page's `ui/` and `games/` don't
   import `server/` for them. Stage 7's page-side `max_edicts` follows.
5. **The server tick goes straight to `server/server_frame.ts`**, with
   `localClient` and the autosave check injected, so stage 4 doesn't move it
   again.
6. **Stage 4 splits the command registrar by realm** in its own PRs (4b, 4c). Stage 3
   keeps one registrar and leaves one realm per file.
