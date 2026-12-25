// view_copy.ts: the copies of the view that refracting water samples.

import { assertInstanceOf } from "@std/assert";
import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import { NodeFrame } from "three/webgpu";
import {
  viewColourCopy,
  viewCopyCount,
  viewCopyEndFrame,
  viewCopyRelease,
  viewCopyView,
  viewDepthCopy,
} from "../../src/render/view_copy.ts";

/** A render target's worth of what the copies go by */
const target = (
  width: number,
  height: number,
  type: THREE.TextureDataType = THREE.HalfFloatType,
) => ({
  width,
  height,
  texture: { type, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace },
});

const frameOf = (reference: ReturnType<typeof target>) =>
  Object.assign(new NodeFrame(), {
    renderer: {
      getRenderTarget: () => reference,
      getCanvasTarget: () => null,
    },
  });

Deno.test("view copies: one for each size and kind of target, and a frame's unused ones are freed", () => {
  viewCopyRelease();
  const colour = viewColourCopy();
  const depth = viewDepthCopy();
  const view = target(640, 360);

  const a = colour.getTextureForReference(view);
  assertEqual(colour.getTextureForReference(view), a, "the same target again");
  assertEqual(
    colour.getTextureForReference(target(640, 360)),
    a,
    "another target of the same size and kind",
  );
  assert(
    colour.getTextureForReference(target(320, 180)) !== a,
    "another size",
  );
  assert(
    colour.getTextureForReference(target(640, 360, THREE.UnsignedByteType)) !==
      a,
    "another type",
  );
  const d = depth.getTextureForReference(view);
  assert(
    depth.getTextureForReference({ ...view, stencilBuffer: true }) !== d,
    "a depth-stencil target needs a depth-stencil copy",
  );
  assertEqual(viewCopyCount(), 5, "three of colour, two of depth");

  // a frame later, with only the full-size view drawn: the rest are idle, but
  // are kept while the view is of no known size
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 5, "all were used in the frame that ended");
  colour.getTextureForReference(view);
  depth.getTextureForReference(view);
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 5, "kept for a while");

  // the view is 640x360: what isn't of that size and isn't drawn is freed at once
  viewCopyView(640, 360);
  colour.getTextureForReference(view);
  depth.getTextureForReference(view);
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 4, "only the other size went");
  viewCopyView(0, 0);
  viewCopyRelease();
  assertEqual(viewCopyCount(), 0, "released");
});

Deno.test("view copies: a copy outlives frames with no water in view, for a second", () => {
  viewCopyRelease();
  const view = target(640, 360);
  viewCopyView(640, 360);
  viewColourCopy().getTextureForReference(view);
  viewDepthCopy().getTextureForReference(view);
  viewCopyEndFrame(); // the frame that drew it
  for (let frame = 0; frame < 59; frame++) viewCopyEndFrame();
  assertEqual(viewCopyCount(), 2, "kept through 59 frames without water");

  // water is back: the grace starts again
  viewColourCopy().getTextureForReference(view);
  viewDepthCopy().getTextureForReference(view);
  viewCopyEndFrame();
  for (let frame = 0; frame < 60; frame++) viewCopyEndFrame();
  assertEqual(viewCopyCount(), 2, "and again after it came back");
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 0, "freed after a second");

  // a dynamic resolution step: the copy of the old size goes at once
  viewColourCopy().getTextureForReference(view);
  viewCopyEndFrame();
  viewCopyView(320, 180);
  viewColourCopy().getTextureForReference(target(320, 180));
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 1, "only the new size is kept");
  viewCopyView(0, 0);
  viewCopyRelease();
});

Deno.test("view copies: the colour copy is filtered, and so is what a node holds before its first draw", () => {
  viewCopyRelease();
  const node = viewColourCopy();
  for (
    const texture of [node.value, node.getTextureForReference(target(8, 8))]
  ) {
    assertEqual(texture.minFilter, THREE.LinearFilter, "min");
    assertEqual(texture.magFilter, THREE.LinearFilter, "mag");
  }
  assertInstanceOf(viewDepthCopy().value, THREE.DepthTexture);
  viewCopyRelease();
});

Deno.test("view copies: every node of a kind shares one once-a-render key, and a clone keeps its kind", () => {
  const view = target(64, 64);
  const frame = frameOf(view);
  const keyOf = (node: ReturnType<typeof viewColourCopy>) =>
    node.updateReference(frame);
  assertEqual(keyOf(viewColourCopy()), keyOf(viewColourCopy()), "colour");
  assertEqual(keyOf(viewDepthCopy()), keyOf(viewDepthCopy()), "depth");
  assert(keyOf(viewColourCopy()) !== keyOf(viewDepthCopy()), "kinds differ");

  const clone = viewDepthCopy().clone();
  assertEqual(clone.copiesDepth, true, "a depth clone stays depth");
  assertEqual(viewColourCopy().clone().copiesDepth, false, "colour");
  viewCopyRelease();
});
