// src/render/view_buffers.ts: unpacking the read-back target. The pass itself
// needs a GPU (the browser check covers it).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { rUnpackViewBuffers } from "../../src/render/view_buffers.ts";

// 2x2 RGBA floats: R depth, G label, rows in reading order
const PIXELS = new Float32Array([
  [10.5, 1, 0, 1],
  [20, 0, 0, 1],
  [30, 700, 0, 1],
  [0, 0, 0, 0],
].flat());

Deno.test("view buffers: depth from red, labels from green", () => {
  const b = rUnpackViewBuffers(PIXELS, 2, 2, false);
  assert(b.width === 2 && b.height === 2, "size");
  assert(b.depth.join() === "10.5,20,30,0", "depth " + b.depth);
  assert(b.labels.join() === "1,0,700,0", "labels " + b.labels);
});

Deno.test("view buffers: rows read bottom first are turned over", () => {
  const b = rUnpackViewBuffers(PIXELS, 2, 2, true);
  assert(b.depth.join() === "30,0,10.5,20", "depth " + b.depth);
  assert(b.labels.join() === "700,0,1,0", "labels " + b.labels);
});
