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
- `src/net/protocol/protocol_defs.ts`: every message number and flag.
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
| DarkPlaces' particle messages (60 to 62) | QSS, DP | partial | under the wrong numbers; see Open issues |
| FitzQuake's fog, skybox and `bf` messages and Nehahra's pictures, sent by a mod in play | QS, QSS | missing | read in demos only; see Open issues |
| Agreeing on FTE extensions with a server (`cmd pext`, `cl_nopext`) | QSS | missing | Icaro's own protocol has client QuakeC's entities and messages built in |
| Demos in protocols BJP3 and DP7 | QSS | missing | refused |
| Demos with `PEXT_CHUNKEDDOWNLOADS`, `PEXT_SHOWPIC` or `PEXT_CUSTOMTEMPEFFECTS` | FTE | missing | refused, as in Quakespasm-Spiked |
| Recording a demo that other engines can play | QS, IW | missing | recordings are in Icaro's protocol, and play only in a build with the same revision |
| QuakeWorld's packets and demos | QW | not planned | its packet format; its ideas are in Icaro's own protocol ([netplay](netplay.md)), and its limit on how fast a client is sent data is ported |

## Open issues

- Recordings are in Icaro's own protocol, so other engines can't play them, and
  Icaro can't after its revision changes. [demo-recording](../design/demo-recording.md)
  is the accepted design for recording in protocol 999.
- The tests play one recorded demo to its end, a protocol 999 one from
  Quakespasm-Spiked, and read the messages of two of LibreQuake's (15 and 999). No
  recorded 666 demo has been tried, nor one that scales entities. (unchecked)
- A mod that writes FitzQuake's `svc_skybox` (37), `svc_bf` (40) or `svc_fog` (41), or
  Nehahra's picture messages (35 and 36), ends the game with "Illegible server
  message": Icaro's own reader has none of them. Nehahra writes 35 to 37.
- DarkPlaces' particle messages have the wrong numbers. It, FTE and
  Quakespasm-Spiked use 60 for a trail, 61 for a point and 62 for a point with no
  velocity; Icaro has 60 and 61 for the points and 62 for the trail. A demo from one
  of them shows the wrong effect or ends with an error, and so does a mod that
  writes the bytes itself.
- A reliable message (chat, a name, a forwarded command) that the server reads after a
  move in the same frame clears the snapshot the client asked to be sent changes from
  (`deltaSequence`, `src/server/player.ts`), so the next one is sent whole.
  QuakeWorld puts both in one packet, so it clears it once.
- `netSendToAll` waits up to 5 seconds in a loop, at a level change and when the server
  stops. In a browser nothing can drain while it loops, so one player whose connection is
  backed up should freeze the host for all of it. (unchecked in a browser)
- A server queues up to 1,024 messages from a client, each up to 64,000 bytes,
  with no limit on their total size.
- `playdemo` can't open a loose `.dem` that has yet to be fetched: it says
  "couldn't open". Demos in paks play. (unchecked)
- `connect.ts` has been compared with only part of FTEQW's connecting code.

## Decisions

- Playing on other engines' servers isn't a goal. A server that names any
  protocol but Icaro's is refused. `sv_protocol` takes QuakeSpasm's values and
  changes nothing.
- `net_messagetimeout` is 65 seconds, as in QuakeWorld; id and QuakeSpasm wait
  300.

## Design notes

[protocol-design](../design/protocol-design.md): the other engines' extensions,
and why each protocol has its own reader.
