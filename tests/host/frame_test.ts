// host/frame.ts: the frame's reports. serverprofile counts on what the
// host_speeds test before it leaves, so it fails when run alone.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { output } from "../support/host_commands.ts";

const cvar = await import("../../src/console/cvar.ts");
const { host_speeds } = await import("../../src/host/frame_cvars.ts");
const { hostFrame, hostFrameBegin, hostFrameEnd, hostSetConfigDoneCallback } =
  await import("../../src/host/frame.ts");
const { comFetchThen } = await import("../../src/fs/late_files.ts");
const { comAddVirtualFile } = await import("../../src/fs/game_files.ts");
const { HostError } = await import("../../src/util/host_error.ts");
const { hostTiming } = await import("../../src/sim/frame_clock.ts");
const { host_maxfps, serverprofile } = await import(
  "../../src/sim/rules_cvars.ts"
);

Deno.test("host_speeds prints the frame timings each frame (host.c _Host_Frame)", () => {
  if (cvar.cvarFindVar("host_speeds") === null) {
    cvar.cvarRegisterVariable(host_speeds);
  }
  try {
    // 0.1 s frames pass _Host_FilterTime, so each call runs a whole frame
    cvar.cvarSet("host_speeds", "0");
    // the first frame may print "Using renderer/network isolation."
    output(() => hostFrame(0.1));
    assertEqual(output(() => hostFrame(0.1)), "", "off: nothing printed");

    cvar.cvarSet("host_speeds", "1");
    const lines = output(() => {
      hostFrame(0.1);
      hostFrame(0.1);
    }).split("\n");
    assertEqual(lines.length, 3, "one line per frame");
    for (const line of lines.slice(0, 2)) {
      if (
        // %3i is a least width: the first line counts from time 0, so it is
        // as wide as the run is long
        /^[ \d]{2,}\d tot [ \d]{2,}\d server [ \d]{2,}\d gfx [ \d]{2,}\d snd$/
          .test(
            line,
          ) !== true
      ) {
        throw new Error(
          '"%3i tot %3i server %3i gfx %3i snd", got ' + JSON.stringify(line),
        );
      }
    }
  } finally {
    cvar.cvarSet("host_speeds", "0");
  }
});

Deno.test("serverprofile prints the average frame time every 1000 frames", () => {
  if (cvar.cvarFindVar("serverprofile") === null) {
    cvar.cvarRegisterVariable(serverprofile);
  }
  try {
    cvar.cvarSet("serverprofile", "1");
    const out = output(() => {
      for (let i = 0; i < 1000; i++) hostFrame(0);
    });
    if (/^serverprofile: {2}0 clients +\d+ msec\n$/.test(out) !== true) {
      throw new Error("host.c Host_Frame report, got " + JSON.stringify(out));
    }
  } finally {
    cvar.cvarSet("serverprofile", "0");
  }
});

Deno.test("hostFrameBegin and hostFrameEnd are the halves of a frame", () => {
  const count = hostTiming.hostFramecount;
  assertEqual(hostFrameBegin(0.1), true, "a frame to run");
  assertEqual(hostTiming.hostFramecount, count, "not over after the first");
  hostFrameEnd();
  assertEqual(hostTiming.hostFramecount, count + 1, "over after the second");
});

Deno.test("hostFrame runs no second half when it is too soon for a frame", () => {
  // at 72 and below a frame waits for its interval
  if (cvar.cvarFindVar("host_maxfps") === null) {
    cvar.cvarRegisterVariable(host_maxfps);
  }
  const maxfps = host_maxfps.string;
  const count = hostTiming.hostFramecount;
  try {
    cvar.cvarSet("host_maxfps", "72");
    hostFrame(0);
    assertEqual(hostTiming.hostFramecount, count, "no second half");
  } finally {
    cvar.cvarSet("host_maxfps", maxfps);
  }
});

Deno.test("hostFrame runs no second half after a Host_Error in the first", () => {
  const count = hostTiming.hostFramecount;
  hostSetConfigDoneCallback(() => {
    throw new HostError("frame aborted");
  });
  const out = output(() => hostFrame(0.1));
  assertEqual(out.includes("frame aborted\n"), true, "reported");
  assertEqual(hostTiming.hostFramecount, count, "no second half");
});

Deno.test("hostFrameStep marks its frame stepped, and only its frame", async () => {
  const { hostFrameStep } = await import("../../src/host/frame.ts");
  const seen = [];
  // run once, in the frame's first half
  const begin = () =>
    hostSetConfigDoneCallback(() => {
      seen.push(["begin", hostTiming.hostStepped]);
    });
  try {
    begin();
    hostFrame(0.1);
    begin();
    await hostFrameStep(0.1, (_frametime) => {
      seen.push(["step", hostTiming.hostStepped]);
      return Promise.resolve();
    });
    assertEqual(hostTiming.hostStepped, false, "after the step");
    assertEqual(
      JSON.stringify(seen),
      '[["begin",false],["begin",true],["step",true]]',
      "inside each frame",
    );

    let threw = false;
    try {
      await hostFrameStep(0.1, () => Promise.reject(new Error("tick failed")));
    } catch {
      threw = true;
    }
    assertEqual(threw, true, "the step's error");
    assertEqual(hostTiming.hostStepped, false, "after a failed step");
  } finally {
    hostSetConfigDoneCallback(null);
  }
});

Deno.test("hostFrame runs what a fetched file was for, and catches its Host_Error", async () => {
  const ran = [];
  // in memory, so both arrive at once and in order, however slow the disk is
  comAddVirtualFile("late.file", new Uint8Array(1));
  comFetchThen("late.file", () => {
    ran.push("first");
    throw new HostError("Host_Error: caught");
  });
  comFetchThen("late.file", () => ran.push("second"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assertEqual(ran.length, 0, "before the frame");
  output(() => hostFrame(0.1));
  assertEqual(ran.join(), "first", "the frame that caught it");
  output(() => hostFrame(0.1));
  assertEqual(ran.join(), "first,second", "the rest in the next frame");
});
