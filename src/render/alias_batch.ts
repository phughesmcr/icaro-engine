// Origin: Ironwail Quake/r_alias.c
// Batches of alias entities: the rows of the instance table that draw the same
// .mdl with the same skin in the same two poses are one draw, each entity an
// instance with its own transform, light, pose blend and label.
//
// Ironwail sorts its entities by model and skin (gl_rmain.c R_DrawEntitiesOnList)
// and reads each instance's poses from one buffer of the model's. Deliberate
// deviation: here the two poses are in the key too, so a batch shares one pose
// template pair (glDrawAliasFrame) and the vertex shader is the per-entity
// one's; the poses of a model don't go in a texture. On Arcane Dimensions'
// ad_sepulcher that leaves 55 draws for 192 entities at the start, where
// Ironwail's key would leave 48.
//
// What isn't batched is drawn as before, one mesh an entity (mesh.ts
// rDrawAliasModel): entity alpha, a player's or a program's skin (Ironwail
// breaks a batch for players too), skeletal models, the weapons and the
// mirror's body, and a batch of one. A batch is culled by three as a whole, by
// a sphere around its entities' spheres; the shadows (r_shadows) stay one
// mesh an entity.

import * as THREE from "three";
import { ENTALPHA_DEFAULT, ENTALPHA_ONE } from "../sim/limits.ts";
import {
  INSTANCE_ADDITIVE,
  INSTANCE_ALIAS,
  INSTANCE_GUN,
  INSTANCE_MIRROR_ONLY,
  INSTANCE_VIEWMODEL,
  type InstanceTable,
} from "../platform/ports/scene_port.ts";
import {
  ALIAS_INSTANCE_LABEL,
  ALIAS_INSTANCE_LERP,
  ALIAS_INSTANCE_SHADE,
  ALIAS_INSTANCE_STRIDE,
  ALIAS_INSTANCE_XF0,
  ALIAS_INSTANCE_XF1,
  ALIAS_INSTANCE_XF2,
  type AliasMaterial,
} from "./materials/alias.ts";
import {
  glDrawAliasFrame,
  rAliasRowTransform,
  rGetAliasBatchMaterial,
} from "./mesh.ts";
import { type AliasMeshData, rMesh } from "./mesh_handles.ts";
import { rTexture } from "./texture_handles.ts";

/** A batch's mesh: `count` instances of a model and skin in a pose pair. */
export type AliasBatchMesh = THREE.Mesh<THREE.BufferGeometry, AliasMaterial> & {
  count: number;
};

interface Batch {
  readonly mesh: AliasBatchMesh;
  /** The instances, ALIAS_INSTANCE_STRIDE floats each */
  array: Float32Array;
  buffer: THREE.InstancedInterleavedBuffer;
}

// A material's batches (a model's and skin's), as many as one pass has drawn
// at once: each pass takes them in turn for its pose pairs
interface Pool {
  readonly batches: Batch[];
  used: number;
}

const INITIAL_CAPACITY = 16;

const pools = new Map<AliasMaterial, Pool>();
// The pools a pass took batches from
const touched: Pool[] = [];

let group: THREE.Group | null = null;

// Each row's key, and the rows that can be batched sorted by it (grown with
// the table)
let keyMesh = new Int32Array(0);
let keySkin = new Int32Array(0);
let keyPose1 = new Int32Array(0);
let keyPose2 = new Int32Array(0);
let order = new Int32Array(0);
// order's first n rows, made once for each n
let orderViews: (Int32Array | undefined)[] = [];

// Reusable (no allocations in the draw)
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

function compareRows(a: number, b: number): number {
  return keyMesh[a] - keyMesh[b] || keySkin[a] - keySkin[b] ||
    keyPose1[a] - keyPose1[b] || keyPose2[a] - keyPose2[b] || a - b;
}

function sameKey(a: number, b: number): boolean {
  return keyMesh[a] === keyMesh[b] && keySkin[a] === keySkin[b] &&
    keyPose1[a] === keyPose1[b] && keyPose2[a] === keyPose2[b];
}

/** The group the batches' meshes are in, made with the first batch. */
export function aliasBatchGroup(): THREE.Group | null {
  return group;
}

/**
 * The skin texture row `row` draws: its frame's, or its skin's first (as
 * mesh.ts rGetAliasMaterial), -1 for none.
 */
function skinHandle(t: InstanceTable, row: number): number {
  const skin = t.modelSkin[row];
  if (skin >= 0 && rTexture(skin) !== null) return skin;
  const first = t.modelSkinFirst[row];
  return first >= 0 && rTexture(first) !== null ? first : -1;
}

/** Whether row `row` can be drawn in a batch, whatever the others are. */
function batchable(t: InstanceTable, row: number): boolean {
  if (t.kind[row] !== INSTANCE_ALIAS) return false;
  if (
    (t.flags[row] &
      (INSTANCE_VIEWMODEL | INSTANCE_MIRROR_ONLY | INSTANCE_GUN |
        INSTANCE_ADDITIVE)) !==
      0
  ) return false;
  const alpha = t.alpha[row];
  if (alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE) return false;
  // a player's colours or a program's image: a texture of the entity's
  if (t.skin[row] >= 0 && rTexture(t.skin[row]) !== null) return false;
  if (t.skinImage[row] !== "") return false;
  const data = rMesh(t.mesh[row]);
  return data !== null && data.mdl !== null && data.skel === null;
}

