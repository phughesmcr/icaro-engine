// Origin: Icaro
// The three.js backend's mesh handles (docs/design/stage-6-contracts.md,
// SceneResources). Core holds an alias model's mesh as a number (AliasHdr.mesh);
// this table maps it to what the backend draws the model from: the pose
// templates (built the first time each pose is drawn), the index and uvs every
// pose shares, a skeletal model's bind-pose template, and the sphere that holds
// every pose. An .mdl's comes from the front-end's streams (createAliasMesh);
// the uploader's skeletal hooks (md5_mesh.ts) give a header its handle as the
// model loads. Handles count up and are never reused, as
// texture handles are.

import * as THREE from "three";
import type { AliasHdr } from "../sim/model/types.ts";
import type { AliasMeshDesc } from "../platform/ports/scene_port.ts";
import type { AliasPoseTemplate } from "./model/md5_mesh.ts";
import type { SkelTemplate } from "./skeleton_draw.ts";

/**
 * What glDrawAliasFrame decodes an .mdl's pose from. The triangle list and
 * uvs live in the mesh's attributes, so the desc's copies aren't kept.
 */
export type MdlPoses = Pick<
  AliasMeshDesc,
  "numVerts" | "numPoses" | "poses" | "scale" | "scaleOrigin"
>;

/** One alias model's GPU data. */
export interface AliasMeshData {
  /** An .mdl's packed poses (createAliasMesh), each decoded when first drawn */
  readonly mdl: MdlPoses | null;
  /** By pose number, made the first time the pose is drawn */
  readonly poses: Map<number, AliasPoseTemplate>;
  /** Shared by every pose, made with the first */
  indexAttr: THREE.BufferAttribute | null;
  uvAttr: THREE.BufferAttribute | null;
  /** A skeletal model's (an MD5 replacement's, an IQM's) */
  skel: SkelTemplate | null;
  /** Model space, holding every vertex of every pose; radius -1 until set */
  readonly cullCenter: Float64Array;
  cullRadius: number;
}

const table: (AliasMeshData | null)[] = [];

/** Gives skeletal `hdr` a new, empty mesh and returns it. */
export function rAliasMeshNew(hdr: AliasHdr): AliasMeshData {
  const mesh: AliasMeshData = {
    mdl: null,
    poses: new Map(),
    indexAttr: null,
    uvAttr: null,
    skel: null,
    cullCenter: new Float64Array(3),
    cullRadius: -1,
  };
  hdr.mesh = rAliasMeshAdd(mesh);
  return mesh;
}

/** Gives `mesh` a new handle and returns it. */
export function rAliasMeshAdd(mesh: AliasMeshData): number {
  table.push(mesh);
  return table.length - 1;
}

/** The mesh behind `handle`, or null for -1, a freed or an unknown handle. */
export function rMesh(handle: number): AliasMeshData | null {
  if (handle < 0 || handle >= table.length) return null;
  return table[handle];
}

/**
 * Frees `handle`'s mesh. Its attributes are shared by the entities' geometries
 * that drew it, which free their GPU buffers; a skeletal model's bone texture
 * is a texture handle of its model. A second call, or -1, does nothing.
 */
export function rMeshDispose(handle: number): void {
  if (rMesh(handle) === null) return;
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
export function rCreateAliasMesh(desc: AliasMeshDesc): number {
  const mesh: AliasMeshData = {
    mdl: {
      numVerts: desc.numVerts,
      numPoses: desc.numPoses,
      poses: desc.poses,
      scale: desc.scale,
      scaleOrigin: desc.scaleOrigin,
    },
    poses: new Map(),
    indexAttr: desc.numVerts > 65535 ?
      new THREE.Uint32BufferAttribute(desc.indices, 1) :
      new THREE.Uint16BufferAttribute(desc.indices, 1),
    uvAttr: new THREE.BufferAttribute(desc.uv, 2),
    skel: null,
    cullCenter: Float64Array.from(desc.cullCenter),
    cullRadius: desc.cullRadius,
  };
  return rAliasMeshAdd(mesh);
}
