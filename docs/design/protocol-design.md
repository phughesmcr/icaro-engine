# Icaro protocol design

Built (migration steps 1 to 3; steps 4 to 6 are design only); status and open work: [netplay](../wiki/netplay.md). Full text with history: `git show fe7b366:docs/design/protocol-design.md`.

Reference sources were read at pinned commits. Their citations are
`repo/path:line` at these commits:

| Short name | Repository                    | Commit                                     |
| ---------- | ----------------------------- | ------------------------------------------ |
| `fteqw`    | `fte-team/fteqw`              | `f09ac7cccd2d713ddf881d3f1324703082c2cfe4` |
| `qss`      | `Shpoike/Quakespasm`          | `4c0c55f7830715cf8670f586c7be01ebce262d23` |
| `ironwail` | `andrei-drexler/ironwail`     | `3fa96fe3a2119b17c7be4f7b747ea3e7c3c455aa` |
| `dp`       | `DarkPlacesEngine/DarkPlaces` | `6d754e4372fea51fd97689231ecd2ebcbb4c9ad7` |

Icaro citations are `file:line` on `dev` at `bbcb183` (2026-11-26).

## Already decided

- Keep `PROTOCOL_ICARO` (1015, `src/net/protocol/protocol_defs.ts:48`) as the base.
- One number says what a stream carries: the revision. A client and a server meet at
  one revision, so the hello has no capability lists.
- Move Icaro's private svcs into a reserved range.
- The client dispatches per protocol, with readers for NetQuake 15, FitzQuake
  666 and RMQ 999 for other engines' demos. Servers never send 666 or 999.
- Only Icaro clients and servers talk to each other.

New requirement: the protocol must leave room for games that are not Quake, such
as Hexen II and custom Icaro games.

## Summary of the design

- The svc byte space splits into two layers.
  - **Game layer, 0 to 95.** Numbers and payloads belong to the game, because
    QuakeC writes them as raw bytes. Each game profile (Quake, later Hexen II)
    has its own table here, and a table may override a shared number.
  - **Engine layer, 96 to 127.** These are Icaro's own messages, the same for
    every game. 127 is a length-prefixed escape for extensions a client may skip.
  - **128 to 255** keep the NetQuake fast-update meaning in the 15, 666 and 999
    readers. Icaro's server never sends them.
- The hello is `svc_serverinfo` with `1015`, then a `0` byte where 1015 used to
  put `maxclients`. Then come a revision number, a game profile id and the
  server's `csprogs.dat` identity. An old client reads the 0 as `maxclients`
  and stops with "Bad maxclients (0)". A new client can tell a legacy 1015
  stream from a versioned one by the same byte.
- Features are not negotiated. A client plays one revision, and the revision
  fixes every layout, so signon buffers, which are shared by all clients and
  replayed from a server's stream, are the same for every client.
- Entities, players and statics carry their extension fields in the messages
  that already describe them: `PE_EXTEND2` and `PF_EXTEND` are the extend bits,
  and a field costs nothing while it keeps its value. Baselines may later move
  to a delta-from-null encoding, as FTE's `svcfte_spawnbaseline2` does, so new
  entity fields get baselines for free.
- The client parser becomes a table per (protocol, revision, game profile). 15,
  666 and 999 are tables for other engines' demos. 1015 has one table: the
  client reads only the server's revision.

## Design

### Two layers

| Layer  | svc range | Who writes it                    | Who defines it      |
| ------ | --------- | -------------------------------- | ------------------- |
| Game   | 0 to 95   | QuakeC by hand, and the engine   | The game profile    |
| Engine | 96 to 127 | The engine only                  | This document       |
| (none) | 128-255   | Fast updates in 15/666/999 demos | NetQuake, read-only |

- **Game layer.** Numbers and payloads follow the game. In the Quake profile
  they follow NetQuake, plus the KEX numbers that Icaro reads today (52, 56) and
  the Fitz numbers 37, 40 and 41, which every reader has. Icaro's wider fields
  still apply, as today: coordinates, model indexes and sound indexes.
  - A profile may give a shared number a different payload, as H2 does for
    `svc_intermission`.
  - The engine writes some game-layer messages itself: `svc_serverinfo`,
    `svc_clientdata`, `svc_sound`, `svc_temp_entity` relays. Their layout is
    part of the profile and the revision.
- **Engine layer.** Opcodes 96 to 126 are defined by a revision. A client must
  know every one it can receive, so they carry no length. 127 is the escape,
  which a client can skip by its length.
- **128 to 255.** Under 1015 these stay unassigned. The 15, 666 and 999 readers
  keep the fast-update meaning. Reclaiming them is an open question.

Clients send far less, and only Icaro servers read it, so the same split applies
to `clc`: 0 to 4 stay NetQuake's, and Icaro's own move to 96 to 127. `clc_delta`
5 doesn't collide with anything (it is QW's `clc_delta` in
`fteqw/engine/common/protocol.h:565`). It moves anyway so one rule covers both
directions.

### Number mapping

