# Agent

How programs and AI agents play the game, and the tools for building the engine
itself. All of it is Icaro's own: Quake had only demos and bots written in
QuakeC. The aim is an engine that language models can drive cheaply in text, and
that reinforcement learning can step fast, as ViZDoom does for Doom.

## In the code

- `apps/headless/agent/`: the agent API (`api.ts`), its observations, its
  macros and walk graph, and the numeric tier (`reinforcement.ts`).
- `apps/headless/host.ts`: the whole game under Deno, with no rendering.
- `apps/headless/agent_mcp.ts` and `agent_mcp_http.ts`: the MCP server.
- `apps/web/src/webmcp.ts`: the same for a browser's own agent.
- `tools/agent/`: a Gymnasium environment and a walk-graph builder.
- `apps/headless/dev/` and `tools/dev/`: the developer tools.
- Tests: `apps/headless/tests/`, `apps/web/tests/`, `tools/tests/`.

## How an agent plays

The API is `window.icaro` in a page (`icaro.help()` prints its usage), the same
module under Deno, and the MCP server's tools (`deno task agent-mcp`). An agent
reads a text observation: its own state, the entities it can see, recent events,
any open menu, and an ASCII map if it asks. It acts by holding buttons and
turning for a number of tics.

There are two clocks. In **lockstep** the game stands still until the agent
steps it, one 1/72 s tic a frame, so a seeded run repeats exactly. In
**realtime** it runs as for a player. A page runs its server in a Worker, so it
needs `?agent=lockstep` or `?agent=realtime` to give the agent a link to it;
without one, a lockstep step throws.

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| Observe, step, console commands and menus | done | every menu a player can reach has rows |
| `goto`, `attack` and `turn_to` macros | partial | `goto` and `attack` need lockstep |
| `use` macro | partial | not an MCP tool |
| Numeric tier for reinforcement learning, with pixels | done | |
| MCP server over stdio and loopback HTTP | done | the headless host only, so its `screenshot` always returns an error |
| WebMCP tools (`webmcp 1`) | done | off by default, and no link or remote server can turn it on |
| Gymnasium environment | partial | one environment, no scenario files |
| A fair-play profile for benchmarks | missing | `attack` aims for the agent |
| MCP App view | missing | |
| Macros in realtime | missing | |
| Vectorised environments and a training run | missing | |
| Dev sessions, headless or in a browser | done | `deno task dev-run`, `dev-tour`, `dev-compare`, `dev-mcp`, `bench-ab`; see [tools/dev](../../tools/dev/README.md) |

## In flight and planned

- Planned: finish the agent API and the MCP server, including the design's `act`
  tool.
- Planned: measure which observation an agent plays best with, in tokens and in
  success a level.

## Open issues

- `goto` stalled on id1's `e1m1` at a secret door that opens when shot, and at a
  door opened by a trigger that the walk graph doesn't list. (unchecked)
- The walk graph knows Quake's doors, lifts, buttons and teleporters by class
  name, so a game with its own names gets less help.
- Lockstep writes the cvars it pins directly, so QuakeC's `autocvar_` globals
  don't see the pinned values.
- The observation carries no schema version; only `rl_spec` has one.
- `cmd` guesses how long to wait for a remote server's reply. (unchecked)
- Content other than LibreQuake has been played over MCP for only a second.
  (unchecked)
- Nothing in `tools/agent/` is linted or run in CI.
- No test covers the numeric tier's `secret` reward weight, weapon impulses, or
  the signs of strafe and look. (unchecked)
- Undecided: whether `window.icaro` should need `?agent=` in production, and
  whether a benchmark should see other players as NetQuake or as QuakeWorld
  shows them.

## Decisions

- The debugging globals on the page (`window.cl`, `localServer`, `scene` and the
  rest) stay in production builds. They aren't part of the dev tools.
- MCP over HTTP listens on `127.0.0.1` only, with a token and an Origin check.
- Agents and bots don't join public rooms.
- Dev tools are never console commands, cvars, builtins or protocol messages.
  Their writes need this process to run the server, with only loopback clients.
- No baseline images are committed.

## Design notes

[agent-interface](../design/agent-interface.md).
