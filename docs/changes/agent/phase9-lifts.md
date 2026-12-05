- `architecture-plan.md`, Phase 9, row 9.17: **Done**: the client takes
  each lift's and door's velocity from the last two snapshots, moves it on
  during the replay and draws it at the view's time, 48 units past the snapshot
  at most. On a lift the mean error is at most 1 unit and p95 at most 1.5 in 10
  of 12 cells; the two misses are at speed 400. At speed 400, 20 Hz and 100 ms
  of lag the view can snap about 70 units as a lift starts.
- `architecture-plan.md`, Status: 9.17 is done; take it out of "Still to come".
- `design/multiplayer-design-2026-12.md`, gaps table, G11: **Fixed** (9.17) for
  brushes that move in a straight line. Turning brushes aren't predicted, a
  start or stop can't be seen ahead, and players and items riding a lift are
  still drawn at their snapshot positions.
