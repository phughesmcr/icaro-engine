# Netplay

Icaro's own multiplayer: `PROTOCOL_ICARO`, the browser transports, dedicated
and browser-hosted rooms, the lobby, and prediction against a remote server.
The Quake protocols and demos are on [net](net.md), the server's physics and
rules on [server](server.md).

## In the code

- `src/platform/browser/net/` (WebTransport, WebSocket, WebRTC) and
  `src/platform/net/` (framing and channels).
- `lobby/` (room listing and WebRTC signalling; `lobby/worker/` runs it on
  Cloudflare) and `server/` (dedicated rooms).
- `src/core/client/cl_pred.ts` and `cl_lerp.ts`;
  `src/core/server/sv_antilag.ts`.
- `tools/netplay/` (the harness); tests in `lobby/tests/`, `server/tests/` and
  `tests/net/`.

## References

Prediction follows QuakeWorld (`QW/client/pmove.c`, `cl_pred.c`). The
transports, rooms and lobby have no reference.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Dedicated rooms over WebTransport or WebSocket | Icaro | done | [server README](../../server/README.md) |
| Browser-hosted rooms over WebRTC, listed by a lobby | Icaro | done | [design](../design/browser-hosted-rooms.md) |
| A hosted room keeps running in a hidden tab | Icaro | partial | #304, #321 |
| TURN relay, credential refresh, ICE restart and a usage cap | Icaro | done | #618, #643, #1005 |
| Relay-only connections, so peers don't see each other's IP | Icaro | missing | |
| Lobby sharding, and reporting or banning a host | Icaro | missing | one Durable Object; a name filter and a blocked-hosts list (#609) |
| Joining stays connected while a map downloads | Icaro | done | #931 |
| Each move runs as it arrives, with its own length | id | done | #615, #788 |
| Numbered moves and exact acks | id | done | #623 |
| Prediction corrections decay instead of snapping | Icaro | done | #623 |
| Other players drawn between snapshots | id, IW | done | #620; `cl_predict_players 1` extrapolates, as QuakeWorld does |
| Lifts and doors predicted where they will be | Icaro | done | #625 |
| Lag compensation for hitscan (`sv_antilag`) | FTE | done | #797 |
| Per-client `rate`, choke and a move flood limit | id | done | #624 |
| `showpackets`, `showdrop`, netgraph and packet loss | id | done | #616, #1000; inbound only |
| Guests can't act as the host; name, chat and color floods are limited | Icaro | done | #294, #322 |
| Joiners that stall their handshake can't lock others out of a browser-hosted room | Icaro | done | #1002; past 8 the oldest is dropped, and a joiner with its channel open has 5 s to say hello |
| Fake lag and loss, and a headless multi-client harness | Icaro | done | #597, #603 |

Spectators are on [client](client.md), the 16-player limit on
[server](server.md), and reconnecting from a phone on [mobile](mobile.md).

## Open issues

- Prediction still has a few single-move outliers: 22 and 24 errors over 8
  units, the largest 27, in two runs of about 24,000 acknowledged moves at 20 Hz
  (`scenarios/baseline.js`: lqdm7, 8 clients, lag 0 and 100, clean and bad;
  measured 2026-12-11, with a p95 of 0.13 and at most 0.2 % over 4 units).
  - 13 of the 22 are a dead player (health 0 or below) in the map's lava:
    the client doesn't predict the dead, so the view isn't affected. They count
    as errors because the record is made as the death is parsed.
  - 9 are a player walking on the map's stairs (x -114 to 102, y 761 to 784),
    most a 16-unit step the server took and the client didn't. Not explained:
    other players' stale positions in the client's replay are part of it
    (without them there were 15), and the origin's rounding is not all of it
    (3 to 5 with the origin unrounded on the wire).

  The sticking against angled walls was the same rounding putting the client's
  replay in or against the wall; it now moves the origin clear before
  replaying (`pmUnroundOrigin`).

  Step 9.11's per-move threshold in the [plan](../architecture-plan.md) is met
  since #788: at lag 100 with jitter or the bad profile, p95 0.13 to 0.14 and
  at most 0.4 % over 4 units at 20, 60 and 72 Hz.
- Lifts and doors at speed 400 miss step 9.17's bar (mean at most 1 unit, p95
  at most 1.5) in every cell at 20 and 60 Hz and in three of four at 72 Hz.
  Mean / p95 per acknowledged move over 5 runs (`scenarios/movers.js`):

  | Tick | Lift, lag 0 | Lift, lag 100 | Door ahead, lag 0 | Door ahead, lag 100 |
  | --- | --- | --- | --- | --- |
  | 20 Hz | 3.38 / 20.0 | 1.94 / 5.5 | 2.56 / 11.9 | 2.20 / 13.3 |
  | 60 Hz | 1.26 / 5.7 | 1.42 / 5.5 | 0.65 / 5.2 | 0.85 / 6.0 |
  | 72 Hz | 0.84 / 1.8 | 0.76 / 1.54 | 0.72 / 2.2 | 0.65 / 1.48 |

  For the lift, #625 measured 2.24 / 20.5 and 0.27 / 0.57 at 20 Hz (lag 0 and
  100) and 0.64 / 4.1 and 0.51 / 1.06 at 72 Hz; 60 Hz is a first measurement.
  At 20 Hz and lag 100 the drawn view still snaps 70 units at the door (all 5
  runs); the lift's snap is gone (at most 9.8). The 20 Hz cells have only 36
  to 75 acks each. The cause is not established.
