// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c; WinQuake/gl_rsurf.c; WinQuake/gl_rlight.c; WinQuake/r_part.c; QuakeSpasm Quake/r_brush.c
// The renderer's shared state: the globals glquake.h extern's, which
// gl_rmain.c, gl_rsurf.c, gl_rlight.c and r_part.c define. In C each is a
// plain global; here they are the fields of one object the renderer owns,
// under the C names, so the code still reads against the reference. Before
// this object, rFrameCount and mirrortexturenum had a copy in glquake.ts and
// a re-export with its own setters in gl_rmain.ts; this is the one copy.
//
// This module imports only types, so any renderer module can import it
// without joining the gl_rmain/gl_rsurf/gl_rmisc import cycle. The object is
// plain data, every field initialised here and none behind an accessor: the
// world and entity loops read these fields per surface and per leaf, so hot
// loops read a field into a local once, where no callee writes it.

import type { PerspectiveCamera, Scene } from "three";
import type { Entity } from "../core/common/engine_defs.ts";
import type { MLeaf, MPlane } from "../core/model/mod_types.ts";

/**
 * r_part.c MAX_PARTICLES: the default particle pool size. R_InitParticles
 * (r_part.ts) resets rState.rNumParticles to it unless -particles is given.
 */
// Deliberate deviation, from Ironwail (r_part.c): id's limit is 2048, and
// one rParticleExplosion takes 1024 of them, so two explosions at once used
// up the pool and later effects were dropped. Only the live particles are
// uploaded each frame (see rDrawParticles), so the bigger pool costs memory
// (about 3 MB) but no per-frame upload.
export const MAX_PARTICLES = 16384;

interface RState {
  // gl_rmain.c

  /**
   * The world's entity. Set in rInit, since Entity may not be available at
   * module load time (the gl_rmain/gl_model/gl_mesh/gl_rmisc import cycle).
   * @see WinQuake/gl_rmain.c r_worldentity
   */
  rWorldEntity: Entity | null;
  /**
   * compatability
   * @see WinQuake/gl_rmain.c r_cache_thrash
   */
  rCacheThrash: boolean;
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
  /** @see WinQuake/gl_rmain.c c_alias_polys */
  cAliasPolys: number;
  /** to avoid unnecessary texture sets */
  currenttexture: number;
  mirror: boolean;
  /** @see WinQuake/gl_rmain.c mirror_plane */
  mirrorPlane: MPlane | null;
  /** @see WinQuake/gl_rmain.c r_viewleaf */
  rViewLeaf: MLeaf | null;
  /** @see WinQuake/gl_rmain.c r_oldviewleaf */
  rOldViewLeaf: MLeaf | null;
  /**
   * How much r_waterwarp 2 scales tan( fov / 2 ) this frame, across and
   * up: 1 and 1 when the view isn't warped (rSetupFrame).
   * @see Ironwail Quake/gl_rmain.c r_fovx
   */
  fovScaleX: number;
  /** @see Ironwail Quake/gl_rmain.c r_fovy */
  fovScaleY: number;
  gldepthmin: number;
  gldepthmax: number;
  glx: number;
  gly: number;
  glwidth: number;
  glheight: number;
  /** Three.js scene and camera (replace raw GL state) */
  scene: Scene | null;
  camera: PerspectiveCamera | null;

  // gl_rsurf.c

  /** index in cl.loadmodel, not a gl texture object */
  skytexturenum: number;
  /** index in cl.loadmodel of the "window02_1" mirror texture */
  mirrortexturenum: number;
  /**
   * Blocks in use by the current map (QuakeSpasm lightmap_count).
   * @see QuakeSpasm Quake/r_brush.c lightmap_count
   */
  lightmapCount: number;
  /**
   * GL_LUMINANCE (0x1909)
   * @see QuakeSpasm Quake/r_brush.c gl_lightmap_format
   */
  glLightmapFormat: number;

  // gl_rlight.c

  /** @see WinQuake/gl_rlight.c r_dlightframecount */
  rDlightFrameCount: number;
  lightplane: MPlane | null;

  // r_part.c

  /**
   * the pool's size, MAX_PARTICLES unless -particles sets it
   * @see WinQuake/r_part.c r_numparticles
   */
  rNumParticles: number;
}

/** glquake.h's render state; the renderer modules write it directly. */
export const rState: RState = {
  rWorldEntity: null,
  rCacheThrash: false,
  rVisFrameCount: 0,
  rFrameCount: 0,
  cBrushPolys: 0,
  cAliasPolys: 0,
  currenttexture: -1,
  mirror: false,
  mirrorPlane: null,
  rViewLeaf: null,
  rOldViewLeaf: null,
  fovScaleX: 1,
  fovScaleY: 1,
  gldepthmin: 0,
  gldepthmax: 1,
  glx: 0,
  gly: 0,
  glwidth: 0,
  glheight: 0,
  scene: null,
  camera: null,
  skytexturenum: -1,
  mirrortexturenum: -1,
  lightmapCount: 0,
  glLightmapFormat: 0x1909,
  rDlightFrameCount: 0,
  lightplane: null,
  rNumParticles: MAX_PARTICLES,
};
