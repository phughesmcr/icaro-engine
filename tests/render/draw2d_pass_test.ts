import { assertEquals } from "@std/assert";
import * as THREE from "three";
import type { D2DTexture } from "../../src/platform/ports/draw2d_port.ts";
import { type RendererLike, vidState } from "../../src/platform/vid_state.ts";
import { rDraw2D, rTargetFor } from "../../src/render/draw2d_pass.ts";
import {
  d2dBeginFrame,
  d2dFillRect,
  d2dRGBA,
  d2dSetBrightness,
} from "../../src/ui/draw2d.ts";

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

Deno.test("the 2D pass corrects its quads only when gamma or contrast is off 1", () => {
  const drawn: (boolean | undefined)[] = [];
  const fake = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    setClearColor: () => {},
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(64, 48),
    getPixelRatio: () => 1,
    clear: () => {},
    render: (scene: THREE.Scene) => {
      for (const m of scene.children) {
        const mesh = m as THREE.Mesh;
        if (mesh.visible) {
          const material = mesh.material as THREE.Material;
          drawn.push(material.userData.corrected);
        }
      }
    },
  };
  const saved = vidState.renderer;
  vidState.renderer = fake as unknown as RendererLike;
  try {
    const frame = (gamma: number, contrast: number) => {
      d2dBeginFrame(64, 48);
      d2dSetBrightness(gamma, contrast);
      d2dFillRect(0, 0, 8, 8, d2dRGBA(255, 255, 255, 128));
      drawn.length = 0;
      rDraw2D();
      return drawn.join();
    };
    assertEquals(frame(1, 1), "false", "the plain material at the defaults");
    assertEquals(frame(0.8, 1), "true", "gamma");
    assertEquals(frame(1, 1.5), "true", "contrast");
    assertEquals(frame(0, 0.5), "false", "values the 3D pass ignores");
  } finally {
    vidState.renderer = saved;
    d2dBeginFrame(0, 0);
    d2dSetBrightness(1, 1);
  }
});
