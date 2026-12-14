// agent_attack_test.js again with the server in a Worker: the same fights end
// the same ways.

import { assert } from "../../../../tests/support/assert.ts";
import { agentServerWorker } from "../../agent/server_link.ts";
import {
  agent_mcp_parse_args,
  agent_mcp_set_content,
} from "../../agent_mcp.ts";

agent_mcp_set_content(await agent_mcp_parse_args(["-serverworker"]));
await import("./agent_attack_test.js");

Deno.test("agent attack: the server above ran in a Worker", () => {
  assert(agentServerWorker() !== null, "no Worker");
});
