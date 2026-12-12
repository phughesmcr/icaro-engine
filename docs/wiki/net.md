# Net

Quake's side of the wire: the NetQuake network layer, message encoding, the
protocols the client reads and demos as a format. Icaro's own protocol,
transports, rooms and prediction are on [netplay](netplay.md).

## In the code

- `src/core/net/`: `net_main.ts` (drivers, sockets, `slist`), `net_loop.ts`.
- `src/core/common/`: `protocol_defs.ts` and `msg*.ts`;
  `src/games/shared/protocol.ts` re-exports the protocol for games.
- `src/core/client/`: `cl_parse.ts` (one reader per protocol), `cl_fte.ts`
  (FTE extensions) and `cl_demo.ts`.
- Tests: `tests/core/net/`, `tests/core/client/`.

## References

`WinQuake/net_*.c`, `cl_parse.c` and `cl_demo.c`. Protocols 666 and 999 follow
QuakeSpasm and Ironwail; FTE extensions follow Quakespasm-Spiked.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Protocol 15 demos | id | done | |
| Protocol 666 and 999 demos | QS, IW | done | #278 |
| FitzQuake's svcs under protocol 15, and Nehahra's | QS, QSS | done | #837; Nehahra's pictures are parsed, not drawn |
| Nehahra, FTE and DarkPlaces temp entities | QSS | done | #848 |
| DarkPlaces precache and particle messages | QSS | done | #841 |
| Demos with FTE extensions (Quakespasm-Spiked's default) | QSS | done | #914; unread extension bits are refused (#865) |
| FTE extension handshake (`cmd pext`, `cmd protocols`) and `cl_nopext` | QSS | missing | CSQC entities and game packets are errors |
| Protocols BJP3 and DP7 | QSS | missing | |
| `PEXT_CHUNKEDDOWNLOADS`, `_SHOWPIC`, `_CUSTOMTEMPEFFECTS` | FTE | missing | |
| QuakeWorld's packet format and block sequence CRC | id | not planned | only its rate checks are ported |

## Open issues

- Joining a server that expects FTE's extensions, without the handshake, hasn't
  been compared.
- The tests play one recorded demo, a protocol 999 one from Quakespasm-Spiked.
  No recorded 666 demo, nor one that uses entity scale, has been tried.
- The FTEQW review didn't cover `net_connect.ts`, `net_qsocket.ts` or
  `games/shared/protocol.ts`.

## Decisions

- Servers send only `PROTOCOL_ICARO`. Protocols 15, 666 and 999 are read, never
  sent. The `sv_protocol` command accepts QuakeSpasm's values and changes
  nothing (#PRNUM).
- Only Icaro clients and servers talk to each other. Playing on native engines'
  servers is not a goal.
- `net_messagetimeout` defaults to 65, as in QuakeWorld; id and QuakeSpasm
  use 300.

## Design notes

[protocol-design](../design/protocol-design.md): the other engines' extension
schemes and the reader for each protocol.
