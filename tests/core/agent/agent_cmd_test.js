// src/core/agent/agent_nav.ts Agent_Command over the headless host: each
// call returns the
// console output of its own command, in lockstep (through server/agent_mcp.ts)
// and in realtime, where the host's own frames run the game.

import { assert } from "../../support/assert.js";
import { mcp_session } from "../../support/agent_mcp_client.js";
import {
  Agent_Attach,
  Agent_Command,
  Agent_NewGame,
  Agent_Tics,
} from "../../../src/core/agent/agent.ts";
import { headless_frame } from "../../../src/app/headless_host.ts";
import "../../../src/core/host/host.ts";
import { svs } from "../../../src/core/server/server.ts";
import { cvarVariableValue } from "../../../src/core/console/cvar.ts";
import { GD_MAPS } from "../../../gamedata/game_data.ts";
import { host_timing } from "../../../src/core/host/host_state.ts";

// One host per process, kept across tests (see agent_mcp_test.js)
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

let session = null;
async function call(name, args = {}) {
  if (session === null) {
    session = await mcp_session();
  }
  const r = await session.raw(name, args);
  assert(r.isError !== true, name + " failed: " + r.content[0].text);
  return r.content[0].text;
}

Deno.test({
  name: "agent cmd: lockstep returns each command's own output",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    // The client's first two moves after a load aren't sent, so step past
    // them: from then on each tic's move is queued ahead of a server command,
    // and the server reads both in one frame. The player's QuakeC sees the
    // command with the next move (SV_RunCmd runs a move as it is read), so a
    // server command runs one more tic.
    await call("step", { tics: 4 });
    let tic = Agent_Tics();
    const on = await call("cmd", { text: "god" });
    assert(on.includes("godmode ON"), "god:\n" + on);
    assert(Agent_Tics() - tic === 2, "god ran " + (Agent_Tics() - tic));
    tic = Agent_Tics();
    const echo = await call("cmd", { text: "echo lockstep-echo" });
    assert(echo.includes("lockstep-echo"), "echo:\n" + echo);
    assert(!echo.includes("godmode"), "echo repeats god:\n" + echo);
    assert(Agent_Tics() - tic === 1, "echo ran " + (Agent_Tics() - tic));
    const off = await call("cmd", { text: "god" });
    assert(off.includes("godmode OFF"), "god again:\n" + off);
  },
});

Deno.test({
  name: "agent cmd: realtime returns each command's own output",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    // The host runs its own frames, slower than one per tic, as a busy or
    // throttled browser tab does
    Agent_Attach("realtime");
    const driver = setInterval(() => headless_frame(), 60);
    try {
      const frame = host_timing.host_framecount;
      const echo = await Agent_Command("echo realtime-echo");
      assert(echo.includes("realtime-echo"), "echo:\n" + echo);
      // In a game it waits for a frame, so the command has taken effect
      assert(
        host_timing.host_framecount !== frame,
        "echo returned before a frame ran",
      );

      // god runs on the server: its reply comes back over the connection
      const on = await Agent_Command("god");
      assert(on.includes("godmode ON"), "god:\n" + on);
      const next = await Agent_Command("echo after-god");
      assert(next.includes("after-god"), "echo:\n" + next);
      assert(!next.includes("godmode"), "echo repeats god:\n" + next);
      const off = await Agent_Command("god");
      assert(off.includes("godmode OFF"), "god again:\n" + off);
    } finally {
      clearInterval(driver);
      Agent_Attach("lockstep");
    }
  },
});

Deno.test({
  name: "agent new game: a listen server keeps its players and rules",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    Agent_Attach("realtime");
    const driver = setInterval(() => headless_frame(), 20);
    try {
      // what -listen 4 sets up at start (host.c Host_FindMaxClients)
      await Agent_Command("disconnect\nmaxplayers 4");
      await Agent_NewGame(GD_MAPS.level, 1, true);
      assert(svs.maxclients === 4, "listen: " + svs.maxclients);
      assert(cvarVariableValue("deathmatch") === 1, "not deathmatch");

      await Agent_NewGame(GD_MAPS.level, 1);
      assert(svs.maxclients === 1, "single: " + svs.maxclients);
      assert(cvarVariableValue("deathmatch") === 0, "still deathmatch");
    } finally {
      clearInterval(driver);
      Agent_Attach("lockstep");
    }
  },
});