function grow(rows: number): void {
  if (order.length >= rows) return;
  keyMesh = new Int32Array(rows);
  keySkin = new Int32Array(rows);
  keyPose1 = new Int32Array(rows);
  keyPose2 = new Int32Array(rows);
  order = new Int32Array(rows);
  orderViews = [];
}

function newBuffer(capacity: number): {
  array: Float32Array;
  buffer: THREE.InstancedInterleavedBuffer;
} {
  const array = new Float32Array(capacity * ALIAS_INSTANCE_STRIDE);
  const buffer = new THREE.InstancedInterleavedBuffer(
    array,
    ALIAS_INSTANCE_STRIDE,
  );
  buffer.setUsage(THREE.DynamicDrawUsage);
  return { array, buffer };
}

const INSTANCE_ATTRIBUTES: [string, number, number][] = [
  ["aliasXf0", 4, ALIAS_INSTANCE_XF0],
  ["aliasXf1", 4, ALIAS_INSTANCE_XF1],
  ["aliasXf2", 4, ALIAS_INSTANCE_XF2],
  ["aliasShade", 4, ALIAS_INSTANCE_SHADE],
  ["aliasLerp", 4, ALIAS_INSTANCE_LERP],
  ["aliasLabel", 1, ALIAS_INSTANCE_LABEL],
];

function setInstanceAttributes(batch: Batch): void {
  const geometry = batch.mesh.geometry;
  for (const [name, size, offset] of INSTANCE_ATTRIBUTES) {
    geometry.setAttribute(
      name,
      new THREE.InterleavedBufferAttribute(batch.buffer, size, offset),
    );
  }
}

function newBatch(material: AliasMaterial): Batch {
  const geometry = new THREE.BufferGeometry();
  geometry.boundingSphere = new THREE.Sphere();
  const mesh = new THREE.Mesh(geometry, material) as AliasBatchMesh;
  mesh.count = 0;
  mesh.visible = false;
  mesh.matrixAutoUpdate = false;
  const { array, buffer } = newBuffer(INITIAL_CAPACITY);
  const batch: Batch = { mesh, array, buffer };
  setInstanceAttributes(batch);
  if (group === null) {
    group = new THREE.Group();
    group.name = "quake_alias_batches";
  }
  group.add(mesh);
  return batch;
}

// Room in `batch` for `count` instances (a new buffer, rarely)
function reserve(batch: Batch, count: number): void {
  if (count * ALIAS_INSTANCE_STRIDE <= batch.array.length) return;
  let capacity = batch.array.length / ALIAS_INSTANCE_STRIDE;
  while (capacity < count) capacity *= 2;
  const next = newBuffer(capacity);
  batch.array = next.array;
  batch.buffer = next.buffer;
  setInstanceAttributes(batch);
}

// Writes row `row` as instance `i` of `batch`, and grows the batch's sphere
// by its entity's (the model's, for every pose)
function writeInstance(
  batch: Batch,
  data: AliasMeshData,
  i: number,
  t: InstanceTable,
  row: number,
): void {
  rAliasRowTransform(t, row, data, _position, _quaternion, _scale);
  _matrix.compose(_position, _quaternion, _scale);
  const m = _matrix.elements;
  const a = batch.array;
  const o = i * ALIAS_INSTANCE_STRIDE;
  // the transform's rows (elements are by column)
  a[o + ALIAS_INSTANCE_XF0] = m[0];
  a[o + ALIAS_INSTANCE_XF0 + 1] = m[4];
  a[o + ALIAS_INSTANCE_XF0 + 2] = m[8];
  a[o + ALIAS_INSTANCE_XF0 + 3] = m[12];
  a[o + ALIAS_INSTANCE_XF1] = m[1];
  a[o + ALIAS_INSTANCE_XF1 + 1] = m[5];
  a[o + ALIAS_INSTANCE_XF1 + 2] = m[9];
  a[o + ALIAS_INSTANCE_XF1 + 3] = m[13];
  a[o + ALIAS_INSTANCE_XF2] = m[2];
  a[o + ALIAS_INSTANCE_XF2 + 1] = m[6];
  a[o + ALIAS_INSTANCE_XF2 + 2] = m[10];
  a[o + ALIAS_INSTANCE_XF2 + 3] = m[14];

  // the light, as rDrawAliasModel's setLighting: unlit is white
  const o3 = row * 3;
  const lit = t.shadedots[row] >= 0;
  a[o + ALIAS_INSTANCE_SHADE] = lit ? t.shade[o3] : 1;
  a[o + ALIAS_INSTANCE_SHADE + 1] = lit ? t.shade[o3 + 1] : 1;
  a[o + ALIAS_INSTANCE_SHADE + 2] = lit ? t.shade[o3 + 2] : 1;
  a[o + ALIAS_INSTANCE_SHADE + 3] = lit ? 1 : 0;
  a[o + ALIAS_INSTANCE_LERP] = t.blend[row];
  a[o + ALIAS_INSTANCE_LERP + 1] = t.shadeVector[o3];
  a[o + ALIAS_INSTANCE_LERP + 2] = t.shadeVector[o3 + 1];
  a[o + ALIAS_INSTANCE_LERP + 3] = t.shadeVector[o3 + 2];
  a[o + ALIAS_INSTANCE_LABEL] = t.label[row];

  if (data.cullRadius >= 0) {
    const c = data.cullCenter;
    _sphere.center.set(c[0], c[1], c[2]).applyMatrix4(_matrix);
    _sphere.radius = data.cullRadius * _matrix.getMaxScaleOnAxis();
    const bounds = batch.mesh.geometry.boundingSphere!;
    if (i === 0) bounds.copy(_sphere);
    else bounds.union(_sphere);
  }
}

