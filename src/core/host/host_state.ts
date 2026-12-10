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

import type { client_t } from "../server/server.ts";
import type { edict_t } from "../progs/progs.ts";

/** quakedef.h quakeparms_t, as Host_Init's caller fills it */
export interface quakeparms_t {
  argv: string[];
  argc: number;
  basedir: string;
  [key: string]: unknown;
}

export interface host_timing_t {
  /** without any filtering or bounding */
  realtime: number;
  host_frametime: number;
  host_time: number;
  /** incremented every frame, never reset */
  host_framecount: number;
  /**
   * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval; see
   * host.ts): the tick length, or 0 when off (WinQuake's single loop)
   */
  host_netinterval: number;
  /**
   * The length of this frame's tick, which CL_SendMove sends as msec. It
   * equals host_frametime when isolation is off.
   */
  host_netframetime: number;
  /**
   * Game time not yet ticked. Client prediction runs a partial command of
   * this length so the view moves between ticks.
   */
  host_netaccum: number;
}

/** host.c's timing globals; Host_Frame writes them. */
export const host_timing: host_timing_t = {
  realtime: 0,
  host_frametime: 0,
  host_time: 0,
  host_framecount: 0,
  host_netinterval: 0,
  host_netframetime: 0,
  host_netaccum: 0,
};

export interface host_state_t {
  /** host.c: the parms Host_Init was given */
  host_parms: quakeparms_t | null;
  /** host.c: true once Host_Init has finished */
  host_initialized: boolean;
  /** host.c: gfx/palette.lmp, 768 bytes */
  host_basepal: Uint8Array | null;
  /** host.c: gfx/colormap.lmp */
  host_colormap: Uint8Array | null;
  /**
   * host.c: the client whose command is running. Set only by
   * SV_ExecuteUserCommand (sv_user.ts), and null outside a client's command,
   * where C leaves it past the end of svs.clients. Read it with
   * Host_CommandClient.
   */
  host_client: client_t | null;
  /** sv_user.c: the edict of host_client, set by SV_RunClients */
  sv_player: edict_t | null;
  /** host_cmd.c: set while noclip is on; V_DriftPitch then leaves the pitch */
  noclip_anglehack: boolean;
}

/** host.c's other globals, and sv_user.c's sv_player and host_cmd.c's. */
export const host_state: host_state_t = {
  host_parms: null,
  host_initialized: false,
  host_basepal: null,
  host_colormap: null,
  host_client: null,
  sv_player: null,
  noclip_anglehack: false,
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
export function Host_CommandClient(): client_t {
  const client = host_state.host_client;
  if (client === null) throw new NoCommandClientError();
  return client;
}
