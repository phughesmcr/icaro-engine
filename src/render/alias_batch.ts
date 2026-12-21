// Origin: Ironwail Quake/r_alias.c
// Batches of alias entities: the rows of the instance table that draw the same
// .mdl with the same skin in the same two poses are one draw, each entity an
// instance with its own transform, light, pose blend and label.
//
// Ironwail batches by model and skin and reads each instance's poses from one
// buffer of the model's. Deliberate deviation: here the two poses are in the
// key too, so a batch shares one pose template pair (glDrawAliasFrame) and the
// vertex shader is the per-entity one's; the poses of a model don't go in a
// texture. On Arcane Dimensions' ad_sepulcher that leaves 55 draws for 192
// entities at the start, where Ironwail's key would leave 48.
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
} from "./materials.ts";
import {
  glDrawAliasFrame,
  rAliasRowTransform,
  rGetAliasBatchMaterial,
} from "./mesh.ts";
import { type AliasMeshData, rMesh } from "./mesh_handles.ts";
import { rTexture } from "./texture_handles.ts";

/** One batch: a mesh drawing `count` instances of a model, skin and poses. */
export interface AliasBatch {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, AliasMaterial> & {
    count: number;
  };
  readonly data: AliasMeshData;
  /** The instances, ALIAS_INSTANCE_STRIDE floats each */
  array: Float32Array;
  buffer: THREE.InstancedInterleavedBuffer;
  /** Rows counted for the batch in this pass (aliasBatchCount) */
  pending: number;
  /** Instances written in this pass (aliasBatchWrite) */
  count: number;
  /** False when an instance's model has no culling sphere */
  bounded: boolean;
}

const INITIAL_CAPACITY = 8;

// The batches by material (a model's and skin's) and pose pair
const batches = new Map<AliasMaterial, Map<number, AliasBatch>>();

// The batches counted in this pass, and those the last pass showed
const touched: AliasBatch[] = [];
const shown: AliasBatch[] = [];

let group: THREE.Group | null = null;

// Reusable (no allocations in the draw)
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/** The group the batches' meshes are in, made with the first batch. */
export function aliasBatchGroup(): THREE.Group | null {
  return group;
}

function setInstanceAttributes(batch: AliasBatch): void {
  const geometry = batch.mesh.geometry;
  const b = batch.buffer;
  geometry.setAttribute(
    "aliasXf0",
    new THREE.InterleavedBufferAttribute(b, 4, ALIAS_INSTANCE_XF0),
  );
  geometry.setAttribute(
    "aliasXf1",
    new THREE.InterleavedBufferAttribute(b, 4, ALIAS_INSTANCE_XF1),
  );
  geometry.setAttribute(
    "aliasXf2",
    new THREE.InterleavedBufferAttribute(b, 4, ALIAS_INSTANCE_XF2),
  );
  geometry.setAttribute(
    "aliasShade",
    new THREE.InterleavedBufferAttribute(b, 4, ALIAS_INSTANCE_SHADE),
  );
  geometry.setAttribute(
    "aliasLerp",
    new THREE.InterleavedBufferAttribute(b, 4, ALIAS_INSTANCE_LERP),
  );
  geometry.setAttribute(
    "aliasLabel",
    new THREE.InterleavedBufferAttribute(b, 1, ALIAS_INSTANCE_LABEL),
  );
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

/**
 * The batch row `row` of the instance table can be drawn in, counting it, or
 * null when the row is drawn on its own. Rows in the batch are written by
 * aliasBatchWrite once every row of the pass is counted: a batch of one
 * isn't drawn.
 */
export function aliasBatchCount(t: InstanceTable, row: number): AliasBatch | null {
  if (t.kind[row] !== INSTANCE_ALIAS) return null;
  if (
    (t.flags[row] & (INSTANCE_VIEWMODEL | INSTANCE_MIRROR_ONLY | INSTANCE_GUN)) !==
      0
  ) return null;
  const alpha = t.alpha[row];
  if (alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE) return null;
  // a player's colours or a program's image: a texture of the entity's
  if (rTexture(t.skin[row]) !== null) return null;
  if (t.skinImage[row] !== "") return null;

  const handle = t.mesh[row];
  const data = rMesh(handle);
  if (data === null || data.mdl === null || data.skel !== null) return null;
  const pose1 = t.pose1[row];
  const pose2 = t.pose2[row];
  const template = glDrawAliasFrame(handle, pose2);
  if (template === null) return null;
  const template1 = pose1 === pose2 ? template : glDrawAliasFrame(handle, pose1);
  if (template1 === null) return null;

  const material = rGetAliasBatchMaterial(data, t, row);
  let byPose = batches.get(material);
  if (byPose === undefined) {
    byPose = new Map();
    batches.set(material, byPose);
  }
  const key = pose1 * 0x10000 + pose2;
  let batch = byPose.get(key);
  if (batch === undefined) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", template.posAttr);
    geometry.setAttribute("pose1", template1.posAttr);
    geometry.setAttribute("normal", template.normalAttr);
    geometry.setAttribute("normal1", template1.normalAttr);
    geometry.setAttribute("uv", template.uvAttr);
    geometry.setIndex(template.indexAttr);
    geometry.boundingSphere = new THREE.Sphere();
    const mesh = new THREE.Mesh(geometry, material) as AliasBatch["mesh"];
    mesh.count = 0;
    mesh.visible = false;
    mesh.matrixAutoUpdate = false;
    const { array, buffer } = newBuffer(INITIAL_CAPACITY);
    batch = { mesh, data, array, buffer, pending: 0, count: 0, bounded: true };
    setInstanceAttributes(batch);
    if (group === null) {
      group = new THREE.Group();
      group.name = "quake_alias_batches";
    }
    group.add(mesh);
    byPose.set(key, batch);
  }
  if (batch.pending === 0) touched.push(batch);
  batch.pending++;
  return batch;
}

