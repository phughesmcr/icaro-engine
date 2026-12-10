// Origin: Icaro; Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_screen.c
// Dynamic resolution (web-only). With vid_dynres 1, the 3D
// view's drawing buffer shrinks in coarse steps while frames come slower than
// they should, and grows back when they keep up, so a phone that can't hold
// its frame rate in a big room trades sharpness for smoothness instead. The
// 2D overlay (menus, HUD, console) is a separate canvas and stays sharp.
//
// "Slower than they should" compares an EMA of the time between rendered
// frames (on the frame loop's clock, host_timing.realtime, which sums the
// animation frames' timestamps; a callback that runs late doesn't move it)
// with the interval host_maxfps and the display's refresh allow: a 72 fps cap on a 60 Hz screen draws every vsync (16.7 ms), on a
// 90 Hz screen every second one (22.2 ms), and neither is the GPU's fault.
//
// The refresh interval is estimated from the mean interval of blocks of
// frames (DYNRES_BLOCK seconds each), so a late callback followed by an
// on-time one cancels out. A shorter estimate is only taken once
// DYNRES_HOLD blocks in a row are all shorter and agree (DYNRES_AGREE), and it
// is the longest of them: Chrome on Android can run at 120 Hz while touched,
// and a moment of that, or an uneven mix of both rates, must not make 60 Hz
// read as slow. Nothing is decided before the first estimate, so a game
// already GPU-bound by then (the menus and demos normally aren't) isn't seen
// as slow.
//
// On touch-primary devices a refresh faster than 60 Hz is never expected
// (DYNRES_TOUCH_REFRESH): Chrome on Android switches between 120 and 60 Hz as
// the screen is touched, and from frame intervals a drop to 60 Hz can't be
// told from a GPU that no longer keeps up at 120. So a 90 or 120 Hz phone
// steps down only below about 48 fps.
//
// Elsewhere a screen that slows down (a window moved to a 60 Hz monitor, a
// battery saver's or iOS Low Power Mode's 30 Hz) looks like a GPU that can't
// keep up, and so steps down. The difference shows at the floor: if, after two
// or more steps in one unbroken run of slow frames, frames there are no faster
// than the ones that started the run (by DYNRES_GAIN), resolution buys nothing
// (the display's rate, or a CPU-bound game), so the full scale comes back and
// the slower interval is the one expected until a shorter one holds again. A
// rate that drops while already within one step of the floor can't be judged,
// and stays at the floor until frames keep up again.
//
// At full speed the EMA can't show headroom, so a step up is a probe: it
// waits DYNRES_UP_DELAY seconds, and each probe that has to step down again
// doubles the wait (to DYNRES_UP_DELAY_MAX), so the scale doesn't oscillate.
// Gaps over DYNRES_MAX_GAP (a hidden tab, a map load, a shader hitch) are not
// samples.

import { URL_SAFE } from "../platform/trust.ts";
import { cvarRegisterVariable } from "../core/console/cvar.ts";
import {
  vid,
  VID_MaxScale,
  VID_PhysicalHeight,
  VID_SetDynamicScale,
  VID_SetScaleDivisor,
  vid_state,
} from "../platform/vid_state.ts";
import {
  type DynResStateLike,
  HOSTHIDDEN_RegisterPort,
} from "../platform/ports/host_hidden_port.ts";

