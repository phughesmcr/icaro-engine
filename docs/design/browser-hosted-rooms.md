# Browser-hosted rooms over WebRTC (design)

Design notes, 2026-11-25, against `dev` at `11e5cbd`. Status, 2026-11-26: the
WebRTC driver, the listen-server rules, the lobby (Deno, and the Cloudflare
Worker, which the maintainer has deployed), the client's lobby signaller
(`src/platform/browser/net/net_rtclobby.ts`) and the menus are built and unit
tested. The lobby's code is in `lobby/` since #667, with the Worker in
`lobby/worker/` (it was `cloudflare/lobby/`) and the tests in `lobby/tests/`.
See PR 5 below for what a browser has been checked for. Since then
(checked at `dev` `694b2cc`): on a page that isn't local and has no `?server=`,
Start Game's _Host on_ starts at "This browser" (#235,
`NET_DefaultHostInBrowser`; not checked on the deployed site), and a joiner that
loses its connection reconnects by code (#239, below). At `dev` `991c6e2`: a
joiner runs only an allowlist of the host's `stuffcmd` commands (#258), and a
message may be up to 64,000 bytes (#262; not tried between two real browsers).
At `dev` `3603119`: the transport hello is version 2 since Icaro's protocol
revision 1 (#288), so the host and joiners need matching builds, and
`host_maxfps` defaults to 250 (#279), so a host runs renderer/network isolation
unless a saved value from 1 to 72 turns it off. Neither was checked between two
browsers. At `dev` `eac77a1` (2026-11-28): a room keeps running while its host's
tab is hidden (#304; measured in desktop Chrome only, see "Hidden host"); guests
can't `kick` or `pause`, their cheats need the host's `sv_guestcheats 1`, and
their chat and name changes are limited (#294; not tried in a live room at that
revision); TURN credentials last 1 hour, a live host gets fresh ones for new
connections (#302), and a joiner renews its own and restarts ICE over the data
channel (#618; tested with fakes only, and the lobby needs a redeploy, the
client first or with it); the Cloudflare lobby refuses an
upgrade with no `Origin`, and the client checks a join link's `?server=` and the
world model's path the host sends (#297); and a host no longer reads a null
`usercmd` as a guest joins (#307; it froze a room once in a live two-player
test, and wasn't reproduced). The lobby changes in #297 and #302 need a redeploy
(for #302, the client first or with it), and weren't checked on the deployed
lobby. At `dev` `2e5ee79` (2026-11-28): `src/app/host_guard.ts` keeps the
browser's frame loop running after an unexpected throw, and ends the room with
`Host_Error` if frames keep failing (#314; not tried with a hosted room and a
guest); and a joiner that leaves to download the server's map rejoins with the
reconnect's bounded retries, 6 attempts in all, instead of one `connect` (#317).
[A browser check](../archive/browser-check-2026-11-28.md) of `3c2e5e0` (#315),
between two tabs of one pane over a local lobby, passed the join and the guest
limits, and checked the hidden host mostly with a faked hidden state. It had a
guest stay dropped after 2 of 5 `changelevel`s that needed a download; #317
didn't reproduce that natural failure, and why the data channel didn't open is
unknown. It also saw a host tab that still reported `visible` run in slow motion
while its `requestAnimationFrame` was throttled. At `dev` `8123741`
(2026-11-28): #321 addresses that, with Worker ticks for a shown host whose
animation loop stalls (tried with synthetic throttling only; see "Hidden host").
At `dev` `a2e4708` (2026-11-28): a guest's `color` changes are limited like its
name changes, and its `status` shows other players' addresses as `hidden` (#322;
Deno tests only, no live room or browser). A browser host runs that code, so it
applies once the client is redeployed. At `dev` `409254d` (2026-11-28): a host
waits 25 s, not 10, for a joiner's hello, so a joiner that never sends one holds
one of the 8 handshaking slots that much longer (#329); a disconnect cancels a
connect in flight, WebRTC at once (#330); a `changelevel` to a missing map
raises `Host_Error`, which by the code ends the hosted game and so drops its
guests (#331); and the page's libraries are served from its own origin (#332,
#334). #329–#331 have Deno tests with fakes or stubs only, and none of these was
tried in a live room. They need a client redeploy, #329 in the host's browser;
none was done or checked here. The lobby's code didn't change. On 2026-11-29 the
maintainer redeployed both Workers from `dev` `62e731c` and
[tested the live site](../archive/live-test-2026-11-29.md): a desktop hosted, a
phone on mobile data joined through the Cloudflare lobby, and the hidden host,
the guest limits, a rejoin after airplane mode and a `disconnect` during it all
worked. Whether that room went through TURN wasn't checked. At `dev` `a04d782`
(2026-12-02): the two lobbies share their socket glue, and a request that prunes
other sessions now hands them to `prune()`, so a silent host's socket is closed
instead of left open (#351, with other lobby fixes in its body). #351 says the
Worker lobby's fixes need a redeploy, not done then; whether it has been done
since wasn't checked. Rooms are still hosted on the page's main thread: #341
added a Worker room host and #344 removed it unused. The goal is free
multiplayer that doesn't depend on the maintainer's Mac or a paid server, on
desktop and mobile. One player's browser tab hosts the room, the way a NetQuake
listen server does, and the other players join it directly over WebRTC.
**Done (#643):** the deployed lobby's TURN credentials last 10 minutes.

Tags, as in [always-on-hosting.md](../archive/always-on-hosting.md):

- **[docs]**: read on the cited page on 2026-11-25.
- **[code]**: read in this repo.
- **[C]**: read in id's source.
- **[measured]**: run with the spike page (see "Spike").
- **[estimate]**: arithmetic on measured figures from always-on-hosting.md.
- **[unverified]**: inference, or a claim not checked at a primary source; check
  it before relying on it.

## What it gives, in short

- **Who can host:** desktop browsers. Since #304 a hidden host tab keeps its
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
  - Cloudflare's TURN relay is free up to 1,000 GB a month [docs]. Whether it
    needs a billing method on file isn't stated (see "Decisions").
- **What it can't do:**
  - The room ends when the host leaves. There is no host migration in Quake.
  - The host has a zero-ping advantage, and could cheat by modifying their own
    client, which the server code runs in.

## How it works

1. **Host:** chooses _Host game_. Their tab starts a listen server
   (`listen
   1`, `maxplayers N`, `map X`), opens a long-lived WebSocket to the
   lobby DO, and registers the room. The lobby replies with an eight-character
   room code (lobby rooms keep six).
2. **Joiner:** picks the room from the list, or types the code. Their tab asks
   the lobby for ICE servers, creates an `RTCPeerConnection` with two data
   channels, and sends its offer through the lobby. The lobby relays the offer,
   the answer and the ICE candidates between joiner and host.
3. **Connection:** once the data channels open, the joiner's engine runs the
   usual `ICARO` hello. The host's WebRTC driver hands the new socket to
   `NET_CheckNewConnections`, and `SV_CheckForNewClients` connects the client as
   for any network player [code: `src/core/server/sv_main.ts`].
4. **During play:** game traffic goes peer to peer, or through TURN when NAT
   blocks a direct path. The lobby only sees the host's heartbeat.

## Where the host's server runs

Three candidates.

**A. The main thread, as the C's listen server does (v1; with
`host_serverworker 0` since #898).** The engine already
runs a full server in the tab for single player. The host's own client connects
through loopback, and it skips prediction and lerp under `sv.active` [code:
`src/core/client/cl_pred.ts`, `src/core/client/cl_main.ts`].

- The frame loop is `renderer.setAnimationLoop` (rAF) [code: `main.js`]. A
  hidden tab stops it, so the server stops, and every joiner times out.
- Timers don't rescue it. Chrome runs background timers at most once a second,
  and an open data channel only exempts a page from the stricter once-a-minute
  tier [docs]
  ([Chrome 88 throttling](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)).
- A Worker's timer does rescue it in desktop Chrome [measured; see "Hidden host"
  below]: `src/platform/browser/host_hidden.ts` runs the frame loop from a
  Worker's 20 Hz ticks while the host's tab is hidden, and since #321 also while
  it is shown but its animation loop has stalled (outside WebXR). It also holds
  a Screen Wake Lock while hosting, warns the host, and tells joiners when the
  host's tab is hidden. Phones freeze a hidden page, Workers included, so there
  the host still keeps the tab in front.

**B. A Worker running the dedicated-room loop (the default since #898).**
A second copy of the engine runs in a dedicated Worker, ticking at 20 Hz as
`server/game_server.ts` does. The host's tab becomes an ordinary client of it
over a `MessagePort` loopback, with prediction and lerp like any joiner. The
joiners' data channels are transferred to the Worker.

Built (**Done (#896)**), and the default since #898 (`host_serverworker 1`;
`server-worker.md`),
with differences: the Worker runs the room on the dedicated room's clock at
`host_netinterval` (72 Hz), the page relays the joiners' data channels to it
rather than transferring them, and the host's client lerps without
prediction. A host tab in the background no longer slows the room.

- `RTCDataChannel` is transferable in Chrome 130 and Firefox 144. WebKit fixed
  it in 2021, but the Safari release isn't named [docs]
  ([Chromium intent](https://groups.google.com/a/chromium.org/g/blink-dev/c/8CZbYcvQJAY),
  [Firefox](https://bugzilla.mozilla.org/show_bug.cgi?id=1209163),
  [WebKit](https://bugs.webkit.org/show_bug.cgi?id=222965)). The spike
  transferred both kinds of channel in Chromium 156 [measured].
- A Worker's ticks, posted to the page, kept 20 Hz in a hidden tab in desktop
  Chrome [measured; see "Hidden host"]. Other browsers are [unverified].
- The engine imports `three` as a bare specifier, which `index.html`'s import
  map resolves. A module Worker in Chromium 156 doesn't honour the page's import
  map [measured]. So B needs a bundle (for example `deno bundle`, mapping
  `three` to `server/browser_shim.js` as Deno does), and the repo has no build
  step today.
- Two engine copies in one tab cost about 60 MB more, going by a room's memory
  with a lazily opened pak [estimate].
- B makes the host's view the same as everyone else's. It doesn't help phones,
  which suspend Workers along with the tab.

**C. A desktop host app built with `deno desktop` (later, optional).**
[Deno desktop](https://docs.deno.com/runtime/desktop/) (Deno 2.9+, which the
repo already pins) compiles a Deno program and a webview into one executable for
macOS, Windows (x86-64) and Linux. The room would run as the Deno program, with
the game in the webview.

- `Deno.serve` there binds only to `127.0.0.1`, so the app can't be a public
  WebSocket server [docs]. Joiners would still connect over WebRTC. Deno has no
  built-in `RTCPeerConnection` [unverified], so the data channels would live in
  the webview and relay packets to the Deno side through bindings.
- Relaying is event-driven, so a hidden window's timer throttling wouldn't stop
  it [unverified]. The tick runs in the Deno process, which isn't a browser tab
  and isn't throttled the same way [unverified].
- WebRTC is documented only for the CEF backend, which is about 150 MB [docs].
  The OS webviews "vary per platform".
- Shipping it costs more than the code:
  - macOS builds are signed ad hoc unless you have an Apple identity, so users
    see Gatekeeper warnings.
  - Windows builds have to be signed separately.
  - Auto-update doesn't apply on Windows [docs].
- The executable may bundle only LibreQuake's data, the same rule as the
  game-room image's allowlist. Registered data stays on the player's own disk,
  loaded at run time, as in the browser.
- It fits the "downloadable executable" idea better than `deno compile`.
  `deno compile` gives a headless room, which could only serve WebRTC if Deno
  had it [unverified], so players would most likely still need a port forward
  and a certificate to reach it over WebSocket or WebTransport.

**Choice:** ship A, and specify the host side of the WebRTC driver against a
narrow channel interface: `send`, `onmessage`, `onclose`, `bufferedAmount`,
`close`. That is the shape `server/net_websocket_server.ts` already uses for
`WebSocketLike` [code]. Moving the server to B or C later then means relocating
the driver, not rewriting it.

## Tick and snapshot rate

- A C listen server ticks once per host frame. Here that is up to 72 Hz
  (`host_maxfps`), and isolation runs the network at `HOST_NETINTERVAL`, also
  1/72 s [code: `src/core/host/host.ts`, `Host_UpdateNetInterval`].
- Forcing the server to 20 Hz on the main thread would make the host's own view
  step at 20 Hz, since the host doesn't lerp under `sv.active`. So v1 keeps the
  C's per-frame server tick.
- Remote clients would then get up to 72 snapshots a second, against the 20 the
  dedicated rooms send. That is about 3.6 times the downstream traffic, and it
  all comes out of the host's upload. At the bench's 1.3 KB/s (4 players) to 7.3
  KB/s (16 players) per client at 20 Hz, 7 joiners would take at most 30–180
  KB/s [estimate]. That is an upper bound: delta packets shrink when sent more
  often.
- **Decided (2026-11-25): keep the C's per-frame rate.** The proposal below was
  not taken; it stays here for the record.
- **Proposed deviation (not taken):** send datagrams to non-`LOCAL` sockets no
  more than every `sys_ticrate` seconds (50 ms), and send the host's own client
  every frame. Joiners would then get updates at the rate a dedicated room sends
  them, the case the client's prediction and ping readout were built for
  [unverified]. The stream isn't identical: the host's physics still steps every
  frame, where a dedicated room steps at 20 Hz. Mark it in
  `SV_SendClientMessages` as a deviation, and test it in a browser.

## Transport

A new `src/platform/browser/net/net_webrtc.ts` implements both roles: joining as a
client, and listening as a host. It is registered in `NET_Init` after the
WebSocket driver, behind a `typeof RTCPeerConnection` guard [code:
`src/core/net/net_main.ts` `NET_Init`].

- **Channels:** each peer connection gets two data channels.
  - `reliable` (ordered, reliable) carries `QSendMessage`.
  - `unreliable` (`ordered: false`, `maxRetransmits: 0`) carries
    `SendUnreliableMessage`.

  This mirrors WebTransport's stream and datagrams.
- **Framing:** one data-channel message is one game packet, with no length
  prefix, since SCTP keeps message boundaries.
  - The packet is the existing `[0x71][seq u32][ack u32][payload]`, with the
    sequence and ack rules of the WebSocket driver [code: `src/core/net/net.ts`].
  - The `ICARO` hello and the handshake reply go first, on the reliable channel,
    as `net_websocket.js` sends them.
- **Datagram size:** set `sock.maxdatagram` to 1,191 bytes (1,200 less the
  9-byte packet header). `SV_ClientDatagramSize` clamps it to 1,024–1,400
  [code].
  - An unreliable message bigger than the path MTU (about 1,200 bytes of payload
    after DTLS and SCTP) gets fragmented. Losing one fragment then loses the
    whole message [unverified].
  - `sctp.maxMessageSize` (reportedly at least 64 KiB in current browsers
    [unverified]; the spike records it) is no guide for unreliable messages.
- **Address:** `sock.address` is a synthetic peer id such as `rtc:peer7`, not a
  room code. It must never be `LOCAL`, which `SV_ClientDatagramSize` treats as
  loopback [code].
- **Selection:** `NET_Connect` takes a new `rtc:<ROOMCODE>` host form, next to
  its WebTransport and WebSocket branches [code: `src/core/net/net_main.ts`
  `NET_Connect`].
- **Server-side slots:** the host driver allocates through
  `NET_NewQSocket(driver, pending)`, counting its own pending peers as the server
  drivers do, so slots aren't oversubscribed [code: `server/game_server.ts`
  socket allocators].
- **Untrusted peers:**
  - Cap each message at `NET_MAXMESSAGE` (8,192 bytes when this was written;
    64,000 since #262).
  - Cap the queued reliable bytes per peer.
  - Drop a peer whose hello doesn't arrive within 25 s of its offer, the
    joiner's own connect deadline, so a joiner still trying isn't dropped.
  - The server drivers do the same at the byte level; the engine has no per-peer
    limits of its own [code].
- **Shared code:** the hello, handshake and sequence helpers in
  `src/core/net/net.ts` are already shared. The host-side accept logic (`_onHello`'s
  checks and replies) is ported from `server/net_websocket_server.ts`. That
  driver is TypeScript and Deno-only, so the browser can't import it.

## Signalling and the lobby

- **Where it runs:** a Worker routes `/mp/lobby` to one lobby Durable Object,
  which uses WebSocket hibernation (`ctx.acceptWebSocket`, `webSocketMessage`,
  tags) [docs]
  ([DO WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
  Hibernation works on the Free plan with SQLite-backed classes [docs].
- **Shared state machine:** the lobby's logic goes in a plain module that both
  the DO and `lobby/lobby_server.ts` import. The module handles room records,
  the room-code rules, `parseCreateConfig`, rate limits and the signal relay.
  (As built, that module is `lobby/lobby_rtc.ts`, with the frames, rate
  limiter, name filter and creation admission in `lobby/lobby_protocol.ts`;
  `parseCreateConfig`, for Deno rooms, is in `lobby/lobby_requests.ts`, and
  the room checks both lobbies use are in `server/room_config.ts`.) `deno task test` has no network, so pure
  functions are the only way this gets tested in CI. The self-hosted lobby gains
  the same signalling for local development.
- **Protocol:** it keeps the existing `[type u8][len u16le][payload]` frames and
  `LOBBY_LIST`, `LOBBY_JOIN`, `LOBBY_CREATE` (for Deno rooms) and
  `LOBBY_ROOMS`/`LOBBY_ERROR` [code: `lobby/lobby_protocol.ts`], and adds:
  - `LOBBY_HOST`: the host registers a room and keeps its socket open. The room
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

  As built (`lobby/lobby_protocol.ts`): `LOBBY_HOST` is 0x04, `LOBBY_SIGNAL` 0x05
  `LOBBY_HEARTBEAT` 0x06 and `LOBBY_RENEW` 0x07; the lobby replies with
  `LOBBY_ICE` (0x84) after
  `LOBBY_ROOMS`, and relays signals as `LOBBY_SIGNAL_RELAY` (0x85,
  `{ from, kind, data }`). With Turnstile on, a `LOBBY_HOST` must carry a
  `turnstile` token, and one without gets `LOBBY_VERIFY` (0x86,
  `{ sitekey, action }`) instead (see "Turnstile" in `server/README.md`); the
  hosting tab then shows the widget over its running game and sends `LOBBY_HOST`
  again, with the token, on a new socket. Browser-hosted rooms have 8-character
  codes without 0, O, 1 or I, so they never collide with the Deno lobby's
  6-character codes, and an ended one's code doesn't make the Deno lobby
  re-create it. `LOBBY_LIST` lists them only when its payload is
  `{ "rtc": true }`, since older clients would look for a port. A joiner may
  signal only the room it joined, a host only that room's joiners, and failed
  joins of browser-room codes are rate limited per IP. ICE servers (and TURN
  credentials) go to a client that has just hosted or joined, again to a live
  host with a heartbeat once a quarter of their lifetime has passed, and to a
  joiner that asks (see "TURN credentials and ICE restart").
  The Cloudflare lobby also refuses other sites' pages and upgrades with no
  `Origin` (#297), and caps connections and TURN credentials per IP
  (`lobby/worker/README.md`, "Abuse limits"). Both lobbies cap each IP's
  sockets, rooms and joins (an IPv6 /64 counting as one IP, and 2 pending joins
  per room), refuse a public room whose name holds a link or a
  blocked word, and refuse to host for an IP in `BLOCKED_HOSTS` (same README,
  "Room names and blocked hosts").

  Lobby sockets become long-lived for hosts and for joiners until they connect.
  List and create requests still open one socket each [code:
  `src/platform/browser/net/net_websocket.ts` lobby helpers];
  `src/platform/browser/net/net_rtclobby.ts` holds the long-lived ones.
- **Room record:**
  `{ id, transport: 'rtc', map, maxPlayers, players,
  hostName, options }`. A
  Deno room's record has no `transport`: the client treats `transport: 'rtc'` as
  browser-hosted and uses the page's own transport otherwise. An 8-character
  room code also selects WebRTC (`NET_LobbyJoinURL`).
  - The DO lobby lists browser-hosted rooms. The Deno lobby lists its own rooms
    and, through the shared module, any browser-hosted rooms registered with it.
  - The two lobbies don't share a room table. A deployment points its
    `/mp/lobby` at one of them, and players see that lobby's rooms. A combined
    list would need one lobby to query the other, which would make the DO depend
    on the Mac. That is out of scope.
  - The `/mp/lobby` default from #178 stays the same address.
- **Behaviour that changes:** a `JOIN` for an unknown room code is an error. The
  Deno lobby's auto-create on `JOIN` doesn't apply, since the DO can't start a
  room. Everything a host says about its room (map, options, name) is
  unverified, which is fine for a listing.
- **Cost:** a join is about a dozen messages, and a host's heartbeat is 120
  messages an hour, about 6 billed requests at 20:1. The Free plan's 100,000
  requests a day are far away. `setWebSocketAutoResponse` can answer keep-alive
  pings without waking the DO [docs].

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
    reach a cap, or can't be read (`lobby/worker/README.md`, "Spending
    cutoff").
  - A joiner's `LOBBY_ROOMS` carries `iceTtl` (seconds) when the lobby has TURN.
    Halfway through it, the joiner opens a socket, sends `LOBBY_RENEW` with the
    room code and gets `LOBBY_ROOMS` and `LOBBY_ICE`, then the socket closes. A
    full room allows it. It shares the join limits, and gives an error rather
    than a STUN-only list; the joiner then retries each minute.
  - The joiner passes the fresh servers to `setConfiguration`, calls
    `restartIce` and sends a new offer. The host applies its own newest
    servers before it answers. The peer connection, data channels and socket
    stay, so nothing reconnects and queued reliable messages are not lost.
  - By then the lobby socket is gone, so the offer, answer and candidates cross
    the reliable channel as string messages `{ kind, id, data }` (game packets
    are binary). Both ends must have said `restart: true` in the first offer and
    answer; an older build gets the behaviour without restarts.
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
  `Host_FindMaxClients`. In the C, `-listen [n]` sets `maxclients` and the slot
  count to `n` (8 if omitted, capped at `MAX_SCOREBOARD`) and sets
  `deathmatch 1` [C: `WinQuake/host.c`]. The port restores that, and `main.js`
  passes `?listen=N` as `-listen N` [code: `src/core/host/host.ts`,
  `main.js:133`]; without it a tab has one slot.
  - The listen flag changes start-up defaults (`maxclients` N, `deathmatch 1`).
    Single player still works, because the menu's new game runs `maxplayers 1`,
    which drops `listen` and sets `deathmatch 0` [code:
    `src/games/quake/menu.ts`, `MaxPlayers_f` in `src/core/net/net_main.ts`].
  - Slots can't grow after start-up, so Start Game's _Max players_ is capped at
    `svs.maxclientslimit` [code: `src/games/shared/menu/menu_gameoptions.ts`]. To host more
    players, open the page with `?listen=N`. Loading every page with
    `-listen 16` would avoid that but start every player in deathmatch mode,
    which the C never does without the flag.
- **Exit and game rules:**
  - `game_server.ts` applies `noexit`/`samelevel` and the game options before
    spawning [code]. A deathmatch room keeps its map: exits kill, and an
    intermission reloads the same map.
  - Done in PR 3: both functions moved to `src/games/shared/room_rules.ts`, which
    marks the room defaults as a deviation from the C. `M_HostInBrowser` sets
    the same exit rules (`Room_ExitRuleValues`) before `map` [code].
- **Menu:** Start Game sent every game to `_NET_CreateRoom`; the local
  `listen`/`maxplayers`/`map` path ran only when no lobby existed. PR 5 added
  the _Host on_ and _Listed_ rows (`M_HostInBrowser` in
  `src/games/shared/menu/menu_gameoptions.ts`) and Join Game's _Room code_ field. A lobby that
  can't start rooms refuses a _Lobby server_ game, and the menu then switches to
  _This browser_, listed.
  `NET_MultiplayerAvailable` counts the WebRTC driver too
  (`tests/core/net/net_main_test.js`).
- **Ending the game:** when the host quits or hits `Host_Error`,
  `Host_ShutdownServer( false )` runs, as in the C, so joiners get
  `svc_disconnect`. Then `RTCLobby_ServerShutdown` closes the lobby socket,
  which removes the room [code].
- **Tab closing:** `pagehide` (`Host_PageHide`) sends the disconnects without
  waiting and closes the lobby socket, as the WebSocket driver does for its own
  sockets [code].
  - `pagehide` also fires when a phone switches apps and when a page enters the
    back-forward cache, not only on close.
  - Data sent then may not flush.
  - So joiners rely on the data channel's `close` event. The fallback,
    `net_messagetimeout`, defaults to 65 s [code: `src/core/net/net_main.ts`],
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

Test 3 decides between A and B, and the other browsers confirm mobile joining.

### Results so far

**Chromium 156, in the Claude desktop app's browser pane, macOS, 2026-11-25**
[measured]:

| Test                                        | Result                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Unreliable channel                       | Opens; both sides report `ordered: false`, `maxRetransmits: 0`. `sctp.maxMessageSize` is 262,144 on both peers.                                                                                                                                         |
| 2. Paced sends, 1,000–16,000 bytes          | 300 of 300 at every size.                                                                                                                                                                                                                               |
| 2. Burst of 300                             | All delivered except 281 of 300 at 4,000 bytes, in one run. The cause isn't established (`bufferedAmount` wasn't recorded); a local buffer overrun is the likely one [unverified]. The driver now caps queued bytes per channel (`RTC_MAX_*_BUFFERED`). |
| 3. Hidden page                              | Not run. The pane keeps a background tab visible (`visibilityState` stays `visible`), so it can't test throttling.                                                                                                                                      |
| 4a. Transfer a channel created here         | Works; it opens in the Worker.                                                                                                                                                                                                                          |
| 4b. Transfer a channel from `ondatachannel` | Works; it opens in the Worker.                                                                                                                                                                                                                          |
| 4c. Import map in a module Worker           | Not honoured. The bare specifier fails to load, and the same import by relative path loads.                                                                                                                                                             |

So option B needs a bundle with `three` resolved at build time.

Test 3's sender-side series (`main_interval`, `worker_interval_own_clock`,
`dc_main_sent`, `dc_worker_sent`) show each timer's cadence. The
`*_received_on_page` series are timed on the hidden page's own main thread, so
they mix delivery with that page's event delays; a joiner on another device is
the true receiver. The pane's Chromium is embedded in Electron and may differ
from Chrome on throttling, so test 3 must run in real browsers.

### Hidden host

**Chrome 158, macOS, 2026-11-27** [measured], with a room hosted in one tab
(local Deno lobby) and joined from another window. The host tab was hidden by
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
a message (`src/core/client/cl_reconnect.ts`).

**A shown host short of animation frames** (#321; the table above predates it).
A [browser check](../archive/browser-check-2026-11-28.md#hidden-host-304) saw the
desktop app's pane run about 2 `requestAnimationFrame` callbacks a second for
about 40 s while the host's page still said `visible`. A frame adds at most 0.1
s of game time, as in C (`_Host_FilterTime`), so the room ran at about a tenth
of real time. The Worker now ticks for as long as the tab hosts a room. While
the page is shown, its ticks run frames only once the animation loop has left
the page idle for 40 ms, and then until 5 animation frames in a row come on
time, no more than 100 ms apart. A tick that queued behind a long frame is
dropped, and the Worker is asked for one more. #321 ran a host and a guest in
that pane over a local lobby. It didn't throttle by itself, so the throttling
was **synthetic** (`requestAnimationFrame` wrapped in `setTimeout`). With a 500
ms or 1000 ms delay, the final build's server time kept wall time (10.00 s in 10
s, and 40.00 s in 40 s during a guest's cold load at 500 ms); without the fix,
500 ms gave 2.00 s in 10 s. No tick frames ran unthrottled. Not tried: real
occlusion in a normal browser, the timer fallback while visible, WebXR, and the
pacing around 45–95 ms frames, which only tests cover (the final build's runs
had frames of at most 11 ms). Two slow windows on an earlier build during guest
loads (0.37× over 10 s, and about 12 s at roughly 0.65–0.9×) didn't recur in the
final build's cold-load run and are unexplained. A loop whose frames start more
than 100 ms apart but leave the page idle for under 40 ms is never treated as
stalled, and the timer fallback can lose time to long frames.

**Checked by `deno task netplay-browser`** (#606), in desktop headless Chromium
(2026-12-04): with the host page hidden for 60 s the guest stayed in the game,
server time kept the wall clock, snapshots came at 19 a second with gaps up to
169 ms, and the guest's mean prediction error was about twice that with the
host shown. The maintainer checked phones on
2026-12-05 (9.15) and reported it working, without numbers.

**Still to run, on the maintainer's devices:**

- test 3 in desktop Chrome, Firefox and Safari;
- all tests in iOS Safari and Android Chrome.

Paste each run's _Copy results_ JSON into this section.

## PRs, in order

1. **The spike page and its results**, written into this doc.
2. **`src/platform/browser/net/net_webrtc.ts`** with both roles, and tests against a
   fake `RTCPeerConnection`/`RTCDataChannel` pair (in the style of
   `tests/support/fake_webtransport.js`): handshake, sequencing, caps, close.
3. **Listen-server rules:** `-listen` from `?listen=N`, the shared
   `applyGameOptions`/`applyExitRules` (now `Room_ApplyGameOptions` and
   `Room_ApplyExitRules` in `src/games/shared/room_rules.ts`), the C's per-frame
   snapshot rate, and shutdown on errors and tab close.
4. **The lobby module, its Deno use and the Durable Object:** the shared state
   machine with tests, `lobby_server.ts` using it, and `cloudflare/` with the
   Worker, the DO and TURN credentials. Deploying it needs the maintainer's
   Cloudflare account; the Free plan is enough. The Durable Object's rate limits
   live in memory and start again when it leaves memory. The Worker's rate-limit
   bindings, on connections and TURN credentials per IP, don't (see
   `cloudflare/lobby/README.md`, "Abuse limits"). It serves
   `quake.anglezarke.games/mp/lobby`, the game page's default lobby.
5. **Menus:** _Host in this browser_, _Join by code_, and a room list that shows
   both kinds of room. Built as `src/platform/browser/net/net_rtclobby.ts` (the
   driver's signaller: a joiner's lobby socket lasts only until the host accepts
   it; a host registers once its map is up, heartbeats when its player count
   changes and every 30 s, and its room ends with `Host_ShutdownServer`) and
   Start Game's _Host on_ and _Listed_ rows and Join Game's _Room code_ field in
   `src/games/shared/` (`menu_gameoptions.ts`, `menu_join.ts`). Hosting in the browser needs a WebSocket lobby,
   which a page that isn't local uses by default (a local page with both drivers
   needs `?server=ws://…` or `wss://…`, or `?transport=ws`); the room's exit
   rules are set only for it and reset when it ends. Players are capped at
   `svs.maxclientslimit`, as for any listen server. Checked on 2026-11-26 in
   Chromium (the Claude desktop app's browser), with tabs on one machine and the
   Deno lobby on `ws://127.0.0.1`, so STUN only [measured]: a tab hosts a
   private room, which isn't listed and which a second tab joins by its code; a
   third joins from the shared `?room=` link; a public room is listed and joined
   from the list; when the host disconnects its joiners are dropped and the
   lobby lists no rooms. A joiner without the map downloads it and reconnects
   (`CL_ParseServerInfo`'s lazy load), so the host sees one short-lived
   connection before the real one. Background tabs there stop the game loop, so
   a host or joiner in a background tab stalls until it is in front. Not
   checked: TURN, the Cloudflare lobby, Turnstile (the widget before
   `LOBBY_HOST` is unit-tested only), other browsers, two machines. Checked
   again on 2026-11-26 the same way: a tab opened with `?listen=4` hosts from
   Start Game, a second tab types the code into Join Game and connects over the
   WebRTC driver (`rtc:<code>`), both players spawn, and each sees the other
   move (entity origins read in each tab, with the joiner moved next to the
   host, since the two spawned out of each other's view).

   Reconnect (#239): `src/core/client/cl_reconnect.ts` retries `rtc:<code>`
   addresses as it does lobby rooms. Each retry joins the room by code through
   the lobby again and offers the host a new peer connection, with no menu page
   on a quiet retry's failure. When the lobby answers "Room not found" (the host
   has left), `CLR_GiveUp` ends the retries at once with "The host has left the
   room"; other lobby errors, "Room is full" included (the host may still hold
   the dropped slot), stay retryable. A graceful host exit still sends
   `svc_disconnect` and ends without retries. Checked in Chromium with two tabs
   and the Deno lobby: a joiner whose reliable channel was closed reconnected on
   the first retry, and one whose host vanished gave up after one retry. Not
   checked: a real network change, an iOS freeze, TURN, the Cloudflare lobby,
   and a full room in a browser (tests only).
6. **Later, depending on the spike:** B (server in a Worker), or C (a
   `deno desktop` host app).

PRs 2 and 4 can be developed in parallel. 3 needs 2 for an end-to-end test, and
5 needs 2–4.

## Decisions

Decided by the maintainer on 2026-11-25:

- **Hosting rule for v1:** the host keeps the tab in front, phones included. A
  Worker or a desktop host (B or C) comes later, if at all.
- **TURN:** the maintainer will create the Cloudflare Realtime TURN key,
  including a billing method if it asks for one. The lobby Worker holds the
  key's token as a secret; no agent creates keys or accounts.
  - Done on 2026-11-25. A `generate-ice-servers` call with a 600 s TTL returned
    [measured]:
    - STUN on `stun.cloudflare.com` ports 3478 and 443;
    - one username and credential for TURN on `turn.cloudflare.com`: UDP on 3478
      and 443, TCP on 3478 and 80, and TLS (`turns:`) on 5349 and 443.
  - Pass that list to peers as it is. TURN over TCP 80 and TLS 443 gets through
    networks that block UDP.

- **Snapshot rate:** joiners get the C's per-frame rate, with no 20 Hz cap.
- **Room listing:** the host chooses. A room is private by default, joinable
  only by its code; a public one is listed with its host name, which the lobby
  sanitizes and caps at 32 bytes.

## Not verified

- Unreliable data channels on iOS Safari and desktop Safari, and the loss of
  messages near the MTU.
- Timer cadence in a hidden tab for the main thread and for Workers, and
  data-channel delivery while hidden, outside desktop Chrome (see "Hidden
  host"); a hidden host on a phone.
- #321's handling of a shown, stalled host under real browser throttling or
  occlusion (see "Hidden host").
- Data-channel transfer to Workers in Safari and Firefox, and import maps in
  module Workers outside Chromium.
- Whether TURN needs a billing method on file.
- Current rates of connections needing TURN, especially on mobile data.
- Whether every single-player start path runs `maxplayers 1` (the menu's new
  game does; `-listen` itself is covered by `tests/core/host/listen_server_test.js`).
- Deno desktop: WebRTC on the OS-webview backend, `Deno.listenDatagram` and QUIC
  in a desktop build, timer throttling in a hidden window, and the absence of
  WebRTC in Deno itself.
- Whether snapshots to joiners at the host's frame rate, up to 72 Hz (the 20 Hz
  cap was not taken), feel right in play and keep joiners' prediction accurate.
- The bandwidth estimates: they scale bench payload figures, with packet
  overhead guessed.
