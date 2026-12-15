# The local server in a Worker (design)

Design notes, 2026-12-10, against `dev` at `ed534fa` (the #796 merge).
Approved by the maintainer on 2026-12-10, with option (a) for single-player
timing and a host client that lerps without prediction (see Timing; changed the
same day to one that predicts). Built, and the Worker is the default; what each
PR did is on the [server wiki page](../wiki/server.md). This is option B of
`browser-hosted-rooms.md` ("Where the host's server runs"), for single player
as well as rooms.

## Shape

Two hosts in one tab, the C's client/server split with a thread between them:

- **Page**: `host.ts` with its `ClientHost`, but `sv.active` is never true
  there. Its client connects to `local` as before.
- **Server Worker** (`apps/web/src/server_worker.ts`, a module Worker): `host.ts`'s
  `hostInit` with no `ClientHost`, and a flag that skips `quake.rc` and the
  saved config (the page sends its cvars instead). Not the dedicated server's
  `Host_Init_Server`: single player needs `host.ts`'s listen-server frame (the
  menu pause, the periodic autosave, the isolation tick). It mounts the same
  paks and runs the game module's server half. It loads no client, renderer,
  sound or `three`: `host.ts` imports only `client_port.ts`'s types, and
  `apps/room-server/tests/dedicated_server_graph_test.js` walks the entry's import
  graph as it does the dedicated server's.

A page always runs its local server in the Worker: the in-thread server, its
`?serverworker=` parameter and the fallback were removed in stage 4 PR 11
([stage 4](stage-4-separate-realms.md)). A page whose Worker fails to start
(`ready` within 10 s) says so and has no single player or hosting; `map` and
`load` answer "no local server". It can still join a server. The cvar
`host_serverworker` is registered and archived for one release so a saved one
loads silently, and nothing reads it. `?agent=` starts the agent's own Worker
entry (`apps/headless/agent/server_worker_entry.ts`), which the harness steps
and probes. `tools/dev` sessions run the server in a Worker with the dev entry
(`apps/headless/dev/server_worker_entry.ts`), and a dev write on a page whose
Worker no harness is linked to is refused. `headless_init`'s `server_worker` option starts the same Worker
from Deno, for `apps/web/tests/server_worker_test.js`.

A Worker that stops after it started (an uncaught error) prints that the
server stopped, disconnects, and makes the server commands fail; reload to
play. Restarting it in place is left for later.

## Transport: a MessagePort driver in place of loopback

`net_drivers[0]` stays "the local connection", with `loopback.ts`'s semantics,
so `connect local`, `loopSearchForHosts` and every `sock.driver === 0` check
keep working. In Worker mode the page and the Worker each put one end of a
MessagePort driver (`src/net/message_port.ts`) in
its place with `netSetLocalDriver` (`net/transports.ts`), before `netInit`;
`netIsLocalClientSocket` and `netIsLocalServerSocket` then ask it instead
of `loopIsClientSocket` and `loopIsServerSocket`:

- The page's `Connect("local")` returns a qsocket at once and posts a
  `connect` on the port. The Worker's `CheckNewConnections` accepts it, as
  `loopCheckNewConnections` does once a server is up. A `connect` that comes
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
  (0, as `loopGetMessage` once its peer has gone), and its sends fail. So a
  Worker that fails or dies says so in a control message, not through the
  connection.
- The page sends the Worker its end in `init` as a `MessageChannel` port,
  not on the Worker itself: a port holds what arrives until the driver
  listens, which is only once `netInit` runs, after the paks are mounted.

A second message type on the same port carries the host's control traffic
(below). It is versioned with the page's build, so both ends always come from
one bundle.

## What crosses besides game messages

