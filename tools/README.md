# tools

Developer tools. None of them ships with the game. Each folder's README, where
it has one, says how to run it; `deno.json` has a task for the common ones.

- `agent/`: the offline navigation-graph builder (`nav_build.js`) and the
  Gymnasium env (`icaro_env.py`) for agents and RL (`docs/design/agent-interface.md`).
- `bench/`: benchmarks (`deno task bench-ab`). `load`, `render` and `world`
  have no checksum, and `bench-ab` doesn't run `load`.
- `browser/`: the Playwright smoke test and performance harness
  (`deno task smoke`, `deno task perf`).
- `client-build/`: builds the browser client and Icaro's paks into `apps/web/dist/`
  (`deno task client-build`, `client-build-game`).
- `dev/`: scripted engine sessions and their tools (`dev-run`, `dev-tour`,
  `dev-compare`, `bench-ab`, `ref`), and the MCP server over them (`dev-mcp`).
- `formats/`: writers for Quake's file formats and PNG, used by the base's
  generators (`content/base/gen/`), the client build and tests; `pak_folder.js` packs a
  folder (`deno task pak`).
- `netplay/`: a room and several headless clients with injected latency and
  loss, and what each measured (`deno task netplay`); a browser-hosted room in
  two headless pages (`deno task netplay-browser`).
- `tests/`: the tools' tests.
- `vite/`: the plugins `vite.config.ts` loads.
- `fetch_data.js`: downloads the pinned LibreQuake (`deno task fetch-data`).
- `layer_graph.js` and `layer_baseline.txt` (`deno task layers`) and `check_container_image.sh`
  (`deno task image-check`).
