// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// The host's frame: the frame time filter, renderer/network isolation and what
// a frame runs.

import { sysFloatTime } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { cbufExecute, cbufIsEmpty } from "../console/cmd.ts";
import { HostEndGame, HostError } from "../util/host_error.ts";
import { netPoll } from "../net/driver.ts";
import { sv, svs } from "../server/state.ts";
import { host_maxfps, serverprofile } from "../sim/rules_cvars.ts";
import { ca_connected, clientHostState } from "./client_port.ts";
import { hostMaybeOfferContinue } from "./commands/save_page.ts";
import { HOST_NETINTERVAL, hostTiming } from "../sim/frame_clock.ts";
import { host_framerate, host_speeds, host_timescale } from "./frame_cvars.ts";
import { hostServerFrame } from "../server/server_frame.ts";

let oldrealtime = 0;

let hostRenderaccum = 0;
/** @see Ironwail Quake/host.c host_rawframetime */
let hostRawframetime = 0;
// render time since the view last turned (clAccumulateCmd)
let hostLookframetime = 0;

// hostFrame
//
// Runs all active servers

// host.c Host_Frame statics for serverprofile
let serverprofileTimetotal = 0;
let serverprofileTimecount = 0;

/** @see WinQuake/host.c Host_Frame */
export function hostFrame(time: number): void {
  if (serverprofile.value === 0) {
    _hostFrame(time);
    return;
  }

  const time1 = sysFloatTime();
  _hostFrame(time);
  const time2 = sysFloatTime();

  serverprofileTimetotal += time2 - time1;
  serverprofileTimecount++;

  if (serverprofileTimecount < 1000) {
    return;
  }

  const m = Math.trunc(
    serverprofileTimetotal * 1000 / serverprofileTimecount,
  );
  serverprofileTimecount = 0;
  serverprofileTimetotal = 0;
  let c = 0;
  const clients = svs.clients;
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i].active) {
      c++;
    }
  }

  conPrintf("serverprofile: %2i clients %2i msec\n", c, m);
}

/** @see WinQuake/host.c _Host_Frame */
function _hostFrame(time: number): void {
  if (hostFrameBegin(time)) hostFrameEnd();
}

/**
 * The frame up to the server: input, the command buffer, the move and the
 * frame of a server on this thread. False ends the frame here (too soon, or
 * aborted): hostFrameEnd is not to run.
 *
 * Web-only split of _Host_Frame, so a lockstep step can wait between the
 * halves for a server in a Worker (docs/design/stage-4-separate-realms.md).
 * @see WinQuake/host.c _Host_Frame
 */
export function hostFrameBegin(time: number): boolean {
  try {
    return _hostFrameBeforeServer(time);
  } catch (e) {
    hostFrameAbort(e);
    return false;
  }
}

/**
 * The frame after the server: its messages, render and audio.
 * @see WinQuake/host.c _Host_Frame
 */
export function hostFrameEnd(): void {
  try {
    _hostFrameAfterServer();
  } catch (e) {
    hostFrameAbort(e);
  }
}

// The catch stands in for _Host_Frame's setjmp(host_abortserver). Host_Error
// and Host_EndGame throw to recover (like C's longjmp): continue to the next
// frame. A plain Error is not one of them, whatever its message says.
function hostFrameAbort(e: unknown): void {
  if (e instanceof HostError) {
    conPrintf("%s\n", e.message);
  } else if (e instanceof HostEndGame) {
    // Normal game end (demo finished, disconnect, etc.) - no need to log
  } else {
    // Unexpected error - re-throw
    throw e;
  }
}

// host.c _Host_Frame statics for host_speeds
let hostSpeedsTime1 = 0;
let hostSpeedsTime2 = 0;
let hostSpeedsTime3 = 0;

let autosaveOfferDone = false;

/** Web-only: this frame's server tick, or -1 when it had none */
let hostWorkerTick = -1;
let hostWorkerTicker: ((frametime: number) => void) | null = null;

