import { assertEquals } from "@std/assert";
import * as THREE from "three";
import type { D2DTexture } from "../../src/platform/ports/draw2d_port.ts";
import { type RendererLike, vidState } from "../../src/platform/vid_state.ts";
import { rTargetFor } from "../../src/render/draw2d_pass.ts";

/** The filter of a new target of this format, on this backend */
function targetFilter(format: number, backend: object): number {
  const saved = vidState.renderer;
  vidState.renderer = { backend } as unknown as RendererLike;
  try {
    const page = { width: 4, height: 4, target: { format, nearest: false } };
    const rt = rTargetFor(page as unknown as D2DTexture);
    rt.dispose();
    return rt.texture.magFilter;
  } finally {
    vidState.renderer = saved;
  }
}

Deno.test("a float target that WebGL2 cannot filter is sampled Nearest", () => {
  const without = {
    isWebGLBackend: true,
    extensions: { has: () => false },
  };
  const having = { isWebGLBackend: true, extensions: { has: () => true } };

  assertEquals(targetFilter(3, without), THREE.NearestFilter);
  assertEquals(targetFilter(2, without), THREE.LinearFilter);
  assertEquals(targetFilter(3, having), THREE.LinearFilter);
  assertEquals(targetFilter(3, { isWebGPUBackend: true }), THREE.LinearFilter);
});