| Message                   | Old 1015   | Versioned 1015 | Note                                  |
| ------------------------- | ---------- | -------------- | ------------------------------------- |
| `svc_playerinfo`          | 42         | 96             | 42 is Fitz `svc_spawnbaseline2`       |
| `svc_packetentities`      | 47         | 97             | 47 is KEX `svc_updatesocial`          |
| `svc_deltapacketentities` | 48         | 98             | 48 is KEX `svc_updateplinfo`          |
| `svc_serversequence`      | 49         | 99             | 49 is KEX `svc_rawprint`              |
| `svc_icaro_baseline`      | (new)      | 100            | Delta-from-null baseline, planned     |
| `svc_icaro_static`        | (new)      | 101            | Delta-from-null static, planned       |
| `svc_moveack`             | (new)      | 102            | Revision 3: the newest move read      |
| `svc_chokecount`          | (new)      | 103            | Revision 4: snapshots held back       |
| `svc_icaro_teleport`      | (new)      | 104            | Revisions 9, 19: turns of the view; a set's as Euler deltas, a portal crossing's as a rotation |
| (reserved)                |            | 105 to 126     | Allocated here, one row per message   |
| `svc_icaro_ext`           | (new)      | 127            | Length-prefixed escape                |
| `svc_achievement`         | 52         | 52             | Quake profile, KEX number             |
| `svc_localsound`          | 56         | 56             | Quake profile, KEX number             |
| `svcdp_csqcentities`      | 58         | 58             | Quake profile, revision 11, sized     |
| `clcfte_qcrequest`        | 81         | 81             | Quake profile, revision 11            |
| `clc_delta`               | 5          | 96             | `clc` 96 to 127 are Icaro's           |
| `clc_icaro_ext`           | (new)      | 127            | Client escape, same layout as the svc |

### The hello

`svc_serverinfo` (11), under the versioned protocol:

```
byte    11            svc_serverinfo
long    1015          PROTOCOL_ICARO
byte    0             hello marker (legacy 1015 sent maxclients >= 1 here)
short   revision      `ICARO_REVISION`, the same number as the transport handshake carries
string  game          game profile id: "quake"; later "hexen2"
long    csprogs_hash  the server's csprogs.dat, Com_BlockChecksum (MD4 folded to 32 bits), 0 for none
long    csprogs_size  its size in bytes, 0 for none
byte    maxclients    from here on, the body as in 1015 today
byte    gametype
string  levelname
string  models[]...   then a 0 byte
string  sounds[]...   then a 0 byte
```

- **Old clients.** They read the 0 as `maxclients` and stop with "Bad maxclients
  (0) from server" (`src/client/net/parse/message.ts`). That is a clean
  failure, not a misparse. Over the network they never get that far, because
  the transport handshake carries the revision too (see Transports).
- **Legacy demos.** The client refuses a stream with no
  hello, or of another revision. Icaro no longer records 1015 demos (recordings
  are protocol 999, see [demo-recording](demo-recording.md)), and `playdemo` of
  a 1015 one says it is an old Icaro recording.
- **Game id.** The id names the message set, not the game directory. `rogue`,
  `hipnotic`, `mg1` and the other mods all use `"quake"`. A profile id is never
  reused for a different set.
- **The revision is the whole contract.** The hello lists no features, and the
  client doesn't reply. A client that reads another revision refuses with a
  message that says which side is older.

### Revisions

What each revision changed. A change to a layout, an opcode, an entity, player
or clientdata bit or an escape id is a new revision, whatever its size.

- **Revision 2 has revision 1's layout.** Its `svc_playerinfo` usercmd also
  carries the jump button (`CM_BUTTONS`, bit 2), set while a held button can
  still act (not yet used on the ground, or swimming).
- **Revision 3 numbers the moves.** `clc_move` ends with a `short`, the low 16
  bits of the move's sequence, and `svc_moveack` (102, `short`) names the newest
  one the server has read, before `svc_clientdata` (reference:
  `QW/client/net_chan.c`). The server reads the field from every move. The
  client sends it and takes the acknowledgement from `svc_moveack`.
- **Revision 4 counts choke.** `svc_chokecount` (103, `byte`) says how many
  snapshots the server held back for this client since the last one it sent,
  for its byte budget or a backed-up transport (reference:
  `QW/server/sv_send.c`; QuakeWorld's number, 42, is FitzQuake's
  `svc_spawnbaseline2`). It comes before `svc_clientdata` and is never sent on
  loopback. The
  `rate` client command that sets the budget is a `clc_stringcmd` like `color`;
  the client sends it only to an Icaro server.
- **Revision 5 gives moves their length.** `clc_move` is the ping time
  (`float`), a count (`byte`, 1 to 3) and that many moves, oldest first: the
  move's sequence (`short`), its length in milliseconds (`float`), the angles
  (three angle16), forward, side and up (`short`s), buttons and impulse
  (`byte`s). The client repeats its last moves, so a lost packet loses none,
  and the server runs each move it hasn't run, for its own length, as it reads
  it (reference: `QW/server/sv_user.c` `SV_ExecuteClientMessage`,
  `SV_RunCmd`), with NetQuake's player physics. It cuts a move to what its own
  clock allows and moves a client that has fallen 0.25 s behind itself.
