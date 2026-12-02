// Not in C. GPU frame time for the r_gputime cvar (Phase 6, step 6.10).
//
// three r187 times the render passes of a frame with GPU timer queries: WebGPU
// `timestamp-query` and WebGL2 `EXT_disjoint_timer_query_webgl2`. It does so
// only while `backend.trackTimestamp` is true, and that costs a query set (or
// query objects) and a read-back, so it is switched on for one frame at a time
// and only while r_gputime is not 0:
//
//   R_GPUTime_BeginFrame  turns tracking on, unless a read-back is still out
//   ...the frame's passes: clear, world, blend, warp, gamma...
//   R_GPUTime_EndFrame    asks three to resolve them and turns tracking off
//
// So a batch of queries holds exactly one engine frame and the resolved value
// is that frame's total, summed over its passes. Frames drawn while a
// read-back is pending (it takes a few frames) are not timed. With the cvar at
// 0 three's own default stays: tracking off, no queries, nothing resolved,
// and these two functions return after one comparison.
//
// What is timed is the GPU's time inside render passes. It leaves out the
// canvas 2D overlay (gl_draw.ts draws it on a separate canvas), buffer copies
// outside passes and the compositor. Chrome rounds timer queries, so a single
// value is only good to about 0.01 ms.
//
// When the device can't time passes the status is GPU_UNAVAILABLE, a message
// is printed once and the overlay says so; three is never asked to resolve
// (it would log a warning, which the browser harness counts as a problem).

import { Con_Printf } from "../core/common.ts";
import { Cvar_RegisterVariable } from "../core/cvar.ts";
import { vid_state } from "../platform/vid_state.ts";
import type { CvarDesc } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";

/** 1 times the GPU frame (and the overlay shows it); 0 is off. */
export const r_gputime: CvarDesc = { name: "r_gputime", string: "0", value: 0 };

/** RenderFeedback.gpu_status: r_gputime is 0 */
export const GPU_OFF = 0;
/** timing; gpu_samples says how many frames have a value */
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

let supported: boolean | null = null;
let sampling = false; // tracking is on for this frame
let pending = false; // a resolve is out
let frame_start = 0; // r_framecount when the frame began

export function R_GPUTime_Init(): void {
  Cvar_RegisterVariable(r_gputime);
  Object.defineProperty(globalThis, "gpu_time", {
    value: gputime,
    configurable: true,
  });
}

/** Whether the device exposes timer queries (three: `timestamp-query`). */
function GPUTime_Supported(): boolean {
  const r = vid_state.renderer;
  if (r === null) return false;
  try {
    return r.hasFeature("timestamp-query") === true;
  } catch {
    return false; // before the backend is initialised
  }
}

/** Once a frame, before the frame draws. */
export function R_GPUTime_BeginFrame(): void {
  if (r_gputime.value === 0) {
    if (gputime.status !== GPU_OFF) gputime.status = GPU_OFF;
    return;
  }
  const r = vid_state.renderer;
  if (r === null) return;

  if (gputime.status === GPU_OFF) {
    // just turned on: ask the device once per time it is turned on
    supported = GPUTime_Supported();
    if (supported) {
      gputime.status = GPU_TIMING;
    } else {
      gputime.status = GPU_UNAVAILABLE;
      Con_Printf(
        "r_gputime: this device can't time the GPU (WebGPU timestamp-query " +
          "or EXT_disjoint_timer_query_webgl2 is missing)\n",
      );
    }
  }
  if (gputime.status !== GPU_TIMING || pending) return;

  r.backend.trackTimestamp = true;
  sampling = true;
  frame_start = r_state.r_framecount;
}

function GPUTime_Resolved(ms: unknown): void {
  pending = false;
  // three hands back its last value when no query finished (a disjoint
  // timer, or a lost context): that is not a new frame
  if (typeof ms === "number" && ms > 0 && Number.isFinite(ms)) {
    gputime.last_ms = ms;
    gputime.total_ms += ms;
    gputime.samples++;
  }
}

function GPUTime_Failed(): void {
  pending = false;
  gputime.status = GPU_UNAVAILABLE;
  Con_Printf("r_gputime: reading the GPU timer failed; timing stopped\n");
}

/** Once a frame, after its last render pass (the gamma pass). */
export function R_GPUTime_EndFrame(): void {
  if (!sampling) return;
  sampling = false;
  const r = vid_state.renderer;
  if (r === null) return;
  if (r_state.r_framecount === frame_start) {
    // no 3D view drew (loading, no world yet): nothing to resolve
    r.backend.trackTimestamp = false;
    return;
  }
  pending = true;
  // three checks trackTimestamp when resolveTimestampsAsync is called, before
  // its first await, so tracking can go off right after the call
  r.resolveTimestampsAsync("render").then(GPUTime_Resolved, GPUTime_Failed);
  r.backend.trackTimestamp = false;
}
