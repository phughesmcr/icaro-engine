// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c
// The backend's shared state: what is left of glquake.h's externs that the
// drawing needs. The front-end has the rest (frontend/state.ts). This module
// imports only types, so any backend module can import it without joining an
// import cycle.

import type { PerspectiveCamera, Scene } from "three";

interface RState {
  /** Three.js scene and camera (replace raw GL state); null until rInit. */
  scene: Scene | null;
  camera: PerspectiveCamera | null;
  /**
   * r_speeds' count of models, the skyroom's with the view's.
   * @see WinQuake/gl_rmain.c c_alias_polys
   */
  cAliasPolys: number;
  /** Passes drawn since the page loaded; a refused view draws none. */
  viewPasses: number;
}

export const rState: RState = {
  scene: null,
  camera: null,
  cAliasPolys: 0,
  viewPasses: 0,
};
