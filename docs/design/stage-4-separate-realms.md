# Stage 4: separate realms

Draft, 2026-12-13, against `dev` at `16b1095`. The inventory and PR plan for
stage 4 of the [migration plan](structure-migration-plan.md), which carries out
decision 3 of the [structure review](structure-review-2026-12.md): client and
server never share a JS realm. No code moves with this note.

It starts from stage 2's end state ([stage-2-wiring](stage-2-wiring.md):
`services.ts` gone, records filled by compose, `client/` not importing
`server/`) and runs after [stage 3](structure-migration-plan.md#stage-3-split-god-modules-mechanical)'s
splits. Modules are named by job where stage 3 may move them. Line numbers are
at `16b1095`.

## In short

- **The Worker already runs single player** and is the default
  ([server-worker](server-worker.md), `host_serverworker 1`). Stage 4 removes
  the second path, the server on the page's thread, and everything that still
  needs it.
- **What still needs it:** the agent harness's server state, the dev functions,
  the content sweep, 33 test files and the fallback for a Worker that fails to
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
which reads this thread's `sv`/`svs` (`src/host/local_server.ts:38-70`), is
deleted.

## Inventory: the client reading server state

These already ask `localServer()` and need no change [code]:

| File (under `src/`) | Lines |
| --- | --- |
| `client/cl_main.ts` | 402, 435, 778, 1801, 1957 |
| `client/predict/cl_pred.ts` | 1985 |
| `client/net/cl_parse.ts` | 529, 2208 |
| `client/csqc/cl_csqc.ts` | 1101 |
| `ui/menu/gameoptions.ts` | 126, 129, 235, 260, 261, 398, 400, 645 |
| `ui/menu/main.ts` | 62, 75 |
| `ui/menu/save.ts` | 90, 96 |
| `ui/menu/advanced.ts`, `dispatch.ts`, `maps.ts`, `quit.ts` | 93, 117, 573, 94 |
| `games/icaro/menu.ts` | 133 |
| `platform/browser/net/rtc_lobby.ts` (through `netPort.getServer()`) | 511, 548, 584 |

The rest [code]:

| Where | Reads | Becomes |
| --- | --- | --- |
| `src/client/cl_main.ts:223` | `sv.active`: keep the shared model cache | always clear |
| `cl_main.ts:782` | `sv.active`: no lerp with the server in the frame | always lerp |
| `src/client/predict/cl_pred.ts:1984` `clServerInStep` | `active && (sv.active \|\| maxClients === 1)` | `active && maxClients === 1` |
| `src/client/view/view.ts:380`, `src/platform/browser/in_web.ts:2449` | `hostState.noclipAnglehack`, written by the server | a `status` field; the Worker doesn't send it today |
| `src/sim/model/bsp_external.ts:314` `isServerWorld` | `serverContext.sv.name`: external `.vis` | `localServer().name`; a page in Worker mode never applies it today |
| `src/render/debug_view.ts:319` (`r_showbboxes`) | edicts, models, fat PVS through `DebugServerView` | a `boxes` message; it draws nothing in Worker mode today |
| `viewmodel`, `viewframe`, `viewnext`, `viewprev` (`src/server/host_cmd.ts:562`, `:2587`) | server edicts and the client's model list | forwarded, with the model swap on the page; "No viewthing on map" today |
| `host_cmd.ts:2538` (`startdemos`) | `sv.active` | `localServer().active` |
| `src/platform/browser/host_hidden.ts:386` | `svs.clients` | the Worker's `tell`, already wired; the in-thread branch goes |
| `src/net/loopback.ts:66`, `net_main.ts` server roles | `sv`, `svs` | stay with the server realm; the page uses the MessagePort driver |
| `apps/web/src/engine_start.ts:532` `window.sv` | read by `tools/browser/smoke.js` | expose `localServer()` |
| `apps/headless/agent/*` (bundled into the page) | edicts, `server/world.ts` | [probes](#lockstep-probes-and-the-agent-harness) |
| `src/client/csqc/entities.ts:84` | world linking and traces from `server/` for CSQC's own `World` | the shared part moves to `sim/` |
| `src/client/csqc/cl_csqc.ts:1732` `csqcCanCall` | `qcvm === svQcvm`, the VM module both realms load | works as it is; a naming matter |
| `src/server/sv_main.ts:2850` | `clientHostState.host`, to `reconnect` the local client | goes with the frame split; the Worker has no `ClientHost` |

The other client-to-server imports (`hostError`, `hostEndGame`,
`hostClearMemory`, command helpers in the menus) are layering, which stage 2's
PRs 14–15 and stage 3 handle.

**Stage 3 overlap.** If stage 3 moves `sv` into `server/`, the `sv.active`
reads in `cl_main` and `cl_pred` break the `client` row stage 2 adds, long
before PR 11 removes them. Stage 3's move should then give the `localServer`
record an `inThread` flag for them (the default view returns `sv.active`, the
Worker view `false`), which PR 11 deletes.

The reverse direction needs no new messages: the server asks `localClient()`,
which the Worker fills from each `tick`. `ClientHost` calls in the server's
frame go with the frame split (PR 4), and those in `host_cmd` with the split
of its commands into server handlers and page forwarders (stage 3).

## Tick paths

Two functions step a server today [code]:

| Caller | Function | Clock |
| --- | --- | --- |
| Page or headless host, server in thread | `hostServerFrame` (`src/server/host_frame.ts:732`) from the listen frame | the host frame; 72 Hz under isolation |
| Server Worker, single player | the same, through `hostWorkerFrame` (`:849`) | the page's `tick` |
| Server Worker, room | the same | `roomTicksDue` (`src/server/room_clock.ts`) |
| Dedicated room | its own sequence in `apps/room-server/game_server.ts` | `sys_ticrate`, `roomTicksDue` |

The review's three paths are the in-thread frame, the Worker's and the
dedicated room's. The target is one `serverFrame(frametime)` in `server/`, used
by both Worker clocks and the dedicated room. Each caller keeps its own clock
and its extras (autosave and `serverprofile` in the Worker; heartbeat, idle
exit and timing log in the room).

The two sequences differ, and the listen frame follows the C:

| Difference | Listen and Worker | Dedicated room | One frame does |
| --- | --- | --- | --- |
| Pause | no moves and no physics while `sv.paused` | no moves (`svMovesRun`), but `svPhysics()` still runs the world | the C's rule: a paused room's world stops too |
| Command buffer | before the server frame | after `svClearDatagram` | before |
| `netPoll` | the host frame calls it | none | each caller polls before `serverFrame` |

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

`agentTic` becomes async. Its callers (`clock.ts`, `observe.ts`, `macros.ts`,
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
| a dev entry in `apps/headless/dev/` | dev probes and writes | dev sessions, the content sweep, tests; never built into the client |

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

33 files run a client and a server in one realm; 2 more already use the Worker
(`apps/web/tests/server_worker*_test.js`). Find them with
`rg -l 'headlessMap\(|mcp_session|dev_open' tests apps`. The proposed
disposition, confirmed file by file in its PR:

| Files | Disposition |
| --- | --- |
| 9 MCP tests, 2 dev tests (`apps/headless/tests/agent*`, `dev/`) | follow the harness onto probes |
| `tests/client/csqc` (8), `tests/client/net` (2), `console_commands`, `stub_client_game`, `apps/headless/tests` (3) | headless client and Worker; `sv` asserts and edict setup become probes |
| `tests/server/{antilag,custom_stats,player,max_msglen,changelevel_missing_map}`, `tests/platform/browser/autosave`, `tests/games/icaro/icaro_game` | server-only realm: no client, a peer from `tests/support/net_driver.ts` |

Server-only tests (`sv_main`, `sv_phys`, `host_cmd` and so on) stay as they
are. A Worker boot mounts the paks again for each file; its cost in CI time is
[unmeasured], and PR 6 measures it.

## Features

| Feature | How it keeps working |
| --- | --- |
| Save, load | Already: `save` forwards, the Worker posts `storage`; `load` reads on the page and sends the text with `spawn`. |
| Autosave | Already asynchronous: `pagehide` may not get the answer, so a closed page keeps the last periodic or `hidden` one. Unchanged. |
| `map`, `changelevel`, `restart` | Already forwarded; a missing map is fetched through `fetch`/`fetched`. |
| Pause | `pause` goes as `clc_stringcmd`; the menu pause rides on `tick` as `inGame`, one tick late. |
| Demos | Client only. `record <name> <map>` starts the map in the Worker and the page records; `server_worker_test.js` records and plays one back. See [decision 8](#owner-decisions). |
| Console | Server commands forward (`map`, `load`, `save`, `maxplayers`, `edicts`, ...), the rest go as `clc_stringcmd`, cvars mirror both ways. The `viewmodel` family needs the fix above. |
| `game`, `-game`, mission packs | The web switcher reloads the page, so both realms start fresh from `argv` and the mount list in `init`; hipnotic and rogue globals need no reset. A headless process still runs one game. |
| CSQC | The page has only the CSQC VM. `vm/` loads in both realms; its world code moves to `sim/`. |
| Agent harness | `step` and probes; client-side observation and input don't change. |
| Dev functions, cheats | Cheats are server commands and work today. Dev writes become probes, so the Worker-mode refusal (`apps/headless/dev/guard.ts`) goes. |
| `r_showbboxes` | While nonzero, the Worker posts the fields `DebugServerView` reads once per tick, in transferred buffers that come back (Golden Rule #4). [Stage 6](stage-6-contracts.md) draws them. |
| WebRTC host | Already relayed: the page keeps the peers, the Worker runs the protocol. |
| `host_timescale`, `host_framerate` | Single player: applied by the page's frame before it posts `tick`. Worker rooms step from `host_maxfps` only; PR 5 keeps that. |

## Latency and frame budget

Most players already run the Worker, so stage 4 changes their timing only where
the one server frame does.

- **Latency:** the reply is read one page frame after the move, about 14 ms at
  72 Hz and 33 ms on a device at 30 fps [estimate]. Mouse look stays immediate.
  Single player doesn't predict until
  [stage 5](stage-5-pmove-protocol.md), so movement and firing carry this in
  between, as they do now.
- **Slow devices:** one tick is in flight at a time, so a slow Worker runs
  fewer, longer ticks (at most 0.1 s), not a queue.
- **Cores:** with two or more, the server leaves the page's frame budget. On
  one, it time-slices and adds message overhead [unmeasured].
- **Memory:** a second engine copy, about 60 MB plus fetched paks
  ([server-worker](server-worker.md#build)) [estimate], against a proposed
  JS heap budget under 70 MB ([perf](../wiki/perf.md)). Low-end Worker memory is
  [unmeasured].
- **Hang limits:** a `tick` unanswered for 5 s ends the server (60 s while
  loading). Without the in-thread fallback there is nowhere else to go.

No tick round trip, frame time or autosave figure is recorded for the Worker.
PR 1 records them while both paths still exist to compare.

## Proving the gate

| Gate | Server path it reaches today |
| --- | --- |
| `deno task netplay` | dedicated room only |
| `deno task netplay-browser` | a Worker room (`listen=4`) |
| Smoke | the Worker: the base map, save and offline reload |
| Content sweep | in thread only (`serverworker=0`; `dev-tour` is headless), 150 tics a map, no level change |
| `apps/web/tests/server_worker*_test.js` | the Worker: `map`, `changelevel`, cvar mirroring, `save`, `load`, `restart` with `sv_autoload`, the hide autosave, a missing map, `record` and `playdemo`, a relayed room |

So the netplay baseline proves the one server frame for rooms and says nothing
about single player, and the sweep proves nothing about the Worker until PR 8.
No Worker test covers pause, intermission, the periodic autosave or a mission
pack. PR 2 adds the first three; the mission pack is a sweep run with
`-hipnotic` and `-rogue` data on the maintainer's machine, since CI has none.

## PR sequence

After stages 2 and 3, serial. Gates: **CI** `deno task ci`; **smoke**;
**sweep** the content sweep; **netplay** the baseline matrix (about 3.5 h);
**netplay-browser**, which hosts a Worker room; **bench** unchanged checksums.
Every PR runs CI and updates the wiki pages and design notes it makes stale.

| PR | Change | Gate |
| --- | --- | --- |
| 1 | Measure in-thread against Worker: frame time, tick round trip, memory, autosave on hide, on a desktop and a phone; record in [perf](../wiki/perf.md) | docs |
| 2 | Worker gaps: `noclip_anglehack` in `status`, external `.vis`, the `viewmodel` family, `startdemos`; smoke stops reading `window.sv`; Worker tests for pause, intermission and periodic autosave | behaviour: smoke, sweep, Worker tests |
| 3 | `r_showbboxes` over the link | behaviour: smoke, a browser check of the boxes |
| 4 | **Move:** split the host frame into the page's client frame and the server's (skip what stage 3 did) | mechanical: counts, bench, smoke |
| 5 | One `serverFrame` for both Worker clocks and the dedicated room | behaviour: netplay, netplay-browser, room tests, smoke, sweep |
| 6 | `step`, `probe` and the two extra Worker entries | behaviour: a test that the state hash repeats across two Worker runs; Worker boot time noted |
| 7 | Agent harness on `step` and probes; both modes still selectable | behaviour: agent and MCP tests give equal results in both modes, smoke |
| 8 | Dev sessions and the content sweep on the Worker | behaviour: the sweep run both ways and compared, the last A/B |
| 9 | Server tests into the server-only realm (7 files) | mechanical: test count |
| 10 | The other client tests ask for the Worker (15 files) | mechanical: test count, CI time noted |
| 11 | Delete the in-thread server: the cvar, the URL parameter, the fallback, the default `localServer` view, the `sv.active` reads | behaviour: netplay, netplay-browser, smoke, sweep |
| 12 | **Move:** world code that CSQC shares, from `server/` to `sim/` (if stage 3 didn't) | mechanical: counts, bench |
| 13 | The layer check rejects the client side importing `server/` (and `host/`, unless stage 3 moved the server's host code there); a graph test for the page entry, like `dedicated_server_graph_test.js` | mechanical: CI, smoke |

**What stage 3 should leave behind:** command modules whose server handlers can
be registered without the page's forwarders, and a server frame separable from
the client frame. PR 4 does the second if stage 3 doesn't.

## Risks and rollbacks

| Risk | Rollback or guard |
| --- | --- |
| A single-player bug shows only in the Worker | Until PR 11, `?serverworker=0` or `host_serverworker 0`. After it, revert PR 11, which holds nothing else. |
| A browser or CSP refuses the module Worker | Decision 1; a clear error instead of a silent hang. |
| The one server frame changes room feel | Netplay against the baseline; revert PR 5, which is separate from the deletion. |
| Lockstep stops being deterministic (cross-realm seeds, `netTime`, message order) | PR 6's repeated-hash test before anything depends on it. |
| Probe round trips make agent and test runs slow | One batch per tic; PR 7 records the MCP tests' run time. |
| Worker boots make CI much slower | Server-only realm wherever no client is needed (PR 9); measure in PR 6 and 10. |
| Low-end phones run out of memory with two copies | PR 1 measures before PR 11. If it fails, PR 11 waits and the owner decides again. |
| Stage 5 lands on top of this | Stage 4 finishes first; `serverFrame` is where stage 5's `pmove` goes. |

## Owner decisions

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | Drop the fallback that runs the server on the page when the Worker fails to start? | Yes. Show an error that says so. Keeping it keeps both paths. |
| 2 | Remove `host_serverworker` and `?serverworker`? A saved config may list `host_serverworker "0"`. | Remove both. Those browsers move to the Worker; the next config write drops the line, after at most one unknown-command message. |
| 3 | Keep `localServer()` as the page's status seam, against the plan's wording? | Yes. Delete only the view that reads `sv`. |
| 4 | Accept probes and `step`, or keep a tools-only in-thread mode? | Probes. A tools-only mode shares a realm and leaves the tools testing a path players don't run. |
| 5 | Accept no in-process twin: a server-only realm, or a real Worker? | Yes. |
| 6 | May rooms honour `pause` like the C, through the one frame? | Yes; `pausable 0` still refuses it. |
| 7 | `r_showbboxes`: server boxes over the link, the client's boxes, or drop it? | Server boxes, so it keeps meaning what it says. |
| 8 | Demos are decided as playback only. Does that cover every demo (recording goes), or only protocols 15/666/999, as [stage 5](stage-5-pmove-protocol.md#old-demos-playback-only) reads it (recording continues in 1015)? | Confirm one. Recording is the page's work, so stage 4's design holds either way; removing it would drop the `record` case from the Worker test. |
| 9 | Must each PR run the netplay matrix, as behaviour PRs do, when the dedicated room can't reach the change? | No: PRs 5 and 11 only, plus any that touches `net/` or the server frame. |
