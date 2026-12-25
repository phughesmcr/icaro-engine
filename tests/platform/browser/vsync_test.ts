// vid_vsync: which scheduler drives frames, the uncapped loop's pacing, and
// the loop itself with a stand-in renderer and document (vsync.ts)

import { assertEqual, assertExists, assertNear } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import {
  vidFrameMode,
  vidHoldFrameLoop,
  vidResumeFrameLoop,
  vidStartFrameLoop,
  vidStopFrameLoop,
  vidUncappedInterval,
  vidUncappedNext,
  VSYNC_RAF,
  VSYNC_UNCAPPED,
} from "../../../src/platform/browser/vsync.ts";
import { vid_vsync } from "../../../src/platform/vid_state.ts";
// video.ts alone hits a pre-existing import cycle (refdef.ts VRect TDZ), as in
// dynamic_resolution_test.ts
await import("../../../src/render/world_surfaces.ts");
const { dynresHeld } = await import(
  "../../../src/util/dynres.ts"
);

Deno.test("vid_vsync: the uncapped loop only with 0, visible and outside XR", () => {
  assertEqual(vidFrameMode(0, false, false), VSYNC_UNCAPPED, "0, visible");
  assertEqual(vidFrameMode(1, false, false), VSYNC_RAF, "1");
  // Ironwail's swap intervals and adaptive vsync all mean on
  assertEqual(vidFrameMode(2, false, false), VSYNC_RAF, "interval 2");
  assertEqual(vidFrameMode(-1, false, false), VSYNC_RAF, "adaptive");
  assertEqual(vidFrameMode(0, true, false), VSYNC_RAF, "hidden tab");
  assertEqual(vidFrameMode(0, false, true), VSYNC_RAF, "WebXR session");
  assertEqual(vidFrameMode(0, true, true), VSYNC_RAF, "hidden and XR");
});

Deno.test("vid_vsync: uncapped frames are paced by host_maxfps", () => {
  assertNear(vidUncappedInterval(250, false), 4, 1e-9, "250 fps");
  assertNear(vidUncappedInterval(120, false), 1000 / 120, 1e-9, "120 fps");
  assertNear(vidUncappedInterval(60, false), 1000 / 60, 1e-9, "60 fps");
  // 0 (no cap) and caps above it stop at 1000 fps, as host.ts does
  assertNear(vidUncappedInterval(0, false), 1, 1e-9, "no cap");
  assertNear(vidUncappedInterval(5000, false), 1, 1e-9, "over 1000");
  // a timedemo runs as fast as it can, as in _Host_FilterTime
  assertEqual(vidUncappedInterval(250, true), 0, "timedemo");
  assertEqual(vidUncappedInterval(0, true), 0, "timedemo, no cap");
});

Deno.test("vid_vsync: the schedule makes up for late timers and resets after a hitch", () => {
  // on time: one interval on
  assertEqual(vidUncappedNext(100, 100, 4), 104, "on time");
  // 1.5 ms late: the next is still due on the grid, so it comes sooner
  assertEqual(vidUncappedNext(100, 101.5, 4), 104, "a little late");
  // more than an interval behind: start again from now
  assertEqual(vidUncappedNext(100, 110, 4), 114, "a hitch");
  // the loop starts with nothing due
  assertEqual(vidUncappedNext(0, 5000, 4), 5004, "first frame");
  // a timedemo (interval 0) is always due
  assertEqual(vidUncappedNext(5000, 5003, 0), 5003, "timedemo");

  // 1000 frames whose timers each fire 0.7 ms late still average 250 fps
  let due = 0;
  let now = 1000;
  let first = 0;
  for (let i = 0; i < 1000; i++) {
    due = vidUncappedNext(due, now, 4);
    if (i === 0) first = now;
    now = Math.max(now + 0.2, due + 0.7); // the frame, then a late wake
  }
  assertNear(
    Math.round((now - first) / 1000),
    4,
    1e-9,
    "average interval (ms)",
  );
});

Deno.test("vid_vsync: dynamic resolution holds while frames are uncapped", () => {
  assertEqual(dynresHeld(false, false, 1), false, "normal play");
  assertEqual(dynresHeld(false, false, 0), true, "vid_vsync 0");
  assertEqual(dynresHeld(true, false, 1), true, "timedemo");
  assertEqual(dynresHeld(false, true, 1), true, "WebXR");
});

function macrotask() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// The uncapped loop runs on MessageChannel messages, which a timer set later
// can overtake: wait for what a message does, not for a number of timers
async function waitUntil(done: () => boolean, msg: string) {
  const limit = performance.now() + 5000;
  while (done() === false) {
    if (performance.now() > limit) throw new Error(msg + ": timed out");
    await macrotask();
  }
}

/** The renderer's part in the loop; the test makes its animation frames */
class LoopRenderer {
  loop: ((time: number) => void) | null = null;