/**
 * Web-only: on a page whose server runs in a Worker, ticker is called at the
 * end of every frame that would have run hostServerFrame here, with that
 * tick's frame time, so the Worker runs the ticks this host would have
 * (docs/design/server-worker.md, Timing). null stops it.
 */
export function hostSetWorkerTicker(
  ticker: ((frametime: number) => void) | null,
): void {
  hostWorkerTicker = ticker;
}

/** Web-only: run once by the first frame that empties the command buffer */
let hostConfigDone: (() => void) | null = null;

/**
 * Web-only: calls callback once the startup command text (quake.rc with the
 * default binds and the saved config, queued by hostInit) has run, at the
 * end of the first frame that leaves the command buffer empty. A `wait` in a
 * config only delays it.
 */
export function hostSetConfigDoneCallback(
  callback: (() => void) | null,
): void {
  hostConfigDone = callback;
}

/**
 * Web-only: a lockstep frame on a page whose server runs in a Worker. `step`
 * runs the server's tick between the two halves, so this frame reads its
 * reply, as with the server in this thread (docs/design/stage-4-separate-realms.md,
 * Stepping).
 */
export async function hostFrameStep(
  time: number,
  step: (frametime: number) => Promise<void>,
): Promise<void> {
  if (!hostFrameBegin(time)) return;
  if (hostWorkerTick >= 0) {
    const tick = hostWorkerTick;
    hostWorkerTick = -1;
    await step(tick);
  }
  hostFrameEnd();
}

function _hostFrameBeforeServer(time: number): boolean {
  // keep the random time dependent
  // Math.random() is already random in JS

  // decide the simulation time
  if (!_hostFilterTime(time)) {
    return false; // don't run too fast, or packets will flood out
  }

  // allow mice, external controllers, and touch controls to update
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.beforeFrame();

  // process console commands
  cbufExecute();

  // Web-only: once quake.rc and the saved config have run (apps/web/src/main.ts: a URL's
  // ?cfg. settings go on top of them)
  if (hostConfigDone !== null && cbufIsEmpty()) {
    const callback = hostConfigDone;
    hostConfigDone = null;
    callback();
  }

  // Web-only: offer to continue the autosave once per page load (autosave.ts)
  if (autosaveOfferDone === false) {
    autosaveOfferDone = hostMaybeOfferContinue();
  }

  netPoll();

  if (hostTiming.hostNetinterval === 0) {
    hostTiming.hostNetframetime = hostTiming.hostFrametime;

    // if running the server locally, make intentions now
    if (sv.active && clhost !== null) {
      clhost.sendCmd();
    }

    // server operations

    if (sv.active) {
      hostServerFrame();
    }

    // client operations

    // if running the server remotely, send intentions now after
    // the incoming messages have been read
    if (!sv.active && clhost !== null) {
      clhost.sendCmd();
    }
    if (!sv.active) hostWorkerTick = hostTiming.hostNetframetime;
  } else {
    _hostNetFrame();
  }

  return true;
}

function _hostFrameAfterServer(): void {
  const clhost = clientHostState.host;
  hostTiming.hostTime += hostTiming.hostFrametime;

  // fetch results from server
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.readFromServer();
  }

  // Web-only: the tick this frame ran for a server Worker, after the reads,
  // so what it says was read goes first (docs/design/server-worker.md)
  if (hostWorkerTick >= 0) {
    const tick = hostWorkerTick;
    hostWorkerTick = -1;
    if (hostWorkerTicker !== null) hostWorkerTicker(tick);
  }

  // update video
  if (host_speeds.value !== 0) {
    hostSpeedsTime1 = sysFloatTime();
  }

  if (clhost !== null) {
    clhost.renderFrame(host_maxfps.value, hostTiming.realtime);
  }

  if (host_speeds.value !== 0) {
    hostSpeedsTime2 = sysFloatTime();
  }

  // update audio
  if (clhost !== null) {
    clhost.updateAudio();
  }

  if (host_speeds.value !== 0) {
    const pass1 = Math.trunc((hostSpeedsTime1 - hostSpeedsTime3) * 1000);
    hostSpeedsTime3 = sysFloatTime();
    const pass2 = Math.trunc((hostSpeedsTime2 - hostSpeedsTime1) * 1000);
    const pass3 = Math.trunc((hostSpeedsTime3 - hostSpeedsTime2) * 1000);
    conPrintf(
      "%3i tot %3i server %3i gfx %3i snd\n",
      pass1 + pass2 + pass3,
      pass1,
      pass2,
      pass3,
    );
  }

  hostTiming.hostFramecount++;
}

