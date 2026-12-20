// The server's sv, svs and game as tests stand them in. Each reader keeps them
// in its own record; a write here reaches every one, and a read returns the
// VM's (the game: server_init's). The wiring gives sv and svs
// (tests/support/server_calls.ts).

import type { GameModule } from "../../src/game-api/game_module.ts";
import type { Server, ServerStatic } from "../../src/server/state.ts";
import { localServerDeps } from "../../src/host/local_server.ts";
import { netState } from "../../src/net/globals.ts";
import { svGame } from "../../src/server/server_init.ts";
import { bspExternalDeps } from "../../src/sim/model/bsp_external.ts";
import { progsDeps } from "../../src/vm/progs.ts";

export const serverState = {
  get sv(): Server | null {
    return progsDeps.sv;
  },
  set sv(sv: Server | null) {
    progsDeps.sv =
      netState.sv =
      localServerDeps.sv =
      bspExternalDeps.server =
        sv;
  },
  get svs(): ServerStatic | null {
    return progsDeps.svs;
  },
  set svs(svs: ServerStatic | null) {
    progsDeps.svs = netState.svs = localServerDeps.svs = svs;
  },
  get game(): GameModule | null {
    return svGame.module;
  },
  set game(game: GameModule | null) {
    svGame.module = game;
  },
};
