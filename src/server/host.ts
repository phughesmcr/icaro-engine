// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c
// Server. The server's halves of the host's startup and shutdown, which
// host/ reaches through host/server_port.ts.

import { sysFloatTime } from "../platform/sys.ts";
import { szClear } from "../net/sizebuf.ts";
import { conPrintf } from "../console/print.ts";
import { cvarSetServerBroadcast } from "../console/cvar.ts";
import { msgWriteByte } from "../net/msg_write.ts";
import { svc_disconnect } from "../net/protocol/protocol_defs.ts";
import { MAX_SERVER_CLIENTS } from "../sim/limits.ts";
import {
  netCanSendMessage,
  netGetMessage,
  netSendMessage,
  netSendToAll,
} from "../net/driver.ts";
import { prCloseFiles } from "../vm/builtins/files.ts";
import { svQcvm } from "../vm/progs_state.ts";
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
  svs.maxclientslimit = MAX_SERVER_CLIENTS;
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
 * Ends the active server, telling its clients. With noWait each send is tried
 * once (host/abort.ts says when).
 * @see WinQuake/host.c Host_ShutdownServer
 */
export function svShutdownServer(
  crash: boolean,
  noWait: boolean,
  disconnectLocal: () => void,
): void {
  sv.active = false;

  prCloseFiles(svQcvm); // the server progs' open files, saved

  // stop all client sounds immediately
  disconnectLocal();

  // flush any pending messages - like the score!!!
  const start = sysFloatTime();
  const clients = svs.clients;
  let count;
  do {
    count = 0;
    for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
      const client = clients[i];
      if (client.active && client.message.cursize > 0) {
        if (netCanSendMessage(client.netconnection)) {
          netSendMessage(client.netconnection, client.message);
          szClear(client.message);
        } else {
          netGetMessage(client.netconnection);
          count++;
        }
      }
    }

    if ((sysFloatTime() - start) > (noWait ? 0 : 3.0)) {
      break;
    }
  } while (count > 0);

  // make sure all the clients know we're disconnecting
  _shutdownMsg.cursize = 0;
  msgWriteByte(_shutdownMsg, svc_disconnect);
  count = netSendToAll(_shutdownMsg, noWait ? 0 : 5);
  if (count > 0) {
    conPrintf(
      "Host_ShutdownServer: NET_SendToAll failed for " + count + " clients\n",
    );
  }

  // drop all active clients
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i] != null && clients[i].active) {
      svDropClient(clients[i], crash, "the server shut down");
    }
  }

  // clear structures
  svClearServer();
}
