// Test helper, not a test. Sets the server state the physics and client-move
// code read (server/state.ts sv, svs, svPlayer and hostFrametime;
// progs.ts prGlobalStruct) and the call targets tests stub
// (svWorldTestHooks, svUserTestHooks), and returns a function that puts
// everything back, for the test's finally.
// @ts-nocheck: converted from JavaScript, not typed yet

import "../../src/vm/progs.ts";
import { sv, svs, svUser } from "../../src/server/state.ts";
import { svWorldTestHooks } from "../../src/sim/world.ts";
import { svUserTestHooks } from "../../src/server/client_think.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { qcvm } from "../../src/vm/progs.ts";

// world.ts's own svLinkEdict, for a test that links an entity while a stub of
// it is installed (the exported one goes through the hook)
export const svLinkEdictDirect = (() => {
  const direct = svWorldTestHooks({ svLinkEdict: () => {} });
  svWorldTestHooks(direct);
  return direct.svLinkEdict;
})();

function assignSaved(target, fields) {
  const saved = {};
  for (const key of Object.keys(fields)) {
    saved[key] = target[key];
    target[key] = fields[key];
  }
  return saved;
}

/**
 * @param {{
 *   sv?: object, svs?: object, globals?: object,
 *   player?: object, frametime?: number, phys?: object, user?: object,
 * }} state fields of sv and svs to set, the globals struct,
 *   svPlayer, hostFrametime, and svWorldTestHooks / svUserTestHooks
 *   call targets
 * @returns {() => void} restores everything it set
 */
export function SV_TestState(state) {
  const savedSv = assignSaved(sv, state.sv ?? {});
  const savedSvs = assignSaved(svs, state.svs ?? {});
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
    Object.assign(svs, savedSvs);
    Object.assign(sv, savedSv);
  };
}
