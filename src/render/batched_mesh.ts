// Origin: Icaro
/**
 * The one place the renderer touches `THREE.BatchedMesh`'s private members.
 * Written against three.js 0.187.0 (`REVISION` "187"): its
 * `src/objects/BatchedMesh.js` `_updateDrawParameters`, which
 * `nodes/accessors/Batch.js` calls each frame under `WebGPURenderer` (both its
 * WebGPU and WebGL2 backends; `onBeforeRender` calls it only for the classic
 * `WebGLRenderer`), and the fields it writes, which `WebGPUBackend.draw` and
 * `WebGLBackend._draw` read. r188 adds a fifth argument, the indirect texture
 * of the render's call depth, which the replacement already takes.
 *
 * rClearBatchUpdateRanges and rDropBatchBounds let go of what a built batch
 * keeps for each of its geometries; the second writes `_geometryInfo`.
 * rShareBatchTextures gives the built world batches one `_matricesTexture` and
 * one `_indirectTexture`.
 *
 * rSetBatchDrawUpdate swaps a batch's `_updateDrawParameters` for one that
 * builds the draw list with a DrawRangesKernel (world_batch.ts merges
 * neighbouring instances with it). rCheckBatchInternals probes a throwaway
 * batch once, at rInit: if a three.js upgrade renamed or reshaped a member, it
 * warns once, rSetBatchDrawUpdate leaves every batch to three.js's own draw
 * list, which draws the same picture in more draw calls, and rDropBatchBounds
 * keeps the bounds. The member names
 * live only here, so an upgrade checks this file and its test
 * (tests/render/batched_mesh_test.ts).
 *
 * Web-only: no C counterpart.
 * @module
 */

import * as THREE from "three";

/** One entry of `BatchedMesh._instanceInfo`. */
export interface BatchInstanceInfo {
  visible: boolean;
  active: boolean;
  geometryIndex: number;
}

/** One entry of `BatchedMesh._geometryInfo`: its range in the index (or vertex) buffer. */
export interface BatchGeometryRange {
  start: number;
  count: number;
}

/** The bounds `_geometryInfo` caches beside the range, filled on first use. */
interface BatchGeometryInfo extends BatchGeometryRange {
  boundingBox: THREE.Box3 | null;
  boundingSphere: THREE.Sphere | null;
}

/**
 * Fills a frame's draw list from the visible instances and returns its draw
 * count: draw i covers `counts[i]` elements from byte offset `starts[i]`, drawn
 * under instance `indirect[i]` (`instanceCounts[i]` instances when `merged`).
 * `starts` and `counts` are the format's own arrays. Runs each frame the
 * visibility changed, so it must not allocate.
 */
type DrawRangesKernel = (
  instances: readonly BatchInstanceInfo[],
  ranges: readonly BatchGeometryRange[],
  bytesPerElement: number,
  merged: boolean,
  starts: Int32Array,
  counts: Int32Array,
  instanceCounts: Int32Array,
  indirect: Uint32Array,
) => number;

/** The BatchedMesh members the draw update reads and writes, which its types hide. */
interface BatchInternals {
  _visibilityChanged: boolean;
  _instanceInfo: BatchInstanceInfo[];
  _geometryInfo: BatchGeometryInfo[];
  _matricesTexture: THREE.DataTexture;
  _indirectTexture: {
    image: { data: Uint32Array };
    needsUpdate: boolean;
    userData: { shared?: boolean };
  };
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _multiDrawBytesPerElement: number;
  _mergedDrawStarts: Int32Array;
  _mergedDrawCounts: Int32Array;
  _mergedDrawInstanceCounts: Int32Array;
  _mergedDrawCount: number;
  _updateDrawParameters: BatchDrawUpdate;
}

type BatchWithInternals = THREE.BatchedMesh & BatchInternals;

/** The signature of `BatchedMesh._updateDrawParameters`. */
type BatchDrawUpdate = (
  this: BatchWithInternals,
  camera: THREE.Camera,
  geometry: THREE.BufferGeometry,
  material: THREE.Material & { wireframe?: boolean },
  drawFormat?: "multiDraw" | "merged",
  indirectTexture?: BatchInternals["_indirectTexture"],
) => void;

/** @types/three leaves BatchedMesh's private members out. */
function batchInternals(batch: THREE.BatchedMesh): BatchWithInternals {
  return batch as BatchWithInternals;
}

