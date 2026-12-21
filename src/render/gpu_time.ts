// Origin: Icaro
// GPU frame time for the r_gputime cvar (Phase 6, step 6.10).
//
// three r188's GPUTimer times the render passes issued between its begin()
// and end(), with GPU timer queries: WebGPU `timestamp-query` and WebGL2
// `EXT_disjoint_timer_query_webgl2`. Queries are made only while a timer is
// active, and each costs a query (or a slot in a query set) and a read-back, so
// a timer runs for one frame at a time and only while r_gputime is not 0:
//
//   rGPUTimeBeginFrame  begins a timer, unless a read-back is still out
//   ...the frame's passes: clear, world, blend, warp, gamma...
//   rGPUTimeEndFrame    ends it and starts the read-back
//
// So a measurement holds exactly one engine frame. Frames drawn while a
// read-back is pending (it takes a few frames) are not timed. With the cvar at
// 0 no timer runs, no query is made, and these two functions return after one
// comparison.
//
// The backends measure differently (three's choice, r188): WebGPU from the start
// of the frame's first pass to the end of its last, so time the GPU waits
// between passes counts; WebGL2 the sum of the passes, as r187 did on both.
// Neither counts the canvas 2D overlay (the ui/ draw files draw it on a separate
// canvas), buffer copies outside passes or the compositor. Chrome rounds timer
// queries, so a single value is only good to about 0.01 ms.
//
// three reads the queries back once a frame from its animation loop. The
// uncapped loop (vid_vsync 0), a hidden host's Worker ticks and agent lockstep
// don't run that loop, so each frame with a read-back out asks for it here
// too; a second call in a frame does nothing.
//
// When the device can't time passes the status is GPU_UNAVAILABLE, a message
// is printed once and the overlay says so; no timer is begun.

import * as THREE from "three";
import { conPrintf } from "../console/print.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { vidState } from "../platform/vid_state.ts";
import type { CvarDesc } from "../platform/cvar_desc.ts";
import type { RendererContextLike } from "../platform/vid_state.ts";
import { rState } from "./render_state.ts";

/** three r188's GPUTimer, which @types/three (0.187) doesn't declare yet. */
interface GPUTimerLike {
  begin(): void;
  /** null when the queries couldn't be read back */
  end(): Promise<{ readonly delta: number } | null>;
}
const GPUTimer = (THREE as unknown as {
  GPUTimer: new (renderer: unknown) => GPUTimerLike;
}).GPUTimer;

/** 1 times the GPU frame (and the overlay shows it); 0 is off. */
export const r_gputime: CvarDesc = { name: "r_gputime", string: "0", value: 0 };

/** RenderFeedback.gpuStatus: r_gputime is 0 */
export const GPU_OFF = 0;
/** timing; gpuSamples says how many frames have a value */
export const GPU_TIMING = 1;
/** r_gputime is on but this device or browser can't time the GPU */
export const GPU_UNAVAILABLE = 2;

/**
 * The state the overlay and the browser harness read. Also on `globalThis` as
 * `gpu_time` (like `cls` and `cl`), for debugging and tools/browser/perf.js.
 * `samples` and `total_ms` only grow, so a reader takes differences.
 */
export const gputime = {
  status: GPU_OFF as number,
  /** frames with a GPU time since the page loaded */
  samples: 0,
  /** their sum, in ms */
  total_ms: 0,
  /** the latest, in ms */
  last_ms: 0,
};

type Measurement = { readonly delta: number } | null;

let sampling = false; // a timer is running for this frame
let pending = false; // a read-back is out
let timed: unknown = null; // the renderer the state above belongs to
let timer: GPUTimerLike | null = null; // timed's
let onResolved: (m: Measurement) => void;
let onDiscarded: () => void;
let onFailed: () => void;

