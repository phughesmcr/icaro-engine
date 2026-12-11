# Architecture plan

The current plan: the layers `src/` is in, what is left from earlier phases, how
steps are run, Phase 9 (multiplayer, done) and Phase 10 (Icaro apart from
Quake, done).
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

## Status

Phases 2 to 8 are done, and no import cycles are left (`deno task layers`). Left
from them:

- Phase 6: a low-end device is still unmeasured; 6.D measured a flagship phone
  (`archive/perf/perf-device-2026-12.md`).
- Found in Phase 7, not yet steps: listening to `snd_waterfx`, which needs a
  person; in portrait, the menu's width limits its scale, so the Maps and Mods
  rows are only 16 to 20 CSS px apart (#506). Music in paks (#485) needed no
  change (#537). Larger lightmap blocks (#497) are done (#685): they are 256 by
  256 luxels, not 128 by 128 (`BLOCK_WIDTH` in `gl_lightmap.ts`), so a map holds
  about a quarter as many (`lq_e1m1` 37 to 9, `lq_e2m3` 48 to 12).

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
loads, are in `core/client/` (#675), and the agent code is in `core/agent/`
(#708). The LibreQuake release that `gamedata/fetch_data.js` reads is in
`platform/`, so the script loads no browser module (#676). The storage, user
data, hidden-tab and URL-config ports each have a file in `platform/` (#677).

Phase 10, Icaro apart from Quake, has started: 10.1 is done (#687, corrected in
#688). Every `src/` file has an `// Origin:` line that lists what the file
ports, with `Icaro` first when it is Icaro's own with ported parts. Each source
is its engine and its path in that engine's repository (`WinQuake/cmd.c`,
`QW/client/pmove.c`, `QuakeSpasm Quake/image.c`, `Ironwail Quake/gl_fog.c`,
`Quakespasm-Spiked Quake/cvar.c`, `FTEQW engine/common/common.c`). `deno task
layers --origins` starts with
totals: the files and lines that are Icaro only, and those citing each engine (a
file citing several counts under each). Then come the unrecognised sources, the
detail by Origin line and folder, and any file without the line. It is a report,
not a check.

10.2 is done (#690): the layer test also fails on a new Quake name (a content
file, a mission pack, an item bit) in the code of `core/` or `render/`
(and of `platform/` since 10.10). The baseline started with the 32 there were, in the 12 files that 10.4 and 10.5 name. The
names the engine keeps are in `ENGINE_NAMES` (`tools/layer_graph.js`), each with
its reason: `id1`, and the pictures and sounds every Quake-format game supplies.

10.3 is done (#692): the games are in two tables, `src/app/games.ts` (server
halves) and `src/app/client_games.ts` (client halves), each with Quake's as its
only row until 10.7. `engine_start.ts`, `server/game_server.ts` and
`headless_init` take the game from them (the default one until 10.8), and
`engine_start.ts` reaches the menus only through `GameClient` (`menuState`,
`loadPics`). It imports the agent too, from `core/` since 10.9b.
`tests/stub_client_game_test.js` boots a headless client with a stub game and
runs a map with nothing from `src/games/` loaded.

10.4 is done (#694): the models, picture and sounds that id's C names in the
engine come from the game. `GameModule.assets` has the player model and the
landing and splash sounds. `ClientGame.assets` has the player model, the models
drawn double size or fully lit, the `r_nolerp_list` default and the recoloured
menu picture. Quake's are in `src/games/quake/assets.ts`, and a game may leave
any of them out. The renderer reads marks set when a model loads, so it compares
no names per frame. That left 15 names in the baseline, all for 10.5.

10.5 is done (#696): the mission packs (their arguments, directories and which
have id's 1996 `default.cfg`) and the registered check's picture are a
`GameContent`, which the entry points install with `comSetContent` before they
read the arguments. Quake's is in `src/games/quake/content.ts`, with the `rogue`,
`hipnotic` and `standard_quake` flags. The engine keeps one flag,
`comArgsState.missionPack`, for how the active weapon is sent. With no picture
to check, `registered` stays 0 and any game directory runs, from the arguments or
the `game` command. The baseline has no names left.

10.6a is done (#698): the menu toolkit (`menu_list`, `menu_draw`, `menu_state`,
`menu_cvars`, `menu_touch`, `menu_advanced`, `menu_maps`), `cl_tent`,
`room_rules`, `qc_services` and `protocol` are in `src/games/shared/`. The Levels
and Mods menus take their titles from the game (`MapsMenuGame`,
`M_Maps_SetGame`); Quake's are in `menu_levels.ts`. The layer test fails if a
folder in `src/games/` imports another game's, or if `games/shared/` imports any.

10.6b is done (#700): the options, video, keys, setup, load, save, multiplayer,
join, game options and quit screens are in `src/games/shared/`
(`menu_options.ts`, `menu_keys.ts`, ...), with the dispatch that every menu's
keys, drawing, mouse and touch go through (`menu_dispatch.ts`). A game gives them
one `MenuGame` (`menu_game.ts`) from its `M_Init`: its screens, the menus they go
back to, the pictures, the key rows, the levels and the teamplay names.
`games/quake/menu.ts` keeps the main, single player, help and credits screens
(about 730 lines, from 3,431).

10.7 is done (#702): `src/games/icaro/` is a second game module, with its own
main menu (Continue, New Game, Load, Save, Rooms, Options, Quit), credits, key
bindings and a HUD of health and messages, drawn with the base's own art. It has
Quake's QuakeC profile and protocol id, and a `csprogs.dat` HUD replaces its
HUD. It is a row in both game tables. What the main menus share is in
`games/shared/menu_main.ts`.

10.8 is done (#704): the first line of `icaro-module.txt`, in a pak, names the
game module. `chooseGame` (`src/app/games.ts`) reads it once the paks are mounted,
in the browser, the desktop app, headless and on the dedicated server. Content
without the file gets `quake`, and so does an unknown name, with a warning.
Icaro's base names `icaro`, so a first visit shows Icaro's menus and HUD. The file
in the base's own `pak0.pak` lifts the registered check for that base and the game
directories on it (`COM_BaseIsOwnData`). The old marker, `icaro-base.txt`, is gone,
from the pak and from the engine (#744). A saved config's lines for cvars the chosen module
doesn't have are dropped without a message. Of the six tests that expected Quake's
module, those in `headless_client_test.js`, `trust_flags_test.js` and
`url_config_test.js` now ask for it, and `agent_attack_test.js` gets it from
LibreQuake.

10.9a is done (#706): what the agent knows of a game (weapons, items, keys, model
kinds and the combat part of the RL view) is `ClientGame.agent` (`AgentGame`,
`src/core/game/agent_game.ts`), and the menu's name and rows come through
`GameClient.menuState`. Quake's is `src/games/quake/agent_game.ts` and Icaro's is
`src/games/icaro/agent_game.ts`. The agent imports nothing from `src/games/`, so
10.9b could move it by changing only paths. On LibreQuake,
`window.icaro` and the MCP tools answer as before. With Icaro's module they leave
out weapons, ammo, armour and keys, and the RL status is health and the shared
pose, so its spec is smaller. The MCP server's own text is one for both modules,
because it is sent before the paks choose one.

10.9b is done (#708): the agent is in `src/core/agent/`. The dedicated server
doesn't load it, and `server/tests/dedicated_server_graph_test.js` checks that.

10.10 is done (#710): Quake's product facts (mission packs, the rerelease and
LibreQuake bases, how each pak is recognised, titles, and LibreQuake's licence
notice) are frozen data in `src/games/quake/products.ts`. `src/app/main.ts`
installs them through `src/platform/ports/products_port.ts`, and a test checks that its
static imports reach no other file in `src/games/`. The data isn't in
`games/quake/content.ts`, as the step's row has it, because that file's state and
picture would join the launcher's bundle. `platform/sys.ts` keeps its reserved
directory names: they guard `?game=` and `-game`, also where no products are
installed. The name check covers `platform/`. #710 lists what there is still
Quake's or LibreQuake's, mostly the launcher's wording and the LibreQuake
installer, for 10.11.

10.11 is done (#712), and so is Phase 10. The engine is ready to fork and build a
game in, not to be a package that games depend on. "Measured again (10.11)", at
the end of Phase 10, has the numbers and what is left.

The local server runs in a Worker by default (`docs/design/server-worker.md`,
approved 2026-12-10; **Done (#898)**), single player and browser-hosted rooms
alike; `host_serverworker 0` or `?serverworker=0` keeps it on the page, and the
agent API and the desktop app keep it there. The client, menus, input and
WebRTC lobby read the tab's server through `localServer()`
(`core/host/local_server.ts`), and the server and save code read the player's
client through `localClient()` (`core/host/local_client.ts`).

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
  before changing code. It updates the status sections it affects, runs
  `deno task ci`, opens a PR to `dev` and stops.
- The coordinator reads the session's report and the PR body, not its
  transcript, and merges only on the maintainer's word (merge commits).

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

**Evidence.** In `archive/multiplayer-design-2026-12.md`: how the transports,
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
| 9.1   | **Headless remote client**: `headless_host.ts` connects to a room over WebSocket, and the room servers take a bind address (`-ip`) **Done (#600)**: `headless_init({ websocket: true })`, `headless_connect` and `headless_run` join a room; rooms take `-ip`; `deno task test-net` runs `tests/net/`. | `src/app/headless_host.ts`, `server/game_server.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `server/quic_listen.ts`, `server/README.md`, new `tests/net/headless_remote_test.js`, `tools/layer_baseline.txt` (if the client driver adds an edge), `deno.json` (`test` ignores `tests/net/`; new `test-net`, decision 7), `AGENTS.md` | `WinQuake/net_wins.c` `WINS_Init` (`-ip`); the client is Icaro's (`tools/room/room_bench.js` already drives a room through `net_websocket.ts`) | A test starts a room with `-ip 127.0.0.1` on Icaro's base `start`; a headless client in another process signs on over WebSocket, moves, and predicts (`sv.active` false); nothing listens on another address                                                                                                 | M    |
| 9.2   | **Fake latency, jitter and loss, and net counters**: client-side cvars on the player's own connection, seeded; `net_stats` counts again **Done (#597)**: `net_fakelag`, `net_fakejitter`, `net_fakeloss` and `net_fakeseed` (`server/README.md`, Testing a bad network); `net_stats` prints message totals again. | `src/core/net/net_main.ts`, `src/core/net/net.ts` (the counters, constant 0 today), new `tests/core/net/net_fakelag_test.js`                                                                                                                                                                                                             | `WinQuake/net_main.c` counters, `WinQuake/net_dgrm.c` `NET_Stats_f`; the fake cvars have no reference in id, QuakeSpasm or Ironwail (Icaro)    | Tests: a seeded profile delays both directions by the set latency and jitter and drops the set fraction of unreliables; the loopback driver is untouched; `net_stats` shows non-zero counts; the cvars can't be set by URL or a remote `stuffcmd`                                                            | S-M  |
| 9.3   | **Prediction error and remote-player metrics**: per acknowledged move, predicted against server origin; per snapshot, how far each remote player moved; read by scripts **Done (#598)**: preallocated rings in `cl_pred.ts`, read by `src/app/dev/netplay.ts`. | `src/core/client/cl_pred.ts` (a preallocated ring), new `src/app/dev/netplay.ts` (read-only), `tests/core/client/cl_pred_test.js`                                                                                                                                                                                                   | `QW/client/cl_pred.c` `CL_PredictMove`, `QW/client/cl_ents.c` `CL_LinkPlayers` (no metric there; Icaro)                                        | A test feeds known server states and gets the expected errors, 0 for an exact replay; no allocation per frame; nothing the game or `game_server.ts` reaches imports the reader; bench checksums unchanged                                                                                                    | S    |
| 9.4   | **Multi-client harness**: `deno task netplay <script>` starts one room on `127.0.0.1` and N headless clients, each with its own profile, and returns their metrics **Done (#603)**: 1 to 16 headless clients, each with its own `net_fakelag`, `net_fakejitter`, `net_fakeloss` and seed; per client it prints prediction error, remote-player steps, bytes each way and loss (`tools/netplay/README.md`). Clients join one at a time, since Icaro's base maps have one spawn and no telefrag (a base-content gap). It measures neither room CPU nor input edges, and can't set the room's `sys_ticrate`, all of which 9.5 needs. **Done (#773)**: the room's `random()` is seeded with the script's `seed`, so deathmatch spawns repeat between runs, and `stable` gives each client's median and range of the per-run prediction error over `runs`; the mean prediction error of unchanged code now agrees within 0.01 between runs on the README's two scripts, instead of ranging 3 to 9. | new `tools/netplay/{run,room,client_child}.ts`, new `tools/netplay/README.md`, `deno.json`, `AGENTS.md`, new `tests/net/netplay_run_test.js`; `design/agent-tools-design-2026-12.md` (rule 5, decision 2)                                                                                                                   | none (Icaro); `tools/room/room_bench.js`, `tools/dev/` (read only)                                                                             | A test on Icaro's base: a room, three clients (one at 100 ms and 5 % loss, seeded), 3 s of scripted moves; all sign on and return prediction error, bytes each way and loss; the room and children exit; a rerun with the same seed falls within the noise the README states                                 | M    |
| 9.5   | **Netplay baseline**: the four first measurements of the design note, so the fixes are ranked by numbers **Done (#611)**: `netplay-baseline-2026-12.md`. G1, G2, G3 and G11 confirmed, G4's symptom confirmed; it sets the thresholds for 9.8 to 9.13.                                                                                | new `docs/netplay-baseline-2026-12.md`, new `tools/netplay/scenarios/baseline.js`, `docs/README.md`, `archive/multiplayer-design-2026-12.md` (G rows confirmed or refuted)                                                                                                                                               | the design note's references per gap                                                                                                           | On LibreQuake deathmatch maps with 2, 4 and 8 clients at 0, 50, 100 and 200 ms, with and without jitter and loss: impulses and taps that arrive (G1), prediction error (G2, G4, at two tick rates), remote-player step (G3), bytes and room CPU; each G confirmed or refuted; thresholds set for 9.8 to 9.13 | S-M  |
| 9.6   | **Browser-hosted room, two pages**: a host page and a guest page over WebRTC with a local lobby, the guest at an injected profile **Done (#606)**: `deno task netplay-browser` plays a browser-hosted room with a host page and a guest page at 100 ms and 5 % loss, and reports the guest as the 9.4 harness does (`tools/netplay/README.md`).                                                       | new `tools/netplay/browser.ts`, `tools/netplay/README.md`; `tools/dev/browser_backend.js` (read only)                                                                                                                                                                                                                   | none (Icaro; `browser-hosted-rooms.md`)                                                                                                        | A host (`?listen=4`) and a guest on local Vite and `lobby_rtc.ts` (`127.0.0.1`), the guest at 100 ms and 5 %: its prediction error and bytes reported as in 9.4; the host page hidden for 60 s keeps the guest playing (S2, desktop only)                                                                    | M    |
| 9.7   | **MCP over HTTP for the play server**, as decision 3 sets **Done (#599)**: `deno task agent-mcp --http`, Streamable HTTP on `127.0.0.1`. | `server/agent_mcp.ts`, new `server/agent_mcp_http.ts`, `tools/layer_graph.js` (its `LAYERS` row), `deno.json`, `server/deno.json`, `docs/design/agent-interface.md`, new `server/tests/agent_mcp_http_test.js`                                                                                                                        | the MCP specification's Streamable HTTP transport; no Quake reference                                                                          | `deno task agent-mcp --http` serves the stdio tools; tests show it binds `127.0.0.1` by default and refuses a missing token, a foreign `Origin`, a second session and a flood; server-only tiers refused unless `sv.active` (`agent-interface.md`)                                                           | M    |
| 9.8   | **Keep input edges** (G1): a non-zero impulse and the button edges survive when moves coalesce, or every move reaches the server **Done (#615)**: a server reads every queued move (up to 32 in a row) and holds for that frame any button one of them pressed; no wire change.                                                        | `src/platform/net/net_channel.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/platform/browser/net/net_webrtc.ts`, `src/core/server/sv_user.ts`, `tests/platform/net/net_channel_test.ts`, `tests/platform/browser/net/net_websocket_test.js`                                                                                    | `WinQuake/sv_user.c` `SV_ReadClientMessage`, `SV_ReadClientMove`; `QW/server/sv_user.c` `SV_ExecuteClientMessage`                              | A test queues a move with impulse 7, then a plain move, before one server read, and the impulse and a jump tap arrive; in the harness every impulse arrives at 0 % loss                                                                                                                                      | S    |
| 9.9   | **Smooth remote players** (G3): interpolate them between snapshots as decision 6 sets, and send their jump state **Done (#620)**: other players are drawn one snapshot behind by default (`cl_predict_players 1` gives QW's extrapolation, now stamped with the send time), and `PROTOCOL_ICARO` revision 2 sends their jump button.                                                                     | `src/core/client/cl_pred.ts`, `src/core/client/cl_main.ts`, `src/core/server/sv_main.ts`, `tests/core/client/cl_pred_test.js`, `tests/games/shared/protocol_icaro_test.js`                                                                                                                                                                       | Ironwail `cl_main.c` `CL_LerpPoint`; `QW/client/cl_ents.c` `CL_LinkPlayers`                                                                    | Harness: remote-player step per snapshot under 9.5's threshold at 20 Hz; a browser check of a guest watching a moving host                                                                                                                                                                                   | M    |
| 9.10  | **Server and client step alike** (G2), by the option decision 4 picks **Done (#622)**: against a server whose frames are longer than 1/48 s the client replays in server frames (decision 11, option c), client only, with the frame's length and phase taken from snapshot times and acks. Prediction error p95 on a 20 Hz room, clean, lag 100, fell from 4.7 to 5.3 units to 0.4. **Superseded (#788)**: the server runs each move for its own msec (revision 5), and against it the client replays move by move. | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/server/sv_user.ts`, `src/core/common/protocol_defs.ts` (`ICARO_REVISION`), `src/games/shared/protocol.ts`, `server/game_server.ts`, tests                                                                                                                | `QW/server/sv_user.c` `SV_RunCmd`; `QW/client/cl_pred.c` `CL_PredictUsercmd`                                                                   | Harness: prediction error p95 at 100 ms under 9.5's threshold; protocols 15, 666 and 999 and demo playback unchanged                                                                                                                                                                                         | L    |
| 9.11  | **Exact acks and smoothed corrections** (G4): a move sequence in `PROTOCOL_ICARO`, and a correction decays instead of snapping **Done (#623)**, judged by the drawn view (the user's decision, 2026-12-05): `PROTOCOL_ICARO` revision 3 numbers the moves (`svc_moveack`), a fast server's state is replayed past its acknowledged move by the server time it holds, and a correction decays in the drawn view. At 72 Hz with jitter and lag 100 the drawn view's correction p95 fell from 5.0 to 1.13 units (1.30 on the bad link), but the error per acknowledged move is still 4.41 (4.56 on the bad link), over the row's thresholds; a server change is left for later, only if play shows a problem. | `src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`, `src/core/client/view.ts`, `src/core/server/sv_user.ts`, `src/core/server/sv_main.ts`, protocol files, tests                                                                                                                                               | `QW/client/net_chan.c` (sequences); smoothing has none in id, QuakeSpasm or Ironwail (fetch FTEQW's first if it is to be followed)             | Harness: mispredictions under jitter fall by 9.5's threshold; no snap larger than its bound                                                                                                                                                                                                                  | M    |
| 9.12  | **Net diagnostics** (G5): `showpackets`, `showdrop`, a netgraph, loss in `ping` and the scoreboard **Done (#616)**: `showpackets`, `showdrop`, `r_netgraph`, and loss on your own scoreboard row and in `ping`, counted from the transports' sequence numbers (server to client only). Loss toward the server and other players' loss are not shown: both need a protocol change.                                                                                      | `src/core/client/cl_parse.ts`, `src/games/quake/sbar.ts`, `src/core/draw/gl_screen.ts`, `src/core/net/net_main.ts`, tests                                                                                                                                                                                                 | `QW/client/cl_parse.c`, `QW/client/r_misc.c` and `gl_ngraph.c` `R_NetGraph`, `QW/client/net_chan.c`                                            | Tests of the counters; a browser check of the netgraph at 100 ms and 5 % loss                                                                                                                                                                                                                                | M    |
| 9.13  | **Rate, choke and timeouts** (G10, G7): a per-client byte budget, choke counts, a shorter `net_messagetimeout`, a move flood limit; prefix matching in `svClientCommandAllowed` (#294) **Done (#624)**: a `rate` byte budget per client (QW `Netchan_CanPacket`, default and most 100000 bytes a second), held-back snapshots counted in `svc_chokecount` (`PROTOCOL_ICARO` revision 4) and shown by `showdrop`, `r_netgraph` and `ping`, `net_messagetimeout` 65, a move flood limit of 90 a second with a burst of 144, and `svClientCommandAllowed` matching whole words. At a low `rate`, prediction takes the server's frame from each snapshot gap divided by one more than its `svc_chokecount` (#627). | `src/core/server/sv_main.ts`, `src/core/server/sv_user.ts`, `server/net_websocket_server.ts`, `server/net_webtransport_server.ts`, `src/core/client/cl_parse.ts`, protocol files, tests                                                                                                                                 | `QW/client/net_chan.c` `Netchan_CanPacket`, `QW/server/sv_main.c`                                                                              | Harness: a client with a low `rate` gets fewer bytes without stalls; a flooding client is limited; a test of the prefix match; bench checksums change only as the PR explains                                                                                                                                | M    |
| 9.14a | **TURN and ICE** (S5): credentials of 1 h or less, refreshed by the joiner, ICE restart over the data channel; fix `browser-hosted-rooms.md` **Done (#618)**: TURN credentials last 1 h at most, a joiner renews them halfway through and restarts ICE, signalled over the reliable data channel. Tested on the fake WebRTC only; a path that carries nothing can't be restarted this way.                                            | `cloudflare/lobby/src/worker.js`, `lobby/lobby_rtc.ts`, `src/platform/browser/net/net_webrtc.ts`, `src/platform/browser/net/net_rtclobby.ts`, tests, `docs/design/browser-hosted-rooms.md`                                                                                                                                            | none (Icaro; WebRTC `restartIce`)                                                                                                              | Tests on the fake WebRTC: credentials refresh before expiry and an ICE restart keeps the session                                                                                                                                                                                                             | M    |
| 9.14b | **Lobby abuse** (S6): a room-name filter, a `BLOCKED_HOSTS` kill switch, per-IP caps in the Durable Object **Done (#609)**: both browser-room lobbies refuse a public room whose name holds a link or a blocked word, refuse to host for an IP in `BLOCKED_HOSTS`, and cap each IP's idle sockets at 4.                                                                              | `cloudflare/lobby/src/worker.js`, `lobby/lobby_rtc.ts`, `tests/cloudflare_lobby_test.js`, `lobby/tests/lobby_rtc_test.js`                                                                                                                                                                                                    | none (Icaro)                                                                                                                                   | Tests for each refusal                                                                                                                                                                                                                                                                                       | S-M  |
| 9.14c | **Untrusted names** (S7): confirm a non-default `?server=`, and check the `sky` and MD5 mesh fetches **Done (#610)**: a `?server=` other than the page's default is asked about once per page load, and skybox and MD5 model names that could leave their folder or name a scheme or origin are refused (`URLCfg_AssetPathIsSafe`).                                                                                    | `src/platform/browser/url_config.ts`, the `sky` and MD5 fetch sites, tests                                                                                                                                                                                                                                              | none (Icaro)                                                                                                                                   | Tests for each; the confirm in a browser check                                                                                                                                                                                                                                                               | S-M  |
| 9.15  | **Real devices and networks**: a phone hosts and a laptop joins over cellular; `mobile-roadmap.md`'s multiplayer checks; the #315 guest drop **Done**: the maintainer checked the deployed build (`dev` at `5605de3`, 2026-12-05) on real devices and reported it all working. No numbers were recorded and `docs/netplay-device-2026-12.md` wasn't written.                                            | new `docs/netplay-device-2026-12.md`                                                                                                                                                                                                                                                                                    | none (Icaro)                                                                                                                                   | The checks pass or are recorded with numbers from 9.3's metrics                                                                                                                                                                                                                                              | M    |
| 9.16  | **Fuzz malformed input** (S10): seeded malformed messages into the server's client-message parser and the client's server-message parser **Done (#601)**: the server held. The two client bugs the fuzz found are fixed (#607): a lightstyle, scoreboard or colormap index read past the end of a message, and an `svc_setview` number no entity can have, are now a `Host_Error`; the client fuzz runs with no allowances. | new `tests/support/fuzz.js`, `tests/core/server/sv_user_test.js`, `tests/core/client/cl_parse_test.js`; a parser fix goes in its own PR                                                                                                                                                                                                         | none (`audit/multiplayer-security.md` S10)                                                                                                     | Each parser takes a few thousand seeded cases on Icaro's base: no throw escapes, no hang, a bad client is dropped and a bad server message disconnects; every failure prints its seed                                                                                                                        | S    |
| 9.17  | **Brush entities in prediction** (G11): lifts and doors are predicted where they will be, not at their snapshot origin **Done (#625)**: the client takes each lift's and door's velocity from the last two snapshots, moves it on during the replay and draws it at the view's time, 48 units past the snapshot at most. On a lift the mean error is at most 1 unit and p95 at most 1.5 in 10 of 12 cells; the two misses are at speed 400, where at 20 Hz and 100 ms of lag the view can also snap about 70 units as a lift starts. | `src/core/client/cl_pred.ts`, `src/core/client/cl_ents.ts` (if the physents are built there), `tests/core/client/cl_pred_test.js`, `tools/netplay/scenarios/` (a lift scenario)                                                                                                                                                     | `QW/client/cl_pred.c`, `QW/client/cl_ents.c` (`CL_SetSolidEntities`); Ironwail and QuakeSpasm have no client prediction                        | The baseline's lift cells (speeds 100, 150 and 400) meet the threshold `netplay-baseline-2026-12.md` sets, at the same seeds; doors checked the same way                                                                                                                                                     | M    |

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

**Evidence,** read at `dev` `b2a24a6`. The import rule already holds (the
baseline is empty), so what is left is knowledge, not imports:

- **Quake's is the only module that can be chosen.** `src/app/engine_start.ts`,
  `src/app/headless_host.ts` and `server/game_server.ts` import `quakeGame` by
  name, and `engine_start.ts` also imports `games/quake/menu.ts` and the agent. A
  game on Icaro's base gets Quake's menus and status bar; a `csprogs.dat` can
  replace the HUD but not the menus.
- **The stub game is server-only.** `tests/stub_game_test.js` boots no client, so
  nothing shows that a client runs without `games/quake/`.
- **`core/` and `render/` know Quake's content,** in few places:
  - model names: `progs/player.mdl` (`cl_parse.ts`, `sv_main.ts`),
    `progs/eyes.mdl` (`gl_mesh.ts`), `progs/flame.mdl` and `flame2.mdl`
    (`gl_rmain.ts`), and the default of `r_nolerp_list` (`render.ts`);
  - mission packs: `com_args.ts`, `com_args_state.ts`, `host.ts`, `host_cmd.ts`,
    and `standard_quake` in `cl_parse.ts` and `sv_main.ts`;
  - pictures: `gfx/pop.lmp`, the registered check (`common.ts`), and
    `gfx/menuplyr.lmp` (`gl_draw.ts`);
  - sounds: `demon/dland2.wav` and `misc/h2ohit1.wav`, the hard landing and the
    splash (`sv_phys.ts`).
- **`platform/browser/` knows Quake's products:** `userdata.ts` tells the mission
  packs and the rerelease apart by their maps, and `intro.ts` and
  `url_config.ts` name the bases and packs.
- **The agent is Icaro's but is in `games/quake/agent/`,** because four of its
  files read Quake's item bits (`IT_*`) and three read its menus.
- **Origin is only in comments.** Of 230 files in `src/`, 32 name two or more
  engines in their header and 94 name none, whether they are Icaro's or not (a
  text match on the headers, so approximate).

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

| id    | step                                                                                                                                                                                                                                                                                                                                       | main files                                                                                                                         | done when                                                                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10.1  | **Origins**: one header line in every `src/` file, `// Origin: Icaro` or `// Origin: WinQuake/sv_phys.c; Ironwail Quake/sv_phys.c`, replacing "Ported from", "Not in C" and the like there. Inline notes stay. `deno task layers --origins` prints files and lines by origin and folder, and the files without the line; it is a report, not a check. Comments only                                      | every file in `src/`, `tools/layer_graph.js`, `AGENTS.md`                                                                          | every file has the line; the report covers all of them; no code changes                                                                                                           |
| 10.2  | **Name check**: the layer test also fails on a new Quake name in code (not comments) in `core/` or `render/`: a content file, a mission pack, an item bit. Today's are in the baseline, and each later step removes some. Names the engine keeps (decision 1, and the `id1` directory) are listed in the checker, each with its reason                                | `tools/layer_graph.js`, `tools/layer_baseline.txt`, `tools/tests/layer_graph_test.js`                                              | a test tree with `"progs/ogre.mdl"` in `core/` fails, and the same name in a comment or in `games/` passes                                                                        |
| 10.3  | **Entry points take a game**: one table of server halves and one of client halves, so the dedicated server still loads no client module. What `engine_start.ts` takes from `menu.ts` goes through `GameClient`. `headless_host.ts` takes the modules as arguments, and only the outermost entry files import the tables, so a test can pass a stub. Quake's is the only row                                                                                                     | new `src/app/games.ts` and `src/app/client_games.ts`, `engine_start.ts`, `headless_host.ts` and its callers, `game_server.ts`, `game_module.ts`                                     | the entry points name no game (the agent waits for 10.9b); a stub `ClientGame` boots a headless client and runs a map with nothing from `src/games/` loaded                        |
| 10.4  | **Model, picture and sound names** come from the game: the player model, the models drawn double size or fully lit, the `r_nolerp_list` default, the recoloured menu picture, and the landing and splash sounds that server physics plays. Looked up at start or when a model loads, not per frame                                                                                                                          | `game_module.ts`, `cl_parse.ts`, `sv_main.ts`, `sv_phys.ts`, `gl_mesh.ts`, `gl_rmain.ts`, `render.ts`, `gl_draw.ts`, `games/quake/`              | those names have left the baseline; bench checksums and Quake screenshots are unchanged                                                                                           |
| 10.5  | **Mission packs and the registered check** come from Quake's module. The check (`gfx/pop.lmp` and its table) is passed in by the entry point, because it depends on the base's content and not on the module chosen (decision 4). When it runs doesn't change yet. The flags and their directories are a table the entry point passes in, because arguments are read before any pak. `rogue`, `hipnotic` and `standard_quake` move to `games/quake/`                                                                                            | `com_args.ts`, `com_args_state.ts`, `common.ts`, `host.ts`, `host_cmd.ts`, `cl_parse.ts`, `sv_main.ts`, `games/quake/`, `AGENTS.md` | the baseline has no names left; `-rogue`, `-hipnotic`, `-quoth` and `-game` give the same search path, config and HUD                                                            |
| 10.6a | **Shared menu toolkit**: `menu_list`, `menu_draw`, `menu_state`, `menu_cvars`, `menu_touch`, `menu_advanced`, `menu_maps`, and `cl_tent`, `room_rules`, `qc_services` and `protocol`, move to `games/shared/`. `menu_levels` (Quake's episodes) and `menu_maps`' mission-pack checks stay in `games/quake/`, passed in. The layer test holds the three folders to the imports above (decision 6).                                                | `games/quake/menu_*.ts`, new `games/shared/`, `tools/layer_graph.js`, `server/tests/dedicated_server_graph_test.js` (it lists these paths)                                                               | nothing in `games/shared/` imports `games/quake/`; menu tests pass                                                                                                                |
| 10.6b | **Shared screens**: options, keys, video, setup, load and save, and the room screens leave `menu.ts` (3,414 lines) for `games/shared/`. Each takes its title picture and parent menu from the game                                                                                                                                          | `games/quake/menu.ts`, `games/shared/`                                                                                             | Quake's menus draw and navigate as before (browser check, keyboard and touch)                                                                                                     |
| 10.7  | **`games/icaro/`**: a main menu (start or continue, load, save, rooms, options, quit) and a HUD of health and messages, both from the base's own art. A `csprogs.dat` HUD still replaces it. Same QuakeC profile and protocol id as Quake, since the message set is the same. Not chosen by default yet                                     | new `src/games/icaro/`, the tables of 10.3, `base/` art if needed                                                                  | Icaro's base plays with it headless and in a browser, and `games/icaro/` imports nothing from `games/quake/`; the PR lists what it had to work around                |
| 10.8  | **A game chooses its module** (decision 3), and Icaro's base chooses `icaro`: the file goes in the base pak (`icaro/id1/pak0.pak`), never in `icaro/engine.pak`, which is mounted under every base. The dedicated server mounts its paks before it picks the game (today it sets the game first). The same file ends the need for `pop.lmp` (decision 4) and takes over from the marker `icaro-base.txt`, which is gone. The template and the guide follow; the guide still says the `game` command needs the registered version on Icaro's base, which it doesn't                                                                                                                              | the entry points, `pak.ts`, `base/gen/`, `templates/game/`, `common.ts`, `host_cmd.ts`, `AGENTS.md`, `GAMEDEV.md`, `docs/base-content.md`                                   | browser, desktop, headless and dedicated server choose alike; Quake, LibreQuake and the rerelease still get `quake`; an unknown name warns and gets `quake`; a base of one's own with the file boots without `pop.lmp`, and so does a game directory on it; a modified game on id's shareware still stops, even if the game directory has the file                       |
| 10.9a | **Split the agent in place**: what it knows of Quake (weapons, items, keys, the game part of the RL view, the menu text) goes to files of its own in `games/quake/`, behind a part of `ClientGame`. `games/icaro/` supplies its own small one | `games/quake/agent/`, `game_module.ts`, `cl_game.ts`, `games/icaro/` | `games/quake/agent/` imports nothing else from `games/quake/`; `window.icaro` and the MCP tools answer the same on LibreQuake, and work on Icaro's base |
| 10.9b | **Move the agent** to `core/agent/`. Mechanical | `games/quake/agent/` and its importers in `src/app/`, `server/`, `tools/` and the tests | no code changes but paths; the dedicated server doesn't load `core/agent/` |
| 10.10 | **Content facts leave `platform/`**: which packs and bases exist, how each is recognised, its title and its licence notice become a data-only file in `games/quake/`, passed to the launcher, URL settings and game-data import by `app/`                                                                                                   | `intro.ts`, `userdata.ts`, `url_config.ts`, `librequake.ts`, `platform/sys.ts`, `src/app/main.ts`, new `games/quake/content.ts`, `tools/layer_graph.js`    | the launcher and Game data panel behave as before; the intro's bundle holds the data file and nothing else from `games/`; the name check covers `platform/` (decision 6)                                                          |
| 10.11 | **Measure again**: rerun 10.1's and 10.2's reports, write up what 10.7 worked around, and say whether the engine is ready to be a package that games depend on                                                                                                                                                                              | docs                                                                                                                               | this section and `vision.md` say what is left                                                                                                                                     |

**Order.**

- 10.1 runs alone, with no other PR open on `src/`: it touches every file.
- 10.2, then 10.3, 10.4 and 10.5 in turn: they share `game_module.ts`, and the
  last two share `cl_parse.ts` and `sv_main.ts`.
- 10.6a after 10.3; 10.6b can then run beside 10.4 and 10.5.
- 10.7 after 10.5 and 10.6b, then 10.8.
- 10.9a after 10.7, then 10.9b. 10.10 after 10.5, but not beside 10.9b: both edit
  `src/app/`.
- 10.6a and 10.9b are moves that rewrite importers, so each goes in while no other
  PR touches `src/`.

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
- `COM_ListMaps` leaves out maps of 32 KB or less unless asked, as QuakeSpasm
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

## Later: full CSQC

Decided 2026-12-11. Icaro runs the HUD-only set Ironwail has
([design/csqc-design-2026-12.md](design/csqc-design-2026-12.md)). The rest of
Quakespasm-Spiked's CSQC is a project for later:

- the entry points `CSQC_UpdateView`, `CSQC_InputEvent`,
  `CSQC_ConsoleCommand` and `CSQC_Parse_*`;
- the scene builtins (`clearscene`, `addentities`, `renderscene` and the rest);
- CSQC entity networking;
- CSQC prediction, with the server entry points `SV_RunClientCommand` and
  `SV_PlayerPhysics` (N31);
- csprogs download;
- the client particle builtins (`particleeffectnum`, `trailparticles`,
  `pointparticles`, `particle` and `te_*`).
