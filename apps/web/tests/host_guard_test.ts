// host_guard.ts: a throw inside a frame doesn't end the frame loop, repeated
// ones call Host_Error once, and Quake's own errors are left as they were

import { assertEqual } from "../../../tests/support/assert.ts";
import { required } from "../../../tests/support/required.ts";
import { stubGlobal } from "../../../tests/support/stub_global.ts";
import {
  HOSTGUARD_CLEAN_FRAMES,
  HOSTGUARD_LOG_REPEAT_MS,
  HOSTGUARD_MAX_FAILURES,
  hostGuardCreate,
} from "../src/host_guard.ts";
import { HostError } from "../../../src/util/host_error.ts";
import { sysError, sysIsFatalError } from "../../../src/platform/sys.ts";
import {
  vidStartFrameLoop,
  vidStopFrameLoop,
} from "../../../src/platform/browser/vsync.ts";
import { vid_vsync } from "../../../src/platform/vid_state.ts";

interface GuardState {
  /**
   * What the following frames do: "run" to the end, "skip" (as when
   * _Host_FilterTime does), or throw this, which can be any value
   */
  next: unknown;
  calls: number;
  completed: number;
  hostErrors: string[];
  printed: unknown[];
  logged: number;
  time: number;
}

// A guard over a stand-in hostFrame.
function setup(externals: Parameters<typeof hostGuardCreate>[0] = {}) {
  const state: GuardState = {
    next: "run",
    calls: 0,
    completed: 0,
    hostErrors: [],
    printed: [],
    logged: 0,
    time: 0,
  };
  const guard = hostGuardCreate({
    frame() {
      state.calls++;
      if (state.next === "run") state.completed++;
      else if (state.next !== "skip") throw state.next;
    },
    framecount: () => state.completed,
    hostError(message) {
      state.hostErrors.push(message);
      throw new HostError("Host_Error: " + message);
    },
    print: (_fmt, text) => state.printed.push(text),
    now: () => state.time,
    ...externals,
  });
  const step = (next: unknown, count = 1): boolean => {
    state.next = next;
    const original = console.error;
    console.error = () => state.logged++;
    try {
      let result = true;
      for (let i = 0; i < count; i++) result = guard(1 / 72);
      return result;
    } finally {
      console.error = original;
    }
  };
  return Object.assign(state, { guard, step });
}

const bug = new TypeError("cmd is null");

Deno.test("host guard: one throw is logged and later frames run", () => {
  const s = setup();
  assertEqual(s.step(bug), true, "the loop is told to carry on");
  assertEqual(s.step("run", 3), true, "after");
  assertEqual(s.calls, 4, "calls");
  assertEqual(s.completed, 3, "completed");
  assertEqual(s.logged, 1, "console.error");
  assertEqual(
    s.printed.join(""),
    "Host_Frame threw: TypeError: cmd is null\n",
    "console",
  );
  assertEqual(s.hostErrors.length, 0, "no Host_Error");
});

Deno.test("host guard: repeated throws call Host_Error once, then go quiet", () => {
  const s = setup();
  s.step(bug, HOSTGUARD_MAX_FAILURES - 1);
  assertEqual(s.hostErrors.length, 0, "under the limit");
  assertEqual(s.step(bug), true, "the cut-off keeps the loop");
  assertEqual(s.hostErrors.length, 1, "at the limit");
  assertEqual(
    s.hostErrors[0],
    "Host_Frame keeps failing: TypeError: cmd is null",
    "message",
  );
  assertEqual(s.printed.length, 2, "the first throw and the cut-off");
  s.step(bug, 500);
  s.step(new Error("another"), 500);
  assertEqual(s.hostErrors.length, 1, "once");
  assertEqual(s.printed.length, 2, "quiet");
  assertEqual(s.logged, 1, "its own Host_Error throw isn't logged");
  assertEqual(s.calls, HOSTGUARD_MAX_FAILURES + 1000, "still running");
});

Deno.test("host guard: a clean run starts the count again", () => {
  const s = setup();
  s.step(bug, HOSTGUARD_MAX_FAILURES);
  s.step("run", HOSTGUARD_CLEAN_FRAMES);
  s.time += HOSTGUARD_LOG_REPEAT_MS;
  s.step(bug, HOSTGUARD_MAX_FAILURES - 1);
  assertEqual(s.hostErrors.length, 1, "counting from zero");
  s.step(bug);
  assertEqual(s.hostErrors.length, 2, "armed again");
});

Deno.test("host guard: failures between completed frames still add up", () => {
  const s = setup();
  // a server tick that throws, with render-only frames between the ticks
  for (let i = 0; i < HOSTGUARD_MAX_FAILURES; i++) {
    s.step(bug);
    s.step("run", HOSTGUARD_CLEAN_FRAMES - 1);
  }
  assertEqual(s.hostErrors.length, 1, "Host_Error");
});

Deno.test("host guard: skipped frames don't end a run of failures", () => {
  const s = setup();
  for (let i = 0; i < HOSTGUARD_MAX_FAILURES; i++) {
    s.step(bug);
    s.step("skip", HOSTGUARD_CLEAN_FRAMES * 2);
  }
  assertEqual(s.hostErrors.length, 1, "Host_Error");
});

