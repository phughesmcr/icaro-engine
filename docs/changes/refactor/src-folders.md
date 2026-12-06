- `docs/README.md`, index (`design/agent-interface.md`): Built: Phase 1
  (`src/games/quake/agent/agent.ts`), headless play, the MCP server (stdio and
  HTTP), seeded randomness, the navigation graph (`src/games/quake/agent/nav.ts`,
  built offline by `tools/agent/nav_build.js` and at map load in agent games),
  the `goto`, `turn_to` and `attack` macros, the `map`, `rl` and browser-only
  `screen` tiers, and a Gymnasium env (`tools/agent/icaro_env.py`).
