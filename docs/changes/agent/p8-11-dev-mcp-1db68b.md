- `architecture-plan.md`, Phase 8: 8.11. `deno task dev-mcp`
  (`server/dev_mcp.ts`, in `.mcp.json` as `icaro-dev`) serves the dev-run
  sessions and dev modules over stdio MCP, with no `eval`, `ref` or `checkout`;
  `agent_mcp.ts` is unchanged.
