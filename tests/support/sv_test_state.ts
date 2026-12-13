// Test helper, not a test. Sets the server state the physics and client-move
// code read (server_defs.ts sv, svs, svPlayer and hostFrametime;
// progs.ts prGlobalStruct) and the call targets tests stub
// (svPhysTestHooks, svUserTestHooks), and returns a function that puts
// everything back, for the test's finally.
// @ts-nocheck: converted from JavaScript, not typed yet

import "../../src/vm/progs.ts";
import { sv, svs } from "../../src/host/server_defs.ts";
import { svPhysTestHooks } from "../../src/server/sv_phys.ts";
import { svUserTestHooks } from "../../src/server/player.ts";
import { hostState, hostTiming } from "../../src/host/host_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";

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
 *   svPlayer, hostFrametime, and svPhysTestHooks / svUserTestHooks
 *   call targets
 * @returns {() => void} restores everything it set
 */
export function SV_TestState(state) {
  const savedSv = assignSaved(sv, state.sv ?? {});
  const savedSvs = assignSaved(svs, state.svs ?? {});
  const savedGlobals = qcvm.prGlobalStruct;
  const savedPlayer = hostState.svPlayer;
  const savedFrametime = hostTiming.hostFrametime;
  if (state.globals !== undefined) qcvm.prGlobalStruct = state.globals;
  if (state.player !== undefined) hostState.svPlayer = state.player;
  if (state.frametime !== undefined) {
    hostTiming.hostFrametime = state.frametime;
  }
  const savedPhys = svPhysTestHooks(state.phys ?? {});
  const savedUser = svUserTestHooks(state.user ?? {});

  return () => {
    svUserTestHooks(savedUser);
    svPhysTestHooks(savedPhys);
    hostTiming.hostFrametime = savedFrametime;
    hostState.svPlayer = savedPlayer;
    qcvm.prGlobalStruct = savedGlobals;
    Object.assign(svs, savedSvs);
    Object.assign(sv, savedSv);
  };
}
