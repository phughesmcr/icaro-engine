// r_gputime (src/render/gpu_time.ts): GPU timing is switched on for one frame at
// a time, only when the cvar is on and the device can time passes, and costs
// nothing otherwise. A stub renderer stands in for three's.

import { assertEqual } from "../support/assert.ts";
import { fakeRenderer } from "../support/render_fakes.ts";
import { type RendererLike, vidState } from "../../src/platform/vid_state.ts";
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

interface TimerResult {
  start: number | null;
  end: number | null;
  delta: number;
}

/** What a stub's timers were asked for, and what they give */
interface TimerLog {
  begins: number;
  ends: number;
  resolves: number;
  active: boolean;
  /** Ends the last read-back: with `result`, or with an error */
  settle(err?: Error): void;
  /** null: the queries were lost */
  result: TimerResult | null;
}

interface StubOptions {
  /** whether the device has timer queries */
  supported: boolean;
}

// three r188's GPUTimer calls backend.beginTimer and endTimer; the stub's
// measurement settles when the test calls log.settle (the read-back)
function stub({ supported }: StubOptions) {
  const log: TimerLog = {
    begins: 0,
    ends: 0,
    resolves: 0,
    active: false,
    settle() {
      throw new Error("no read-back to settle");
    },
    result: { start: 0, end: 2.5, delta: 2.5 },
  };
  const renderer = fakeRenderer({
    _initialized: true,
    backend: {
      beginTimer() {
        log.begins++;
        log.active = true;
        return {};
      },
      endTimer() {
        log.ends++;
        log.active = false;
        return new Promise<TimerResult | null>((resolve, reject) => {
          log.settle = (err) => err ? reject(err) : resolve(log.result);
        });
      },
      resolveTimestamps() {
        log.resolves++;
      },
    },
    hasFeature: (name: string) => supported && name === "timestamp-query",
  });
  return { renderer, log };
}

async function withStub(
  opts: StubOptions,
  fn: (renderer: RendererLike, log: TimerLog) => void | Promise<void>,
) {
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
  await withStub({ supported: true }, (_renderer, log) => {
    const frames = rState.viewPasses;
    rGPUTimeBeginFrame();
    rState.viewPasses++;
    rGPUTimeEndFrame();
    rState.viewPasses = frames;
    assertEqual(log.begins, 0, "no timer");
    assertEqual(log.resolves, 0, "nothing is read back");
    assertEqual(gputime.status, GPU_OFF, "status is off");
  });
});

Deno.test("r_gputime 1 times one frame and records the value", async () => {
  await withStub({ supported: true }, async (_renderer, log) => {
    const frames = rState.viewPasses;
    const samples = gputime.samples;
    const total = gputime.total_ms;
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    assertEqual(gputime.status, GPU_TIMING, "timing");
    assertEqual(log.active, true, "on for the frame");
    rState.viewPasses++; // a 3D frame drew
    rGPUTimeEndFrame();
    assertEqual(log.ends, 1, "ended once");
    assertEqual(log.active, false, "off again");
    assertEqual(log.resolves, 1, "the read-back starts at once");

    // the read-back is out: the next frame isn't timed, but asks for it
    rGPUTimeBeginFrame();
    assertEqual(log.begins, 1, "no second timer");
    assertEqual(log.resolves, 2, "the read-back is driven");
    rState.viewPasses++;
    rGPUTimeEndFrame();
    assertEqual(log.ends, 1, "still one measurement");

    log.settle(); // the value arrives
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(gputime.samples, samples + 1, "one sample");
    assertEqual(gputime.total_ms, total + 2.5, "its time");
    assertEqual(gputime.last_ms, 2.5, "the latest");

    rGPUTimeBeginFrame();
    assertEqual(log.begins, 2, "next frame is timed");
    rGPUTimeEndFrame(); // no 3D frame drew: it doesn't count
    log.settle();
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(
      gputime.samples,
      samples + 1,
      "an undrawn frame isn't a sample",
    );
    rGPUTimeBeginFrame();
    assertEqual(log.begins, 3, "and holds nothing up");
    rGPUTimeEndFrame();
    rState.viewPasses = frames;
  });
});

Deno.test("r_gputime 1 drops a lost or empty measurement", async () => {
  await withStub({ supported: true }, async (_renderer, log) => {
    const frames = rState.viewPasses;
    const samples = gputime.samples;
    r_gputime.value = 1;
    for (const result of [null, { start: null, end: null, delta: 0 }]) {
      log.result = result;
      rGPUTimeBeginFrame();
      rState.viewPasses++;
      rGPUTimeEndFrame();
      log.settle();
      await Promise.resolve();
      await Promise.resolve();
    }
    assertEqual(gputime.samples, samples, "no sample");
    assertEqual(gputime.status, GPU_TIMING, "still timing");
    rGPUTimeBeginFrame();
    assertEqual(log.begins, 3, "the next frame is timed");
    rGPUTimeEndFrame();
    rState.viewPasses = frames;
  });
});

Deno.test("r_gputime 1 recovers from a frame that never ended", async () => {
  await withStub({ supported: true }, async (_renderer, log) => {
    const frames = rState.viewPasses;
    const samples = gputime.samples;
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    rState.viewPasses++;
    // the frame threw: no rGPUTimeEndFrame
    rGPUTimeBeginFrame();
    assertEqual(log.ends, 1, "the stale timer is ended");
    assertEqual(log.begins, 1, "and no timer begun over it");
    log.settle();
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(gputime.samples, samples, "its time is dropped");
    rGPUTimeBeginFrame();
    assertEqual(log.begins, 2, "timing goes on");
    rState.viewPasses++;
    rGPUTimeEndFrame();
    log.settle();
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(gputime.samples, samples + 1, "with a sample");
    rState.viewPasses = frames;
  });
});

Deno.test("r_gputime 1 on a device with no timer queries asks nothing", async () => {
  await withStub({ supported: false }, (_renderer, log) => {
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    rState.viewPasses++;
    rGPUTimeEndFrame();
    rState.viewPasses--;
    assertEqual(gputime.status, GPU_UNAVAILABLE, "unavailable");
    assertEqual(log.begins, 0, "no timer");
    assertEqual(log.resolves, 0, "nothing is read back");
  });
});

Deno.test("SCR_FormatGPU", () => {
  assertEqual(scrFormatGPU(1, -1), "gpu ...", "no window yet");
  assertEqual(scrFormatGPU(1, 1.5625), " 1.56 ms gpu", "two decimals");
  assertEqual(scrFormatGPU(1, 12.349), "12.35 ms gpu", "wider");
  assertEqual(scrFormatGPU(2, -1), "gpu n/a", "no timer on the device");
});

Deno.test("r_gputime starts over on a replaced renderer", async () => {
  await withStub({ supported: true }, async (_renderer, log) => {
    const frames = rState.viewPasses;
    const samples = gputime.samples;
    r_gputime.value = 1;
    rGPUTimeBeginFrame();
    rState.viewPasses++;
    rGPUTimeEndFrame();

    // replaced with the read-back still out, which then fails
    const next = stub({ supported: true });
    vidState.renderer = next.renderer;
    log.settle(new Error("device lost"));
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(
      gputime.status,
      GPU_TIMING,
      "the old failure counts for nothing",
    );

    rGPUTimeBeginFrame();
    assertEqual(next.log.active, true, "timing again");
    rState.viewPasses++;
    rGPUTimeEndFrame();
    next.log.settle();
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(gputime.samples, samples + 1, "the new renderer's sample");
    rState.viewPasses = frames;
  });
});
