// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c; WinQuake/gl_rsurf.c
// The front-end's shared state: the globals glquake.h extern's that say what a
// view sees. In C each is a plain global; here they are the fields of one
// object, so the code still reads against the reference. The backend keeps its
// own (render_state.ts) and reads none of these.
//
// The object is plain data, none of it behind an accessor: the world and
// entity loops read these fields per surface and per leaf. The modules that
// fill a view take it as an argument, typed by what they use of it.

import type { Entity } from "../../sim/entity_types.ts";

interface FrontState {
  /**
   * The world's entity; null until the renderer's init.
   * @see WinQuake/gl_rmain.c r_worldentity
   */
  rWorldEntity: Entity | null;
  /**
   * bumped when going to a new PVS
   * @see WinQuake/gl_rmain.c r_visframecount
   */
  rVisFrameCount: number;
  /**
   * used for dlight push checking (glquake.h)
   * @see WinQuake/gl_rmain.c r_framecount
   */
  rFrameCount: number;
  /** @see WinQuake/gl_rmain.c c_brush_polys */
  cBrushPolys: number;
  /**
   * The world's leaf the view is in, -1 for none.
   * @see WinQuake/gl_rmain.c r_viewleaf
   */
  rViewLeaf: number;
  /**
   * The leaf the world's surfaces were last marked from, -1 for none.
   * @see WinQuake/gl_rmain.c r_oldviewleaf
   */
  rOldViewLeaf: number;
  /**
   * index in cl.loadmodel, not a gl texture object
   * @see WinQuake/gl_rsurf.c skytexturenum
   */
  skytexturenum: number;
  /**
   * index in cl.loadmodel of the "window02_1" mirror texture
   * @see WinQuake/gl_rsurf.c mirrortexturenum
   */
  mirrortexturenum: number;
}

export const frontState: FrontState = {
  rWorldEntity: null,
  rVisFrameCount: 0,
  rFrameCount: 0,
  cBrushPolys: 0,
  rViewLeaf: -1,
  rOldViewLeaf: -1,
  skytexturenum: -1,
  mirrortexturenum: -1,
};
