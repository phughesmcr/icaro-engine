- `design/agent-interface.md`, Status, "Not built yet": nothing of the adapters.
  The MCP server's HTTP transport is built (`server/agent_mcp_http.ts`).
- `design/agent-interface.md`, Status, "MCP server": `server/agent_mcp.ts`
  serves stdio (`deno task agent-mcp`) and Streamable HTTP on `127.0.0.1`
  (`--http`, `server/agent_mcp_http.ts`, the 2025 revisions only). In place of
  "It has no Streamable HTTP transport or `act` yet; the SDK's
  `createMcpHandler` is the way to add HTTP": it has no `act` yet; HTTP uses the
  SDK's `WebStandardStreamableHTTPServerTransport`, tested in
  `tests/agent_mcp_http_test.js`.
- `docs/README.md`, the `design/agent-interface.md` line: "the MCP server (stdio
  and HTTP)" in place of "the stdio MCP server".
- `architecture-plan.md`, Phase 9, step 9.7: done. MCP over HTTP serves the
  play server's tools on `127.0.0.1` as decision 3 sets.
