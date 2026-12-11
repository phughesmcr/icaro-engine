// Origin: Icaro
// A world BatchedMesh draw list that merges neighbouring surfaces (step 6.7 of
// docs/archive/architecture-phases-2026-12.md). No C counterpart: GLQuake draws
// a surface at a time, and this is the web renderer's way to keep a frame's
// draw count low.
//
// Three.js 0.187's BatchedMesh turns every visible instance into its own draw:
// a `multiDrawArrays` slot on WebGL2, a `draw` call on WebGPU (which has no
// multi-draw, and merges only consecutive instances of the *same* geometry
// range). A world batch holds surfaces that sit one after another in its
// vertex buffer (addGeometry gives each the next range), and
// rMergeWorldBatchGroups orders them by leaf, so the surfaces the PVS shows
// are mostly neighbours. rMergeBatchDraws joins each run of visible instances
// whose ranges touch into one draw. Every world instance has the identity
// matrix and no per-instance colour, so a run drawn under its first
// instance's id looks the same as the instances drawn one by one.
//
// BatchedMesh's private members are read and written only by
// three_batched_mesh.ts; if a three.js upgrade changed them, batches draw
// unmerged.

import type * as THREE from "three";
import {
  type BatchGeometryRange,
  type BatchInstanceInfo,
  rBatchDrawUpdate,
  rSetBatchDrawUpdate,
} from "./three_batched_mesh.ts";

/**
 * The draw list for a batch that neither sorts nor tests its instances: one
 * draw per run of visible instances whose ranges are adjacent. The loop is
 * Three.js 0.187's `BatchedMesh._updateDrawParameters` with the range test
 * changed, and allocates nothing.
 */
function mergeAdjacentRuns(
  instances: readonly BatchInstanceInfo[],
  ranges: readonly BatchGeometryRange[],
  bytesPerElement: number,
  merged: boolean,
  starts: Int32Array,
  counts: Int32Array,
  instanceCounts: Int32Array,
  indirect: Uint32Array,
): number {
  let draws = 0;
  let runEnd = -1;
  for (let i = 0, l = instances.length; i < l; i++) {
    const info = instances[i];
    if (!info.visible || !info.active) continue;
    const range = ranges[info.geometryIndex];
    const start = range.start * bytesPerElement;
    if (start === runEnd) {
      // touches the draw before it: grow that draw
      counts[draws - 1] += range.count;
    } else {
      starts[draws] = start;
      counts[draws] = range.count;
      if (merged) instanceCounts[draws] = 1;
      // the vertex shader finds the instance by the draw's slot
      indirect[draws] = i;
      draws++;
    }
    runEnd = start + range.count * bytesPerElement;
  }
  return draws;
}

/** The batch draw update that merges runs (made once, shared by every batch). */
const mergedUpdate = rBatchDrawUpdate(mergeAdjacentRuns);

/**
 * Makes batch draw each run of neighbouring visible instances as one draw
 * (mergeAdjacentRuns), in the format the backend wants ("merged" on WebGPU,
 * "multiDraw" otherwise). A batch that sorts or culls, or draws as wireframe,
 * takes Three.js's own draw list. Call it once, right after creating the
 * batch. Returns false if Three.js's BatchedMesh internals changed
 * (rCheckBatchInternals), leaving the batch to draw unmerged.
 */
export function rMergeBatchDraws(batch: THREE.BatchedMesh): boolean {
  return rSetBatchDrawUpdate(batch, mergedUpdate);
}
