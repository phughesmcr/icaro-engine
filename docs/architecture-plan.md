# Architecture plan

Built; status and open work: [codebase](wiki/codebase.md). Full text with history: `git show fe7b366:docs/architecture-plan.md`.

The current plan: the layers `src/` is in, how
steps are run, Phase 9 (multiplayer, done), Phase 10 (Icaro apart from
Quake, done) and Phase 11 (Icaro as a package, decided).
`deno task layers` checks the layer rule and the Quake names in `platform/`,
`core/` and `render/`; its baseline (`tools/layer_baseline.txt`) is empty.

History, in `archive/`:

- `architecture-phases-2026-12.md`: why the target changed in 2026-12, and
  Phases 2 to 8 as decided, with their step tables, progress and handovers. Code
  comments that cite a numbered step such as 6.6 or "Phase 4, decided" mean this
  file.
- `architecture-plan-2026-11.md`: the first plan, with its file-by-file
  assignment, the server cut, steps 1 to 16 and open questions. Code comments
  that cite "step N" mean its steps.

## Target, 2026-12

Layers, with imports pointing downward only:

| Layer          | Holds                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform/`    | Engine-agnostic I/O ports and drivers: browser, desktop, server.                                                                                                                     |
| `core/`        | Common, file system, cmd and cvar, QuakeC VM, net channel, model data, host loop, server simulation, client. Defines the `Renderer` port and the frame types. Never imports `three`. |
| `render/`      | The three.js implementation of the `Renderer` port, model GPU upload, particles.                                                                                                     |
| `games/shared/` | What any Quake-format game can use: the menu toolkit, the screens a game shares (options, keys, setup, saves, rooms, quit) and their dispatch, temp entities, room rules and their protocol numbers. It imports no game's folder, and a game imports no other's.              |
| `games/quake/` | Quake's `GameModule`: HUD, its own menus (main, single player, help, credits) and what the shared ones show, progdefs and QuakeC profile, default.cfg, mission packs and the registered check.                                                                  |
| `games/icaro/` | Icaro's `GameModule`: its own main menu, rooms and credits, a HUD of health and messages, and default.cfg, for a game that isn't Quake. It uses Quake's QuakeC profile. |
| `app/`         | Composition roots. The browser passes a `render/` renderer to the host; the dedicated server and headless hosts pass none.                                                           |

The client calls the renderer only through the port it is handed, so nothing in
`core/` or `games/` imports `render/`, and the server can't reach `three` by the
layer rule alone.

## How steps are run

- One session per step (Sonnet, high effort, its own worktree from `dev`), one
  PR each. Its brief names the finding and the table row, the files it owns, the
  reference functions, the done criteria and any agreed deviation, and asks it
  to read the reference C with the `quake-c-reference` skill and the cited docs
  before changing code. It runs
  `deno task ci`, opens a PR to `dev` and stops.
- The coordinator reads the session's report and the PR body, not its
  transcript, and merges only on the maintainer's word (merge commits).

## Phase 9, decided 2026-12-04: multiplayer

Decided 2026-12-04 (the
decisions are below): 9.1 to 9.7 and 9.16 were approved first;
9.8 to 9.15 were decided after 9.5's numbers (decision 10).

**Goal.** Multiplayer that works really well (`vision.md` priority 4), measured
rather than assumed: a phone or a laptop hosts, a friend joins by link, and
movement, aim and input hold up at real-world latency and loss. Phase 9 first
builds a harness that can show how the netcode behaves (one server, several
headless clients, injected latency and loss, prediction error), takes a baseline
with it, and only then fixes the gaps that the numbers rank. It also serves the
play server's MCP over HTTP, has steps for the open findings S5, S6 and S7 of
`audit/multiplayer-security.md`, fuzzes S10 (9.16), and checks S2 on a real
phone (9.15). S3 stays "not now" (decision 8).

**Evidence.** In `archive/multiplayer-design-2026-12.md`: how the transports,
`PROTOCOL_ICARO`, the server, prediction and rooms work; gaps G1 to G12 against
QW, QuakeSpasm and Ironwail; the open audit findings (S2, S3, S5, S6, S7, S10).

Each step is one session and one PR, at most about 20 files. Each keeps
`deno task ci`, `deno task layers` and `deno task smoke` green; a step that
adds or changes a network test also runs `deno task test-net` and gives its
count in the PR body. 9.1 to 9.7 and 9.16 were approved first. 9.8 to 9.15,
the homes for the gaps and findings, were decided after 9.5's numbers; their
"done when" names the measurement, and 9.5 set its threshold.

Phase 9's rows name the files where they were when each step was built.

| id    | step (goal)                                                                                                                                                                                            | files                                                                                                                                                                                                                                                                                                                                                                | reference                                                                                                                                      | done when                                                                                                                                                                                                                                                                                                    | size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| 9.1   | **Headless remote client**: `headless_host.ts` connects to a room over WebSocket, and the room servers take a bind address (`-ip`)                                                                     | `src/app/headless_host.ts`, `server/game_server.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `server/quic_listen.ts`, `server/README.md`, new `tests/net/headless_remote_test.js`, `tools/layer_baseline.txt` (if the client driver adds an edge), `deno.json` (`test` ignores `tests/net/`; new `test-net`, decision 7), `AGENTS.md` | `WinQuake/net_wins.c` `WINS_Init` (`-ip`); the client is Icaro's (`tools/room/room_bench.js` already drives a room through `net_websocket.ts`) | A test starts a room with `-ip 127.0.0.1` on Icaro's base `start`; a headless client in another process signs on over WebSocket, moves, and predicts (`sv.active` false); nothing listens on another address                                                                                                 | M    |
| 9.2   | **Fake latency, jitter and loss, and net counters**: client-side cvars on the player's own connection, seeded; `net_stats` counts again                                                                | `src/core/net/net_main.ts`, `src/core/net/net.ts` (the counters, constant 0 today), new `tests/core/net/net_fakelag_test.js`                                                                                                                                                                                                                                         | `WinQuake/net_main.c` counters, `WinQuake/net_dgrm.c` `NET_Stats_f`; the fake cvars have no reference in id, QuakeSpasm or Ironwail (Icaro)    | Tests: a seeded profile delays both directions by the set latency and jitter and drops the set fraction of unreliables; the loopback driver is untouched; `net_stats` shows non-zero counts; the cvars can't be set by URL or a remote `stuffcmd`                                                            | S-M  |
| 9.3   | **Prediction error and remote-player metrics**: per acknowledged move, predicted against server origin; per snapshot, how far each remote player moved; read by scripts                                | `src/core/client/cl_pred.ts` (a preallocated ring), new `src/app/dev/netplay.ts` (read-only), `tests/core/client/cl_pred_test.js`                                                                                                                                                                                                                                    | `QW/client/cl_pred.c` `CL_PredictMove`, `QW/client/cl_ents.c` `CL_LinkPlayers` (no metric there; Icaro)                                        | A test feeds known server states and gets the expected errors, 0 for an exact replay; no allocation per frame; nothing the game or `game_server.ts` reaches imports the reader; bench checksums unchanged                                                                                                    | S    |
| 9.4   | **Multi-client harness**: `deno task netplay <script>` starts one room on `127.0.0.1` and N headless clients, each with its own profile, and returns their metrics                                     | new `tools/netplay/{run,room,client_child}.ts`, new `tools/netplay/README.md`, `deno.json`, `AGENTS.md`, new `tests/net/netplay_run_test.js`; `design/agent-tools-design-2026-12.md` (rule 5, decision 2)                                                                                                                                                            | none (Icaro); `tools/room/room_bench.js`, `tools/dev/` (read only)                                                                             | A test on Icaro's base: a room, three clients (one at 100 ms and 5 % loss, seeded), 3 s of scripted moves; all sign on and return prediction error, bytes each way and loss; the room and children exit; a rerun with the same seed falls within the noise the README states                                 | M    |
| 9.5   | **Netplay baseline**: the four first measurements of the design note, so the fixes are ranked by numbers                                                                                               | new `docs/netplay-baseline-2026-12.md`, new `tools/netplay/scenarios/baseline.js`, `docs/README.md`, `archive/multiplayer-design-2026-12.md` (G rows confirmed or refuted)                                                                                                                                                                                           | the design note's references per gap                                                                                                           | On LibreQuake deathmatch maps with 2, 4 and 8 clients at 0, 50, 100 and 200 ms, with and without jitter and loss: impulses and taps that arrive (G1), prediction error (G2, G4, at two tick rates), remote-player step (G3), bytes and room CPU; each G confirmed or refuted; thresholds set for 9.8 to 9.13 | S-M  |
| 9.6   | **Browser-hosted room, two pages**: a host page and a guest page over WebRTC with a local lobby, the guest at an injected profile                                                                      | new `tools/netplay/browser.ts`, `tools/netplay/README.md`; `tools/dev/browser_backend.js` (read only)                                                                                                                                                                                                                                                                | none (Icaro; `browser-hosted-rooms.md`)                                                                                                        | A host (`?listen=4`) and a guest on local Vite and `lobby_rtc.ts` (`127.0.0.1`), the guest at 100 ms and 5 %: its prediction error and bytes reported as in 9.4; the host page hidden for 60 s keeps the guest playing (S2, desktop only)                                                                    | M    |
| 9.7   | **MCP over HTTP for the play server**, as decision 3 sets                                                                                                                                              | `server/agent_mcp.ts`, new `server/agent_mcp_http.ts`, `tools/layer_graph.js` (its `LAYERS` row), `deno.json`, `server/deno.json`, `docs/design/agent-interface.md`, new `server/tests/agent_mcp_http_test.js`                                                                                                                                                       | the MCP specification's Streamable HTTP transport; no Quake reference                                                                          | `deno task agent-mcp --http` serves the stdio tools; tests show it binds `127.0.0.1` by default and refuses a missing token, a foreign `Origin`, a second session and a flood; server-only tiers refused unless `sv.active` (`agent-interface.md`)                                                           | M    |
| 9.8   | **Keep input edges** (G1): a non-zero impulse and the button edges survive when moves coalesce, or every move reaches the server                                                                       | `src/platform/net/net_channel.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/platform/browser/net/net_webrtc.ts`, `src/core/server/sv_user.ts`, `tests/platform/net/net_channel_test.ts`, `tests/platform/browser/net/net_websocket_test.js`                                                                                       | `WinQuake/sv_user.c` `SV_ReadClientMessage`, `SV_ReadClientMove`; `QW/server/sv_user.c` `SV_ExecuteClientMessage`                              | A test queues a move with impulse 7, then a plain move, before one server read, and the impulse and a jump tap arrive; in the harness every impulse arrives at 0 % loss                                                                                                                                      | S    |
| 9.9   | **Smooth remote players** (G3): interpolate them between snapshots as decision 6 sets, and send their jump state                                                                                       | `src/core/client/cl_pred.ts`, `src/core/client/cl_main.ts`, `src/core/server/sv_main.ts`, `tests/core/client/cl_pred_test.js`, `tests/games/shared/protocol_icaro_test.js`                                                                                                                                                                                           | Ironwail `cl_main.c` `CL_LerpPoint`; `QW/client/cl_ents.c` `CL_LinkPlayers`                                                                    | Harness: remote-player step per snapshot under 9.5's threshold at 20 Hz; a browser check of a guest watching a moving host                                                                                                                                                                                   | M    |
| 9.10  | **Server and client step alike** (G2), by the option decision 4 picks. **Superseded (#788)**: the server runs each move for its own msec (revision 5), and against it the client replays move by move. | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/server/sv_user.ts`, `src/core/common/protocol_defs.ts` (`ICARO_REVISION`), `src/games/shared/protocol.ts`, `server/game_server.ts`, tests                                                                                                                                                     | `QW/server/sv_user.c` `SV_RunCmd`; `QW/client/cl_pred.c` `CL_PredictUsercmd`                                                                   | Harness: prediction error p95 at 100 ms under 9.5's threshold; protocols 15, 666 and 999 and demo playback unchanged                                                                                                                                                                                         | L    |
| 9.11  | **Exact acks and smoothed corrections** (G4): a move sequence in `PROTOCOL_ICARO`, and a correction decays instead of snapping. Judged by the drawn view (the user's decision, 2026-12-05).            | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/client/view.ts`, `src/core/server/sv_user.ts`, `src/core/server/sv_main.ts`, protocol files, tests                                                                                                                                                                                            | `QW/client/net_chan.c` (sequences); smoothing has none in id, QuakeSpasm or Ironwail (fetch FTEQW's first if it is to be followed)             | Harness: mispredictions under jitter fall by 9.5's threshold; no snap larger than its bound                                                                                                                                                                                                                  | M    |
| 9.12  | **Net diagnostics** (G5): `showpackets`, `showdrop`, a netgraph, loss in `ping` and the scoreboard                                                                                                     | `src/core/client/cl_parse.ts`, `src/games/quake/sbar.ts`, `src/core/draw/gl_screen.ts`, `src/core/net/net_main.ts`, tests                                                                                                                                                                                                                                            | `QW/client/cl_parse.c`, `QW/client/r_misc.c` and `gl_ngraph.c` `R_NetGraph`, `QW/client/net_chan.c`                                            | Tests of the counters; a browser check of the netgraph at 100 ms and 5 % loss                                                                                                                                                                                                                                | M    |
| 9.13  | **Rate, choke and timeouts** (G10, G7): a per-client byte budget, choke counts, a shorter `net_messagetimeout`, a move flood limit; prefix matching in `svClientCommandAllowed` (#294)                 | `src/core/server/sv_main.ts`, `src/core/server/sv_user.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/core/client/cl_parse.ts`, protocol files, tests                                                                                                                                                                              | `QW/client/net_chan.c` `Netchan_CanPacket`, `QW/server/sv_main.c`                                                                              | Harness: a client with a low `rate` gets fewer bytes without stalls; a flooding client is limited; a test of the prefix match; bench checksums change only as the PR explains                                                                                                                                | M    |
| 9.14a | **TURN and ICE** (S5): credentials of 1 h or less, refreshed by the joiner, ICE restart over the data channel; fix `browser-hosted-rooms.md`                                                           | `cloudflare/lobby/src/worker.js`, `lobby/lobby_rtc.ts`, `src/platform/browser/net/net_webrtc.ts`, `src/platform/browser/net/net_rtclobby.ts`, tests, `docs/design/browser-hosted-rooms.md`                                                                                                                                                                           | none (Icaro; WebRTC `restartIce`)                                                                                                              | Tests on the fake WebRTC: credentials refresh before expiry and an ICE restart keeps the session                                                                                                                                                                                                             | M    |
| 9.14b | **Lobby abuse** (S6): a room-name filter, a `BLOCKED_HOSTS` kill switch, per-IP caps in the Durable Object                                                                                             | `cloudflare/lobby/src/worker.js`, `lobby/lobby_rtc.ts`, `tests/cloudflare_lobby_test.js`, `lobby/tests/lobby_rtc_test.js`                                                                                                                                                                                                                                            | none (Icaro)                                                                                                                                   | Tests for each refusal                                                                                                                                                                                                                                                                                       | S-M  |
| 9.14c | **Untrusted names** (S7): confirm a non-default `?server=`, and check the `sky` and MD5 mesh fetches                                                                                                   | `src/platform/browser/url_config.ts`, the `sky` and MD5 fetch sites, tests                                                                                                                                                                                                                                                                                           | none (Icaro)                                                                                                                                   | Tests for each; the confirm in a browser check                                                                                                                                                                                                                                                               | S-M  |
| 9.15  | **Real devices and networks**: a phone hosts and a laptop joins over cellular; `mobile-roadmap.md`'s multiplayer checks; the #315 guest drop                                                           | new `docs/netplay-device-2026-12.md` (never written)                                                                                                                                                                                                                                                                                                                 | none (Icaro)                                                                                                                                   | The checks pass or are recorded with numbers from 9.3's metrics                                                                                                                                                                                                                                              | M    |
| 9.16  | **Fuzz malformed input** (S10): seeded malformed messages into the server's client-message parser and the client's server-message parser                                                               | new `tests/support/fuzz.js`, `tests/core/server/sv_user_test.js`, `tests/core/client/cl_parse_test.js`; a parser fix goes in its own PR                                                                                                                                                                                                                              | none (`audit/multiplayer-security.md` S10)                                                                                                     | Each parser takes a few thousand seeded cases on Icaro's base: no throw escapes, no hang, a bad client is dropped and a bad server message disconnects; every failure prints its seed                                                                                                                        | S    |
| 9.17  | **Brush entities in prediction** (G11): lifts and doors are predicted where they will be, not at their snapshot origin                                                                                 | `src/core/client/cl_pred.ts`, `src/core/client/cl_ents.ts` (if the physents are built there), `tests/core/client/cl_pred_test.js`, `tools/netplay/scenarios/` (a lift scenario)                                                                                                                                                                                      | `QW/client/cl_pred.c`, `QW/client/cl_ents.c` (`CL_SetSolidEntities`); Ironwail and QuakeSpasm have no client prediction                        | The baseline's lift cells (speeds 100, 150 and 400) meet the threshold `netplay-baseline-2026-12.md` sets, at the same seeds; doors checked the same way                                                                                                                                                     | M    |

**Rules.**

- Measure before fixing. Every fix (9.8 to 9.13) puts the harness's numbers
  before and after in its PR body, with the same seed and profile, against 9.5.
  `tools/bench/net_bench.js`'s checksums change only for a wire change, and the
  PR says why.
- Nothing new listens beyond `127.0.0.1`. Harness rooms bind `127.0.0.1`
  (`-ip`), network tests live in `tests/net/` and get `--allow-net=127.0.0.1`
  only, in `deno task test-net` (not part of `ci`, decision 7), and MCP over HTTP binds
  `127.0.0.1` only (decision 3). One exception, accepted 2026-12-04: in
  `deno task netplay-browser` (9.6, run by hand), Vite and the lobby bind
  `127.0.0.1`, but Chromium's WebRTC opens UDP sockets on every interface and
  announces `.local` names by mDNS while a run lasts; no Chromium flag limits it
  to loopback. Its peers still connect only over `127.0.0.1`.
- Injected loss and jitter take a seed, and every number carries its seed,
  profile and run count; real-time noise is given as a range.
- Wire changes go inside `PROTOCOL_ICARO` with `ICARO_REVISION` bumped, client
  and server together. Protocols 15, 666 and 999 and demo playback don't change.
- Server physics stays NetQuake, and prediction mismatches are fixed on the
  client, unless decision 4, taken after 9.5, says otherwise for G2.
- The dev security rules hold: nothing reachable from `src/app/main.ts` or
  `server/game_server.ts` imports `src/app/dev/` or `tools/netplay/`. Fake
  latency and loss touch only the player's own connection and are never set by a
  URL parameter or a remote `stuffcmd`.
- A CI "done when" uses only Icaro's base and LibreQuake.
- A step that cites Quakespasm-Spiked or FTEQW fetches its source first; this
  phase's evidence didn't.

**Decisions, 2026-12-04.** The maintainer answered the open questions:

1. **Approval.** 9.1 to 9.7 are approved; 9.8 to 9.15 are decided after 9.5's
   numbers. 9.16 was added and approved with decision 8.
2. **Harness transport.** A real WebSocket over `127.0.0.1`: it runs the real
   drivers, and it amends the dev tools' rule 5 for the harness's own rooms. No
   WebTransport in the harness.
3. **MCP over HTTP.** `127.0.0.1` only, with a bearer token kept in the data
   folder, an `Origin` check, one session and a rate limit; server-only tiers
   only while `sv.active`. Bots don't join public lobby rooms.
4. **G2, may the server change?** Decided after 9.5, between (a) per-move msec
   in `PROTOCOL_ICARO`, run move by move as QW's `SV_RunCmd` (it gives up "no
   msec, no speed-hack" and needs QW's msec check), (b) a faster dedicated
   `sys_ticrate` toward 1/72 (about 3.6 times the room CPU and bandwidth), and
   (c) keeping the server while the client replays in server-tick steps.
5. **Fake latency and loss** are engine cvars on the client: they hurt only the
   player's own connection, and 9.6 and players can use them.
6. **Remote players (G3)** are interpolated one snapshot behind by default
   (smooth, about 50 ms later at 20 Hz), with QW's extrapolation behind a cvar.
   9.5's G3 measurement confirms this before 9.9 runs.
7. **Network tests** run in `deno task test-net`, outside `ci`: they live in
   `tests/net/` (an exception to one test file per module), which `deno task
   test` ignores, and they get `--allow-net=127.0.0.1` only.
8. **Scope.** S3 (permanent servers) stays "not now". S10 gets a fuzzing step
   (9.16). G11 (lifts and doors) gets a row only if 9.5 shows it. Spectators
   (G8) are a later phase. The maintainer runs 9.15 on a phone and a cellular
   network; a session writes its checklist first.
9. **Harness home.** `tools/netplay/` and `deno task netplay`, kept apart from
   `tools/dev/`.

**Decisions, 2026-12-05,** after 9.5's numbers
(`netplay-baseline-2026-12.md`):

10. **Fixes approved.** 9.8 to 9.13 and 9.14a; 9.15
    stays the maintainer's. Each "done when" uses the baseline's thresholds.
11. **G2 (decision 4): option (c).** The server and its 20 Hz step stay; the
    client replays in server-tick steps (9.10). 9.5 measured a p95 of about 5
    units, small next to a 32-unit player, and a 72 Hz room costs about 3.6
    times the CPU. Revisit only if 9.10 can't meet its threshold.
    **Superseded** (#788, #790): the server runs each move for its own msec,
    and the dedicated server runs a fixed 60 Hz tick (about 1.8 times the
    20 Hz room's CPU and 2.9 times its bytes down).
12. **G3 (decision 6) stands.** 9.9 also stamps `msgtime` with the server's
    send time, as QW does (`QW/client/cl_ents.c` `CL_ParsePlayerinfo`); 9.5
    found it uses the arrival time, so remote players are barely extrapolated.
13. **G11 gets a row** (9.17), confirmed by 9.5.
14. **Two bugs 9.5 found are fixed outside the step table:** dedicated rooms
    never register `deathmatch`, so LibreQuake players all spawn on
    `info_player_start`; and the `net_fakelag` cvars record a move's sequence
    before the delayed send, so they report about twice the error that socket
    latency does. Both are fixed (#613, #614).

## Phase 10, decided 2026-12-06: Icaro apart from Quake

The maintainer approved every step below on 2026-12-06 (the decisions are
below).

**Goal.** Icaro is an engine other people build their own games on, and the code
shows it: a reader can tell which files are Icaro's own and which are ported,
and from where; a game chooses its own menus and HUD without editing the engine;
and what only Quake needs is in `games/quake/`. Quake, its mods and the
rerelease play as they do now.

**Target.** The layers stay. `games/` gets two more folders:

| Folder          | Holds                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `games/shared/` | What any Quake-format game can use: the menu toolkit, the options, keys, video, touch, advanced, maps, save and room screens, temp entities, room rules. Imports neither of the others.            |
| `games/icaro/`  | Icaro's own module: a plain main menu and a small HUD. The default for a game on Icaro's base, and the one a fork copies.                                                                           |
| `games/quake/`  | What only Quake needs: its main and single-player menus, status bars (`sbar.ts`, `sbar2.ts`), item bits, `give`, mission packs, the registered check, and the facts about its products and models. |

`games/icaro/` and `games/quake/` don't import each other.

There are no folders by origin (`winquake/`, `ironwail/`): one function often
mixes id's code with a QuakeSpasm or Ironwail change, so origin goes in each
file's header (10.1).

Each step is one session and one PR. Each keeps `deno task ci`,
`deno task layers` and `deno task smoke` green.

Quake's product facts (10.10) are in `src/games/quake/products.ts`. The data isn't
in `games/quake/content.ts`, as the step's row has it, because that file's state
and picture would join the launcher's bundle.

| id    | step                                                                                                                                                                                                                                                                                                                                                                                                                                                       | main files                                                                                                                                              | done when                                                                                                                                                                                                                                                                                                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10.1  | **Origins**: one header line in every `src/` file, `// Origin: Icaro` or `// Origin: WinQuake/sv_phys.c; Ironwail Quake/sv_phys.c`, replacing "Ported from", "Not in C" and the like there. Inline notes stay. `deno task layers --origins` prints files and lines by origin and folder, and the files without the line; it is a report, not a check. Comments only                                                                                        | every file in `src/`, `tools/layer_graph.js`, `AGENTS.md`                                                                                               | every file has the line; the report covers all of them; no code changes                                                                                                                                                                                                                                                                            |
| 10.2  | **Name check**: the layer test also fails on a new Quake name in code (not comments) in `core/` or `render/`: a content file, a mission pack, an item bit. Today's are in the baseline, and each later step removes some. Names the engine keeps (decision 1, and the `id1` directory) are listed in the checker, each with its reason                                                                                                                     | `tools/layer_graph.js`, `tools/layer_baseline.txt`, `tools/tests/layer_graph_test.js`                                                                   | a test tree with `"progs/ogre.mdl"` in `core/` fails, and the same name in a comment or in `games/` passes                                                                                                                                                                                                                                         |
| 10.3  | **Entry points take a game**: one table of server halves and one of client halves, so the dedicated server still loads no client module. What `engine_start.ts` takes from `menu.ts` goes through `GameClient`. `headless_host.ts` takes the modules as arguments, and only the outermost entry files import the tables, so a test can pass a stub. Quake's is the only row                                                                                | new `src/app/games.ts` and `src/app/client_games.ts`, `engine_start.ts`, `headless_host.ts` and its callers, `game_server.ts`, `game_module.ts`         | the entry points name no game (the agent waits for 10.9b); a stub `ClientGame` boots a headless client and runs a map with nothing from `src/games/` loaded                                                                                                                                                                                        |
| 10.4  | **Model, picture and sound names** come from the game: the player model, the models drawn double size or fully lit, the `r_nolerp_list` default, the recoloured menu picture, and the landing and splash sounds that server physics plays. Looked up at start or when a model loads, not per frame                                                                                                                                                         | `game_module.ts`, `cl_parse.ts`, `sv_main.ts`, `sv_phys.ts`, `gl_mesh.ts`, `gl_rmain.ts`, `render.ts`, `gl_draw.ts`, `games/quake/`                     | those names have left the baseline; bench checksums and Quake screenshots are unchanged                                                                                                                                                                                                                                                            |
| 10.5  | **Mission packs and the registered check** come from Quake's module. The check (`gfx/pop.lmp` and its table) is passed in by the entry point, because it depends on the base's content and not on the module chosen (decision 4). When it runs doesn't change yet. The flags and their directories are a table the entry point passes in, because arguments are read before any pak. `rogue`, `hipnotic` and `standardQuake` move to `games/quake/`       | `com_args.ts`, `com_args_state.ts`, `common.ts`, `host.ts`, `host_cmd.ts`, `cl_parse.ts`, `sv_main.ts`, `games/quake/`, `AGENTS.md`                     | the baseline has no names left; `-rogue`, `-hipnotic`, `-quoth` and `-game` give the same search path, config and HUD                                                                                                                                                                                                                              |
| 10.6a | **Shared menu toolkit**: `menu_list`, `menu_draw`, `menu_state`, `menu_cvars`, `menu_touch`, `menu_advanced`, `menu_maps`, and `cl_tent`, `room_rules`, `qc_services` and `protocol`, move to `games/shared/`. `menu_levels` (Quake's episodes) and `menu_maps`' mission-pack checks stay in `games/quake/`, passed in. The layer test holds the three folders to the imports above (decision 6).                                                          | `games/quake/menu_*.ts`, new `games/shared/`, `tools/layer_graph.js`, `server/tests/dedicated_server_graph_test.js` (it lists these paths)              | nothing in `games/shared/` imports `games/quake/`; menu tests pass                                                                                                                                                                                                                                                                                 |
| 10.6b | **Shared screens**: options, keys, video, setup, load and save, and the room screens leave `menu.ts` (3,414 lines) for `games/shared/`. Each takes its title picture and parent menu from the game                                                                                                                                                                                                                                                         | `games/quake/menu.ts`, `games/shared/`                                                                                                                  | Quake's menus draw and navigate as before (browser check, keyboard and touch)                                                                                                                                                                                                                                                                      |
| 10.7  | **`games/icaro/`**: a main menu (start or continue, load, save, rooms, options, quit) and a HUD of health and messages, both from the base's own art. A `csprogs.dat` HUD still replaces it. Same QuakeC profile and protocol id as Quake, since the message set is the same. Not chosen by default yet                                                                                                                                                    | new `src/games/icaro/`, the tables of 10.3, `base/` art if needed                                                                                       | Icaro's base plays with it headless and in a browser, and `games/icaro/` imports nothing from `games/quake/`; the PR lists what it had to work around                                                                                                                                                                                              |
| 10.8  | **A game chooses its module** (decision 3), and Icaro's base chooses `icaro`: the file goes in the base pak (`icaro/id1/pak0.pak`), never in `icaro/engine.pak`, which is mounted under every base. The dedicated server mounts its paks before it picks the game (today it sets the game first). The same file ends the need for `pop.lmp` (decision 4) and takes over from the marker `icaro-base.txt`, which is gone. The template and the guide follow | the entry points, `pak.ts`, `base/gen/`, `templates/game/`, `common.ts`, `host_cmd.ts`, `AGENTS.md`, `GAMEDEV.md`, `docs/base-content.md`               | browser, desktop, headless and dedicated server choose alike; Quake, LibreQuake and the rerelease still get `quake`; an unknown name warns and gets `quake`; a base of one's own with the file boots without `pop.lmp`, and so does a game directory on it; a modified game on id's shareware still stops, even if the game directory has the file |
| 10.9a | **Split the agent in place**: what it knows of Quake (weapons, items, keys, the game part of the RL view, the menu text) goes to files of its own in `games/quake/`, behind a part of `ClientGame`. `games/icaro/` supplies its own small one                                                                                                                                                                                                              | `games/quake/agent/`, `game_module.ts`, `cl_game.ts`, `games/icaro/`                                                                                    | `games/quake/agent/` imports nothing else from `games/quake/`; `window.icaro` and the MCP tools answer the same on LibreQuake, and work on Icaro's base                                                                                                                                                                                            |
| 10.9b | **Move the agent** to `core/agent/`. Mechanical                                                                                                                                                                                                                                                                                                                                                                                                            | `games/quake/agent/` and its importers in `src/app/`, `server/`, `tools/` and the tests                                                                 | no code changes but paths; the dedicated server doesn't load `core/agent/`                                                                                                                                                                                                                                                                         |
| 10.10 | **Content facts leave `platform/`**: which packs and bases exist, how each is recognised, its title and its licence notice become a data-only file in `games/quake/`, passed to the launcher, URL settings and game-data import by `app/`                                                                                                                                                                                                                  | `intro.ts`, `userdata.ts`, `url_config.ts`, `librequake.ts`, `platform/sys.ts`, `src/app/main.ts`, new `games/quake/content.ts`, `tools/layer_graph.js` | the launcher and Game data panel behave as before; the intro's bundle holds the data file and nothing else from `games/`; the name check covers `platform/` (decision 6)                                                                                                                                                                           |
| 10.11 | **Measure again**: rerun 10.1's and 10.2's reports, write up what 10.7 worked around, and say whether the engine is ready to be a package that games depend on                                                                                                                                                                                                                                                                                             | docs                                                                                                                                                    | this section and `vision.md` say what is left                                                                                                                                                                                                                                                                                                      |

**Rules.**

- Quake's behaviour doesn't change: cvar and command names, QuakeC builtins and
  fields, the `id1` directory, saves, configs and URL parameters stay. Bench
  checksums don't change.
- Protocols 15, 666 and 999 and demo playback don't change, and no step needs a
  `PROTOCOL_ICARO` change.
- What the game supplies is bound once, at start or at model load. No lookups by
  name and no allocations per frame.
- Code that moves keeps its names and its origin line; renames are their own
  PR.
- A directory move is its own mechanical PR (AGENTS.md, Git workflow). If 10.6a
  needs code changes before its files can move, they go in a PR before it.
- 10.4, 10.6b, 10.7, 10.8 and 10.10 need the `icaro-browser-check` skill.

**Decisions, 2026-12-06.** The maintainer's:

1. **A game is still a Quake-format game, for now:** QuakeC, BSP and Quake's
   entity fields. So `EntVars`, `GlobalVars`, the `STAT_*` numbers and the
   ammo and weapon fields of `svc_clientdata` stay in `core/`, as
   `design/engine-interfaces.md` decided, and the name check allows them.
2. **The boundary is enforced** by extending the existing layer test (10.2), for
   `core/` and `render/`.
3. **A game chooses its module with a one-line file in its pak,**
   `icaro-module.txt`, holding `icaro` or `quake`, found through the normal
   search path. Icaro's base has one, so a game on it gets `icaro` unless its own
   pak says `quake` (for one built on LibreQuake's QuakeC, with its weapons and
   ammo). Content without the file gets `quake`, so no Quake mod changes. The
   name is looked up in 10.3's table, so a pak can't load code.
4. **The same file settles `pop.lmp`.** A base whose own pak has
   `icaro-module.txt` is not id's data: neither it nor a game directory on it
   needs `gfx/pop.lmp`, whichever module is chosen, and `registered` stays 0. So
   a game with its own base needs neither id's picture nor Icaro's base. Only the
   base's file counts here. One in a game directory chooses the module but
   doesn't lift the check, so id's rule that modified games need the registered
   version still holds over its shareware. Over a base without the file, the
   check is id's and QuakeSpasm's, as now.
5. **Icaro's base may look different.** From 10.8 a first visit shows Icaro's own
   menus and HUD.
6. **The layer test covers more than decision 2:** Quake names in `platform/`
   once 10.10 has emptied it, and the imports between `games/shared/`,
   `games/icaro/` and `games/quake/` from 10.6a on.

**Not planned here.** Game logic in TypeScript, other map or model formats, and
the engine as a package: the first two reopen decision 1, and the third needs a
second game to show which interfaces are stable (10.11).

### Measured again (10.11), 2026-12-07

At `dev` `a6da4f4`. **The engine is ready to fork and build a game in. It is not
ready to be a package that games depend on.**

**Names.** `deno task layers` finds no Quake names in `platform/`, `core/` or
`render/`. The same check on 10.1's merge (`932b0f3`) finds 52: 32 in `core/` and
`render/`, 20 in `platform/`. It knows content files, pack directories and item
bits, but not titles, `rerelease`, `librequake` or entity class names, so zero
doesn't mean the engine knows nothing of Quake (see "What is still Quake's").

**Origin.** Every file in `src/` has an Origin line the report recognises.

| Folder          | Icaro only, files | Icaro only, lines | With ported code, files | With ported code, lines |
| --------------- | ----------------: | ----------------: | ----------------------: | ----------------------: |
| `platform/`     |                41 |            18,723 |                       8 |                   6,805 |
| `core/`         |                22 |             7,906 |                      90 |                  58,643 |
| `render/`       |                 7 |             1,380 |                      32 |                  17,982 |
| `games/shared/` |                 6 |             1,493 |                      17 |                   5,210 |
| `games/quake/`  |                 3 |               686 |                      12 |                   4,031 |
| `games/icaro/`  |                 5 |               455 |                       2 |                     454 |
| `app/`          |                13 |             2,455 |                       2 |                     771 |
| Total           |                97 |            33,098 |                     163 |                  93,896 |

At 10.1's merge, 85 of 233 files were Icaro's only. The line counts are of whole
files: a file with one ported function counts as ported.

**Trial: a third module.** A renamed copy of `games/icaro/` (seven files, 909
lines), in throwaway copies of the engine, with the 13 tests of
`tests/games/icaro/icaro_game_test.js` run against it on the headless host:

- **In a fork:** a folder in `src/games/` and two lines in each of
  `src/app/games.ts` and `src/app/client_games.ts`. The layer check passes, the
  browser's and the dedicated server's entry points type-check, and the tests
  pass.
- **Outside the engine's folder, with no engine file changed:** the tests pass
  too, because `headless_init` takes the game as an argument. The browser
  (`engine_start.ts`) and the dedicated server (`game_server.ts`) don't: they
  read the two tables.

It was not run in a browser or on a dedicated server. A copy also can't show what
a game of a different kind would need.

**What 10.7 worked around.** Settled since: choosing the module and the saved
settings (10.8), and the agent (10.9a, 10.9b). Still there:

- The touch overlay always has the fire and weapon buttons, with Quake's
  impulses.
- `svc_sellscreen` runs `help`, a command only Quake's module has.
- The shared screens need Quake's box pictures (`gfx/box_*.lmp`, `bigbox.lmp`)
  and menu sounds (`misc/menu*.wav`) in the game's content.
- `comListMaps` leaves out maps of 32 KB or less unless asked, as QuakeSpasm
  does, so the `maps` command misses a game's small maps. Icaro's room menu asks.
- The room menu wants episodes, so Icaro's module has one, "All levels".
- The temp entities are Quake's, sounds included (`wizard/hit.wav`,
  `hknight/hit.wav`), and so are the mission packs and the registered check
  (`gameContent`), whichever module runs.

**What is still Quake's,** besides decision 1's formats and fields:

- **The launcher and the page:** their wording, the LibreQuake installer, and the
  Game data panel, which takes no game on Icaro's base. A fork edits
  `intro.ts`, `userdata.ts`, `web/index.html` and `web/manifest.webmanifest`.
  #710 lists the rest of `platform/`.
- **Saved data:** the keys start with `quake_`. Renaming them would lose players'
  saves and settings unless the old ones are read too.
- **The agent's navigation:** it knows Quake's doors, lifts, buttons and
  teleporters by class name, so a game with its own class names gets less help.

**Before it can be a package:**

1. The browser and the dedicated server take the game from their caller, as the
   headless host does, along with its products and the launcher's text.
2. A stated interface. `games/icaro/` and `games/shared/` import 154 names from 41
   files of `core/` and `platform/`, and nothing says which of them a game may
   rely on.
3. Something to depend on: `package.json` is private, with no exports, version
   or built library.

None of these is planned. The first is useful to forks by itself. The second
needs a real second game: Icaro's module was written beside the interface, so it
can't show which parts are stable.

## Phase 11, decided 2026-12-12: Icaro as a package

The maintainer made the decisions below on 2026-12-12. Each step is approved on
its own row before it starts.

**Why.** The maintainer decided on 2026-12-12 to park the fork route (#1118) and
aim for a package that a game depends on, with a manifest per game.
quake.anglezarke.games and its servers are the engine's showcase: one app built
on the packages, not the engine itself.

**Goal.** A game is an app that depends on Icaro's packages and has a
`game.json`. The engine takes the game from the app (its manifest and modules)
instead of from built-in tables. The hosts are the app's own: the showcase's
browser, desktop and server hosts are one app's, and another game brings its
own, starting from a copy of the starter app's (decision 9). Quake, its mods and the
rerelease play as they do now.

**Pre-release.** There are no players yet, so nothing keeps a saved key, URL,
file path or format of Icaro's own for compatibility. Quake's formats,
protocols, cvars and QuakeC stay as AGENTS.md has them.

**Target.**

```
packages/
  engine/        src/platform, core, render, games/shared; the engine pak
                 (base/engine/ and its generator), mounted below every game;
                 the QuakeC contract (defs.qc's system globals and fields)
  quake-compat/  src/games/quake: menus, HUD, mission packs, registered check, products
apps/
  showcase/      quake.anglezarke.games: game.json; Icaro's own game (the
                 module in src/games/icaro and the rest of base/: its content,
                 QuakeC and generators); src/app/ (the composition roots and
                 module table) and the launcher (intro.ts); web/ (build, sw.js,
                 index.html, icons, the Cloudflare workers); desktop/; server/
                 (with its Dockerfile and room config); lobby/
  starter/       the smallest game on the packages: a game.json, a one-room
                 game with its own module, and a browser host. What a new game
                 copies instead of the showcase
tools/, gamedata/, tests/support/   workspace-level dev and test infrastructure
```

A Deno workspace (`server/` is a member already) with npm workspaces alongside
for Vite and Electron. Workspace imports enforce the package boundaries;
`deno task layers` still enforces the layers inside `engine`.

**Decisions.**

1. **Hosts** are part of the showcase app, not packages. A game brings its own.
2. **Quake's package** is `quake-compat`, in the repository and when published.
3. **Saved keys** and cache names take the game's id from its manifest. The
   `quake_` prefix goes, with no migration (pre-release).
4. **Publishing**: a workspace only until the starter (11.10) runs; JSR after.
5. **`games/shared/`** stays in `engine` while every game uses Quake's formats.
6. **No `icaro` package**: Icaro's game is the showcase's, as another game's
   module and content are its own app's. If games ever build on Icaro's base as
   mods build on `id1`, it can become one then.
7. **`quake-compat` is a package**, not the showcase's, because more than the
   showcase depends on it: about 50 of the engine's test files boot the engine
   with Quake's module (30 under `tests/core/`), which is how Quake is the
   engine's test suite; and a game built on Quake's or LibreQuake's QuakeC, the
   commonest kind of Quake-format game, wants Quake's HUD and menus. The
   showcase is one of its users.
8. **The QuakeC contract is the engine's**: the system globals and fields of
   `defs.qc` (up to `end_sys_fields`), which the engine reads by offset and
   checks by CRC (`PROGHEADER_CRC`), ship with `engine`, for every game's
   QuakeC to include.
9. **A starter app**: a new game copies `apps/starter/`, not the showcase. CI
   builds and runs it, so it is the check that a game needs no edit in
   `packages/`.

**The manifest** holds what the engine needs to know about a game: its id and
name, its modules and the default module, its bases, the default base and the
room base, the installer for a base it can download (LibreQuake's pinned
releases), and where its paks are. The showcase's hosts may read fields of
their own from the same file (branding, servers); the engine ignores them.

**Steps.** 11.1 to 11.8 come before the move (11.9), so the move is renames
only: moved first, each fact still hard-coded becomes an import from `engine`
into the app or `quake-compat`, a cycle. Each step is one session and one PR and
keeps `deno task ci`, `deno task layers` and `deno task smoke` green. The facts
below were checked on 2026-12-12 at `dev` `2bf3027`.

| id   | step | done when |
| ---- | ---- | --------- |
| 11.1 | **Manifest**: a `GameManifest` type, parser and checks in `engine`, with no DOM at import time, and the showcase's `game.json` at the root (moved in 11.9). Nothing reads it yet | a test parses `game.json` and finds today's hard-coded values in it |
| 11.2 | **Entry points take the game** from their caller, as `headless_host.ts` does: `engine_start.ts`, `server_worker.ts` and `server/game_server.ts` stop importing `src/app/games.ts` and `client_games.ts`, and take the manifest and the module table instead. `gameContent` comes from the module chosen, not `quakeContent` for every module | only the outermost entry files import the table; the dedicated server still loads no client module |
| 11.3 | **Products for any game**: `products_port.ts` loses its LibreQuake, shareware, registered and rerelease fields for the manifest's list of bases, and Icaro's base joins it (`URLCFG_BASE_DIRS`, `DATA_BASES`, `sw.js`'s `BASE_PAK`) | `url_config.ts` and `data_files.ts` name no base |
| 11.4 | **One place per fact**: LibreQuake's pinned release is written out again in `desktop/files.js` and the LibreQuake worker beside `librequake_release.ts`, and the mission-pack flags are listed again in `desktop/args.js`, `server/game_server.ts`, `room_process_manager.ts` and `lobby/lobby_server.ts` beside `products.ts`. The build (`game_ship.js`) imports `quakeProducts` directly | the pin is the manifest's installer; the hosts and the build get the flags from `quake-compat` |
| 11.5 | **Saved keys and cache names** from the manifest's id: `save_names.ts`'s `quake_` prefix and `sw.js`'s `icaro-` cache names. No migration | two games on one origin don't share saves, settings or caches |
| 11.6 | **The engine's exports**: what a host calls (start the browser client, start a dedicated server, start a headless host) is one entry module in `src/` that takes a manifest and modules, and nothing outside `src/app/` and the hosts imports past it. The launcher (`intro.ts`, imported only by `src/app/main.ts`) is the showcase's | the showcase's hosts import the engine only through that module |
| 11.7 | **The QuakeC contract**: `defs.qc`'s system globals and fields (up to `end_sys_fields`) become a file of their own beside the engine's progs code, and the base's `defs.qc` and `progs.src` include it. The compiled `progs.dat` doesn't change | the base's `progs.dat` and `progs.sha256` are unchanged, so it still passes the engine's `PROGHEADER_CRC` check |
| 11.8 | **Engine tests without Icaro's base**: the 10 test files that mount it (`TD_MountBase`; 7 under `tests/core/`) get a small fixture base that the test support builds for itself, holding only what the engine needs to start and load a map. A test that needs Icaro's real content goes to the showcase's tests | no test of `engine` reads `base/` outside the engine pak's sources |
| 11.9 | **The move** into `packages/` and `apps/showcase/`: import maps, `LAYERS`, each package's tests beside it, CI. Mechanical, in its own PRs, opened only while no other PR touches `src/` | `deno task ci` passes with only renames and import paths in the diff |
| 11.10 | **The starter app**: `apps/starter/`, the smallest game on the packages: a `game.json`, a one-room map, QuakeC that includes the engine's contract, a game module of its own on `games/shared/`, and a browser host built on 11.6's entry module. CI builds it and a test loads its map on the headless host. Measured as 10.11 was, with which of the issues in "Not in this phase" it hits | it needs no edit in `packages/` |

Not in this phase: the touch overlay's Quake impulses, `svc_sellscreen`'s
`help`, the shared screens' Quake pictures and sounds, the room menu's episodes
and the agent's class names ("What is still Quake's", above); 11.10 says which of
them a second game hits. Nor is a tools package for game makers: the pak and
wad writers, the text-to-pak generators, the dev server's data-folder plugin,
the dev MCP tools and the headless host for tests stay in `tools/` and the
showcase, so a game made outside this repository has none of them yet. That
is a later phase.
