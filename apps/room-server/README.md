# Icaro Engine game server

`game_server.ts` runs one room without a browser: the whole server from `src/`
(QuakeC, physics, collision, the protocol) at 60 ticks a second, reached over a
WebSocket. A game's creator can run it as an
[official server](../../docs/wiki/netplay.md#official-servers); the netplay harness
(`tools/netplay/`) and the socket tests run it too.

Players don't need it to play with friends. They host rooms in their own browser, over WebRTC, found
through the [lobby](../lobby/worker/README.md); see the
[netplay page](../../docs/wiki/netplay.md).

## Run it

It needs [Deno](https://deno.land/) and game data: `deno task fetch-data` (once,
with network) puts LibreQuake in `librequake/` of the data folder
(`$ICARO_DATA`, else `~/.quake/`). Then, from the repository root:

```bash
deno task game
```

It plays LibreQuake's `start` at `ws://127.0.0.1:26000`. Join it by a link
([official servers](../../docs/wiki/netplay.md#official-servers)) or from the game's console:

```text
connect ws://127.0.0.1:26000
```

An `https:` page can only connect to `wss://`, so a server for other machines
needs `-wstls` with a certificate, or an HTTPS proxy in front of it.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `-port <port>` | `26000` | The WebSocket port |
| `-ip <addr>` | `127.0.0.1` | The address to listen on, as WinQuake's `-ip` (`net_wins.c`): `0.0.0.0` opens it to other machines. A missing or invalid address stops the server |
| `-wstls` | off | Serve `wss://` with `-cert` and `-key` |
| `-cert <path>`, `-key <path>` | `cert.pem`, `key.pem` | The TLS certificate and key. `.gitignore` excludes `*.pem` |
| `-maxclients <n>` | the game's `players.default` ([icaro.json](../edge/client/README.md#the-games-own-page-icarojson)), else `4`; either way at most its `players.max` | Most players, 1 to 24 |
| `-maxperip <n>` | `8` | Most connections open from one address, 1 to 999. Raise it for players who share one. Any other value stops the server |
| `-dedicated [n]` | none | WinQuake's way to say the same: 8 players when `n` is missing |
| `-map <name>[,<name>...]` | the game's `firstMap` ([icaro.json](../edge/client/README.md#the-games-own-page-icarojson)), else `start` | The map. With several, a deathmatch room plays them in turn. The server stops at once if one is missing |
| `-pak <path>` | `<data>/librequake/id1/pak0.pak` | The base game's `pak0.pak`. `pak1.pak`, `pak2.pak`, ... beside it load too |
| `-rogue`, `-hipnotic`, `-quoth` | off | A mission pack, from its folder beside the pak's `id1/` |
| `-game <dir>` | none | A game directory beside the pak's `id1/`, searched first. The last one wins; `rogue`, `hipnotic` and `quoth` set their flag too |
| `-coop <0\|1>`, `-teamplay <n>`, `-skill <n>`, `-fraglimit <n>`, `-timelimit <n>` | the cvars' defaults | The Game Options menu's values, clamped to its ranges and set before the map spawns. `-coop 1` turns `deathmatch` off, and is the default for a game whose `rooms.type` is `coop`, unless `-map` lists several maps |
| `-ticrate <seconds>` | `1/60` | `sys_ticrate`, the length of a tick, 0.001 to 0.1. Each tick sends a snapshot, so a shorter one costs CPU and bandwidth; `0.05` is WinQuake's 20 Hz |
| `-condebug` | off | Log the console to `qconsole.log` in the game directory, if the server may write there: `deno task game` may not |

`deno task game` may listen on `127.0.0.1:26000` only and read any file. For
another port or address run `apps/room-server/game_server.ts` with its own
`--allow-net`.

A deathmatch room keeps its map (`samelevel 2`, `noexit 1`) unless `-map` lists
several; a co-op room plays through the episode (`src/games/shared/room_rules.ts`).
With a list, the next map starts where the same one would start again: once a match
has reached its `-fraglimit` or `-timelimit` and a player presses fire on the scores.

```bash
deno task game -map lqdm7,lqdm2,lqdm4 -maxclients 16 -fraglimit 20 -timelimit 10
```

## The connection

- A message starts with a byte for its channel, reliable or unreliable, then a
  9-byte header: `0x71`, the sequence and the acknowledgement
  (`src/net/framing.ts`). Browser-hosted rooms send the same header over WebRTC.
- The first message each way is the handshake. The client sends `ICARO` and a
  version; the server answers `ICARO`, its version, accept or refuse, and a
  reason, which the player sees. A player slot is taken only after a valid one.
- A WebSocket is one ordered stream, so a lost segment delays what follows it.
  Both ends drop unreliable messages rather than queue them while the socket is
  backed up.
- At most 24 connections may be handshaking and 8 (`-maxperip`) may be open from one
  address, players behind one router included. An IPv6 address counts as its /64.
- A handshake has 10 seconds, but a newer connection can take its place: one address
  may have half of `-maxperip` handshaking (4 by default, never more than 8; a
  loopback address, which a proxy that drops the client's gives everyone, all of
  `-maxperip`), and past that, or with all 24 taken, the oldest unfinished handshake
  is dropped.
- A socket counts until it has really closed: for a client that never answers the
  close, until its TCP connection ends. One address may have 4 × `-maxperip` of them
  (32 by default, never more than 64) and all clients together 256; a loopback address
  has only the total. Past either, the request gets a 503.

A Cloudflare Tunnel can carry it: point the tunnel's hostname at
`http://127.0.0.1:26000`. The player's address comes from `CF-Connecting-IP`,
which the "Remove visitor IP headers" transform strips; without it the limits
treat all players as one address.

## How other players are drawn

A client draws the other players one server snapshot behind (about 17 ms at the
dedicated server's 60 Hz), moving between the last two as other entities do
(Ironwail `cl_main.c` `CL_LerpPoint`). `cl_nolerp 1` draws the newest snapshot
instead. `cl_predict_players` (QuakeWorld's name; Icaro's default is `0`, not
QW's `1`) set to `1` extrapolates them ahead from the newest snapshot, as QW
does: less delay, more overshoot. Neither is saved.

## Testing a bad network

The client can make its own connection to a server worse. These cvars (Icaro;
no counterpart in id's Quake, QuakeSpasm or Ironwail) act only on the
connection the player made to another machine: never on single player or on the
guests of a room the player hosts. They aren't saved, and neither a link nor a
remote server can set them.

| cvar             | default | effect                                                                            |
| ---------------- | ------- | --------------------------------------------------------------------------------- |
| `net_fakelag`    | `0`     | Milliseconds added to every message, each way (round trip: twice this), 0–2000    |
| `net_fakejitter` | `0`     | A further 0 to this many milliseconds, random per message; order is kept          |
| `net_fakeloss`   | `0`     | Percent of unreliable messages lost, each way; reliable messages are never lost   |
| `net_fakeseed`   | `1`     | Seed of the jitter and loss sequences, which restart on each connection           |

Delays end on a frame, so they are rounded up to the next one. `net_stats`
prints the messages sent and received over remote connections, and how many
`net_fakeloss` dropped.

## Network diagnostics

QuakeWorld's names (`QW/client/net_chan.c`, `r_netgraph`), read off the
sequence numbers the remote transports put on every message, so none of them
sees loopback (single player, or a host's own client) or demos.

| cvar          | default | effect                                                      |
| ------------- | ------- | ----------------------------------------------------------- |
| `showpackets` | `0`     | Prints each packet sent (`-->`) and received (`<--`)        |
| `showdrop`    | `0`     | Prints packets lost, late, held back or dropped unread       |
| `r_netgraph`  | `0`     | Client only: a graph of the last 256 packets from the server |

In the netgraph each column is a packet the server sent, newest on the right: a
white bar of 1 pixel per 50 ms of round trip (none under 50 ms), full height in
red if it never arrived, or blue if its entity delta couldn't be used. A full
height yellow column is a snapshot the server held back ("Rate and choke"). The
figures above it are the percentage lost and, if any, held back. The lost one is
also on your own row of the deathmatch scoreboard, and `ping` prints both.

The loss is server to you only: the protocol carries no figure for the other
direction or for other players. A packet that arrived but was dropped unread
isn't loss: a client keeps the newest 24 unreliable messages between two frames,
so a stall of over 0.4 s at 60 Hz, or a background tab, drops the older ones.
Those are left out of the figure and the graph, and `showdrop` prints them as
skipped.

`netstats` (Icaro; not `net_stats`, which counts messages) prints the client's
netcode metrics, in Quake units: the count, mean, 95th percentile (`p95`) and
seconds spanned of

- `pred error`: how far each acknowledged move's predicted origin was from the
  server's, over the last 1024 moves;
- `view corr`: how far corrections moved the drawn view in each predicted frame,
  over the last 1024 frames (17 s at 60 fps, 8 s at 120);
- `remote step`: how far each other player moved between the snapshots that sent
  them, over the last 4096.

In a remote connection it then prints `ping` as the client measures it, loss and
choke. The host of its own room has only `remote step`: its client is on
loopback, which predicts nothing to compare. Run from the console or with a menu up, the first three are as they were
when it opened, since the game keeps recording behind it; `bind n netstats`
reads them mid-game. The records are kept across level changes and connections
until the page is reloaded: reload before measuring another network, and note the
`secs` column with the figures.

## Rate and choke

QuakeWorld's byte budget (`QW/client/net_chan.c` `Netchan_CanPacket`). A player
types `rate <bytes>` to ask for at most that many bytes a second from the server,
or `rate` to see the value. The client keeps it in `_cl_rate` (saved) and sends
it when it joins. The default and the most is `100000`, which holds nothing
back in an ordinary room; the least is `500`. There is no server setting.

When a client's budget is spent, or its transport is backed up, the server skips
that frame's snapshot and tells the client with the next one
(`svc_chokecount`). What happened only in that frame (a sound, a particle burst,
a temporary entity) is lost to that client, as with a dropped packet. Reliable
messages and the signon are never held back, and the player on the host's own
machine has no budget. A low `rate` means fewer snapshots, not smaller ones:
8 players on LibreQuake's `lqdm7` take 2.8 to 4.3 KB/s each at 20 Hz
(`-ticrate 0.05`); the default 60 Hz sends three times the snapshots.

## Limits on a client

- **Moves.** A client may send 90 moves a second, with a burst of 144 (a client
  sends at most 72). Moves over that are ignored, buttons and impulses and all,
  and the server prints `<name> is flooding moves; ignoring the excess` once.
- **Commands.** A client may run only the commands on id's list, by their whole
  name (`sayfoo` is not `say`).
- **Silence.** `net_messagetimeout` (65 s, QuakeWorld's server `timeout`) ends a
  connection with nothing received, at either end. A browser tab or phone that
  stays suspended longer than that is dropped.

## Refused joins in the log

The server writes one line for each join that fails before the player is in the
game (`src/platform/join_log.ts`).

```text
Join refused: 198.51.100.3:52026: wrong revision (client 1, server 16)
Join refused: 198.51.100.4:52031: server is full
Join refused: too many connections from one address (8 open)
Join dropped: 198.51.100.9:52033: the client disconnected (player "Ranger")
Join refused (280 more not logged): 198.51.100.2:52025: the first message isn't a handshake
```

- `Join refused`: the server turned the client down.
- `Join dropped`: the client left or was lost first, up to the moment it enters
  the level. A browser that fails to load the level or its files shows up here:
  the client doesn't tell the server why.
- `Download refused`: the client asked for a client program (`csprogs.dat`)
  other than the server's.
- Each reason is logged at most 10 times a minute, and the next line of its kind
  says how many were left out. Names and messages are cut to 120 printable
  ASCII characters.
