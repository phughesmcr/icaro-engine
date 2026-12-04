- `architecture-plan.md`, Status: one static import cycle is back, by choice:
  `games/quake/agent.ts` with `agent_nav.ts`, `agent_map.ts`, `agent_rl.ts` and
  `agent_screen.ts`. The modules call `agent.ts`'s clock, actions and
  observations, and it re-exports them. None reads another's export at load
  time.
