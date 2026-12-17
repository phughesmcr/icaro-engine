# Browser-hosted rooms over WebRTC (design)

Built, except option C (a desktop host) and the _Hide my IP_ setting; status and open work: [netplay](../wiki/netplay.md). Full text with history: `git show fe7b366:docs/design/browser-hosted-rooms.md`.

The goal is free multiplayer that doesn't depend on the maintainer's Mac or a
paid server, on desktop and mobile. One player's browser tab hosts the room, the
way a NetQuake listen server does, and the other players join it directly over
WebRTC.

Tags, as in always-on-hosting.md:

- **[docs]**: read on the cited page on 2026-11-25.
- **[code]**: read in this repo.
- **[C]**: read in id's source.
- **[measured]**: run with the spike page (see "Spike").
- **[estimate]**: arithmetic on measured figures from always-on-hosting.md.
- **[unverified]**: inference, or a claim not checked at a primary source; check
  it before relying on it.

## What it gives, in short

- **Who can host:** desktop browsers. A hidden host tab keeps its
  room running in desktop Chrome; other browsers weren't tried (see "Where the
  host's server runs"). Phones can host only while the browser is in front and
  the screen is on. iOS suspends a backgrounded tab, and WebRTC and Web Audio
  stop when the screen locks (from forum reports, so treat it as [unverified]).
  Nothing in this design changes that.
- **Who can join:** any browser with WebRTC data channels, desktop or mobile
  [unverified: confirm unreliable channels on iOS Safari in the spike].
- **What it costs:**
  - The lobby and signalling run in a Durable Object that hibernates between
    messages, so they stay far inside the Workers Free plan.
  - Cloudflare's STUN server is free and unlimited [docs].
  - Cloudflare's TURN relay is free up to 1,000 GB a month [docs].
- **What it can't do:**
  - The room ends when the host leaves. There is no host migration in Quake.
  - The host has a zero-ping advantage, and could cheat by modifying their own
    client, which the server code runs in.

## How it works

1. **Host:** chooses _Host game_. Their tab starts a listen server
   (`listen
   1`, `maxplayers N`, `map X`), opens a long-lived WebSocket to the
   lobby DO, and registers the room. The lobby replies with an eight-character
   room code.
2. **Joiner:** picks the room from the list, or types the code. Their tab asks
   the lobby for ICE servers, creates an `RTCPeerConnection` with two data
   channels, and sends its offer through the lobby. The lobby relays the offer,
   the answer and the ICE candidates between joiner and host.
3. **Connection:** once the data channels open, the joiner's engine runs the
   usual `ICARO` hello. The host's WebRTC driver hands the new socket to
   `netCheckNewConnections`, and `svCheckForNewClients` connects the client as
   for any network player [code: `src/server/sv_main.ts`].
4. **During play:** game traffic goes peer to peer, or through TURN when NAT
   blocks a direct path. The lobby only sees the host's heartbeat.

## Where the host's server runs

Three candidates.

**A. The main thread, as the C's listen server does (removed).** The host's own
client connected through loopback, and skipped prediction and lerp.

- The frame loop is `renderer.setAnimationLoop` (rAF) [code: `main.js`]. A
  hidden tab stops it, so the server stops, and every joiner times out.
- Timers don't rescue it. Chrome runs background timers at most once a second,
  and an open data channel only exempts a page from the stricter once-a-minute
  tier [docs]
  ([Chrome 88 throttling](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)).
- A Worker's timer does rescue it in desktop Chrome [measured; see "Hidden host"
  below]: `src/platform/browser/host_hidden.ts` runs the frame loop from a
  Worker's 20 Hz ticks while the host's tab is hidden, and also while
  it is shown but its animation loop has stalled (outside WebXR). It also holds
  a Screen Wake Lock while hosting, warns the host, and tells joiners when the
  host's tab is hidden. Phones freeze a hidden page, Workers included, so there
  the host still keeps the tab in front.

**B. A Worker running the dedicated-room loop (what Icaro does).** A second copy of the engine runs in a dedicated
Worker, and the host's tab becomes an ordinary client of it over a `MessagePort`
loopback. The Worker runs the room on the dedicated room's
clock at `host_netinterval` (72 Hz), the page relays the joiners' data channels
to it, and the host's client predicts as a joiner does. A host tab in the
background doesn't slow the room. It doesn't help phones, which suspend Workers
along with the tab.

