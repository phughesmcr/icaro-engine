# Net

How messages are packed, sent and read, which protocols the client understands,
and demos as a file format. Rooms, connections between browsers, and prediction
are on [netplay](netplay.md).

Quake's network code (`net_*.c`) hides each kind of connection behind the same few
functions: `Loopback` for single player, `Datagram` for UDP and IPX, and serial
lines in DOS. On top runs one protocol, version 15: the server sends every client
a message a frame with everything it can see, and a demo is those messages saved to a
file. FitzQuake's protocol 666 and RMQ's 999 raised its limits, from 256 models and
256 sounds to 4,096 and 2,048 in QuakeSpasm today, which reads both. Quakespasm-Spiked added FTE's
extensions, which the two sides agree on when they connect.

Icaro keeps the layers but speaks only its own protocol on the wire, because only
Icaro clients and servers talk to each other. It reads the older ones from demos,
so that old recordings still play.

## In the code

- `src/net/`: `driver.ts` (send, receive, poll), `connect.ts` and `dial.ts`
  (connecting), `transports.ts` (which kinds of connection exist), `rooms.ts`
  (the lobby), `loopback.ts` and `message_port.ts` (single player, with the server
  on the page or in a Worker), `framing.ts` and `channel.ts` (the numbers on each
  packet), `msg_read.ts` and `msg_write.ts`, `diagnostics.ts` (`showpackets`,
  `showdrop`, loss) and `fake_link.ts` (a bad connection, for testing).
- The page's address (`?server=`, join links) is read and changed through
  `sys.ts`'s page hooks, and `listen` and `maxplayers` reach a server in a Worker
  through `netState.forwardToLocalServer` (`wire/host.ts` sets it), so `src/net`
  imports neither the page nor `src/host/`.
- `src/net/protocol/protocol_defs.ts`: every message number and flag.
- `src/net/protocol/packet_entities.ts`: `PacketEntities`, a snapshot of the
  entities one frame sends.
- `src/client/net/parse/`: reading the server's messages. `message.ts` is the
  loop and Icaro's own reader, `svc.ts` the handlers, `fte_dp.ts` FTE's and
  DarkPlaces' messages, `stufftext.ts` the commands a server sends and whether
  they are trusted.
- `src/client/net/fte.ts`: the entities of a demo with FTE's extensions.
- `src/client/demo/readers.ts`: the readers for protocols 15, 666 and 999.
- `src/client/net/demo.ts`: recording and playing demos.

## The wire format

`PROTOCOL_ICARO` is 1015. Every number and flag is in
`src/net/protocol/protocol_defs.ts`, with the history of its revisions.

### Two layers

| svc       | Layer  | Who writes it                   | Who defines it                  |
| --------- | ------ | ------------------------------- | ------------------------------- |
| 0 to 95   | Game   | QuakeC by hand, and the engine  | The game profile                |
| 96 to 127 | Engine | The engine only                 | The revision                    |
| 128 to 255 | Game | QuakeC by hand, and old demos   | NetQuake's and FitzQuake's fast updates, read only |

The game layer's numbers and payloads follow NetQuake, with the rerelease's 52
and 56 and FitzQuake's 37, 40 and 41, and Icaro's wider coordinates and model
and sound numbers. Engine messages 96 to 126 have no length, so a client must know
every one its revision sends. Clients' `clc` numbers split the same way.

The engine never sends a fast update, but Hipnotic's ending writes them by hand
as it moves each player to its camera: an entity's number and origin. The client
reads that form, with Icaro's coordinates, and refuses any other (`U_QC_CAMERA`,
`clParseQcCamera`).

### The hello

`svc_serverinfo` opens Icaro's stream:

```
byte    11            svc_serverinfo
long    1015          PROTOCOL_ICARO
byte    0             hello marker
short   revision      ICARO_REVISION, as in the transport handshake
string  game          the game profile id
long    csprogs_hash  Com_BlockChecksum of the server's csprogs.dat, 0 for none
long    csprogs_size  its size, 0 for none
byte    maxclients    from here on NetQuake's body: gametype, levelname,
                      and the model and sound lists
```

After the sound list the server stuffs Quakespasm-Spiked's
`//fullserverinfo "\key\value..."` line, the whole serverinfo, and later a
`//svi "key" "value"` line for each change; any other client's console reads them
as comments. The client keeps them as `cl.serverinfo` for `serverinfo` and CSQC's
`serverkey`, and never runs them, whoever sent them. A recording keeps them too.

