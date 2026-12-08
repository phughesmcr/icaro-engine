// Origin: WinQuake/net_main.c
// the qsocket pool (NET_NewQSocket,
// NET_FreeQSocket) the drivers call. Split out of net_main.ts, which
// re-exports it, so net_loop.ts can call it without importing net_main.ts
// (net_main.ts imports net_loop.ts to fill the loopback driver's table).

import { Sys_Error } from "../../platform/sys.ts";
import { net_state } from "./net_state.ts";
import { server_context } from "../server_context.ts";
import type { qsocket_t } from "./net.ts";

/**
 * Called by drivers when a new communications endpoint is required
 * The sequence and buffer fields will be filled in properly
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
  if (net_state.net_freeSockets === null) {
    return null;
  }

  const svs = server_context.svs;
  if (
    svs !== null &&
    net_state.net_activeconnections + pendingConnections >= svs.maxclients
  ) {
    return null;
  }

  // get one from free list
  const sock = net_state.net_freeSockets;
  net_state.net_freeSockets = sock.next;

  // add it to active list
  sock.next = net_state.net_activeSockets;
  net_state.net_activeSockets = sock;

  sock.disconnected = false;
  sock.lost = false; // web-only: NET_GetMessage/NET_Send* saw the connection die
  sock.connecttime = net_state.net_time;
  sock.address = "UNSET ADDRESS";
  sock.driver = driver;
  sock.socket = 0;
  sock.driverdata = null;
  sock.canSend = true;
  sock.sendNext = false;
  sock.lastMessageTime = net_state.net_time;
  sock.ackSequence = 0;
  sock.hasAck = false;
  sock.sendSequence = 0;
  sock.unreliableSendSequence = 0;
  sock.sendMessageLength = 0;
  sock.receiveSequence = 0;
  sock.unreliableReceiveSequence = 0;
  sock.receiveMessageLength = 0;
  sock.maxdatagram = 0; // the driver sets it (SV_ClientDatagramSize)

  return sock;
}

export function NET_FreeQSocket(sock: qsocket_t): void {
  // remove it from active list
  if (sock === net_state.net_activeSockets) {
    net_state.net_activeSockets = net_state.net_activeSockets.next;
  } else {
    let s = net_state.net_activeSockets;
    while (s !== null) {
      if (s.next === sock) {
        s.next = sock.next;
        break;
      }

      s = s.next;
    }

    if (s === null) {
      Sys_Error("NET_FreeQSocket: not active\n");
    }
  }

  // add it to free list
  sock.next = net_state.net_freeSockets;
  net_state.net_freeSockets = sock;
  sock.disconnected = true;
}
