// view_copy.ts: the copies of the view that refracting water samples.
// @ts-nocheck: the nodes' types leave out what the subclass changes

import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import {
  viewColourCopy,
  viewCopyCount,
  viewCopyEndFrame,
  viewCopyRelease,
  viewDepthCopy,
} from "../../src/render/view_copy.ts";

/** A render target's worth of what the copies go by */
const target = (width, height, type = THREE.HalfFloatType) => ({
  width,
  height,
  texture: { type, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace },
});

const frameOf = (reference) => ({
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

  // a frame later, with only the full-size view drawn: the rest go
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 5, "all were used in the frame that ended");
  colour.getTextureForReference(view);
  depth.getTextureForReference(view);
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 2, "one of colour and one of depth");
  assertEqual(colour.getTextureForReference(view), a, "the same copy");

  // and none when no refracting liquid is drawn
  viewCopyEndFrame();
  viewCopyEndFrame();
  assertEqual(viewCopyCount(), 0, "none");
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
  assertEqual(viewDepthCopy().value.isDepthTexture, true, "depth");
  viewCopyRelease();
});

Deno.test("view copies: every node of a kind shares one once-a-render key, and a clone keeps its kind", () => {
  const view = target(64, 64);
  const frame = frameOf(view);
  const keyOf = (node) => node.updateReference(frame);
  assertEqual(keyOf(viewColourCopy()), keyOf(viewColourCopy()), "colour");
  assertEqual(keyOf(viewDepthCopy()), keyOf(viewDepthCopy()), "depth");
  assert(keyOf(viewColourCopy()) !== keyOf(viewDepthCopy()), "kinds differ");

  const clone = viewDepthCopy().clone();
  assertEqual(clone.copiesDepth, true, "a depth clone stays depth");
  assertEqual(viewColourCopy().clone().copiesDepth, false, "colour");
  viewCopyRelease();
});
