// Tests for src/render/gl_warmup.ts: the logic that needs no GPU.

// gl_rsurf.ts first: the engine's import cycles resolve cleanly from there
await import("../src/render/gl_rsurf.ts");
const {
  R_WarmupStart,
  R_WarmupWhenReady,
  R_WarmupPending,
  R_WarmupCamera,
  R_WarmupCancel,
} = await import("../src/render/gl_warmup.ts");

function check(cond, msg) {
  if (cond !== true) throw new Error(msg);
}

Deno.test("without a renderer nothing is pending and the plaque callback runs at once", () => {
  R_WarmupStart({ worldmodel: {} });
  check(R_WarmupPending() === false, "pending without a renderer");

  let called = 0;
  R_WarmupWhenReady(() => {
    called++;
  });
  check(called === 1, "callback should run synchronously, ran " + called);
});

Deno.test("R_WarmupCamera stands in before R_SetupGL has made the real camera", () => {
  // the first frame creates the camera, so a page's first map has none
  const cam = R_WarmupCamera();
  check(cam !== null && cam !== undefined, "no camera");
  check(R_WarmupCamera() === cam, "stand-in should be reused");
});

Deno.test("R_WarmupCancel is safe when idle", () => {
  R_WarmupCancel();
  check(R_WarmupPending() === false, "idle after cancel");
});
