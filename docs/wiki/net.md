# Net

Quake's side of the wire: the NetQuake network layer, message encoding, the
protocols the client reads and demos as a format. Icaro's own protocol,
transports, rooms and prediction are on [netplay](netplay.md).

## In the code

- `src/net/`: `driver.ts` (send, receive, init, poll), `dial.ts` (connecting),
  `commands.ts` (console commands, `slist`), `fake_link.ts` (fake network
  conditions), `transports.ts` (the registered transports), `rooms.ts` (lobby servers and rooms), `loopback.ts` and `msg*.ts`; `protocol/protocol_defs.ts`, which `src/games/shared/protocol.ts`
  re-exports for games.
- `src/client/net/`: `fte.ts` (FTE extensions), `demo.ts`, and `parse/`, the
  server message parser: `message.ts` (the message loop, Icaro's reader,
  svc_serverinfo), `reader.ts` (a reader's shape and handler table), `svc.ts`
  (the svc handlers), `entities.ts`,
  `clientdata.ts`, `effects.ts` (sounds, particles, statics), `fte_dp.ts` (FTE
  and DarkPlaces messages), `signon.ts` (keepalives, the `PROTOCOL_ICARO`
  hello), `state.ts`, `entity_ext.ts` (entity scale, think intervals and
  effects) and `stufftext.ts` (stuffed text and its trust).
- `src/client/demo/`: `readers.ts`, the readers for protocols 15, 666 and 999,
  which only a demo carries (stage 5 PR 8).
- Tests: `tests/net/`, `tests/client/net/`.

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

- The tests play one recorded demo, a protocol 999 one from Quakespasm-Spiked.
  No recorded 666 demo, nor one that uses entity scale, has been tried.
- The FTEQW review didn't cover `connect.ts`, `socket_pool.ts` or
  `games/shared/protocol.ts`.

## Decisions

- Servers send only `PROTOCOL_ICARO`. Protocols 15, 666 and 999, and FTE's
  extension words, are read only from a demo and never sent: a server's
  `svc_serverinfo` or `svc_version` naming one is refused, as an unknown
  version is, and a new connection starts on Icaro's reader whatever a demo
  left (stage 5 PR 9). The `sv_protocol` command accepts QuakeSpasm's values
  and changes nothing (#1113).
- Only Icaro clients and servers talk to each other. Playing on native engines'
  servers is not a goal.
- `net_messagetimeout` defaults to 65, as in QuakeWorld; id and QuakeSpasm
  use 300.

## Design notes

[protocol-design](../design/protocol-design.md): the other engines' extension
schemes and the reader for each protocol.