// hostNetTickTime
//
// Renderer/network isolation: how much of the untimed game time accum (in
// seconds, this frame's time included) to run as this frame's tick, or 0 for
// no tick. The caller subtracts the result from accum. At most one tick runs
// per frame.
//
// Ironwail (_Host_Frame) runs one tick of all of accum once it reaches the
// interval. On a 90 Hz display that is a 45 Hz tick, and with frame-time
// jitter around 72 Hz it drops a tick and then runs a double one. Deliberate
// deviation: a tick is one interval, so a display at 72 Hz or faster keeps a
// 72 Hz average, with the remainder carried; a tick that comes up to 1 ms
// early still runs, which absorbs timer jitter. When frames are slower than
// the interval the tick takes all but one interval, so a 60 Hz display
// settles at one 1/60 s tick per frame and the carry never grows past one
// interval. The total of all ticks plus accum is always the total frame time.
export const HOST_NETTICK_SLACK = 0.001;

export function hostNetTickTime(accum: number, interval: number): number {
  if (accum < interval - HOST_NETTICK_SLACK) {
    return 0;
  }

  return Math.max(interval, accum - interval);
}

/**
 * QuakeSpasm/Ironwail Max_Fps_f: isolation is on when host_maxfps is above 72
 * or 0. Deviation: it is also on during a WebXR session, where the headset
 * sets the frame rate and every XR frame has to be drawn. A timedemo keeps
 * the single loop, so it runs as fast as WinQuake's.
 */
function _hostIsXRActive() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.isXRActive() === true;
}

/** cls.timedemo, false with no client */
function _hostTimeDemo() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.timedemo === true;
}

function hostUpdateNetInterval() {
  const maxfps = host_maxfps.value;
  let interval = 0;
  if (
    _hostTimeDemo() === false &&
    (maxfps > 72 || maxfps <= 0 || _hostIsXRActive())
  ) {
    interval = HOST_NETINTERVAL;
  }

  if (interval === hostTiming.hostNetinterval) {
    return;
  }

  if (interval !== 0) {
    conPrintf("Using renderer/network isolation.\n");
  } else {
    conPrintf("Disabling renderer/network isolation.\n");
  }

  hostTiming.hostNetinterval = interval;
  hostTiming.hostNetaccum = 0;
  hostRenderaccum = 0;
  hostLookframetime = 0;
}

/**
 * Returns false if the time is too short to run a frame
 * (exported for tests)
 * @see WinQuake/host.c Host_FilterTime
 */
export function _hostFilterTime(time: number): boolean {
  hostTiming.realtime += time;

  hostUpdateNetInterval();

  if (hostTiming.hostNetinterval === 0) {
    // Don't run too fast - cap at 72 FPS (host_maxfps, 72 or below;
    // QuakeSpasm clamps it to 10 or more)
    // This prevents packets from flooding out and keeps physics consistent
    if (
      _hostTimeDemo() === false &&
      hostTiming.realtime - oldrealtime < 1.0 / Math.max(10, host_maxfps.value)
    ) {
      return false; // framerate is too high
    }
  } else {
    // QuakeSpasm/Ironwail Host_GetFrameInterval: cap render frames at
    // host_maxfps (0 = uncapped). A WebXR session draws every XR frame.
    const maxfps = host_maxfps.value;
    if (maxfps > 0 && _hostIsXRActive() !== true) {
      hostRenderaccum += time;
      const step = hostNetTickTime(
        hostRenderaccum,
        1.0 / Math.min(maxfps, 1000),
      );
      if (step === 0) {
        return false; // framerate is too high
      }
      hostRenderaccum -= step;
    }
  }

  hostRawframetime = hostTiming.realtime - oldrealtime;
  hostTiming.hostFrametime = hostRawframetime;
  oldrealtime = hostTiming.realtime;

  // johnfitz -- host_timescale is more intuitive than host_framerate.
  // As in Ironwail, a scaled frame skips the long/short frame clamp.
  if (host_timescale.value > 0) {
    hostTiming.hostFrametime *= host_timescale.value;
  } else if (host_framerate.value > 0) {
    hostTiming.hostFrametime = host_framerate.value;
  } else {
    // don't allow really long or short frames
    if (hostTiming.hostFrametime > 0.1) {
      hostTiming.hostFrametime = 0.1;
    }
    if (hostTiming.hostFrametime < 0.001) {
      hostTiming.hostFrametime = 0.001;
    }
  }

  return true;
}

