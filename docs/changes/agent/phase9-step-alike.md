- `architecture-plan.md`, Phase 9, row 9.10: **Done**: against a server whose
  frames are longer than 1/48 s the client replays in server frames (decision
  11, option c). Client only: the frame's length and phase come from snapshot
  times and acks, so no server or wire change and no `ICARO_REVISION` bump.
  Harness prediction error p95 on a 20 Hz room, clean, lag 100, fell from 4.7
  to 5.3 units to 0.4.
- `architecture-plan.md`, Status: 9.10 is done; take it out of "Still to come".
- `design/multiplayer-design-2026-12.md`, gaps table, G2: **Fixed** (9.10): the
  client replays in server frames against a slow server (`cl_pred.ts`
  `CL_PredictMove`).
