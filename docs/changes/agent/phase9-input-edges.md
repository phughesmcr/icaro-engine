- `architecture-plan.md`, Phase 9, step 9.8 row: a server reads every queued
  move (up to 32 in a row) and holds for that frame any button one of them
  pressed; no wire change.
- `design/multiplayer-design-2026-12.md`, Gaps, G1 row: fixed. A server no
  longer keeps only the newest move, and its read loop no longer stops at the
  first unreliable message.
