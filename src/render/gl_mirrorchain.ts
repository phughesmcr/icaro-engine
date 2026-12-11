// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_rmisc.c
// R_MirrorChain (gl_rsurf.c) and the mirror texture's name from R_NewMap
// (gl_rmisc.c).
//
// Split out of gl_rsurf.ts: the world's mirror surfaces, collected by
// rBuildWorldMeshes (gl_world_meshes.ts), disposed by rClearMirrors and
// drawn by gl_rmirror.ts.

import * as THREE from "three";
import { rState } from "./r_state.ts";
import type { msurface_t, texture_t } from "../core/model/mod_types.ts";
import type { QuakeTexture } from "./glquake.ts";

/** A world mirror surface (rBuildWorldMeshes), drawn by gl_rmirror.ts. */
export interface MirrorItem {
  surf: msurface_t;
  geom: THREE.BufferGeometry;
  texture: QuakeTexture | null;
  batch: THREE.BatchedMesh;
  instanceId: number;
}

// Mirror surfaces of the world: surf -> { surf, geom, texture, batch, instanceId }.
// Rebuilt with the world meshes. mirrorItems is the visible subset on the
// mirror plane, filled by rMirrorChain each frame.
export const worldMirrors = new Map<msurface_t, MirrorItem>();
const mirrorItems: MirrorItem[] = [];

// rMirrorChain

// GLQuake's R_NewMap picks the mirror texture by this name prefix.
export function rIsMirrorTexture(t: texture_t | null | undefined): boolean {
  return t != null && typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

/** @see WinQuake/gl_rsurf.c R_MirrorChain */
export function rMirrorChain(s: msurface_t | null): void {
  if (rState.mirror) {
    return;
  }

  const plane = s!.plane; // drawTextureChains passes a non-empty chain
  rState.mirror = true;
  rState.mirrorPlane = plane;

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

// The mirror surfaces on mirrorPlane that rMirrorChain found this frame.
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
