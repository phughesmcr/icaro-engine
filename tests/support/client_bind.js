// What CL_Host_Register does for the game's client half in tests
// (docs/design/engine-interfaces.md 2.7): make Quake's GameClient with the services
// a test needs and install it, with Quake's temp entities and profile id,
// where the engine calls them. Before the GameClient, tests handed menu.ts, sbar.ts and
// gl_screen.ts their engine state through M_SetExternals, Sbar_SetExternals
// and SCR_SetExternals; they now set that state (cl, cls, sv, host_timing)
// directly, with TC_Set.

import { game_client_state } from "../../src/core/game/game_client.ts";
import {
  createQuakeClient,
  quakeClientGame,
} from "../../src/games/quake/cl_game.ts";
import { quakeTempEntities } from "../../src/games/shared/cl_tent.ts";
import { qc_services } from "../../src/games/shared/qc_services.ts";
import { cl, cls } from "../../src/core/client/client.ts";
import { sv } from "../../src/core/server/server.ts";
import { host_timing } from "../../src/core/host/host_state.ts";
import { cl_state } from "../../src/core/client/cl_state.ts";

const defaults = { ...qc_services };
const engine = { cl, cls, sv, host_timing };

/**
 * Installs Quake's GameClient made with `services` over the no-op defaults
 * (services a previous call gave are dropped), and returns it.
 */
export function TC_BindClient(services = {}) {
  Object.assign(qc_services, defaults);
  game_client_state.client = createQuakeClient(services);
  game_client_state.tempEntities = quakeTempEntities;
  game_client_state.protocolId = quakeClientGame.protocol.id;
  game_client_state.assets = quakeClientGame.assets;
  game_client_state.agent = quakeClientGame.agent;
  return game_client_state.client;
}

/**
 * Sets `fields` on `obj` and returns a function that puts the old values
 * back (call it in `finally`).
 */
export function TC_Set(obj, fields) {
  const old = {};
  for (const key of Object.keys(fields)) {
    old[key] = obj[key];
    obj[key] = fields[key];
  }
  return () => Object.assign(obj, old);
}

// The first value of each field TC_SetState changed: [object, key, value]
const saved = [];

/**
 * Sets fields of client.ts's cl and cls, server.ts's sv and host_timing
 * (`{ cl: {...}, cls: {...}, sv: {...}, host_timing: {...} }`), as the
 * removed setters' cl, cls, sv and realtime_get members did, until
 * TC_RestoreState.
 */
export function TC_SetState(state) {
  for (const name of Object.keys(state)) {
    const obj = engine[name];
    if (obj === undefined) throw new Error("TC_SetState: no " + name);
    const fields = state[name];
    for (const key of Object.keys(fields)) {
      if (!saved.some(([o, k]) => o === obj && k === key)) {
        saved.push([obj, key, obj[key]]);
      }
      obj[key] = fields[key];
    }
  }
}

/** Puts back every field TC_SetState changed. */
export function TC_RestoreState() {
  for (let i = saved.length - 1; i >= 0; i--) {
    const [obj, key, value] = saved[i];
    obj[key] = value;
  }
  saved.length = 0;
}

/**
 * Loads cl_main.ts (it registers the input port) and gives cl_state the
 * cl_main.c calls CL_Init would, for tests that run no Host_Init.
 */
export async function TC_InitClMain() {
  const m = await import("../../src/core/client/cl_main.ts");
  cl_state.CL_Disconnect = m.CL_Disconnect;
  cl_state.CL_ClearState = m.CL_ClearState;
  cl_state.CL_SignonReply = m.CL_SignonReply;
}

/**
 * Deno.test for a file whose tests share one client state: sets `state`
 * with TC_SetState before `fn` and puts it back in `finally`.
 */
export function TC_StateTest(name, state, fn) {
  Deno.test(name, async () => {
    TC_SetState(state);
    try {
      await fn();
    } finally {
      TC_RestoreState();
    }
  });
}
