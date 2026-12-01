// gl_draw.c gl_filter_min / gl_filter_max (extern in glquake.h): the texture
// filter state the gl_texturemode command sets (Draw_TextureMode_f in
// gl_draw.js) and the menu reads. Three-free, so gl_draw.js and menu.js need
// no renderer import (docs/engine-interfaces.md 3.1, 2D); the renderer maps
// these values to its own filters (glquake.js GL_ThreeFilter) when
// Renderer.textureModeChanged runs.

export const GL_NEAREST = 0x2600;
export const GL_LINEAR = 0x2601;
export const GL_NEAREST_MIPMAP_NEAREST = 0x2700;
export const GL_LINEAR_MIPMAP_NEAREST = 0x2701;
export const GL_NEAREST_MIPMAP_LINEAR = 0x2702;
export const GL_LINEAR_MIPMAP_LINEAR = 0x2703;

export let gl_filter_min = GL_LINEAR_MIPMAP_NEAREST;
export let gl_filter_max = GL_LINEAR;

export function set_gl_filter(min, max) {
  gl_filter_min = min;
  gl_filter_max = max;
}
