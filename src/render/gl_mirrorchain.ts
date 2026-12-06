// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_rmisc.c
// R_MirrorChain (gl_rsurf.c) and the mirror texture's name from R_NewMap
// (gl_rmisc.c).
//
// Split out of gl_rsurf.ts: the world's mirror surfaces, collected by
// R_BuildWorldMeshes (gl_world_meshes.ts), disposed by R_ClearMirrors and
// drawn by gl_rmirror.ts.

import * as THREE from "three";
import { r_state } from "./r_state.ts";
import type { msurface_t, texture_t } from "../core/model/mod_types.ts";
import type { QuakeTexture } from "./glquake.ts";

/** A world mirror surface (R_BuildWorldMeshes), drawn by gl_rmirror.ts. */
export interface MirrorItem {
  surf: msurface_t;
  geom: THREE.BufferGeometry;
  texture: QuakeTexture | null;
  batch: THREE.BatchedMesh;
  instanceId: number;
}

// Mirror surfaces of the world: surf -> { surf, geom, texture, batch, instanceId }.
// Rebuilt with the world meshes. mirrorItems is the visible subset on the
// mirror plane, filled by R_MirrorChain each frame.
export const worldMirrors = new Map<msurface_t, MirrorItem>();
const mirrorItems: MirrorItem[] = [];

// R_MirrorChain

// GLQuake's R_NewMap picks the mirror texture by this name prefix.
export function R_IsMirrorTexture(t: texture_t | null | undefined): boolean {
  return t != null && typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

export function R_MirrorChain(s: msurface_t | null): void {
  if (r_state.mirror) {
    return;
  }

  const plane = s!.plane; // DrawTextureChains passes a non-empty chain
  r_state.mirror = true;
  r_state.mirror_plane = plane;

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

// The mirror surfaces on mirror_plane that R_MirrorChain found this frame.
export function R_GetMirrorItems(): MirrorItem[] {
  return mirrorItems;
}

export function R_ClearMirrors(): void {
  for (const item of worldMirrors.values()) {
    item.geom.dispose();
  }
  worldMirrors.clear();
  mirrorItems.length = 0;
}
