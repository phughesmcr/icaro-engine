// agent_mcp_test.js again with the server in a Worker (-serverworker): the
// same calls give the same results in both modes.

import { assert } from "../../../tests/support/assert.ts";
import { agent_mcp_parse_args, agent_mcp_set_content } from "../agent_mcp.ts";

agent_mcp_set_content(await agent_mcp_parse_args(["-serverworker"]));
await import("./agent_mcp_test.js");

Deno.test("agent_mcp: the server ran in a Worker", async () => {
  const api = await import("../agent/api.ts");
  assert(api.agentServerWorker() !== null, "no Worker: the server was here");
});
