// Test helper, not a test. Sets the server state the physics and client-move
// code read (server.js sv, svs, host_client, sv_player and host_frametime;
// progs.js pr_global_struct) and the call targets tests stub
// (SV_Phys_TestHooks, SV_User_TestHooks), and returns a function that puts
// everything back, for the test's finally.

import { pr_global_struct, PR_SetGlobalStruct } from "../src/core/progs.js";
import {
  host_client,
  host_frametime,
  host_timing,
  set_host_client,
  set_sv_player,
  sv,
  sv_player,
  svs,
} from "../src/games/quake/server.js";
import { SV_Phys_TestHooks } from "../src/games/quake/sv_phys.js";
import { SV_User_TestHooks } from "../src/games/quake/sv_user.js";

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
  const savedGlobals = pr_global_struct;
  const savedClient = host_client;
  const savedPlayer = sv_player;
  const savedFrametime = host_frametime;
  if (state.globals !== undefined) PR_SetGlobalStruct(state.globals);
  if (state.client !== undefined) set_host_client(state.client);
  if (state.player !== undefined) set_sv_player(state.player);
  if (state.frametime !== undefined) {
    host_timing.host_frametime = state.frametime;
  }
  const savedPhys = SV_Phys_TestHooks(state.phys ?? {});
  const savedUser = SV_User_TestHooks(state.user ?? {});

  return () => {
    SV_User_TestHooks(savedUser);
    SV_Phys_TestHooks(savedPhys);
    host_timing.host_frametime = savedFrametime;
    set_sv_player(savedPlayer);
    set_host_client(savedClient);
    PR_SetGlobalStruct(savedGlobals);
    Object.assign(svs, savedSvs);
    Object.assign(sv, savedSv);
  };
}
