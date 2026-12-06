- `docs/design/agent-interface.md`, Status: Phase 1 is
  `src/games/quake/agent/agent.ts`, which re-exports the agent modules
  (`Agent_Step` in `agent_observe.ts`, menu and movement commands in
  `agent_nav.ts`, the `rl` tier in `agent_rl.ts`, screenshots in
  `agent_screen.ts`). `Con_SetAgentHook` is in `src/core/console.ts` and
  `SCR_SetAgentHook` is in `src/core/client/gl_screen.ts`.