Deno.test("host guard: the same message isn't logged again at once", () => {
  const s = setup();
  s.step(bug);
  s.step("run", HOSTGUARD_CLEAN_FRAMES);
  s.step(bug);
  assertEqual(s.logged, 1, "repeat");
  s.step(new Error("another"));
  assertEqual(s.logged, 2, "a new message");
  s.time += HOSTGUARD_LOG_REPEAT_MS;
  s.step(new Error("another"));
  assertEqual(s.logged, 3, "after the interval");
});

Deno.test("host guard: any thrown value, and a failing print or Host_Error", () => {
  const unprintable = {
    toString() {
      throw new Error("no");
    },
  };
  const s = setup({
    print() {
      throw new Error("console broken");
    },
    hostError() {
      throw new TypeError("shutdown broke too");
    },
  });
  for (const value of [null, undefined, "text", unprintable]) {
    assertEqual(s.step(value), true, "kept going");
  }
  assertEqual(s.step(bug, HOSTGUARD_MAX_FAILURES), true, "past the cut-off");
});

Deno.test("host guard: a plain Error is not a Host_Error", () => {
  const s = setup({
    hostError() {
      throw new Error("Host_Error: not really");
    },
  });
  assertEqual(s.step(bug, HOSTGUARD_MAX_FAILURES), true, "the loop carries on");
  assertEqual(
    s.printed.some((line) => String(line).startsWith("Host_Error failed:")),
    true,
    "the message prefix is not enough",
  );
});

Deno.test("host guard: a HostError from the cut-off is caught", () => {
  const s = setup({
    hostError(message) {
      throw new HostError("Host_Error: " + message);
    },
  });
  assertEqual(s.step(bug, HOSTGUARD_MAX_FAILURES), true, "the loop carries on");
  assertEqual(
    s.printed.some((line) => String(line).startsWith("Host_Error failed:")),
    false,
    "caught",
  );
  assertEqual(s.logged, 1, "the HostError itself isn't logged");
});

Deno.test("host guard: Sys_Error stays fatal", () => {
  let fatal: unknown = null;
  const original = console.error;
  console.error = () => {};
  try {
    sysError("hunk overflow");
  } catch (e) {
    fatal = e;
  } finally {
    console.error = original;
  }
  assertEqual(sysIsFatalError(fatal), true, "marked");
  assertEqual(sysIsFatalError(bug), false, "others aren't");
  assertEqual(sysIsFatalError(null), false, "null");

  const s = setup();
  let thrown: unknown = null;
  try {
    s.step(fatal);
  } catch (e) {
    thrown = e;
  }
  assertEqual(thrown, fatal, "rethrown");
  assertEqual(s.step("run"), false, "no frame after it");
  assertEqual(s.calls, 1, "Host_Frame not run again");

  // from the cut-off's own hostError too ("recursively entered")
  const s2 = setup({
    hostError() {
      throw fatal;
    },
  });
  thrown = null;
  try {
    s2.step(bug, HOSTGUARD_MAX_FAILURES);
  } catch (e) {
    thrown = e;
  }
  assertEqual(thrown, fatal, "rethrown from the cut-off");
  assertEqual(s2.step("run"), false, "halted");
});

function macrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Turns of the event loop until done() is true, for a while at most: a posted
 * message and a timer run in no fixed order.
 */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && done() === false; i++) await macrotask();
}

Deno.test("host guard: both of vid_vsync.ts's loops survive a throw", async () => {
  using _document = stubGlobal("document", { visibilityState: "visible" });
  const oldVsync = vid_vsync.value;
  // as Three's WebGLAnimation: the next frame is requested after the callback
  // returns, so a callback that throws is the last
  type FrameLoop = (time: number) => void;
  let loop: FrameLoop | null = null;
  const renderer = {
    requested: false,
    setAnimationLoop(fn: FrameLoop | null) {
      loop = fn;
      this.requested = fn !== null;
    },
    animationFrame(time: number) {
      if (this.requested === false) return false;
      this.requested = false;
      required(loop)(time);
      this.requested = true;
      return true;
    },
  };
  const s = setup();

  try {
    vidStartFrameLoop(renderer, s.guard, () => 0);
    const original = console.error;
    console.error = () => {};
    try {
      vid_vsync.value = 1;
      s.next = bug;
      renderer.animationFrame(16);
      s.next = "run";
      assertEqual(renderer.animationFrame(33), true, "rAF asked again");
      assertEqual(s.completed, 1, "rAF frame after the throw");

      vid_vsync.value = 0;
      s.next = bug;
      renderer.animationFrame(50); // starts the uncapped loop
      const calls = s.calls;
      await until(() => s.calls > calls);
      assertEqual(s.calls > calls, true, "uncapped frames that throw");
      s.next = "run";
      await until(() => s.completed > 1);
      assertEqual(s.completed > 1, true, "uncapped loop still going");
    } finally {
      console.error = original;
    }
  } finally {
    vid_vsync.value = oldVsync;
    vidStopFrameLoop();
  }
});
