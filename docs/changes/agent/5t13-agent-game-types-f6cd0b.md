- `architecture-plan.md`, Phase 5 handover: 5T13 is done. `agent` and `game`
  have no `@ts-nocheck` (about 260 errors fixed: `agent` 205 and `game` 58 once
  the typed `nav`, `menu`, `pr_cmds` and `host_state` were in). `agent` exports
  the option and result types (`AgentAction`, `AgentObserveOpts`,
  `AgentGotoOpts`, `AgentAttackOpts`, `AgentEntity`, `AgentObservation`,
  `AgentMapView`, `AgentRLOpts`, `AgentRLResult`); its public functions and
  constants are unchanged. `server/agent_mcp.ts` still holds the module as
  `any`.