**C. A desktop host app built with `deno desktop` (later, optional).** Not
built. The Electron app that stood in for it is archived
(branch `archive/desktop-electron`).

## Tick and snapshot rate

- A C listen server ticks once per host frame. Here that is up to 72 Hz
  (`host_maxfps`), and isolation runs the network at `HOST_NETINTERVAL`, also
  1/72 s [code: `src/host/frame.ts`, `hostUpdateNetInterval`].
- Forcing the server to 20 Hz on the main thread would make the host's own view
  step at 20 Hz, since the host doesn't lerp under `sv.active`. So v1 keeps the
  C's per-frame server tick.
- Remote clients would then get up to 72 snapshots a second, against 20 at
  that rate. That is about 3.6 times the downstream traffic, and it
  all comes out of the host's upload. At the bench's 1.3 KB/s (4 players) to 7.3
  KB/s (16 players) per client at 20 Hz, 7 joiners would take at most 30–180
  KB/s [estimate]. That is an upper bound: delta packets shrink when sent more
  often.
  - Measured on one machine over loopback, every player turning, firing and
    walking near the others in LibreQuake's `start`: 50 KB/s with 3 guests, 195
    KB/s with 7 and 680 KB/s (5.4 Mbit/s) with 15. Icaro's base with 15 was 580
    KB/s.
- **Decided (2026-11-25): keep the C's per-frame rate.**

## Transport

A new `src/platform/browser/net/webrtc.ts` implements both roles: joining as a
client, and listening as a host. It is registered in `netInit` after the
WebSocket driver, behind a `typeof RTCPeerConnection` guard [code:
`src/net/driver.ts` `netInit`].

- **Channels:** each peer connection gets two data channels.
  - `reliable` (ordered, reliable) carries `qSendMessage`.
  - `unreliable` (`ordered: false`, `maxRetransmits: 0`) carries
    `sendUnreliableMessage`.
- **Framing:** one data-channel message is one game packet, with no length
  prefix, since SCTP keeps message boundaries.
  - The packet is the existing `[0x71][seq u32][ack u32][payload]`, with the
    sequence and ack rules of the WebSocket driver [code: `src/net/socket.ts`].
  - The `ICARO` hello and the handshake reply go first, on the reliable channel,
    as `net_websocket.js` sends them.
- **Datagram size:** set `sock.maxdatagram` to 1,191 bytes (1,200 less the
  9-byte packet header). `svClientDatagramSize` clamps it to 1,024–1,400
  [code].
  - An unreliable message bigger than the path MTU (about 1,200 bytes of payload
    after DTLS and SCTP) gets fragmented. Losing one fragment then loses the
    whole message [unverified].
  - `sctp.maxMessageSize` (reportedly at least 64 KiB in current browsers
    [unverified]; the spike records it) is no guide for unreliable messages.
- **Address:** `sock.address` is a synthetic peer id such as `rtc:peer7`, not a
  room code. It must never be `LOCAL`, which `svClientDatagramSize` treats as
  loopback [code].
- **Selection:** `netConnect` takes a new `rtc:<ROOMCODE>` host form, next to
  its WebSocket branch [code: `src/net/dial.ts`
  `netConnect`].
- **Server-side slots:** the host driver allocates through
  `netNewQSocket(driver, pending)`, counting its own pending peers as the server
  drivers do, so slots aren't oversubscribed [code: `apps/room-server/game_server.ts`
  socket allocators].
- **Untrusted peers:**
  - Cap each message at `NET_MAXMESSAGE` (64,000 bytes).
  - Cap the queued reliable bytes per peer.
  - Drop a peer whose hello doesn't arrive within 25 s of its offer, the
    joiner's own connect deadline, so a slow ICE isn't cut off; or within 5 s
    of its reliable channel arriving, since a joiner sends its hello as soon as
    the channel opens.
  - Hold at most 8 peers that haven't been accepted. An offer past that drops
    the oldest, so offers that never finish can't lock real joiners out; a
    flood fast enough to push out a joiner still in ICE is for the lobby's rate
    limits.
  - The server drivers do the same at the byte level; the engine has no per-peer
    limits of its own [code].
