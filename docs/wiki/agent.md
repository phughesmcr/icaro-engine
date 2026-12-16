# Agent

How programs and AI agents play the game, and the tools for building the engine
itself. All of it is Icaro's own: Quake had only demos and bots written in
QuakeC. The aim is an engine that language models can drive cheaply in text. An
interface for training machine-learning models on numbers was built and then removed
on 16 December 2026, because nothing used it.

## In the code

- `apps/headless/agent/`: the agent API (`api.ts`), its observations, its macros and
  walk graph.
- `apps/headless/host.ts`: the whole game under Deno, with no rendering.
- `apps/headless/agent_mcp.ts`: the MCP server.
- `tools/agent/`: a walk-graph builder.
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
| Reading the picture as pixels, and stepping without drawing | done | |
| MCP server over stdio | done | the headless host only, so its `screenshot` always returns an error |
| A fair-play profile for benchmarks | missing | `attack` aims for the agent |
| MCP App view | missing | |
| Macros in realtime | missing | |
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
- The observation carries no schema version.
- `tools/agent/nav_build.js` isn't linted or run in CI.
- `cmd` guesses how long to wait for a remote server's reply. (unchecked)
- Content other than LibreQuake has been played over MCP for only a second.
  (unchecked)
- Undecided: whether `window.icaro` should need `?agent=` in production, and
  whether a benchmark should see other players as NetQuake or as QuakeWorld
  shows them.

## Decisions

- The debugging globals on the page (`window.cl`, `localServer`, `scene` and the
  rest) stay in production builds. They aren't part of the dev tools.
- Agents and bots don't join public rooms.
- Dev tools are never console commands, cvars, builtins or protocol messages.
  Their writes need this process to run the server, with only loopback clients.
- No baseline images are committed.

## Design notes

[agent-interface](../design/agent-interface.md).
