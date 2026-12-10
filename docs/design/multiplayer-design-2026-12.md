# Multiplayer design, 2026-12: evidence for Phase 9

Phase 9 of `../architecture-plan.md` is multiplayer. This note holds the
evidence behind its steps: how the netcode works today, where it differs from
the reference engines, what the audits leave open, a baseline and what wasn't
checked. Measured and read on `dev` `d40509a` (2026-12-04). The references are
id's Quake `bf4ac42` (`WinQuake/`, `QW/`), QuakeSpasm `13f16f2` and Ironwail
`3fa96fe`. Quakespasm-Spiked and FTEQW were not fetched; nothing here relies on
them.

Except for the baseline below, everything here comes from reading code, not
running it. The gaps (G1 and so on) are claims for the harness to confirm or
refute before anything is fixed.

## How it works today

**Wire and transports.** Icaro has no QW netchan and no NetQuake datagram
retransmit: the transport is reliable or not. Each packet carries a magic byte,
a sequence and an ack (`src/platform/net/net_framing.ts`), and
`NetChannel_Sequencer` (`src/platform/net/net_channel.ts`) drops stale
unreliables. A client keeps only the newest of a run of them; a server keeps
up to 32 (`MAX_UNRELIABLE_RUN_SERVER`). WebTransport uses a QUIC
stream for reliable messages and datagrams for the rest, client moves included;
WebSocket is one TCP stream with a channel byte, so loss stalls rather than
drops; WebRTC has a reliable and an unreliable (`maxRetransmits: 0`) data
channel, signalled by `net_rtclobby.ts`. `NET_Connect` tries WebTransport, then
WebSocket (`src/core/net/net_main.ts:443`). The remote client drivers are registered
by `src/app/net_browser.ts` only, though `tools/room/room_bench.js` already
drives a room from Deno through `src/platform/browser/net/net_websocket.ts`.

**Protocol.** `PROTOCOL_ICARO` is 1015, revision 5
(`src/core/common/protocol_defs.ts`): QW-style `svc_playerinfo`,
`svc_packetentities` and `svc_deltapacketentities` with PVS culling
(`sv_main.ts`, `PE_UPDATE_BACKUP` 64), `clc_delta`, and length-prefixed
extensions. `clc_move` carries the newest move and up to two before it, each
with its sequence and its length in milliseconds (a float), but no checksum
(`src/core/client/cl_input.ts` `CL_SendMove`).