/** Three.js's own method, kept to hand a batch that sorts or culls back to it. */
const stockDrawUpdate: BatchDrawUpdate | undefined = (
  THREE.BatchedMesh.prototype as unknown as Partial<BatchInternals>
)._updateDrawParameters;

/**
 * A `_updateDrawParameters` that fills the draw list with kernel, for a batch
 * that neither sorts nor tests its instances (rNameWorldBatch turns both off),
 * in the format the backend wants ("merged" on WebGPU, "multiDraw"
 * otherwise). A batch that sorts or culls, or draws as wireframe, takes
 * three.js's own, which gets the `indirectTexture` r188 passes: there a nested
 * render of such a batch has a texture of its own. The kernel writes
 * `this._indirectTexture` whatever is passed, since r188 passes that one for a
 * batch that neither sorts nor culls, and `_visibilityChanged` and
 * rShareBatchTextures' skipped upload each hold for one texture only. Call it once per kernel, at module load; the update it
 * returns allocates nothing.
 */
export function rBatchDrawUpdate(kernel: DrawRangesKernel): BatchDrawUpdate {
  return function (
    camera,
    geometry,
    material,
    drawFormat = "multiDraw",
    indirectTexture,
  ) {
    if (
      this.sortObjects || this.perObjectFrustumCulled ||
      material.wireframe === true
    ) {
      stockDrawUpdate!.call(
        this,
        camera,
        geometry,
        material,
        drawFormat,
        indirectTexture,
      );
      return;
    }
    if (!this._visibilityChanged) return;

    const index = geometry.getIndex();
    const bytesPerElement = index === null ? 1 : index.array.BYTES_PER_ELEMENT;
    const merged = drawFormat === "merged";
    const draws = kernel(
      this._instanceInfo,
      this._geometryInfo,
      bytesPerElement,
      merged,
      merged ? this._mergedDrawStarts : this._multiDrawStarts,
      merged ? this._mergedDrawCounts : this._multiDrawCounts,
      this._mergedDrawInstanceCounts,
      this._indirectTexture.image.data,
    );

    // a shared texture's ids all read the identity (rShareBatchTextures), so
    // what it was first uploaded with serves every later draw list
    if (this._indirectTexture.userData.shared !== true) {
      this._indirectTexture.needsUpdate = true;
    }
    this._multiDrawCount = merged ? 0 : draws;
    this._mergedDrawCount = merged ? draws : 0;
    this._multiDrawBytesPerElement = bytesPerElement;
    this._visibilityChanged = false;
  };
}

/** A probe field's expected kind, by name. */
const PROBE_FIELDS: readonly (readonly [keyof BatchInternals, string])[] = [
  ["_visibilityChanged", "boolean"],
  ["_instanceInfo", "Array"],
  ["_geometryInfo", "Array"],
  ["_multiDrawStarts", "Int32Array"],
  ["_multiDrawCounts", "Int32Array"],
  ["_multiDrawCount", "number"],
  ["_multiDrawBytesPerElement", "number"],
  ["_mergedDrawStarts", "Int32Array"],
  ["_mergedDrawCounts", "Int32Array"],
  ["_mergedDrawInstanceCounts", "Int32Array"],
  ["_mergedDrawCount", "number"],
];

function kindOf(value: unknown): string {
  if (Array.isArray(value)) return "Array";
  if (value instanceof Int32Array) return "Int32Array";
  return typeof value;
}

/** What the probe's draw list reads as: "start+count@id" for each draw. */
function probeDraws(probe: BatchWithInternals, merged: boolean): string {
  const n = merged ? probe._mergedDrawCount : probe._multiDrawCount;
  const starts = merged ? probe._mergedDrawStarts : probe._multiDrawStarts;
  const counts = merged ? probe._mergedDrawCounts : probe._multiDrawCounts;
  let out = "";
  for (let i = 0; i < n; i++) {
    out += (i > 0 ? " " : "") + starts[i] + "+" + counts[i] + "@" +
      probe._indirectTexture.image.data[i];
  }
  return out;
}

