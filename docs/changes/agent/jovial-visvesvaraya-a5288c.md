- `architecture-plan.md`, Phase 9, item 14: the `net_fakelag` bug is fixed. A
  delayed move is recorded with the sequence the driver sends it with, and each
  ack is held back with the snapshot it came on.
- `netplay-baseline-2026-12.md`, finding 2: fixed. The cvar numbers in its table
  predate the fix.
  Rerun at lag 200, 4 clients, clean, `cvars` against `socket`: error p95 5.4
  against 4.8 at 20 Hz (0.5 against 1.5 at 72 Hz, where the socket also meets
  finding 3), client ping 426 to 446 ms against 415 to 423.
