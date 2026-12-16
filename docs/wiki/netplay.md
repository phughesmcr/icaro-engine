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

- `apps/lobby/`: the lobby. `worker/` runs it on Cloudflare and `local_lobby.ts` on
  your own machine.
- `src/platform/browser/net/`: WebRTC, the lobby's connection and WebSocket.
- `src/net/`: packets (`framing.ts`, `channel.ts`), rooms and `fake_link.ts`.
- `src/client/predict/prediction.ts`, and `src/client/lerp.ts`, which draws other
  players between two snapshots.
- `src/server/antilag.ts`: lag compensation.
- `apps/room-server/`: one room without a browser.
- `tools/netplay/`: the test harness, which plays several clients over a bad
  network.

## Rooms and the lobby

A host opens a room from the Multiplayer menu, and the lobby gives it an
eight-character code. The lobby passes messages between host and joiner until
their browsers have connected, and is then out of the way: if it goes down, the
game goes on, but nobody new can join. Where the two can't connect directly, the
traffic goes through a relay (TURN), whose credentials the lobby renews during
play, so without the lobby a relayed player drops when theirs run out.

- A room is private unless its host lists it, and is listed with the host's name.
- It ends when the host's page closes. A host that only loses its network
  disappears from the list after 90 seconds.
- A room holds 2 to 4 players, or up to 16 with `?listen=N` in the host's address.
- A guest can't pause the game or act as the host, cheats only with
  `sv_guestcheats 1`, and never sees another player's address in `status`.
- The lobby limits how fast one address can open rooms, join or guess codes, and
  holds 500 rooms. The numbers are in `apps/lobby/lobby_rtc.ts`.

The game server in `apps/room-server/` is one room over a WebSocket, for
tournaments and for tests. Nobody is planning a permanent set of servers.

## The protocol

`PROTOCOL_ICARO` is NetQuake's way of sending a game with QuakeWorld's numbered
moves and acknowledgements on top. Each connection has two channels: one that
always arrives, for the level and important messages, and one that may lose
packets, for positions. Client and server change together, so only the current
revision is read (`ICARO_REVISION`), and demos from older builds of Icaro don't
play.

The server runs each move as it arrives, for the time it covers, and tells
the client when it can't predict. Prediction errors of up to 64 units fade out
(128 beside a moving door or lift); larger ones, such as a teleport, snap.

## Reconnecting

When a connection is lost, the client tries to join again by itself. It doesn't
after a kick, or after the server ended its game. A host that closes its page says
no goodbye, so guests retry until the lobby tells them that the room has gone.

`reconnect` in the console joins the last server again, also after a kick or a
failed connect; id's hangs. The player comes back as a new one. Starting a local
game stops the retries. In a local game, `reconnect` is on [server](server.md). A
`reconnect` that a remote server sends at a level change only waits for the level: a
server can't make the client connect anywhere.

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
| Lag compensation for guns that hit at once (`sv_antilag`) | FTE | done | a client can't claim to be further behind than it draws |
| A player with a high ping leaves a teleporter facing forward | MVDSV | done | |
| `rate`, and limits on floods of moves, names and chat | QW, Icaro | done | |
| `r_netgraph`, `showpackets`, `showdrop` | QW | done | packets received only |
| Fake lag and loss, and the harness | Icaro | done | |
| Relay-only connections, so players don't see each other's address | Icaro | missing | |
| Reporting a host | Icaro | missing | the maintainer can block one, and there is a name filter |
| More than one lobby server | Icaro | missing | one Cloudflare Durable Object holds every room |

## In flight and planned

- In flight: play on a local network without the internet, started by one
  command.
- In flight: a share button and a QR code for a room's link.
- In flight: more than 4 players from the Start Game menu.
- Planned: a way into a game server's room. Only `connect` in the console reaches
  one now, and tournaments need a menu entry or a link.
- Planned: sending only what has changed since a client's last snapshot, and a
  profile for each game, the next steps of
  [protocol-design](../design/protocol-design.md).

## Open issues

To do once the work in flight has settled:

- The full [netplay baseline](../netplay-baseline-2026-12.md) hasn't been run
  since the WebTransport server and the TypeScript game API were removed on 16
  December 2026, nor has the check of mods and maps ([games](games.md)).

