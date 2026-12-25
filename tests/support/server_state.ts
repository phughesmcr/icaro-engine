// The server's sv, svs and game as tests stand them in. Each reader keeps them
// in its own record; a write here reaches every one, and a read returns the
// net's (netState, null while none is wired; the game: server_init's). A null write
// gives the server VM an empty edict table. The wiring gives sv and svs
// (tests/support/server_calls.ts).

import type { GameModule } from "../../src/game-api/game_module.ts";
import { Server, type ServerStatic } from "../../src/server/state.ts";
import { localServerDeps } from "../../src/host/local_server.ts";
import { netState } from "../../src/net/globals.ts";
import { svGame } from "../../src/server/server_init.ts";
import { bspExternalDeps } from "../../src/sim/model/bsp_external.ts";
import {
  type EdictTable,
  prNewEdictTable,
  svQcvm,
} from "../../src/vm/progs.ts";

export const serverState = {
  get sv(): Server | null {
    return netState.sv;
  },
  set sv(sv: Server | null) {
    svQcvm.edictTable = sv ?? prNewEdictTable(null);
    netState.sv =
      localServerDeps.sv =
      bspExternalDeps.server =
        sv;
  },
  get svs(): ServerStatic | null {
    return netState.svs;
  },
  set svs(svs: ServerStatic | null) {
    netState.svs = localServerDeps.svs = svs;
  },
  get game(): GameModule | null {
    return svGame.module;
  },
  set game(game: GameModule | null) {
    svGame.module = game;
  },
};

/**
 * A server's edict table as the VM reads it (progs.ts EdictTable), with the
 * server's settings (grown one at a time, `time` its clock) and these fields
 */
export function serverTable(fields: object): EdictTable & { time: number } {
  return {
    ...prNewEdictTable(null),
    growChunk: 1,
    time: 0,
    clock() {
      return this.time;
    },
    ...fields,
  };
}

/** A server with these fields set, the rest as a new one has them */
export function newServer<T extends Partial<Server>>(fields: T): Server & T {
  return Object.assign(new Server(), fields);
}