- **Shared code:** the hello, handshake and sequence helpers in
  `src/net/socket.ts` are already shared. The host-side accept logic (`_onHello`'s
  checks and replies) is ported from `apps/room-server/websocket_server.ts`. That
  driver is TypeScript and Deno-only, so the browser can't import it.

## Signalling and the lobby

- **Where it runs:** a Worker routes `/mp/lobby` to one lobby Durable Object,
  which uses WebSocket hibernation (`ctx.acceptWebSocket`, `webSocketMessage`,
  tags) [docs]
  ([DO WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
  Hibernation works on the Free plan with SQLite-backed classes [docs].
- **Shared state machine:** the lobby's logic goes in a plain module that both
  the DO and `apps/lobby/local_lobby.ts` import. The module handles room records,
  the room-code rules, rate limits and the signal relay.
  (As built, that module is `apps/lobby/lobby_rtc.ts`, with the frames, rate
  limiter and name filter in `apps/lobby/lobby_protocol.ts`, and
  the room checks are in `src/games/shared/room_config.ts`.) `deno task test` has no network, so pure
  functions are the only way this gets tested in CI. The self-hosted lobby gains
  the same signalling for local development.
- **Protocol:** it keeps the existing `[type u8][len u16le][payload]` frames and
  `LOBBY_LIST`, `LOBBY_JOIN` and
  `LOBBY_ROOMS`/`LOBBY_ERROR` [code: `apps/lobby/lobby_protocol.ts`], and adds:
  - `LOBBY_HOST`: the host registers a room and keeps its socket open. It
    carries the host's protocol revision, which a joiner compares before it
    connects, and says who must reload if they differ. The room
    disappears when that socket closes (`webSocketClose`), or when its last
    heartbeat is more than 90 s old. `webSocketClose` doesn't always fire when a
    connection drops abruptly, and a hibernating DO can't notice a missed
    heartbeat by itself. So the DO prunes stale rooms whenever it handles a
    `LIST` or `JOIN`, and sets an alarm only while it has lobby sessions. Alarms
    wake the DO and count as requests [unverified].
  - `LOBBY_SIGNAL`: `{ to, from, kind: offer | answer | candidate, data }`,
    relayed by peer id. The lobby never parses SDP.
  - `LOBBY_ICE`: the ICE server list for this client (see NAT traversal).
  - `LOBBY_RENEW`: a connected joiner asks for fresh ICE servers.
  - `LOBBY_HEARTBEAT` from the host, carrying the player count, every 30 s.

  As built (`apps/lobby/lobby_protocol.ts`): `LOBBY_HOST` is 0x04, `LOBBY_SIGNAL` 0x05
  `LOBBY_HEARTBEAT` 0x06 and `LOBBY_RENEW` 0x07; the lobby replies with
  `LOBBY_ICE` (0x84) after
  `LOBBY_ROOMS`, and relays signals as `LOBBY_SIGNAL_RELAY` (0x85,
  `{ from, kind, data }`). With Turnstile on, a `LOBBY_HOST` must carry a
  `turnstile` token, and one without gets `LOBBY_VERIFY` (0x86,
  `{ sitekey, action }`) instead (see "Turnstile" in `apps/lobby/worker/README.md`); the
  hosting tab then shows the widget over its running game and sends `LOBBY_HOST`
  again, with the token, on a new socket. A `LOBBY_JOIN` needs one too (action
  `join_room`); its payload is the room code, or `{ room, turnstile, renew }`.
  Browser-hosted rooms have 8-character
  codes without 0, O, 1 or I. `LOBBY_LIST` lists the public ones only when its
  payload is `{ "rtc": true }`, and with `info: true` too it replies
  `{ publicRooms, rooms }`. With `PUBLIC_ROOMS` off no room is public. A joiner may
  signal only the room it joined, a host only that room's joiners, and failed
  joins of browser-room codes are rate limited per IP. ICE servers (and TURN
  credentials) go to a client that has just hosted or joined, again to a live
  host with a heartbeat once a quarter of their lifetime has passed, and to a
  joiner that asks (see "TURN credentials and ICE restart").
  The Cloudflare lobby also refuses other sites' pages and upgrades with no
  `Origin`, and caps connections and TURN credentials per IP
  (`apps/lobby/worker/README.md`, "Abuse limits"). `Origin` only filters browsers:
  a script sends any value it likes, so Turnstile on host and join, and the
  per-IP budgets, are what hold one back. The Durable Object keeps the limits
  that matter (rooms, joins, failed joins, TURN credentials per IP) in its
  storage, so hibernation doesn't reset them; the Workers rate-limit bindings
  in front are a cheap, approximate first filter. The lobby caps each IP's
  sockets, rooms and joins (an IPv6 /64 counting as one IP, and 2 pending joins
  per room), refuses a public room whose name holds a link or a
  blocked word, and refuses to host for an IP in `BLOCKED_HOSTS` (same README,
  "Room names and blocked hosts").

  Lobby sockets become long-lived for hosts and for joiners until they connect.
  List and create requests still open one socket each [code:
  `src/platform/browser/net/websocket.ts` lobby helpers];
  `src/platform/browser/net/rtc_lobby.ts` holds the long-lived ones.
- **Room record:**
  `{ id, transport: 'rtc', map, maxPlayers, players,
  hostName, options }`. An 8-character
  room code also selects WebRTC (`netLobbyJoinURL`).
  - The `/mp/lobby` default stays the same address.
- **Behaviour that changes:** a `JOIN` for an unknown room code is an error. Everything a host says about its room (map, options, name) is
  unverified, which is fine for a listing.
- **Cost:** a join is about a dozen messages, and a host's heartbeat is 120
  messages an hour, about 6 billed requests at 20:1. The Free plan's 100,000
  requests a day are far away. `setWebSocketAutoResponse` can answer keep-alive
  pings without waking the DO [docs].

### A host that loses the lobby

A room's code outlives its socket, so a link and a QR code survive a network
drop or a lobby deploy.

- **Ticket.** A `LOBBY_HOST` with `resume: true` gets a random 24-character
  ticket (120 bits) in the host's record, and nowhere else. The page keeps it in
  memory, so a player's reload starts a new room. Only the reload for a lost
  graphics device ([renderer](../wiki/renderer.md)) carries it over, in
  `sessionStorage`, and drops it once the new page has started.
- **Hold.** The lobby writes `{ ticket, at, until }` under `host:<code>` in its
  store when the room is registered (a deploy closes no socket first), and again
  every 10 minutes from heartbeats. The hold lasts an hour from the last write.
  In the Durable Object's storage it outlives a restart. A held code isn't given
  to a new room.
- **Coming back.** `LOBBY_HOST` again, with `{ room, ticket, players }`. A socket
  the room still has is closed, and counts in neither the room cap nor the two
  rooms per IP. It isn't tied to an IP: moving from Wi-Fi to mobile is a usual
  cause. The host waits 1 to 2 s, then twice as long each time, up to 60 s,
  somewhere in the upper half of each wait, so a deploy's hosts spread out.
- **Meanwhile.** A join or renewal answers "Host reconnecting. Try again.": a
  guest keeps retrying and keeps its renewal ticket. Connections already made
  don't touch the lobby, and the host keeps its last ICE servers for them.
- **Ending.** Before a host closes its room on purpose it sends
  `LOBBY_HEARTBEAT { ended: true }`, and the hold is dropped. A host that stops
  while it can't reach the lobby leaves the hold to expire.
- **Limits.** Turnstile and `BLOCKED_HOSTS` apply as to a new room. Coming back
  has its own budget (10 a minute per IP), not the 5 new rooms. A wrong ticket
  counts as a missed join and gets the same answer as an unknown code; a right
  one is never refused for others' misses.
- **Someone who knows only the code** can join, as before, and learns that the
  host is away while it is. They can't take the code, end the room, or make the
  lobby forget it: each needs the ticket or the host's socket. Once the hold has
  expired the code is free, but a new room gets it only by drawing it at random.

Handing a room to another player could pass them the ticket.

## NAT traversal

- **STUN:** `stun:stun.cloudflare.com:3478`, free and unlimited [docs]
  ([TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/)).
- **TURN:**
  - The lobby Worker mints short-lived credentials. It POSTs to
    `rtc.live.cloudflare.com/v1/turn/keys/<id>/credentials/generate-ice-servers`
    with the TURN key's API token, held as a Worker secret, and passes the
    `iceServers` to clients in `LOBBY_ICE` [docs]
    ([credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/)).
  - Offer `turns:turn.cloudflare.com:443?transport=tcp` for networks that block
    UDP.
- **TURN credentials and ICE restart:**
  - Credentials last 1 hour at most; `TURN_TTL_SECONDS` can shorten that, not
    lengthen it (the deployed Worker sets 10 minutes). Cloudflare drops a relay soon after its credentials expire [docs].
  - The Cloudflare lobby stops minting them once the account's relayed bytes
    reach a cap, or can't be read (`apps/lobby/worker/README.md`, "Spending
    cutoff").
  - A joiner's `LOBBY_ROOMS` carries `iceTtl` (seconds) and a renewal ticket
    (`renew`) when the lobby has TURN. Credentials belong to that session, not
    to each request: halfway through `iceTtl`, the joiner opens a socket, sends
    `LOBBY_RENEW` with `{ room, renew }` and gets `LOBBY_ROOMS` and
    `LOBBY_ICE`, then the socket closes. A full room allows it. The lobby
    refuses a renewal without a live ticket for a live room (counted as a
    failed join), one sooner than 40% of `iceTtl` after the last, and any after
    12 hours; it gives an error rather than a STUN-only list, and the joiner
    then retries each minute. A reconnect to the same room sends the ticket in
    `LOBBY_JOIN` and skips the Turnstile widget, at most once per that 40%
    interval, so a shared ticket mints no faster than renewals do.
  - Every credential the lobby mints (host, join, renewal, host refresh)
    spends a per-IP budget of 120 an hour kept in storage, behind the
    approximate `LOBBY_TURN_LIMIT` binding.
  - With `ALERT_WEBHOOK_URL` set, the Cloudflare lobby posts to it once a day
    when relayed bytes pass `TURN_ALERT_GB` (half the cap by default), when it
    cuts TURN off, or when it can't read usage (`apps/lobby/worker/README.md`,
    "Usage alert"); Cloudflare has no TURN usage notification.
  - The joiner passes the fresh servers to `setConfiguration`, calls
    `restartIce` and sends a new offer. The host applies its own newest
    servers before it answers. The peer connection, data channels and socket
    stay, so nothing reconnects and queued reliable messages are not lost.
  - By then the lobby socket is gone, so the offer, answer and candidates cross
    the reliable channel as string messages `{ kind, id, data }` (game packets
    are binary).
  - A joiner also restarts when its connection stays `disconnected` for 3 s or
    turns `failed`. Either end then waits 10 s for a `failed` connection to come
    back before closing it, after which the joiner reconnects as below.
  - **Limit:** the restart is signalled over the connection it repairs. It
    renews a working relay, and helps where the channel still carries data. On
    a dead path (a Wi-Fi to cellular switch, say) the offer can't arrive: the
    connection closes after the wait, 10 s later than without restarts.
  - If renewals keep failing (the room has left the lobby, say), no restart
    follows, so a relayed connection drops when its credentials expire, the
    host's side included.
- **How often TURN is needed:** older studies put it at about 15–22% of
  connections [docs: studies from 2015–16]. Mobile carriers' NATs often behave
  as symmetric NATs [unverified]. Without TURN, a share of mobile players
  couldn't join, so STUN alone doesn't meet the mobile requirement.
- **Privacy:** ICE candidates show peers each other's IP addresses. A _Hide my
  IP_ setting (`iceTransportPolicy: 'relay'`) would route that player through
  TURN at the cost of relay bandwidth. Not built.
- **Bandwidth:** in a 4-player game with all 3 joiners relayed, each joiner
  moves about 3.5–4.8 KB/s at 20 Hz (1.3–2.6 KB/s down, 2.2 KB/s up, from the
  bench). That is 10.5–14.4 KB/s, or about 0.04–0.05 GB an hour, before DTLS,
  SCTP and UDP headers (roughly 60 bytes a packet, about 30% more) [estimate].
  1,000 GB a month is then about 15,000 relayed 4-player game-hours. At an
  uncapped 72 Hz it would be about a third of that.

## Listen-server rules

- **Player limit:** the client slots are allocated once, at start-up, by
  `hostFindMaxClients`. In the C, `-listen [n]` sets `maxclients` and the slot
  count to `n` (8 if omitted, capped at `MAX_SCOREBOARD`) and sets
  `deathmatch 1` [C: `WinQuake/host.c`]. The port restores that, and `main.js`
  passes `?listen=N` as `-listen N` [code: `src/host/startup.ts`,
  `main.js:133`]; without it a tab starts with `maxclients` 1.
  - The listen flag changes start-up defaults (`maxclients` N, `deathmatch 1`).
    Single player still works, because the menu's new game runs `maxplayers 1`,
    which drops `listen` and sets `deathmatch 0` [code:
    `src/games/quake/menu.ts`, `maxPlayersF` in `src/net/commands.ts`].
  - Slots can't grow after start-up, and a page opens before its player decides
    to host, so every page has `MAX_SERVER_CLIENTS` (16) slots whatever the
    flag says, about 1.5 MB more than the C's 4. Start Game's _Max players_
    goes up to 16 and starts at 4 [code: `svAllocClients` in
    `src/server/host.ts`, `src/ui/menu/gameoptions.ts`].
- **Exit and game rules:**
  - `game_server.ts` applies `noexit`/`samelevel` and the game options before
    spawning [code]. A deathmatch room keeps its map: exits kill, and an
    intermission reloads the same map.
  - Both functions are in `src/games/shared/room_rules.ts`, which marks the
    room defaults as a deviation from the C. `mHostInBrowser` sets the same
    exit rules (`roomExitRuleValues`) before `map` [code], only for a
    browser-hosted room, and resets them when it ends.
- **Menu:** Start Game has a _Listed_ row (`mHostInBrowser` in
  `src/ui/menu/gameoptions.ts`) and Join Game a _Room code_ field.
  `netMultiplayerAvailable` counts the WebRTC driver too
  (`tests/net/rooms_test.ts`).
- **Reconnect:** `src/client/net/reconnect.ts` retries `rtc:<code>`
  addresses. Each retry joins the room by code through
  the lobby again and offers the host a new peer connection, with no menu page
  on a quiet retry's failure. When the lobby answers "Room not found" (the host
  has left), `clrGiveUp` ends the retries at once with "The host has left the
  room"; other lobby errors, "Room is full" included (the host may still hold
  the dropped slot), stay retryable. A graceful host exit still sends
  `svc_disconnect` and ends without retries.