Connecting:

- In December 2026 one first join from the room list hadn't connected after 8
  seconds. Nobody knows why.
- WebKit and Chromium on one machine can't join each other, because neither
  resolves the other's `.local` name. Safari across networks may need the relay.
  (unchecked)
- Nobody knows how often players need the relay, or what it will cost: the
  bandwidth figures are estimates. Its alerts
  are Icaro's own, because Cloudflare has none for its relay's use, and go only to
  a webhook or the Worker's log. A host may renew its credentials for as long as
  its room lives, within the limit for its address.
- The "Connecting to" message gives the room's code but doesn't name the lobby that a link uses, though
  the question before it does for a lobby that isn't the default.
- The lobby's first filter counts in each Cloudflare location on its own. Its
  limit on messages starts again when it wakes from sleep, and what it writes past
  the free plan's daily quota is kept only in memory. A firewall rule in
  Cloudflare's dashboard would be an optional extra. (unchecked)

Prediction, in units, with lag as each way:

- Riding a lift or door at speed 400 misses the target, which is an average error
  of at most 1, and at most 1.5 for 95 moves in 100. On 11 December 2026 it was 2.0 and 5.3 for a lift
  at 20 Hz with 100 ms of lag, and 0.9 and 5.6 at 72 Hz. The server runs a move
  when it arrives but moves lifts only on its own tick, and the client can't know
  which tick that was. Moving lifts for each move on the server would fix it.
- About 1 move in 1,000 is off by more than 8 units. On 11 December 2026, 13 of
  22 such errors were dead players in lava, which nobody sees; the other 9 were on
  one staircase of `lqdm7`, where the server climbed a step and the client didn't.
  Other players' old positions in the client's replay are part of it, and rounding
  of the position is another; the rest isn't explained.
- With 200 ms of lag, the runs of 11 December 2026 corrected the view by more than
  30 units 280 times. 112 were respawns or teleports, which nobody can predict. The
  other 168 (half of them under 65 units) aren't explained. Some are a player
  falling, put off by 300 to 340 units and back in the next frame; finding the
  cause needs a recorded fall to replay.
- The rerelease CTF's grapple moves its player from QuakeC, which can't be
  predicted, so the view jumps by 70 to 230 units at 100 ms as it catches and lets
  go. QuakeWorld's does too. The cure is a wider limit on smoothing, or predicting
  the hook. (unchecked in a browser)
- Walking exactly head-on into a wall while 1/16 to 2 units inside its corner stops the
  player dead, as in QuakeWorld: `lq_e1m2` by door 12, `setpos 1599.5 1240 -8 0
  270 0` and `+forward`. Two degrees to either side, they slide past. NetQuake's
  `SV_TryUnstick` freed them.
- A client can't see the packets it loses towards the server, or other players'
  loss. That needs a change to the protocol.

Safety:

- Of the files a server names and the client fetches, only maps, skies and alias
  models are known to have their names checked.
- The limits of the packet readers for the lobby and WebRTC haven't been fuzzed.

Not tried (unchecked):

- Any real network but one Wi-Fi, where a Galaxy S25 Ultra hosted a laptop with a
  19 ms ping and no loss. The average prediction error was 0.05 units for the host
  and 0.02 for the guest.
- A phone host hidden for over 20 seconds, locked, or on iOS; a host hidden in
  Firefox or Safari.
- In a live room: the relay, a full room, Cloudflare's Turnstile check, snapshots
  at 72 Hz, a host whose frame loop fails, the list of commands a server may send,
  and the flood limits with `say_team`, `tell` or a mod that forces colours.
- Recent lobby changes on the deployed lobby, unreliable channels on iOS Safari,
  messages of 64,000 bytes, the 4 bytes that escaping adds to some, and loss near a network's packet size.

## Decisions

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
- whether Hexen II's protocol is passed through or translated, and its demos read;
- whether the harness should add lag with `net_fakelag` instead of at the socket.

## Design notes

[browser-hosted-rooms](../design/browser-hosted-rooms.md): finding each other and
getting through routers. [protocol-design](../design/protocol-design.md): the
handshake and versions. [netplay-baseline](../netplay-baseline-2026-12.md): how
netplay is measured; the harness is in
[its README](../../tools/netplay/README.md).
