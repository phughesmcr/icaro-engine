// Test helper, not a test. Sets the server state the physics and client-move
// code read (server.ts sv, svs, host_client, sv_player and host_frametime;
// progs.ts pr_global_struct) and the call targets tests stub
// (SV_Phys_TestHooks, SV_User_TestHooks), and returns a function that puts
// everything back, for the test's finally.

import "../../src/core/progs/progs.ts";
import { sv, svs } from "../../src/core/server/server.ts";
import { SV_Phys_TestHooks } from "../../src/core/server/sv_phys.ts";
import { SV_User_TestHooks } from "../../src/core/server/sv_user.ts";
import { host_state, host_timing } from "../../src/core/host/host_state.ts";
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
 *   sv_player, host_frametime, and SV_Phys_TestHooks / SV_User_TestHooks
 *   call targets
 * @returns {() => void} restores everything it set
 */
export function SV_TestState(state) {
  const savedSv = assignSaved(sv, state.sv ?? {});
  const savedSvs = assignSaved(svs, state.svs ?? {});
  const savedGlobals = qcvm.pr_global_struct;
  const savedClient = host_state.host_client;
  const savedPlayer = host_state.sv_player;
  const savedFrametime = host_timing.host_frametime;
  if (state.globals !== undefined) qcvm.pr_global_struct = state.globals;
  if (state.client !== undefined) host_state.host_client = state.client;
  if (state.player !== undefined) host_state.sv_player = state.player;
  if (state.frametime !== undefined) {
    host_timing.host_frametime = state.frametime;
  }
  const savedPhys = SV_Phys_TestHooks(state.phys ?? {});
  const savedUser = SV_User_TestHooks(state.user ?? {});

  return () => {
    SV_User_TestHooks(savedUser);
    SV_Phys_TestHooks(savedPhys);
    host_timing.host_frametime = savedFrametime;
    host_state.sv_player = savedPlayer;
    host_state.host_client = savedClient;
    qcvm.pr_global_struct = savedGlobals;
    Object.assign(svs, savedSvs);
    Object.assign(sv, savedSv);
  };
}