Two deviations from QSS keep that line whole. The server's serverinfo holds 979
characters, not 8192, so `//fullserverinfo` is at most 999 bytes: a recording's
stuffed-text message is under 1000, the client's stuffed-text buffer holds 1023,
and `MSG_ReadString` 2047. A longer line jams the buffer for the rest of the level,
`reconnect` included, and past 2047 the client never signs on. Past the cap
`serverinfo` refuses the key with Info_SetKey's "length exceeds max". A value with
a quote or line break is refused (the key removed) and such a key is not set, as
either would end the line's quoted string early.

The revision is the whole contract: the hello lists no features and the client
doesn't reply. One hello goes to each client's own buffer, but the signon buffers
after it are built once a map and shared, so what they carry can't depend on the
client.

Network connections also check the revision before any game data, one byte after
`"ICARO"` in the transport hello and in the reply (`src/net/framing.ts`).
Loopback and demos have only the hello.

### The escape message

```
byte    127           svc_icaro_ext or clc_icaro_ext
short   id            0x0000 to 0x7fff the engine's, 0x8000 up the game profile's
short   length
byte    payload[length]
```

A client skips an id it doesn't know by its length, and whatever is left of a
payload longer than it reads, so an extension can grow at its end. The engine's
ids are `ICARO_EXT_*` in `protocol_defs.ts`. Ids 1 to 5 and 8 are free.

### Game profiles

A profile is everything about the wire that depends on the game, named by the
hello's `game`. The id names the message set, not the game directory: the mission
packs, mods and Icaro are all `quake`, and an id is never reused for another set.
A client without the profile refuses with "This client can't play <game>".

