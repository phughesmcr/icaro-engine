// Origin: WinQuake/host.c; WinQuake/host_cmd.c; WinQuake/sv_user.c; WinQuake/quakedef.h; WinQuake/server.h; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// The host's globals: what host.c, host_cmd.c and sv_user.c define and
// quakedef.h and server.h extern's. In C each is a plain global; here they are
// the fields of two objects this module owns, under the C names, so the code
// still reads against the reference.
//
// This module imports nothing at run time, so the client, the server and
// tests can all import it without changing which modules load, or in which
// order. Both objects are plain data, every field initialised here and none
// behind an accessor: the frame loop and the physics read them every frame.

import type { Client } from "../server/server.ts";
import type { Edict } from "../progs/progs.ts";

/**
 * quakedef.h quakeparms_t, as Host_Init's caller fills it
 * @see WinQuake/quakedef.h quakeparms_t
 */
export interface QuakeParms {
  argv: string[];
  argc: number;
  basedir: string;
  [key: string]: unknown;
}

export interface HostTiming {
  /** without any filtering or bounding */
  realtime: number;
  /** @see WinQuake/host.c host_frametime */
  hostFrametime: number;
  /** @see WinQuake/host.c host_time */
  hostTime: number;
  /**
   * incremented every frame, never reset
   * @see WinQuake/host.c host_framecount
   */
  hostFramecount: number;
  /**
   * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval; see
   * host.ts): the tick length, or 0 when off (WinQuake's single loop)
   * @see Ironwail Quake/host.c host_netinterval
   */
  hostNetinterval: number;
  /**
   * The length of this frame's tick, which clSendMove sends as msec. It
   * equals host_frametime when isolation is off.
   */
  hostNetframetime: number;
  /**
   * Game time not yet ticked. Client prediction runs a partial command of
   * this length so the view moves between ticks.
   */
  hostNetaccum: number;
}

/** host.c's timing globals; Host_Frame writes them. */
export const hostTiming: HostTiming = {
  realtime: 0,
  hostFrametime: 0,
  hostTime: 0,
  hostFramecount: 0,
  hostNetinterval: 0,
  hostNetframetime: 0,
  hostNetaccum: 0,
};

export interface HostState {
  /**
   * host.c: the parms Host_Init was given
   * @see WinQuake/host.c host_parms
   */
  hostParms: QuakeParms | null;
  /**
   * host.c: true once Host_Init has finished
   * @see WinQuake/host.c host_initialized
   */
  hostInitialized: boolean;
  /** host.c: gfx/palette.lmp, 768 bytes */
  hostBasepal: Uint8Array | null;
  /** host.c: gfx/colormap.lmp */
  hostColormap: Uint8Array | null;
  /**
   * host.c: the client whose command is running. Set only by
   * svExecuteUserCommand (sv_user.ts), and null outside a client's command,
   * where C leaves it past the end of svs.clients. Read it with
   * Host_CommandClient.
   * @see WinQuake/host.c host_client
   */
  hostClient: Client | null;
  /**
   * sv_user.c: the edict of host_client, set by SV_RunClients
   * @see WinQuake/sv_user.c sv_player
   */
  svPlayer: Edict | null;
  /**
   * host_cmd.c: set while noclip is on; V_DriftPitch then leaves the pitch
   * @see WinQuake/host_cmd.c noclip_anglehack
   */
  noclipAnglehack: boolean;
}

/** host.c's other globals, and sv_user.c's sv_player and host_cmd.c's. */
export const hostState: HostState = {
  hostParms: null,
  hostInitialized: false,
  hostBasepal: null,
  hostColormap: null,
  hostClient: null,
  svPlayer: null,
  noclipAnglehack: false,
};

/**
 * Thrown when code that runs for a client's command (src_client) finds no
 * client's command running: a console path that reached a client-only read.
 */
export class NoCommandClientError extends Error {
  constructor() {
    super("host_client read outside a client's command");
    this.name = "NoCommandClientError";
  }
}

/**
 * host_client, the client whose command is running. C reads the global
 * unchecked; this throws NoCommandClientError outside a client's command.
 */
export function hostCommandClient(): Client {
  const client = hostState.hostClient;
  if (client === null) throw new NoCommandClientError();
  return client;
}
