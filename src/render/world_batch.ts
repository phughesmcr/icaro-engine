// Origin: QuakeSpasm Quake/r_world.c
// How the world's surfaces share draws. A WorldBatch is one Mesh whose index
// holds the shown surfaces, one draw a batch on both backends: the walls, and
// the liquids (water.ts).
//
// The liquids were Three.js BatchedMeshes, which turn every visible instance
// into its own draw on WebGPU (it has no multi-draw); a translucent batch
// sorted its instances, so each shown surface was a draw: 223 at Arcane
// Dimensions' ad_sepulcher start, against one multi-draw on WebGL2.

import * as THREE from "three";

/**
 * One world batch: the vertices of its surfaces, each a triangle fan (a wall)
 * or a list of triangles (a liquid's warp polygons, `liquid`), and an index
 * holding the triangles of the ones shown, rewritten when that set changes.
 * So a batch is one draw on both backends. QuakeSpasm collects the indices of
 * the surfaces it draws the same way, every frame.
 *
 * The PVS pass and gl_rmirror show and hide a batch's surfaces with
 * setVisibleAt (BatchedMesh's name for it). The index is rewritten
 * before the next draw of the batch (onBeforeRender), so a batch off screen
 * costs nothing.
 * @see QuakeSpasm Quake/r_world.c R_BatchSurface
 * @see QuakeSpasm Quake/r_world.c R_TriangleIndicesForSurf
 */
export class WorldBatch
  extends THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  /** for tools/browser/perf.ts's census */
  readonly isWorldBatch = true;
  /**
   * A liquid's batch (water.ts): its surfaces are triangle lists, drawn as
   * given, and its material is the water caches' to dispose
   */
  readonly liquid: boolean;
  /** each surface's first vertex, and after the last one the vertex count */
  readonly #first: Uint32Array;
  readonly #shown: Uint8Array;
  readonly #index: THREE.BufferAttribute;
  /** the one upload range, reused: addUpdateRange allocates */
  readonly #upload = { start: 0, count: 0 };
  readonly #totalVerts: number;
  #surfaces = 0;
  #dirty = false;

  /**
   * A batch of `surfaces` polygons with `verts` distinct vertices in all:
   * triangle fans, or for a `liquid` triangle lists.
   */
  constructor(
    surfaces: number,
    verts: number,
    material: THREE.Material,
    liquid = false,
  ) {
    super(new THREE.BufferGeometry(), material);
    this.liquid = liquid;
    this.#first = new Uint32Array(surfaces + 1);
    this.#shown = new Uint8Array(surfaces);
    this.#totalVerts = verts;
    this.#index = new THREE.BufferAttribute(
      new Uint32Array(liquid ? verts : (verts - 2 * surfaces) * 3),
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

  /**
   * Writes surface `slot`'s triangles at index `at` and ends the draw after
   * them: a liquid's as they are, a fan with its winding reversed.
   */
  #fill(slot: number, at: number): void {
    const index = this.#index.array;
    const base = this.#first[slot];
    const end = this.#first[slot + 1];
    if (this.liquid) {
      for (let v = base; v < end; v++) index[at++] = v;
      this.geometry.drawRange.count = at;
      return;
    }
    const triangles = end - base - 2;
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
