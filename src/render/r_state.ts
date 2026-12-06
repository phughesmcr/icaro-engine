// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c; WinQuake/gl_rsurf.c; WinQuake/gl_rlight.c; WinQuake/r_part.c
// The renderer's shared state: the globals glquake.h extern's, which
// gl_rmain.c, gl_rsurf.c, gl_rlight.c and r_part.c define. In C each is a
// plain global; here they are the fields of one object the renderer owns,
// under the C names, so the code still reads against the reference. Before
// this object, r_framecount and mirrortexturenum had a copy in glquake.ts and
// a re-export with its own setters in gl_rmain.ts; this is the one copy.
//
// This module imports only types, so any renderer module can import it
// without joining the gl_rmain/gl_rsurf/gl_rmisc import cycle. The object is
// plain data, every field initialised here and none behind an accessor: the
// world and entity loops read these fields per surface and per leaf, so hot
// loops read a field into a local once, where no callee writes it.

import type { PerspectiveCamera, Scene } from "three";
import type { entity_t } from "../core/engine_defs.ts";
import type { mleaf_t, mplane_t } from "../core/model/mod_types.ts";
import type { RenderEntity } from "./glquake.ts";

/**
 * r_part.c MAX_PARTICLES: the default particle pool size. R_InitParticles
 * (r_part.ts) resets r_state.r_numparticles to it unless -particles is given.
 */
// Deliberate deviation, from Ironwail (r_part.c): id's limit is 2048, and
// one R_ParticleExplosion takes 1024 of them, so two explosions at once used
// up the pool and later effects were dropped. Only the live particles are
// uploaded each frame (see R_DrawParticles), so the bigger pool costs memory
// (about 3 MB) but no per-frame upload.
export const MAX_PARTICLES = 16384;

export interface r_state_t {
  // gl_rmain.c

  /**
   * The world's entity. Set in R_Init, since entity_t may not be available at
   * module load time (the gl_rmain/gl_model/gl_mesh/gl_rmisc import cycle).
   */
  r_worldentity: entity_t | null;
  /** compatability */
  r_cache_thrash: boolean;
  /** the entity being drawn */
  currententity: RenderEntity | null;
  /** bumped when going to a new PVS */
  r_visframecount: number;
  /** used for dlight push checking (glquake.h) */
  r_framecount: number;
  c_brush_polys: number;
  c_alias_polys: number;
  /** to avoid unnecessary texture sets */
  currenttexture: number;
  mirror: boolean;
  mirror_plane: mplane_t | null;
  r_viewleaf: mleaf_t | null;
  r_oldviewleaf: mleaf_t | null;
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
  /** Blocks in use by the current map (QuakeSpasm lightmap_count). */
  lightmap_count: number;
  /** GL_LUMINANCE (0x1909) */
  gl_lightmap_format: number;

  // gl_rlight.c

  r_dlightframecount: number;
  lightplane: mplane_t | null;

  // r_part.c

  /** the pool's size, MAX_PARTICLES unless -particles sets it */
  r_numparticles: number;
}

/** glquake.h's render state; the renderer modules write it directly. */
export const r_state: r_state_t = {
  r_worldentity: null,
  r_cache_thrash: false,
  currententity: null,
  r_visframecount: 0,
  r_framecount: 0,
  c_brush_polys: 0,
  c_alias_polys: 0,
  currenttexture: -1,
  mirror: false,
  mirror_plane: null,
  r_viewleaf: null,
  r_oldviewleaf: null,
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
  lightmap_count: 0,
  gl_lightmap_format: 0x1909,
  r_dlightframecount: 0,
  lightplane: null,
  r_numparticles: MAX_PARTICLES,
};
