# Icaro protocol design

Steps 1 to 3 of the migration are built, and steps 4 to 6 are design only. This
keeps the wire rules that code cites and what steps 4 to 6 need; status and open
work are on [netplay](../wiki/netplay.md#the-protocol). The revision history is in
`src/net/protocol/protocol_defs.ts`; the full text, with the built entity
extensions, is at `git show 309e0a6:docs/design/protocol-design.md`, and with
history at `fe7b366`.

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
- **No per-client tailoring.** The hello itself goes to each client's own
  message buffer (`svSendServerinfo`, `src/server/signon.ts`), but the signon buffers
  that follow it are built once per map and shared by every client
  (`svCreateBaseline` in `src/server/spawn.ts`, `src/server/signon_buffer.ts`,
  sent from `src/server/datagram.ts`). What a signon message carries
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
- its stats: how many (`MAX_CL_BASE_STATS` is 32 and `MAX_CL_STATS` 256 in `src/sim/limits.ts:112-113`) and
  which are strings;
- its `svc_clientdata` layout;
- its escape ids from `0x8000` up;
- later, its movement rules for prediction (`pmove.ts`, movevars).

The client builds its parse table from the protocol, the revision and the
profile. The server picks the profile from the game it is running. A client
without the profile refuses with "This client can't play <game>".

### Worked example: Hexen II

The Hexen II profile is cut ([games](../wiki/games.md#decisions)); this stays as an
illustration of a game profile.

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
    scale type, `fteqw/engine/common/protocol.h:1887` onward) and `abslight`
    in two of the reserved `PE` bits 21 to 23. This is the same pair FTE adds as `U_DRAWFLAGS` and
    `U_ABSLIGHT` (`:745-746`).
  - `svc_playerinfo` carries them for players in two of the reserved `PF` bits
    21 to 23 (bit 20 is `PF_EMITEFFECT`).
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
  `clParseServerMessage` is one table lookup, not a switch.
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
Steps 1 to 3 (table-driven client dispatch, the 666 and 999 demo readers, and the
versioned hello with the renumber) are built.

4. **Game profile registry.** No wire break.
   - Move the Quake-specific tables (game-layer svcs, TEs, stats, clientdata)
     behind a `"quake"` profile object that the reader and the server both look
     up. Part of it is built: the module's `protocol.id` and `tempEntities`
     (`src/game-api/game_module.ts`), the server's `protocolId` in the hello
     (`src/server/signon.ts`), and the client's refusal of a profile it can't
     play (`src/client/net/parse/signon.ts`). The svc, stats and clientdata
     tables are still one reader's.
   - Files: a new `src/game_profile.ts`, `src/client/net/parse/`,
     `src/games/shared/temp_entities.ts`, `src/server/signon.ts`.
5. **A later revision: delta baselines and more entity extras.** Wire break.
   - `svc_icaro_baseline` (100) and `svc_icaro_static` (101) send an entity as a
     packet-entity delta from a null state, the way `SVFTE_EmitBaseline` does
     (`fteqw/engine/server/sv_ents.c:1453`), so every field added to `PE_*` has a
     baseline without a new message. Under 1015 the server then stops sending
     `svc_spawnbaseline2` (42) and `svc_spawnstatic2` (43); the 15, 666 and 999
     readers keep them.
   - Colormod in the third byte (`PE_EXTEND2` and `PF_EXTEND` are built, with
     scale).
   - Files: `src/net/protocol/protocol_defs.ts`, `src/server/spawn.ts`
     (`svCreateBaseline`), `src/server/entity_send.ts`
     (`svWriteEntitiesToClient`, `svWritePlayersToClient`),
     `src/client/net/parse/`, `tests/server/sv_packetentities_test.ts`,
     `tests/server/sv_signon_test.ts`, `tools/bench/net_bench.js` (checksum).
6. **Hexen II profile.** Cut ([games](../wiki/games.md#decisions)). It was not
   protocol-only; the protocol part was a `"hexen2"` profile:
   - its table, TE table, stats, clientdata and the two entity fields;
   - built on steps 3 to 5.
   - The game itself (progs, BSP, models, physics, HUD) is far larger, and would
     have needed its own design.
