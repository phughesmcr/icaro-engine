// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// glquake.h's texture filter enum (the GL values gl_texturemode names). The
// filter state itself, gl_filter_min and gl_filter_max, is in
// gl_texfilter_state.ts. Three-free, so gl_draw.ts and menu.js need no
// renderer import (docs/engine-interfaces.md 3.1, 2D); the renderer maps
// these values to its own filters (glquake.js GL_ThreeFilter).

export const GL_NEAREST = 0x2600;
export const GL_LINEAR = 0x2601;
export const GL_NEAREST_MIPMAP_NEAREST = 0x2700;
export const GL_LINEAR_MIPMAP_NEAREST = 0x2701;
export const GL_NEAREST_MIPMAP_LINEAR = 0x2702;
export const GL_LINEAR_MIPMAP_LINEAR = 0x2703;
