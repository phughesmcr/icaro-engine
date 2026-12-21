// Origin: Icaro
// The server Worker of an agent session: server_worker.ts, which runs on
// import, plus the agent's probes.

import "../../web/src/server_worker.ts";
import { serverProbeRegister } from "../../../src/host/server_probes.ts";
import { sysSetRandomSeed } from "../../../src/platform/sys.ts";
import { sv } from "../../../src/server/state.ts";
import { svQcvm } from "../../../src/vm/progs.ts";
import { agentHashState } from "./state_hash.ts";
import { agentServerEdicts, agentServerUseTrace } from "./server_truth.ts";

// Under Deno a Worker's console.log is the process's stdout, which carries a
// session child's replies (mcp/session_child.ts). A page keeps its console.
if ("Deno" in globalThis) {
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
}

// QuakeC's random(); null puts Math.random back
serverProbeRegister("seed", (seed) => sysSetRandomSeed(seed as number | null));
serverProbeRegister("time", () => sv.time);
serverProbeRegister("edicts", agentServerEdicts);
// args: [eye, at]
serverProbeRegister("useTrace", (args) => {
  const [eye, at] = args as Float32Array[];
  return agentServerUseTrace(eye, at);
});
// args: the client's stats
serverProbeRegister(
  "stateHash",
  (stats) => agentHashState(stats as ArrayLike<number>),
);
// what the server loaded: csprogs.dat's size and CRC as it sends them, and
// progs.dat's CRC (the Worker's tests read these)
serverProbeRegister("serverInfo", () => ({
  csprogsSize: sv.csprogsSize,
  csprogsHash: sv.csprogsHash,
  progsCrc: svQcvm.prCrc,
}));