- **Revision 6 gives moves their view time.** Each move in a `clc_move` ends
  with a `float`: the server time its frame drew the other players at
  (`clLerpTime`), or -1 for none. The server rewinds the other players to it,
  at most 0.5 s back, for that move's hitscan traces (`sv_antilag`,
  `src/server/antilag.ts`), so a modified client can pick its rewind
  within that window.
- **Revision 7 gives three signon messages back id's layout.**
  `svc_spawnbaseline`, `svc_spawnstatic` and `svc_spawnstaticsound` are read as
  id's (with Icaro's 32-bit coordinates), and the server sends its own
  as `svc_spawnbaseline2`, `svc_spawnstatic2` and `svc_spawnstaticsound2` (42
  to 44), always with `B_LARGEMODEL`, `B_LARGEFRAME` and `B_ALPHA`, as
  QuakeSpasm's new numbers do.
- **Revision 8 adds particle effects.** `svcdp_precache` (54) numbers an effect
  name, `svcdp_pointparticles` (61) and `svcdp_pointparticles1` (62) draw one at
  a point, and `svcdp_trailparticles` (60) one along a line, all in
  QuakeSpasm-Spiked's layouts. They were in the wrong order, 60, 61 and 62
  respectively, until revision 15. The server sends them for QuakeC's
  `particleeffectnum`, `pointparticles` and `trailparticles`.
- **Revision 9 turns moves made before a turn of the view.** When the server
  sends `svc_setangle` (a teleport, a respawn, any QuakeC `fixangle`), it
  numbers the turn and adds how far it turned the view from the last move's
  angles to the turns before. `svc_icaro_teleport` (104: `byte` number,
  3 `float` turns added up, 3 `angle` angles set, as `svc_setangle` writes
  them) goes in every datagram until
  the client's moves carry that number, as each move in a `clc_move` now ends
  with a `byte`, the newest turn its client had read. The server turns a move
  made before the newest turn by the turns since (at most 63), so the moves in
  flight while the turn reached the client go the new way; the client turns
  its unacknowledged moves the same way for prediction
  (`src/server/teleport.ts`, `src/sim/teleport_turn.ts`). Not
  in id's C, whose moves go the old way for a round trip; MVDSV's
  `HIGHLAGTELEPORT` turns their forward and side moves instead.
  Revision 19 replaced the layout (below).
- **Revision 10 adds the client program's identity.** The two longs after the
  game profile are the hash and size of the `csprogs.dat` the server found
  in its search path when the map spawned, or zeroes. The client hashes the
  program it loads and runs it as the full CSQC only when both match (a
  15, 666 or 999 demo, which has no hello, runs it full as QuakeSpasm-Spiked
  does); else the HUD set only. A recording is protocol 999 and has no hello, so
  it plays the same way.
