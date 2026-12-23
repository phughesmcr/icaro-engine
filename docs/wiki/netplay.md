# Netplay

Playing together: rooms hosted in a browser, the lobby that finds them, Icaro's own
protocol, and prediction over a real network. Quake's own protocols and demos are
on [net](net.md), and the server's physics on [server](server.md).

Quake's multiplayer was made for local networks: each player saw their own
movement only after a trip to the server and back. QuakeWorld made it work over
modems. The client predicts itself, each packet repeats the last moves in case one
is lost, and what a player is sent depends on the rate they can take. Dedicated
servers that anyone could run, found through a master list, did the rest.

Icaro keeps QuakeWorld's ideas and changes where the server runs. A web page can't
be reached from outside as a server can, so a room runs in a player's own browser,
and the others connect to it directly by WebRTC. Nobody has to run or pay for a
server, and a link is enough to join. The price is that a room ends when its host
leaves.

## In the code

- `apps/lobby/`: the lobby. `worker/` runs it on Cloudflare, `local_lobby.ts` on
  your own machine and `lan.ts` on a local network.
- `src/platform/browser/net/`: WebRTC, the lobby's connection and WebSocket.
- `src/net/`: packets (`framing.ts`, `channel.ts`), rooms and `fake_link.ts`.
- `src/client/predict/prediction.ts`, its metric rings in `metrics.ts`, and
  `src/client/lerp.ts`, which draws other players between two snapshots.
- `src/server/antilag.ts`: lag compensation.
- `apps/room-server/`: one room without a browser.
- `tools/netplay/`: the test harness, which plays several clients over a bad
  network.

## Rooms and the lobby

A host opens a room from the Multiplayer menu, and the lobby gives it an
eight-character code. The lobby passes messages between host and joiner until
their browsers have connected, and is then out of the way: if it goes down, the
game goes on, but nobody new can join until it is back. Where the two can't connect directly, the
traffic goes through a relay (TURN), whose credentials the lobby renews during
play, so without the lobby a relayed player drops when theirs run out.

- A room is private unless its host lists it, and is listed with the host's name.
  The public site's lobby has no list (`PUBLIC_ROOMS`), so its rooms are all
  private: a room is joined by its link or code. A local lobby keeps the list.
- The menus follow the lobby. With no list, Start Game has no _Listed_ row and Join
  Game asks for a room code; official servers stay. They do the same until the lobby
  has answered, or when it can't be reached: Join Game then says why, and Space retries.
- It ends when the host's page closes. A host that only loses its network
  disappears from the list after 90 seconds.
- A host that loses the lobby (a network drop, a lobby deploy) asks for its room
  again by itself, after 1 to 2 seconds and then up to every 60, and gets the same
  code, so old links work. The lobby holds a lost room's code for 50 to 60 minutes;
  until the host is back, a joiner waits and joins again by itself. A room the host ends is
  forgotten at once. With Turnstile on, the host sees the check again, over its game.
  Taking the code back needs the ticket the lobby gave the host, which the page keeps
  in memory, so a reload starts a new room (except the reload after a lost graphics
  device). The ticket isn't tied to an address, and coming back has its own limit.
  Someone who knows only the code can join, but can't take, end or free it.
- A room hosted in a browser holds up to 16 players, or a game's `players.max` if
  that is less: _Max players_ in Start Game, which starts at the game's `players.default` (`icaro.json`), else 4,
  never above its `players.max`.