- A client sees only its own packet loss. Loss toward the server, and other
  players' loss, need a protocol change.
- TURN usage alerts reach the maintainer only through the `ALERT_WEBHOOK_URL`
  webhook or the Worker's logs: Cloudflare has no TURN usage notification, and
  its budget alerts need a pay-as-you-go account. A host's credential refresh
  has no cap other than its room's life and the per-IP minting budget.
- With the server on the page (`host_serverworker 0`), the hidden-tab ticks
  don't run while the host is in WebXR, and a shown host stalled by real window
  occlusion hasn't been tried. (unchecked)
- How often connections need TURN is unknown, the bandwidth figures are
  estimates, and the escape message's 4 extra bytes are unmeasured. (unchecked)
- Snapshots to joiners at the host's rate, up to 72 Hz, haven't been
  play-tested. (unchecked)
- Whether every single-player start path runs `maxplayers 1` hasn't been
  checked. (unchecked)
- The lobby's Workers rate-limit bindings are approximate (each Cloudflare
  location counts on its own); they are only a first filter in front of the
  Durable Object's stored limits. Its per-socket message limit resets when it
  hibernates, and a write past the Free plan's daily storage quota is kept only
  in memory. A WAF rule is an optional dashboard step.
- Of the file names a server sends that the client fetches, only map, sky and
  alias model names are known to be checked.
- The connect screen doesn't show which lobby host a join link uses.
  (unchecked)
- The lobby's and WebRTC's framing limits aren't fuzzed.
- No WebTransport, cellular or other real network than one Wi-Fi has been
  measured, and the [baseline's](../netplay-baseline-2026-12.md) gaps have not
  been play-tested. On that Wi-Fi a Galaxy S25 Ultra hosted and a laptop
  joined over WebRTC (19 ms, no loss, mean prediction error 0.05 units on the
  host and 0.02 on the guest;
  [browser-check-2026-12-11](../browser-check-2026-12-11.md)). (unchecked)
- Not tried: a phone host hidden for more than 20 s, behind a locked screen or
  on iOS (the S25 Ultra's room kept time for 20 s on its home screen), a host
  hidden in Firefox or Safari, Safari data channels, the TURN path in a live
  room, and recent lobby changes on a deployed lobby. (unchecked)
- Also not tried live: unreliable channels on iOS Safari, 64,000-byte messages
  and loss near the MTU, the Turnstile widget, a full room, and a host
  frame-loop failure (#314). (unchecked)
- The stuffcmd allowlist hasn't been tried in a live room, nor have the guest
  limits against `floodprot`, `say_team`, `tell` or a mod that forces `color`.
  (unchecked)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| A lobby or relay server set | later | |
| The rest of the protocol design: game profiles and delta baselines (migration steps 4 to 6) | later | |

Steps 1 to 3 of [protocol-design](../design/protocol-design.md) are built
(#274, #278, #288); the hello already carries a profile id.

Undecided: whether a client may answer the hello with the optional
capabilities it wants, whether Hexen II is passed through or translated and its
protocol 19 demos are read, whether to publish the protocol as a standalone
spec, whether to reclaim opcodes 128 to 255 (recommended: not now), whether a
demo should skip the rerelease's messages instead of ending on them, and
whether the netplay harness keeps adding lag at the socket instead of with
`net_fakelag`.

## Decisions

- `PROTOCOL_ICARO` is versioned (revision 8) with capability words. Client and
  server change together and only the current revision is read: no migration
  code before release, so older Icaro demos don't play (#915).
- Rooms are browser-hosted. A permanent set of Cloudflare servers is no longer
  a planned goal.
- Rooms are private by default; a public one is listed with its host's name.
- Joiners of a browser-hosted room have no fixed 20 Hz snapshot cap; `rate`
  and choke still apply.
- A remote server's `stuffcmd` is limited to an allowlist and nothing it sets
  is saved (#258, #348).
- A guest can't pause, gets cheats only with `sv_guestcheats 1`, and sees no
  other player's address in `status`.
- Weapon fire and the view model aren't predicted, as in QuakeWorld.

## Design notes

[browser-hosted-rooms](../design/browser-hosted-rooms.md): signalling, NAT
traversal and listen-server rules.
[multiplayer-design](../archive/multiplayer-design-2026-12.md): the gaps and
audit findings behind the netcode work.
[netplay-baseline](../netplay-baseline-2026-12.md): method and thresholds; the
harness is in [its README](../../tools/netplay/README.md).
[protocol-design](../design/protocol-design.md): the hello and versioning rules.