  setAnimationLoop(fn: ((time: number) => void) | null) {
    this.loop = fn;
  }
  animationFrame(time: number) {
    assertExists(this.loop);
    this.loop(time);
  }
}

Deno.test("vid_vsync: the frame loop switches between animation frames and the uncapped loop", async () => {
  const page = { visibilityState: "visible" };
  using _document = stubGlobal("document", page);
  const oldVsync = vid_vsync.value;
  const renderer = new LoopRenderer();
  const stamps: number[] = [];
  let lockstep = false;
  let refused = 0;
  function frame(timestamp: number) {
    if (lockstep) {
      refused++;
      return false;
    }
    stamps.push(timestamp);
    return true;
  }

  try {
    vidStartFrameLoop(renderer, frame, () => 0);
    assertEqual(typeof renderer.loop, "function", "animation loop set");

    // vid_vsync 1: each animation frame is a frame
    vid_vsync.value = 1;
    renderer.animationFrame(16);
    renderer.animationFrame(33);
    assertEqual(stamps.join(), "16,33", "animation frames drive it");

    // vid_vsync 0: the animation frame only starts the uncapped loop, which
    // keeps going between animation frames on performance.now() stamps
    vid_vsync.value = 0;
    stamps.length = 0;
    renderer.animationFrame(50);
    assertEqual(stamps.length, 0, "no frame from the animation frame");
    await waitUntil(() => stamps.length > 1, "uncapped frames run");
    assertEqual(stamps.includes(50), false, "stamps are its own");
    // another animation frame doesn't start a second loop or draw
    renderer.animationFrame(66);
    assertEqual(stamps.includes(66), false, "animation frame skipped");

    // a hidden tab stops the loop; requestAnimationFrame takes over
    page.visibilityState = "hidden";
    await macrotask();
    const stopped = stamps.length;
    await macrotask();
    await macrotask();
    assertEqual(stamps.length, stopped, "stopped while hidden");
    renderer.animationFrame(500);
    assertEqual(stamps[stamps.length - 1], 500, "animation frame while hidden");

    // visible again: the next animation frame restarts it
    page.visibilityState = "visible";
    renderer.animationFrame(516);
    assertEqual(stamps[stamps.length - 1], 500, "restart doesn't draw");
    await waitUntil(() => stamps.length > stopped + 1, "running again");

    // a frame that doesn't run (lockstep) stops the loop rather than spin
    lockstep = true;
    await waitUntil(() => refused > 0, "a frame that didn't run");
    lockstep = false;
    const held = stamps.length;
    await macrotask();
    await macrotask();
    assertEqual(stamps.length, held, "stopped after a frame that didn't run");
    renderer.animationFrame(600);
    await waitUntil(
      () => stamps.length > held,
      "the next animation frame resumes",
    );

    // back to 1: the loop ends and animation frames draw again
    vid_vsync.value = 1;
    await macrotask();
    await macrotask();
    const back = stamps.length;
    await macrotask();
    assertEqual(stamps.length, back, "uncapped loop ended");
    renderer.animationFrame(700);
    assertEqual(stamps[stamps.length - 1], 700, "animation frames again");
  } finally {
    vid_vsync.value = oldVsync;
    vidStopFrameLoop();
  }
  assertEqual(renderer.loop, null, "stop clears the animation loop");
});

Deno.test("the frame loop runs on the window while its renderer is replaced", () => {
  const oldVsync = vid_vsync.value;
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  using _request = stubGlobal(
    "requestAnimationFrame",
    (fn: FrameRequestCallback) => {
      pending.set(++nextId, fn);
      return nextId;
    },
  );
  using _cancel = stubGlobal(
    "cancelAnimationFrame",
    (id: number) => pending.delete(id),
  );
  using _document = stubGlobal("document", { visibilityState: "visible" });
  const stamps: number[] = [];
  const fireWindowFrame = (stamp: number) => {
    const [[id, fn]] = pending;
    pending.delete(id);
    fn(stamp);
  };

  try {
    vid_vsync.value = 1;
    const old = new LoopRenderer();
    vidStartFrameLoop(
      old,
      (stamp) => {
        stamps.push(stamp);
        return true;
      },
      () => 0,
    );
    vidHoldFrameLoop();
    assertEqual(old.loop, null, "off the old renderer");
    fireWindowFrame(16);
    fireWindowFrame(33);
    assertEqual(stamps.join(), "16,33", "window frames drive it");

    const next = new LoopRenderer();
    vidResumeFrameLoop(next);
    assertEqual(pending.size, 0, "no window frame left");
    next.animationFrame(50);
    assertEqual(stamps.join(), "16,33,50", "the new renderer drives it");
  } finally {
    vidStopFrameLoop();
    vid_vsync.value = oldVsync;
  }
});
