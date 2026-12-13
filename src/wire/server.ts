// Origin: Icaro
// The server wiring that every root with a server shares
// (docs/design/stage-2-wiring.md, "Composition roots"). Each app's compose.ts
// calls it and adds its own drivers; tools/bench and tools/room call it
// directly.

import { cvarSet } from "../console/cvar.ts";
import { keyDestMenu } from "../console/keys/keys.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { localServer } from "../host/local_server.ts";
import { serverContext } from "../host/services.ts";
import { netDefaults, netInstall, type NetPort } from "../net/framing.ts";
import {
  netLobbyVerifyError,
  netQuietConnect,
  netSetTransportUnreachable,
  netWebSocketFallbackAvailable,
} from "../net/net_main.ts";
import { szClear, szWrite } from "../net/sizebuf.ts";
import { netFreeQSocket, netNewQSocket } from "../net/socket_pool.ts";

/** The port members only a realm with a client provides. */
export type ClientPorts = Pick<
  NetPort,
  | "clearReturnOnError"
  | "connectionError"
  | "openMainMenu"
  | "giveUpReconnect"
>;

/** For a realm with no client: every client member keeps its default. */
export const noClientPorts: ClientPorts = {
  clearReturnOnError: netDefaults.clearReturnOnError,
  connectionError: netDefaults.connectionError,
  openMainMenu: netDefaults.openMainMenu,
  giveUpReconnect: netDefaults.giveUpReconnect,
};

/**
 * Fills the engine's ports that a realm with a server uses. Every root's
 * compose.ts calls it once, with the client's members.
 */
export function wireServerPorts(client: ClientPorts): void {
  netInstall({
    conPrintf,
    conDPrintf,
    szClear,
    szWrite,
    newQSocket: netNewQSocket,
    freeQSocket: netFreeQSocket,
    quietConnect: netQuietConnect,
    lobbyVerifyError: netLobbyVerifyError,
    setTransportUnreachable: netSetTransportUnreachable,
    webSocketFallbackAvailable: netWebSocketFallbackAvailable,
    clcDisconnect: netDefaults.clcDisconnect,
    cvarSet,
    getServer: localServer,
    setKeyDestMenu: keyDestMenu,
    clearReturnOnError: client.clearReturnOnError,
    connectionError: client.connectionError,
    openMainMenu: client.openMainMenu,
    giveUpReconnect: client.giveUpReconnect,
  });
}

/**
 * The whole wiring of a root that sets a server up without hostInit (the room
 * server, tools/bench, tools/room): the ports, and the game module, which
 * hostInit would otherwise give it.
 */
export function wireServer(game: GameModule): void {
  wireServerPorts(noClientPorts);
  serverContext.game = game;
}