- **Revision 11 sends the program's own entities.** A client whose program
  takes them says so with `enablecsqc`; the server then sends it each
  `SendEntity` edict as an update instead of a packet entity
  (`src/server/csqc.ts`). They go in `svcdp_csqcentities` (58, a game
  layer number as in Quakespasm-Spiked): a list of entries, ended by a short 0.
  An entry is a short with the entity number's low 14 bits and `0x8000` for a
  remove and `0x4000` when a byte with the higher bits follows; an update then
  has a short length and that many bytes, the ones the program's `SendEntity`
  wrote with `MSG_ENTITY`. Quakespasm-Spiked's form has no length; this one lets
  a client with no program, and a demo played without one, skip them. The list
  is in the client's own datagram, ahead of the packet entities, so
  `enablecsqc` can differ by  client. A client acknowledges each snapshot it
  reads since its last move with its own `clc_delta` (a byte of the sequence),
  so only a lost one returns its flags. Revision 11 also registers
  `svcfte_cgamepacket` (83) in the table: a client whose program has
  `CSQC_Parse_Event` runs it on the rest of the message, which the server's
  progs wrote itself, and any other ends the connection, as in
  Quakespasm-Spiked. The client's `sendevent` is `clcfte_qcrequest` (81,
  Quakespasm-Spiked's and FTEQW's number, so a demo or tool that knows it reads
  it). It has up to seven typed values (a client's call carries six): a type
  byte (`ev_string` 3, `ev_float` 1, `ev_vector` 4, `ev_entity` 5 as the
  server's short number, `ev_ext_integer` 8, or 9 for an unsigned one) and the
  value, then a byte 0 and the event's name. The server runs
  `CSEv_<name>_<types>` (`s f v e i u`) with the client's player as `self`,
  from a spawned client only; a message it cannot read drops the client. A
  client connects only to a server of its own revision, so it never sends it to
  a server that lacks it.
- **Revision 12 lets a client download the server's program.** A client whose
  hello names a `csprogs.dat` it doesn't have asks for it with
  `ICARO_EXT_CSDOWNLOAD` and the server answers in `ICARO_EXT_CSPROGS` chunks
  (see the escape table). It is a request for the one file the hello
  identifies, never for a name, and the client drops it unless its size and
  checksum match the hello (`src/client/net/csprogs_download.ts`).
- **Revision 13 carries the client program's `sendpacket`.** `ICARO_EXT_PACKET`
  (client to server, see the escape table) is FTE's out-of-band packet on the
  game connection: at most 1023 bytes, 10 a second with a burst of 10, for the
  server progs' `SV_ParseConnectionlessPacket` and dropped when it has none.
- **Revision 15 corrects the particle numbers and reads mods' hand-written
  svcs.** `svcdp_trailparticles` is 60, `svcdp_pointparticles` 61 and
  `svcdp_pointparticles1` 62, as in DarkPlaces, FTE and Quakespasm-Spiked; the
  payloads are as before. Icaro's own reader also reads `svc_skybox` (37),
  `svc_bf` (40), `svc_fog` (41) and Nehahra's `svcdp_showpic` and
  `svcdp_hidepic` (35, 36; read and not drawn), for QuakeC that writes them
  with `WriteByte`. The server sends none of them itself.
- **Revision 16 puts scale, think moment, effects and pusher stop in the entity
  messages, and the revision in the transport handshake.** The capability words
  are gone from the hello, and so are the escape ids `0x0001` to `0x0005` and
  `0x0008`, which listed these values once per snapshot, whole, for every entity.
  They are now fields of the packet entity delta (a third flag byte, `PE_EXTEND2`
  and on), of `svc_playerinfo` (`PF_EXTEND`, which moves `PF_NOPREDICT` to bit
  16) and of `svc_spawnstatic2` (`B_SCALE`, `B_EMITEFFECT`); see "Entity, player
  and baseline extension room". The transport handshake's version byte is
  `ICARO_REVISION`, so a client of another revision is refused before any game
  data, on WebSocket and WebRTC alike (see Transports).
- **Revision 17 sends a player's origin as floats and the whole of the ammo and
  armour counts.** `svc_playerinfo`'s origin is three floats, which cost what the
  1/8 coordinates did and remove their rounding from prediction. `svc_clientdata`
  sends a count over 255 in FitzQuake's `SU_ARMOR2` to `SU_CELLS2` bytes, as
  QuakeSpasm-Spiked does, and a mission pack's weapon byte is 255 for no weapon.
- **Revision 18 adds the client's secret for the room to the transport
  hello** (16 bytes after the revision; see Transports). The game stream is
  unchanged.
- **Revision 19 turns the view by portal crossings, as rotations.** A player
  who goes through a `SOLID_PORTAL` pair has the view turned by the pair
  ([QuakeC](../wiki/quakec.md#portals)), and the server numbers that turn as it numbers
  a `svc_setangle`'s. The two kinds of turn have different shapes, because
  each is what turns a late move exactly. A set (`TURN_SET`: a teleport, a
  respawn, any `fixangle`) is the Euler delta from the view it replaced to
  the one it set, as in revision 9: a client that had seen it would have the
  set angles plus its own mouse movement since, so adding the delta is
  exact. As a rotation it would not be: a move looking down 70 degrees, 30
  degrees of yaw after the view it replaced, set level and about, would come
  out 20 degrees off in yaw and rolled 28. A crossing (`TURN_PORTAL`) is a
  rotation, a quaternion: it turns the view about any axis and rolls it, such
  as a floor portal's exit from a wall, which added Euler angles can't
  express. A move's turns are applied one by one, in order.
  `svc_icaro_teleport` (104) now has a turn's kind, the crossing's move and
  each kind's own turn:

  ```
  byte    104           svc_icaro_teleport
  byte    newest        the newest turn's number
  byte    count         the turns that follow, at most 8 (TELEPORT_WRITE_MAX)
  count times, oldest first:
    byte  kind          0 a svc_setangle's turn (TURN_SET), 1 a portal crossing (TURN_PORTAL)
    TURN_SET:
      float x 3         the Euler delta, added to a late move's angles
      3 angle           the angles set, as svc_setangle writes them
    TURN_PORTAL:
      short sequence    the move (its clc_move sequence) whose steps crossed
      float x, y, z, w  the turn, a quaternion: the view after it is q * the view before
  ```

  Each move in a `clc_move` ends with two bytes: the newest turn its client
  had read, as before, then how many portal crossings the client had
  predicted and turned its view by that no turn it had read stands for. The
  server turns a late move by the turns after the one it had read, in order,
  leaving out that many crossings, the first ones: those the client had
  turned it by already. Several crossings in the steps of one move are one
  turn. The client turns its view when it predicts a crossing. The server's
  turn for it, matched by its move to within two, turns the view again only
  by any difference between the two turns. A crossing the client missed turns
  the view when the turn comes. The turn comes in the datagram that
  acknowledges its move, so a crossing still waiting is matched with the
  replay's from the acknowledged state, which may find it a move or two
  later; one the replay no longer makes is turned back at once. A set
  forgets the crossings
  still waiting (`src/server/teleport.ts`,
  `src/client/predict/prediction.ts`, `src/sim/teleport_turn.ts`).
  A deviation from FTEQW, which has no high-ping turn: its client corrects a
  late move's crossing by the snapshot alone.
- **Revision 1 has today's features**, on the new numbers. It includes 32-bit
  coordinates, short model and sound indexes, packet entities, `svc_playerinfo`,
  the SU and SND extension bits, and entity alpha.
- **No per-client tailoring.** The hello itself goes to each client's own
  message buffer (`src/server/sv_main.ts`), but the signon buffers
  that follow it are built once per map and shared by every client
  (`src/server/sv_main.ts`, sent at `:810-829`). What a signon message carries
  therefore can't depend on the client.

### The escape message

```
byte    127           svc_icaro_ext (or clc_icaro_ext)
short   id            extension id
short   length        bytes of payload that follow
byte    payload[length]
```

- Ids from `0x0000` to `0x7fff` are engine extensions, allocated in this
  document. Ids from `0x8000` to `0xffff` belong to the game profile named in
  the hello.
- A client that doesn't know the id skips `length` bytes. A known id whose payload is shorter than `length` skips
  the rest, so an extension can grow at its end without a new id.
- Escape messages may go in signon buffers. A client that doesn't know them
  skips them, so the shared buffers stay valid for every client.
- The length is a short, like FTE's `_sized` messages
  (`fteqw/engine/common/protocol.h:365-367`). A message can't exceed
  `NET_MAXMESSAGE` anyway.

Allocated engine escape ids:

| Id       | Name                    | Payload                                                        |
| -------- | ----------------------- | -------------------------------------------------------------- |
| `0x0006` | `ICARO_EXT_CSDOWNLOAD`  | client to server: `[long hash][long size]`, the hello's csprogs identity |
| `0x0006` | `ICARO_EXT_CSPROGS`     | server to client: `[long offset]` and the file's bytes from there, 4096 at most; offset `0xffffffff` and no bytes refuses |
| `0x0007` | `ICARO_EXT_PACKET`      | client to server: the bytes of a `sendpacket`, 1023 at most |

A client of the revision knows every one of them, so none is gated by anything
else. Ids `0x0001` to `0x0005` and `0x0008` carried scale, think times, effects
and pusher stops until revision 16 and are free.

### Entity, player and baseline extension room

- **Packet entities.** Bit 15 of the second byte is `PE_EXTEND2`, so a third
  byte of bits 16 to 23 follows, sent only when one of them is set. The reader
  refuses (`hostError`) a third byte with a bit it doesn't know (bits 21 to 23).
  Their fields follow the second byte's, in this order, after `PE_ALPHA`'s
  byte and `PE_FRAME2`'s:

  | Bit | Name            | Field                                             |
  | --- | --------------- | ------------------------------------------------- |
  | 16  | `PE_SCALE`      | byte, `ENTSCALE_*` (QuakeSpasm's `U_SCALE`, 16 is 1.0) |
  | 17  | `PE_LERPFINISH` | short, the entity's next think as a moment         |
  | 18  | `PE_TRAILEFFECT`| short, Quakespasm-Spiked's `traileffectnum`        |
  | 19  | `PE_EMITEFFECT` | short, its `emiteffectnum`                         |
  | 20  | `PE_PUSHSTOP`   | short, a pusher's stop (below)                     |

  They are part of the entity state a delta is from, so a value that hasn't
  changed since the state the client acknowledged (or the baseline) costs
  nothing, and a new entity starts from the default (0, or `ENTSCALE_DEFAULT`
  for scale), as does an edict number reused after a free: the server's `PE_REMOVE` for the
  old entity makes the client forget its state, and without one the new entity
  deltas from the old state, which is still right because both sides hold it. A snapshot that
  overflows the datagram keeps the client's copy of the entities it left out,
  fields included, so the state the server deltas the next from is the client's.
  - **Moments.** A time on the wire is a server time in milliseconds modulo 65536,
    as a short, never below 3 (0 means none, and the pusher stop uses 1 and 2).
    The client takes the time within 32 s of the datagram's own. A moment is a
    fixed point in time, so it doesn't change while the thing it names is the
    same, which a time left to a think would, every snapshot. The precision is
    1 ms, about a quarter of a 72 Hz tick. A time never needs more than 32 s.
  - **`PE_LERPFINISH`** is Ironwail's and QuakeSpasm's `U_LERPFINISH`, for an
    entity whose think interval `svPhysics` marks as other than 0.1 s. The
    moment is the entity's `nextthink`, where QuakeSpasm sends the time to it in
    1/255 s. A moment at or before the datagram's time is read as 1/255 s
    after it (QuakeSpasm's byte 0 is sent as 1 for the same reason). 0 is none.
  - **`PE_TRAILEFFECT`, `PE_EMITEFFECT`** are the numbers `svcdp_precache` names.
  - **`PE_PUSHSTOP`** tells prediction where a lift or a door stops. 0
    (`PUSHSTOP_NONE`) is an entity that isn't a pusher, or never seen to move
    by its velocity: it is extrapolated as before, like a pusher moved by
    `setorigin` with no velocity (hipnotic's `func_movewall`) or a `SOLID_BSP`
    entity that flies or noclips. 1 (`PUSHSTOP_STILL`) is a pusher that isn't
    moving, after one that has been (it isn't moved on, which a stop that hasn't
    reached the client yet would otherwise read as moving). 2
    (`PUSHSTOP_UNCAPPED`) is one whose last think left it moving as it was
    moving before, or with more than 32 s left: a rerelease `func_bob` thinks
    every 50 ms, and a train that turns at a corner without a wait goes
    straight on, so its think needn't stop it. Anything else is the moment it
    stops, `sv.time + nextthink - ltime`, which is as far as `SV_Physics_Pusher`
    moves it before the progs can stop or turn it. A lift, a door, or id1's
    train stops at its think, and id1's `train_next` starts from still at one,
    so they keep theirs. `ltime` is a `float32` that gains the frame time, so
    that moment wanders by a few microseconds from frame to frame; the server
    keeps the last one it sent for the edict while the new one is within 2 ms
    of it, so it is sent again only when the pusher is blocked or changes. The
    client extrapolates a mover no further than its stop, inside its 500 ms and
    48-unit bounds, so the player no longer rides past a lift's top until the
    next snapshot. 
- **Player info.** `PF_*` bit 15 is `PF_EXTEND`, so a byte of `PF_*` bits 16 to
  23 follows the flags short. `PF_NOPREDICT` is bit 16. Bits 17 to 20 are
  `PF_SCALE` (a byte), `PF_LERPFINISH`, `PF_TRAILEFFECT` and `PF_EMITEFFECT`
  (shorts, as for entities). They come last in the message, after `PF_ALPHA`'s
  byte, in that order. Bits 21 to 23 are reserved (game-profile fields later). The
  client reads the flags short as unsigned, then adds the byte. `svc_playerinfo`
  isn't a delta, so a player's values that aren't the default are sent in every
  snapshot. A player's pusher stop is never sent.
- **Statics.** `svc_spawnstatic2`'s bits gain `B_EMITEFFECT` (`1 << 4`), after
  QuakeSpasm's `B_SCALE`. The scale byte follows the alpha byte, then the emit
  effect's short. A static never moves, so it has no other fields. The 15, 666
  and 999 readers never see the bit set.
- **Client data.** Icaro sends only `SU_EXTEND1`, `SU_EXTEND2`,
  `SU_WEAPONFRAME2` and `SU_WEAPONALPHA` of Ironwail's set
  (`src/net/protocol/protocol_defs.ts:62-68`). Bit 31 is Ironwail's `SU_EXTEND3`.
  `svc_clientdata` is a game-layer message, so a profile that needs a different
  layout defines its own (see Hexen II).
- **Baselines (a later revision).** `svc_icaro_baseline` (100) and `svc_icaro_static`
  (101) send an entity as a packet-entity delta from a null state, the way
  `SVFTE_EmitBaseline` does (`fteqw/engine/server/sv_ents.c:1453`). Every field
  added to `PE_*` then has a baseline without a new message. Under 1015 the
  server stops sending `svc_spawnbaseline2` (42) and `svc_spawnstatic2` (43).
  The 15, 666 and 999 readers keep them.

Bits on these paths have no lengths, so every one of them is either part of a
revision. Rule 4 below says so.

### Game profiles

A game profile is everything about the wire that depends on the game. It is
named by the hello's `game` string. The Quake profile is today's behaviour. A
profile defines:

- the game-layer svc table (0 to 95), with handlers and payloads, including
  overrides of shared numbers;
- its temp-entity table, since TE numbers are game-layer too;
- the entity and player bits it uses in the ranges left free (`PE` bits 21 to 23 and
  `PF` bits 21 to 23 are reserved; a profile that needs more asks for them in a
  revision), with the fields they fill;
- its stats: how many (`MAX_CL_BASE_STATS` is 32 and `MAX_CL_STATS` 256 in `src/sim/limits.ts:103-104`) and
  which are strings;
- its `svc_clientdata` layout;
- its escape ids from `0x8000` up;
- later, its movement rules for prediction (`pmove.ts`, movevars).

The client builds its parse table from the protocol, the revision and the
profile. The server picks the profile from the game it is running. A client
without the profile refuses with "This client can't play <game>".

### Worked example: Hexen II

Everything below about Hexen II is as FTE defines it. Raven's source and uHexen2
were not read.

- **Profile `"hexen2"`.** Its game-layer table is Quake's 0 to 33, plus H2's 34
  to 53 in place of Quake's and Fitz's (`svch2_particle2` 34 through
  `svch2_soundpos` 53, `fteqw/engine/client/cl_parse.c:9089-9110`).
  - This is why the engine messages have to leave 42 and 47 to 49. Under the
    versioned protocol, an H2 game's `svch2_starteffect` 42 and `svch2_ref` 47
    can't be mistaken for Icaro's player or entity messages.
  - `svc_intermission` takes H2's extra byte. The handler belongs to the profile
    (`fteqw/engine/server/net_preparse.c:1127-1131`).
  - Icaro passes H2 QuakeC writes through unchanged, so H2's own
    `svch2_setviewflags`, `svch2_setviewtint` and `svch2_setangles_lerp` reach
    the client as H2 wrote them. Unlike FTE, which translates them
    (`fteqw/engine/server/net_preparse.c:1153-1170`), nothing is lost.
- **Entities.** H2 entities go through Icaro's packet entities, not H2's
  `svch2_ref`, which FTE's reader handles with `CLH2_ParseEntities`
  (`fteqw/engine/client/cl_parse.c:9344-9350`).
  - Scale uses the engine's scale bit.
  - The two H2-only fields use the profile range: drawflags (the light mode and
    scale type, `fteqw/engine/common/protocol.h:1887` onward) at bit 24, and
    `abslight` at bit 25. This is the same pair FTE adds as `U_DRAWFLAGS` and
    `U_ABSLIGHT` (`:745-746`).
  - `svc_playerinfo` carries them for players in `PF` bits 20 and 21.
- **Player class.**
  - The server keeps H2's `svch2_updateclass` `[player][byte class]` in the H2
    table (FTE's reader: `fteqw/engine/client/cl_parse.c:9262-9267`). Icaro has
    no userinfo, so the class lives on the scoreboard entry, like name and
    colour.
  - Class-dependent models are picked on the server, as in FTE
    (`fteqw/engine/server/sv_ents.c:3630-3640`). The client only sees a model
    index, so the entity path needs nothing new.
  - How the player picks a class is a string command; its name is not checked.
- **Stats and inventory.**
  - The profile sets the stat count to cover H2's stats from 32 up, including
    string stats (`fteqw/engine/common/bothdefs.h:991-1048`).
  - `svc_updatestat`'s index is already a byte.
  - `svch2_updateinv` (49 in the H2 table) stays an H2 message.
- **Client data.** H2's `svc_clientdata` differs from Quake's; for example FTE
  doesn't default the view height for H2
  (`fteqw/engine/client/cl_parse.c:4393-4394`). The H2 profile defines its own
  layout for 15, with Icaro's wide fields.
- **Temp entities.** The H2 TE table is the profile's own. FTE puts the stream
  effects at 24 to 33 (`fteqw/engine/common/protocol.h:1110-1120`). A profile
  table avoids sharing one enum across games.
- **Out of scope here.** These are not protocol questions: H2 movement and
  per-class hulls for prediction, the H2 progs format and builtins, H2 BSP and
  model formats, and the H2 status bar.

A custom Icaro game works the same way. It either uses the Quake profile and
adds escape ids from `0x8000`, or registers its own profile id.

### Versioning rules

1. `1015` is the protocol family and never changes. An Icaro stream is
   identified by `1015` followed by the `0` marker.
2. **The revision covers everything.** Any change to a base layout, an
   opcode, a flag bit, an escape id or a profile's table bumps it. There are
   no features to switch on or off: a client plays one revision, so nothing
   needs a negotiated bit.
3. **A server sends one revision.** A client plays only that revision,
   live or from a demo.
4. **Unframed paths are part of the revision.** A new bit on an unframed path
   (`PE_*`, `PF_*`, `SU_*`, sound flags, opcodes 96 to 126) has no length, so it
   can only be read by a client that knows it, which the revision says. A new
   bit in a flag byte that is sent only when one of its bits is set (`PE_EXTEND2`,
   `PF_EXTEND`) is the way to add a field without making every message longer.
5. **Escapes skip by length.** An escape id a client doesn't know is skipped,
   which lets a game profile add its own from `0x8000`.
6. **Bits and ids are not reused for another meaning within a revision.** A
   retired bit stays reserved until the next revision, which can free it (ids
   `0x0001` to `0x0005` and `0x0008` were freed by revision 16). FTE's
   `PEXT2_LERPTIME`, which redefines `UF_16BIT`
   (`fteqw/engine/common/protocol.h:90`), is the case to avoid.
7. **Full words.** When a flag word is full, its top bit says another byte
   follows (`PE_EXTEND2`, `PF_EXTEND`).
8. **A refusal says which side is older.** The transport handshake and the
   hello both carry the revision and compare it to the reader's own.
9. **Both sides in one PR.** A wire change updates the server, the client and
   the tests in the same PR (AGENTS.md, Port fidelity), and adds a row to this
   document's tables.
10. **`svc_version`.** Under Icaro it must name `1015` and can't change the
    revision or profile. Anything else is a `hostError`. The 15, 666 and 999
    readers keep their engines' behaviour.

### Transports, loopback and demos

- **Network clients.** The transport handshake carries `ICARO_REVISION`
  (`src/net/framing.ts`), one byte after `"ICARO"` in the client's hello and in
  the server's reply, ahead of the reply's accept or reject status. It gates
  WebSocket and WebRTC before any game data. A client of another revision, a
  cached PWA joining a newer browser-hosted room for one, is refused at once,
  with a message that says which side is older: the server's own for a
  client it refuses, the client's for a server whose reply names another
  revision (`src/net/channel.ts`). One constant, so a revision bump can't leave
  the handshake behind.
  - A build from before revision 16 sends or expects 3 in that byte and
    refuses anything else. A revision 16 server therefore refuses its hello
    with the reply layout the old build reads, and the old build shows the
    server's "Your client is older than this server" message. A revision 16
    client meeting a server from before sends a hello that server rejects,
    and reads its reply's 3 and status as a refusal, which it words as "The
    server is older than this client". Neither side hangs or reports a
    malformed message.
  - The hello's `svc_serverinfo` revision stays, for loopback and demos, which
    have no transport handshake.
- **Loopback and demos.** These have no transport handshake. The hello is their
  only source of truth.
- **NetQuake's datagram constants.** `NET_PROTOCOL_VERSION` and the `CCREQ_*`
  and `CCREP_*` codes belong to NetQuake's datagram driver, which Icaro doesn't
  have. They are gone; versioning uses only the transport hello and
  `svc_serverinfo`.

### Client dispatch and the 15, 666 and 999 readers

- **Reader selection.** `clParseServerInfo` reads the protocol long and picks a
  reader. For 1015 it then reads the marker, revision and profile.
- **What a reader is.** A reader is a plain object:
  - the coordinate and angle encodings, replacing `clSetCoordModesFromFlags`'s single
    switch;
  - a 256-entry handler table, or 128 entries plus a fast-update handler for 15,
    666 and 999;
  - its baseline, static and static-sound parsers.
- **How the tables are built.** Handlers whose payloads agree are shared.
  `clParseServerMessage` becomes one table lookup instead of a switch.
- **The readers.**

| Reader      | Coords             | Fast updates   | Extra svcs                                    |
| ----------- | ------------------ | -------------- | --------------------------------------------- |
| 15          | short              | NetQuake `U_*` | 35 to 37, 40 to 44, 52, 54, 56, 60 to 62      |
| 666         | short              | Fitz `U_*`     | as 15                                         |
| 999         | per `PRFL_*` flags | Fitz `U_*`     | as 15                                         |
| 1015        | int32              | none           | as 15, and the profile's table, engine 96 to 127 |

- **Ironwail is the reference** for 666 and 999: `CL_ParseServerInfo`'s flags
  long (`ironwail/Quake/cl_parse.c:315-326`), the `U_EXTEND1`..`U_SCALE` bits
  and `B_*` baseline bits (`ironwail/Quake/protocol.h:42-70`, `:125-128`), and
  the Fitz cases.
- **Rerelease-only numbers** (38, 45 to 51, 53 to 55) end the demo as Ironwail
  does (`ironwail/Quake/cl_parse.c:1124-1128`) unless a demo is found that needs
  them.
- **Fog, skybox and `bf`.** The 37, 40 and 41 handlers, and Nehahra's 35 and
  36, are shared by the 15, 666, 999 and 1015 tables (`clSharedHandlers`), from
  revision 15. QuakeC that writes them by hand works on Icaro too.

## Migration plan

Each step is one PR. "Wire break" means a client and server from either side of
the PR can't play together, and a demo recorded before it may stop playing.

1. **Table-driven client dispatch.** No wire break. Built.
2. **666 and 999 demo readers.** Client only, no wire break. Built.
3. **The versioned hello and the renumber.** Wire break. Built.
4. **Game profile registry.** No wire break.
   - Move the Quake-specific tables (game-layer svcs, TEs, stats, clientdata)
     behind a `"quake"` profile object that the reader and the server both look
     up.
   - Files: a new `src/game_profile.ts`, `src/client/net/parse/`,
     `src/games/shared/temp_entities.ts`, `src/server/sv_main.ts`.
5. **A later revision: delta baselines and more entity extras.** Wire break.
   - Add `svc_icaro_baseline` and `svc_icaro_static`, and colormod in the third
     byte (`PE_EXTEND2` and `PF_EXTEND` are built, with scale).

   - Files: `src/net/protocol/protocol_defs.ts`, `src/server/sv_main.ts`
     (`svCreateBaseline`, `svWriteEntitiesToClient`, the player writer),
     `src/client/net/parse/`, the renderer (scale),
     `tests/server/sv_packetentities_test.ts`, `tests/server/sv_signon_test.ts`,
     `tools/bench/net_bench.js` (checksum).
6. **Hexen II profile.** Later, and not protocol-only. The protocol part is a
   `"hexen2"` profile:
   - its table, TE table, stats, clientdata and the two entity fields;
   - built on steps 3 to 5.
   - The game itself (progs, BSP, models, physics, HUD) is far larger, and needs
     its own design.
