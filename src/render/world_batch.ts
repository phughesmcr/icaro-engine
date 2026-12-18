// Origin: QuakeSpasm Quake/r_world.c
// How the world's surfaces share draws. WorldBatch is the world's walls: one
// Mesh whose index holds the shown surfaces, one draw a batch. The liquids stay
// BatchedMeshes (the translucent ones sort their instances), and
// rMergeBatchDraws merges their neighbouring surfaces' draws.
//
// Three.js 0.187's BatchedMesh turns every visible instance into its own draw:
// a `multiDrawArrays` slot on WebGL2, a `draw` call on WebGPU (which has no
// multi-draw, and merges only consecutive instances of the *same* geometry
// range). A liquid batch holds surfaces that sit one after another in its
// vertex buffer (addGeometry gives each the next range), in leaf order, so the
// surfaces the PVS shows are mostly neighbours. rMergeBatchDraws joins each run
// of visible instances whose ranges touch into one draw. Every instance has the
// identity
// matrix and no per-instance colour, so a run drawn under its first
// instance's id looks the same as the instances drawn one by one.
//
// BatchedMesh's private members are read and written only by
// batched_mesh.ts; if a three.js upgrade changed them, batches draw
// unmerged.

import * as THREE from "three";
import {
  type BatchGeometryRange,
  type BatchInstanceInfo,
  rBatchDrawUpdate,
  rSetBatchDrawUpdate,
} from "./batched_mesh.ts";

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

/**
 * One world batch: the vertices of its surfaces, each a triangle fan, and an
 * index holding the triangles of the ones shown, rewritten when that set
 * changes. So a batch is one draw on both backends. QuakeSpasm collects the
 * indices of the surfaces it draws the same way, every frame.
 *
 * setVisibleAt and getVisibleAt are BatchedMesh's, so the PVS pass and
 * gl_rmirror treat world and liquid batches alike. The index is rewritten
 * before the next draw of the batch (onBeforeRender), so a batch off screen
 * costs nothing.
 * @see QuakeSpasm Quake/r_world.c R_BatchSurface
 * @see QuakeSpasm Quake/r_world.c R_TriangleIndicesForSurf
 */
export class WorldBatch
  extends THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  /** for tools/browser/perf.js's census */
  readonly isWorldBatch = true;
  /** each surface's first vertex, and after the last one the vertex count */
  readonly #first: Uint32Array;
  readonly #shown: Uint8Array;
  readonly #index: THREE.BufferAttribute;
  /** the one upload range, reused: addUpdateRange allocates */
  readonly #upload = { start: 0, count: 0 };
  readonly #totalVerts: number;
  #surfaces = 0;
  #dirty = false;

  /** A batch of `surfaces` polygons with `verts` distinct vertices in all. */
  constructor(surfaces: number, verts: number, material: THREE.Material) {
    super(new THREE.BufferGeometry(), material);
    this.#first = new Uint32Array(surfaces + 1);
    this.#shown = new Uint8Array(surfaces);
    this.#totalVerts = verts;
    this.#index = new THREE.BufferAttribute(
      new Uint32Array((verts - 2 * surfaces) * 3),
      1,
    );
    this.geometry.setIndex(this.#index);
    this.geometry.setDrawRange(0, 0);
  }

  /**
   * Copies the vertices of `surface` in after the ones before, shown, and
   * returns its number in the batch. Every surface has the same attributes.
   */
  addSurface(surface: THREE.BufferGeometry): number {
    const slot = this.#surfaces++;
    const first = this.#first[slot];
    for (const name in surface.attributes) {
      const from = surface.attributes[name] as THREE.BufferAttribute;
      let to = this.geometry.attributes[name] as
        | THREE.BufferAttribute
        | undefined;
      if (to === undefined) {
        const Values = from.array.constructor as Float32ArrayConstructor;
        to = new THREE.BufferAttribute(
          new Values(this.#totalVerts * from.itemSize),
          from.itemSize,
          from.normalized,
        );
        this.geometry.setAttribute(name, to);
      }
      to.array.set(from.array, first * from.itemSize);
    }
    this.#first[slot + 1] = first + surface.attributes.position.count;
    this.#shown[slot] = 1;
    this.#fill(slot, this.geometry.drawRange.count);
    return slot;
  }

  setVisibleAt(slot: number, visible: boolean): void {
    const shown = visible ? 1 : 0;
    if (this.#shown[slot] === shown) return;
    this.#shown[slot] = shown;
    this.#dirty = true;
  }

  getVisibleAt(slot: number): boolean {
    return this.#shown[slot] !== 0;
  }

  /** Writes surface `slot`'s fan at index `at` and ends the draw after it. */
  #fill(slot: number, at: number): void {
    const index = this.#index.array;
    const base = this.#first[slot];
    const triangles = this.#first[slot + 1] - base - 2;
    for (let i = 0; i < triangles; i++) {
      index[at++] = base;
      index[at++] = base + i + 2;
      index[at++] = base + i + 1;
    }
    this.geometry.drawRange.count = at;
  }

  override onBeforeRender(): void {
    if (this.#dirty === false) return;
    this.#dirty = false;
    const range = this.geometry.drawRange;
    range.count = 0;
    for (let i = 0; i < this.#surfaces; i++) {
      if (this.#shown[i] !== 0) this.#fill(i, range.count);
    }
    if (range.count === 0) return;
    this.#upload.count = range.count;
    // the backend empties the list once it has uploaded
    const ranges = this.#index.updateRanges;
    if (ranges.length === 0) ranges.push(this.#upload);
    this.#index.needsUpdate = true;
  }

  override dispose(): void {
    this.geometry.dispose();
  }
}
