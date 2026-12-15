// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_rmisc.c
// R_MirrorChain (gl_rsurf.c) and the mirror texture's name from R_NewMap
// (gl_rmisc.c).
//
// Split out of world_surfaces.ts: the world's mirror surfaces, collected by
// rBuildWorldMeshes (world_meshes.ts), disposed by rClearMirrors and
// drawn by mirror.ts.

import * as THREE from "three";
import { rState } from "./render_state.ts";
import { threeTables } from "./scene_tables.ts";
import type { MSurface, Texture } from "../sim/model/types.ts";
import type { QuakeTexture } from "./definitions.ts";

/** A world mirror surface (rBuildWorldMeshes), drawn by mirror.ts. */
export interface MirrorItem {
  surf: MSurface;
  geom: THREE.BufferGeometry;
  texture: QuakeTexture | null;
  batch: THREE.BatchedMesh;
  instanceId: number;
}

// Mirror surfaces of the world: surf -> { surf, geom, texture, batch, instanceId }.
// Rebuilt with the world meshes. mirrorItems is the visible subset on the
// mirror plane, filled by rMirrorChain each frame.
export const worldMirrors = new Map<MSurface, MirrorItem>();
const mirrorItems: MirrorItem[] = [];

// rMirrorChain

// GLQuake's R_NewMap picks the mirror texture by this name prefix.
export function rIsMirrorTexture(t: Texture | null | undefined): boolean {
  return t != null && typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

/** @see WinQuake/gl_rsurf.c R_MirrorChain */
export function rMirrorChain(s: MSurface | null): void {
  if (rState.mirror) {
    return;
  }

  const plane = s!.plane!; // drawTextureChains passes a non-empty chain of loaded surfaces
  rState.mirror = true;
  const out = threeTables.view.mirrorPlane;
  out[0] = plane.normal[0];
  out[1] = plane.normal[1];
  out[2] = plane.normal[2];
  out[3] = plane.dist; // a float32 in the file

  // GLQuake draws every surface in the chain with the first one's plane.
  // Only the coplanar ones are mirrored here; any others stay as ordinary
  // world surfaces.
  mirrorItems.length = 0;
  for (; s; s = s.texturechain) {
    if (s.plane !== plane) {
      continue;
    }

    const item = worldMirrors.get(s);
    if (item !== undefined) {
      mirrorItems.push(item);
    }
  }
}

// The mirror surfaces on view.mirrorPlane that rMirrorChain found this frame.
export function rGetMirrorItems(): MirrorItem[] {
  return mirrorItems;
}

export function rClearMirrors(): void {
  for (const item of worldMirrors.values()) {
    item.geom.dispose();
  }
  worldMirrors.clear();
  mirrorItems.length = 0;
}