- When a room starts, an invite screen shows its link as a QR code, and its code, and
  shares or copies the link. The Multiplayer menu opens it again, and so does a map
  with a [`trigger_invite`](trenchbroom.md). The link also names
  the host's game data (`?base=`). A game on itch.io links to
  [its itch page](web.md#itchio) instead.
- A player whose page runs other game data than the host's, whether they come from the list,
  a typed code or a link, is moved to it: the host tells the lobby its `?base=` name, and
  the page starts again on that, without any `?game=` it had. It moves only to LibreQuake
  or Icaro's base, and refuses any other with the reason.
- A room carries its host's protocol revision. A joiner on another one is told before
  connecting who must reload: the host, or the joiner, who is offered the reload.
- A join by link or code of a room that isn't there shows its own screen (`join_failed.ts`),
  with _Host a new room_ and _Back to the launcher_. While the lobby holds the code
  for its host, the screen joins again every 5 seconds.
- A join that fails shows the same screen with the step that failed (reaching the
  lobby, the lobby's refusal, the robot check, the host not answering, the direct
  connection, the game data) and one thing to try. A kick, another build and a
  host's refusal keep their own messages. Nothing is counted or sent.
- A guest can't pause the game or act as the host, cheats only with
  `sv_guestcheats 1`, and never sees another player's address in `status`.
- The lobby limits how fast one address can open rooms, join or guess codes, and
  holds 500 rooms. The numbers are in `apps/lobby/lobby_rtc.ts`.

### How a browser hosts

- **The lobby.** Its logic is a plain module (`apps/lobby/lobby_rtc.ts`) that the
  Durable Object and the local lobby share, so tests need no network. It relays
  offers, answers and candidates by peer id without reading them: a joiner may
  signal only its room's host, and a host only its joiners. The Durable Object
  sleeps between messages, so each socket's session is in its attachment and the
  per-address limits in its storage. A closed socket isn't always reported, so
  stale rooms are pruned on each request and by an alarm set while sockets are open.
  `Origin` only filters browsers; Turnstile and the per-address limits hold back a
  script. What a host says about its room is not checked.
- **Routers.** The lobby passes on the ICE servers as they are, with TURN over TCP
  and TLS on 443 for networks that block UDP. A joiner renews its relay credentials
  halfway through their life and restarts ICE onto them, and also restarts when its
  connection has been disconnected for 3 s or has failed; either end closes a failed
  one after 10 s. The restart's offer and answer cross the open reliable channel as
  strings (game packets are binary), so nothing reconnects.
- **The host's server** runs in the host's page, as a NetQuake listen server does.
  Every page has 16 slots, whatever `-listen` says, because a page opens before its
  player decides to host; `?listen=N` stands for `-listen N`. A host whose page
  goes away tries `svc_disconnect` once, without waiting (`hostPageHide`), but a
  closing page may not get it out, so joiners also go by the channel closing.
- **A hidden host.** A hidden tab gets no animation frames and runs its own timers
  once a second, but a Worker's 20 Hz timer keeps going in desktop Chrome. So while
  a room is hosted, a Worker ticks the frame loop when the tab is hidden, or when it
  is shown but its frames have stalled (`src/platform/browser/host_hidden.ts`). The
  host holds a wake lock, and joiners are told when the host goes quiet.
  `deno task netplay-browser` checks it.
- **Message sizes.** A reliable message is one data-channel message of at most
  64,009 bytes, under the 65,536 that a peer stating no limit accepts. An
  unreliable one is kept to 1,200 bytes, so it isn't split: losing one piece would
  lose all of it.

### Official servers

Whoever publishes a game can run official servers for it: rooms that don't end when a
player leaves, always on or only for an event such as a tournament. Each is one
[game server](../../apps/room-server/README.md), which holds one room of up to 24 players
(see [Room size](#room-size)) over a WebSocket. Players don't need it to play with friends.

1. Start the server with the game's map and rules, on a machine that stays on.
   `-maxperip` is the number of connections one address may open: for an event give it the
   number of players who share a venue's connection and a few more, since a lost connection
   counts until it times out (65 s). It is 8 otherwise, and changes this server only.

   ```bash
   deno task game -map lqdm7 -maxclients 16 -maxperip 20 -fraglimit 20 -timelimit 10
   ```

2. Give it a `wss://` address
   ([how to](../../apps/room-server/README.md#the-connection)).
3. Add the server to `apps/web/src/official_servers.ts`, with its name, its address and the
   game data it runs, then build and deploy the page. The list is empty in this repository.

- Join Game lists the official servers in white above the players' rooms, also when the
  lobby can't be reached. The menu doesn't show who is playing on them, or whether they are up.
- Joining one puts its link in the address bar, such as
  `https://quake.example.com/?base=librequake&connect=wss://play.example.com`. The server
  doesn't tell a player which game data it runs, so the link names it: `?base=`, and
  `?game=` for a mod. A page that runs other data starts again on the server's.
- `?connect=` joins only the servers in the list, and any other address is refused.
- These servers don't use the lobby, so its limits don't apply.
- A page on your own machine may also join a server there or on a private network. To try
  one out, run the server as above and `deno task serve`, then open
  `http://127.0.0.1:8137/?base=librequake&connect=ws://127.0.0.1:26000`.
- A player who couldn't join (the server was full or not up yet) is back at the menu, and
  has to join again: reloading the page doesn't retry.

### Room size

A dedicated room takes up to 24 players (`ROOM_MAX_PLAYERS` in
`src/platform/player_limits.ts`; the engine's other limits on players follow it, and
`tests/platform/player_limits_test.ts` checks that they do). A room hosted in a browser
takes 16 (`BROWSER_HOST_MAX_PLAYERS`): the host's page serves every guest over WebRTC,
whose datagrams are 1200 bytes, and 15 busy guests took 5.4 Mbit/s. The room's default
size is unchanged (`players.default`, else 4), as is `maxclients`, so a mod that
assumes 16 sees what it did.

What the number rests on, measured with `deno task netplay` on a 12-core M4 Pro,
32 headless clients at most on the same machine, LibreQuake's `lqdm7`, everyone running,
jumping, turning and firing, 20 s windows, 2 runs each, the room at 60 Hz:

| players | tick mean / p99 (ms) | room CPU | datagram, largest / mean (bytes) | down per client (KB/s) | busy snapshots over 1400 bytes |
| --- | --- | --- | --- | --- | --- |
| 8 | 0.25 / 0.50 | 4 % | 675 / 152 | 9.8 | 0 |
| 16 | 0.49 / 0.86 | 7 % | 1398 / 279 | 17 | 0 |
| 24 | 0.85 / 1.66 | 11 % | 1399 / 428 | 26 | 0.1 to 0.5 % |
| 32 | 1.5 / 4.0 | 16 % | 1399 / 565 | 35 | 3.1 to 3.8 % |

- The server is cheap (16.7 ms is a tick), and prediction error did not grow with the
  count: its p95 stayed at 0.02 to 0.05 units from 8 to 32 players, with 50 ms of lag or 5 %
  loss too. The longest gap between snapshots went from 31 ms to 37 ms at 32.
- The first hard limit is the datagram (`DATAGRAM_MTU`, 1400 bytes). At 24 a busy
  snapshot fills it now and then, and `packet overflow` is printed: some packet entities
  wait for the next snapshot. At 32 about 3.5 % of busy snapshots overflowed. A player's own
  `svc_playerinfo` is never left out: a player stops being written (and `packet overflow`
  is printed) when the datagram has no room for the player's own entry after it. Players
  go out from a different slot each snapshot, so the same slots aren't always the ones left out.
  (Before, a high slot's own entry was lost the one time in four runs at 32 that the
  datagram was full.)
- Past 24, the 1400 bytes would need priority between players and other entities, or
  a larger limit where the transport allows it. That is not done.
- A quarter vCPU would hold 16 players if its core were within 3.5 times as slow as that Mac,
  and 32 only within 1.6 times. A full room sends about 0.6 MB/s at 24 players.
- Not measured: a real host's CPU, a real network, a browser's drawing of 24 players.

**Spawn points are the limit in practice.** LibreQuake's deathmatch maps have 8 to 12
(`lqdm1` 8, `lqdm3` 10, `lqdm7` 12, `lqdm4` 9, `lqdm10` 10), so a room larger than
that has players spawn where another stands, and the spawn telefrags them: on `lqdm7`
without cheats, 12 players left 1 dead at the end of a window and 24 left 11. The rules
are Quake's (`SelectSpawnPoint`): a random point with no player near it, else any one.
A game that wants 24 players needs 24 `info_player_deathmatch` entities, and the maps here
are not changed. A game sets its own size with `players.default` and `players.max`
in `icaro.json`, and the room picks `-maxclients` from them.

The deathmatch scoreboard (Tab) is one column up to 16 players, as Quake's, and two
columns of 16 rows for 17 to 32, which fit 200 lines; with more, the lowest rows are left
out and the player's own row is kept. `record` refuses a game of more than 16 players
(demos are for other engines, which stop there) and says how many it has.

#### Where to host one

Nothing is set up or paid for. Two options fit, with prices as of December 2026:

| Option | Cost | Trade-offs |
| --- | --- | --- |
| A small virtual server | About $5 to $9 a month, always on | You keep the system up to date and bring a certificate or a proxy |
| [Cloudflare Containers](https://developers.cloudflare.com/containers/) | About $10 a month for 100 hours of play; $17 (`basic`) to $45 (`standard-1`) always on | It can sleep when empty and needs no certificate. It needs the Workers Paid plan ($5 a month, included above), a container image and a small Worker, and Cloudflare may restart the host at any time, which ends the match |

The container costs are estimates from Cloudflare's
[prices](https://developers.cloudflare.com/containers/platform/pricing/), not a measured
bill. Sixteen players probably need `standard-1` (half a vCPU, 4 GiB): `basic` has a
quarter of a vCPU and 1 GiB, and the smallest, `lite`, has too little memory. Measure a
full room before choosing. A container's region can be limited to one near the players.

An earlier image for the server is in git: `git show c21f1d0^:apps/room-server/Dockerfile`.
It holds only LibreQuake's data; never put id's or commercial data in an image.

A Durable Object for each room doesn't fit: it has 128 MB of memory, and the server needs
more.

### On a local network

`deno task lan` serves the page, LibreQuake and a lobby on one port, so that people in one
place can play without the internet ([how to](../../README.md#play-on-a-local-network)).
Use it only on a network you trust.

- It serves only to private addresses. From the data folder it serves only the files of the
  LibreQuake release, and starts without them. A bare visit goes to `?base=librequake` only
  when the data folder has LibreQuake and the page has no game of its own. Its lobby takes
  connections only from its own page, and has no Turnstile check or relay.
- A game made with Icaro needs only its own paks and the engine's: build the page with
  `deno task client-build-game <game>`, then run `apps/lobby/lan.ts` with the arguments of
  the `lan` task, which would build the engine's page over it. A bare visit plays the game.
- It tells each browser its own address (STUN). Otherwise a browser without the internet
  offers only a `.local` name, which some networks and browsers can't resolve.
- A browser doesn't count a plain `http://` page as secure, so it has no WebGPU (WebGL2
  draws), offline play, wake lock, motion sensors or copying to the clipboard, and no
  filter on sound underwater. Tracker music is mixed on the main thread, sound that a
  client program queues is dropped, and files are kept in IndexedDB. The browser can't
  check a download either, so the launcher takes the LibreQuake that the server has.

## The protocol

`PROTOCOL_ICARO` is NetQuake's way of sending a game with QuakeWorld's numbered
moves and acknowledgements on top. Each connection has two channels: one that
always arrives, for the level and important messages, and one that may lose
packets, for positions. Client and server change together, so only the current
revision is read (`ICARO_REVISION`), and demos from older builds of Icaro don't
play. The same number is in the WebSocket and WebRTC handshake, so a client of
another revision (or a hello of the wrong length) is refused at once, with a message that says which side is
older, and again in the hello of `svc_serverinfo`, which loopback and demos have
instead. There are no capability lists: a revision fixes every layout.

The hello also names a game profile, what about the wire depends on the game;
Quake, its mods and Icaro are all `quake`. A profile is its temp entities and
`svc_clientdata`: the client's half is `ClientGame.protocol` (`tempEntities`, and
`svcs` for the handlers it lays over the engine's table), the server's is
`GameModule.writeClientdata` (`src/game-api/game_module.ts`). A client refuses a
profile it doesn't have. Demos of 15, 666 and 999 keep their own tables.

An entity's scale, think moment, particle effects and pusher stop are fields of
its snapshot entry, and of `svc_playerinfo` and `svc_icaro_static`, so they cost
nothing while they keep their value (`PE_EXTEND2` and `PF_EXTEND`,
`src/net/protocol/protocol_defs.ts`). The baselines and static entities of a
level's signon are snapshot entries too, changes from an empty one
(`svc_icaro_baseline`, `svc_icaro_static`), so every field has a baseline.
`svc_playerinfo` and `svc_clientdata` are changes from the snapshot the client
acknowledged too ([net](net.md#snapshot-deltas)). A player's origin is three
floats (4 bytes each) and its velocity whole units in shorts. Since revision 22 a
packet entity's origin and box are floats too, its angles and `svc_setangle`'s
and the teleport turn's are 16 bits, and its effects a long. In
`svc_clientdata` the counts and armour are shorts, and the active weapon is the
whole value of `.weapon`, sent when it changes.

The server runs each move as it arrives, for the time it covers, and tells
the client when it can't predict. Prediction errors of up to 64 units fade out
(128 beside a moving door or lift); larger ones, such as a teleport, snap. A
turn of the view is numbered and sent until the client's moves have seen it,
and the server turns a move made before it by it
(`svc_icaro_teleport`, `src/net/protocol/protocol_defs.ts`): a
teleporter's by the angles it added, a portal's as a rotation. A portal
crossing the client predicted turns its view once, then; one it missed turns
it when the server's turn comes, and one the server never makes is turned
back. The roll a floor-to-wall exit gives the view eases back to level.

## Reconnecting

When a connection is lost, the client tries to join again by itself. It doesn't
after a kick, or after the server ended its game. A host that closes its page says
no goodbye, so guests retry until the lobby tells them that the room has gone.
A server gets six tries over about half a minute. A browser-hosted room is tried
for at least four minutes, long enough for a host whose page is reloading.

`reconnect` in the console joins the last server again, also after a failed
connect or a kick (a browser-hosted room refuses a kicked player, below); id's
hangs. Starting a local
game stops the retries. In a local game, `reconnect` is on [server](server.md). A
`reconnect` that a remote server sends at a level change only waits for the level: a
server can't make the client connect anywhere. If that level can't start (a damaged
map), a server in a browser ends the game and tells every client. A dedicated room
checks the map before it ends the running level: if it won't load (or its world has a headnode past its hull), the room tells its
players and goes on with the next map of its list, or else restarts the one it runs, and
nobody loses their place. A map that loads and then fails while it spawns, or no map
that loads at all, ends the room after the players are told, and they see a lost
connection.

### Holding a place

A spawned guest whose connection is lost keeps its place: for `sv_holdtime`
seconds (120) when it goes silent (`net_messagetimeout`, or a send fails), and for
`sv_holdtime_closed` seconds (20, enough for a reload) when the transport closes;
0 in either holds nothing for that case. The slot stops being a client, but its player stays in
the level: solid, shootable, and still, as a silent client is here, since a
player moves only by the moves it sends. `ClientDisconnect` runs when the hold
ends, not before. A player who closes the tab stays in the scoreboard for
`sv_holdtime_closed` seconds, as a lost one does; `status` marks a held place and
`kick` ends it. A held player runs its QuakeC and physics as a connected client
that sends no moves does (it falls, its progs think, a death goes on), is sent to
the others as a live player; a guest who returns during an intermission isn't shown it again.
When the room is full the one held longest goes first. FTE's `zombietime` (`cs_zombie`) only stops a slot being
reused for 2 s and has the player already gone from the progs; no reference
holds a player.

The guest is known by its hello, `[magic][revision][16 bytes]`, always exactly
22 bytes. The 16 bytes are the client's own random secret for that room
(`src/net/resume_secret.ts`): made at the first join, kept in the tab's
sessionStorage under the room's address (it survives a reload and a restored tab,
and isn't shared with another tab; in memory where there is no storage), sent again
by the silent retries and the typed `reconnect`, and removed by `disconnect` and
`quit`. Each room has its own, so a
host can't tell a player from room to room. The server keeps it with the slot
only, compares in constant time, and never logs, lists, saves or records it (a
999 demo records the game stream, not the hello). A secret that matches takes
the slot back, even while the old connection is still open (it can stay up for
`net_messagetimeout`, 65 s), and the player signs on again to the same body as a
level that stays does (`rejoining`): frags, items and health as they were. A
missing or other secret is a new player, whatever name it says.

- A held slot is given to a new joiner only when no slot is free; the hold that
  has waited longest ends then, with the normal drop.
- A level change while held keeps the slot and the parms
  (`SetChangeParms`); the body isn't in the new level, so the guest joins it
  with those parms, and `ClientDisconnect` doesn't run there.
- The server shutting down, a kick and the clock all end a hold with the
  normal drop; the secret goes with it.
- A page hide no longer sends `clc_disconnect`: that says the player left, and a
  reload or a backgrounded phone didn't.
- A full room still lets in a hello whose secret is a held or connected client's,
  so a guest whose old connection is still open can take its place back.

## Kicking

In a browser-hosted room, `kick` keeps the player out until the room ends: the
host answers their next join with "The host removed you", and their
client stops retrying. Level changes keep this; `map`, `load`, `disconnect` and
reloading the host's page end it, including the reload that follows a lost
graphics device ([renderer](renderer.md)), which keeps the room's code. A
WebSocket room server drops a connected player, as Quake does, and keeps out a
*held* one (`netRefuseSecret`): that player's next hello gets the same "The host
removed you" (`NET_REMOVED_REASON`, `src/net/framing.ts`) before "Server is
full", and its client stops retrying.

The host also has a menu for it: Multiplayer, then Remove a player
(`src/ui/menu/players.ts`). It lists the other players with their slot numbers,
asks first, and runs `kick # <slot>`, never a command built from a name. It drops
its cursor when the player under it leaves or the level changes, and then doesn't
kick on a yes to an earlier question. A Worker server can be a message ahead of
the page's scoreboard, and nothing checks the slot there.

A guest joins each room with its own DTLS certificate, kept in the browser for a
day (IndexedDB `icaro-room-certificates`, by room code), and the host knows it by
the fingerprint in the offer. The lobby relays that offer. Another room gets
another certificate, and nothing new is sent on the wire. It doesn't stop a
private window, another browser or device, cleared site data, a modified client,
or, where the browser won't store the certificate, a reload. Tabs of one browser
share the certificate, so a kick covers them all. In a room open for more than a
day, the certificate expires and the player gets back in.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Rooms hosted in a browser, over WebRTC | Icaro | done | |
| A relay when players can't connect directly (TURN) | Icaro | done | with a cap on use |
| A room goes on in a hidden tab | Icaro | partial | on a desktop; a phone that locks or freezes the page stops the room |
| Joining stays connected while a map downloads | Icaro | done | |
| The same prediction for guests, the host and single player | QW | done | a paused single-player game stands still |
| Lifts and doors predicted to where they will stop | Icaro | done | |
| Other players drawn between snapshots | id, IW | done | `cl_predict_players 1` guesses ahead, as QuakeWorld does |
| A mod's own movement predicted | QSS, FTE | partial | with `SV_RunClientCommand`; see [server](server.md) |
| Lag compensation for guns that hit at once (`sv_antilag`) | FTE | done | a client can't claim to be further behind than it draws; only `traceline` and `aim` are rewound, not `tracebox` (owner, 21 December 2026, as QSS) |
| A player with a high ping leaves a teleporter facing forward | MVDSV | done | |
| A player goes through a portal pair predicted, the view turned once at any ping | FTE, Icaro | done | pairs sent as the [portal contract](quakec.md#portals) has them, by its half turn, not a client program's `camera_transform`; `tools/netplay/scenarios/portal.js`; see Open issues |
| `rate`, and limits on floods of moves, commands, names and chat | QW, Icaro | done | |
| `r_netgraph`, `showpackets`, `showdrop` | QW | done | packets received only |
| Fake lag and loss, and the harness | Icaro | done | |
| Invite friends with a link, a QR code or a code | Icaro | done | on a plain `http://` page, the QR code and the code only |
| The host removes a player from a menu | Icaro | done | tried with emulated touch and a mocked gamepad only (unchecked) |
| Rooms on a local network, without the internet (`deno task lan`) | Icaro | done | tried only between two Chromiums on one machine (unchecked) |
| Up to 16 players in a room in a browser | Icaro | done | with 15 busy guests the host sent 5.4 Mbit/s; tried on one machine only (unchecked) |
| A host that loses the lobby gets its room back | Icaro | done | needs the lobby and the page redeployed. Not tried: the deployed lobby, Turnstile, a real network drop (unchecked) |
| Joining a room on the game data its host runs | Icaro | done | works on the public site once the lobby and the page are redeployed. Not tried: that lobby with Turnstile, a move that has to download LibreQuake, a phone, Safari or Firefox (unchecked) |
| A failed join says which step failed, with one thing to try | Icaro | done | a dead room code and a full room shown in desktop Chromium with a local lobby (21 December 2026); the robot check not tried in a browser; no phone (unchecked) |
| Relay-only connections, so players don't see each other's address | Icaro | missing | |
| Reporting a host | Icaro | missing | the maintainer can block one, and there is a name filter |
| More than one lobby server | Icaro | missing | one Cloudflare Durable Object holds every room |

## In flight and planned

- Planned, optional: a desktop app that hosts rooms. The Electron app that stood in
  for one is on the branch `archive/desktop-electron`.

## Open issues

- The Phase 9 netplay baseline (#611, `tools/netplay/scenarios/baseline.js`) was run again on 16 December
  2026 at commit ef1fd14, all 505 runs. 95% of prediction errors are under 0.2 units
  (about 5 before), also on `lqdm2` and with `rate` at 2000, and every impulse and
  tapped jump arrives (29% and 25% before). A player uploads about 6 KB/s, up from 2,
  because moves are repeated. One target is narrowly missed: at 20 Hz without loss,
  other players' steps between frames reach 7.2 units for 95 frames in 100, against a
  target of 7 (13 to 18 before). That was revision 14; the whole matrix hasn't been run
  since. Part of it was run for revision 20 (#1661), with the same prediction errors,
  and #1670 ran a smaller matrix of its own on `lqdm1` for revision 21: the same errors
  and upload (6.2 to 6.7 KB/s), and 27 to 30% fewer bytes down.
- The harness's loss drops unreliable frames, as WebRTC's unreliable channel does.
  An official server's WebSocket loses none but holds back what follows a lost
  segment, and nothing measures play on one over a lossy network.

Connecting:

- An ICE restart can't repair a dead path, such as Wi-Fi to mobile: its offer
  can't arrive, and the connection closes 10 s later than it would without one. The
  player then joins again by itself and keeps its place ([holding a place](#holding-a-place)).
- A shown host whose frames come more than 100 ms apart but leave the page idle for
  under 40 ms isn't treated as stalled, so its room can run slow.
- A room's link names the host's mod (`?game=`), but the lobby doesn't: its room list
  and a typed code give only the base data, so those joiners start without the mod. The
  join stops if a model is missing or the map has another number of submodels, and says
  that the server may run a mod. A mod that replaces a map with one of the same number
  still loads the wrong map.
- A link to a mission pack or a mod stops with a "not found" error for a player who has
  id's data but not that pack. The launcher asks only for the base data that is missing.
- Players behind one address can't fill a 16-player room at once. The lobby takes 10
  joins a minute from an address, 8 joining at once (2 of them to one room), and 16
  connections, of which only 4 may be neither hosting nor joining, as a player looking
  at the room list is. Cloudflare's filter in front of it takes 30 connections a
  minute, and past 10 relay credentials a minute gives STUN only. The rest go back to
  the menu. An [official server](#official-servers) doesn't use the lobby; its
  `-maxperip` is the answer for a venue.
- No official server is set up and no event has been run: the link and 16 players from one
  address were tried only on one machine, and 24 only with headless clients on one machine.
- On LibreQuake's `start`, which has few spawn points, players who join together telefrag
  each other, and the host prints `packet overflow` while some entities wait for a later
  frame. No deathmatch map has been tried with 16 players in a browser, and no map has the
  spawn points for 24 (see [Room size](#room-size)).
- On a Mac, a join between two browsers on one network stalls while macOS's
  firewall waits for the player to allow the browser's incoming connections,
  then fails with "Could not connect to the room". The local network permission
  probably does the same (unchecked). The page can't tell either from any other
  blocked route.
- Playwright's WebKit 27.2 on a Mac joins no room on that Mac, hosting or
  joining, even with itself: two of its pages can't connect without the engine
  either, and do once the `.local` names they offer are replaced with the
  machine's address. Chromium and Firefox builds (Playwright 1.66.0) host and
  join each other there through a local lobby. Safari hasn't been tried, and
  across networks it may need the relay. (unchecked)
- Nobody knows how often players need the relay, or what it will cost: the
  bandwidth figures are estimates. Its alerts
  are Icaro's own, because Cloudflare has none for its relay's use, and go only to
  a webhook or the Worker's log. A host may renew its credentials for as long as
  its room lives, within the limit for its address.
- The lobby's first filter counts in each Cloudflare location on its own. Its
  limit on messages is kept only in memory, so it starts again when the lobby wakes
  from sleep; its other rate limits are stored, but past the free plan's daily quota of
  writes only in memory. A firewall rule in
  Cloudflare's dashboard would be an optional extra. (unchecked)

Prediction, in units, with lag as each way:

- Rounding was most of the error in plain walking, and revision 17 removed it:
  `svc_playerinfo` sent the position in eighths of a unit, though in 4 bytes, and
  now sends floats. On 17 December 2026 (`lqdm1`, 50 ms, 20 s, seeds 1 to 3) the
  average error fell from 0.07, 0.10 and 0.06 to 0.012, 0.013 and 0.016 and the
  95th percentile from 0.12, 0.20 and 0.11 to 0.03 to 0.04, with the same bytes
  down. A velocity as floats too gave the same error and 7 % more bytes down, so it
  stays in whole units. A worst error of 4 to 5 units remains in two of the three
  runs (one before; cause not looked into). Revision 22 sends entity origins as
  floats too and drops the unrounding in prediction (`pmUnroundOrigin`, snapping
  a still player up). On 22 December 2026 (`lqdm1`, 50 ms, 6 s, seed 3, six runs)
  the median of the per-run average error was 0.020 before and 0.008 after, and the
  worst error 4.4 before and 0.18 after; lifts and trains (`movers.js`, 150 and
  400, 100 ms) did not change.

- Revision 25 predicts a player of any size (`PF_SIZE`; before, a resized player was
  `PF_NOPREDICT` and not predicted at all). On 22 December 2026 (the base game's
  `start`, 50 ms, seed 1000, two runs each, with a QuakeC change that sets the box)
  the average and 95th percentile error were 0.019 to 0.021 and 0.048 to 0.049 for a
  standard player, 0.020 to 0.021 and 0.048 to 0.051 crouching (32x32x36), 0.020 to
  0.023 and 0.050 to 0.053 small (16x16x32), and 0.017 to 0.018 and 0.047 to 0.049
  for one 64 wide. A single 16-unit error appears in one seeded run on `lqdm7` for a
  standard player, the same before and after; its cause wasn't looked into.
- Riding a lift or door at speed 400 misses the target, which is an average error
  of at most 1, and at most 1.5 for 95 moves in 100. On 11 December 2026 it was 2.0 and 5.3 for a lift
  at 20 Hz with 100 ms of lag, and 0.9 and 5.6 at 72 Hz. On 16 December, at commit
  348ca0d without lag, the average was 3.7 at 20 Hz and 0.8 at 72 Hz. At id's usual
  speed of 150 it was 1.1 and 0.3. The server runs a move
  when it arrives but moves lifts only on its own tick, and the client can't know
  which tick that was. Moving lifts for each move on the server would fix it.
- About 1 move in 1,000 is off by more than 8 units. On 11 December 2026, 13 of
  22 such errors were dead players in lava, which nobody sees; the other 9 were on
  one staircase of `lqdm7`, where the server climbed a step and the client didn't.
  Other players' old positions in the client's replay are part of it, and rounding
  of the position, which revision 17 removed, was another; the rest isn't explained.
- With 200 ms of lag, the runs of 11 December 2026 corrected the view by more than
  30 units 280 times. 112 were respawns or teleports, which nobody can predict. The
  other 168 (half of them under 65 units) aren't explained. Some are a player
  falling, put off by 300 to 340 units and back in the next frame; finding the
  cause needs a recorded fall to replay.
- The rerelease CTF's grapple moves its player from QuakeC, which can't be
  predicted, so the view jumps by 70 to 230 units at 100 ms as it catches and lets
  go. QuakeWorld's does too. The cure is a wider limit on smoothing, or predicting
  the hook. (unchecked in a browser)
- A client can't see the packets it loses towards the server, or other players'
  loss. That needs a change to the protocol.

Portal crossings (`src/client/predict/portals.ts`, `clReplayCrossing` in
`prediction.ts`, revision 19's `svc_icaro_teleport`):

- The wire has no bit for `SOLID_PORTAL`, so the client takes any two oriented
  sprites sharing a nonzero `skin` for a pair: content that gives two such
  sprites one skin would draw and predict as portals. Quake's sprites have no
  skins, so content rarely sets one. A `PS_` bit would close it.
- `tools/netplay/scenarios/portal.js` keeps prediction errors under 0.7 units,
  but for a rare one of about 550 when falling through a floor portal out of a
  wall. It may be the player dropping into the portal the moment it opens,
  before the client has it; not traced.
- With more than 8 turns unseen (`TELEPORT_WRITE_MAX`), the client takes the
  ones it never got as no turn, so its late moves can differ from the server's,
  and forgets the crossings it predicted before the first one whose turn it got,
  without turning them back. With a set turn among those it got, a crossing
  predicted within two moves before the first one's can be counted lost when a
  later crossing's turn would have matched it; the moves already sent are then
  turned one crossing off until acknowledged.
- Turns are matched by count, not by crossing: a move whose client missed a
  crossing and predicted a later one is run with the later one's turn in place
  of the first's, on both sides, until the client catches up.
- Moves made after an undone crossing still count it, on both sides, so a later
  crossing in them is left out of their turn. A move made with the turned view
  before a crossing that a correction moved later runs turned on the server
  too.
- The partial move between ticks can cross without turning the view; the next
  tick's prediction turns it.
- The client's portals have angles in 16 bits (revision 22; they were bytes),
  the server's their exact vectors, so a pair at angles off multiples of 90°
  predicts a turn up to about 0.003° off, which the server's turn then
  corrects. This was 1.4° with byte angles. The portal game still rounds a
  floor or ceiling portal's yaw to a byte in QuakeC, but a wall's forward is
  its face's normal.
- A crossing's turn is the same on both sides only if `Math.sin`, `cos` and
  `atan2` round alike in browsers and in Deno; nobody has checked. A set turn's
  is addition.
- The roll a floor-to-wall crossing gives the view doesn't ease back in WebXR:
  `vCalcViewRoll` adds neither it nor `cl_rollangle`'s there. Outside WebXR the
  crossing's frame has about 2° of roll for one frame, then 0: `cl_rollangle`'s
  full value, as if velocity and view were 90° apart while the predicted turn
  lands a frame from the move.
- A turn that leaves the view past `cl_minpitch`/`cl_maxpitch` is clamped by the
  next input frame. A view straight up or down has no yaw of its own, so turning
  back from there (an undone crossing) may leave it rolled about its forward.

Safety:

- The host's own page runs the server, so a host has no ping and can cheat with a
  modified client.
- A name the file system probes or fetches for is refused if it has a `..` part,
  starts with a slash or has a colon (#1605). A map a server names has the stricter
  check of `urlCfgMapPathIsSafe`, and a sky or an alias model's MD5 replacement that
  of `urlCfgAssetPathIsSafe`. The rest, such as sounds and the `.mdl` itself, are
  fetched as
  `basePath + name` from a game directory that has no listing, so a `%2e%2e`, `?`,
  `#` or control character in a name still reaches the URL parser: at worst another
  file on the page's own site.
- A link's lobby other than the page's own (`?server=`) is asked about once, with its
  whole host. After the yes, nothing shown while joining names that lobby: the
  "Connecting to" message and the console's `Auto-joining room` and `WebRTC
  connecting to room` lines give the code only.
- The limits of the packet readers for the lobby and WebRTC haven't been fuzzed;
  only Quake's message parsers have (`tests/support/fuzz.ts`).
- A host notices a lost lobby only when its browser closes the socket: it sends a
  heartbeat every 30 seconds but waits for no answer. A connection that dies silently
  is noticed late, and the lobby drops a room whose host it hasn't heard from for 90
  seconds, so the room is missing from the list until the host notices. (unchecked)
- The lobby of `deno task lan` keeps rooms in memory, so restarting it loses them.

Not tried (unchecked):

- Any real network but one Wi-Fi, where a Galaxy S25 Ultra hosted a laptop with a
  19 ms ping and no loss. The average prediction error was 0.05 units for the host
  and 0.02 for the guest.
- A phone host hidden for over 20 seconds, locked, or on iOS; a host hidden in
  Firefox or Safari.
- In a live room: the relay, a full room that holds a lost player's place,
  Cloudflare's Turnstile check, snapshots at 72 Hz, a host whose frame loop fails,
  the list of commands a server may send, and the flood limits with a mod that
  forces colours.
- Recent lobby changes on the deployed lobby, unreliable channels on iOS Safari,
  messages of 64,000 bytes, the 4 bytes that escaping adds to some, and loss near a network's packet size.

## Decisions

- A deathmatch room keeps its map: `noexit 1` (an exit kills) and `samelevel 2`
  (an intermission reloads the map), unlike a C listen server. A co-op room plays
  through. A browser room and a room server set the same rules
  (`src/games/shared/room_rules.ts`).
- The relay is Cloudflare Realtime TURN. The lobby Worker holds its token as a
  secret.
- How often a joiner is sent a snapshot isn't fixed; their `rate` decides.
- A server's commands to a client are limited to a list, and nothing they set is
  saved ([console](console.md)).
- Firing and the weapon in view aren't predicted, as in QuakeWorld.
- Doors and lifts are predicted to the time the server says they stop. One whose
  QuakeC keeps it moving, such as the rerelease's `func_bob`, isn't capped.
- A level change while someone is joining waits for their last answer, then starts
  their join again. QuakeWorld numbers its answers instead.

Not decided:

- whether a client may tell the server which optional features it wants;
- whether a demo should skip the rerelease's messages instead of ending on them;
- whether to publish the protocol, and whether to reuse message numbers 128 to 255
  (advice: not now);
- whether the harness should add lag with `net_fakelag` instead of at the socket.

## Design notes

[net](net.md#the-wire-format): the layers of messages, the hello, the versioning
rules and the game profiles. How netplay is measured: the harness's
[README](../../tools/netplay/README.md).
