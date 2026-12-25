// Origin: Icaro
// The three.js backend's mesh handles.
// Core holds an alias model's mesh as a number (AliasHdr.mesh);
// this table maps it to what the backend draws the model from: the pose
// templates (built the first time each pose is drawn), the index and uvs every
// pose shares, a skeletal model's bind-pose template, and the sphere that holds
// every pose, all from the front-end's streams (createAliasMesh: an .mdl's
// here, a skeletal model's in skeleton_draw.ts). Handles count up and are
// never reused, as texture handles are.

import * as THREE from "three";
import type { MdlMeshDesc } from "../platform/ports/scene_port.ts";
import type { SkelSkinStreams } from "./shared/skel_pose.ts";
import type { SkelTemplate } from "./skeleton_draw.ts";
import type { QuakeTexture } from "./definitions.ts";
import type { AliasMaterial } from "./materials/alias.ts";

/**
 * What glDrawAliasFrame decodes an .mdl's pose from. The triangle list and
 * uvs live in the mesh's attributes, so the desc's copies aren't kept.
 */
export type MdlPoses = Pick<
  MdlMeshDesc,
  "numVerts" | "numPoses" | "poses" | "scale" | "scaleOrigin"
>;

/**
 * One pose's geometry template, shared by every entity drawing that pose
 * (glDrawAliasFrame for an .mdl, glDrawSkelFrame for a skeletal model).
 */
export interface AliasPoseTemplate {
  posAttr: THREE.BufferAttribute;
  normalAttr: THREE.BufferAttribute;
  uvAttr: THREE.BufferAttribute;
  indexAttr: THREE.BufferAttribute;
  lightnormalindices: ArrayLike<number>;
  vertexCount: number;
}

/** One alias model's GPU data. */
export interface AliasMeshData {
  /** An .mdl's packed poses (createAliasMesh), each decoded when first drawn */
  readonly mdl: MdlPoses | null;
  /** By pose number, made the first time the pose is drawn */
  readonly poses: Map<number, AliasPoseTemplate>;
  /** Shared by every pose and a skeletal model's template */
  readonly indexAttr: THREE.BufferAttribute;
  readonly uvAttr: THREE.BufferAttribute;
  /**
   * The model's materials by skin texture (null: no skin), each an unlit and a
   * lit one, made when first drawn (mesh.ts rGetAliasMaterial). Every entity
   * drawing the model shares them, so they go with the mesh (rMeshDispose).
   */
  readonly materials: Map<QuakeTexture | null, (AliasMaterial | null)[]>;
  /** A skeletal model's (an MD5 replacement's, an IQM's), made with the mesh */
  readonly skel: SkelTemplate | null;
  /** A skeletal model's streams, skinned on the CPU for a pose's template */
  readonly skin: SkelSkinStreams | null;
  /** Model space, holding every vertex of every pose; radius -1 until set */
  readonly cullCenter: Float64Array;
  cullRadius: number;
}

const table: (AliasMeshData | null)[] = [];

/** Gives `mesh` a new handle and returns it. */
export function rAliasMeshAdd(mesh: AliasMeshData): number {
  table.push(mesh);
  return table.length - 1;
}

// A skeletal model's surfaces share one bone texture (the poses are the same
// for each), freed with the last surface that uses it.
const boneTextures = new WeakMap<Float32Array, THREE.DataTexture>();
const boneTextureUsers = new WeakMap<THREE.DataTexture, number>();
const boneTexturePoses = new WeakMap<THREE.DataTexture, Float32Array>();

/**
 * The bone texture of `poses`, made by `make` the first time and shared after;
 * each call counts a user, which rMeshDispose releases.
 */
export function rBoneTextureAcquire(
  poses: Float32Array,
  make: (poses: Float32Array) => THREE.DataTexture,
): THREE.DataTexture {
  let tex = boneTextures.get(poses);
  if (tex === undefined) {
    tex = make(poses);
    boneTextures.set(poses, tex);
    boneTexturePoses.set(tex, poses);
  }
  boneTextureUsers.set(tex, (boneTextureUsers.get(tex) ?? 0) + 1);
  return tex;
}

function rBoneTextureRelease(tex: THREE.DataTexture): void {
  const users = (boneTextureUsers.get(tex) ?? 1) - 1;
  if (users > 0) {
    boneTextureUsers.set(tex, users);
    return;
  }
  boneTextureUsers.delete(tex);
  const poses = boneTexturePoses.get(tex);
  if (poses !== undefined) boneTextures.delete(poses);
  boneTexturePoses.delete(tex);
  tex.dispose();
}

/** The mesh behind `handle`, or null for -1, a freed or an unknown handle. */
export function rMesh(handle: number): AliasMeshData | null {
  if (handle < 0 || handle >= table.length) return null;
  return table[handle];
}

/**
 * Frees `handle`'s mesh, its materials and a skeletal model's bone texture. Its
 * attributes are shared by the entities' geometries that drew it, which free
 * their GPU buffers. A second call, or -1, does nothing.
 */
export function rMeshDispose(handle: number): void {
  const mesh = rMesh(handle);
  if (mesh === null) return;
  if (mesh.skel !== null) rBoneTextureRelease(mesh.skel.boneTexture);
  for (const pair of mesh.materials.values()) {
    for (const material of pair) material?.dispose();
  }
  table[handle] = null;
}

/** How many handles have been given out (tests). */
export function rMeshCount(): number {
  return table.length;
}

/**
 * SceneResources.createAliasMesh: an .mdl's mesh from the front-end's
 * streams. The triangle list and uvs become the attributes every pose shares;
 * the poses stay packed until glDrawAliasFrame decodes one.
 */
export function rCreateAliasMesh(desc: MdlMeshDesc): number {
  const mesh: AliasMeshData = {
    mdl: {
      numVerts: desc.numVerts,
      numPoses: desc.numPoses,
      poses: desc.poses,
      scale: desc.scale,
      scaleOrigin: desc.scaleOrigin,
    },
    poses: new Map(),
    indexAttr: rIndexAttr(desc.numVerts, desc.indices),
    uvAttr: new THREE.BufferAttribute(desc.uv, 2),
    materials: new Map(),
    skel: null,
    skin: null,
    cullCenter: Float64Array.from(desc.cullCenter),
    cullRadius: desc.cullRadius,
  };
  return rAliasMeshAdd(mesh);
}

/** A triangle list's index attribute: 16 bits unless it has more vertexes. */
export function rIndexAttr(
  numVerts: number,
  indices: Uint32Array,
): THREE.BufferAttribute {
  return numVerts > 65535 ?
    new THREE.Uint32BufferAttribute(indices, 1) :
    new THREE.Uint16BufferAttribute(indices, 1);
}
