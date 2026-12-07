- `architecture-plan.md`, Status: 10.9b is done: the agent is in
  `src/core/agent/`, the dedicated server doesn't load it, and
  `server/tests/dedicated_server_graph_test.js` checks that. The Status
  paragraph starting "Inside `src/`" still names `games/quake/agent/`. The 10.3
  paragraph's "It still imports the agent, until 10.9b" needs updating:
  `engine_start.ts` still imports the agent, but from `core/`, no longer from a
  game.