/** Throws a probe failure's message unless ok. */
function expect(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

function probeBatch(
  probe: BatchWithInternals,
  stock: BatchDrawUpdate,
): void {
  // two one-triangle instances, one after the other in the vertex buffer
  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  for (let i = 0; i < 2; i++) probe.addInstance(probe.addGeometry(triangle));
  triangle.dispose();
  probe.sortObjects = false;
  probe.perObjectFrustumCulled = false;

  for (const [name, kind] of PROBE_FIELDS) {
    const actual = kindOf(probe[name]);
    expect(actual === kind, `${name} is ${actual}, expected ${kind}`);
  }
  const instance = probe._instanceInfo[0] as Partial<BatchInstanceInfo>;
  expect(
    typeof instance?.visible === "boolean" &&
      typeof instance.active === "boolean" &&
      typeof instance.geometryIndex === "number",
    "_instanceInfo[0] lacks visible, active or geometryIndex",
  );
  const range = probe._geometryInfo[0] as Partial<BatchGeometryRange>;
  expect(
    typeof range?.start === "number" && typeof range.count === "number",
    "_geometryInfo[0] lacks start or count",
  );
  expect(
    probe._indirectTexture?.image?.data instanceof Uint32Array &&
      "needsUpdate" in probe._indirectTexture &&
      typeof probe._indirectTexture.userData === "object",
    "_indirectTexture has no Uint32Array image.data, needsUpdate or userData",
  );
  expect(
    probe._matricesTexture?.image?.data instanceof Float32Array,
    "_matricesTexture has no Float32Array image.data",
  );

  // rDropBatchBounds: the batch's sphere fills each geometry's bounds, and a
  // dropped one is rebuilt from the vertices
  const info = probe._geometryInfo[0];
  probe.computeBoundingSphere();
  expect(
    info.boundingBox instanceof THREE.Box3 &&
      info.boundingSphere instanceof THREE.Sphere,
    "computeBoundingSphere no longer fills _geometryInfo's bounds",
  );
  info.boundingBox = null;
  info.boundingSphere = null;
  probe.getBoundingSphereAt(0, new THREE.Sphere());
  expect(
    (info.boundingBox as unknown) instanceof THREE.Box3 &&
      (info.boundingSphere as unknown) instanceof THREE.Sphere,
    "getBoundingSphereAt no longer rebuilds _geometryInfo's bounds",
  );

  // three.js's own update must write the draw list where rBatchDrawUpdate does
  const camera = new THREE.PerspectiveCamera();
  const material = new THREE.MeshBasicMaterial();
  stock.call(probe, camera, probe.geometry, material, "multiDraw");
  expect(
    probeDraws(probe, false) === "0+3@0 3+3@1" &&
      probe._mergedDrawCount === 0 && probe._multiDrawBytesPerElement === 1 &&
      probe._visibilityChanged === false,
    `_updateDrawParameters("multiDraw") drew "${
      probeDraws(probe, false)
    }", expected "0+3@0 3+3@1"`,
  );
  probe.setVisibleAt(0, false);
  expect(
    probe._visibilityChanged === true,
    "setVisibleAt no longer sets _visibilityChanged",
  );
  stock.call(probe, camera, probe.geometry, material, "merged");
  expect(
    probeDraws(probe, true) === "3+3@1" &&
      probe._mergedDrawInstanceCounts[0] === 1 &&
      probe._visibilityChanged === false,
    `_updateDrawParameters("merged") drew "${
      probeDraws(probe, true)
    }", expected "3+3@1"`,
  );
  material.dispose();
}

/**
 * Why rBatchDrawUpdate can't drive BatchedMesh (a three.js upgrade renamed or
 * reshaped a member it uses), or null if it can. Builds a two-instance batch
 * and runs three.js's own `_updateDrawParameters` on it in both formats.
 * Never throws.
 */
export function rBatchInternalsProblem(
  BatchedMesh: typeof THREE.BatchedMesh,
): string | null {
  const stock = (BatchedMesh.prototype as unknown as Partial<BatchInternals>)
    ._updateDrawParameters;
  if (typeof stock !== "function") {
    return "BatchedMesh.prototype._updateDrawParameters is not a function";
  }
  let probe: BatchWithInternals | null = null;
  try {
    probe = batchInternals(new BatchedMesh(2, 6, 0));
    probeBatch(probe, stock);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    if (probe !== null) probe.dispose();
  }
}

/** rCheckBatchInternals's verdict; null until it has run. */
let batchInternalsOk: boolean | null = null;

/**
 * Probes `THREE.BatchedMesh` once (rBatchInternalsProblem) and says whether
 * rSetBatchDrawUpdate may replace its draw update. On a mismatch, warns once
 * on the browser console. rInit calls it; rSetBatchDrawUpdate calls it too
 * for a batch made without rInit (tests, tools).
 */
export function rCheckBatchInternals(): boolean {
  if (batchInternalsOk === null) {
    const problem = stockDrawUpdate === undefined ?
      "BatchedMesh.prototype._updateDrawParameters is missing" :
      rBatchInternalsProblem(THREE.BatchedMesh);
    batchInternalsOk = problem === null;
    if (problem !== null) {
      console.warn(
        `three.js r${THREE.REVISION}: BatchedMesh internals differ from ` +
          `r187 (${problem}); world batches draw unmerged and keep their ` +
          "bounds " +
          "(src/render/batched_mesh.ts)",
      );
    }
  }
  return batchInternalsOk;
}

/**
 * Makes batch build its draw list with update (rBatchDrawUpdate). Call it
 * once, right after creating the batch. Returns false, and leaves the batch to
 * three.js, if rCheckBatchInternals found the members changed.
 */
export function rSetBatchDrawUpdate(
  batch: THREE.BatchedMesh,
  update: BatchDrawUpdate,
): boolean {
  if (!rCheckBatchInternals()) return false;
  batchInternals(batch)._updateDrawParameters = update;
  return true;
}

/**
 * Empties the update ranges `addGeometry` leaves on a batch's attributes, one
 * per geometry each. The first upload writes each whole array and never clears
 * them, and an attribute with no range is written whole too (a later
 * `needsUpdate`, or a new renderer after a lost context). Call it once the
 * batch's geometries are all added, before its first draw.
 */
export function rClearBatchUpdateRanges(batch: THREE.BatchedMesh): void {
  const geometry = batch.geometry;
  for (const name in geometry.attributes) {
    (geometry.attributes[name] as THREE.BufferAttribute).clearUpdateRanges();
  }
  if (geometry.index !== null) geometry.index.clearUpdateRanges();
}

/**
 * Computes a built batch's bounding sphere, which its frustum test reads, then
 * drops the box and sphere three.js cached for each geometry on the way. Only
 * for a batch that neither sorts nor tests its instances: three.js rebuilds a
 * dropped pair from the vertices when asked, which for those is each frame's
 * draw list. Call it once, after the batch's instances and matrices are set.
 */
export function rDropBatchBounds(batch: THREE.BatchedMesh): void {
  if (!rCheckBatchInternals()) return;
  batch.computeBoundingSphere();
  for (const info of batchInternals(batch)._geometryInfo) {
    info.boundingBox = null;
    info.boundingSphere = null;
  }
}

/**
 * Gives every batch the matrix and indirect textures of the one with the most
 * instances. For batches whose instances all have the identity matrix, set
 * before this call, and that neither sort nor test them: any instance id then
 * reads the identity, so rBatchDrawUpdate stops re-uploading the indirect
 * texture. three.js keys a batch's shader graph on its matrix texture, so
 * batches sharing a material then share one. Call it before the first draw;
 * disposing each batch disposes the pair, which three.js allows again.
 */
export function rShareBatchTextures(
  batches: readonly THREE.BatchedMesh[],
): void {
  if (!rCheckBatchInternals() || batches.length < 2) return;
  let largest = batches[0];
  for (const batch of batches) {
    if (batch.instanceCount > largest.instanceCount) largest = batch;
  }
  const { _matricesTexture, _indirectTexture } = batchInternals(largest);
  _indirectTexture.userData.shared = true;
  _indirectTexture.needsUpdate = true;
  for (const batch of batches) {
    if (batch === largest) continue;
    const internals = batchInternals(batch);
    // shared already: detaching would empty the pair every batch reads
    if (internals._matricesTexture === _matricesTexture) continue;
    // never uploaded and now unused: free the arrays without waiting for a GC
    // (`?.`: Safari before 17.4 has no transfer, and leaves them to the GC)
    (internals._matricesTexture.image.data!.buffer as ArrayBuffer).transfer?.(
      0,
    );
    (internals._indirectTexture.image.data.buffer as ArrayBuffer).transfer?.(0);
    internals._matricesTexture = _matricesTexture;
    internals._indirectTexture = _indirectTexture;
  }
}