// Draws rows order[start, end), of one key, as one batch; false when the
// model has no such poses (they are drawn on their own, which draws nothing)
function drawRun(t: InstanceTable, start: number, end: number): boolean {
  const first = order[start];
  const handle = t.mesh[first];
  const data = rMesh(handle)!;
  const pose1 = t.pose1[first];
  const pose2 = t.pose2[first];
  const template = glDrawAliasFrame(handle, pose2);
  if (template === null) return false;
  const template1 = pose1 === pose2 ?
    template :
    glDrawAliasFrame(handle, pose1);
  if (template1 === null) return false;

  const material = rGetAliasBatchMaterial(data, t, first);
  let pool = pools.get(material);
  if (pool === undefined) {
    pool = { batches: [], used: 0 };
    pools.set(material, pool);
  }
  if (pool.used === 0) touched.push(pool);
  if (pool.used === pool.batches.length) pool.batches.push(newBatch(material));
  const batch = pool.batches[pool.used++];

  const geometry = batch.mesh.geometry;
  geometry.setAttribute("position", template.posAttr);
  geometry.setAttribute("pose1", template1.posAttr);
  geometry.setAttribute("normal", template.normalAttr);
  geometry.setAttribute("normal1", template1.normalAttr);
  geometry.setAttribute("uv", template.uvAttr);
  if (geometry.index !== template.indexAttr) {
    geometry.setIndex(template.indexAttr);
  }

  const count = end - start;
  reserve(batch, count);
  for (let i = 0; i < count; i++) {
    writeInstance(batch, data, i, t, order[start + i]);
  }

  const mesh = batch.mesh;
  mesh.count = count;
  mesh.frustumCulled = data.cullRadius >= 0;
  mesh.visible = true;
  const buffer = batch.buffer;
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, count * ALIAS_INSTANCE_STRIDE);
  buffer.needsUpdate = true;
  return true;
}

/**
 * Draws a pass's batches of the instance table's alias rows, and marks the
 * rows they draw in `batched` (1; 0 for a row drawn on its own). Hides the
 * last pass's batches that this one doesn't draw, and puts the group in
 * `scene`.
 */
export function aliasBatchDraw(
  t: InstanceTable,
  batched: Uint8Array,
  scene: THREE.Scene | null,
): void {
  for (let i = 0; i < touched.length; i++) {
    const pool = touched[i];
    for (let b = 0; b < pool.used; b++) pool.batches[b].mesh.visible = false;
    pool.used = 0;
  }
  touched.length = 0;

  grow(t.count);
  let n = 0;
  for (let row = 0; row < t.count; row++) {
    batched[row] = 0;
    if (!batchable(t, row)) continue;
    keyMesh[row] = t.mesh[row];
    keySkin[row] = skinHandle(t, row);
    keyPose1[row] = t.pose1[row];
    keyPose2[row] = t.pose2[row];
    order[n++] = row;
  }
  if (n < 2) return;
  let rows = orderViews[n];
  if (rows === undefined) {
    rows = order.subarray(0, n);
    orderViews[n] = rows;
  }
  rows.sort(compareRows);

  for (let start = 0; start < n;) {
    let end = start + 1;
    while (end < n && sameKey(order[start], order[end])) end++;
    if (end - start > 1 && drawRun(t, start, end)) {
      for (let i = start; i < end; i++) batched[order[i]] = 1;
    }
    start = end;
  }

  if (group !== null && scene !== null && group.parent !== scene) {
    scene.add(group);
  }
}

/**
 * Forgets every batch (a new map: rDisposeEntityMeshes). Their pose
 * attributes are the models' templates and their materials the models'
 * (rMeshDispose), so only their instance buffers are freed here.
 */
export function aliasBatchesClear(): void {
  for (const pool of pools.values()) {
    for (const batch of pool.batches) {
      const geometry = batch.mesh.geometry;
      for (const name of ["position", "pose1", "normal", "normal1", "uv"]) {
        geometry.deleteAttribute(name);
      }
      geometry.setIndex(null);
      geometry.dispose();
      batch.mesh.removeFromParent();
    }
  }
  pools.clear();
  touched.length = 0;
}
