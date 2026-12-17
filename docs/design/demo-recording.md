# Recording demos that play in other engines

Proposed, not built. Status and open work: [net](../wiki/net.md).

Icaro saves the messages it receives, so a recording is in its own protocol,
1015. No other engine reads that, and Icaro itself refuses the recording after the
next change of `ICARO_REVISION`. This design records in protocol 999 instead.
Connections stay on 1015, and servers never send 999.

Engine facts below were read in QuakeSpasm at `13f16f2` and Ironwail at `d5979e2`.

## Decisions for the user

1. **Which engines must play it?** Recommended: QuakeSpasm and Ironwail, with
   plain 999 and nothing either would stop at. Adding the FTE extensions, as
   Quakespasm-Spiked records, would keep more but play in neither.
2. **May a recording lose what 999 can't carry?** Recommended: yes. See
   [What is lost](#what-is-lost). The alternative is a second format or a setting,
   which keeps the problem that a revision ends old recordings.
3. **Are larger files acceptable?** Recommended: yes. 1015 sends changes since an
   earlier snapshot; 999 writes every visible entity every time. An entity that
   moves takes about 15 to 25 bytes, so 50 of them at 60 snapshots a second make
   45 to 75 KB a second, or 27 to 45 MB for ten minutes (arithmetic, not a
   measurement). If that is too much, record every second or third snapshot.

## Format

- `svc_serverinfo` names protocol 999 with the flags `PRFL_INT32COORD` and
  `PRFL_SHORTANGLE`, which both engines use for their own 999 servers.
- 999's coordinates are 32-bit in 1/16 units. Icaro's are in 1/8, so each is
  doubled, with no loss. Its byte angles widen to shorts.
- The file is id's: the CD track line, then a length, the view angles and the
  bytes of each message.

## Where the bytes come from

The recorder writes from what the client has parsed, not from a copy of the
packet. The entity messages of 1015 can then change without changing recordings.

| Part | Written from |
| ---- | ------------ |
| Serverinfo, baselines, static entities and sounds | the parsed signon |
| Entities | the parsed snapshot, against each entity's baseline, as `U_*` fast updates |
| Players | their `svc_playerinfo`, as entities 1 to `maxclients` |
| The local player | the origin the server sent, never the predicted one |
| `svc_clientdata` | the parsed values, in FitzQuake's layout (`SU_WEAPON2` for a model above 255) |
| Scale, alpha and lerp finish | `U_SCALE`, `U_ALPHA` and `U_LERPFINISH` |
| Other messages that both protocols have | their own bytes, with the coordinates doubled |

For the last row the reader notes where each coordinate began while it parses, so
the recorder needs no second parser. `svc_setangle`'s angles are
widened in the same way.

Only listed messages are written. Both engines stop with an error at a message they
don't know, so one that isn't on the list is left out.

## Limits and edge cases

- **A full message.** Both engines take up to 64,000 bytes. They read the next
  message only when the clock passes the last one's time, and hide an entity that
  the newest message doesn't name, so a snapshot can't be split over two. The
  recorder writes entities until the message is full and leaves out the rest, as
  id's server does.
- **Numbers the other engines refuse.** Stats above 31, light styles above 63 and
  more than 16 players. Stats go as the `//st` lines Icaro's server already
  stuffs, which other engines skip as comments. Higher light styles are left out.
  A game with more than 16 players can't be recorded; `record` says so.
- **Temporary entities.** id's, 0 to 13, are written. DarkPlaces' and FTE's are left
  out, or written as id's nearest where there is one (`TEFTE_GUNSHOT_COUNT`).
- **`record` in the middle of a game.** The signon is kept in 999 as it arrives, in
  place of today's copy of the 1015 messages. Then come names, frags, colours,
  light styles, stats and the view as now, and fog and skybox, which today's
  recording loses. The parsed snapshot is already whole, so the request for a full
  update (`cls.demowaiting`) can go.

## What is lost

- Named particle effects, weather and the other DarkPlaces and FTE effects.
- Entities and events that a client program (`csprogs.dat`) draws itself.
- The moves in `svc_playerinfo`: playback already doesn't predict.
- Nehahra's pictures, which Icaro doesn't draw either.

Float and string stats survive, so Run's HUD still has its numbers: its QuakeC
sends them with `clientstat`.

## Verification

- A test records a game, plays it through Icaro's 999 reader, and compares
  entities, players, stats and effects with the live client at the same times.
- A test runs each recorded message through a list of the messages QuakeSpasm and
  Ironwail know.
- Those show only that Icaro agrees with itself. Before this is called done,
  someone plays a recording of a Quake map in QuakeSpasm and in Ironwail, one of
  them started in the middle of a game.

## Build order

1. The signon and state writer, with its tests.
2. The per-frame writer, and `record` switched to it. The 1015 recording and the
   playing of 1015 demos are deleted in the same PR.
3. The check in the other engines, then the wiki; this document is deleted.
