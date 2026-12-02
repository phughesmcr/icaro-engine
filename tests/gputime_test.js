// r_gputime (render/gl_gputime.ts): GPU timing is switched on for one frame at
// a time, only when the cvar is on and the device can time passes, and costs
// nothing otherwise. A stub renderer stands in for three's.

import { vid_state } from "../src/platform/vid_state.ts";
import {
  GPU_OFF,
  GPU_TIMING,
  GPU_UNAVAILABLE,
  gputime,
  r_gputime,
  R_GPUTime_BeginFrame,
  R_GPUTime_EndFrame,
} from "../src/render/gl_gputime.ts";
import { r_state } from "../src/render/r_state.ts";
import { SCR_FormatGPU } from "../src/core/client/gl_screen.ts";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function stub({ supported }) {
  const log = { resolves: 0, trackAtResolve: null };
  const renderer = {
    backend: { trackTimestamp: false },
    hasFeature: (name) => supported && name === "timestamp-query",
    resolveTimestampsAsync(type) {
      assertEqual(type, "render", "resolves the render passes");
      log.resolves++;
      // three checks the flag before its first await
      log.trackAtResolve = renderer.backend.trackTimestamp;
      return Promise.resolve(2.5);
    },
  };
  return { renderer, log };
}

async function withStub(opts, fn) {
  const saved = vid_state.renderer;
  const { renderer, log } = stub(opts);
  vid_state.renderer = renderer;
  try {
    await fn(renderer, log);
  } finally {
    vid_state.renderer = saved;
    r_gputime.value = 0;
    r_gputime.string = "0";
    R_GPUTime_BeginFrame(); // status back to off
  }
}

Deno.test("r_gputime 0 never touches the renderer", async () => {
  await withStub({ supported: true }, (renderer, log) => {
    const frames = r_state.r_framecount;
    R_GPUTime_BeginFrame();
    r_state.r_framecount++;
    R_GPUTime_EndFrame();
    r_state.r_framecount = frames;
    assertEqual(renderer.backend.trackTimestamp, false, "tracking stays off");
    assertEqual(log.resolves, 0, "nothing is resolved");
    assertEqual(gputime.status, GPU_OFF, "status is off");
  });
});

Deno.test("r_gputime 1 times one frame and records the value", async () => {
  await withStub({ supported: true }, async (renderer, log) => {
    const frames = r_state.r_framecount;
    const samples = gputime.samples;
    const total = gputime.total_ms;
    r_gputime.value = 1;
    R_GPUTime_BeginFrame();
    assertEqual(gputime.status, GPU_TIMING, "timing");
    assertEqual(renderer.backend.trackTimestamp, true, "on for the frame");
    r_state.r_framecount++; // a 3D frame drew
    R_GPUTime_EndFrame();
    assertEqual(log.resolves, 1, "resolved once");
    assertEqual(log.trackAtResolve, true, "tracking was on at the call");
    assertEqual(renderer.backend.trackTimestamp, false, "off again");

    // the read-back is out: the next frame isn't timed
    R_GPUTime_BeginFrame();
    assertEqual(renderer.backend.trackTimestamp, false, "no second query");
    r_state.r_framecount++;
    R_GPUTime_EndFrame();
    assertEqual(log.resolves, 1, "still one resolve");

    await Promise.resolve(); // the value arrives
    assertEqual(gputime.samples, samples + 1, "one sample");
    assertEqual(gputime.total_ms, total + 2.5, "its time");
    assertEqual(gputime.last_ms, 2.5, "the latest");

    R_GPUTime_BeginFrame();
    assertEqual(renderer.backend.trackTimestamp, true, "next frame is timed");
    R_GPUTime_EndFrame(); // no 3D frame drew: nothing to resolve
    assertEqual(log.resolves, 1, "an undrawn frame isn't resolved");
    assertEqual(renderer.backend.trackTimestamp, false, "off again");
    r_state.r_framecount = frames;
  });
});

Deno.test("r_gputime 1 on a device with no timer queries asks nothing", async () => {
  await withStub({ supported: false }, (renderer, log) => {
    r_gputime.value = 1;
    R_GPUTime_BeginFrame();
    r_state.r_framecount++;
    R_GPUTime_EndFrame();
    r_state.r_framecount--;
    assertEqual(gputime.status, GPU_UNAVAILABLE, "unavailable");
    assertEqual(renderer.backend.trackTimestamp, false, "tracking stays off");
    assertEqual(log.resolves, 0, "three is never asked to resolve");
  });
});

Deno.test("SCR_FormatGPU", () => {
  assertEqual(SCR_FormatGPU(1, -1), "gpu ...", "no window yet");
  assertEqual(SCR_FormatGPU(1, 1.5625), " 1.56 ms gpu", "two decimals");
  assertEqual(SCR_FormatGPU(1, 12.349), "12.35 ms gpu", "wider");
  assertEqual(SCR_FormatGPU(2, -1), "gpu n/a", "no timer on the device");
});
