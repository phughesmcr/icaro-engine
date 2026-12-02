// Tests for src/render/gl_warmup.ts with a fake WebGPURenderer (compileAsync):
// plaque holding, wait cap, cancelling, superseding, error handling, and
// context/device loss.

await import("../src/render/gl_rsurf.ts");
const {
  R_WarmupStart,
  R_WarmupWhenReady,
  R_WarmupPending,
  R_WarmupCancel,
  R_WarmupSetTest,
  R_WARMUP_MAX_WAIT_MS,
} = await import("../src/render/gl_warmup.ts");
const { GL_DeviceLost, GL_ContextLoss_Reset } = await import(
  "../src/platform/browser/gl_contextloss.ts"
);
const THREE = await import("three");

function check(cond, msg) {
  if (cond !== true) throw new Error(msg);
}

// A fake WebGPURenderer whose compileAsync() promises settle when the test
// resolves or rejects them.
function fakeRenderer() {
  const r = {
    calls: [],
    pending: [],
    resolveAll() {
      while (this.pending.length > 0) {
        this.pending.shift().resolve();
      }
    },
    rejectNext(err) {
      if (this.pending.length > 0) {
        this.pending.shift().reject(err);
      }
    },
    compileAsync(scene, camera) {
      this.calls.push({ scene, camera });
      return new Promise((resolve, reject) => {
        this.pending.push({ resolve, reject });
      });
    },
  };
  return r;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const level = { worldmodel: {} };

async function withFake(fn) {
  const r = fakeRenderer();
  GL_ContextLoss_Reset();
  R_WarmupSetTest({ renderer: r, scene: new THREE.Scene() });
  try {
    await fn(r);
  } finally {
    R_WarmupCancel();
    R_WarmupSetTest(null);
    GL_ContextLoss_Reset();
  }
}

Deno.test("R_WarmupWhenReady defers while compileAsync is in flight and runs when done", async () => {
  await withFake(async (r) => {
    R_WarmupStart(level);
    check(R_WarmupPending() === true, "should be pending");
    let called = 0;
    R_WarmupWhenReady(() => called++);
    await flush();
    check(called === 0, "ran before compileAsync finished");
    check(r.calls.length === 1, "called compileAsync on scene");

    r.resolveAll();
    await flush();
    check(called === 1, "should run once, ran " + called);
    check(R_WarmupPending() === false, "still pending");
  });
});

Deno.test("R_WarmupCancel runs the held plaque callback once", async () => {
  await withFake(async (r) => {
    R_WarmupStart(level);
    let called = 0;
    R_WarmupWhenReady(() => called++);
    R_WarmupCancel();
    check(called === 1, "cancel should end the plaque, ran " + called);
    check(R_WarmupPending() === false, "still pending");
    R_WarmupCancel();
    r.resolveAll();
    await flush();
    check(called === 1, "ran twice");
  });
});

Deno.test("a second R_WarmupStart supersedes the first", async () => {
  await withFake(async (r) => {
    R_WarmupStart(level);
    let first = 0;
    R_WarmupWhenReady(() => first++);

    R_WarmupStart(level);
    let second = 0;
    R_WarmupWhenReady(() => second++);

    r.resolveAll();
    await flush();
    check(first === 0, "the superseded callback must not run");
    check(second === 1, "the new callback should run once, ran " + second);
  });
});

Deno.test("the wait is capped at R_WARMUP_MAX_WAIT_MS", async () => {
  await withFake(async (r) => {
    R_WarmupStart(level);
    let called = 0;
    R_WarmupWhenReady(() => called++);
    await new Promise((resolve) =>
      setTimeout(resolve, R_WARMUP_MAX_WAIT_MS + 100)
    );
    check(called === 1, "cap should end the wait, ran " + called);
    check(R_WarmupPending() === false, "still pending after the cap");
    r.resolveAll();
    await flush();
    check(called === 1, "ran again after late compileAsync");
  });
});

Deno.test("a rejected compileAsync ends the warm-up without throwing uncaught", async () => {
  await withFake(async (r) => {
    R_WarmupStart(level);
    let called = 0;
    R_WarmupWhenReady(() => called++);
    r.rejectNext(new Error("disposed during compile"));
    await flush();
    check(called === 1, "should run once, ran " + called);
    check(R_WarmupPending() === false, "no longer pending");
  });
});

Deno.test("a lost context skips starting compileAsync", async () => {
  await withFake((r) => {
    GL_DeviceLost({ api: "WebGPU", reason: "unknown", message: "test" });
    R_WarmupStart(level);
    check(R_WarmupPending() === false, "not started when context lost");
    check(r.calls.length === 0, "no compileAsync calls when context lost");
  });
});
