# Icaro Engine Dedicated Server

Headless multiplayer server for Icaro Engine built on Deno and WebTransport
(HTTP/3 over QUIC), with an optional WebSocket transport (`-wsport`) for
browsers without WebTransport and for HTTP-only proxies such as a Cloudflare
Tunnel.

The live server uses a two-tier multi-process architecture:

- **`../lobby/lobby_server.ts`** handles room listing, creation, and joining on port
  `4433`, spawning isolated room processes via `room_process_manager.ts`.
- **`game_server.ts`** runs a full Quake dedicated server per room (or
  standalone) by importing the engine modules directly from `../src/` —
  including the QuakeC VM (`progs.dat`), BSP collision, physics (`svPhysics`),
  entity synchronization, and full Quake network protocol.

## Requirements

- [Deno](https://deno.land/) with `--unstable-net` support (`Deno.QuicEndpoint`
  / `Deno.upgradeWebTransport`)
- Game data: `deno task fetch-data` (run once, with network) puts LibreQuake in
  `librequake/` of the data folder (`$ICARO_DATA`, else `~/.quake/`;
  `src/platform/deno/data_dir.ts`), and the servers default to its `id1/pak0.pak`. The
  repository holds no pak. `-pak` takes another `pak0.pak`, such as your own
  copy of Quake's (`~/.quake/id1/pak0.pak`); any `pak1.pak`, `pak2.pak`, ...
  next to it is loaded too (see below). Every server needs
  `--allow-env=ICARO_DATA,HOME,USERPROFILE` to find the folder.
- TLS certificates (required by WebTransport / HTTP/3)

## Quick Start

### 1. Generate TLS Certificates (Development)

For local development, generate self-signed certificates:

```bash
cd server
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes -subj "/CN=localhost"
```

The repository's `.gitignore` excludes `*.pem`, so these files are never
committed. Don't rename them to something it doesn't cover.

### 2. Run a Standalone Game Server

From the repository root:

```bash
deno task game
```

which runs:

```bash
deno run --quiet -P=game --unstable-net \
  apps/room-server/game_server.ts -cert server/cert.pem -key server/key.pem -map start -wsport 4433
```

`-P=game` is the `game` permission set in the root `deno.json`: listen on 4433, read the data folder, and `ICARO_DATA`, `HOME`, `USERPROFILE`.

`-wsport 4433` adds a plain `ws://127.0.0.1:4433` WebSocket listener (TCP)
beside the WebTransport one (UDP) on the same port number.

Running from the repository root picks up the root `deno.json`, which maps
`"three"` to `npm:three` (the real package; the server graph never imports it,
and `apps/room-server/tests/dedicated_server_graph_test.js` checks that). (Pass
`--config deno.json` if you run it from elsewhere.)

### 3. Run the Lobby Server (Multi-Room)

From the repository root:

```bash
deno task lobby
```

which runs:

```bash
deno run --quiet -P=lobby --unstable-net \
  apps/lobby/lobby_server.ts -cert server/cert.pem -key server/key.pem -wsport 4433
```

`-P=lobby` is the `lobby` permission set in the root `deno.json`: listen on 4433 and on 127.0.0.1 ports 4434–4443, reach `challenges.cloudflare.com:443`, read the cert and key, run `deno`, and the Turnstile and data-folder environment variables.

