// Test helper, not a test. Sets the server state the physics and client-move
// code read (server/state.ts sv, svs, svPlayer and hostFrametime;
// progs.ts prGlobalStruct) and the call targets tests stub
// (svWorldTestHooks, svUserTestHooks), and returns a function that puts
// everything back, for the test's finally.

import "../../src/vm/progs.ts";
import {
  type Server,
  type ServerStatic,
  sv,
  svs,
  svUser,
} from "../../src/server/state.ts";
import { type SvWorldHooks, svWorldTestHooks } from "../../src/sim/world.ts";
import { svUserTestHooks } from "../../src/server/client_think.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import type { GlobalVars } from "../../src/vm/progdefs.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { assertExists } from "./assert.ts";
import { setFields } from "./set_fields.ts";

// world.ts's own svLinkEdict, for a test that links an entity while a stub of
// it is installed (the exported one goes through the hook)
export const svLinkEdictDirect = (() => {
  const direct = svWorldTestHooks({ svLinkEdict: () => {} });
  svWorldTestHooks(direct);
  assertExists(direct.svLinkEdict, "svLinkEdictDirect");
  return direct.svLinkEdict;
})();

/** What SV_TestState sets; what is left out keeps its value */
interface ServerTestState {
  sv?: Partial<Server>;
  svs?: Partial<ServerStatic>;
  /** the VM's globals struct (vm_words.ts zeroedGlobals) */
  globals?: GlobalVars;
  /** svPlayer */
  player?: Edict;
  /** hostFrametime */
  frametime?: number;
  /** svWorldTestHooks' call targets */
  phys?: SvWorldHooks;
  /** svUserTestHooks' call targets */
  user?: Parameters<typeof svUserTestHooks>[0];
}

/** Sets `state`, and returns what restores everything it set */
export function SV_TestState(state: ServerTestState): () => void {
  const restoreSv = setFields(sv, state.sv ?? {});
  const restoreSvs = setFields(svs, state.svs ?? {});
  const savedGlobals = qcvm.prGlobalStruct;
  const savedPlayer = svUser.svPlayer;
  const savedFrametime = hostTiming.hostFrametime;
  if (state.globals !== undefined) qcvm.prGlobalStruct = state.globals;
  if (state.player !== undefined) svUser.svPlayer = state.player;
  if (state.frametime !== undefined) {
    hostTiming.hostFrametime = state.frametime;
  }
  const savedPhys = svWorldTestHooks(state.phys ?? {});
  const savedUser = svUserTestHooks(state.user ?? {});

  return () => {
    svUserTestHooks(savedUser);
    svWorldTestHooks(savedPhys);
    hostTiming.hostFrametime = savedFrametime;
    svUser.svPlayer = savedPlayer;
    qcvm.prGlobalStruct = savedGlobals;
    restoreSvs();
    restoreSv();
  };
}
