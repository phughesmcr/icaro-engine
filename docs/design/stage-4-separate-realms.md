# Stage 4: separate realms

Draft, 2026-12-13, against `dev` at `16b1095`. The inventory and PR plan for
stage 4 of the [migration plan](structure-migration-plan.md), with the [owner's
decisions](#owner-decisions), which carries out decision 3 of the [structure
review](structure-review-2026-12.md): client and server never share a JS realm.
No code moves with this note.

It starts from stage 2's end state ([stage-2-wiring](stage-2-wiring.md):
`services.ts` gone, records filled by compose, `client/` not importing
`server/`) and runs after [stage
3](structure-migration-plan.md#stage-3-split-god-modules-mechanical)'s splits,
as its design ([#1146](https://github.com/phughesmcr/icaro-engine/pull/1146),
followed here at `aeb81cb`) draws them: the server tick in
`server/server_frame.ts`, `sv_main` and the rest of the server in `server/`,
rule cvars in `sim/rules_cvars`, and the other host code in `host/`, the page's
realm. Modules are named by job where stage 3 may move them. Line numbers are at
`16b1095`.

## In short

- **The Worker already runs single player** and is the default
  ([server-worker](server-worker.md), `host_serverworker 1`). Stage 4 removes
  the second path, the server on the page's thread, and everything that still
  needs it.
- **What still needs it:** the agent harness's server state, the dev functions,
  the content sweep, 32 test files and the fallback for a Worker that fails to
  start.
- **The gates barely see the Worker.** `deno task netplay` drives only the
  dedicated room, and the content sweep forces `serverworker=0`. The tools move
  first, the in-thread server goes last.
- **Lockstep needs two new messages** on the link: an awaited one-tick `step`
  and a `probe` request with a reply.
- **There is no in-process twin of the server.** `sv`, cvars, the command
  buffer and `qcvm` are module globals ([codebase](../wiki/codebase.md)), so a
  second realm means a second Worker.

## End state

| Realm | Loads | Owns |
| --- | --- | --- |
| Page (and headless client) | client, render, audio, ui, CSQC | `cl`, `cls`, the server status record, `config.cfg`, storage |
| Server Worker | server, sim, vm, game | `sv`, `svs`, edicts, the server frame |
| Dedicated room | the same server code | the same, over WebSocket and WebRTC |

The two ends share one port: game messages (the `message_port` driver) and
control messages (`server_worker_protocol.ts`).

The page keeps `localServer()`. In Worker mode it is already a status record
that only `status` messages fill, not a read of server state. Its default view,
which reads this thread's `sv`/`svs` (`src/host/local_server.ts`), stays after
PR 11 for the server realms (the Worker's and a room's `Host_Error` and map
name read it). A page has no server behind it, so with no Worker it reads as an
idle single-player host.

## Inventory: the client reading server state

These already ask `localServer()` and need no change [code]:

| File (under `src/`) | Lines |
| --- | --- |
| `client/connection.ts` | 402, 435, 778, 1801, 1957 |
| `client/predict/prediction.ts` | 1985 |
| `client/net/parse/signon.ts` | 39 |
| `client/net/parse/stufftext.ts` | 38 |
| `client/csqc/program.ts` | 1101 |
| `ui/menu/gameoptions.ts` | 126, 129, 260, 261, 398, 400, 645 (`:235` calls `localServerLink()`) |
| `ui/menu/main.ts` | 62, 75 |
| `ui/menu/save.ts` | 90, 96 |
| `ui/menu/advanced.ts`, `dispatch.ts`, `maps.ts`, `quit.ts` | 93, 117, 573, 94 |
| `games/icaro/menu.ts` | 133 |
| `platform/browser/net/rtc_lobby.ts` (through `netPort.getServer()`) | 511, 548, 584 |

The rest [code]:

| Where | Reads | Becomes |
| --- | --- | --- |
| `src/client/connection.ts:222` | `sv.active`: keep the shared model cache | always clear |
| `connection.ts:781` | `sv.active`: no lerp with the server in the frame | always lerp |
| `src/client/predict/prediction.ts:1984` `clServerInStep` | `active && (sv.active \|\| maxClients === 1)` | `active && maxClients === 1` |
| `src/client/view/view.ts:380` (`hostState.noclipAnglehack`); `src/platform/browser/web_input.ts:2449` (`inputPort.noclipAngleHack()`, which `view.ts:1182` fills from the same field) | a flag the server writes | a `status` field; the Worker doesn't send it today |
| `src/sim/model/bsp_external.ts:326` `isServerWorld` | `bspExternalDeps.sv.name`: external `.vis` | `localServer().name`; a page in Worker mode never applies it today |
| `src/render/debug_view.ts:319` (`r_showbboxes`) | edicts, models, fat PVS through `DebugServerView` | a `boxes` message (`src/host/debug_boxes.ts`) |
| `viewmodel`, `viewframe`, `viewnext`, `viewprev` (`src/host/commands/model_viewer.ts`) | server edicts and the client's model list | forwarded, with the model swap on the page; "No viewthing on map" today |
| `src/host/commands/demo_loop.ts` (`startdemos`) | `sv.active` | `localServer().active` |
| `src/platform/browser/host_hidden.ts:386` | `svs.clients` | the Worker's `tell`, already wired; the in-thread branch goes |
| `src/net/loopback.ts:66`, `net/driver.ts` server roles | `sv`, `svs` | stay with the server realm; the page uses the MessagePort driver |
| `apps/web/src/engine_start.ts:532` `window.sv` | read by `tools/browser/smoke.js` | expose `localServer()` |
| `apps/headless/agent/*` (bundled into the page) | edicts, `server/world.ts` | [probes](#lockstep-probes-and-the-agent-harness) |
| `src/client/csqc/program.ts:1732` `csqcCanCall` | `qcvm === svQcvm`, the VM module both realms load | works as it is; a naming matter |
| `src/server/client_drop.ts` (`svSendReconnect`) | `clientHostState.host`, to `reconnect` the local client | goes with the frame split; the Worker has no `ClientHost` |

The other client-to-server imports (`hostError`, `hostEndGame`,
`hostClearMemory`, command helpers in the menus) are layering, which stage 2's
PRs 14–15 and stage 3 handle.

**Stage 3 overlap.** Once `sv` is in `server/`, the `sv.active` reads in
`connection` and `prediction` would break stage 2's `client` row, so stage 3 adds
`serverInThread` (exactly `sv.active`) to stage 2's `ClientHostCalls` record.
PR 11 deleted it with the in-thread server.

The reverse direction needs no new messages: the server asks `localClient()`,
which the Worker fills from each `tick`. `ClientHost` calls in the server's
frame go with stage 3's frame split, and those in the commands when PRs 4b and 4c
part the server's handlers and registrar from the page's.

### Game modules on the page

The page loads both games' server halves [code]:
`apps/web/src/engine_start.ts:28` imports `games/client_registry.ts`, which
imports `games/registry.ts`, which statically imports `games/quake/game.ts` and
`games/icaro/game.ts`. Those import `server/builtins/server_builtins` and
`hostCheatAllowed` from `server/commands/permissions`, and stage 3's PR 5 adds `svPlayer`
from `server/state`.

The page reads little of a `GameModule`: its `name`, `defaultCfg`, `progs` (the
host's `prInit`) and `initCommands` (the `give` command). PR 12b splits it
([decision 13](#owner-decisions)):

- a **manifest** (`games/<game>/manifest.ts`) both realms load: name, protocol
  id, `default.cfg`, the header CRC and the page's half of the game's commands;
- a **server module** (`games/<game>/game.ts`) that only the Worker and the
  room server load: builtins, the server's command handlers, room rules, assets
  the server reads and everything else that imports `server/`.

`games/client_registry.ts` stops importing `games/registry.ts`: the page
chooses among manifests, from `-game`'s `icaro-module.txt` as now. CSQC has its
own builtins, so the page should need no more of `progs` than the
`pr_checkextension` cvar [inferred]; PR 12b confirms it.

As built (PR 12b's split): the page reads two things of `progs`, both now in
the manifest's `progs`. CSQC's loader sorts a `csprogs.dat` by the header CRC
(`prLoadClientProgs` reads `prProfile.headerCrc`), and `clLoadCSProgs` reads
`pr_checkextension`. The server module's `progs` spreads the manifest's and adds
the builtins. The page's `prInit` takes both from the manifest
(`pageGame`, `src/host/page_server.ts`), which adds no builtins. The
manifest's half of the commands is their names (`GameManifest.commands`,
Quake's `give`). Both registrars add each one where `give` was, with
`svAddGameCommands`: the console's is forwarded, and a client's runs the server
module's handler (`GameModule.commands`), as before. Registration order is
unchanged in every realm. With `registerGame` (stage 6 item 7),
`registry.ts` holds no table and imports no game: `client_registry.ts` registers
each game's client half, so the page and the headless host load no server
module, and `server_games.ts` registers the server halves for the dedicated
server and the Worker.

**Stage 6 builds on this.** Its [contract](stage-6-contracts.md#games) has
`RegisteredGame.module: GameModule` beside `client: ClientGame | null`. After PR
12b that member is two: `manifest`, and `server`, null on the page as `client`
is null on a dedicated server. `registerGame` and `chooseGame` go by
`manifest.name`, `GameChoice` keeps its shape, and stage 7's `install` belongs
to the server module. PR 12b makes that edit to the stage 6 note, so stage 6
adds registration and doesn't split the games again.

### What the page graph still reaches

A walk of the imports from `apps/web/src/main.ts` and `engine_start.ts` (type
imports skipped) finds these files outside `server/` importing it today, and
PR 12b's graph check needs all of them gone:

(Listed before stage 3's PRs 6 and 7. `host_frame` is now split over `host/`,
`server/server_frame` and `server/autosave`, and `host_cmd` is
`host/commands/`, whose server-tagged files PR 4c moves to `server/`.)

| Importers | Imports | Removed by |
| --- | --- | --- |
| `engine_start`, `host_guard`, `gl_screen`, `server_worker_link`, `wire/server`, `games/shared/*`, agent `clock` | `host_frame` | stage 3 moves it to `host/`; PR 12a cuts what `host/` then imports from `server/` |
| `engine_start`, `ui/menu/maps`, `wire/client` | `host_cmd` | stage 3 and PR 4c |
| `wire/server`, which the page's `compose.ts` imports statically | `builtins/server_builtins`, `builtins/particles`, `host_cmd`, `monster_move`, `player`, `sv_main`, `world` | PR 12b |
| `wire/client_calls`, which `wire/client` imports statically | `host_frame`, `world`, `physics`: what fills `clientHostCalls` and `csqcWorldCalls` | stage 3 and PR 12 |
| agent `ascii_map`, `macros`, `text`, `walk_grid` | `world` | PR 7 |
| `games/quake/game`, `games/icaro/game` | `builtins/server_builtins`, `host_cmd` | PR 12b |

Stage 3 puts the host's startup and shutdown in `host/`, and both call the
server (`svInit`, dropping the clients), which the Worker needs and the page
doesn't. So PR 12a moves those server halves to `server/`, where the Worker and
the room server call them.

As built (12a): the halves are in `server/host.ts` (`svHostInit`,
`svAllocClients`, `svShutdownServer`), and `host/` reaches them through
`host/server_port.ts`'s `hostServerState.server`, which `wireServerCalls`
fills (on a page, with `pageServer`, below). It carries the
server's command registrar too. `nameArg`, `rateArg` and `colorArg`, which
both realms' commands read, are `console/player_args.ts`.

As built (the page's drop): the page and the headless host call `wirePagePorts`
(`src/wire/page.ts`), which imports nothing from `server/`; what both kinds of
realm need is `src/wire/host.ts`. In the server half's place is
`host/page_server.ts`: it registers the server's cvars (declared in
`sim/server_cvars.ts`, with the sounds from the manifest's `physicsSounds`) and
its commands, which go to the Worker. The command and cvar lists are unchanged
in both realms. Unlike row 12b, the headless host takes the page's wiring too,
as a page's stand-in. The page's import graph reaches no `server/` file and no
game's server module (`apps/web/tests/page_graph_test.js`); the agent's
`state_hash.ts` and `server_truth.ts`, which read `server/state`, are loaded
only by the agent's server Worker entry, so `agentStateHashNow` is the one state
hash a page or headless host asks for.
The `view*` commands' server half is
`server/commands/viewthing.ts` (`svViewthingFrame`).

As built (13): the folder row is in `tools/layer_graph.js`'s `ABOVE`. It holds
static imports; `host/`'s row holds type imports too (`ABOVE_TYPES`). What
`host/` and the server pass each other is typed in `src/sim/saved_game.ts`.

## Tick paths

One function steps a server, `serverFrame` (`src/server/server_frame.ts`), for
every host. Each caller keeps its own clock and its extras (autosave and
`serverprofile` on a page or in a Worker; heartbeat, idle exit and timing log
in the room), and runs its command buffer and polls the net first:

| Caller | Clock |
| --- | --- |
| Server Worker, single player (`hostWorkerFrame`) | the page's `tick` |
| Server Worker, room (the same) | `roomTicksDue` (`src/server/room_clock.ts`) |
| Dedicated room (`apps/room-server/game_server.ts`) | `sys_ticrate`, `roomTicksDue` |

It follows the C's rule on pause: a paused world stands still.

`tools/bench` keeps calling `svPhysics` directly, so checksums don't move.

## Lockstep, probes and the agent harness

### Stepping

`agentTic` (`apps/headless/agent/clock.ts:191`) calls `hostFrame`
synchronously, and the link merges frame time until the last `tock`
(`src/host/server_worker_link.ts:292`), so N page frames are not N server
ticks.

Lockstep gets its own path. The page's client frame is split in two around the
server:

1. input, command buffer, send the move;
2. `await link.step(frametime)`: post `tick`, resolve on its `tock`;
3. read the server's messages, render, audio.

The Worker posts its messages before `tock` on the same port, so step 3 reads
this tick's reply. Order and observation timing match in-thread lockstep, and
nothing lags by a tick. Real-time play keeps posting at the end of the frame.

`step` is on the page's Worker handle (`server_worker_link.ts`), and
`host/frame.ts` `hostFrameStep` is the split frame. `agentTic` becomes async. Its callers (`clock.ts`, `observe.ts`, `macros.ts`,
`reinforcement.ts`) are already in async functions, so the change is an `await`
each, plus any synchronous truth read they expose.

### Probes

Server state is reached by request and reply:

```ts
{ type: "probe", id, name, args } // page to Worker
{ type: "probed", id, result }    // or error
```

A probe is a named function registered in the server realm. Results are plain
data. Probes replace direct reads: truth observations, the state hash,
walk-grid and route planning, line-of-sight and movement traces, edict
queries, view set and freeze. `goto` and `attack` ask for one batch per tic.

Nothing the game or the servers run may import `apps/headless/dev/`, so probes
are registered by extra Worker entries, not by `server_worker.ts`. The agent
entry ships, so it joins `server_worker` in `CLIENT_WORKER_ASSETS`
(`tools/client-build/bundle.js`); the dev entry stays out of the build.

| Entry | Adds | Used by |
| --- | --- | --- |
| `server_worker.ts` | nothing | players |
| an agent entry in `apps/headless/agent/` | agent probes | `?agent`, headless agent sessions, MCP |
| a dev entry in `apps/headless/dev/` (PR 8, with the first dev probes) | dev probes and writes | dev sessions, the content sweep, tests; never built into the client |

The harness reads each edict as a plain record (`agent/server_truth.ts`)
through the `edicts` probe after each tic. A realtime `observe` reads the last
refresh's records.

A level change takes one more tic with a Worker: the client connects in the
frame after the server's reply.

`?agent` then stops forcing the server onto the page. Probes work only with a
local server, as `truth` does today.

## Callers that rely on the in-thread server

| Caller | Today | Moves to |
| --- | --- | --- |
| Headless host (`apps/headless/host.ts`) | in thread; `serverWorker: true` starts the real Worker under Deno | the Worker, only for a caller that asks for a local server; a remote-only client (netplay) starts none |
| Agent API and MCP (`apps/headless/agent/`, `agent_mcp.ts`) | reads `sv` and edicts | `step` and probes |
| Dev sessions (`apps/headless/dev/`, `tools/dev` headless backend) | in-thread lockstep | the dev entry |
| `tools/dev` browser backend | adds `?serverworker=0` | the dev entry |
| Content sweep (`dev-run`, `dev-tour`) | through those backends | the same |
| Smoke (`tools/browser/smoke.js`) | already the Worker; reads `window.sv.active` | reads the status record |
| Netplay, room tools | dedicated room | unchanged |
| `tools/bench` | server only, no client | unchanged |
| `tools/agent/nav_build.js` | `walk_grid.ts` over `sv.world` | a server-only realm |

### Tests

32 test files run a client and a server in one realm; 2 more already use the
Worker (`apps/web/tests/server_worker*_test.js`). Find all 34 with
`rg -l 'headlessMap\(|mcp_session|dev_open' tests apps -g '*_test.*'`. The proposed
disposition, confirmed file by file in its PR:

| Files | Disposition |
| --- | --- |
| 8 agent and MCP tests, 2 dev tests (`apps/headless/tests/agent*`, `dev/`) | follow the harness onto probes |
| `tests/client/csqc` (8), `tests/client/net` (2), `console_commands`, `stub_client_game`, `apps/headless/tests` (3), `tests/games/icaro/icaro_game` | headless client and Worker; `sv` asserts and edict setup become probes. 12 of `icaro_game`'s 13 tests are the client's (menus, HUD, CSQC, the agent, config), so it goes with PR 10. |
| `tests/server/{antilag,custom_stats,player,max_msglen}`, `tests/host/commands/level` (the missing map), `tests/platform/browser/autosave` | server-only realm: no client, a peer from `tests/support/net_driver.ts` |

Server-only tests (`sv_main`, `physics`, `host/commands/` and so on) stay as they
are. A Worker boot mounts the paks again for each file; its cost in CI time is
[unmeasured], and PR 6 measures it.

## Features

| Feature | How it keeps working |
| --- | --- |
| Save, load | Already: `save` forwards, the Worker posts `storage`; `load` reads on the page and sends the text with `spawn`. |
| Autosave | Already asynchronous: `pagehide` may not get the answer, so a closed page keeps the last periodic or `hidden` one. Unchanged then; since, the event records that save, so Continue offers it ([server-worker](server-worker.md#save-and-load)). |
| `map`, `changelevel`, `restart` | Already forwarded; a missing map is fetched through `fetch`/`fetched`. |
| Pause | `pause` goes as `clc_stringcmd`; the menu pause rides on `tick` as `inGame`, one tick late. |
| Demos | Client only. `record <name> <map>` starts the map in the Worker and the page records; `server_worker_test.js` records and plays one back. Old protocols are playback only; recording stays ([decision 8](#owner-decisions)). |
| Console | Server commands forward (`map`, `load`, `save`, `maxplayers`, `edicts`, ...), the rest go as `clc_stringcmd`, cvars mirror both ways. The `viewmodel` family needs the fix above. |
| `game`, `-game`, mission packs | The web switcher reloads the page, so both realms start fresh from `argv` and the mount list in `init`; hipnotic and rogue globals need no reset. A headless process still runs one game. |
| CSQC | The page has only the CSQC VM, and `vm/` loads in both realms. Its world is already per VM (`sim/world_state.ts`, the [CSQC design](csqc-full-design.md)'s PR 5), and stage 2 injects the functions as `CsqcWorld`; PR 12 takes them from `sim/`. |
| Agent harness | `step` and probes; client-side observation and input don't change. |
| Dev functions, cheats | Cheats are server commands and work today. Dev writes become probes, so the Worker-mode refusal (`apps/headless/dev/guard.ts`) goes. |
| `r_showbboxes` | While nonzero, the Worker posts the fields `DebugServerView` reads once per tick, in transferred buffers that come back (Golden Rule #4). [Stage 6](stage-6-contracts.md) draws them. |
| WebRTC host | Already relayed: the page keeps the peers, the Worker runs the protocol. |
| `host_timescale`, `host_framerate` | Single player: applied by the page's frame before it posts `tick`. Worker rooms step from `host_maxfps` only; PR 5 keeps that. |

## Latency and frame budget

Most players already run the Worker, so stage 4 changes their timing only where
the one server frame does.

- **Latency:** the reply is read one page frame after the move: at 60 Hz a
  median of 34 ms against 17 ms in thread, p95 36 to 38 ms against 19 to
  22 ms, on the desktop and the phone alike
  ([measured](../perf/perf-realms-2026-12.md)). Mouse look stays immediate.
  Single player doesn't predict until
  [stage 5](stage-5-pmove-protocol.md#owner-decisions-2026-12-14)'s PR 6, so
  movement and firing carry this in between, as they do now.
- **Slow devices:** one tick is in flight at a time, so a slow Worker runs
  fewer, longer ticks (at most 0.1 s), not a queue.
- **Cores:** with two or more, the server leaves the page's frame budget. On
  one, it time-slices and adds message overhead [unmeasured].
- **Memory:** a second engine copy, about 60 MB plus fetched paks
  ([server-worker](server-worker.md#build)), against a proposed JS heap budget
  under 70 MB ([perf](../wiki/perf.md)). On a flagship phone and the desktop
  ([measured](../perf/perf-realms-2026-12.md)) the Worker's heap is 29 MB on
  `lq_e1m1` (15 MB on `lqdm4`) plus 50 MB (42 MB) of backing stores, and the
  page's heap falls from 70.5 to 66.4 MB: the page alone is under the target,
  the page and the Worker together (about 96 MB of heap) are not, and the
  Worker path holds about 70 MB (50 MB) more in all. Low-end Worker memory,
  GPU memory and process memory are [unmeasured].
- **Hang limits:** a `tick` unanswered for 5 s ends the server (60 s while
  loading). Without the in-thread fallback there is nowhere else to go.

PR 1 measured both paths ([report](../perf/perf-realms-2026-12.md)). Page
frame time is the same on both. A hide autosave lands on both; closing the tab
saves only in thread, which confirms the autosave row above: a page closed
outright keeps the last periodic or hidden autosave. With the
desktop's frame loop uncapped, some moves wait a whole tick interval for the
Worker's next `tick` (p95 17 against 7 ms on WebGPU spin `lq_e1m1`). That is
the probe starting every jump at nearly the same place between ticks, not the
Worker (the report's uncapped section); the probe now spreads them over the
tick interval and reports the round trip from the tick as well.

## Proving the gate

The table and gaps below are from before the PRs; since PR 8 the sweep runs the
server in a Worker.

| Gate | Server path it reaches today |
| --- | --- |
| `deno task netplay` | dedicated room only |
| `deno task netplay-browser` | a Worker room (`listen=4`) |
| Smoke | the Worker: the base map, save and offline reload |
| Content sweep | in thread only (`serverworker=0`; `dev-tour` is headless), 150 tics a map, no level change |
| `apps/web/tests/server_worker*_test.js` | the Worker: `map`, `changelevel`, cvar mirroring, `save`, `load`, `restart` with `sv_autoload`, the hide autosave, a missing map, `record` and `playdemo`, a relayed room |

So the netplay baseline proves the one server frame for rooms and says nothing
about single player, and the sweep proves nothing about the Worker until PR 8.
Gaps, and the PR that closes each:

- **Pause, intermission, periodic autosave:** no Worker test. PR 2 adds them.
- **Level changes:** one `changelevel` in one Worker test, and the sweep never
  changes level. PR 2 adds a `changelevel` that QuakeC starts (through the
  intermission, with `serverflags` and spawn parms carried) and two in a row;
  PR 8 adds one level change per game to the sweep.
- **CSQC:** nothing runs a client program against the Worker. PR 2 adds a Worker
  test that loads a synthetic `csprogs.dat`
  (`tests/support/synthetic_progs.ts`) and checks that a custom stat and an
  entity reach it. It gates PRs 8 and 10–12.
- **Mission packs:** CI has no data. PRs 8 and 11 run the sweep with
  `-hipnotic` and `-rogue` on the maintainer's machine.
- **Room pause:** a netplay client can't pause a dedicated room (every joiner is
  a guest), so PR 5 covers it in `apps/room-server/tests/game_server_frame_test.js`
  instead of a scenario.

PR 11's latency bar ([decision 14](#owner-decisions)), on the desktop and the phone PR 1 measures: the
Worker's p95 time from move to reply is at most the in-thread server's plus one
page frame plus 2 ms, and its p95 page frame time is no higher. If it misses,
PR 11 waits and the owner decides. PR 1 found the Worker as it is meets
it on both devices at the display's rate: the round trip by 1.1 to 2.9 ms, and
the frame p95 is equal except two desktop WebGL2 rows 0.1 ms higher, the same
0.1 ms the desktop A/A shows between identical runs
([report](../perf/perf-realms-2026-12.md#result)).

## PR sequence

After stages 2 and 3, serial. Gates: **CI** `deno task ci`; **smoke**;
**sweep** the content sweep; **netplay** the baseline matrix (about 3.5 h);
**netplay-browser**, which hosts a Worker room; **bench** unchanged checksums.
Every PR runs CI and updates the wiki pages and design notes it makes stale.

| PR | Change | Gate |
| --- | --- | --- |
| 1 | Measure in-thread against Worker: frame time, tick round trip, memory, autosave on hide, on a desktop and a phone; record in [perf](../wiki/perf.md) | docs |
| 2 | Worker gaps: `noclip_anglehack` in `status`, external `.vis`, the `viewmodel` family, `startdemos`; smoke stops reading `window.sv`; Worker tests for pause, intermission, periodic autosave, level changes and CSQC | behaviour: smoke, sweep, Worker tests |
| 3 | `r_showbboxes` over the link | behaviour: smoke, a browser check of the boxes |
| 4 | **Split:** the page's frame into the halves before and after the server, for `step` (skip what stage 3 did) | mechanical: counts, bench, smoke |
| 4b | Divide each mixed command handler into a page half and a server half: `name`, `color`, `rate`, `map`, `changelevel`, `restart`, `load`, the `view*` commands PR 2 didn't finish, `give`, and every server handler that opens with `cmdForwardToServer()` | behaviour: command and Worker tests, netplay, smoke, sweep |
| 4c | **Split:** `hostInitCommands` into a server-realm registrar, its files moving to `server/commands/`, and a page registrar | mechanical: counts, command dump per realm, netplay, bench, smoke |
| 5 | One `serverFrame` in `server/server_frame.ts`, where stage 3 puts the tick, for both Worker clocks and the dedicated room | behaviour: `netplay-browser` and the 16 `move` cells, room tests, smoke. No full matrix, new baseline or sweep (2026-12-14) |
| 6 | `step`, `probe` and the agent's Worker entry (the dev entry comes with PR 8, the build's copy of the agent entry with PR 7) | behaviour: a test that the state hash repeats across two Worker runs; Worker boot time noted |
| 7 | Agent harness on `step` and probes; both modes still selectable | behaviour: agent and MCP tests give equal results in both modes, smoke |
| 8 | Dev sessions and the content sweep on the Worker, with a level change per game | behaviour: the sweep run both ways and compared, the last A/B; mission-pack sweep; CSQC Worker test |
| 9a | Checked server handlers in the server's registrar for the names with a page half (`name`, `say`, `god`, `kill` and the rest), each making its page half's checks | behaviour: command dumps, the room server's registration order unchanged, Worker tests, smoke with `serverworker` 0 and 1, netplay (the 16 `move` cells) |
| 9 | Server tests into the server-only realm (6 files) | mechanical: test count |
| 10 | The other client tests ask for the Worker (16 files, `icaro_game` among them); `csqc/program`'s synthetic server (`withE2eServer`) stays on the page, since it only feeds the client messages and isn't a server realm | mechanical: test count, CI time noted, CSQC Worker test |
| 10a | `fix/`: in a Worker-hosted deathmatch room the host's console `kick` does nothing, since it arrives as a client command, which deathmatch ignores. Send the console's own kick over the link with the host's privilege, not as a client command, so a remote client can't fake it. Opens after 4c | behaviour: `server_worker_room_test.js` with deathmatch on, smoke. It changes no netcode, server frame, load or render path, so no netplay or sweep (2026-12-14) |
| 11 | Delete the in-thread server: the URL parameter, the fallback (an error instead), the default `localServer` view, `serverInThread` and the `sv.active` reads; [`host_serverworker`](#host_serverworker) stays, inert | behaviour: netplay, netplay-browser, smoke, sweep with mission packs, CSQC Worker test, the latency bar |
| 12 | **Move:** what the page still needs from `server/` to `sim/`: the per-VM world queries and `svCheckVelocity` behind `CsqcWorld`. `sim/` may not import `vm/`, so it goes in two PRs: 12-1 routes `world.ts`'s VM calls through `worldDeps`, which `src/wire/world.ts` fills; 12-2 is the move | mechanical: counts, bench, CSQC Worker test |
| 12a | **Split:** the server halves of `host/`'s startup and shutdown move to `server/`, so `host/` imports nothing from it | mechanical: counts, bench, command dump per realm, smoke |
| 12b | **Split:** each game into the manifest and the server module ([above](#game-modules-on-the-page)), with a graph test that the page entry can't reach `server/`, like `dedicated_server_graph_test.js`. It takes `wireServerCalls` out of the page's compose: only the Worker and the room server call it: the headless host takes the page's wiring too. The page's `compose.ts` also imports `svDebugServerView` from `sv_main`, for `r_showbboxes` with the server on the page, so 12b needs another route for that view or drops it there. `wireServerCalls` also gives `progsDeps`, `localServerDeps` and `bspExternalDeps` their `sv` and `svs` | mechanical: counts, bench, command dump per realm, the page graph test, smoke, and the content sweep, with `-game` and mission-pack runs, since both read the manifest |
| 13 | A folder row in the layer check rejects `client/`, `ui/`, `fx/`, `render/` and `host/` importing `server/` | mechanical: CI, smoke |

**What stage 3 leaves to this stage:** `server/server_frame.ts` (the server
tick) apart from `host/frame` (the page's), which PRs 5 and 11 build on, and
`host/commands/` split by domain, each file tagged server, page or both, under
one registrar. If stage 4 starts before stage 3 ends, the two serialise on the
same files.

**The command split is two PRs,** because a file move can't separate the two
halves inside one function, and `server/` may not import `host/`:

- **4b, behaviour.** The mixed handlers (stage 3 lists them under
  "Realm of each command module"; `client`, `level` and `save` were
  tagged server and still held page halves) are divided where they are. While the
  in-thread server exists, the page runs both realms, so its handler calls the
  page half and reaches the server half through a record compose fills; each
  name is still registered once. Still open after PR 11: the page half of `load`
  (`hostLoadgameF`) calls `autoloading` and `invalidateSave`, which act on the
  page's own `sv`, idle when the server is in the Worker. They need a route to the running server; until then a save the page rejects stays the Worker's `lastsave`. The server half of the `view*`
  commands, `hostViewthingFrame`, keeps its `host` prefix (12a moved it to
  `server/commands/viewthing.ts` as `svViewthingFrame`).
- **4c, mechanical.** The registrar splits and the server's files move. The
  dump of commands is compared before and after, per realm: the same names and
  flags, and today's relative order within each registrar. The two registrars
  can't keep the order across realms where their commands interleave, which
  players don't see: `cmdlist` and completion sort
  (`src/console/cmd_system.ts:808`). Files tagged both (`console_info`,
  `demo_loop`) go to a folder both realms may import, which 4c settles.
  As built: they stay in `host/commands/`, which every realm loads and
  `server/` doesn't import. A command with a page half is registered by the
  page registrar, so the server's has only those whose whole handler is the
  server's. **PR 9a closes this gap**, before PR 9 makes the first server-only
  realm: `tests/server/player_test.ts`, one of PR 9's files, has a client send
  every `CLIENT_OK` command (`name`, `say`, `god`, `kill` and the rest), so the
  server's registrar needs handlers for them that make the page half's checks.
  The room server is checked there too: its registration order must not change.
- **9a, as built.** `svInitClientCommands(game)` (`server/commands/register.ts`)
  registers the server's handlers of the mixed names and the game's commands
  (`give`), with the page registrar's names, flags and order. Each makes its
  page half's checks, then runs the server half: the console's command is
  forwarded (with no client, `cmdForwardToServer` says so), `status` and
  `kick` run from the console while a server is running, and `say` from the
  console is a dedicated server's. A realm without `hostInitCommands` calls it
  after `svInitCommands`; none does until PR 9, so every realm's dump is
  unchanged. Not in the server realm: the page's `_cl_name`, `_cl_color` and
  `_cl_rate`, and the demo pause.
- **9, as built.** `tests/support/server_realm.ts` boots a server as the
  Worker does, with no client and with `svInitCommands` and
  `svInitClientCommands` as its registrar; with `levelCommands` it also has
  the page's `map`, `changelevel`, `restart`, `save` and `load`, as the Worker
  has them. Players join as peers (`net_driver.ts` `serverPeer`, on a fake
  driver, and `loopbackPeer`), signed on with `prespawn`, `spawn` and `begin`.
  The server tests of the 6 files run there: their asserts on `cl` and `cls`
  became asserts on what the peer was sent. The tests of how the client reads
  it moved to the client's module tests (`prediction_test`, `demo_test`,
  `parse/stufftext_test`), and the page's halves of autosave and level stay
  with the headless host. The console's `kick` in the server realm names the
  host player, as the page's does (`svKickF` with no name, after #1219).
- **10, `icaro_game`, as built.** Its 11 tests of the server's TypeScript
  entity API (`trigger_ts_print`, handlers, physics, game messages) went to
  `tests/server/entity_game_test.ts`, in the server realm: the centerprints
  and game messages are checked as the bytes the peer was sent. Its 13 client
  tests (menus, HUD, CSQC, the agent, config) run on the Worker with the
  agent's entry.
- **10, first part, as built.** 10 of PR 10's files run their server in the
  Worker (`headlessInit`'s `serverWorker`), with no probes: 7 of
  `tests/client/csqc/` (`delta`, `effects`, `entities`, `input`, `polygon`,
  `skeleton`, `uri`), `client/net/stufftext_trust`, `client/net/parse/message`
  (its fuzz client) and `apps/headless/tests/headless_record`. Each asserts at
  boot that its Worker started and stops it on `unload`. Frames that wait for
  the server yield a task (`tests/support/worker_frames.ts`), and a signon
  wait after a level change first waits for the new level's `spawnCount`. The
  rest wait for probes ([survey](#tests); notes in the PR): `csqc/program`
  (two `sv.csprogs*` reads, a virtual csprogs.dat the Worker can't see, and a
  synthetic server), `parse/stufftext`, `console_commands`, `headless_client`,
  `headless_game_dirs`, `icaro_game` (and PR 7, for the agent), and
  `stub_client_game`, whose stub server half the Worker can't load.
- **10, second part.** `headless_game_dirs` and `headless_client` run on the
  Worker with the agent's entry (`apps/headless/agent/server_worker_entry.ts`):
  the server's map and player count come from `localServer()`, `sv.time` from
  the `time` probe, and progs.dat's CRC from a `serverInfo` probe (with the
  csprogs.dat size and hash `csqc/program` needs). `icaro_game` has grown 11
  tests of the server's TypeScript entity API, which go to the server realm
  rather than to probes, in their own PR.
- **10, on the dev entry, as built.** `console_commands`, `parse/stufftext`
  and `csqc/program` run their server in the Worker with PR 8's dev entry
  (`apps/headless/dev/server_worker_entry.ts`): its `eval` reads and writes
  the server's state (the player's movetype, origin and items, a client's
  command, the client's message) and adds the virtual
  csprogs.dat to the Worker's search path. Waits for a forwarded command end
  on its reply, or on a `ping`'s; `stufftext` waits on a marker stat sent
  after its lines. `csqc/program` reads `sv.csprogs*` with `serverInfo`, and
  its synthetic server (`withE2eServer`) stays
  on the page.

### `host_serverworker`

PR 11 removes `?serverworker`. The cvar stays for one release, registered and
archived but read by nothing, so a saved `host_serverworker "0"` loads without
a message and that browser runs the Worker. Icaro has no releases or version
numbers yet: it goes in the first release that carries PR 11, and is removed in
the one after.

## Risks and rollbacks

| Risk | Rollback or guard |
| --- | --- |
| A single-player bug shows only in the Worker | Until PR 11, `?serverworker=0` or `host_serverworker 0`. After it, revert PR 11, which holds nothing else. |
| A browser or CSP refuses the module Worker | Decision 1; a clear error instead of a silent hang. |
| The one server frame changes room feel | Netplay against the baseline; revert PR 5, which is separate from the deletion. |
| Lockstep stops being deterministic (cross-realm seeds, `netTime`, message order) | PR 6's repeated-hash test before anything depends on it. |
| Probe round trips make agent and test runs slow | One batch per tic; PR 7 records the MCP tests' run time. |
| Worker boots make CI much slower | Server-only realm wherever no client is needed (PR 9); measure in PR 6 and 10. |
| Low-end phones run out of memory with two copies | PR 1 measured a flagship phone only ([report](../perf/perf-realms-2026-12.md)); low-end memory is still unmeasured. If it fails, PR 11 waits and the owner decides again. |
| Stage 5 lands on top of this | Stage 5's PRs 1, 5 and 9 start now and 2 and 8 in a `src/` window; its movement PRs 3, 4, 6 and 7 wait for this stage, at least PR 5, and its driver (6) for PRs 8 and 11 ([stage 5, decided 2026-12-14](stage-5-pmove-protocol.md#owner-decisions-2026-12-14)). Stage 5's `pmove` driver goes in `svPhysicsClient`, which `serverFrame` reaches through `svPhysics`, so Worker and dedicated servers get it from one place. |

## Owner decisions

All settled: 1–12 on 2026-12-13, 13 and 14 since.

| # | Question | Decision |
| --- | --- | --- |
| 1 | The fallback that runs the server on the page when the Worker fails to start | Dropped; an error says so. |
| 2 | `host_serverworker` and `?serverworker` | The URL parameter goes. The cvar stays [inert for one release](#host_serverworker). |
| 3 | `localServer()` | Stays as the page's status seam; only the view that reads `sv` goes. |
| 4 | How tools reach server state | `step` and probes; no tools-only in-thread mode. |
| 5 | An in-process twin of the server | None: a server-only realm, or a real Worker. |
| 6 | `pause` in rooms | Honoured as in the C, through the one frame; `pausable 0` still refuses it. A paused dedicated room's monsters and movers stop. Nothing can pause one today: every joiner is a guest, and its console has no client. |
| 7 | `r_showbboxes` | Draws the server's boxes, sent over the link. |
| 8 | Demos: does playback only cover every demo? | No, only protocols 15/666/999, as [stage 5](stage-5-pmove-protocol.md#old-demos-playback-only) has it. Recording stays, in 1015. |
| 9 | Which PRs run the netplay matrix | PR 4b, and any that touches `net/` or the server frame. 4c, 5 and 11 run `netplay-browser` and the 16 `move` cells instead of the matrix (owner decision, 2026-12-14), and PR 9a, added the same day, runs the 16 cells only. |
| 10 | Where the rule cvars (`skill`, `teamplay`, `coop` and the rest) live | `sim/`, not `server/`. |
| 11 | Where the server tick lives | Stage 3 puts it in `server/server_frame.ts`; PR 5 builds on it there. `host/` holds the page's realm only, so PR 13 is a folder row. |
| 12 | Splitting the commands by realm | After PR 4, gated on the command order: PR 4c, with 4b before it for the handlers that hold both halves, and 9a (added 2026-12-14) for the server's own handlers of those names. Stage 3 tags each `host/commands/` file. |
| 13 | How the page stops loading the games' server halves | Split now: PR 12b gives each game a manifest for the page and a server module that only the Worker and the room server load. |
| 14 | PR 11's [latency bar](#proving-the-gate) | Accepted as proposed. |
