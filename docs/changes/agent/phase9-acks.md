- `architecture-plan.md`, Phase 9, row 9.11: **Built, thresholds not all
  met**: `PROTOCOL_ICARO` revision 3 numbers the moves (`svc_moveack`), a fast
  server's state is replayed past its acknowledged move by the server time it
  holds, and a correction decays in the drawn view. In the harness at 72 Hz
  (lag 100, jitter or bad), the replay's correction of the view got much
  smaller. The error per acknowledged move, which the step's thresholds name,
  fell less and misses them: the client can't tell which frame read a move.
- `architecture-plan.md`, Status: 9.11 is built; its per-ack thresholds at
  72 Hz with jitter are open.
- `design/multiplayer-design-2026-12.md`, gaps table, G4: **Partly fixed**
  (9.11): exact acks, and a correction decays instead of snapping. At 72 Hz
  with jitter, server frames that read no move or several still leave an error
  per acknowledged move. A server that ran one queued move a frame might remove
  it (not tried).
