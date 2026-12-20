// Origin: WinQuake/net_main.c; WinQuake/net.h
// The network layer's globals: what net_main.c defines and net.h extern's,
// plus net_main.c's static `listening`. In C each is a plain global; here they
// are the fields of one object this module owns, under the C names, so the
// code still reads against the reference.
//
// This module imports nothing at run time, so the client, the server and
// tests can all import it without changing which modules load, or in which
// order. The object is plain data, every field initialised here in a fixed
// order and none behind an accessor: netGetMessage, netCheckNewConnections
// and the drivers read these fields every frame.

import type { Server, ServerStatic } from "../server/state.ts";
import type { NetSocket } from "./socket.ts";

interface NetState {
  /**
   * the open sockets, oldest first (C: a linked list, newest first)
   * @see WinQuake/net_main.c net_activeSockets
   */
  readonly netActiveSockets: Set<NetSocket>;
  /**
   * how many sockets may be open at once
   * @see WinQuake/net_main.c net_numsockets
   */
  netNumSockets: number;
  /**
   * drivers registered in netDrivers by netInit (or the game server)
   * @see WinQuake/net_bsd.c net_numdrivers
   */
  netNumDrivers: number;
  /** @see WinQuake/net_main.c DEFAULTnet_hostport */
  defaultNetHostPort: number;
  /** @see WinQuake/net_main.c net_hostport */
  netHostPort: number;
  /**
   * sysFloatTime at the last setNetTime
   * @see WinQuake/net_main.c net_time
   */
  netTime: number;
  /** @see WinQuake/net_main.c net_activeconnections */
  netActiveConnections: number;
  /**
   * Web addition: sockets a full room took in for a guest returning to a
   * place (netNewQSocket), not yet handed to the server; 0 once the drivers'
   * queues are empty (netCheckNewConnections)
   */
  netResumeQueued: number;
  /** Web addition: secrets of kicked held players, kept out until the server ends */
  netRefusedSecrets: Uint8Array[];
  /** entries of hostcache filled by the last slist */
  hostCacheCount: number;
  slistInProgress: boolean;
  /**
   * net_main.c's static: whether this host accepts remote connections
   * ("listen", -listen, a dedicated server)
   */
  listening: boolean;
  /**
   * The local server (server/state.ts), or null in a realm without one (a
   * page). wireHostPorts sets it; only core reads it, so it is not on netPort.
   */
  sv: Server | null;
  svs: ServerStatic | null;
  /**
   * Whether the server holds, or still has connected, the place a hello
   * secret names (svHoldsPlace); false without a server. A full room asks it
   * (netNewQSocket).
   */
  holdsPlace: (secret: Uint8Array | null) => boolean;
  /**
   * Web-only: sends the command being run to the server in a Worker, as
   * host/local_server.ts's localServerForward does (wireHostPorts sets it);
   * false, sending nothing, when the server runs in this thread.
   */
  forwardToLocalServer: () => boolean;
  /** Whether the server in a Worker has a game running (false without one) */
  localServerActive: () => boolean;
}

/** The network layer (WinQuake net.h / net_main.c globals). */
export const netState: NetState = {
  netActiveSockets: new Set(),
  netNumSockets: 0,
  netNumDrivers: 0,
  defaultNetHostPort: 26000,
  netHostPort: 26000,
  netTime: 0,
  netActiveConnections: 0,
  netResumeQueued: 0,
  netRefusedSecrets: [],
  hostCacheCount: 0,
  slistInProgress: false,
  listening: false,
  sv: null,
  svs: null,
  holdsPlace: () => false,
  forwardToLocalServer: () => false,
  localServerActive: () => false,
};
