// Origin: WinQuake/glquake.h; WinQuake/gl_draw.c
// glquake.h's texture filter enum (the GL values gl_texturemode names), and
// gl_draw.c's gl_filter_min / gl_filter_max (extern in glquake.h): the filter
// state the gl_texturemode command sets (Draw_TextureMode_f in gl_draw.ts) and
// the menu reads. Three-free, so gl_draw.ts and menu_options.ts need no
// renderer import (docs/design/engine-interfaces.md 3.1, 2D); the renderer maps
// these values to its own filters (glquake.ts GL_ThreeFilter) when
// Renderer.textureModeChanged runs.

export const GL_NEAREST = 0x2600;
export const GL_LINEAR = 0x2601;
export const GL_NEAREST_MIPMAP_NEAREST = 0x2700;
export const GL_LINEAR_MIPMAP_NEAREST = 0x2701;
export const GL_NEAREST_MIPMAP_LINEAR = 0x2702;
export const GL_LINEAR_MIPMAP_LINEAR = 0x2703;

export interface gl_texfilter_t {
  gl_filter_min: number;
  gl_filter_max: number;
}

/** gl_draw.c's filter globals; Draw_TextureMode_f writes them. */
export const gl_texfilter: gl_texfilter_t = {
  gl_filter_min: GL_LINEAR_MIPMAP_NEAREST,
  gl_filter_max: GL_LINEAR,
};
