# The local server in a Worker (design)

Design notes, 2026-12-10, against `dev` at `ed534fa` (the #796 merge). Status:
approved by the maintainer on 2026-12-10, with option (a) for single-player
timing and a host client that lerps without prediction (see Timing; changed the
same day to one that predicts, **Done (#941)**). Built:
the seams (**Done (#799)**), the port driver (**Done (#800)**), the engine
hooks the Worker needs (**Done (#825)**) and single player in the Worker, off
by default (**Done (#883)**), the seams rooms need (**Done (#891)**) and
rooms in the Worker (**Done (#896)**), and the Worker is the default
(**Done (#898)**).
Option B of
`browser-hosted-rooms.md` ("Where the host's server runs"), for single player
as well as rooms.

## Before #898

This is how it was before the Worker became the default (`host_serverworker`
1, #898).

A browser page runs one host (`src/core/host/host.ts`): `Host_Init` with a
`ClientHost`, then `Host_Frame` from the animation loop (`src/app/main.ts`).
Each frame sends the player's move, runs `Host_ServerFrame` when `sv.active`,
then reads the server's reply, all on the main thread. Client and server talk
through the loopback driver (`src/core/net/net_loop.ts`, `net_drivers[0]`),
which copies bytes between two in-memory queues, but they also share one
module graph, so either side reads the other's state directly:

- The client reads `sv.active` to mean "the server is in this tab": no
  prediction (`cl_pred.ts`), no lerp without isolation (`cl_main.ts`), the
  skip-packet-entities and lost-connection paths, view and HUD choices, and
  `Loop_IsClientSocket` in `cl_parse.ts`. Menus read `sv.active` and
  `svs.maxclients` (save, end game, quit, game options, room rules).
- The server reads the client: `Host_ServerFrame` pauses single player while
  `key_dest` isn't `key_game`; `Host_SavegameComment` takes `cl.levelname` and
  `cl.stats`; `Host_Savegame_f` refuses during `cl.intermission`;
  `Host_AutoSave` checks `cls`.
- Commands act on both: `map` disconnects the client, spawns the server and
  runs `connect local`; `load` does the same from a save.
- Saves are `localStorage` keys (`quake_save_*`, `host_cmd.ts`), written
  synchronously, which is why `Host_AutoSave` can run inside `pagehide`.
- The agent API (`window.icaro`, `src/core/agent/`) and the dev functions
  (`src/app/dev/`) read edicts and step `Host_Frame` synchronously.
- A hosted room's joiners arrive over WebRTC (`net_webrtc.ts`), whose
  `RTCPeerConnection`s live on the page; `host_hidden.ts` keeps the frame loop
  going from a Worker's 20 Hz tick while the tab is hidden.

## Shape

Two hosts in one tab, the C's client/server split with a thread between them:

- **Page**: the host as today, with its `ClientHost`, but `sv.active` is never
  true there. Its client connects to `local` as before.
- **Server Worker** (`src/app/server_worker.ts`, a module Worker): `host.ts`'s
  `Host_Init` with no `ClientHost`, and a flag that skips `quake.rc` and the
  saved config (the page sends its cvars instead). Not the dedicated server's
  `Host_Init_Server`: single player needs `host.ts`'s listen-server frame (the
  menu pause, the periodic autosave, the isolation tick). It mounts the same
  paks and runs the game module's server half. It loads no client, renderer,
  sound or `three`: `host.ts` imports only `client_host.ts`'s types, and
  `server/tests/dedicated_server_graph_test.js` walks the entry's import
  graph as it does the dedicated server's.

The in-thread server stays, selected at start: `headless_host.ts`, the tests,
the agent API's lockstep mode and the dev functions need synchronous access to
`sv` and the edicts, and a page whose Worker fails to start (CSP, an old
browser) falls back to it (`ready` within 10 s, or the page runs the server
itself). One flag, read once at start: the cvar `host_serverworker`
(archived, default 1 since PR 5; it takes effect from the next page load;
a config saved while the default was 0 lists `host_serverworker "0"`, as a
config lists every archived cvar, and keeps that browser on the page from its
second load on, until `host_serverworker 1`),
and the allowlisted URL parameter `?serverworker=0|1`, which overrides it for
the load and survives a `game` switch. `?agent=` keeps the server on the
page, saying so on the console; the desktop app keeps it there too, for
now, without a note. `tools/dev`'s browser backend opens its pages with
`?serverworker=0`, and a dev write in Worker mode is refused with that hint. `headless_init`'s `server_worker` option starts the same Worker
from Deno, for `tests/app/server_worker_test.js`.

A Worker that stops after it started (an uncaught error) prints that the
server stopped, disconnects, and makes the server commands fail; reload to
play. Restarting it in place is left for later.

## Transport: a MessagePort driver in place of loopback

`net_drivers[0]` stays "the local connection", with `net_loop.ts`'s semantics,
so `connect local`, `Loop_SearchForHosts` and every `sock.driver === 0` check
keep working. In Worker mode the page and the Worker each put one end of a
MessagePort driver (`src/platform/net/net_msgport.ts`, **Done (#800)**) in
its place with `NET_SetLocalDriver` (`net_main.ts`), before `NET_Init`;
`NET_IsLocalClientSocket` and `NET_IsLocalServerSocket` then ask it instead
of `Loop_IsClientSocket` and `Loop_IsServerSocket`:

- The page's `Connect("local")` returns a qsocket at once and posts a
  `connect` on the port. The Worker's `CheckNewConnections` accepts it, as
  `Loop_CheckNewConnections` does once a server is up. A `connect` that comes
  before `map` has spawned waits in the Worker's queue; the port is ordered.
- Messages go in a pooled `ArrayBuffer`, transferred and handed back once
  read, so the steady state allocates no buffers (Golden Rule #4;
  `postMessage` itself allocates its envelope, which no Web API avoids
  without `SharedArrayBuffer`, and the site isn't cross-origin isolated).
- Flow follows loopback: a reliable message waits until the other side has
  read the last one, and an unreliable one waits (send returns 0) while the
  other side holds `NET_MAXMESSAGE + 4` bytes unread. What has been read is
  known only when the other side says so, and at most 16 messages may be
  unread, so a stalled reader doesn't make the sender allocate.
- `Close` posts `close`; the other side reads what was queued, then nothing
  (0, as `Loop_GetMessage` once its peer has gone), and its sends fail. So a
  Worker that fails or dies says so in a control message, not through the
  connection.
- The page sends the Worker its end in `init` as a `MessageChannel` port,
  not on the Worker itself: a port holds what arrives until the driver
  listens, which is only once `NET_Init` runs, after the paks are mounted.

A second message type on the same port carries the host's control traffic
(below). It is versioned with the page's build, so both ends always come from
one bundle.

## What crosses besides game messages

| Page to Worker                         | Worker to page                                   |
| -------------------------------------- | ------------------------------------------------ |
| `init`: argv, the mounted paks as `Blob`s in mount order, loose-file bases, the game module name | `ready`, or a start error (falls back to in-thread) |
| `cmd`: server command text (`map`, `changelevel`, `restart`, `load`, `save`, `kick`, `maxplayers`, `edicts`...) | `print`: console text, `conPrintf` and `conDPrintf`, shown by the page's console |
| `cvar`: every cvar the page sets       | `cvar`: every cvar the server or QuakeC sets      |
| `tick`: frame time and `key_dest` is game (single player) | `status`: `sv.active`, `sv.name`, `sv.paused`, `svs.maxclients`, active players, and the id of the request it answers |
| `spawn`: `map` or `load` text, the map file, a `load`'s save text | `spawned`: whether the map started, after the Worker's next frame |
| `shutdown`, `autosave`                 | `tock` (a tick ran), `loading` (a map is about to load), `autosaved` (the map, or none) |
| `tell`: a notice for the room's joiners | |
| `rtc`: a joiner's channel and its events (the relay) | `rtc`: the Worker's sends and closes (the relay) |
| `fetched`: whether the page has the file | `fetch`: a map a `changelevel` must fetch, which the page fetches too, so its client finds it on the reconnect |
|                                        | `storage`: a save or autosave the server wrote |

- **Commands** typed on the page run there and forward what is the
  server's: `changelevel`, `restart`, `save`, `edicts`/`edict`/`edictcount`/
  `profile` (printed by the Worker) and `maxplayers`. `listen` runs on the
  page, whose WebRTC driver answers a room's joiners, and is forwarded;
  `maxplayers` sets the page's `listen` by C's rule too, since the page's
  own `MaxPlayers_f` doesn't run. `map` and `load` read their arguments on the page and post a
  `spawn`; the page connects to `local` once `spawned` says the map started,
  and drops a `status` or `spawned` for an older request.
- **Server state the client reads** goes through `localServer()`
  (`src/core/host/local_server.ts`): `active`, `name`, `maxClients`,
  `maxClientsLimit`, `spawnCount`, `activeClients`. By default it reads this
  thread's `sv`/`svs`; in Worker mode `setLocalServer` installs a view the
  `status` message fills. The client's `sv.active` reads become
  `localServer().active` where they mean "a server runs in this tab"; those
  that mean "it ran inside this frame" stay `sv.active`, which is false on the
  page in Worker mode. `Loop_IsClientSocket` keeps meaning the local
  connection. This is PR 1, with no change in behaviour.
- **Client state the server reads** goes through `localClient()`
  (`src/core/host/local_client.ts`): `present`, `inGame` (`key_dest` is
  `key_game`), `signedOn`, `intermission`, and for the save comment
  `levelName`, `killedMonsters` and `totalMonsters`. By default it reads this
  thread's client; the Worker installs one the page keeps current, so the
  comment still shows what the HUD does.
- **Cvars** mirror both ways. A server cvar typed in the page's console
  (`skill`, `deathmatch`, `sv_gravity`) reaches the Worker before the next
  `cmd`; a QuakeC `cvar_set` of a client cvar reaches the page. Each side
  applies the other's change without echoing it back. The page alone reads and
  writes `config.cfg`.
- **Commands**: the page registers the server-only commands as forwarders
  that send their text as `cmd` and do the client half locally (`map`:
  `clDisconnect`, `key_dest`, `cls.mapstring`, then `connect local`, which
  the port's ordering holds until the Worker has spawned). Commands a joiner
  already forwards with `clc_stringcmd` (`god`, `give`, `kill`, `pause`,
  `status`, `say`) need nothing new: the page isn't the server, so
  `cmdForwardToServer` sends them as it does to a remote server.

## The rest of the coupling, site by site

Surveyed on `ed534fa`; each line is what the site becomes in Worker mode.

- **"Server in my frame" reads** stay `sv.active`: `cl_main.ts`'s
  `clLerpPoint` (no lerp without isolation), `clClearState` (the shared
  model cache), and the disconnect paths that shut the in-thread server down
  (PR 3 adds the Worker's). In Worker mode the page's client therefore lerps
  between ticks, as isolation already does, so replies that land 0 or 2 to a
  frame don't judder.
- **"Server in this tab" reads** read `localServer()`: no reconnect, no
  keepalive (`cl_parse.ts`), the menus' save gating, Continue, quit and new
  game confirms, `menu_gameoptions.ts`, `menu_advanced.ts`, `in_web.ts`'s
  auto-Escape and `touch.ts`'s bar (`input_port.server`), and
  `net_rtclobby.ts`'s room polling (`net_port.getServer()`).
- **"Server in step with the client" reads** read `clServerInStep()`
  (`cl_pred.ts`): a server in this thread, or single player's. Then there is
  no prediction (`clPredictMove`, `view.ts`'s `vUsePrediction`) and no
  render-time lerp buffer. A room's host in Worker mode has both.
- **Trust**: `clParseSvcStufftext` (`cl_parse.ts`) trusts the local server's `stufftext`
  (`sv.active` and `Loop_IsClientSocket`). The Worker's connection is driver 0,
  so a mod's `stuffcmd` in single player stays trusted, as now.
- **Client actions that end the server**: `disconnect`, `Host_Error` and
  `Host_EndGame` on the page, `pagehide` (`Host_PageHide`) and `game` post
  `shutdown`. `game` remounts paks, so it restarts the Worker with the new
  mount list. A Worker `Host_Error` drops its clients as now, so the page
  sees `svc_disconnect`, and the message comes as `print`.
- **Failure**: a `map` or `load` that fails in the Worker (no such map, a
  fetch that rejects) says so in a control message, and the page drops the
  `connect` it queued and leaves the loading plaque, as a failed `connect`
  does. (A closed connection only reads nothing, as loopback's does.) A Worker
  that can't start (an error, or no answer to `init` within 10 s) leaves the
  server on the page's thread for that load. One that fails after starting
  (`error`, or `failed`) disconnects the page's client and closes the room,
  with a console message; the server then needs a page reload. So does one
  that leaves a `tick` unanswered for 5 s of the page's frames, which the page
  also ends: it is not restarted. While a map loads, which blocks the Worker
  (it says `loading` first), the limit is 60 s. A page that stalls, sleeps or
  is hidden runs no frames, so it adds nothing; a hidden host notices a hung
  Worker when it is shown.
- **`svSpawnServer`'s direct `reconnect`** of the local client and
  `Host_ClearMemory`'s client half don't run in the Worker (no `ClientHost`);
  the page gets `reconnect` by `stufftext` and clears its models on the new
  signon, as a joiner does.
- **Server-set client globals**: `noclip_anglehack` goes in `status`.
- **Cvars**: the page sends every cvar it has, with flags, in `init`, and the
  Worker registers the ones it lacks, so QuakeC's `cvar()` of a client cvar
  reads the page's value and `cvar_set` of one is mirrored back. `localcmd`
  in the Worker runs in its own `Cbuf`; text it can't run (a client command)
  is posted as `cmd` to the page.
- **CSQC**: `csqcCanCall` compares `qcvm` with the server's VM; on the page
  in Worker mode there is only the CSQC VM, which is simpler.
- **Server-only debugging on the page** (deviations, printed when used in
  Worker mode): `r_showbboxes` draws the client's entities' boxes, not the
  server's; `viewmodel`/`viewframe`/`viewnext`/`viewprev` and the dev
  functions (`src/app/dev/`) need `host_serverworker 0`.
- **Agent API**: it already falls back to the client's view when
  `sv.active` is false (its `truth` paths), so `observe`, `cmd`, `goto`,
  `new_game` and `screen_rgba`, which `deno task smoke` and the browser
  check use, work in Worker mode. `icaro.cmd` waits for the Worker's `print`
  of a forwarded command before it returns. `truth` observations, the state
  hash and lockstep need the in-thread server: `?agent` picks it, and
  `?serverworker=0` for the dev functions.
- **Room messages**: `HostHidden_TellJoiners` writes `svc_print` into the
  clients' buffers; in Worker mode the page posts a `tell`, which the Worker
  writes.

## Save and load

The Worker has no `localStorage`. Its storage port is a `Map` of the
`quake_save_*` keys and the files QuakeC writes under `data/` (`pr_files.ts`,
`SW_IsServerKey`), sent with `init`; a write updates the map and posts
`storage`, and the page writes `localStorage` (the format, keys, import and
export don't change), printing an error if the browser's quota refuses it.
`load` reads the save on the page and sends its text with the `spawn`, so a
save imported or deleted after the Worker started loads as the page sees it;
the Worker's own map serves only `restart`'s `sv_autoload`.

The autosave on `pagehide` (`Host_AutoSave`) can't finish inside the event any
more: the page posts `autosave` and the Worker answers `autosaved` within a
few milliseconds, which `visibilitychange` (hidden) allows but `pagehide` may
not. The page writes the autosave's record (`Autosave_WriteMeta`) when the
answer comes.
Deviation: a page closed outright keeps the last periodic autosave
(Ironwail's `Host_CheckAutosave`, which already runs) or the one written when
it was hidden. Measured before shipping.

## Timing

**Single player** stays paced by the page, so the server runs the same ticks
as now:
`_Host_FilterTime` on the page decides the frame time and the 72 Hz net tick
(renderer/network isolation), and each frame with a tick posts `tick`
(frame time, `key_dest` is game) with the player's move. The Worker runs
`Host_ServerFrame` on it. A hidden tab sends no ticks, so the game stops, as
today. Pausing in the menus and console is the same rule fed by `tick`.
Ticks wait for the Worker: the page posts the next one only once the last
`tock` is back, adding up the frame time in between (clamped to 0.1 s, as
`_Host_FilterTime` does), so a slow Worker runs fewer, longer ticks rather
than a queue of them.

The move and the server's reply now cross a thread, so the reply the client
reads is one tick old (one frame at up to 72 Hz). Options:

- **(a) Post the tick at the end of the page's frame** (chosen): the
  Worker runs while the page waits for vsync, and the next frame reads the
  result. Mouse look stays immediate (the client turns `cl.viewangles`
  itself); movement and firing show up to one frame later than now. The page
  sheds the server's time from every frame.
- **(b) Wait for the reply inside the frame**: no added latency, but the page
  sits idle while the server runs, so single player gains nothing but the
  Worker's own heap.

Demos, `timedemo` and demo recording are client-side and don't change.

**Rooms** (`maxplayers` above 1) run on the Worker's own clock at the rate
they tick at now (`host_netinterval`, 72 Hz by default), with the dedicated
room's fixed-tick clock (`Room_TicksDue`, in `src/core/host/room_clock.ts` so
both use it; at `host_maxfps` 72 or below, which turns the interval off, a
tick is `1/host_maxfps`, as the page's server frames are), so a hidden or stalled host tab no longer stops the room. The Worker
starts the clock when a frame leaves `maxplayers` above 1 and stops it when
one leaves it at 1; meanwhile the page's `tick`s run no server frame. The
host's own client predicts and interpolates as a joiner does (QW pmove,
`cl_pred.ts`; decided 2026-12-10): lerping between two snapshots left its view
uneven, since the Worker's clock beats against the display's frames. The
server's NetQuake physics stays authoritative. With `?serverworker=0` the host
is as before.

`host_hidden.ts` keeps its ticker while a room is hosted: it now runs only
the page's frames, which the host's own client still needs, since a reliable
message over the MessagePort waits until the client has read the last one
and a client that never reads would overflow its server-side buffer. Its
warning says only a locked phone stops the room, and its notices to the
joiners are sent by the Worker (`tell`). Phones still freeze a hidden tab,
Worker and all.

## WebRTC joiners (`-listen`, "Host on this browser")

`RTCPeerConnection` isn't exposed to Workers, so signalling and the peer
connections stay on the page (`net_rtclobby.ts`, `net_webrtc.ts`). Two steps:

1. **Relay** (ships first, works everywhere): the host side of `net_webrtc.ts`
   splits at the data channel. The page (`RTC_SetHostRelay`) keeps each
   joiner's peer connection, signalling, ICE restart, hello timeout and the
   drain before a close; the Worker's driver (`RTC_Init(level, false)`,
   `RTC_AdoptPeer`) runs the hello, its socket and reply, the packet
   sequence and the sends over a proxy of each channel (`RTCChannelLike`:
   `label`, `readyState`, `bufferedAmount`, `binaryType`, `send`, `close`,
   `onmessage`, `onopen`, `onclose`, `onerror`; `net_rtcrelay.ts`). The page
   learns of the accept from the reply it relays, and keeps the in-band
   restart signals that follow. Each channel event on the page is posted at
   once; nothing waits for a timer, so a hidden tab's throttling doesn't
   delay it. The Worker's sends are copied into transferred buffers that the
   page returns with the channel's `bufferedAmount` (an ack), so a proxy's
   `bufferedAmount` is the page's last word plus what is on its way, and
   `bufferedamountlow` reports a drain. The relay's messages share the
   server Worker's port (`rtc`), in order with the game's.
   The Worker registers the driver with no lobby; the page registers the
   room. The room ends on the page (`RTCLobby_ServerShutdown`) when the
   page's `Host_ShutdownServer` asks the Worker to stop, when the Worker's
   status says its server stopped by itself, and when the Worker fails; a
   failed Worker's joiners are closed on the page. A host tab that goes away
   (`Host_PageHide`) asks the Worker to end the game, but its
   `svc_disconnect` would have to come back through the page, which doesn't
   wait: joiners see their connection close as the page unloads (a browser
   that keeps the page frozen, rather than unloading it, is unverified).
2. **Transfer** (where the browser allows it): the joiner's two data channels
   are transferred to the Worker (Chromium 130+, Firefox 144+; measured in
   Chromium 156 by the spike), so packets skip the page. A `DataCloneError`
   keeps the relay. ICE restarts (#618) and TURN renewals stay on the page,
   which keeps the peer connection.

## Build

- `new Worker(new URL("./server_worker.ts", import.meta.url), { type:
  "module" })`. Vite bundles the Worker with its imports resolved, so the
  import map problem the spike found doesn't arise; the graph imports no
  `three` anyway. Vite's `worker.format` is already `"es"`.
- `CLIENT_WORKER_ASSETS` (`web/build/bundle.js`) gains `server_worker`, so the
  service worker precaches it and the build fails if it's missing.
- The dev server serves it as modules, as it does `host_tick_worker.ts`.
- Paks: the page sends the Worker its mount list. Paks stored in OPFS or
  IndexedDB go as the same `Blob`s, which structured clone shares without
  copying. Fetched paks are `ArrayBuffer`s the page keeps, so the Worker
  fetches the same URLs again, from the HTTP cache or the service worker,
  and holds its own bytes. With its own BSPs and progs that is about the
  60 MB the spike estimated for a second engine copy, plus the fetched paks'
  size [estimate].

## PRs, each on its own

1. **Seams, no behaviour change**: `localServer()` (client side) and
   `localClient()` (server side); tests. **Done (#799)**
2. **Port driver**: `net_msgport.ts`, with Deno tests over a
   `MessageChannel` (connect before accept, reliable/unreliable order, flow,
   close, buffer reuse, control order). Not wired in. **Done (#800)**
3. **Single player in the Worker**, in two:
   - **3a, engine hooks, no behaviour change**: `NET_SetLocalDriver` and the
     local-socket checks, `Host_Init`'s `startupConfigs: false`,
     `Host_WorkerFrame`, the page's `Host_SetWorkerTicker` (called after the
     frame's reads, so the Worker hears what was read before the tick),
     `Host_SetShutdownNoWait`, and `cvarSetChangeListener`.
   - **3b**: `server_worker.ts`, the forwarders, cvar mirror, storage map,
     `tick` pacing, `host_serverworker` (default 0 in this PR), the build
     changes; smoke and browser check with it on.
4. **Rooms in the Worker**, in two:
   - **4a, seams, no behaviour change**: the room clock in
     `src/core/host/room_clock.ts`, `net_webrtc.ts`'s `RTCChannelLike`,
     `RTC_SetHostRelay` and `RTC_AdoptPeer`, and `net_rtcrelay.ts`, with
     Deno tests over a `MessageChannel`. Not wired in.
   - **4b** (**Done (#896)**): the Worker's own room clock, the relay
     wired through the server Worker's port, `-listen` and `maxplayers`
     lifted, the room's teardown on the page, `host_hidden.ts`'s notices
     and warning; a two-tab check.
5. **Default on** (**Done (#898)**): `host_serverworker 1`, docs (this file's status,
   `browser-hosted-rooms.md`, `architecture-plan.md`).
6. **Later**: transferred data channels.

## Checked at the default

In desktop Chromium, with LibreQuake and a local lobby (2026-12-10):

- Hosting from Online, Start Game, with a second tab joining: works. So does
  `?listen=4`.
- A host tab that is truly hidden for 6 minutes (driven over raw CDP, since
  Playwright keeps every page visible): the joiner's clock keeps real time,
  chat arrives, a late joiner gets in, and the host recovers.
- An error thrown in the Worker with a joiner connected: the host says that
  the server needs a reload, and the joiner's connection closes.
- A Worker stuck in a loop: after 5 s the host prints the reload message and
  the joiner loses the connection. Not counted as stuck: a Worker blocked for
  3 s, or for 8 s while loading a map (`map`, `changelevel`, `restart`), a
  page busy for 10 s and a tab hidden for 20 s.
- The host's own view: single player moves as evenly as with
  `?serverworker=0`. A room host's did not while it lerped: noclipping on a
  60 Hz display, 22% of frames barely moved the view (12% on the page). With
  prediction, 11%. Walking, noclip, fly, death, `changelevel` and hitting a
  moving joiner behaved.
- `tools/browser/perf.js`, single player: with the production bundle and the
  low-end profile (spin path, four runs a side), frame times and load time
  are no worse than with `?serverworker=0`, and the page's heap is about
  4 MB smaller. It runs no rooms and doesn't count the Worker's memory.
- Playwright's WebKit (27.2): single player and a room hosted from Start Game
  run the server in the Worker, and an error thrown in it prints the reload
  message. Joining was not checked: two pages of that browser don't connect
  even with a bare data channel.

Not checked: Safari itself, Firefox (Playwright's build didn't start on the
test machine), real phones (so `perf.js`'s Android mode has not run), and a
hidden host outside Chromium.

Decided 2026-12-10: the page watches for a hung Worker and treats it as a
crash, with no restart (Failure, above).

Decided 2026-12-10: a room's host predicts its own movement as a joiner does
(Timing, above), for the uneven view that lerping gave.

## Not decided here

- An agent API that steps a Worker server (async `step`), so lockstep and
  `truth` work in Worker mode.
- Memory on low-end phones with two engine copies [unmeasured].
