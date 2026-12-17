// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c; Quakespasm-Spiked Quake/host_cmd.c
// Page. connect and reconnect.

import { conPrintf } from "../../console/print.ts";
import { cmdArgv, cmdFromServer } from "../../console/cmd.ts";
import { clientHostState } from "../client_port.ts";
import {
  localServer,
  localServerForward,
  localServerLink,
} from "../local_server.ts";
import { hostServerCmds } from "./deps.ts";
import { hostDemoPlayback, scrBeginLoadingPlaque } from "./local_view.ts";

/**
 * The signon starts again: the server is about to send a level (sv_main.c
 * SV_SendReconnect, and `load`).
 * @see WinQuake/host_cmd.c Host_Reconnect_f
 */
export function hostExpectSignon(): void {
  if (hostDemoPlayback()) { // cross-map demo playback fix from Baker (QuakeSpasm/Ironwail)
    return;
  }

  scrBeginLoadingPlaque();
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.clClearSignons(); // need new connection messages
}

/**
 * The player's `reconnect`, and a server's at a level change. Deviation: id's,
 * QuakeSpasm's and Ironwail's only wait in both, so a typed one, with no level
 * on its way, hangs at the loading plaque. Quakespasm-Spiked splits them, and
 * so does this, by who the text came from:
 *
 * - A remote server's only waits, as in id's. It must never connect: a server
 *   could otherwise loop the client through connects.
 * - A typed one leaves the server and joins the last one again (clReconnect),
 *   as Quakespasm-Spiked's does. Demo playback ignores it, where
 *   Quakespasm-Spiked's stops the demo and connects.
 * - In a local game that would end the game, so there it asks the server for
 *   the level (svReconnect), which does nothing for the server's own.
 * @see WinQuake/host_cmd.c Host_Reconnect_f
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Reconnect_Con_f
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Reconnect_Sv_f
 */
export function hostReconnectF(): void {
  if (hostDemoPlayback()) return;

  if (localServer().active === true) {
    hostExpectSignon();
    if (localServerForward()) return; // web-only: a server in a Worker
    hostServerCmds.reconnect();
    return;
  }

  // web-only: a local game that a Worker is still loading is on its way too
  const link = localServerLink();
  if (cmdFromServer() || (link !== null && link.spawning === true)) {
    hostExpectSignon();
    return;
  }

  const clhost = clientHostState.host;
  if (clhost !== null) clhost.clReconnect();
}

/** @see WinQuake/host_cmd.c Host_Connect_f */
export function hostConnectF() {
  const clhost = clientHostState.host;
  if (clhost !== null) {
    clhost.cls.demonum = -1; // stop demo loop in case this fails
    if (clhost.cls.demoplayback) {
      clhost.clStopPlayback();
      clhost.clDisconnect();
    }
  }

  // Use cmdArgv(1) to get the server address
  // When quoted (e.g., connect "wts://host:port"), cmdArgv(1) properly returns the unquoted URL
  // cmdArgs() would include the quotes which breaks URL parsing
  const name = cmdArgv(1);
  if (!name || name.length === 0) {
    conPrintf("usage: connect <server>\n");
    return;
  }

  if (clhost === null) {
    conPrintf("connect: client not initialized\n");
    return;
  }

  // web-only: a local game that a Worker is still loading would pull the
  // player back from here
  const link = localServerLink();
  if (name !== "local" && link !== null && link.spawning === true) {
    link.shutdown(false);
  }

  // clEstablishConnection is async (the transport's handshake), so the loading
  // plaque of C's Host_Reconnect_f goes up when it settles, and only if it
  // connected: in C a failed connect is a Host_Error, which never returns here.
  // Its other half, clearing the signons, is not repeated: the connection has
  // done it, and by now the first signon message may have been read, which a
  // mid-game record needs.
  clhost.clEstablishConnection(name).then((connected) => {
    if (connected === true && !hostDemoPlayback()) scrBeginLoadingPlaque();
  }).catch((e) => {
    conPrintf("connect: %s\n", e.message);
  });
}
