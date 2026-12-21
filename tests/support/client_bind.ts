// What clHostRegister does for the game's client half in tests:
// make Quake's GameClient with the services
// a test needs and install it, with Quake's temp entities and profile id,
// where the engine calls them. Before the GameClient, tests handed menu.ts, status_bar.ts and
// gl_screen.ts their engine state through M_SetExternals, Sbar_SetExternals
// and SCR_SetExternals; they now set that state (cl, cls, sv, hostTiming)
// directly, with TC_Set.
// @ts-nocheck: converted from JavaScript, not typed yet

import { gameClientState } from "../../src/host/game_client.ts";
import {
  createQuakeClient,
  quakeClientGame,
} from "../../src/games/quake/client.ts";
import { quakeAgent } from "../../src/games/quake/agent_game.ts";
import { quakeTempEntities } from "../../src/games/shared/temp_entities.ts";
import { qcServices } from "../../src/games/shared/qc_services.ts";
import { cl, cls } from "../../src/client/session.ts";
import { sv } from "../../src/server/state.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { clState } from "../../src/client/client_state.ts";

const defaults = { ...qcServices };
const engine = { cl, cls, sv, hostTiming };

/**
 * Installs Quake's GameClient made with `services` over the no-op defaults
 * (services a previous call gave are dropped), and returns it.
 */
export function TC_BindClient(services = {}) {
  Object.assign(qcServices, defaults);
  gameClientState.client = createQuakeClient(services);
  gameClientState.tempEntities = quakeTempEntities;
  gameClientState.protocolId = quakeClientGame.protocol.id;
  gameClientState.svcs = quakeClientGame.protocol.svcs;
  gameClientState.assets = quakeClientGame.assets;
  gameClientState.agent = quakeAgent;
  return gameClientState.client;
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
 * Sets fields of client.ts's cl and cls, server/state.ts's sv and hostTiming
 * (`{ cl: {...}, cls: {...}, sv: {...}, hostTiming: {...} }`), as the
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
 * Loads connection.ts (it registers the input port) and gives clState the
 * cl_main.c calls CL_Init would, for tests that run no Host_Init.
 */
export async function TC_InitClMain() {
  const m = await import("../../src/client/connection.ts");
  clState.clDisconnect = m.clDisconnect;
  clState.clClearState = m.clClearState;
  clState.clSignonReply = m.clSignonReply;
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
