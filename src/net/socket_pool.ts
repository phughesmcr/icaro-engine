// Origin: WinQuake/net_main.c
// netNewQSocket and netFreeQSocket, which the drivers call. Split out of
// the driver layer so loopback.ts can call them without
// importing driver.ts (driver.ts imports loopback.ts to fill the loopback
// driver's table).

import { sysError } from "../platform/sys.ts";
import { netState } from "./globals.ts";
import { NetSocket } from "./socket.ts";
import { netPort, netSecretsEqual } from "./framing.ts";

/**
 * Called by drivers when a new communications endpoint is required. Each
 * connection gets a new object, as QW's Netchan_Setup starts each netchan_t
 * afresh (C reuses a pool), so nothing that kept a closed connection's socket
 * can reach a later connection through it. Returns null if there is no room.
 *
 * A driver that takes a hello secret checks netSecretRefused first, so it can
 * answer a removed player with NET_REMOVED_REASON, not "Server is full".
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
  secret: Uint8Array | null = null,
): NetSocket | null {
  if (netState.netActiveSockets.size >= netState.netNumSockets) {
    return null;
  }

  const svs = netPort.svs;
  let resumes = false;
  if (
    svs !== null &&
    netState.netActiveConnections + pendingConnections >= svs.maxclients
  ) {
    if (netPort.holdsPlace(secret) === false) return null;
    resumes = true; // a full room, and its guest coming back
  }

  const sock = new NetSocket();
  sock.driver = driver;
  sock.connecttime = netState.netTime;
  sock.lastMessageTime = netState.netTime;
  netState.netActiveSockets.add(sock);
  if (resumes) {
    sock.resumeAdmitted = true;
    netState.netResumeQueued++;
  }
  return sock;
}

/**
 * Web-only: whether a kick keeps this hello secret out (netRefuseSecret).
 * Compared in constant time, with no allocation.
 */
export function netSecretRefused(secret: Uint8Array | null): boolean {
  if (secret === null) return false;
  let found = false;
  const refused = netState.netRefusedSecrets;
  for (let i = 0; i < refused.length; i++) {
    if (netSecretsEqual(refused[i], secret)) found = true;
  }
  return found;
}

/** @see WinQuake/net_main.c NET_FreeQSocket */
export function netFreeQSocket(sock: NetSocket): void {
  if (netState.netActiveSockets.delete(sock) === false) {
    sysError("NET_FreeQSocket: not active\n");
  }
  sock.disconnected = true;
}
