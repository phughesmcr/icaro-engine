// What clHostRegister does for the game's client half in tests:
// make Quake's GameClient with the services
// a test needs and install it, with Quake's temp entities and profile id,
// where the engine calls them. Before the GameClient, tests handed menu.ts, status_bar.ts and
// gl_screen.ts their engine state through M_SetExternals, Sbar_SetExternals
// and SCR_SetExternals; they now set that state (cl, cls, sv, hostTiming)
// directly, with TC_Set.

import type {
  ClientServices,
  GameClient,
} from "../../src/game-api/game_module.ts";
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
import { setFields } from "./set_fields.ts";

const defaults = { ...qcServices };

/**
 * Installs Quake's GameClient made with `services` over the no-op defaults
 * (services a previous call gave are dropped), and returns it.
 */
export function TC_BindClient(
  services: Partial<ClientServices> = {},
): GameClient {
  Object.assign(qcServices, defaults);
  const client = createQuakeClient(services);
  gameClientState.client = client;
  gameClientState.tempEntities = quakeTempEntities;
  gameClientState.protocolId = quakeClientGame.protocol.id;
  gameClientState.svcs = quakeClientGame.protocol.svcs;
  gameClientState.assets = quakeClientGame.assets;
  gameClientState.agent = quakeAgent;
  return client;
}

export { setFields as TC_Set } from "./set_fields.ts";

/** The fields TC_SetState sets, by the object they are on */
interface EngineState {
  cl?: Partial<typeof cl>;
  cls?: Partial<typeof cls>;
  sv?: Partial<typeof sv>;
  hostTiming?: Partial<typeof hostTiming>;
}

// What puts back each TC_SetState's fields, oldest first
const restores: (() => void)[] = [];

/**
 * Sets fields of client.ts's cl and cls, server/state.ts's sv and hostTiming
 * (`{ cl: {...}, cls: {...}, sv: {...}, hostTiming: {...} }`), as the
 * removed setters' cl, cls, sv and realtime_get members did, until
 * TC_RestoreState.
 */
export function TC_SetState(state: EngineState): void {
  restores.push(
    setFields(cl, state.cl ?? {}),
    setFields(cls, state.cls ?? {}),
    setFields(sv, state.sv ?? {}),
    setFields(hostTiming, state.hostTiming ?? {}),
  );
}

/** Puts back every field TC_SetState changed. */
export function TC_RestoreState(): void {
  for (const restore of restores.splice(0).reverse()) restore();
}

/**
 * Loads connection.ts (it registers the input port) and gives clState the
 * cl_main.c calls CL_Init would, for tests that run no Host_Init.
 */
export async function TC_InitClMain(): Promise<void> {
  const m = await import("../../src/client/connection.ts");
  clState.clDisconnect = m.clDisconnect;
  clState.clClearState = m.clClearState;
  clState.clSignonReply = m.clSignonReply;
}

/**
 * Deno.test for a file whose tests share one client state: sets `state`
 * with TC_SetState before `fn` and puts it back in `finally`.
 */
export function TC_StateTest(
  name: string,
  state: EngineState,
  fn: () => void | Promise<void>,
): void {
  Deno.test(name, async () => {
    TC_SetState(state);
    try {
      await fn();
    } finally {
      TC_RestoreState();
    }
  });
}