The lobby server listens on port `4433` and spawns `game_server.ts` child
processes on ports `4434`–`4443` (up to 10 concurrent rooms), using the same
Deno binary as the lobby (`Deno.execPath()`, override with `-deno <path>`). With
`-wsport 4433` it also serves WebSocket clients on `ws://127.0.0.1:4433` and
gives each room a loopback WebSocket listener on the room's port, which the
lobby proxies to (see [WebSocket transport](#websocket-transport)). The lobby
still needs the cert and key: its WebTransport listener always runs.

### Permissions

The lobby and the rooms run with scoped permissions:

| Process | Flag           | Scope                                                                                                                                  | Why                                                                              |
| ------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Lobby   | `--allow-net`  | `[::]:<lobby port>` and `0.0.0.0:<lobby port>`                                                                                         | QUIC listener (IPv6 and IPv4)                                                    |
| Lobby   | `--allow-net`  | `<ws host>:<ws port>`, and `127.0.0.1:4434` to `127.0.0.1:4443` (each listed)                                                          | With `-wsport`: the WebSocket listener, and the proxy's connections to the rooms |
| Lobby   | `--allow-read` | the cert and key files                                                                                                                 | TLS                                                                              |
| Lobby   | `--allow-run`  | the Deno binary                                                                                                                        | Spawning room processes                                                          |
| Lobby   | `--allow-net`  | `challenges.cloudflare.com:443`                                                                                                        | Turnstile's Siteverify (see [Turnstile](#turnstile))                             |
| Lobby   | `--allow-env`  | `TURNSTILE_SITEKEY`, `TURNSTILE_SECRET`, `TURNSTILE_HOSTNAMES`                                                                         | Turnstile settings; without them the check is off                                |
| Lobby   | `--allow-env`  | `BLOCKED_HOSTS`                                                                                                                        | IPs that may not host a browser room; without it the list is ignored             |
| Room    | `--allow-env`  | `ICARO_DATA` (the lobby sets it for the room)                                                                                          | Finds the data folder                                                            |
| Room    | `--allow-net`  | `[::]:<room port>` and `0.0.0.0:<room port>`, plus `127.0.0.1:<room port>` when the lobby has `-wsport`                                | QUIC listener (IPv6 and IPv4), and the loopback WebSocket listener               |
| Room    | `--allow-read` | the data folder, the pak, the cert and key, and `rogue/`, `hipnotic/`, `quoth/` or the `-game` directory in the pak's basedir when set | Game data and TLS                                                                |

The lobby builds the room flags itself (`room_process_manager.ts`). If you
change `-port` or the cert/key paths, change the lobby's flags to match.
`--allow-run=deno` resolves `deno` on `PATH` at startup; if that is a
version-manager shim rather than the real binary, Deno will refuse to spawn
rooms. Pass the binary's real path instead
(`deno eval 'console.log(Deno.execPath())'`).

Quote the `--allow-net` value in a shell: zsh and bash treat `[::]` as a glob.

### Listening addresses

The lobby and the rooms listen on both IPv6 and IPv4 (`quic_listen.ts`), so
`wts://localhost` works when the browser resolves `localhost` to `::1`. Each
server binds `[::]` first, then tries `0.0.0.0` on the same port:

- On macOS and Linux, `[::]` is dual-stack and also accepts IPv4. The `0.0.0.0`
  bind then fails with "address in use", which is expected, and the startup line
  says `[::] (IPv6 and IPv4)`.
- Where `[::]` is IPv6-only (Windows, or Linux with `net.ipv6.bindv6only=1`),
  both binds succeed: `[::] (IPv6) and 0.0.0.0 (IPv4)`.
- Where IPv6 is unavailable (some containers), only `0.0.0.0 (IPv4 only)` is
  bound.

The server can't tell a dual-stack `[::]` from another process already holding
`0.0.0.0` on the same port. In that case it still starts, and IPv4 clients reach
the other process, so keep the lobby and room ports free.

Both `--allow-net` grants are needed in every case: a missing grant fails
startup rather than silently dropping one address family. Clients connecting
over IPv4 show up as plain IPv4 addresses (`127.0.0.1`, not `::ffff:127.0.0.1`),
so the per-IP limits are unchanged for them.

## Command Line Options

### `lobby_server.ts`

| Option                          | Default                          | Description                                                                                                                                   |
| ------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `-port <port>`                  | `4433`                           | Lobby WebTransport port (rooms spawn on `4434`–`4443`)                                                                                        |
| `-cert <path>`                  | `cert.pem`                       | TLS certificate file (forwarded to room servers)                                                                                              |
| `-key <path>`                   | `key.pem`                        | TLS private key file (forwarded to room servers)                                                                                              |
| `-pak <path>`                   | `<data>/librequake/id1/pak0.pak` | Path to `pak0.pak` (forwarded to room servers)                                                                                                |
| `-deno <path>`                  | `Deno.execPath()`                | Deno binary used to spawn room servers                                                                                                        |
| `-rogue`, `-hipnotic`, `-quoth` | off                              | Mission pack (or Quoth) for every room (forwarded to room servers)                                                                            |
| `-game <dir>`                   | none                             | Game directory for every room, e.g. `mg1` (forwarded to room servers)                                                                         |
| `-wsport <port>`                | off                              | Also serve WebSocket clients on this TCP port (`<prefix>/lobby` and `<prefix>/room/<id>`), and start rooms with a loopback WebSocket listener |
| `-wshost <addr>`                | `127.0.0.1`                      | WebSocket listen address. Keep the default behind a local proxy (cloudflared); the lobby only trusts `CF-Connecting-IP` from loopback peers   |
| `-wstls`                        | off                              | Serve `wss://` with `-cert`/`-key` instead of plain `ws://`                                                                                   |

### `game_server.ts`

| Option                                                                            | Default                          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-port <port>`                                                                    | `4433`                           | WebTransport port                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `-ip <addr>`                                                                      | every address                    | Bind the listeners to this one IPv4 or IPv6 address (WinQuake's `net_wins.c` `-ip`): WebTransport, and the WebSocket listener unless `-wshost` names its own (so `-ip 0.0.0.0` opens it to other machines). Without `-ip`, WebTransport binds the wildcards and WebSocket `127.0.0.1`. A missing or invalid address stops the server                                                                                                                                         |
| `-maxclients <num>`                                                               | `4`                              | Maximum players (clamped to 1–16)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `-map <name>`                                                                     | `start`                          | Starting map                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `-pak <path>`                                                                     | `<data>/librequake/id1/pak0.pak` | Path to `pak0.pak`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `-rogue`, `-hipnotic`, `-quoth`                                                   | off                              | Mission pack, as WinQuake's flags and QuakeSpasm's `-quoth` (which sets `hipnotic` but loads only `quoth/`): also loads `rogue/pak0.pak`, `hipnotic/pak0.pak` or `quoth/pak0.pak` (and later paks) from the basedir, searched first. The basedir is the `-pak` file's directory, or its parent when that directory is `id1` (as in C and the 2021 rerelease, `-pak ~/.quake/rerelease/id1/pak0.pak`). Browser clients must use the matching `?game=` (and `?base=rerelease`) |
| `-game <dir>`                                                                     | none                             | The C `-game`: also loads `<basedir>/<dir>/` (its loose files, then its paks if it has any: other names, `pakN.pak`, then those in `pak.lst`; `-nowildpaks` drops the other names), searched first, e.g. the rerelease's `mg1`. One directory name that `comGameDirIsValid` (`src/platform/sys.ts`) accepts; the last `-game` wins. `-game rogue`, `hipnotic` or `quoth` also sets the mission-pack flags                                                                                                                                                                                      |
| `-coop <0\|1>`, `-teamplay <n>`, `-skill <n>`, `-fraglimit <n>`, `-timelimit <n>` | off (cvar defaults)              | The Game Options values the lobby forwards from a room request, set as cvars before the map spawns. Clamped to the menu's ranges (teamplay 0–2, or 0–6 with `-rogue` or `-game rogue`; skill 0–3; fraglimit 0–100; timelimit 0–60); only the options given are set. `-coop 1` turns `deathmatch` off                                                                                                                                                                         |
| `-ticrate <seconds>` | `1/60` (60 Hz) | `sys_ticrate`, the length of the server's fixed tick, from 0.001 to 0.1; anything else is ignored. A shorter tick costs more CPU and bandwidth (each tick sends a snapshot); `0.05` is WinQuake's 20 Hz |
| `-cert <path>`                                                                    | `cert.pem`                       | TLS certificate file                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `-key <path>`                                                                     | `key.pem`                        | TLS private key file                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `-room <id>`                                                                      | `null`                           | Room ID assigned by `lobby_server.ts` (enables room idle-exit tracking)                                                                                                                                                                                                                                                                                                                                                                                                      |
| `-idletimeout <sec>`                                                              | `300`                            | Room mode: seconds with no players before the server exits, counted from startup or from when the last player left                                                                                                                                                                                                                                                                                                                                                           |
| `-statusnonce <token>`                                                            | none                             | Room mode: emit `@@ICARO_STATUS <token> {...}` status lines on stdout for the lobby                                                                                                                                                                                                                                                                                                                                                                                          |
| `-parentwatch`                                                                    | off                              | Exit when stdin closes. The lobby passes this so rooms exit when the lobby dies                                                                                                                                                                                                                                                                                                                                                                                              |
| `-wsport <port>`                                                                  | off                              | Also accept game clients over WebSocket on this TCP port. A room started by the lobby gets its own port here                                                                                                                                                                                                                                                                                                                                                                 |
| `-wshost <addr>`                                                                  | `-ip`'s address, else `127.0.0.1` | WebSocket listen address                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `-wstls`                                                                          | off                              | Serve `wss://` with `-cert`/`-key` instead of plain `ws://`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `-nowt`                                                                           | off                              | No WebTransport listener: WebSocket only. Needs `-wsport`; without `-wstls` no cert or key is read and `--unstable-net` isn't needed. The lobby never passes it: its rooms always listen for WebTransport (see [WebSocket-only rooms](#websocket-only-rooms))                                                                                                                                                                                              |
| `-trustproxy`                                                                     | off                              | Take the client's address from `CF-Connecting-IP`, then `?ip=`, whatever the peer, not only from loopback. Only for a listener that nothing but the proxy can reach (see [WebSocket-only rooms](#websocket-only-rooms))                                                                                                                                                                                                                                                      |

## Connecting from Browser

- **Multiplayer menu (lobby mode):** Queries `../lobby/lobby_server.ts` on port `4433` to
  list, create, or join rooms, then connects directly to the assigned room's
  `game_server.ts` port (`4434`–`4443`). A WebSocket client instead connects to
  the lobby's `<prefix>/room/<id>` path, which the lobby proxies to the room, so
  only the lobby's port needs to be reachable. Joining a valid 6-character
  shared room code for an expired room re-creates it, subject to the same limits
  as creating a room (not when [Turnstile](#turnstile) is on).
- **Rooms hosted in browsers:** the WebSocket lobby also serves the lobby side
  of rooms that a player's tab hosts over WebRTC (`../lobby/lobby_rtc.ts`, shared with
  `apps/lobby/worker/`): a host registers with `LOBBY_HOST` and keeps its lobby
  socket open, joiners `LOBBY_JOIN` its 8-character code, and the lobby relays
  their signals. The lobby gives these clients STUN only; TURN credentials come
  from the Cloudflare lobby. Like that lobby, it caps each IP's sockets, rooms
  and joins, refuses a public room whose name holds a link or a blocked word,
  and refuses to host for an IP listed in `BLOCKED_HOSTS` (comma-separated, read
  at startup; see `apps/lobby/worker/README.md`). The client's WebRTC driver is
  `src/platform/browser/net/webrtc.ts` and its lobby signaller `src/platform/browser/net/rtc_lobby.ts`; Start Game's _Host on: This
  browser_ hosts such a room and Join Game takes its code (see
  `docs/design/browser-hosted-rooms.md`). Over WebTransport, a `LOBBY_JOIN` of such a
  code only says to join over WebSocket, or that there is no such room; misses
  count toward the same per-IP limit as WebSocket joins.
- **Direct console connection:** In the Icaro Engine console, connect directly
  to a `game_server.ts` instance:

```text
connect wts://your-server.com:4433
```

Or for local development:

```text
connect wts://localhost:4433
```

WebTransport requires valid HTTPS/TLS certificates (and UDP access for QUIC on
the lobby port plus room ports `4434`–`4443`). For local self-signed
certificates, configure your browser to trust the cert or launch Chrome with
`--ignore-certificate-errors-spki-list`.

### WebSocket transport

A browser without WebTransport uses WebSocket automatically. Page parameters
choose otherwise:

| Parameter               | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?transport=ws`         | Use WebSocket even where WebTransport exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `?transport=wt`         | Use WebTransport (when the browser has it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `?server=wss://host/mp` | The lobby. A `ws://` or `wss://` URL implies WebSocket; an `https://` or `wts://` lobby is converted (`https` becomes `wss`). Only a plain host (and port), or for `ws`/`wss` a path of plain segments, is accepted: anything else is refused rather than quoted into a `connect` command (`sysParseLobbyURL` in `src/platform/sys.ts`). The host must be a public DNS name, or this machine or a private network (`localhost`, `127.x`, `10.x`, `172.16-31.x`, `192.168.x`, `[::1]`), and plain `ws://` works only for those (`urlCfgLobbyServer` in `src/platform/browser/url_config.ts`). A lobby other than the one the page would use without it is asked about once per page load, on a yes/no prompt naming its host, and until a yes neither the room link nor the menus connect to it |

Without `?server=`, a WebSocket client on a `localhost` page uses
`ws://127.0.0.1:4433` (`deno task lobby`); a page on any other host uses
`wss://<that host>/mp` (or `ws://` for an `http:` page): the Cloudflare Tunnel
layout below, or the lobby Worker's `/mp/lobby` route (`../lobby/worker/`)
where the page is the client Worker (`../web/worker/`). These parameters
are kept in the page URL when a room code is added, so a shared link joins over
the same transport.

In the console, `connect ws://127.0.0.1:4433` reaches a standalone
`game_server.ts -wsport 4433`, and `connect wss://host/mp?room=ABC123` joins a
room through a lobby.

The lobby's WebSocket listener matches only the end of the request path, so it
works under any prefix:

- `<prefix>/lobby`: one lobby request per connection, in the same
  `[type][length][payload]` frames as over WebTransport, one frame per WebSocket
  message.
- `<prefix>/room/<id>`: a game connection, relayed message for message to the
  room's own WebSocket listener on `ws://127.0.0.1:<room port>`. The lobby's
  room reply still carries the port, but WebSocket clients ignore it and always
  go through this path, so only the lobby's port needs to be reachable.
- Anything else, or a plain HTTP request, gets a short text reply.

Trade-off: WebSocket is one ordered TCP stream, so there are no unreliable
datagrams. Each message starts with a channel byte (reliable or unreliable; see
`WS_CHANNEL_*` in `../src/platform/net/net_framing.ts`) so both sides keep Quake's split, but a lost
TCP segment delays every later message (head-of-line blocking): on a lossy link
the game stutters where WebTransport would drop the odd update. To stop stale
updates piling up, senders drop unreliable messages while their socket is backed
up, the server also drops them while the client is more than 60 packets (about a
second) behind in acknowledging, and a client keeps only the newest 24
unreliable messages queued (0.4 s of a 60 Hz server). Below that a client
parses every update it received, in order, however slowly it draws, so it
loses none of their sounds and temp entities. A server, on every transport,
reads each queued move (up to 32 in a row), so that no impulse or button press
is lost between two server frames.

### Cloudflare Tunnel

This layout needs the machine running `cloudflared` to be on. For
`quake.anglezarke.games`, the client Worker (`../web/worker/`) and the
lobby Worker's route replace it, with rooms hosted in browsers only; a Worker
route on a tunnelled hostname runs before the tunnel.

A Cloudflare Tunnel carries HTTP and WebSocket only, so players behind one use
the WebSocket transport. Run the lobby with `-wsport` on the machine that runs
`cloudflared`, and add an ingress rule that sends the `/mp/` path to it,
**before** the rule that serves the static client. For a tunnel whose static
site is `quake.example.com`:

```yaml
ingress:
  - hostname: quake.example.com
    path: ^/mp/
    service: http://127.0.0.1:4433
  - hostname: quake.example.com
    service: http://127.0.0.1:8080 # the static client (index.html), as before
  - service: http_status:404
```

`cloudflared` speaks plain HTTP to the origin and upgrades WebSocket requests
itself, so the lobby needs no `-wstls`. Players then open:

```text
https://quake.example.com/                                    # WebSocket automatically where WebTransport is missing
https://quake.example.com/?transport=ws                       # force WebSocket (WebTransport cannot cross the tunnel)
https://quake.example.com/?server=wss://quake.example.com/mp  # explicit lobby
```

On a browser that has WebTransport, the page still tries WebTransport first
unless `?transport=ws` or a `wss://` `?server=` is given, and WebTransport does
not reach the lobby through the tunnel: `cloudflared` connects to the origin
over HTTP/1.1, or HTTP/2 with `http2Origin`
([origin parameters](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/origin-parameters/)),
and Cloudflare documents no WebTransport or HTTP/3 path to an origin. Share
links with `?transport=ws`.

Notes:

- Keep `-wshost` at its default `127.0.0.1` so only `cloudflared` (and the
  lobby's own proxy) can reach the WebSocket listeners. The lobby takes the
  client's address from the `CF-Connecting-IP` header on loopback connections,
  for its per-IP limits, and passes it on to the room.
- The lobby still starts its WebTransport listener, so it still needs `-cert`
  and `-key` (a self-signed pair is enough when nobody connects over
  WebTransport).
- Nothing else needs a public port: the rooms' WebSocket listeners are
  loopback-only, and the lobby proxies to them.
- `cloudflared` forwards the full request path (`/mp/lobby`, `/mp/room/<id>`)
  without stripping the matched part, and `path` is a regular expression
  ([configuration file](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/configuration-file/)).
  The lobby matches only the end of the path, so the prefix can be anything.
- Cloudflare closes a WebSocket that carries no data for a while, and may close
  WebSockets when it restarts servers; stopping or restarting `cloudflared`
  drops them too
  ([WebSockets](https://developers.cloudflare.com/network/websockets/)). A game
  connection carries updates every frame, so it is not idle, and Deno pings each
  server-side socket after 30 s of silence (`Deno.upgradeWebSocket`'s
  `idleTimeout`). A dropped connection returns the player to the menu, and the
  room link (`?room=`) rejoins. Cloudflare documents no WebSocket message size
  limit; game messages are at most 8 KB.
- The lobby takes `CF-Connecting-IP` as the client address
  ([HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)).
  If a Managed Transform removes visitor IP headers, every tunnel client appears
  as `127.0.0.1` and shares one set of per-IP limits.

### WebSocket-only rooms

A room can run with only its WebSocket listener, for a host that carries no UDP
or that has no certificate, such as a Cloudflare Container reached through its
Durable Object ([always-on-hosting.md](../../docs/archive/always-on-hosting.md)). From the
repository root:

```bash
deno run '--allow-net=0.0.0.0:8080' --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE apps/room-server/game_server.ts -nowt -wsport 8080 -wshost 0.0.0.0 -trustproxy -room ABC123 -map start
```

- `-nowt` skips the WebTransport listener, so the room reads no cert or key
  (unless `-wstls`) and runs without `--unstable-net`. `-wshost 0.0.0.0` accepts
  the proxy's connections from outside the container.
- `-room` turns on the idle exit (`-idletimeout`). Without `-trustproxy`, a room
  trusts a forwarded address only from a loopback peer, as behind the lobby.
- `-trustproxy`: inside a container the peer is the platform's proxy, not
  loopback, so the room would see every player at the proxy's address and apply
  one set of per-IP limits to all of them. With it, the room takes
  `CF-Connecting-IP` from any peer, then `?ip=` only when there is no such
  header, so a client-supplied `?ip=` can't override it (a malformed header
  means the peer's address); a proxy that doesn't forward the header must set or
  overwrite `?ip=` itself.
- Use `-trustproxy` only when the proxy is the only way to reach the port.
  Anyone who can connect directly can claim any address and get round the per-IP
  limits.
- The lobby never starts these rooms: its rooms always listen for
  WebTransport. A `-nowt` room's listener line is "WebSocket server listening
  on ...", followed by "Server initialized!" once the map has spawned. Started
  with `-statusnonce`, it reports readiness on the status line as any room
  does.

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

## Architecture

### Transport & Protocol

- **WebTransport over HTTP/3 (QUIC)** via `Deno.QuicEndpoint` and
  `Deno.upgradeWebTransport`.
- **Lobby protocol (`../../src/net/protocol/lobby.ts`, handled in `../lobby/lobby_requests.ts`)**:
  Single bidirectional stream per request using `[type:1][length:2][payload:N]`
  frames (`LOBBY_LIST`,
  `LOBBY_JOIN`, `LOBBY_CREATE`, `LOBBY_ROOMS`, `LOBBY_ERROR`, and `LOBBY_VERIFY`
  when [Turnstile](#turnstile) is on). Requests over 4 KB are rejected.
- **Lobby limits** (`LIMITS` in `../lobby/lobby_requests.ts`):
  - 64 concurrent lobby sessions, 8 per client IP.
  - Room creation (including re-creating a shared room on join) is limited to 3
    per minute per IP and 10 per minute overall. Attempts whose room fails to
    start still count.
  - Each IP may have at most 3 live rooms.
  - With `-wsport`: at most 160 proxied WebSocket room connections, 16 per
    client IP (`maxProxies`, `maxProxiesPerIp`). WebSocket lobby requests count
    against the lobby session limits above.
  - `maxPlayers` is clamped to an integer from 1 to 16; `hostName` has control
    characters stripped and is capped at 32 UTF-8 bytes; map names must match
    `[A-Za-z0-9_]{1,32}`.
  - `LOBBY_CREATE` may carry `options`, the Game Options menu rows: `coop`
    (0-1), `teamplay` (0-2, 0-6 when the lobby serves Rogue), `skill` (0-3),
    `fraglimit` (0-100) and `timelimit` (0-60). Only these keys are read, only
    finite numbers are accepted, truncated to integers and clamped to those
    ranges; any other field or value is dropped and the room keeps its default.
    The room process gets them as
    `-coop N -teamplay N -skill N -fraglimit N -timelimit N` (only the ones
    given) and sets the cvars before its map spawns. A request without `options`
    starts the room as before.
- **Game transport (`webtransport_server.ts`)**:
  - **Bidirectional stream** (length-prefixed frames) for reliable Quake
    messages (signon data, string commands, score/name updates).
  - **WebTransport datagrams** (with serialized outbound writes and
    reliable-stream fallback on timeout/error) for unreliable messages (entity
    updates, clientdata, `clc_move`).
  - **Sequencing header** (`0x71`, 4-byte sequence, 4-byte ack) with separate
    reliable and datagram receive sequence lanes and transport-level
    acknowledgments. Client prediction takes its acknowledgement from the game
    stream (`svc_moveack`), not from this header.
  - **Connect handshake** (defined in `../src/platform/net/net_framing.ts`): the first reliable frame
    each way. The client sends `"ICARO"` plus a version byte
    (`WT_PROTOCOL_VERSION`, currently 3; the
    `PROTOCOL_ICARO` revision is checked later, from `svc_serverinfo`). The server replies `"ICARO"`, its version, a
    status byte (accept/reject) and a UTF-8 reason. A client slot is allocated
    only after a valid hello. A wrong version, missing datagram support or no
    free slot gets a reject with a reason (for example "Server is full"), which
    the client shows instead of a generic connect failure.
  - **Session limits** (NET-2), counted from QUIC accept until the transport
    closes. Sessions over a limit are closed without a handshake reply. The
    defaults can be changed with `WT_SetConfig`:

    | Option                   | Default | Meaning                                                                |
    | ------------------------ | ------- | ---------------------------------------------------------------------- |
    | `maxHandshakingSessions` | 16      | Sessions that have not been assigned a slot yet, across all clients    |
    | `maxSessionsPerIp`       | 8       | Live sessions per client IP; this also limits players behind one NAT   |
    | `handshakeTimeoutMs`     | 10000   | Time a session has to send a valid hello                               |
    | `pendingAcceptTimeoutMs` | 30000   | Time an accepted socket may wait for the engine to pick it up          |
    | `closeFlushMs`           | 1000    | Bounded wait for the last reliable frames (disconnect reason) on close |

  - **Startup failure**: `WT_Listen` resolves `false` if the listener can't bind
    its port or load the certificate, and `game_server.ts` then exits with an
    error.

### Game Simulation (`game_server.ts`)

- Runs headless as a dedicated server (no `ClientHost`, so no client module
  loads; `src/host/client_port.ts`) using the shared engine code in `src/`:
  - Full QuakeC VM (`prInit`, `progs.dat`)
  - Full server physics and collision (`svPhysics`, `modInit`, BSP hulls)
  - Full Quake client/server protocol (`svSpawnServer`, `svRunClients`,
    `svSendClientMessages`)
- Runs a fixed tick of `sys_ticrate` (default 1/60 s, 60 Hz; WinQuake's is
  0.05 s) with `deathmatch 1` (`0` when
  the room is created with `coop` 1), `samelevel 2` and `noexit 1` (both `0` in
  a `coop` room, so its exits change the map).
- Loads `pak0.pak` and any `pak1.pak`, `pak2.pak`, ... in the same directory
  (stopping at the first missing one). Rooms spawned by the lobby may read the
  pak's directory, the data folder and the game directories; a pak elsewhere
  fails with a "Failed to load" read-permission error and the room continues
  with the paks it has. A pak over 64 MB is not read into memory: the room reads
  its directory, then each file from disk when it is loaded. A game
  directory's loose files are searched before its own paks, and a game
  directory needs no pak, as in Quakespasm-Spiked; loose files in the data
  folder's `id1/` (when the pak is elsewhere) come after every pak, through
  `comEnsureFile`.
- In room mode, reports its player count to the lobby on a structured stdout
  status line (`@@ICARO_STATUS`), on every change and at least every 5s
  (`ROOM_STATUS_INTERVAL_S`). That line is the lobby's only signal from the
  room: the first one with `active: true` means it has started, and a room
  that stops sending them is hidden from joins and then terminated. It also
  emits `[Heartbeat]` log lines every 30s.

### Room lifecycle

- A room counts as started at its first status line with `active: true`,
  written once it has bound its ports and spawned its map. A
  missing map or a port that is already in use fails room creation instead of
  listing a dead room.
- The lobby reaps rooms that have reported no players for 5 minutes, and rooms
  that send no status line for 30 seconds. Rooms that report players are never reaped as idle.
- A room exits by itself after `-idletimeout` seconds with no players (whether
  or not anyone ever joined), when its server shuts down after a `hostError`,
  or when the lobby goes away (its stdin pipe closes).
- On SIGINT, SIGTERM or SIGHUP the lobby sends SIGTERM to all rooms and exits;
  rooms that don't stop on SIGTERM still exit when their stdin closes. A room
  the lobby terminates while running (idle, wedged or failed startup) is killed
  with SIGKILL if it hasn't exited 5 seconds after SIGTERM. A room's port is
  only reused once its process has exited.
- The lobby logs its own operational lines unfiltered. Room processes keep the
  quiet allowlist (`__ICARO_QUIET_LOGS`), and the lobby relays what they print,
  except status lines.

### Refused joins in the log

The room server and the lobby write one line for each join that fails before
the player is in the game (`src/platform/join_log.ts`, which the quiet
allowlist doesn't filter). A room's lines reach the lobby's log as
`[Room <id>] ...`.

```text
Join refused: 198.51.100.3:52026: wrong protocol version (client 1, server 3)
Join refused: 198.51.100.4:52031: server is full
Join refused: too many connections from one address (8 open)
Join dropped: 198.51.100.6:52029: the connection closed
Join dropped: 198.51.100.9:52033: the client disconnected (player "Ranger")
Join refused (280 more not logged): 198.51.100.2:52025: the first message isn't a handshake
```

- `Join refused`: the server turned the client down: a full server, another
  protocol version, a first message that isn't a handshake, no handshake within
  10 seconds, too many connections (from one address, or still handshaking), no
  WebTransport datagrams, a failed QUIC connection (among them a browser that
  doesn't accept the certificate), or an HTTP request that isn't a WebSocket
  upgrade. In the lobby: no such room, a full room, or too many connections.
- `Join dropped`: the client left or was lost first, up to the moment it enters
  the level. A player whose browser fails to load the level or its files shows
  up here as `the client disconnected` or `the connection closed`: the client
  doesn't tell the server why. A player lost while changing levels does too.
- `Download refused`: the client asked for a client program (`csprogs.dat`)
  other than the server's. `Lobby request failed`: a lobby connection that sent
  no usable request.
- Each reason is logged at most 10 times a minute. `Connection from`,
  `Connection closed:` and the lobby's `Room connection from` get 60 each. The
  next line of the same kind says how many were left out.
- Names and error messages are cut to 120 characters, with anything but
  printable ASCII shown as `?`. A refusal has the client's address only when
  the log already shows it (`Connection from`, or the lobby's own lines).
- There is no password, so no line for a wrong one.

### Files

**Live server:**

- `../lobby/lobby_server.ts` — The lobby's entry point: command line, the WebTransport
  (QUIC) lobby, and starting the WebSocket one with `-wsport`
- `../lobby/lobby_requests.ts` — Lobby request handling both front ends share: room
  listing, creation and joining, creation limits, Turnstile and the session cap
- `../lobby/lobby_websocket.ts` — The WebSocket lobby, browser-room lobby sockets, and
  the proxy from players' WebSockets to room processes
- `../lobby/lobby_protocol.ts` — The per-IP key and rate
  limiter, the public room-name filter and the room-creation admission order.
  Pure, shared with `../lobby/worker/`
- `../lobby/lobby_rtc.ts` — The lobby side of rooms hosted in browsers: room table,
  joins, WebRTC signal relay and their limits. Pure, so `../lobby/worker/`
  runs it too
- `../../src/platform/join_log.ts` — The log's lines about connections and refused
  joins, with their limits
- `session_slots.ts` — Per-IP and total connection caps for the lobby and the
  game drivers
- `room_config.ts` — Room-config checks (max players, map and host names, game
  options), shared by the room manager and `../lobby/lobby_rtc.ts`
- `room_process_manager.ts` — Spawns, monitors, and cleans up isolated
  `game_server.ts` room processes (ports `4434`–`4443`)
- `room_status.ts` — The status line a room writes and the room manager reads
- `game_server.ts` — Dedicated game server running the full Quake VM, physics,
  and protocol from `../src/`
- `webtransport_server.ts` — Deno WebTransport server network driver
- `websocket_server.ts` — Deno WebSocket server network driver (`-wsport`)
- `connection_accept.ts` — The accept path both game drivers share: handshake
  and per-IP session limits, handing sockets to the engine, checkNewConnections
  and qGetMessage
- `client_address.ts` — Client address behind a proxy (`CF-Connecting-IP`, the
  lobby proxy's `?ip=`): from loopback peers, or from any peer with
  `-trustproxy`
- `quic_listen.ts` — Binds the dual-stack (`[::]` and `0.0.0.0`) QUIC endpoints
  for the lobby and rooms, or a room's one `-ip` address
- `../src/app/headless_host.ts` — Runs the whole game (host, local server and a client over
  the loopback driver) under Deno with no browser, WebGL or audio, for scripted
  play. The caller passes it the game; its header shows how to start a map and
  step frames. With the
  `websocket` option the client can also join a room over WebSocket
  (`headlessConnect`)
- `agent_mcp.ts` — MCP server (stdio, on the official MCP TypeScript SDK,
  `@modelcontextprotocol/server`) for agents: plays headless through
  `../src/app/headless_host.ts` and exposes `../src/core/agent/agent.ts` as tools (`start`, `step`,
  `goto`, `turn_to`, `attack`, `observe`, `rl_spec`, `rl_step`, `cmd`, `key`,
  `menu`, and `screenshot`, which always errors here: no renderer). The
  combat fields of the observations and of `rl_spec` come from the game module
  the content names: Icaro's own has health and messages, and no weapons.
  `start` takes a `seed` for
  reproducible runs. `deno task agent-mcp` from the repository root; the
  header gives the `claude mcp add` line
- `agent_mcp_http.ts` — the same tools over HTTP on `127.0.0.1`
  (`deno task agent-mcp --http`): bearer token in the data folder, `Origin`
  check, one session, rate limit (`../docs/design/agent-interface.md`, "MCP
  server on Deno")
- `deno.json` — Workspace member. Maps `"three"` to `npm:three`, and the MCP
  SDK and zod for `agent_mcp.ts`, when running from `apps/room-server/`
  (the root `deno.json` has the same map; keep the two in step). Its
  `compilerOptions.lib` is `deno.window`, which is what `deno check` uses for
  files under `apps/room-server/`. The lockfile is the workspace root `deno.lock`
- `Dockerfile` — The game-room image (see [Container Image](#container-image))

**Tests & utilities:**

- `../../tests/platform/browser/net/webtransport_test.ts` — Unit tests for WebTransport packet
  sequencing on both sides (`deno task test` from the repository root)
- `tests/net_webtransport_server_lifecycle_test.js` and
  `../../tests/platform/browser/net/net_webtransport_client_lifecycle_test.ts` — Handshake,
  session-limit, timeout and close-path tests for both drivers, run against
  in-memory transports (`../../tests/support/fake_webtransport.ts`,
  `../../tests/support/webtransport_test_env.ts`)
- `../../tests/platform/browser/net/websocket_test.ts` — WebSocket client and server drivers against
  each other over in-memory sockets (`../../tests/support/fake_websocket.ts`): handshake,
  rejects, acks, backpressure and close paths
- `../headless/tests/headless_client_test.js` — `../headless/host.ts` loads the maps of
  Icaro's base (`../../docs/base-content.md`), signs the client on and steps frames
- `../headless/tests/agent_mcp_http_test.js` — `agent_mcp_http.ts`'s request handler,
  without a socket
- `../headless/tests/agent_mcp_test.js` — `agent_mcp.ts` through the SDK's stdio entry
  over in-memory streams (`../../tests/support/agent_mcp_client.ts`): both protocol eras,
  tool schemas, stdio framing, calls running one at a time, and a seeded action
  log replayed to the same state hash
- `../headless/tests/agent/agent_goto_test.js` — the `goto` tool and the walk graph built at
  map load, on LibreQuake's lq_e1m1 and lq_e1m2: blocked by a secret door
  (saying to shoot it), arriving, picking up an item, timeout, no path, damage,
  a new enemy coming into sight, bad targets
- `../headless/tests/agent/reinforcement_test.js` — the `rl` tier (`rl_spec`, `rl_observe`,
  `rl_step`) on lq_e1m1: the spec against the vector, replay by seed, `truth`,
  the rewards and episode ends, and the Gymnasium env's call sequence over MCP
- `../lobby/tests/lobby_rtc_test.js` — `../lobby/lobby_rtc.ts`: hosting, listing, joining, who
  may signal whom, Turnstile on joins, renewal tickets, the TURN minting budget,
  limits kept in storage, pruning and restoring after hibernation
- `../lobby/tests/lobby_core_test.js` — The Cloudflare lobby's Durable Object
  logic (`../lobby/worker/src/lobby_core.js`) with a fake `ctx`, including
  per-IP limits that outlive hibernation and the TURN usage alert
- `../lobby/tests/gate_test.js` — The Cloudflare lobby Worker's
  checks before the Durable Object (`../lobby/worker/src/gate.js`: path,
  upgrade, Origin, per-IP connection limit) and its TURN minting limit
- `tests/quic_listen_test.ts` — IPv6/IPv4 bind fallback tests for
  `quic_listen.ts`
- `../../tests/sockets/headless_remote_test.ts` — A room bound to `127.0.0.1` in its
  own process and a headless client that joins it over WebSocket, moves and
  predicts (`deno task test-net`, not part of `deno task test`)
- `../../tests/sockets/netplay_run_test.ts` — The netplay harness
  (`../../tools/netplay/README.md`): a room and three clients, one lagged and
  lossy, run twice (`deno task test-net`)
- `../lobby/tests/lobby_server_test.js` — Lobby tests
- `tests/room_config_test.js` — Room settings sanitiser tests
- `../lobby/tests/room_process_manager_test.js` — Room-manager tests
- `tests/room_status_test.js` — Status-line tests
  (`deno task test` from the repository root). The room-process tests need run
  access to `apps/lobby/tests/fixtures/fake_room_server.sh`, write access and the
  `FAKE_ROOM_*` env vars (the task grants them), and are skipped without them.

## Container Image

`apps/room-server/Dockerfile` builds a game-room image: one `game_server.ts` room per
container, for hosting rooms on Cloudflare Containers or a VM (see
[always-on-hosting.md](../../docs/archive/always-on-hosting.md)). Build it from the
repository root, so the root `.dockerignore` applies:

```bash
docker build -f apps/room-server/Dockerfile -t icaro-room .
```

Cloudflare Containers run `linux/amd64`; on an Apple Silicon Mac add
`--platform linux/amd64`.

The image is the pinned `denoland/deno` Debian image (the Deno version in
`.tool-versions`) plus an allowlist: `deno.json`, `deno.lock`,
`apps/room-server/` and `src/` (code only, without its tests). Both stages copy `deno.lock`
so `--frozen-lockfile` matches the lock (npm packages are `npm:` specifiers in
`deno.json`). A first build stage runs `deno task fetch-data`
(LibreQuake's pinned `full.zip`, refused if its SHA-256 differs), and the image
keeps only its `id1/pak0.pak`, `id1/pak1.pak`, loose `id1/maps/` and licence
texts (`id1/docs/copying`, `id1/docs/misc-docs/copying`,
`id1/docs/readme-important-licence-info`), under `/app/data/librequake/` (the
image's `ICARO_DATA`). It never copies a data folder or `static/`: id's,
registered and rerelease data (`*.pak`, `hipnotic/`, `rogue/`, `rerelease/`,
`id1/`, `mg1/` and the other add-ons) must never reach an image or a registry.
The root `.dockerignore` is a second guard: it excludes everything but the
allowlist, then every `.pak`, and TLS and env files. Keep both when you change
either. A room can only start on LibreQuake's maps. Building needs network
access (the download).

The entry point is `deno run` on
`apps/room-server/game_server.ts -pak /app/data/librequake/id1/pak0.pak`, as the
unprivileged `deno` user. Arguments after the image name are passed on to it
(see [`game_server.ts` options](#game_serverts)) and replace the defaults,
`-map start -cert /certs/cert.pem -key /certs/key.pem -wsport 4433 -wshost 0.0.0.0`.
The room can listen on any port of `0.0.0.0`, `[::]` and `127.0.0.1` and read
`/app/data` and `/certs`. A room still needs a TLS certificate and key for its
WebTransport listener; mount them at `/certs` at run time and never bake them
into the image. The key must be readable by uid 1993. For example, with the
development certificate from step 1:

```bash
docker run --rm -v "$PWD/server/cert.pem:/certs/cert.pem:ro" -v "$PWD/server/key.pem:/certs/key.pem:ro" \
  -p 4433:4433/tcp -p 4433:4433/udp icaro-room \
  -map lq_e1m1 -maxclients 8 -cert /certs/cert.pem -key /certs/key.pem -wsport 4433 -wshost 0.0.0.0
```

`deno task image-check` (`tools/check_container_image.sh`, needs Docker) checks
the build context of your working tree and of a copy with decoy paks and keys
planted, builds the image, fails if it holds any `.pak` but LibreQuake's two
(`/app/data/librequake/id1/pak0.pak` and `pak1.pak`) or any TLS or env file, or
lacks LibreQuake's three licence texts, and starts a room in it (`--no-run`
skips that). CI runs it on PRs to `dev` and `main`. Run it before building an
image from a working tree that has registered data in it. Nothing here pushes
the image; publishing it is a later step of the hosting plan.

## Turnstile

The lobby can require a
[Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) token to
create a room, or join one hosted in a browser, against spam rooms and
automated clients (`apps/lobby/turnstile.ts`).
It is off unless `TURNSTILE_SITEKEY` is set:

| Variable              | Value                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TURNSTILE_SITEKEY`   | The widget's sitekey, from the Cloudflare dashboard. It is public (browsers receive it), but keep it out of the repository                                                                                                                              |
| `TURNSTILE_SECRET`    | The widget's secret, from the Cloudflare dashboard. Never commit it                                                                                                                                                                                     |
| `TURNSTILE_HOSTNAMES` | Comma-separated hostnames of the page that serves the game, e.g. `quake.anglezarke.games`. Siteverify reports the page's exact hostname, not the lobby's, so list each subdomain that serves it. Never include `localhost` or `127.0.0.1` in production |

With a sitekey but no secret or no hostnames, the lobby still sends the
challenge but refuses every token, so no room can be created, nor one hosted
in a browser joined. Without
`--allow-env` for these names the check is off; the lobby prints a warning. It
prints the state at startup.

When it is on:

- A `LOBBY_CREATE` without a `turnstile` field gets `LOBBY_VERIFY` (`0x86`),
  `{ "sitekey": ..., "action": "create_room" }`. The client (`src/net/rooms.ts`,
  `src/platform/browser/turnstile.ts`) shows the widget over the game and sends the request again
  with the token in `turnstile`. The lobby redeems it at Siteverify and creates
  the room only if Cloudflare reports success, the action `create_room` and one
  of `TURNSTILE_HOSTNAMES`. Tokens are single-use, so each room needs a new one.
- A request with a token spends its per-IP creation budget before Siteverify
  sees it; the global budget is spent only by verified requests.
- `LOBBY_JOIN` for an expired 6-character room code no longer re-creates the
  room, since a join carries no token. The player gets "Room not found".
- `LOBBY_HOST` (a room hosted in a browser) needs a token the same way. The
  hosting tab (`src/platform/browser/net/rtc_lobby.ts`) shows the widget over its running game,
  then registers again with the token.
- `LOBBY_JOIN` for a room hosted in a browser needs a token too (action
  `join_room`), checked again after Siteverify answers. The lobby then gives
  the joiner a renewal ticket with its TURN credentials; a reconnect that sends
  `{ "room": ..., "renew": <ticket> }` skips the widget (once per renewal
  interval, 40% of the credentials' lifetime), and `LOBBY_RENEW`
  needs the ticket (`apps/lobby/lobby_rtc.ts`).

Listing rooms, and joining rooms hosted on a server, need no token. `Origin` is
checked only to turn away other sites' pages in a browser; any other client can
send whatever it likes, so the token and the per-IP budgets are the gate.

To try it locally, the widget's hostname list in the Cloudflare dashboard must
include `localhost`; then run `deno task lobby` with the real sitekey and secret
and `TURNSTILE_HOSTNAMES=localhost`. Cloudflare's
[test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)
(sitekey `1x00000000000000000000AA`, secret
`1x0000000000000000000000000000000AA`) show the widget and reach Siteverify, but
their answer has no `action` and the hostname `example.com`, so the lobby
refuses every room: they test the wiring, not a successful create.

## Production Deployment

Use valid TLS certificates (e.g. Let's Encrypt) and open UDP ports `4433`
(lobby) and `4434`–`4443` (room servers), for IPv6 as well as IPv4 if the host
has an IPv6 address:

```bash
deno run --unstable-net \
  '--allow-net=[::]:4433,0.0.0.0:4433' \
  --allow-read=/etc/letsencrypt/live/your-domain.com/fullchain.pem,/etc/letsencrypt/live/your-domain.com/privkey.pem \
  --allow-run="$(command -v deno)" \
  '--allow-net=challenges.cloudflare.com:443' \
  --allow-env=TURNSTILE_SITEKEY,TURNSTILE_SECRET,TURNSTILE_HOSTNAMES,BLOCKED_HOSTS,ICARO_DATA,HOME,USERPROFILE \
  /opt/icaro-engine/lobby/lobby_server.ts \
  -port 4433 \
  -cert /etc/letsencrypt/live/your-domain.com/fullchain.pem \
  -key /etc/letsencrypt/live/your-domain.com/privkey.pem \
  -pak /srv/icaro-data/librequake/id1/pak0.pak
```

Set `ICARO_DATA=/srv/icaro-data` (any folder laid out as in the README's "Data
folder") in the lobby's environment; the lobby passes it to each room. Rooms
need to read the data folder, the pak, and the cert and key, so the user running
the lobby must be able to read all of them.

Set the three `TURNSTILE_*` variables in the lobby's environment (a systemd
`EnvironmentFile` readable only by the service user, for example) to turn on
[Turnstile](#turnstile). Never put `TURNSTILE_SECRET` in a file under the
repository.

The lobby only tells clients a room's port. The client reuses the host it
reached the lobby on, so a remote client reaches its room over the same address
family it used for the lobby.

## License

GPL v2 (same as original Quake source)
