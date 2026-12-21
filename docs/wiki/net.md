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
  stops; scale is kept), messages other engines stop at, and a game of more than 16 players (`record` refuses it). Stats from 32 up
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

- Playing on other engines' servers isn't a goal. A server that names any
  protocol but Icaro's is refused. `sv_protocol` takes QuakeSpasm's values and
  changes nothing.
- `net_messagetimeout` is 65 seconds, as in QuakeWorld; id and QuakeSpasm wait
  300.

## Design notes

[protocol-design](../design/protocol-design.md): Icaro's two layers of messages,
the hello, why each protocol has its own reader, and the game profiles still to
build.
