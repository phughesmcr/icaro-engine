/// <reference lib="dom" />
// Origin: Icaro; QuakeSpasm Quake/gl_vidsdl.c; Ironwail Quake/gl_vidsdl.c
// vid_vsync (QuakeSpasm/Ironwail gl_vidsdl.c): nonzero waits for the
// display's refresh, 0 draws frames as fast as host_maxfps allows. A browser
// has no swap interval to set, so here it picks what drives hostFrame:
// nonzero is requestAnimationFrame, as before; 0 is a MessageChannel and
// setTimeout loop paced by host_maxfps while the tab is visible and no WebXR
// session is active, falling back to requestAnimationFrame otherwise.
//
// The compositor still shows the canvas once per refresh, so 0 draws frames
// that are never shown and costs CPU and battery without a smoother picture.
// What it is good for is what it is used for in QuakeSpasm: timedemo and
// other benchmarks, which run at the engine's speed instead of the display's.
// The game ticks at 72 Hz either way (host.ts hostNetinterval).
//
// Deviations: the default is 1 (QuakeSpasm and Ironwail default to 0), as the
// browser has always synced frames to the display. Ironwail's swap intervals
// (2 to 4, and negative for adaptive vsync) all count as 1.

import { vid_vsync } from "../vid_state.ts";

/** Frames come from requestAnimationFrame. */
export const VSYNC_RAF = 0;
/** Frames come from the MessageChannel/setTimeout loop. */
export const VSYNC_UNCAPPED = 1;

/** VSYNC_RAF or VSYNC_UNCAPPED. */
type VSyncMode = typeof VSYNC_RAF | typeof VSYNC_UNCAPPED;

/**
 * What the frame loop reads of the renderer (three's WebGPURenderer): xr is
 * its WebXR manager.
 */
interface FrameLoopRenderer {
  xr?: { isPresenting: boolean };
  setAnimationLoop: (callback: ((time: number) => void) | null) => unknown;
}

/**
 * apps/web/src/engine_start.ts's frame function: nowMs on performance.now()'s clock; false when
 * it ran no frame.
 */
type FrameLoopFrame = (nowMs: number) => boolean;

// The fastest the uncapped loop asks for frames when host_maxfps is 0. It
// matches host.ts, whose frames are at least 1 ms long (_Host_FilterTime) and
// whose render cap stops at 1000 fps.
const VSYNC_MAX_FPS = 1000;
// A wait shorter than this runs the frame at once: host.ts runs a tick up to
// HOST_NETTICK_SLACK (1 ms) early, and timers aren't finer than that
export const VSYNC_MIN_WAIT = 1;

/**
 * Which scheduler drives frames: VSYNC_UNCAPPED only with vid_vsync 0 in a
 * visible tab outside WebXR (an XR session has to draw on its own frames,
 * and a hidden tab shouldn't spin).
 */
export function vidFrameMode(
  vsync: number,
  hidden: boolean,
  xr: boolean,
): VSyncMode {
  if (vsync !== 0 || hidden === true || xr === true) return VSYNC_RAF;
  return VSYNC_UNCAPPED;
}

/**
 * Milliseconds between uncapped frames for host_maxfps (0 = no cap, paced
 * at VSYNC_MAX_FPS). A timedemo isn't paced (0), as _Host_FilterTime doesn't
 * cap it either.
 */
export function vidUncappedInterval(
  maxfps: number,
  timedemo: boolean,
): number {
  if (timedemo === true) return 0;
  return 1000 / (maxfps > 0 ? Math.min(maxfps, VSYNC_MAX_FPS) : VSYNC_MAX_FPS);
}

/**
 * When the frame after one that began at now is due (ms), given when this
 * one was due. Keeping to the schedule makes up for timers that fire late,
 * so the average holds host_maxfps; a frame more than an interval behind
 * (a hitch, a slow frame) starts the schedule again from now.
 */
export function vidUncappedNext(
  due: number,
  now: number,
  interval: number,
): number {
  const next = due + interval;
  return next < now ? now + interval : next;
}

let vsyncFrame: FrameLoopFrame | null = null; // set by vidStartFrameLoop
let vsyncInterval: (() => number) | null = null; // vidUncappedInterval(...)
let vsyncRenderer: FrameLoopRenderer | null = null;
let vsyncChannel: MessageChannel | null = null;
let vsyncRunning = false; // the uncapped loop has a frame or wait queued
let vsyncHoldId = 0; // the window frame driving the loop while it is held
let vsyncDue = 0; // performance.now() time the next uncapped frame is due

