// Origin: Icaro
// The server Worker of an agent session: server_worker.ts, which runs on
// import, plus the agent's probes.

import "../../web/src/server_worker.ts";
import { serverProbeRegister } from "../../../src/host/server_probes.ts";
import { sysSetRandomSeed } from "../../../src/platform/sys.ts";
import { sv } from "../../../src/server/state.ts";
import { agentHashState } from "./state_hash.ts";

// QuakeC's random(); null puts Math.random back
serverProbeRegister("seed", (seed) => sysSetRandomSeed(seed as number | null));
serverProbeRegister("time", () => sv.time);
// args: the client's stats
serverProbeRegister(
  "stateHash",
  (stats) => agentHashState(stats as ArrayLike<number>),
);
