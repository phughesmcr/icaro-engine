// Origin: WinQuake/host.c; WinQuake/host_cmd.c; WinQuake/quakedef.h
// The host's globals: what host.c and host_cmd.c define and quakedef.h
// extern's. In C each is a plain global; here they are the fields of
// an object this module owns, under the C names, so the code still reads
// against the reference. The timing globals are sim/frame_clock.ts's, and
// sv_player is server/state.ts's.
//
// This module imports nothing at run time, so the client, the server and
// tests can all import it without changing which modules load, or in which
// order. The object is plain data, every field initialised here and none
// behind an accessor.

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

interface HostState {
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
   * host_cmd.c: set while noclip is on; V_DriftPitch then leaves the pitch
   * @see WinQuake/host_cmd.c noclip_anglehack
   */
  noclipAnglehack: boolean;
}

/** host.c's other globals, and host_cmd.c's. */
export const hostState: HostState = {
  hostParms: null,
  hostInitialized: false,
  hostBasepal: null,
  hostColormap: null,
  noclipAnglehack: false,
};
