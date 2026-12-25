# tools

Developer tools. None of them ships with the game. Each folder's README, where
it has one, says how to run it; `deno.json` has a task for the common ones.

- `bench/`: benchmarks (`deno task bench-ab`). `render` and `world` have
  no checksum.
- `browser/`: the Playwright smoke test and performance harness
  (`deno task smoke`, `deno task perf`).
- `client-build/`: builds the browser client and Icaro's paks into `apps/web/dist/`
  (`deno task client-build`, `client-build-game`), and zips a game's build for
  itch.io (`client-build-itch`).
- `dev/`: scripted engine sessions and their tools (`dev-run`, `dev-tour`,
  `dev-compare`, `bench-ab`), and the MCP server over them (`agent-mcp-dev`).
- `formats/`: writers for Quake's file formats and PNG, used by the base's
  generators (`content/base/gen/`), the client build and tests; `pak_folder.js` packs a
  folder (`deno task pak`).
- `lint/`: the lint plugins `deno.json` loads (`deno task lint`).
- `netplay/`: a room and several headless clients with injected latency and
  loss, and what each measured (`deno task netplay`); a browser-hosted room in
  two headless pages (`deno task netplay-browser`).
- `tests/`: the tools' tests.
- `vite/`: the plugins `vite.config.ts` loads.
- `fetch_data.js`: downloads the pinned LibreQuake (`deno task fetch-data`).
- `layer_graph.ts`: the import layers and name rules CI enforces (`deno task layers`).
