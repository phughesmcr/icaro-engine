# Players and client data as deltas

Proposed on 21 December 2026, not accepted. Nothing is built. Status: the
"Planned" line in [netplay](../wiki/netplay.md#in-flight-and-planned).

Today `svc_playerinfo` and `svc_clientdata` go out whole in every snapshot. A
field is left out only while it holds its default value. This design sends both
as changes from the snapshot the client last acknowledged, the base that packet
entities already use. It is one wire break, `ICARO_REVISION` 21.

Icaro facts below are from `dev` at `b564f5f`. The reference engines were read in
QuakeSpasm at `13f16f2`, Quakespasm-Spiked (`qsrebase`) at `4c0c55f` and FTEQW at
`f09ac7c`.

## What is sent now

Each datagram is built by `svSendClientDatagram` (`src/server/datagram.ts`) in
this order: `svc_time`, `svc_serversequence`, `svc_moveack`, `svc_clientdata`, the
ping stat, one `svc_playerinfo` per visible player, then the packet entities.
`svc_deltapacketentities` names its base. Nothing before it does.

`svc_playerinfo` (`svWritePlayersToClient`, `src/server/entity_send.ts`) always
writes a 4-byte header and 14 more bytes: the svc byte, the slot, a 16-bit flags
word, the origin as three floats and the frame as a short. The usercmd is a delta
from `nullcmd`. For players other than the receiver, msec and the command are
always sent.

`svc_clientdata` (`svWriteQuakeClientdata`, `src/server/client_data.ts`, the
`quake` profile's `GameModule.writeClientdata`) is FitzQuake's layout. These
fields go in every message: the items long, the weapon model short, the health
short, five ammo bytes and the active weapon byte. A clear bit means the field is
0 or its default, never that it is unchanged. `clParseClientdata` resets punch,
velocity, view height and ideal pitch when their bits are clear.

Bytes per snapshot, from the writers (arithmetic, not a measurement):

| Message | Idle | Running | Running and firing |
| --- | --- | --- | --- |
| `svc_playerinfo`, the receiver | 18 | 22 | 24 |
| `svc_playerinfo`, another player | 24 | 30 to 32 | 31 to 33 |
| `svc_clientdata` | 18 | 20 | 22 |

- **Idle**: on the floor with armour, looking around. Another player's command
  adds its pitch and yaw (4) and the cmd bits byte, plus msec.
- **Running**: x and y velocity (4 as shorts in playerinfo, 2 as chars in
  clientdata). Another player adds forward move, and side move when strafing.
- **Firing**: the weapon frame (2 in playerinfo, 1 in clientdata), punch, and a
  held jump's buttons byte.

## The proposal

### 1. The base is named once, before the players

`svc_serversequence` (99, an engine message) grows one byte:

```
byte    99            svc_serversequence
long    sequence      this snapshot
byte    age           0: no base; else the base is sequence - age (1 to 62)
```

The server decides this once per datagram, with the test `svEmitPacketEntities`
uses today: `client.deltaSequence`, an age of 1 to `PE_UPDATE_BACKUP - 2`, and the
`levelSequence` guard in `clc_delta`. The players, the client data and the packet
entities of a snapshot share one base. `svc_deltapacketentities` keeps its own
`from` byte, and the client refuses the snapshot if the two disagree (open
question 4).

A message with no `svc_serversequence` has no base. That covers the reliable
stream, such as the `svc_clientdata` that `commands/signon.ts` writes at spawn.
In such a message every field is relative to its default.

The client checks the base when it reads `svc_serversequence`, with the test that
`clParsePacketEntities` runs today: the age, `invalid`, and `serverSequence`
matching. If the base is refused, the client still reads the players and the
client data, into scratch state. It applies none of it and does not call
`clSetServerState` or `clSetPlayerInfo`. Then it flushes as `flushEntityPacket`
does, so validsequence is cleared and the next `clc_move` sends no `clc_delta`.
The server then sends a full snapshot. To the client, the refused snapshot is a
lost packet.

### 2. Both sides keep what each snapshot held

- **Server.** `client.frames[seq & PE_UPDATE_MASK]` gains each sent player's
  state, as wire values in a preallocated buffer: 16 slots × 28 fields of 4
  bytes, read through an `Int32Array` and, for the origin floats, a
  `Float32Array` over the same memory, plus a presence mask. It also gains the
  client data, as the profile's `Int32Array`. What is stored is what was written. A player the overflow check
  left out is absent from the frame, as an entity the entity rewind drops is.
- **Client.** The same record joins the entity frame (`clGetEntityFrame(seq)`),
  holding the decoded wire values. A delta is decoded against the stored base,
  never against `cl.*`. The result is stored as this snapshot's record, then
  applied as today.

Both sides compare wire values: angle16 angles, short velocities, char punches.
A change too small to survive the encoding sends nothing.

Memory is 64 × (16 × 28 + 24) × 4 bytes, about 121 KB per client on the server.
Sixteen clients use about 1.9 MB. The client keeps one copy.

### 3. Present, unchanged and gone

- A player with no `svc_playerinfo` in a snapshot is not in it: out of the PVS,
  hidden by a customiser, or left out by overflow. The client already treats
  such a player as gone (`clSetUpPlayerPrediction` in
  `src/client/predict/prediction.ts` drops a player whose `serverSequence`
  isn't this snapshot's), so no remove bit is needed.
- A player that is present and unchanged costs the 4-byte header with no data
  bits.
- Player `j`'s base is their state in the base snapshot if they were in it.
  Otherwise it is the default player state below. Both sides know whether `j` was
  present, so no bit says which.
- A choked datagram is never built and takes no sequence number, so it is never a
  base.

### 4. `svc_playerinfo` in revision 21

The header is `byte 96`, `byte slot`, `short bits`, then a byte of bits 16 to 23
if `PF_EXTEND` is set, then a byte of bits 24 to 31 if `PF_EXTEND2` is set. The
slot stays the first byte, which `record.ts` reads raw. Fields follow in bit
order.

Two kinds of bit:

- **Delta (Δ)**: the field differs from the base and follows.
- **Value (V)**: the bit is the state in every message, as `SU_ONGROUND` is. Five
  carry no data. `PF_MSEC` and `PF_TELEPORT` are a value too: an age and a
  countdown change every snapshot, so the byte follows when they are nonzero and
  a clear bit means 0.

| Bit | Name | Kind | Data | Default |
| --- | --- | --- | --- | --- |
| 0 to 2 | `PF_ORIGIN1` to `3` | Δ | float each | 0 |
| 3 | `PF_FRAME` | Δ | short | 0 |
| 4 | `PF_COMMAND` | Δ | usercmd, `CM_*` against the base's command (other players only) | `nullcmd` |
| 5 | `PF_MSEC` | V | byte (other players only) | 0 |
| 6 to 8 | `PF_VELOCITY1` to `3` | Δ | short each | 0 |
| 9 | `PF_WEAPONFRAME` | Δ | short (the receiver only) | 0 |
| 10 | `PF_DEAD` | V | none | |
| 11 | `PF_EFFECTS` | Δ | byte | 0 |
| 12 | `PF_MODEL` | Δ | short | the player model |
| 13 | `PF_SKINNUM` | Δ | byte | 0 |
| 14 | `PF_ALPHA` | Δ | byte | `ENTALPHA_DEFAULT` |
| 15 | `PF_EXTEND` | | the next byte | |
| 16 | `PF_GIB` | V | none | |
| 17 | `PF_FLY` | V | none (the receiver only) | |
| 18 | `PF_NOCLIP` | V | none (the receiver only) | |
| 19 | `PF_NOPREDICT` | V | none | |
| 20 | `PF_TELEPORT` | V | byte (the receiver only) | 0 |
| 21 | `PF_SCALE` | Δ | byte | `ENTSCALE_DEFAULT` |
| 22 | `PF_LERPFINISH` | Δ | short (a moment, which holds still) | 0 |
| 23 | `PF_EXTEND2` | | the next byte | |
| 24 | `PF_TRAILEFFECT` | Δ | short | 0 |
| 25 | `PF_EMITEFFECT` | Δ | short | 0 |
| 26 to 30 | free | | | |
| 31 | reserved, a third extension byte (rule 7) | | | |

The bits are ordered by how often they are set. A running player needs only the
flags word. The rarely set value bits sit in the extension byte, and it costs a
byte in each snapshot while one of them is set, such as `PF_GIB` on a corpse or
`PF_NOPREDICT` on a lift (open question 5). Every field keeps the type and the
width it has in revision 20. Moving `PF_DEAD` from bit 9 to bit 10 and the rest
is a renumbering, which revision 21 may do (rule 6).

### 5. `svc_clientdata` in the `quake` profile, revision 21

The opcode stays 15, in the game layer, with a layout the profile defines (open
question 1). The flags word and the `SU_EXTEND1` and `SU_EXTEND2` bytes keep
their place. FitzQuake's bits 0 to 7 and 9 to 14 keep their numbers. Their meaning
changes from "nonzero" to "differs from the base". The fields that are always
sent today get bits. FitzQuake's high bytes (`SU_*2`) are dropped, because a
changed count goes as a short.

| Bit | Name | Kind | Data | Default |
| --- | --- | --- | --- | --- |
| 0 | `SU_VIEWHEIGHT` | Δ | char | `DEFAULT_VIEWHEIGHT` (22) |
| 1 | `SU_IDEALPITCH` | Δ | char | 0 |
| 2 to 4 | `SU_PUNCH1` to `3` | Δ | char each | 0 |
| 5 to 7 | `SU_VELOCITY1` to `3` | Δ | char (velocity / 16) each | 0 |
| 8 | `SU_HEALTH` (was the unused `SU_AIMENT`) | Δ | short | 0 |
| 9 | `SU_ITEMS` | Δ | long | 0 |
| 10 | `SU_ONGROUND` | V | none | |
| 11 | `SU_INWATER` | V | none | |
| 12 | `SU_WEAPONFRAME` | Δ | short (was a byte and `SU_WEAPONFRAME2`) | 0 |
| 13 | `SU_ARMOR` | Δ | short (was a byte and `SU_ARMOR2`) | 0 |
| 14 | `SU_WEAPON` | Δ | short, the weapon model | 0 |
| 15 | `SU_EXTEND1` | | the next byte | |
| 16 | `SU_AMMO` | Δ | short, `currentammo` | 0 |
| 17 to 20 | `SU_SHELLS`, `SU_NAILS`, `SU_ROCKETS`, `SU_CELLS` | Δ | short each | 0 |
| 21 | `SU_ACTIVEWEAPON` | Δ | byte (a mission pack's bit number, 255 for none) | 0 |
| 22 | `SU_WEAPONALPHA` | Δ | byte | `ENTALPHA_DEFAULT` |
| 23 | `SU_EXTEND2` | | the next byte | |
| 24 to 30 | free | | | |
| 31 | reserved (rule 7) | | | |

The counts keep `statWire`'s range of 0 to 65535. `svc_clientdata` is still sent
in every datagram. An idle one is 3 bytes, the svc byte and the flags word, and it
carries `SU_ONGROUND` and `SU_INWATER`. So `clParseClientdata`'s work each
snapshot is unchanged: it shifts `mvelocity`, calls `clSetServerState` with the
move ack, and times the item flashes.

The 15, 666 and 999 readers keep NetQuake's and FitzQuake's meaning, as rule 10
says. Only the reader under `PROTOCOL_ICARO` changes.

### 6. The game profile hook

The engine owns the bases, and the profile owns the fields and their layout:

```ts
// GameModule (server)
readonly clientdataFields: number; // the length of a client data state
readonly writeClientdata: (
  ent: Edict,
  msg: SizeBufLike,
  from: Int32Array | null, // the base's state; null: from the profile's default
  to: Int32Array, // filled with this snapshot's wire values, then stored
) => void;
```

The client's half, `ClientGame.protocol`, gains the matching reader. It takes
`from` and `to` from the engine and applies `to` to `cl.*`. The spawn message
(`signon.ts`) passes `from = null` and a scratch `to`, which is never stored as a
base. Both arrays are preallocated, so nothing is allocated per call. A second
profile, such as Hexen II's, writes its own fields under the same contract.

Choosing the profile still changes nothing in the hello. A profile's layout is
part of the revision (rule 2).

### 7. Revision 21

The bump covers three things: the age byte in `svc_serversequence`, the
`svc_playerinfo` layout and meanings in section 4, and the `quake` profile's
`svc_clientdata` in section 5. By rule 4 a client must know every bit on these
paths, and none of them is framed. By rule 9 the server, the client, the tests and
`protocol_defs.ts`'s history change in one PR. That PR needs a separate reviewer
(AGENTS.md: the wire protocol and prediction). `MAX_PLAYERINFO_BYTES` grows by the
second extension byte.

## Packet loss, new clients and demos

- **Loss.** A base is always a snapshot the client acknowledged with `clc_delta`.
  A lost snapshot is never a base, so loss costs bytes, never correctness. With no
  acknowledgement in 62 snapshots the server sends a full one.
- **New clients, a new level, a reconnect, a held place taken back.** These reset
  `client.deltaSequence` to -1 (`signon.ts`, `commands/signon.ts`) or hit the
  `levelSequence` guard, so the next snapshot is full. The reliable spawn
  `svc_clientdata` is full and is not a base.
- **Demos.** Recordings stay protocol 999. `record.ts` writes `svc_clientdata` in
  FitzQuake's layout and the players as entities from what the client parsed, not
  from the bytes it got (`writeClientdata`, `writeSnapshot`). A decoded delta
  leaves the same state as a full message, so recordings are unchanged. A snapshot
  whose base was refused is marked invalid, and the recorder already skips those.
  The recorder depends on two things in the 1015 stream: the svc numbers 15 and
  96 (`recEndCmd`'s switch) and the slot as the byte after 96. This design
  keeps both. A 1015 recording from an older revision is already refused.
- **Recording mid-game.** QSS and FTE ask the server for a full snapshot when
  `record` starts (an acknowledgement of -1), because they save the stream they
  get. Icaro's recorder writes from parsed state, so it needs no full snapshot.
  This is a deviation from both.

## Expected saving

Bytes per snapshot, from the layouts above (arithmetic, not a measurement). The
base is a few snapshots old: at 100 ms round trip, 2 at 20 Hz and 7 at 72 Hz. A
running player's animation frame has changed by then, so a running frame costs 2.
Another player's msec is taken as 0, as it is while their moves are timed to the
tick (`client.move.age`, a smoothed lead that is rarely exactly 0). A player
whose msec is sent costs 1 byte more.

| Message | Idle | Running | Running and firing |
| --- | --- | --- | --- |
| `svc_playerinfo`, the receiver | 4 (18) | 14 to 18 (22) | 16 to 20 (24) |
| `svc_playerinfo`, another player | 4 to 9 (24) | 17 to 23 (30 to 32) | 18 to 24 (31 to 33) |
| `svc_clientdata` | 3 (18) | 3 to 5 (20) | 6 to 13 (22) |

The numbers in brackets are today's. A moving player saves least, about a third:
the origin, the frame and the view angles change in nearly every snapshot. On
flat ground the z coordinate doesn't, which saves 4. Standing players, the
client's own data and the stats save the most. In the worst case a delta is a
little larger than today: a velocity that returns to 0 now costs its short, and
the extension byte is sent while a value bit in it is set.

Per client, with the age byte added:

| Game | Today | Proposed | Saved at 20 Hz | Saved at 72 Hz |
| --- | --- | --- | --- | --- |
| 2 players, both running | 72 | 41 | 0.6 KB/s | 2.2 KB/s |
| 2 players, both idle | 60 | 12 | 1.0 KB/s | 3.5 KB/s |
| 16 players, 15 visible and running | 492 | 321 | 3.4 KB/s | 12.3 KB/s |

A browser that hosts sends this to every guest. With 15 guests in the last row
it uploads 51 KB/s less at 20 Hz and 185 KB/s less at 72 Hz. That frees room under
the 1,200-byte datagram cap, so fewer packet entities are deferred.

## How the reference engines do it

- **QuakeSpasm (666/999).** Not a delta. `SV_WriteClientdataToMessage`
  (`Quake/sv_main.c`) writes every field that isn't 0 or its default in every
  datagram, with `SU_*2` high bytes for counts over 255. Bit 8 is never sent
  (`SU_UNUSED8`, "AVAILABLE BIT", in `Quake/protocol.h`).
- **QuakeWorld and FTEQW's classic `svc_playerinfo`.** Not a delta. FTE's
  `SV_WritePlayerToClient` (`engine/server/sv_ents.c`) sets `PF_*` for
  non-default values. `PF_EXTRA_PFS` adds a byte of flags, and the usercmd is a
  delta from `nullcmd`, as in Icaro today.
- **Quakespasm-Spiked and FTEQW with replacement deltas.** Players are ordinary
  entities in `svcfte_updateentities` (QSS `SVFTE_BuildSnapshotForClient`, FTE
  `SVFTE_EmitPacketEntities`). Their `UF_PREDINFO` carries the movetype, the
  velocity and, in FTE, the movement, msec and view angles.
  - **Base.** The base is the last state sent, not an acknowledged one. Each
    frame logs the bits it carried. When an acknowledgement skips a frame,
    `SVFTE_DroppedFrame` (QSS) and `SV_CSQC_DroppedPacket` (FTE) OR that frame's
    bits back into the pending ones.
  - **Moving players.** QSS writes their origin every frame anyway, "to cover
    packetloss" (`MSGFTE_DeltaCalcBits`).
  - **Full state.** A full resend is a remove of entity 0. A client that starts
    recording a demo asks for one by acknowledging -1 (QSS `CL_Record_Spawn`,
    FTE `CL_Record_f`).
- **Stats under PEXT2_PREDINFO.** `svc_clientdata` is no longer sent (QSS
  `SV_SendClientDatagram`; FTE `SV_WriteClientdataToMessage`, "making
  svc_clientdata redundant"). Each stat goes unreliably when it changes, and on
  loss it is resent from the same frame log (QSS `SVFTE_WriteStats`, FTE
  `SV_UpdateClientStats`).

### Deliberate deviations

1. **The base is the acknowledged snapshot, not the last one sent.** Icaro
   already deltas entities this way (QW `SV_EmitPacketEntities`), and the
   `clc_delta`, frame ring and flush code exist. A change is repeated until the
   client acknowledges it, about one round trip, which costs a few bytes per
   change. QSS and FTE send it once and resend it on loss. Icaro's client
   programs already use that scheme (`src/server/csqc.ts`). It is the
   alternative if the owner prefers it.
2. **`svc_playerinfo` stays its own message**, rather than players becoming
   entities as in QSS and FTE. Prediction, antilag and the tick origin of other
   players are built on it.
3. **`svc_clientdata` stays one message of the profile's**, not stats. The
   profile owns its fields, and Icaro's stats from `STAT_NONCLIENT` up are
   already sent on change (`svWriteStats`).
4. **The meanings of FitzQuake's `SU_*` and QW's `PF_*` bits change under 1015.**
   A clear bit means "unchanged", not "default". The always-sent fields get bits,
   and the `SU_*2` high bytes give way to shorts. The constant names stay, for
   the 15, 666 and 999 readers.

## Open questions for the owner

1. **`svc_clientdata`'s number.** Keep 15, in the game layer with the profile's
   payload (proposed), or move the delta form to an engine opcode and leave 15
   absolute?
2. **Who diffs the client data.** The profile's own code with `from` and `to`
   arrays (proposed), or an engine diff over a field table the profile declares
   (name, width, getter)? The table makes a new profile shorter to write, but
   every field then goes through one generic path.
3. **Client velocity.** Drop `SU_VELOCITY1` to `3` under 1015 and fill
   `cl.mvelocity` from the receiver's own `svc_playerinfo` velocity, which is
   already there in whole units? That saves 2 to 3 bytes a running snapshot, but
   the view bob would read a finer velocity than NetQuake's chars. Proposed: no,
   not in this step.
4. **`svc_deltapacketentities`' `from` byte.** It repeats the new age byte. Keep
   it and check that they agree (proposed, as it leaves the entity code alone), or
   drop it in the same revision for 1 byte a snapshot?
5. **Value bits in the extension byte.** Is a byte per snapshot acceptable while
   `PF_GIB`, `PF_FLY`, `PF_NOCLIP`, `PF_NOPREDICT` or `PF_TELEPORT` is set, or
   should those bits mean "toggled" instead?
6. **A smaller origin.** A short of 1/64 units when an axis moved less than 512
   would save 2 bytes an axis. Revision 17 chose floats to remove rounding error,
   so this isn't proposed. Should it be measured?
7. **The base: acknowledged or resend-on-loss** (deviation 1)?

## Before it is built

- `tools/netplay/scenarios/baseline.js` should be run before and after on
  `lqdm1`, at 20 and 72 Hz, with and without loss, to replace the arithmetic
  above. Bytes down and the prediction error should both be checked.
- The tests should cover a delta from each kind of base, a refused base, a player
  who enters, leaves and enters again, overflow partway through the players, and
  a recording made over a lossy link that plays to its end.
- The PR that builds this deletes this file and updates the netplay and net
  pages.