/**
 * Starts a pass's batches: hides the last pass's, which a pass that draws
 * them again shows (aliasBatchEnd), and puts the group in `scene`.
 */
export function aliasBatchBegin(scene: THREE.Scene | null): void {
  for (let i = 0; i < shown.length; i++) shown[i].mesh.visible = false;
  shown.length = 0;
  if (group !== null && scene !== null && group.parent !== scene) {
    scene.add(group);
  }
}

/** Writes row `row` as the next instance of `batch` (aliasBatchCount's). */
export function aliasBatchWrite(
  batch: AliasBatch,
  t: InstanceTable,
  row: number,
): void {
  const i = batch.count;
  if ((i + 1) * ALIAS_INSTANCE_STRIDE > batch.array.length) {
    let capacity = batch.array.length / ALIAS_INSTANCE_STRIDE;
    while (capacity < batch.pending) capacity *= 2;
    const next = newBuffer(capacity);
    next.array.set(batch.array.subarray(0, i * ALIAS_INSTANCE_STRIDE));
    batch.array = next.array;
    batch.buffer = next.buffer;
    setInstanceAttributes(batch);
  }

  rAliasRowTransform(t, row, batch.data, _position, _quaternion, _scale);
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

  // the batch's sphere holds each entity's (the model's, for every pose)
  const data = batch.data;
  if (data.cullRadius < 0) {
    batch.bounded = false;
  } else {
    const c = data.cullCenter;
    _sphere.center.set(c[0], c[1], c[2]).applyMatrix4(_matrix);
    _sphere.radius = data.cullRadius * _matrix.getMaxScaleOnAxis();
    const bounds = batch.mesh.geometry.boundingSphere!;
    if (i === 0) bounds.copy(_sphere);
    else bounds.union(_sphere);
  }
  batch.count = i + 1;
}

/**
 * Ends a pass's batches: those written show their instances, and every
 * batch counted starts the next pass empty.
 */
export function aliasBatchEnd(): void {
  for (let i = 0; i < touched.length; i++) {
    const batch = touched[i];
    const mesh = batch.mesh;
    if (batch.count > 0) {
      mesh.count = batch.count;
      mesh.frustumCulled = batch.bounded;
      const buffer = batch.buffer;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, batch.count * ALIAS_INSTANCE_STRIDE);
      buffer.needsUpdate = true;
      mesh.visible = true;
      shown.push(batch);
    }
    batch.pending = 0;
    batch.count = 0;
    batch.bounded = true;
  }
  touched.length = 0;
}

/**
 * Forgets every batch (a new map: rDisposeEntityMeshes). Their geometries are
 * the models' pose templates' attributes and their own instances; the
 * materials are the models' (rMeshDispose).
 */
export function aliasBatchesClear(): void {
  for (const byPose of batches.values()) {
    for (const batch of byPose.values()) {
      batch.mesh.removeFromParent();
      batch.mesh.geometry.dispose();
    }
  }
  batches.clear();
  touched.length = 0;
  shown.length = 0;
}
