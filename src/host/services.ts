// Origin: Icaro
// The running server's state (docs/design/engine-interfaces.md 3.3,
// decision 2).
//
// In C these are globals of host.c and sv_main.c that every server file
// reaches by extern. Core reads them here (net_main.ts, loopback.ts, progs.ts),
// which can't import the game layer.
//
// server_defs.ts fills sv and svs when it loads, and hostInit or wireServer
// sets game. Tests swap a member and restore it in finally.

import type { GameModule } from "../game-api/game_module.ts";
import type { Server, ServerStatic } from "./server_defs.ts";

interface ServerContext {
  /**
   * Not in C: the game module the host runs (game_module.ts), or null before
   * hostInit (or the dedicated server's Host_Init_Server) sets it
   */
  game: GameModule | null;
  /**
   * Server, the local server (server_defs.ts), or null until server_defs.ts loads.
   * Code that runs only with a server reads it through svServer.
   */
  sv: Server | null;
  /**
   * ServerStatic, persistent server info (server_defs.ts), or null until
   * server_defs.ts loads. Code that runs only with a server reads it through
   * svServerStatic.
   */
  svs: ServerStatic | null;
  /**
   * host.c: the skill the current level was spawned at, which can differ from
   * the skill cvar the user changes meanwhile (svSpawnServer sets it,
   * edLoadFromFile reads it)
   * @see WinQuake/host_cmd.c current_skill
   */
  currentSkill: number;
}

export const serverContext: ServerContext = {
  game: null,
  sv: null,
  svs: null,
  currentSkill: 0,
};

/** serverContext.sv, for code that runs only once server_defs.ts has loaded */
export function svServer(): Server {
  const sv = serverContext.sv;
  if (sv === null) throw new Error("SV_Server: server.ts has not loaded");
  return sv;
}

/** serverContext.svs, for code that runs only once server_defs.ts has loaded */
export function svServerStatic(): ServerStatic {
  const svs = serverContext.svs;
  if (svs === null) {
    throw new Error("SV_ServerStatic: server.ts has not loaded");
  }
  return svs;
}