// A renderer replaced after a lost context or device (context_loss.ts) starts
// over: a read-back out on the old one may never settle, and counts for nothing
function gputimeAttach(r: unknown): void {
  timed = r;
  timer = null; // made once the device is known to time passes
  sampling = pending = false;
  gputime.status = GPU_OFF;
  onResolved = (m) => {
    if (r === vidState.renderer) gputimeResolved(m);
  };
  onDiscarded = () => {
    if (r === vidState.renderer) pending = false;
  };
  onFailed = () => {
    if (r === vidState.renderer) gputimeFailed();
  };
}
let frameStart = 0; // viewPasses when the frame began

export function rGPUTimeInit(): void {
  cvarRegisterVariable(r_gputime);
  Object.defineProperty(globalThis, "gpu_time", {
    value: gputime,
    configurable: true,
  });
}

/** Whether the device exposes timer queries (three: `timestamp-query`). */
function gputimeSupported(): boolean {
  const r = vidState.renderer;
  if (r === null) return false;
  try {
    return r.hasFeature("timestamp-query") === true;
  } catch {
    return false; // before the backend is initialised
  }
}

/** Once a frame, before the frame draws. */
export function rGPUTimeBeginFrame(): void {
  if (r_gputime.value === 0) {
    if (gputime.status !== GPU_OFF) gputime.status = GPU_OFF;
    return;
  }
  const r = vidState.renderer;
  if (r === null) return;
  if (r !== timed) gputimeAttach(r);

  if (gputime.status === GPU_OFF) {
    // just turned on: ask the device once per time it is turned on
    if (gputimeSupported()) {
      gputime.status = GPU_TIMING;
      if (timer === null) timer = new GPUTimer(r);
    } else {
      gputime.status = GPU_UNAVAILABLE;
      conPrintf(
        "r_gputime: this device can't time the GPU (WebGPU timestamp-query " +
          "or EXT_disjoint_timer_query_webgl2 is missing)\n",
      );
    }
  }
  if (gputime.status !== GPU_TIMING || timer === null) return;
  if (sampling) {
    // the last frame threw before rGPUTimeEndFrame: end its timer (begin()
    // throws while one is active) and drop what it measured
    sampling = false;
    pending = true;
    timer.end().then(onDiscarded, onDiscarded);
  }
  if (pending) {
    r.backend.resolveTimestamps?.();
    return;
  }

  timer.begin();
  sampling = true;
  frameStart = rState.viewPasses;
}

function gputimeResolved(m: Measurement): void {
  pending = false;
  // null: the queries were lost (a disjoint timer, or a lost device); 0: no
  // pass was timed. Neither is a new frame
  if (m !== null && m.delta > 0 && Number.isFinite(m.delta)) {
    gputime.last_ms = m.delta;
    gputime.total_ms += m.delta;
    gputime.samples++;
  }
}

function gputimeFailed(): void {
  pending = false;
  gputime.status = GPU_UNAVAILABLE;
  conPrintf("r_gputime: reading the GPU timer failed; timing stopped\n");
}

/** Once a frame, after its last render pass (the gamma pass). */
export function rGPUTimeEndFrame(): void {
  if (!sampling) return;
  sampling = false;
  const r = vidState.renderer;
  if (r === null || timer === null) return;
  pending = true;
  // no 3D view drew (loading, no world yet): what was timed isn't a frame
  const drew = rState.viewPasses !== frameStart;
  timer.end().then(drew ? onResolved : onDiscarded, onFailed);
  r.backend.resolveTimestamps?.();
}

const _pixel = new Uint8Array(4);

/**
 * Scene.finish. WebGL is asynchronous: finish() and a readback of one pixel
 * stand in for glFinish().
 */
export function rGPUFinish(): void {
  const r = vidState.renderer;
  const gl = r !== null && typeof r.getContext === "function" ?
    r.getContext() as RendererContextLike | null :
    null;
  if (gl === null) return;
  if (typeof gl.finish === "function") gl.finish();
  if (typeof gl.readPixels === "function") {
    // a context with readPixels is WebGL's, which has both enums
    gl.readPixels(0, 0, 1, 1, gl.RGBA!, gl.UNSIGNED_BYTE!, _pixel);
  }
}
