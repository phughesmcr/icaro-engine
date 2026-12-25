// warmup.ts: shader warm-up, with real and fake renderers.

import * as THREE from "three";
import { fakeRenderer } from "../support/render_fakes.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const {
  rWarmupStart,
  rWarmupWhenReady,
  rWarmupPending,
  rWarmupCamera,
  rWarmupCancel,
  rWarmupSetTest,
  R_WARMUP_MAX_WAIT_MS,
} = await import("../../src/render/warmup.ts");
const { glDeviceLost, glContextLossReset } = await import(
  "../../src/platform/browser/context_loss.ts"
);
// The drivers this file loads, as a root's compose installs them
const { vidContextLossInstall } = await import(
  "../../src/platform/vid_state.ts"
);
const { contextLossDriver } = await import(
  "../../src/platform/browser/context_loss.ts"
);
vidContextLossInstall(contextLossDriver);

// Tests for src/render/warmup.ts: the logic that needs no GPU.
function check(cond: unknown, msg: string): void {
  if (cond !== true) throw new Error(msg);
}

Deno.test("without a renderer nothing is pending and the plaque callback runs at once", () => {
  rWarmupStart({ waterTexture: -1, hasSky: false });
  check(rWarmupPending() === false, "pending without a renderer");

  let called = 0;
  rWarmupWhenReady(() => {
    called++;
  });
  check(called === 1, "callback should run synchronously, ran " + called);
});

Deno.test("R_WarmupCamera stands in before R_SetupGL has made the real camera", () => {
  // the first frame creates the camera, so a page's first map has none
  const cam = rWarmupCamera();
  check(cam !== null && cam !== undefined, "no camera");
  check(rWarmupCamera() === cam, "stand-in should be reused");
});

// Tests for src/render/warmup.ts with a fake WebGPURenderer (compileAsync):
// plaque holding, wait cap, cancelling, superseding, error handling, and
// context/device loss.

interface CompileCall {
  scene: unknown;
  camera: unknown;
  output: unknown;
  depth: boolean;
}

/** What the tests read of the fake renderer, and how they settle its compiles */
interface CompileStub {
  readonly calls: CompileCall[];
  depth: boolean;
  output: unknown;
  setOutputRenderTarget(target: unknown): void;
  resolveAll(): void;
  rejectNext(err: Error): void;
  compileAsync(scene: unknown, camera: unknown): Promise<void>;
}

