# Recording demos that play in other engines

Accepted on 17 December 2026. Step 1 is built (`src/client/net/record.ts`). Status and open work: [net](../wiki/net.md).

Icaro saves the messages it receives, so a recording is in its own protocol,
1015. No other engine reads that, and Icaro itself refuses the recording after the
next change of `ICARO_REVISION`. This design records in protocol 999 instead.
Connections stay on 1015, and servers never send 999.

Engine facts below were read in QuakeSpasm at `13f16f2` and Ironwail at `d5979e2`.

## Decisions

1. **Recordings play in QuakeSpasm and Ironwail**: plain 999, with nothing either
   would stop at. Adding the FTE extensions, as Quakespasm-Spiked records, would
   keep more but play in neither.
2. **A recording may lose what 999 can't carry** (see [What is lost](#what-is-lost)).
   There is no second format and no setting.
3. **Larger files are acceptable.** 1015 sends changes since an earlier snapshot;
   999 writes every visible entity every time. An entity that moves takes about 15
   to 25 bytes, so 50 of them at 60 snapshots a second make 45 to 75 KB a second,
   or 27 to 45 MB for ten minutes (arithmetic, not a measurement).

## Format

- `svc_serverinfo` names protocol 999 with the flags `PRFL_INT32COORD` and
  `PRFL_SHORTANGLE`, which both engines use for their own 999 servers.
- 999's coordinates are 32-bit in 1/16 units. Icaro's are floats, so each is
  rounded to the nearest 1/16. Its angles are shorts already, as 999's.
- The active weapon is a byte in 999 (a bit number in a mission pack); a value
  that doesn't fit is sent again whole in `svc_updatestat`, as Ironwail's server
  does. `svc_stopsound` goes as 999's entity and channel in one short; one that
  doesn't fit is left out.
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
| The view's player without a model, as at an intermission | the same, with the camera's angles, twice in a message, as id's client places the first alone only once |
| `svc_clientdata` | the parsed values, in FitzQuake's layout (`SU_WEAPON2` for a model above 255, `SU_ARMOR2` to `SU_CELLS2` for a count above 255, stopping at 65535) |
| Scale, alpha and lerp finish | `U_SCALE`, `U_ALPHA` and `U_LERPFINISH` |
| Other messages that both protocols have | their own bytes, with the coordinates converted to 1/16 units |

For the last row the reader notes where each coordinate began while it parses, so
the recorder needs no second parser. `svc_setangle`'s angles are shorts
already and are copied unchanged.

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
  out. Nothing is mapped to the nearest id's one (`TEFTE_GUNSHOT_COUNT` is not).
- **`record` in the middle of a game.** The signon is kept in 999 as it arrives, in
  place of today's copy of the 1015 messages. Then come names, frags, colours,
  light styles, stats and the view as now, and fog and skybox, which today's
  recording loses. The parsed snapshot is already whole, so the request for a full
  update (`cls.demowaiting`) is gone. Fog and the sky are the last ones the client
  saw, written first. The signon is kept only while `cls.signon` is below 2.

## What is lost

- Named particle effects, weather and the other DarkPlaces and FTE effects.
- Entities and events that a client program (`csprogs.dat`) draws itself.
- The moves in `svc_playerinfo`: playback already doesn't predict.
- Smooth movement of a view whose player has no model: it steps once a snapshot.
- Nehahra's pictures, which Icaro doesn't draw either.
- Effect bits above the eighth, and `EF_ADDITIVE`: effects are one byte in 999,
  so the higher bits are cut (`effects & 255`), and bit 32 means the rerelease's
  pent light there. Icaro's trails and emitters go too.
- Entities numbered 8192 and up, which QuakeSpasm's default `max_edicts` can't hold.
- Stufftext other than whole lines of allowed statements. A line is split at
  each `;` outside quotes, as `Cbuf_Execute` does, and kept only if every
  statement is `//st`, `//sts` or `//v_water` (comments Icaro reads) or one of
  `bf`, `v_cshift`, `fog`, `sky`, `r_skyfog`, `sizeup`, `sizedown`, `-forward`,
  `-strafe`, `-attack`: what Icaro lets a server run (`SERVER_OK`) and both
  engines have. A recording that ran a server's other commands could do harm
  when played.
- Sounds for an entity from 8192 up or a sound from 2048 up, local sounds with
  an index of 0 or past the sound list, and static entities past 4096, which
  both engines stop at.
- Messages that both engines read but Icaro's recorder doesn't write (anything
  not in `REC_WRITES`).

Float and string stats survive, so Run's HUD still has its numbers: its QuakeC
sends them with `clientstat`.

## Verification

- `tests/client/net/record_test.ts` feeds the client messages, records them and
  reads the result with a decoder written from QuakeSpasm's `CL_ParseUpdate`, with
  entities, players, `svc_clientdata`, temporary entities, a mid-game start and a
  level change. `apps/headless/tests/headless_record_test.js` records a real game
  and plays it back in Icaro.
- A test runs each recorded message through a list of the messages QuakeSpasm and
  Ironwail know.
- Those show only that Icaro agrees with itself. Before this is called done,
  someone plays a recording of a Quake map in QuakeSpasm and in Ironwail, one of
  them started in the middle of a game.

## Build order

1. The writer and its tests, with `record` switched to it. The 1015 recording and
   the playing of 1015 demos are deleted in the same PR.
2. The check in the other engines, then the wiki; this document is deleted.