/** vid_dynres: 0 off (the default), 1 on. Archived. */
export const vid_dynres = {
  name: "vid_dynres",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Ironwail r_scale (gl_rmain.c, registered in gl_rmisc.c R_Init): draws the
 * 3D view at 1/2, 1/3 or 1/4 (up to vid.maxscale) of the screen's resolution
 * for a pixelated look. Archived. Defined here because it sets the same
 * drawing buffer scale as vid_dynres (see VID_SetScaleDivisor).
 */
export const r_scale = {
  name: "r_scale",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * Ironwail SCR_UpdateScreen: r_refdef.scale = CLAMP (1, (int)r_scale.value,
 * vid.maxscale).
 */
export function R_ScaleDivisor(value: number, maxscale: number): number {
  const n = Math.trunc(value);
  if (!(n > 1)) return 1;
  return n < maxscale ? n : maxscale;
}

/** The scales tried, from full to the floor (times ?scale=, the ceiling). */
export const DYNRES_STEPS = [1, 0.85, 0.7, 0.6, 0.5];

const DYNRES_EMA = 0.1; // weight of each new interval
const DYNRES_SLOW = 1.25; // EMA over this many expected intervals is slow
const DYNRES_FAST = 1.08; // ...and under this many keeps up
const DYNRES_DOWN_AFTER = 0.5; // seconds slow before a step down
const DYNRES_SETTLE = 1; // seconds after a step before the next decision
export const DYNRES_UP_DELAY = 4; // seconds keeping up before a probe up
export const DYNRES_UP_DELAY_MAX = 60;
const DYNRES_PROBE_OK = 10; // a probe this old has stuck: reset the delay
const DYNRES_MAX_GAP = 0.25;
const DYNRES_MIN_GAP = 1 / 250; // shorter isn't a refresh interval
const DYNRES_BLOCK = 0.5; // seconds of frames averaged into one interval
const DYNRES_HOLD = 4; // blocks in a row before a shorter one is believed
const DYNRES_AGREE = 1.08; // ...the longest at most this times the shortest
const DYNRES_GAIN = 1.1; // the floor must be this much faster to be worth it
/** The shortest refresh interval expected of a touch-primary device. */
export const DYNRES_TOUCH_REFRESH = 1 / 60;

/** A fresh controller state (one per page; tests make their own). */
export function DynRes_NewState(): DynResStateLike {
  return {
    level: 0, // index into DYNRES_STEPS
    last: 0, // time of the previous sample, 0 = none
    ema: 0,
    vsync: Infinity, // estimated refresh interval, Infinity = none yet
    blockTime: 0, // seconds in the current block of frames
    blockFrames: 0,
    held: 0, // blocks in a row shorter than vsync
    heldMin: 0, // the shortest and longest mean intervals among them
    heldMax: 0,
    from: 0, // mean interval that started this run of slow steps, 0 = none
    fromLevel: 0, // ...and the level it started at
    slow: 0, // seconds slow in a row
    slowFrames: 0, // ...and the frames in them
    fast: 0, // seconds keeping up in a row
    settle: 0, // seconds before the next decision
    upDelay: DYNRES_UP_DELAY,
    probeAt: 0, // time of the last step up still on probation, 0 = none
  };
}

/**
 * Forgets the timing, keeping the level, the probe back-off and the refresh
 * interval.
 */
export function DynRes_ResetTiming(st: DynResStateLike): void {
  st.last = 0;
  st.ema = 0;
  st.slow = 0;
  st.slowFrames = 0;
  st.fast = 0;
  st.settle = DYNRES_SETTLE;
  st.from = 0; // the frames to come may be a different size
  DynRes_ResetBlocks(st);
}

/** Drops the unfinished run of blocks: its frames weren't consecutive. */
function DynRes_ResetBlocks(st: DynResStateLike): void {
  st.blockTime = 0;
  st.blockFrames = 0;
  st.held = 0;
}

/** Adds one frame interval to the refresh estimate (see the file header). */
function DynRes_Refresh(st: DynResStateLike, dt: number): void {
  st.blockTime += dt;
  st.blockFrames++;
  if (st.blockTime < DYNRES_BLOCK) return;
  const mean = st.blockTime / st.blockFrames;
  st.blockTime = 0;
  st.blockFrames = 0;
  if (mean < DYNRES_MIN_GAP || mean >= st.vsync) {
    st.held = 0;
    return;
  }
  const lo = st.held === 0 ? mean : Math.min(st.heldMin, mean);
  const hi = st.held === 0 ? mean : Math.max(st.heldMax, mean);
  if (hi > lo * DYNRES_AGREE) {
    // a different rate: start the run again from this block
    st.held = 1;
    st.heldMin = mean;
    st.heldMax = mean;
    return;
  }
  st.heldMin = lo;
  st.heldMax = hi;
  if (++st.held < DYNRES_HOLD) return;
  st.vsync = hi;
  st.held = 0;
}

/** Moves to a level and starts the next decision afresh. */
function DynRes_SetLevel(st: DynResStateLike, level: number): number {
  st.level = level;
  st.slow = 0;
  st.slowFrames = 0;
  st.fast = 0;
  st.ema = 0;
  st.settle = DYNRES_SETTLE;
  return level;
}

/**
 * The interval a frame should take: the host_maxfps interval (0 = no cap)
 * rounded up to whole refresh intervals.
 */
export function DynRes_Expected(maxfps: number, vsync: number): number {
  const cap = maxfps > 0 ? 1 / maxfps : 0;
  if (!(vsync < Infinity)) return cap;
  // 5% slack: a 72 fps cap on a 72 Hz screen is one interval, not two
  return vsync * Math.max(1, Math.ceil(cap / vsync - 0.05));
}

/**
 * One rendered frame at time now (seconds, the frame loop's clock). Returns the
 * new level (an index into DYNRES_STEPS) when it changes, else -1. No refresh interval
 * shorter than minRefresh is expected (0 = no limit). floor is the lowest
 * level, for a controller with steps of its own (r_part_cap.ts).
 */
export function DynRes_Sample(
  st: DynResStateLike,
  now: number,
  maxfps: number,
  minRefresh = 0,
  floor = DYNRES_STEPS.length - 1,
): number {
  const dt = now - st.last;
  const first = st.last === 0;
  st.last = now;
  if (first || dt > DYNRES_MAX_GAP || dt <= 0) {
    DynRes_ResetBlocks(st);
    return -1;
  }

  DynRes_Refresh(st, dt);
  st.ema = st.ema === 0 ? dt : st.ema + (dt - st.ema) * DYNRES_EMA;

  // a probe that held long enough: the next one waits the base delay again
  if (st.probeAt !== 0 && now - st.probeAt > DYNRES_PROBE_OK) {
    st.probeAt = 0;
    st.upDelay = DYNRES_UP_DELAY;
  }

  if (st.settle > 0) {
    st.settle -= dt;
    return -1;
  }
  if (st.vsync === Infinity) return -1;

  const ratio = st.ema /
    DynRes_Expected(maxfps, Math.max(st.vsync, minRefresh));
  if (ratio > DYNRES_SLOW) {
    st.slow += dt;
    st.slowFrames++;
    st.fast = 0;
  } else if (ratio < DYNRES_FAST) {
    st.fast += dt;
    st.slow = 0;
  } else {
    st.slow = 0;
    st.fast = 0;
  }
  if (ratio <= DYNRES_SLOW) {
    st.slowFrames = 0;
    st.from = 0; // the run of slow steps ended
  }

  if (st.slow >= DYNRES_DOWN_AFTER) {
    // the mean of the slow frames, not the EMA still catching up with them
    const mean = st.slow / st.slowFrames;
    if (st.level < floor) {
      if (st.probeAt !== 0) {
        // the probe failed: wait longer before the next
        st.upDelay = Math.min(st.upDelay * 2, DYNRES_UP_DELAY_MAX);
        st.probeAt = 0;
      }
      if (st.from === 0) {
        st.from = mean;
        st.fromLevel = st.level;
      }
      return DynRes_SetLevel(st, st.level + 1);
    }
    // at the floor: judge the steps that led here, once. One step is too
    // little to tell: vsync can hide what it gained.
    const from = st.from;
    st.from = 0;
    st.slow = 0;
    st.slowFrames = 0;
    if (
      from !== 0 && st.level - st.fromLevel >= 2 && mean * DYNRES_GAIN > from
    ) {
      // no faster than before the steps: not the resolution
      st.vsync = mean;
      st.upDelay = DYNRES_UP_DELAY;
      st.probeAt = 0;
      return DynRes_SetLevel(st, 0);
    }
  }

  if (st.fast >= st.upDelay && st.level > 0) {
    st.probeAt = now;
    return DynRes_SetLevel(st, st.level - 1);
  }

  return -1;
}

/** The page's controller state (exported for tests). */
export const dynres_state = DynRes_NewState();
HOSTHIDDEN_RegisterPort({
  dynresResetTiming: DynRes_ResetTiming,
  dynresState: dynres_state,
  dynresSteps: DYNRES_STEPS,
});
let dynres_width = 0;
let dynres_height = 0;

/** Registers vid_dynres and r_scale (R_Init). */
export function VID_DynResInit(): void {
  cvarRegisterVariable(vid_dynres);
  cvarRegisterVariable(r_scale);
}

/**
 * Whether dynamic resolution holds at full scale: during a timedemo, while a
 * WebXR session presents, or with vid_vsync 0, whose frames come faster than
 * the display shows them (vid_vsync.ts). Sampling those would make it chase
 * host_maxfps at a cost no one sees, and take their short intervals for the
 * refresh interval after vid_vsync goes back to 1.
 */
export function DynRes_Held(
  timedemo: boolean,
  xr: boolean,
  vsync: number,
): boolean {
  return timedemo === true || xr === true || vsync === 0;
}

/**
 * Once a frame, before the screen is drawn (Host_Frame), so a new buffer size
 * never clears a drawn frame. Does nothing without a renderer (the server and
 * the headless host); hold (DynRes_Held) puts the full scale back. now is
 * host_timing.realtime (see the file header).
 */
export function VID_DynResFrame(
  maxfps: number,
  hold: boolean,
  now: number,
): void {
  if (vid_state.renderer === null) return;

  VID_SetScaleDivisor(
    R_ScaleDivisor(r_scale.value, VID_MaxScale(VID_PhysicalHeight())),
  );

  if (vid_dynres.value === 0 || hold === true) {
    if (dynres_state.level !== 0) {
      dynres_state.level = 0;
      VID_SetDynamicScale(1);
    }
    dynres_state.last = 0;
    return;
  }

  // a resize (rotation, a new window size) changes the work and maybe the
  // screen: start the timing again, keeping the current step
  if (vid.width !== dynres_width || vid.height !== dynres_height) {
    dynres_width = vid.width;
    dynres_height = vid.height;
    DynRes_ResetTiming(dynres_state);
  }

  const level = DynRes_Sample(
    dynres_state,
    now,
    maxfps,
    vid_state.touch_primary === true ? DYNRES_TOUCH_REFRESH : 0,
  );
  if (level !== -1) VID_SetDynamicScale(DYNRES_STEPS[level]);
}
