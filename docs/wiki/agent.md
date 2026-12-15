# Agent

How programs and AI agents play the game (the agent API and MCP), and the tools
for building the engine itself. All of it is Icaro's own.

## In the code

- `apps/headless/agent/`: the API (`api.ts`), macros, the walk graph, the `rl`
  tier.
- `apps/headless/host.ts`: the game under Deno with no rendering.
- `apps/headless/agent_mcp.ts` and `agent_mcp_http.ts`: the MCP server.
- `apps/web/src/webmcp.ts`; `tools/agent/` (Gymnasium, nav builder).
- `apps/headless/dev/` and `tools/dev/`: the developer tools.
- Tests: `apps/headless/tests/`,
  `apps/room-server/tests/`, `tools/tests/`.

## Features

| Feature | Status | Notes / PR |
| --- | --- | --- |
| `window.icaro`: observe, step and console commands | done | text tiers, events, menu text; #286 |
| Lockstep and realtime clocks | done | lockstep runs one 1/72 s tic per frame. On a page with a server Worker it needs `?agent=` (the agent's link to the Worker): without it a lockstep step throws, naming `?agent=lockstep` or `?agent=realtime` |
| ASCII map and screenshots | done | screenshots in the browser only; #246 |
| `goto`, `attack` and `turn_to` macros | partial | #194, #237; `goto` and `attack` need lockstep |
| `use` macro and menu row labels | partial | #556; `use` isn't an MCP tool. `menu()` throws, without pressing enter and with the cursor put back, on a row the cursor can't reach (a status line, a heading, the credits). Every menu a player can reach has rows (`ClientMenuRow` in `game_module.ts`); a slider's value is in its cvar's units, between `min` and `max`, or the text its page prints with no ends (Advanced), a text row has a `caret`, a picture row's value is its pak path |
| Numeric `rl` tier, pixel buffers, render skip | done | #243, #558 |
| Headless host, seeded randomness and clock | done | #190, #191 |
| MCP server over stdio and loopback HTTP, any local content | done | headless host only; #325, #599 |
| Gymnasium environment | partial | #244; one environment, no scenario files |
| WebMCP tools (`webmcp 1`) | done | off by default; no URL or remote server can set it |
| `llms.txt` | done | #556 |
| Fair-play benchmark profile | missing | `attack` aims for the agent |
| Rerelease `.nav` loader | done | the parser, `src/fs/nav/kex_nav.ts`; the server loads the map's graph at spawn into `sv.nav`, ties its edicts to entities and builds a nearest-node grid, `src/server/nav_graph.ts`; nothing reads it until `ex_walkpathtogoal` ([design](../design/rerelease-bots-nav.md)); #1037, #1052 |
| MCP App view | missing | |
| Scripted dev sessions, headless or browser | done | `deno task dev-run`, `dev-tour`; #516, #523 |
| Dev MCP server; inspect cvars, edicts and views | done | `deno task dev-mcp`; #514, #542; `open`'s `checkout` runs a worktree's code (#1009) |
| Compare a build or a benchmark with a commit | done | `dev-compare`, `bench-ab`; #541, #543 |

## Open issues

- `goto` stalled on id1 `e1m1` at a shoot-to-open secret door (#50, from
  inside) and at a door opened by a trigger the walk graph doesn't list (#65).
  (unchecked)
- The walk graph knows Quake's doors, lifts, buttons and teleporters by class
  name, so a game with its own names gets less help.
- Lockstep pins cvars by writing them directly, so QuakeC's `autocvar_`
  globals don't see the pinned values.
- The observation carries no schema version; only `rl_spec` has one.
- `cmd` guesses how long to wait for a remote server's reply; it hasn't been
  checked against one. (unchecked)
- Content other than LibreQuake has been played over MCP for only a second.
  (unchecked)
- `tools/agent/icaro_env.py` isn't linted or run in CI.
- The MCP server has no `act` tool.
- No test covers the `rl` tier's `secret` reward weight, weapon impulses, or
  strafe and look signs. (unchecked)

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| Finish the agent API and MCP | later | third in the old plan order (`docs/vision.md`, deleted 2026-12-12) |
| Macros in realtime mode | missing | |
| Vectorised environments and a training run | missing | |
| Measure which observation an agent plays best with | later | tokens and success per level |

Undecided: whether `window.icaro` should need `?agent=` in production, and
whether a benchmark should see other players as NetQuake or QuakeWorld shows
them.

## Decisions

- The debugging page globals (`window.cl`, `localServer`, `scene` and the rest) stay in
  production builds. They aren't part of the dev tools.
- MCP over HTTP listens on `127.0.0.1` only, with a token and an Origin check.
- Bots don't join public lobby rooms.
- Dev tools are never console commands, cvars, builtins or protocol messages,
  and their writes need this process to run the server with only loopback
  clients.
- No baseline images are committed.

## Design notes

[agent-interface](../design/agent-interface.md);
[agent-tools-design](../design/agent-tools-design-2026-12.md);
[rerelease-bots-nav](../design/rerelease-bots-nav.md);
[`tools/dev`](../../tools/dev/README.md).