| Page to Worker                         | Worker to page                                   |
| -------------------------------------- | ------------------------------------------------ |
| `init`: argv, the mounted paks as `Blob`s in mount order, loose-file bases, the game module name | `ready`, or a start error (the page has no local server) |
| `cmd`: server command text (`map`, `changelevel`, `restart`, `load`, `save`, `kick`, `maxplayers`, `edicts`...) | `print`: console text, `conPrintf` and `conDPrintf`, shown by the page's console |
| `cvar`: every cvar the page sets       | `cvar`: every cvar the server or QuakeC sets      |
| `tick`: frame time and `key_dest` is game (single player) | `status`: `sv.active`, `sv.name`, `svs.maxclients` and its limit, `svs.spawncount`, active players, `noclip_anglehack`, and the id of the request it answers |
| `spawn`: `map` or `load` text, the map file, a `load`'s save text | `spawned`: whether the map started, after the Worker's next frame |
| `probe`: a harness's named read or write, run where the server is | `probed`: its result, or why it failed |
| `shutdown`, `autosave`                 | `tock` (a tick ran), `loading` (a map is about to load), `autosaved` (the map, or none) |
| `tell`: a notice for the room's joiners | |
| `rtc`: a joiner's channel and its events (the relay) | `rtc`: the Worker's sends and closes (the relay) |
| `boxesback`: a `boxes` buffer, for the next | `boxes`: while `r_showbboxes` is on in single player, what `DebugServerView` reads, in one transferred buffer |
| `fetched`: whether the page has the file | `fetch`: a map a `changelevel` must fetch, which the page fetches too, so its client finds it on the reconnect |
| `unsaved`, `pruned`: the page's storage is full, so the save wasn't stored, or took the room of `autosave/` saves | `storage`: a save or autosave the server wrote |

- **Commands** typed on the page run there and forward what is the
  server's: `changelevel`, `restart`, `save`, `kick` (while the Worker's server
  runs, so it runs as the console's; else it is a client command),
  `edicts`/`edict`/`edictcount`/`profile` (printed by the Worker) and
  `maxplayers`. `listen` runs on the
  page, whose WebRTC driver answers a room's joiners, and is forwarded;
  `maxplayers` sets the page's `listen` by C's rule too, since the page's
  own `maxPlayersF` doesn't run. `map` and `load` read their arguments on the page and post a
  `spawn`; the page connects to `local` once `spawned` says the map started,
  and drops a `status` or `spawned` for an older request.
- **Server state the client reads** goes through `localServer()`
  (`src/host/local_server.ts`): `active`, `name`, `maxClients`,
  `maxClientsLimit`, `spawnCount`, `activeClients`. By default it reads this
  thread's `sv`/`svs`; in Worker mode `setLocalServer` installs a view the
  `status` message fills. The client's `sv.active` reads become
  `localServer().active` where they mean "a server runs in this tab"; those
  that mean "it ran inside this frame" stay `sv.active`, which is false on the
  page in Worker mode. `loopIsClientSocket` keeps meaning the local
  connection. This is PR 1, with no change in behaviour.
