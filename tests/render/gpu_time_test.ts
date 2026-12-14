// r_gputime (src/render/gpu_time.ts): GPU timing is switched on for one frame at
// a time, only when the cvar is on and the device can time passes, and costs
// nothing otherwise. A stub renderer stands in for three's.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { vidState } from "../../src/platform/vid_state.ts";
import {
  GPU_OFF,
  GPU_TIMING,
  GPU_UNAVAILABLE,
  gputime,
  r_gputime,
  rGPUTimeBeginFrame,
  rGPUTimeEndFrame,
} from "../../src/render/gpu_time.ts";
import { rState } from "../../src/render/render_state.ts";
import { scrFormatGPU } from "../../src/ui/screen/overlays.ts";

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
  const saved = vidState.renderer;
  const { renderer, log } = stub(opts);
  vidState.renderer = renderer;
  try {
    await fn(renderer, log);
  } finally {
    vidState.renderer = saved;
    r_gputime.value = 0;
    r_gputime.string = "0";
    rGPUTimeBeginFrame(); // status back to off
  }
}

Deno.test("r_gputime 0 never touches the renderer", async () => {
  await withStub({ supported: true }, (renderer, log) => {
    const frames = rState.rFrameCount;
    rGPUTimeBeginFrame();
    rState.rFrameCount++;
    rGPUTimeEndFrame();
    rState.rFrameCount = frames;
    assertEqual(renderer.backend.trackTimestamp, false, "tracking stays off");
    assertEqual(log.resolves, 0, "nothing is resolved");
    assertEqual(gputime.status, GPU_OFF, "status is off");
  });
});

Deno.test("r_gputime 1 times one frame and records the value", async () => {
  await withStub({ supported: true }, async (renderer, log) => {
    const frames = rState.rFrameCount;
    const samples = gputime.samples;
    const total = gputime.total_ms;
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    assertEqual(gputime.status, GPU_TIMING, "timing");
    assertEqual(renderer.backend.trackTimestamp, true, "on for the frame");
    rState.rFrameCount++; // a 3D frame drew
    rGPUTimeEndFrame();
    assertEqual(log.resolves, 1, "resolved once");
    assertEqual(log.trackAtResolve, true, "tracking was on at the call");
    assertEqual(renderer.backend.trackTimestamp, false, "off again");

    // the read-back is out: the next frame isn't timed
    rGPUTimeBeginFrame();
    assertEqual(renderer.backend.trackTimestamp, false, "no second query");
    rState.rFrameCount++;
    rGPUTimeEndFrame();
    assertEqual(log.resolves, 1, "still one resolve");

    await Promise.resolve(); // the value arrives
    assertEqual(gputime.samples, samples + 1, "one sample");
    assertEqual(gputime.total_ms, total + 2.5, "its time");
    assertEqual(gputime.last_ms, 2.5, "the latest");

    rGPUTimeBeginFrame();
    assertEqual(renderer.backend.trackTimestamp, true, "next frame is timed");
    rGPUTimeEndFrame(); // no 3D frame drew: nothing to resolve
    assertEqual(log.resolves, 1, "an undrawn frame isn't resolved");
    assertEqual(renderer.backend.trackTimestamp, false, "off again");
    rState.rFrameCount = frames;
  });
});

Deno.test("r_gputime 1 on a device with no timer queries asks nothing", async () => {
  await withStub({ supported: false }, (renderer, log) => {
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    rState.rFrameCount++;
    rGPUTimeEndFrame();
    rState.rFrameCount--;
    assertEqual(gputime.status, GPU_UNAVAILABLE, "unavailable");
    assertEqual(renderer.backend.trackTimestamp, false, "tracking stays off");
    assertEqual(log.resolves, 0, "three is never asked to resolve");
  });
});

Deno.test("SCR_FormatGPU", () => {
  assertEqual(scrFormatGPU(1, -1), "gpu ...", "no window yet");
  assertEqual(scrFormatGPU(1, 1.5625), " 1.56 ms gpu", "two decimals");
  assertEqual(scrFormatGPU(1, 12.349), "12.35 ms gpu", "wider");
  assertEqual(scrFormatGPU(2, -1), "gpu n/a", "no timer on the device");
});

Deno.test("r_gputime starts over on a replaced renderer", async () => {
  await withStub({ supported: true }, async (renderer) => {
    const frames = rState.rFrameCount;
    const samples = gputime.samples;
    let settle;
    renderer.resolveTimestampsAsync = () =>
      new Promise((_, reject) => settle = reject);
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    rState.rFrameCount++;
    rGPUTimeEndFrame();

    // replaced with the read-back still out, which then fails
    const next = stub({ supported: true });
    vidState.renderer = next.renderer;
    settle(new Error("device lost"));
    await Promise.resolve();
    assertEqual(
      gputime.status,
      GPU_TIMING,
      "the old failure counts for nothing",
    );

    rGPUTimeBeginFrame();
    assertEqual(next.renderer.backend.trackTimestamp, true, "timing again");
    rState.rFrameCount++;
    rGPUTimeEndFrame();
    await Promise.resolve();
    assertEqual(gputime.samples, samples + 1, "the new renderer's sample");
    rState.rFrameCount = frames;
  });
});
