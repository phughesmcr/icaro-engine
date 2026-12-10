// Origin: WinQuake/net_main.c
// NET_NewQSocket and NET_FreeQSocket, which the drivers call. Split out of
// net_main.ts, which re-exports them, so net_loop.ts can call them without
// importing net_main.ts (net_main.ts imports net_loop.ts to fill the loopback
// driver's table).

import { Sys_Error } from "../../platform/sys.ts";
import { net_state } from "./net_state.ts";
import { server_context } from "../host/server_context.ts";
import { qsocket_t } from "./net.ts";

/**
 * Called by drivers when a new communications endpoint is required. Each
 * connection gets a new object, as QW's Netchan_Setup starts each netchan_t
 * afresh (C reuses a pool), so nothing that kept a closed connection's socket
 * can reach a later connection through it. Returns null if there is no room.
 *
 * driver: the caller's index in net_drivers (C reads net_driverlevel).
 * pendingConnections: sockets the calling driver has already handed out for
 * incoming sessions that SV_CheckForNewClients has not accepted yet. A server
 * driver passes its queue length so that connections opened in the same frame
 * cannot claim more sockets than there are free client slots (net_activeconnections
 * only rises once a socket is accepted). Outgoing and loopback callers pass 0.
 */
export function NET_NewQSocket(
  driver: number,
  pendingConnections = 0,
): qsocket_t | null {
  if (net_state.net_activeSockets.size >= net_state.net_numsockets) {
    return null;
  }

  const svs = server_context.svs;
  if (
    svs !== null &&
    net_state.net_activeconnections + pendingConnections >= svs.maxclients
  ) {
    return null;
  }

  const sock = new qsocket_t();
  sock.driver = driver;
  sock.connecttime = net_state.net_time;
  sock.lastMessageTime = net_state.net_time;
  net_state.net_activeSockets.add(sock);
  return sock;
}

export function NET_FreeQSocket(sock: qsocket_t): void {
  if (net_state.net_activeSockets.delete(sock) === false) {
    Sys_Error("NET_FreeQSocket: not active\n");
  }
  sock.disconnected = true;
}
