// Origin: WinQuake/net_main.c; WinQuake/net.h
// The network layer's globals: what net_main.c defines and net.h extern's,
// plus net_main.c's static `listening`. In C each is a plain global; here they
// are the fields of one object this module owns, under the C names, so the
// code still reads against the reference.
//
// This module imports nothing at run time, so the client, the server and
// tests can all import it without changing which modules load, or in which
// order. The object is plain data, every field initialised here in a fixed
// order and none behind an accessor: NET_GetMessage, NET_CheckNewConnections
// and the drivers read these fields every frame.

import type { qsocket_t } from "./net.ts";

export interface net_state_t {
  /** the sockets in use, linked through qsocket_t.next */
  net_activeSockets: qsocket_t | null;
  /** the sockets free for NET_NewQSocket, linked through qsocket_t.next */
  net_freeSockets: qsocket_t | null;
  net_numsockets: number;
  /** drivers registered in net_drivers by NET_Init (or the game server) */
  net_numdrivers: number;
  DEFAULTnet_hostport: number;
  net_hostport: number;
  /** the net_drivers slot being called; drivers stamp it on new sockets */
  net_driverlevel: number;
  /** Sys_FloatTime at the last SetNetTime */
  net_time: number;
  net_activeconnections: number;
  /** entries of hostcache filled by the last slist */
  hostCacheCount: number;
  slistInProgress: boolean;
  slistSilent: boolean;
  slistLocal: boolean;
  /**
   * net_main.c's static: whether this host accepts remote connections
   * ("listen", -listen, a dedicated server)
   */
  listening: boolean;
}

/** The network layer (WinQuake net.h / net_main.c globals). */
export const net_state: net_state_t = {
  net_activeSockets: null,
  net_freeSockets: null,
  net_numsockets: 0,
  net_numdrivers: 0,
  DEFAULTnet_hostport: 26000,
  net_hostport: 26000,
  net_driverlevel: 0,
  net_time: 0,
  net_activeconnections: 0,
  hostCacheCount: 0,
  slistInProgress: false,
  slistSilent: false,
  slistLocal: true,
  listening: false,
};
