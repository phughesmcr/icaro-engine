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
| Fake lag and loss, and a headless multi-client harness | Icaro | done | #597, #603 |

Spectators are on [client](client.md), the 16-player limit on
[server](server.md), and reconnecting from a phone on [mobile](mobile.md).

## Open issues

- Three results predate the 60 Hz tick (#790) and haven't been measured again:
  error per acknowledged move stayed over the threshold of step 9.11 in the
  [plan](../architecture-plan.md) (the step passed on the drawn view); lifts at
  speed 400 missed in 2 cells at 20 Hz, where the view can snap about 70 units
  as a lift starts; and the baseline's 30 to 90 unit error outliers were never
  explained.
- A client sees only its own packet loss. Loss toward the server, and other
  players' loss, need a protocol change.
- TURN usage alerts reach the maintainer only through the `ALERT_WEBHOOK_URL`
  webhook or the Worker's logs: Cloudflare has no TURN usage notification, and
  its budget alerts need a pay-as-you-go account. A host's credential refresh
  has no cap other than its room's life and the per-IP minting budget.
- With the server on the page (`host_serverworker 0`), the hidden-tab ticks
  don't run while the host is in WebXR, and a shown host stalled by real window
  occlusion hasn't been tried. (unchecked)
- A joiner that gives up or never says hello holds one of the host's 8
  handshaking slots for up to 25 s (#329), so a flood blocks new joiners.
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
