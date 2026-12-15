// Origin: Icaro
// The host's port to the server in its thread, as client_port.ts is its port
// to the client: what host.c calls of sv_*.c at startup and shutdown. The
// wiring fills it (src/wire/server.ts wireServerCalls); null means this realm
// runs no server code. This module imports only types.

import type { GameModule } from "../game-api/game_module.ts";

export interface HostServer {
  /** Host_Init's server part: SV_Init, and cvar changes told to its clients */
  init(game: GameModule): void;
  /** Host_FindMaxClients' client slots */
  allocClients(maxClients: number, maxClientsLimit: number): void;
  /** Host_InitCommands' server registrar */
  initCommands(): void;
  /** the game's commands, where host_cmd.c registered give */
  addGameCommands(game: GameModule): void;
  /** sv.active */
  active(): boolean;
  /**
   * Host_ShutdownServer on an active server. disconnectLocal disconnects this
   * host's own client, before the clients' messages are flushed
   */
  shutdown(
    crash: boolean,
    noWait: boolean,
    disconnectLocal: () => void,
  ): void;
}

export const hostServerState: { server: HostServer | null } = {
  server: null,
};