// Only called while the loop runs (vsyncChannel is set): vidStopFrameLoop
// clears vsyncRenderer and vsyncChannel together
function vidCurrentMode(): VSyncMode {
  return vidFrameMode(
    vid_vsync.value,
    document.visibilityState === "hidden",
    // what makes Three.js run the animation loop on the XR session's frames
    // (webxr.ts isXRActive, without the import cycle back to video.ts)
    vsyncRenderer!.xr !== undefined &&
      vsyncRenderer!.xr.isPresenting === true,
  );
}

// A message runs the next frame, or waits for it. The wait's setTimeout is
// set from a message task, not a timer, so the browser's 4 ms clamp on
// nested timers doesn't apply to it.
function vidUncappedMessage() {
  const wait = vsyncDue - performance.now();
  if (wait >= VSYNC_MIN_WAIT) {
    setTimeout(vidUncappedFrame, wait);
    return;
  }
  vidUncappedFrame();
}

function vidUncappedFrame() {
  if (vsyncChannel === null || vidCurrentMode() !== VSYNC_UNCAPPED) {
    vsyncRunning = false; // requestAnimationFrame takes over
    return;
  }
  const now = performance.now();
  // frame returns false when it didn't run one (the agent's lockstep):
  // stop until the next animation frame, rather than spin. Both are set
  // while vsyncChannel is (vidStartFrameLoop).
  if (vsyncFrame!(now) === false) {
    vsyncRunning = false;
    return;
  }
  vsyncDue = vidUncappedNext(vsyncDue, now, vsyncInterval!());
  vsyncChannel.port2.postMessage(null);
}

function vidAnimationFrame(timestamp: number) {
  if (vsyncChannel === null || vidCurrentMode() === VSYNC_RAF) {
    // set: renderer.setAnimationLoop runs this only after vidStartFrameLoop
    vsyncFrame!(timestamp);
    return;
  }
  if (vsyncRunning === false) {
    vsyncRunning = true;
    vsyncDue = 0;
    vsyncChannel.port2.postMessage(null);
  }
}

/**
 * Starts the frame loop: renderer.setAnimationLoop (requestAnimationFrame, or
 * the XR session's) always runs, and either calls frame itself or, with
 * vid_vsync 0, starts the uncapped loop if it has stopped. frame gets a
 * timestamp in milliseconds on the performance.now() clock and returns false
 * if it ran no frame; interval returns the uncapped loop's pacing in ms
 * (vidUncappedInterval).
 */
export function vidStartFrameLoop(
  renderer: FrameLoopRenderer,
  frame: FrameLoopFrame,
  interval: () => number,
): void {
  vsyncFrame = frame;
  vsyncInterval = interval;
  vsyncRenderer = renderer;
  if (typeof MessageChannel === "function") {
    vsyncChannel = new MessageChannel();
    vsyncChannel.port1.onmessage = vidUncappedMessage;
  }
  renderer.setAnimationLoop(vidAnimationFrame);
}

/**
 * Runs the loop on the window's animation frames: the renderer is about to be
 * disposed (context_loss.ts), which stops its own loop, and the game, network
 * and sound keep running meanwhile. vidResumeFrameLoop hands the loop back.
 */
export function vidHoldFrameLoop(): void {
  if (vsyncRenderer === null || vsyncHoldId !== 0) return;
  vsyncRenderer.setAnimationLoop(null);
  vsyncHoldId = requestAnimationFrame(vidHeldFrame);
}

/** Moves the loop to renderer, which replaces the one it ran on. */
export function vidResumeFrameLoop(renderer: FrameLoopRenderer): void {
  if (vsyncRenderer === null) return; // not started
  vidCancelHeldFrame();
  vsyncRenderer = renderer;
  renderer.setAnimationLoop(vidAnimationFrame);
}

function vidHeldFrame(timestamp: number): void {
  vsyncHoldId = requestAnimationFrame(vidHeldFrame);
  vidAnimationFrame(timestamp);
}

function vidCancelHeldFrame(): void {
  if (vsyncHoldId !== 0) cancelAnimationFrame(vsyncHoldId);
  vsyncHoldId = 0;
}

/** Stops the frame loop vidStartFrameLoop started. */
export function vidStopFrameLoop(): void {
  vidCancelHeldFrame();
  if (vsyncRenderer !== null) vsyncRenderer.setAnimationLoop(null);
  if (vsyncChannel !== null) {
    vsyncChannel.port1.close();
    vsyncChannel.port2.close();
  }
  vsyncRenderer = null;
  vsyncChannel = null;
  vsyncRunning = false;
}
