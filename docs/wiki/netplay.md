# Netplay

Icaro's own multiplayer: `PROTOCOL_ICARO`, the transports, rooms
hosted in browsers, the lobby, and prediction against a remote server.
The Quake protocols and demos are on [net](net.md), the server's physics and
rules on [server](server.md).

## In the code

- `src/platform/browser/net/` (WebRTC, WebSocket) and
  `src/net/` (`framing.ts`, `channel.ts`, `driver.ts` (I/O and polling),
  `dial.ts`, `rooms.ts`, `transports.ts`).
- `apps/lobby/` (room listing and WebRTC signalling; `worker/` runs it on
  Cloudflare, `local_lobby.ts` on this machine, `lan.ts` on a local network)
  and `apps/room-server/` (one
  room without a browser).
- `src/client/predict/prediction.ts` and `lerp.ts`;
  `src/server/antilag.ts`.
- `tools/netplay/` (the harness); tests in `apps/lobby/tests/`, `apps/room-server/tests/` and
  `tests/sockets/`.

## References

Prediction follows QuakeWorld (`QW/client/pmove.c`, `cl_pred.c`), running
NetQuake's player movement (`WinQuake/sv_user.c`, `sv_phys.c`) as the server
does. The transports, rooms and lobby have no reference.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| A room without a browser, over a WebSocket, for the harness and for tournaments | Icaro | done | [server README](../../apps/room-server/README.md) |
| Browser-hosted rooms over WebRTC, listed by a lobby | Icaro | done | [design](../design/browser-hosted-rooms.md) |
| Rooms on a local network without the internet: `deno task lan` serves the page, LibreQuake and a lobby on one port | Icaro | done | [README](../../README.md#play-on-a-local-network), below |
| Invite friends: the room's link as a QR code, its code as text, and a row that shares or copies the link (`src/ui/menu/invite.ts`) | Icaro | done | opens when a room starts, and from the Multiplayer menu while in one; a plain `http://` page can only show the code; the link names the host's base (`?base=`), which a code typed into the launcher doesn't |
| A hosted room keeps running in a hidden tab | Icaro | partial | #304, #321, #896, #898; the server runs in a Worker by default, so a hidden desktop tab is done; a locked or frozen phone page still stops the room |
| The room host predicts its own movement as a joiner does | Icaro | done | #941 |
| A browser-hosted room holds up to 16 players (Max players in Start Game, 4 at first), and takes 15 joiners at once | Icaro | done | the host uploaded 5.4 Mbit/s with 15 busy guests ([design](../design/browser-hosted-rooms.md)); no real network or phone tested |
| Single player predicts its own movement as a room host does; only a lockstep step (`hostFrameStep`, agents) is in step and unpredicted | Icaro | done | stage 5 decision 2 |
| A single-player console or menu stands the prediction still, as it does the server (`clLocalServerStill`): the view no longer rises past a paused jump or rides a frozen lift on | Icaro | done | |
| TURN relay, credential refresh, ICE restart and a usage cap | Icaro | done | #618, #643, #1005 |
| Relay-only connections, so peers don't see each other's IP | Icaro | missing | |
| Lobby sharding, and reporting or banning a host | Icaro | missing | one Durable Object; a name filter and a blocked-hosts list (#609) |
| Joining stays connected while a map downloads | Icaro | done | #931 |
| A join to a room on other content (`?base=`) starts the page again on the room's, or says why it can't | Icaro | done | the host names its base to the lobby (`rtc_lobby.ts`), which a deployed lobby passes on once redeployed; only LibreQuake and Icaro's base are switched to. A host's mod isn't named: the join stops if a model is missing or the map has other submodels |
| A level change while a client is joining restarts its join: the server holds the new serverinfo until the client's last `prespawn`, `spawn` or `begin` is in | Icaro | done | QuakeWorld puts `spawncount` in those commands instead (`src/server/signon.ts` `svStartSignon`) |
| Each move runs as it arrives, with its own length | id | done | #615, #788 |
| Numbered moves and exact acks | id | done | #623 |
| Prediction corrections decay instead of snapping | Icaro | done | #623 |
| Other players drawn between snapshots | id, IW | done | #620; `cl_predict_players 1` extrapolates, as QuakeWorld does |
| Lifts and doors predicted where they will be | Icaro | done | #625 |
| A lift or door stops in prediction where the server stops it (`ICARO_EXT_PUSHSTOP`), not 1 to 2 units past its top | Icaro | done | pusher-stop PR; QW predicts against the pusher where the snapshot has it, Icaro extrapolates to the time the server says it stops; a pusher whose think keeps it moving (a rerelease `func_bob`) isn't capped |
| The server moves walking players by pmove and prediction follows what it sends (`PF_NOPREDICT`); `cl_nqpmove` is retired, still registered and inert | QW, QSS | done | #1258 |
| A progs with `SV_RunClientCommand` is predicted (its walk in the standard hull), as FTEQW and Quakespasm-Spiked; one with only `SV_PlayerPhysics` is lerped | FTE, QSS | done | stage 5 PR 7 |
| Lag compensation for hitscan (`sv_antilag`) | FTE | done | #797 |
| The server and prediction run one copy of NetQuake's movement | Icaro | done | #1026, #1030; friction, acceleration, swimming, noclip and the punch angle (`src/sim/nq_move.ts`), and the traced moves (`SV_FlyMove`, `SV_WalkMove`, `SV_TryUnstick`, `ClipVelocity`; `src/sim/nq_phys.ts`), each side supplying its traces, impacts and ground flag. Prediction now runs only the fly and noclip arms: its walk arm, unused since #1258, is gone |
| Moves sent before a teleport turned with the view, so a high-ping player leaves it facing forward | MVDSV | done | #1023 |
| A client can't rewind shots further back than it draws other players (`cl_interp_ratio` at most 4) | Icaro | done | #1021 |
| Per-client `rate`, choke and a move flood limit | id | done | #624 |
| `showpackets`, `showdrop`, netgraph and packet loss | id | done | #616, #1000; inbound only |
| Guests can't act as the host; name, chat and color floods are limited | Icaro | done | #294, #322 |
| A player the server kicked, or whose game it ended, isn't reconnected; only a lost connection is | Icaro | done | the client reads what came before the close first (`clSendMove`); a host that closes its tab sends no goodbye, so its guests still retry until the lobby says the room has gone. A kicked player can choose to join again |
| Joiners that stall their handshake can't lock others out of a browser-hosted room | Icaro | done | #1002; past 8 the oldest is dropped, and a joiner with its channel open has 5 s to say hello |
| Fake lag and loss, and a headless multi-client harness | Icaro | done | #597, #603 |
| `reconnect` typed at the console joins the last server again | QSS | done | below |

Spectators are on [client](client.md), the 16-player limit on
[server](server.md), and reconnecting from a phone on [mobile](mobile.md).

`reconnect` typed outside a local game leaves the server and joins the last one
again, by the address the player gave (a server, a `?room=` or an `rtc:` room),
as Quakespasm-Spiked does; id's hangs. The player gets a fresh slot.

- It is the automatic reconnect's connect (`src/client/net/reconnect.ts`
  `clrReconnect`), with all its retries and the first one at once. During the
  automatic reconnect it skips the wait.
- While a connect is in flight it does nothing: a second one could take another
  slot.
- It works after a kick, a `disconnect` or a failed connect. The address is kept
  until the page goes or a local game starts; without one it only says so. Demo
  playback ignores it.
- Starting a local game (`map`, `load`, and the menus and saves that run them)
  ends the retries, also while the map is still being fetched or loaded
  (`clCancelReconnect`).
- The `reconnect` a remote server sends at a level change only waits for the
  level, on the same connection: a server can't make the client connect.

In a local game it is on [server](server.md).

`deno task lan` (`apps/lobby/lan.ts`) is for a network you trust.

- It serves `apps/web/dist/` and, from the data folder, only the files of the
  LibreQuake release, by name, and only to private network addresses. Its
  lobby takes connections only from its own page, and has no Turnstile or
  TURN. `deno task lobby` stays on `127.0.0.1`.
- It sends a bare address to `?base=librequake`, the content rooms run.
- It answers STUN on the same port over UDP. Without the internet a browser
  otherwise offers only a `.local` name, and a join fails where those don't
  resolve: a network that blocks multicast, or WebKit with Chromium.
- A plain `http://` page on a network address isn't a secure context. The
  browser then has no WebGPU (WebGL2 draws), AudioWorklet (no underwater
  filter, tracker music renders on the main thread, and audio queued by a
  client program is dropped), service worker, wake lock, clipboard write or
  motion sensors, and stores files in IndexedDB instead of OPFS. It has no
  `crypto.subtle` to check a download with either, so the launcher plays the
  LibreQuake the server has (`introLocalLibreQuake`).

## Open issues

- `deno task lan` has been played only between two Chromium browsers on one
  machine, through its network address. Not tried: two devices, a phone, Safari
  or Firefox.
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

  Step 9.11's per-move threshold is met
  since #788: at lag 100 with jitter or the bad profile, p95 0.13 to 0.14 and
  at most 0.4 % over 4 units at 20, 60 and 72 Hz.
- Lifts and doors at speed 400 miss step 9.17's bar (mean at most 1 unit, p95
  at most 1.5) at 20 and 60 Hz, and mostly at 72 Hz. Mean / p95 per
  acknowledged move over 15 runs (`scenarios/movers.js`, measured 2026-12-11;
  the door slides toward the player):

  | Tick | Lift, lag 0 | Lift, lag 100 | Door, lag 0 | Door, lag 100 |
  | --- | --- | --- | --- | --- |
  | 20 Hz | 3.52 / 20.0 | 2.01 / 5.31 | 2.58 / 11.1 | 2.10 / 6.21 |
  | 60 Hz | 1.10 / 5.76 | 1.25 / 5.83 | 0.72 / 5.39 | 0.67 / 4.60 |
  | 72 Hz | 0.74 / 1.33 | 0.92 / 5.55 | 0.69 / 1.97 | 0.63 / 1.56 |

  It began with #788 (the lift at 20 Hz, from the third acknowledged move:
  0.22 / 0.50 at lag 0 before it, 2.67 / 4.97 at it). The server now runs each
  move when it arrives but moves brushes, and the player riding one, only on
  its tick, while the client moves them by each command's length. The two
  differ by up to one command's travel (14 ms at 400 units a second is 5.6
  units), so the errors fall at 0 and a quarter of a tick's travel at 20 Hz,
  and about a tenth at 0.75 to 1 tick at 60 Hz, where a tick holds one command
  or two. A client can't fix that: which tick runs a move depends on when it
  arrives, which no message tells it, and estimating that from the acks is as
  noisy as the error (a client frame is 14 ms) and would step the rider by a
  whole tick's travel in the view. Moving brushes per move on the server would.
  The first two moves of a ride (a lift or door the client hasn't seen move
  yet) are off by a whole tick's travel, 20 units at 20 Hz.