- **Ending the game:** when the host quits or hits `hostError`,
  `hostShutdownServer( false )` runs, as in the C, so joiners get
  `svc_disconnect`. Then `rtcLobbyServerShutdown` closes the lobby socket,
  which removes the room [code].
- **Tab closing:** `pagehide` (`hostPageHide`) sends the disconnects without
  waiting and closes the lobby socket, as the WebSocket driver does for its own
  sockets [code].
  - `pagehide` also fires when a phone switches apps and when a page enters the
    back-forward cache, not only on close.
  - Data sent then may not flush.
  - So joiners rely on the data channel's `close` event. The fallback,
    `net_messagetimeout`, defaults to 65 s [code: `src/net/driver.ts`],
    which is too long to wait. Neither the lobby nor the closed lobby socket
    tells joiners anything, since game traffic is peer to peer.

## Spike: settle the unknowns first

`tools/archive/webrtc_spike/` is one static page (not shipped) with two
`RTCPeerConnection`s in the same page, wired to each other. It needs no
signalling, server or account; its `index.html` says how to run it. It records:

1. Whether an `ordered: false, maxRetransmits: 0` channel opens, and
   `pc.sctp.maxMessageSize`.
2. Loss and delivery for messages of 1,000–1,400 bytes on the unreliable
   channel.
