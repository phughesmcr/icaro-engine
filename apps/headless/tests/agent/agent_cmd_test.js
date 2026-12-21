// apps/headless/agent/macros.ts agentCommand over the headless host: each
// call returns the
// console output of its own command, in lockstep (through apps/headless/agent_mcp.ts)
// and in realtime, where the host's own frames run the game.

import { assert } from "../../../../tests/support/assert.ts";
import {
  local_open,
  mcp_session,
} from "../../../../tests/support/agent_mcp_client.ts";
import {
  agentAttach,
  agentCommand,
  agentNewGame,
  agentTics,
} from "../../agent/api.ts";
import { headlessFrame } from "../../host.ts";
import "../../../../src/host/startup.ts";
import { localServer } from "../../../../src/host/local_server.ts";
import { cvarVariableValue } from "../../../../src/console/cvar.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import { hostTiming } from "../../../../src/sim/frame_clock.ts";

// One host per process, kept across tests (local_open, in
// tests/support/agent_mcp_client.ts)
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

let session = null;
async function call(name, args = {}) {
  if (session === null) {
    session = await mcp_session({ open: local_open });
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
    // command with the next move (svRunCmd runs a move as it is read), so a
    // server command runs one more tic.
    await call("step", { tics: 4 });
    let tic = agentTics();
    const on = await call("cmd", { text: "god" });
    assert(on.includes("godmode ON"), "god:\n" + on);
    assert(agentTics() - tic === 2, "god ran " + (agentTics() - tic));
    tic = agentTics();
    const echo = await call("cmd", { text: "echo lockstep-echo" });
    assert(echo.includes("lockstep-echo"), "echo:\n" + echo);
    assert(!echo.includes("godmode"), "echo repeats god:\n" + echo);
    assert(agentTics() - tic === 1, "echo ran " + (agentTics() - tic));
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
    agentAttach("realtime");
    const driver = setInterval(() => headlessFrame(), 60);
    try {
      const frame = hostTiming.hostFramecount;
      const echo = await agentCommand("echo realtime-echo");
      assert(echo.includes("realtime-echo"), "echo:\n" + echo);
      // In a game it waits for a frame, so the command has taken effect
      assert(
        hostTiming.hostFramecount !== frame,
        "echo returned before a frame ran",
      );

      // god runs on the server: its reply comes back over the connection
      const on = await agentCommand("god");
      assert(on.includes("godmode ON"), "god:\n" + on);
      const next = await agentCommand("echo after-god");
      assert(next.includes("after-god"), "echo:\n" + next);
      assert(!next.includes("godmode"), "echo repeats god:\n" + next);
      const off = await agentCommand("god");
      assert(off.includes("godmode OFF"), "god again:\n" + off);
    } finally {
      clearInterval(driver);
      agentAttach("lockstep");
    }
  },
});

Deno.test({
  name: "agent new game: a listen server keeps its players and rules",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    agentAttach("realtime");
    const driver = setInterval(() => headlessFrame(), 20);
    try {
      // what -listen 4 sets up at start (host.c Host_FindMaxClients)
      await agentCommand("disconnect\nmaxplayers 4");
      await agentNewGame(GD_MAPS.level, 1, true);
      assert(
        localServer().maxClients === 4,
        "listen: " + localServer().maxClients,
      );
      assert(cvarVariableValue("deathmatch") === 1, "not deathmatch");

      await agentNewGame(GD_MAPS.level, 1);
      assert(
        localServer().maxClients === 1,
        "single: " + localServer().maxClients,
      );
      assert(cvarVariableValue("deathmatch") === 0, "still deathmatch");
    } finally {
      clearInterval(driver);
      agentAttach("lockstep");
    }
  },
});
