// vid_fsaa: the samples of the view's target.

import { assertEquals } from "@std/assert";
import {
  rPostprocessBeginView,
  rPostprocessContextRestored,
  rPostprocessEndFrame,
  rPostprocessEndView,
  rPostprocessWarmupTarget,
} from "../../src/render/post_process.ts";
import { vid_fsaa } from "../../src/platform/vid_state.ts";
import { threeTables } from "../../src/render/scene_tables.ts";

function renderer(webgpu: boolean) {
  const bound: unknown[] = [];
  return {
    bound,
    r: {
      backend: { isWebGPUBackend: webgpu, isWebGLBackend: !webgpu },
      setRenderTarget: (t: unknown) => bound.push(t),
      // deno-lint-ignore no-explicit-any
    } as any,
  };
}

/** The samples of the target a view of 64x48 is drawn into with vid_fsaa set */
function viewSamples(webgpu: boolean, fsaa: number): number {
  const old = vid_fsaa.value;
  const { r, bound } = renderer(webgpu);
  try {
    vid_fsaa.value = fsaa;
    rPostprocessBeginView(r, true, 64, 48);
    // deno-lint-ignore no-explicit-any
    const target = bound[0] as any;
    rPostprocessEndView(r);
    rPostprocessEndFrame();
    return target.samples;
  } finally {
    vid_fsaa.value = old;
    rPostprocessContextRestored();
  }
}

Deno.test("vid_fsaa 0 and 1 leave the view's target without samples", () => {
  assertEquals(viewSamples(false, 0), 0);
  assertEquals(viewSamples(false, 1), 0);
  assertEquals(viewSamples(true, 0), 0);
});

Deno.test("vid_fsaa 2 and 4 give WebGL 2 and 4 samples, and WebGPU 4", () => {
  assertEquals(viewSamples(false, 2), 2);
  assertEquals(viewSamples(false, 4), 4);
  assertEquals(viewSamples(false, 8), 4);
  assertEquals(viewSamples(true, 2), 4);
  assertEquals(viewSamples(true, 4), 4);
});

Deno.test("a changed vid_fsaa makes the view a new target", () => {
  const old = vid_fsaa.value;
  const { r, bound } = renderer(false);
  try {
    vid_fsaa.value = 0;
    rPostprocessBeginView(r, true, 64, 48);
    rPostprocessEndView(r);
    vid_fsaa.value = 4;
    rPostprocessBeginView(r, true, 64, 48);
    rPostprocessEndView(r);
    // deno-lint-ignore no-explicit-any
    assertEquals([(bound[0] as any).samples, (bound[2] as any).samples], [
      0,
      4,
    ]);
  } finally {
    vid_fsaa.value = old;
    rPostprocessContextRestored();
  }
});

Deno.test("water that refracts draws the view without samples", () => {
  const old = vid_fsaa.value;
  const refract = threeTables.view.refractWater;
  try {
    threeTables.view.refractWater = true;
    assertEquals(viewSamples(true, 4), 0);
    assertEquals(viewSamples(false, 4), 0);
  } finally {
    threeTables.view.refractWater = refract;
    vid_fsaa.value = old;
  }
});

Deno.test("the warmup target has the views' samples", () => {
  const old = vid_fsaa.value;
  const { r } = renderer(false);
  try {
    vid_fsaa.value = 4;
    assertEquals(rPostprocessWarmupTarget(r).samples, 4);
    vid_fsaa.value = 0;
    assertEquals(rPostprocessWarmupTarget(r).samples, 0);
  } finally {
    vid_fsaa.value = old;
    rPostprocessContextRestored();
  }
});