// A fake WebGPURenderer whose compileAsync() promises settle when the test
// resolves or rejects them.
function compileRenderer() {
  const pending: PromiseWithResolvers<void>[] = [];
  const stub: CompileStub = {
    calls: [],
    depth: false,
    output: null,
    setOutputRenderTarget(target) {
      this.output = target;
    },
    resolveAll() {
      for (const compile of pending.splice(0)) compile.resolve();
    },
    rejectNext(err) {
      pending.shift()?.reject(err);
    },
    compileAsync(scene, camera) {
      // three reads both before it returns
      const { output, depth } = this;
      this.calls.push({ scene, camera, output, depth });
      const compile = Promise.withResolvers<void>();
      pending.push(compile);
      return compile.promise;
    },
  };
  return fakeRenderer(stub);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

const level = { waterTexture: -1, hasSky: false };

async function withFake(fn: (r: CompileStub) => void | Promise<void>) {
  const r = compileRenderer();
  glContextLossReset();
  rWarmupSetTest({ renderer: r, scene: new THREE.Scene() });
  try {
    await fn(r);
  } finally {
    rWarmupCancel();
    rWarmupSetTest(null);
    glContextLossReset();
  }
}

Deno.test("R_WarmupWhenReady defers while compileAsync is in flight and runs when done", async () => {
  await withFake(async (r) => {
    rWarmupStart(level);
    check(rWarmupPending() === true, "should be pending");
    let called = 0;
    rWarmupWhenReady(() => called++);
    await flush();
    check(called === 0, "ran before compileAsync finished");
    check(r.calls.length === 1, "called compileAsync on scene");
    check(r.calls[0].output !== null, "for the view's target");
    check(r.calls[0].depth === true, "which has depth");
    check(r.output === null && r.depth === false, "frames go on as before");

    r.resolveAll();
    await flush();
    check(called === 1, "should run once, ran " + called);
    check(rWarmupPending() === false, "still pending");
  });
});

Deno.test("R_WarmupCancel runs the held plaque callback once", async () => {
  await withFake(async (r) => {
    rWarmupStart(level);
    let called = 0;
    rWarmupWhenReady(() => called++);
    rWarmupCancel();
    check(called === 1, "cancel should end the plaque, ran " + called);
    check(rWarmupPending() === false, "still pending");
    rWarmupCancel();
    r.resolveAll();
    await flush();
    check(called === 1, "ran twice");
  });
});

Deno.test("a second R_WarmupStart supersedes the first", async () => {
  await withFake(async (r) => {
    rWarmupStart(level);
    let first = 0;
    rWarmupWhenReady(() => first++);

    rWarmupStart(level);
    let second = 0;
    rWarmupWhenReady(() => second++);

    await flush();
    check(r.calls.length === 1, "overlapped the compile in flight");

    r.resolveAll();
    await flush();
    check(r.calls.length === 2, "the new warm-up should then compile");
    check(r.calls[1].output !== null, "for the view's target");
    check(r.calls[1].depth === true, "which has depth");
    check(r.output === null && r.depth === false, "frames go on as before");
    check(first === 0 && second === 0, "no plaque callback yet");

    r.resolveAll();
    await flush();
    check(first === 0, "the superseded callback must not run");
    check(second === 1, "the new callback should run once, ran " + second);
  });
});

Deno.test("no R_WarmupStart overlaps the compile in flight", async () => {
  const supersede = {
    "two more starts": () => rWarmupStart(level),
    "a cancel": () => rWarmupCancel(),
    "a start with no map": () => rWarmupStart(null),
  };
  for (const [name, between] of Object.entries(supersede)) {
    await withFake(async (r) => {
      rWarmupStart(level);
      between();
      rWarmupStart(level);
      await flush();
      check(r.calls.length === 1, name + ": overlapped");

      // a failed compile must not hold up the next
      r.rejectNext(new Error("disposed during compile"));
      await flush();
      check(r.calls.length === 2, name + ": calls " + r.calls.length);
      check(rWarmupPending() === true, name + ": the last is still compiling");
      r.resolveAll();
      await flush();
      check(rWarmupPending() === false, name + ": still pending");

      // nothing in flight: the next starts at once
      rWarmupStart(level);
      check(r.calls.length === 3, name + ": deferred with nothing in flight");
    });
  }
});

Deno.test("the wait is capped at R_WARMUP_MAX_WAIT_MS", async () => {
  await withFake(async (r) => {
    rWarmupStart(level);
    let called = 0;
    rWarmupWhenReady(() => called++);
    await new Promise((resolve) =>
      setTimeout(resolve, R_WARMUP_MAX_WAIT_MS + 100)
    );
    check(called === 1, "cap should end the wait, ran " + called);
    check(rWarmupPending() === false, "still pending after the cap");
    r.resolveAll();
    await flush();
    check(called === 1, "ran again after late compileAsync");
  });
});

Deno.test("a rejected compileAsync ends the warm-up without throwing uncaught", async () => {
  await withFake(async (r) => {
    rWarmupStart(level);
    let called = 0;
    rWarmupWhenReady(() => called++);
    r.rejectNext(new Error("disposed during compile"));
    await flush();
    check(called === 1, "should run once, ran " + called);
    check(rWarmupPending() === false, "no longer pending");
  });
});

Deno.test("a lost context skips starting compileAsync", async () => {
  await withFake((r) => {
    glDeviceLost({
      api: "WebGPU",
      reason: "unknown",
      message: "test",
      originalEvent: null,
    });
    rWarmupStart(level);
    check(rWarmupPending() === false, "not started when context lost");
    check(r.calls.length === 0, "no compileAsync calls when context lost");
  });
});

Deno.test("no loaded map starts no warm-up, and drops the last one's plaque", async () => {
  await withFake((r) => {
    rWarmupStart(level);
    let called = 0;
    rWarmupWhenReady(() => called++);
    rWarmupStart(null);
    check(rWarmupPending() === false, "not started");
    check(r.calls.length === 1, "no second compileAsync");
    check(called === 0, "the last map's callback must not run");
  });
});
