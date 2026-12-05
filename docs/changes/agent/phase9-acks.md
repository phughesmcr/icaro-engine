- `architecture-plan.md`, Phase 9, row 9.11: **Done**, judged by the drawn
  view: `PROTOCOL_ICARO` revision 3 numbers the moves (`svc_moveack`), a fast
  server's state is replayed past its acknowledged move by the server time it
  holds, and a correction decays in the drawn view. The user decided on
  2026-12-05 that 9.11 is judged by the drawn view's correction, not by the
  error per acknowledged move that the row's thresholds name. At 72 Hz with
  jitter that per-move error still misses them. The gap stays open, and a server
  change is left for later, only if play shows a problem.
- `architecture-plan.md`, Status: 9.11 is done; take it out of "Still to come".
- `design/multiplayer-design-2026-12.md`, gaps table, G4: **Fixed** (9.11) for
  the drawn view: exact acks, and a correction decays instead of snapping. The
  error per acknowledged move at 72 Hz with jitter stays open: likely the
  server runs one frame a tick however many moves it read, and the client can't
  tell which frame read a move.
