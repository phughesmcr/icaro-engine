// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c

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