3. With the page hidden for 10 minutes, the cadence of a main-thread
   `setInterval( 50 )`, a dedicated Worker's `setInterval( 50 )`, and message
   delivery to both.
4. Whether a data channel transfers to a Worker, and whether a module Worker
   resolves a bare specifier (as `three` is) through the page's import map.

### Results so far

**Chromium 156, in the Claude desktop app's browser pane, macOS, 2026-11-25**
[measured]:

| Test                                        | Result                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Unreliable channel                       | Opens; both sides report `ordered: false`, `maxRetransmits: 0`. `sctp.maxMessageSize` is 262,144 on both peers.                                                                                                                                         |
| 2. Paced sends, 1,000–16,000 bytes          | 300 of 300 at every size.                                                                                                                                                                                                                               |
| 2. Burst of 300                             | All delivered except 281 of 300 at 4,000 bytes, in one run. The cause isn't established (`bufferedAmount` wasn't recorded); a local buffer overrun is the likely one [unverified]. The driver now caps queued bytes per channel (`RTC_MAX_*_BUFFERED`). |
| 3. Hidden page                              | Measured separately; see "Hidden host".                                                                                                                                                                                                                 |
| 4a. Transfer a channel created here         | Works; it opens in the Worker.                                                                                                                                                                                                                          |
| 4b. Transfer a channel from `ondatachannel` | Works; it opens in the Worker.                                                                                                                                                                                                                          |
| 4c. Import map in a module Worker           | Not honoured. The bare specifier fails to load, and the same import by relative path loads.                                                                                                                                                             |

