- `architecture-plan.md`, Status and Phase 9's step table, 9.1: the headless
  client joins a room over WebSocket (`headless_init({ websocket: true })`,
  `headless_connect`, stepped on the wall clock by `headless_run`), rooms take
  `-ip`, and `deno task test-net` runs `tests/net/`. The evidence summary's "no
  headless client reaches a remote server" is no longer true.
