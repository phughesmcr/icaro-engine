// view_copy.ts: the copies of the view that refracting water samples.
// @ts-nocheck: the nodes' types leave out what the subclass changes

import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import {
  viewColourCopy,
  viewCopyCount,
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

Deno.test("view copies: one for each size and kind of target, freed together", () => {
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
  depth.getTextureForReference(view);
  assertEqual(viewCopyCount(), 4, "three of colour, one of depth");

  // sizes that come and go, as a dynamic resolution's, don't pile up
  for (let w = 100; w < 120; w++) colour.getTextureForReference(target(w, 90));
  assert(viewCopyCount() <= 12, "the oldest are dropped");

  viewCopyRelease();
  assertEqual(viewCopyCount(), 0, "released");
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