- **Client state the server reads** goes through `localClient()`
  (`src/host/local_player.ts`): `present`, `inGame` (`key_dest` is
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

- **"Server in my frame" reads** stay `sv.active`: `connection.ts`'s
  `clLerpPoint` (no lerp without isolation), `clClearState` (the shared
  model cache), and the disconnect paths that shut the in-thread server down
  (PR 3 adds the Worker's). In Worker mode the page's client therefore lerps
  between ticks, as isolation already does, so replies that land 0 or 2 to a
  frame don't judder.
- **"Server in this tab" reads** read `localServer()`: no reconnect, no
  keepalive (`parse/signon.ts`), the menus' save gating, Continue, quit and new
  game confirms, `gameoptions.ts`, `advanced.ts`, `web_input.ts`'s
  auto-Escape and `touch.ts`'s bar (`input_port.server`), and
  `rtc_lobby.ts`'s room polling (`net_port.getServer()`).
- **"Server in step with the client" reads** read `clServerInStep()`
  (`prediction.ts`): only a lockstep step (`hostFrameStep`), which runs the
  server's tick and reads its reply in one frame. Then there is no prediction
  (`clPredictMove`, `view.ts`'s `vUsePrediction`) and no render-time lerp
  buffer. Single player and a room's host have both, since the Worker's reply
  is read a frame after the move.
- **Trust**: `clParseSvcStufftext` (`parse/svc.ts`) trusts the local server's `stufftext`
  (`sv.active` and `loopIsClientSocket`). The Worker's connection is driver 0,
  so a mod's `stuffcmd` in single player stays trusted, as now.
- **Client actions that end the server**: `disconnect`, `hostError` and
  `hostEndGame` on the page, `pagehide` (`hostPageHide`) and `game` post
  `shutdown`. `game` remounts paks, so it restarts the Worker with the new
  mount list. A Worker `hostError` drops its clients as now, so the page
  sees `svc_disconnect`, and the message comes as `print`.
- **Failure**: a `map` or `load` that fails in the Worker (no such map, a
  fetch that rejects) says so in a control message, and the page drops the
  `connect` it queued and leaves the loading plaque, as a failed `connect`
  does. (A closed connection only reads nothing, as loopback's does.) A Worker
  that can't start (an error, or no answer to `init` within 10 s) leaves the
  page without a local server for that load. One that fails after starting
  (`error`, or `failed`) disconnects the page's client and closes the room,
  with a console message; the server then needs a page reload. So does one
  that leaves a `tick` unanswered for 5 s of the page's frames, which the page
  also ends: it is not restarted. While a map loads, which blocks the Worker
  (it says `loading` first), the limit is 60 s. A page that stalls, sleeps or
  is hidden runs no frames, so it adds nothing; a hidden host notices a hung
  Worker when it is shown.
- **`svSpawnServer`'s direct `reconnect`** of the local client and
  `hostClearMemory`'s client half don't run in the Worker (no `ClientHost`);
  the page gets `reconnect` by `stufftext` and clears its models on the new
  signon, as a joiner does.
- **Server-set client globals**: `noclip_anglehack` goes in `status`. The
  Worker clears it as each map loads, where the client does at serverinfo.
- **External `.vis`**: the page applies it to its server's world, whose name
  comes with `loading`, ahead of the map's serverinfo.
- **`viewmodel` family**: the page sends `viewthing` with its models' frame
  counts; the server steps the frame and answers with the entity's model.
- **Cvars**: the page sends every cvar it has, with flags, in `init`, and the
  Worker registers the ones it lacks, so QuakeC's `cvar()` of a client cvar
  reads the page's value and `cvar_set` of one is mirrored back. `localcmd`
  in the Worker runs in its own `Cbuf`; text it can't run (a client command)
  is posted as `cmd` to the page.
- **CSQC**: `csqcCanCall` compares `qcvm` with the server's VM; on the page
  in Worker mode there is only the CSQC VM, which is simpler.
- **Server-only debugging on the page** (deviations):
  `r_showbboxes` draws the server's boxes: the Worker sends them after each
  frame (`src/host/debug_boxes.ts`).
- **Agent API**: it already falls back to the client's view when
  `sv.active` is false (its `truth` paths), so `observe`, `cmd`, `goto`,
  `new_game` and `screen_rgba`, which `deno task smoke` and the browser
  check use, work in Worker mode. `icaro.cmd` waits for the Worker's `print`
  of a forwarded command before it returns. With `?agent`, `truth`
  observations, the state hash and lockstep work there too
  ([stage 4](stage-4-separate-realms.md#lockstep-probes-and-the-agent-harness));
  the dev functions that read or write the server go there through the dev
  entry's probes.
- **Room messages**: `hostHiddenTellJoiners` writes `svc_print` into the
  clients' buffers; in Worker mode the page posts a `tell`, which the Worker
  writes.

## Save and load

The Worker has no `localStorage`. Its storage port is a `Map` of the
`quake_save_*` keys and the files QuakeC writes under `data/` (`files.ts`,
`SW_IsServerKey`), sent with `init`; a write updates the map and posts
`storage`, and the page writes `localStorage` (the format, keys, import and
export don't change), printing an error if the browser's quota refuses it.
`load` reads the save on the page and sends its text with the `spawn`, so a
save imported or deleted after the Worker started loads as the page sees it;
the Worker's own map serves only `restart`'s `sv_autoload`.

`sv_autoload 1`'s "Load last save? (y/n)" is asked on the page: the Worker,
which has no screen, posts `askload` (`hostSetAskPage`, `host/ask_load.ts`),
and the page shows the prompt and posts `askloaded` with the answer. A page
with no game client to ask on answers yes. The headless host's client asks,
as it did with the server in-thread (`scrModalMessage` says yes only when
dedicated); a room's server has no page and loads without asking. A second
ask while the prompt is up (a dead player's progs restart again) goes
unanswered; the first answer counts, and svAutoLoad's callback does nothing
once the game has moved on.

The autosave on `pagehide` (`hostAutoSave`) can't finish inside the event any
more: the page posts `autosave` and the Worker answers `autosaved` within a
few milliseconds, which `visibilitychange` (hidden) allows but `pagehide` may
not. The page writes the autosave's record (`autosaveWriteMeta`) when the
answer comes.
So the event itself first records the newest save the page already holds of
the same game (`LocalServerLink.lastSave`): the last periodic autosave
(Ironwail's `Host_CheckAutosave`), the one written when it was hidden, or a
save the player made or loaded. The answer's record replaces it.
Deviation: Continue after a page closed outright loads that save, which is as
old as the last quiet moment `sv_autosave_interval` allowed, not the moment of
closing; with no save of the game yet, nothing is offered.

Only the page's storage can be full. `saveStore` (`platform/save_store.ts`)
then removes the `autosave/` saves to make room, as the server did on the
page's thread, and puts them back if that isn't enough. The page answers
`pruned` or `unsaved`, and the Worker's copy of the saves and `sv.lastsave`
follow.

## Timing

**Single player** stays paced by the page, so the server runs the same ticks
as now:
`_Host_FilterTime` on the page decides the frame time and the 72 Hz net tick
(renderer/network isolation), and each frame with a tick posts `tick`
(frame time, `key_dest` is game) with the player's move. The Worker runs
`hostServerFrame` on it. A hidden tab sends no ticks, so the game stops, as
today. Pausing in the menus and console is the same rule fed by `tick`.
Ticks wait for the Worker: the page posts the next one only once the last
`tock` is back, adding up the frame time in between (clamped to 0.1 s, as
`_Host_FilterTime` does), so a slow Worker runs fewer, longer ticks rather
than a queue of them.

A lockstep harness posts the tick itself instead: `ServerWorker.step` resolves on
its `tock`, and `hostFrameStep` (`host/frame.ts`) runs it between the frame's
halves, so that frame reads the tick's reply
([Stepping](stage-4-separate-realms.md)).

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
room's fixed-tick clock (`Room_TicksDue`, in `src/server/room_clock.ts` so
both use it; at `host_maxfps` 72 or below, which turns the interval off, a
tick is `1/host_maxfps`, as the page's server frames are), so a hidden or stalled host tab no longer stops the room. The Worker
starts the clock when a frame leaves `maxplayers` above 1 and stops it when
one leaves it at 1; meanwhile the page's `tick`s run no server frame. The
host's own client predicts and interpolates as a joiner does (QW pmove,
`prediction.ts`; decided 2026-12-10): lerping between two snapshots left its view
uneven, since the Worker's clock beats against the display's frames. The
server's NetQuake physics stays authoritative.

`host_hidden.ts` keeps its ticker while a room is hosted: it now runs only
the page's frames, which the host's own client still needs, since a reliable
message over the MessagePort waits until the client has read the last one
and a client that never reads would overflow its server-side buffer. Its
warning says only a locked phone stops the room, and its notices to the
joiners are sent by the Worker (`tell`). Phones still freeze a hidden tab,
Worker and all.

## WebRTC joiners (`-listen`, "Host on this browser")

`RTCPeerConnection` isn't exposed to Workers, so signalling and the peer
connections stay on the page (`rtc_lobby.ts`, `webrtc.ts`). Two steps:

1. **Relay** (ships first, works everywhere): the host side of `webrtc.ts`
   splits at the data channel. The page (`rtcSetHostRelay`) keeps each
   joiner's peer connection, signalling, ICE restart, hello timeout and the
   drain before a close; the Worker's driver (`rtcInit(level, false)`,
   `rtcAdoptPeer`) runs the hello, its socket and reply, the packet
   sequence and the sends over a proxy of each channel (`RTCChannelLike`:
   `label`, `readyState`, `bufferedAmount`, `binaryType`, `send`, `close`,
   `onmessage`, `onopen`, `onclose`, `onerror`; `rtc_relay.ts`). The page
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
   page's `hostShutdownServer` asks the Worker to stop, when the Worker's
   status says its server stopped by itself, and when the Worker fails; a
   failed Worker's joiners are closed on the page. A host tab that goes away
   (`hostPageHide`) asks the Worker to end the game, but its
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
- `CLIENT_WORKER_ASSETS` (`tools/client-build/bundle.js`) gains `server_worker`, so the
  service worker precaches it and the build fails if it's missing.
- The dev server serves it as modules, as it does `host_tick_worker.ts`.
- Paks: the page sends the Worker its mount list. Paks stored in OPFS or
  IndexedDB go as the same `Blob`s, which structured clone shares without
  copying. Fetched paks are `ArrayBuffer`s the page keeps, so the Worker
  fetches the same URLs again, from the HTTP cache or the service worker,
  and holds its own bytes. With its own BSPs and progs that is about the
  60 MB the spike estimated for a second engine copy, plus the fetched paks'
  size [estimate].

## Not decided here

- An agent API that steps a Worker server (async `step`), so lockstep and
  `truth` work in Worker mode.
- Memory on low-end phones with two engine copies [unmeasured].