/**
 * Ironwail _Host_Frame's network block, run instead of WinQuake's CL_SendCmd /
 * hostServerFrame calls while isolation is on. A frame with no tick only
 * turns the view (clAccumulateCmd).
 *
 * During clSendCmd hostFrametime is the render time since the view last
 * turned: this frame's, or every frame's since the last tick when
 * clAccumulateCmd couldn't turn it. So keyboard, stick and XR turning in
 * clBaseMove / inMove cover each frame once. clSendMove sends the tick's
 * length (hostNetframetime). The local server runs with hostFrametime set
 * to the tick's length.
 * (exported for tests)
 */
export function _hostNetFrame() {
  let dt = hostRawframetime;
  if (dt < 0) dt = 0;
  if (dt > 0.2) dt = 0.2; // Ironwail's CLAMP( 0.0, time, 0.2 )
  hostTiming.hostNetaccum += dt;

  const tick = hostNetTickTime(
    hostTiming.hostNetaccum,
    hostTiming.hostNetinterval,
  );
  if (tick === 0) {
    const clhost = clientHostState.host;
    if (clhost !== null && clhost.accumulateCmd()) {
      hostLookframetime = 0;
    } else {
      hostLookframetime += hostTiming.hostFrametime;
    }
    return;
  }

  hostTiming.hostNetaccum -= tick;

  // Ironwail scales the tick, so ticks keep their real-time rate and
  // each one covers more or less game time
  if (host_timescale.value > 0) {
    hostTiming.hostNetframetime = tick * host_timescale.value;
  } else if (host_framerate.value > 0) {
    hostTiming.hostNetframetime = host_framerate.value;
  } else {
    // don't allow really long ticks, as WinQuake's _Host_FilterTime
    // (Ironwail allows up to 0.2)
    hostTiming.hostNetframetime = tick > 0.1 ? 0.1 : tick;
  }

  let lookframetime = hostLookframetime + hostTiming.hostFrametime;
  if (lookframetime > 0.1) {
    lookframetime = 0.1;
  }
  hostLookframetime = 0;

  // if running the server locally, make intentions now
  if (sv.active) {
    _hostSendCmd(lookframetime);
  }

  if (sv.active) {
    const renderframetime = hostTiming.hostFrametime;
    hostTiming.hostFrametime = hostTiming.hostNetframetime;
    try {
      hostServerFrame();
    } finally {
      hostTiming.hostFrametime = renderframetime;
    }
  }

  // if running the server remotely, send intentions now after
  // the incoming messages have been read
  if (!sv.active) {
    _hostSendCmd(lookframetime);
    hostWorkerTick = hostTiming.hostNetframetime;
  }
}

// clSendCmd with hostFrametime set to lookframetime
function _hostSendCmd(lookframetime: number): void {
  const clhost = clientHostState.host;
  if (clhost === null) return;
  const renderframetime = hostTiming.hostFrametime;
  hostTiming.hostFrametime = lookframetime;
  try {
    clhost.sendCmd();
  } finally {
    hostTiming.hostFrametime = renderframetime;
  }
}