- At 20 Hz and lag 100, the view used to snap about 70 units as a door or lift
  started (a round trip of the brush's speed, over the 64 the view smooths); a
  correction beside a moving brush is smoothed up to 128 now (#1007). In 15 runs
  of the door, 15 snapped before and none do; the largest correction drawn
  went from 71.7 to 11.7.
- At lag 200 the view corrections over 30 units (`scenarios/baseline.js`
  `move/lqdm7/(4|8)c/lag200/`, measured 2026-12-11: 280 in the runs, up to
  1257 drawn) are mostly not prediction faults. 112 are a respawn or teleport
  (wire velocity 0, 200 to 1257 units; the client can't know where a player
  lands) and snap, as they should. The other 168 (median 65, p90 273) are not
  classified: the replay spans 200 ms, so any server-side change the client
  didn't predict (a push, a fall, a wall slide) shows up in full. Some are two
  frames in a row of the same size and opposite sign (300 to 340 units, a
  player falling at 700 units a second below the map's floor): the replay lands
  on one side of something the server's move did not. That cause isn't found;
  it needs a recorded fall to replay. None had a dead player.
- The rerelease ctf's grapple sets its owner's velocity from QuakeC every
  0.1 s (up to 1000 units a second, `HookPull` in `quakec_ctf/hook.qc`), which
  the client's movement can't predict. When the hook latches, and again when
  it lets go, the view is corrected by about that speed times the round trip,
  measured 2026-12-11 on ctf1 (two clients on `127.0.0.1`, one hooking in four
  directions): up to 4 units at lag 0, 95 to 135 at lag 50 with jitter 10,
  and 70 to 230 at lag 100. Past 64 units the view snaps rather than decays.
  The per-move prediction error over the same windows stays small (p95 0.1
  to 0.15, at most 14). id's QuakeWorld has no grapple in `pmove.c`, and its
  `CL_PredictMove` (`QW/client/cl_pred.c`) only lerps between the last two
  predicted frames, with no decay of a correction, so its view snaps at each
  latch and release too.
  Hiding it would take an Icaro change (a larger smoothing limit for a
  velocity the server set) or predicting the hook, which no reference engine
  does. (unchecked in the browser)
- A walk that meets a wall's face exactly head-on while overlapping the
  wall's corner by 1/16 to 2 units stops dead, as QuakeWorld's pmove does
  (`PM_GroundMove` has no unstick). NetQuake's `SV_TryUnstick` nudged it 2
  units and walked on (`lq_e1m2` by door 12: `setpos 1599.5 1240 -8 0 270 0`,
  then `+forward`, stops at y 1200). Aimed two degrees or more off the
  face's normal, the walk slides along the face or past the corner (yaw 265
  to 275, measured 2026-12-15). A smaller overlap is freed by the still
  step's snap (`server.md`).
- A client sees only its own packet loss. Loss toward the server, and other
  players' loss, need a protocol change.
- TURN usage alerts reach the maintainer only through the `ALERT_WEBHOOK_URL`
  webhook or the Worker's logs: Cloudflare has no TURN usage notification, and
  its budget alerts need a pay-as-you-go account. A host's credential refresh
  has no cap other than its room's life and the per-IP minting budget.
- How often connections need TURN is unknown, the bandwidth figures are
  estimates, and the escape message's 4 extra bytes are unmeasured. (unchecked)
- Snapshots to joiners at the host's rate, up to 72 Hz, haven't been
  play-tested. (unchecked)
- The lobby's Workers rate-limit bindings are approximate (each Cloudflare
  location counts on its own); they are only a first filter in front of the
  Durable Object's stored limits. Its per-socket message limit resets when it
  hibernates, and a write past the Free plan's daily storage quota is kept only
  in memory. A WAF rule is an optional dashboard step.
- Of the file names a server sends that the client fetches, only map, sky and
  alias model names are known to be checked.
- Players behind one address can't fill a 16-player room at once: the lobby
  takes 10 joins a minute from an address (`joinsPerIpPerWindow`), and the rest
  go back to the menu. This hits a tournament on one network.
- The connect screen doesn't show which lobby host a join link uses.
  (unchecked)
- The lobby's and WebRTC's framing limits aren't fuzzed.
- No cellular or other real network than one Wi-Fi has been
  measured, and the [baseline's](../netplay-baseline-2026-12.md) gaps have not
  been play-tested. On that Wi-Fi a Galaxy S25 Ultra hosted and a laptop
  joined over WebRTC (19 ms, no loss, mean prediction error 0.05 units on the
  host and 0.02 on the guest) (unchecked)
- Not tried: a phone host hidden for more than 20 s, behind a locked screen or
  on iOS (the S25 Ultra's room kept time for 20 s on its home screen), a host
  hidden in Firefox or Safari, the TURN path in a live room, and recent lobby
  changes on a deployed lobby. (unchecked)
- WebKit's data channels work: it hosts and joins rooms (33 ms, no loss) when
  the other side offers a real local address. Between WebKit and Chromium on
  one machine, neither resolves the other's mDNS address, so the join fails
  with "Could not connect to the room". WebKit gathered no STUN address, so
  real Safari across networks may need TURN. Not tried with real Safari.
  (unchecked)
- Also not tried live: unreliable channels on iOS Safari, 64,000-byte messages
  and loss near the MTU, the Turnstile widget, a full room, and a host
  frame-loop failure (#314). (unchecked)
- The stuffcmd allowlist hasn't been tried in a live room, nor have the guest
  limits against `floodprot`, `say_team`, `tell` or a mod that forces `color`.
  (unchecked)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| A permanent lobby or relay server set | not planned | see Decisions: rooms are browser-hosted |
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

- `PROTOCOL_ICARO` is versioned (revision 9) with capability words. Client and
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
[netplay-baseline](../netplay-baseline-2026-12.md): method and thresholds; the
harness is in [its README](../../tools/netplay/README.md).
[protocol-design](../design/protocol-design.md): the hello and versioning rules.
