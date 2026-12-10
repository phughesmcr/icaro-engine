// Origin: WinQuake/net_main.c
// netNewQSocket and netFreeQSocket, which the drivers call. Split out of
// net_main.ts so net_loop.ts can call them without
// importing net_main.ts (net_main.ts imports net_loop.ts to fill the loopback
// driver's table).

import { Sys_Error } from "../../platform/sys.ts";
import { netState } from "./net_state.ts";
import { serverContext } from "../host/server_context.ts";
import { NetSocket } from "./net.ts";

/**
 * Called by drivers when a new communications endpoint is required. Each
 * connection gets a new object, as QW's Netchan_Setup starts each netchan_t
 * afresh (C reuses a pool), so nothing that kept a closed connection's socket
 * can reach a later connection through it. Returns null if there is no room.
 *
 * driver: the caller's index in netDrivers (C reads net_driverlevel).
 * pendingConnections: sockets the calling driver has already handed out for
 * incoming sessions that svCheckForNewClients has not accepted yet. A server
 * driver passes its queue length so that connections opened in the same frame
 * cannot claim more sockets than there are free client slots (netActiveConnections
 * only rises once a socket is accepted). Outgoing and loopback callers pass 0.
 * @see WinQuake/net_main.c NET_NewQSocket
 */
export function netNewQSocket(
  driver: number,
  pendingConnections = 0,
): NetSocket | null {
  if (netState.netActiveSockets.size >= netState.netNumSockets) {
    return null;
  }

  const svs = serverContext.svs;
  if (
    svs !== null &&
    netState.netActiveConnections + pendingConnections >= svs.maxclients
  ) {
    return null;
  }

  const sock = new NetSocket();
  sock.driver = driver;
  sock.connecttime = netState.netTime;
  sock.lastMessageTime = netState.netTime;
  netState.netActiveSockets.add(sock);
  return sock;
}

/** @see WinQuake/net_main.c NET_FreeQSocket */
export function netFreeQSocket(sock: NetSocket): void {
  if (netState.netActiveSockets.delete(sock) === false) {
    Sys_Error("NET_FreeQSocket: not active\n");
  }
  sock.disconnected = true;
}
