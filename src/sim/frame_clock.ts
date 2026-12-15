// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// host.c's timing globals, which the server, the physics and the client all
// read. In C each is a plain global; here they are the fields of one object,
// under the C names. Plain data with no imports: the frame loop and the
// physics read it every frame.

interface HostTiming {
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
   * equals hostFrametime when isolation is off.
   */
  hostNetframetime: number;
  /**
   * Game time not yet ticked. Client prediction runs a partial command of
   * this length so the view moves between ticks.
   */
  hostNetaccum: number;
  /**
   * Web-only: this frame is a lockstep step (hostFrameStep), which runs its
   * server's tick and reads the reply inside it, so the client is in step
   * with the server and doesn't predict.
   */
  hostStepped: boolean;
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
  hostStepped: false,
};

/**
 * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval, Max_Fps_f).
 * When it is on, render frames run at up to host_maxfps while clSendCmd and
 * the local server frame run at their own 72 Hz tick.
 *
 * host_netinterval: the tick length, or 0 when off (WinQuake's single loop)
 * hostNetframetime: the length of this frame's tick, which clSendMove sends
 * 	as msec. It equals hostFrametime when isolation is off.
 * hostNetaccum: game time not yet ticked. Client prediction runs a partial
 * 	command of this length so the view moves between ticks.
 */
export const HOST_NETINTERVAL = 1.0 / 72.0;
