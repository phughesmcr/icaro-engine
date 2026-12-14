// agent_mcp_test.js again with the server in a Worker (-serverworker): the
// same calls give the same results in both modes.

import { assert } from "../../../tests/support/assert.ts";
import {
  agent_mcp_engine,
  agent_mcp_parse_args,
  agent_mcp_set_content,
} from "../agent_mcp.ts";
import { agentEdictCount } from "../agent/server_link.ts";

agent_mcp_set_content(await agent_mcp_parse_args(["-serverworker"]));
await import("./agent_mcp_test.js");

Deno.test("agent_mcp: the server ran in a Worker", async () => {
  const api = await import("../agent/api.ts");
  assert(api.agentServerWorker() !== null, "no Worker: the server was here");
});

// use reads edicts and traces a line on the server (the useTrace probe)
Deno.test({
  name: "agent_mcp: use presses a shot button through the Worker",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { agent } = await agent_mcp_engine();
    await agent.agentNewGame("lq_e1m3", 1);
    await agent.agentCommand("god");
    await agent.agentCommand("notarget");
    await agent.agentCommand("setpos 2720 -96 89"); // by button #19
    await agent.agentStep({}, 72);
    const out = await agent.agentUse(19, { ents: 0, stop_on_enemy: false });
    assert(out.startsWith("use #19 button: fired "), out);
  },
});

Deno.test({
  name: "agent_mcp: a realtime observe asks the Worker for its edicts",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { agent } = await agent_mcp_engine();
    agent.agentServerLink(agent.agentServerWorker()); // drops the records
    agent.agentAttach("realtime");
    try {
      assert(agentEdictCount() === 0, "records left over");
      agent.agentObserve();
      for (let i = 0; i < 100 && agentEdictCount() === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert(agentEdictCount() > 0, "no edicts after an observe");
    } finally {
      agent.agentAttach("lockstep");
    }
  },
});

// The Worker runs a forwarded `map` only when ticked: waiting for the load
// without a tic sat out the 2 s timeout
Deno.test({
  name: "agent_mcp: a load after a disconnect doesn't wait out its timeout",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { agent } = await agent_mcp_engine();
    await agent.agentNewGame("lq_e1m1", 1);
    const start = performance.now();
    await agent.agentNewGame("lq_e1m1", 1);
    const ms = performance.now() - start;
    assert(ms < 1900, "a warm reload took " + Math.round(ms) + " ms");
  },
});
