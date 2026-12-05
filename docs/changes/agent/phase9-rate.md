- `architecture-plan.md`, Phase 9, row 9.13: **Done**: a `rate` byte budget per
  client (QW `Netchan_CanPacket`, default and most 100000 bytes a second),
  held back snapshots counted in `svc_chokecount` (`PROTOCOL_ICARO` revision 4)
  and shown by `showdrop`, `r_netgraph` and `ping`, `net_messagetimeout` 65, a
  move flood limit of 90 a second with a burst of 144, and
  `SV_ClientCommandAllowed` matching whole words.
- `architecture-plan.md`, Status: 9.13 is done; take it out of "Still to come".
- `design/multiplayer-design-2026-12.md`, gaps table, G7: **Fixed** (9.13) in
  part: the timeout is 65 s and moves have a flood limit. The ping echo in
  `clc_move` can still be forged.
- `design/multiplayer-design-2026-12.md`, gaps table, G10: **Fixed** (9.13):
  QW's `rate` budget and choke count. WebSocket's "unreliable" lane is still
  TCP.
- `architecture-plan.md`, Phase 9, "Still to come" (follow-up of 9.13): with a
  low `rate`, prediction error grows because `cl_pred.ts` takes the gap between
  snapshots as the server's frame; it should divide each gap by one more than
  the snapshot's `svc_chokecount`.
