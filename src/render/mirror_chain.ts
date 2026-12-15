// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_rmisc.c
// R_MirrorChain (gl_rsurf.c) and the mirror texture's name from R_NewMap
// (gl_rmisc.c).
//
// Split out of world_surfaces.ts: the world's mirror surfaces, collected by
// rBuildWorldMeshes (world_meshes.ts), disposed by rClearMirrors and
// drawn by mirror.ts.

import * as THREE from "three";
import type { SurfaceList } from "../platform/ports/scene_port.ts";
import type { Texture } from "../sim/model/types.ts";
import type { QuakeTexture } from "./definitions.ts";

/** A world mirror surface (rBuildWorldMeshes), drawn by mirror.ts. */
export interface MirrorItem {
  geom: THREE.BufferGeometry;
  texture: QuakeTexture | null;
  batch: THREE.BatchedMesh;
  instanceId: number;
}

// Mirror surfaces of the world, by their index in the world model. Rebuilt
// with the world meshes. mirrorItems is the subset rMirrorItems was asked for.
export const worldMirrors = new Map<number, MirrorItem>();
const mirrorItems: MirrorItem[] = [];

// GLQuake's R_NewMap picks the mirror texture by this name prefix.
export function rIsMirrorTexture(t: Texture | null | undefined): boolean {
  return t != null && typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

/** The mirror surfaces in list (tables.world.mirror), until the next call. */
export function rMirrorItems(list: SurfaceList): MirrorItem[] {
  mirrorItems.length = 0;
  for (let i = 0; i < list.count; i++) {
    const item = worldMirrors.get(list.index[i]);
    if (item !== undefined) mirrorItems.push(item);
  }
  return mirrorItems;
}

export function rClearMirrors(): void {
  for (const item of worldMirrors.values()) {
    item.geom.dispose();
  }
  worldMirrors.clear();
  mirrorItems.length = 0;
}
