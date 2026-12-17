# Net

How messages are packed, sent and read, which protocols the client understands,
and demos as a file format. Rooms, connections between browsers, and prediction
are on [netplay](netplay.md).

Quake's network code (`net_*.c`) hides each kind of connection behind the same few
functions: `Loopback` for single player, `Datagram` for UDP and IPX, and serial
lines in DOS. On top runs one protocol, version 15: the server sends every client
a message a frame with everything it can see, and a demo is those messages saved to a
file. FitzQuake's protocol 666 and RMQ's 999 raised its limits, such as 256 models
and 256 sounds, and QuakeSpasm reads both. Quakespasm-Spiked added FTE's
extensions, which the two sides agree on when they connect.

Icaro keeps the layers but speaks only its own protocol on the wire, because only
Icaro clients and servers talk to each other. It reads the older ones from demos,
so that old recordings still play.

## In the code

- `src/net/`: `driver.ts` (send, receive, poll), `connect.ts` and `dial.ts`
  (connecting), `transports.ts` (which kinds of connection exist), `rooms.ts`
  (the lobby), `loopback.ts`, `msg_read.ts` and `msg_write.ts`, and
  `fake_link.ts` (a bad connection, for testing).
- `src/net/protocol/protocol_defs.ts`: every message number and flag.
- `src/client/net/parse/`: reading the server's messages. `message.ts` is the
  loop and Icaro's own reader, `svc.ts` the handlers, `fte_dp.ts` FTE's and
  DarkPlaces' messages, `stufftext.ts` the commands a server sends and whether
  they are trusted.
- `src/client/demo/readers.ts`: the readers for protocols 15, 666 and 999.
- `src/client/net/demo.ts`: recording and playing demos.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Protocol 15 demos | id | done | with FitzQuake's and Nehahra's messages too; Nehahra's pictures aren't drawn |
| Protocol 666 and 999 demos | QS, IW | done | |
| Demos with FTE extensions, Quakespasm-Spiked's default | QSS | done | one with an extension Icaro can't read is refused |
| Nehahra's, FTE's and DarkPlaces' temporary entities; DarkPlaces' particles | QSS | done | |
| Agreeing on FTE extensions with a server (`cmd pext`, `cl_nopext`) | QSS | missing | Icaro's own protocol has client QuakeC's entities and messages built in |
| Recording demos in protocol 999 (`record`, `src/client/net/record.ts`) | QS, IW | done | built from what the client parsed; other engines should play them, but none has been tried (see Open issues) |
| Protocols BJP3 and DP7 | QSS | missing | |
| `PEXT_CHUNKEDDOWNLOADS`, `PEXT_SHOWPIC`, `PEXT_CUSTOMTEMPEFFECTS` | FTE | missing | |
| QuakeWorld's packets and demos | QW | not planned | its packet format; its ideas are in Icaro's own protocol ([netplay](netplay.md)), and its limit on how fast a client is sent data is ported |

## Open issues

- Recordings are protocol 999, written for QuakeSpasm and Ironwail, but nobody has
  played one in either yet; the tests read them with a reader written from
  QuakeSpasm's source, not with the engines. (unchecked)
  [demo-recording](../design/demo-recording.md) is the design. What a recording
  leaves out: effect bits above the eighth, Icaro's own extension messages
  (static entity scale, entity effects and trails), messages other engines stop
  at, and a game of more than 16 players (`record` refuses it). Stats from 32 up
  and float and string stats go as `//st` and `//sts` comment lines, which
  Icaro's reader applies. An old 1015 recording is refused with a message.
- The tests play one recorded demo to its end, a protocol 999 one from
  Quakespasm-Spiked, and read the messages of two of LibreQuake's (15 and 999). No
  recorded 666 demo has been tried, nor one that scales entities. (unchecked)
- `connect.ts`, `socket_pool.ts` and `src/games/shared/protocol.ts` were left out
  when the network code was compared with FTEQW's.

## Decisions

- Playing on other engines' servers isn't a goal. A server that names any
  protocol but Icaro's is refused. `sv_protocol` takes QuakeSpasm's values and
  changes nothing.
- `net_messagetimeout` is 65 seconds, as in QuakeWorld; id and QuakeSpasm wait
  300.

## Design notes

[protocol-design](../design/protocol-design.md): the other engines' extensions,
and why each protocol has its own reader.