**Server.** NetQuake physics, run per move as QW runs them
(`QW/server/sv_user.c` `SV_RunCmd`). Each frame reads every queued
`clc_move` and runs each move it hasn't run, as it reads it: one
`SV_ClientThink` and `SV_Physics_Client` with `host_frametime` set to the
move's length (split in halves above 100 ms, as the client splits it), so
`SV_Physics` leaves those players alone (`src/core/server/sv_user.ts`
`SV_ReadClientMove`, `SV_RunCmd`). A move is cut to what the server's move
clock allows, 0.25 s ahead of it at most, and a client that falls 0.25 s
behind is moved with its last movement and no buttons (`SV_FillMoves`). A
server command read after the frame's move reaches the player's QuakeC with
the next one. A client runs NetQuake's frame until its first move of a level.
The dedicated server runs a fixed tick of `sys_ticrate`, 1/60 s by default
(WinQuake's is 0.05): `host_frametime` is always the tick's length, and the
loop sleeps until the next tick is due and runs as many as wall time has
accrued, 0.1 s of them at most; the rest are dropped, so a room that can't keep
up slows down rather than falls behind (`server/game_server.ts`, with
`Room_TicksDue` from `src/core/host/room_clock.ts`). Each tick sends each client a snapshot, which the client's
`rate` may choke (`SV_ChokeClient`): with 4 players on `lqdm7` that is 5.2 to
8.0 KB/s down per client, about 2.9 times 20 Hz's, and the room's CPU about
doubles. The default sends them all: a `rate` that held a 60 Hz room to about
26 snapshots a second, choked irregularly, left other players still on 4 % of
frames (none with every tick) for a p95 step of 7.8 to 8.1 units a frame
against 8.5, and a choked snapshot's sounds and temporary entities are lost to
its client. A client keeps only the newest of the unreliable messages that
arrive between its frames (`src/platform/net/net_channel.ts`), so one drawing
below 60 fps also misses snapshots, and what they alone carried. QuakeC's `frametime` is the tick's (each
move's while it runs). Moves arrive at the client's frame rate, not the
tick's, so a tick runs zero, one or two of a 66 fps client's moves; other
players are sent where each player's moves put it at the tick's time instead,
its origin moved along its velocity by how far its newest move is from its
usual lead and traced against the world (`sv_user.ts` `SV_PlayerTickOrigin`,
as Quake III's `g_smoothClients` does; at most 50 ms), so the snapshots step
evenly. A browser-hosted (listen) server ticks with the host's
network tick, Ironwail's 72 Hz (`host.ts` `_Host_NetFrame`), and at 20 Hz while
its tab is hidden.

**Client prediction.** Only the local player's movement: `CL_PredictMove`
(`src/core/client/cl_pred.ts:2235`) replays unacknowledged moves from the last
acknowledged state with `PM_NQ_PlayerMove` (`pmove.ts:2455`, `cl_nqpmove` 1), a
port of NetQuake's physics inside QW's pmove, `SV_CheckStuck` and id1's
QuakeC movement included. Its "not modelled" list is at
`pmove.ts:2440-2453`. Against a revision 5 server each move replays for its
own length, as the server ran it, as QW's prediction does. Against an older
server (revisions 3 and 4), whose frames ran only the newest move: against a
server whose frames are longer than 1/48 s (the
median difference between snapshot times, each divided by one more than its
snapshot's `svc_chokecount`), each move's predicted state is whole
server frames past the acknowledged one, with the newest move's input, as
`SV_RunClients` and `SV_Physics` run them; where those frames start comes from
how far each snapshot's ack moved. The view runs the frames that later moves
show are over, then move by move. Against a faster server, the replay also
runs past the acknowledged state by the time it holds beyond its move (a frame
that read no move still moved the player). Each move carries a sequence that
the server sends back (`svc_moveack`, revision 3); older streams use the
transport ack plus a latency average. A correction decays in the drawn view
(`cl_simsmooth`, about 100 ms; further than 64 units snaps). Other players and
packet entities are drawn at one render time (`src/core/client/cl_lerp.ts`
`CL_LerpTime`): on the server's clock (`svc_time`), `cl_interp_ratio` (1.5)
mean snapshot intervals behind where the client estimates the server is, never
past the newest snapshot, between the two snapshots that bracket it. The
estimate averages each snapshot's time less its arrival, following early ones
five times faster than late ones, so a late snapshot barely pulls it back; the render time slews at most 10 % off
real time to follow it, and resets after a jump of 0.25 s. Lag compensation
rewinds to this time: each move carries it (revision 6), the server keeps 64
ticks of player origins, and while it runs that move the shooter's
`traceline` and `aim` meet the other players where its frame drew them, lerped
between ticks and at most 0.5 s back (`sv_antilag`, default 1,
`src/core/server/sv_antilag.ts`). Players keep their current solidity, and
monsters and projectiles aren't rewound. In the netplay A/B
(`tools/netplay/scenarios/antilag.js`: a shooter at 100 ms tracking a strafing
target with the shotgun, about 230 ms ping) every pellet hit with it on and
about a quarter with it off.
`cl_interp_ratio` 0, `cl_nolerp`, demos and a listen
host keep NetQuake's `CL_LerpPoint` between the last two messages. With
`cl_predict_players` 1 other players are extrapolated half their age instead, as `QW/client/cl_ents.c` `CL_LinkPlayers` does
(`CL_SetUpPlayerPrediction`, `cl_pred.ts`). Weapons, projectiles and the view
model aren't predicted, as in QW. Prediction is off on a listen host and for
dead players. There is no error smoothing and no error counter. Debug cvars:
`cl_nopred`, `pushlatency`, `cl_nolerp`, `cl_interp_ratio`.

**Servers and rooms.** `lobby/lobby_server.ts` (port 4433) spawns one Deno
process per room (`room_process_manager.ts`, ports from 4434, `MAX_ROOMS` 10),
each with scoped `--allow-net`; a room exits after 300 s idle. Rooms hold up to
16 players, 4 by default (`room_config.ts`). The lobby caps sessions (64, 8 per
IP), rooms (3 per IP) and creates (3 per IP and 10 in all per minute), and
Turnstile gates creation. Browser-hosted rooms are signalled by
`lobby/lobby_rtc.ts` and, in production, one Cloudflare Durable Object
(`lobby/worker`). The servers bind every address (`server/quic_listen.ts`);
there is no bind option. Game traffic has no rate limit beyond session and queue
caps.

**Headless and MCP.** `src/app/headless_host.ts` is one engine per process (its
header: `Host_Init` can't run twice), a loopback single-player host. No headless
client connects to a remote server, and no process holds a server and several
clients. `server/agent_mcp.ts` is stdio only. The Phase 8 runner (`tools/dev/`)
starts children with no network permission.

**Tests.** 33 files cover the transports (against fakes in
`tests/fake_{websocket,webtransport,webrtc}.js`), the lobby, Turnstile, `pmove`,
`cl_pred`, `PROTOCOL_ICARO` and the headless host. The nearest thing to a
multi-client test is the move-load test in `net_webtransport_test.js` (32 fake
clients, 100 ticks of moves). No test pairs a real server engine with a real client engine
over a remote transport, injects latency or loss, or measures prediction error.
No tool anywhere injects latency or loss.

## Gaps against the references

Ranked by what a player would notice. "Reference" is where the behaviour to
compare against lives.

| gap | what                                                                                                                                                                                                                                                                                                                                                                                                                                 | reference                                                                                                                                                                        | Icaro                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| G1  | **Input edges dropped.** The sequencer keeps only the newest of a run of unreliable packets, on the server's receive path too. The client sends about 3.6 moves per 20 Hz server tick and clears `in_impulse` and the button edges after each, so an impulse (weapon switch) or a short tap in any but the last move of a tick should be lost, even with no packet loss. NetQuake reads every datagram and keeps a non-zero impulse. **Confirmed** (9.5). **Fixed** (#615): a server no longer keeps only the newest move, and its read loop no longer stops at the first unreliable message. | `WinQuake/sv_user.c` `SV_ReadClientMessage`, `SV_ReadClientMove`; `QW/server/sv_user.c` `SV_ExecuteClientMessage` (three cmds a packet)                                          | `net_channel.ts:210,233`, `server/net_websocket_server.ts:562`, `cl_input.ts:571-584` |
| G3  | **Remote players step.** Extrapolated by QW's formula (but 9.5 found `msgtime` is the arrival time, not QW's send time), but QW servers send 50 to 77 packets a second; Icaro's dedicated server sends 20, so every other player steps on each snapshot. Their `buttons` (jump) aren't sent. **Confirmed** (9.5); not extrapolated above a short round trip. | `QW/client/cl_ents.c` `CL_LinkPlayers`; Ironwail `cl_main.c` `CL_LerpPoint` (entity lerp between messages) **Fixed** (#620): drawn one snapshot behind by default. **Fixed** (#793) against a 60 Hz room: other players are sent at the tick's time (`SV_PlayerTickOrigin`) and drawn at one render time (`cl_lerp.ts`). | `cl_pred.ts:619`, `cl_main.ts:1083`, `sv_main.ts:1923-1946`                           |
| G2  | **Server and client step differently.** The server moves the player by one 50 ms dt (with `setInterval` jitter); the client replays 13.9 ms moves. Friction and gravity depend on dt, so a residual remains after every ack, and a listen host ticks at 72 Hz. QW runs each cmd with its msec on both sides. **Confirmed** (9.5). | `QW/server/sv_user.c` `SV_RunCmd`; `QW/client/cl_pred.c` `CL_PredictUsercmd` **Fixed** (#622): the client replays in server frames against a slow server (`cl_pred.ts` `CL_PredictMove`). **Fixed** at the source (#788, revision 5): the server runs each move for its own msec (`sv_user.ts` `SV_RunCmd`), and the client replays move by move. | `game_server.ts:629,752`, `cl_input.ts:598`, `cl_pred.ts:1167`                        |
| G4  | **Inferred acks, no smoothing.** With no move sequence, the replay start is guessed from the transport ack and a latency average, the likeliest source of mispredictions under jitter. A correction snaps the view (`view.ts:499`); id's QW doesn't smooth either. **Symptom confirmed** (9.5); cause not isolated, snap unmeasured. | `QW/client/net_chan.c` (explicit sequences) **Fixed** (#623) for the drawn view: exact acks, and a correction decays instead of snapping. The error per acknowledged move at 72 Hz with jitter stays open: likely the server runs one frame a tick however many moves it read, and the client can't tell which frame read a move. | `cl_pred.ts:451,492`, `src/core/client/view.ts:499`                                   |
| G5  | **No diagnostics.** No netgraph, loss or choke display, `showpackets` or `showdrop`; `net_stats` shows only message totals. **Confirmed** by reading (9.5). **Partly closed** (#616), for the client's inbound direction: a client that reads more slowly than the server sends still counts coalesced snapshots as lost (31 % at 15 fps against a 20 Hz room with no network loss); there is no choke display (there is no rate limit). | `QW/client/cl_parse.c` (packet loss), `QW/client/r_misc.c` and `gl_ngraph.c` `R_NetGraph`, `QW/client/net_chan.c` `showpackets`, `showdrop`; `WinQuake/net_dgrm.c` `NET_Stats_f` | `sbar.ts:1742`, `host_cmd.ts:1546`                                  |
| G9  | **No fake latency or loss.** Neither has id's QW nor QuakeSpasm nor Ironwail. The hooks are `PacketChannel` (`net_channel.ts:19`) and `NET_SendUnreliableMessage` / `NET_GetMessage`. **Closed** (#597). | none                                                                                                                                                                             | `net_main.ts`                                                                         |
| G10 | **No `rate` or bandwidth budget.** Choke is socket-buffer back-pressure, not QW's rate. WebSocket's "unreliable" lane is TCP. **Confirmed** by reading (9.5). | `QW/client/net_chan.c` `Netchan_CanPacket`, `svc_chokecount` **Fixed** (#624): QW's `rate` budget and choke count. WebSocket's "unreliable" lane is still TCP. | `server/net_websocket_server.ts:766,835`, `sv_main.ts:2062`                           |
| G11 | Brush-entity physents use snapshot origins, so lifts and doors may mispredict. **Confirmed** (9.5) on lifts; doors not measured. | `QW/client/cl_ents.c` `CL_SetSolidEntities` **Fixed** (#625) for brushes that move in a straight line. Turning brushes aren't predicted, a start or stop can't be seen ahead, and players and items riding a lift are still drawn at their snapshot positions. | `cl_pred.ts`                                                                          |
| G7  | `net_messagetimeout` is 300 s (QW 65 s); the ping echo in `clc_move` can be forged; moves have no flood limit. **Confirmed in part** by reading (9.5). | `QW/server/sv_main.c` **Fixed** (#624) in part: the timeout is 65 s and moves have a flood limit. The ping echo in `clc_move` can still be forged. | `net_main.ts:192`, `sv_user.ts:593`                                                   |
| G8  | No spectators. NetQuake has none; QW's are `cl_cam.c`. **Confirmed** by reading (9.5). | `QW/client/cl_cam.c`                                                                                                                                                             | none                                                                                  |
| G12 | Weapon fire and the view model aren't predicted. As in QW; not a gap. Not measured. | `QW/client/cl_pred.c`                                                                                                                                                            | `cl_pred.ts:1058`                                                                     |

**Matches the reference or deliberate, so leave alone:** delta packet entities
and PVS, the extrapolation formula, the 1400-byte datagram, `cl_nqpmove` (the
server is NetQuake), the move clock that bounds the msec on the wire (so a
client can't speed-hack), 16-bit move angles, fractional msec in
prediction, the `clc_stringcmd` allowlist, chat and name flood limits and
`SERVER_OK` filtering of `stuffcmd`. Neither QuakeSpasm nor Ironwail decouples
the server's tick; Ironwail's `host_netinterval` (the client's, 1/72) is ported
in `host.ts`.

## Audit findings still open

From `../audit/multiplayer-security.md` (S1 and S4 are done):

- **S2, a phone host dies when hidden.** Wake lock, Worker ticks and the host
  guard are in (#304, #307, #314, #321), measured on desktop Chrome only. No
  phone tried; battery and heat unmeasured.
- **S3, no permanent servers.** Open by decision ("not now" while on Cloudflare
  Free, `../audit/README.md`). Options priced in `../archive/always-on-hosting.md`.
- **S5, TURN credentials.** Done (#297, #302, #618) but for the audit's other
  recommendations (one credential per session, a Turnstile token on join, usage
  alerts) and a forged `Origin`, which still gets through.
- **S6, room-creation abuse.** The browser-hosted lobby is one Durable Object
  (`lobby/worker/src/worker.js:52`). It has a name filter and a
  `BLOCKED_HOSTS` kill switch (#609); sharding, report and ban are open.
- **S7, `?server=` and host-named files.** Partly done (#297, #610): a
  non-default `?server=` is confirmed, and the `sky` and MD5 mesh names are
  checked; the other names a server gives that are fetched are not.
- **S10, malformed input.** Fuzzed (9.16, #601): the server held, and the
  client's two `TypeError`s are fixed (#607). The lobby and RTC framing limits
  are not fuzzed.
- **Netcode under loss and latency** was never tested; the audit calls a
  netem-style test "the first thing to do". Nothing has run on a real network,
  NAT or CGNAT, iOS or Safari, a Wi-Fi to cellular switch, or a real phone; no
  run had more than one real remote client (`../audit/compat-runtime.md`). The
  guest drop after a `changelevel` download (#315) is unexplained.

Follow-ups left in merged PRs: prefix matching in `SV_ClientCommandAllowed`
(#294), mods that force team colours with `stuffcmd color` (#322), and those of
#302 and #297 above.

## Goals stated elsewhere

- `../vision.md`: peer-to-peer play where a phone starts a match and a friend
  joins by link, and a permanent lobby run by the project; joining native
  servers is not a goal. "Multiplayer that works really well" is priority 4 and
  mobile multiplayer priority 5. No player count or latency target.
- `../mobile-roadmap.md`: device checks for multiplayer (background for 10 s and
  5 min, Wi-Fi to cellular).
- `agent-interface.md`: server-only agent tiers would be a wallhack on public
  rooms, so gate them on `sv.active` or a host cvar; bots on the public lobby
  should say they are bots, and the maintainer decides whether to allow them.
- `agent-tools-design-2026-12.md`: the harness is Phase 9's first step (decision
  1). MCP over HTTP is for the play server (`agent_mcp.ts`) only, because it
  listens on the network; the dev server stays on stdio. Its security rules 2, 4
  and 5 constrain the harness: nothing the game or `game_server.ts` reaches
  imports `src/app/dev/`, writes need the process's own server with loopback
  clients only, and nothing listens on the network except Vite and the
  harness's own room, both on `127.0.0.1`.
- `../archive/always-on-hosting.md` (measured with `tools/room/room_bench.js`): about
  200 MB of memory for 4 players and 350 to 425 MB for 16; 1.3 to 7.3 KB/s down
  per player; a browser host with 7 joiners uploads 30 to 180 KB/s at 20 Hz.

## Baseline, 2026-12-04

**Tests.** The 33 multiplayer test files (`net_*`, `pmove*`, `cl_pred*`,
`lobby*`, `cloudflare_lobby*`, `server_*`, `listen_server`, `protocol_icaro`,
`headless_*`, `game_server*`, `dedicated_server*`, `menu_room*` and
`menu_server*`): 300 passed, 0 failed, 6 s.

**Bandwidth, loopback single player.** Through `deno task dev-run`, wrapping the
loopback driver's sends, walking forward for 720 tics (10 s). This is one
player, no remote players, with the server ticking every 1/72 s, so it is a
floor, not a multiplayer number; `../archive/always-on-hosting.md` has the room figures.

| map                | datagrams | mean B | p50 | p95 | max | reliable | up (moves, B) |
| ------------------ | --------- | ------ | --- | --- | --- | -------- | ------------- |
| librequake/lq_e1m2 | 720       | 58     | 55  | 62  | 164 | 0        | 718, 15078    |
| icaro/start        | 720       | 49     | 49  | 52  | 52  | 0        | 715, 15015    |

So about 4.1 KB/s down and 1.5 KB/s up (21 B a move) at 72 Hz. Prediction error
couldn't be measured: prediction is off on a loopback host, and no headless
client reaches a remote server, which is step 9.1.

The script as run (`deno task dev-run <file>`):

```js
// Loopback bandwidth: bytes the server sends one client per server frame.
export default async function ({ open }) {
  const out = {};
  for (const [base, map] of [["librequake", "lq_e1m2"], ["icaro", "start"]]) {
    const s = await open({ base });
    await s.map(map);
    await s.eval(async (load) => {
      const net = await load("src/core/net/net.ts");
      const loop = await load("src/core/net/net_loop.ts");
      const d = net.net_drivers[0];
      const g = globalThis;
      g.__bw = { rel: [], unrel: [], up: 0, upn: 0 };
      const wrap = (name, arr) => {
        const f = d[name];
        d[name] = (sock, data) => {
          if (loop.Loop_IsClientSocket(sock)) {
            g.__bw.up += data.cursize;
            g.__bw.upn++;
          } else arr.push(data.cursize);
          return f(sock, data);
        };
      };
      wrap("SendMessage", g.__bw.rel);
      wrap("SendUnreliableMessage", g.__bw.unrel);
    });
    await s.step(720, { buttons: "forward" });
    out[`${base}/${map}`] = await s.eval(() => {
      const b = globalThis.__bw;
      const u = b.unrel.slice().sort((x, y) => x - y);
      const sum = u.reduce((a, x) => a + x, 0);
      return {
        unreliable_msgs: u.length,
        unreliable_bytes: sum,
        mean: Math.round(sum / Math.max(1, u.length)),
        p50: u[Math.floor(u.length / 2)],
        p95: u[Math.floor(u.length * 0.95)],
        max: u[u.length - 1],
        reliable_msgs: b.rel.length,
        reliable_bytes: b.rel.reduce((a, x) => a + x, 0),
        up_msgs: b.upn,
        up_bytes: b.up,
      };
    });
    await s.close();
  }
  return out;
}
```

## First measurements for the harness

What step 9.5 measures before any fix is chosen (results:
`../netplay-baseline-2026-12.md`):

1. **G1:** weapon-switch impulses and jump taps sent at 72 Hz to a 20 Hz room,
   at 0 % and 5 % loss: how many reach the server.
2. **G2 and G4:** per acknowledged move, the distance between the predicted
   origin and the server's, as a histogram at 0, 50, 100 and 200 ms, with and
   without jitter and loss, at `sys_ticrate` 0.05 and 0.0139.
3. **G3:** how far a remote player moves on screen per snapshot, with today's
   extrapolation and with drawing one snapshot behind.
4. **Cost:** bytes per client per second each way and the room's CPU per tick,
   for 2, 4 and 8 clients on a deathmatch map, against
   `../archive/always-on-hosting.md`.

## Not checked

- Anything on a real network, NAT, phone, iOS or Safari.
- WebTransport and WebRTC end to end between two engines (only against fakes).
- Quakespasm-Spiked's and FTEQW's prediction, smoothing and fake-lag cvars; a
  step that wants their names or behaviour fetches them first.
- Whether G1, G2, G3, G4 and G11 show in play: found by reading, then measured
  headless (`../netplay-baseline-2026-12.md`); no one has play-tested them.
