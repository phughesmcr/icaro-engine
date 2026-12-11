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
| TURN relay, credential refresh, ICE restart and a usage cap | Icaro | done | #618, #643 |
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
| `showpackets`, `showdrop`, netgraph and packet loss | id | partial | #616 |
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
- TURN: no usage alerts and no Turnstile check on joining; a forged `Origin`
  gets through.
- The lobby's per-minute limits are approximate: the Durable Object's reset
  when it hibernates and Cloudflare's count per location. A WAF rule is an
  optional dashboard step.
- Of the file names a server sends that the client fetches, only map, sky and
  alias model names are known to be checked.
- The connect screen doesn't show which lobby host a join link uses.
  (unchecked)
- The lobby's and WebRTC's framing limits aren't fuzzed.
- No WebTransport, WebRTC or real network has been measured, and the
  [baseline's](../netplay-baseline-2026-12.md) gaps have not been play-tested.
  A phone-and-laptop check passed on 2026-12-05 without numbers. (unchecked)
- Not tried: a phone host with its tab hidden (measured on desktop Chrome
  only), Safari data channels, the TURN path in a live room, desktop WebRTC,
  and recent lobby changes on a deployed lobby. (unchecked)
- The stuffcmd allowlist and the guest limits haven't been tried in a live
  room. (unchecked)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| A lobby or relay server set | later | |
| The rest of the protocol design: game profiles and delta baselines (migration steps 4 to 6) | later | |

Steps 1 to 3 of [protocol-design](../design/protocol-design.md) are built
(#274, #278, #288); the hello already carries a profile id. The note ends with
open questions for the maintainer.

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
