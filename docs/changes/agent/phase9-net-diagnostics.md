- `architecture-plan.md`, Phase 9: 9.12 **Done**: `showpackets`, `showdrop`,
  `r_netgraph`, and loss on your own scoreboard row and in `ping`, counted from
  the transports' sequence numbers (server to client only). Loss toward the
  server and other players' loss are not shown: both need a protocol change.
- `design/multiplayer-design-2026-12.md`, gaps: G5 partly closed, for the
  client's inbound direction. A client that reads more slowly than the server
  sends still counts coalesced snapshots as lost (31 % at 15 fps against a
  20 Hz room with no network loss). No choke display (there is no rate limit).
