# tools

Developer tools. None of them ships with the game. Each folder's README, where
it has one, says how to run it; `deno.json` has a task for the common ones.

- `agent/`: the offline navigation-graph builder (`nav_build.js`) and the
  Gymnasium env (`icaro_env.py`) for agents and RL (`docs/design/agent-interface.md`).
- `bench/`: benchmarks with checksums (`deno task bench-ab`).
- `browser/`: the Playwright smoke test and performance harness
  (`deno task smoke`, `deno task perf`).
- `dev/`: scripted engine sessions and their tools (`dev-run`, `dev-tour`,
  `dev-compare`, `bench-ab`, `ref`), and the MCP server over them (`dev-mcp`).
- `formats/`: writers for Quake's file formats and PNG, used by the base's
  generators (`content/base/gen/`), the client build and tests; `pak_folder.js` packs a
  folder (`deno task pak`).
- `netplay/`: a room and several headless clients with injected latency and
  loss, and what each measured (`deno task netplay`); a browser-hosted room in
  two headless pages (`deno task netplay-browser`).
- `room/`: room-server load and memory probes.
- `wiring_snapshot.ts`: what each root's imports and compose wire into the
  engine's port records. `wiring_snapshot.txt` is the baseline a change is
  compared with (`docs/design/stage-2-wiring.md`).
- `tests/`: the tools' tests.
- `archive/`: the WebRTC spike (`docs/design/browser-hosted-rooms.md`).
- `layer_graph.js` and `layer_baseline.txt` (`deno task layers`), `worktree_setup.js`
  (`deno task worktree-setup`) and `check_container_image.sh`
  (`deno task image-check`).
