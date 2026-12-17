// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// Host errors, the end of a game and the server's shutdown.

import { sysError } from "../platform/sys.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { HostEndGame, HostError } from "../util/host_error.ts";
import { sprintf } from "../console/sprintf.ts";
import { ca_connected, clientHostState } from "./client_port.ts";
import { hostServerState } from "./server_port.ts";
import {
  clQcvm,
  prClearProgs,
  prSwitchQCVM,
  svQcvm,
} from "../vm/progs_state.ts";
import { localServer, localServerLink } from "./local_server.ts";

// The vsprintf of Host_Error and Host_EndGame. Deviation from C: a message
// with no arguments is left as it is, because callers join map, model and
// player names into it, and a % in one isn't a conversion.
function _hostFormatMessage(format: string, args: unknown[]): string {
  return args.length === 0 ? String(format) : sprintf(format, ...args);
}

// hostError
//
// This shuts down both the client and server
let hostErrorReentrancy = false;

/** @see WinQuake/host.c Host_Error */
export function hostError(error: string, ...args: unknown[]): never {
  const message = _hostFormatMessage(error, args);

  if (hostErrorReentrancy) {
    sysError("Host_Error: recursively entered - " + message);
  }

  hostErrorReentrancy = true;

  // Web deviation: finally, because a JavaScript exception in the shutdown
  // doesn't end the program (host_guard.ts carries on), and a flag left set
  // would make the next hostError fatal
  try {
    // Ironwail: the error may come from a client program (CSQC); the shutdown
    // below runs the server's. The client program is dropped without running
    // more of it (CSQC_Shutdown's error here would be a recursive hostError);
    // clDisconnect tidies up after it.
    prSwitchQCVM(null);
    svQcvm.prDepth = 0;
    if (clQcvm.progs !== null) prClearProgs(clQcvm);

    const clhost = clientHostState.host;
    if (clhost !== null) {
      clhost.endLoadingPlaque(); // reenable screen updates
    }

    conPrintf("Host_Error: " + message + "\n");

    if (localServer().active) {
      hostShutdownServer(false);
    }

    if (clhost !== null) {
      clhost.clDisconnect();
      clhost.cls.demonum = -1;
      clhost.cl.intermission = 0; // johnfitz (QuakeSpasm/Ironwail) -- for errors during intermissions (changelevel with no map found, etc.)
    }
  } finally {
    hostErrorReentrancy = false;
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostError("Host_Error: " + message);
}

/**
 * End the current game
 * @see WinQuake/host.c Host_EndGame
 */
export function hostEndGame(format: string, ...args: unknown[]): never {
  const message = _hostFormatMessage(format, args);

  conDPrintf("Host_EndGame: %s\n", message);

  if (localServer().active) {
    hostShutdownServer(false);
  }

  const clhost = clientHostState.host;
  if (clhost !== null) {
    if (clhost.cls.demonum !== -1) {
      clhost.clNextDemo();
    } else {
      clhost.clDisconnect();
    }
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostEndGame("Host_EndGame: " + message);
}

// hostShutdownServer
//
// This only happens at the end of a game, not between levels

// Web addition: set by hostPageHide. A closing tab can't wait up to 3 s for
// a backed-up connection to drain and 5 s more in netSendToAll, so it tries
// each send once. A server Worker always does: what the page has read only
// arrives between its frames, so it can't wait inside one.
let hostShutdownSkipWait = false;
let hostShutdownAlwaysSkipWait = false;

/**
 * Web-only: a server Worker's host never waits in hostShutdownServer.
 */
export function hostSetShutdownNoWait(nowait: boolean): void {
  hostShutdownAlwaysSkipWait = nowait;
}

function hostShutdownNoWait(): boolean {
  return hostShutdownSkipWait === true || hostShutdownAlwaysSkipWait === true;
}

/** @see WinQuake/host.c Host_ShutdownServer */
export function hostShutdownServer(crash: boolean): void {
  const server = hostServerState.server;
  if (server === null || !server.active()) {
    // Web-only: a page whose server runs in a Worker ends it there, also
    // before it has spawned
    const link = localServerLink();
    if (
      link !== null && (localServer().active === true || link.spawning === true)
    ) link.shutdown(crash);
    return;
  }

  server.shutdown(crash, hostShutdownNoWait(), hostDisconnectLocalClient);

  // Web addition: a room hosted in this browser ends with its server
  const clhost = clientHostState.host;
  if (clhost !== null) {
    clhost.onServerShutdown();
  }
}

/** This host's own client leaves a server that is ending. */
function hostDisconnectLocalClient(): void {
  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.clDisconnect();
  }
}

/**
 * Web addition. A listen server's tab going away ends its game as quitting
 * does (hostQuitF -> clDisconnect -> hostShutdownServer), so the other
 * players get svc_disconnect instead of waiting out net_messagetimeout. A
 * page that is going away may not flush what it sends; joiners then see
 * their connection close. Single player has no one to tell. Each send is
 * tried once, with no waiting, so closing the tab doesn't hang. pagehide also
 * fires when the page enters the back-forward cache; ending the game then is
 * deliberate, since a frozen page can't serve its players. A server in a
 * Worker is asked to end the game there and the page's lobby room closes,
 * but its svc_disconnect has to come back through this page, which won't
 * wait for it: joiners see their connection close as the page unloads.
 */
export function hostPageHide() {
  const link = localServerLink();
  const server = localServer();
  if (link !== null) {
    if (server.active === true && server.maxClients > 1) link.shutdown(false);
    return;
  }
  if (server.active === true && server.maxClients > 1) {
    hostShutdownSkipWait = true;
    try {
      hostShutdownServer(false);
    } finally {
      hostShutdownSkipWait = false;
    }
  }
}