Today a profile is its temp entities and `svc_clientdata`: the client's half is
`ClientGame.protocol` (`tempEntities`, and `svcs`, the handlers it lays over the
engine's table), the server's is `GameModule.writeClientdata`
(`src/game-api/game_module.ts`), a delta from the base's client data (see
[Snapshot deltas](#snapshot-deltas)). A second game with its own wire would also
need its own stats, escape ids from 0x8000, and entity fields in the free `PE_*`
bit 23 and `PF_*` bits 27 to 30, which are a new revision. It might later also need its own movement rules for
prediction (`src/sim/pmove/pmove.ts`, movevars).

### Versioning rules

1. `1015` is the protocol family and never changes. An Icaro stream is `1015`
   followed by the `0` marker.
2. The revision covers everything: any change to a layout, an opcode, a flag bit,
   an escape id or a profile's table bumps `ICARO_REVISION`. Nothing is
   negotiated.
3. A server sends one revision and a client plays only that one, live or from a
   demo.
4. A new bit on an unframed path (`PE_*`, `PF_*`, `SU_*`, sound flags, opcodes 96
   to 126) can only be read by a client that knows it. A bit in a flag byte that
   is sent only when one of its bits is set (`PE_EXTEND2`, `PF_EXTEND`,
   `PF_EXTEND2`) adds a
   field without lengthening every message.
5. An unknown escape id is skipped by its length.
6. A bit or an id isn't reused for another meaning within a revision. A retired
   one stays reserved until the next revision, which can free it.
7. When a flag word is full, its top bit says another byte follows.
8. A refusal says which side is older: the transport handshake and the hello both
   carry the revision.
9. A wire change updates the server, the client and the tests in one PR, and
   says so in `protocol_defs.ts`'s history.
10. Under Icaro `svc_version` must name `1015`; it can't change the revision or
    profile. The 15, 666 and 999 readers keep their engines' behaviour.

### Client dispatch

`clParseServerInfo` reads the protocol number and picks a reader: how coordinates
and angles are read, and a table of 256 handlers, so that reading a message is one
lookup. Protocols 15, 666 and 999 come only from demos, and follow Ironwail. The
rerelease's messages that Ironwail has no case for end the demo, as there.

### Snapshot deltas

Since revision 21 a datagram's players and client data are deltas, as its packet
entities are (QW `SV_EmitPacketEntities`). Its `svc_serversequence` is
`byte 99, long sequence, byte age`: everything after it is a change from the
snapshot `age` sequences before, the last one the client acknowledged with
`clc_delta` (`svSnapshotBaseAge`, `src/server/entity_delta.ts`). An age of 0 is a
full snapshot: no acknowledgement, a new level, a reconnect, or a base 63 or more
snapshots old (the ring holds 64). `svc_deltapacketentities` keeps its own `from`
byte, which the client checks against the age.

- Both ends keep what each snapshot sent, in wire form: `ClientFrame.players`
  and `.clientdata` (`src/server/state.ts`), `EntityFrame.players` and
  `.clientdata` (`src/client/predict/prediction.ts`), laid out by
  `src/net/protocol/snapshot_state.ts` (24 fields a player and a mask of the
  players present; the `quake` profile's 20 client data fields). A delta is
  read against the base's record, never against `cl`, so a value that changed
  in a snapshot the server hasn't seen acknowledged, and changed back, stays
  right.
- A player not in the base (out of sight, not yet in the game, or left out by an
  overflow) is sent from the default: zeros, the player model, the default
  alpha and scale. Only the players written go in the record.
- `PF_*` delta bits mean "changed": the origin, frame, command, velocity, weapon
  frame, effects, model, skin, alpha, scale, think moment, particle effects and
  `colormod`.
  Value bits are the state in every message: `PF_MSEC`, `PF_DEAD`, `PF_GIB`,
  `PF_FLY`, `PF_NOCLIP`, `PF_NOPREDICT`, `PF_TELEPORT`. `PF_SIZE` (bit 27) is a delta bit: the player's box as six floats, mins then maxs, sent only when it isn't the standard one. `PF_COLORMOD` (bit 26) comes before it. Bits 28 to 30 are free. The usercmd is a delta
  from the base's. Fields follow in bit order, and `PF_EXTEND` and `PF_EXTEND2`
  add the bytes of bits 16 to 23 and 24 to 31.
- `svc_clientdata` (15) stays the profile's message. The `quake` profile keeps
  FitzQuake's `SU_*` names, but each field's bit means "changed": `SU_HEALTH`
  (bit 8), `SU_AMMO` to `SU_CELLS` and `SU_ACTIVEWEAPON` (16 to 21) and
  `SU_ICARO_WEAPONALPHA` (22) give the fields id always sent bits of their own.
  `SU_ONGROUND` and `SU_INWATER` are values. Counts, armour, the weapon frame and
  the weapon model are shorts. `GameModule.writeClientdata(ent, msg, from, to)`
  diffs against `from` (null: the profile's defaults) and writes what it sent to
  `to`; the engine keeps `clientdataFields` values a snapshot.
- A base the client hasn't got (lost, flushed, or its slot reused) is refused:
  the snapshot is read into scratch, none of it is applied, the packet entities
  are flushed, and the next `clc_move` asks for a full snapshot. Until then the
  players of the last accepted snapshot stay where they were, present and solid
  to prediction. A `svc_deltapacketentities` whose `from` byte disagrees with
  the age, which only a broken server sends, is found after the players and
  client data are applied, so only its packet entities are flushed.
- The spawn's reliable `svc_clientdata` has no `svc_serversequence`. It is read
  from the defaults and is never a base.
- Recordings stay protocol 999. `record.ts` writes from what the client parsed,
  so a delta records as a full message would, and it skips a refused snapshot,
  which is marked invalid. The 15, 666 and 999 readers keep FitzQuake's and
  QuakeWorld's bit meanings.

Deliberate deviations: Quakespasm-Spiked and FTEQW send players as entities and
the stats on change, from the last state sent, resending what a lost frame
carried (`SVFTE_DroppedFrame`, `SV_CSQC_DroppedPacket`). Icaro keeps
`svc_playerinfo`, which prediction and antilag are built on, keeps
`svc_clientdata` as the profile's, and repeats a change until it is
acknowledged. Those engines also ask for a full snapshot when `record` starts;
Icaro's recorder needs none.

Measured on 21 December 2026 (`lqdm1`, 2 and 4 players, 100 ms each way, with
and without `loss`, 3 runs): bytes down per player fell by 27 to 30% at both
20 and 72 Hz (4 players at 72 Hz: about 10.4 KB/s to 7.2), and prediction
error was unchanged (mean 0.01 to 0.04 units, p95 at most 0.1).

## Features

Pausing a demo, and its speed and rewind, are on [client](client.md).

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Protocol 15 demos | id | done | with FitzQuake's and Nehahra's messages too; Nehahra's pictures aren't drawn |
| Protocol 666 and 999 demos | QS, IW | done | |
| Demos with FTE extensions, Quakespasm-Spiked's default | QSS | done | one with an extension Icaro can't read is refused |
| Nehahra's, FTE's and DarkPlaces' temporary entities | QSS | done | |
| DarkPlaces' particle messages (60 to 62) | QSS, DP | done | |
| FitzQuake's fog, skybox and `bf` messages and Nehahra's pictures, sent by a mod in play | QS, QSS | done | Nehahra's pictures (35 and 36) are read and not drawn |
| Agreeing on FTE extensions with a server (`cmd pext`, `cl_nopext`) | QSS | missing | Icaro's own protocol has client QuakeC's entities and messages built in |
| Demos in protocols BJP3 and DP7 | QSS | not planned | refused; they don't serve link-shared multiplayer web games (owner, 21 December 2026) |
| Demos with `PEXT_CHUNKEDDOWNLOADS`, `PEXT_SHOWPIC` or `PEXT_CUSTOMTEMPEFFECTS` | FTE | missing | refused, as in Quakespasm-Spiked |
| Recording demos in protocol 999 (`record`, `src/client/net/record.ts`) | QS, IW | done | built from what the client parsed; other engines should play them, but none has been tried (see Open issues) |
| QuakeWorld's packets and demos | QW | not planned | its packet format; its ideas are in Icaro's own protocol ([netplay](netplay.md)), and its limit on how fast a client is sent data is ported |

## Open issues

- Recordings are protocol 999, written for QuakeSpasm and Ironwail, but nobody has
  played one in either yet; the tests read them with a reader written from
  QuakeSpasm's source, not with the engines. (unchecked)
  [demo-recording](../design/demo-recording.md) is the design. What a recording
  leaves out: effect bits above the eighth, Icaro's own entity fields
  (particle effects and trails, a static's emit effect, think moments and pusher
  stops; scale is kept), messages other engines stop at, and a game of more than 16 players (`record` refuses it, as a dedicated room can have 24). Stats from 32 up
  and float and string stats go as `//st` and `//sts` comment lines, which
  Icaro's reader applies. An old 1015 recording is refused with a message.
- The tests play one recorded demo to its end, a protocol 999 one from
  Quakespasm-Spiked, and read the messages of two of LibreQuake's (15 and 999). No
  recorded 666 demo has been tried, nor one that scales entities. (unchecked)
- In a browser, `playdemo` can't open a loose `.dem` that has yet to be fetched: it
  says "couldn't open". Demos in paks play, and so does one recorded in the
  browser, after a reload too (21 December 2026).
- `connect.ts` has been compared with only part of FTEQW's connecting code.

## Decisions

- Revision 24 sends an entity's attachment (`setattachment`, `.tag_entity` and
  `.tag_index`) as `PE_TAGINFO` (bit 22): an entity number (a short) and the
  index (a byte), as Quakespasm-Spiked's `UF_TAGINFO`. The server doesn't move
  the child: its origin and angles are an offset, and the client places it
  (`clAttachEntities`) after the parent's own interpolation and, for the local
  player, prediction, so it can't lag or smear at a teleport. Players are not
  sent attached to anything (no `PF_*` bit). The server tests the PVS of the
  top of the chain, which it climbs ten steps at most, where Quakespasm-Spiked's
  climb has no limit and hangs on a loop. The client takes the tag from the
  snapshot the drawn origin comes from, and doesn't lerp across a change of it.
  Protocol 999 recordings leave attached entities out.

- Revision 23 sends an entity's `.colormod` (Quakespasm-Spiked's tint) as `PE_COLORMOD`
  (bit 21) and `PF_COLORMOD` (bit 26): three bytes, value * 32, red first. The
  untinted state is 0 0 0, not Quakespasm-Spiked's 32 32 32, so an entity with no
  tint costs nothing. Protocol 999 demos carry no tint, so a recorded demo plays
  untinted.

- Revision 22 sends what Icaro's own protocol had no reason to round: entity
  coordinates are floats, angles (entities, `svc_setangle`, the teleport turn)
  are 16 bits, effects are a long, the active weapon is the whole `.weapon` and
  `svc_icaro_stopsound` (105, what `stopsound()` sends) is a short entity and a byte channel, as `svc_sound` can start them; `svc_stopsound` keeps NetQuake's packed short for the progs that write it.
- Revision 25 sends a player's box exactly, as `PF_SIZE`, so the client can predict a player of any size; `PS_FIELDS` is 31 (`PS_COLORMOD` is slot 24, the box takes slots 25 to 30) and `_movevars` has a 17th argument, `programmove`.
- Revision 26 raises the player limit to 24: `svc_playerinfo` slots go up to 23, which a client built for 16 can't predict itself in.
- Revision 27 reads the fast update Hipnotic's ending writes, which an older client refuses.
- Revision 21's deltas keep velocity in `svc_clientdata`, keep the `from` byte of
  `svc_deltapacketentities`, send `PF_*`'s extension byte while a rare value bit
  is set, and keep float origins (owner, 21 December 2026).

- Playing on other engines' servers isn't a goal. A server that names any
  protocol but Icaro's is refused. `sv_protocol` takes QuakeSpasm's values and
  changes nothing.
- No message says a client's command has run, and `svc_moveack` can't: over
  WebRTC moves and snapshots are unordered with the reliable channel. The
  [agent](agent.md)'s `cmd` asks the server its `rate` behind the command
  instead, which needs no new message (owner, 21 December 2026).
- `net_messagetimeout` is 65 seconds, as in QuakeWorld; id and QuakeSpasm wait
  300.
