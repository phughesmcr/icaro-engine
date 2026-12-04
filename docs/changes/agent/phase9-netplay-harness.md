- `architecture-plan.md`, Phase 9, step 9.4: the harness is built.
  `deno task netplay <script>` runs one room on `127.0.0.1` and 1 to 16
  headless clients, each with its own `net_fakelag`, `net_fakejitter`,
  `net_fakeloss` and seed, and prints per client the prediction error,
  remote-player steps, bytes each way and loss (`tools/netplay/README.md`).
  Clients join one at a time: Icaro's base maps have one spawn and no
  telefrag, so players who join onto it are stuck in each other (a base-content gap to fix). It measures
  neither room CPU nor input edges, and can't set the room's `sys_ticrate`.
