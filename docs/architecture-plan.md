# Architecture plan

The current plan: the layers `src/` is in, what is left from earlier phases, how
steps are run, and Phase 9 (multiplayer, done). No later phase is decided yet.
`deno task layers` checks the layer rule; its
baseline (`tools/layer_baseline.txt`) is empty.

History, in `archive/`:

- `architecture-phases-2026-12.md`: why the target changed in 2026-12, and
  Phases 2 to 8 as decided, with their step tables, progress and handovers. Code
  comments that cite a numbered step such as 6.6 or "Phase 4, decided" mean this
  file.
- `architecture-plan-2026-11.md`: the first plan, with its file-by-file
  assignment, the server cut, steps 1 to 16 and open questions. Code comments
  that cite "step N" mean its steps.

## Status

Phases 2 to 8 are done, and no import cycles are left (`deno task layers`). Left
from them:

- Phase 6: a low-end device is still unmeasured; 6.D measured a flagship phone
  (`perf/perf-device-2026-12.md`).
- Found in Phase 7, not yet steps: listening to `snd_waterfx`, which needs a
  person; larger lightmap blocks (#497); in portrait, the menu's width limits
  its scale, so the Maps and Mods rows are only 16 to 20 CSS px apart (#506).
  Music in paks (#485) needed no change (#537).

Phase 9, multiplayer, is done. Waves A to C are done: 9.1 (#600),
9.2 (#597), 9.3 (#598), 9.7 (#599), 9.16 (#601; the two client bugs it found
are fixed, #607), 9.4 (#603), 9.5 (#611) and 9.6 (#606). So are 9.14b (#609),
9.14c (#610), 9.8 (#615), 9.12 (#616), 9.14a (#618), 9.9 (#620), 9.10 (#622), 9.11 (#623), 9.13 (#624; its low-`rate`
prediction follow-up, #627) and 9.17 (#625). Decisions 10 to 14 were taken after
9.5's numbers (#612). Both bugs in decision 14 are fixed: dedicated rooms
register `deathmatch`, `coop`, `teamplay` and `skill` (#613), and `net_fakelag`
records a move's sequence as the driver sends it (#614). 9.15, real devices
and networks, was checked by the maintainer on 2026-12-05, without recorded
numbers. The `netstats` console command (#629) prints 9.3's metrics, with ping,
loss and choke, in any build, so real devices can record them.

Since Phase 9, each area of the repository has one folder, with its tests:
`base/` (#665), `gamedata/` (#666), `lobby/` with its Worker in `lobby/worker/`
(#667), and `web/` with the client build and its Worker (#668). The headless
client is `src/app/headless_host.ts`, and the server's, the tools' and the
desktop app's tests are in `server/tests/`, `tools/tests/` and `desktop/tests/`
(#669). Phase 9's rows name the files where they were when each step was built.

Inside `src/`, `core/` has folders for `model/`, `net/` and `progs/` beside
`client/` and `server/`; drawing, fog and sound, which the dedicated server never
loads, are in `core/client/`, and the agent code is in `games/quake/agent/`
(#675). The LibreQuake release that `gamedata/fetch_data.js` reads is in
`platform/`, so the script loads no browser module (#676). The storage, user
data, hidden-tab and URL-config ports each have a file in `platform/` (#677).

## Target, 2026-12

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

## How steps are run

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

## Phase 9, decided 2026-12-04: multiplayer

Done 2026-12-05: every step below is done (see Status above). Decided
2026-12-04 (the decisions are below): 9.1 to 9.7 and 9.16 were approved first;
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

**Evidence.** In `design/multiplayer-design-2026-12.md`: how the transports,
`PROTOCOL_ICARO`, the server, prediction and rooms work; gaps G1 to G12 against
QW, QuakeSpasm and Ironwail; the open audit findings (S2, S3, S5, S6, S7, S10);
and a baseline (300 multiplayer tests pass; about 4.1 KB/s down and 1.5 KB/s up
for one loopback player). In short:

- Nothing has measured netcode under latency or loss; no tool injects them, no
  headless client reached a remote server (`headless_host.ts` was loopback only
  until 9.1),
  and no test pairs two real engines over a remote transport. The audit calls a
  netem-style test "the first thing to do".
- By reading, the likeliest player-visible gaps are: input edges (impulses,
  short taps) dropped when moves coalesce at the server (G1); remote players
  stepping at the dedicated server's 20 Hz (G3); the server's 50 ms step against
  the client's 13.9 ms replay (G2); inferred acks and no smoothing (G4); and no
  netgraph or loss display (G5). None is confirmed in play.
- MCP over HTTP was moved here because it listens on the network
  (`design/agent-tools-design-2026-12.md`).

Each step is one session and one PR, at most about 20 files. Each keeps
`deno task ci`, `deno task layers` and `deno task smoke` green; a step that
adds or changes a network test also runs `deno task test-net` and gives its
count in the PR body. 9.1 to 9.7 and 9.16 were approved first. 9.8 to 9.15,
the homes for the gaps and findings, were decided after 9.5's numbers; their
"done when" names the measurement, and 9.5 set its threshold.

| id    | step (goal)                                                                                                                                                                             | files                                                                                                                                                                                                                                                                                                                   | reference                                                                                                                                      | done when                                                                                                                                                                                                                                                                                                    | size |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| 9.1   | **Headless remote client**: `headless_host.ts` connects to a room over WebSocket, and the room servers take a bind address (`-ip`) **Done (#600)**: `headless_init({ websocket: true })`, `headless_connect` and `headless_run` join a room; rooms take `-ip`; `deno task test-net` runs `tests/net/`. | `server/headless_host.ts`, `server/game_server.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `server/quic_listen.ts`, `server/README.md`, new `tests/net/headless_remote_test.js`, `tools/layer_baseline.txt` (if the client driver adds an edge), `deno.json` (`test` ignores `tests/net/`; new `test-net`, decision 7), `AGENTS.md` | `WinQuake/net_wins.c` `WINS_Init` (`-ip`); the client is Icaro's (`tools/room/room_bench.js` already drives a room through `net_websocket.ts`) | A test starts a room with `-ip 127.0.0.1` on Icaro's base `start`; a headless client in another process signs on over WebSocket, moves, and predicts (`sv.active` false); nothing listens on another address                                                                                                 | M    |
| 9.2   | **Fake latency, jitter and loss, and net counters**: client-side cvars on the player's own connection, seeded; `net_stats` counts again **Done (#597)**: `net_fakelag`, `net_fakejitter`, `net_fakeloss` and `net_fakeseed` (`server/README.md`, Testing a bad network); `net_stats` prints message totals again. | `src/core/net_main.ts`, `src/core/net.ts` (the counters, constant 0 today), new `tests/net_fakelag_test.js`                                                                                                                                                                                                             | `WinQuake/net_main.c` counters, `WinQuake/net_dgrm.c` `NET_Stats_f`; the fake cvars have no reference in id, QuakeSpasm or Ironwail (Icaro)    | Tests: a seeded profile delays both directions by the set latency and jitter and drops the set fraction of unreliables; the loopback driver is untouched; `net_stats` shows non-zero counts; the cvars can't be set by URL or a remote `stuffcmd`                                                            | S-M  |
| 9.3   | **Prediction error and remote-player metrics**: per acknowledged move, predicted against server origin; per snapshot, how far each remote player moved; read by scripts **Done (#598)**: preallocated rings in `cl_pred.ts`, read by `src/app/dev/netplay.ts`. | `src/core/client/cl_pred.ts` (a preallocated ring), new `src/app/dev/netplay.ts` (read-only), `tests/cl_pred_test.js`                                                                                                                                                                                                   | `QW/client/cl_pred.c` `CL_PredictMove`, `QW/client/cl_ents.c` `CL_LinkPlayers` (no metric there; Icaro)                                        | A test feeds known server states and gets the expected errors, 0 for an exact replay; no allocation per frame; nothing the game or `game_server.ts` reaches imports the reader; bench checksums unchanged                                                                                                    | S    |
| 9.4   | **Multi-client harness**: `deno task netplay <script>` starts one room on `127.0.0.1` and N headless clients, each with its own profile, and returns their metrics **Done (#603)**: 1 to 16 headless clients, each with its own `net_fakelag`, `net_fakejitter`, `net_fakeloss` and seed; per client it prints prediction error, remote-player steps, bytes each way and loss (`tools/netplay/README.md`). Clients join one at a time, since Icaro's base maps have one spawn and no telefrag (a base-content gap). It measures neither room CPU nor input edges, and can't set the room's `sys_ticrate`, all of which 9.5 needs. | new `tools/netplay/{run,room,client_child}.ts`, new `tools/netplay/README.md`, `deno.json`, `AGENTS.md`, new `tests/net/netplay_run_test.js`; `design/agent-tools-design-2026-12.md` (rule 5, decision 2)                                                                                                                   | none (Icaro); `tools/room/room_bench.js`, `tools/dev/` (read only)                                                                             | A test on Icaro's base: a room, three clients (one at 100 ms and 5 % loss, seeded), 3 s of scripted moves; all sign on and return prediction error, bytes each way and loss; the room and children exit; a rerun with the same seed falls within the noise the README states                                 | M    |
| 9.5   | **Netplay baseline**: the four first measurements of the design note, so the fixes are ranked by numbers **Done (#611)**: `netplay-baseline-2026-12.md`. G1, G2, G3 and G11 confirmed, G4's symptom confirmed; it sets the thresholds for 9.8 to 9.13.                                                                                | new `docs/netplay-baseline-2026-12.md`, new `tools/netplay/scenarios/baseline.js`, `docs/README.md`, `design/multiplayer-design-2026-12.md` (G rows confirmed or refuted)                                                                                                                                               | the design note's references per gap                                                                                                           | On LibreQuake deathmatch maps with 2, 4 and 8 clients at 0, 50, 100 and 200 ms, with and without jitter and loss: impulses and taps that arrive (G1), prediction error (G2, G4, at two tick rates), remote-player step (G3), bytes and room CPU; each G confirmed or refuted; thresholds set for 9.8 to 9.13 | S-M  |
| 9.6   | **Browser-hosted room, two pages**: a host page and a guest page over WebRTC with a local lobby, the guest at an injected profile **Done (#606)**: `deno task netplay-browser` plays a browser-hosted room with a host page and a guest page at 100 ms and 5 % loss, and reports the guest as the 9.4 harness does (`tools/netplay/README.md`).                                                       | new `tools/netplay/browser.ts`, `tools/netplay/README.md`; `tools/dev/browser_backend.js` (read only)                                                                                                                                                                                                                   | none (Icaro; `browser-hosted-rooms.md`)                                                                                                        | A host (`?listen=4`) and a guest on local Vite and `lobby_rtc.ts` (`127.0.0.1`), the guest at 100 ms and 5 %: its prediction error and bytes reported as in 9.4; the host page hidden for 60 s keeps the guest playing (S2, desktop only)                                                                    | M    |
| 9.7   | **MCP over HTTP for the play server**, as decision 3 sets **Done (#599)**: `deno task agent-mcp --http`, Streamable HTTP on `127.0.0.1`. | `server/agent_mcp.ts`, new `server/agent_mcp_http.ts`, `tools/layer_graph.js` (its `LAYERS` row), `deno.json`, `server/deno.json`, `docs/design/agent-interface.md`, new `tests/agent_mcp_http_test.js`                                                                                                                        | the MCP specification's Streamable HTTP transport; no Quake reference                                                                          | `deno task agent-mcp --http` serves the stdio tools; tests show it binds `127.0.0.1` by default and refuses a missing token, a foreign `Origin`, a second session and a flood; server-only tiers refused unless `sv.active` (`agent-interface.md`)                                                           | M    |
| 9.8   | **Keep input edges** (G1): a non-zero impulse and the button edges survive when moves coalesce, or every move reaches the server **Done (#615)**: a server reads every queued move (up to 32 in a row) and holds for that frame any button one of them pressed; no wire change.                                                        | `src/platform/net_channel.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/platform/browser/net_webrtc.ts`, `src/core/server/sv_user.ts`, `tests/net_channel_test.ts`, `tests/net_websocket_test.js`                                                                                    | `WinQuake/sv_user.c` `SV_ReadClientMessage`, `SV_ReadClientMove`; `QW/server/sv_user.c` `SV_ExecuteClientMessage`                              | A test queues a move with impulse 7, then a plain move, before one server read, and the impulse and a jump tap arrive; in the harness every impulse arrives at 0 % loss                                                                                                                                      | S    |
| 9.9   | **Smooth remote players** (G3): interpolate them between snapshots as decision 6 sets, and send their jump state **Done (#620)**: other players are drawn one snapshot behind by default (`cl_predict_players 1` gives QW's extrapolation, now stamped with the send time), and `PROTOCOL_ICARO` revision 2 sends their jump button.                                                                     | `src/core/client/cl_pred.ts`, `src/core/client/cl_main.ts`, `src/core/server/sv_main.ts`, `tests/cl_pred_test.js`, `tests/protocol_icaro_test.js`                                                                                                                                                                       | Ironwail `cl_main.c` `CL_LerpPoint`; `QW/client/cl_ents.c` `CL_LinkPlayers`                                                                    | Harness: remote-player step per snapshot under 9.5's threshold at 20 Hz; a browser check of a guest watching a moving host                                                                                                                                                                                   | M    |
| 9.10  | **Server and client step alike** (G2), by the option decision 4 picks **Done (#622)**: against a server whose frames are longer than 1/48 s the client replays in server frames (decision 11, option c), client only, with the frame's length and phase taken from snapshot times and acks. Prediction error p95 on a 20 Hz room, clean, lag 100, fell from 4.7 to 5.3 units to 0.4. | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/server/sv_user.ts`, `src/core/protocol_defs.ts` (`ICARO_REVISION`), `src/games/quake/protocol.ts`, `server/game_server.ts`, tests                                                                                                                | `QW/server/sv_user.c` `SV_RunCmd`; `QW/client/cl_pred.c` `CL_PredictUsercmd`                                                                   | Harness: prediction error p95 at 100 ms under 9.5's threshold; protocols 15, 666 and 999 and demo playback unchanged                                                                                                                                                                                         | L    |
| 9.11  | **Exact acks and smoothed corrections** (G4): a move sequence in `PROTOCOL_ICARO`, and a correction decays instead of snapping **Done (#623)**, judged by the drawn view (the user's decision, 2026-12-05): `PROTOCOL_ICARO` revision 3 numbers the moves (`svc_moveack`), a fast server's state is replayed past its acknowledged move by the server time it holds, and a correction decays in the drawn view. At 72 Hz with jitter and lag 100 the drawn view's correction p95 fell from 5.0 to 1.13 units (1.30 on the bad link), but the error per acknowledged move is still 4.41 (4.56 on the bad link), over the row's thresholds; a server change is left for later, only if play shows a problem. | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/client/view.ts`, `src/core/server/sv_user.ts`, `src/core/server/sv_main.ts`, protocol files, tests                                                                                                                                               | `QW/client/net_chan.c` (sequences); smoothing has none in id, QuakeSpasm or Ironwail (fetch FTEQW's first if it is to be followed)             | Harness: mispredictions under jitter fall by 9.5's threshold; no snap larger than its bound                                                                                                                                                                                                                  | M    |
| 9.12  | **Net diagnostics** (G5): `showpackets`, `showdrop`, a netgraph, loss in `ping` and the scoreboard **Done (#616)**: `showpackets`, `showdrop`, `r_netgraph`, and loss on your own scoreboard row and in `ping`, counted from the transports' sequence numbers (server to client only). Loss toward the server and other players' loss are not shown: both need a protocol change.                                                                                      | `src/core/client/cl_parse.ts`, `src/games/quake/sbar.ts`, `src/core/client/gl_screen.ts`, `src/core/net_main.ts`, tests                                                                                                                                                                                                 | `QW/client/cl_parse.c`, `QW/client/r_misc.c` and `gl_ngraph.c` `R_NetGraph`, `QW/client/net_chan.c`                                            | Tests of the counters; a browser check of the netgraph at 100 ms and 5 % loss                                                                                                                                                                                                                                | M    |
| 9.13  | **Rate, choke and timeouts** (G10, G7): a per-client byte budget, choke counts, a shorter `net_messagetimeout`, a move flood limit; prefix matching in `SV_ClientCommandAllowed` (#294) **Done (#624)**: a `rate` byte budget per client (QW `Netchan_CanPacket`, default and most 100000 bytes a second), held-back snapshots counted in `svc_chokecount` (`PROTOCOL_ICARO` revision 4) and shown by `showdrop`, `r_netgraph` and `ping`, `net_messagetimeout` 65, a move flood limit of 90 a second with a burst of 144, and `SV_ClientCommandAllowed` matching whole words. At a low `rate`, prediction takes the server's frame from each snapshot gap divided by one more than its `svc_chokecount` (#627). | `src/core/server/sv_main.ts`, `src/core/server/sv_user.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/core/client/cl_parse.ts`, protocol files, tests                                                                                                                                 | `QW/client/net_chan.c` `Netchan_CanPacket`, `QW/server/sv_main.c`                                                                              | Harness: a client with a low `rate` gets fewer bytes without stalls; a flooding client is limited; a test of the prefix match; bench checksums change only as the PR explains                                                                                                                                | M    |
| 9.14a | **TURN and ICE** (S5): credentials of 1 h or less, refreshed by the joiner, ICE restart over the data channel; fix `browser-hosted-rooms.md` **Done (#618)**: TURN credentials last 1 h at most, a joiner renews them halfway through and restarts ICE, signalled over the reliable data channel. Tested on the fake WebRTC only; a path that carries nothing can't be restarted this way.                                            | `cloudflare/lobby/src/worker.js`, `server/lobby_rtc.ts`, `src/platform/browser/net_webrtc.ts`, `src/platform/browser/net_rtclobby.ts`, tests, `docs/design/browser-hosted-rooms.md`                                                                                                                                            | none (Icaro; WebRTC `restartIce`)                                                                                                              | Tests on the fake WebRTC: credentials refresh before expiry and an ICE restart keeps the session                                                                                                                                                                                                             | M    |
| 9.14b | **Lobby abuse** (S6): a room-name filter, a `BLOCKED_HOSTS` kill switch, per-IP caps in the Durable Object **Done (#609)**: both browser-room lobbies refuse a public room whose name holds a link or a blocked word, refuse to host for an IP in `BLOCKED_HOSTS`, and cap each IP's idle sockets at 4.                                                                              | `cloudflare/lobby/src/worker.js`, `server/lobby_rtc.ts`, `tests/cloudflare_lobby_test.js`, `tests/lobby_rtc_test.js`                                                                                                                                                                                                    | none (Icaro)                                                                                                                                   | Tests for each refusal                                                                                                                                                                                                                                                                                       | S-M  |
| 9.14c | **Untrusted names** (S7): confirm a non-default `?server=`, and check the `sky` and MD5 mesh fetches **Done (#610)**: a `?server=` other than the page's default is asked about once per page load, and skybox and MD5 model names that could leave their folder or name a scheme or origin are refused (`URLCfg_AssetPathIsSafe`).                                                                                    | `src/platform/browser/url_config.ts`, the `sky` and MD5 fetch sites, tests                                                                                                                                                                                                                                              | none (Icaro)                                                                                                                                   | Tests for each; the confirm in a browser check                                                                                                                                                                                                                                                               | S-M  |
| 9.15  | **Real devices and networks**: a phone hosts and a laptop joins over cellular; `mobile-roadmap.md`'s multiplayer checks; the #315 guest drop **Done**: the maintainer checked the deployed build (`dev` at `5605de3`, 2026-12-05) on real devices and reported it all working. No numbers were recorded and `docs/netplay-device-2026-12.md` wasn't written.                                            | new `docs/netplay-device-2026-12.md`                                                                                                                                                                                                                                                                                    | none (Icaro)                                                                                                                                   | The checks pass or are recorded with numbers from 9.3's metrics                                                                                                                                                                                                                                              | M    |
| 9.16  | **Fuzz malformed input** (S10): seeded malformed messages into the server's client-message parser and the client's server-message parser **Done (#601)**: the server held. The two client bugs the fuzz found are fixed (#607): a lightstyle, scoreboard or colormap index read past the end of a message, and an `svc_setview` number no entity can have, are now a `Host_Error`; the client fuzz runs with no allowances. | new `tests/support/fuzz.js`, `tests/sv_user_test.js`, `tests/cl_parse_test.js`; a parser fix goes in its own PR                                                                                                                                                                                                         | none (`audit/multiplayer-security.md` S10)                                                                                                     | Each parser takes a few thousand seeded cases on Icaro's base: no throw escapes, no hang, a bad client is dropped and a bad server message disconnects; every failure prints its seed                                                                                                                        | S    |
| 9.17  | **Brush entities in prediction** (G11): lifts and doors are predicted where they will be, not at their snapshot origin **Done (#625)**: the client takes each lift's and door's velocity from the last two snapshots, moves it on during the replay and draws it at the view's time, 48 units past the snapshot at most. On a lift the mean error is at most 1 unit and p95 at most 1.5 in 10 of 12 cells; the two misses are at speed 400, where at 20 Hz and 100 ms of lag the view can also snap about 70 units as a lift starts. | `src/core/client/cl_pred.ts`, `src/core/client/cl_ents.ts` (if the physents are built there), `tests/cl_pred_test.js`, `tools/netplay/scenarios/` (a lift scenario)                                                                                                                                                     | `QW/client/cl_pred.c`, `QW/client/cl_ents.c` (`CL_SetSolidEntities`); Ironwail and QuakeSpasm have no client prediction                        | The baseline's lift cells (speeds 100, 150 and 400) meet the threshold `netplay-baseline-2026-12.md` sets, at the same seeds; doors checked the same way                                                                                                                                                     | M    |

**Order and parallelism.** Steps in one wave share no source files (`deno.json`
and docs are merged by hand if two touch them).

- **Wave A:** 9.1, 9.2, 9.3, 9.7 and 9.16 (it adds tests only); 9.14b and
  9.14c whenever approved (they need no harness and share no files with the
  rest).
- **Wave B:** 9.4 (after 9.1, 9.2 and 9.3).
- **Wave C:** 9.5 and 9.6 (both after 9.4).
- **Once 9.5 has numbers and the maintainer approves:**
  - **Wave D:** 9.8 (`net_channel.ts`, `sv_user.ts`), 9.9 (`cl_pred.ts`,
    `sv_main.ts`) and 9.12 (`cl_parse.ts`, `sbar.ts`, `net_main.ts`).
  - **Wave E:** 9.10 (after 9.8 and 9.9) and 9.14a (after 9.8: `net_webrtc.ts`;
    after 9.14b: the lobby files).
  - **Wave F:** 9.11 (after 9.10).
  - **Wave G:** 9.13 (after 9.11: `sv_user.ts`, `sv_main.ts` and the protocol
    files; after 9.12: `cl_parse.ts`) and 9.17 (after 9.11: `cl_pred.ts`).
  - **Last:** 9.15, or earlier as a second baseline if a device is at hand.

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

10. **Fixes approved.** 9.8 to 9.13 and 9.14a run in the waves above; 9.15
    stays the maintainer's. Each "done when" uses the baseline's thresholds.
11. **G2 (decision 4): option (c).** The server and its 20 Hz step stay; the
    client replays in server-tick steps (9.10). 9.5 measured a p95 of about 5
    units, small next to a 32-unit player, and a 72 Hz room costs about 3.6
    times the CPU. Revisit only if 9.10 can't meet its threshold.
12. **G3 (decision 6) stands.** 9.9 also stamps `msgtime` with the server's
    send time, as QW does (`QW/client/cl_ents.c` `CL_ParsePlayerinfo`); 9.5
    found it uses the arrival time, so remote players are barely extrapolated.
13. **G11 gets a row** (9.17), confirmed by 9.5.
14. **Two bugs 9.5 found are fixed outside the step table:** dedicated rooms
    never register `deathmatch`, so LibreQuake players all spawn on
    `info_player_start`; and the `net_fakelag` cvars record a move's sequence
    before the delayed send, so they report about twice the error that socket
    latency does. Both are fixed (#613, #614).