### Hidden host

**Chrome 158, macOS, 2026-11-27** [measured], with a room hosted in one tab
(local lobby) and joined from another window. The host tab was hidden by
switching to another tab in its window, and in a second run by minimising its
window:

| What                                    | Hidden host, before `host_hidden.js`    | With it                                    |
| --------------------------------------- | --------------------------------------- | ------------------------------------------ |
| `requestAnimationFrame`                 | Stops                                   | Stops                                      |
| Page `setInterval( 50 )`                | Once a second (60 s; same at 3.5 min)   | Same                                       |
| Worker `setInterval( 50 )`, on the page | Every 50 ms (max gap 55 ms over 60 s)   | Same                                       |
| Server time (`sv.time`)                 | Frozen                                  | Keeps wall time (405 s in 405 s)           |
| Joiner                                  | Frozen game, no notice, connection open | Game time keeps wall time                  |
| Data channel                            | Stays open                              | Stays open                                 |
| Rendering cost per hidden frame         |                                         | 0–3 ms (`host_speeds`), 20 frames a second |

Chrome's stricter tier (timers once a minute after 5 minutes hidden) doesn't
apply to a page with an open data channel [docs], and with the host minimised
for 405 s the server kept wall time throughout and the joiner's game time
matched it for the first 6 minutes, after which the joiner's own window was
covered and its frames stopped. Not measured: Firefox, Safari, and any phone.
Phones are expected to freeze the page and its Workers when the screen locks or
the browser goes to the background [unverified]; the wake lock keeps the screen
from locking by itself, and joiners say "Waiting for the host" after 3 s without
a message (`src/client/net/reconnect.ts`).

