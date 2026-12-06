// Origin: WinQuake/gl_draw.c; WinQuake/glquake.h
// gl_draw.c gl_filter_min / gl_filter_max (extern in glquake.h): the texture
// filter state the gl_texturemode command sets (Draw_TextureMode_f in
// gl_draw.ts) and the menu reads. Three-free, so gl_draw.ts and menu_options.ts need
// no renderer import (docs/design/engine-interfaces.md 3.1, 2D); the renderer maps
// these values to its own filters (glquake.ts GL_ThreeFilter) when
// Renderer.textureModeChanged runs. The GL enum values are in
// gl_texfilter.ts.

import { GL_LINEAR, GL_LINEAR_MIPMAP_NEAREST } from "./gl_texfilter.ts";

export interface gl_texfilter_t {
  gl_filter_min: number;
  gl_filter_max: number;
}

/** gl_draw.c's filter globals; Draw_TextureMode_f writes them. */
export const gl_texfilter: gl_texfilter_t = {
  gl_filter_min: GL_LINEAR_MIPMAP_NEAREST,
  gl_filter_max: GL_LINEAR,
};
