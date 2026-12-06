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
// R_MergeWorldBatchGroups orders them by leaf, so the surfaces the PVS shows
// are mostly neighbours. R_MergeBatchDraws joins each run of visible instances
// whose ranges touch into one draw. Every world instance has the identity
// matrix and no per-instance colour, so a run drawn under its first
// instance's id looks the same as the instances drawn one by one.

import * as THREE from "three";

/** The BatchedMesh members _updateDrawParameters reads, which its types hide. */
interface BatchInternals {
  _visibilityChanged: boolean;
  _instanceInfo: { visible: boolean; active: boolean; geometryIndex: number }[];
  _geometryInfo: { start: number; count: number }[];
  _indirectTexture: { image: { data: Uint32Array }; needsUpdate: boolean };
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _multiDrawBytesPerElement: number;
  _mergedDrawStarts: Int32Array;
  _mergedDrawCounts: Int32Array;
  _mergedDrawInstanceCounts: Int32Array;
  _mergedDrawCount: number;
}

/** Three.js's own method, kept to hand a batch that sorts or culls back to it. */
const _stockUpdate = (THREE.BatchedMesh.prototype as unknown as {
  _updateDrawParameters: DrawParameters;
})._updateDrawParameters;

type DrawParameters = (
  this: THREE.BatchedMesh,
  camera: THREE.Camera,
  geometry: THREE.BufferGeometry,
  material: THREE.Material & { wireframe?: boolean },
  drawFormat?: "multiDraw" | "merged",
) => void;

/**
 * BatchedMesh._updateDrawParameters for a batch that neither sorts nor tests
 * its instances (R_NameWorldBatch turns both off): one draw per run of
 * visible instances whose ranges are adjacent, in the format the backend
 * wants ("merged" on WebGPU, "multiDraw" otherwise). A batch that does sort
 * or cull, or draws as wireframe, takes Three.js's own.
 *
 * The loop is Three.js's own with the range test changed, and allocates
 * nothing.
 */
const mergedUpdate: DrawParameters = function (
  camera,
  geometry,
  material,
  drawFormat = "multiDraw",
) {
  if (
    this.sortObjects || this.perObjectFrustumCulled ||
    material.wireframe === true
  ) {
    _stockUpdate.call(this, camera, geometry, material, drawFormat);
    return;
  }
  const self = this as unknown as BatchInternals;
  if (!self._visibilityChanged) return;

  const index = geometry.getIndex();
  const bytesPerElement = index === null ? 1 : index.array.BYTES_PER_ELEMENT;
  const merged = drawFormat === "merged";
  const starts = merged ? self._mergedDrawStarts : self._multiDrawStarts;
  const counts = merged ? self._mergedDrawCounts : self._multiDrawCounts;
  const instanceCounts = self._mergedDrawInstanceCounts;
  const infos = self._instanceInfo;
  const geometries = self._geometryInfo;
  const indirect = self._indirectTexture.image.data;

  let draws = 0;
  let runEnd = -1;
  for (let i = 0, l = infos.length; i < l; i++) {
    const info = infos[i];
    if (!info.visible || !info.active) continue;
    const range = geometries[info.geometryIndex];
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

  self._indirectTexture.needsUpdate = true;
  self._multiDrawCount = merged ? 0 : draws;
  self._mergedDrawCount = merged ? draws : 0;
  self._multiDrawBytesPerElement = bytesPerElement;
  self._visibilityChanged = false;
};

/**
 * Makes batch draw each run of neighbouring visible instances as one draw
 * (mergedUpdate). Call it once, right after creating the batch.
 */
export function R_MergeBatchDraws(batch: THREE.BatchedMesh): void {
  (batch as unknown as { _updateDrawParameters: DrawParameters })
    ._updateDrawParameters = mergedUpdate;
}
