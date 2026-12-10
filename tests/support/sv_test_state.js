// Test helper, not a test. Sets the server state the physics and client-move
// code read (server.ts sv, svs, host_client, sv_player and host_frametime;
// progs.ts prGlobalStruct) and the call targets tests stub
// (svPhysTestHooks, svUserTestHooks), and returns a function that puts
// everything back, for the test's finally.

import "../../src/core/progs/progs.ts";
import { sv, svs } from "../../src/core/server/server.ts";
import { svPhysTestHooks } from "../../src/core/server/sv_phys.ts";
import { svUserTestHooks } from "../../src/core/server/sv_user.ts";
import { hostState, hostTiming } from "../../src/core/host/host_state.ts";
import { qcvm } from "../../src/core/progs/progs_state.ts";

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
 *   sv?: object, svs?: object, globals?: object, client?: object,
 *   player?: object, frametime?: number, phys?: object, user?: object,
 * }} state fields of sv and svs to set, the globals struct, host_client,
 *   sv_player, host_frametime, and svPhysTestHooks / svUserTestHooks
 *   call targets
 * @returns {() => void} restores everything it set
 */
export function SV_TestState(state) {
  const savedSv = assignSaved(sv, state.sv ?? {});
  const savedSvs = assignSaved(svs, state.svs ?? {});
  const savedGlobals = qcvm.prGlobalStruct;
  const savedClient = hostState.hostClient;
  const savedPlayer = hostState.svPlayer;
  const savedFrametime = hostTiming.hostFrametime;
  if (state.globals !== undefined) qcvm.prGlobalStruct = state.globals;
  if (state.client !== undefined) hostState.hostClient = state.client;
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
    hostState.hostClient = savedClient;
    qcvm.prGlobalStruct = savedGlobals;
    Object.assign(svs, savedSvs);
    Object.assign(sv, savedSv);
  };
}