**A shown host short of animation frames.** A frame adds at most 0.1 s of game
time, as in C (`_Host_FilterTime`), so a page that says `visible` but gets few
animation frames
would run the room slow. The Worker therefore ticks for as long as the tab hosts
a room. While the page is shown, its ticks run frames only once the animation
loop has left the page idle for 40 ms, and then until 5 animation frames in a
row come on time, no more than 100 ms apart. A tick that queued behind a long
frame is dropped, and the Worker is asked for one more. A loop whose frames
start more than 100 ms apart but leave the page idle for under 40 ms is never
treated as stalled, and the timer fallback can lose time to long frames.

`deno task netplay-browser` checks a hidden host in headless Chromium.

## Decisions

Decided by the maintainer on 2026-11-25:

- **Hosting rule:** a phone host keeps the tab in front. A hidden desktop tab
  keeps hosting in desktop Chrome (see "Hidden host"; other browsers weren't
  tried).
- **TURN:** Cloudflare Realtime. The lobby Worker holds the key's token as a
  secret; no agent creates keys or accounts.
  - Pass the ICE server list to peers as it is. TURN over TCP 80 and TLS 443
    gets through networks that block UDP.
- **Snapshot rate:** joiners get the C's per-frame rate, with no 20 Hz cap.
- **Room listing:** the host chooses. A room is private by default, joinable
  only by its code; a public one is listed with its host name, which the lobby
  sanitizes and caps at 32 bytes. The deployed lobby has the list off
  (`PUBLIC_ROOMS`) until there is muting and reporting, so its rooms are all
  private.
