// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c
// Page. connect and reconnect.

import { conPrintf } from "../../console/print.ts";
import { cmdArgv } from "../../console/cmd.ts";
import { clientHostState } from "../client_port.ts";
import { hostDemoPlayback, scrBeginLoadingPlaque } from "./local_view.ts";

/** @see WinQuake/host_cmd.c Host_Reconnect_f */
export function hostReconnectF() {
  if (hostDemoPlayback()) { // cross-map demo playback fix from Baker (QuakeSpasm/Ironwail)
    return;
  }

  scrBeginLoadingPlaque();
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.clClearSignons(); // need new connection messages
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

  // clEstablishConnection is async (WebTransport handshake), so the loading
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
