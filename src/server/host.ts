// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c
// Server. The server's halves of the host's startup and shutdown, which
// host/ reaches through host/server_port.ts.

import { szClear } from "../net/sizebuf.ts";
import { conPrintf } from "../console/print.ts";
import { cvarSetServerBroadcast } from "../console/cvar.ts";
import { msgWriteByte } from "../net/msg_write.ts";
import { svc_disconnect } from "../net/protocol/protocol_defs.ts";
import { MAX_BROWSER_HOST_CLIENTS } from "../sim/limits.ts";
import {
  netCanSendMessage,
  netForgetRefused,
  netSendMessage,
  netSendToAll,
} from "../net/driver.ts";
import { prClearProgs, svQcvm } from "../vm/progs.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { svDropClient } from "./client_drop.ts";
import { svBroadcastPrintf } from "./messages.ts";
import { svInit } from "./server_init.ts";
import { Client, sv, svClearServer, svs } from "./state.ts";

/** SV_Init, and cvar changes told to the server's clients. */
export function svHostInit(game: GameModule): void {
  svInit(game);

  // Wire up cvar server broadcast callback
  cvarSetServerBroadcast(function (msg) {
    if (sv.active) {
      svBroadcastPrintf("%s", msg);
    }
  });
}

/**
 * Not as in the C, whose slots are the -listen count or 4: a page is opened
 * before its player decides to host, so it always has a full room's slots.
 * @see WinQuake/host.c Host_FindMaxClients
 */
export function svAllocClients(maxClients: number): void {
  svs.maxclients = maxClients;
  svs.maxclientslimit = MAX_BROWSER_HOST_CLIENTS;
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new Client();
  }
}

// Cached buffer for the shutdown's disconnect message (avoid per-call allocations)
const _shutdownBuf = new Uint8Array(4);
const _shutdownMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _shutdownBuf,
  maxsize: 4,
  cursize: 0,
};

/**
 * Whether there is a server to end: an active one, or one whose level didn't
 * start (a damaged map), with clients that were told to reconnect to it. In C
 * those wait until their connections time out.
 */
export function svToShutdown(): boolean {
  if (sv.active) return true;
  return svs.clients.some((client) => client.active || client.hold.held);
}

/**
 * Ends the active server, or one whose level didn't start (svToShutdown),
 * telling its clients.
 * @see WinQuake/host.c Host_ShutdownServer
 */
export function svShutdownServer(
  crash: boolean,
  disconnectLocal: () => void,
): void {
  // a level that didn't start has none of its players: no ClientDisconnect
  if (!sv.active) {
    for (const client of svs.clients) client.edict = null;
  }
  sv.active = false;

  // stop all client sounds immediately
  disconnectLocal();

  // flush any pending messages - like the score!!!
  // Deviation: the C waits up to 3 s for a client that can't send yet,
  // reading its messages meanwhile. Nothing drains while this runs, so each
  // gets its message once: a driver that is backed up queues it (see
  // netSendToAll), and only a local pair that still holds an unread reliable
  // message is skipped, as its queue has room for one more message only.
  const clients = svs.clients;
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    const client = clients[i];
    if (client.active && client.message.cursize > 0) {
      if (
        client.netconnection!.driver !== 0 ||
        netCanSendMessage(client.netconnection)
      ) {
        netSendMessage(client.netconnection, client.message);
        szClear(client.message);
      }
    }
  }

  // make sure all the clients know we're disconnecting
  _shutdownMsg.cursize = 0;
  msgWriteByte(_shutdownMsg, svc_disconnect);
  const count = netSendToAll(_shutdownMsg);
  if (count > 0) {
    conPrintf(
      "Host_ShutdownServer: NET_SendToAll failed for " + count + " clients\n",
    );
  }

  // drop all active clients
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i] != null && (clients[i].active || clients[i].hold.held)) {
      svDropClient(clients[i], crash, "the server shut down");
    }
  }

  netForgetRefused();

  // clear structures
  svClearServer();

  // the server progs go last, once nothing can run them: their open files
  // saved, and the rest of what they and their builtins held freed (Ironwail
  // clears the qcvm in Host_ClearMemory, on the next map or a disconnect)
  prClearProgs(svQcvm);
}
